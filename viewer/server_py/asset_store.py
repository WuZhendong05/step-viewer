"""Metadata store for OSS-backed CAD render assets (MySQL primary, SQLite fallback).

Each upload / build attempt is stored as a row in ``cad_assets`` keyed by a
64-bit Snowflake ID (``id``). Multiple uploads of the same STEP bytes with
different file names share the same ``asset_key`` (SHA-256) and OSS artifacts
while keeping distinct rows (``is_dedup=1`` for reused uploads).

Configuration discovery (for MySQL):
  1. Explicit ``config_path`` or ``$VIEWER_MYSQL_CONFIG_FILE``
  2. Environment variables ``$VIEWER_MYSQL_HOST`` (+ PORT/DATABASE/USER/PASSWORD/NODE_ID)
  3. Default file ``<repo_root>/secrets/mysql.json``

When no MySQL configuration is present (e.g. unit tests or local dev without
MySQL), ``get_asset_store()`` transparently falls back to a schema-compatible
SQLite WAL database under ``uploads/_assets.db``.
"""

from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime
import json
import os
import sqlite3
import threading
import time
from typing import Any

# Snowflake epoch: 2024-01-01T00:00:00Z (milliseconds)
_SNOWFLAKE_EPOCH_MS = 1704067200000
_WORKER_ID_BITS = 10
_SEQUENCE_BITS = 12
_MAX_WORKER_ID = (1 << _WORKER_ID_BITS) - 1  # 1023
_MAX_SEQUENCE = (1 << _SEQUENCE_BITS) - 1    # 4095

_MYSQL_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS `cad_assets` (
  `id`           BIGINT UNSIGNED NOT NULL COMMENT '雪花 ID（主键）',
  `asset_key`    CHAR(64)        NOT NULL COMMENT 'STEP 内容 SHA-256（去重标识）',
  `status`       VARCHAR(16)     NOT NULL COMMENT '状态: queued / building / ready / failed',
  `is_dedup`     TINYINT(1)      NOT NULL DEFAULT 0 COMMENT '是否命中去重: 0=本次构建 1=命中复用',
  `schema_tag`   VARCHAR(32)     NOT NULL DEFAULT '' COMMENT '产物版本，如 v4_t2_e1',
  `file_name`    VARCHAR(255)    NOT NULL DEFAULT '' COMMENT '本次上传的 STEP 文件名',
  `oss_url`      VARCHAR(512)    NOT NULL DEFAULT '' COMMENT 'OSS 产物目录完整地址',
  `step_bytes`   BIGINT UNSIGNED NOT NULL DEFAULT 0  COMMENT '源 STEP 大小（字节）',
  `glb_gz_bytes` BIGINT UNSIGNED NOT NULL DEFAULT 0  COMMENT 'OSS 产物总大小（gzip 字节）',
  `build_ms`     INT UNSIGNED    NOT NULL DEFAULT 0  COMMENT '本次构建耗时（毫秒，去重命中为 0）',
  `error_msg`    VARCHAR(512)    NOT NULL DEFAULT '' COMMENT '失败原因（成功时为空）',
  `created_at`   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '请求时间',
  `updated_at`   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (`id`),
  KEY `idx_asset_key_id` (`asset_key`, `id`),
  KEY `idx_status_updated` (`status`, `updated_at`),
  KEY `idx_created_at` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='3D STEP 预览资产记录表';
"""

_SQLITE_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS cad_assets (
    id           INTEGER PRIMARY KEY,
    asset_key    TEXT NOT NULL,
    status       TEXT NOT NULL,
    is_dedup     INTEGER NOT NULL DEFAULT 0,
    schema_tag   TEXT NOT NULL DEFAULT '',
    file_name    TEXT NOT NULL DEFAULT '',
    oss_url      TEXT NOT NULL DEFAULT '',
    step_bytes   INTEGER NOT NULL DEFAULT 0,
    glb_gz_bytes INTEGER NOT NULL DEFAULT 0,
    build_ms     INTEGER NOT NULL DEFAULT 0,
    error_msg    TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cad_assets_key_id
    ON cad_assets(asset_key, id);
CREATE INDEX IF NOT EXISTS idx_cad_assets_status_updated
    ON cad_assets(status, updated_at);
CREATE INDEX IF NOT EXISTS idx_cad_assets_created_at
    ON cad_assets(created_at);
"""


class SnowflakeGenerator:
    """Thread-safe 64-bit Snowflake ID generator (41b ms | 10b worker | 12b seq)."""

    def __init__(self, worker_id: int = 1) -> None:
        self.worker_id = int(worker_id) & _MAX_WORKER_ID
        self._lock = threading.Lock()
        self._last_ms = -1
        self._seq = 0

    @staticmethod
    def _now_ms() -> int:
        return int(time.time() * 1000)

    def next_id(self) -> int:
        with self._lock:
            now_ms = self._now_ms()
            if now_ms < self._last_ms:
                while now_ms < self._last_ms:
                    time.sleep(0.001)
                    now_ms = self._now_ms()
            if now_ms == self._last_ms:
                self._seq = (self._seq + 1) & _MAX_SEQUENCE
                if self._seq == 0:
                    while now_ms <= self._last_ms:
                        now_ms = self._now_ms()
            else:
                self._seq = 0
            self._last_ms = now_ms
            ts_part = max(0, now_ms - _SNOWFLAKE_EPOCH_MS)
            return (
                (ts_part << (_WORKER_ID_BITS + _SEQUENCE_BITS))
                | (self.worker_id << _SEQUENCE_BITS)
                | self._seq
            )


@dataclass(frozen=True)
class MysqlConfig:
    host: str
    port: int = 3306
    database: str = "step_viewer"
    user: str = "step_viewer"
    password: str = ""
    node_id: int = 1
    connect_timeout: int = 5
    max_connections: int = 30
    charset: str = "utf8mb4"


def _repo_root() -> str:
    here = os.path.dirname(os.path.abspath(__file__))
    return os.path.abspath(os.path.join(here, "..", ".."))


def default_mysql_config_path() -> str:
    env_path = os.environ.get("VIEWER_MYSQL_CONFIG_FILE", "").strip()
    if env_path:
        return os.path.abspath(env_path)
    return os.path.join(_repo_root(), "secrets", "mysql.json")


def load_mysql_config(config_path: str | None = None) -> MysqlConfig | None:
    """Load MySQL connection settings from file or environment; None if unconfigured."""
    raw: dict[str, Any] = {}
    path = os.path.abspath(config_path) if config_path else default_mysql_config_path()
    if os.path.isfile(path):
        with open(path, "r", encoding="utf-8") as handle:
            data = json.load(handle)
        if isinstance(data, dict):
            raw.update(data)

    env_host = os.environ.get("VIEWER_MYSQL_HOST", "").strip()
    if env_host:
        raw["host"] = env_host
    if os.environ.get("VIEWER_MYSQL_PORT", "").strip():
        raw["port"] = int(os.environ["VIEWER_MYSQL_PORT"].strip())
    if os.environ.get("VIEWER_MYSQL_DATABASE", "").strip():
        raw["database"] = os.environ["VIEWER_MYSQL_DATABASE"].strip()
    if os.environ.get("VIEWER_MYSQL_USER", "").strip():
        raw["user"] = os.environ["VIEWER_MYSQL_USER"].strip()
    if os.environ.get("VIEWER_MYSQL_PASSWORD") is not None:
        raw["password"] = os.environ["VIEWER_MYSQL_PASSWORD"]
    if os.environ.get("VIEWER_MYSQL_NODE_ID", "").strip():
        raw["node_id"] = int(os.environ["VIEWER_MYSQL_NODE_ID"].strip())
    if os.environ.get("VIEWER_MYSQL_MAX_CONNECTIONS", "").strip():
        raw["max_connections"] = int(os.environ["VIEWER_MYSQL_MAX_CONNECTIONS"].strip())

    host = str(raw.get("host") or "").strip()
    database = str(raw.get("database") or "").strip()
    user = str(raw.get("user") or "").strip()
    if not host or not database or not user:
        return None
    return MysqlConfig(
        host=host,
        port=int(raw.get("port") or 3306),
        database=database,
        user=user,
        password=str(raw.get("password") or ""),
        node_id=int(raw.get("node_id") or 1),
        connect_timeout=max(1, int(raw.get("connect_timeout") or 5)),
        max_connections=max(1, int(raw.get("max_connections") or 30)),
        charset=str(raw.get("charset") or "utf8mb4"),
    )


def default_assets_db_path(upload_root: str | None = None) -> str:
    configured = os.environ.get("VIEWER_ASSETS_DB_PATH", "").strip()
    if configured:
        return os.path.abspath(configured)
    if upload_root:
        return os.path.join(os.path.abspath(upload_root), "_assets.db")
    env_upload_root = os.environ.get("VIEWER_UPLOAD_ROOT", "").strip()
    if env_upload_root:
        return os.path.join(os.path.abspath(env_upload_root), "_assets.db")
    return os.path.join(_repo_root(), "uploads", "_assets.db")


def _format_error_msg(error_code: str = "", error_msg: str = "") -> str:
    code = str(error_code or "").strip()
    msg = str(error_msg or "").strip()
    if code and msg and not msg.startswith(f"{code}:"):
        combined = f"{code}: {msg}"
    else:
        combined = msg or code
    return combined[:512]


def _now_dt_str(now: float | None = None) -> str:
    ts = float(now if now is not None else time.time())
    return datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M:%S")


def _to_epoch(value: Any) -> float:
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, datetime):
        return value.timestamp()
    text = str(value or "").strip()
    if not text:
        return 0.0
    try:
        return float(text)
    except ValueError:
        pass
    for fmt in ("%Y-%m-%d %H:%M:%S.%f", "%Y-%m-%d %H:%M:%S"):
        try:
            return datetime.strptime(text, fmt).timestamp()
        except ValueError:
            continue
    return 0.0


def _worker_id_for(node_id: int, worker_offset: int) -> int:
    # Reserve 2 worker_ids per node (0 = api_server, 1 = server).
    return ((max(0, int(node_id)) * 2) + (int(worker_offset) & 1)) & _MAX_WORKER_ID


class AssetStoreBase:
    """Shared contract, locking, and record normalization for asset stores."""

    backend_name: str = "base"

    def __init__(self, *, worker_id: int = 1) -> None:
        self._snowflake = SnowflakeGenerator(worker_id=worker_id)
        self._key_locks_guard = threading.Lock()
        self._key_locks: dict[str, threading.Lock] = {}

    def next_id(self) -> int:
        return self._snowflake.next_id()

    def describe(self) -> str:
        return self.backend_name

    def key_lock(self, asset_key: str) -> threading.Lock:
        with self._key_locks_guard:
            lock = self._key_locks.get(asset_key)
            if lock is None:
                lock = threading.Lock()
                self._key_locks[asset_key] = lock
            return lock

    @staticmethod
    def _row_to_dict(row: Any) -> dict | None:
        if row is None:
            return None
        return {
            "id": int(row["id"]),
            "key": str(row["asset_key"]),
            "status": str(row["status"]),
            "isDedup": bool(row["is_dedup"]),
            "schemaTag": str(row["schema_tag"] or ""),
            "fileName": str(row["file_name"] or ""),
            "ossUrl": str(row["oss_url"] or ""),
            "stepBytes": int(row["step_bytes"] or 0),
            "glbGzBytes": int(row["glb_gz_bytes"] or 0),
            "buildMs": int(row["build_ms"] or 0),
            "errorMsg": str(row["error_msg"] or ""),
            "createdAt": _to_epoch(row["created_at"]),
            "updatedAt": _to_epoch(row["updated_at"]),
        }

    @staticmethod
    def is_actively_building(
        record: dict | None,
        *,
        stale_after_seconds: float = 600.0,
        now: float | None = None,
    ) -> bool:
        if not record or record.get("status") not in ("queued", "building"):
            return False
        current = float(now if now is not None else time.time())
        updated_at = float(record.get("updatedAt") or 0.0)
        return (current - updated_at) < stale_after_seconds

    def get(self, asset_key: str) -> dict | None:
        raise NotImplementedError

    def get_many(self, asset_keys: list[str]) -> dict[str, dict]:
        raise NotImplementedError

    def list_by_key(self, asset_key: str, *, limit: int = 100) -> list[dict]:
        raise NotImplementedError

    def record_upload(
        self,
        asset_key: str,
        *,
        status: str,
        is_dedup: bool,
        schema_tag: str,
        file_name: str = "",
        oss_url: str = "",
        step_bytes: int = 0,
        glb_gz_bytes: int = 0,
        build_ms: int = 0,
        error_msg: str = "",
    ) -> dict:
        raise NotImplementedError

    def mark_building(
        self,
        asset_key: str,
        *,
        schema_tag: str,
        file_name: str = "",
        oss_url: str = "",
        step_bytes: int = 0,
    ) -> dict:
        raise NotImplementedError

    def mark_ready(
        self,
        asset_key: str,
        *,
        schema_tag: str,
        file_name: str = "",
        oss_url: str = "",
        step_bytes: int = 0,
        glb_gz_bytes: int = 0,
        build_ms: int = 0,
        glb_bytes: int = 0,
        component_count: int = 0,
        has_source: bool = True,
    ) -> dict:
        raise NotImplementedError

    def mark_failed(
        self,
        asset_key: str,
        *,
        schema_tag: str = "",
        file_name: str = "",
        oss_url: str = "",
        error_code: str = "",
        error_msg: str = "",
    ) -> dict:
        raise NotImplementedError


class SqliteAssetStore(AssetStoreBase):
    """SQLite WAL fallback store with the exact 13-column ``cad_assets`` schema."""

    backend_name = "sqlite"

    def __init__(self, db_path: str, *, node_id: int = 1, worker_offset: int = 0) -> None:
        super().__init__(worker_id=_worker_id_for(node_id, worker_offset))
        self.db_path = os.path.abspath(db_path)
        os.makedirs(os.path.dirname(self.db_path), exist_ok=True)
        self._init_lock = threading.Lock()
        self._ensure_schema()

    def describe(self) -> str:
        return f"sqlite ({self.db_path})"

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
                conn.executescript(_SQLITE_SCHEMA_SQL)
            finally:
                conn.close()

    def _fetch_latest(self, conn: sqlite3.Connection, asset_key: str) -> dict | None:
        row = conn.execute(
            "SELECT * FROM cad_assets WHERE asset_key = ? ORDER BY id DESC LIMIT 1",
            (asset_key,),
        ).fetchone()
        return self._row_to_dict(row)

    def _fetch_by_id(self, conn: sqlite3.Connection, row_id: int) -> dict | None:
        row = conn.execute("SELECT * FROM cad_assets WHERE id = ?", (row_id,)).fetchone()
        return self._row_to_dict(row)

    def get(self, asset_key: str) -> dict | None:
        conn = self._connect()
        try:
            return self._fetch_latest(conn, asset_key)
        finally:
            conn.close()

    def list_by_key(self, asset_key: str, *, limit: int = 100) -> list[dict]:
        conn = self._connect()
        try:
            rows = conn.execute(
                "SELECT * FROM cad_assets WHERE asset_key = ? ORDER BY id ASC LIMIT ?",
                (asset_key, max(1, int(limit))),
            ).fetchall()
            return [r for r in (self._row_to_dict(row) for row in rows) if r is not None]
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
                    f"""
                    SELECT a.* FROM cad_assets a
                    INNER JOIN (
                        SELECT asset_key, MAX(id) AS max_id
                        FROM cad_assets
                        WHERE asset_key IN ({placeholders})
                        GROUP BY asset_key
                    ) m ON a.id = m.max_id
                    """,
                    chunk,
                ).fetchall()
                for row in rows:
                    rec = self._row_to_dict(row)
                    if rec is not None:
                        result[rec["key"]] = rec
            return result
        finally:
            conn.close()

    def _insert_row(
        self,
        conn: sqlite3.Connection,
        *,
        asset_key: str,
        status: str,
        is_dedup: bool,
        schema_tag: str,
        file_name: str,
        oss_url: str,
        step_bytes: int,
        glb_gz_bytes: int,
        build_ms: int,
        error_msg: str,
    ) -> dict:
        row_id = self.next_id()
        now_str = _now_dt_str()
        conn.execute(
            """
            INSERT INTO cad_assets (
                id, asset_key, status, is_dedup, schema_tag, file_name,
                oss_url, step_bytes, glb_gz_bytes, build_ms, error_msg,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                row_id,
                asset_key,
                status,
                1 if is_dedup else 0,
                schema_tag[:32],
                file_name[:255],
                oss_url[:512],
                max(0, int(step_bytes or 0)),
                max(0, int(glb_gz_bytes or 0)),
                max(0, int(build_ms or 0)),
                error_msg[:512],
                now_str,
                now_str,
            ),
        )
        return self._fetch_by_id(conn, row_id)  # type: ignore[return-value]

    def record_upload(
        self,
        asset_key: str,
        *,
        status: str,
        is_dedup: bool,
        schema_tag: str,
        file_name: str = "",
        oss_url: str = "",
        step_bytes: int = 0,
        glb_gz_bytes: int = 0,
        build_ms: int = 0,
        error_msg: str = "",
    ) -> dict:
        conn = self._connect()
        try:
            return self._insert_row(
                conn,
                asset_key=asset_key,
                status=status,
                is_dedup=is_dedup,
                schema_tag=schema_tag,
                file_name=file_name,
                oss_url=oss_url,
                step_bytes=step_bytes,
                glb_gz_bytes=glb_gz_bytes,
                build_ms=build_ms,
                error_msg=error_msg,
            )
        finally:
            conn.close()

    def mark_building(
        self,
        asset_key: str,
        *,
        schema_tag: str,
        file_name: str = "",
        oss_url: str = "",
        step_bytes: int = 0,
    ) -> dict:
        conn = self._connect()
        try:
            now_str = _now_dt_str()
            cur = conn.execute(
                """
                UPDATE cad_assets
                SET status = 'building',
                    schema_tag = ?,
                    file_name = CASE WHEN file_name = '' THEN ? ELSE file_name END,
                    oss_url = CASE WHEN ? != '' THEN ? ELSE oss_url END,
                    step_bytes = CASE WHEN ? > 0 THEN ? ELSE step_bytes END,
                    error_msg = '',
                    updated_at = ?
                WHERE asset_key = ? AND status IN ('queued', 'building')
                """,
                (
                    schema_tag[:32],
                    file_name[:255],
                    oss_url[:512],
                    oss_url[:512],
                    int(step_bytes or 0),
                    int(step_bytes or 0),
                    now_str,
                    asset_key,
                ),
            )
            if cur.rowcount > 0:
                return self._fetch_latest(conn, asset_key)  # type: ignore[return-value]
            return self._insert_row(
                conn,
                asset_key=asset_key,
                status="building",
                is_dedup=False,
                schema_tag=schema_tag,
                file_name=file_name,
                oss_url=oss_url,
                step_bytes=step_bytes,
                glb_gz_bytes=0,
                build_ms=0,
                error_msg="",
            )
        finally:
            conn.close()

    def mark_ready(
        self,
        asset_key: str,
        *,
        schema_tag: str,
        file_name: str = "",
        oss_url: str = "",
        step_bytes: int = 0,
        glb_gz_bytes: int = 0,
        build_ms: int = 0,
        glb_bytes: int = 0,  # noqa: ARG002 - accepted for caller compatibility
        component_count: int = 0,  # noqa: ARG002
        has_source: bool = True,  # noqa: ARG002
    ) -> dict:
        conn = self._connect()
        try:
            now_str = _now_dt_str()
            cur = conn.execute(
                """
                UPDATE cad_assets
                SET status = 'ready',
                    schema_tag = ?,
                    file_name = CASE WHEN file_name = '' THEN ? ELSE file_name END,
                    oss_url = CASE WHEN ? != '' THEN ? ELSE oss_url END,
                    step_bytes = CASE WHEN ? > 0 THEN ? ELSE step_bytes END,
                    glb_gz_bytes = CASE WHEN ? > 0 THEN ? ELSE glb_gz_bytes END,
                    build_ms = CASE WHEN is_dedup = 0 AND ? > 0 THEN ? ELSE build_ms END,
                    error_msg = '',
                    updated_at = ?
                WHERE asset_key = ? AND status IN ('queued', 'building')
                """,
                (
                    schema_tag[:32],
                    file_name[:255],
                    oss_url[:512],
                    oss_url[:512],
                    int(step_bytes or 0),
                    int(step_bytes or 0),
                    int(glb_gz_bytes or 0),
                    int(glb_gz_bytes or 0),
                    int(build_ms or 0),
                    int(build_ms or 0),
                    now_str,
                    asset_key,
                ),
            )
            if cur.rowcount > 0:
                return self._fetch_latest(conn, asset_key)  # type: ignore[return-value]
            return self._insert_row(
                conn,
                asset_key=asset_key,
                status="ready",
                is_dedup=True,
                schema_tag=schema_tag,
                file_name=file_name,
                oss_url=oss_url,
                step_bytes=step_bytes,
                glb_gz_bytes=glb_gz_bytes,
                build_ms=build_ms,
                error_msg="",
            )
        finally:
            conn.close()

    def mark_failed(
        self,
        asset_key: str,
        *,
        schema_tag: str = "",
        file_name: str = "",
        oss_url: str = "",
        error_code: str = "",
        error_msg: str = "",
    ) -> dict:
        conn = self._connect()
        try:
            now_str = _now_dt_str()
            formatted_err = _format_error_msg(error_code, error_msg)
            cur = conn.execute(
                """
                UPDATE cad_assets
                SET status = 'failed',
                    schema_tag = CASE WHEN ? != '' THEN ? ELSE schema_tag END,
                    file_name = CASE WHEN file_name = '' THEN ? ELSE file_name END,
                    oss_url = CASE WHEN ? != '' THEN ? ELSE oss_url END,
                    error_msg = ?,
                    updated_at = ?
                WHERE asset_key = ? AND status IN ('queued', 'building')
                """,
                (
                    schema_tag[:32],
                    schema_tag[:32],
                    file_name[:255],
                    oss_url[:512],
                    oss_url[:512],
                    formatted_err,
                    now_str,
                    asset_key,
                ),
            )
            if cur.rowcount > 0:
                return self._fetch_latest(conn, asset_key)  # type: ignore[return-value]
            return self._insert_row(
                conn,
                asset_key=asset_key,
                status="failed",
                is_dedup=False,
                schema_tag=schema_tag,
                file_name=file_name,
                oss_url=oss_url,
                step_bytes=0,
                glb_gz_bytes=0,
                build_ms=0,
                error_msg=formatted_err,
            )
        finally:
            conn.close()


class MySqlAssetStore(AssetStoreBase):
    """MySQL 5.7/8.0 store backed by PyMySQL using the 13-column ``cad_assets`` table."""

    backend_name = "mysql"

    def __init__(
        self,
        config: MysqlConfig,
        *,
        worker_offset: int = 0,
        connector=None,
    ) -> None:
        super().__init__(worker_id=_worker_id_for(config.node_id, worker_offset))
        self.config = config
        self._connector = connector
        self._conn_sem = threading.BoundedSemaphore(max(1, int(config.max_connections)))
        self._init_lock = threading.Lock()
        self._ensure_schema()

    def describe(self) -> str:
        return f"mysql ({self.config.host}:{self.config.port}/{self.config.database})"

    def _connect(self):
        if self._connector is not None:
            return self._connector()
        try:
            import pymysql
            import pymysql.constants.CLIENT
            import pymysql.cursors
        except ImportError as exc:
            raise RuntimeError(
                "MySQL config detected, but PyMySQL is not installed. "
                "Install it via: pip install pymysql"
            ) from exc
        return pymysql.connect(
            host=self.config.host,
            port=self.config.port,
            user=self.config.user,
            password=self.config.password,
            database=self.config.database,
            charset=self.config.charset,
            connect_timeout=self.config.connect_timeout,
            read_timeout=15,
            write_timeout=15,
            autocommit=True,
            client_flag=pymysql.constants.CLIENT.FOUND_ROWS,
            cursorclass=pymysql.cursors.DictCursor,
        )

    @contextmanager
    def _connection(self):
        with self._conn_sem:
            conn = self._connect()
            try:
                yield conn
            finally:
                conn.close()

    def _ensure_schema(self) -> None:
        with self._init_lock:
            with self._connection() as conn:
                with conn.cursor() as cur:
                    cur.execute(_MYSQL_SCHEMA_SQL)

    def _fetch_latest(self, cur, asset_key: str) -> dict | None:
        cur.execute(
            "SELECT * FROM `cad_assets` WHERE `asset_key` = %s ORDER BY `id` DESC LIMIT 1",
            (asset_key,),
        )
        return self._row_to_dict(cur.fetchone())

    def _fetch_by_id(self, cur, row_id: int) -> dict | None:
        cur.execute("SELECT * FROM `cad_assets` WHERE `id` = %s", (row_id,))
        return self._row_to_dict(cur.fetchone())

    def get(self, asset_key: str) -> dict | None:
        with self._connection() as conn:
            with conn.cursor() as cur:
                return self._fetch_latest(cur, asset_key)

    def list_by_key(self, asset_key: str, *, limit: int = 100) -> list[dict]:
        with self._connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT * FROM `cad_assets` WHERE `asset_key` = %s ORDER BY `id` ASC LIMIT %s",
                    (asset_key, max(1, int(limit))),
                )
                rows = cur.fetchall() or []
                return [r for r in (self._row_to_dict(row) for row in rows) if r is not None]

    def get_many(self, asset_keys: list[str]) -> dict[str, dict]:
        unique_keys = [k for k in dict.fromkeys(asset_keys) if k]
        if not unique_keys:
            return {}
        with self._connection() as conn:
            result: dict[str, dict] = {}
            chunk_size = 400
            with conn.cursor() as cur:
                for idx in range(0, len(unique_keys), chunk_size):
                    chunk = unique_keys[idx : idx + chunk_size]
                    placeholders = ",".join("%s" for _ in chunk)
                    cur.execute(
                        f"""
                        SELECT a.* FROM `cad_assets` a
                        INNER JOIN (
                            SELECT `asset_key`, MAX(`id`) AS max_id
                            FROM `cad_assets`
                            WHERE `asset_key` IN ({placeholders})
                            GROUP BY `asset_key`
                        ) m ON a.`id` = m.max_id
                        """,
                        tuple(chunk),
                    )
                    for row in cur.fetchall() or []:
                        rec = self._row_to_dict(row)
                        if rec is not None:
                            result[rec["key"]] = rec
            return result

    def _insert_row(
        self,
        cur,
        *,
        asset_key: str,
        status: str,
        is_dedup: bool,
        schema_tag: str,
        file_name: str,
        oss_url: str,
        step_bytes: int,
        glb_gz_bytes: int,
        build_ms: int,
        error_msg: str,
    ) -> dict:
        row_id = self.next_id()
        now_str = _now_dt_str()
        cur.execute(
            """
            INSERT INTO `cad_assets` (
                `id`, `asset_key`, `status`, `is_dedup`, `schema_tag`, `file_name`,
                `oss_url`, `step_bytes`, `glb_gz_bytes`, `build_ms`, `error_msg`,
                `created_at`, `updated_at`
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            """,
            (
                row_id,
                asset_key,
                status,
                1 if is_dedup else 0,
                schema_tag[:32],
                file_name[:255],
                oss_url[:512],
                max(0, int(step_bytes or 0)),
                max(0, int(glb_gz_bytes or 0)),
                max(0, int(build_ms or 0)),
                error_msg[:512],
                now_str,
                now_str,
            ),
        )
        return self._fetch_by_id(cur, row_id)  # type: ignore[return-value]

    def record_upload(
        self,
        asset_key: str,
        *,
        status: str,
        is_dedup: bool,
        schema_tag: str,
        file_name: str = "",
        oss_url: str = "",
        step_bytes: int = 0,
        glb_gz_bytes: int = 0,
        build_ms: int = 0,
        error_msg: str = "",
    ) -> dict:
        with self._connection() as conn:
            with conn.cursor() as cur:
                return self._insert_row(
                    cur,
                    asset_key=asset_key,
                    status=status,
                    is_dedup=is_dedup,
                    schema_tag=schema_tag,
                    file_name=file_name,
                    oss_url=oss_url,
                    step_bytes=step_bytes,
                    glb_gz_bytes=glb_gz_bytes,
                    build_ms=build_ms,
                    error_msg=error_msg,
                )

    def mark_building(
        self,
        asset_key: str,
        *,
        schema_tag: str,
        file_name: str = "",
        oss_url: str = "",
        step_bytes: int = 0,
    ) -> dict:
        with self._connection() as conn:
            now_str = _now_dt_str()
            with conn.cursor() as cur:
                updated = cur.execute(
                    """
                    UPDATE `cad_assets`
                    SET `status` = 'building',
                        `schema_tag` = %s,
                        `file_name` = CASE WHEN `file_name` = '' THEN %s ELSE `file_name` END,
                        `oss_url` = CASE WHEN %s != '' THEN %s ELSE `oss_url` END,
                        `step_bytes` = CASE WHEN %s > 0 THEN %s ELSE `step_bytes` END,
                        `error_msg` = '',
                        `updated_at` = %s
                    WHERE `asset_key` = %s AND `status` IN ('queued', 'building')
                    """,
                    (
                        schema_tag[:32],
                        file_name[:255],
                        oss_url[:512],
                        oss_url[:512],
                        int(step_bytes or 0),
                        int(step_bytes or 0),
                        now_str,
                        asset_key,
                    ),
                )
                if updated and updated > 0:
                    return self._fetch_latest(cur, asset_key)  # type: ignore[return-value]
                # Double-guard: never insert a duplicate building row if one already exists
                # (e.g. same-second UPDATE returning 0 changed rows under custom connectors).
                cur.execute(
                    "SELECT `id` FROM `cad_assets` WHERE `asset_key` = %s "
                    "AND `status` IN ('queued', 'building') ORDER BY `id` DESC LIMIT 1",
                    (asset_key,),
                )
                if cur.fetchone() is not None:
                    return self._fetch_latest(cur, asset_key)  # type: ignore[return-value]
                return self._insert_row(
                    cur,
                    asset_key=asset_key,
                    status="building",
                    is_dedup=False,
                    schema_tag=schema_tag,
                    file_name=file_name,
                    oss_url=oss_url,
                    step_bytes=step_bytes,
                    glb_gz_bytes=0,
                    build_ms=0,
                    error_msg="",
                )

    def mark_ready(
        self,
        asset_key: str,
        *,
        schema_tag: str,
        file_name: str = "",
        oss_url: str = "",
        step_bytes: int = 0,
        glb_gz_bytes: int = 0,
        build_ms: int = 0,
        glb_bytes: int = 0,  # noqa: ARG002
        component_count: int = 0,  # noqa: ARG002
        has_source: bool = True,  # noqa: ARG002
    ) -> dict:
        with self._connection() as conn:
            now_str = _now_dt_str()
            with conn.cursor() as cur:
                updated = cur.execute(
                    """
                    UPDATE `cad_assets`
                    SET `status` = 'ready',
                        `schema_tag` = %s,
                        `file_name` = CASE WHEN `file_name` = '' THEN %s ELSE `file_name` END,
                        `oss_url` = CASE WHEN %s != '' THEN %s ELSE `oss_url` END,
                        `step_bytes` = CASE WHEN %s > 0 THEN %s ELSE `step_bytes` END,
                        `glb_gz_bytes` = CASE WHEN %s > 0 THEN %s ELSE `glb_gz_bytes` END,
                        `build_ms` = CASE WHEN `is_dedup` = 0 AND %s > 0 THEN %s ELSE `build_ms` END,
                        `error_msg` = '',
                        `updated_at` = %s
                    WHERE `asset_key` = %s AND `status` IN ('queued', 'building')
                    """,
                    (
                        schema_tag[:32],
                        file_name[:255],
                        oss_url[:512],
                        oss_url[:512],
                        int(step_bytes or 0),
                        int(step_bytes or 0),
                        int(glb_gz_bytes or 0),
                        int(glb_gz_bytes or 0),
                        int(build_ms or 0),
                        int(build_ms or 0),
                        now_str,
                        asset_key,
                    ),
                )
                if updated and updated > 0:
                    return self._fetch_latest(cur, asset_key)  # type: ignore[return-value]
                return self._insert_row(
                    cur,
                    asset_key=asset_key,
                    status="ready",
                    is_dedup=True,
                    schema_tag=schema_tag,
                    file_name=file_name,
                    oss_url=oss_url,
                    step_bytes=step_bytes,
                    glb_gz_bytes=glb_gz_bytes,
                    build_ms=build_ms,
                    error_msg="",
                )

    def mark_failed(
        self,
        asset_key: str,
        *,
        schema_tag: str = "",
        file_name: str = "",
        oss_url: str = "",
        error_code: str = "",
        error_msg: str = "",
    ) -> dict:
        with self._connection() as conn:
            now_str = _now_dt_str()
            formatted_err = _format_error_msg(error_code, error_msg)
            with conn.cursor() as cur:
                updated = cur.execute(
                    """
                    UPDATE `cad_assets`
                    SET `status` = 'failed',
                        `schema_tag` = CASE WHEN %s != '' THEN %s ELSE `schema_tag` END,
                        `file_name` = CASE WHEN `file_name` = '' THEN %s ELSE `file_name` END,
                        `oss_url` = CASE WHEN %s != '' THEN %s ELSE `oss_url` END,
                        `error_msg` = %s,
                        `updated_at` = %s
                    WHERE `asset_key` = %s AND `status` IN ('queued', 'building')
                    """,
                    (
                        schema_tag[:32],
                        schema_tag[:32],
                        file_name[:255],
                        oss_url[:512],
                        oss_url[:512],
                        formatted_err,
                        now_str,
                        asset_key,
                    ),
                )
                if updated and updated > 0:
                    return self._fetch_latest(cur, asset_key)  # type: ignore[return-value]
                return self._insert_row(
                    cur,
                    asset_key=asset_key,
                    status="failed",
                    is_dedup=False,
                    schema_tag=schema_tag,
                    file_name=file_name,
                    oss_url=oss_url,
                    step_bytes=0,
                    glb_gz_bytes=0,
                    build_ms=0,
                    error_msg=formatted_err,
                )


# Backward-compatible alias used by unit tests and direct SQLite callers.
AssetStore = SqliteAssetStore

_STORE_CACHE_LOCK = threading.Lock()
_STORE_CACHE: dict[str, AssetStoreBase] = {}


def get_asset_store(
    upload_root: str | None = None,
    db_path: str | None = None,
    *,
    mysql_config_file: str | None = None,
    worker_offset: int = 0,
) -> AssetStoreBase:
    if db_path:
        resolved = os.path.abspath(db_path)
        cache_key = f"sqlite:{os.path.normcase(resolved)}:{worker_offset}"
        with _STORE_CACHE_LOCK:
            store = _STORE_CACHE.get(cache_key)
            if store is None:
                store = SqliteAssetStore(resolved, worker_offset=worker_offset)
                _STORE_CACHE[cache_key] = store
            return store

    mysql_cfg = load_mysql_config(mysql_config_file)
    if mysql_cfg is not None:
        cache_key = (
            f"mysql:{mysql_cfg.host}:{mysql_cfg.port}/{mysql_cfg.database}"
            f"@{mysql_cfg.user}:n{mysql_cfg.node_id}:w{worker_offset}"
        )
        with _STORE_CACHE_LOCK:
            store = _STORE_CACHE.get(cache_key)
            if store is None:
                store = MySqlAssetStore(mysql_cfg, worker_offset=worker_offset)
                _STORE_CACHE[cache_key] = store
            return store

    resolved = default_assets_db_path(upload_root)
    cache_key = f"sqlite:{os.path.normcase(resolved)}:{worker_offset}"
    with _STORE_CACHE_LOCK:
        store = _STORE_CACHE.get(cache_key)
        if store is None:
            store = SqliteAssetStore(resolved, worker_offset=worker_offset)
            _STORE_CACHE[cache_key] = store
        return store
