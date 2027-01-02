/** Main Tabletop Application Controller:
 *  - Docked Edge-to-Edge Side Toolbar (Primary Utility Bar)
 *  - Full-Bleed Edge-to-Edge Player UI + Slim DM Status Strip
 *  - Presaved Player Upgrades, DM Secret Messages & Groups, Map/Room Builders, PDF Import
 */

import { BuildersController } from "./builders.js";
import { CommandPaletteController } from "./command_palette.js";
import { DictionaryController } from "./dictionary.js";
import { DMControlsController } from "./dm.js";
import { EncounterBuilderController } from "./encounter_builder.js";
import { EnemyTrackerController } from "./enemies.js";
import { FogStudioController } from "./fog.js";
import { InventoryController } from "./inventory.js";
import { JournalController } from "./journal.js";
import { BattleMapController } from "./map.js";
import { MapStudioController } from "./map_studio.js";
import { MerchantController } from "./merchant.js";
import { MessagesController } from "./messages.js";
import { NotepadController } from "./notepad.js";
import { RollPromptsController } from "./roll_prompts.js";
import { CharacterSheetController } from "./sheet.js";
import { initDelayedHelpTooltips } from "./tooltips.js";
import { UpgradesController } from "./upgrades.js";
import { applyStickySelects, copyText, esc, initials, renderShortName, shortName } from "./utils.js";

const SESSION_KEY = "dnd_tabletop_session_v1";
const POPOUT_AUTH_KEY = "dnd_tabletop_popout_auth_v1";
const THEME_KEY = "dnd_tabletop_theme_v1";
const LOW_DETAIL_KEY = "dnd_tabletop_low_detail_v1";
const PIN_STORAGE_PREFIX = "dnd_rail_pins_v1_";
const MAX_RAIL_PINS = 4;

const PANEL_TITLES = {
  sheet: "Character Sheet",
  spells: "Spells & Spell Slots",
  inventory: "Bag of Holding",
  "personal-inv": "Personal Inventory",
  messages: "Secret Messages",
  dice: "Dice & Physical Rolls",
  journal: "Handouts & Party Codex",
  merchant: "Merchant & Town Economy",
  "encounter-builder": "Encounter Builder",
  notepad: "Notes & Scratchpad",
  "roll-calls": "Group Roll Calls & Blind Rolls",
  upgrades: "Presaved Player Upgrades",
  players: "Player Management",
  "map-builder": "Map Studio",
  "room-builder": "Saved Room Presets",
  enemies: "Enemy Tracker & Encounters",
  items: "Custom Item Library",
  dictionary: "DnD Dictionary",
  fog: "Fog of War & Overlays",
  settings: "Settings & Preferences",
};

class TabletopApp {
  constructor() {
    this.auth = null;
    this.state = null;
    this.lobbyInfo = null;
    this.compendium = { monsters: [], spells: [] };
    this.ws = null;
    this.reconnectTimer = null;
    this.pendingAcks = new Map();
    this.msgCounter = 1;
    this.lowDetail = false;
    this._wasPointerLocked = false;
    this.ebPointerBreakout = false;
    this._pinAnchors = new Map();
    this._lastPinRole = null;
    this._bootAppVersion = null;
    this._updateStatus = null;
    this._updateBannerDismissed = false;
    this._updateChecking = false;
    this._autoUpdateChecked = false;

    // Pop-Out Second-Screen Map detection
    const urlParams = new URLSearchParams(window.location.search);
    this.isPopout = urlParams.get("popout") === "1";
    this.popoutView = urlParams.get("view") === "dm" ? "dm" : "player";
    this.popoutChannel = null;
    try {
      if ("BroadcastChannel" in window) {
        this.popoutChannel = new BroadcastChannel("dnd_tabletop_popout");
      }
    } catch {
      this.popoutChannel = null;
    }

    this.activePanel = null;
    this.sidePanelWide = false;
    this.railExpanded = false;
    this._lastRenderSigs = { approval: "", init: "", panel: "" };
    this._panelAnimTimer = null;
    this._lastActiveInitEntryId = null;
    this._turnBannerTimer = null;
    this._lastStateRev = -1;
    this._wsConnected = false;
    this._hasConnectedOnce = false;
    this._reconnectAttempts = 0;
    this._heartbeatTimer = null;
    this._pongWatchdogTimer = null;
    this._lastWsActivityTs = 0;
    this._lastVisibilitySyncTs = 0;
    this._disconnectedBannerTimer = null;
    this._pendingPanelRender = false;
    this._recoveryListenersBound = false;

    const ctx = {
      isPopout: this.isPopout,
      getState: () => this.state,
      getAuth: () => this.auth,
      getLobbyInfo: () => this.lobbyInfo,
      getCompendium: () => this.compendium,
      sendAction: (action, payload) => this.sendAction(action, payload),
      sendPointer: (payload) => this.sendPointer(payload),
      syncNow: () => this.requestStateSync(true),
      getLowDetail: () => this.lowDetail,
      setLowDetail: (enabled) => this.applyLowDetail(enabled, { persist: true }),
      getTheme: () => document.documentElement.dataset.theme || "dark",
      toggleTheme: () => this.toggleTheme(),
      leaveTable: () => this.leaveTable(),
      isEbPointerBreakout: () => this.ebPointerBreakout,
      getPinnedIds: () => this.getPinnedRailIds(),
      togglePinRailId: (id) => this.togglePinRailId(id),
      getPinnableRailItems: () => this.getPinnableRailItems(),
      openModal: (title, html, onMount, opts) => this.openModal(title, html, onMount, opts),
      closeModal: () => this.closeModal(),
      showToast: (msg, level, actionBtn) => this.showToast(msg, level, actionBtn),
      openPanel: (panelName, opts) => this.openPanel(panelName, opts),
      closePanel: () => this.closePanel(),
      openAddPlayerModal: () => this.openAddPlayerModal(),
      openScratchpad: () => {
        if (this.notepadCtrl) this.notepadCtrl.tab = "dm";
        this.openPanel("notepad");
      },
      openShortcutsModal: () => this.openShortcutsModal(),
      showNameHoverBubble: (fullName, clientX, clientY) => this.showNameHoverBubble(fullName, clientX, clientY),
      hideNameHoverBubble: () => this.hideNameHoverBubble(),
      getUpdateStatus: () => this._updateStatus,
      checkForUpdates: (refresh = true) => this.checkForUpdates(refresh),
      onToolModeChanged: () => this._syncMapToolButtons(),
      onLocalMapViewChanged: () => {
        if (this.activePanel === "map-builder" || this.activePanel === "fog") {
          this.renderSidePanel(true);
        }
      },
      mapCtrl: null,
    };

    this.mapCtrl = new BattleMapController(ctx);
    ctx.mapCtrl = this.mapCtrl;
    this.journalCtrl = new JournalController(ctx);
    if (!this.isPopout) {
      this.sheetCtrl = new CharacterSheetController(ctx);
      this.invCtrl = new InventoryController(ctx);
      this.dmCtrl = new DMControlsController(ctx);
      this.buildersCtrl = new BuildersController(ctx);
      this.mapStudioCtrl = new MapStudioController(ctx);
      this.enemyCtrl = new EnemyTrackerController(ctx);
      this.upgradesCtrl = new UpgradesController(ctx);
      this.messagesCtrl = new MessagesController(ctx);
      this.fogCtrl = new FogStudioController(ctx);
      this.dictCtrl = new DictionaryController(ctx);
      this.rollPromptsCtrl = new RollPromptsController(ctx);
      this.merchantCtrl = new MerchantController(ctx);
      this.encounterBuilderCtrl = new EncounterBuilderController(ctx);
      this.notepadCtrl = new NotepadController(ctx);
      this.cmdPaletteCtrl = new CommandPaletteController(ctx);
    }

    this._initTheme();
    this._initLowDetail();
    if (!this.isPopout) {
      initDelayedHelpTooltips();
      this._bindGlobalUI();
    }
    this._initRecoveryListeners();
    this._initPopoutBridge();
    this._boot();
  }

  // --- Pop-Out Second-Screen Map ---

  _initPopoutBridge() {
    if (this.isPopout) {
      document.body.classList.add("popout-mode");
      document.getElementById("popout-hud")?.classList.remove("hidden");
      document.title = "Battle Map Display — DnD Tabletop";
      this._syncPopoutHudButtons();

      document.getElementById("popout-view-player")?.addEventListener("click", () => this.setPopoutViewMode("player", true));
      document.getElementById("popout-view-dm")?.addEventListener("click", () => this.setPopoutViewMode("dm", true));
      document.getElementById("popout-btn-fit")?.addEventListener("click", () => this.mapCtrl.fitToScreen());
      document.getElementById("popout-btn-fullscreen")?.addEventListener("click", () => {
        if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
        else document.exitFullscreen?.().catch(() => {});
      });
      this._startPopoutKeepAwake();
    }

    if (this.popoutChannel) {
      this.popoutChannel.onmessage = (ev) => {
        const msg = ev.data || {};
        if (msg.type === "set_popout_view" && (msg.view === "player" || msg.view === "dm")) {
          if (this.isPopout) {
            this.setPopoutViewMode(msg.view, false);
          } else {
            this.popoutView = msg.view;
            const sel = document.getElementById("top-popout-view-mode");
            if (sel) sel.value = msg.view;
          }
        }
      };
    }
  }

  _startPopoutKeepAwake() {
    if (this._keepAwakeStarted) return;
    this._keepAwakeStarted = true;

    const badge = document.getElementById("popout-awake-badge");
    const video = document.getElementById("popout-keepawake-video");
    let wakeSentinel = null;
    let frameTimer = null;
    let stream = null;
    let videoPlaying = false;
    let gestureAttached = false;

    const updateBadge = (state) => {
      if (!badge) return;
      badge.dataset.awakeState = state;
      if (state === "active") {
        badge.textContent = "Awake (Video)";
        badge.classList.add("is-awake");
        badge.classList.remove("needs-gesture");
      } else if (state === "wakelock") {
        badge.textContent = "Awake (Lock)";
        badge.classList.add("is-awake");
        badge.classList.remove("needs-gesture");
      } else if (state === "needs-gesture") {
        badge.textContent = "Tap to Keep Awake";
        badge.classList.remove("is-awake");
        badge.classList.add("needs-gesture");
      } else {
        badge.textContent = "Screen Awake";
        badge.classList.remove("is-awake", "needs-gesture");
      }
    };

    const requestScreenWakeLock = async () => {
      if (!("wakeLock" in navigator) || typeof navigator.wakeLock.request !== "function") return false;
      try {
        if (wakeSentinel && !wakeSentinel.released) return true;
        wakeSentinel = await navigator.wakeLock.request("screen");
        wakeSentinel.addEventListener?.("release", () => {
          wakeSentinel = null;
        });
        return true;
      } catch {
        return false;
      }
    };

    const ensureStreamAttached = () => {
      if (!video) return false;
      if (!stream) {
        const cvs = document.createElement("canvas");
        cvs.width = 16;
        cvs.height = 16;
        const g = cvs.getContext("2d");
        let tick = 0;
        const paintFrame = () => {
          if (!g) return;
          tick = (tick + 1) & 1;
          g.fillStyle = tick ? "#0f1014" : "#101116";
          g.fillRect(0, 0, 16, 16);
          g.fillStyle = tick ? "#14161c" : "#121319";
          g.fillRect(0, 0, 2, 2);
        };
        paintFrame();
        frameTimer = setInterval(paintFrame, 1000);
        if (typeof cvs.captureStream === "function") {
          stream = cvs.captureStream(1);
        }
      }
      if (!stream) return false;
      video.muted = true;
      video.playsInline = true;
      video.loop = true;
      video.setAttribute("muted", "");
      video.setAttribute("playsinline", "");
      video.classList.remove("hidden");
      if (video.srcObject !== stream) {
        video.srcObject = stream;
      }
      return true;
    };

    const activateKeepAwake = async () => {
      const hasVideoStream = ensureStreamAttached();
      let lockOk = await requestScreenWakeLock();
      if (hasVideoStream && video) {
        try {
          await video.play();
          videoPlaying = true;
          updateBadge("active");
          return true;
        } catch {
          videoPlaying = false;
        }
      }
      if (lockOk) {
        updateBadge("wakelock");
        return true;
      }
      updateBadge("needs-gesture");
      attachGestureFallback();
      return false;
    };

    const onGesture = async () => {
      const ok = await activateKeepAwake();
      if (ok && videoPlaying && gestureAttached) {
        gestureAttached = false;
        window.removeEventListener("pointerdown", onGesture, true);
        window.removeEventListener("keydown", onGesture, true);
      }
    };

    const attachGestureFallback = () => {
      if (gestureAttached) return;
      gestureAttached = true;
      window.addEventListener("pointerdown", onGesture, true);
      window.addEventListener("keydown", onGesture, true);
    };

    badge?.addEventListener("click", () => {
      activateKeepAwake();
    });
    badge?.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        activateKeepAwake();
      }
    });

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        activateKeepAwake();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    const cleanup = () => {
      if (frameTimer) {
        clearInterval(frameTimer);
        frameTimer = null;
      }
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointerdown", onGesture, true);
      window.removeEventListener("keydown", onGesture, true);
      if (stream) {
        stream.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch {
            // ignore
          }
        });
        stream = null;
      }
      if (video) {
        try {
          video.pause();
          video.srcObject = null;
        } catch {
          // ignore
        }
      }
      if (wakeSentinel && !wakeSentinel.released) {
        wakeSentinel.release?.().catch(() => {});
        wakeSentinel = null;
      }
    };
    window.addEventListener("beforeunload", cleanup, { once: true });

    this._popoutKeepAwake = { activate: activateKeepAwake, cleanup, getStatus: () => ({ videoPlaying, hasWakeLock: Boolean(wakeSentinel && !wakeSentinel.released) }) };
    activateKeepAwake();
  }

  _syncPopoutHudButtons() {
    const isPl = this.popoutView === "player";
    document.getElementById("popout-view-player")?.classList.toggle("active", isPl);
    document.getElementById("popout-view-dm")?.classList.toggle("active", !isPl);
    const badge = document.getElementById("popout-mode-badge");
    if (badge) badge.textContent = isPl ? "Player View" : "DM View";
  }

  setPopoutViewMode(mode, notifyMain = false) {
    this.popoutView = mode === "dm" ? "dm" : "player";
    this._syncPopoutHudButtons();
    if (this.isPopout && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendAction("set_preview_mode", {
        player_id: this.popoutView === "player" ? "__table_display__" : null,
      });
    }
    if (notifyMain && this.popoutChannel) {
      this.popoutChannel.postMessage({ type: "set_popout_view", view: this.popoutView });
    }
  }

  openPopoutMap() {
    if (!this.auth || this.auth.role !== "dm") {
      this.showToast("Log in as Dungeon Master to open a Pop-Out Battle Map.", "warning");
      return;
    }
    window.__dndTabletopAuth = this.auth;
    try {
      localStorage.setItem(POPOUT_AUTH_KEY, JSON.stringify(this.auth));
    } catch {
      // ignore storage quota
    }
    const sel = document.getElementById("top-popout-view-mode");
    const mode = sel?.value === "dm" ? "dm" : "player";
    this.popoutView = mode;
    const url = `/?popout=1&view=${encodeURIComponent(mode)}`;
    const win = window.open(url, "dnd_tabletop_popout_map", "popup=yes,width=1280,height=720,resizable=yes");
    if (!win) {
      this.showToast("Popup blocked by browser — allow popups for this site to drag the map to another screen.", "warning");
      return;
    }
    win.focus();
    this.showToast(`Opened Pop-Out Battle Map (${mode === "player" ? "Player View" : "DM View"}) — drag it onto your second screen!`, "success");
  }

  // --- Theme ---

  _initTheme() {
    let stored = null;
    try {
      stored = localStorage.getItem(THEME_KEY);
    } catch {
      stored = null;
    }
    const mq = typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: light)")
      : null;

    if (stored === "light" || stored === "dark") {
      this.applyTheme(stored, { persist: false });
    } else {
      this.applyTheme(mq?.matches ? "light" : "dark", { persist: false, syncMetaAuto: true });
    }

    // Keep Pop-Out TV & multiple tabs in sync when theme changes elsewhere
    window.addEventListener("storage", (e) => {
      if (e.key !== THEME_KEY) return;
      if (e.newValue === "light" || e.newValue === "dark") {
        this.applyTheme(e.newValue, { persist: false });
      } else {
        this.applyTheme(mq?.matches ? "light" : "dark", { persist: false, syncMetaAuto: true });
      }
    });

    // Follow OS theme changes when the user hasn't explicitly overridden it
    mq?.addEventListener?.("change", (e) => {
      let currentStored = null;
      try {
        currentStored = localStorage.getItem(THEME_KEY);
      } catch {
        currentStored = null;
      }
      if (!currentStored) {
        this.applyTheme(e.matches ? "light" : "dark", { persist: false, syncMetaAuto: true });
      }
    });
  }

  applyTheme(theme, { persist = true, syncMetaAuto = false } = {}) {
    const next = theme === "light" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) {
      meta.content = syncMetaAuto ? "light dark" : next;
    }
    const themeColorMeta = document.querySelector('meta[name="theme-color"]');
    if (themeColorMeta) {
      themeColorMeta.content = next === "light" ? "#d4d7dd" : "#0b0c0f";
    }
    if (persist) {
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch {
        // ignore storage restrictions
      }
    }
    const sun = document.getElementById("theme-icon-sun");
    const moon = document.getElementById("theme-icon-moon");
    const lobbyBtn = document.getElementById("btn-lobby-theme");
    const railBtn = document.getElementById("btn-theme-toggle");
    const railLbl = document.getElementById("theme-toggle-label");
    if (sun && moon) {
      sun.classList.toggle("hidden", next === "light");
      moon.classList.toggle("hidden", next === "dark");
    }
    if (lobbyBtn) {
      lobbyBtn.textContent = next === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode";
      lobbyBtn.setAttribute("aria-pressed", String(next === "light"));
    }
    if (railBtn) {
      railBtn.setAttribute("aria-pressed", String(next === "light"));
    }
    if (railLbl) {
      railLbl.textContent = next === "dark" ? "Light Mode" : "Dark Mode";
    }
    this.mapCtrl?.requestRender?.();
    if (this.activePanel === "settings") this.renderSidePanel(true);
  }

  toggleTheme() {
    const cur = document.documentElement.dataset.theme || "dark";
    this.applyTheme(cur === "dark" ? "light" : "dark", { persist: true });
  }

  // --- Low Detail Mode (Performance / Battery Saver) ---

  _initLowDetail() {
    let stored = false;
    try {
      stored = localStorage.getItem(LOW_DETAIL_KEY) === "1";
    } catch {
      stored = false;
    }
    this.applyLowDetail(stored, { persist: false });

    window.addEventListener("storage", (e) => {
      if (e.key !== LOW_DETAIL_KEY) return;
      this.applyLowDetail(e.newValue === "1", { persist: false });
    });
  }

  applyLowDetail(enabled, { persist = true } = {}) {
    const next = Boolean(enabled);
    this.lowDetail = next;
    if (next) {
      document.documentElement.dataset.lowDetail = "true";
    } else {
      delete document.documentElement.dataset.lowDetail;
    }
    if (persist) {
      try {
        localStorage.setItem(LOW_DETAIL_KEY, next ? "1" : "0");
      } catch {
        // ignore storage restrictions
      }
    }
    const btn = document.getElementById("btn-low-detail-toggle");
    const lbl = document.getElementById("low-detail-label");
    if (btn) {
      btn.classList.toggle("active", next);
      btn.setAttribute("aria-pressed", String(next));
    }
    if (lbl) {
      lbl.textContent = next ? "Low Detail: ON" : "Low Detail";
    }
    this.mapCtrl?.setLowDetail?.(next);
    if (this.activePanel === "settings") this.renderSidePanel(true);
  }

  toggleLowDetail() {
    const next = !this.lowDetail;
    this.applyLowDetail(next, { persist: true });
    this.showToast(
      next
        ? "Low Detail Mode ON — blur, shadows, fog texture & Retina DPR disabled to save CPU/battery."
        : "Low Detail Mode OFF — full visual detail restored.",
      "info"
    );
  }

  sendPointer(payload) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify({ action: "player_pointer", payload }));
    } catch {
      // ignore transient socket errors
    }
  }

  // --- Boot & Global Listeners ---

  async _loadCompendium() {
    try {
      const res = await fetch("/api/srd/compendium");
      if (res.ok) {
        this.compendium = await res.json();
        if (this.activePanel === "dictionary") {
          this.renderSidePanel(true);
        }
      }
    } catch {
      // ignore
    }
  }

  async _boot() {
    if (this.isPopout) {
      let popAuth = null;
      try {
        if (window.opener && window.opener.__dndTabletopAuth) {
          popAuth = window.opener.__dndTabletopAuth;
        }
      } catch {
        // ignore cross-window access issues
      }
      if (!popAuth) {
        const rawLocal = localStorage.getItem(POPOUT_AUTH_KEY) || sessionStorage.getItem(SESSION_KEY);
        if (rawLocal) {
          try {
            popAuth = JSON.parse(rawLocal);
          } catch {
            popAuth = null;
          }
        }
      }
      if (popAuth && popAuth.role === "dm" && popAuth.token) {
        this.auth = popAuth;
        this.enterAppView();
        this.connectWebSocket();
        return;
      }
    }

    this._loadCompendium();
    await this.refreshLobby();

    const raw = sessionStorage.getItem(SESSION_KEY);
    if (raw) {
      try {
        const saved = JSON.parse(raw);
        if (saved && saved.role && saved.token) {
          this.auth = saved;
          if (saved.role === "dm") window.__dndTabletopAuth = saved;
          this.enterAppView();
          this.connectWebSocket();
          return;
        }
      } catch {
        sessionStorage.removeItem(SESSION_KEY);
      }
    }
    this.showLobbyView();
  }

  _bindGlobalUI() {
    document.getElementById("btn-theme-toggle")?.addEventListener("click", () => this.toggleTheme());
    document.getElementById("btn-lobby-theme")?.addEventListener("click", () => this.toggleTheme());

    document.getElementById("btn-copy-lobby-url")?.addEventListener("click", async () => {
      const ok = await copyText(this.lobbyInfo?.join_url || window.location.origin);
      this.showToast(ok ? "Wi-Fi URL copied!" : "Copy failed — select and copy the URL manually.", ok ? "success" : "error");
    });

    document.getElementById("btn-wifi-help")?.addEventListener("click", () => this.openWifiHelpModal());

    // Lobby 1-Click Test Data
    document.getElementById("btn-lobby-fill-demo")?.addEventListener("click", async () => {
      try {
        const res = await fetch("/api/demo/populate", { method: "POST" });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Failed to populate demo data");
        await this.refreshLobby();
        this.showToast("Demo table ready! Pick any hero below or enter DM View (PIN 1234).", "success");
      } catch (err) {
        this.showToast(err.message, "error");
      }
    });

    // Lobby Direct PDF Character Sheet Import!
    document.getElementById("lobby-import-pdf-input")?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const fd = new FormData();
      fd.append("file", file);
      try {
        const res = await fetch("/api/characters/import-pdf", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "PDF import failed");
        await this.refreshLobby();
        const saved = data.saved;
        const sel = document.getElementById("join-saved-char");
        const nameIn = document.getElementById("join-player-name");
        const charIn = document.getElementById("join-char-name");
        if (sel) sel.value = saved.id;
        if (charIn) charIn.value = saved.name;
        if (nameIn && !nameIn.value && saved.owner_name) nameIn.value = saved.owner_name;
        this.showToast(`Imported "${saved.name}" (Lvl ${saved.level} ${saved.class_name}) from PDF! Click Join Table.`, "success");
      } catch (err) {
        this.showToast(err.message, "error");
      } finally {
        e.target.value = "";
      }
    });

    // Lobby Join Player
    document.getElementById("player-join-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = document.getElementById("join-player-name").value.trim();
      const charName = document.getElementById("join-char-name").value.trim();
      const savedId = document.getElementById("join-saved-char").value || null;
      await this.joinAsPlayer({ name, character_name: charName || name, saved_character_id: savedId });
    });

    // Lobby DM Login
    document.getElementById("dm-login-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const pin = document.getElementById("dm-pin-input").value.trim();
      try {
        const res = await fetch("/api/auth/dm", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pin }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Invalid DM PIN");
        this.auth = { role: "dm", token: data.token };
        window.__dndTabletopAuth = this.auth;
        sessionStorage.setItem(SESSION_KEY, JSON.stringify(this.auth));
        this.enterAppView();
        this.connectWebSocket();
      } catch (err) {
        this.showToast(err.message, "error");
      }
    });

    // Collapsible Side Toolbar
    const toggleRail = () => {
      this.railExpanded = !this.railExpanded;
      document.getElementById("app-view")?.classList.toggle("rail-expanded", this.railExpanded);
      const tBtn = document.getElementById("btn-toggle-rail");
      if (tBtn) tBtn.setAttribute("data-tooltip", this.railExpanded ? "Collapse Toolbar" : "Expand Toolbar");
      setTimeout(() => this.mapCtrl.resizeCanvas(), 240);
    };
    document.getElementById("btn-toggle-rail")?.addEventListener("click", toggleRail);

    document.querySelectorAll(".rail-btn[data-panel]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.dataset.panel;
        if (target === "none" || this.activePanel === target) this.closePanel();
        else this.openPanel(target);
      });
    });

    // Side panel controls
    document.getElementById("btn-side-panel-close")?.addEventListener("click", () => this.closePanel());
    document.getElementById("btn-side-panel-expand")?.addEventListener("click", () => {
      this.sidePanelWide = !this.sidePanelWide;
      document.getElementById("side-panel")?.classList.toggle("wide", this.sidePanelWide);
      document.querySelector(".workspace-stage")?.classList.toggle("panel-wide", this.sidePanelWide);
      const btn = document.getElementById("btn-side-panel-expand");
      if (btn) btn.textContent = this.sidePanelWide ? "Compact" : "Wide";
    });

    // Controls Preferences & Low Detail Mode (available to both DM and Players)
    document.getElementById("btn-controls-prefs")?.addEventListener("click", () => this.mapCtrl.openControlsModal());
    document.getElementById("btn-low-detail-toggle")?.addEventListener("click", () => this.toggleLowDetail());

    // Quick DM Toolbar & Pop-Out Controls
    const toggleMasterControl = async () => {
      if (this.state?.viewer?.role !== "dm") return;
      const next = !Boolean(this.state?.settings?.master_control_active);
      await this.sendAction("update_settings", { master_control_active: next });
      if (next) {
        this.mapCtrl._maybeBroadcastDMViewport(true);
        this.showToast("Master Control ON — players locked & mirroring your DM view (with Player Fog).", "warning");
      } else {
        this.showToast("Master Control OFF — player controls restored.", "info");
      }
    };
    document.getElementById("btn-top-master-control")?.addEventListener("click", toggleMasterControl);
    document.getElementById("btn-rail-master-control")?.addEventListener("click", toggleMasterControl);

    const togglePointerMode = async () => {
      if (this.state?.viewer?.role !== "dm") return;
      const next = !Boolean(this.state?.settings?.pointer_mode_active);
      await this.sendAction("update_settings", { pointer_mode_active: next });
      this.showToast(
        next
          ? "Pointer Mode ON — players see map only & can point with their cursor (DM panels stay unlocked)."
          : "Pointer Mode OFF — full player controls restored.",
        next ? "warning" : "info"
      );
    };
    document.getElementById("btn-top-pointer-mode")?.addEventListener("click", togglePointerMode);
    document.getElementById("btn-rail-pointer-mode")?.addEventListener("click", togglePointerMode);
    document.getElementById("btn-top-close-combat")?.addEventListener("click", async () => {
      await this.sendAction("close_builder_combat", {});
    });

    document.getElementById("btn-top-approvals")?.addEventListener("click", () => this.openPanel("players"));
    document.getElementById("btn-top-init")?.addEventListener("click", () => {
      const en = Boolean(this.state?.settings?.initiative_enabled);
      this.sendAction("initiative_toggle", { enabled: !en });
    });
    document.getElementById("btn-popout-map")?.addEventListener("click", () => this.openPopoutMap());
    document.getElementById("btn-top-popout")?.addEventListener("click", () => this.openPopoutMap());
    document.getElementById("top-popout-view-mode")?.addEventListener("change", (e) => {
      this.popoutView = e.target.value === "dm" ? "dm" : "player";
      if (this.popoutChannel) {
        this.popoutChannel.postMessage({ type: "set_popout_view", view: this.popoutView });
      }
    });

    // DM Preview
    document.getElementById("btn-preview-player")?.addEventListener("click", () => {
      const players = this.state?.players || [];
      this.sendAction("set_preview_mode", { player_id: players[0]?.id || "__guest__" });
    });
    document.getElementById("btn-exit-preview")?.addEventListener("click", () => this.sendAction("set_preview_mode", { player_id: null }));
    document.getElementById("preview-player-select")?.addEventListener("change", (e) => this.sendAction("set_preview_mode", { player_id: e.target.value }));

    // Encounter Builder Pointer Mode Breakout Toggle
    document.getElementById("btn-eb-pointer-breakout")?.addEventListener("click", () => {
      const next = !this.ebPointerBreakout;
      this.ebPointerBreakout = next;
      if (next) {
        this.mapCtrl._emitPointer(null, { active: false, pulse: false, force: true });
        this.mapCtrl.clearRemotePointers();
        this.renderAll();
        this.openPanel("encounter-builder");
        this.showToast("Encounter Builder unlocked — Pointer Mode paused for you.", "info");
      } else {
        this.mapCtrl.cancelBuilderMapCrop?.(false);
        this.closePanel(true);
        this.renderAll();
        this.showToast("Returned to Pointer Mode.", "info");
      }
    });

    this._initRailPinning();
    this._initRailHoverTooltip();
    this._initNameHoverBubble();
    this._initHudAutoFadeTouch();

    // v2.2 Topbar Undo / Redo / Command Palette
    document.getElementById("btn-top-undo")?.addEventListener("click", () => this.sendAction("undo_action"));
    document.getElementById("btn-top-redo")?.addEventListener("click", () => this.sendAction("redo_action"));
    document.getElementById("btn-top-cmd-palette")?.addEventListener("click", () => this.cmdPaletteCtrl?.open());

    // v2.2 Map Toolbar Pills & Popovers
    const bmPop = document.getElementById("map-bookmarks-popover");
    const sensPop = document.getElementById("map-zoom-sens-popover");
    const closeToolPopovers = () => {
      bmPop?.classList.add("hidden");
      sensPop?.classList.add("hidden");
    };

    document.getElementById("btn-map-focus-party")?.addEventListener("click", () => this.mapCtrl.focusParty());
    document.getElementById("btn-map-ruler")?.addEventListener("click", () => this.mapCtrl.toggleRulerMode());
    document.getElementById("btn-map-aoe")?.addEventListener("click", () => {
      if (this.mapCtrl.aoeTool === "off") this.mapCtrl.setAoeTool("circle");
      else this.mapCtrl.setAoeTool("off");
    });
    document.getElementById("btn-map-selectbox")?.addEventListener("click", () => this.mapCtrl.toggleSelectBoxMode());
    document.getElementById("btn-map-lock-props")?.addEventListener("click", () => this.mapCtrl.toggleLockProps());

    document.getElementById("btn-map-bookmarks")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = bmPop?.classList.contains("hidden");
      closeToolPopovers();
      if (willOpen && bmPop) {
        bmPop.classList.remove("hidden");
        this._renderBookmarksPopover();
      }
    });

    document.getElementById("btn-map-zoom-sens")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = sensPop?.classList.contains("hidden");
      closeToolPopovers();
      if (willOpen && sensPop) {
        sensPop.classList.remove("hidden");
        const slider = document.getElementById("pop-zoom-sens-slider");
        const lbl = document.getElementById("pop-zoom-sens-val");
        const cur = Number(this.mapCtrl.controls?.zoomSensitivity || 1);
        if (slider) slider.value = String(cur);
        if (lbl) lbl.textContent = `${cur.toFixed(2)}×`;
      }
    });

    document.getElementById("pop-zoom-sens-slider")?.addEventListener("input", (e) => {
      const v = Math.max(0.25, Math.min(2.5, Number(e.target.value) || 1));
      const lbl = document.getElementById("pop-zoom-sens-val");
      if (lbl) lbl.textContent = `${v.toFixed(2)}×`;
      this.mapCtrl.saveControls({ zoomSensitivity: v });
    });

    document.addEventListener("pointerdown", (e) => {
      const t = e.target;
      if (
        bmPop && !bmPop.classList.contains("hidden") &&
        !bmPop.contains(t) && !t.closest?.("#btn-map-bookmarks")
      ) {
        bmPop.classList.add("hidden");
      }
      if (
        sensPop && !sensPop.classList.contains("hidden") &&
        !sensPop.contains(t) && !t.closest?.("#btn-map-zoom-sens")
      ) {
        sensPop.classList.add("hidden");
      }
    });

    // v2.2 AoE Subbar
    document.querySelectorAll("#aoe-subbar [data-aoe-shape]").forEach((btn) => {
      btn.addEventListener("click", () => this.mapCtrl.setAoeTool(btn.dataset.aoeShape));
    });
    document.getElementById("aoe-preset-ft")?.addEventListener("change", (e) => {
      this.mapCtrl.aoePresetFt = Number(e.target.value || 0);
    });
    const aoeColorEl = document.getElementById("aoe-color-input");
    const syncAoeColor = (e) => { this.mapCtrl.aoeColor = e.target.value || "#f59e0b"; };
    aoeColorEl?.addEventListener("input", syncAoeColor);
    aoeColorEl?.addEventListener("change", syncAoeColor);
    document.getElementById("btn-aoe-clear-all")?.addEventListener("click", () => {
      const m = this.mapCtrl.getActiveMap();
      if (m) this.sendAction("clear_aoe_templates", { map_id: m.id });
    });
    document.getElementById("btn-aoe-done")?.addEventListener("click", () => this.mapCtrl.setAoeTool("off"));

    // v2.2 Global Keyboard Shortcuts
    document.addEventListener("keydown", (e) => {
      if (this.isPopout || !this.state) return;
      const active = document.activeElement;
      const isTyping =
        active &&
        (["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName) || active.isContentEditable);

      // Ctrl+K / Cmd+K Quick Search Command Palette
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        this.cmdPaletteCtrl?.open();
        return;
      }

      // Enter submits forms inside #modal-root when focused on <select>
      const modal = document.getElementById("modal-root");
      if (
        modal?.open &&
        e.key === "Enter" &&
        !e.shiftKey &&
        e.target?.tagName === "SELECT"
      ) {
        const form = e.target.closest?.("form");
        if (form) {
          e.preventDefault();
          form.requestSubmit?.();
          return;
        }
      }

      // DM Undo / Redo (when not typing inside a form field)
      if (this.state.viewer?.role === "dm" && !isTyping) {
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
          e.preventDefault();
          this.sendAction("undo_action");
          return;
        }
        if (
          (e.ctrlKey || e.metaKey) &&
          (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z"))
        ) {
          e.preventDefault();
          this.sendAction("redo_action");
          return;
        }
      }

      // ? Shortcuts cheat-sheet
      if (!isTyping && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === "?") {
        e.preventDefault();
        this.openShortcutsModal();
      }
    });

    this._initModalDialog();
    this._initTouchUI();
  }

  leaveTable() {
    sessionStorage.removeItem(SESSION_KEY);
    localStorage.removeItem(POPOUT_AUTH_KEY);
    window.__dndTabletopAuth = null;
    this.auth = null;
    this.state = null;
    this.ebPointerBreakout = false;
    this._lastPinRole = null;
    this.mapCtrl.selectedTokenId = null;
    this.mapCtrl.cancelBuilderMapCrop?.(false);
    this.mapCtrl.renderQuickbar();
    this.closePanel(true);
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    this.showLobbyView();
    this.refreshLobby();
  }

  _initRailPinning() {
    document.querySelectorAll(".rail-btn[data-pin-id]").forEach((btn) => {
      const pinId = btn.dataset.pinId;
      if (!pinId || this._pinAnchors.has(pinId)) return;
      const anchor = document.createComment(`pin-anchor:${pinId}`);
      btn.parentNode.insertBefore(anchor, btn);
      this._pinAnchors.set(pinId, { btn, anchor });
      btn.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        this.togglePinRailId(pinId);
      });
    });
  }

  _pinRoleKey() {
    return this.state?.viewer?.role === "dm" ? "dm" : "player";
  }

  getPinnedRailIds() {
    const role = this._pinRoleKey();
    const key = PIN_STORAGE_PREFIX + role;
    const fallback = role === "dm" ? ["fog"] : [];
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return [...fallback];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [...fallback];
      return parsed.filter((id) => typeof id === "string" && this._pinAnchors.has(id)).slice(0, MAX_RAIL_PINS);
    } catch {
      return [...fallback];
    }
  }

  savePinnedRailIds(ids) {
    const key = PIN_STORAGE_PREFIX + this._pinRoleKey();
    const clean = Array.from(new Set(ids)).filter((id) => this._pinAnchors.has(id)).slice(0, MAX_RAIL_PINS);
    try {
      localStorage.setItem(key, JSON.stringify(clean));
    } catch {
      // ignore storage quota errors
    }
    return clean;
  }

  togglePinRailId(pinId) {
    if (!this._pinAnchors.has(pinId)) return;
    const cur = this.getPinnedRailIds();
    const idx = cur.indexOf(pinId);
    const label = this._pinAnchors.get(pinId)?.btn?.dataset?.pinLabel || pinId;
    if (idx >= 0) {
      cur.splice(idx, 1);
      this.savePinnedRailIds(cur);
      this.syncPinnedToolbar();
      this.showToast(`Unpinned "${label}" from bottom toolbar.`, "info");
    } else {
      if (cur.length >= MAX_RAIL_PINS) {
        this.showToast(`You can pin up to ${MAX_RAIL_PINS} shortcuts (${MAX_RAIL_PINS + 1} total with Settings). Unpin one first.`, "warning");
        return;
      }
      cur.push(pinId);
      this.savePinnedRailIds(cur);
      this.syncPinnedToolbar();
      this.showToast(`Pinned "${label}" to bottom toolbar.`, "success");
    }
    if (this.activePanel === "settings") this.renderSidePanel(true);
  }

  getPinnableRailItems() {
    const isDM = this.state?.viewer?.role === "dm";
    const isEB = !isDM && Boolean(this.state?.viewer?.permissions?.is_encounter_builder);
    const dmOnlyPins = new Set([
      "roll-calls", "upgrades", "enemies", "map-builder", "room-builder",
      "items", "dictionary", "players", "fog", "init", "master-control",
      "pointer-mode", "popout-map", "preview-player",
    ]);
    const items = [];
    for (const [id, entry] of this._pinAnchors.entries()) {
      if (!isDM && dmOnlyPins.has(id)) continue;
      if (id === "encounter-builder" && !isEB) continue;
      items.push({ id, label: entry.btn.dataset.pinLabel || id });
    }
    return items;
  }

  syncPinnedToolbar() {
    const slot = document.getElementById("toolbar-pinned-slot");
    if (!slot || this._pinAnchors.size === 0) return;
    const isDM = this.state?.viewer?.role === "dm";
    const isEB = !isDM && Boolean(this.state?.viewer?.permissions?.is_encounter_builder);
    const dmOnlyPins = new Set([
      "roll-calls", "upgrades", "enemies", "map-builder", "room-builder",
      "items", "dictionary", "players", "fog", "init", "master-control",
      "pointer-mode", "popout-map", "preview-player",
    ]);
    const pinned = this.getPinnedRailIds();
    const pinnedSet = new Set(pinned);

    // Restore unpinned or role-invalid buttons cleanly to their original nav anchor
    for (const [id, entry] of this._pinAnchors.entries()) {
      const allowed = (isDM || !dmOnlyPins.has(id)) && (id !== "encounter-builder" || isEB);
      if (!pinnedSet.has(id) || !allowed) {
        entry.btn.classList.remove("is-pinned");
        if (entry.btn.parentNode !== entry.anchor.parentNode) {
          entry.anchor.parentNode.insertBefore(entry.btn, entry.anchor.nextSibling);
        }
      }
    }

    // Append allowed pinned buttons into bottom slot in saved order
    for (const id of pinned) {
      const entry = this._pinAnchors.get(id);
      if (!entry) continue;
      const allowed = (isDM || !dmOnlyPins.has(id)) && (id !== "encounter-builder" || isEB);
      if (!allowed) continue;
      entry.btn.classList.add("is-pinned");
      slot.appendChild(entry.btn);
    }
  }

  _initRailHoverTooltip() {
    const tip = document.getElementById("rail-hover-tip");
    const appView = document.getElementById("app-view");
    const rail = document.getElementById("side-toolbar");
    const nav = rail?.querySelector(".toolbar-nav");
    if (!tip || !appView || !rail) return;

    const hideTip = () => tip.classList.add("hidden");
    const showTip = (btn) => {
      if (appView.classList.contains("rail-expanded") || window.innerWidth <= 768) {
        hideTip();
        return;
      }
      const text = btn.getAttribute("data-tooltip");
      if (!text) return;
      const isPin = btn.hasAttribute("data-pin-id");
      tip.textContent = isPin
        ? `${text} · Right-click to ${btn.classList.contains("is-pinned") ? "unpin" : "pin"}`
        : text;
      const rect = btn.getBoundingClientRect();
      tip.style.left = `${Math.round(rect.right + 10)}px`;
      tip.style.top = `${Math.round(rect.top + rect.height / 2)}px`;
      tip.classList.remove("hidden");
    };

    rail.querySelectorAll(".rail-btn").forEach((btn) => {
      btn.addEventListener("pointerenter", () => showTip(btn));
      btn.addEventListener("pointerleave", hideTip);
      btn.addEventListener("focus", () => showTip(btn));
      btn.addEventListener("blur", hideTip);
      btn.addEventListener("click", hideTip);
    });
    nav?.addEventListener("scroll", hideTip, { passive: true });
    window.addEventListener("resize", hideTip, { passive: true });
  }

  _initNameHoverBubble() {
    const getBubble = () => document.getElementById("name-hover-bubble");
    const hide = () => this.hideNameHoverBubble();

    document.addEventListener("pointerover", (e) => {
      const target = e.target?.closest?.("[data-full-name]");
      if (!target) return;
      const full = target.getAttribute("data-full-name");
      if (!full) return;
      const r = target.getBoundingClientRect();
      this.showNameHoverBubble(full, r.left + r.width / 2, r.top - 8, r.bottom + 8);
    });
    document.addEventListener("pointerout", (e) => {
      const target = e.target?.closest?.("[data-full-name]");
      if (!target) return;
      const rel = e.relatedTarget?.closest?.("[data-full-name]");
      if (rel === target) return;
      hide();
    });
    document.addEventListener("focusin", (e) => {
      const target = e.target?.closest?.("[data-full-name]");
      if (!target) return;
      const full = target.getAttribute("data-full-name");
      if (!full) return;
      const r = target.getBoundingClientRect();
      this.showNameHoverBubble(full, r.left + r.width / 2, r.top - 8, r.bottom + 8);
    });
    document.addEventListener("focusout", (e) => {
      if (e.target?.closest?.("[data-full-name]")) hide();
    });
    document.addEventListener("scroll", () => {
      if (!getBubble()?.classList.contains("hidden")) hide();
    }, true);
    document.addEventListener("pointerdown", () => {
      if (!getBubble()?.classList.contains("hidden")) hide();
    }, { passive: true });
  }

  showNameHoverBubble(fullName, anchorX, anchorTopY, fallbackBottomY = null) {
    const bubble = document.getElementById("name-hover-bubble");
    const text = String(fullName ?? "").trim();
    if (!bubble || !text) return;
    bubble.textContent = text;
    bubble.classList.remove("hidden");
    bubble.setAttribute("aria-hidden", "false");

    const bw = bubble.offsetWidth || 120;
    const bh = bubble.offsetHeight || 28;
    const margin = 12;
    const clampedX = Math.max(margin + bw / 2, Math.min(window.innerWidth - margin - bw / 2, anchorX));
    let y = anchorTopY;
    let flipBelow = false;
    if (y - bh < margin) {
      y = fallbackBottomY !== null ? fallbackBottomY : Math.min(window.innerHeight - margin - bh, Math.max(margin, anchorTopY + 26));
      flipBelow = true;
    }
    bubble.style.left = `${Math.round(clampedX)}px`;
    bubble.style.top = `${Math.round(y)}px`;
    bubble.style.transform = flipBelow ? "translate(-50%, 0)" : "translate(-50%, -100%)";
  }

  hideNameHoverBubble() {
    const bubble = document.getElementById("name-hover-bubble");
    if (!bubble) return;
    bubble.classList.add("hidden");
    bubble.setAttribute("aria-hidden", "true");
  }

  _initHudAutoFadeTouch() {
    const hudSelectors = ".floating-nav-breadcrumb, .floating-fog-bar, .floating-zoom-bar, .aoe-subbar";
    document.querySelectorAll(hudSelectors).forEach((el) => {
      let timer = null;
      const wake = () => {
        el.classList.add("hud-active");
        clearTimeout(timer);
        timer = setTimeout(() => el.classList.remove("hud-active"), 3200);
      };
      el.addEventListener("pointerdown", wake, { passive: true });
    });
  }

  _syncMapToolButtons() {
    const isDM = this.state?.viewer?.role === "dm";
    const isEB = Boolean(this.state?.viewer?.permissions?.is_encounter_builder);
    const mc = this.mapCtrl;
    if (!mc) return;
    document.getElementById("btn-map-ruler")?.classList.toggle("active", Boolean(mc.rulerMode));
    document.getElementById("btn-map-aoe")?.classList.toggle("active", mc.aoeTool !== "off");
    document.getElementById("btn-map-selectbox")?.classList.toggle("active", Boolean(mc.selectBoxMode));
    document.getElementById("btn-map-lock-props")?.classList.toggle("active", Boolean(mc.lockProps));

    const aoeBar = document.getElementById("aoe-subbar");
    if (aoeBar) {
      aoeBar.classList.toggle("hidden", mc.aoeTool === "off");
      aoeBar.querySelectorAll("[data-aoe-shape]").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.aoeShape === mc.aoeTool);
      });
    }
    document.getElementById("btn-aoe-clear-all")?.classList.toggle("hidden", !(isDM || isEB));
  }

  _renderBookmarksPopover() {
    const pop = document.getElementById("map-bookmarks-popover");
    if (!pop) return;
    const map = this.mapCtrl.getActiveMap();
    if (!map) {
      pop.innerHTML = `<div style="font-size:12px; color:var(--text-muted);">No active map.</div>`;
      return;
    }
    const bms = map.camera_bookmarks || [];
    const listHtml = bms.length
      ? bms
          .map(
            (bm, idx) => `
            <div class="bm-row">
              <button type="button" class="btn btn-ghost btn-xs bm-jump-btn" data-bm-jump="${esc(bm.id)}" title="Alt+${idx + 1}">
                <span>${esc(bm.name)}</span>
                <span class="mono" style="font-size:10px; color:var(--text-muted);">Alt+${idx + 1}</span>
              </button>
              <button type="button" class="btn btn-ghost btn-xs btn-danger-ghost" data-bm-del="${esc(bm.id)}" aria-label="Delete bookmark">✕</button>
            </div>`
          )
          .join("")
      : `<div style="font-size:11.5px; color:var(--text-muted); padding:4px 2px;">No bookmarks saved on this map yet.</div>`;

    pop.innerHTML = `
      <div style="font-size:12px; font-weight:400; margin-bottom:6px; display:flex; justify-content:space-between; align-items:center;">
        <span>Camera Bookmarks</span>
        <span class="mono" style="font-size:10.5px; color:var(--text-muted);">Alt+1..5</span>
      </div>
      <div style="display:flex; flex-direction:column; gap:4px; margin-bottom:8px; max-height:180px; overflow-y:auto;">${listHtml}</div>
      <form id="bm-add-form" style="display:flex; gap:5px;">
        <input id="bm-name-input" class="input input-sm" style="flex:1; min-width:110px;" placeholder="View name (e.g. Boss Gate)" maxlength="40" required />
        <button type="submit" class="btn btn-xs btn-primary">Save</button>
      </form>
    `;

    pop.querySelectorAll("[data-bm-jump]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const bm = bms.find((b) => b.id === btn.dataset.bmJump);
        if (bm) {
          this.mapCtrl.animateCameraTo(bm.x, bm.y, bm.zoom || 1);
          pop.classList.add("hidden");
        }
      });
    });
    pop.querySelectorAll("[data-bm-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.sendAction("delete_camera_bookmark", { map_id: map.id, bookmark_id: btn.dataset.bmDel });
      });
    });
    pop.querySelector("#bm-add-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const nameIn = pop.querySelector("#bm-name-input");
      const name = nameIn?.value.trim();
      if (!name) return;
      const vw = this.mapCtrl._viewWidth || 900;
      const vh = this.mapCtrl._viewHeight || 600;
      const x = (vw / 2 - this.mapCtrl.panX) / this.mapCtrl.zoom;
      const y = (vh / 2 - this.mapCtrl.panY) / this.mapCtrl.zoom;
      const res = await this.sendAction("add_camera_bookmark", {
        map_id: map.id,
        name,
        x,
        y,
        zoom: this.mapCtrl.zoom,
      });
      if (res?.ok && nameIn) nameIn.value = "";
    });
  }

  openShortcutsModal() {
    const rows = [
      ["Ctrl+K / Cmd+K", "Open Quick Search / Command Palette (rooms, actions, SRD spawn)"],
      ["Ctrl+Z / Cmd+Z", "Undo last DM map or token edit"],
      ["Ctrl+Y / Ctrl+Shift+Z", "Redo undone DM edit"],
      ["Backspace / Delete", "Delete selected non-player token(s), prop, chest, marker, or AoE"],
      ["Enter", "Activate selected room zone, door, or marker / confirm dialog"],
      ["Esc", "Cancel active tool, clear selection, or close dialog/menu"],
      ["F", "Fit battle map to screen"],
      ["P", "Focus camera on party tokens"],
      ["R", "Rotate selected prop, or toggle Distance Ruler"],
      ["L", "Toggle Lock Props & click-through (DM)"],
      ["G", "Toggle grid overlay (DM)"],
      ["+ / −", "Zoom in / out"],
      ["Shift + Click / Box", "Multi-select tokens for group move, hide, duplicate, or delete"],
      ["Alt + 1..5", "Jump to saved Camera Bookmarks (DM)"],
      ["?", "Open this Keyboard Shortcuts guide"],
    ];
    this.openModal(
      "Keyboard Shortcuts",
      `<div class="shortcuts-table">
        ${rows
          .map(
            ([k, desc]) => `
            <div class="shortcut-row">
              <kbd class="shortcut-kbd mono">${esc(k)}</kbd>
              <span>${esc(desc)}</span>
            </div>`
          )
          .join("")}
      </div>
      <div style="display:flex; justify-content:flex-end; margin-top:12px;">
        <button type="button" class="btn btn-primary btn-sm" id="modal-shortcuts-close">Close</button>
      </div>`,
      (root) => {
        root.querySelector("#modal-shortcuts-close")?.addEventListener("click", () => this.closeModal());
      }
    );
  }

  _initTouchUI() {
    // Re-fit/resize Battle Map cleanly on tablet/phone orientation rotation
    window.addEventListener("orientationchange", () => {
      setTimeout(() => this.mapCtrl?.resizeCanvas(), 180);
    });

    // Swipe-right gesture on Side Panel to smoothly close it on touchscreens
    const panel = document.getElementById("side-panel");
    if (!panel) return;
    let swipe = null;
    panel.addEventListener("touchstart", (e) => {
      if (!panel.classList.contains("open") || e.touches.length !== 1) return;
      const target = e.target;
      if (target?.closest?.("input, textarea, select, [data-no-swipe], .passive-chips-scroll, .subtabs, .size-segmented")) {
        return;
      }
      const t = e.touches[0];
      swipe = { startX: t.clientX, startY: t.clientY, curX: t.clientX, active: false };
    }, { passive: true });

    panel.addEventListener("touchmove", (e) => {
      if (!swipe || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - swipe.startX;
      const dy = t.clientY - swipe.startY;
      if (!swipe.active) {
        // Lock into horizontal close swipe only if moving clearly right
        if (dx > 18 && Math.abs(dx) > Math.abs(dy) * 1.45) {
          swipe.active = true;
          panel.style.transition = "none";
        } else if (Math.abs(dy) > 14 || dx < -10) {
          swipe = null;
          return;
        }
      }
      if (swipe.active) {
        swipe.curX = t.clientX;
        const shift = Math.max(0, dx);
        panel.style.transform = `translateX(${shift}px)`;
      }
    }, { passive: true });

    const finishSwipe = () => {
      if (!swipe) return;
      const wasActive = swipe.active;
      const dx = swipe.curX - swipe.startX;
      swipe = null;
      if (!wasActive) return;
      panel.style.transition = "";
      panel.style.transform = "";
      if (dx > 84) {
        this.closePanel();
      }
    };
    panel.addEventListener("touchend", finishSwipe, { passive: true });
    panel.addEventListener("touchcancel", finishSwipe, { passive: true });
  }

  // --- Side Panel ---

  openPanel(panelName, opts = {}) {
    if (this.isPopout) return;
    const isDM = this.state?.viewer?.role === "dm";
    const isEB = !isDM && Boolean(this.state?.viewer?.permissions?.is_encounter_builder);
    const ebBreakout = isEB && Boolean(this.state?.settings?.pointer_mode_active) && this.ebPointerBreakout;
    if (!isDM && this.state?.settings?.pointer_mode_active) {
      if (!(ebBreakout && (panelName === "encounter-builder" || panelName === "settings"))) return;
    }
    const dmOnly = new Set(["roll-calls", "upgrades", "players", "map-builder", "room-builder", "enemies", "items"]);
    if (dmOnly.has(panelName) && !isDM) return;
    if (panelName === "encounter-builder" && !isDM && !isEB) return;

    if (panelName === "sheet") {
      if (opts.playerId) this.sheetCtrl.setTargetPlayer(opts.playerId);
      if (opts.subtab) this.sheetCtrl.setSubtab(opts.subtab);
    } else if (panelName === "spells") {
      if (opts.playerId) this.sheetCtrl.setTargetPlayer(opts.playerId);
      this.sheetCtrl.setSubtab("spells");
    } else if (panelName === "inventory") {
      this.invCtrl.setFocusMode("bag");
    } else if (panelName === "personal-inv") {
      this.invCtrl.setFocusMode("personal");
    } else if (panelName === "messages") {
      this.messagesCtrl.markAllSeen(this.state);
      this._syncMessageBadge();
    }

    this.activePanel = panelName;
    this._lastRenderSigs.panel = "";
    document.getElementById("side-panel")?.classList.add("open");
    document.querySelector(".workspace-stage")?.classList.add("panel-open");
    const titleEl = document.getElementById("side-panel-title");
    if (titleEl) titleEl.textContent = PANEL_TITLES[panelName] || "Inspector";
    this._syncNavActive();
    this.renderSidePanel(true);

    const body = document.getElementById("side-panel-body");
    if (body) {
      body.classList.remove("panel-entering");
      void body.offsetWidth;
      body.classList.add("panel-entering");
      clearTimeout(this._panelAnimTimer);
      this._panelAnimTimer = setTimeout(() => body.classList.remove("panel-entering"), 280);
    }
  }

  closePanel(clearBody = false) {
    this.activePanel = null;
    this._lastRenderSigs.panel = "";
    document.getElementById("side-panel")?.classList.remove("open");
    if (clearBody) {
      const body = document.getElementById("side-panel-body");
      if (body) body.innerHTML = "";
    }
    const stage = document.querySelector(".workspace-stage");
    stage?.classList.remove("panel-open");
    if (stage) stage.scrollLeft = 0;
    this._syncNavActive();
  }

  _syncNavActive() {
    const active = this.activePanel || "none";
    document.querySelectorAll(".rail-btn[data-panel]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.panel === active);
    });
  }

  // --- Lobby ---

  async refreshLobby() {
    try {
      const res = await fetch("/api/lobby");
      if (!res.ok) return;
      this.lobbyInfo = await res.json();
      this.renderLobby();
    } catch {
      // ignore
    }
  }

  renderLobby() {
    const info = this.lobbyInfo;
    if (!info) return;

    document.getElementById("lobby-campaign-title").textContent = info.campaign_name || "Tabletop Campaign";
    document.getElementById("lobby-join-url").textContent = info.join_url;
    document.getElementById("lobby-seats-count").textContent = `${info.players.length} / ${info.max_players} Players`;

    const seatSection = document.getElementById("lobby-seat-section");
    const seatList = document.getElementById("lobby-seat-list");
    if (info.players.length > 0) {
      seatSection.classList.remove("hidden");
      seatList.innerHTML = info.players
        .map(
          (p) => `
          <button type="button" class="seat-btn" data-rejoin-pid="${esc(p.id)}">
            <div class="seat-avatar" style="background:${esc(p.color)};">${esc(initials(p.character_name))}</div>
            <div style="min-width:0; flex:1;">
              <div style="font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${renderShortName(p.character_name, 10)}</div>
              <div style="font-size:11.5px; color:var(--text-muted); display:flex; align-items:center; gap:5px;">
                <span class="dot ${p.connected ? "dot-online" : "dot-offline"}"></span>
                <span>${renderShortName(p.name, 10)} · Lvl ${p.level}</span>
              </div>
            </div>
          </button>`
        )
        .join("");
      seatList.querySelectorAll("[data-rejoin-pid]").forEach((btn) => {
        btn.addEventListener("click", () => this.joinAsPlayer({ player_id: btn.dataset.rejoinPid }));
      });
    } else {
      seatSection.classList.add("hidden");
    }

    const savedSel = document.getElementById("join-saved-char");
    if (savedSel) {
      const curVal = savedSel.value;
      savedSel.innerHTML =
        `<option value="">Start with a fresh character sheet</option>` +
        (info.saved_characters || []).map((c) => `<option value="${esc(c.id)}">${esc(c.name)} (Lvl ${c.level} ${esc(c.class_name || "Adventurer")})</option>`).join("");
      savedSel.value = curVal;
    }
  }

  async joinAsPlayer(body) {
    try {
      const res = await fetch("/api/auth/player", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Unable to join table");
      this.auth = { role: "player", player_id: data.player_id, token: data.token };
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(this.auth));
      this.enterAppView();
      this.connectWebSocket();
    } catch (err) {
      this.showToast(err.message, "error");
    }
  }

  showLobbyView() {
    document.getElementById("lobby-view").classList.remove("hidden");
    document.getElementById("app-view").classList.add("hidden");
  }

  enterAppView() {
    document.getElementById("lobby-view").classList.add("hidden");
    document.getElementById("app-view").classList.remove("hidden");
    requestAnimationFrame(() => {
      this.mapCtrl.resizeCanvas();
      this.mapCtrl.fitToScreen();
    });
  }

  // --- WebSocket & Sync Resilience ---

  _initRecoveryListeners() {
    if (this._recoveryListenersBound) return;
    this._recoveryListenersBound = true;

    document.addEventListener("visibilitychange", () => {
      if (document.hidden || !this.auth) return;
      const now = performance.now();
      if (now - this._lastVisibilitySyncTs < 1500) return;
      this._lastVisibilitySyncTs = now;
      this.requestStateSync(false);
    });

    window.addEventListener("online", () => {
      if (!this.auth) return;
      this._reconnectAttempts = 0;
      this.requestStateSync(false);
    });

    window.addEventListener("pageshow", (e) => {
      if (e.persisted && this.auth) {
        this.requestStateSync(true);
      }
    });

    // Flush deferred side-panel re-render as soon as user leaves a text input
    const panelBody = document.getElementById("side-panel-body");
    panelBody?.addEventListener("focusout", () => {
      if (!this._pendingPanelRender) return;
      setTimeout(() => {
        if (!this._pendingPanelRender) return;
        const el = document.activeElement;
        const stillTyping = el && panelBody.contains(el) && this._isTextEntryEl(el);
        if (!stillTyping) {
          this._pendingPanelRender = false;
          this.renderSidePanel(true);
        }
      }, 60);
    });
  }

  _isTextEntryEl(el) {
    if (!el) return false;
    if (el.tagName === "TEXTAREA" || el.isContentEditable) return true;
    if (el.tagName === "INPUT") {
      const t = (el.type || "text").toLowerCase();
      return !["checkbox", "radio", "button", "submit", "reset", "range", "color", "file"].includes(t);
    }
    return false;
  }

  _stopWsHeartbeat() {
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
    if (this._pongWatchdogTimer) {
      clearTimeout(this._pongWatchdogTimer);
      this._pongWatchdogTimer = null;
    }
  }

  _sendHeartbeatPing(watchdogMs = 5000) {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (this._pongWatchdogTimer) {
      clearTimeout(this._pongWatchdogTimer);
      this._pongWatchdogTimer = null;
    }
    try {
      ws.send(JSON.stringify({ id: `hb_${this.msgCounter++}`, action: "ping", payload: {} }));
    } catch {
      this.connectWebSocket();
      return;
    }
    this._pongWatchdogTimer = setTimeout(() => {
      this._pongWatchdogTimer = null;
      if (this.ws !== ws || !this.auth) return;
      // Half-open zombie socket detected — force reconnect cleanly!
      try {
        ws.close();
      } catch {
        // ignore
      }
      this.connectWebSocket();
    }, watchdogMs);
  }

  _startWsHeartbeat() {
    this._stopWsHeartbeat();
    this._heartbeatTimer = setInterval(() => {
      if (!this.auth || document.hidden) return;
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        if (!this.reconnectTimer) this.connectWebSocket();
        return;
      }
      this._sendHeartbeatPing(5000);
    }, 8000);
  }

  _invalidateAllClientCaches() {
    this._lastRenderSigs = { approval: "", init: "", panel: "" };
    this._pendingPanelRender = false;
    this.mapCtrl?.invalidateAllCaches?.();
  }

  requestStateSync(forceReconnect = false) {
    if (!this.auth) return;
    this._invalidateAllClientCaches();
    const ws = this.ws;
    if (forceReconnect || !ws || ws.readyState !== WebSocket.OPEN) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
      this.connectWebSocket();
      return;
    }
    try {
      ws.send(JSON.stringify({ action: "request_state", payload: {} }));
      this._sendHeartbeatPing(3000);
    } catch {
      this.connectWebSocket();
    }
  }

  _rejectPendingAcks(errorMsg) {
    for (const [id, resolver] of this.pendingAcks.entries()) {
      this.pendingAcks.delete(id);
      try {
        resolver({ ok: false, error: errorMsg });
      } catch {
        // ignore
      }
    }
  }

  connectWebSocket() {
    if (!this.auth) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this._stopWsHeartbeat();
    if (this.ws) {
      const oldWs = this.ws;
      this.ws = null;
      oldWs.onopen = null;
      oldWs.onmessage = null;
      oldWs.onerror = null;
      oldWs.onclose = null;
      try {
        oldWs.close();
      } catch {
        // ignore
      }
    }
    this._lastStateRev = -1;
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const params = new URLSearchParams({
      role: this.auth.role,
      token: this.auth.token,
      player_id: this.auth.player_id || "",
    });
    if (this.isPopout) {
      params.set("popout", "1");
      params.set("view", this.popoutView);
    }
    const ws = new WebSocket(`${proto}//${window.location.host}/ws?${params.toString()}`);
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this._wsConnected = true;
      this._reconnectAttempts = 0;
      this._lastWsActivityTs = performance.now();
      clearTimeout(this._disconnectedBannerTimer);
      this._disconnectedBannerTimer = null;
      if (this._hasConnectedOnce) {
        this.showToast("Reconnected — table synced!", "success");
      }
      this._hasConnectedOnce = true;
      this._invalidateAllClientCaches();
      this._startWsHeartbeat();
      if (!this.isPopout && this.auth?.role === "dm" && !this._autoUpdateChecked) {
        this._autoUpdateChecked = true;
        setTimeout(() => this.checkForUpdates(false), 1800);
      }
    };

    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      this._lastWsActivityTs = performance.now();
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "pong") {
          if (this._pongWatchdogTimer) {
            clearTimeout(this._pongWatchdogTimer);
            this._pongWatchdogTimer = null;
          }
          if (typeof msg.state_rev === "number" && msg.state_rev > this._lastStateRev) {
            try {
              ws.send(JSON.stringify({ action: "request_state", payload: {} }));
            } catch {
              this.connectWebSocket();
            }
          }
          return;
        }
        if (msg.type === "state") {
          const incomingVer = String(msg.data?.app_version || "").trim();
          if (incomingVer) {
            if (this._bootAppVersion === null) {
              this._bootAppVersion = incomingVer;
            } else if (incomingVer !== this._bootAppVersion) {
              this._bootAppVersion = incomingVer;
              this.showToast(`Server updated to v${incomingVer} — reloading...`, "success");
              setTimeout(() => window.location.reload(), 900);
              return;
            }
          }
          const rev = Number(msg.data?.state_rev);
          if (Number.isFinite(rev) && this._lastStateRev >= 0 && rev < this._lastStateRev) {
            return;
          }
          if (Number.isFinite(rev)) {
            this._lastStateRev = rev;
          }
          this.state = msg.data;
          this.renderAll();
        } else if (msg.type === "dm_viewport") {
          this.mapCtrl.applyMirroredViewport(msg.viewport);
        } else if (msg.type === "player_pointer") {
          this.mapCtrl.updateRemotePointer(msg.pointer);
        } else if (msg.type === "map_ping") {
          this.mapCtrl.addPing(msg);
        } else if (msg.type === "toast") {
          this.showToast(msg.message, msg.level || "info");
        } else if (msg.type === "ack") {
          const resolver = this.pendingAcks.get(msg.id);
          if (resolver) {
            this.pendingAcks.delete(msg.id);
            resolver(msg);
          }
          if (!msg.ok && msg.error) {
            if (msg.can_request_approval && msg.approval_hint) {
              this.showToast(msg.error, "warning", {
                label: "Ask DM for Approval",
                onClick: () => {
                  this.sendAction("request_approval", msg.approval_hint);
                  this.showToast("Request sent to DM!", "info");
                },
              });
            } else {
              this.showToast(msg.error, "error");
            }
          }
        }
      } catch {
        // ignore malformed frames
      }
    };

    ws.onerror = () => {
      if (this.ws !== ws) return;
      try {
        ws.close();
      } catch {
        // ignore
      }
    };

    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this._wsConnected = false;
      this._stopWsHeartbeat();
      this._rejectPendingAcks("Connection lost — reconnecting...");
      if (ev.code === 4401) {
        clearTimeout(this._disconnectedBannerTimer);
        this._disconnectedBannerTimer = null;
        sessionStorage.removeItem(SESSION_KEY);
        this.auth = null;
        this.closePanel(true);
        this.showLobbyView();
        this.refreshLobby();
        this.showToast("Session reset — please select your seat again.", "warning");
        return;
      }
      if (this.auth) {
        if (!this._disconnectedBannerTimer && this._hasConnectedOnce) {
          this._disconnectedBannerTimer = setTimeout(() => {
            this._disconnectedBannerTimer = null;
            if (!this._wsConnected && this.auth) {
              this.showToast("Connection lost — reconnecting automatically...", "warning");
            }
          }, 2000);
        }
        const delays = [500, 1000, 1500, 2500, 3000];
        const delay = delays[Math.min(this._reconnectAttempts, delays.length - 1)];
        this._reconnectAttempts += 1;
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = setTimeout(() => this.connectWebSocket(), delay);
      }
    };
  }

  sendAction(action, payload = {}) {
    return new Promise((resolve) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        if (this.auth && !this.reconnectTimer) {
          this.connectWebSocket();
        }
        this.showToast("Reconnecting to host laptop...", "warning");
        resolve({ ok: false, error: "Not connected" });
        return;
      }
      const id = `m_${this.msgCounter++}`;
      this.pendingAcks.set(id, resolve);
      try {
        this.ws.send(JSON.stringify({ id, action, payload }));
      } catch {
        this.pendingAcks.delete(id);
        this.connectWebSocket();
        resolve({ ok: false, error: "Send failed — reconnecting..." });
        return;
      }
      setTimeout(() => {
        if (this.pendingAcks.has(id)) {
          this.pendingAcks.delete(id);
          this._sendHeartbeatPing(2500);
          try {
            if (this.ws && this.ws.readyState === WebSocket.OPEN) {
              this.ws.send(JSON.stringify({ action: "request_state", payload: {} }));
            }
          } catch {
            this.connectWebSocket();
          }
          resolve({ ok: false, timed_out: true, error: "No response from host — resyncing..." });
        }
      }, 5000);
    });
  }

  // --- Render Everything ---

  renderAll() {
    if (!this.state) return;
    const viewer = this.state.viewer || {};
    const isDM = viewer.role === "dm";
    const isPreview = !!viewer.is_preview;
    const activeMap = this.mapCtrl.getActiveMap();

    // Role classes control full-bleed edge-to-edge Player UI (hiding DM status strip)
    document.body.classList.toggle("role-dm", isDM);
    document.body.classList.toggle("role-player", !isDM);

    if (this.isPopout) {
      if (!Boolean(this.state.settings?.pointer_mode_active)) {
        this.mapCtrl.clearRemotePointers();
      }
      this.renderInitiativeBar();
      this.journalCtrl.renderSpotlightOverlay(document.getElementById("spotlight-overlay"), true);
      this.mapCtrl.syncUI();
      return;
    }

    const campName = this.state.settings?.campaign_name || "Tabletop Campaign";
    const topNameEl = document.getElementById("top-campaign-name");
    if (topNameEl) topNameEl.textContent = campName;

    const me = (this.state.players || []).find((p) => p.id === viewer.player_id);
    const idLabel = document.getElementById("rail-identity-label");
    if (idLabel) {
      const rawId = isDM ? "DM Toolbar" : me ? me.sheet?.character_name || me.name : "Player";
      idLabel.textContent = isDM ? rawId : shortName(rawId, 10);
      if (!isDM && String(rawId).trim().length > 10) {
        idLabel.setAttribute("data-full-name", rawId);
      } else {
        idLabel.removeAttribute("data-full-name");
      }
    }

    const roleBadge = document.getElementById("top-role-badge");
    if (roleBadge) {
      if (isDM) {
        roleBadge.className = "badge badge-accent";
        roleBadge.textContent = "DM";
        roleBadge.removeAttribute("data-full-name");
      } else {
        const rawRole = me ? me.sheet?.character_name || me.name : "Player";
        roleBadge.className = "badge badge-ally";
        roleBadge.innerHTML = renderShortName(rawRole, 10);
      }
    }

    const mapNameEl = document.getElementById("top-map-name");
    if (mapNameEl) {
      mapNameEl.textContent = activeMap ? `· ${activeMap.name}` : "";
    }

    const onlineEl = document.getElementById("top-online-count");
    if (onlineEl) {
      const players = this.state.players || [];
      const connected = players.filter((p) => p.connected).length;
      onlineEl.textContent = `${connected}/${players.length} online`;
    }

    // DM-only visibility inside Side Toolbar
    document.getElementById("rail-dm-section")?.classList.toggle("hidden", !isDM);
    document.getElementById("rail-dm-divider")?.classList.toggle("hidden", !isDM);
    document.getElementById("rail-dm-toggles")?.classList.toggle("hidden", !isDM);
    document.getElementById("rail-dm-toggles-divider")?.classList.toggle("hidden", !isDM);
    document.getElementById("rail-btn-settings")?.classList.remove("hidden");
    document.getElementById("btn-preview-player")?.classList.toggle("hidden", !isDM);
    document.getElementById("btn-popout-map")?.classList.toggle("hidden", !isDM);
    document.getElementById("top-popout-group")?.classList.toggle("hidden", !isDM);
    document.getElementById("btn-map-bookmarks")?.classList.toggle("hidden", !isDM);
    document.getElementById("btn-map-lock-props")?.classList.toggle("hidden", !isDM);

    const undoBtn = document.getElementById("btn-top-undo");
    const redoBtn = document.getElementById("btn-top-redo");
    const undoCount = Number(this.state.undo_count || 0);
    const redoCount = Number(this.state.redo_count || 0);
    if (undoBtn) {
      undoBtn.classList.toggle("hidden", !isDM);
      undoBtn.disabled = undoCount <= 0;
      undoBtn.textContent = undoCount > 0 ? `↩ Undo (${undoCount})` : "↩ Undo";
    }
    if (redoBtn) {
      redoBtn.classList.toggle("hidden", !isDM);
      redoBtn.disabled = redoCount <= 0;
      redoBtn.textContent = redoCount > 0 ? `↪ Redo (${redoCount})` : "↪ Redo";
    }

    const masterOn = Boolean(this.state.settings?.master_control_active);
    const topMasterBtn = document.getElementById("btn-top-master-control");
    if (topMasterBtn) {
      topMasterBtn.classList.toggle("hidden", !isDM);
      topMasterBtn.classList.toggle("active", masterOn);
      topMasterBtn.classList.toggle("master-active-btn", masterOn);
      topMasterBtn.textContent = masterOn ? "Master Control: ON (Mirroring)" : "Master Control: Off";
    }
    const railMasterBtn = document.getElementById("btn-rail-master-control");
    const railMasterBadge = document.getElementById("rail-master-badge");
    if (railMasterBtn) {
      railMasterBtn.classList.toggle("hidden", !isDM);
      railMasterBtn.classList.toggle("active", masterOn);
    }
    if (railMasterBadge) {
      railMasterBadge.classList.toggle("hidden", !isDM || !masterOn);
    }
    const masterBanner = document.getElementById("master-control-banner");
    if (masterBanner) {
      masterBanner.classList.toggle("hidden", isDM || !masterOn || this.isPopout);
    }
    document.body.classList.toggle("master-locked-player", !isDM && masterOn);

    // Pointer Mode (locks down player UI to map-only pointing; DM panels remain 100% unlocked!)
    const pointerOn = Boolean(this.state.settings?.pointer_mode_active);
    const topPointerBtn = document.getElementById("btn-top-pointer-mode");
    if (topPointerBtn) {
      topPointerBtn.classList.toggle("hidden", !isDM);
      topPointerBtn.classList.toggle("active", pointerOn);
      topPointerBtn.classList.toggle("pointer-active-btn", pointerOn);
      topPointerBtn.textContent = pointerOn ? "Pointer Mode: ON" : "Pointer Mode: Off";
    }
    const railPointerBtn = document.getElementById("btn-rail-pointer-mode");
    const railPointerBadge = document.getElementById("rail-pointer-badge");
    if (railPointerBtn) {
      railPointerBtn.classList.toggle("hidden", !isDM);
      railPointerBtn.classList.toggle("active", pointerOn);
    }
    if (railPointerBadge) {
      railPointerBadge.classList.toggle("hidden", !isDM || !pointerOn);
    }
    const isEncounterBuilder = !isDM && Boolean(viewer.permissions?.is_encounter_builder);
    if (!pointerOn || !isEncounterBuilder) {
      this.ebPointerBreakout = false;
    }
    const ebBreakoutActive = !isDM && pointerOn && isEncounterBuilder && this.ebPointerBreakout;

    const pointerBanner = document.getElementById("pointer-mode-banner");
    const pointerBannerText = document.getElementById("pointer-mode-banner-text");
    const ebBreakoutBtn = document.getElementById("btn-eb-pointer-breakout");
    if (pointerBanner) {
      pointerBanner.classList.toggle("hidden", isDM || !pointerOn || masterOn || this.isPopout);
    }
    if (pointerBannerText) {
      pointerBannerText.textContent = ebBreakoutActive
        ? "Encounter Builder Mode — Pointer Mode paused while you build or crop encounters."
        : "Pointer Mode Active — Move or tap the map to point with your cursor (all other player controls locked by DM)";
    }
    if (ebBreakoutBtn) {
      ebBreakoutBtn.classList.toggle("hidden", !isEncounterBuilder || !pointerOn || masterOn || this.isPopout);
      ebBreakoutBtn.textContent = ebBreakoutActive ? "Return to Pointer Mode" : "Build Encounter";
    }

    const pointerLockedPlayer = !isDM && pointerOn && !ebBreakoutActive;
    document.body.classList.toggle("pointer-mode-player", pointerLockedPlayer);
    document.body.classList.toggle("eb-pointer-breakout", ebBreakoutActive);
    if (pointerLockedPlayer) {
      if (this.activePanel) this.closePanel();
      this.closeModal();
      this.mapCtrl.hideContextMenu();
      this.mapCtrl.selectedTokenId = null;
      this.mapCtrl.renderQuickbar();
    }
    if (pointerLockedPlayer !== this._wasPointerLocked) {
      this._wasPointerLocked = pointerLockedPlayer;
      requestAnimationFrame(() => this.mapCtrl.resizeCanvas());
    }
    if (!pointerOn) {
      this.mapCtrl.clearRemotePointers();
    }

    const fogBtn = document.getElementById("btn-top-fog");
    const fogStatusBadge = document.getElementById("rail-fog-status-badge");
    const initBtn = document.getElementById("btn-top-init");
    if (fogBtn) {
      fogBtn.classList.toggle("hidden", !isDM);
      fogBtn.classList.toggle("active", this.activePanel === "fog");
    }
    if (fogStatusBadge) {
      fogStatusBadge.classList.toggle("hidden", !isDM || !Boolean(activeMap?.fog_enabled));
    }
    if (initBtn) {
      initBtn.classList.toggle("hidden", !isDM);
      initBtn.classList.toggle("active", Boolean(this.state.settings?.initiative_enabled));
    }

    // Encounter Builder rail button & DM Close Combat topbar button
    document.getElementById("rail-btn-encounter-builder")?.classList.toggle("hidden", !isEncounterBuilder);
    const activeCombat = this.state.active_builder_combat || null;
    document.getElementById("btn-top-close-combat")?.classList.toggle("hidden", !isDM || !activeCombat);
    if (this.activePanel === "encounter-builder" && !isDM && !isEncounterBuilder) {
      this.closePanel(true);
    }

    // Sync pinned bottom toolbar shortcuts (per role)
    this.syncPinnedToolbar();

    // Close DM-only panel if entering player preview
    const dmOnly = new Set(["roll-calls", "upgrades", "players", "map-builder", "room-builder", "enemies", "items", "dictionary", "fog"]);
    if (!isDM && dmOnly.has(this.activePanel)) this.closePanel(true);

    // Preview banner (never shown in Pop-Out Map mode)
    const previewBanner = document.getElementById("preview-banner");
    previewBanner?.classList.toggle("hidden", !isPreview || this.isPopout);
    if (isPreview) {
      const sel = document.getElementById("preview-player-select");
      const players = this.state.players || [];
      if (sel) {
        sel.innerHTML = players.length
          ? players.map((p) => `<option value="${esc(p.id)}" ${p.id === viewer.player_id ? "selected" : ""}>Preview as ${esc(p.sheet?.character_name || p.name)}</option>`).join("")
          : `<option value="__guest__">Guest Player View</option>`;
      }
      const curP = players.find((p) => p.id === viewer.player_id);
      const pNameEl = document.getElementById("preview-player-name");
      if (pNameEl) pNameEl.innerHTML = renderShortName(curP ? curP.sheet?.character_name || curP.name : "Player", 10);
    }

    // Approvals badges
    const approvals = this.state.approvals || [];
    document.getElementById("btn-top-approvals")?.classList.toggle("hidden", !isDM || approvals.length === 0);
    const topApr = document.getElementById("top-approval-count");
    if (topApr) topApr.textContent = String(approvals.length);
    const railApr = document.getElementById("rail-approval-badge");
    if (railApr) {
      railApr.classList.toggle("hidden", !isDM || approvals.length === 0);
      railApr.textContent = String(approvals.length);
    }

    // Open Shop & Active Roll Calls toolbar badges
    const openShopsCount = (this.state.shops || []).filter((sh) => sh.is_open).length;
    const shopBadge = document.getElementById("rail-shop-badge");
    if (shopBadge) {
      shopBadge.classList.toggle("hidden", openShopsCount === 0);
      shopBadge.textContent = "OPEN";
    }
    const activeRollCalls = (this.state.roll_prompts || []).filter((pr) => pr.active).length;
    const rcBadge = document.getElementById("rail-rollcall-badge");
    if (rcBadge) {
      rcBadge.classList.toggle("hidden", !isDM || activeRollCalls === 0);
      rcBadge.textContent = String(activeRollCalls);
    }

    // Secret Messages unread badge
    if (this.activePanel === "messages") {
      this.messagesCtrl.markAllSeen(this.state);
    }
    this._syncMessageBadge();

    this.renderApprovalBar();
    this.renderUpdateBanner();
    this.renderInitiativeBar();
    this.rollPromptsCtrl.renderPassiveBar(document.getElementById("dm-passive-bar"));
    this.rollPromptsCtrl.renderPlayerBanner(document.getElementById("player-roll-prompt-banner"), this.isPopout);
    this.journalCtrl.renderSpotlightOverlay(document.getElementById("spotlight-overlay"), this.isPopout);
    this.mapCtrl.syncUI();
    this._syncMapToolButtons();
    const bmPop = document.getElementById("map-bookmarks-popover");
    if (bmPop && !bmPop.classList.contains("hidden")) {
      this._renderBookmarksPopover();
    }
    this.renderSidePanel();
  }

  _syncMessageBadge() {
    const badge = document.getElementById("rail-msg-badge");
    if (!badge || !this.state) return;
    const unread = this.messagesCtrl.getUnreadCount(this.state);
    badge.classList.toggle("hidden", unread <= 0);
    badge.textContent = String(unread);
  }

  _panelSliceSignature(panelName) {
    const s = this.state;
    if (!s) return "";
    const base = `${panelName}|${s.viewer?.role}|${s.viewer?.player_id}|`;
    switch (panelName) {
      case "sheet":
      case "spells":
        return base + JSON.stringify({ p: s.players, sc: s.saved_characters });
      case "inventory":
      case "personal-inv":
        return base + JSON.stringify({ sh: s.shared_inventories, p: s.players, it: s.item_templates });
      case "messages":
        return base + JSON.stringify({ thr: s.dm_threads, p: (s.players || []).map((x) => [x.id, x.name, x.sheet?.character_name]) });
      case "roll-calls":
        return base + JSON.stringify({ rp: s.roll_prompts, p: (s.players || []).map((x) => [x.id, x.name, x.sheet?.character_name, x.sheet?.hp]) });
      case "journal":
        return base + JSON.stringify({ h: s.handouts, sp: s.active_spotlight, p: (s.players || []).map((x) => [x.id, x.name]) });
      case "merchant":
        return base + JSON.stringify({ sh: s.shops, it: s.item_templates, p: (s.players || []).map((x) => [x.id, x.name, x.sheet?.currency, (x.sheet?.inventory || []).length]) });
      case "upgrades":
        return base + JSON.stringify({ upg: s.presaved_updates, it: s.item_templates, p: (s.players || []).map((x) => [x.id, x.name, x.sheet?.character_name]) });
      case "dice":
        return base + JSON.stringify(s.rolls);
      case "notepad":
        return base + JSON.stringify({ pn: s.party_notepad, dm: s.dm_scratchpad });
      case "players":
        return base + JSON.stringify({
          p: s.players,
          a: s.approvals,
          t: (s.tokens || []).map((x) => [x.id, x.name, x.faction, x.owner_player_id]),
          st: s.settings,
          rl: (s.maps || []).filter((m) => m.map_kind === "room").map((m) => [m.id, m.name, m.player_unlocked]),
        });
      case "settings":
        return base + JSON.stringify({
          st: s.settings,
          bk: s.backups || [],
          th: document.documentElement.dataset.theme || "dark",
          ld: this.lowDetail,
          pins: this.getPinnedRailIds(),
        });
      case "map-builder": {
        const vm = this.mapCtrl.getActiveMap();
        return base + JSON.stringify({
          aid: s.active_map_id,
          vid: vm?.id || "",
          sync: this.mapCtrl.dmSyncParty,
          pdm: this.mapCtrl.portalDrawMode,
          ngt: this.mapCtrl.noGoTool,
          sd: (s.saved_decorations || []).length,
          m: (s.maps || []).map((m) => ({
            id: m.id,
            name: m.name,
            map_kind: m.map_kind,
            parent_map_id: m.parent_map_id,
            player_unlocked: !!m.player_unlocked,
            width: m.width,
            height: m.height,
            grid_enabled: m.grid_enabled,
            grid_size: m.grid_size,
            grid_offset_x: m.grid_offset_x,
            grid_offset_y: m.grid_offset_y,
            grid_opacity: m.grid_opacity,
            snap_to_grid: m.snap_to_grid,
            fog_enabled: m.fog_enabled,
            no_go_visible_to_players: !!m.no_go_visible_to_players,
            ng_len: (m.no_go_strokes || []).length,
            portals: m.portals || [],
            decorations: m.decorations || [],
          })),
        });
      }
      case "room-builder":
        return base + JSON.stringify({ r: s.saved_rooms, et: s.enemy_templates, it: s.item_templates });
      case "enemies":
        return base + JSON.stringify({
          aid: s.active_map_id,
          ehp: s.settings?.enemy_hp_visibility,
          et: s.enemy_templates,
          ep: s.encounter_packs,
          pl: (s.players || []).map((x) => x.sheet?.level || 1),
          t: (s.tokens || []).filter((t) => t.map_id === s.active_map_id && t.faction !== "player"),
        });
      case "items":
        return base + JSON.stringify({ it: s.item_templates, p: (s.players || []).map((x) => [x.id, x.name]), sh: (s.shared_inventories || []).map((x) => [x.id, x.name]), eq: (this.compendium?.equipment || []).length });
      case "fog": {
        const am = this.mapCtrl.getActiveMap();
        return base + JSON.stringify({
          aid: am?.id || s.active_map_id,
          fe: am?.fog_enabled,
          ft: am?.fog_texture_opacity,
          sc: (am?.fog_strokes || []).length,
          rc: (am?.fog_redo || []).length,
          mk: am?.markers || [],
          an: am?.annotations || [],
          zn: (am?.zones || []).map((z) => [z.id, z.name, z.revealed]),
        });
      }
      case "encounter-builder": {
        const am = this.mapCtrl.getActiveMap();
        return base + JSON.stringify({
          be: s.builder_encounters,
          abc: s.active_builder_combat,
          aid: s.active_map_id,
          own: Boolean(s.viewer?.is_active_encounter_owner),
          ie: Boolean(s.settings?.initiative_enabled),
          aoe: am ? (s.aoe_templates || []).filter((a) => a.map_id === am.id).length : 0,
          apr: (s.approvals || []).filter((a) => a.action_type === "load_builder_encounter").map((a) => [a.id, a.payload?.encounter_id]),
          p: (s.players || []).map((x) => [x.id, x.name, x.sheet?.character_name, x.color]),
          lt: am && am.map_kind === "builder_encounter" ? (s.tokens || []).filter((t) => t.map_id === am.id).map((t) => [t.id, t.name, t.faction, t.owner_player_id, t.x, t.y, t.hp, t.max_hp, t.hidden, t.size]) : [],
        });
      }
      case "dictionary":
        return base + String((this.compendium?.monsters || []).length);
      default:
        return base + JSON.stringify(s);
    }
  }

  renderSidePanel(force = false) {
    if (!this.activePanel || !this.state) return;
    const body = document.getElementById("side-panel-body");
    if (!body) return;

    const sig = this._panelSliceSignature(this.activePanel);
    if (!force && sig === this._lastRenderSigs.panel) return;

    // Never clobber an active text input while typing in any inspector panel (checkboxes/buttons/sliders stay live!)
    const activeEl = document.activeElement;
    const isTypingInPanel =
      !force &&
      activeEl &&
      body.contains(activeEl) &&
      this._isTextEntryEl(activeEl);

    if (this.activePanel === "upgrades" && isTypingInPanel && this.upgradesCtrl.showForm) {
      this._pendingPanelRender = true;
      return;
    }
    if (
      (this.activePanel === "enemies" ||
        this.activePanel === "dictionary" ||
        this.activePanel === "map-builder" ||
        this.activePanel === "items" ||
        this.activePanel === "room-builder" ||
        this.activePanel === "fog" ||
        this.activePanel === "roll-calls" ||
        this.activePanel === "journal" ||
        this.activePanel === "merchant" ||
        this.activePanel === "encounter-builder") &&
      isTypingInPanel
    ) {
      this._pendingPanelRender = true;
      return;
    }

    this._pendingPanelRender = false;
    this._lastRenderSigs.panel = sig;
    const prevScroll = body.scrollTop;

    if (this.activePanel === "sheet" || this.activePanel === "spells") {
      this.sheetCtrl.render(body);
    } else if (this.activePanel === "inventory" || this.activePanel === "personal-inv") {
      this.invCtrl.render(body);
    } else if (this.activePanel === "messages") {
      const prevInput = body.querySelector("#dm-msg-input");
      const draftVal = prevInput && prevInput.value.trim() ? prevInput.value : "";
      const hadFocus = prevInput && document.activeElement === prevInput;
      this.messagesCtrl.renderInto(body);
      if (draftVal || hadFocus) {
        const nextInput = body.querySelector("#dm-msg-input");
        if (nextInput) {
          nextInput.value = draftVal;
          if (hadFocus) nextInput.focus();
        }
      }
    } else if (this.activePanel === "roll-calls") {
      this.rollPromptsCtrl.renderPanel(body);
    } else if (this.activePanel === "journal") {
      this.journalCtrl.renderPanel(body);
    } else if (this.activePanel === "merchant") {
      this.merchantCtrl.renderPanel(body);
    } else if (this.activePanel === "encounter-builder") {
      this.encounterBuilderCtrl.renderInto(body);
    } else if (this.activePanel === "upgrades") {
      this.upgradesCtrl.renderInto(body);
    } else if (this.activePanel === "dice") {
      this.renderDicePanel(body);
    } else if (this.activePanel === "players") {
      this.dmCtrl.renderPlayersPanel(body);
    } else if (this.activePanel === "settings") {
      this.dmCtrl.renderSettingsPanel(body);
    } else if (this.activePanel === "map-builder") {
      this.mapStudioCtrl.renderInto(body);
    } else if (this.activePanel === "room-builder") {
      this.buildersCtrl.renderRoomBuilder(body);
    } else if (this.activePanel === "enemies") {
      this.enemyCtrl.renderInto(body);
    } else if (this.activePanel === "items") {
      this.buildersCtrl.renderItemsPanel(body);
    } else if (this.activePanel === "fog") {
      this.fogCtrl.renderInto(body);
    } else if (this.activePanel === "dictionary") {
      this.dictCtrl.renderInto(body);
    } else if (this.activePanel === "notepad") {
      this.notepadCtrl.renderInto(body);
    }

    applyStickySelects(body);

    if (!force && prevScroll > 0) {
      body.scrollTop = prevScroll;
    }
  }

  renderDicePanel(container) {
    const active = document.activeElement;
    if (active && container.contains(active) && active.tagName === "INPUT") {
      const logEl = container.querySelector("#dice-roll-log");
      if (logEl) logEl.innerHTML = this._renderRollLogHtml();
      return;
    }

    const isDM = this.state?.viewer?.role === "dm";
    container.innerHTML = `
      <div class="panel-card">
        <label class="field-label">Roll Digital Dice</label>
        <div class="die-buttons" style="margin-bottom:8px;">
          ${["1d4", "1d6", "1d8", "1d10", "1d12", "1d20", "1d100", "2d6"].map((d) => `<button type="button" class="btn btn-sm mono" data-quick-die="${d}">${d.replace(/^1/, "")}</button>`).join("")}
        </div>
        <form id="digital-roll-form" class="form-stack" style="gap:8px;">
          <div style="display:flex; gap:6px;">
            <input id="dice-expr" class="input input-sm mono" style="flex:1;" value="1d20" placeholder="1d20+5 or 1d20 adv" />
            <button class="btn btn-primary btn-sm" type="submit" data-help="Roll the custom dice expression and share it with the table.">Roll</button>
          </div>
          <div style="display:flex; gap:6px; align-items:center;">
            <input id="dice-label" class="input input-sm" style="flex:1;" placeholder="Label (e.g. Smite)" />
            <button type="button" class="btn btn-xs" id="btn-roll-adv" data-help="Roll 2d20 and take the higher die (Advantage).">Adv</button>
            <button type="button" class="btn btn-xs" id="btn-roll-dis" data-help="Roll 2d20 and take the lower die (Disadvantage).">Dis</button>
          </div>
          ${isDM ? `<label class="switch" style="font-size:12px;"><input id="dice-secret-dm" type="checkbox" /><span>Secret DM Roll</span></label>` : ""}
        </form>
      </div>

      <div class="panel-card">
        <label class="field-label">Log Physical Dice Roll</label>
        <form id="physical-roll-form" class="form-stack" style="gap:8px;">
          <div style="display:flex; gap:6px;">
            <input id="phys-val" class="input input-sm mono" type="number" style="width:84px;" placeholder="Total" required />
            <input id="phys-label" class="input input-sm" style="flex:1;" placeholder="Check (e.g. Perception)" />
          </div>
          <button class="btn btn-sm" type="submit" style="width:100%;" data-help="Enter a total rolled on real physical dice at the table and share it in the roll log.">Share Physical Roll</button>
        </form>
      </div>

      <div class="panel-card">
        <div class="panel-card-header"><h3>Recent Table Rolls</h3></div>
        <div id="dice-roll-log" style="display:flex; flex-direction:column; gap:6px;">${this._renderRollLogHtml()}</div>
      </div>
    `;

    const isSecret = () => Boolean(container.querySelector("#dice-secret-dm")?.checked);
    const getLabel = () => container.querySelector("#dice-label")?.value.trim() || "Dice Roll";

    container.querySelectorAll("[data-quick-die]").forEach((btn) => btn.addEventListener("click", () => this.sendAction("roll_dice", { source: "digital", expression: btn.dataset.quickDie, label: getLabel(), secret_dm: isSecret() })));
    container.querySelector("#btn-roll-adv")?.addEventListener("click", () => this.sendAction("roll_dice", { source: "digital", expression: "1d20 adv", label: `${getLabel()} (Adv)`, secret_dm: isSecret() }));
    container.querySelector("#btn-roll-dis")?.addEventListener("click", () => this.sendAction("roll_dice", { source: "digital", expression: "1d20 dis", label: `${getLabel()} (Dis)`, secret_dm: isSecret() }));
    container.querySelector("#digital-roll-form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      this.sendAction("roll_dice", { source: "digital", expression: container.querySelector("#dice-expr").value.trim() || "1d20", label: getLabel(), secret_dm: isSecret() });
    });
    container.querySelector("#physical-roll-form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const val = container.querySelector("#phys-val").value;
      if (val === "") return;
      this.sendAction("roll_dice", { source: "physical", value: Number(val), label: container.querySelector("#phys-label").value.trim() || "Physical Roll", expression: "Physical Dice", secret_dm: isSecret() });
      container.querySelector("#phys-val").value = "";
    });
  }

  _renderRollLogHtml() {
    const rolls = [...(this.state?.rolls || [])].reverse();
    if (!rolls.length) return `<div style="color:var(--text-muted); font-size:12px;">No rolls yet.</div>`;
    return rolls
      .map(
        (r) => `
        <div class="roll-log-item">
          <div style="min-width:0;">
            <div style="font-size:12.5px;">
              ${esc(r.actor_name)} <span style="color:var(--text-muted);">· ${esc(r.label)}</span>
              ${r.secret_dm ? `<span class="badge">Secret</span>` : ""}
              ${r.source === "physical" ? `<span class="badge">Physical</span>` : ""}
            </div>
            <div class="mono" style="font-size:11px; color:var(--text-secondary);">${esc(r.expression)} · ${esc(r.details)}</div>
          </div>
          <div class="roll-result-big">${r.result}</div>
        </div>`
      )
      .join("");
  }

  renderApprovalBar() {
    const bar = document.getElementById("dm-approval-bar");
    const isDM = this.state?.viewer?.role === "dm";
    const approvals = this.state?.approvals || [];
    const sig = isDM ? JSON.stringify(approvals) : "hidden";
    if (sig === this._lastRenderSigs.approval) return;
    this._lastRenderSigs.approval = sig;

    if (!isDM || approvals.length === 0) {
      bar.classList.add("hidden");
      bar.innerHTML = "";
      return;
    }

    bar.classList.remove("hidden");
    const req = approvals[0];
    bar.innerHTML = `
      <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
        <span class="badge badge-warning">DM Approval${approvals.length > 1 ? ` (${approvals.length})` : ""}</span>
        <span>${esc(req.player_name)}:</span>
        <span>${esc(req.summary)}</span>
      </div>
      <div style="display:flex; align-items:center; gap:6px;">
        <button id="bar-apr-yes" class="btn btn-success btn-xs" data-help="Approve this player's exception request and apply it immediately." type="button">Approve</button>
        <button id="bar-apr-no" class="btn btn-danger-ghost btn-xs" data-help="Deny this player's exception request." type="button">Deny</button>
      </div>
    `;
    bar.querySelector("#bar-apr-yes")?.addEventListener("click", () => this.sendAction("resolve_approval", { request_id: req.id, approved: true }));
    bar.querySelector("#bar-apr-no")?.addEventListener("click", () => this.sendAction("resolve_approval", { request_id: req.id, approved: false }));
  }

  async checkForUpdates(refresh = false) {
    if (this.isPopout || !this.auth || this.auth.role !== "dm" || !this.auth.token) return null;
    if (this._updateChecking) return this._updateStatus;
    this._updateChecking = true;
    try {
      const qs = refresh ? "?refresh=1" : "";
      const res = await fetch(`/api/update/status${qs}`, {
        headers: { "X-DM-Token": this.auth.token },
      });
      if (!res.ok) return null;
      const data = await res.json();
      this._updateStatus = data;
      if (refresh && data.update_available) {
        this._updateBannerDismissed = false;
      }
      this.renderUpdateBanner();
      if (this.activePanel === "settings") {
        this.renderSidePanel(true);
      }
      if (refresh) {
        if (data.ok && data.update_available) {
          this.showToast(`Update v${data.latest_version} available — type "update" in the host server terminal.`, "info");
        } else if (data.ok) {
          this.showToast(`Up to date (v${data.current_version}).`, "success");
        } else if (data.error) {
          this.showToast(data.error, "warning");
        }
      }
      return data;
    } catch {
      return null;
    } finally {
      this._updateChecking = false;
    }
  }

  renderUpdateBanner() {
    const bar = document.getElementById("dm-update-banner");
    if (!bar) return;
    const isDM = this.state?.viewer?.role === "dm";
    const isPreview = Boolean(this.state?.viewer?.is_preview);
    const upd = this._updateStatus;
    if (!isDM || isPreview || this.isPopout || !upd?.ok || !upd.update_available || this._updateBannerDismissed) {
      bar.classList.add("hidden");
      return;
    }
    const shaNote = upd.has_sha256 ? "SHA-256 verified" : "no SHA-256 hash";
    bar.classList.remove("hidden");
    bar.innerHTML = `
      <span>
        <span class="badge badge-accent" style="margin-right:6px;">UPDATE</span>
        <strong>v${esc(upd.latest_version || "new")}</strong> available (running v${esc(upd.current_version || "")} · ${esc(shaNote)}) —
        Type <strong class="mono">update</strong> in the host server terminal to install.
      </span>
      <div style="display:flex; align-items:center; gap:6px;">
        <button id="btn-upd-banner-details" class="btn btn-xs btn-primary" type="button">Details</button>
        <button id="btn-upd-banner-dismiss" class="btn btn-xs btn-ghost" type="button" aria-label="Dismiss update notice">✕</button>
      </div>
    `;
    bar.querySelector("#btn-upd-banner-details")?.addEventListener("click", () => this.openPanel("settings"));
    bar.querySelector("#btn-upd-banner-dismiss")?.addEventListener("click", () => {
      this._updateBannerDismissed = true;
      bar.classList.add("hidden");
    });
  }

  renderInitiativeBar() {
    const bar = document.getElementById("initiative-bar");
    const settings = this.state?.settings || {};
    const isDM = this.state?.viewer?.role === "dm";
    const canManageInit = isDM || Boolean(this.state?.viewer?.is_active_encounter_owner);
    const myPid = this.state?.viewer?.player_id;
    const init = this.state?.initiative || { round: 1, active_index: 0, entries: [] };
    const sig = JSON.stringify({ en: !!settings.initiative_enabled, isDM, canManageInit, myPid, init });
    if (sig === this._lastRenderSigs.init) return;
    this._lastRenderSigs.init = sig;

    const stage = document.querySelector(".workspace-stage");
    if (!settings.initiative_enabled) {
      bar.classList.add("hidden");
      stage?.classList.remove("init-visible");
      return;
    }

    bar.classList.remove("hidden");
    stage?.classList.add("init-visible");
    const entries = init.entries || [];

    let activeEntryId = init.active_entry_id || null;
    if (!activeEntryId && entries.length > 0) activeEntryId = entries[init.active_index % entries.length]?.id || null;
    const activeEntry = entries.find((e) => e.id === activeEntryId) || null;
    const isMyTurn = !isDM && activeEntry && activeEntry.player_id === myPid;
    const canNext = canManageInit || (isMyTurn && settings.allow_active_player_next_turn !== false);

    if (activeEntryId && activeEntry && activeEntryId !== this._lastActiveInitEntryId) {
      const activeIdx = entries.findIndex((e) => e.id === activeEntryId);
      const onDeckEntry = entries.length > 1 ? entries[(activeIdx + 1) % entries.length] : null;
      const banner = document.getElementById("turn-alert-banner");
      if (banner && !this.isPopout && this._lastActiveInitEntryId !== null) {
        let msg = "";
        let cls = "turn-alert-banner";
        if (!isDM && activeEntry.player_id === myPid) {
          msg = `YOUR TURN — ${activeEntry.name}!`;
          cls += " turn-mine";
        } else if (!isDM && onDeckEntry && onDeckEntry.player_id === myPid) {
          msg = `ON DECK — You're up next after ${activeEntry.name}!`;
          cls += " turn-ondeck";
        } else if (canManageInit) {
          msg = `Turn: ${activeEntry.name}${onDeckEntry ? ` · On Deck: ${onDeckEntry.name}` : ""}`;
        }
        if (msg) {
          banner.className = cls;
          banner.textContent = msg;
          clearTimeout(this._turnBannerTimer);
          this._turnBannerTimer = setTimeout(() => banner.classList.add("hidden"), 5500);
        }
      }
      if (this._lastActiveInitEntryId !== null && settings.auto_center_active_turn !== false && activeEntry.token_id) {
        const am = this.mapCtrl.getActiveMap();
        const tok = (this.state.tokens || []).find((t) => t.id === activeEntry.token_id && t.map_id === am?.id);
        if (tok && !this.mapCtrl.isMasterControlLockedForViewer()) {
          this.mapCtrl.focusOnWorldPoint(tok.x, tok.y);
        }
      }
    }
    this._lastActiveInitEntryId = activeEntryId;

    const chipsHtml = entries.length
      ? entries
          .map((e) => {
            const isActive = e.id === activeEntryId;
            return `
              <div class="init-chip faction-${esc(e.faction || "player")} ${isActive ? "active-turn" : ""}" title="${esc(e.note || "")}">
                <span class="init-val">${e.value}</span>
                <span>${renderShortName(e.name, 10)}</span>
                ${isActive ? `<span style="font-size:10px; opacity:0.85;">${!isDM && e.player_id === myPid ? "YOUR TURN" : "TURN"}</span>` : ""}
                ${canManageInit ? `<button type="button" class="btn btn-ghost btn-xs" style="padding:0 3px; color:inherit;" data-init-rm="${esc(e.id)}">✕</button>` : ""}
              </div>`;
          })
          .join("")
      : `<span style="color:var(--text-muted); font-size:12px;">No initiative yet — click Roll / Enter or Auto-Roll.</span>`;

    bar.innerHTML = `
      <span class="badge badge-accent">Rd ${init.round || 1}</span>
      <div class="init-list">${chipsHtml}</div>
      <div style="display:flex; align-items:center; gap:5px; flex-shrink:0;">
        <button id="btn-init-submit" class="btn btn-xs" type="button">${canManageInit ? "+ Init" : "My Init"}</button>
        ${canManageInit ? `<button id="btn-init-roll-all" class="btn btn-xs" type="button">Auto-Roll</button>` : ""}
        ${canManageInit ? `<button id="btn-init-prev" class="btn btn-xs" type="button">◀</button>` : ""}
        ${canNext ? `<button id="btn-init-next" class="btn btn-primary btn-xs" type="button">${isMyTurn ? "End Turn →" : "Next →"}</button>` : ""}
        ${canManageInit ? `<button id="btn-init-clear" class="btn btn-ghost btn-xs" type="button">Clear</button>` : ""}
      </div>
    `;

    bar.querySelector("#btn-init-next")?.addEventListener("click", () => this.sendAction("initiative_next"));
    bar.querySelector("#btn-init-prev")?.addEventListener("click", () => this.sendAction("initiative_prev"));
    bar.querySelector("#btn-init-roll-all")?.addEventListener("click", () => this.sendAction("initiative_roll_all_tokens"));
    bar.querySelector("#btn-init-clear")?.addEventListener("click", () => this.sendAction("initiative_clear"));
    bar.querySelectorAll("[data-init-rm]").forEach((btn) => btn.addEventListener("click", () => this.sendAction("initiative_remove", { entry_id: btn.dataset.initRm })));
    bar.querySelector("#btn-init-submit")?.addEventListener("click", () => this.openInitiativeModal(canManageInit));
  }

  openInitiativeModal(canManageInit) {
    const state = this.state;
    const me = !canManageInit ? (state.players || []).find((p) => p.id === state.viewer?.player_id) : null;
    const myBonus = Number(me?.sheet?.initiative_bonus || 0);
    const tokenOpts = canManageInit
      ? [`<option value="">Custom Name...</option>`]
          .concat((state.tokens || []).filter((t) => t.map_id === state.active_map_id).map((t) => `<option value="${esc(t.id)}">${esc(t.name)} (${esc(t.faction)})</option>`))
          .join("")
      : "";

    this.openModal(
      canManageInit ? "Add / Roll Initiative" : "Roll or Enter Initiative",
      `<div class="form-stack">
        ${
          canManageInit
            ? `<div class="form-row">
                <div><label class="field-label">Map Token</label><select id="ini-tok-sel" class="select" style="width:100%">${tokenOpts}</select></div>
                <div><label class="field-label">Or Name</label><input id="ini-name" class="input" style="width:100%" placeholder="Goblin Boss" /></div>
              </div>
              <div class="form-row">
                <div><label class="field-label">Faction</label><select id="ini-faction" class="select" style="width:100%"><option value="enemy">Enemy (Red)</option><option value="ally">Ally (Blue)</option><option value="player">Player</option></select></div>
                <div><label class="field-label">Init Bonus</label><input id="ini-bonus" class="input mono" type="number" value="0" style="width:100%" /></div>
              </div>`
            : `<p style="margin:0; color:var(--text-secondary);">Roll digitally (1d20 ${myBonus >= 0 ? `+${myBonus}` : myBonus}) or type your physical dice total.</p>`
        }
        <div class="form-row" style="margin-top:4px;">
          <div class="panel-card" style="display:flex; flex-direction:column; gap:8px;">
            <strong>Roll on Website</strong>
            <div style="font-size:12px; color:var(--text-muted);">Automatic 1d20 + bonus.</div>
            <button id="btn-ini-digital" class="btn btn-primary btn-sm" type="button" style="margin-top:auto;">Roll Digital d20</button>
          </div>
          <div class="panel-card" style="display:flex; flex-direction:column; gap:8px;">
            <strong>Physical Dice Total</strong>
            <input id="ini-phys-val" class="input input-sm mono" type="number" placeholder="e.g. 17" style="width:100%;" />
            <button id="btn-ini-physical" class="btn btn-sm" type="button">Use Physical Roll</button>
          </div>
        </div>
      </div>`,
      (root) => {
        const buildBase = () => (!canManageInit ? {} : { token_id: root.querySelector("#ini-tok-sel").value || null, name: root.querySelector("#ini-name").value.trim(), faction: root.querySelector("#ini-faction").value, bonus: Number(root.querySelector("#ini-bonus").value || 0) });
        root.querySelector("#btn-ini-digital").addEventListener("click", async () => {
          const res = await this.sendAction("initiative_submit", { ...buildBase(), source: "digital" });
          if (res?.ok) this.closeModal();
        });
        root.querySelector("#btn-ini-physical").addEventListener("click", async () => {
          const raw = root.querySelector("#ini-phys-val").value;
          if (raw === "") return this.showToast("Enter your physical roll total first.", "warning");
          const res = await this.sendAction("initiative_submit", { ...buildBase(), source: "physical", value: Number(raw) });
          if (res?.ok) this.closeModal();
        });
      }
    );
  }

  openAddPlayerModal() {
    const saved = this.state?.saved_characters || [];
    const savedOpts = `<option value="">Fresh Character Sheet</option>` + saved.map((c) => `<option value="${esc(c.id)}">${esc(c.name)} (Lvl ${c.level} ${esc(c.class_name)})</option>`).join("");
    this.openModal(
      "Add Player Seat",
      `<form id="dm-add-player-form" class="form-stack">
        <div class="form-row">
          <div><label class="field-label">Player Name</label><input id="ap-name" class="input" style="width:100%" placeholder="e.g. Jordan" required autofocus /></div>
          <div><label class="field-label">Character Name</label><input id="ap-char" class="input" style="width:100%" placeholder="e.g. Lyra" /></div>
        </div>
        <div><label class="field-label">Load Saved / PDF Character (Optional)</label><select id="ap-saved" class="select" style="width:100%">${savedOpts}</select></div>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn" id="modal-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Add Seat</button>
        </div>
      </form>`,
      (root) => {
        root.querySelector("#modal-cancel").addEventListener("click", () => this.closeModal());
        root.querySelector("#dm-add-player-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          const name = root.querySelector("#ap-name").value.trim();
          const charName = root.querySelector("#ap-char").value.trim();
          const savedId = root.querySelector("#ap-saved").value || null;
          await this.sendAction("dm_add_player", { name, character_name: charName || name, saved_character_id: savedId });
          this.closeModal();
        });
      }
    );
  }

  openWifiHelpModal() {
    const urls = this.lobbyInfo?.all_join_urls?.length
      ? this.lobbyInfo.all_join_urls
      : [this.lobbyInfo?.join_url || window.location.origin];
    const port = this.lobbyInfo?.port || 8000;

    const urlRows = urls
      .map(
        (u, idx) => `
          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; padding:6px 10px; border-radius:8px; background:var(--bg-input); border:1px solid var(--border);">
            <span class="mono" style="font-size:12.5px; word-break:break-all;">${esc(u)}${idx === 0 ? " (Primary)" : " (Alternate)"}</span>
            <button type="button" class="btn btn-xs" data-copy-url="${esc(u)}">Copy</button>
          </div>
        `
      )
      .join("");

    this.openModal(
      "Can't Connect from Another Device?",
      `<div class="form-stack" style="gap:10px; font-size:12.5px; color:var(--text-secondary);">
        <div>
          <div class="field-label" style="margin-bottom:6px;">Detected Local Addresses (Try Primary First)</div>
          <div style="display:flex; flex-direction:column; gap:6px;">${urlRows}</div>
        </div>
        <ol style="margin:4px 0 0 18px; padding:0; display:flex; flex-direction:column; gap:7px; color:var(--text-primary);">
          <li><strong>Windows Firewall (#1 cause):</strong> Right-click <span class="mono">Fix_Windows_Firewall.bat</span> in the DnD-Tool folder &rarr; <em>Run as administrator</em> (or add TCP port <span class="mono">${esc(String(port))}</span> manually in <em>Windows Defender Firewall with Advanced Security</em>). Also set your Wi-Fi <strong>Network profile type</strong> to <strong>Private</strong>.</li>
          <li><strong>Avast / Antivirus Firewalls:</strong> If you use <strong>Avast</strong> (or Norton/McAfee/Bitdefender), it overrides Windows Firewall — open Avast &rarr; <em>Protection &rarr; Firewall</em>, mark your Wi-Fi as <strong>Trusted</strong>, allow <span class="mono">.venv\Scripts\python.exe</span>, or add an inbound TCP port <span class="mono">${esc(String(port))}</span> Packet Rule.</li>
          <li><strong>Use <span class="mono">http://</span>, not <span class="mono">https://</span>:</strong> Phones and browsers often auto-add <span class="mono">https://</span>, which fails on a local LAN IP. Type the full <span class="mono">http://...:${esc(String(port))}</span> address.</li>
          <li><strong>VPN or Virtual Adapter:</strong> Pause VPNs (NordVPN, Tailscale, work/school VPN) or try the alternate addresses above. On Windows, run <span class="mono">ipconfig</span> and check <em>Wireless LAN adapter Wi-Fi &rarr; IPv4 Address</em>.</li>
          <li><strong>Guest / School / Hotel Wi-Fi:</strong> Many routers enable <em>AP Isolation</em> (blocking device-to-device traffic). Connect both devices to a <strong>phone or laptop Mobile Hotspot</strong> instead (uses almost zero data).</li>
          <li><strong>iPhone / iPad &amp; macOS:</strong> On iOS enable <em>Settings &rarr; Privacy &amp; Security &rarr; Local Network</em> for Safari/Chrome. On Mac allow Python under <em>System Settings &rarr; Network &rarr; Firewall</em>.</li>
        </ol>
        <div style="font-size:12px; color:var(--text-muted);">
          Full guide included in the download folder: <span class="mono">WIFI_TROUBLESHOOTING.md</span>
        </div>
        <div style="display:flex; justify-content:flex-end;">
          <button type="button" class="btn btn-primary btn-sm" id="modal-wifi-close">Got It</button>
        </div>
      </div>`,
      (root) => {
        root.querySelector("#modal-wifi-close")?.addEventListener("click", () => this.closeModal());
        root.querySelectorAll("[data-copy-url]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const url = btn.getAttribute("data-copy-url");
            const ok = await copyText(url);
            this.showToast(ok ? `Copied ${url}` : "Copy failed — select and copy manually.", ok ? "success" : "error");
          });
        });
      }
    );
  }

  _supportsTopLayerExit() {
    return (
      typeof CSS !== "undefined" &&
      typeof CSS.supports === "function" &&
      CSS.supports("transition-behavior", "allow-discrete") &&
      CSS.supports("transition-property", "overlay") &&
      CSS.supports("selector(:modal)")
    );
  }

  _initModalDialog() {
    const root = document.getElementById("modal-root");
    if (!root || !(root instanceof HTMLDialogElement)) return;

    this._modalCleanupTimer = null;
    this._modalCloseFallbackTimer = null;

    // Fallback for browsers without native closedby="any" (Safari / older engines):
    // Track pointerdown + pointerup outside dialog rect so text-selection drags never dismiss.
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      let pointerDownOutside = false;
      const isOutside = (e) => {
        const rect = root.getBoundingClientRect();
        return (
          e.clientX < rect.left ||
          e.clientX > rect.right ||
          e.clientY < rect.top ||
          e.clientY > rect.bottom
        );
      };
      root.addEventListener("pointerdown", (e) => {
        pointerDownOutside = e.target === root && isOutside(e);
      });
      root.addEventListener("pointerup", (e) => {
        const shouldClose = pointerDownOutside && e.target === root && isOutside(e);
        pointerDownOutside = false;
        if (shouldClose && root.open) {
          this.closeModal();
        }
      });
    }

    // Intercept Escape ('cancel') to animate exit smoothly in engines lacking overlay transitions
    root.addEventListener("cancel", (e) => {
      if (!this._supportsTopLayerExit() && root.open && !root.hasAttribute("data-closing")) {
        e.preventDefault();
        this.closeModal();
      }
    });

    // Defer DOM cleanup until exit transition completes so closing fade never flashes empty
    root.addEventListener("close", () => {
      delete root.dataset.closing;
      root.classList.remove("modal-wide");
      root.returnValue = "";
      clearTimeout(this._modalCloseFallbackTimer);
      clearTimeout(this._modalCleanupTimer);
      this._modalCleanupTimer = setTimeout(() => {
        if (!root.open) root.innerHTML = "";
      }, 240);
    });
  }

  openModal(title, bodyHtml, onMount, opts = {}) {
    const root = document.getElementById("modal-root");
    if (!root) return;
    clearTimeout(this._modalCleanupTimer);
    clearTimeout(this._modalCloseFallbackTimer);
    delete root.dataset.closing;
    root.classList.toggle("modal-wide", Boolean(opts?.wide));

    root.innerHTML = `
      <div class="modal-header">
        <h1 id="modal-title">${esc(title)}</h1>
        <button type="button" class="btn btn-ghost btn-xs modal-close-btn" id="modal-x" aria-label="Close dialog">✕</button>
      </div>
      <div class="modal-body">${bodyHtml}</div>
    `;
    root.querySelector("#modal-x")?.addEventListener("click", () => this.closeModal());

    if (typeof root.showModal === "function") {
      if (!root.open) root.showModal();
    } else {
      root.classList.remove("hidden");
    }
    if (onMount) onMount(root);
    applyStickySelects(root);
  }

  closeModal() {
    const root = document.getElementById("modal-root");
    if (!root) return;
    if (typeof root.close !== "function") {
      root.classList.add("hidden");
      root.innerHTML = "";
      return;
    }
    if (!root.open) return;

    if (this._supportsTopLayerExit()) {
      root.close();
      return;
    }

    // Fallback exit animation for engines without discrete top-layer overlay transitions
    if (root.hasAttribute("data-closing")) return;
    root.dataset.closing = "";
    const finishClose = () => {
      clearTimeout(this._modalCloseFallbackTimer);
      delete root.dataset.closing;
      if (root.open) root.close();
    };
    root.addEventListener("transitionend", finishClose, { once: true });
    this._modalCloseFallbackTimer = setTimeout(finishClose, 260);
  }

  showToast(message, level = "info", actionBtn = null) {
    const stack = document.getElementById("toast-stack");
    if (!stack) return;
    const el = document.createElement("div");
    el.className = `toast level-${level}`;
    el.innerHTML = `<div>${esc(message)}</div>`;

    if (actionBtn) {
      const btnRow = document.createElement("div");
      btnRow.style.display = "flex";
      btnRow.style.gap = "8px";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-primary btn-xs";
      btn.textContent = actionBtn.label;
      btn.addEventListener("click", () => { actionBtn.onClick(); el.remove(); });
      const dismiss = document.createElement("button");
      dismiss.type = "button";
      dismiss.className = "btn btn-ghost btn-xs";
      dismiss.textContent = "Dismiss";
      dismiss.addEventListener("click", () => el.remove());
      btnRow.appendChild(btn);
      btnRow.appendChild(dismiss);
      el.appendChild(btnRow);
    }

    stack.appendChild(el);
    setTimeout(() => el.remove(), actionBtn ? 9000 : 4200);
  }
}

window.addEventListener("DOMContentLoaded", () => {
  window.__dndApp = new TabletopApp();
});
