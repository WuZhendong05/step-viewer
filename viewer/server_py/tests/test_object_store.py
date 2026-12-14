"""Unit tests for server_py.object_store using an in-process mock OSS HTTP server."""

import gzip
import json
import os
import pathlib
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2]))

from server_py import object_store  # noqa: E402


class _MockOssHandler(BaseHTTPRequestHandler):
    objects: dict[str, tuple[bytes, dict[str, str]]] = {}
    history: list[tuple[str, str, dict[str, str]]] = []
    fail_once_paths: set[str] = set()

    @classmethod
    def reset(cls):
        cls.objects = {}
        cls.history = []
        cls.fail_once_paths = set()

    def log_message(self, *args):
        pass

    def _record(self):
        headers = {k.lower(): v for k, v in self.headers.items()}
        type(self).history.append((self.command, self.path, headers))
        return headers

    def do_PUT(self):
        headers = self._record()
        if self.path in type(self).fail_once_paths:
            type(self).fail_once_paths.remove(self.path)
            length = int(self.headers.get("Content-Length", "0"))
            if length:
                self.rfile.read(length)
            self.send_response(503)
            self.end_headers()
            self.wfile.write(b"transient error")
            return
        if not headers.get("authorization", "").startswith("OSS "):
            self.send_response(403)
            self.end_headers()
            return
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length) if length else b""
        type(self).objects[self.path] = (body, headers)
        self.send_response(200)
        self.send_header("ETag", '"mock-etag"')
        self.end_headers()

    def do_HEAD(self):
        self._record()
        if self.path not in type(self).objects:
            self.send_response(404)
            self.end_headers()
            return
        body, hdrs = type(self).objects[self.path]
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        if "content-type" in hdrs:
            self.send_header("Content-Type", hdrs["content-type"])
        if "content-encoding" in hdrs:
            self.send_header("Content-Encoding", hdrs["content-encoding"])
        self.end_headers()

    def do_GET(self):
        self._record()
        if self.path not in type(self).objects:
            self.send_response(404)
            self.end_headers()
            return
        body, hdrs = type(self).objects[self.path]
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        if "content-type" in hdrs:
            self.send_header("Content-Type", hdrs["content-type"])
        if "content-encoding" in hdrs:
            self.send_header("Content-Encoding", hdrs["content-encoding"])
        self.end_headers()
        self.wfile.write(body)

    def do_DELETE(self):
        self._record()
        if self.path not in type(self).objects:
            self.send_response(404)
            self.end_headers()
            return
        del type(self).objects[self.path]
        self.send_response(204)
        self.end_headers()


class ObjectStoreTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), _MockOssHandler)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def setUp(self):
        _MockOssHandler.reset()
        self.config = object_store.OssConfig(
            bucket="test-bucket",
            region="oss-cn-shenzhen",
            endpoint=f"http://127.0.0.1:{self.port}",
            access_key_id="ak-test",
            access_key_secret="sk-test",
            prefix="cad-viewer-dev",
        )
        self.store = object_store.OssObjectStore(self.config)
        self.asset_key = "a" * 64

    def test_upload_and_download_source_step_gzipped(self):
        raw = b"ISO-10303-21;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n" * 10
        res = self.store.upload_source_step(self.asset_key, raw)
        self.assertFalse(res["skipped"])
        self.assertEqual(res["rawBytes"], len(raw))
        self.assertLess(res["gzBytes"], len(raw))

        # Second upload skips because object already exists
        res2 = self.store.upload_source_step(self.asset_key, raw, skip_if_exists=True)
        self.assertTrue(res2["skipped"])

        restored = self.store.download_source_step(self.asset_key)
        self.assertEqual(restored, raw)

    def test_upload_render_package_commits_assembly_last_with_gzip_headers(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            comp_dir = os.path.join(tmpdir, "components")
            os.makedirs(comp_dir, exist_ok=True)
            raw_glb = b"glTF" + (b"\x01\x02\x03\x04" * 200)
            gz_glb = gzip.compress(raw_glb, compresslevel=6, mtime=0)
            with open(os.path.join(comp_dir, "c1.glb"), "wb") as f:
                f.write(raw_glb)
            with open(os.path.join(comp_dir, "c1.glb.gz"), "wb") as f:
                f.write(gz_glb)
            with open(os.path.join(comp_dir, "c2.glb"), "wb") as f:
                f.write(raw_glb)
            # c2 intentionally has no pre-generated .glb.gz to exercise in-memory gzip fallback
            assembly = {
                "kind": "assembly-package",
                "packageSchemaVersion": 4,
                "components": {
                    "c1": {"glb": "components/c1.glb"},
                    "c2": {"glb": "components/c2.glb"},
                },
            }
            with open(os.path.join(tmpdir, "assembly.json"), "w", encoding="utf-8") as f:
                json.dump(assembly, f)

            stats = self.store.upload_render_package(self.asset_key, "v4_t1_e1", tmpdir)

        self.assertEqual(stats["componentCount"], 2)
        self.assertEqual(stats["glbBytes"], len(raw_glb) * 2)
        self.assertGreater(stats["glbGzBytes"], 0)
        self.assertTrue(self.store.package_exists(self.asset_key, "v4_t1_e1"))

        put_paths = [p for cmd, p, _ in _MockOssHandler.history if cmd == "PUT"]
        self.assertEqual(len(put_paths), 3)
        self.assertTrue(put_paths[-1].endswith("/assembly.json"))

        c1_path = f"/test-bucket/cad-viewer-dev/assets/{self.asset_key}/pkg/v4_t1_e1/components/c1.glb"
        c1_body, c1_hdrs = _MockOssHandler.objects[c1_path]
        self.assertEqual(c1_body, gz_glb)
        self.assertEqual(c1_hdrs["content-encoding"], "gzip")
        self.assertEqual(c1_hdrs["content-type"], "model/gltf-binary")
        self.assertIn("immutable", c1_hdrs["cache-control"])

    def test_transient_503_retries_and_succeeds(self):
        target_key = self.store.object_key("retry", "probe.txt")
        _MockOssHandler.fail_once_paths.add(f"/test-bucket/{target_key}")
        res = self.store.put_bytes(target_key, b"hello", content_type="text/plain")
        self.assertEqual(res["status"], 200)
        self.assertEqual(self.store.get_bytes(target_key), b"hello")

    def test_virtual_hosted_and_internal_endpoint_urls(self):
        prod_cfg = object_store.OssConfig(
            bucket="yhd-service-partfiltering-prod",
            region="oss-cn-shenzhen",
            endpoint="https://oss-cn-shenzhen.aliyuncs.com",
            endpoint_internal="https://oss-cn-shenzhen-internal.aliyuncs.com",
            use_internal=True,
            access_key_id="ak-prod",
            access_key_secret="sk-prod",
            prefix="cad-viewer-dev",
        )
        store = object_store.OssObjectStore(prod_cfg)
        self.assertEqual(
            prod_cfg.public_base_url,
            "https://yhd-service-partfiltering-prod.oss-cn-shenzhen.aliyuncs.com/cad-viewer-dev",
        )
        self.assertEqual(
            prod_cfg.build_endpoint_base_url(prod_cfg.active_endpoint),
            "https://yhd-service-partfiltering-prod.oss-cn-shenzhen-internal.aliyuncs.com",
        )
        self.assertEqual(
            store.public_package_base_url(self.asset_key, "v4_t1_e1"),
            f"https://yhd-service-partfiltering-prod.oss-cn-shenzhen.aliyuncs.com/cad-viewer-dev/assets/{self.asset_key}/pkg/v4_t1_e1",
        )

    def test_invalid_keys_rejected(self):
        with self.assertRaises(ValueError):
            object_store.validate_asset_key("../escape")
        with self.assertRaises(ValueError):
            object_store.validate_asset_key("short")
        with self.assertRaises(ValueError):
            object_store.validate_feature_scope("../bad")

    def test_load_oss_config_from_file_and_env_override(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            cfg_path = os.path.join(tmpdir, "oss.json")
            with open(cfg_path, "w", encoding="utf-8") as f:
                json.dump(
                    {
                        "bucket": "bkt",
                        "endpoint": "https://oss-cn-shenzhen.aliyuncs.com",
                        "endpoint_internal": "https://oss-cn-shenzhen-internal.aliyuncs.com",
                        "use_internal": False,
                        "access_key_id": "ak",
                        "access_key_secret": "sk",
                        "prefix": "dev",
                    },
                    f,
                )
            old_env = os.environ.copy()
            try:
                os.environ["VIEWER_OSS_USE_INTERNAL"] = "1"
                os.environ["VIEWER_OSS_PREFIX"] = "override-prefix"
                cfg = object_store.load_oss_config(cfg_path)
                self.assertIsNotNone(cfg)
                self.assertTrue(cfg.use_internal)
                self.assertEqual(cfg.normalized_prefix, "override-prefix")

                os.environ["VIEWER_OSS_ENABLED"] = "0"
                self.assertIsNone(object_store.load_oss_config(cfg_path))
            finally:
                os.environ.clear()
                os.environ.update(old_env)

    def test_keep_alive_reuses_single_tcp_connection(self):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        import threading

        accepted_conns = 0

        class _KeepAliveHandler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"
            store_map: dict[str, bytes] = {}

            def setup(self):
                nonlocal accepted_conns
                accepted_conns += 1
                super().setup()

            def log_message(self, *args):
                pass

            def do_PUT(self):
                n = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(n) if n else b""
                self.store_map[self.path] = body
                self.send_response(200)
                self.send_header("Content-Length", "0")
                self.send_header("Connection", "keep-alive")
                self.end_headers()

            def do_GET(self):
                body = self.store_map.get(self.path, b"")
                self.send_response(200 if self.path in self.store_map else 404)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Connection", "keep-alive")
                self.end_headers()
                if body:
                    self.wfile.write(body)

            def do_HEAD(self):
                self.send_response(200 if self.path in self.store_map else 404)
                self.send_header("Content-Length", "0")
                self.send_header("Connection", "keep-alive")
                self.end_headers()

        srv = ThreadingHTTPServer(("127.0.0.1", 0), _KeepAliveHandler)
        port = srv.server_address[1]
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            cfg = object_store.OssConfig(
                bucket="bkt",
                endpoint=f"http://127.0.0.1:{port}",
                access_key_id="ak",
                access_key_secret="sk",
                prefix="ka",
            )
            store = object_store.OssObjectStore(cfg)
            k = store.object_key("p", "a.bin")
            store.put_bytes(k, b"payload-1")
            self.assertTrue(store.exists(k))
            self.assertEqual(store.get_bytes(k), b"payload-1")
            store.put_bytes(k, b"payload-2")
            self.assertEqual(store.get_bytes(k), b"payload-2")
            # All 5 requests on the same thread reused 1 TCP connection.
            self.assertEqual(accepted_conns, 1)
            store._drop_conn()
        finally:
            srv.shutdown()
            srv.server_close()


if __name__ == "__main__":
    unittest.main()
