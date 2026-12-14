"""Unit tests for server_py.asset_store (Snowflake ID + MySQL / SQLite store)."""

import json
import os
import pathlib
import re
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2]))

from server_py import asset_store  # noqa: E402


class _FakeMySqlCursor:
    """Translates MySqlAssetStore's %s SQL into SQLite so every SQL statement and
    parameter tuple in MySqlAssetStore is genuinely executed in unit tests."""

    def __init__(self, conn: sqlite3.Connection) -> None:
        self._conn = conn
        self._cur = conn.cursor()

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        self._cur.close()
        return False

    def execute(self, sql: str, params=None) -> int:
        stripped = sql.strip()
        if stripped.upper().startswith("CREATE TABLE"):
            self._conn.executescript(asset_store._SQLITE_SCHEMA_SQL)
            return 0
        translated = stripped.replace("`", "").replace("%s", "?")
        if params is None:
            self._cur.execute(translated)
        else:
            self._cur.execute(translated, params)
        return self._cur.rowcount

    def fetchone(self):
        row = self._cur.fetchone()
        return dict(row) if row is not None else None

    def fetchall(self):
        return [dict(row) for row in self._cur.fetchall()]


class _FakeMySqlConn:
    def __init__(self, db_path: str) -> None:
        self._conn = sqlite3.connect(db_path, isolation_level=None)
        self._conn.row_factory = sqlite3.Row

    def cursor(self):
        return _FakeMySqlCursor(self._conn)

    def close(self):
        self._conn.close()


class AssetStoreTest(unittest.TestCase):
    def test_snowflake_ids_unique_and_monotonic(self):
        g1 = asset_store.SnowflakeGenerator(worker_id=2)
        g2 = asset_store.SnowflakeGenerator(worker_id=3)
        ids1 = [g1.next_id() for _ in range(50)]
        ids2 = [g2.next_id() for _ in range(50)]
        self.assertEqual(ids1, sorted(ids1))
        self.assertEqual(len(set(ids1)), 50)
        self.assertTrue(set(ids1).isdisjoint(set(ids2)))

    def test_load_mysql_config_from_file(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            cfg_path = os.path.join(tmpdir, "mysql.json")
            with open(cfg_path, "w", encoding="utf-8") as handle:
                json.dump(
                    {
                        "host": "127.0.0.1",
                        "port": 3306,
                        "database": "step_viewer",
                        "user": "step_viewer",
                        "password": "pw",
                        "node_id": 2,
                    },
                    handle,
                )
            cfg = asset_store.load_mysql_config(cfg_path)
            self.assertIsNotNone(cfg)
            self.assertEqual(cfg.host, "127.0.0.1")
            self.assertEqual(cfg.database, "step_viewer")
            self.assertEqual(cfg.node_id, 2)

    def _run_store_contract(self, store: asset_store.AssetStoreBase):
        k1 = "1" * 64
        k2 = "2" * 64
        pkg1 = f"https://oss.example.com/cad-viewer/assets/{k1}/pkg/v4_t2_e1"
        self.assertIsNone(store.get(k1))

        # 1. First upload triggers build (is_dedup=False)
        r1 = store.record_upload(
            k1,
            status="building",
            is_dedup=False,
            schema_tag="v4_t2_e1",
            file_name="支架A.step",
            oss_url=pkg1,
            step_bytes=1234,
        )
        self.assertGreater(r1["id"], 0)
        self.assertEqual(r1["status"], "building")
        self.assertFalse(r1["isDedup"])
        self.assertEqual(r1["fileName"], "支架A.step")
        # Calling mark_building on an already-building key must NOT insert a 2nd row
        store.mark_building(
            k1,
            schema_tag="v4_t2_e1",
            file_name="支架A.step",
            oss_url=pkg1,
            step_bytes=1234,
        )
        self.assertEqual(len(store.list_by_key(k1)), 1)
        self.assertTrue(store.is_actively_building(r1, stale_after_seconds=60))
        self.assertFalse(
            store.is_actively_building(r1, stale_after_seconds=60, now=r1["updatedAt"] + 120)
        )

        # 2. Concurrent upload with a different filename while k1 is still building
        r2 = store.record_upload(
            k1,
            status="building",
            is_dedup=True,
            schema_tag="v4_t2_e1",
            file_name="订单001_支架.step",
            oss_url=pkg1,
            step_bytes=1234,
        )
        self.assertNotEqual(r1["id"], r2["id"])
        self.assertTrue(r2["isDedup"])

        # 3. Worker finishes build -> BOTH in-flight rows become ready; build_ms only on primary row
        ready = store.mark_ready(
            k1,
            schema_tag="v4_t2_e1",
            oss_url=pkg1,
            step_bytes=1234,
            glb_gz_bytes=1400,
            build_ms=325,
        )
        self.assertEqual(ready["status"], "ready")
        self.assertEqual(ready["glbGzBytes"], 1400)
        self.assertEqual(ready["ossUrl"], pkg1)

        rows_k1 = store.list_by_key(k1)
        self.assertEqual(len(rows_k1), 2)
        self.assertEqual([r["fileName"] for r in rows_k1], ["支架A.step", "订单001_支架.step"])
        self.assertEqual([r["status"] for r in rows_k1], ["ready", "ready"])
        self.assertEqual(rows_k1[0]["buildMs"], 325)
        self.assertEqual(rows_k1[1]["buildMs"], 0)

        # 4. Subsequent dedup upload with a third filename appends a 3rd row
        r3 = store.record_upload(
            k1,
            status="ready",
            is_dedup=True,
            schema_tag="v4_t2_e1",
            file_name="复盘测试_支架.step",
            oss_url=pkg1,
            step_bytes=1234,
            glb_gz_bytes=1400,
            build_ms=0,
        )
        self.assertEqual(len(store.list_by_key(k1)), 3)
        self.assertEqual(store.get(k1)["id"], r3["id"])

        # 5. Failed asset path
        failed = store.mark_failed(
            k2,
            schema_tag="v4_t2_e1",
            file_name="bad.step",
            error_code="step_corrupt",
            error_msg="invalid header",
        )
        self.assertEqual(failed["status"], "failed")
        self.assertIn("step_corrupt", failed["errorMsg"])
        self.assertIn("invalid header", failed["errorMsg"])

        # 6. Batch lookup returns latest row per key
        many = store.get_many([k1, k2, "3" * 64])
        self.assertEqual(set(many.keys()), {k1, k2})
        self.assertEqual(many[k1]["id"], r3["id"])
        self.assertEqual(many[k1]["status"], "ready")
        self.assertEqual(many[k2]["status"], "failed")

    def test_sqlite_store_contract(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            store = asset_store.SqliteAssetStore(os.path.join(tmpdir, "_assets.db"))
            self._run_store_contract(store)

    def test_mysql_store_contract(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            backing = os.path.join(tmpdir, "fake_mysql.db")
            cfg = asset_store.MysqlConfig(
                host="127.0.0.1",
                port=3306,
                database="step_viewer",
                user="step_viewer",
                password="secret",
                node_id=1,
            )
            store = asset_store.MySqlAssetStore(
                cfg,
                worker_offset=0,
                connector=lambda: _FakeMySqlConn(backing),
            )
            self.assertIn("mysql (127.0.0.1:3306/step_viewer)", store.describe())
            self._run_store_contract(store)


    def test_mysql_mark_building_zero_affected_rows_does_not_duplicate(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            backing = os.path.join(tmpdir, "fake_mysql_zero.db")

            class _ZeroUpdateCursor(_FakeMySqlCursor):
                def execute(self, sql: str, params=None) -> int:
                    rc = super().execute(sql, params)
                    if sql.strip().upper().startswith("UPDATE"):
                        return 0
                    return rc

            class _ZeroUpdateConn(_FakeMySqlConn):
                def cursor(self):
                    return _ZeroUpdateCursor(self._conn)

            cfg = asset_store.MysqlConfig(host="127.0.0.1", database="step_viewer", user="step_viewer")
            store = asset_store.MySqlAssetStore(cfg, connector=lambda: _ZeroUpdateConn(backing))
            k = "a" * 64
            store.record_upload(
                k,
                status="building",
                is_dedup=False,
                schema_tag="v4_t2_e1",
                file_name="part.step",
                step_bytes=500,
            )
            store.mark_building(k, schema_tag="v4_t2_e1", file_name="part.step", step_bytes=500)
            self.assertEqual(len(store.list_by_key(k)), 1)

    def test_mysql_connection_semaphore_caps_concurrency(self):
        import concurrent.futures
        import threading
        import time

        with tempfile.TemporaryDirectory() as tmpdir:
            backing = os.path.join(tmpdir, "fake_mysql_sem.db")
            guard = threading.Lock()
            active = 0
            peak = 0

            class _TrackedConn(_FakeMySqlConn):
                def __init__(self, db_path: str) -> None:
                    nonlocal active, peak
                    with guard:
                        active += 1
                        peak = max(peak, active)
                    time.sleep(0.02)
                    super().__init__(db_path)

                def close(self):
                    nonlocal active
                    super().close()
                    with guard:
                        active -= 1

            cfg = asset_store.MysqlConfig(
                host="127.0.0.1",
                database="step_viewer",
                user="step_viewer",
                max_connections=3,
            )
            store = asset_store.MySqlAssetStore(cfg, connector=lambda: _TrackedConn(backing))
            with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
                list(pool.map(lambda i: store.get(f"{i:064x}"), range(18)))
            self.assertLessEqual(peak, 3)
            self.assertGreaterEqual(peak, 2)

    def test_http_servers_raise_listen_backlog(self):
        from server_py import api_server, server

        self.assertGreaterEqual(api_server._HighConcurrencyHTTPServer.request_queue_size, 256)
        self.assertGreaterEqual(server._HighConcurrencyHTTPServer.request_queue_size, 256)


if __name__ == "__main__":
    unittest.main()
