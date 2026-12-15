"""Tests for viewer backend /__cad/server OSS info, /__cad/asset-status, and /__cad/asset-ensure."""

import hashlib
import http.client
import json
import os
import pathlib
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2]))

from server_py import asset_pipeline  # noqa: E402
from server_py import asset_store  # noqa: E402
from server_py import backend as backend_mod  # noqa: E402
from server_py import object_store  # noqa: E402
from server_py import scanner  # noqa: E402
from server_py import server as viewer_server  # noqa: E402

STEP_DOC = b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n"
STEP_KEY = hashlib.sha256(STEP_DOC).hexdigest()


class _MockOss(BaseHTTPRequestHandler):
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
        self.end_headers()

    def do_HEAD(self):
        if self.path in type(self).objects:
            self.send_response(200)
        else:
            self.send_response(404)
        self.end_headers()

    def do_GET(self):
        if self.path not in type(self).objects:
            self.send_response(404)
            self.end_headers()
            return
        body, _ = type(self).objects[self.path]
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_DELETE(self):
        if self.path in type(self).objects:
            del type(self).objects[self.path]
            self.send_response(204)
        else:
            self.send_response(404)
        self.end_headers()


class AssetEnsureServerTest(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        _MockOss.reset()
        self.oss_srv = ThreadingHTTPServer(("127.0.0.1", 0), _MockOss)
        self.oss_port = self.oss_srv.server_address[1]
        threading.Thread(target=self.oss_srv.serve_forever, daemon=True).start()

        self.obj_store = object_store.OssObjectStore(
            object_store.OssConfig(
                bucket="bkt",
                endpoint=f"http://127.0.0.1:{self.oss_port}",
                access_key_id="super-secret-ak",
                access_key_secret="super-secret-sk",
                prefix="cad-viewer-dev",
            )
        )
        self.store = asset_store.AssetStore(os.path.join(self.tmpdir.name, "_assets.db"))
        self.build_calls = 0

        def _fake_runner(_module, args, _root, priority=0):
            self.build_calls += 1
            step_path = args[args.index("--step") + 1]
            pkg_dir = scanner.render_package_dir(step_path)
            comp_dir = os.path.join(pkg_dir, "components")
            os.makedirs(comp_dir, exist_ok=True)
            with open(os.path.join(comp_dir, "1111222233334444.glb"), "wb") as f:
                f.write(b"glTF" + b"\x00" * 48)
            with open(os.path.join(pkg_dir, "assembly.json"), "w", encoding="utf-8") as f:
                json.dump(
                    {
                        "kind": "assembly-package",
                        "packageSchemaVersion": 4,
                        "components": {"c0": {"glb": "components/1111222233334444.glb"}},
                    },
                    f,
                )
            return {"ok": True}

        self._saved_ctx = {
            k: getattr(viewer_server._Ctx, k)
            for k in ("backend", "directory_root", "dist_root", "port", "host", "object_store", "asset_store", "asset_build_runner")
        }
        viewer_server._Ctx.backend = backend_mod.LocalAssetBackend()
        viewer_server._Ctx.directory_root = self.tmpdir.name
        viewer_server._Ctx.dist_root = self.tmpdir.name
        viewer_server._Ctx.object_store = self.obj_store
        viewer_server._Ctx.asset_store = self.store
        viewer_server._Ctx.asset_build_runner = _fake_runner

        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), viewer_server.Handler)
        self.port = self.srv.server_address[1]
        viewer_server._Ctx.port = self.port
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        for k, v in self._saved_ctx.items():
            setattr(viewer_server._Ctx, k, v)
        self.oss_srv.shutdown()
        self.oss_srv.server_close()
        self.tmpdir.cleanup()

    def _req(self, method: str, path: str, body: bytes | None = None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            conn.request(method, path, body=body)
            resp = conn.getresponse()
            raw = resp.read()
            return resp.status, json.loads(raw.decode("utf-8"))
        finally:
            conn.close()

    def test_server_info_exposes_only_public_oss_metadata(self):
        st, info = self._req("GET", "/__cad/server")
        self.assertEqual(st, 200)
        self.assertTrue(info["ossAssetsEnabled"])
        self.assertEqual(info["ossPublicBaseUrl"], self.obj_store.public_base_url)
        self.assertEqual(info["schemaTag"], asset_pipeline.current_schema_tag())
        self.assertIsInstance(info.get("workerPool"), dict)
        self.assertIn("alive", info["workerPool"])
        dumped = json.dumps(info)
        self.assertNotIn("super-secret-ak", dumped)
        self.assertNotIn("super-secret-sk", dumped)

    def test_asset_status_sanitizes_failed_error_paths(self):
        bad_key = "c" * 64
        self.store.mark_failed(
            bad_key,
            schema_tag=asset_pipeline.current_schema_tag(),
            file_name="broken.step",
            error_code="build_failed",
            error_msg=r"failed to read STEP file: C:\Users\14418\AppData\Local\Temp\cad_asset_999\broken.step",
        )
        st, data = self._req("GET", f"/__cad/asset-status?key={bad_key}")
        self.assertEqual(st, 200)
        self.assertEqual(data["status"], "failed")
        self.assertEqual(data["error"], "failed to read STEP file")
        self.assertNotIn("C:\\Users", data["error"])

    def test_lazy_rebuild_from_source_step_and_cache_hit(self):
        # Missing asset returns 404
        st_miss, _ = self._req("GET", f"/__cad/asset-status?key={STEP_KEY}")
        self.assertEqual(st_miss, 404)

        # Seed source.step.gz only (simulates schema upgrade v4->v5 where pkg/<newTag>/ is missing)
        self.obj_store.upload_source_step(STEP_KEY, STEP_DOC)

        st_stale, stale_data = self._req("GET", f"/__cad/asset-status?key={STEP_KEY}")
        self.assertEqual(st_stale, 200)
        self.assertEqual(stale_data["status"], "stale")
        self.assertTrue(stale_data["hasSource"])

        # Browser 404 fallback triggers POST /__cad/asset-ensure -> rebuilds from source.step.gz
        st_ens, ens_data = self._req("POST", f"/__cad/asset-ensure?key={STEP_KEY}")
        self.assertEqual(st_ens, 200)
        self.assertEqual(ens_data["status"], "ready")
        self.assertTrue(ens_data["rebuilt"])
        self.assertEqual(self.build_calls, 1)

        # Second call hits OSS fast-path without invoking cadgen again
        st_ens2, ens_data2 = self._req("POST", f"/__cad/asset-ensure?key={STEP_KEY}")
        self.assertEqual(st_ens2, 200)
        self.assertFalse(ens_data2["rebuilt"])
        self.assertEqual(self.build_calls, 1)

        # Status now reports ready
        st_ready, ready_data = self._req("GET", f"/__cad/asset-status?key={STEP_KEY}")
        self.assertEqual(st_ready, 200)
        self.assertEqual(ready_data["status"], "ready")

    def test_503_when_oss_unconfigured(self):
        viewer_server._Ctx.object_store = None
        viewer_server._Ctx.oss_config_file = ""
        old = os.environ.get("VIEWER_OSS_ENABLED")
        os.environ["VIEWER_OSS_ENABLED"] = "0"
        object_store.reset_default_object_store()
        try:
            st, data = self._req("POST", f"/__cad/asset-ensure?key={STEP_KEY}")
            self.assertEqual(st, 503)
            self.assertFalse(data["ok"])
        finally:
            if old is None:
                os.environ.pop("VIEWER_OSS_ENABLED", None)
            else:
                os.environ["VIEWER_OSS_ENABLED"] = old
            object_store.reset_default_object_store()

    def test_local_handoff_skips_oss_download_and_rejects_outside_paths(self):
        from urllib.parse import quote

        # Unsafe path outside handoff dir must be rejected.
        outside_path = os.path.join(self.tmpdir.name, "escape.step")
        with open(outside_path, "wb") as handle:
            handle.write(STEP_DOC)
        self.assertIsNone(asset_pipeline.consume_handoff_step(outside_path))
        self.assertTrue(os.path.isfile(outside_path))

        # Valid staged handoff file lets ensure_asset_package succeed even when
        # source.step.gz has NOT been uploaded to OSS, and deletes the file after use.
        staged = asset_pipeline.stage_handoff_step(STEP_KEY, STEP_DOC)
        self.assertTrue(os.path.isfile(staged))
        st, data = self._req(
            "POST",
            f"/__cad/asset-ensure?key={STEP_KEY}&claim=1&localStepPath={quote(staged, safe='')}",
        )
        self.assertEqual(st, 200)
        self.assertEqual(data["status"], "ready")
        self.assertTrue(data["rebuilt"])
        self.assertEqual(self.build_calls, 1)
        self.assertFalse(os.path.exists(staged))


if __name__ == "__main__":
    unittest.main()
