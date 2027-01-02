#!/usr/bin/env python3
"""Single-command launcher for the Local LAN D&D Tabletop Web App."""

from __future__ import annotations

import argparse
import os
from pathlib import Path
import sys
import threading
import time
import webbrowser

import uvicorn

from server.pin_cli import validate_dm_pin
from server.updater import get_cached_update_status, stage_release_update
from server.version import APP_VERSION, UPDATE_EXIT_CODE


def _print_update_notice(info: dict) -> None:
    if not info.get("ok") or not info.get("update_available"):
        return
    latest = info.get("latest_version") or "new"
    sha_note = "SHA-256 available" if info.get("has_sha256") else "NO SHA-256 hash — will refuse"
    print("\n" + "*" * 62)
    print(f"  [UPDATE AVAILABLE] v{latest} (currently running v{APP_VERSION})")
    print(f"  Integrity: {sha_note}")
    print('  Type "update" and press Enter in THIS terminal to verify & install.')
    print("*" * 62 + "\n")
    sys.stdout.flush()


def _background_update_check() -> None:
    time.sleep(1.5)
    try:
        info = get_cached_update_status(refresh=True)
        _print_update_notice(info)
    except Exception:
        pass


def _host_terminal_loop(
    server: uvicorn.Server,
    base_dir: Path,
    state_box: dict[str, int],
    manager=None,
) -> None:
    """Listen ONLY on local host stdin so no network request can ever trigger updates or PIN resets."""
    while not server.should_exit:
        try:
            raw = sys.stdin.readline()
        except Exception:
            break
        if raw == "":
            # EOF (non-interactive or closed stdin)
            break
        cmd_raw = raw.strip()
        cmd = cmd_raw.lower()
        if not cmd:
            continue
        if cmd == "help":
            print(
                "\nHost terminal commands:\n"
                "  pin [digits]   Set a new DM PIN (numbers only, max 6 digits)\n"
                "  check          Check GitHub Releases for a newer version\n"
                "  update         Download, verify SHA-256, backup DB, stage & restart\n"
                "  update --force Re-verify & reinstall latest release even if same version\n"
                "  quit           Stop the server cleanly\n"
            )
            sys.stdout.flush()
            continue
        if cmd == "pin" or cmd.startswith("pin "):
            if manager is None:
                print("[ERROR] Campaign manager not available yet.")
                sys.stdout.flush()
                continue
            if cmd.startswith("pin "):
                pin_raw = cmd_raw[4:].strip()
            else:
                print("Enter new DM PIN (numbers only, max 6 digits, blank to cancel): ", end="", flush=True)
                try:
                    pin_raw = sys.stdin.readline()
                except Exception:
                    break
                if pin_raw == "":
                    break
                pin_raw = pin_raw.strip()
                if not pin_raw:
                    print("[HOST] Cancelled.")
                    sys.stdout.flush()
                    continue
            try:
                new_pin = validate_dm_pin(pin_raw)
            except ValueError as exc:
                print(f"[ERROR] {exc}")
                sys.stdout.flush()
                continue
            manager.state.setdefault("settings", {})["dm_pin"] = new_pin
            manager.save()
            print(f"[OK] DM PIN updated to {new_pin}. (Takes effect immediately for new DM logins.)")
            sys.stdout.flush()
            continue
        if cmd == "check":
            info = get_cached_update_status(refresh=True, min_refresh_interval=0.0)
            if not info.get("ok"):
                print(f"\n[UPDATER] {info.get('error') or 'Check failed.'}\n")
            elif info.get("update_available"):
                _print_update_notice(info)
            else:
                print(f"\n[UPDATER] Up to date! Running v{APP_VERSION} (latest: v{info.get('latest_version')}).\n")
            sys.stdout.flush()
            continue
        if cmd in ("quit", "exit"):
            print("\nStopping server cleanly...")
            if manager is not None:
                try:
                    manager.flush_for_shutdown()
                    print("[OK] Campaign data saved to data/campaign.db.")
                except Exception as exc:
                    print(f"[WARNING] Could not flush campaign DB before exit: {exc}")
            sys.stdout.flush()
            state_box["exit_code"] = 0
            server.should_exit = True
            break
        if cmd in ("update", "update --force"):
            force = cmd == "update --force"
            print("")
            if manager is not None:
                try:
                    manager.flush_for_shutdown()
                    print("[UPDATER] Campaign data saved & checkpointed to data/campaign.db.")
                except Exception as exc:
                    print(f"[WARNING] Could not flush campaign DB before update: {exc}")
            res = stage_release_update(base_dir, APP_VERSION, force=force)
            if res.get("ok"):
                print(
                    f"\n[UPDATER] v{res['version']} verified & staged. "
                    "Shutting down server cleanly to apply update...\n"
                )
                sys.stdout.flush()
                state_box["exit_code"] = UPDATE_EXIT_CODE
                server.should_exit = True
                break
            if res.get("up_to_date"):
                print("[UPDATER] Server stays running.\n")
            else:
                print(f"[UPDATER] Update aborted: {res.get('error')}. Server stays running.\n")
            sys.stdout.flush()
            continue
        print(f'[HOST] Unknown command {cmd!r}. Type "pin", "update", "check", "help", or "quit".')
        sys.stdout.flush()


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Host a local Wi-Fi D&D tabletop web app for a DM and up to 10 players."
    )
    parser.add_argument("--host", default="0.0.0.0", help="Bind address (default: 0.0.0.0 for LAN Wi-Fi)")
    parser.add_argument("--port", type=int, default=8000, help="Port to listen on (default: 8000)")
    parser.add_argument(
        "--pin",
        default=os.environ.get("DND_DM_PIN", "1234"),
        help="DM passcode for entering DM Mode (1-6 digits, numbers only; default: 1234)",
    )
    parser.add_argument(
        "--open",
        action="store_true",
        help="Automatically open the DM browser tab after starting",
    )
    parser.add_argument(
        "--no-open",
        action="store_true",
        help="Do not automatically open the DM browser tab (used on auto-restart after update)",
    )
    args = parser.parse_args()

    try:
        validated_pin = validate_dm_pin(args.pin)
    except ValueError as exc:
        print(f"[ERROR] Invalid --pin: {exc}")
        sys.exit(2)

    os.environ["DND_DM_PIN"] = validated_pin
    os.environ["DND_PORT"] = str(args.port)

    # Import after env vars are set
    from server.main import app, get_all_lan_ips, manager

    all_ips = get_all_lan_ips()
    lan_ip = all_ips[0]
    alt_ips = [ip for ip in all_ips[1:] if ip != lan_ip]
    active_pin = manager.state["settings"].get("dm_pin", validated_pin)
    base_dir = Path(__file__).resolve().parent

    print("\n" + "=" * 62)
    print(f"  D&D LOCAL TABLETOP SERVER IS READY  (v{APP_VERSION})")
    print("=" * 62)
    print(f"  DM Browser (this laptop):   http://localhost:{args.port}")
    print(f"  Players on same Wi-Fi:      http://{lan_ip}:{args.port}")
    for idx, alt_ip in enumerate(alt_ips[:4], start=1):
        label = "  Alternate adapter IP:" if idx == 1 else "                        "
        print(f"{label}      http://{alt_ip}:{args.port}")
    print(f"  DM Passcode (PIN):          {active_pin}")
    print("-" * 62)
    print("  Host Terminal Commands (local keyboard ONLY):")
    print('    pin      Set a new DM PIN (numbers only, max 6 digits)')
    print('    update   Verify SHA-256 hash & install latest GitHub release')
    print('    check    Check GitHub Releases for a newer version')
    print('    quit     Stop server cleanly')
    print("-" * 62)
    print("  Can't connect from another device?")
    print("    1. Type http:// (NOT https://) in the browser address bar.")
    print("    2. Windows: Right-click Fix_Windows_Firewall.bat -> Run as admin,")
    print("       and set your Wi-Fi network profile to Private (not Public).")
    print("    3. Disconnect VPNs / Guest Wi-Fi — see WIFI_TROUBLESHOOTING.md")
    print("-" * 62)
    print("  Tip: Keep this window open during your session.")
    print("       Press Ctrl+C to stop (campaign auto-saves to SQLite).")
    print("=" * 62 + "\n")
    sys.stdout.flush()

    if args.open and not args.no_open:
        threading.Timer(1.2, lambda: webbrowser.open(f"http://localhost:{args.port}")).start()

    config = uvicorn.Config(
        app,
        host=args.host,
        port=args.port,
        ws="wsproto",
        log_level="warning",
    )
    server = uvicorn.Server(config)
    state_box = {"exit_code": 0}

    threading.Thread(target=_background_update_check, daemon=True).start()
    if sys.stdin is not None and sys.stdin.isatty():
        threading.Thread(
            target=_host_terminal_loop,
            args=(server, base_dir, state_box, manager),
            daemon=True,
        ).start()

    try:
        server.run()
    except KeyboardInterrupt:
        print("\nServer stopped cleanly. Your campaign is saved.")
    except OSError as exc:
        print(f"\n[ERROR] Could not start server on port {args.port}: {exc}")
        print(f"Tip: Another program may already be using port {args.port}. Try running with --port 8080.")
        sys.exit(1)
    finally:
        try:
            manager.flush_for_shutdown()
        except Exception:
            pass

    if state_box["exit_code"] == UPDATE_EXIT_CODE:
        print(
            "[UPDATER] If you did not launch via Start_DnD_Tabletop.bat / start.sh, "
            "run: python -m server.updater --apply"
        )
        sys.stdout.flush()
        sys.exit(UPDATE_EXIT_CODE)


if __name__ == "__main__":
    main()
