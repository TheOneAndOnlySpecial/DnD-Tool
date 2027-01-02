# Wi-Fi / LAN Connection Troubleshooting Guide

If the tabletop works on the **DM's laptop** (`http://localhost:8000`) but **another laptop, phone, or tablet cannot load the Wi-Fi address**, work through this checklist from top to bottom. **#1 and #2 solve over 90% of connection issues.**

---

## Quick 10-Second Isolation Test

Before changing settings, test the printed `http://<LAN-IP>:8000` URL **on the DM's own laptop browser**:
- **If it does NOT load even on the DM's laptop** → The server stopped or detected the wrong network adapter (jump to **#3 Wrong IP / VPN**).
- **If it DOES load on the DM's laptop, but NOT on the other device** → Something is blocking traffic between devices (start at **#1 Windows Firewall** and **#4 Guest Wi-Fi / AP Isolation**).

---

## 1. Windows Defender Firewall (Most Common Cause)

Windows often blocks incoming connections to Python — especially if your Wi-Fi is set to **Public network**, or if the first-time Firewall pop-up was closed/dismissed.

### Fix A — 1-Click Tightly Scoped Fix (Recommended)
1. Right-click **`Fix_Windows_Firewall.bat`** in this folder.
2. Click **Run as administrator**.
3. Follow the prompt — it adds **one tightly scoped rule** allowing **only** this folder's `.venv\Scripts\python.exe` on **TCP port 8000**, and **only** on Private/Domain networks (Public Wi-Fi stays blocked). It also prints your laptop's real Wi-Fi IPv4 address.
4. You can remove the rule anytime by right-clicking **`Remove_Windows_Firewall.bat`** → **Run as administrator**.

### Fix B — Set Your Wi-Fi to "Private Network"
Even if you allowed Python once, Windows blocks incoming LAN connections if the Wi-Fi profile is set to **Public**:
1. Open **Windows Settings** → **Network & internet** → **Wi-Fi**.
2. Click your connected Wi-Fi network's name (or **Properties**).
3. Under **Network profile type**, switch from **Public network** to **Private network**.

### Fix C — Add the Port Manually in Windows Firewall (Step-by-Step GUI)
If you prefer to set up the rule yourself without running the batch file:
1. Press the **Windows key**, type **`Windows Defender Firewall with Advanced Security`**, and open it.
2. In the left sidebar, click **Inbound Rules**.
3. In the right **Actions** sidebar, click **New Rule…**.
4. Select **Port** → click **Next**.
5. Select **TCP** and **Specific local ports**, type **`8000`** *(or your custom port)* → click **Next**.
6. Select **Allow the connection** → click **Next**.
7. Check **Domain** and **Private**, and **UNCHECK Public** *(so café/hotel Wi-Fi stays blocked)* → click **Next**.
8. Give it a name such as **`DnD-Tool Tabletop (TCP 8000)`** → click **Finish**.
9. *(Optional extra security — lock the rule to this folder's Python only)*: Double-click your new rule in **Inbound Rules** → open the **Programs and Services** tab → choose **This program** → click **Browse…** → select `<DnD-Tool folder>\.venv\Scripts\python.exe` → click **OK**.
10. *(To remove it later)*: Right-click **`DnD-Tool Tabletop (TCP 8000)`** under **Inbound Rules** → click **Delete**.

### Fix D — Manual Windows Firewall Rule (PowerShell as Administrator)
```powershell
New-NetFirewallRule -DisplayName "DnD-Tool Tabletop (TCP 8000)" -Direction Inbound -Program "$PWD\.venv\Scripts\python.exe" -Protocol TCP -LocalPort 8000 -Action Allow -Profile Private,Domain
```
*(Run from inside the DnD-Tool folder. If you use a custom port like `--port 8080`, replace `8000` with `8080`.)*

---

## 2. Typing `https://` Instead of `http://`

Phones, tablets, and modern browsers often auto-upgrade addresses to `https://` or treat `192.168.x.x:8000` as a web search.
- Because the tabletop runs locally over LAN with no external server, the URL **must start with `http://`** (not `https://`), for example:
  ```text
  http://192.168.1.42:8000
  ```
- If your browser shows `ERR_SSL_PROTOCOL_ERROR`, `This site can't provide a secure connection`, or loads forever, check the address bar and change `https://` back to `http://`.

---

## 3. Wrong IP Detected (VPN, VirtualBox, WSL, Hyper-V, Tailscale)

If the DM's laptop is running a **VPN** (NordVPN, ExpressVPN, Mullvad, Tailscale, WireGuard, ZeroTier, school/work VPN) or has **WSL / Docker / VirtualBox / VMware** installed, the automatic IP detector may pick a virtual/VPN address (such as `10.x.x.x`, `100.64.x.x`, or `172.16–31.x.x`) that other devices on your Wi-Fi cannot reach.

1. **Pause/disconnect your VPN** on both the DM laptop and the player device (or enable **"Allow LAN / Local Network access"** in your VPN settings).
2. Check the **Alternate Wi-Fi URLs** listed in the DM terminal window (or inside the Lobby's **Can't Connect?** button).
3. Or find your exact Wi-Fi IP manually:
   - **Windows**: Open Command Prompt and run `ipconfig`. Look under **Wireless LAN adapter Wi-Fi** (or **Ethernet adapter**) for **`IPv4 Address`** (usually `192.168.x.x`).
   - **macOS**: Open **System Settings → Wi-Fi → Details…** (or run `ipconfig getifaddr en0` in Terminal).
   - **Linux**: Run `hostname -I` or `ip -4 addr show`.
4. Have players visit `http://<that-IPv4-Address>:8000`.

---

## 4. Same Wi-Fi Network & Router "AP / Client Isolation"

- Confirm both devices are connected to the **exact same Wi-Fi SSID** (not `HomeWiFi` vs `HomeWiFi_Guest`, and not cellular 4G/5G on a phone!).
- **Guest Wi-Fi, university/school Wi-Fi (e.g. eduroam), hotel Wi-Fi, and café Wi-Fi** almost always enable **AP Isolation (Client Isolation)**, which blocks devices on the Wi-Fi from talking directly to each other.
- **Instant Zero-Data Workaround (Mobile Hotspot):**
  1. Turn on a **Mobile Hotspot** on a phone (or **Windows Settings → Network & internet → Mobile hotspot** on the DM's laptop).
  2. Connect the DM laptop and all player devices to that hotspot.
  3. Restart `Start_DnD_Tabletop.bat` so it prints the new hotspot IP address.
  *(All traffic stays local on the hotspot — it uses virtually zero mobile data!)*

---

## 5. iPhone / iPad (iOS & iPadOS) "Local Network" Permission

Apple devices block browsers from reaching `192.168.x.x` addresses unless Local Network access is enabled:
1. Open **Settings → Privacy & Security → Local Network**.
2. Make sure **Safari**, **Chrome**, or whichever browser you're using is toggled **ON**.
3. Turn off **iCloud Private Relay** or any active VPN if it still won't connect.

---

## 6. macOS Firewall & Local Network Privacy (DM Laptop on Mac)

1. Open **System Settings → Network → Firewall**.
2. Click **Options…** and ensure **Python** (or incoming connections for your terminal) is set to **Allow incoming connections**, or temporarily turn the Firewall off while testing.
3. On macOS 15 (Sequoia)+, also check **System Settings → Privacy & Security → Local Network** and enable **Terminal** / **Python**.

---

## 7. Linux Firewall (DM Laptop on Linux)

- **Ubuntu / Debian (`ufw`)**:
  ```bash
  sudo ufw allow 8000/tcp
  ```
- **Fedora / RHEL (`firewalld`)**:
  ```bash
  sudo firewall-cmd --add-port=8000/tcp
  ```

---

## 8. Avast & Other Third-Party Antivirus Firewalls

> **Important:** When **Avast** (or Norton, McAfee, AVG, Bitdefender, ESET, Kaspersky) is installed, its built-in Firewall **replaces** Windows Defender Firewall — so adding a Windows Firewall rule alone will NOT unblock connections until you allow it in Avast too.

### Avast Free Antivirus / Avast Premium Security

#### Step 1 — Mark Your Wi-Fi Network as "Trusted" (Private)
1. Open **Avast** → click **Protection** (left sidebar) → **Firewall**.
2. Click the **Networks** tab.
3. Find your active Wi-Fi network and make sure it is set to **Trusted** *(not **Untrusted** — Untrusted blocks all incoming LAN devices)*.

#### Step 2 — Allow DnD-Tool's Python App in Avast Firewall
1. Stay in **Protection** → **Firewall** → open the **Apps** tab.
2. Check the **Blocked** tab (or search for `python`). If **`python.exe`** is listed as Blocked, click the **…** menu (or toggle) and change it to **Allow** *(or click **+ Add app**, browse to `<DnD-Tool folder>\.venv\Scripts\python.exe`, and allow it)*.

#### Step 3 — Manually Allow TCP Port `8000` (Packet Rule)
If Avast still blocks incoming connections from other devices on your Wi-Fi:
1. Open **Avast** → **Protection** → **Firewall**.
2. Click the **Settings (gear icon)** in the top-right corner of the Firewall screen.
3. Click **View Firewall rules** (or **Basic rules / Packet rules**).
4. Open the **Packet rules** tab → click **+ Add rule** (or **New rule**):
   - **Name**: `DnD-Tool Tabletop`
   - **Action**: **Allow**
   - **Protocol**: **TCP**
   - **Direction**: **In** *(or **In/Out**)*
   - **Local port**: **`8000`** *(or your custom port)*
   - **Profile / Network**: **Trusted (Private)** only *(leave Untrusted/Public blocked)*
5. Click **Save** and move the rule near the top if Avast lists a generic "Block" rule above it.
6. *(Optional)* In Avast **Menu → Settings → Protection → Firewall**, make sure **Internet Connection Sharing mode** is **OFF** unless using a Windows Mobile Hotspot, and check that **Avast SecureLine VPN** is disconnected.

### Avast One
1. Open **Avast One** → click **Explore** → **Firewall**.
2. Under **Networks**, switch your current Wi-Fi from **Untrusted** to **Trusted**.
3. Open **Blocked & Allowed apps** (or **Firewall → Apps**), click **+ Allow app**, and select `<DnD-Tool folder>\.venv\Scripts\python.exe`.
4. If Avast One's **VPN** is turned on, pause it while hosting over local Wi-Fi (or enable **Allow local network access** in VPN settings).

### Other Antivirus Firewalls (Norton, McAfee, AVG, Bitdefender, Kaspersky)
1. Open your antivirus app's **Firewall / Network Protection** settings.
2. Mark your current Wi-Fi network as **Trusted / Home / Private** (not Public).
3. Allow incoming **TCP port `8000`** or allow `<DnD-Tool folder>\.venv\Scripts\python.exe`.

---

## 9. Port 8000 Conflict or Server Closed

- Make sure the **DM terminal window is still open** — closing it stops the server.
- If another program on the DM's laptop is already using port `8000`, launch on another port instead:
  - **Windows**: `Start_DnD_Tabletop.bat --port 8080`
  - **macOS / Linux**: `./start.sh --port 8080` (or `python3 app.py --port 8080`)
  - Then connect players to `http://<DM-IP>:8080`.
