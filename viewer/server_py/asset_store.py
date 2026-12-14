"""Lightweight SQLite WAL metadata store for OSS-backed CAD render assets.

Stores ONLY technical asset state (asset_key, status, schema_tag, sizes, errors).
No business-domain fields belong here; calling business systems persist
``cad_key`` in their own database.

WAL mode + busy_timeout allows ``api_server.py`` (upload/build API) and
``server.py`` (viewer backend) to safely share ``uploads/_assets.db`` across
separate OS processes on the same host.
"""

from __future__ import annotations

import os
import sqlite3
import threading
import time

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS assets (
    asset_key TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    schema_tag TEXT NOT NULL DEFAULT '',
    file_name TEXT NOT NULL DEFAULT '',
    step_bytes INTEGER NOT NULL DEFAULT 0,
    glb_bytes INTEGER NOT NULL DEFAULT 0,
    glb_gz_bytes INTEGER NOT NULL DEFAULT 0,
    component_count INTEGER NOT NULL DEFAULT 0,
    has_source INTEGER NOT NULL DEFAULT 0,
    error_code TEXT NOT NULL DEFAULT '',
    error_msg TEXT NOT NULL DEFAULT '',
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assets_status_updated
    ON assets(status, updated_at);
"""


def default_assets_db_path(upload_root: str | None = None) -> str:
    configured = os.environ.get("VIEWER_ASSETS_DB_PATH", "").strip()
    if configured:
        return os.path.abspath(configured)
    if upload_root:
        return os.path.join(os.path.abspath(upload_root), "_assets.db")
    env_upload_root = os.environ.get("VIEWER_UPLOAD_ROOT", "").strip()
    if env_upload_root:
        return os.path.join(os.path.abspath(env_upload_root), "_assets.db")
    here = os.path.dirname(os.path.abspath(__file__))
    repo_root = os.path.abspath(os.path.join(here, "..", ".."))
    return os.path.join(repo_root, "uploads", "_assets.db")


class AssetStore:
    """Thread-safe, multi-process-safe SQLite store for CAD asset records."""

    def __init__(self, db_path: str):
        self.db_path = os.path.abspath(db_path)
        os.makedirs(os.path.dirname(self.db_path), exist_ok=True)
        self._init_lock = threading.Lock()
        self._key_locks_guard = threading.Lock()
        self._key_locks: dict[str, threading.Lock] = {}
        self._ensure_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, timeout=15.0, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout = 15000")
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA synchronous = NORMAL")
        return conn

    def _ensure_schema(self) -> None:
        with self._init_lock:
            conn = self._connect()
            try:
                conn.executescript(_SCHEMA_SQL)
            finally:
                conn.close()

    def key_lock(self, asset_key: str) -> threading.Lock:
        with self._key_locks_guard:
            lock = self._key_locks.get(asset_key)
            if lock is None:
                lock = threading.Lock()
                self._key_locks[asset_key] = lock
            return lock

    @staticmethod
    def _row_to_dict(row: sqlite3.Row | None) -> dict | None:
        if row is None:
            return None
        return {
            "key": row["asset_key"],
            "status": row["status"],
            "schemaTag": row["schema_tag"],
            "fileName": row["file_name"],
            "stepBytes": int(row["step_bytes"] or 0),
            "glbBytes": int(row["glb_bytes"] or 0),
            "glbGzBytes": int(row["glb_gz_bytes"] or 0),
            "componentCount": int(row["component_count"] or 0),
            "hasSource": bool(row["has_source"]),
            "errorCode": row["error_code"],
            "errorMsg": row["error_msg"],
            "createdAt": float(row["created_at"]),
            "updatedAt": float(row["updated_at"]),
        }

    def _fetch_row(self, conn: sqlite3.Connection, asset_key: str) -> dict | None:
        row = conn.execute(
            "SELECT * FROM assets WHERE asset_key = ?",
            (asset_key,),
        ).fetchone()
        return self._row_to_dict(row)

    def get(self, asset_key: str) -> dict | None:
        conn = self._connect()
        try:
            return self._fetch_row(conn, asset_key)
        finally:
            conn.close()

    def get_many(self, asset_keys: list[str]) -> dict[str, dict]:
        unique_keys = [k for k in dict.fromkeys(asset_keys) if k]
        if not unique_keys:
            return {}
        conn = self._connect()
        try:
            result: dict[str, dict] = {}
            chunk_size = 400
            for idx in range(0, len(unique_keys), chunk_size):
                chunk = unique_keys[idx : idx + chunk_size]
                placeholders = ",".join("?" for _ in chunk)
                rows = conn.execute(
                    f"SELECT * FROM assets WHERE asset_key IN ({placeholders})",
                    chunk,
                ).fetchall()
                for row in rows:
                    rec = self._row_to_dict(row)
                    if rec is not None:
                        result[rec["key"]] = rec
            return result
        finally:
            conn.close()

    def mark_building(
        self,
        asset_key: str,
        *,
        schema_tag: str,
        file_name: str = "",
        step_bytes: int = 0,
    ) -> dict:
        now = time.time()
        conn = self._connect()
        try:
            conn.execute(
                """
                INSERT INTO assets (
                    asset_key, status, schema_tag, file_name, step_bytes,
                    glb_bytes, glb_gz_bytes, component_count, has_source,
                    error_code, error_msg, created_at, updated_at
                ) VALUES (?, 'building', ?, ?, ?, 0, 0, 0, 0, '', '', ?, ?)
                ON CONFLICT(asset_key) DO UPDATE SET
                    status = 'building',
                    schema_tag = excluded.schema_tag,
                    file_name = CASE WHEN excluded.file_name != '' THEN excluded.file_name ELSE assets.file_name END,
                    step_bytes = CASE WHEN excluded.step_bytes > 0 THEN excluded.step_bytes ELSE assets.step_bytes END,
                    error_code = '',
                    error_msg = '',
                    updated_at = excluded.updated_at
                """,
                (asset_key, schema_tag, file_name, int(step_bytes or 0), now, now),
            )
            return self._fetch_row(conn, asset_key)  # type: ignore[return-value]
        finally:
            conn.close()

    def mark_ready(
        self,
        asset_key: str,
        *,
        schema_tag: str,
        file_name: str = "",
        step_bytes: int = 0,
        glb_bytes: int = 0,
        glb_gz_bytes: int = 0,
        component_count: int = 0,
        has_source: bool = True,
    ) -> dict:
        now = time.time()
        conn = self._connect()
        try:
            conn.execute(
                """
                INSERT INTO assets (
                    asset_key, status, schema_tag, file_name, step_bytes,
                    glb_bytes, glb_gz_bytes, component_count, has_source,
                    error_code, error_msg, created_at, updated_at
                ) VALUES (?, 'ready', ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?)
                ON CONFLICT(asset_key) DO UPDATE SET
                    status = 'ready',
                    schema_tag = excluded.schema_tag,
                    file_name = CASE WHEN excluded.file_name != '' THEN excluded.file_name ELSE assets.file_name END,
                    step_bytes = CASE WHEN excluded.step_bytes > 0 THEN excluded.step_bytes ELSE assets.step_bytes END,
                    glb_bytes = excluded.glb_bytes,
                    glb_gz_bytes = excluded.glb_gz_bytes,
                    component_count = excluded.component_count,
                    has_source = CASE WHEN excluded.has_source = 1 THEN 1 ELSE assets.has_source END,
                    error_code = '',
                    error_msg = '',
                    updated_at = excluded.updated_at
                """,
                (
                    asset_key,
                    schema_tag,
                    file_name,
                    int(step_bytes or 0),
                    int(glb_bytes or 0),
                    int(glb_gz_bytes or 0),
                    int(component_count or 0),
                    1 if has_source else 0,
                    now,
                    now,
                ),
            )
            return self._fetch_row(conn, asset_key)  # type: ignore[return-value]
        finally:
            conn.close()

    def mark_failed(
        self,
        asset_key: str,
        *,
        schema_tag: str = "",
        file_name: str = "",
        error_code: str,
        error_msg: str,
    ) -> dict:
        now = time.time()
        conn = self._connect()
        try:
            conn.execute(
                """
                INSERT INTO assets (
                    asset_key, status, schema_tag, file_name, step_bytes,
                    glb_bytes, glb_gz_bytes, component_count, has_source,
                    error_code, error_msg, created_at, updated_at
                ) VALUES (?, 'failed', ?, ?, 0, 0, 0, 0, 0, ?, ?, ?, ?)
                ON CONFLICT(asset_key) DO UPDATE SET
                    status = 'failed',
                    schema_tag = CASE WHEN excluded.schema_tag != '' THEN excluded.schema_tag ELSE assets.schema_tag END,
                    file_name = CASE WHEN excluded.file_name != '' THEN excluded.file_name ELSE assets.file_name END,
                    error_code = excluded.error_code,
                    error_msg = excluded.error_msg,
                    updated_at = excluded.updated_at
                """,
                (
                    asset_key,
                    schema_tag,
                    file_name,
                    str(error_code or "build_failed")[:128],
                    str(error_msg or "")[:1000],
                    now,
                    now,
                ),
            )
            return self._fetch_row(conn, asset_key)  # type: ignore[return-value]
        finally:
            conn.close()

    @staticmethod
    def is_actively_building(
        record: dict | None,
        *,
        stale_after_seconds: float = 600.0,
        now: float | None = None,
    ) -> bool:
        if not record or record.get("status") != "building":
            return False
        current = float(now if now is not None else time.time())
        updated_at = float(record.get("updatedAt") or 0.0)
        return (current - updated_at) < stale_after_seconds


_STORE_CACHE_LOCK = threading.Lock()
_STORE_CACHE: dict[str, AssetStore] = {}


def get_asset_store(upload_root: str | None = None, db_path: str | None = None) -> AssetStore:
    resolved = os.path.abspath(db_path) if db_path else default_assets_db_path(upload_root)
    norm = os.path.normcase(resolved)
    with _STORE_CACHE_LOCK:
        store = _STORE_CACHE.get(norm)
        if store is None:
            store = AssetStore(resolved)
            _STORE_CACHE[norm] = store
        return store
