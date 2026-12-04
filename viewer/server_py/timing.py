"""Shared timing log helper for CAD Viewer server processes."""

from __future__ import annotations

import os
import sys


def timing_enabled() -> bool:
    return os.environ.get("VIEWER_TIMING_LOG") == "1"


def log_timing(tag: str, **fields: object) -> None:
    if not timing_enabled():
        return
    parts = []
    for key, value in fields.items():
        if isinstance(value, float):
            parts.append(f"{key}={value:.3f}s")
        else:
            parts.append(f"{key}={value}")
    print(f"[timing] {tag} {' '.join(parts)}", file=sys.stderr)
