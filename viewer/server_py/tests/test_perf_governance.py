"""Unit tests for Phase 1 & Phase 2 performance governance optimizations."""

from __future__ import annotations

import gzip
import http.client
import json
import os
import pathlib
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock
from http.server import ThreadingHTTPServer

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2]))
_CADGEN_SRC = pathlib.Path(__file__).resolve().parents[2] / "packages" / "cadgen" / "src"
if _CADGEN_SRC.is_dir():
    sys.path.insert(0, str(_CADGEN_SRC))

from server_py import backend as backend_mod  # noqa: E402
from server_py import server as server_mod, worker_client  # noqa: E402


class WorkerPoolPriorityTests(unittest.TestCase):
    def test_idle_pool_no_hol_blocking_and_priority_order(self):
        saved_pool = list(worker_client._POOL)
        saved_idle = list(worker_client._IDLE)
        saved_waiters = list(worker_client._WAITERS)
        saved_env = os.environ.get("VIEWER_CAD_WORKERS")
        saved_enabled = os.environ.get("VIEWER_CAD_WORKER")
        try:
            os.environ["VIEWER_CAD_WORKERS"] = "2"
            os.environ["VIEWER_CAD_WORKER"] = "1"
            worker_client._POOL.clear()
            worker_client._IDLE.clear()
            worker_client._WAITERS.clear()

            pool = worker_client._ensure_pool()
            self.assertEqual(len(pool), 2)

            gate0 = threading.Event()
            call_log: list[tuple[int, str]] = []
            log_lock = threading.Lock()

            def stub_run(self_w, module, args, repo_root):
                idx = pool.index(self_w)
                tag = args[0]
                if tag == "slow":
                    gate0.wait(timeout=3.0)
                with log_lock:
                    call_log.append((idx, tag))
                return {"ok": True, "tag": tag}

            with mock.patch.object(worker_client.CadWorker, "run_cadgen", stub_run):
                t_slow = threading.Thread(
                    target=lambda: worker_client.run_cadgen("m", ["slow"], "", priority=1)
                )
                t_slow.start()
                time.sleep(0.05)  # slow task now holds worker 0
                # Fast task MUST run immediately on worker 1 (not blocked behind slow worker 0)
                res_fast = worker_client.run_cadgen("m", ["fast"], "", priority=0)
                self.assertEqual(res_fast["tag"], "fast")

                # Now saturate BOTH workers and verify priority=0 preempts priority=1 waiter
                t_slow2 = threading.Thread(
                    target=lambda: worker_client.run_cadgen("m", ["slow"], "", priority=1)
                )
                t_slow2.start()
                time.sleep(0.05)

                t_prewarm = threading.Thread(
                    target=lambda: worker_client.run_cadgen("m", ["prewarm_low"], "", priority=1)
                )
                t_prewarm.start()
                time.sleep(0.02)
                t_interactive = threading.Thread(
                    target=lambda: worker_client.run_cadgen("m", ["interactive_high"], "", priority=0)
                )
                t_interactive.start()
                time.sleep(0.05)

                gate0.set()
                for t in (t_slow, t_slow2, t_prewarm, t_interactive):
                    t.join(timeout=3.0)

            tags = [tag for _idx, tag in call_log]
            self.assertLess(
                tags.index("interactive_high"),
                tags.index("prewarm_low"),
                f"expected interactive_high before prewarm_low, got {tags}",
            )
        finally:
            worker_client._POOL[:] = saved_pool
            worker_client._IDLE[:] = saved_idle
            worker_client._WAITERS[:] = saved_waiters
            if saved_env is None:
                os.environ.pop("VIEWER_CAD_WORKERS", None)
            else:
                os.environ["VIEWER_CAD_WORKERS"] = saved_env
            if saved_enabled is None:
                os.environ.pop("VIEWER_CAD_WORKER", None)
            else:
                os.environ["VIEWER_CAD_WORKER"] = saved_enabled


class ServerHttpPerfTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self._old_upload_root = os.environ.get("VIEWER_UPLOAD_ROOT")
        os.environ["VIEWER_UPLOAD_ROOT"] = self._tmp.name

        self._dist = os.path.join(self._tmp.name, "dist")
        os.makedirs(os.path.join(self._dist, "assets"), exist_ok=True)
        with open(os.path.join(self._dist, "index.html"), "w", encoding="utf-8") as f:
            f.write("<html>ok</html>")
        js_bytes = b"console.log('cad-viewer');" * 20
        js_path = os.path.join(self._dist, "assets", "app-abc123.js")
        with open(js_path, "wb") as f:
            f.write(js_bytes)
        with open(js_path + ".gz", "wb") as f:
            f.write(gzip.compress(js_bytes))

        self._task_id = "20261204_090002_cccccc"
        task_dir = os.path.join(self._tmp.name, self._task_id)
        os.makedirs(task_dir, exist_ok=True)
        with open(os.path.join(task_dir, "demo.step"), "wb") as f:
            f.write(b"ISO-10303-21;\nEND-ISO-10303-21;\n")
        with open(os.path.join(task_dir, "demo.特征识别.json"), "w", encoding="utf-8") as f:
            f.write('{"code":200,"features":[]}')
        pkg_dir = os.path.join(task_dir, "__cadgen__", "models", "demo.step")
        comp_dir = os.path.join(pkg_dir, "components")
        os.makedirs(comp_dir, exist_ok=True)
        raw_glb = b"glTF" + b"\x00" * 100
        with open(os.path.join(comp_dir, "0123456789abcdef.glb"), "wb") as f:
            f.write(raw_glb)
        with open(os.path.join(comp_dir, "0123456789abcdef.glb.gz"), "wb") as f:
            f.write(gzip.compress(raw_glb))
        with open(os.path.join(pkg_dir, "assembly.json"), "w", encoding="utf-8") as f:
            json.dump({"kind": "assembly-package", "components": {"0123456789abcdef": {"glb": "components/0123456789abcdef.glb"}}}, f)

        self._old_dist = server_mod._Ctx.dist_root
        self._old_backend = server_mod._Ctx.backend
        server_mod._Ctx.dist_root = self._dist
        server_mod._Ctx.backend = backend_mod.LocalAssetBackend()
        self._httpd = ThreadingHTTPServer(("127.0.0.1", 0), server_mod.Handler)
        self._port = self._httpd.server_address[1]
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)
        self._thread.start()

    def tearDown(self):
        self._httpd.shutdown()
        self._httpd.server_close()
        server_mod._Ctx.dist_root = self._old_dist
        server_mod._Ctx.backend = self._old_backend
        if self._old_upload_root is None:
            os.environ.pop("VIEWER_UPLOAD_ROOT", None)
        else:
            os.environ["VIEWER_UPLOAD_ROOT"] = self._old_upload_root
        self._tmp.cleanup()

    def _get(self, path: str, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self._port, timeout=5)
        conn.request("GET", path, headers=headers or {})
        resp = conn.getresponse()
        body = resp.read()
        hdrs = {k.lower(): v for k, v in resp.getheaders()}
        conn.close()
        return resp.status, hdrs, body

    def test_hashed_asset_immutable_etag_304_and_gzip(self):
        status, hdrs, body = self._get("/assets/app-abc123.js", {"Accept-Encoding": "gzip"})
        self.assertEqual(status, 200)
        self.assertIn("immutable", hdrs.get("cache-control", ""))
        self.assertEqual(hdrs.get("content-encoding"), "gzip")
        self.assertTrue(hdrs.get("etag"))
        self.assertEqual(gzip.decompress(body), b"console.log('cad-viewer');" * 20)

        status2, _, _ = self._get("/assets/app-abc123.js", {"If-None-Match": hdrs["etag"]})
        self.assertEqual(status2, 304)

    def test_component_glb_serves_precompressed_gz_and_immutable(self):
        glb_rel = "__cadgen__/models/demo.step/components/0123456789abcdef.glb"
        status, hdrs, body = self._get(
            f"/__cad/asset?task={self._task_id}&file={glb_rel}",
            {"Accept-Encoding": "gzip"},
        )
        self.assertEqual(status, 200)
        self.assertIn("immutable", hdrs.get("cache-control", ""))
        self.assertEqual(hdrs.get("content-encoding"), "gzip")
        self.assertEqual(gzip.decompress(body), b"glTF" + b"\x00" * 100)

    def test_bootstrap_single_hop(self):
        status, _hdrs, body = self._get(
            f"/__cad/bootstrap?task={self._task_id}&file=demo.step&features=demo.%E7%89%B9%E5%BE%81%E8%AF%86%E5%88%AB.json"
        )
        self.assertEqual(status, 200)
        data = json.loads(body.decode("utf-8"))
        self.assertEqual(data["task"], self._task_id)
        self.assertIn("server", data)
        self.assertIn("catalog", data)
        self.assertIn("artifact", data)
        self.assertEqual(data["features"], {"code": 200, "features": []})


if __name__ == "__main__":
    unittest.main()
