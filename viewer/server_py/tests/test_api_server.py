"""Tests for the standalone CAD asset API core helpers & HTTP surface (server_py.api_server).

Covers the shared surface independent of OSS asset storage (tested in test_assets_api.py):
healthz / root metadata, removal of legacy /api/v1/jobs routes, unauthenticated access,
multipart form & STEP/features validation helpers, outbound stepUrl download guards
(scheme/userinfo checks, Content-Length & streaming caps, redirect validation), and
advertised viewer authority resolution.
"""

import http.client
import json
import os
import pathlib
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2]))

from server_py import api_server  # noqa: E402

_BOUNDARY = "----step-viewer-test-boundary-7d1f2a"
STEP_DOC = b"ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n"


def _multipart(*fields):
    """fields: (name, filename|None, data_bytes, content_type|None)."""
    chunks = []
    for name, filename, data, ctype in fields:
        chunks.append(f"--{_BOUNDARY}".encode())
        disposition = f'Content-Disposition: form-data; name="{name}"'
        if filename:
            disposition += f'; filename="{filename}"'
        chunks.append(disposition.encode())
        if ctype:
            chunks.append(f"Content-Type: {ctype}".encode())
        chunks.append(b"")
        chunks.append(data)
    chunks.append(f"--{_BOUNDARY}--".encode())
    chunks.append(b"")
    return b"\r\n".join(chunks)


class _StepHost(BaseHTTPRequestHandler):
    """A local stand-in for the business system's file host.

    HTTP/1.0 on purpose: with ``omit_length`` the response is close-delimited,
    which exercises the streaming size cap against a server withholding Content-Length.
    """

    protocol_version = "HTTP/1.0"
    payload = STEP_DOC
    status = 200
    location = ""
    content_disposition = ""
    omit_length = False
    seen: list = []

    @classmethod
    def reset(cls):
        cls.payload = STEP_DOC
        cls.status = 200
        cls.location = ""
        cls.content_disposition = ""
        cls.omit_length = False
        cls.seen = []

    def log_message(self, *args):
        pass

    def _respond(self, with_body):
        type(self).seen.append(f"{self.command} {self.path}")
        if type(self).location:
            self.send_response(302)
            self.send_header("location", type(self).location)
            self.send_header("content-length", "0")
            self.end_headers()
            return
        self.send_response(type(self).status)
        if type(self).status == 200:
            self.send_header("content-type", "application/octet-stream")
            if type(self).content_disposition:
                self.send_header("content-disposition", type(self).content_disposition)
            if not type(self).omit_length:
                self.send_header("content-length", str(len(type(self).payload)))
        else:
            self.send_header("content-length", "0")
        self.end_headers()
        if with_body:
            self.wfile.write(type(self).payload)

    def do_HEAD(self):
        self._respond(False)

    def do_GET(self):
        self._respond(True)


class ApiServerTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self._old_upload_root = os.environ.get("VIEWER_UPLOAD_ROOT")
        os.environ["VIEWER_UPLOAD_ROOT"] = self._tmp.name
        api_server._Ctx.viewer_base_url = ""
        api_server._Ctx.viewer_host = "127.0.0.1"
        api_server._Ctx.viewer_port = 3245
        api_server._Ctx.prewarm_url = "http://127.0.0.1:3245"
        self._old_url_timeout = api_server._Ctx.url_timeout
        self._old_max_upload = api_server._Ctx.max_upload_bytes
        api_server._Ctx.url_timeout = 5
        _StepHost.reset()
        self._file_host = api_server.ThreadingHTTPServer(("127.0.0.1", 0), _StepHost)
        threading.Thread(target=self._file_host.serve_forever, daemon=True).start()
        self._url_base = f"http://127.0.0.1:{self._file_host.server_address[1]}"
        self._server = api_server.ThreadingHTTPServer(("127.0.0.1", 0), api_server.Handler)
        self._port = self._server.server_address[1]
        threading.Thread(target=self._server.serve_forever, daemon=True).start()

    def tearDown(self):
        api_server._Ctx.url_timeout = self._old_url_timeout
        api_server._Ctx.max_upload_bytes = self._old_max_upload
        self._file_host.shutdown()
        self._file_host.server_close()
        self._server.shutdown()
        self._server.server_close()
        if self._old_upload_root is None:
            os.environ.pop("VIEWER_UPLOAD_ROOT", None)
        else:
            os.environ["VIEWER_UPLOAD_ROOT"] = self._old_upload_root
        self._tmp.cleanup()

    def _request(self, method, path, body=b"", headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self._port, timeout=10)
        conn.request(method, path, body=body, headers=dict(headers or {}))
        resp = conn.getresponse()
        data = resp.read()
        conn.close()
        return resp.status, data

    # --- health / open access / legacy jobs removed ---
    def test_healthz_is_open(self):
        status, data = self._request("GET", "/healthz")
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(data)["ok"])

    def test_root_describes_assets_only_and_open_access(self):
        status, root_data = self._request("GET", "/")
        self.assertEqual(status, 200)
        info = json.loads(root_data)
        self.assertEqual(info["auth"], "none")
        self.assertEqual(info["urlFetch"], "enabled")
        self.assertNotIn("statuses", info)
        for ep in info["endpoints"]:
            self.assertNotIn("/api/v1/jobs", ep)

        # Legacy Authorization headers are tolerated harmlessly.
        status, _ = self._request("GET", "/healthz", headers={"Authorization": "Bearer anything"})
        self.assertEqual(status, 200)

    def test_legacy_jobs_routes_return_404(self):
        for method, path in (
            ("POST", "/api/v1/jobs"),
            ("GET", "/api/v1/jobs/any-id"),
            ("POST", "/api/v1/jobs/any-id/features"),
        ):
            status, _ = self._request(method, path)
            self.assertEqual(status, 404, f"{method} {path} should be 404")

    # --- multipart & validation helpers (used by POST /api/v1/assets multipart) ---
    def test_parse_multipart_and_resolve_step_source(self):
        ctype = f"multipart/form-data; boundary={_BOUNDARY}"
        file_body = _multipart(
            ("step", "part.step", STEP_DOC, "application/octet-stream"),
            ("stepName", None, b"override.step", None),
        )
        fields = api_server._parse_multipart_form(file_body, ctype)
        src = api_server._resolve_step_source(fields)
        self.assertEqual(src["mode"], "file")
        self.assertEqual(src["name"], "part.step")
        self.assertEqual(src["data"], STEP_DOC)
        self.assertEqual(api_server._field_text(fields, "stepName"), "override.step")

        url_body = _multipart(("stepUrl", None, b"https://example.com/a.step", None))
        src_url = api_server._resolve_step_source(api_server._parse_multipart_form(url_body, ctype))
        self.assertEqual(src_url, {"mode": "url", "url": "https://example.com/a.step"})

        both_body = _multipart(
            ("step", "part.step", STEP_DOC, None),
            ("stepUrl", None, b"https://example.com/a.step", None),
        )
        with self.assertRaises(ValueError):
            api_server._resolve_step_source(api_server._parse_multipart_form(both_body, ctype))

        neither_body = _multipart(("features", None, b'{"code":200}', None))
        with self.assertRaises(ValueError):
            api_server._resolve_step_source(api_server._parse_multipart_form(neither_body, ctype))

        url_in_step_body = _multipart(("step", None, b"https://example.com/a.step", None))
        with self.assertRaises(ValueError):
            api_server._resolve_step_source(api_server._parse_multipart_form(url_in_step_body, ctype))

        with self.assertRaises(ValueError):
            api_server._parse_multipart_form(b"step=hello", "application/x-www-form-urlencoded")

    def test_validate_step_and_features_json(self):
        api_server._validate_step("part.step", STEP_DOC)
        api_server._validate_step("part.STP", STEP_DOC)
        with self.assertRaises(ValueError):
            api_server._validate_step("part.stl", STEP_DOC)
        with self.assertRaises(ValueError):
            api_server._validate_step("part.step", b"")

        api_server._validate_features_json(b'{"code":200}')
        # Leading UTF-8 BOM is tolerated.
        api_server._validate_features_json(b"\xef\xbb\xbf" + b'{"code":200}')
        with self.assertRaises(ValueError):
            api_server._validate_features_json(b"{not json")

    # --- stepUrl: validation, naming, download caps & redirects ---
    def test_url_landing_name_helper(self):
        oss = ("https://yhd-service-partfiltering.oss-cn-guangzhou.aliyuncs.com/parts/f8bce4db/"
               "0a31fd0647fa4299a8af7b2c8b87b5bd/3d/0a31fd0647fa4299a8af7b2c8b87b5bd.step")
        self.assertEqual(api_server._url_landing_name(oss, "", ""),
                         "0a31fd0647fa4299a8af7b2c8b87b5bd.step")
        self.assertEqual(api_server._url_landing_name(oss, "", "JTZH.01.01-03.step"),
                         "JTZH.01.01-03.step")
        self.assertEqual(api_server._url_landing_name("https://h/download", "from-header.step", ""),
                         "from-header.step")
        with self.assertRaises(api_server._UrlFetchError) as ctx:
            api_server._url_landing_name("https://h/download", "", "")
        self.assertEqual(ctx.exception.code, "url_name_unknown")

    def test_check_url_allows_any_http_or_https_host(self):
        self.assertEqual(
            api_server._check_url(
                "https://yhd-service-partfiltering.oss-cn-guangzhou.aliyuncs.com/"
                "parts/f8bce4db/0a31fd0647fa4299a8af7b2c8b87b5bd/3d/"
                "0a31fd0647fa4299a8af7b2c8b87b5bd.step"
            ),
            "yhd-service-partfiltering.oss-cn-guangzhou.aliyuncs.com",
        )
        self.assertEqual(
            api_server._check_url("http://10.5.6.10:8080/bucket/part.step?X-Amz-Signature=abc"),
            "10.5.6.10",
        )
        self.assertEqual(
            api_server._check_url("http://files.corp.local/part.step"),
            "files.corp.local",
        )

    def test_check_url_rejects_bad_scheme_and_userinfo(self):
        for url in ("file:///D:/secret.step", "ftp://127.0.0.1/part.step",
                    "http://user:pw@127.0.0.1/part.step"):
            with self.assertRaises(api_server._UrlFetchError) as ctx:
                api_server._check_url(url)
            self.assertTrue(ctx.exception.code.startswith("url_"), url)
        self.assertEqual(_StepHost.seen, [], "no request may leave the process for these")

    def test_download_step_success_and_name_resolution(self):
        _StepHost.content_disposition = 'attachment; filename="from-header.step"'
        path, name = api_server._download_step(f"{self._url_base}/download?sig=1", self._tmp.name, "")
        self.assertEqual(name, "from-header.step")
        with open(path, "rb") as handle:
            self.assertEqual(handle.read(), STEP_DOC)
        self.assertIn("GET /download?sig=1", _StepHost.seen)

        path2, name2 = api_server._download_step(
            f"{self._url_base}/download", self._tmp.name, "explicit.stp"
        )
        self.assertEqual(name2, "explicit.stp")
        self.assertTrue(os.path.isfile(path2))

    def test_download_step_remote_404_raises_http_error(self):
        _StepHost.status = 404
        with self.assertRaises(api_server._UrlFetchError) as ctx:
            api_server._download_step(f"{self._url_base}/missing.step", self._tmp.name, "")
        self.assertEqual(ctx.exception.code, "url_http_error")
        self.assertIn("404", str(ctx.exception))

    def test_download_step_oversize_rejected_before_body_read(self):
        api_server._Ctx.max_upload_bytes = 400
        _StepHost.payload = STEP_DOC * 10
        with self.assertRaises(api_server._UrlFetchError) as ctx:
            api_server._download_step(f"{self._url_base}/big.step", self._tmp.name, "")
        self.assertEqual(ctx.exception.code, "url_too_large")
        self.assertEqual(_StepHost.seen, ["GET /big.step"])
        self.assertEqual([n for n in os.listdir(self._tmp.name) if n.startswith(".tmp-fetch-")], [])

    def test_download_step_streaming_cap_when_length_is_withheld(self):
        api_server._Ctx.max_upload_bytes = 400
        _StepHost.omit_length = True
        _StepHost.payload = STEP_DOC * 10
        with self.assertRaises(api_server._UrlFetchError) as ctx:
            api_server._download_step(f"{self._url_base}/stream.step", self._tmp.name, "")
        self.assertEqual(ctx.exception.code, "url_too_large")
        self.assertEqual([n for n in os.listdir(self._tmp.name) if n.startswith(".tmp-fetch-")], [])

    def test_download_step_redirect_with_userinfo_is_refused(self):
        _StepHost.location = "http://user:pw@127.0.0.1/part.step"
        with self.assertRaises(api_server._UrlFetchError) as ctx:
            api_server._download_step(f"{self._url_base}/part.step", self._tmp.name, "")
        self.assertEqual(ctx.exception.code, "url_userinfo_not_allowed")

    # --- advertised viewer authority ---
    def test_viewer_authority_prefers_base_url(self):
        api_server._Ctx.viewer_base_url = "http://192.168.1.10:4321"
        self.assertEqual(api_server._viewer_authority(), "192.168.1.10:4321")
        api_server._Ctx.viewer_base_url = ""
        api_server._Ctx.viewer_host = "10.0.0.5"
        api_server._Ctx.viewer_port = 3456
        self.assertEqual(api_server._viewer_authority(), "10.0.0.5:3456")

    def test_handle_error_suppresses_client_disconnect_tracebacks(self):
        import contextlib
        import io
        from server_py import server as viewer_server

        for mod, server_cls in (
            (api_server, api_server._HighConcurrencyHTTPServer),
            (viewer_server, viewer_server._HighConcurrencyHTTPServer),
        ):
            srv = server_cls.__new__(server_cls)
            old_debug = mod._Ctx.debug
            try:
                mod._Ctx.debug = False
                for exc_cls in (ConnectionResetError, ConnectionAbortedError, BrokenPipeError):
                    buf = io.StringIO()
                    with contextlib.redirect_stderr(buf):
                        try:
                            raise exc_cls("peer closed")
                        except exc_cls:
                            srv.handle_error(None, ("127.0.0.1", 52654))
                    self.assertEqual(buf.getvalue(), "", f"{mod.__name__} leaked {exc_cls.__name__}")

                # Debug mode logs one concise line without a traceback.
                mod._Ctx.debug = True
                buf_dbg = io.StringIO()
                with contextlib.redirect_stderr(buf_dbg):
                    try:
                        raise ConnectionResetError("peer closed")
                    except ConnectionResetError:
                        srv.handle_error(None, ("127.0.0.1", 52654))
                self.assertIn("ConnectionResetError", buf_dbg.getvalue())
                self.assertNotIn("Traceback", buf_dbg.getvalue())

                # Real unexpected errors still print a traceback.
                mod._Ctx.debug = False
                buf_err = io.StringIO()
                with contextlib.redirect_stderr(buf_err):
                    try:
                        raise RuntimeError("unexpected boom")
                    except RuntimeError:
                        srv.handle_error(None, ("127.0.0.1", 52654))
                self.assertIn("RuntimeError: unexpected boom", buf_err.getvalue())
            finally:
                mod._Ctx.debug = old_debug

    def test_sanitize_build_error_strips_paths_and_wrappers(self):
        from server_py import asset_pipeline

        self.assertEqual(
            asset_pipeline.sanitize_build_error(
                r"failed to read STEP file: C:\Users\14418\AppData\Local\Temp\cad_asset_abc\model.step"
            ),
            "failed to read STEP file",
        )
        self.assertEqual(
            asset_pipeline.sanitize_build_error(
                "component c0 build failed at /tmp/cad_asset_xyz/part.step"
            ),
            "component c0 build failed",
        )
        self.assertEqual(
            asset_pipeline.sanitize_build_error(
                "cadgen worker timed out: worker did not answer within 600s"
            ),
            "STEP build timed out",
        )
        self.assertEqual(
            asset_pipeline.sanitize_build_error(
                "connection refused", error_code="viewer_unreachable"
            ),
            "viewer backend unreachable",
        )


if __name__ == "__main__":
    unittest.main()
