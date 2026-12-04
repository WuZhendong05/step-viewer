"""Prune regenerable GLB caches under VIEWER_UPLOAD_ROOT (LRU + max-age).

Original .step/.stp files, job.json, and feature-recognition JSON files are
NEVER deleted. Safe to run from cron / Task Scheduler or manually.

Examples:
    python tools/prune_cache.py --max-gb 100 --max-days 30
    python tools/prune_cache.py --max-gb 50 --dry-run
"""

from __future__ import annotations

import argparse
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "viewer"))
sys.path.insert(0, os.path.join(ROOT, "viewer", "packages", "cadgen", "src"))

from server_py import backend, cache_store  # noqa: E402


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Prune regenerable GLB caches under uploads/")
    parser.add_argument("--upload-root", default="", help="uploads root (default: VIEWER_UPLOAD_ROOT or <repo>/uploads)")
    parser.add_argument("--max-gb", type=float, default=None, help="target max cache size in GiB (LRU eviction)")
    parser.add_argument("--max-days", type=float, default=None, help="delete cache dirs older than N days")
    parser.add_argument("--dry-run", action="store_true", help="report what would be freed without deleting")
    args = parser.parse_args(argv)

    upload_root = os.path.abspath(args.upload_root) if args.upload_root else backend._link_upload_root()
    max_bytes = int(args.max_gb * (1024 ** 3)) if args.max_gb is not None else None
    result = cache_store.prune_glb_caches(
        upload_root,
        max_bytes=max_bytes,
        max_age_days=args.max_days,
        dry_run=bool(args.dry_run),
    )
    print(json.dumps({"uploadRoot": upload_root, "dryRun": bool(args.dry_run), **result}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
