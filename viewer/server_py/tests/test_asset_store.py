"""Unit tests for server_py.asset_store (SQLite WAL asset metadata store)."""

import os
import pathlib
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2]))

from server_py import asset_store  # noqa: E402


class AssetStoreTest(unittest.TestCase):
    def test_lifecycle_and_batch_lookup(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            db_path = os.path.join(tmpdir, "_assets.db")
            store = asset_store.AssetStore(db_path)

            k1 = "1" * 64
            k2 = "2" * 64
            self.assertIsNone(store.get(k1))

            rec = store.mark_building(k1, schema_tag="v4_t1_e1", file_name="part1.step", step_bytes=1234)
            self.assertEqual(rec["status"], "building")
            self.assertEqual(rec["fileName"], "part1.step")
            self.assertTrue(store.is_actively_building(rec, stale_after_seconds=60))
            self.assertFalse(
                store.is_actively_building(rec, stale_after_seconds=60, now=rec["updatedAt"] + 120)
            )

            ready = store.mark_ready(
                k1,
                schema_tag="v4_t1_e1",
                glb_bytes=8000,
                glb_gz_bytes=1400,
                component_count=2,
                has_source=True,
            )
            self.assertEqual(ready["status"], "ready")
            self.assertEqual(ready["fileName"], "part1.step")
            self.assertEqual(ready["stepBytes"], 1234)
            self.assertEqual(ready["glbGzBytes"], 1400)
            self.assertEqual(ready["componentCount"], 2)
            self.assertTrue(ready["hasSource"])

            failed = store.mark_failed(
                k2,
                schema_tag="v4_t1_e1",
                file_name="bad.step",
                error_code="step_corrupt",
                error_msg="invalid header",
            )
            self.assertEqual(failed["status"], "failed")
            self.assertEqual(failed["errorCode"], "step_corrupt")

            many = store.get_many([k1, k2, "3" * 64])
            self.assertEqual(set(many.keys()), {k1, k2})
            self.assertEqual(many[k1]["status"], "ready")
            self.assertEqual(many[k2]["status"], "failed")


if __name__ == "__main__":
    unittest.main()
