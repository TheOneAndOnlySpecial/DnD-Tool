#!/usr/bin/env python3
"""Single-command launcher for the Local LAN D&D Tabletop Web App."""

from __future__ import annotations

import argparse
import os
import sys

import uvicorn


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Host a local Wi-Fi D&D tabletop web app for a DM and up to 10 players."
    )
    parser.add_argument("--host", default="0.0.0.0", help="Bind address (default: 0.0.0.0 for LAN Wi-Fi)")
    parser.add_argument("--port", type=int, default=8000, help="Port to listen on (default: 8000)")
    parser.add_argument(
        "--pin",
        default=os.environ.get("DND_DM_PIN", "1234"),
        help="DM passcode for entering DM Mode (default: 1234)",
    )
    args = parser.parse_args()

    os.environ["DND_DM_PIN"] = str(args.pin)
    os.environ["DND_PORT"] = str(args.port)

    # Import after env vars are set
    from server.main import get_lan_ip, manager

    lan_ip = get_lan_ip()
    active_pin = manager.state["settings"].get("dm_pin", args.pin)

    print("\n" + "=" * 62)
    print("  D&D LOCAL TABLETOP SERVER IS READY")
    print("=" * 62)
    print(f"  DM Browser (this laptop):   http://localhost:{args.port}")
    print(f"  Players on same Wi-Fi:      http://{lan_ip}:{args.port}")
    print(f"  DM Passcode (PIN):          {active_pin}")
    print("-" * 62)
    print("  Tip: Keep this window open during your session.")
    print("       Press Ctrl+C to stop (campaign auto-saves to SQLite).")
    print("=" * 62 + "\n")
    sys.stdout.flush()

    uvicorn.run(
        "server.main:app",
        host=args.host,
        port=args.port,
        ws="wsproto",
        log_level="warning",
    )


if __name__ == "__main__":
    main()
