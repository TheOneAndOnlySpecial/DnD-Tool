# How to Run DnD-Tool (Step-by-Step Guide)

Everything you need to host a local D&D session for **1 DM + up to 10 players** is inside this folder.
Only the **DM's laptop** runs the app — **players install nothing** and just open a website over your local Wi-Fi.

---

## 1. Brand-New Windows PC? (Zero Prerequisites!)

If the DM's laptop has **nothing installed except Windows** (no Python, no pip, no tools):

1. **Unzip** this folder anywhere (for example, Desktop or Documents).
2. **Double-click `Setup_Windows.bat`** *(needs internet for ~1 minute this first time only)*.
   - Automatically checks for Python 3.10+ and **downloads & installs Python 3.12 silently** for your user account if missing (no Administrator password required!).
   - Creates a clean local `.venv` folder inside this directory.
   - Installs every required `pip` package from `requirements.txt` (`FastAPI`, `Uvicorn`, `python-multipart`, `wsproto`, `Pillow`) and runs an automatic import check.
   - Asks if you want to launch DnD-Tool right away!
3. After that one-time setup, **the app works 100% offline** — just double-click **`Start_DnD_Tabletop.bat`** whenever you play!

*(Even if you skip straight to `Start_DnD_Tabletop.bat`, it will automatically run `Setup_Windows.bat` for you on the first launch.)*

### Upgrading from an Older DnD-Tool Version? (Fast & Offline!)
If you already set up an earlier version of DnD-Tool in another folder, you do **not** need to reinstall Python packages or re-upload your maps:
- **Windows**: Double-click **`Upgrade_From_Previous.bat`** and pick your old DnD-Tool folder! It safely backs up and copies your SQLite campaign database (`data/campaign.db`), saved characters, and `data/maps/*` images, and either copies your previous `.venv` packages into the new folder (offline, ~2 seconds) or connects directly to your previous `.venv`.
- **macOS / Linux**: Run `./upgrade.sh /path/to/old/DnD-Tool` (or `python3 upgrade.py --from /path/to/old/DnD-Tool`).

### Built-In Terminal Updater (SHA-256 Verified, No Manual Redownload!)
When a newer release is available on GitHub, the DM screen displays a read-only notification banner (and **Settings → App Updates (Host Terminal Only)** shows the version details). For maximum security, updates **must be typed into the open host terminal window**:
1. Click the open **`Start_DnD_Tabletop.bat`** (Windows) or **`start.sh`** / **`Start_DnD_Tabletop.command`** terminal window.
2. Type **`update`** and press **Enter** (`check` checks for releases; `quit` stops the server).
3. DnD-Tool downloads the release over HTTPS, verifies its **SHA-256 hash** (refusing mismatches or unsigned releases), backs up `data/campaign.db`, stops Python safely so Windows never hits file locks, swaps only app files (never touches `data/` or `.venv/`), and restarts automatically — connected browsers reload smoothly.

---

## 2. Launching on Windows, macOS, or Linux

- **Windows**:
  - First time: Double-click **`Setup_Windows.bat`**
  - Every session after: Double-click **`Start_DnD_Tabletop.bat`**
- **macOS**:
  - First time: Right-click **`Start_DnD_Tabletop.command`** → click **Open** *(or run `./setup.sh` then `./start.sh` in Terminal; requires Python 3.10+ from https://www.python.org/downloads/)*
- **Linux**:
  - Open a terminal in this folder and run `./setup.sh` (first time), then `./start.sh`

What happens automatically when you launch:
1. A terminal window opens showing three important lines:
   ```text
   DM Browser (this laptop):   http://localhost:8000
   Players on same Wi-Fi:      http://192.168.1.42:8000
   DM Passcode (PIN):          1234
   ```
2. Your browser opens automatically to the tabletop Lobby!
3. **Keep that terminal window open** during your game. Press `Ctrl+C` (or close the window) when finished — your entire campaign auto-saves to `data/campaign.db`.

---

## 3. Manual Terminal Launch (Optional Custom Port or PIN)

If you prefer running manually or want a custom DM PIN / port:

```bash
pip install -r requirements.txt
python3 app.py --port 8000 --pin 1234
```
*(Replace `1234` with any DM passcode you like, or change the PIN anytime inside **Settings**.)*

---

## 4. How Players Join (Zero Installs!)

1. Make sure all player laptops/tablets are connected to the **same Wi-Fi network** (or the same mobile hotspot) as the DM's laptop.
2. Tell players to open Chrome, Edge, Safari, or Firefox and type the **`Players on same Wi-Fi`** address printed in the DM's terminal (for example `http://192.168.1.42:8000`).
3. Players can:
   - Click **Import Character PDF** right on the Lobby screen to load a D&D 5e / D&D Beyond character PDF.
   - Enter their name & character name (or pick a saved character) and click **Join Table as Player**.
   - Rejoin their existing seat in 1 click if they refresh or close their browser.

> **Windows Firewall Pop-up**: The first time you run the app on Windows, Windows Security may ask *"Allow Python to communicate on these networks?"*. Check **Private networks** and click **Allow access** so other laptops on the Wi-Fi can connect.

---

## 5. Quick First-Session Cheat Sheet

- **Want to test immediately?** Click **Fill with Default Test Data** in the Lobby (or in DM **Settings**) to populate 4 demo heroes, enemies, chests, Bag of Holding loot, presaved upgrades, and example secret DM messages.
- **DM View**: Enter the DM PIN (`1234` by default) in the Lobby. All DM tools live in the left **Side Toolbar** (click the top-left `☰` button to expand labels).
- **Controls**:
  - **Left-Click (LMB)**: Drag tokens/chests, click your character token to open your sheet, drag empty map to pan, double-click to ping.
  - **Right-Click (RMB)**: Quick context menu on tokens (resize `Tiny`–`Gargantuan`, HP `+/-`, hide/reveal, duplicate), chests (lock/unlock/loot), room zones (1-click Open/Close Room), or open map; RMB-drag pans the map.
  - **Drag & Drop**: Drag inventory items between Personal Inventory and Bag of Holding, drag Enemy templates straight onto the map, or drop PNG maps into Map/Room Builder.
- **Presaved Upgrades**: In the DM toolbar → **Upgrades**, save level-ups or loot drops ahead of time and push them to players — chosen stats overwrite cleanly while items/gold/spells **add** without erasing existing inventory.
- **Secret DM Messages**: In **Messages**, only the DM can create 1-on-1 whispers or secret groups, choose who can reply, remove players, or close threads.

---

## 6. Backing Up or Moving Your Campaign

- Everything auto-saves into the `data/` folder (`data/campaign.db` + uploaded images in `data/maps/`).
- To back up or transfer a campaign cleanly, open DM **Settings** → **Export Campaign Backup (.json)**, or simply zip the whole folder including `data/`.

---

## 7. Troubleshooting

> **Players on another laptop/phone/tablet can't open the Wi-Fi URL?**
> See the full step-by-step checklist in **[`WIFI_TROUBLESHOOTING.md`](WIFI_TROUBLESHOOTING.md)** (also accessible anytime via the **Can't Connect?** button in the Lobby).

Quick top fixes:
- **Windows Firewall blocking other devices (#1 cause)**:
  1. Right-click **`Fix_Windows_Firewall.bat`** → **Run as administrator** to allow TCP port `8000` automatically.
  2. In **Windows Settings → Network & internet → Wi-Fi → *(your network)* → Network profile type**, switch from **Public network** to **Private network**.
- **Typing `https://` instead of `http://`**: Always type `http://` (e.g. `http://192.168.1.42:8000`) — mobile browsers often auto-add `https://`, which fails on a local LAN IP.
- **Wrong IP from VPN / WSL / VirtualBox**: Disconnect your VPN (or enable *Allow LAN access*) and check the alternate URLs printed in the DM terminal or via `ipconfig` (`Wireless LAN adapter Wi-Fi` → `IPv4 Address`).
- **Guest / School / Hotel Wi-Fi (AP Isolation)**: Many public/guest routers block device-to-device traffic. Use a **phone or laptop Mobile Hotspot** instead (uses virtually zero mobile data).
- **iPhone / iPad**: Enable **Settings → Privacy & Security → Local Network** for Safari/Chrome.
- **macOS / Linux Firewall**: Allow Python under **System Settings → Network → Firewall** (macOS) or run `sudo ufw allow 8000/tcp` (Ubuntu/Debian).
- **"Python was not found" (Windows)**: Re-run `Setup_Windows.bat` (or reinstall Python with **"Add python.exe to PATH"** checked).
- **Port 8000 already in use**: Run with another port, e.g. `Start_DnD_Tabletop.bat --port 8080` or `python3 app.py --port 8080`.
- **macOS says "cannot be opened because it is from an unidentified developer"**: Right-click `Start_DnD_Tabletop.command` → **Open** → **Open** (one-time approval).

