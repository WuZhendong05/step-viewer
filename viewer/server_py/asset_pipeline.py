"""Shared isolated-build + OSS-upload pipeline for v2 CAD render assets.

Used by ``server_py.server`` (which owns the single warm OCCT worker pool) to
serve both background prewarm triggers from ``api_server.py`` (``claim=1``) and
cold-path browser 404 lazy rebuilds from ``source.step.gz`` on OSS.

Every build runs inside a fresh 1-file temporary ``--repo-root`` directory so
``cadgen.step_artifact`` never scans unrelated files, and the temp directory is
deleted immediately after upload to OSS (zero local disk accumulation).
"""

from __future__ import annotations

import json
import os
import re
import secrets
import shutil
import sys
import tempfile
import time

from cadgen._internal.glb_topology import STEP_TOPOLOGY_SCHEMA_VERSION
from cadgen._internal.package_freshness import ASSEMBLY_PACKAGE_SCHEMA_VERSION

from . import asset_store as asset_store_mod
from . import backend as backend_mod
from . import cadgen_bridge
from . import object_store as object_store_mod
from . import scanner
from . import timing as timing_mod


_WINDOWS_PATH_RE = re.compile(r"[A-Za-z]:[\\/][^\s\"'`,;:)\]}>]+")
_UNC_PATH_RE = re.compile(r"\\\\[^\s\"'`,;:)\]}>]+")
_UNIX_PATH_RE = re.compile(
    r"(?<![A-Za-z0-9_])/(?:tmp|var|home|root|Users|opt|etc|srv|mnt|data|app|private)(?:/[^\s\"'`,;:)\]}>]*)+"
)
_TEMP_DIR_TOKEN_RE = re.compile(r"\bcad_asset_[^\s\"'`,;:)\]}>]+")
_KNOWN_CODE_PREFIX_RE = re.compile(
    r"^(?:build_failed|asset_build_error|viewer_http_error|viewer_unreachable|source_not_found)\s*:\s*",
    re.IGNORECASE,
)

_DEFAULT_ERROR_MESSAGES = {
    "build_failed": "STEP render artifact build failed",
    "asset_build_error": "asset build failed",
    "viewer_http_error": "viewer backend build failed",
    "viewer_unreachable": "viewer backend unreachable",
    "source_not_found": "asset source not found",
}


def sanitize_build_error(raw_error: str, *, error_code: str = "build_failed") -> str:
    """Return a caller-safe, single-line error summary without host paths or raw JSON."""
    code = str(error_code or "build_failed").strip() or "build_failed"
    fallback = _DEFAULT_ERROR_MESSAGES.get(code, "asset build failed")
    text = str(raw_error or "").strip()
    if not text:
        return fallback

    # Unwrap accidental nested JSON error payloads (e.g. legacy HTTP 500 wrappers).
    json_start = text.find("{")
    json_end = text.rfind("}")
    if json_start != -1 and json_end > json_start:
        try:
            nested = json.loads(text[json_start : json_end + 1])
            if isinstance(nested, dict):
                nested_code = str(nested.get("errorCode") or "").strip()
                nested_err = str(nested.get("error") or "").strip()
                if nested_code:
                    code = nested_code
                    fallback = _DEFAULT_ERROR_MESSAGES.get(code, fallback)
                if nested_err:
                    text = nested_err
        except ValueError:
            pass

    # Strip repeated internal error-code prefixes (e.g. DB "build_failed: ...").
    while True:
        stripped = _KNOWN_CODE_PREFIX_RE.sub("", text, count=1).strip()
        if stripped == text:
            break
        text = stripped

    low = text.lower()
    if (
        "failed to read step file" in low
        or "step file does not exist" in low
        or "expected a step/stp file" in low
    ):
        return "failed to read STEP file"
    if "timed out" in low or "timeout" in low:
        return "STEP build timed out"
    if code == "viewer_unreachable":
        return "viewer backend unreachable"
    if "assembly.json" in low or "component glb missing" in low:
        return "invalid render package output"
    if low.startswith("oss ") or "osserror" in low:
        return "object storage error"
    if "viewer asset-ensure http" in low:
        return "viewer backend build failed"

    cleaned = _WINDOWS_PATH_RE.sub("", text)
    cleaned = _UNC_PATH_RE.sub("", cleaned)
    cleaned = _UNIX_PATH_RE.sub("", cleaned)
    cleaned = _TEMP_DIR_TOKEN_RE.sub("", cleaned)
    cleaned = " ".join(cleaned.split()).strip(" :;,-")
    cleaned = re.sub(r"\s+(?:in|at|for)$", "", cleaned, flags=re.IGNORECASE).strip(" :;,-")
    if not cleaned:
        return fallback
    return cleaned[:200]


def current_schema_tag() -> str:
    inline_flag = (
        "1"
        if str(os.environ.get("CADGEN_INLINE_ENTITY_IDS", "1")).strip().lower()
        not in {"0", "false", "no"}
        else "0"
    )
    return f"v{ASSEMBLY_PACKAGE_SCHEMA_VERSION}_t{STEP_TOPOLOGY_SCHEMA_VERSION}_e{inline_flag}"


def handoff_dir() -> str:
    return os.path.join(tempfile.gettempdir(), "cad_asset_handoff")


def stage_handoff_step(asset_key: str, step_bytes: bytes) -> str:
    """Write STEP bytes to a private same-host handoff dir so server.py skips
    re-downloading source.step.gz from OSS during hot builds."""
    key = object_store_mod.validate_asset_key(asset_key)
    root = handoff_dir()
    os.makedirs(root, exist_ok=True)
    path = os.path.join(root, f"{key}_{secrets.token_hex(6)}.step")
    with open(path, "wb") as handle:
        handle.write(step_bytes)
    return path


def _safe_handoff_path(local_step_path: str) -> str:
    raw = str(local_step_path or "").strip()
    if not raw:
        return ""
    try:
        root_real = os.path.realpath(handoff_dir())
        target_real = os.path.realpath(raw)
        if os.path.commonpath([root_real, target_real]) != root_real:
            return ""
        if target_real == root_real or not target_real.lower().endswith(".step"):
            return ""
        return target_real
    except (ValueError, OSError):
        return ""


def consume_handoff_step(local_step_path: str) -> bytes | None:
    """Read and delete a validated same-host handoff STEP file, or return None."""
    safe_path = _safe_handoff_path(local_step_path)
    if not safe_path or not os.path.isfile(safe_path):
        return None
    try:
        with open(safe_path, "rb") as handle:
            data = handle.read()
        return data if data else None
    except OSError:
        return None
    finally:
        try:
            os.unlink(safe_path)
        except OSError:
            pass


def cleanup_handoff_step(local_step_path: str) -> None:
    safe_path = _safe_handoff_path(local_step_path)
    if not safe_path:
        return
    try:
        os.unlink(safe_path)
    except OSError:
        pass


def resolve_asset_status(
    asset_key: str,
    *,
    obj_store: object_store_mod.OssObjectStore,
    store: asset_store_mod.AssetStoreBase,
) -> tuple[str, dict | None]:
    """Resolve current asset status (ready | building | failed | stale | not_found).

    Self-heals metadata DB against OSS when a package already exists for the current
    ``schemaTag`` (e.g., built by another worker or after DB reset).
    """
    key = object_store_mod.validate_asset_key(asset_key)
    schema_tag = current_schema_tag()
    package_base_url = obj_store.public_package_base_url(key, schema_tag)
    rec = store.get(key)
    if rec and rec.get("status") == "ready" and rec.get("schemaTag") == schema_tag:
        return "ready", rec
    if rec and store.is_actively_building(rec) and rec.get("schemaTag") == schema_tag:
        return "building", rec
    if obj_store.package_exists(key, schema_tag):
        healed = store.mark_ready(
            key,
            schema_tag=schema_tag,
            file_name=(rec or {}).get("fileName", ""),
            oss_url=package_base_url,
            step_bytes=int((rec or {}).get("stepBytes") or 0),
            glb_gz_bytes=int((rec or {}).get("glbGzBytes") or 0),
        )
        return "ready", healed
    if rec and rec.get("status") == "failed" and rec.get("schemaTag") == schema_tag:
        return "failed", rec
    if rec is None:
        if obj_store.exists(obj_store.source_step_object_key(key)):
            now = time.time()
            return "stale", {
                "id": 0,
                "key": key,
                "status": "stale",
                "isDedup": False,
                "schemaTag": "",
                "fileName": "",
                "ossUrl": package_base_url,
                "stepBytes": 0,
                "glbGzBytes": 0,
                "buildMs": 0,
                "errorMsg": "",
                "createdAt": now,
                "updatedAt": now,
            }
        return "not_found", None
    if rec.get("status") == "ready" or obj_store.exists(obj_store.source_step_object_key(key)):
        return "stale", rec
    return str(rec.get("status") or "failed"), rec


def ensure_asset_package(
    asset_key: str,
    *,
    obj_store: object_store_mod.OssObjectStore,
    store: asset_store_mod.AssetStoreBase,
    file_name: str = "",
    local_step_path: str = "",
    priority: int = 0,
    claim: bool = False,
    stale_building_seconds: float = 120.0,
    runner=None,
) -> dict:
    """Ensure ``pkg/<schemaTag>/assembly.json`` exists on OSS for ``asset_key``.

    Returns a dict with ``ok``, ``key``, ``status`` (``ready`` | ``building`` |
    ``not_found`` | ``failed``), ``schemaTag``, and ``packageBaseUrl``.
    """
    key = object_store_mod.validate_asset_key(asset_key)
    schema_tag = current_schema_tag()
    package_base_url = obj_store.public_package_base_url(key, schema_tag)

    def _try_ready_from_oss() -> dict | None:
        if not obj_store.package_exists(key, schema_tag):
            return None
        rec = store.get(key)
        if not rec or rec.get("status") != "ready" or rec.get("schemaTag") != schema_tag:
            store.mark_ready(
                key,
                schema_tag=schema_tag,
                file_name=file_name or (rec or {}).get("fileName", ""),
                oss_url=package_base_url,
                step_bytes=int((rec or {}).get("stepBytes") or 0),
                glb_gz_bytes=int((rec or {}).get("glbGzBytes") or 0),
            )
        return {
            "ok": True,
            "key": key,
            "status": "ready",
            "schemaTag": schema_tag,
            "packageBaseUrl": package_base_url,
            "rebuilt": False,
        }

    # Fast lock-free check: already published on OSS for current schemaTag.
    ready_res = _try_ready_from_oss()
    if ready_res is not None:
        return ready_res

    lock = store.key_lock(key)
    if claim:
        lock.acquire()
    elif not lock.acquire(blocking=False):
        return {
            "ok": True,
            "key": key,
            "status": "building",
            "schemaTag": schema_tag,
            "packageBaseUrl": package_base_url,
            "rebuilt": False,
        }

    try:
        # Double-check after acquiring lock in case another worker just finished.
        ready_res = _try_ready_from_oss()
        if ready_res is not None:
            return ready_res

        rec = store.get(key)
        if (
            not claim
            and store.is_actively_building(rec, stale_after_seconds=stale_building_seconds)
            and (rec or {}).get("schemaTag") == schema_tag
        ):
            return {
                "ok": True,
                "key": key,
                "status": "building",
                "schemaTag": schema_tag,
                "packageBaseUrl": package_base_url,
                "rebuilt": False,
            }

        t0 = time.perf_counter()
        step_bytes = consume_handoff_step(local_step_path)
        fetch_source = "local" if step_bytes is not None else "oss"
        if step_bytes is None:
            step_bytes = obj_store.download_source_step(key)
        if step_bytes is None:
            return {
                "ok": False,
                "key": key,
                "status": "not_found",
                "schemaTag": schema_tag,
                "errorCode": "source_not_found",
                "error": "asset source.step.gz not found in object store",
            }
        t_fetch = time.perf_counter()

        raw_name = file_name or (rec or {}).get("fileName") or f"{key[:16]}.step"
        try:
            eff_name = backend_mod.normalise_step_name(raw_name)
        except ValueError:
            eff_name = f"{key[:16]}.step"

        store.mark_building(
            key,
            schema_tag=schema_tag,
            file_name=eff_name,
            oss_url=package_base_url,
            step_bytes=len(step_bytes),
        )

        run_fn = runner if runner is not None else cadgen_bridge.run_cadgen
        tmpdir = tempfile.mkdtemp(prefix="cad_asset_")
        try:
            step_path = os.path.join(tmpdir, eff_name)
            with open(step_path, "wb") as handle:
                handle.write(step_bytes)

            args = ["--repo-root", tmpdir, "--step", step_path, "--lock-timeout", "0"]
            if os.environ.get("VIEWER_STEP_ARTIFACT_VERBOSE") == "1":
                args.append("--verbose")
            # Keep worker CWD outside tmpdir so Windows does not hold a directory
            # handle on tmpdir after the warm worker finishes the RPC.
            worker_cwd = tempfile.gettempdir()
            res = run_fn("cadgen.step_artifact", args, worker_cwd, priority=priority)
            if not isinstance(res, dict) or not res.get("ok"):
                raw_err = str((res or {}).get("error") or "STEP render artifact build failed")
                print(
                    f"[asset_pipeline] build failed key={key[:12]} code=build_failed: {raw_err}",
                    file=sys.stderr,
                )
                safe_err = sanitize_build_error(raw_err, error_code="build_failed")
                store.mark_failed(
                    key,
                    schema_tag=schema_tag,
                    file_name=eff_name,
                    oss_url=package_base_url,
                    error_code="build_failed",
                    error_msg=safe_err,
                )
                return {
                    "ok": False,
                    "key": key,
                    "status": "failed",
                    "schemaTag": schema_tag,
                    "errorCode": "build_failed",
                    "error": safe_err,
                }

            t_build = time.perf_counter()
            pkg_dir = scanner.render_package_dir(step_path)
            upload_stats = obj_store.upload_render_package(key, schema_tag, pkg_dir)
            t_upload = time.perf_counter()
        except Exception as exc:  # noqa: BLE001
            print(
                f"[asset_pipeline] build error key={key[:12]} code=asset_build_error: {exc}",
                file=sys.stderr,
            )
            safe_err = sanitize_build_error(str(exc), error_code="asset_build_error")
            store.mark_failed(
                key,
                schema_tag=schema_tag,
                file_name=eff_name,
                oss_url=package_base_url,
                error_code="asset_build_error",
                error_msg=safe_err,
            )
            return {
                "ok": False,
                "key": key,
                "status": "failed",
                "schemaTag": schema_tag,
                "errorCode": "asset_build_error",
                "error": safe_err,
            }
        finally:
            shutil.rmtree(tmpdir, ignore_errors=True)

        build_ms = max(1, int(round((t_upload - t0) * 1000)))
        store.mark_ready(
            key,
            schema_tag=schema_tag,
            file_name=eff_name,
            oss_url=upload_stats["packageBaseUrl"],
            step_bytes=len(step_bytes),
            glb_gz_bytes=upload_stats["glbGzBytes"],
            build_ms=build_ms,
        )
        timing_mod.log_timing(
            "asset_ensure",
            key=key[:12],
            schema=schema_tag,
            src=fetch_source,
            fetch=t_fetch - t0,
            build=t_build - t_fetch,
            upload=t_upload - t_build,
            total=t_upload - t0,
            glb_gz=upload_stats["glbGzBytes"],
            components=upload_stats["componentCount"],
        )
        return {
            "ok": True,
            "key": key,
            "status": "ready",
            "schemaTag": schema_tag,
            "fileName": eff_name,
            "packageBaseUrl": upload_stats["packageBaseUrl"],
            "componentCount": upload_stats["componentCount"],
            "glbBytes": upload_stats["glbBytes"],
            "glbGzBytes": upload_stats["glbGzBytes"],
            "rebuilt": True,
        }
    finally:
        lock.release()
