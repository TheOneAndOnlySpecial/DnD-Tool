#!/usr/bin/env python3
"""Upgradability & Migration Utility for DnD-Tool.

Connects to a previous DnD-Tool directory (or its .venv / data folder), safely copies
your campaign SQLite database (with WAL checkpointing via sqlite3 backup API) and
uploaded maps/handouts, and either:
  - Copies installed Python packages into a fresh local .venv (fast, 100% offline,
    no broken Windows Scripts/*.exe path shims), OR
  - Links directly to the previous .venv via .dnd_linked_venv (--link-venv).

Usage:
  python3 upgrade.py --from "/path/to/old/DnD-Tool"
  python3 upgrade.py --from "/path/to/old/DnD-Tool" --link-venv
  python3 upgrade.py --from "/path/to/old/DnD-Tool" --data-only
"""

from __future__ import annotations

import argparse
import os
import shutil
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

REQUIRED_IMPORTS = ("fastapi", "uvicorn", "multipart", "wsproto", "PIL")


def _find_venv_python(venv_dir: Path) -> Path | None:
    for rel in (
        Path("Scripts") / "python.exe",
        Path("bin") / "python3",
        Path("bin") / "python",
    ):
        cand = venv_dir / rel
        if cand.is_file():
            return cand
    return None


def _find_site_packages(venv_dir: Path) -> Path | None:
    # Windows layout: .venv/Lib/site-packages
    win_sp = venv_dir / "Lib" / "site-packages"
    if win_sp.is_dir():
        return win_sp
    # POSIX layout: .venv/lib/python3.X/site-packages
    lib_dir = venv_dir / "lib"
    if lib_dir.is_dir():
        for child in sorted(lib_dir.glob("python*/site-packages")):
            if child.is_dir():
                return child
    return None


def _resolve_source_root(raw_path: str) -> tuple[Path, Path | None]:
    """Resolve user-supplied path to (old_project_root, explicit_venv_dir_or_None)."""
    p = Path(raw_path).expanduser().resolve()
    if not p.exists():
        raise FileNotFoundError(f"Previous path does not exist: {p}")

    # User might point straight at old .venv or old data folder
    if _find_venv_python(p) is not None:
        return p.parent, p
    if p.name.lower() == "data" and (p / "campaign.db").exists():
        return p.parent, None
    return p, None


def _verify_python_deps(py_exe: Path) -> bool:
    code = "import " + ", ".join(REQUIRED_IMPORTS)
    try:
        res = subprocess.run(
            [str(py_exe), "-c", code],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=20,
        )
        return res.returncode == 0
    except Exception:
        return False


def migrate_data(src_root: Path, dst_root: Path) -> dict[str, int | bool | str | None]:
    """Safely migrate SQLite campaign.db and data/maps/* from src_root to dst_root."""
    src_data = src_root / "data"
    dst_data = dst_root / "data"
    result: dict[str, int | bool | str | None] = {
        "db_copied": False,
        "maps_copied": 0,
        "backup_dir": None,
    }

    if not src_data.is_dir():
        return result

    if src_data.resolve() == dst_data.resolve():
        raise ValueError("Source and destination folders are the exact same directory.")

    # Back up any pre-existing data in the new folder before overwriting
    if dst_data.exists() and any(dst_data.iterdir()):
        stamp = time.strftime("%Y%m%d_%H%M%S")
        backup_dir = dst_root / f"data_backup_{stamp}"
        shutil.copytree(dst_data, backup_dir)
        result["backup_dir"] = str(backup_dir)

    dst_data.mkdir(parents=True, exist_ok=True)

    # 1. SQLite database backup (cleanly captures WAL transactions without corruption)
    src_db = src_data / "campaign.db"
    dst_db = dst_data / "campaign.db"
    if src_db.is_file():
        # Remove stale WAL/SHM in destination before writing fresh backup
        for suffix in ("-wal", "-shm"):
            stale = dst_data / f"campaign.db{suffix}"
            if stale.exists():
                stale.unlink()
        try:
            src_conn = sqlite3.connect(str(src_db))
            dst_conn = sqlite3.connect(str(dst_db))
            try:
                src_conn.backup(dst_conn)
            finally:
                dst_conn.close()
                src_conn.close()
            result["db_copied"] = True
        except Exception:
            # Fallback to direct file copy (+ WAL/SHM if present)
            shutil.copy2(src_db, dst_db)
            for suffix in ("-wal", "-shm"):
                sf = src_data / f"campaign.db{suffix}"
                if sf.is_file():
                    shutil.copy2(sf, dst_data / f"campaign.db{suffix}")
            result["db_copied"] = True

    # 2. Uploaded maps, rooms, and handout images
    src_maps = src_data / "maps"
    dst_maps = dst_data / "maps"
    if src_maps.is_dir():
        dst_maps.mkdir(parents=True, exist_ok=True)
        count = 0
        for item in src_maps.iterdir():
            if item.is_file() and not item.is_symlink():
                shutil.copy2(item, dst_maps / item.name)
                count += 1
        result["maps_copied"] = count

    return result


def migrate_venv(
    src_root: Path,
    dst_root: Path,
    *,
    explicit_venv: Path | None = None,
    link_only: bool = False,
    allow_pip_fallback: bool = True,
) -> dict[str, object]:
    """Connect to or clone a previous .venv into dst_root cleanly (offline-friendly)."""
    src_venv = explicit_venv or (src_root / ".venv")
    src_py = _find_venv_python(src_venv) if src_venv.is_dir() else None
    link_file = dst_root / ".dnd_linked_venv"

    if not src_py:
        return {"status": "missing", "message": f"No previous .venv found in {src_root}."}

    # Mode A: Link directly to previous .venv without copying packages
    if link_only:
        deps_ok = _verify_python_deps(src_py)
        if not deps_ok and allow_pip_fallback and (dst_root / "requirements.txt").is_file():
            subprocess.run(
                [str(src_py), "-m", "pip", "install", "-r", str(dst_root / "requirements.txt")],
                check=False,
            )
            deps_ok = _verify_python_deps(src_py)
        link_file.write_text(str(src_py.resolve()) + "\n", encoding="utf-8")
        return {
            "status": "linked",
            "python": str(src_py.resolve()),
            "deps_verified": deps_ok,
        }

    # Mode B: Self-contained local .venv built with the same base Python + copied site-packages
    dst_venv = dst_root / ".venv"
    if link_file.exists():
        link_file.unlink()

    # Determine base Python interpreter so the new .venv has valid local shims
    base_py = Path(sys.executable)
    try:
        probe = subprocess.run(
            [str(src_py), "-c", "import sys; print(sys._base_executable)"],
            capture_output=True,
            text=True,
            timeout=10,
        )
        cand_base = Path(probe.stdout.strip())
        if probe.returncode == 0 and cand_base.is_file():
            base_py = cand_base
    except Exception:
        pass

    dst_py = _find_venv_python(dst_venv)
    if not dst_py:
        subprocess.run([str(base_py), "-m", "venv", str(dst_venv)], check=True)
        dst_py = _find_venv_python(dst_venv)

    if not dst_py:
        raise RuntimeError(f"Could not create local virtual environment at {dst_venv}")

    src_sp = _find_site_packages(src_venv)
    dst_sp = _find_site_packages(dst_venv)
    copied_packages = False
    if src_sp and dst_sp and src_sp.resolve() != dst_sp.resolve():
        # Copy installed packages directly (100% offline, ~1–2s!)
        for entry in src_sp.iterdir():
            # Skip pip/setuptools internals that already exist in fresh venv
            if entry.name.startswith(("pip", "setuptools", "_virtualenv")):
                continue
            target = dst_sp / entry.name
            if entry.is_dir():
                if target.exists():
                    shutil.rmtree(target)
                shutil.copytree(entry, target, symlinks=False)
            elif entry.is_file():
                shutil.copy2(entry, target)
        copied_packages = True

    deps_ok = _verify_python_deps(dst_py)
    if not deps_ok and allow_pip_fallback and (dst_root / "requirements.txt").is_file():
        subprocess.run(
            [str(dst_py), "-m", "pip", "install", "-r", str(dst_root / "requirements.txt")],
            check=False,
        )
        deps_ok = _verify_python_deps(dst_py)

    if deps_ok:
        (dst_venv / ".deps_installed").write_text("ok\n", encoding="ascii")

    return {
        "status": "copied",
        "python": str(dst_py.resolve()),
        "copied_packages": copied_packages,
        "deps_verified": deps_ok,
    }


def run_upgrade(
    from_path: str,
    dst_root: Path | None = None,
    *,
    link_venv: bool = False,
    data_only: bool = False,
    no_pip: bool = False,
) -> dict[str, object]:
    target_root = (dst_root or Path(__file__).resolve().parent).resolve()
    src_root, explicit_venv = _resolve_source_root(from_path)

    data_res = migrate_data(src_root, target_root)
    env_res: dict[str, object]
    if data_only:
        env_res = {"status": "skipped"}
    else:
        env_res = migrate_venv(
            src_root,
            target_root,
            explicit_venv=explicit_venv,
            link_only=link_venv,
            allow_pip_fallback=not no_pip,
        )

    return {
        "source": str(src_root),
        "destination": str(target_root),
        "data": data_res,
        "env": env_res,
    }


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Upgrade DnD-Tool by migrating campaign data & Python .venv from a previous install."
    )
    parser.add_argument(
        "--from",
        dest="from_path",
        required=True,
        help="Path to the previous DnD-Tool folder (or its .venv / data subfolder)",
    )
    parser.add_argument(
        "--link-venv",
        action="store_true",
        help="Connect directly to the previous .venv instead of copying packages into this folder",
    )
    parser.add_argument(
        "--data-only",
        action="store_true",
        help="Copy only campaign data & maps (skip Python .venv migration)",
    )
    parser.add_argument(
        "--no-pip",
        action="store_true",
        help="Strictly offline: do not call pip if dependencies are missing",
    )
    args = parser.parse_args()

    print("=" * 62)
    print("  DnD-Tool — Upgrade & Previous Environment Migration")
    print("=" * 62)
    summary = run_upgrade(
        args.from_path,
        link_venv=args.link_venv,
        data_only=args.data_only,
        no_pip=args.no_pip,
    )
    data_info = summary["data"]
    env_info = summary["env"]

    print(f"  Previous folder:  {summary['source']}")
    print(f"  New folder:       {summary['destination']}")
    print("-" * 62)
    if data_info["backup_dir"]:
        print(f"  Existing data backed up to: {data_info['backup_dir']}")
    print(f"  Campaign DB copied:  {'Yes (SQLite safe backup)' if data_info['db_copied'] else 'No DB found'}")
    print(f"  Map/Handout images:  {data_info['maps_copied']} file(s) copied")
    print(f"  Python environment:  {env_info['status']}", end="")
    if env_info.get("deps_verified"):
        print(" (all dependencies verified!)")
    elif env_info["status"] in ("copied", "linked"):
        print(" (some new dependencies may need Setup to install)")
    else:
        print("")
    print("=" * 62)


if __name__ == "__main__":
    main()
