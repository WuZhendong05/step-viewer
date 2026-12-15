"""Tests for v2 OSS-backed asset endpoints in server_py.api_server."""

import concurrent.futures
import hashlib
import http.client
import json
import os
import pathlib
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2]))

from server_py import api_server  # noqa: E402
from server_py import asset_pipeline  # noqa: E402
from server_py import asset_store  # noqa: E402
from server_py import object_store  # noqa: E402
from server_py import scanner  # noqa: E402

STEP_DOC = b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#1=CARTESIAN_POINT('',(0.,0.,0.));\nENDSEC;\nEND-ISO-10303-21;\n"
STEP_SHA = hashlib.sha256(STEP_DOC).hexdigest()


class _FakeOssHandler(BaseHTTPRequestHandler):
    objects: dict[str, tuple[bytes, dict[str, str]]] = {}

    @classmethod
    def reset(cls):
        cls.objects = {}

    def log_message(self, *args):
        pass

    def do_PUT(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length) if length else b""
        hdrs = {k.lower(): v for k, v in self.headers.items()}
        type(self).objects[self.path] = (body, hdrs)
        self.send_response(200)
        self.send_header("ETag", '"e1"')
        self.end_headers()

    def do_HEAD(self):
        if self.path not in type(self).objects:
            self.send_response(404)
            self.end_headers()
            return
        body, hdrs = type(self).objects[self.path]
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        if "content-type" in hdrs:
            self.send_header("Content-Type", hdrs["content-type"])
        self.end_headers()

    def do_GET(self):
        if self.path not in type(self).objects:
            self.send_response(404)
            self.end_headers()
            return
        body, hdrs = type(self).objects[self.path]
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        if "content-type" in hdrs:
            self.send_header("Content-Type", hdrs["content-type"])
        self.end_headers()
        self.wfile.write(body)

    def do_DELETE(self):
        if self.path in type(self).objects:
            del type(self).objects[self.path]
            self.send_response(204)
        else:
            self.send_response(404)
        self.end_headers()


class _FakeStepHostHandler(BaseHTTPRequestHandler):
    hits = 0

    @classmethod
    def reset(cls):
        cls.hits = 0

    def log_message(self, *args):
        pass

    def do_HEAD(self):
        type(self).hits += 1
        self.send_response(200)
        self.send_header("Content-Length", str(len(STEP_DOC)))
        self.end_headers()

    def do_GET(self):
        type(self).hits += 1
        self.send_response(200)
        self.send_header("Content-Length", str(len(STEP_DOC)))
        self.end_headers()
        self.wfile.write(STEP_DOC)


def _fake_cadgen_runner(_module, args, _root, priority=0):
    step_idx = args.index("--step") + 1
    step_path = args[step_idx]
    pkg_dir = scanner.render_package_dir(step_path)
    comp_dir = os.path.join(pkg_dir, "components")
    os.makedirs(comp_dir, exist_ok=True)
    with open(os.path.join(comp_dir, "abcd1234abcd1234.glb"), "wb") as f:
        f.write(b"glTF" + b"\x00" * 64 + b"stepEntityId")
    assembly = {
        "kind": "assembly-package",
        "packageSchemaVersion": 4,
        "stepPath": os.path.basename(step_path),
        "components": {"c0": {"glb": "components/abcd1234abcd1234.glb"}},
    }
    with open(os.path.join(pkg_dir, "assembly.json"), "w", encoding="utf-8") as f:
        json.dump(assembly, f)
    return {"ok": True}


class AssetsApiTest(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        _FakeOssHandler.reset()
        _FakeStepHostHandler.reset()

        self.oss_srv = ThreadingHTTPServer(("127.0.0.1", 0), _FakeOssHandler)
        self.oss_port = self.oss_srv.server_address[1]
        threading.Thread(target=self.oss_srv.serve_forever, daemon=True).start()

        self.step_srv = ThreadingHTTPServer(("127.0.0.1", 0), _FakeStepHostHandler)
        self.step_port = self.step_srv.server_address[1]
        threading.Thread(target=self.step_srv.serve_forever, daemon=True).start()

        self.obj_store = object_store.OssObjectStore(
            object_store.OssConfig(
                bucket="bkt",
                endpoint=f"http://127.0.0.1:{self.oss_port}",
                access_key_id="ak",
                access_key_secret="sk",
                prefix="cad-viewer-dev",
            )
        )
        self.store = asset_store.AssetStore(os.path.join(self.tmpdir.name, "_assets.db"))

        # Fake viewer endpoint that invokes the real asset_pipeline with our fake cadgen runner.
        obj_store = self.obj_store
        store = self.store

        class _FakeViewerHandler(BaseHTTPRequestHandler):
            calls: list[dict] = []
            runner = staticmethod(_fake_cadgen_runner)

            def log_message(self, *args):
                pass

            def do_GET(self):
                parts = urlsplit(self.path)
                if parts.path == "/__cad/server":
                    body = json.dumps(
                        {
                            "ok": True,
                            "ossAssetsEnabled": True,
                            "schemaTag": asset_pipeline.current_schema_tag(),
                            "workerPool": {
                                "enabled": True,
                                "configured": 2,
                                "spawned": 1,
                                "alive": 1,
                                "idle": 1,
                                "queued": 0,
                            },
                        }
                    ).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                self.send_response(404)
                self.send_header("Content-Length", "0")
                self.end_headers()

            def do_POST(self):
                parts = urlsplit(self.path)
                q = {k: v[-1] for k, v in parse_qs(parts.query).items()}
                length = int(self.headers.get("Content-Length", "0"))
                if length:
                    self.rfile.read(length)
                type(self).calls.append(q)
                res = asset_pipeline.ensure_asset_package(
                    q["key"],
                    obj_store=obj_store,
                    store=store,
                    file_name=q.get("fileName", ""),
                    claim=(q.get("claim") == "1"),
                    runner=type(self).runner,
                )
                body = json.dumps(res).encode("utf-8")
                self.send_response(200 if res.get("ok") else 500)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        self.viewer_handler_cls = _FakeViewerHandler
        self.viewer_srv = ThreadingHTTPServer(("127.0.0.1", 0), _FakeViewerHandler)
        self.viewer_port = self.viewer_srv.server_address[1]
        threading.Thread(target=self.viewer_srv.serve_forever, daemon=True).start()

        self._saved_ctx = {
            k: getattr(api_server._Ctx, k)
            for k in (
                "viewer_host",
                "viewer_port",
                "viewer_base_url",
                "prewarm",
                "prewarm_url",
                "prewarm_executor",
                "object_store",
                "asset_store",
            )
        }
        api_server._Ctx.viewer_host = "127.0.0.1"
        api_server._Ctx.viewer_port = self.viewer_port
        api_server._Ctx.viewer_base_url = ""
        api_server._Ctx.prewarm = True
        api_server._Ctx.prewarm_url = f"http://127.0.0.1:{self.viewer_port}"
        api_server._Ctx.prewarm_executor = concurrent.futures.ThreadPoolExecutor(max_workers=2)
        api_server._Ctx.object_store = self.obj_store
        api_server._Ctx.asset_store = self.store

        self.api_srv = ThreadingHTTPServer(("127.0.0.1", 0), api_server.Handler)
        self.api_port = self.api_srv.server_address[1]
        threading.Thread(target=self.api_srv.serve_forever, daemon=True).start()

    def tearDown(self):
        self.api_srv.shutdown()
        self.api_srv.server_close()
        if api_server._Ctx.prewarm_executor is not None:
            api_server._Ctx.prewarm_executor.shutdown(wait=True)
        for k, v in self._saved_ctx.items():
            setattr(api_server._Ctx, k, v)
        self.viewer_srv.shutdown()
        self.viewer_srv.server_close()
        self.step_srv.shutdown()
        self.step_srv.server_close()
        self.oss_srv.shutdown()
        self.oss_srv.server_close()
        self.tmpdir.cleanup()

    def _req(self, method: str, path: str, body: bytes | None = None, headers: dict | None = None):
        hdrs = dict(headers or {})
        conn = http.client.HTTPConnection("127.0.0.1", self.api_port, timeout=10)
        try:
            conn.request(method, path, body=body, headers=hdrs)
            resp = conn.getresponse()
            raw = resp.read()
            return resp.status, json.loads(raw.decode("utf-8"))
        finally:
            conn.close()

    def test_create_asset_via_step_url_dedup_batch_and_features(self):
        step_url = f"http://127.0.0.1:{self.step_port}/bracket.step"
        # 1. Create asset asynchronously via JSON stepUrl (minimal 3-field response)
        status, data = self._req(
            "POST",
            "/api/v1/assets",
            json.dumps({"stepUrl": step_url}).encode("utf-8"),
            {"Content-Type": "application/json"},
        )
        self.assertEqual(status, 202)
        self.assertEqual(set(data.keys()), {"key", "status", "embedUrl"})
        self.assertEqual(data["key"], STEP_SHA)
        self.assertEqual(data["status"], "building")
        self.assertIn(f"/embed?key={STEP_SHA}", data["embedUrl"])

        # Poll until ready
        deadline = time.time() + 5.0
        polled = None
        while time.time() < deadline:
            st, polled = self._req("GET", f"/api/v1/assets/{STEP_SHA}")
            self.assertEqual(st, 200)
            if polled["status"] == "ready":
                break
            time.sleep(0.05)
        self.assertEqual(set(polled.keys()), {"key", "status", "embedUrl"})
        self.assertEqual(polled["status"], "ready")
        self.assertTrue(self.obj_store.package_exists(STEP_SHA, asset_pipeline.current_schema_tag()))

        # Verbose mode exposes diagnostic stats when requested
        st_v, verbose_data = self._req("GET", f"/api/v1/assets/{STEP_SHA}?verbose=1")
        self.assertEqual(st_v, 200)
        self.assertGreater(verbose_data["id"], 0)
        self.assertGreater(verbose_data["buildMs"], 0)
        self.assertIn("ossUrl", verbose_data)
        self.assertIn("packageBaseUrl", verbose_data)

        # 2. Dedup fast-path via fileSha256 MUST NOT fetch stepUrl again, and still records a new row!
        hits_before = _FakeStepHostHandler.hits
        status2, data2 = self._req(
            "POST",
            "/api/v1/assets?verbose=1",
            json.dumps({"stepUrl": step_url, "stepName": "renamed_bracket.step", "fileSha256": STEP_SHA}).encode("utf-8"),
            {"Content-Type": "application/json"},
        )
        self.assertEqual(status2, 200)
        self.assertTrue(data2["dedup"])
        self.assertTrue(data2["isDedup"])
        self.assertEqual(data2["status"], "ready")
        self.assertEqual(_FakeStepHostHandler.hits, hits_before)
        rows = self.store.list_by_key(STEP_SHA)
        self.assertEqual(len(rows), 2)
        self.assertNotEqual(rows[0]["id"], rows[1]["id"])
        self.assertEqual(rows[0]["fileName"], "bracket.step")
        self.assertEqual(rows[1]["fileName"], "renamed_bracket.step")
        self.assertFalse(rows[0]["isDedup"])
        self.assertTrue(rows[1]["isDedup"])

        # 3. Batch status lookup (slim default)
        missing_key = "f" * 64
        st_b, batch = self._req(
            "POST",
            "/api/v1/assets/batch-status",
            json.dumps({"keys": [STEP_SHA, missing_key]}).encode("utf-8"),
            {"Content-Type": "application/json"},
        )
        self.assertEqual(st_b, 200)
        self.assertEqual(set(batch.keys()), {"items", "missing"})
        self.assertEqual(set(batch["items"][STEP_SHA].keys()), {"status", "embedUrl"})
        self.assertEqual(batch["missing"], [missing_key])

        # 4. Upload scoped & default-scope features via PUT
        feat_payload = json.dumps({"features": [{"id": 1, "faces": [10, 11]}]}).encode("utf-8")
        st_f, feat_res = self._req(
            "PUT",
            f"/api/v1/assets/{STEP_SHA}/features/dfm_v1",
            feat_payload,
            {"Content-Type": "application/json"},
        )
        self.assertEqual(st_f, 200)
        self.assertEqual(set(feat_res.keys()), {"key", "scope", "embedUrl"})
        self.assertEqual(feat_res["scope"], "dfm_v1")
        self.assertIn("featureScope=dfm_v1", feat_res["embedUrl"])
        self.assertTrue(
            self.obj_store.exists(self.obj_store.feature_object_key(STEP_SHA, "dfm_v1"))
        )

        st_f_def, feat_def = self._req(
            "PUT",
            f"/api/v1/assets/{STEP_SHA}/features",
            feat_payload,
            {"Content-Type": "application/json"},
        )
        self.assertEqual(st_f_def, 200)
        self.assertEqual(feat_def["scope"], "default")
        self.assertTrue(
            self.obj_store.exists(self.obj_store.feature_object_key(STEP_SHA, "default"))
        )

    def test_extensionless_step_url_works_without_step_name(self):
        bare_url = f"http://127.0.0.1:{self.step_port}/download/998877"
        st, data = self._req(
            "POST",
            "/api/v1/assets",
            json.dumps({"stepUrl": bare_url, "wait": True}).encode("utf-8"),
            {"Content-Type": "application/json"},
        )
        self.assertEqual(st, 200)
        self.assertEqual(set(data.keys()), {"key", "status", "embedUrl"})
        self.assertEqual(data["status"], "ready")

    def test_create_asset_sync_wait_and_sha_mismatch_rejected(self):
        step_url = f"http://127.0.0.1:{self.step_port}/part.step"
        st_bad, err = self._req(
            "POST",
            "/api/v1/assets",
            json.dumps({"stepUrl": step_url, "fileSha256": "0" * 64}).encode("utf-8"),
            {"Content-Type": "application/json"},
        )
        self.assertEqual(st_bad, 400)
        self.assertIn("fileSha256", err["error"])

        st_ok, ok_data = self._req(
            "POST",
            "/api/v1/assets",
            json.dumps({"stepUrl": step_url, "wait": True}).encode("utf-8"),
            {"Content-Type": "application/json"},
        )
        self.assertEqual(st_ok, 200)
        self.assertEqual(ok_data["status"], "ready")

    def test_put_features_requires_existing_asset(self):
        missing_key = "e" * 64
        feat_payload = json.dumps({"features": [{"id": 1}]}).encode("utf-8")
        st, body = self._req(
            "PUT",
            f"/api/v1/assets/{missing_key}/features/dfm_v1",
            feat_payload,
            {"Content-Type": "application/json"},
        )
        self.assertEqual(st, 404)
        self.assertEqual(body["error"], "asset not found")
        self.assertFalse(
            self.obj_store.exists(self.obj_store.feature_object_key(missing_key, "dfm_v1"))
        )

        # Also rejected via POST route for non-existent short key
        st_post, _ = self._req(
            "POST",
            "/api/v1/assets/nonexistent123/features",
            feat_payload,
            {"Content-Type": "application/json"},
        )
        self.assertEqual(st_post, 404)
        self.assertFalse(
            self.obj_store.exists(self.obj_store.feature_object_key("nonexistent123", "default"))
        )

        # Self-healing: asset present in OSS source.step.gz without a local DB row is allowed.
        self.obj_store.upload_source_step(missing_key, STEP_DOC)
        st_ok, ok_body = self._req(
            "PUT",
            f"/api/v1/assets/{missing_key}/features/dfm_v1",
            feat_payload,
            {"Content-Type": "application/json"},
        )
        self.assertEqual(st_ok, 200)
        self.assertEqual(ok_body["key"], missing_key)
        self.assertTrue(
            self.obj_store.exists(self.obj_store.feature_object_key(missing_key, "dfm_v1"))
        )

    def test_failed_build_sanitizes_host_paths_in_response_and_db(self):
        def _failing_runner(_module, _args, _root, priority=0):
            return {
                "ok": False,
                "error": r"failed to read STEP file: C:\Users\14418\AppData\Local\Temp\cad_asset_abc123\model.step",
            }

        self.viewer_handler_cls.runner = staticmethod(_failing_runner)
        step_url = f"http://127.0.0.1:{self.step_port}/bad.step"
        st, data = self._req(
            "POST",
            "/api/v1/assets",
            json.dumps({"stepUrl": step_url, "wait": True}).encode("utf-8"),
            {"Content-Type": "application/json"},
        )
        self.assertEqual(st, 502)
        self.assertEqual(data["status"], "failed")
        self.assertEqual(data["error"], "failed to read STEP file")
        self.assertNotIn("C:\\Users", data["error"])
        self.assertNotIn("cad_asset_", data["error"])

        # Stored DB row must also be sanitized and not duplicated by api_server HTTPError handler.
        rows = self.store.list_by_key(STEP_SHA)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["status"], "failed")
        self.assertNotIn("C:\\Users", rows[0]["errorMsg"])
        self.assertNotIn("cad_asset_", rows[0]["errorMsg"])
        self.assertNotIn("HTTP 500", rows[0]["errorMsg"])

        # Subsequent GET / verbose GET stay sanitized.
        st_get, got = self._req("GET", f"/api/v1/assets/{STEP_SHA}?verbose=1")
        self.assertEqual(st_get, 200)
        self.assertEqual(got["status"], "failed")
        self.assertEqual(got["error"], "failed to read STEP file")
        self.assertNotIn("C:\\Users", got["errorMsg"])

        # Defense-in-depth: pre-existing legacy dirty DB row is sanitized on read too.
        legacy_key = "d" * 64
        self.store.mark_failed(
            legacy_key,
            schema_tag=asset_pipeline.current_schema_tag(),
            file_name="legacy.step",
            error_code="viewer_http_error",
            error_msg=(
                'viewer asset-ensure HTTP 500: {"ok":false,"errorCode":"build_failed",'
                '"error":"failed to read STEP file: C:\\\\Users\\\\14418\\\\AppData\\\\Local\\\\Temp\\\\cad_asset_zz\\\\model.step"}'
            ),
        )
        st_leg, leg = self._req("GET", f"/api/v1/assets/{legacy_key}")
        self.assertEqual(st_leg, 200)
        self.assertEqual(leg["error"], "failed to read STEP file")

    def test_healthz_reports_dependencies_and_deep_mode(self):
        st, data = self._req("GET", "/healthz")
        self.assertEqual(st, 200)
        self.assertTrue(data["ok"])
        self.assertFalse(data["degraded"])
        self.assertEqual(data["schemaTag"], asset_pipeline.current_schema_tag())
        deps = data["dependencies"]
        self.assertTrue(deps["viewer"]["reachable"])
        self.assertEqual(deps["viewer"]["workerPool"]["alive"], 1)
        self.assertTrue(deps["oss"]["configured"])
        self.assertTrue(deps["assetStore"]["ok"])
        self.assertTrue(deps["prewarm"]["enabled"])

        st_deep, deep = self._req("GET", "/healthz?deep=1")
        self.assertEqual(st_deep, 200)
        self.assertTrue(deep["ok"])
        self.assertTrue(deep["dependencies"]["oss"]["reachable"])

        # When viewer is unreachable, default /healthz stays 200 (degraded=True), ?deep=1 returns 503.
        old_url = api_server._Ctx.prewarm_url
        api_server._Ctx.prewarm_url = "http://127.0.0.1:1"
        try:
            st_deg, deg = self._req("GET", "/healthz")
            self.assertEqual(st_deg, 200)
            self.assertTrue(deg["ok"])
            self.assertTrue(deg["degraded"])
            self.assertFalse(deg["dependencies"]["viewer"]["reachable"])

            st_503, deep_fail = self._req("GET", "/healthz?deep=1")
            self.assertEqual(st_503, 503)
            self.assertFalse(deep_fail["ok"])
            self.assertTrue(deep_fail["degraded"])
        finally:
            api_server._Ctx.prewarm_url = old_url


if __name__ == "__main__":
    unittest.main()
