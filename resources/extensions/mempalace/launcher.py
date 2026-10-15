#!/usr/bin/env python3
"""Run MemPalace with plugin-owned package dependencies.

Python itself is supplied by PiAgentUI runtime/python or by the host system.
This launcher only adds the MemPalace plugin's vendor site-packages directory.
"""

from __future__ import annotations

import os
import json
import importlib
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
    if len(sys.argv) < 2 or sys.argv[1] not in {"cli", "mcp", "worker"}:
        sys.stderr.write("Usage: launcher.py cli|mcp|worker [args...]\n")
        raise SystemExit(2)

    mode = sys.argv[1]
    module = "mempalace.mcp_server" if mode in {"mcp", "worker"} else "mempalace"
    os.environ.pop("PYTHONPATH", None)
    _prepend_vendor_paths()
    sys.argv = [module, *sys.argv[2:]]
    if mode != "worker":
        runpy.run_module(module, run_name="__main__", alter_sys=True)
        return

    # The host owns the process and provides the modern MCP connection.  This
    # private line protocol only carries business calls; it is never exposed
    # as an MCP transport or advertised as a second protocol implementation.
    server = importlib.import_module(module)
    restore = getattr(server, "_restore_stdout", None)
    if callable(restore):
        restore()
    for line in sys.stdin:
        request = None
        try:
            request = json.loads(line)
            if not isinstance(request, dict):
                raise ValueError("Worker request must be an object")
            if request.get("method") == "shutdown":
                break
            if request.get("method") not in {"tools/list", "tools/call"}:
                raise ValueError("Unknown business worker method")
            result = server.handle_request(request)
            sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
            sys.stdout.flush()
        except Exception as error:
            sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": request.get("id") if isinstance(request, dict) else None,
                                         "error": {"code": -32000, "message": str(error)}}, ensure_ascii=False) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
