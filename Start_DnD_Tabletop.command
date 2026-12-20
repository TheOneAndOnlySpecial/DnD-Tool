#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

echo "=============================================================="
echo "  DnD-Tool — Local Wi-Fi Tabletop Launcher (macOS)"
echo "=============================================================="
echo ""

PY_EXE=""
if [ -x ".venv/bin/python" ] && [ -f ".venv/.deps_installed" ]; then
  PY_EXE=".venv/bin/python"
elif [ -f ".dnd_linked_venv" ]; then
  LINKED="$(tr -d '\r\n' < .dnd_linked_venv)"
  if [ -n "$LINKED" ] && [ -x "$LINKED" ]; then
    PY_EXE="$LINKED"
    echo "Using linked Python environment: $PY_EXE"
  fi
fi

if [ -z "$PY_EXE" ]; then
  if ! command -v python3 >/dev/null 2>&1; then
    echo "[ERROR] Python 3 was not found on this Mac."
    echo "Install Python 3.10+ from https://www.python.org/downloads/ and try again."
    echo ""
    read -r -p "Press Enter to close..."
    exit 1
  fi
  if [ ! -x ".venv/bin/python" ]; then
    echo "Creating local Python environment (.venv) — first time only..."
    python3 -m venv .venv
  fi
  if [ ! -f ".venv/.deps_installed" ]; then
    echo "Installing required packages (needs internet only on first run)..."
    .venv/bin/python -m pip install --upgrade pip >/dev/null 2>&1 || true
    .venv/bin/python -m pip install -r requirements.txt
    touch .venv/.deps_installed
  fi
  PY_EXE=".venv/bin/python"
fi

echo "Starting DnD-Tool server..."
echo ""
"$PY_EXE" app.py --open "$@"
