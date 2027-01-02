# DnD-Tool (v1) — Local LAN D&D Tabletop

A self-contained, Python-hosted web application for in-person D&D sessions. Run it on the **DM's laptop** and share the local Wi-Fi URL with up to **10 players** — no downloads, no installs, no external servers, and works 100% offline.

## Quick Start (DM Laptop)

> **Giving this folder as a ZIP to a friend?** See **[`HOW_TO_RUN.md`](HOW_TO_RUN.md)** for a beginner-friendly step-by-step setup guide.
> **Can't connect from another laptop, phone, or tablet?** See **[`WIFI_TROUBLESHOOTING.md`](WIFI_TROUBLESHOOTING.md)** (on Windows, right-click **`Fix_Windows_Firewall.bat`** → **Run as administrator**).

### Option A — 1-Click Setup & Launch (Recommended)
- **Windows (even with NOTHING installed — no Python/pip needed!)**:
  1. **First install**: Double-click **`Setup_Windows.bat`** (automatically installs Python 3.12 if missing, creates `.venv`, installs all pip packages, and verifies everything).
  2. **Upgrading from an older folder**: Double-click **`Upgrade_From_Previous.bat`** and point it at your previous DnD-Tool folder to copy your campaign DB, maps, and Python `.venv` in seconds (100% offline!).
  3. Double-click **`Start_DnD_Tabletop.bat`** anytime to launch!
- **macOS**: Right-click `Start_DnD_Tabletop.command` → **Open** (first time only), or run `./setup.sh` / `./upgrade.sh` then `./start.sh`.
- **Linux**: Run `./setup.sh` once (or `./upgrade.sh /path/to/old/DnD-Tool`), then `./start.sh`.

### Option B — Manual Terminal
1. Install Python 3.10+ and dependencies:
   ```bash
   pip install -r requirements.txt
   ```
2. Launch the tabletop host:
   ```bash
   python3 app.py --port 8000 --pin 1234
   ```
3. Share the printed LAN URL (`http://<DM-LAN-IP>:8000`) with players on the same Wi-Fi, and log in as DM with your PIN.

## v1 Features

- **Edge-to-Edge Battle Map & LMB/RMB Controls**: Upload PNG/JPG/WebP maps, toggle grid & snapping, drag tokens directly, 1-click resize (`Tiny`–`Gargantuan`) or drag the resize handle, plus right-click context menus on tokens, chests, room zones, and open canvas.
- **Saved Rooms & Room Builder**: Upload room images offline from the live table, pre-place monsters/allies and loot-filled Chests, save to SQLite, and push any room live in 1 click.
- **Large Map Builder & Exploration Mode**: Pre-assign rectangular room zones on large maps so players only see rooms they have visited; click **Open Room** (or RMB on a zone) to reveal rooms to everyone immediately.
- **Custom Enemy Maker & Item Library**: Build reusable enemy templates (drag & drop onto the battle map) and custom items (1-click send to Bag of Holding or players).
- **Character Sheet, Saved Library & PDF Import**: Fully editable 5e sheet (HP, Bonus/Temp HP, Spell Slots L1–9, abilities, skills, attacks, conditions, notes), local Saved Characters library, JSON export/import, and zero-dependency **D&D 5e PDF Character Import**.
- **Bag of Holding & Drag-and-Drop Inventory**: Shared Bag of Holding (500 lb weight tracking) + personal backpacks with HTML5 drag-and-drop transfers.
- **DM Presaved Player Upgrades**: Prepare stat overwrites (Level, HP, Max HP, Temp HP, AC, Abilities, Spell Slots) and additive loot/gold/spells ahead of time and push to any player(s) without overwriting existing inventory.
- **DM-Initiated Secret Direct Messages & Groups**: Private 1-on-1 whispers and custom secret group channels strictly initiated by the DM, with per-player reply permissions, member removal, and close/reopen controls.
- **Fog of War, Initiative Tracker & Digital/Physical Dice**: Toggleable Fog of War brush, toggleable Initiative Tracker with turn highlight and **Next Turn**, plus digital rolling and manual physical dice logging.
- **Google Sans Monochrome UI (Dark & Light Modes)**: Full-bleed edge-to-edge Player UI, collapsible left Side Toolbar, subtle gradients, and 1-click **Fill with Default Test Data**.

## Updating DnD-Tool (Host Terminal Only)

When a newer GitHub Release is published, the DM view shows a read-only update notice. For security, updates **cannot** be triggered from a web browser — only someone at the host PC keyboard can install them:

1. Click the open **`Start_DnD_Tabletop.bat`** (Windows) or **`start.sh`** / **`Start_DnD_Tabletop.command`** (Linux/macOS) terminal window.
2. Type **`update`** and press **Enter** (you can also type `check` to check releases or `quit` to stop).
3. The updater downloads the release over HTTPS, **verifies its SHA-256 hash** against `SHA256SUMS.txt` (and GitHub's asset digest), backs up `data/campaign.db`, stops Python cleanly to avoid Windows file locks, swaps app files (leaving `data/` and `.venv/` untouched), updates `requirements.txt` only if changed, and restarts automatically.

*(For offline folder-to-folder upgrades, `Upgrade_From_Previous.bat` / `upgrade.sh` still works too.)*

## Running Tests

```bash
python3 -m unittest tests/test_tabletop.py -v
```
