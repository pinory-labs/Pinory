#!/usr/bin/env python3
"""Run MemPalace with plugin-owned package dependencies.

Python itself is supplied by PiAgentUI runtime/python or by the host system.
This launcher only adds the MemPalace plugin's vendor site-packages directory.
"""

from __future__ import annotations

import os
import runpy
import sys
from pathlib import Path


def _vendor_site_packages() -> list[Path]:
    root = Path(__file__).resolve().parent
    vendor = root / "vendor"
    candidates = [vendor / "Lib" / "site-packages"]
    lib_dir = vendor / "lib"
    if lib_dir.exists():
        candidates.extend(
            path / "site-packages"
            for path in lib_dir.iterdir()
            if path.is_dir() and path.name.startswith("python")
        )
    return [path for path in candidates if path.exists()]


def _prepend_vendor_paths() -> None:
    for path in reversed(_vendor_site_packages()):
        value = str(path)
        if value not in sys.path:
            sys.path.insert(0, value)


def main() -> None:
    if len(sys.argv) < 2 or sys.argv[1] not in {"cli", "mcp"}:
        sys.stderr.write("Usage: launcher.py cli|mcp [args...]\n")
        raise SystemExit(2)

    mode = sys.argv[1]
    module = "mempalace.mcp_server" if mode == "mcp" else "mempalace"
    os.environ.pop("PYTHONPATH", None)
    _prepend_vendor_paths()
    sys.argv = [module, *sys.argv[2:]]
    runpy.run_module(module, run_name="__main__", alter_sys=True)


if __name__ == "__main__":
    main()
