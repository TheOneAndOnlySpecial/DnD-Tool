"""Shared numeric-only (1-6 digits) DM PIN validation and host-terminal setup CLI."""

from __future__ import annotations

import argparse
from pathlib import Path
import re
import sys

DM_PIN_RE = re.compile(r"^[0-9]{1,6}$")
DM_PIN_ERROR = "DM PIN must be 1 to 6 digits (numbers 0-9 only)."


def validate_dm_pin(raw: str) -> str:
    """Validate and return a numeric-only DM PIN (1 to 6 digits)."""
    cleaned = str(raw if raw is not None else "").strip()
    if not DM_PIN_RE.fullmatch(cleaned):
        raise ValueError(DM_PIN_ERROR)
    return cleaned


def _get_current_pin(db_path: Path) -> str:
    if not db_path.is_file():
        return "1234"
    try:
        from server.state import CampaignManager

        mgr = CampaignManager(db_path)
        return str(mgr.state.get("settings", {}).get("dm_pin") or "1234")
    except Exception:
        return "1234"


def set_dm_pin_in_db(base_dir: Path, new_pin: str) -> str:
    """Validate ``new_pin`` and persist it into ``data/campaign.db``."""
    pin = validate_dm_pin(new_pin)
    base_dir = Path(base_dir).resolve()
    data_dir = base_dir / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    db_path = data_dir / "campaign.db"

    from server.state import CampaignManager

    mgr = CampaignManager(db_path, dm_pin=pin)
    mgr.state.setdefault("settings", {})["dm_pin"] = pin
    mgr.flush_for_shutdown()
    return pin


def prompt_and_set_dm_pin(base_dir: Path) -> str:
    """Interactively prompt the host to set a numeric-only (max 6 digits) DM PIN."""
    base_dir = Path(base_dir).resolve()
    db_path = base_dir / "data" / "campaign.db"
    current = _get_current_pin(db_path)

    while True:
        try:
            raw = input(
                f"Set DM PIN (numbers only, max 6 digits — press Enter to keep '{current}'): "
            )
        except (EOFError, KeyboardInterrupt):
            print("")
            return current
        cleaned = raw.strip()
        if not cleaned:
            print(f"[OK] Keeping DM PIN '{current}'.")
            return current
        try:
            pin = set_dm_pin_in_db(base_dir, cleaned)
        except ValueError as exc:
            print(f"[ERROR] {exc} Try again.")
            continue
        print(f"[OK] DM PIN saved to data/campaign.db ({pin}).")
        return pin


def _cli_main() -> int:
    parser = argparse.ArgumentParser(description="Set the numeric-only (max 6 digits) DM PIN for DnD-Tool.")
    parser.add_argument("--interactive", action="store_true", help="Prompt interactively on stdin")
    parser.add_argument("--pin", default=None, help="Set the DM PIN non-interactively (1-6 digits)")
    parser.add_argument("--dir", default="", help="App directory (default: repo root)")
    args = parser.parse_args()

    base_dir = Path(args.dir).resolve() if args.dir else Path(__file__).resolve().parent.parent

    if args.pin is not None:
        try:
            pin = set_dm_pin_in_db(base_dir, args.pin)
        except ValueError as exc:
            print(f"[ERROR] {exc}")
            return 1
        print(f"[OK] DM PIN saved to data/campaign.db ({pin}).")
        return 0

    if args.interactive or (sys.stdin is not None and sys.stdin.isatty()):
        prompt_and_set_dm_pin(base_dir)
        return 0

    parser.print_help()
    return 1


if __name__ == "__main__":
    raise SystemExit(_cli_main())
