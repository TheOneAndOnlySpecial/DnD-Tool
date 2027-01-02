#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

echo "=============================================================="
echo "  DnD-Tool — Setup Script (macOS / Linux)"
echo "=============================================================="
echo ""

if ! command -v python3 >/dev/null 2>&1; then
  echo "[ERROR] Python 3.10+ is required."
  echo "  macOS:  Install from https://www.python.org/downloads/ or run 'brew install python@3.12'"
  echo "  Ubuntu: Run 'sudo apt-get update && sudo apt-get install -y python3 python3-venv python3-pip'"
  exit 1
fi

echo "[1/3] Creating local virtual environment (.venv)..."
if [ ! -x ".venv/bin/python" ]; then
  python3 -m venv .venv
fi

echo "[2/3] Installing required Python libraries from requirements.txt..."
.venv/bin/python -m pip install --upgrade pip --quiet || true
.venv/bin/python -m pip install -r requirements.txt

echo "[3/3] Verifying installed libraries..."
.venv/bin/python -c "import fastapi, uvicorn, multipart, wsproto, PIL; print('All dependencies verified!')"
touch .venv/.deps_installed

if [ -t 0 ]; then
  echo ""
  .venv/bin/python -m server.pin_cli --interactive
fi

echo ""
echo "Setup complete! Run './start.sh' (or double-click Start_DnD_Tabletop.command on macOS) to launch."
