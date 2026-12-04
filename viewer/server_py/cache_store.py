"""Cross-task content-addressed STEP render-package cache & LRU disk pruner.

Each uploaded task lands in ``uploads/<jobId>/<file>.step``. When the same STEP
bytes are uploaded across different jobs (very common in quoting/review flows),
``cache_store`` links the already-built ``components/<cid>.glb(.gz)`` and
``assembly.json`` from ``<upload_root>/_cache/v<schema>/<sha256>/`` into the
new task's ``__cadgen__/models/<file>/`` directory in <5ms via hardlinks.

Disk pruning ONLY removes regenerable ``__cadgen__`` / ``_cache`` GLB artifacts;
original ``.step``/``.stp`` files, ``job.json``, and feature JSON sidecars are
NEVER touched.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import threading
import time

from cadgen._internal.glb_topology import STEP_TOPOLOGY_SCHEMA_VERSION
from cadgen._internal.package_freshness import ASSEMBLY_PACKAGE_SCHEMA_VERSION

from . import scanner

_CACHE_DIRNAME = "_cache"
_LAST_ACCESS_NAME = ".last_access"

_HASH_LOCKS: dict[str, threading.Lock] = {}
_HASH_LOCKS_GUARD = threading.Lock()


def _lock_for_hash(step_hash: str) -> threading.Lock:
    with _HASH_LOCKS_GUARD:
        lock = _HASH_LOCKS.get(step_hash)
        if lock is None:
            lock = threading.Lock()
            _HASH_LOCKS[step_hash] = lock
        return lock


def cache_enabled() -> bool:
    return str(os.environ.get("VIEWER_STEP_DEDUP_CACHE", "1")).strip().lower() not in {
        "0",
        "false",
        "no",
        "",
    }


def _schema_tag() -> str:
    inline_flag = (
        "1"
        if str(os.environ.get("CADGEN_INLINE_ENTITY_IDS", "1")).strip().lower()
        not in {"0", "false", "no"}
        else "0"
    )
    return f"v{ASSEMBLY_PACKAGE_SCHEMA_VERSION}_t{STEP_TOPOLOGY_SCHEMA_VERSION}_e{inline_flag}"


def step_bytes_sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def step_file_sha256(step_path: str) -> str:
    return scanner._sha256_file(step_path)


def _upload_root_for_step(step_path: str, upload_root: str | None = None) -> str:
    if upload_root:
        return os.path.abspath(upload_root)
    configured = os.environ.get("VIEWER_UPLOAD_ROOT", "").strip()
    if configured:
        return os.path.abspath(configured)
    # step_path is typically <upload_root>/<taskId>/<name>.step
    return os.path.abspath(os.path.dirname(os.path.dirname(step_path)))


def _cache_entry_dir(upload_root: str, step_hash: str) -> str:
    return os.path.join(upload_root, _CACHE_DIRNAME, _schema_tag(), step_hash)


def _touch_access(entry_dir: str) -> None:
    marker = os.path.join(entry_dir, _LAST_ACCESS_NAME)
    try:
        with open(marker, "w", encoding="utf-8") as handle:
            handle.write(f"{time.time():.3f}\n")
    except OSError:
        pass


def _link_or_copy(src: str, dst: str) -> None:
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    if os.path.exists(dst):
        try:
            os.remove(dst)
        except OSError:
            pass
    try:
        os.link(src, dst)
    except OSError:
        shutil.copy2(src, dst)


def _read_valid_descriptor(package_dir: str, expected_hash: str) -> dict | None:
    desc_path = os.path.join(package_dir, "assembly.json")
    if not os.path.isfile(desc_path):
        return None
    try:
        with open(desc_path, "r", encoding="utf-8") as handle:
            desc = json.load(handle)
    except (OSError, ValueError):
        return None
    if not isinstance(desc, dict) or desc.get("kind") != "assembly-package":
        return None
    if desc.get("packageSchemaVersion") != ASSEMBLY_PACKAGE_SCHEMA_VERSION:
        return None
    if expected_hash and str(desc.get("stepHash") or "").strip() != expected_hash:
        return None
    components = desc.get("components")
    if not isinstance(components, dict) or not components:
        return None
    for comp in components.values():
        if not isinstance(comp, dict):
            return None
        glb_rel = str(comp.get("glb") or "").strip()
        if not glb_rel:
            return None
        glb_abs = os.path.normpath(os.path.join(package_dir, glb_rel))
        if not scanner.path_is_inside(glb_abs, package_dir) or not os.path.isfile(glb_abs):
            return None
    return desc


def _glb_has_step_entity_id(glb_path: str) -> bool:
    tail_scan = 4 * 1024 * 1024
    try:
        size = os.path.getsize(glb_path)
        with open(glb_path, "rb") as handle:
            if size > tail_scan:
                handle.seek(size - tail_scan)
            data = handle.read()
        return b"stepEntityId" in data
    except OSError:
        return False


def try_hydrate_from_cache(
    step_path: str,
    step_hash: str,
    *,
    upload_root: str | None = None,
    require_entity_ids: bool = False,
) -> bool:
    """Hydrate ``<task_dir>/__cadgen__/models/<step_name>/`` from global content cache.

    Returns True iff a complete, valid package was hydrated (ready to serve).
    """
    if not cache_enabled() or not step_hash or not os.path.isfile(step_path):
        return False
    root = _upload_root_for_step(step_path, upload_root)
    cache_dir = _cache_entry_dir(root, step_hash)
    if not os.path.isdir(cache_dir):
        return False

    with _lock_for_hash(step_hash):
        desc = _read_valid_descriptor(cache_dir, step_hash)
        if desc is None:
            return False
        if require_entity_ids:
            first_rel = next(iter(desc["components"].values()))["glb"]
            if not _glb_has_step_entity_id(os.path.join(cache_dir, first_rel)):
                return False

        target_pkg = scanner.render_package_dir(step_path)
        tmp_pkg = f"{target_pkg}.tmp.{os.getpid()}.{threading.get_ident()}"
        try:
            os.makedirs(tmp_pkg, exist_ok=True)
            for comp in desc["components"].values():
                rel = str(comp["glb"])
                src_glb = os.path.normpath(os.path.join(cache_dir, rel))
                dst_glb = os.path.normpath(os.path.join(tmp_pkg, rel))
                _link_or_copy(src_glb, dst_glb)
                src_gz = f"{src_glb}.gz"
                if os.path.isfile(src_gz):
                    _link_or_copy(src_gz, f"{dst_glb}.gz")

            updated_desc = dict(desc)
            updated_desc["stepPath"] = os.path.basename(step_path)
            updated_desc["rootName"] = os.path.splitext(os.path.basename(step_path))[0]
            updated_desc["stepHash"] = step_hash
            with open(os.path.join(tmp_pkg, "assembly.json"), "w", encoding="utf-8") as handle:
                json.dump(updated_desc, handle, separators=(",", ":"))

            if os.path.isdir(target_pkg):
                shutil.rmtree(target_pkg, ignore_errors=True)
            os.makedirs(os.path.dirname(target_pkg), exist_ok=True)
            os.replace(tmp_pkg, target_pkg)
            _touch_access(cache_dir)
            return True
        except OSError:
            shutil.rmtree(tmp_pkg, ignore_errors=True)
            return False


def publish_to_cache(
    step_path: str,
    step_hash: str,
    *,
    upload_root: str | None = None,
) -> bool:
    """Publish a newly built task package into the global content-addressed cache."""
    if not cache_enabled() or not step_hash or not os.path.isfile(step_path):
        return False
    pkg_dir = scanner.render_package_dir(step_path)
    desc = _read_valid_descriptor(pkg_dir, step_hash)
    if desc is None:
        return False

    root = _upload_root_for_step(step_path, upload_root)
    cache_dir = _cache_entry_dir(root, step_hash)
    with _lock_for_hash(step_hash):
        if _read_valid_descriptor(cache_dir, step_hash) is not None:
            _touch_access(cache_dir)
            return True
        tmp_dir = f"{cache_dir}.tmp.{os.getpid()}.{threading.get_ident()}"
        try:
            os.makedirs(tmp_dir, exist_ok=True)
            for comp in desc["components"].values():
                rel = str(comp["glb"])
                src_glb = os.path.normpath(os.path.join(pkg_dir, rel))
                dst_glb = os.path.normpath(os.path.join(tmp_dir, rel))
                _link_or_copy(src_glb, dst_glb)
                src_gz = f"{src_glb}.gz"
                if os.path.isfile(src_gz):
                    _link_or_copy(src_gz, f"{dst_glb}.gz")
            with open(os.path.join(tmp_dir, "assembly.json"), "w", encoding="utf-8") as handle:
                json.dump(desc, handle, separators=(",", ":"))
            _touch_access(tmp_dir)
            os.makedirs(os.path.dirname(cache_dir), exist_ok=True)
            if os.path.isdir(cache_dir):
                shutil.rmtree(cache_dir, ignore_errors=True)
            os.replace(tmp_dir, cache_dir)
            return True
        except OSError:
            shutil.rmtree(tmp_dir, ignore_errors=True)
            return False


def _dir_size_and_atime(path: str) -> tuple[int, float]:
    total = 0
    latest_mtime = 0.0
    marker = os.path.join(path, _LAST_ACCESS_NAME)
    try:
        latest_mtime = os.path.getmtime(marker)
    except OSError:
        pass
    for root, _dirs, files in os.walk(path):
        for name in files:
            fp = os.path.join(root, name)
            try:
                st = os.stat(fp)
                total += int(st.st_size)
                if st.st_mtime > latest_mtime:
                    latest_mtime = st.st_mtime
            except OSError:
                continue
    if latest_mtime <= 0.0:
        try:
            latest_mtime = os.path.getmtime(path)
        except OSError:
            latest_mtime = 0.0
    return total, latest_mtime


def prune_glb_caches(
    upload_root: str,
    *,
    max_bytes: int | None = None,
    max_age_days: float | None = None,
    dry_run: bool = False,
) -> dict[str, int]:
    """Prune ONLY regenerable ``__cadgen__`` and ``_cache`` directories under ``upload_root``.

    Original ``.step``/``.stp`` files, ``job.json``, and feature JSON sidecars
    are never deleted. Returns summary counts and byte totals.
    """
    root = os.path.abspath(upload_root)
    if not os.path.isdir(root):
        return {"scanned": 0, "removed": 0, "freedBytes": 0, "remainingBytes": 0}

    candidates: list[tuple[float, int, str]] = []
    try:
        top_entries = list(os.scandir(root))
    except OSError:
        return {"scanned": 0, "removed": 0, "freedBytes": 0, "remainingBytes": 0}

    for entry in top_entries:
        if not entry.is_dir():
            continue
        if entry.name == _CACHE_DIRNAME:
            try:
                for schema_entry in os.scandir(entry.path):
                    if not schema_entry.is_dir():
                        continue
                    for hash_entry in os.scandir(schema_entry.path):
                        if not hash_entry.is_dir() or ".tmp." in hash_entry.name:
                            continue
                        size, mtime = _dir_size_and_atime(hash_entry.path)
                        candidates.append((mtime, size, hash_entry.path))
            except OSError:
                continue
        else:
            cadgen_dir = os.path.join(entry.path, "__cadgen__")
            if os.path.isdir(cadgen_dir):
                size, mtime = _dir_size_and_atime(cadgen_dir)
                candidates.append((mtime, size, cadgen_dir))

    # Oldest last-access / mtime first (LRU).
    candidates.sort(key=lambda item: item[0])
    total_bytes = sum(size for _mtime, size, _path in candidates)
    now = time.time()
    cutoff = (now - float(max_age_days) * 86400.0) if (max_age_days is not None and max_age_days >= 0) else None

    removed_paths: set[str] = set()
    freed = 0
    for mtime, size, path in candidates:
        over_age = cutoff is not None and mtime < cutoff
        over_cap = max_bytes is not None and max_bytes >= 0 and (total_bytes - freed) > max_bytes
        if not over_age and not over_cap:
            continue
        removed_paths.add(path)
        freed += size
        if not dry_run:
            shutil.rmtree(path, ignore_errors=True)

    return {
        "scanned": len(candidates),
        "removed": len(removed_paths),
        "freedBytes": freed,
        "remainingBytes": max(0, total_bytes - freed),
    }
