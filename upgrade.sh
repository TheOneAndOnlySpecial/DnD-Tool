#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

echo "=============================================================="
echo "  DnD-Tool — Upgrade from Previous Version (macOS / Linux)"
echo "=============================================================="
echo ""

FROM_DIR="${1:-}"
EXTRA_ARGS=()
if [ $# -ge 2 ]; then
  shift
  EXTRA_ARGS=("$@")
fi

if [ -z "$FROM_DIR" ]; then
  read -r -p "Enter path to your PREVIOUS DnD-Tool folder: " FROM_DIR
fi

FROM_DIR="${FROM_DIR/#\~/$HOME}"
if [ ! -d "$FROM_DIR" ]; then
  echo "[ERROR] Directory not found: $FROM_DIR"
  exit 1
fi

PY_EXE=""
if [ -x "$FROM_DIR/.venv/bin/python" ]; then
  PY_EXE="$FROM_DIR/.venv/bin/python"
elif [ -x "$FROM_DIR/bin/python" ]; then
  PY_EXE="$FROM_DIR/bin/python"
elif command -v python3 >/dev/null 2>&1; then
  PY_EXE="$(command -v python3)"
else
  echo "[ERROR] Python 3.10+ is required."
  exit 1
fi

if [ ${#EXTRA_ARGS[@]} -eq 0 ]; then
  echo ""
  echo "How should the previous Python environment (.venv) be connected?"
  echo "  [1] Copy into this new folder (Recommended — self-contained & offline)"
  echo "  [2] Connect directly to previous .venv (Instant, zero extra disk space)"
  echo "  [3] Copy campaign data & maps only"
  read -r -p "Choose [1/2/3] (default 1): " MODE_CHOICE
  case "$MODE_CHOICE" in
    2) EXTRA_ARGS=("--link-venv") ;;
    3) EXTRA_ARGS=("--data-only") ;;
  esac
fi

"$PY_EXE" upgrade.py --from "$FROM_DIR" "${EXTRA_ARGS[@]}"
echo ""
echo "Upgrade complete! Run './start.sh' (or Start_DnD_Tabletop.command on macOS) to launch."
