"""Zero-dependency Aliyun OSS object storage client for CAD render assets.

Uses only Python's standard library (HMAC-SHA1 OSS V1 signing + urllib) so it
works across local Windows conda environments and Linux ECS virtualenvs without
installing third-party SDKs.

OSS layout under ``<prefix>`` (e.g. ``cad-viewer-dev``):
  <prefix>/assets/<key>/source.step.gz
  <prefix>/assets/<key>/pkg/<schemaTag>/components/<cid>.glb  (Content-Encoding: gzip)
  <prefix>/assets/<key>/pkg/<schemaTag>/assembly.json         (uploaded LAST as commit marker)
  <prefix>/assets/<key>/features/<scope>.json
"""

from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import email.utils
import gzip
import hashlib
import hmac
import http.client
import ipaddress
import json
import os
import re
import socket
import ssl
import threading
import time
import urllib.parse

_ASSET_KEY_RE = re.compile(r"^[a-zA-Z0-9_-]{8,128}$")
_SCHEMA_TAG_RE = re.compile(r"^[a-zA-Z0-9._-]{1,64}$")
_SCOPE_RE = re.compile(r"^[a-zA-Z0-9._-]{1,64}$")

IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable"
FEATURES_CACHE_CONTROL = "public, max-age=300"


class OssError(RuntimeError):
    """Raised when an Aliyun OSS HTTP call fails unexpectedly."""

    def __init__(self, message: str, *, status: int = 0, body: str = ""):
        super().__init__(message)
        self.status = int(status or 0)
        self.body = body


def validate_asset_key(asset_key: str) -> str:
    key = str(asset_key or "").strip()
    if not _ASSET_KEY_RE.match(key):
        raise ValueError(f"Invalid asset key: {asset_key!r}")
    return key


def validate_schema_tag(schema_tag: str) -> str:
    tag = str(schema_tag or "").strip()
    if not _SCHEMA_TAG_RE.match(tag) or ".." in tag:
        raise ValueError(f"Invalid schema tag: {schema_tag!r}")
    return tag


def validate_feature_scope(scope: str) -> str:
    cleaned = str(scope or "").strip()
    if not _SCOPE_RE.match(cleaned) or ".." in cleaned:
        raise ValueError(f"Invalid feature scope: {scope!r}")
    return cleaned


def _parse_bool(value, default: bool = False) -> bool:
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    text = str(value).strip().lower()
    if text in {"1", "true", "yes", "on"}:
        return True
    if text in {"0", "false", "no", "off"}:
        return False
    return default


def _is_ip_or_localhost(hostname: str) -> bool:
    host = (hostname or "").strip().lower()
    if not host or host == "localhost":
        return True
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        return False


def _normalize_prefix(prefix: str) -> str:
    cleaned = "/".join(part for part in str(prefix or "").replace("\\", "/").split("/") if part and part != ".")
    if ".." in cleaned.split("/"):
        raise ValueError(f"Invalid OSS prefix: {prefix!r}")
    return cleaned


@dataclass(frozen=True)
class OssConfig:
    bucket: str
    endpoint: str
    access_key_id: str
    access_key_secret: str
    region: str = ""
    endpoint_internal: str = ""
    use_internal: bool = False
    prefix: str = ""
    timeout_seconds: float = 30.0
    path_style: bool | None = None

    @property
    def normalized_prefix(self) -> str:
        return _normalize_prefix(self.prefix)

    @property
    def active_endpoint(self) -> str:
        if self.use_internal and self.endpoint_internal.strip():
            return self.endpoint_internal.strip()
        return self.endpoint.strip()

    @property
    def public_endpoint(self) -> str:
        return self.endpoint.strip()

    def _effective_path_style(self, endpoint_url: str) -> bool:
        if self.path_style is not None:
            return bool(self.path_style)
        parsed = urllib.parse.urlparse(endpoint_url)
        return _is_ip_or_localhost(parsed.hostname or "")

    def build_endpoint_base_url(self, endpoint_url: str) -> str:
        parsed = urllib.parse.urlparse(endpoint_url.strip())
        scheme = parsed.scheme or "https"
        netloc = parsed.netloc or parsed.path.strip("/")
        if not netloc:
            raise ValueError(f"Invalid OSS endpoint: {endpoint_url!r}")
        if self._effective_path_style(endpoint_url):
            return f"{scheme}://{netloc}/{self.bucket}"
        bucket_prefix = f"{self.bucket}."
        if netloc.lower().startswith(bucket_prefix.lower()):
            return f"{scheme}://{netloc}"
        return f"{scheme}://{self.bucket}.{netloc}"

    @property
    def public_base_url(self) -> str:
        base = self.build_endpoint_base_url(self.public_endpoint)
        pref = self.normalized_prefix
        return f"{base}/{pref}" if pref else base


def _default_config_candidates() -> list[str]:
    here = os.path.dirname(os.path.abspath(__file__))
    repo_root = os.path.abspath(os.path.join(here, "..", ".."))
    candidates = [
        os.path.join(repo_root, "secrets", "oss.json"),
        os.path.abspath(os.path.join(os.getcwd(), "secrets", "oss.json")),
    ]
    seen: set[str] = set()
    unique: list[str] = []
    for path in candidates:
        norm = os.path.normcase(os.path.abspath(path))
        if norm not in seen:
            seen.add(norm)
            unique.append(path)
    return unique


def load_oss_config(config_file: str | None = None) -> OssConfig | None:
    """Load OSS configuration from JSON file + environment overrides.

    Returns ``None`` if OSS is explicitly disabled or not configured.
    """
    enabled_env = os.environ.get("VIEWER_OSS_ENABLED")
    if enabled_env is not None and not _parse_bool(enabled_env, default=True):
        return None

    raw: dict = {}
    chosen_file = (config_file or os.environ.get("VIEWER_OSS_CONFIG_FILE") or "").strip()
    if chosen_file:
        with open(chosen_file, "r", encoding="utf-8") as handle:
            loaded = json.load(handle)
        if not isinstance(loaded, dict):
            raise ValueError(f"OSS config must be a JSON object: {chosen_file}")
        raw.update(loaded)
    else:
        for candidate in _default_config_candidates():
            if os.path.isfile(candidate):
                with open(candidate, "r", encoding="utf-8") as handle:
                    loaded = json.load(handle)
                if isinstance(loaded, dict):
                    raw.update(loaded)
                break

    bucket = (os.environ.get("VIEWER_OSS_BUCKET") or str(raw.get("bucket") or "")).strip()
    endpoint = (os.environ.get("VIEWER_OSS_ENDPOINT") or str(raw.get("endpoint") or "")).strip()
    endpoint_internal = (
        os.environ.get("VIEWER_OSS_ENDPOINT_INTERNAL")
        or str(raw.get("endpoint_internal") or "")
    ).strip()
    ak = (
        os.environ.get("VIEWER_OSS_ACCESS_KEY_ID")
        or str(raw.get("access_key_id") or "")
    ).strip()
    sk = (
        os.environ.get("VIEWER_OSS_ACCESS_KEY_SECRET")
        or str(raw.get("access_key_secret") or "")
    ).strip()
    region = (os.environ.get("VIEWER_OSS_REGION") or str(raw.get("region") or "")).strip()
    prefix = (
        os.environ["VIEWER_OSS_PREFIX"]
        if "VIEWER_OSS_PREFIX" in os.environ
        else str(raw.get("prefix") or "")
    )
    use_internal = _parse_bool(
        os.environ.get("VIEWER_OSS_USE_INTERNAL"),
        default=_parse_bool(raw.get("use_internal"), default=False),
    )
    timeout_raw = os.environ.get("VIEWER_OSS_TIMEOUT_SECONDS") or raw.get("timeout_seconds") or 30.0
    path_style_val = raw.get("path_style")
    if "VIEWER_OSS_PATH_STYLE" in os.environ:
        path_style_val = _parse_bool(os.environ.get("VIEWER_OSS_PATH_STYLE"), default=False)
    elif path_style_val is not None:
        path_style_val = _parse_bool(path_style_val, default=False)

    if not (bucket and endpoint and ak and sk):
        return None

    return OssConfig(
        bucket=bucket,
        region=region,
        endpoint=endpoint,
        endpoint_internal=endpoint_internal,
        use_internal=use_internal,
        access_key_id=ak,
        access_key_secret=sk,
        prefix=_normalize_prefix(prefix),
        timeout_seconds=max(2.0, float(timeout_raw)),
        path_style=path_style_val,
    )


class OssObjectStore:
    """Thin, thread-safe Aliyun OSS client for render packages and source STEPs."""

    def __init__(self, config: OssConfig, *, max_retries: int = 3):
        self.config = config
        self.max_retries = max(1, int(max_retries))
        self._local = threading.local()
        self._ssl_ctx = ssl.create_default_context()

    def _get_conn(self, scheme: str, host: str, port: int) -> tuple[http.client.HTTPConnection, bool]:
        key = (scheme, host, port)
        cached_key = getattr(self._local, "conn_key", None)
        conn = getattr(self._local, "conn", None)
        if conn is not None and cached_key == key and conn.sock is not None:
            return conn, True
        self._drop_conn()
        if scheme == "https":
            conn = http.client.HTTPSConnection(
                host,
                port,
                timeout=self.config.timeout_seconds,
                context=self._ssl_ctx,
            )
        else:
            conn = http.client.HTTPConnection(
                host,
                port,
                timeout=self.config.timeout_seconds,
            )
        self._local.conn_key = key
        self._local.conn = conn
        return conn, False

    def _drop_conn(self) -> None:
        conn = getattr(self._local, "conn", None)
        self._local.conn = None
        self._local.conn_key = None
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass

    @property
    def public_base_url(self) -> str:
        return self.config.public_base_url

    def object_key(self, *parts: str) -> str:
        cleaned_parts: list[str] = []
        pref = self.config.normalized_prefix
        if pref:
            cleaned_parts.append(pref)
        for part in parts:
            norm = str(part or "").replace("\\", "/").strip("/")
            if not norm:
                continue
            segs = [seg for seg in norm.split("/") if seg and seg != "."]
            if any(seg == ".." for seg in segs):
                raise ValueError(f"Unsafe object key segment: {part!r}")
            cleaned_parts.extend(segs)
        if not cleaned_parts:
            raise ValueError("Object key must not be empty")
        return "/".join(cleaned_parts)

    def source_step_object_key(self, asset_key: str) -> str:
        key = validate_asset_key(asset_key)
        return self.object_key("assets", key, "source.step.gz")

    def assembly_object_key(self, asset_key: str, schema_tag: str) -> str:
        key = validate_asset_key(asset_key)
        tag = validate_schema_tag(schema_tag)
        return self.object_key("assets", key, "pkg", tag, "assembly.json")

    def component_object_key(self, asset_key: str, schema_tag: str, rel_path: str) -> str:
        key = validate_asset_key(asset_key)
        tag = validate_schema_tag(schema_tag)
        return self.object_key("assets", key, "pkg", tag, rel_path)

    def feature_object_key(self, asset_key: str, scope: str) -> str:
        key = validate_asset_key(asset_key)
        sc = validate_feature_scope(scope)
        return self.object_key("assets", key, "features", f"{sc}.json")

    def public_package_base_url(self, asset_key: str, schema_tag: str) -> str:
        key = validate_asset_key(asset_key)
        tag = validate_schema_tag(schema_tag)
        return f"{self.public_base_url}/assets/{key}/pkg/{tag}"

    def public_feature_url(self, asset_key: str, scope: str) -> str:
        key = validate_asset_key(asset_key)
        sc = validate_feature_scope(scope)
        return f"{self.public_base_url}/assets/{key}/features/{sc}.json"

    def _object_url(self, object_key: str, *, use_public: bool = False) -> str:
        endpoint = self.config.public_endpoint if use_public else self.config.active_endpoint
        base = self.config.build_endpoint_base_url(endpoint)
        quoted = urllib.parse.quote(object_key.lstrip("/"), safe="/-_.~")
        return f"{base}/{quoted}"

    def _sign_headers(
        self,
        method: str,
        object_key: str,
        *,
        content_md5: str = "",
        content_type: str = "",
        extra_headers: dict[str, str] | None = None,
    ) -> dict[str, str]:
        date_str = email.utils.formatdate(usegmt=True)
        headers: dict[str, str] = {"Date": date_str}
        if content_md5:
            headers["Content-MD5"] = content_md5
        if content_type:
            headers["Content-Type"] = content_type
        oss_headers: list[tuple[str, str]] = []
        for k, v in (extra_headers or {}).items():
            headers[k] = v
            lk = k.lower().strip()
            if lk.startswith("x-oss-"):
                oss_headers.append((lk, str(v).strip()))
        oss_headers.sort(key=lambda item: item[0])
        canon_oss = "".join(f"{k}:{v}\n" for k, v in oss_headers)
        canon_res = f"/{self.config.bucket}/{object_key.lstrip('/')}"
        string_to_sign = f"{method.upper()}\n{content_md5}\n{content_type}\n{date_str}\n{canon_oss}{canon_res}"
        sig = base64.b64encode(
            hmac.new(
                self.config.access_key_secret.encode("utf-8"),
                string_to_sign.encode("utf-8"),
                hashlib.sha1,
            ).digest()
        ).decode("ascii")
        headers["Authorization"] = f"OSS {self.config.access_key_id}:{sig}"
        return headers

    def _request(
        self,
        method: str,
        object_key: str,
        *,
        data: bytes | None = None,
        content_type: str = "",
        extra_headers: dict[str, str] | None = None,
        allow_404: bool = False,
    ) -> tuple[int, dict[str, str], bytes]:
        url = self._object_url(object_key, use_public=False)
        parsed = urllib.parse.urlsplit(url)
        scheme = (parsed.scheme or "https").lower()
        host = parsed.hostname or ""
        port = parsed.port or (443 if scheme == "https" else 80)
        path_and_query = parsed.path or "/"
        if parsed.query:
            path_and_query = f"{path_and_query}?{parsed.query}"

        method_upper = method.upper()
        content_md5 = ""
        if data is not None:
            content_md5 = base64.b64encode(hashlib.md5(data).digest()).decode("ascii")

        last_exc: Exception | None = None
        stale_reconnected = False
        attempt = 0
        while attempt < self.max_retries:
            headers = self._sign_headers(
                method_upper,
                object_key,
                content_md5=content_md5,
                content_type=content_type,
                extra_headers=extra_headers,
            )
            headers["Host"] = parsed.netloc
            headers["Connection"] = "keep-alive"
            if data is not None:
                headers["Content-Length"] = str(len(data))
            elif method_upper in ("PUT", "POST"):
                headers["Content-Length"] = "0"

            conn, reused = self._get_conn(scheme, host, port)
            try:
                conn.request(method_upper, path_and_query, body=data, headers=headers)
                resp = conn.getresponse()
                status = int(resp.status)
                resp_headers = {k.lower(): v for k, v in resp.getheaders()}
                body = resp.read()
                if method_upper == "HEAD":
                    body = b""
                if resp.will_close or resp_headers.get("connection", "").lower() == "close":
                    self._drop_conn()
            except (http.client.HTTPException, TimeoutError, socket.timeout, ConnectionError, OSError) as exc:
                self._drop_conn()
                # Reused keep-alive socket may have been closed while idle; reconnect immediately once.
                if reused and not stale_reconnected:
                    stale_reconnected = True
                    continue
                last_exc = exc
                if attempt + 1 < self.max_retries:
                    time.sleep(0.2 * (attempt + 1))
                    attempt += 1
                    continue
                raise OssError(f"OSS {method} {object_key} network error: {exc}") from exc

            if 200 <= status < 300:
                return status, resp_headers, body
            if allow_404 and status == 404:
                return 404, {}, b""
            err_body = body.decode("utf-8", errors="replace")[:500]
            if 500 <= status < 600 and attempt + 1 < self.max_retries:
                last_exc = OssError(
                    f"OSS {method} {object_key} failed with HTTP {status}",
                    status=status,
                    body=err_body,
                )
                time.sleep(0.2 * (attempt + 1))
                attempt += 1
                continue
            raise OssError(
                f"OSS {method} {object_key} failed with HTTP {status}: {err_body}",
                status=status,
                body=err_body,
            )

        raise OssError(f"OSS {method} {object_key} failed after retries: {last_exc}")

    def head(self, object_key: str) -> dict[str, str] | None:
        status, headers, _ = self._request("HEAD", object_key, allow_404=True)
        if status == 404:
            return None
        return headers

    def exists(self, object_key: str) -> bool:
        return self.head(object_key) is not None

    def put_bytes(
        self,
        object_key: str,
        data: bytes,
        *,
        content_type: str = "application/octet-stream",
        content_encoding: str | None = None,
        cache_control: str | None = None,
        extra_headers: dict[str, str] | None = None,
    ) -> dict:
        headers = dict(extra_headers or {})
        if content_encoding:
            headers["Content-Encoding"] = content_encoding
        if cache_control:
            headers["Cache-Control"] = cache_control
        status, resp_headers, _ = self._request(
            "PUT",
            object_key,
            data=data,
            content_type=content_type,
            extra_headers=headers,
        )
        return {
            "status": status,
            "objectKey": object_key,
            "bytes": len(data),
            "etag": resp_headers.get("etag", "").strip('"'),
        }

    def get_bytes(self, object_key: str) -> bytes | None:
        status, _, body = self._request("GET", object_key, allow_404=True)
        if status == 404:
            return None
        return body

    def delete(self, object_key: str) -> bool:
        status, _, _ = self._request("DELETE", object_key, allow_404=True)
        return status != 404

    def upload_source_step(
        self,
        asset_key: str,
        step_bytes: bytes,
        *,
        skip_if_exists: bool = True,
    ) -> dict:
        obj_key = self.source_step_object_key(asset_key)
        if skip_if_exists and self.exists(obj_key):
            return {
                "objectKey": obj_key,
                "rawBytes": len(step_bytes),
                "gzBytes": 0,
                "skipped": True,
            }
        gz_bytes = gzip.compress(step_bytes, compresslevel=6, mtime=0)
        self.put_bytes(
            obj_key,
            gz_bytes,
            content_type="application/gzip",
            cache_control=IMMUTABLE_CACHE_CONTROL,
        )
        return {
            "objectKey": obj_key,
            "rawBytes": len(step_bytes),
            "gzBytes": len(gz_bytes),
            "skipped": False,
        }

    def download_source_step(self, asset_key: str) -> bytes | None:
        obj_key = self.source_step_object_key(asset_key)
        gz_bytes = self.get_bytes(obj_key)
        if gz_bytes is None:
            return None
        return gzip.decompress(gz_bytes)

    def package_exists(self, asset_key: str, schema_tag: str) -> bool:
        return self.exists(self.assembly_object_key(asset_key, schema_tag))

    def upload_render_package(
        self,
        asset_key: str,
        schema_tag: str,
        package_dir: str,
    ) -> dict:
        """Upload all component GLBs (gzipped) first, then assembly.json last."""
        key = validate_asset_key(asset_key)
        tag = validate_schema_tag(schema_tag)
        pkg_root = os.path.abspath(package_dir)
        assembly_path = os.path.join(pkg_root, "assembly.json")
        if not os.path.isfile(assembly_path):
            raise FileNotFoundError(f"assembly.json not found in {pkg_root}")

        with open(assembly_path, "rb") as handle:
            assembly_bytes = handle.read()
        desc = json.loads(assembly_bytes.decode("utf-8"))
        if not isinstance(desc, dict) or desc.get("kind") != "assembly-package":
            raise ValueError(f"Invalid assembly.json in {pkg_root}")
        components = desc.get("components")
        if not isinstance(components, dict) or not components:
            raise ValueError(f"assembly.json has no components in {pkg_root}")

        upload_items: list[tuple[str, str]] = []
        seen_rels: set[str] = set()
        for comp in components.values():
            if not isinstance(comp, dict):
                continue
            rel = str(comp.get("glb") or "").replace("\\", "/").strip().lstrip("/")
            if not rel or rel in seen_rels:
                continue
            glb_abs = os.path.normpath(os.path.join(pkg_root, rel))
            if os.path.commonpath([pkg_root, glb_abs]) != pkg_root or not os.path.isfile(glb_abs):
                raise FileNotFoundError(f"Component GLB missing or outside package: {rel}")
            seen_rels.add(rel)
            upload_items.append((rel, glb_abs))

        if not upload_items:
            raise ValueError(f"No valid component GLBs listed in {assembly_path}")

        def _upload_one(item: tuple[str, str]) -> tuple[int, int]:
            rel, glb_abs = item
            raw_size = os.path.getsize(glb_abs)
            gz_path = f"{glb_abs}.gz"
            if os.path.isfile(gz_path):
                with open(gz_path, "rb") as handle:
                    gz_bytes = handle.read()
            else:
                with open(glb_abs, "rb") as handle:
                    raw_bytes = handle.read()
                gz_bytes = gzip.compress(raw_bytes, compresslevel=6, mtime=0)
            comp_key = self.component_object_key(key, tag, rel)
            self.put_bytes(
                comp_key,
                gz_bytes,
                content_type="model/gltf-binary",
                content_encoding="gzip",
                cache_control=IMMUTABLE_CACHE_CONTROL,
            )
            return raw_size, len(gz_bytes)

        total_glb_bytes = 0
        total_glb_gz_bytes = 0
        if len(upload_items) == 1:
            raw_sz, gz_sz = _upload_one(upload_items[0])
            total_glb_bytes += raw_sz
            total_glb_gz_bytes += gz_sz
        else:
            max_workers = min(4, len(upload_items))
            with ThreadPoolExecutor(max_workers=max_workers) as pool:
                for raw_sz, gz_sz in pool.map(_upload_one, upload_items):
                    total_glb_bytes += raw_sz
                    total_glb_gz_bytes += gz_sz

        # Commit marker: upload assembly.json ONLY AFTER every component GLB succeeded.
        asm_key = self.assembly_object_key(key, tag)
        self.put_bytes(
            asm_key,
            assembly_bytes,
            content_type="application/json; charset=utf-8",
            cache_control=IMMUTABLE_CACHE_CONTROL,
        )
        return {
            "assetKey": key,
            "schemaTag": tag,
            "assemblyObjectKey": asm_key,
            "packageBaseUrl": self.public_package_base_url(key, tag),
            "componentCount": len(upload_items),
            "glbBytes": total_glb_bytes,
            "glbGzBytes": total_glb_gz_bytes,
        }

    def upload_features(
        self,
        asset_key: str,
        scope: str,
        payload: dict | list | bytes,
    ) -> dict:
        key = validate_asset_key(asset_key)
        sc = validate_feature_scope(scope)
        if isinstance(payload, bytes):
            raw = payload
        else:
            raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        obj_key = self.feature_object_key(key, sc)
        self.put_bytes(
            obj_key,
            raw,
            content_type="application/json; charset=utf-8",
            cache_control=FEATURES_CACHE_CONTROL,
        )
        return {
            "assetKey": key,
            "scope": sc,
            "objectKey": obj_key,
            "url": self.public_feature_url(key, sc),
            "bytes": len(raw),
        }


_DEFAULT_STORE_LOCK = threading.Lock()
_DEFAULT_STORE_LOADED = False
_DEFAULT_STORE: OssObjectStore | None = None


def get_default_object_store() -> OssObjectStore | None:
    global _DEFAULT_STORE_LOADED, _DEFAULT_STORE
    with _DEFAULT_STORE_LOCK:
        if not _DEFAULT_STORE_LOADED:
            cfg = load_oss_config()
            _DEFAULT_STORE = OssObjectStore(cfg) if cfg is not None else None
            _DEFAULT_STORE_LOADED = True
        return _DEFAULT_STORE


def reset_default_object_store() -> None:
    global _DEFAULT_STORE_LOADED, _DEFAULT_STORE
    with _DEFAULT_STORE_LOCK:
        _DEFAULT_STORE_LOADED = False
        _DEFAULT_STORE = None
