/** Interactive Battle Map Canvas:
 *  - LMB: Drag tokens/chests, click own character -> open stats, drag corner handle -> resize, drag empty -> pan/draw room/paint fog
 *  - RMB: Context-aware floating menu on Tokens, Chests, Pre-Assigned Room Zones, or Empty Map (plus RMB-drag pan!)
 *  - Drag & Drop: Drop Enemy templates directly from the Enemies panel onto the map at exact coordinates
 *  - Room Exploration Mode: Only shows opened rooms to players; DM opens any room with 1 click!
 */

import { DECORATION_CATALOG, STATUS_EFFECT_STYLES, drawDecoration, drawSculptedToken } from "./decorations.js";
import { CONDITIONS, SIZE_SCALE_MAP, TOKEN_SIZES, esc, initials, renderShortName } from "./utils.js";

const CONTROLS_STORAGE_KEY = "dnd_tabletop_controls_v1";
const POPOUT_MAX_WIDTH = 1920;
const POPOUT_MAX_HEIGHT = 1080;
const POPOUT_MAX_FPS = 30;
const POPOUT_FRAME_MS = 1000 / POPOUT_MAX_FPS;
const DEFAULT_CONTROLS = {
  panMode: "lmb", // "lmb" | "ctrl_drag" | "space_drag" | "rmb_mid"
  zoomMode: "scroll", // "scroll" | "ctrl_scroll"
  fogScrollBrushSize: true,
  zoomSpeed: "normal", // "slow" | "normal" | "fast"
  zoomSensitivity: 1.0, // 0.25 .. 2.5 multiplier
  invertZoom: false,
};

export class BattleMapController {
  constructor(ctx) {
    this.ctx = ctx;
    this.canvas = document.getElementById("map-canvas");
    this.g = this.canvas.getContext("2d");
    this.viewport = document.getElementById("map-viewport");
    this.fogSubbar = document.getElementById("fog-subbar");
    this.navBreadcrumb = document.getElementById("map-nav-breadcrumb");
    this.quickbar = document.getElementById("token-quickbar");
    this.hiddenOverlay = document.getElementById("map-hidden-overlay");
    this.ctxMenu = document.getElementById("ctx-menu");

    this.zoom = 0.8;
    this.panX = 80;
    this.panY = 20;
    this.hasAutoFitMapId = null;

    // User control preferences (persisted per browser)
    this.controls = this._loadControls();
    this._keys = { ctrl: false, space: false, alt: false, shift: false };
    this._lastPointerClient = null;
    this._brushHudMsg = null; // { text, untilTs }

    // Multi-map / Room navigation & smooth zoom transitions
    this.localViewMapId = null; // null = follow server active_map_id
    this.dmSyncParty = true; // DM: true = switch everyone when entering portals; false = DM Peek
    this._lastServerMapId = null;
    this._camAnim = null;
    this._transitionFade = 0;
    this._wheelZoomOutTicks = 0;

    // DM Master Control / Screen Mirror viewport sync
    this._mirrorTarget = null; // { map_id, cx, cy, zoom }
    this._lastBroadcastVp = null;
    this._lastBroadcastVpTs = 0;

    this.imgCache = new Map();
    this.fogCanvas = document.createElement("canvas");
    this.fogCtx = this.fogCanvas.getContext("2d");
    this.fogBaseCanvas = document.createElement("canvas");
    this.fogBaseCtx = this.fogBaseCanvas.getContext("2d");
    this.zoneMaskCanvas = document.createElement("canvas");
    this.zoneMaskCtx = this.zoneMaskCanvas.getContext("2d");
    this.noGoCanvas = document.createElement("canvas");
    this.noGoCtx = this.noGoCanvas.getContext("2d");
    this._noGoHatchTile = this._buildNoGoHatchPattern();
    this._lastNoGoSig = "";
    this._noGoBumpFlashTs = 0;
    this._fogNoiseTile = null; // Built lazily only when Fog texture is drawn (skipped in Low Detail Mode)
    this._fogPatternCache = { key: "", canvas: null };

    // On-demand render scheduler & Low Detail Mode state (0% idle CPU/GPU!)
    this.isPopout = Boolean(ctx?.isPopout);
    this.lowDetail = Boolean(ctx?.getLowDetail?.());
    this._viewWidth = 900;
    this._viewHeight = 600;
    this._rafId = null;
    this._idleAnimTimer = null;
    this._lastDrawTs = 0;
    this._frameCapTimer = null;

    // Live Pointer Mode state (ephemeral real-time cursor beacons)
    this.remotePointers = new Map(); // id -> { id, map_id, x, y, drawX, drawY, label, color, active, pulses, seq, isLocal }
    this._lastPointerSendTs = 0;
    this._lastPointerSent = null;
    this._pointerTouchActive = false;
    this._pointerSeq = 0;
    this._pointerTrailingTimer = null;
    this._pendingPointerWorld = null;
    this._lastPointerDrawTs = 0;
    this._builderCropMode = null; // { onCapture, drag: { startX, startY, curX, curY } | null }

    // Interaction state
    this.selectedTokenId = null;
    this.selectedTokenIds = new Set();
    this.selectedDecorationId = null;
    this.selectedChestId = null;
    this.selectedMarkerId = null;
    this.selectedPortalId = null;
    this.selectedNoGoId = null;
    this.selectedAoEId = null;
    this._hoveredAoEId = null;
    this.lockProps = (() => {
      try {
        return localStorage.getItem("dnd_lock_props_v22") === "1";
      } catch {
        return false;
      }
    })();
    this.rulerMode = false;
    this._rulerDrag = null;
    this.aoeTool = "off"; // "off" | "circle" | "cone" | "cube" | "line"
    this.aoePresetFt = 20;
    this.aoeColor = "#f97316";
    this._aoeDrag = null;
    this.gridAlignMode = false;
    this._gridAlignDrag = null;
    this._marqueeBox = null;
    this.selectBoxMode = false;
    this.draggingToken = null;
    this.draggingChest = null;
    this.draggingMarker = null;
    this.draggingAnnotation = null;
    this.draggingDecoration = null;
    this.draggingPortal = null;
    this.resizingToken = null;
    this.resizingBox = null; // { kind: "portal"|"nogo", id, corner: "nw"|"ne"|"sw"|"se", x, y, w, h }
    this.panning = null;
    this.rmbDown = null; // { clientX, clientY, worldX, worldY, moved }
    this.fogPainting = false;
    this.fogTool = "off"; // "off" | "reveal" | "hide" | "reveal_box" | "hide_box" | "reveal_poly" | "hide_poly" | "reveal_circle" | "hide_circle"
    this.fogBrushRadius = 85;
    this.fogBrushFeather = 35; // 0 = hard border, 100 = soft cloud fade
    this.dmFogOpacity = 0.56;
    this.localFogTextureOverride = null;
    this.lastFogStamp = null;
    this.pendingFogStroke = null; // Deferred local brushstroke synced on pointerup!
    this.drawingFogBox = null; // { mode, startX, startY, curX, curY }
    this.drawingFogCircle = null; // { mode, cx, cy, r }
    this.fogPolyPoints = []; // [[x, y], ...]
    // No-Go Zone editing state
    this.noGoTool = "off"; // "off" | "box" | "brush" | "erase"
    this.noGoBrushRadius = 42;
    this.noGoPainting = false;
    this.pendingNoGoStroke = null;
    this.lastNoGoStamp = null;
    this.drawingNoGoBox = null; // { startX, startY, curX, curY }

    this._lastFogBaseSig = "";
    this._lastFogCanvasSig = "";
    this._lastFogBarSig = "";
    this._lastNavSig = "";
    this._lastQuickbarSig = "";
    this.annotationTool = "off"; // "off" | "text" | "freehand" | "arrow" | "box"
    this.annotationAboveFog = false;
    this.annotationColor = "#f8fafc";
    this.drawingAnnotation = null;
    this.zoneDrawMode = false;
    this.drawingZone = null; // { startX, startY, curX, curY }
    this.portalDrawMode = "off"; // "off" | "room_box" | "crop_room" | "door" | "hidden_door"
    this.drawingPortalBox = null; // { mode, startX, startY, curX, curY }
    this.hoverWorld = null;
    this.pings = [];

    // Multi-touch gesture state (pinch-to-zoom, two-finger pan, long-press context menu, double-tap)
    this._touchPointers = new Map();
    this._pinchState = null;
    this._longPress = null;
    this._lastTouchTap = null;
    this._suppressNextTouchEnd = false;
    this._isTouchMode =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(pointer: coarse)").matches;
    this._lastPointerType = this._isTouchMode ? "touch" : "mouse";

    this._bindEvents();
    this.updateControlHintPill();
    this._startLoop();
  }

  _loadControls() {
    try {
      const raw = localStorage.getItem(CONTROLS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return { ...DEFAULT_CONTROLS, ...(parsed && typeof parsed === "object" ? parsed : {}) };
      }
    } catch {
      // ignore
    }
    return { ...DEFAULT_CONTROLS };
  }

  saveControls(updates) {
    this.controls = { ...this.controls, ...updates };
    try {
      localStorage.setItem(CONTROLS_STORAGE_KEY, JSON.stringify(this.controls));
    } catch {
      // ignore
    }
    this.updateControlHintPill();
    this._updateCursor();
  }

  updateControlHintPill() {
    const pill = document.getElementById("map-hint-pill");
    if (!pill) return;
    if (this.isMasterControlLockedForViewer()) {
      pill.textContent = "DM Master Control Active · Viewing Mirrored DM Screen (Controls Locked)";
      return;
    }
    if (this.isPointerModeForViewer()) {
      pill.textContent = this._isTouchMode
        ? "Pointer Mode · Drag 1 Finger or Tap to Point · Pinch with 2 Fingers to Zoom"
        : "Pointer Mode · Move Cursor or Click to Point · Right-Drag to Pan · Scroll to Zoom";
      return;
    }
    if (this._isTouchMode) {
      pill.textContent = "Drag: Move / Pan · Pinch: Zoom · Hold: Menu · Double-Tap: Ping / Enter";
      return;
    }
    const panText =
      this.controls.panMode === "ctrl_drag"
        ? "Ctrl+Drag: Pan"
        : this.controls.panMode === "space_drag"
        ? "Space+Drag: Pan"
        : this.controls.panMode === "rmb_mid"
        ? "RMB/Mid-Drag: Pan"
        : "Drag BG: Pan";
    const zoomText = this.controls.zoomMode === "ctrl_scroll" ? "Ctrl+Scroll: Zoom" : "Scroll: Zoom";
    pill.textContent = `LMB: Select/Move · ${panText} · ${zoomText} · RMB: Menu · Dbl-Click Box: Enter`;
  }

  _buildNoGoHatchPattern() {
    const tile = document.createElement("canvas");
    tile.width = 24;
    tile.height = 24;
    const g = tile.getContext("2d");
    g.fillStyle = "rgba(220, 38, 38, 0.22)";
    g.fillRect(0, 0, 24, 24);
    g.strokeStyle = "rgba(248, 113, 113, 0.65)";
    g.lineWidth = 2.4;
    g.beginPath();
    g.moveTo(-6, 24);
    g.lineTo(24, -6);
    g.moveTo(6, 30);
    g.lineTo(30, 6);
    g.stroke();
    return tile;
  }

  _buildProceduralFogTexture() {
    // Seamless 256x256 procedural multi-octave cloud + fine grain noise tile
    const size = 256;
    const tile = document.createElement("canvas");
    tile.width = size;
    tile.height = size;
    const ctx = tile.getContext("2d");

    // Seeded PRNG so fog texture looks consistent & atmospheric across all laptops
    let seed = 133742;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const makeOctaveGrid = (gridN) => {
      const vals = new Float32Array(gridN * gridN);
      for (let i = 0; i < vals.length; i++) vals[i] = rand();
      return (u, v) => {
        const x = ((u % 1) + 1) % 1 * gridN;
        const y = ((v % 1) + 1) % 1 * gridN;
        const x0 = Math.floor(x) % gridN;
        const y0 = Math.floor(y) % gridN;
        const x1 = (x0 + 1) % gridN;
        const y1 = (y0 + 1) % gridN;
        const fx = x - Math.floor(x);
        const fy = y - Math.floor(y);
        const sx = fx * fx * (3 - 2 * fx);
        const sy = fy * fy * (3 - 2 * fy);
        const n00 = vals[y0 * gridN + x0];
        const n10 = vals[y0 * gridN + x1];
        const n01 = vals[y1 * gridN + x0];
        const n11 = vals[y1 * gridN + x1];
        return (n00 * (1 - sx) + n10 * sx) * (1 - sy) + (n01 * (1 - sx) + n11 * sx) * sy;
      };
    };

    const o1 = makeOctaveGrid(6);
    const o2 = makeOctaveGrid(14);
    const o3 = makeOctaveGrid(32);

    const img = ctx.createImageData(size, size);
    const d = img.data;
    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const fbm = o1(u, v) * 0.54 + o2(u, v) * 0.30 + o3(u, v) * 0.16;
        const grain = (rand() - 0.5) * 0.14;
        const n = Math.max(0, Math.min(1, fbm + grain));
        // Dark slate grey palette centered around #343740 (52, 55, 64) with smoky variation
        const delta = Math.round((n - 0.5) * 44);
        const idx = (y * size + x) * 4;
        d[idx] = Math.max(24, Math.min(96, 52 + delta));
        d[idx + 1] = Math.max(26, Math.min(100, 55 + delta));
        d[idx + 2] = Math.max(32, Math.min(112, 64 + Math.round(delta * 1.08)));
        d[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return tile;
  }

  _getFogFillStyle(ctx, textureOpacity = 0.65) {
    if (this.lowDetail) return "#343740";
    const tex = Math.max(0, Math.min(1, Number(textureOpacity ?? 0.65)));
    if (tex <= 0.02) return "#343740";
    if (!this._fogNoiseTile) {
      this._fogNoiseTile = this._buildProceduralFogTexture();
    }
    const key = String(Math.round(tex * 50));
    if (this._fogPatternCache.key !== key || !this._fogPatternCache.canvas) {
      const c = document.createElement("canvas");
      c.width = this._fogNoiseTile.width;
      c.height = this._fogNoiseTile.height;
      const g = c.getContext("2d");
      g.fillStyle = "#343740";
      g.fillRect(0, 0, c.width, c.height);
      g.globalAlpha = tex;
      g.drawImage(this._fogNoiseTile, 0, 0);
      g.globalAlpha = 1;
      this._fogPatternCache = { key, canvas: c };
    }
    return ctx.createPattern(this._fogPatternCache.canvas, "repeat") || "#343740";
  }

  _bindEvents() {
    window.addEventListener("resize", () => this.resizeCanvas());
    window.addEventListener("blur", () => {
      this._cancelActiveCanvasInteractions();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this._cancelActiveCanvasInteractions();
        if (this._rafId) {
          cancelAnimationFrame(this._rafId);
          this._rafId = null;
        }
        if (this._idleAnimTimer) {
          clearTimeout(this._idleAnimTimer);
          this._idleAnimTimer = null;
        }
        if (this._frameCapTimer) {
          clearTimeout(this._frameCapTimer);
          this._frameCapTimer = null;
        }
      } else {
        this.resizeCanvas();
        this.requestRender();
      }
    });
    this.resizeCanvas();

    this.canvas.addEventListener("pointerdown", (e) => this._onPointerDown(e));
    window.addEventListener("pointermove", (e) => this._onPointerMove(e));
    window.addEventListener("pointerup", (e) => this._onPointerUp(e));
    window.addEventListener("pointercancel", (e) => this._onPointerCancel(e));
    this.canvas.addEventListener("pointerleave", () => {
      if (this.isPointerModeForViewer()) {
        this._emitPointer(null, { active: false, pulse: false, force: true });
      }
      if (this._hoveredTokenId) {
        this._hoveredTokenId = null;
        this.ctx.hideNameHoverBubble?.();
      }
      if (this.hoverWorld) {
        this.hoverWorld = null;
        this.requestRender();
      }
    });
    this.canvas.addEventListener("wheel", (e) => this._onWheel(e), { passive: false });
    this.canvas.addEventListener("dblclick", (e) => this._onDblClick(e));
    this.canvas.addEventListener("contextmenu", (e) => e.preventDefault());

    // Close RMB context menu on any outside click or Escape
    window.addEventListener("pointerdown", (e) => {
      if (this.ctxMenu && !this.ctxMenu.classList.contains("hidden") && !this.ctxMenu.contains(e.target)) {
        this.hideContextMenu();
      }
    });
    window.addEventListener("keydown", (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      const tag = document.activeElement?.tagName;
      const isTyping = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if (e.key === "Control" || e.key === "Meta") {
        this._keys.ctrl = true;
        this._updateCursor();
      }
      if (e.key === "Alt") {
        this._keys.alt = true;
        this._updateCursor();
      }
      if (e.key === "Shift") {
        this._keys.shift = true;
      }
      if (e.code === "Space" && !isTyping) {
        if (this.controls.panMode === "space_drag") e.preventDefault();
        this._keys.space = true;
        this._updateCursor();
      }
      if (isTyping) return;
      const map = this.getActiveMap();
      if (e.altKey && /^Digit[1-5]$/.test(e.code) && this.isDM() && map) {
        const idx = Number(e.code.replace("Digit", "")) - 1;
        const bm = (map.camera_bookmarks || [])[idx];
        if (bm) {
          e.preventDefault();
          this.animateCameraTo(bm.x, bm.y, bm.zoom);
          this.ctx.showToast(`Jumped to bookmark: ${bm.name}`, "info");
        }
        return;
      }
      if (e.key === "Escape") {
        this.hideContextMenu();
        if (this.zoneDrawMode) this.setZoneDrawMode(false);
        if (this.portalDrawMode !== "off") this.setPortalDrawMode("off");
        if (this.noGoTool !== "off") this.setNoGoTool("off");
        if (this.rulerMode) this.toggleRulerMode(false);
        if (this.aoeTool !== "off") this.setAoeTool("off");
        if (this.gridAlignMode) this.setGridAlignMode(false);
        if (this._builderCropMode) this.cancelBuilderMapCrop(true);
        if (this.selectBoxMode) this.toggleSelectBoxMode(false);
        if (this.fogPolyPoints.length) {
          this.fogPolyPoints = [];
          this._lastFogBarSig = "";
          this.renderFogSubbar();
        }
        if (this.annotationTool !== "off") this.setAnnotationTool("off");
        this.selectedPortalId = null;
        this.selectedNoGoId = null;
        this.selectedAoEId = null;
        this.selectedChestId = null;
        this.selectedMarkerId = null;
        this.selectedTokenIds.clear();
        this.selectedTokenId = null;
        this.selectedDecorationId = null;
        this.renderQuickbar();
        this._updateCursor();
        this.requestRender();
      } else if (e.key === "Enter" && this.fogPolyPoints.length >= 3) {
        this.commitFogPolygon();
      } else if (e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (this.activateSelectedEntity()) {
          e.preventDefault();
        }
      } else if ((e.key === "Backspace" || e.key === "Delete") && !e.ctrlKey && !e.metaKey) {
        if (this.deleteSelectedObject()) {
          e.preventDefault();
        }
      } else if ((e.key === "r" || e.key === "R") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (this.isDM() && this.selectedDecorationId && map) {
          const dec = this.getMapDecorations().find((d) => d.id === this.selectedDecorationId);
          if (dec) {
            this.ctx.sendAction("update_map_decoration", {
              map_id: map.id,
              decoration_id: dec.id,
              rotation: ((Number(dec.rotation || 0) + 45) % 360),
            });
          }
        } else {
          this.toggleRulerMode();
        }
      } else if ((e.key === "f" || e.key === "F") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        this.fitToScreen();
      } else if ((e.key === "p" || e.key === "P") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        this.focusParty();
      } else if ((e.key === "l" || e.key === "L") && !e.ctrlKey && !e.metaKey && !e.altKey && this.isDM()) {
        this.toggleLockProps();
      } else if ((e.key === "g" || e.key === "G") && !e.ctrlKey && !e.metaKey && !e.altKey && this.isDM() && map) {
        this.ctx.sendAction("update_map", { map_id: map.id, grid_enabled: !map.grid_enabled });
        this.ctx.showToast(`Grid ${!map.grid_enabled ? "shown" : "hidden"}.`, "info");
      } else if ((e.key === "+" || e.key === "=") && !e.ctrlKey && !e.metaKey) {
        this.zoomBy(1.18);
      } else if ((e.key === "-" || e.key === "_") && !e.ctrlKey && !e.metaKey) {
        this.zoomBy(1 / 1.18);
      }
    });
    window.addEventListener("keyup", (e) => {
      if (e.key === "Control" || e.key === "Meta") this._keys.ctrl = false;
      if (e.key === "Alt") this._keys.alt = false;
      if (e.key === "Shift") this._keys.shift = false;
      if (e.code === "Space") this._keys.space = false;
      this._updateCursor();
    });
    window.addEventListener("blur", () => {
      this._keys = { ctrl: false, space: false, alt: false, shift: false };
      this._updateCursor();
    });

    // HTML5 Drag & Drop onto the Battle Map (Enemies, Chests, Decorations -> Place at drop point!)
    this.viewport.addEventListener("dragover", (e) => {
      if (!this.isDM()) return;
      e.preventDefault();
      this.viewport.classList.add("drop-active");
    });
    this.viewport.addEventListener("dragleave", () => {
      this.viewport.classList.remove("drop-active");
    });
    this.viewport.addEventListener("drop", async (e) => {
      this.viewport.classList.remove("drop-active");
      if (!this.isDM()) return;
      e.preventDefault();
      const raw = e.dataTransfer?.getData("application/x-dnd-drag");
      if (!raw) return;
      try {
        const dragData = JSON.parse(raw);
        const world = this.screenToWorld(e.clientX, e.clientY);
        const map = this.getActiveMap();
        if (!map) return;
        const x = Math.max(24, Math.min(map.width - 24, Math.round(world.x)));
        const y = Math.max(24, Math.min(map.height - 24, Math.round(world.y)));

        if (dragData.kind === "enemy_template") {
          await this.ctx.sendAction("spawn_enemy_template", {
            template_id: dragData.template_id,
            map_id: map.id,
            x,
            y,
          });
          this.ctx.showToast(`Spawned ${dragData.name} on the map!`, "success");
        } else if (dragData.kind === "new_chest") {
          await this.ctx.sendAction("add_chest", {
            map_id: map.id,
            name: dragData.name || "Treasure Chest",
            x,
            y,
            locked: false,
            items: [],
          });
          this.ctx.showToast("Placed chest on the map!", "success");
        } else if (dragData.kind === "decoration") {
          await this.ctx.sendAction("add_map_decoration", {
            map_id: map.id,
            kind: dragData.dec_kind || "torch",
            label: dragData.name || "",
            x,
            y,
            scale: 1.0,
            rotation: 0,
            hidden: dragData.dec_kind === "trap",
          });
          this.ctx.showToast(`Placed ${dragData.name || dragData.dec_kind} on ${map.name}!`, "success");
        }
      } catch {
        // ignore invalid drag data
      }
    });

    document.getElementById("btn-map-zoom-in")?.addEventListener("click", () => {
      if (this.isMasterControlLockedForViewer()) return;
      this.zoom = Math.min(3.5, this.zoom * 1.18);
      this._maybeBroadcastDMViewport(true);
      this.requestRender();
    });
    document.getElementById("btn-map-zoom-out")?.addEventListener("click", () => {
      if (this.isMasterControlLockedForViewer()) return;
      const next = Math.max(0.2, this.zoom * 0.84);
      if (this.zoom <= 0.28 && this.getParentBigMap()) {
        this.zoomOutToParentMap();
        return;
      }
      this.zoom = next;
      this._maybeBroadcastDMViewport(true);
      this.requestRender();
    });
    document.getElementById("btn-map-fit")?.addEventListener("click", () => {
      if (this.isMasterControlLockedForViewer()) return;
      this.fitToScreen();
      this._maybeBroadcastDMViewport(true);
      this.requestRender();
    });
  }

  resizeCanvas() {
    if (!this.viewport) return;
    const rect = this.viewport.getBoundingClientRect();
    this._viewWidth = rect.width;
    this._viewHeight = rect.height;
    const rawDpr = window.devicePixelRatio || 1;
    if (this.isPopout) {
      const baseDpr = this.lowDetail ? 1 : Math.min(rawDpr, 2);
      const capScale = Math.min(
        POPOUT_MAX_WIDTH / Math.max(1, rect.width),
        POPOUT_MAX_HEIGHT / Math.max(1, rect.height)
      );
      const renderScale = Math.min(baseDpr, capScale);
      this.canvas.width = Math.max(1, Math.min(POPOUT_MAX_WIDTH, Math.round(rect.width * renderScale)));
      this.canvas.height = Math.max(1, Math.min(POPOUT_MAX_HEIGHT, Math.round(rect.height * renderScale)));
      const scaleX = this.canvas.width / Math.max(1, rect.width);
      const scaleY = this.canvas.height / Math.max(1, rect.height);
      this.g.setTransform(scaleX, 0, 0, scaleY, 0, 0);
    } else {
      const dpr = this.lowDetail ? 1 : Math.min(rawDpr, 2);
      this.canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      this.canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    this.requestRender();
  }

  setLowDetail(enabled) {
    const next = Boolean(enabled);
    if (this.lowDetail === next) return;
    this.lowDetail = next;
    this._lastFogBaseSig = "";
    this._lastFogCanvasSig = "";
    this._fogPatternCache = null;
    this.resizeCanvas();
    this.requestRender();
  }

  addPing(ping) {
    this.pings.push({ ...ping, startTs: performance.now() });
    const map = this.getActiveMap();
    if (
      ping.recenter &&
      (!this.isDM() || this.isPopout) &&
      !this.isMasterControlLockedForViewer() &&
      map &&
      (!ping.map_id || ping.map_id === map.id)
    ) {
      this.focusOnWorldPoint(Number(ping.x || 0), Number(ping.y || 0), Math.max(this.zoom, 0.9));
    }
    this.requestRender();
  }

  animateCameraTo(cx, cy, targetZoom = null) {
    const z = Math.max(0.15, Math.min(3.5, targetZoom ?? this.zoom));
    const vw = this._viewWidth || 900;
    const vh = this._viewHeight || 600;
    this._camAnim = {
      startTs: performance.now(),
      duration: this.lowDetail ? 120 : 360,
      fromPanX: this.panX,
      fromPanY: this.panY,
      fromZoom: this.zoom,
      toPanX: vw / 2 - cx * z,
      toPanY: vh / 2 - cy * z,
      toZoom: z,
    };
    this.requestRender();
  }

  zoomBy(factor) {
    if (this.isMasterControlLockedForViewer()) return;
    const vw = this._viewWidth || 900;
    const vh = this._viewHeight || 600;
    const wx = (vw / 2 - this.panX) / this.zoom;
    const wy = (vh / 2 - this.panY) / this.zoom;
    const nextZoom = Math.max(0.15, Math.min(3.5, this.zoom * (Number(factor) || 1)));
    this.zoom = nextZoom;
    this.panX = vw / 2 - wx * nextZoom;
    this.panY = vh / 2 - wy * nextZoom;
    this._maybeBroadcastDMViewport(true);
    this.requestRender();
  }

  focusOnWorldPoint(wx, wy, targetZoom = null) {
    this.animateCameraTo(wx, wy, targetZoom ?? Math.max(this.zoom, 0.95));
  }

  focusParty() {
    const map = this.getActiveMap();
    if (!map) return;
    const partyToks = this.getMapTokens().filter((t) => t.faction === "player" || t.owner_player_id);
    if (!partyToks.length) {
      this.fitToScreen();
      return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const t of partyToks) {
      minX = Math.min(minX, t.x - 64);
      minY = Math.min(minY, t.y - 64);
      maxX = Math.max(maxX, t.x + 64);
      maxY = Math.max(maxY, t.y + 64);
    }
    const bw = Math.max(220, maxX - minX);
    const bh = Math.max(220, maxY - minY);
    const vw = this._viewWidth || 900;
    const vh = this._viewHeight || 600;
    const z = Math.max(0.25, Math.min(1.6, Math.min((vw - 140) / bw, (vh - 140) / bh)));
    this.animateCameraTo((minX + maxX) / 2, (minY + maxY) / 2, z);
  }

  toggleLockProps(forceState = null) {
    this.lockProps = forceState === null ? !this.lockProps : Boolean(forceState);
    try {
      localStorage.setItem("dnd_lock_props_v22", this.lockProps ? "1" : "0");
    } catch {
      // ignore
    }
    this.ctx.onToolModeChanged?.();
    this.ctx.showToast(this.lockProps ? "Props & layers locked (click-through to tokens)." : "Props & layers unlocked.", "info");
    this.requestRender();
  }

  toggleRulerMode(forceState = null) {
    this.rulerMode = forceState === null ? !this.rulerMode : Boolean(forceState);
    if (this.rulerMode) {
      this.aoeTool = "off";
      this.gridAlignMode = false;
      this.selectBoxMode = false;
      this.fogTool = "off";
      this.noGoTool = "off";
      this.portalDrawMode = "off";
      this.zoneDrawMode = false;
      this.annotationTool = "off";
    }
    this._rulerDrag = null;
    this.ctx.onToolModeChanged?.();
    this._updateCursor();
    this.requestRender();
  }

  setAoeTool(shape) {
    this.aoeTool = shape || "off";
    if (this.aoeTool !== "off") {
      this.rulerMode = false;
      this.gridAlignMode = false;
      this.selectBoxMode = false;
      this.fogTool = "off";
      this.noGoTool = "off";
      this.portalDrawMode = "off";
      this.zoneDrawMode = false;
      this.annotationTool = "off";
    }
    this._aoeDrag = null;
    this.ctx.onToolModeChanged?.();
    this._updateCursor();
    this.requestRender();
  }

  setGridAlignMode(enabled) {
    this.gridAlignMode = Boolean(enabled);
    if (this.gridAlignMode) {
      this.rulerMode = false;
      this.aoeTool = "off";
      this.selectBoxMode = false;
      this.fogTool = "off";
      this.noGoTool = "off";
      this.portalDrawMode = "off";
      this.zoneDrawMode = false;
      this.annotationTool = "off";
      this.ctx.showToast("Drag a box across 1 square on the map's pre-drawn grid to align!", "info");
    }
    this._gridAlignDrag = null;
    this.ctx.onToolModeChanged?.();
    this._updateCursor();
    this.requestRender();
  }

  toggleSelectBoxMode(forceState = null) {
    this.selectBoxMode = forceState === null ? !this.selectBoxMode : Boolean(forceState);
    if (this.selectBoxMode) {
      this.rulerMode = false;
      this.aoeTool = "off";
      this.gridAlignMode = false;
    }
    this._marqueeBox = null;
    this.ctx.onToolModeChanged?.();
    this._updateCursor();
    this.requestRender();
  }

  activateSelectedEntity() {
    const map = this.getActiveMap();
    if (!map) return false;
    if (this.selectedPortalId) {
      const prt = this.getMapPortals().find((p) => p.id === this.selectedPortalId);
      if (prt) {
        this.activatePortal(prt, map);
        return true;
      }
    }
    if (this.selectedMarkerId) {
      const mk = this.getMapMarkers().find((m) => m.id === this.selectedMarkerId);
      if (mk && mk.linked_room_id && mk.linked_room_type !== "none") {
        this.triggerMarkerLinkedRoom(mk);
        return true;
      }
    }
    return false;
  }

  deleteSelectedObject() {
    const map = this.getActiveMap();
    const dm = this.isDM();
    const canManage = this.canManageActiveMap(map);
    if (!map) return false;
    if (this.selectedTokenIds.size > 1 && canManage) {
      const ids = Array.from(this.selectedTokenIds);
      this.ctx.sendAction("batch_delete_tokens", { token_ids: ids });
      this.selectedTokenIds.clear();
      this.selectedTokenId = null;
      this.renderQuickbar();
      return true;
    }
    if (this.selectedAoEId) {
      this.ctx.sendAction("delete_aoe_template", { template_id: this.selectedAoEId });
      this.selectedAoEId = null;
      this.requestRender();
      return true;
    }
    if (!canManage) {
      const isEB = Boolean(this.ctx.getState()?.viewer?.permissions?.is_encounter_builder);
      if (isEB && map.map_kind === "builder_encounter" && this.selectedTokenId) {
        const tok = this.getMapTokens().find((t) => t.id === this.selectedTokenId);
        if (tok && tok.faction === "enemy") {
          this.ctx.sendAction("builder_live_remove_token", { token_id: tok.id });
          this.selectedTokenId = null;
          this.selectedTokenIds.clear();
          this.renderQuickbar();
          return true;
        }
      }
      return false;
    }
    if (this.selectedTokenId) {
      const tok = this.getMapTokens().find((t) => t.id === this.selectedTokenId);
      if (tok && (tok.faction !== "player" || map.map_kind === "builder_encounter")) {
        this.ctx.sendAction("delete_token", { token_id: tok.id });
        this.selectedTokenId = null;
        this.selectedTokenIds.clear();
        this.renderQuickbar();
        return true;
      }
    }
    if (this.selectedDecorationId) {
      this.ctx.sendAction("delete_map_decoration", { map_id: map.id, decoration_id: this.selectedDecorationId });
      this.selectedDecorationId = null;
      this.renderQuickbar();
      return true;
    }
    if (this.selectedChestId) {
      this.ctx.sendAction("delete_chest", { chest_id: this.selectedChestId });
      this.selectedChestId = null;
      this.renderQuickbar();
      return true;
    }
    if (this.selectedMarkerId) {
      this.ctx.sendAction("delete_map_marker", { map_id: map.id, marker_id: this.selectedMarkerId });
      this.selectedMarkerId = null;
      this.renderQuickbar();
      return true;
    }
    if (dm && this.selectedPortalId) {
      this.ctx.sendAction("delete_map_portal", { map_id: map.id, portal_id: this.selectedPortalId });
      this.selectedPortalId = null;
      this.renderQuickbar();
      return true;
    }
    return false;
  }

  _distPointToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-6) return Math.hypot(px - x1, py - y1);
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  _canRemoveAoE(aoe, state = null) {
    if (!aoe) return false;
    const st = state || this.ctx.getState();
    const viewer = st?.viewer || {};
    if (this.isDM()) return true;
    if (viewer.permissions?.is_encounter_builder) return true;
    return Boolean(aoe.created_by_player_id && aoe.created_by_player_id === viewer.player_id);
  }

  hitTestAoEEdge(wx, wy, map) {
    if (!map) return null;
    const state = this.ctx.getState();
    const list = (state?.aoe_templates || []).filter((a) => a.map_id === map.id);
    if (!list.length) return null;
    const gs = Number(map.grid_size || 64);
    const tol = Math.max(12, 14 / Math.max(0.4, this.zoom)) + this._touchHitPad();
    for (let i = list.length - 1; i >= 0; i--) {
      const a = list[i];
      const rPx = Math.max(12, (Number(a.radius_ft || 20) / 5) * gs);
      const ang = a.tx !== null && a.tx !== undefined ? Math.atan2(a.ty - a.y, a.tx - a.x) : 0;
      if (a.shape === "circle") {
        if (Math.abs(Math.hypot(wx - a.x, wy - a.y) - rPx) <= tol) return a;
      } else if (a.shape === "cube") {
        const x1 = a.x;
        const y1 = a.y;
        const x2 = a.x + rPx;
        const y2 = a.y + rPx;
        const dTop = this._distPointToSegment(wx, wy, x1, y1, x2, y1);
        const dRight = this._distPointToSegment(wx, wy, x2, y1, x2, y2);
        const dBot = this._distPointToSegment(wx, wy, x2, y2, x1, y2);
        const dLeft = this._distPointToSegment(wx, wy, x1, y2, x1, y1);
        if (Math.min(dTop, dRight, dBot, dLeft) <= tol) return a;
      } else if (a.shape === "cone") {
        const halfSpread = Math.atan(0.5);
        const e1x = a.x + Math.cos(ang - halfSpread) * rPx;
        const e1y = a.y + Math.sin(ang - halfSpread) * rPx;
        const e2x = a.x + Math.cos(ang + halfSpread) * rPx;
        const e2y = a.y + Math.sin(ang + halfSpread) * rPx;
        const dSide1 = this._distPointToSegment(wx, wy, a.x, a.y, e1x, e1y);
        const dSide2 = this._distPointToSegment(wx, wy, a.x, a.y, e2x, e2y);
        if (Math.min(dSide1, dSide2) <= tol) return a;
        const dist = Math.hypot(wx - a.x, wy - a.y);
        if (Math.abs(dist - rPx) <= tol) {
          let diff = Math.atan2(wy - a.y, wx - a.x) - ang;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          if (Math.abs(diff) <= halfSpread + 0.08) return a;
        }
      } else if (a.shape === "line") {
        const hw = Math.max(10, ((Number(a.width_ft || 5) / 5) * gs) / 2);
        const cos = Math.cos(-ang);
        const sin = Math.sin(-ang);
        const dx = wx - a.x;
        const dy = wy - a.y;
        const lx = dx * cos - dy * sin;
        const ly = dx * sin + dy * cos;
        const dTop = this._distPointToSegment(lx, ly, 0, -hw, rPx, -hw);
        const dRight = this._distPointToSegment(lx, ly, rPx, -hw, rPx, hw);
        const dBot = this._distPointToSegment(lx, ly, rPx, hw, 0, hw);
        const dLeft = this._distPointToSegment(lx, ly, 0, hw, 0, -hw);
        if (Math.min(dTop, dRight, dBot, dLeft) <= tol) return a;
      }
    }
    return null;
  }

  _drawAoELayer(g, map) {
    const state = this.ctx.getState();
    const list = (state?.aoe_templates || []).filter((a) => a.map_id === map.id);
    const active = this._aoeDrag
      ? [
          ...list,
          {
            id: "__preview__",
            shape: this.aoeTool,
            x: this._aoeDrag.startX,
            y: this._aoeDrag.startY,
            tx: this._aoeDrag.curX,
            ty: this._aoeDrag.curY,
            radius_ft: this.aoePresetFt,
            width_ft: 5,
            color: this.aoeColor,
            label: `${this.aoePresetFt} ft`,
          },
        ]
      : list;
    if (!active.length) return;
    const gs = Number(map.grid_size || 64);
    for (const a of active) {
      const col = a.color || "#f97316";
      const rPx = Math.max(12, ((Number(a.radius_ft || 20) / 5) * gs));
      const ang = a.tx !== null && a.tx !== undefined ? Math.atan2(a.ty - a.y, a.tx - a.x) : 0;
      const dist = a.tx !== null && a.tx !== undefined ? Math.hypot(a.tx - a.x, a.ty - a.y) : rPx;
      const isHighlighted = a.id !== "__preview__" && (this.selectedAoEId === a.id || this._hoveredAoEId === a.id);
      g.save();
      g.globalAlpha = a.id === "__preview__" ? 0.65 : isHighlighted ? 0.96 : 0.85;
      g.fillStyle = col + (isHighlighted ? "46" : "38");
      g.strokeStyle = isHighlighted ? "#ffffff" : col;
      g.lineWidth = (isHighlighted ? 3.8 : 2.2) / Math.max(0.4, this.zoom);
      if (isHighlighted && !this.lowDetail && !this.isPopout) {
        g.shadowColor = col;
        g.shadowBlur = 10;
      }
      g.setLineDash(a.id === "__preview__" ? [8 / Math.max(0.4, this.zoom), 5 / Math.max(0.4, this.zoom)] : []);
      if (a.shape === "circle") {
        const rad = a.id === "__preview__" && dist > 18 ? dist : rPx;
        g.beginPath();
        g.arc(a.x, a.y, rad, 0, Math.PI * 2);
        g.fill();
        g.stroke();
      } else if (a.shape === "cube") {
        const side = a.id === "__preview__" && dist > 18 ? dist : rPx;
        g.fillRect(a.x, a.y, side, side);
        g.strokeRect(a.x, a.y, side, side);
      } else if (a.shape === "cone") {
        const len = a.id === "__preview__" && dist > 18 ? dist : rPx;
        const halfSpread = Math.atan(0.5); // 53° D&D 5e cone width == length
        g.beginPath();
        g.moveTo(a.x, a.y);
        g.arc(a.x, a.y, len, ang - halfSpread, ang + halfSpread);
        g.closePath();
        g.fill();
        g.stroke();
      } else if (a.shape === "line") {
        const len = a.id === "__preview__" && dist > 18 ? dist : rPx;
        const hw = Math.max(10, ((Number(a.width_ft || 5) / 5) * gs) / 2);
        g.translate(a.x, a.y);
        g.rotate(ang);
        g.fillRect(0, -hw, len, hw * 2);
        g.strokeRect(0, -hw, len, hw * 2);
      }
      g.restore();
    }
  }

  _drawRulerPreview(g, map) {
    if (!this._rulerDrag) return;
    const { startX, startY, curX, curY } = this._rulerDrag;
    const gs = Math.max(8, Number(map.grid_size || 64));
    const pxDist = Math.hypot(curX - startX, curY - startY);
    const squares = pxDist / gs;
    const feet = Math.round(squares * 5);
    const label = `${feet} ft · ${squares.toFixed(1)} sq`;
    g.save();
    g.strokeStyle = "#fbbf24";
    g.lineWidth = 3 / Math.max(0.4, this.zoom);
    g.setLineDash([8 / Math.max(0.4, this.zoom), 5 / Math.max(0.4, this.zoom)]);
    g.beginPath();
    g.moveTo(startX, startY);
    g.lineTo(curX, curY);
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = "#fbbf24";
    g.beginPath();
    g.arc(startX, startY, 5 / Math.max(0.4, this.zoom), 0, Math.PI * 2);
    g.arc(curX, curY, 5 / Math.max(0.4, this.zoom), 0, Math.PI * 2);
    g.fill();
    const mx = (startX + curX) / 2;
    const my = (startY + curY) / 2 - 14 / Math.max(0.4, this.zoom);
    const fs = Math.max(11, Math.round(13 / Math.max(0.5, this.zoom)));
    g.font = `600 ${fs}px "Google Sans", sans-serif`;
    const tw = g.measureText(label).width + 14;
    g.fillStyle = "rgba(15, 23, 42, 0.92)";
    g.beginPath();
    g.roundRect(mx - tw / 2, my - fs * 0.7, tw, fs + 8, 6);
    g.fill();
    g.strokeStyle = "#fbbf24";
    g.lineWidth = 1.4 / Math.max(0.4, this.zoom);
    g.stroke();
    g.fillStyle = "#fef3c7";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(label, mx, my + 2);
    g.restore();
  }

  _drawGridAlignPreview(g) {
    if (!this._gridAlignDrag) return;
    const d = this._gridAlignDrag;
    const x = Math.min(d.startX, d.curX);
    const y = Math.min(d.startY, d.curY);
    const w = Math.abs(d.curX - d.startX);
    const h = Math.abs(d.curY - d.startY);
    g.save();
    g.fillStyle = "rgba(56, 189, 248, 0.22)";
    g.fillRect(x, y, w, h);
    g.strokeStyle = "#38bdf8";
    g.lineWidth = 2.4 / Math.max(0.4, this.zoom);
    g.strokeRect(x, y, w, h);
    const est = Math.round(((w + h) / 2) * 10) / 10;
    const fs = Math.max(11, Math.round(12 / Math.max(0.5, this.zoom)));
    g.font = `600 ${fs}px "Google Sans", sans-serif`;
    const txt = `1 sq ≈ ${est}px`;
    const tw = g.measureText(txt).width + 12;
    g.fillStyle = "rgba(12, 74, 110, 0.92)";
    g.beginPath();
    g.roundRect(x, Math.max(0, y - fs - 10), tw, fs + 8, 5);
    g.fill();
    g.fillStyle = "#e0f2fe";
    g.textAlign = "left";
    g.textBaseline = "middle";
    g.fillText(txt, x + 6, Math.max(0, y - fs - 10) + (fs + 8) / 2);
    g.restore();
  }

  startBuilderMapCrop(onCapture) {
    const map = this.getActiveMap();
    if (!map || this.ctx.getState()?.map_hidden) {
      this.ctx.showToast("No visible battle map is currently loaded to crop from.", "warning");
      return;
    }
    this.rulerMode = false;
    this.aoeTool = "off";
    this.gridAlignMode = false;
    this.selectBoxMode = false;
    this.fogTool = "off";
    this.noGoTool = "off";
    this.portalDrawMode = "off";
    this.zoneDrawMode = false;
    this.annotationTool = "off";
    this._builderCropMode = { onCapture, drag: null };
    this.ctx.onToolModeChanged?.();
    this._updateCursor();
    this.ctx.showToast(
      "Drag a box over the loaded battle map to capture a fog-safe Encounter background (Esc to cancel).",
      "info"
    );
    this.requestRender();
  }

  cancelBuilderMapCrop(notify = false) {
    if (!this._builderCropMode) return;
    const cb = this._builderCropMode.onCancel;
    this._builderCropMode = null;
    this._updateCursor();
    this.requestRender();
    if (notify) {
      this.ctx.showToast("Map crop canceled.", "info");
      cb?.();
    }
  }

  async captureFoggedMapCrop(map, rx, ry, rw, rh) {
    const state = this.ctx.getState();
    if (!map || state?.map_hidden) return null;
    const mw = Math.max(1, Number(map.width || 1344));
    const mh = Math.max(1, Number(map.height || 756));
    const x = Math.max(0, Math.min(mw - 40, Number(rx) || 0));
    const y = Math.max(0, Math.min(mh - 40, Number(ry) || 0));
    const w = Math.max(40, Math.min(mw - x, Number(rw) || 200));
    const h = Math.max(40, Math.min(mh - y, Number(rh) || 200));

    // Scale output cleanly to fit 960..1400 wide (max 1400x1050) preserving aspect ratio
    const maxW = 1400;
    const maxH = 1050;
    const aspect = w / h;
    let outW = Math.max(480, Math.min(maxW, Math.round(w)));
    let outH = Math.round(outW / aspect);
    if (outH > maxH) {
      outH = maxH;
      outW = Math.max(400, Math.round(outH * aspect));
    } else if (outW < 960 && outH < 720) {
      const boost = Math.min(maxW / outW, maxH / outH, 960 / outW);
      outW = Math.round(outW * boost);
      outH = Math.round(outH * boost);
    }

    const off = document.createElement("canvas");
    off.width = outW;
    off.height = outH;
    const og = off.getContext("2d");
    og.fillStyle = "#18191e";
    og.fillRect(0, 0, outW, outH);

    // 1. Base map image region
    const img = map.image_url ? this._getMapImage(map.image_url) : null;
    if (img && img.complete && img.naturalWidth > 0) {
      const sx = (x / mw) * img.naturalWidth;
      const sy = (y / mh) * img.naturalHeight;
      const sw = (w / mw) * img.naturalWidth;
      const sh = (h / mh) * img.naturalHeight;
      og.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);
    }

    // 2. Opaque Player Fog of War (ALWAYS isDM=false so concealed areas stay strictly hidden!)
    if (map.fog_enabled) {
      og.save();
      og.scale(outW / w, outH / h);
      og.translate(-x, -y);
      this._renderFogLayer(og, map, false);
      og.restore();
    }

    // 3. Opaque Unrevealed Exploration Zones (ALWAYS isDM=false)
    if (map.exploration_mode && Array.isArray(map.zones) && map.zones.length > 0) {
      og.save();
      og.scale(outW / w, outH / h);
      og.translate(-x, -y);
      this._renderExplorationMask(og, map, map.zones, false);
      og.restore();
    }

    return new Promise((resolve) => {
      try {
        off.toBlob(
          (blob) => resolve(blob ? { blob, width: outW, height: outH, mapName: map.name } : null),
          "image/png"
        );
      } catch {
        resolve(null);
      }
    });
  }

  _drawBuilderCropPreview(g) {
    if (!this._builderCropMode?.drag) return;
    const d = this._builderCropMode.drag;
    const x = Math.min(d.startX, d.curX);
    const y = Math.min(d.startY, d.curY);
    const w = Math.abs(d.curX - d.startX);
    const h = Math.abs(d.curY - d.startY);
    g.save();
    g.fillStyle = "rgba(34, 197, 94, 0.16)";
    g.fillRect(x, y, w, h);
    g.strokeStyle = "#4ade80";
    g.lineWidth = 2.6 / Math.max(0.4, this.zoom);
    g.setLineDash([8 / Math.max(0.4, this.zoom), 5 / Math.max(0.4, this.zoom)]);
    g.strokeRect(x, y, w, h);
    g.setLineDash([]);
    const fs = Math.max(11, Math.round(12 / Math.max(0.5, this.zoom)));
    g.font = `500 ${fs}px "Google Sans", sans-serif`;
    const txt = `Crop ${Math.round(w)} × ${Math.round(h)} px (Fog-Safe)`;
    const tw = g.measureText(txt).width + 14;
    const ly = Math.max(0, y - fs - 12);
    g.fillStyle = "rgba(20, 83, 45, 0.94)";
    g.beginPath();
    g.roundRect(x, ly, tw, fs + 8, 6);
    g.fill();
    g.fillStyle = "#dcfce7";
    g.textAlign = "left";
    g.textBaseline = "middle";
    g.fillText(txt, x + 7, ly + (fs + 8) / 2);
    g.restore();
  }

  _drawMarqueeBox(g) {
    if (!this._marqueeBox) return;
    const mb = this._marqueeBox;
    const x = Math.min(mb.startX, mb.curX);
    const y = Math.min(mb.startY, mb.curY);
    const w = Math.abs(mb.curX - mb.startX);
    const h = Math.abs(mb.curY - mb.startY);
    g.save();
    g.fillStyle = "rgba(96, 165, 250, 0.16)";
    g.fillRect(x, y, w, h);
    g.strokeStyle = "#60a5fa";
    g.lineWidth = 2 / Math.max(0.4, this.zoom);
    g.setLineDash([6 / Math.max(0.4, this.zoom), 4 / Math.max(0.4, this.zoom)]);
    g.strokeRect(x, y, w, h);
    g.restore();
  }

  getServerActiveMap() {
    const state = this.ctx.getState();
    if (!state || !state.active_map_id) return null;
    return (state.maps || []).find((m) => m.id === state.active_map_id) || null;
  }

  getActiveMap() {
    const state = this.ctx.getState();
    if (!state) return null;
    const maps = state.maps || [];
    if (this.localViewMapId) {
      const local = maps.find((m) => m.id === this.localViewMapId);
      if (local) return local;
      this.localViewMapId = null;
    }
    if (!state.active_map_id) return maps[0] || null;
    return maps.find((m) => m.id === state.active_map_id) || maps[0] || null;
  }

  getParentBigMap(map = null) {
    const state = this.ctx.getState();
    const cur = map || this.getActiveMap();
    if (!state || !cur || !cur.parent_map_id) return null;
    return (state.maps || []).find((m) => m.id === cur.parent_map_id) || null;
  }

  getMapTokens() {
    const state = this.ctx.getState();
    const map = this.getActiveMap();
    if (!state || !map) return [];
    return (state.tokens || []).filter((t) => t.map_id === map.id);
  }

  getMapChests() {
    const state = this.ctx.getState();
    const map = this.getActiveMap();
    if (!state || !map) return [];
    return (state.chests || []).filter((c) => c.map_id === map.id);
  }

  getMapMarkers() {
    const map = this.getActiveMap();
    return map?.markers || [];
  }

  getMapAnnotations() {
    const map = this.getActiveMap();
    return map?.annotations || [];
  }

  getMapPortals() {
    const map = this.getActiveMap();
    return map?.portals || [];
  }

  getMapDecorations() {
    const map = this.getActiveMap();
    return map?.decorations || [];
  }

  isDM() {
    return this.ctx.getState()?.viewer?.role === "dm";
  }

  isActiveEncounterOwner(map = null) {
    const state = this.ctx.getState();
    const targetMap = map || this.getActiveMap();
    return Boolean(
      state &&
      state.viewer?.is_active_encounter_owner &&
      targetMap &&
      targetMap.map_kind === "builder_encounter" &&
      state.active_builder_combat?.map_id === targetMap.id
    );
  }

  canManageActiveMap(map = null) {
    return this.isDM() || this.isActiveEncounterOwner(map);
  }

  isMasterControlLockedForViewer() {
    const state = this.ctx.getState();
    return Boolean(state && state.viewer?.role !== "dm" && state.settings?.master_control_active);
  }

  _getLocalPointerId() {
    const viewer = this.ctx.getState()?.viewer || {};
    return viewer.player_id || (viewer.role === "dm" ? "dm" : "player");
  }

  isPointerModeForViewer() {
    const state = this.ctx.getState();
    return Boolean(
      state &&
      state.viewer?.role !== "dm" &&
      state.settings?.pointer_mode_active &&
      !this.isMasterControlLockedForViewer() &&
      !this.ctx.isEbPointerBreakout?.()
    );
  }

  updateRemotePointer(ptr, { isLocal = false } = {}) {
    if (!ptr || !ptr.id) return;
    // Never let a server echo overwrite our instant local pointer position!
    if (!isLocal && ptr.id === this._getLocalPointerId()) return;

    const now = performance.now();
    if (ptr.active === false) {
      const existing = this.remotePointers.get(ptr.id);
      if (existing) {
        existing.active = false;
        existing.lastUpdateTs = now;
        if (!existing.pulses || existing.pulses.length === 0) {
          this.remotePointers.delete(ptr.id);
        }
      }
      this.requestRender();
      return;
    }

    const prev = this.remotePointers.get(ptr.id);
    const incomingSeq = Number(ptr.seq || 0);
    if (!isLocal && incomingSeq > 0 && prev?.seq > 0 && incomingSeq < prev.seq) {
      return;
    }

    const x = Number(ptr.x || 0);
    const y = Number(ptr.y || 0);
    const pulses = prev?.pulses ? prev.pulses.filter((p) => now - p.startTs < 850) : [];
    if (ptr.pulse) {
      const lastPulse = pulses[pulses.length - 1];
      if (!lastPulse || now - lastPulse.startTs > 90) {
        pulses.push({ startTs: now });
      }
    }
    this.remotePointers.set(ptr.id, {
      id: ptr.id,
      map_id: ptr.map_id,
      x,
      y,
      drawX: isLocal ? x : (prev ? prev.drawX : x),
      drawY: isLocal ? y : (prev ? prev.drawY : y),
      label: ptr.label || prev?.label || "Player",
      color: ptr.color || prev?.color || "#3b82f6",
      active: true,
      isLocal: Boolean(isLocal),
      seq: incomingSeq || prev?.seq || 0,
      lastUpdateTs: now,
      pulses,
    });
    this.requestRender();
  }

  clearRemotePointers() {
    if (this._pointerTrailingTimer) {
      clearTimeout(this._pointerTrailingTimer);
      this._pointerTrailingTimer = null;
    }
    this._pendingPointerWorld = null;
    if (this.remotePointers.size === 0) return;
    this.remotePointers.clear();
    this.requestRender();
  }

  _sendPointerPacket(mapId, x, y, active, pulse) {
    this._lastPointerSendTs = performance.now();
    this._lastPointerSent = { map_id: mapId, x, y, active };
    this._pointerSeq = (this._pointerSeq || 0) + 1;
    this.ctx.sendPointer?.({
      map_id: mapId,
      x,
      y,
      active,
      pulse,
      seq: this._pointerSeq,
    });
  }

  _emitPointer(world, { active = true, pulse = false, force = false } = {}) {
    const state = this.ctx.getState();
    const map = this.getActiveMap();
    if (!state || !map) return;

    const now = performance.now();
    const minInterval = this.lowDetail ? 70 : 33;
    const x = Math.max(0, Math.min(map.width, Math.round(Number(world?.x || 0) * 10) / 10));
    const y = Math.max(0, Math.min(map.height, Math.round(Number(world?.y || 0) * 10) / 10));

    // Always update local beacon at 0ms with zero smoothing lag
    const viewer = state.viewer || {};
    const myPlayer = (state.players || []).find((p) => p.id === viewer.player_id);
    const localId = this._getLocalPointerId();
    const localLabel = myPlayer ? (myPlayer.sheet?.character_name || myPlayer.name) : (viewer.role === "dm" ? "DM" : "Player");
    const localColor = myPlayer?.color || (viewer.role === "dm" ? "#f59e0b" : "#3b82f6");
    this.updateRemotePointer(
      {
        id: localId,
        map_id: map.id,
        x,
        y,
        label: localLabel,
        color: localColor,
        active,
        pulse,
      },
      { isLocal: true }
    );

    if (!active || force || pulse) {
      if (this._pointerTrailingTimer) {
        clearTimeout(this._pointerTrailingTimer);
        this._pointerTrailingTimer = null;
      }
      this._pendingPointerWorld = null;
      this._sendPointerPacket(map.id, x, y, active, pulse);
      return;
    }

    const prev = this._lastPointerSent;
    if (prev && prev.active && prev.map_id === map.id && Math.hypot(prev.x - x, prev.y - y) < 1.5) {
      return;
    }

    const elapsed = now - this._lastPointerSendTs;
    if (elapsed >= minInterval) {
      if (this._pointerTrailingTimer) {
        clearTimeout(this._pointerTrailingTimer);
        this._pointerTrailingTimer = null;
      }
      this._pendingPointerWorld = null;
      this._sendPointerPacket(map.id, x, y, true, false);
    } else {
      // Queue trailing-edge flush so final resting pointer position is always sent
      this._pendingPointerWorld = { mapId: map.id, x, y };
      if (!this._pointerTrailingTimer) {
        this._pointerTrailingTimer = setTimeout(() => {
          this._pointerTrailingTimer = null;
          const p = this._pendingPointerWorld;
          this._pendingPointerWorld = null;
          if (p && this.isPointerModeForViewer()) {
            this._sendPointerPacket(p.mapId, p.x, p.y, true, false);
          }
        }, Math.max(8, minInterval - elapsed));
      }
    }
  }

  applyMirroredViewport(vp) {
    if (!vp || !this.isMasterControlLockedForViewer()) return;
    this._mirrorTarget = {
      map_id: vp.map_id,
      cx: Number(vp.cx || 0),
      cy: Number(vp.cy || 0),
      zoom: Math.max(0.15, Math.min(4.0, Number(vp.zoom || 1.0))),
    };
    const state = this.ctx.getState();
    if (vp.map_id && (state?.maps || []).some((m) => m.id === vp.map_id)) {
      if (this.getActiveMap()?.id !== vp.map_id) {
        this.localViewMapId = vp.map_id === state.active_map_id ? null : vp.map_id;
        this._lastFogBaseSig = "";
        this._lastFogCanvasSig = "";
        this._lastNoGoSig = "";
        this._lastNavSig = "";
        this.renderNavBreadcrumb();
      }
    }
    this.requestRender();
  }

  _maybeBroadcastDMViewport(force = false) {
    const state = this.ctx.getState();
    if (!state || !this.isDM() || !state.settings?.master_control_active) return;
    const map = this.getActiveMap();
    if (!map) return;
    const now = performance.now();
    if (!force && now - this._lastBroadcastVpTs < 65) return;

    const vw = this._viewWidth > 10 ? this._viewWidth : this.viewport.getBoundingClientRect().width;
    const vh = this._viewHeight > 10 ? this._viewHeight : this.viewport.getBoundingClientRect().height;
    if (vw < 10 || vh < 10) return;
    const cx = Math.round(((vw / 2) - this.panX) / this.zoom);
    const cy = Math.round(((vh / 2) - this.panY) / this.zoom);
    const zoom = Math.round(this.zoom * 1000) / 1000;

    const prev = this._lastBroadcastVp;
    if (
      !force &&
      prev &&
      prev.map_id === map.id &&
      Math.abs(prev.cx - cx) < 3 &&
      Math.abs(prev.cy - cy) < 3 &&
      Math.abs(prev.zoom - zoom) < 0.005
    ) {
      return;
    }

    this._lastBroadcastVp = { map_id: map.id, cx, cy, zoom };
    this._lastBroadcastVpTs = now;
    this.ctx.sendAction("dm_viewport_sync", { map_id: map.id, cx, cy, zoom });
  }

  setNoGoTool(mode) {
    this.noGoTool = mode || "off";
    this.drawingNoGoBox = null;
    this.noGoPainting = false;
    this.pendingNoGoStroke = null;
    if (this.noGoTool !== "off") {
      this.fogTool = "off";
      this.fogPolyPoints = [];
      this.annotationTool = "off";
      this.zoneDrawMode = false;
      this.portalDrawMode = "off";
      this.drawingPortalBox = null;
    }
    this._lastFogBarSig = "";
    this.renderFogSubbar();
    this._updateCursor();
    this.requestRender();
  }

  setFogTool(mode) {
    this.fogTool = mode;
    this.fogPolyPoints = [];
    this.drawingFogBox = null;
    this.drawingFogCircle = null;
    if (mode !== "off") {
      this.zoneDrawMode = false;
      this.annotationTool = "off";
      this.portalDrawMode = "off";
      this.drawingPortalBox = null;
      this.noGoTool = "off";
      this.drawingNoGoBox = null;
    }
    this._lastFogBarSig = "";
    this.renderFogSubbar();
    this._updateCursor();
    this.requestRender();
  }

  setAnnotationTool(mode) {
    this.annotationTool = mode;
    this.drawingAnnotation = null;
    if (mode !== "off") {
      this.fogTool = "off";
      this.fogPolyPoints = [];
      this.zoneDrawMode = false;
      this.portalDrawMode = "off";
      this.drawingPortalBox = null;
      this.noGoTool = "off";
    }
    this._lastFogBarSig = "";
    this.renderFogSubbar();
    this._updateCursor();
    this.requestRender();
  }

  setPortalDrawMode(mode) {
    this.portalDrawMode = mode || "off";
    this.drawingPortalBox = null;
    if (this.portalDrawMode !== "off") {
      this.fogTool = "off";
      this.fogPolyPoints = [];
      this.annotationTool = "off";
      this.zoneDrawMode = false;
      this.noGoTool = "off";
    }
    this.viewport?.classList.toggle("zone-drawing", this.portalDrawMode !== "off" || this.zoneDrawMode);
    this._lastFogBarSig = "";
    this.renderFogSubbar();
    this._updateCursor();
    this.requestRender();
  }

  _distPointToSeg(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    if (dx === 0 && dy === 0) return Math.hypot(px - x1, py - y1);
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  isPointInNoGoZone(map, x, y) {
    if (!map) return false;
    const strokes = map.no_go_strokes || [];
    if (!strokes.length) return false;
    let blocked = false;
    for (const st of strokes) {
      const shape = st.shape || "rect";
      let hit = false;
      if (shape === "rect") {
        if (x >= st.x && x <= st.x + st.w && y >= st.y && y <= st.y + st.h) hit = true;
      } else if (shape === "circle") {
        if (Math.hypot(x - st.x, y - st.y) <= (st.r || 32)) hit = true;
      } else if (shape === "path") {
        const pts = st.points || [];
        const cr = Math.max(4, Number(st.r || 36));
        if (pts.length === 1) {
          if (Math.hypot(x - pts[0][0], y - pts[0][1]) <= cr) hit = true;
        } else {
          for (let i = 0; i < pts.length - 1; i++) {
            if (this._distPointToSeg(x, y, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]) <= cr) {
              hit = true;
              break;
            }
          }
        }
      }
      if (hit) blocked = st.mode !== "erase";
    }
    return blocked;
  }

  _touchHitPad() {
    return this._lastPointerType === "touch" ? 12 / Math.max(0.5, this.zoom) : 0;
  }

  hitTestBoxResizeHandle(wx, wy, map) {
    if (!this.isDM() || !map) return null;
    const hitR = Math.max(12, 13 / Math.max(0.5, this.zoom)) + this._touchHitPad();
    const checkBox = (kind, id, x, y, w, h) => {
      const corners = [
        { corner: "nw", hx: x, hy: y, cursor: "nwse-resize" },
        { corner: "ne", hx: x + w, hy: y, cursor: "nesw-resize" },
        { corner: "sw", hx: x, hy: y + h, cursor: "nesw-resize" },
        { corner: "se", hx: x + w, hy: y + h, cursor: "nwse-resize" },
      ];
      for (const c of corners) {
        if (Math.hypot(wx - c.hx, wy - c.hy) <= hitR) {
          return { kind, id, corner: c.corner, cursor: c.cursor, x, y, w, h };
        }
      }
      return null;
    };

    if (this.selectedPortalId) {
      const prt = this.getMapPortals().find((p) => p.id === this.selectedPortalId && p.kind === "room_box");
      if (prt) {
        const h = checkBox("portal", prt.id, prt.x, prt.y, prt.w, prt.h);
        if (h) return h;
      }
    }
    if (this.selectedNoGoId) {
      const ng = (map.no_go_strokes || []).find((s) => s.id === this.selectedNoGoId && s.shape === "rect" && s.mode !== "erase");
      if (ng) {
        const h = checkBox("nogo", ng.id, ng.x, ng.y, ng.w, ng.h);
        if (h) return h;
      }
    }
    return null;
  }

  _canPanOnLmbEmpty(e = null) {
    if (e?.pointerType === "touch") return true;
    const ctrlHeld = Boolean(e?.ctrlKey || e?.metaKey || this._keys.ctrl);
    const spaceHeld = Boolean(this._keys.space);
    const altHeld = Boolean(e?.altKey || this._keys.alt);
    if (altHeld) return true;
    const mode = this.controls?.panMode || "lmb";
    if (mode === "lmb") return true;
    if (mode === "ctrl_drag") return ctrlHeld;
    if (mode === "space_drag") return spaceHeld;
    return false; // "rmb_mid"
  }

  _updateCursor(e = null) {
    if (!this.canvas) return;
    const state = this.ctx.getState();
    const map = this.getActiveMap();
    if (!state || !map || state.map_hidden) {
      this.canvas.style.cursor = "default";
      return;
    }

    // 0. Encounter Builder Fog-Safe Map Cropper
    if (this._builderCropMode) {
      this.canvas.style.cursor = "crosshair";
      return;
    }

    // 1. Player locked out by DM Master Control
    if (this.isMasterControlLockedForViewer()) {
      this.canvas.style.cursor = "not-allowed";
      return;
    }

    // 1b. Player Pointer Mode: crosshair for pointing, grabbing when actively panning
    if (this.isPointerModeForViewer()) {
      this.canvas.style.cursor = (this.panning || this.rmbDown?.moved) ? "grabbing" : "crosshair";
      return;
    }

    // 2. Active drag / pan / resize operations
    if (this.panning || this.rmbDown?.moved) {
      this.canvas.style.cursor = "grabbing";
      return;
    }
    if (this.resizingToken) {
      this.canvas.style.cursor = "nwse-resize";
      return;
    }
    if (this.resizingBox) {
      this.canvas.style.cursor = this.resizingBox.corner === "nw" || this.resizingBox.corner === "se" ? "nwse-resize" : "nesw-resize";
      return;
    }
    if (this.draggingToken) {
      if (!this.canManageActiveMap(map) && this.isPointInNoGoZone(map, this.draggingToken.curX, this.draggingToken.curY)) {
        this.canvas.style.cursor = "not-allowed";
      } else {
        this.canvas.style.cursor = "grabbing";
      }
      return;
    }
    if (this.draggingChest || this.draggingDecoration || this.draggingPortal || this.draggingMarker || this.draggingAnnotation) {
      this.canvas.style.cursor = "grabbing";
      return;
    }

    // 3. Pan modifier currently held -> show grabby hand!
    const ctrlHeld = Boolean(e?.ctrlKey || e?.metaKey || this._keys.ctrl);
    const spaceHeld = Boolean(this._keys.space);
    const altHeld = Boolean(e?.altKey || this._keys.alt);
    if (
      altHeld ||
      (this.controls.panMode === "ctrl_drag" && ctrlHeld) ||
      (this.controls.panMode === "space_drag" && spaceHeld)
    ) {
      this.canvas.style.cursor = "grab";
      return;
    }

    // 4. Active DM drawing / painting tools
    const dm = this.isDM();
    const canManage = this.canManageActiveMap(map);
    if (
      dm &&
      (this.portalDrawMode !== "off" ||
        this.zoneDrawMode ||
        this.annotationTool !== "off" ||
        this.noGoTool !== "off" ||
        (map.fog_enabled && this.fogTool !== "off"))
    ) {
      this.canvas.style.cursor = "crosshair";
      return;
    }

    // 5. Context-aware hover hit testing
    const w = this.hoverWorld;
    if (w) {
      if (canManage && this.hitTestResizeHandle(w.x, w.y, map)) {
        this.canvas.style.cursor = "nwse-resize";
        return;
      }
      if (dm) {
        const boxH = this.hitTestBoxResizeHandle(w.x, w.y, map);
        if (boxH) {
          this.canvas.style.cursor = boxH.cursor;
          return;
        }
      }
      const hitTok = this.hitTestToken(w.x, w.y, map);
      if (hitTok) {
        this.canvas.style.cursor = canManage || hitTok.can_move ? "move" : "pointer";
        return;
      }
      if (this.hitTestMarker(w.x, w.y)) {
        this.canvas.style.cursor = canManage ? "move" : "pointer";
        return;
      }
      const hitDoor = this.hitTestPortal(w.x, w.y, true);
      if (hitDoor) {
        this.canvas.style.cursor = hitDoor.kind !== "room_box" && dm ? "move" : "pointer";
        return;
      }
      if (this.hitTestChest(w.x, w.y)) {
        this.canvas.style.cursor = canManage ? "move" : "pointer";
        return;
      }
      if (canManage && (this.hitTestDecoration(w.x, w.y) || this.hitTestAnnotation(w.x, w.y))) {
        this.canvas.style.cursor = "move";
        return;
      }
    }

    // 6. Empty map background: grab hand when pan-ready, normal pointer when selecting
    this.canvas.style.cursor = this.controls.panMode === "lmb" ? "grab" : "default";
  }

  openControlsModal() {
    const c = this.controls;
    const lowDetail = Boolean(this.ctx.getLowDetail ? this.ctx.getLowDetail() : this.lowDetail);
    this.ctx.openModal(
      "Controls & Performance",
      `<form id="controls-prefs-form" class="form-stack">
        <div>
          <label class="field-label">Drag Map Background (Pan) Control</label>
          <select id="ctrl-pan-mode" class="select" style="width:100%;">
            <option value="lmb" ${c.panMode === "lmb" ? "selected" : ""}>Click &amp; Drag Empty Map (Classic)</option>
            <option value="ctrl_drag" ${c.panMode === "ctrl_drag" ? "selected" : ""}>Hold Ctrl + Left-Drag (Prevents Accidental Panning)</option>
            <option value="space_drag" ${c.panMode === "space_drag" ? "selected" : ""}>Hold Space + Left-Drag (Design Studio Style)</option>
            <option value="rmb_mid" ${c.panMode === "rmb_mid" ? "selected" : ""}>Right-Click / Middle-Click Drag Only</option>
          </select>
          <div style="font-size:11.5px; color:var(--text-muted); margin-top:4px;">
            Right-drag, Middle-drag, and Alt+Drag always work as quick backups. Your cursor changes to a grab hand whenever panning is ready.
          </div>
        </div>

        <div>
          <label class="field-label">Mouse Scroll Wheel Behavior</label>
          <select id="ctrl-zoom-mode" class="select" style="width:100%;">
            <option value="scroll" ${c.zoomMode === "scroll" ? "selected" : ""}>Scroll Wheel Zooms Map (Default)</option>
            <option value="ctrl_scroll" ${c.zoomMode === "ctrl_scroll" ? "selected" : ""}>Ctrl + Scroll Zooms (Plain Scroll Pans Map)</option>
          </select>
        </div>

        <div class="form-row">
          <div>
            <label class="field-label">Zoom Speed Preset</label>
            <select id="ctrl-zoom-speed" class="select" style="width:100%;">
              <option value="slow" ${c.zoomSpeed === "slow" ? "selected" : ""}>Smooth / Slow</option>
              <option value="normal" ${c.zoomSpeed === "normal" ? "selected" : ""}>Balanced (Default)</option>
              <option value="fast" ${c.zoomSpeed === "fast" ? "selected" : ""}>Fast</option>
            </select>
          </div>
          <div style="display:flex; align-items:flex-end; padding-bottom:6px;">
            <label class="switch"><input id="ctrl-invert-zoom" type="checkbox" ${c.invertZoom ? "checked" : ""} /><span>Invert Scroll Zoom</span></label>
          </div>
        </div>

        <div>
          <label class="field-label" style="display:flex; justify-content:space-between;">
            <span>Zoom Sensitivity Slider (Wheel &amp; Pinch)</span>
            <span id="ctrl-zoom-sens-val" class="mono">${Number(c.zoomSensitivity || 1).toFixed(2)}×</span>
          </label>
          <input id="ctrl-zoom-sens" type="range" min="0.25" max="2.5" step="0.05" value="${Number(c.zoomSensitivity || 1)}" style="width:100%;" />
        </div>

        <label class="switch">
          <input id="ctrl-fog-scroll" type="checkbox" ${c.fogScrollBrushSize !== false ? "checked" : ""} />
          <span>In Fog of War / No-Go Brush Mode, Scroll Wheel Resizes Brush (Instead of Zoom)</span>
        </label>

        ${
          this.isDM()
            ? `<label class="switch">
                <input id="ctrl-lock-props" type="checkbox" ${this.lockProps ? "checked" : ""} />
                <span>Lock Props &amp; Map Layers (Click-Through to Tokens)</span>
              </label>`
            : ""
        }

        <div style="padding:10px; border-radius:9px; background:var(--bg-input); border:1px solid var(--border);">
          <label class="switch">
            <input id="ctrl-low-detail" type="checkbox" ${lowDetail ? "checked" : ""} />
            <span>Low Detail Mode (Save CPU, GPU &amp; Battery)</span>
          </label>
          <div style="font-size:11.5px; color:var(--text-muted); margin-top:5px;">
            Disables blur, shadows, fog noise textures, and ambient map animations, and renders the map at 1× pixel resolution. Ideal for older laptops, tablets, or long tabletop sessions.
          </div>
        </div>

        <div style="padding:10px; border-radius:9px; background:var(--bg-input); border:1px solid var(--border); font-size:11.5px; color:var(--text-secondary);">
          <div style="margin-bottom:4px; color:var(--text-primary);">Dynamic Cursor Guide</div>
          <div>· <strong>Grab Hand</strong>: Ready to drag / pan the map background</div>
          <div>· <strong>Arrow Pointer</strong>: Normal selection mode</div>
          <div>· <strong>4-Way Move</strong>: Hovering a draggable token, prop, or door</div>
          <div>· <strong>Diagonal Resize Arrows</strong>: Dragging a token, room box, or no-go zone corner</div>
          <div>· <strong>Crosshair</strong>: Painting Fog of War, No-Go Zones, Boxes, Annotations, or Pointer Mode</div>
        </div>

        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn" id="modal-cancel">Close</button>
          <button type="submit" class="btn btn-primary">Save Settings</button>
        </div>
      </form>`,
      (root) => {
        const sensInput = root.querySelector("#ctrl-zoom-sens");
        const sensVal = root.querySelector("#ctrl-zoom-sens-val");
        sensInput?.addEventListener("input", () => {
          if (sensVal) sensVal.textContent = `${Number(sensInput.value).toFixed(2)}×`;
        });
        root.querySelector("#modal-cancel").addEventListener("click", () => this.ctx.closeModal());
        root.querySelector("#controls-prefs-form").addEventListener("submit", (e) => {
          e.preventDefault();
          this.saveControls({
            panMode: root.querySelector("#ctrl-pan-mode").value,
            zoomMode: root.querySelector("#ctrl-zoom-mode").value,
            zoomSpeed: root.querySelector("#ctrl-zoom-speed").value,
            zoomSensitivity: Math.max(0.25, Math.min(2.5, Number(sensInput?.value) || 1.0)),
            invertZoom: root.querySelector("#ctrl-invert-zoom").checked,
            fogScrollBrushSize: root.querySelector("#ctrl-fog-scroll").checked,
          });
          const lpEl = root.querySelector("#ctrl-lock-props");
          if (lpEl) this.toggleLockProps(lpEl.checked);
          const nextLowDetail = root.querySelector("#ctrl-low-detail").checked;
          if (this.ctx.setLowDetail) this.ctx.setLowDetail(nextLowDetail);
          else this.setLowDetail(nextLowDetail);
          this.ctx.closeModal();
          this.ctx.showToast("Controls & performance settings updated!", "success");
        });
      }
    );
  }

  openStatusEffectsModal(tok) {
    const state = this.ctx.getState();
    const dm = this.isDM();
    const isOwnPlayer = !dm && tok.owner_player_id && tok.owner_player_id === state?.viewer?.player_id;
    if (!dm && !isOwnPlayer) return;

    const activeSet = new Set(tok.conditions || []);
    const chipsHtml = CONDITIONS.map((c) => {
      const meta = STATUS_EFFECT_STYLES[c] || { color: "#facc15" };
      const on = activeSet.has(c);
      return `
        <button
          type="button"
          class="btn btn-xs btn-pill btn-toggle ${on ? "active" : ""}"
          data-se-cond="${esc(c)}"
          style="${on ? `border-color:${meta.color}; box-shadow:0 0 0 1px ${meta.color};` : ""}"
        >
          <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:${meta.color}; margin-right:5px;"></span>${esc(c)}
        </button>`;
    }).join("");

    this.ctx.openModal(
      `Status Effects — ${tok.name}`,
      `<div class="form-stack">
        <div style="font-size:12px; color:var(--text-secondary);">
          Toggle status effects to update ${esc(tok.name)}'s token color glow and status icons on the battle map.
        </div>
        <div style="display:flex; flex-wrap:wrap; gap:6px;">${chipsHtml}</div>
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-top:6px;">
          <button type="button" class="btn btn-ghost btn-xs" id="se-clear-all">Clear All</button>
          <div style="display:flex; gap:6px;">
            <button type="button" class="btn" id="modal-cancel">Cancel</button>
            <button type="button" class="btn btn-primary" id="se-apply">Apply</button>
          </div>
        </div>
      </div>`,
      (root) => {
        const refreshChips = () => {
          root.querySelectorAll("[data-se-cond]").forEach((btn) => {
            const c = btn.dataset.seCond;
            const meta = STATUS_EFFECT_STYLES[c] || { color: "#facc15" };
            const on = activeSet.has(c);
            btn.classList.toggle("active", on);
            btn.style.borderColor = on ? meta.color : "";
            btn.style.boxShadow = on ? `0 0 0 1px ${meta.color}` : "";
          });
        };
        root.querySelectorAll("[data-se-cond]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const c = btn.dataset.seCond;
            if (activeSet.has(c)) activeSet.delete(c);
            else activeSet.add(c);
            refreshChips();
          });
        });
        root.querySelector("#se-clear-all")?.addEventListener("click", () => {
          activeSet.clear();
          refreshChips();
        });
        root.querySelector("#modal-cancel").addEventListener("click", () => this.ctx.closeModal());
        root.querySelector("#se-apply").addEventListener("click", async () => {
          const next = Array.from(activeSet);
          if (dm) {
            await this.ctx.sendAction("update_token", { token_id: tok.id, conditions: next });
          } else if (isOwnPlayer) {
            await this.ctx.sendAction("update_sheet", { player_id: tok.owner_player_id, updates: { conditions: next } });
          }
          this.ctx.closeModal();
        });
      }
    );
  }

  syncFogSlidersFromExternal() {
    const sr = this.fogSubbar?.querySelector("#fog-brush-range");
    const sl = this.fogSubbar?.querySelector("#fog-size-val");
    const fr = this.fogSubbar?.querySelector("#fog-feather-range");
    const fl = this.fogSubbar?.querySelector("#fog-feather-val");
    if (sr) sr.value = String(this.fogBrushRadius);
    if (sl) sl.textContent = String(this.fogBrushRadius);
    if (fr) fr.value = String(this.fogBrushFeather);
    if (fl) fl.textContent = `${this.fogBrushFeather}%`;
    const fpSize = document.getElementById("fp-size-range");
    const fpSizeVal = document.getElementById("fp-size-val");
    if (fpSize) fpSize.value = String(this.fogBrushRadius);
    if (fpSizeVal) fpSizeVal.textContent = `${this.fogBrushRadius}px`;
  }

  async commitFogPolygon() {
    const map = this.getActiveMap();
    if (!map || this.fogPolyPoints.length < 3) {
      this.fogPolyPoints = [];
      this._lastFogBarSig = "";
      this.renderFogSubbar();
      return;
    }
    const mode = this.fogTool === "hide_poly" ? "hide" : "reveal";
    const pts = this.fogPolyPoints.slice();
    this.fogPolyPoints = [];
    this._lastFogBarSig = "";
    this.renderFogSubbar();
    await this.ctx.sendAction("fog_stroke", {
      map_id: map.id,
      op: "stroke",
      mode,
      shape: "polygon",
      feather: this.fogBrushFeather,
      points: pts,
    });
  }

  setZoneDrawMode(enabled) {
    this.zoneDrawMode = Boolean(enabled);
    if (this.zoneDrawMode) {
      this.fogTool = "off";
      this.annotationTool = "off";
      this.portalDrawMode = "off";
      this.drawingPortalBox = null;
    }
    this.viewport.classList.toggle("zone-drawing", this.zoneDrawMode);
    this._lastFogBarSig = "";
    this.renderFogSubbar();
    this.requestRender();
  }

  // --- Smooth Zoom-In & Zoom-Out Transitions Between Big Map & Rooms ---

  _computeFitCamera(map) {
    const rect = this.viewport.getBoundingClientRect();
    const availW = Math.max(100, rect.width || 900);
    const availH = Math.max(100, rect.height || 600);
    const zx = availW / Math.max(1, map.width);
    const zy = availH / Math.max(1, map.height);
    const zoom = Math.max(0.22, Math.min(2.4, Math.min(zx, zy)));
    return {
      zoom,
      panX: (availW - map.width * zoom) / 2,
      panY: (availH - map.height * zoom) / 2,
    };
  }

  animateZoomToMap(targetMapId, opts = {}) {
    const state = this.ctx.getState();
    const targetMap = (state?.maps || []).find((m) => m.id === targetMapId);
    if (!targetMap) return;
    const rect = this.viewport.getBoundingClientRect();
    const vw = Math.max(100, rect.width || 900);
    const vh = Math.max(100, rect.height || 600);
    const direction = opts.direction || "in"; // "in" | "out"
    const focusRect = opts.focusRect || null;

    const performMapSwitch = async (instant = false) => {
      if (opts.syncServer && this.isDM()) {
        this.localViewMapId = null;
        if (opts.portalId && opts.sourceMapId) {
          await this.ctx.sendAction("enter_portal", { map_id: opts.sourceMapId, portal_id: opts.portalId });
        } else {
          await this.ctx.sendAction("select_map", { map_id: targetMapId });
        }
      } else {
        this.localViewMapId = targetMapId === state.active_map_id ? null : targetMapId;
      }

      const freshMap = (this.ctx.getState()?.maps || []).find((m) => m.id === targetMapId) || targetMap;
      const fit = this._computeFitCamera(freshMap);
      this.hasAutoFitMapId = freshMap.id;
      this._lastFogBaseSig = "";
      this._lastFogCanvasSig = "";
      this._lastNavSig = "";
      this._lastFogBarSig = "";
      this.selectedTokenId = null;
      this.selectedDecorationId = null;

      if (instant) {
        this._camAnim = null;
        this._transitionFade = 0;
        this.zoom = fit.zoom;
        this.panX = fit.panX;
        this.panY = fit.panY;
        this._maybeBroadcastDMViewport(true);
      } else {
        // Arrival settle animation (slight zoom-in settle when entering, slight zoom-out settle when returning to Big Map)
        const startScale = direction === "in" ? 0.88 : 1.14;
        const sZoom = fit.zoom * startScale;
        const sPanX = (vw - freshMap.width * sZoom) / 2;
        const sPanY = (vh - freshMap.height * sZoom) / 2;
        this.zoom = sZoom;
        this.panX = sPanX;
        this.panY = sPanY;
        this._camAnim = {
          phase: "arrive",
          startTs: performance.now(),
          duration: 230,
          fromZoom: sZoom,
          fromPanX: sPanX,
          fromPanY: sPanY,
          toZoom: fit.zoom,
          toPanX: fit.panX,
          toPanY: fit.panY,
          direction,
        };
      }
      this.renderNavBreadcrumb();
      this.renderFogSubbar();
      this.renderQuickbar();
      if (this.ctx.onLocalMapViewChanged) this.ctx.onLocalMapViewChanged();
      this.requestRender();
    };

    if (this.lowDetail) {
      performMapSwitch(true);
      return;
    }

    let endZoom = direction === "in" ? Math.min(3.4, this.zoom * 2.15) : Math.max(0.18, this.zoom * 0.62);
    let endPanX = this.panX;
    let endPanY = this.panY;

    if (direction === "in" && focusRect) {
      const fcx = focusRect.x + (focusRect.w || 40) / 2;
      const fcy = focusRect.y + (focusRect.h || 40) / 2;
      const targetZ = Math.min(3.4, Math.max(this.zoom * 1.45, Math.min(vw / Math.max(60, focusRect.w || 160), vh / Math.max(60, focusRect.h || 120)) * 0.92));
      endZoom = targetZ;
      endPanX = vw / 2 - fcx * targetZ;
      endPanY = vh / 2 - fcy * targetZ;
    } else if (direction === "out") {
      const curMap = this.getActiveMap();
      const cx = curMap ? curMap.width / 2 : vw / 2;
      const cy = curMap ? curMap.height / 2 : vh / 2;
      endPanX = vw / 2 - cx * endZoom;
      endPanY = vh / 2 - cy * endZoom;
    }

    this._camAnim = {
      phase: "depart",
      startTs: performance.now(),
      duration: 240,
      fromZoom: this.zoom,
      fromPanX: this.panX,
      fromPanY: this.panY,
      toZoom: endZoom,
      toPanX: endPanX,
      toPanY: endPanY,
      direction,
      onMidpoint: () => performMapSwitch(false),
    };
    this.requestRender();
  }

  zoomOutToParentMap(syncServer = null) {
    const cur = this.getActiveMap();
    const parent = this.getParentBigMap(cur);
    if (!parent) return;
    const shouldSync = syncServer !== null ? syncServer : (this.isDM() && this.dmSyncParty);
    this.animateZoomToMap(parent.id, { direction: "out", syncServer: shouldSync });
  }

  returnToServerActiveMap() {
    const serverMap = this.getServerActiveMap();
    if (!serverMap) return;
    const cur = this.getActiveMap();
    if (cur && cur.id === serverMap.id) {
      this.localViewMapId = null;
      this.renderNavBreadcrumb();
      return;
    }
    const matchingPortal = (cur?.portals || []).find((p) => p.target_map_id === serverMap.id);
    this.animateZoomToMap(serverMap.id, {
      direction: matchingPortal ? "in" : "out",
      focusRect: matchingPortal || null,
      syncServer: false,
    });
  }

  focusOnToken(tokenId) {
    const tok = this.getMapTokens().find((t) => t.id === tokenId);
    if (!tok) return;
    this.selectedTokenId = tok.id;
    const rect = this.viewport.getBoundingClientRect();
    this.panX = rect.width / 2 - tok.x * this.zoom;
    this.panY = rect.height / 2 - tok.y * this.zoom;
    this.renderQuickbar();
    this.requestRender();
  }

  fitToScreen() {
    const map = this.getActiveMap();
    if (!map) return;
    const rect = this.viewport.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    const fit = this._computeFitCamera(map);
    this.zoom = fit.zoom;
    this.panX = fit.panX;
    this.panY = fit.panY;
    this.hasAutoFitMapId = map.id;
    this.requestRender();
  }

  screenToWorld(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: (clientX - rect.left - this.panX) / this.zoom,
      y: (clientY - rect.top - this.panY) / this.zoom,
    };
  }

  tokenRadius(token, map, overrideSize = null) {
    const grid = Number(map?.grid_size || 64);
    const sz = overrideSize || token.size || "medium";
    const scale = SIZE_SCALE_MAP[sz] || 1.0;
    return grid * scale * 0.44;
  }

  resizeHandlePos(token, map) {
    const r = this.tokenRadius(token, map);
    return { x: token.x + r * 0.78, y: token.y + r * 0.78 };
  }

  hitTestResizeHandle(wx, wy, map) {
    if (!this.canManageActiveMap(map) || !this.selectedTokenId) return null;
    const tok = this.getMapTokens().find((t) => t.id === this.selectedTokenId);
    if (!tok) return null;
    const hp = this.resizeHandlePos(tok, map);
    return Math.hypot(wx - hp.x, wy - hp.y) <= Math.max(14 / this.zoom, 12) + this._touchHitPad() ? tok : null;
  }

  hitTestToken(wx, wy, map) {
    const tokens = this.getMapTokens();
    const pad = 4 / this.zoom + this._touchHitPad();
    for (let i = tokens.length - 1; i >= 0; i--) {
      const t = tokens[i];
      if (Math.hypot(wx - t.x, wy - t.y) <= this.tokenRadius(t, map) + pad) {
        return t;
      }
    }
    return null;
  }

  hitTestChest(wx, wy) {
    const chests = this.getMapChests();
    const pad = 22 + this._touchHitPad();
    for (let i = chests.length - 1; i >= 0; i--) {
      const c = chests[i];
      if (Math.abs(wx - c.x) <= pad && Math.abs(wy - c.y) <= pad) return c;
    }
    return null;
  }

  hitTestMarker(wx, wy) {
    const markers = this.getMapMarkers();
    const hitR = Math.max(18, 20 / Math.max(0.6, this.zoom)) + this._touchHitPad();
    for (let i = markers.length - 1; i >= 0; i--) {
      const mk = markers[i];
      if (Math.hypot(wx - mk.x, wy - mk.y) <= hitR) return mk;
    }
    return null;
  }

  hitTestPortal(wx, wy, preferDoorsFirst = true) {
    const portals = this.getMapPortals();
    const doorHitR = Math.max(22, 24 / Math.max(0.6, this.zoom)) + this._touchHitPad();
    // Check point doors / hidden doors first so they win over large room_box rectangles
    if (preferDoorsFirst) {
      for (let i = portals.length - 1; i >= 0; i--) {
        const p = portals[i];
        if (p.kind !== "room_box") {
          if (Math.hypot(wx - p.x, wy - p.y) <= doorHitR) return p;
        }
      }
    }
    for (let i = portals.length - 1; i >= 0; i--) {
      const p = portals[i];
      if (p.kind === "room_box") {
        if (wx >= p.x && wx <= p.x + p.w && wy >= p.y && wy <= p.y + p.h) return p;
      } else {
        if (Math.hypot(wx - p.x, wy - p.y) <= doorHitR) return p;
      }
    }
    return null;
  }

  hitTestDecoration(wx, wy) {
    const decs = this.getMapDecorations();
    const pad = this._touchHitPad();
    for (let i = decs.length - 1; i >= 0; i--) {
      const d = decs[i];
      const rad = 24 * Number(d.scale || 1.0) + pad;
      if (Math.hypot(wx - d.x, wy - d.y) <= rad) return d;
    }
    return null;
  }

  hitTestAnnotation(wx, wy) {
    const anns = this.getMapAnnotations();
    for (let i = anns.length - 1; i >= 0; i--) {
      const a = anns[i];
      if (a.kind === "text") {
        const w = Math.max(60, (a.text || "").length * (a.font_size || 14) * 0.56 + 18);
        const h = (a.font_size || 14) + 14;
        if (wx >= a.x - w / 2 && wx <= a.x + w / 2 && wy >= a.y - h / 2 && wy <= a.y + h / 2) return a;
      } else if (a.kind === "box") {
        if (wx >= a.x && wx <= a.x + a.w && wy >= a.y && wy <= a.y + a.h) return a;
      } else if (Array.isArray(a.points) && a.points.length) {
        for (const pt of a.points) {
          if (Math.hypot(wx - pt[0], wy - pt[1]) <= 16) return a;
        }
      }
    }
    return null;
  }

  hitTestZone(wx, wy, map) {
    const zones = map?.zones || [];
    for (let i = zones.length - 1; i >= 0; i--) {
      const z = zones[i];
      if (wx >= z.x && wx <= z.x + z.w && wy >= z.y && wy <= z.y + z.h) return z;
    }
    return null;
  }

  sizeFromRadius(dist, map) {
    const grid = Number(map?.grid_size || 64);
    const scale = dist / (grid * 0.44);
    if (scale < 0.7) return "tiny";
    if (scale < 0.92) return "small";
    if (scale < 1.45) return "medium";
    if (scale < 2.45) return "large";
    if (scale < 3.45) return "huge";
    return "gargantuan";
  }

  // --- Pointer & Multi-Touch Events (Desktop LMB/RMB + Touch Pinch/Pan/Long-Press) ---

  _cancelLongPress() {
    if (this._longPress?.timerId) {
      clearTimeout(this._longPress.timerId);
    }
    this._longPress = null;
  }

  _cancelActiveCanvasInteractions() {
    this.panning = null;
    this.rmbDown = null;
    this.draggingToken = null;
    this.draggingChest = null;
    this.draggingMarker = null;
    this.draggingAnnotation = null;
    this.draggingDecoration = null;
    this.draggingPortal = null;
    this.resizingToken = null;
    this.resizingBox = null;
    this.fogPainting = false;
    this.pendingFogStroke = null;
    this.lastFogStamp = null;
    this.drawingFogBox = null;
    this.drawingFogCircle = null;
    this.noGoPainting = false;
    this.pendingNoGoStroke = null;
    this.lastNoGoStamp = null;
    this.drawingNoGoBox = null;
    this.drawingZone = null;
    this.drawingPortalBox = null;
    this.drawingAnnotation = null;
    this.viewport?.classList.remove("panning");
  }

  _hasActiveDrawTool(map) {
    if (!this.isDM() || !map) return false;
    return (
      this.noGoTool !== "off" ||
      this.portalDrawMode !== "off" ||
      this.zoneDrawMode ||
      this.annotationTool !== "off" ||
      (map.fog_enabled && this.fogTool !== "off")
    );
  }

  _onPointerDown(e) {
    const state = this.ctx.getState();
    const map = this.getActiveMap();
    if (!state || !map || state.map_hidden) return;
    this.hideContextMenu();

    this._lastPointerType = e.pointerType || "mouse";
    if (e.pointerType === "touch" && !this._isTouchMode) {
      this._isTouchMode = true;
      this.updateControlHintPill();
    }

    // Lock out player interactions when DM Master Control / Screen Mirror is active
    if (this.isMasterControlLockedForViewer()) {
      this._updateCursor(e);
      return;
    }

    const world = this.screenToWorld(e.clientX, e.clientY);
    this.hoverWorld = world;
    this._lastPointerClient = { x: e.clientX, y: e.clientY };

    // Multi-touch handling: 2 fingers = Pinch-to-Zoom + Two-Finger Pan (works even during DM paint tools & Pointer Mode!)
    const isPointerMode = this.isPointerModeForViewer();
    if (e.pointerType === "touch") {
      this._touchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this._touchPointers.size >= 2) {
        this._pointerTouchActive = false;
        this._cancelLongPress();
        this._cancelActiveCanvasInteractions();
        this._lastTouchTap = null;
        const pts = Array.from(this._touchPointers.values());
        const p1 = pts[0];
        const p2 = pts[1];
        const rect = this.canvas.getBoundingClientRect();
        const midX = (p1.x + p2.x) / 2;
        const midY = (p1.y + p2.y) / 2;
        this._pinchState = {
          startDist: Math.max(12, Math.hypot(p2.x - p1.x, p2.y - p1.y)),
          startZoom: this.zoom,
          worldMidX: (midX - rect.left - this.panX) / this.zoom,
          worldMidY: (midY - rect.top - this.panY) / this.zoom,
          zoomedOutTriggered: false,
        };
        this.requestRender();
        return;
      }

      if (isPointerMode) {
        this._pointerTouchActive = true;
        this._emitPointer(world, { active: true, pulse: true, force: true });
        this._updateCursor(e);
        return;
      }

      // Single-finger long-press (460ms stationary hold) opens Context Menu on touch devices!
      this._cancelLongPress();
      if (!this._hasActiveDrawTool(map)) {
        const lp = {
          pointerId: e.pointerId,
          startTs: performance.now(),
          clientX: e.clientX,
          clientY: e.clientY,
          worldX: world.x,
          worldY: world.y,
          fired: false,
          timerId: null,
        };
        lp.timerId = setTimeout(() => {
          if (this._longPress !== lp || this._pinchState) return;
          lp.fired = true;
          this._suppressNextTouchEnd = true;
          this._lastTouchTap = null;
          this._cancelActiveCanvasInteractions();
          try {
            navigator.vibrate?.(12);
          } catch {
            // ignore
          }
          this._openContextMenu(lp.clientX, lp.clientY, lp.worldX, lp.worldY, map);
        }, 460);
        this._longPress = lp;
        this.requestRender();
      }
    }

    // Right Mouse Button (RMB): supports BOTH RMB-drag pan AND quick RMB context menu!
    if (e.button === 2) {
      this.rmbDown = {
        clientX: e.clientX,
        clientY: e.clientY,
        worldX: world.x,
        worldY: world.y,
        origPanX: this.panX,
        origPanY: this.panY,
        moved: false,
      };
      this._updateCursor(e);
      return;
    }

    // Middle click, Alt+LMB, Ctrl+LMB (in ctrl_drag mode), or Space+LMB (in space_drag mode) -> pan immediately!
    const forceModifierPan =
      e.button === 1 ||
      e.altKey ||
      (this.controls.panMode === "ctrl_drag" && (e.ctrlKey || e.metaKey || this._keys.ctrl)) ||
      (this.controls.panMode === "space_drag" && this._keys.space);
    if (forceModifierPan) {
      this.panning = { startX: e.clientX, startY: e.clientY, origPanX: this.panX, origPanY: this.panY };
      this.viewport.classList.add("panning");
      this._updateCursor(e);
      return;
    }

    // Player Pointer Mode (Desktop): LMB pulses pointer on the map and blocks all other interactions!
    if (isPointerMode) {
      this._emitPointer(world, { active: true, pulse: true, force: true });
      this._updateCursor(e);
      return;
    }

    this.requestRender();

    // DM No-Go Zone Drawing Tools (Box, Brush, Erase)
    if (this.isDM() && this.noGoTool !== "off") {
      if (this.noGoTool === "box") {
        this.drawingNoGoBox = {
          startX: Math.max(0, Math.min(map.width, world.x)),
          startY: Math.max(0, Math.min(map.height, world.y)),
          curX: Math.max(0, Math.min(map.width, world.x)),
          curY: Math.max(0, Math.min(map.height, world.y)),
        };
        this._updateCursor(e);
        return;
      }
      if (this.noGoTool === "brush" || this.noGoTool === "erase") {
        this.noGoPainting = true;
        this.pendingNoGoStroke = {
          map_id: map.id,
          mode: this.noGoTool === "erase" ? "erase" : "block",
          shape: "path",
          r: this.noGoBrushRadius,
          points: [[Math.round(world.x), Math.round(world.y)]],
        };
        this.lastNoGoStamp = { x: world.x, y: world.y };
        this._updateCursor(e);
        return;
      }
    }

    // DM Portal / Crop Room Drawing Modes (LMB)
    if (this.isDM() && this.portalDrawMode !== "off") {
      if (this.portalDrawMode === "room_box" || this.portalDrawMode === "crop_room") {
        this.drawingPortalBox = {
          mode: this.portalDrawMode,
          startX: Math.max(0, Math.min(map.width, world.x)),
          startY: Math.max(0, Math.min(map.height, world.y)),
          curX: Math.max(0, Math.min(map.width, world.x)),
          curY: Math.max(0, Math.min(map.height, world.y)),
        };
        return;
      }
      if (this.portalDrawMode === "door" || this.portalDrawMode === "hidden_door") {
        const mode = this.portalDrawMode;
        this.setPortalDrawMode("off");
        this.openAddPortalModal(mode, world.x, world.y);
        return;
      }
    }

    // DM Draw Room Zone Mode (LMB drag)
    if (this.isDM() && this.zoneDrawMode) {
      this.drawingZone = { startX: world.x, startY: world.y, curX: world.x, curY: world.y };
      return;
    }

    // DM Map Annotation Drawing Modes
    if (this.isDM() && this.annotationTool !== "off") {
      if (this.annotationTool === "text") {
        this.openAddAnnotationModal(world.x, world.y);
        return;
      }
      if (this.annotationTool === "freehand") {
        this.drawingAnnotation = {
          kind: "freehand",
          points: [[Math.round(world.x), Math.round(world.y)]],
          color: this.annotationColor,
          above_fog: this.annotationAboveFog,
        };
        return;
      }
      if (this.annotationTool === "arrow") {
        this.drawingAnnotation = {
          kind: "arrow",
          points: [[Math.round(world.x), Math.round(world.y)], [Math.round(world.x), Math.round(world.y)]],
          color: this.annotationColor,
          above_fog: this.annotationAboveFog,
        };
        return;
      }
      if (this.annotationTool === "box") {
        this.drawingAnnotation = {
          kind: "box",
          startX: world.x,
          startY: world.y,
          curX: world.x,
          curY: world.y,
          color: this.annotationColor,
          above_fog: this.annotationAboveFog,
        };
        return;
      }
    }

    // DM Full Fog of War Tools (Brush, Box, Polygon, Circle)
    if (this.isDM() && map.fog_enabled && this.fogTool !== "off") {
      if (this.fogTool === "reveal" || this.fogTool === "hide") {
        this.fogPainting = true;
        this.pendingFogStroke = {
          map_id: map.id,
          mode: this.fogTool,
          shape: "path",
          r: this.fogBrushRadius,
          feather: this.fogBrushFeather,
          points: [[Math.round(world.x), Math.round(world.y)]],
        };
        this.lastFogStamp = { x: world.x, y: world.y };
        return;
      }
      if (this.fogTool === "reveal_box" || this.fogTool === "hide_box") {
        this.drawingFogBox = {
          mode: this.fogTool === "hide_box" ? "hide" : "reveal",
          startX: world.x,
          startY: world.y,
          curX: world.x,
          curY: world.y,
        };
        return;
      }
      if (this.fogTool === "reveal_circle" || this.fogTool === "hide_circle") {
        this.drawingFogCircle = {
          mode: this.fogTool === "hide_circle" ? "hide" : "reveal",
          cx: world.x,
          cy: world.y,
          r: 12,
        };
        return;
      }
      if (this.fogTool === "reveal_poly" || this.fogTool === "hide_poly") {
        // Click close to first vertex with 3+ points -> auto-close polygon!
        if (this.fogPolyPoints.length >= 3) {
          const [fx, fy] = this.fogPolyPoints[0];
          if (Math.hypot(world.x - fx, world.y - fy) <= Math.max(16, 18 / this.zoom)) {
            this.commitFogPolygon();
            return;
          }
        }
        this.fogPolyPoints.push([Math.round(world.x), Math.round(world.y)]);
        this._lastFogBarSig = "";
        this.renderFogSubbar();
        return;
      }
    }

    // v2.2.1 Encounter Builder Fog-Safe Map Cropper
    if (this._builderCropMode) {
      const cx = Math.max(0, Math.min(map.width, world.x));
      const cy = Math.max(0, Math.min(map.height, world.y));
      this._builderCropMode.drag = { startX: cx, startY: cy, curX: cx, curY: cy };
      this.requestRender();
      return;
    }

    // v2.2 Pre-Drawn Grid Aligner (1-Square Sizer Tool)
    if (this.gridAlignMode && this.isDM()) {
      this._gridAlignDrag = { startX: world.x, startY: world.y, curX: world.x, curY: world.y };
      this.requestRender();
      return;
    }

    // v2.2 Distance Ruler
    if (this.rulerMode) {
      this._rulerDrag = { startX: world.x, startY: world.y, curX: world.x, curY: world.y };
      this.requestRender();
      return;
    }

    // v2.2 Spell AoE Template Placement
    if (this.aoeTool !== "off") {
      this._aoeDrag = { startX: world.x, startY: world.y, curX: world.x, curY: world.y };
      this.requestRender();
      return;
    }

    // v2.2 Marquee Multi-Select Box
    if (this.selectBoxMode) {
      this._marqueeBox = { startX: world.x, startY: world.y, curX: world.x, curY: world.y };
      this.requestRender();
      return;
    }

    // DM Token Resize Handle
    const resizeTok = this.hitTestResizeHandle(world.x, world.y, map);
    if (resizeTok) {
      this.resizingToken = { tokenId: resizeTok.id, previewSize: resizeTok.size };
      this._updateCursor(e);
      return;
    }

    // DM Room Box / No-Go Rect Corner Resize Handle
    if (!this.lockProps || !this.isDM()) {
      const resizeBoxH = this.hitTestBoxResizeHandle(world.x, world.y, map);
      if (resizeBoxH) {
        this.resizingBox = { ...resizeBoxH };
        this._updateCursor(e);
        return;
      }
    }

    const canManage = this.canManageActiveMap(map);
    // Hit Room Marker (skipped when manager enables Lock Props so tokens on top always grab cleanly)
    const hitMk = (canManage && this.lockProps) ? null : this.hitTestMarker(world.x, world.y);
    if (hitMk) {
      if (canManage) {
        this.selectedMarkerId = hitMk.id;
        this.selectedChestId = null;
        this.selectedTokenId = null;
        this.selectedTokenIds.clear();
        this.selectedDecorationId = null;
        this.renderQuickbar();
      }
      this.draggingMarker = {
        markerId: hitMk.id,
        offsetX: world.x - hitMk.x,
        offsetY: world.y - hitMk.y,
        startX: hitMk.x,
        startY: hitMk.y,
        curX: hitMk.x,
        curY: hitMk.y,
        moved: false,
      };
      this._updateCursor(e);
      return;
    }

    // Hit Door / Hidden Door pin
    const hitDoor = (this.isDM() && this.lockProps) ? null : this.hitTestPortal(world.x, world.y, true);
    if (hitDoor && hitDoor.kind !== "room_box") {
      if (this.isDM()) {
        this.selectedPortalId = hitDoor.id;
        this.draggingPortal = {
          portalId: hitDoor.id,
          offsetX: world.x - hitDoor.x,
          offsetY: world.y - hitDoor.y,
          startX: hitDoor.x,
          startY: hitDoor.y,
          curX: hitDoor.x,
          curY: hitDoor.y,
          moved: false,
        };
        this._updateCursor(e);
        return;
      } else {
        this.activatePortal(hitDoor, map);
        return;
      }
    }

    // Hit Token (LMB — Shift+Click toggles multi-select!)
    const hitTok = this.hitTestToken(world.x, world.y, map);
    if (hitTok) {
      if (e.shiftKey) {
        if (this.selectedTokenIds.has(hitTok.id)) {
          this.selectedTokenIds.delete(hitTok.id);
          this.selectedTokenId = this.selectedTokenIds.size ? Array.from(this.selectedTokenIds).at(-1) : null;
        } else {
          if (this.selectedTokenId && !this.selectedTokenIds.has(this.selectedTokenId)) {
            this.selectedTokenIds.add(this.selectedTokenId);
          }
          this.selectedTokenIds.add(hitTok.id);
          this.selectedTokenId = hitTok.id;
        }
        this.selectedDecorationId = null;
        this.selectedChestId = null;
        this.selectedMarkerId = null;
        this.renderQuickbar();
        this.requestRender();
        return;
      }

      if (!this.selectedTokenIds.has(hitTok.id) || this.selectedTokenIds.size <= 1) {
        this.selectedTokenIds.clear();
        this.selectedTokenIds.add(hitTok.id);
      }
      this.selectedTokenId = hitTok.id;
      this.selectedDecorationId = null;
      this.selectedChestId = null;
      this.selectedMarkerId = null;
      this.selectedPortalId = null;
      this.selectedNoGoId = null;
      this.renderQuickbar();

      const groupOrigins = {};
      if (this.selectedTokenIds.size > 1) {
        for (const t of this.getMapTokens()) {
          if (this.selectedTokenIds.has(t.id) && (canManage || t.can_move)) {
            groupOrigins[t.id] = { x: t.x, y: t.y };
          }
        }
      }
      this.draggingToken = {
        tokenId: hitTok.id,
        offsetX: world.x - hitTok.x,
        offsetY: world.y - hitTok.y,
        startX: hitTok.x,
        startY: hitTok.y,
        curX: hitTok.x,
        curY: hitTok.y,
        groupOrigins: Object.keys(groupOrigins).length > 1 ? groupOrigins : null,
        moved: false,
      };
      this._updateCursor(e);
      return;
    }

    // Hit Chest (LMB: DM/owner selects/drags; Player clicks to inspect/loot!)
    const hitChest = this.hitTestChest(world.x, world.y);
    if (hitChest) {
      if (canManage) {
        this.selectedChestId = hitChest.id;
        this.selectedTokenId = null;
        this.selectedTokenIds.clear();
        this.selectedDecorationId = null;
        this.selectedMarkerId = null;
        this.renderQuickbar();
      }
      this.draggingChest = {
        chestId: hitChest.id,
        offsetX: world.x - hitChest.x,
        offsetY: world.y - hitChest.y,
        startX: hitChest.x,
        startY: hitChest.y,
        curX: hitChest.x,
        curY: hitChest.y,
        moved: false,
      };
      this._updateCursor(e);
      return;
    }

    // Hit Decoration / Annotation / Selectable Room Box or No-Go Rect (skipped when Lock Props is ON)
    if (canManage && !this.lockProps) {
      const hitDec = this.hitTestDecoration(world.x, world.y);
      if (hitDec) {
        this.selectedDecorationId = hitDec.id;
        this.selectedTokenId = null;
        this.selectedTokenIds.clear();
        this.selectedChestId = null;
        this.selectedMarkerId = null;
        this.selectedPortalId = null;
        this.selectedNoGoId = null;
        this.renderQuickbar();
        this.draggingDecoration = {
          decorationId: hitDec.id,
          offsetX: world.x - hitDec.x,
          offsetY: world.y - hitDec.y,
          startX: hitDec.x,
          startY: hitDec.y,
          curX: hitDec.x,
          curY: hitDec.y,
          moved: false,
        };
        this._updateCursor(e);
        return;
      }

      // Hit Text Annotation (can drag text annotations directly on canvas!)
      const hitAnn = this.hitTestAnnotation(world.x, world.y);
      if (hitAnn && hitAnn.kind === "text") {
        this.draggingAnnotation = {
          annotationId: hitAnn.id,
          offsetX: world.x - hitAnn.x,
          offsetY: world.y - hitAnn.y,
          startX: hitAnn.x,
          startY: hitAnn.y,
          curX: hitAnn.x,
          curY: hitAnn.y,
          moved: false,
        };
        this._updateCursor(e);
        return;
      }

      // Click a Room Interaction Box or No-Go Rect to select it (DM only — enables corner resize handles!)
      if (this.isDM()) {
        if (hitDoor && hitDoor.kind === "room_box") {
          this.selectedPortalId = hitDoor.id;
          this.selectedNoGoId = null;
          this.selectedTokenId = null;
          this.selectedTokenIds.clear();
          this.selectedDecorationId = null;
          this.selectedChestId = null;
          this.selectedMarkerId = null;
          this.renderQuickbar();
        } else {
          const hitNg = [...(map.no_go_strokes || [])]
            .reverse()
            .find((s) => s.shape === "rect" && s.mode !== "erase" && world.x >= s.x && world.x <= s.x + s.w && world.y >= s.y && world.y <= s.y + s.h);
          if (hitNg) {
            this.selectedNoGoId = hitNg.id;
            this.selectedPortalId = null;
            this.selectedTokenId = null;
            this.selectedTokenIds.clear();
            this.selectedDecorationId = null;
            this.selectedChestId = null;
            this.selectedMarkerId = null;
            this.renderQuickbar();
          } else {
            this.selectedPortalId = null;
            this.selectedNoGoId = null;
          }
        }
      }
    }

    // Shift+Drag on empty map -> marquee box multi-select!
    if (e.shiftKey) {
      this._marqueeBox = { startX: world.x, startY: world.y, curX: world.x, curY: world.y };
      this.requestRender();
      return;
    }

    // Empty map LMB -> deselect & pan (if allowed by user's pan control option!)
    const hadSelection = Boolean(this.selectedTokenId || this.selectedTokenIds.size || this.selectedDecorationId || this.selectedChestId || this.selectedMarkerId);
    this.selectedDecorationId = null;
    this.selectedChestId = null;
    this.selectedMarkerId = null;
    this.selectedTokenId = null;
    this.selectedTokenIds.clear();
    if (hadSelection) {
      this.renderQuickbar();
    }
    if (this._canPanOnLmbEmpty(e)) {
      this.panning = { startX: e.clientX, startY: e.clientY, origPanX: this.panX, origPanY: this.panY, pointerType: e.pointerType || "mouse" };
      this.viewport.classList.add("panning");
    }
    this._updateCursor(e);
  }

  _onPointerMove(e) {
    const map = this.getActiveMap();
    if (!map) return;

    if (e.pointerType === "touch" && this._touchPointers.has(e.pointerId)) {
      this._touchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      // Two-finger Pinch-to-Zoom & Pan anchored to exact finger midpoint
      if (this._pinchState && this._touchPointers.size >= 2) {
        const pts = Array.from(this._touchPointers.values());
        const p1 = pts[0];
        const p2 = pts[1];
        const rect = this.canvas.getBoundingClientRect();
        const curDist = Math.max(12, Math.hypot(p2.x - p1.x, p2.y - p1.y));
        const midX = (p1.x + p2.x) / 2;
        const midY = (p1.y + p2.y) / 2;
        const rawScale = curDist / this._pinchState.startDist;
        const sens = Math.max(0.25, Math.min(2.5, Number(this.controls.zoomSensitivity || 1)));
        const scale = Math.pow(rawScale, sens);
        const nextZoom = Math.max(0.2, Math.min(3.5, this._pinchState.startZoom * scale));

        this.zoom = nextZoom;
        this.panX = midX - rect.left - this._pinchState.worldMidX * this.zoom;
        this.panY = midY - rect.top - this._pinchState.worldMidY * this.zoom;

        // Pinching far out inside a linked Room returns smoothly to the Whole Map
        if (
          nextZoom <= 0.24 &&
          scale < 0.72 &&
          !this._pinchState.zoomedOutTriggered &&
          this.getParentBigMap(map) &&
          !this._camAnim
        ) {
          this._pinchState.zoomedOutTriggered = true;
          this.zoomOutToParentMap();
          return;
        }
        this._maybeBroadcastDMViewport(false);
        this.requestRender();
        return;
      }

      // Cancel long-press if finger starts dragging
      if (this._longPress && this._longPress.pointerId === e.pointerId) {
        if (Math.hypot(e.clientX - this._longPress.clientX, e.clientY - this._longPress.clientY) > 10) {
          this._cancelLongPress();
          this.requestRender();
        }
      }
    }

    const world = this.screenToWorld(e.clientX, e.clientY);
    this.hoverWorld = world;
    this._lastPointerClient = { x: e.clientX, y: e.clientY };

    if (this._builderCropMode?.drag && map) {
      this._builderCropMode.drag.curX = Math.max(0, Math.min(map.width, world.x));
      this._builderCropMode.drag.curY = Math.max(0, Math.min(map.height, world.y));
      this.requestRender();
      return;
    }
    if (this._gridAlignDrag) {
      this._gridAlignDrag.curX = world.x;
      this._gridAlignDrag.curY = world.y;
      this.requestRender();
      return;
    }
    if (this._rulerDrag) {
      this._rulerDrag.curX = world.x;
      this._rulerDrag.curY = world.y;
      this.requestRender();
      return;
    }
    if (this._aoeDrag) {
      this._aoeDrag.curX = world.x;
      this._aoeDrag.curY = world.y;
      this.requestRender();
      return;
    }
    if (this._marqueeBox) {
      this._marqueeBox.curX = world.x;
      this._marqueeBox.curY = world.y;
      this.requestRender();
      return;
    }

    if (this.rmbDown) {
      const dx = e.clientX - this.rmbDown.clientX;
      const dy = e.clientY - this.rmbDown.clientY;
      if (Math.hypot(dx, dy) > 6) {
        this.rmbDown.moved = true;
        this.viewport.classList.add("panning");
      }
      if (this.rmbDown.moved) {
        this.panX = this.rmbDown.origPanX + dx;
        this.panY = this.rmbDown.origPanY + dy;
        this._maybeBroadcastDMViewport(false);
        this.requestRender();
      }
      this._updateCursor(e);
      return;
    }

    if (this.panning) {
      this.panX = this.panning.origPanX + (e.clientX - this.panning.startX);
      this.panY = this.panning.origPanY + (e.clientY - this.panning.startY);
      this._maybeBroadcastDMViewport(false);
      this._updateCursor(e);
      this.requestRender();
      return;
    }

    // Player Pointer Mode: stream live cursor / 1-finger touch drag to the map and skip all other map interactions
    if (this.isPointerModeForViewer()) {
      const isTouchDrag = e.pointerType === "touch" && this._pointerTouchActive;
      const isMouseHover = e.pointerType !== "touch";
      if (isTouchDrag || isMouseHover) {
        const rect = this.canvas.getBoundingClientRect();
        const inside =
          e.clientX >= rect.left &&
          e.clientX <= rect.right &&
          e.clientY >= rect.top &&
          e.clientY <= rect.bottom;
        if (inside || isTouchDrag) {
          this._emitPointer(world, { active: true, pulse: false });
        }
      }
      this._updateCursor(e);
      return;
    }

    if (this.resizingBox) {
      const rb = this.resizingBox;
      const wx = Math.max(0, Math.min(map.width, world.x));
      const wy = Math.max(0, Math.min(map.height, world.y));
      const minSz = 24;
      const right = rb.x + rb.w;
      const bottom = rb.y + rb.h;
      if (rb.corner === "nw") {
        const nx = Math.min(right - minSz, wx);
        const ny = Math.min(bottom - minSz, wy);
        rb.w = right - nx;
        rb.h = bottom - ny;
        rb.x = nx;
        rb.y = ny;
      } else if (rb.corner === "ne") {
        const ny = Math.min(bottom - minSz, wy);
        rb.w = Math.max(minSz, wx - rb.x);
        rb.h = bottom - ny;
        rb.y = ny;
      } else if (rb.corner === "sw") {
        const nx = Math.min(right - minSz, wx);
        rb.w = right - nx;
        rb.x = nx;
        rb.h = Math.max(minSz, wy - rb.y);
      } else if (rb.corner === "se") {
        rb.w = Math.max(minSz, wx - rb.x);
        rb.h = Math.max(minSz, wy - rb.y);
      }
      this._updateCursor(e);
      this.requestRender();
      return;
    }

    if (this.drawingNoGoBox) {
      this.drawingNoGoBox.curX = Math.max(0, Math.min(map.width, world.x));
      this.drawingNoGoBox.curY = Math.max(0, Math.min(map.height, world.y));
      this._updateCursor(e);
      this.requestRender();
      return;
    }

    if (this.noGoPainting && this.pendingNoGoStroke && this.isDM() && (this.noGoTool === "brush" || this.noGoTool === "erase")) {
      if (!this.lastNoGoStamp || Math.hypot(world.x - this.lastNoGoStamp.x, world.y - this.lastNoGoStamp.y) >= Math.max(8, this.noGoBrushRadius * 0.28)) {
        this.lastNoGoStamp = { x: world.x, y: world.y };
        if (this.pendingNoGoStroke.points.length < 550) {
          this.pendingNoGoStroke.points.push([Math.round(world.x), Math.round(world.y)]);
        }
      }
      this._updateCursor(e);
      this.requestRender();
      return;
    }

    if (this.drawingPortalBox) {
      this.drawingPortalBox.curX = Math.max(0, Math.min(map.width, world.x));
      this.drawingPortalBox.curY = Math.max(0, Math.min(map.height, world.y));
      this.requestRender();
      return;
    }

    if (this.drawingZone) {
      this.drawingZone.curX = Math.max(0, Math.min(map.width, world.x));
      this.drawingZone.curY = Math.max(0, Math.min(map.height, world.y));
      this.requestRender();
      return;
    }

    if (this.drawingFogBox) {
      this.drawingFogBox.curX = Math.max(0, Math.min(map.width, world.x));
      this.drawingFogBox.curY = Math.max(0, Math.min(map.height, world.y));
      this.requestRender();
      return;
    }

    if (this.drawingFogCircle) {
      this.drawingFogCircle.r = Math.max(12, Math.min(600, Math.hypot(world.x - this.drawingFogCircle.cx, world.y - this.drawingFogCircle.cy)));
      this.requestRender();
      return;
    }

    if (this.drawingAnnotation) {
      if (this.drawingAnnotation.kind === "freehand") {
        const pts = this.drawingAnnotation.points;
        const last = pts[pts.length - 1];
        if (pts.length < 500 && Math.hypot(world.x - last[0], world.y - last[1]) >= 5) {
          pts.push([Math.round(world.x), Math.round(world.y)]);
        }
      } else if (this.drawingAnnotation.kind === "arrow") {
        this.drawingAnnotation.points[1] = [Math.round(world.x), Math.round(world.y)];
      } else if (this.drawingAnnotation.kind === "box") {
        this.drawingAnnotation.curX = world.x;
        this.drawingAnnotation.curY = world.y;
      }
      this.requestRender();
      return;
    }

    if (this.fogPainting && this.pendingFogStroke && this.isDM() && map.fog_enabled && (this.fogTool === "reveal" || this.fogTool === "hide")) {
      if (!this.lastFogStamp || Math.hypot(world.x - this.lastFogStamp.x, world.y - this.lastFogStamp.y) >= Math.max(12, this.fogBrushRadius * 0.28)) {
        this.lastFogStamp = { x: world.x, y: world.y };
        if (this.pendingFogStroke.points.length < 550) {
          this.pendingFogStroke.points.push([Math.round(world.x), Math.round(world.y)]);
        }
      }
      this.requestRender();
      return;
    }

    if (this.resizingToken) {
      const tok = this.getMapTokens().find((t) => t.id === this.resizingToken.tokenId);
      if (tok) {
        this.resizingToken.previewSize = this.sizeFromRadius(Math.hypot(world.x - tok.x, world.y - tok.y), map);
      }
      this._updateCursor(e);
      this.requestRender();
      return;
    }

    if (this.draggingPortal && this.isDM()) {
      const nx = Math.max(18, Math.min(map.width - 18, world.x - this.draggingPortal.offsetX));
      const ny = Math.max(18, Math.min(map.height - 18, world.y - this.draggingPortal.offsetY));
      if (Math.hypot(nx - this.draggingPortal.startX, ny - this.draggingPortal.startY) > 4) {
        this.draggingPortal.moved = true;
      }
      this.draggingPortal.curX = nx;
      this.draggingPortal.curY = ny;
      this._updateCursor(e);
      this.requestRender();
      return;
    }

    const canManage = this.canManageActiveMap(map);
    if (this.draggingDecoration && canManage) {
      const nx = Math.max(16, Math.min(map.width - 16, world.x - this.draggingDecoration.offsetX));
      const ny = Math.max(16, Math.min(map.height - 16, world.y - this.draggingDecoration.offsetY));
      if (Math.hypot(nx - this.draggingDecoration.startX, ny - this.draggingDecoration.startY) > 4) {
        this.draggingDecoration.moved = true;
      }
      this.draggingDecoration.curX = nx;
      this.draggingDecoration.curY = ny;
      this._updateCursor(e);
      this.requestRender();
      return;
    }

    if (this.draggingMarker && canManage) {
      const nx = Math.max(16, Math.min(map.width - 16, world.x - this.draggingMarker.offsetX));
      const ny = Math.max(16, Math.min(map.height - 16, world.y - this.draggingMarker.offsetY));
      if (Math.hypot(nx - this.draggingMarker.startX, ny - this.draggingMarker.startY) > 4) {
        this.draggingMarker.moved = true;
      }
      this.draggingMarker.curX = nx;
      this.draggingMarker.curY = ny;
      this._updateCursor(e);
      this.requestRender();
      return;
    }

    if (this.draggingAnnotation && canManage) {
      const nx = Math.max(20, Math.min(map.width - 20, world.x - this.draggingAnnotation.offsetX));
      const ny = Math.max(20, Math.min(map.height - 20, world.y - this.draggingAnnotation.offsetY));
      if (Math.hypot(nx - this.draggingAnnotation.startX, ny - this.draggingAnnotation.startY) > 4) {
        this.draggingAnnotation.moved = true;
      }
      this.draggingAnnotation.curX = nx;
      this.draggingAnnotation.curY = ny;
      this._updateCursor(e);
      this.requestRender();
      return;
    }

    if (this.draggingToken) {
      let nx = Math.max(12, Math.min(map.width - 12, world.x - this.draggingToken.offsetX));
      let ny = Math.max(12, Math.min(map.height - 12, world.y - this.draggingToken.offsetY));
      if (Math.hypot(nx - this.draggingToken.startX, ny - this.draggingToken.startY) > 4) {
        this.draggingToken.moved = true;
      }
      this.draggingToken.curX = nx;
      this.draggingToken.curY = ny;
      this._updateCursor(e);
      this.requestRender();
      return;
    }

    if (this.draggingChest && canManage) {
      let nx = Math.max(20, Math.min(map.width - 20, world.x - this.draggingChest.offsetX));
      let ny = Math.max(20, Math.min(map.height - 20, world.y - this.draggingChest.offsetY));
      if (Math.hypot(nx - this.draggingChest.startX, ny - this.draggingChest.startY) > 4) {
        this.draggingChest.moved = true;
      }
      this.draggingChest.curX = nx;
      this.draggingChest.curY = ny;
      this.requestRender();
    }

    // Re-render on plain hover only if brush reticle / live polygon preview is visible or portals/AoE edges are hover-highlighted
    const dm = this.isDM();
    if (
      (dm && (this.noGoTool === "brush" || this.noGoTool === "erase" || (map.fog_enabled && (this.fogTool === "reveal" || this.fogTool === "hide")) || this.fogPolyPoints.length > 0))
    ) {
      this.requestRender();
    } else if (!this.lowDetail && !this.isPopout && this.getMapPortals().length > 0) {
      const hitDoor = this.hitTestPortal(world.x, world.y, true);
      const hitId = hitDoor ? hitDoor.id : null;
      if (hitId !== this._lastHoverPortalId) {
        this._lastHoverPortalId = hitId;
        this.requestRender();
      }
    }

    if (!this.isPopout && !this.draggingToken && !this.panning && !this.resizingToken) {
      const hitEdge = this.hitTestAoEEdge(world.x, world.y, map);
      const nextAoeHover = hitEdge && this._canRemoveAoE(hitEdge) ? hitEdge.id : null;
      if (nextAoeHover !== this._hoveredAoEId) {
        this._hoveredAoEId = nextAoeHover;
        this.requestRender();
      }
    }

    // Canvas token hover full-name bubble for long (>10 char) token names
    if (!this.draggingToken && !this.panning && !this.resizingToken && !this.isPopout && e.target === this.canvas) {
      const hitTok = this.hitTestToken(world.x, world.y, map);
      const tokName = String(hitTok?.name ?? "").trim();
      if (hitTok && tokName.length > 10) {
        this._hoveredTokenId = hitTok.id;
        this.ctx.showNameHoverBubble?.(tokName, e.clientX, e.clientY - 14);
      } else if (this._hoveredTokenId) {
        this._hoveredTokenId = null;
        this.ctx.hideNameHoverBubble?.();
      }
    } else if (this._hoveredTokenId) {
      this._hoveredTokenId = null;
      this.ctx.hideNameHoverBubble?.();
    }

    this._updateCursor(e);
  }

  _onPointerCancel(e) {
    if (e.pointerType === "touch") {
      this._touchPointers.delete(e.pointerId);
      if (this._touchPointers.size < 2) {
        this._pinchState = null;
      }
      if (this._touchPointers.size === 0) {
        this._suppressNextTouchEnd = false;
        this._pointerTouchActive = false;
      }
    }
    this._cancelLongPress();
    this._cancelActiveCanvasInteractions();
    this._updateCursor(e);
    this.requestRender();
  }

  async _onPointerUp(e) {
    const map = this.getActiveMap();
    const state = this.ctx.getState();

    // Multi-touch release & long-press cleanup
    if (e.pointerType === "touch") {
      this._touchPointers.delete(e.pointerId);

      if (this._pinchState) {
        if (this._touchPointers.size < 2) {
          this._pinchState = null;
          this._maybeBroadcastDMViewport(true);
          if (this._touchPointers.size === 1) {
            this._suppressNextTouchEnd = true;
          }
        }
        this.requestRender();
        return;
      }

      if (this._pointerTouchActive) {
        if (this._touchPointers.size === 0) {
          this._pointerTouchActive = false;
        }
        this.requestRender();
        return;
      }

      if (this._longPress && this._longPress.pointerId === e.pointerId) {
        const fired = this._longPress.fired;
        this._cancelLongPress();
        this.requestRender();
        if (fired) {
          if (this._touchPointers.size === 0) this._suppressNextTouchEnd = false;
          return;
        }
      }

      if (this._suppressNextTouchEnd) {
        if (this._touchPointers.size === 0) this._suppressNextTouchEnd = false;
        return;
      }
    }

    // RMB release: if not dragged, open Context Menu (disabled during Pointer Mode & Master Control)!
    if (this.rmbDown) {
      const rmb = this.rmbDown;
      this.rmbDown = null;
      this.viewport.classList.remove("panning");
      if (rmb.moved) this._maybeBroadcastDMViewport(true);
      if (!rmb.moved && map && !this.isMasterControlLockedForViewer() && !this.isPointerModeForViewer()) {
        this._openContextMenu(e.clientX, e.clientY, rmb.worldX, rmb.worldY, map);
      }
      this._updateCursor(e);
      this.requestRender();
      return;
    }

    if (this.panning) {
      const panInfo = this.panning;
      this.panning = null;
      this.viewport.classList.remove("panning");
      this._maybeBroadcastDMViewport(true);

      // Clean double-tap detection on touchscreens (since touch-action: none suppresses browser dblclick)
      if (panInfo.pointerType === "touch" && Math.hypot(e.clientX - panInfo.startX, e.clientY - panInfo.startY) < 12) {
        const now = performance.now();
        const prev = this._lastTouchTap;
        if (prev && now - prev.ts < 340 && Math.hypot(e.clientX - prev.clientX, e.clientY - prev.clientY) < 32) {
          this._lastTouchTap = null;
          this._handleDoubleAction(e.clientX, e.clientY);
          return;
        }
        this._lastTouchTap = { ts: now, clientX: e.clientX, clientY: e.clientY };
      }
    }

    if (this._builderCropMode?.drag && map) {
      const mode = this._builderCropMode;
      const d = mode.drag;
      mode.drag = null;
      const rx = Math.min(d.startX, d.curX);
      const ry = Math.min(d.startY, d.curY);
      const rw = Math.abs(d.curX - d.startX);
      const rh = Math.abs(d.curY - d.startY);
      if (rw >= 40 && rh >= 40) {
        this._builderCropMode = null;
        this._updateCursor();
        this.requestRender();
        let captured = null;
        try {
          captured = await this.captureFoggedMapCrop(map, rx, ry, rw, rh);
        } catch (err) {
          console.error("Map crop capture failed:", err);
        }
        if (captured && typeof mode.onCapture === "function") {
          await mode.onCapture(captured);
        } else {
          this.ctx.showToast("Could not capture map crop. Ensure the map is visible and loaded.", "error");
        }
      } else {
        this.requestRender();
        this.ctx.showToast("Drag a larger box (at least 40×40 px) to crop.", "warning");
      }
      return;
    }

    if (this._gridAlignDrag && map) {
      const d = this._gridAlignDrag;
      this._gridAlignDrag = null;
      this.gridAlignMode = false;
      const x = Math.min(d.startX, d.curX);
      const y = Math.min(d.startY, d.curY);
      const w = Math.abs(d.curX - d.startX);
      const h = Math.abs(d.curY - d.startY);
      if (w >= 8 && h >= 8) {
        const cell = Math.max(8, Math.min(512, Math.round(((w + h) / 2) * 100) / 100));
        const ox = Math.round((((x % cell) + cell) % cell) * 100) / 100;
        const oy = Math.round((((y % cell) + cell) % cell) * 100) / 100;
        await this.ctx.sendAction("update_map", {
          map_id: map.id,
          grid_size: cell,
          grid_offset_x: ox,
          grid_offset_y: oy,
          grid_enabled: true,
        });
        this.ctx.showToast(`Grid aligned to ${cell}px (offset ${ox}, ${oy}).`, "success");
      } else {
        this.ctx.showToast("Drag across a full grid square to align.", "warning");
      }
      this.ctx.onToolModeChanged?.();
      this._updateCursor(e);
      this.requestRender();
      return;
    }

    if (this._rulerDrag) {
      this._rulerDrag = null;
      this.requestRender();
      return;
    }

    if (this._aoeDrag && map) {
      const ad = this._aoeDrag;
      this._aoeDrag = null;
      const dist = Math.hypot(ad.curX - ad.startX, ad.curY - ad.startY);
      const gs = Math.max(8, Number(map.grid_size || 64));
      const estFt = dist >= 18 ? Math.max(5, Math.min(180, Math.round((dist / gs) * 5 / 5) * 5)) : this.aoePresetFt;
      await this.ctx.sendAction("add_aoe_template", {
        map_id: map.id,
        shape: this.aoeTool,
        x: Math.round(ad.startX),
        y: Math.round(ad.startY),
        tx: Math.round(ad.curX),
        ty: Math.round(ad.curY),
        radius_ft: estFt,
        width_ft: 5,
        color: this.aoeColor,
      });
      this.aoeTool = "off";
      this.ctx.onToolModeChanged?.();
      this._updateCursor(e);
      this.requestRender();
      return;
    }

    if (this._marqueeBox && map) {
      const mb = this._marqueeBox;
      this._marqueeBox = null;
      const minX = Math.min(mb.startX, mb.curX);
      const maxX = Math.max(mb.startX, mb.curX);
      const minY = Math.min(mb.startY, mb.curY);
      const maxY = Math.max(mb.startY, mb.curY);
      this.selectedTokenIds.clear();
      if (maxX - minX >= 8 || maxY - minY >= 8) {
        for (const t of this.getMapTokens()) {
          if (t.x >= minX && t.x <= maxX && t.y >= minY && t.y <= maxY && (this.canManageActiveMap(map) || t.can_move)) {
            this.selectedTokenIds.add(t.id);
          }
        }
      }
      this.selectedTokenId = this.selectedTokenIds.size ? Array.from(this.selectedTokenIds).at(-1) : null;
      this.selectedDecorationId = null;
      this.selectedChestId = null;
      this.selectedMarkerId = null;
      if (this.selectBoxMode) {
        this.selectBoxMode = false;
        this.ctx.onToolModeChanged?.();
      }
      this.renderQuickbar();
      this._updateCursor(e);
      this.requestRender();
      return;
    }

    if (this.resizingBox && map) {
      const rb = this.resizingBox;
      this.resizingBox = null;
      if (rb.kind === "portal") {
        await this.ctx.sendAction("update_map_portal", {
          map_id: map.id,
          portal_id: rb.id,
          x: Math.round(rb.x),
          y: Math.round(rb.y),
          w: Math.round(rb.w),
          h: Math.round(rb.h),
        });
      } else if (rb.kind === "nogo") {
        await this.ctx.sendAction("no_go_stroke", {
          map_id: map.id,
          op: "update_rect",
          stroke_id: rb.id,
          x: Math.round(rb.x),
          y: Math.round(rb.y),
          w: Math.round(rb.w),
          h: Math.round(rb.h),
        });
      }
      this._updateCursor(e);
      return;
    }

    if (this.drawingNoGoBox && map) {
      const nb = this.drawingNoGoBox;
      this.drawingNoGoBox = null;
      const x = Math.round(Math.min(nb.startX, nb.curX));
      const y = Math.round(Math.min(nb.startY, nb.curY));
      const w = Math.round(Math.abs(nb.curX - nb.startX));
      const h = Math.round(Math.abs(nb.curY - nb.startY));
      if (w >= 12 && h >= 12) {
        await this.ctx.sendAction("no_go_stroke", {
          map_id: map.id,
          op: "stroke",
          mode: "block",
          shape: "rect",
          x,
          y,
          w,
          h,
        });
      }
      this._updateCursor(e);
      return;
    }

    if (this.noGoPainting) {
      this.noGoPainting = false;
      this.lastNoGoStamp = null;
      const stroke = this.pendingNoGoStroke;
      this.pendingNoGoStroke = null;
      if (stroke && stroke.points.length > 0) {
        await this.ctx.sendAction("no_go_stroke", {
          map_id: stroke.map_id,
          op: "stroke",
          mode: stroke.mode,
          shape: "path",
          r: stroke.r,
          points: stroke.points,
        });
      }
      this._updateCursor(e);
      return;
    }

    if (this.drawingPortalBox && map) {
      const pb = this.drawingPortalBox;
      this.drawingPortalBox = null;
      const x = Math.round(Math.min(pb.startX, pb.curX));
      const y = Math.round(Math.min(pb.startY, pb.curY));
      const w = Math.round(Math.abs(pb.curX - pb.startX));
      const h = Math.round(Math.abs(pb.curY - pb.startY));
      if (w >= 32 && h >= 32) {
        this.setPortalDrawMode("off");
        if (pb.mode === "crop_room") {
          this.openCropRoomModal(map, x, y, w, h);
        } else {
          this.openAddPortalModal("room_box", x, y, w, h);
        }
      }
      return;
    }

    if (this.drawingFogBox && map) {
      const fb = this.drawingFogBox;
      this.drawingFogBox = null;
      const x = Math.round(Math.min(fb.startX, fb.curX));
      const y = Math.round(Math.min(fb.startY, fb.curY));
      const w = Math.round(Math.abs(fb.curX - fb.startX));
      const h = Math.round(Math.abs(fb.curY - fb.startY));
      if (w >= 10 && h >= 10) {
        await this.ctx.sendAction("fog_stroke", {
          map_id: map.id,
          op: "stroke",
          mode: fb.mode,
          shape: "rect",
          x,
          y,
          w,
          h,
          feather: this.fogBrushFeather,
        });
      }
      return;
    }

    if (this.drawingFogCircle && map) {
      const fc = this.drawingFogCircle;
      this.drawingFogCircle = null;
      if (fc.r >= 14) {
        await this.ctx.sendAction("fog_stroke", {
          map_id: map.id,
          op: "stroke",
          mode: fc.mode,
          shape: "circle",
          x: Math.round(fc.cx),
          y: Math.round(fc.cy),
          r: Math.round(fc.r),
          feather: this.fogBrushFeather,
        });
      }
      return;
    }

    if (this.drawingAnnotation && map) {
      const da = this.drawingAnnotation;
      this.drawingAnnotation = null;
      if (da.kind === "freehand" && da.points.length >= 2) {
        await this.ctx.sendAction("add_map_annotation", {
          map_id: map.id,
          kind: "freehand",
          points: da.points,
          color: da.color,
          above_fog: da.above_fog,
        });
      } else if (da.kind === "arrow" && Math.hypot(da.points[1][0] - da.points[0][0], da.points[1][1] - da.points[0][1]) >= 14) {
        await this.ctx.sendAction("add_map_annotation", {
          map_id: map.id,
          kind: "arrow",
          points: da.points,
          color: da.color,
          above_fog: da.above_fog,
        });
      } else if (da.kind === "box") {
        const x = Math.round(Math.min(da.startX, da.curX));
        const y = Math.round(Math.min(da.startY, da.curY));
        const w = Math.round(Math.abs(da.curX - da.startX));
        const h = Math.round(Math.abs(da.curY - da.startY));
        if (w >= 14 && h >= 14) {
          await this.ctx.sendAction("add_map_annotation", {
            map_id: map.id,
            kind: "box",
            x,
            y,
            w,
            h,
            color: da.color,
            above_fog: da.above_fog,
          });
        }
      }
      return;
    }

    if (this.fogPainting) {
      this.fogPainting = false;
      this.lastFogStamp = null;
      const stroke = this.pendingFogStroke;
      this.pendingFogStroke = null;
      if (stroke && stroke.points.length > 0) {
        await this.ctx.sendAction("fog_stroke", {
          map_id: stroke.map_id,
          op: "stroke",
          mode: stroke.mode,
          shape: "path",
          r: stroke.r,
          feather: stroke.feather ?? this.fogBrushFeather,
          points: stroke.points,
        });
      }
    }

    if (this.drawingZone) {
      const dz = this.drawingZone;
      this.drawingZone = null;
      const x = Math.round(Math.min(dz.startX, dz.curX));
      const y = Math.round(Math.min(dz.startY, dz.curY));
      const w = Math.round(Math.abs(dz.curX - dz.startX));
      const h = Math.round(Math.abs(dz.curY - dz.startY));
      if (w >= 40 && h >= 40 && map) {
        this.setZoneDrawMode(false);
        this.openNameZoneModal(map.id, x, y, w, h);
      }
      return;
    }

    if (this.resizingToken) {
      const { tokenId, previewSize } = this.resizingToken;
      this.resizingToken = null;
      await this.ctx.sendAction("update_token", { token_id: tokenId, size: previewSize });
      this._updateCursor(e);
      return;
    }

    if (this.draggingPortal && map) {
      const dp = this.draggingPortal;
      this.draggingPortal = null;
      if (dp.moved && this.isDM()) {
        await this.ctx.sendAction("update_map_portal", {
          map_id: map.id,
          portal_id: dp.portalId,
          x: Math.round(dp.curX),
          y: Math.round(dp.curY),
        });
      }
      this._updateCursor(e);
      return;
    }

    if (this.draggingDecoration && map) {
      const dd = this.draggingDecoration;
      this.draggingDecoration = null;
      if (dd.moved && this.canManageActiveMap(map)) {
        await this.ctx.sendAction("update_map_decoration", {
          map_id: map.id,
          decoration_id: dd.decorationId,
          x: Math.round(dd.curX),
          y: Math.round(dd.curY),
        });
      }
      this._updateCursor(e);
      return;
    }

    if (this.draggingMarker && map) {
      const dm = this.draggingMarker;
      this.draggingMarker = null;
      const mk = this.getMapMarkers().find((m) => m.id === dm.markerId);
      if (!dm.moved && mk) {
        this.openMarkerQuickModal(mk);
        return;
      }
      if (dm.moved && this.canManageActiveMap(map)) {
        await this.ctx.sendAction("update_map_marker", {
          map_id: map.id,
          marker_id: dm.markerId,
          x: Math.round(dm.curX),
          y: Math.round(dm.curY),
        });
      }
      this._updateCursor(e);
      return;
    }

    if (this.draggingAnnotation && map) {
      const da = this.draggingAnnotation;
      this.draggingAnnotation = null;
      if (da.moved && this.canManageActiveMap(map)) {
        await this.ctx.sendAction("update_map_annotation", {
          map_id: map.id,
          annotation_id: da.annotationId,
          x: Math.round(da.curX),
          y: Math.round(da.curY),
        });
      }
      this._updateCursor(e);
      return;
    }

    if (this.draggingChest) {
      const dc = this.draggingChest;
      this.draggingChest = null;
      const chest = this.getMapChests().find((c) => c.id === dc.chestId);
      if (!dc.moved && chest) {
        this.openChestModal(chest);
        return;
      }
      if (dc.moved && this.canManageActiveMap(map)) {
        await this.ctx.sendAction("move_chest", { chest_id: dc.chestId, x: Math.round(dc.curX), y: Math.round(dc.curY) });
      }
      this._updateCursor(e);
      return;
    }

    if (this.draggingToken) {
      const drag = this.draggingToken;
      this.draggingToken = null;
      const tok = this.getMapTokens().find((t) => t.id === drag.tokenId);

      // LMB Click own character token -> slide open Character Sheet side panel!
      if (!drag.moved) {
        if (tok && tok.owner_player_id) {
          const isMine = !this.isDM() && tok.owner_player_id === state?.viewer?.player_id;
          if (isMine) {
            this.ctx.openPanel("sheet", { playerId: tok.owner_player_id });
          }
        }
        this._updateCursor(e);
        return;
      }

      if (!map) return;
      let fx = drag.curX;
      let fy = drag.curY;
      if (map.grid_enabled && map.snap_to_grid && tok) {
        const g = Number(map.grid_size || 64);
        const ox = Number(map.grid_offset_x || 0);
        const oy = Number(map.grid_offset_y || 0);
        const scale = SIZE_SCALE_MAP[tok.size] || 1.0;
        const isEvenCells = Math.round(scale) % 2 === 0 && scale >= 2;
        if (isEvenCells) {
          fx = Math.round((fx - ox) / g) * g + ox;
          fy = Math.round((fy - oy) / g) * g + oy;
        } else {
          fx = Math.floor((fx - ox) / g) * g + g / 2 + ox;
          fy = Math.floor((fy - oy) / g) * g + g / 2 + oy;
        }
      }

      // Client-side No-Go Zone check for players (server also enforces!)
      if (!this.canManageActiveMap(map) && this.isPointInNoGoZone(map, fx, fy)) {
        this._noGoBumpFlashTs = performance.now();
        this.ctx.showToast("Out of bounds — you cannot place your token in a No-Go Zone.", "warning");
        this._updateCursor(e);
        this.requestRender();
        return;
      }

      if (drag.groupOrigins) {
        const dx = fx - drag.startX;
        const dy = fy - drag.startY;
        const moves = Object.entries(drag.groupOrigins).map(([tid, orig]) => ({
          token_id: tid,
          x: Math.round(orig.x + dx),
          y: Math.round(orig.y + dy),
        }));
        await this.ctx.sendAction("batch_move_tokens", { moves });
      } else {
        await this.ctx.sendAction("move_token", { token_id: drag.tokenId, x: Math.round(fx), y: Math.round(fy) });
      }
      this._updateCursor(e);
    }
    this.requestRender();
  }

  _onWheel(e) {
    const map = this.getActiveMap();
    if (!map) return;
    e.preventDefault();

    // Lock player scroll zoom when DM Master Control is active
    if (this.isMasterControlLockedForViewer()) return;

    const dm = this.isDM();
    const scrollUp = e.deltaY < 0;

    // In Fog of War or No-Go Brush editing mode, scroll wheel adjusts brush size instead of zooming!
    if (dm && this.controls.fogScrollBrushSize !== false && !e.ctrlKey && !e.shiftKey) {
      if (map.fog_enabled && this.fogTool !== "off") {
        const delta = scrollUp ? 10 : -10;
        this.fogBrushRadius = Math.max(20, Math.min(260, this.fogBrushRadius + delta));
        this.syncFogSlidersFromExternal();
        this._brushHudMsg = { text: `Fog Brush Size: ${this.fogBrushRadius}px`, untilTs: performance.now() + 1100 };
        this.requestRender();
        return;
      }
      if (this.noGoTool === "brush" || this.noGoTool === "erase") {
        const delta = scrollUp ? 8 : -8;
        this.noGoBrushRadius = Math.max(14, Math.min(200, this.noGoBrushRadius + delta));
        const nr = this.fogSubbar?.querySelector("#nogo-brush-range");
        const nl = this.fogSubbar?.querySelector("#nogo-size-val");
        if (nr) nr.value = String(this.noGoBrushRadius);
        if (nl) nl.textContent = String(this.noGoBrushRadius);
        this._brushHudMsg = { text: `No-Go Brush Size: ${this.noGoBrushRadius}px`, untilTs: performance.now() + 1100 };
        this.requestRender();
        return;
      }
    }

    // Ctrl+Scroll Zoom Mode: plain scroll pans the map cleanly!
    if (this.controls.zoomMode === "ctrl_scroll" && !e.ctrlKey && !e.metaKey) {
      if (e.shiftKey) {
        this.panX -= e.deltaY * 0.7;
      } else {
        this.panX -= e.deltaX * 0.7;
        this.panY -= e.deltaY * 0.7;
      }
      this._maybeBroadcastDMViewport(false);
      this.requestRender();
      return;
    }

    const rect = this.canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const wx = (mx - this.panX) / this.zoom;
    const wy = (my - this.panY) / this.zoom;
    let zoomingOut = e.deltaY > 0;
    if (this.controls.invertZoom) zoomingOut = !zoomingOut;

    const baseStep = this.controls.zoomSpeed === "slow" ? 0.07 : this.controls.zoomSpeed === "fast" ? 0.2 : 0.12;
    const sens = Math.max(0.25, Math.min(2.5, Number(this.controls.zoomSensitivity || 1)));
    const speedStep = baseStep * sens;
    const factor = zoomingOut ? 1 / (1 + speedStep) : 1 + speedStep;
    const nextZoom = Math.max(0.2, Math.min(3.5, this.zoom * factor));

    // Smoothly zoom out to the Whole Big Map if user scrolls all the way out inside a linked Room!
    if (!this.isPointerModeForViewer() && zoomingOut && this.zoom <= 0.28 && this.getParentBigMap(map) && !this._camAnim) {
      this._wheelZoomOutTicks += 1;
      if (this._wheelZoomOutTicks >= 2) {
        this._wheelZoomOutTicks = 0;
        this.zoomOutToParentMap();
        return;
      }
    } else {
      this._wheelZoomOutTicks = 0;
    }

    this.zoom = nextZoom;
    this.panX = mx - wx * this.zoom;
    this.panY = my - wy * this.zoom;
    this._maybeBroadcastDMViewport(false);
    this.requestRender();
  }

  _onDblClick(e) {
    this._handleDoubleAction(e.clientX, e.clientY);
  }

  _handleDoubleAction(clientX, clientY) {
    const map = this.getActiveMap();
    if (!map || this.ctx.getState()?.map_hidden || this.isMasterControlLockedForViewer()) return;

    const world = this.screenToWorld(clientX, clientY);
    if (this.isPointerModeForViewer()) {
      this._emitPointer(world, { active: true, pulse: true, force: true });
      return;
    }

    // Double-click / double-tap finishes an active Fog Polygon!
    if (this.isDM() && map.fog_enabled && (this.fogTool === "reveal_poly" || this.fogTool === "hide_poly")) {
      if (this.fogPolyPoints.length >= 3) this.commitFogPolygon();
      return;
    }
    if (this.isDM() && ((map.fog_enabled && this.fogTool !== "off") || this.zoneDrawMode || this.annotationTool !== "off" || this.portalDrawMode !== "off" || this.noGoTool !== "off")) return;

    // Double-click / double-tap on an Interaction Box, Door, or Hidden Door -> Smooth Zoom-In into Linked Room!
    const portal = this.hitTestPortal(world.x, world.y, true);
    if (portal) {
      this.activatePortal(portal, map);
      return;
    }

    this.ctx.sendAction("map_ping", { x: world.x, y: world.y, map_id: map.id });
  }

  activatePortal(portal, sourceMap = null) {
    const map = sourceMap || this.getActiveMap();
    const state = this.ctx.getState();
    if (!portal || !map || !state || this.isMasterControlLockedForViewer()) return;

    const focusRect =
      portal.kind === "room_box"
        ? { x: portal.x, y: portal.y, w: portal.w, h: portal.h }
        : { x: portal.x - 90, y: portal.y - 70, w: 180, h: 140 };

    if (this.isDM()) {
      if (!portal.target_map_id) {
        this.openEditPortalModal(portal, map);
        return;
      }
      this.animateZoomToMap(portal.target_map_id, {
        direction: "in",
        focusRect,
        syncServer: this.dmSyncParty,
        portalId: portal.id,
        sourceMapId: map.id,
      });
      return;
    }

    // Player: if target room is already unlocked (after first DM approval) OR is the party's current active room, zoom in freely!
    const targetInState = portal.target_map_id && (state.maps || []).some((m) => m.id === portal.target_map_id);
    if (
      portal.target_map_id &&
      targetInState &&
      (portal.target_unlocked || (portal.target_map_id === state.active_map_id && map.id !== state.active_map_id))
    ) {
      this.ctx.sendAction("enter_portal", { map_id: map.id, portal_id: portal.id });
      this.animateZoomToMap(portal.target_map_id, { direction: "in", focusRect, syncServer: false });
      return;
    }

    // First-time room entry, locked door, or unopened hidden door -> Ask DM for approval!
    this.openPlayerPortalModal(portal, map);
  }

  openPlayerPortalModal(portal, map) {
    const state = this.ctx.getState();
    const isHiddenUnopened = portal.kind === "hidden_door" && !portal.opened;
    const isLocked = !!portal.locked;
    const title = isHiddenUnopened
      ? "Suspicious Wall / Hidden Door"
      : isLocked
      ? `${portal.label || "Door"} (Locked)`
      : portal.label || "Room Entrance";
    const desc = isHiddenUnopened
      ? "You notice faint seams along the masonry — there may be a hidden door here. Ask the Dungeon Master if it opens?"
      : isLocked
      ? "This door appears locked. Ask the Dungeon Master to unlock and open it?"
      : "Ask the Dungeon Master to move the party through this entrance?";

    this.ctx.openModal(
      title,
      `<div class="form-stack">
        <p style="margin:0; color:var(--text-secondary); font-size:13px;">${esc(desc)}</p>
        <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:4px;">
          <button type="button" class="btn" id="modal-cancel">Cancel</button>
          <button type="button" class="btn btn-primary" id="btn-ask-open-portal">
            ${isHiddenUnopened ? "Ask DM to Open Hidden Door" : isLocked ? "Ask DM to Unlock" : "Ask DM to Enter Room"}
          </button>
        </div>
      </div>`,
      (root) => {
        root.querySelector("#modal-cancel").addEventListener("click", () => this.ctx.closeModal());
        root.querySelector("#btn-ask-open-portal").addEventListener("click", async () => {
          const res = await this.ctx.sendAction("enter_portal", { map_id: map.id, portal_id: portal.id });
          if (res && res.can_request_approval && res.approval_hint) {
            await this.ctx.sendAction("request_approval", res.approval_hint);
            this.ctx.showToast("Request sent to the Dungeon Master!", "info");
          } else if (res && res.ok) {
            this.ctx.showToast("Entered room!", "success");
          }
          this.ctx.closeModal();
        });
      }
    );
  }

  _stampFog(x, y, map) {
    this.lastFogStamp = { x, y };
    this.ctx.sendAction("fog_stroke", {
      map_id: map.id, op: "stroke", mode: this.fogTool, shape: "circle", x: Math.round(x), y: Math.round(y), r: this.fogBrushRadius, feather: this.fogBrushFeather,
    });
  }

  _isEnemyBarVisibleToPlayers(tok, state) {
    if (tok.hp_bar_visible === true) return true;
    if (tok.hp_bar_visible === false) return false;
    const gm = state?.settings?.enemy_hp_visibility || "status";
    return gm === "bar" || gm === "exact";
  }

  // --- RMB Context Menu ---

  hideContextMenu() {
    this.ctxMenu?.classList.add("hidden");
  }

  _showContextMenuAt(clientX, clientY, header, items) {
    if (!this.ctxMenu) return;
    this.ctxMenu.innerHTML = `<div class="ctx-header">${esc(header)}</div>`;
    for (const item of items) {
      if (item === "---") {
        const sep = document.createElement("div");
        sep.className = "ctx-sep";
        this.ctxMenu.appendChild(sep);
        continue;
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `ctx-item${item.danger ? " danger" : ""}`;
      btn.innerHTML = `<span>${esc(item.label)}</span>${item.hint ? `<span style="font-size:11px; color:var(--text-muted);">${esc(item.hint)}</span>` : ""}`;
      btn.addEventListener("click", () => {
        this.hideContextMenu();
        item.onClick();
      });
      this.ctxMenu.appendChild(btn);
    }

    this.ctxMenu.classList.remove("hidden");
    const bottomSafe = window.innerWidth <= 768 ? 72 : 12;
    this.ctxMenu.style.maxHeight = `${Math.max(180, window.innerHeight - bottomSafe - 24)}px`;
    const rect = this.ctxMenu.getBoundingClientRect();
    const left = Math.min(window.innerWidth - rect.width - 12, Math.max(10, clientX));
    const top = Math.min(window.innerHeight - rect.height - bottomSafe, Math.max(10, clientY));
    this.ctxMenu.style.left = `${left}px`;
    this.ctxMenu.style.top = `${top}px`;
  }

  _openContextMenu(clientX, clientY, wx, wy, map) {
    const dm = this.isDM();
    const state = this.ctx.getState();
    const isEB = Boolean(state.viewer?.permissions?.is_encounter_builder);
    const canManage = this.canManageActiveMap(map);
    const hasMapAoe = (state?.aoe_templates || []).some((a) => a.map_id === map.id);

    // 0. Right-click on Room Marker
    const mk = this.hitTestMarker(wx, wy);
    if (mk) {
      if (canManage) {
        const items = [
          ...(dm && mk.linked_room_id && mk.linked_room_type !== "none"
            ? [{ label: mk.linked_room_type === "saved_room" ? `Load Room: ${mk.linked_room_name}` : `Toggle Room: ${mk.linked_room_name}`, hint: "Linked", onClick: () => this.triggerMarkerLinkedRoom(mk) }]
            : []),
          ...(dm
            ? [{ label: mk.above_fog ? "Move Under Fog of War" : "Show Above Fog of War", hint: "Fog", onClick: () => this.ctx.sendAction("update_map_marker", { map_id: map.id, marker_id: mk.id, above_fog: !mk.above_fog }) }]
            : []),
          { label: mk.hidden ? "Reveal Marker to Players" : "Hide Marker from Players", onClick: () => this.ctx.sendAction("update_map_marker", { map_id: map.id, marker_id: mk.id, hidden: !mk.hidden }) },
          ...(dm ? [{ label: "Duplicate Marker (Adjacent)", onClick: () => this.ctx.sendAction("duplicate_map_marker", { map_id: map.id, marker_id: mk.id }) }] : []),
          { label: "Ping & Recenter Players Here", hint: "Show", onClick: () => this.ctx.sendAction("map_ping", { x: mk.x, y: mk.y, map_id: map.id, recenter: true }) },
          { label: "Edit Marker", onClick: () => this.openEditMarkerModal(mk) },
          "---",
          { label: "Delete Marker", danger: true, onClick: () => this.ctx.sendAction("delete_map_marker", { map_id: map.id, marker_id: mk.id }) },
        ];
        this._showContextMenuAt(clientX, clientY, `Marker: ${mk.label}`, items);
      } else {
        this._showContextMenuAt(clientX, clientY, mk.label, [
          { label: "Ping Marker", onClick: () => this.ctx.sendAction("map_ping", { x: mk.x, y: mk.y, map_id: map.id }) },
        ]);
      }
      return;
    }

    // 0b. Right-click on Door / Hidden Door pin
    const doorPin = this.hitTestPortal(wx, wy, true);
    if (doorPin && doorPin.kind !== "room_box") {
      if (dm) {
        const target = (state.maps || []).find((m) => m.id === doorPin.target_map_id);
        const items = [
          ...(target ? [{ label: `Enter Room: ${target.name}`, hint: "Zoom In", onClick: () => this.activatePortal(doorPin, map) }] : []),
          ...(doorPin.kind === "hidden_door"
            ? [{ label: doorPin.opened ? "Close & Conceal Hidden Door" : "Open & Reveal Hidden Door", onClick: () => this.ctx.sendAction("update_map_portal", { map_id: map.id, portal_id: doorPin.id, opened: !doorPin.opened, discovered: !doorPin.opened }) }]
            : []),
          { label: doorPin.locked ? "Unlock Door" : "Lock Door", onClick: () => this.ctx.sendAction("update_map_portal", { map_id: map.id, portal_id: doorPin.id, locked: !doorPin.locked }) },
          { label: doorPin.above_fog ? "Hide Under Fog of War" : "Show Above Fog of War", onClick: () => this.ctx.sendAction("update_map_portal", { map_id: map.id, portal_id: doorPin.id, above_fog: !doorPin.above_fog }) },
          { label: "Ping & Recenter Players Here", hint: "Show", onClick: () => this.ctx.sendAction("map_ping", { x: doorPin.x, y: doorPin.y, map_id: map.id, recenter: true }) },
          { label: "Edit Door / Link Room", onClick: () => this.openEditPortalModal(doorPin, map) },
          "---",
          { label: "Delete Door", danger: true, onClick: () => this.ctx.sendAction("delete_map_portal", { map_id: map.id, portal_id: doorPin.id }) },
        ];
        this._showContextMenuAt(clientX, clientY, `${doorPin.kind === "hidden_door" ? "Hidden Door" : "Door"}: ${doorPin.label}`, items);
      } else {
        this._showContextMenuAt(clientX, clientY, doorPin.label || "Door", [
          { label: doorPin.kind === "hidden_door" && !doorPin.opened ? "Ask DM to Open Hidden Door" : "Inspect / Enter Door", onClick: () => this.openPlayerPortalModal(doorPin, map) },
        ]);
      }
      return;
    }

    // 1. Right-click on Token
    const tok = this.hitTestToken(wx, wy, map);
    if (tok) {
      this.selectedTokenId = tok.id;
      if (!this.selectedTokenIds.has(tok.id)) {
        this.selectedTokenIds.clear();
        this.selectedTokenIds.add(tok.id);
      }
      this.renderQuickbar();
      if (canManage) {
        const barShown = tok.faction === "enemy" ? this._isEnemyBarVisibleToPlayers(tok, state) : true;
        const canDeleteTok = tok.faction !== "player" || map?.map_kind === "builder_encounter";
        const items = [
          { label: "Damage −5 HP", hint: "HP", onClick: () => this.ctx.sendAction("update_token", { token_id: tok.id, hp_delta: -5 }) },
          { label: "Heal +5 HP", hint: "HP", onClick: () => this.ctx.sendAction("update_token", { token_id: tok.id, hp_delta: 5 }) },
          { label: "Status Effects…", hint: `${(tok.conditions || []).length || "Fire/Ice/Poison"}`, onClick: () => this.openStatusEffectsModal(tok) },
          { label: "Ping & Recenter Players Here", hint: "Show", onClick: () => this.ctx.sendAction("map_ping", { x: tok.x, y: tok.y, map_id: map.id, recenter: true }) },
          "---",
          { label: "Resize → Medium (1×)", onClick: () => this.ctx.sendAction("update_token", { token_id: tok.id, size: "medium" }) },
          { label: "Resize → Large (2×)", onClick: () => this.ctx.sendAction("update_token", { token_id: tok.id, size: "large" }) },
          { label: "Resize → Huge (3×)", onClick: () => this.ctx.sendAction("update_token", { token_id: tok.id, size: "huge" }) },
          "---",
          { label: tok.hidden ? "Reveal to Players" : "Hide from Players", onClick: () => this.ctx.sendAction("update_token", { token_id: tok.id, hidden: !tok.hidden }) },
          ...(tok.faction === "enemy"
            ? [{ label: barShown ? "Hide HP Bar from Players" : "Reveal HP Bar to Players", hint: "Players", onClick: () => this.ctx.sendAction("update_token", { token_id: tok.id, hp_bar_visible: !barShown }) }]
            : []),
          {
            label: "Roll into Initiative",
            onClick: () => {
              this.ctx.sendAction("initiative_submit", { token_id: tok.id, name: tok.name, faction: tok.faction, player_id: tok.owner_player_id || null, source: "digital", hidden: !!tok.hidden });
              if (!state.settings.initiative_enabled) this.ctx.sendAction("initiative_toggle", { enabled: true });
            },
          },
          ...(tok.owner_player_id ? [{ label: "Open Character Sheet", onClick: () => this.ctx.openPanel("sheet", { playerId: tok.owner_player_id }) }] : []),
          { label: "Edit Token Details", onClick: () => this.openEditTokenModal(tok) },
          ...(tok.faction !== "player"
            ? [
                ...(dm
                  ? [
                      {
                        label: "Save to Compendium",
                        hint: "Bestiary",
                        onClick: async () => {
                          const r = await this.ctx.sendAction("save_map_entity_to_compendium", { entity_type: "token", entity_id: tok.id });
                          if (r?.ok) this.ctx.showToast(`Saved "${r.name || tok.name}" to Enemy Compendium!`, "success");
                        },
                      },
                    ]
                  : []),
                { label: "Duplicate (Adjacent)", onClick: () => this.ctx.sendAction("duplicate_token", { token_id: tok.id }) },
              ]
            : []),
          ...(canDeleteTok
            ? [
                "---",
                { label: tok.faction === "player" ? "Remove Player from Encounter" : "Delete Token", danger: true, onClick: () => { this.ctx.sendAction("delete_token", { token_id: tok.id }); this.selectedTokenId = null; this.selectedTokenIds.clear(); this.renderQuickbar(); } },
              ]
            : []),
        ];
        this._showContextMenuAt(clientX, clientY, `${tok.name} (${tok.size})`, items);
      } else {
        const isMyTok = tok.owner_player_id && tok.owner_player_id === state.viewer?.player_id;
        const canRemoveLiveEnemy = isEB && map?.map_kind === "builder_encounter" && tok.faction === "enemy";
        const showSheetOpt = tok.owner_player_id && (!isEB || isMyTok);
        const items = [
          ...(showSheetOpt ? [{ label: isMyTok ? "Edit My Character Sheet" : "Inspect Sheet", onClick: () => this.ctx.openPanel("sheet", { playerId: tok.owner_player_id }) }] : []),
          ...(isMyTok ? [{ label: "Status Effects…", hint: "Fire/Ice/Poison", onClick: () => this.openStatusEffectsModal(tok) }] : []),
          { label: "Ping Location", onClick: () => this.ctx.sendAction("map_ping", { x: tok.x, y: tok.y, map_id: map.id }) },
          ...(canRemoveLiveEnemy ? ["---", { label: "Remove Monster", danger: true, onClick: () => { this.ctx.sendAction("builder_live_remove_token", { token_id: tok.id }); this.selectedTokenId = null; this.renderQuickbar(); } }] : []),
          ...(!tok.can_move ? [{ label: "Ask DM to Move Token", onClick: () => this.ctx.sendAction("request_approval", { action_type: "update_player_permissions", summary: `Allow moving ${tok.name}`, payload: { player_id: state.viewer?.player_id, permissions: { controlled_token_ids: [...(state.viewer?.permissions?.controlled_token_ids || []), tok.id] } } }) }] : []),
        ];
        this._showContextMenuAt(clientX, clientY, tok.name, items);
      }
      return;
    }

    // 2. Right-click on Chest
    const chest = this.hitTestChest(wx, wy);
    if (chest) {
      const items = [
        { label: "Inspect / Open Chest", onClick: () => this.openChestModal(chest) },
        { label: "Loot All → Bag of Holding", onClick: () => this.ctx.sendAction("loot_chest", { chest_id: chest.id, to_type: "shared", to_id: "bag_of_holding" }) },
        ...(canManage
          ? [
              "---",
              { label: chest.locked ? "Unlock Chest" : "Lock Chest", onClick: () => this.ctx.sendAction("update_chest", { chest_id: chest.id, locked: !chest.locked }) },
              { label: chest.hidden ? "Reveal Chest" : "Hide Chest", onClick: () => this.ctx.sendAction("update_chest", { chest_id: chest.id, hidden: !chest.hidden }) },
              ...(dm
                ? [
                    {
                      label: "Save Loot to Compendium",
                      hint: "Items",
                      onClick: async () => {
                        const r = await this.ctx.sendAction("save_map_entity_to_compendium", { entity_type: "chest", entity_id: chest.id });
                        if (r?.ok) this.ctx.showToast(`Saved ${r.saved_count || 0} item(s) to Item Compendium!`, "success");
                      },
                    },
                  ]
                : []),
              { label: "Duplicate (Adjacent)", onClick: () => this.ctx.sendAction("duplicate_chest", { chest_id: chest.id }) },
              { label: "Ping & Recenter Players Here", hint: "Show", onClick: () => this.ctx.sendAction("map_ping", { x: chest.x, y: chest.y, map_id: map.id, recenter: true }) },
              { label: "Delete Chest", danger: true, onClick: () => { this.ctx.sendAction("delete_chest", { chest_id: chest.id }); this.selectedChestId = null; this.renderQuickbar(); } },
            ]
          : []),
      ];
      this._showContextMenuAt(clientX, clientY, chest.name, items);
      return;
    }

    // 2a. Right-click on Decoration (DM or active encounter owner)
    const dec = canManage ? this.hitTestDecoration(wx, wy) : null;
    if (canManage && dec) {
      const meta = DECORATION_CATALOG.find((c) => c.kind === dec.kind);
      this._showContextMenuAt(clientX, clientY, `Prop: ${dec.label || meta?.name || dec.kind}`, [
        { label: "Rotate +45°", hint: "R", onClick: () => this.ctx.sendAction("update_map_decoration", { map_id: map.id, decoration_id: dec.id, rotation: (Number(dec.rotation || 0) + 45) % 360 }) },
        { label: "Rotate +90°", onClick: () => this.ctx.sendAction("update_map_decoration", { map_id: map.id, decoration_id: dec.id, rotation: (Number(dec.rotation || 0) + 90) % 360 }) },
        "---",
        { label: "Scale Smaller (0.75×)", onClick: () => this.ctx.sendAction("update_map_decoration", { map_id: map.id, decoration_id: dec.id, scale: Math.max(0.5, Number(dec.scale || 1) - 0.25) }) },
        { label: "Scale Larger (+0.25×)", onClick: () => this.ctx.sendAction("update_map_decoration", { map_id: map.id, decoration_id: dec.id, scale: Math.min(3.0, Number(dec.scale || 1) + 0.25) }) },
        { label: dec.hidden ? "Reveal to Players" : "Hide from Players", onClick: () => this.ctx.sendAction("update_map_decoration", { map_id: map.id, decoration_id: dec.id, hidden: !dec.hidden }) },
        "---",
        ...(dm
          ? [
              {
                label: "Save to Compendium",
                hint: "Props",
                onClick: async () => {
                  const r = await this.ctx.sendAction("save_map_entity_to_compendium", { entity_type: "decoration", map_id: map.id, entity_id: dec.id });
                  if (r?.ok) this.ctx.showToast(`Saved "${dec.label || meta?.name || dec.kind}" to Saved Props!`, "success");
                },
              },
            ]
          : []),
        { label: "Duplicate (Adjacent)", onClick: () => this.ctx.sendAction("duplicate_map_decoration", { map_id: map.id, decoration_id: dec.id }) },
        { label: "Ping & Recenter Players Here", hint: "Show", onClick: () => this.ctx.sendAction("map_ping", { x: dec.x, y: dec.y, map_id: map.id, recenter: true }) },
        "---",
        { label: "Delete Decoration", danger: true, onClick: () => { this.ctx.sendAction("delete_map_decoration", { map_id: map.id, decoration_id: dec.id }); this.selectedDecorationId = null; this.renderQuickbar(); } },
      ]);
      return;
    }

    // 2a2. Right-click on the EDGE of a Spell AoE Template (DM, creator, or Encounter Builder)
    const hitAoe = this.hitTestAoEEdge(wx, wy, map);
    if (hitAoe && this._canRemoveAoE(hitAoe, state)) {
      this._showContextMenuAt(clientX, clientY, `AoE: ${hitAoe.shape} (${hitAoe.radius_ft} ft)`, [
        { label: "Remove This AoE", danger: true, onClick: () => this.ctx.sendAction("delete_aoe_template", { template_id: hitAoe.id }) },
        ...(dm || isEB ? [{ label: "Remove All AoE", danger: true, onClick: () => this.ctx.sendAction("clear_aoe_templates", { map_id: map.id }) }] : []),
      ]);
      return;
    }

    // 2b. Right-click on Annotation (DM or active encounter owner; no Fog toggle for non-DM)
    const ann = canManage ? this.hitTestAnnotation(wx, wy) : null;
    if (canManage && ann) {
      this._showContextMenuAt(clientX, clientY, ann.text ? `Note: ${ann.text.slice(0, 24)}` : `Annotation (${ann.kind})`, [
        ...(dm
          ? [{ label: ann.above_fog ? "Obstruct Under Fog of War" : "Always Show Over Fog of War", hint: "Fog", onClick: () => this.ctx.sendAction("update_map_annotation", { map_id: map.id, annotation_id: ann.id, above_fog: !ann.above_fog }) }]
          : []),
        { label: ann.hidden ? "Reveal to Players" : "Hide from Players", onClick: () => this.ctx.sendAction("update_map_annotation", { map_id: map.id, annotation_id: ann.id, hidden: !ann.hidden }) },
        "---",
        { label: "Delete Annotation", danger: true, onClick: () => this.ctx.sendAction("delete_map_annotation", { map_id: map.id, annotation_id: ann.id }) },
      ]);
      return;
    }

    // 2c. Right-click on Room Interaction Box
    const roomBox = this.hitTestPortal(wx, wy, false);
    if (roomBox && roomBox.kind === "room_box") {
      if (dm) {
        const target = (state.maps || []).find((m) => m.id === roomBox.target_map_id);
        this._showContextMenuAt(clientX, clientY, `Room Box: ${roomBox.label}`, [
          ...(target ? [{ label: `Zoom Into Room: ${target.name}`, hint: "Dbl-Click", onClick: () => this.activatePortal(roomBox, map) }] : []),
          { label: "Edit / Link Room", onClick: () => this.openEditPortalModal(roomBox, map) },
          ...(!target ? [{ label: "Crop This Box into New Room", hint: "PNG", onClick: () => this.openCropRoomModal(map, roomBox.x, roomBox.y, roomBox.w, roomBox.h, roomBox.id) }] : []),
          { label: roomBox.above_fog ? "Hide Box Under Fog" : "Show Box Above Fog", onClick: () => this.ctx.sendAction("update_map_portal", { map_id: map.id, portal_id: roomBox.id, above_fog: !roomBox.above_fog }) },
          { label: "Ping & Recenter Players Here", hint: "Show", onClick: () => this.ctx.sendAction("map_ping", { x: roomBox.x + roomBox.w / 2, y: roomBox.y + roomBox.h / 2, map_id: map.id, recenter: true }) },
          "---",
          { label: "Delete Interaction Box", danger: true, onClick: () => this.ctx.sendAction("delete_map_portal", { map_id: map.id, portal_id: roomBox.id }) },
        ]);
      } else {
        this._showContextMenuAt(clientX, clientY, roomBox.label || "Room", [
          { label: "Enter / Ask DM to Enter Room", onClick: () => this.activatePortal(roomBox, map) },
        ]);
      }
      return;
    }

    // 3. Right-click on Pre-Assigned Room Zone (DM)
    const zone = dm ? this.hitTestZone(wx, wy, map) : null;
    if (dm && zone) {
      this._showContextMenuAt(clientX, clientY, `Room: ${zone.name}`, [
        {
          label: zone.revealed ? "Close / Hide Room" : "Open Room for Everyone",
          hint: "1-Click",
          onClick: () => this.ctx.sendAction("update_map_zone", { map_id: map.id, zone_id: zone.id, revealed: !zone.revealed }),
        },
        "---",
        { label: "Place Room Marker Linked Here", onClick: () => this.openAddMarkerModal(wx, wy, "zone", zone.id, zone.name) },
        { label: "Add Map Annotation Here", onClick: () => this.openAddAnnotationModal(wx, wy) },
        "---",
        { label: "Add Red Enemy Here", onClick: () => this.openAddTokenModal("enemy", wx, wy) },
        { label: "Add Blue Ally Here", onClick: () => this.openAddTokenModal("ally", wx, wy) },
        { label: "Place Chest Here", onClick: () => this.openAddChestModal(wx, wy) },
        { label: "Ping Location", onClick: () => this.ctx.sendAction("map_ping", { x: wx, y: wy, map_id: map.id }) },
        { label: "Ping & Recenter Players Here", hint: "Show", onClick: () => this.ctx.sendAction("map_ping", { x: wx, y: wy, map_id: map.id, recenter: true }) },
        "---",
        { label: "Delete Room Zone", danger: true, onClick: () => this.ctx.sendAction("delete_map_zone", { map_id: map.id, zone_id: zone.id }) },
      ]);
      return;
    }

    // 4. Right-click on Empty Map
    if (dm) {
      const parentMap = this.getParentBigMap(map);
      this._showContextMenuAt(clientX, clientY, map.name, [
        { label: "Ping & Show Players (Recenter Camera)", hint: "Show", onClick: () => this.ctx.sendAction("map_ping", { x: wx, y: wy, map_id: map.id, recenter: true }) },
        { label: "Ping Location", onClick: () => this.ctx.sendAction("map_ping", { x: wx, y: wy, map_id: map.id }) },
        "---",
        { label: "Add Red Enemy Here", onClick: () => this.openAddTokenModal("enemy", wx, wy) },
        { label: "Add Blue Ally Here", onClick: () => this.openAddTokenModal("ally", wx, wy) },
        { label: "Place Treasure Chest Here", onClick: () => this.openAddChestModal(wx, wy) },
        "---",
        { label: "Crop New Room from Map", hint: "Drag", onClick: () => this.setPortalDrawMode("crop_room") },
        { label: "Draw Room Interaction Box", hint: "Drag", onClick: () => this.setPortalDrawMode("room_box") },
        { label: "Place Linked Door Here", onClick: () => this.openAddPortalModal("door", wx, wy) },
        { label: "Place Hidden Door Here", onClick: () => this.openAddPortalModal("hidden_door", wx, wy) },
        "---",
        { label: "Place Room-Linked Marker Here", onClick: () => this.openAddMarkerModal(wx, wy) },
        { label: "Add Text Annotation Here", onClick: () => this.openAddAnnotationModal(wx, wy) },
        ...(hasMapAoe ? [{ label: "Remove All AoE Templates", danger: true, onClick: () => this.ctx.sendAction("clear_aoe_templates", { map_id: map.id }) }] : []),
        ...(parentMap ? [{ label: `↑ Zoom Out to ${parentMap.name}`, onClick: () => this.zoomOutToParentMap() }] : []),
        "---",
        { label: "Fit Map to Screen", hint: "F", onClick: () => this.fitToScreen() },
      ]);
    } else if (canManage) {
      this._showContextMenuAt(clientX, clientY, `${map.name} (Encounter Owner)`, [
        { label: "Ping & Show Players (Recenter Camera)", hint: "Show", onClick: () => this.ctx.sendAction("map_ping", { x: wx, y: wy, map_id: map.id, recenter: true }) },
        { label: "Ping Location", onClick: () => this.ctx.sendAction("map_ping", { x: wx, y: wy, map_id: map.id }) },
        "---",
        { label: "Add Red Enemy Here", onClick: () => this.openAddTokenModal("enemy", wx, wy) },
        { label: "Add Blue Ally Here", onClick: () => this.openAddTokenModal("ally", wx, wy) },
        { label: "Place Treasure Chest Here", onClick: () => this.openAddChestModal(wx, wy) },
        { label: "Add Text Annotation Here", onClick: () => this.openAddAnnotationModal(wx, wy) },
        ...(hasMapAoe ? ["---", { label: "Remove All AoE Templates", danger: true, onClick: () => this.ctx.sendAction("clear_aoe_templates", { map_id: map.id }) }] : []),
        "---",
        { label: "Fit Map to Screen", hint: "F", onClick: () => this.fitToScreen() },
      ]);
    } else {
      const parentMap = this.getParentBigMap(map);
      this._showContextMenuAt(clientX, clientY, map.name, [
        ...(parentMap ? [{ label: `↑ Zoom Out to ${parentMap.name}`, onClick: () => this.zoomOutToParentMap(false) }] : []),
        ...(this.localViewMapId ? [{ label: "↩ Back to Current Room", onClick: () => this.returnToServerActiveMap() }] : []),
        { label: "Ping Here", onClick: () => this.ctx.sendAction("map_ping", { x: wx, y: wy, map_id: map.id }) },
        ...(isEB && hasMapAoe ? [{ label: "Remove All AoE Templates", danger: true, onClick: () => this.ctx.sendAction("clear_aoe_templates", { map_id: map.id }) }] : []),
        { label: "Fit Map to Screen", onClick: () => this.fitToScreen() },
      ]);
    }
  }

  // --- UI Bars & Breadcrumb HUD ---

  syncUI() {
    const state = this.ctx.getState();
    if (!state) return;

    // If the DM switched the live server active map, automatically follow it for players & synced DMs
    if (this._lastServerMapId && state.active_map_id && state.active_map_id !== this._lastServerMapId) {
      if (!this.isDM() || this.dmSyncParty) {
        this.localViewMapId = null;
      }
    }
    this._lastServerMapId = state.active_map_id || null;

    // Apply or clear DM Master Control screen mirror viewport
    if (this.isMasterControlLockedForViewer() && state.dm_viewport) {
      this.applyMirroredViewport(state.dm_viewport);
    } else if (!state.settings?.master_control_active) {
      this._mirrorTarget = null;
    }

    // In Pointer Mode, keep players strictly locked onto the active map with no lingering selections/context menus
    if (this.isPointerModeForViewer()) {
      this.localViewMapId = null;
      this.selectedTokenId = null;
      this.selectedDecorationId = null;
      this.hideContextMenu();
    }

    const map = this.getActiveMap();
    if (map && this.hasAutoFitMapId !== map.id && !this._camAnim) {
      requestAnimationFrame(() => {
        this.resizeCanvas();
        this.fitToScreen();
        if (this.isDM() && state.settings?.master_control_active) {
          this._maybeBroadcastDMViewport(true);
        }
      });
    }
    this.hiddenOverlay.classList.toggle("hidden", !state.map_hidden);
    if (this.isPopout) {
      this._updateCursor();
      this.requestRender();
      return;
    }
    this.renderNavBreadcrumb();
    this.renderFogSubbar();
    this.renderQuickbar();
    this.updateControlHintPill();
    this._updateCursor();
    this.requestRender();
  }

  renderNavBreadcrumb() {
    if (!this.navBreadcrumb) return;
    const state = this.ctx.getState();
    const map = this.getActiveMap();
    const serverMap = this.getServerActiveMap();
    const isPopout = document.body.classList.contains("popout-mode");

    if (!state || !map || isPopout) {
      if (this._lastNavSig !== "hidden") {
        this._lastNavSig = "hidden";
        this.navBreadcrumb.classList.add("hidden");
      }
      return;
    }

    const dm = this.isDM();
    const parent = this.getParentBigMap(map);
    const isPeekingDifferent = Boolean(serverMap && serverMap.id !== map.id);
    const showForPlayer = Boolean(parent || isPeekingDifferent);

    if (!dm && !showForPlayer) {
      if (this._lastNavSig !== "hidden") {
        this._lastNavSig = "hidden";
        this.navBreadcrumb.classList.add("hidden");
      }
      return;
    }

    const sig = `${dm}|${map.id}|${map.name}|${map.map_kind || "world"}|${parent?.id || ""}|${parent?.name || ""}|${serverMap?.id || ""}|${serverMap?.name || ""}|${this.dmSyncParty}|${!!map.fog_enabled}`;
    if (sig === this._lastNavSig) return;
    this._lastNavSig = sig;

    this.navBreadcrumb.classList.remove("hidden");
    const kindLabel = map.map_kind === "room" ? "Room" : "Whole Map";

    if (!dm) {
      this.navBreadcrumb.innerHTML = `
        <span class="badge">${esc(kindLabel)}</span>
        <span>${parent ? `${esc(parent.name)} ▸ ` : ""}${esc(map.name)}</span>
        ${parent ? `<button id="btn-nav-zoom-parent" class="btn btn-xs btn-pill" type="button" data-help="Zoom all the way out to view the Whole Map (only showing areas cleared of Fog of War).">↑ Whole Map</button>` : ""}
        ${isPeekingDifferent && serverMap ? `<button id="btn-nav-back-party" class="btn btn-primary btn-xs btn-pill" type="button" data-help="Zoom smoothly back into the active room where your party is located.">↩ Back to ${esc(serverMap.name)}</button>` : ""}
      `;
    } else {
      this.navBreadcrumb.innerHTML = `
        <span class="badge ${map.map_kind === "room" ? "badge-accent" : ""}">${esc(kindLabel)}</span>
        <span>${parent ? `${esc(parent.name)} ▸ ` : ""}${esc(map.name)}</span>
        <span class="badge" data-help="Each Big Map and each Room keeps its own independent Fog of War.">${map.fog_enabled ? "Fog: On" : "Fog: Off"}</span>
        ${parent ? `<button id="btn-nav-zoom-parent" class="btn btn-xs btn-pill" type="button" data-help="Smoothly zoom out to the parent Whole Map (or scroll wheel all the way out).">↑ Whole Map</button>` : ""}
        <button id="btn-nav-sync-toggle" class="btn btn-xs btn-pill btn-toggle ${this.dmSyncParty ? "active" : ""}" type="button" data-help="Sync Party: double-clicking rooms moves everyone. DM Peek: browse rooms &amp; maps privately without moving players.">${this.dmSyncParty ? "Sync Party" : "DM Peek"}</button>
        ${isPeekingDifferent ? `<button id="btn-nav-pull-party" class="btn btn-primary btn-xs btn-pill" type="button" data-help="Switch all connected players onto the map you are currently inspecting.">Pull Party Here</button>` : ""}
        ${isPeekingDifferent && serverMap ? `<button id="btn-nav-back-party" class="btn btn-ghost btn-xs btn-pill" type="button" data-help="Return your view to where the party currently is.">Party: ${esc(serverMap.name)}</button>` : ""}
      `;
    }

    this.navBreadcrumb.querySelector("#btn-nav-zoom-parent")?.addEventListener("click", () => {
      this.zoomOutToParentMap(dm ? this.dmSyncParty : false);
    });
    this.navBreadcrumb.querySelector("#btn-nav-back-party")?.addEventListener("click", () => {
      this.returnToServerActiveMap();
    });
    this.navBreadcrumb.querySelector("#btn-nav-sync-toggle")?.addEventListener("click", () => {
      this.dmSyncParty = !this.dmSyncParty;
      this._lastNavSig = "";
      this.renderNavBreadcrumb();
      this.ctx.showToast(
        this.dmSyncParty ? "Sync Party ON — entering rooms switches all players." : "DM Peek ON — double-click rooms privately without moving players.",
        "info"
      );
    });
    this.navBreadcrumb.querySelector("#btn-nav-pull-party")?.addEventListener("click", async () => {
      this.localViewMapId = null;
      await this.ctx.sendAction("select_map", { map_id: map.id });
      this._lastNavSig = "";
      this.renderNavBreadcrumb();
      this.ctx.showToast(`Switched all players to "${map.name}"!`, "success");
    });
  }

  focusToken(tokenId) {
    const map = this.getActiveMap();
    const tok = this.getMapTokens().find((t) => t.id === tokenId);
    if (!map || !tok) return;
    this.selectedTokenId = tok.id;
    const rect = this.viewport.getBoundingClientRect();
    this.panX = rect.width / 2 - tok.x * this.zoom;
    this.panY = rect.height / 2 - tok.y * this.zoom;
    this._lastQuickbarSig = "";
    this.renderQuickbar();
  }

  renderFogSubbar() {
    const map = this.getActiveMap();
    const dm = this.isDM();
    const isPopout = document.body.classList.contains("popout-mode");
    const sig = !dm || !map || isPopout
      ? "hidden"
      : this.noGoTool !== "off"
      ? `nogo:${map.id}:${this.noGoTool}:${(map.no_go_strokes || []).length}`
      : this.portalDrawMode !== "off"
      ? `portal:${this.portalDrawMode}`
      : this.zoneDrawMode
      ? "zone-draw"
      : this.annotationTool !== "off"
      ? `ann:${this.annotationTool}:${this.annotationAboveFog}`
      : !map.fog_enabled
      ? "fog-off"
      : `fog:${map.id}:${this.fogTool}:${this.fogPolyPoints.length}`;

    if (sig === this._lastFogBarSig) return;
    this._lastFogBarSig = sig;

    if (!dm || !map || isPopout) {
      this.fogSubbar.classList.add("hidden");
      this.viewport.classList.remove("fog-painting", "zone-drawing");
      return;
    }

    if (this.noGoTool !== "off") {
      this.fogSubbar.classList.remove("hidden");
      this.viewport.classList.add("fog-painting");
      this.fogSubbar.innerHTML = `
        <span style="color:#fca5a5;">No-Go Zones:</span>
        <button class="btn btn-xs btn-pill btn-toggle ${this.noGoTool === "box" ? "active" : ""}" data-ng-tool="box" data-help="Drag a rectangle to mark an out-of-bounds area where players cannot drop tokens." type="button">Box +</button>
        <button class="btn btn-xs btn-pill btn-toggle ${this.noGoTool === "brush" ? "active" : ""}" data-ng-tool="brush" data-help="Paint freehand out-of-bounds No-Go areas (scroll wheel resizes brush)." type="button">Brush +</button>
        <button class="btn btn-xs btn-pill btn-toggle ${this.noGoTool === "erase" ? "active" : ""}" data-ng-tool="erase" data-help="Erase parts of No-Go Zones to carve doorways or paths." type="button">Erase −</button>
        <label style="display:inline-flex; align-items:center; gap:4px; color:var(--text-secondary);" data-help="Adjust No-Go Zone brush size (or use mouse scroll wheel).">
          <span>Size</span>
          <input id="nogo-brush-range" type="range" min="14" max="200" value="${this.noGoBrushRadius}" style="width:58px;" />
          <span id="nogo-size-val" class="mono" style="min-width:24px; font-size:11px; color:var(--text-muted);">${this.noGoBrushRadius}</span>
        </label>
        <button id="btn-ng-undo" class="btn btn-xs btn-pill" type="button">Undo</button>
        <button id="btn-ng-clear" class="btn btn-danger-ghost btn-xs btn-pill" type="button">Clear</button>
        <button id="btn-ng-done" class="btn btn-primary btn-xs btn-pill" type="button">Done</button>
      `;
      this.fogSubbar.querySelectorAll("[data-ng-tool]").forEach((btn) => {
        btn.addEventListener("click", () => this.setNoGoTool(btn.dataset.ngTool));
      });
      this.fogSubbar.querySelector("#nogo-brush-range")?.addEventListener("input", (e) => {
        this.noGoBrushRadius = Number(e.target.value);
        const lbl = this.fogSubbar.querySelector("#nogo-size-val");
        if (lbl) lbl.textContent = String(this.noGoBrushRadius);
      });
      this.fogSubbar.querySelector("#btn-ng-undo")?.addEventListener("click", () => this.ctx.sendAction("no_go_stroke", { map_id: map.id, op: "undo" }));
      this.fogSubbar.querySelector("#btn-ng-clear")?.addEventListener("click", () => this.ctx.sendAction("no_go_stroke", { map_id: map.id, op: "clear" }));
      this.fogSubbar.querySelector("#btn-ng-done")?.addEventListener("click", () => this.setNoGoTool("off"));
      return;
    }

    if (this.portalDrawMode !== "off") {
      this.fogSubbar.classList.remove("hidden");
      this.viewport.classList.add("zone-drawing");
      const labels = {
        crop_room: ["Crop Room from Big Map", "Click & drag a rectangle over the room area to crop it into a linked Room"],
        room_box: ["Draw Room Interaction Box", "Click & drag a rectangle on the map to link a double-clickable room"],
        door: ["Place Linked Door", "Click on the map where you want to place a door linking to another room"],
        hidden_door: ["Place Hidden Door", "Click on the map to place a secret door (players must ask DM to open)"],
      };
      const [title, hint] = labels[this.portalDrawMode] || ["Map Studio Tool", "Click on the map"];
      this.fogSubbar.innerHTML = `
        <span>${esc(title)}:</span>
        <span style="color:var(--text-secondary);">${esc(hint)}</span>
        <button id="btn-cancel-portal-draw" class="btn btn-primary btn-xs btn-pill" type="button">Done</button>
      `;
      this.fogSubbar.querySelector("#btn-cancel-portal-draw")?.addEventListener("click", () => this.setPortalDrawMode("off"));
      return;
    }

    if (this.zoneDrawMode) {
      this.fogSubbar.classList.remove("hidden");
      this.viewport.classList.add("zone-drawing");
      this.fogSubbar.innerHTML = `
        <span>Draw Room Zone:</span>
        <span style="color:var(--text-secondary);">Click &amp; drag a rectangle on the map to assign a room</span>
        <button id="btn-cancel-zone-draw" class="btn btn-primary btn-xs btn-pill" type="button" data-help="Finish drawing room zones and return to normal map controls.">Done</button>
      `;
      this.fogSubbar.querySelector("#btn-cancel-zone-draw")?.addEventListener("click", () => this.setZoneDrawMode(false));
      return;
    }

    if (this.annotationTool !== "off") {
      this.fogSubbar.classList.remove("hidden");
      this.viewport.classList.add("fog-painting");
      const hints = {
        text: "Click anywhere on the map to place a text annotation",
        freehand: "Click & drag to draw a freehand annotation",
        arrow: "Click & drag to draw a directional arrow",
        box: "Click & drag to draw a highlight callout box",
      };
      this.fogSubbar.innerHTML = `
        <span>Annotation (${esc(this.annotationTool)}):</span>
        <span style="color:var(--text-secondary);">${esc(hints[this.annotationTool] || "")}</span>
        <span class="badge">${this.annotationAboveFog ? "Over Fog" : "Under Fog"}</span>
        <button id="btn-ann-done" class="btn btn-primary btn-xs btn-pill" type="button">Done</button>
      `;
      this.fogSubbar.querySelector("#btn-ann-done")?.addEventListener("click", () => this.setAnnotationTool("off"));
      return;
    }

    if (!map.fog_enabled) {
      this.fogSubbar.classList.add("hidden");
      this.viewport.classList.remove("fog-painting");
      return;
    }

    this.fogSubbar.classList.remove("hidden");
    this.viewport.classList.toggle("fog-painting", this.fogTool !== "off");
    const isPoly = this.fogTool === "reveal_poly" || this.fogTool === "hide_poly";

    this.fogSubbar.innerHTML = `
      <span>Fog:</span>
      <button class="btn btn-xs btn-pill btn-toggle ${this.fogTool === "off" ? "active" : ""}" data-fog-tool="off" data-help="Switch back to dragging tokens without editing Fog of War." type="button">Move</button>
      <button class="btn btn-xs btn-pill btn-toggle ${this.fogTool === "reveal" ? "active" : ""}" data-fog-tool="reveal" data-help="Freehand feathered brush to reveal fog." type="button">Brush +</button>
      <button class="btn btn-xs btn-pill btn-toggle ${this.fogTool === "hide" ? "active" : ""}" data-fog-tool="hide" data-help="Freehand feathered brush to hide areas in fog." type="button">Brush −</button>
      <button class="btn btn-xs btn-pill btn-toggle ${this.fogTool === "reveal_box" ? "active" : ""}" data-fog-tool="reveal_box" data-help="Drag a rectangle to reveal a room cleanly." type="button">Box +</button>
      <button class="btn btn-xs btn-pill btn-toggle ${this.fogTool === "hide_box" ? "active" : ""}" data-fog-tool="hide_box" data-help="Drag a rectangle to cover an area in fog." type="button">Box −</button>
      <button class="btn btn-xs btn-pill btn-toggle ${this.fogTool === "reveal_poly" ? "active" : ""}" data-fog-tool="reveal_poly" data-help="Click corners of any angled room, then double-click or click Finish to reveal." type="button">Poly +</button>
      <button class="btn btn-xs btn-pill btn-toggle ${this.fogTool === "reveal_circle" ? "active" : ""}" data-fog-tool="reveal_circle" data-help="Click center and drag outward to reveal a circular radius." type="button">Circle +</button>
      ${
        isPoly && this.fogPolyPoints.length > 0
          ? `<button id="btn-fog-poly-ok" class="btn btn-primary btn-xs btn-pill" type="button" ${this.fogPolyPoints.length < 3 ? "disabled" : ""}>Finish (${this.fogPolyPoints.length})</button>
             <button id="btn-fog-poly-no" class="btn btn-ghost btn-xs btn-pill" type="button">Cancel</button>`
          : ""
      }
      <label style="display:inline-flex; align-items:center; gap:4px; color:var(--text-secondary);" data-help="Adjust the Fog of War brush size.">
        <span>Size</span>
        <input id="fog-brush-range" type="range" min="30" max="220" value="${this.fogBrushRadius}" style="width:58px;" />
        <span id="fog-size-val" class="mono" style="min-width:24px; font-size:11px; color:var(--text-muted);">${this.fogBrushRadius}</span>
      </label>
      <label style="display:inline-flex; align-items:center; gap:4px; color:var(--text-secondary);" data-help="Soften the edges of Fog edits (0% = crisp edge, 100% = wide soft fade).">
        <span>Feather</span>
        <input id="fog-feather-range" type="range" min="0" max="100" value="${this.fogBrushFeather}" style="width:58px;" />
        <span id="fog-feather-val" class="mono" style="min-width:28px; font-size:11px; color:var(--text-muted);">${this.fogBrushFeather}%</span>
      </label>
      <button id="btn-fog-undo" class="btn btn-xs btn-pill" data-help="Undo the most recent Fog of War edit." type="button">Undo</button>
      <button id="btn-fog-open-studio" class="btn btn-xs btn-pill" data-help="Open the full Fog of War, Texture, Markers & Annotations panel." type="button">Studio</button>
    `;

    this.fogSubbar.querySelectorAll("[data-fog-tool]").forEach((btn) => {
      btn.addEventListener("click", () => this.setFogTool(btn.dataset.fogTool));
    });
    this.fogSubbar.querySelector("#btn-fog-poly-ok")?.addEventListener("click", () => this.commitFogPolygon());
    this.fogSubbar.querySelector("#btn-fog-poly-no")?.addEventListener("click", () => {
      this.fogPolyPoints = [];
      this._lastFogBarSig = "";
      this.renderFogSubbar();
    });
    this.fogSubbar.querySelector("#fog-brush-range")?.addEventListener("input", (e) => {
      this.fogBrushRadius = Number(e.target.value);
      const lbl = this.fogSubbar.querySelector("#fog-size-val");
      if (lbl) lbl.textContent = String(this.fogBrushRadius);
    });
    this.fogSubbar.querySelector("#fog-feather-range")?.addEventListener("input", (e) => {
      this.fogBrushFeather = Number(e.target.value);
      const lbl = this.fogSubbar.querySelector("#fog-feather-val");
      if (lbl) lbl.textContent = `${this.fogBrushFeather}%`;
    });
    this.fogSubbar.querySelector("#btn-fog-undo")?.addEventListener("click", () => this.ctx.sendAction("fog_stroke", { map_id: map.id, op: "undo" }));
    this.fogSubbar.querySelector("#btn-fog-open-studio")?.addEventListener("click", () => this.ctx.openPanel("fog"));
  }

  renderQuickbar() {
    const state = this.ctx.getState();
    const map = this.getActiveMap();
    const hintPill = document.getElementById("map-hint-pill");
    const dm = this.isDM();
    const canManage = this.canManageActiveMap(map);

    // Multi-Select Token Quickbar (2+ tokens selected)
    if (state && map && this.selectedTokenIds && this.selectedTokenIds.size > 1) {
      const ids = Array.from(this.selectedTokenIds).filter((id) => this.getMapTokens().some((t) => t.id === id));
      if (ids.length > 1) {
        const mSig = JSON.stringify({ multi: ids.sort(), dm, canManage });
        if (mSig === this._lastQuickbarSig) return;
        this._lastQuickbarSig = mSig;
        this.quickbar.classList.remove("hidden");
        hintPill?.classList.add("hidden");
        this.quickbar.innerHTML = `
          <span class="badge badge-accent">${ids.length} SELECTED</span>
          <strong>Group Move Ready</strong>
          ${canManage ? `<button id="btn-ms-hide" class="btn btn-xs" type="button">Hide All</button>
                  <button id="btn-ms-show" class="btn btn-xs" type="button">Reveal All</button>
                  <button id="btn-ms-dup" class="btn btn-xs" type="button">Duplicate All</button>
                  <button id="btn-ms-del" class="btn btn-xs btn-danger-ghost" type="button">Delete All</button>` : ""}
          <button id="btn-close-qbar" class="btn btn-ghost btn-xs" type="button" aria-label="Clear selection">✕</button>
        `;
        this.quickbar.querySelector("#btn-ms-hide")?.addEventListener("click", () => this.ctx.sendAction("batch_update_tokens", { token_ids: ids, patch: { hidden: true } }));
        this.quickbar.querySelector("#btn-ms-show")?.addEventListener("click", () => this.ctx.sendAction("batch_update_tokens", { token_ids: ids, patch: { hidden: false } }));
        this.quickbar.querySelector("#btn-ms-dup")?.addEventListener("click", () => this.ctx.sendAction("batch_duplicate_tokens", { token_ids: ids }));
        this.quickbar.querySelector("#btn-ms-del")?.addEventListener("click", () => {
          this.ctx.sendAction("batch_delete_tokens", { token_ids: ids });
          this.selectedTokenIds.clear();
          this.selectedTokenId = null;
          this.renderQuickbar();
          this.requestRender();
        });
        this.quickbar.querySelector("#btn-close-qbar")?.addEventListener("click", () => {
          this.selectedTokenIds.clear();
          this.selectedTokenId = null;
          this.renderQuickbar();
          this.requestRender();
        });
        return;
      }
    }

    // Chest Quickbar with 3-dot (⋮) menu (DM or active encounter owner)
    if (state && map && canManage && !this.selectedTokenId && !this.selectedDecorationId && this.selectedChestId) {
      const ch = this.getMapChests().find((c) => c.id === this.selectedChestId);
      if (ch) {
        const cSig = JSON.stringify({ chest: ch.id, name: ch.name, locked: !!ch.locked, hidden: !!ch.hidden, canManage });
        if (cSig === this._lastQuickbarSig) return;
        this._lastQuickbarSig = cSig;
        this.quickbar.classList.remove("hidden");
        hintPill?.classList.add("hidden");
        this.quickbar.innerHTML = `
          <span class="badge">CHEST</span>
          <strong>${renderShortName(ch.name, 10)}</strong>
          <button id="btn-ch-open" class="btn btn-primary btn-xs" type="button">Open</button>
          <button id="btn-ch-lock" class="btn btn-xs" type="button">${ch.locked ? "Unlock" : "Lock"}</button>
          <button id="btn-ch-hide" class="btn btn-xs btn-toggle ${ch.hidden ? "active" : ""}" type="button">${ch.hidden ? "Hidden" : "Visible"}</button>
          <button id="btn-ch-more" class="btn btn-xs btn-kebab" type="button" aria-label="More chest actions" title="More actions">⋮</button>
          <button id="btn-ch-del" class="btn btn-xs btn-danger-ghost" type="button">Delete</button>
          <button id="btn-close-qbar" class="btn btn-ghost btn-xs" type="button" aria-label="Close quickbar">✕</button>
        `;
        this.quickbar.querySelector("#btn-ch-open")?.addEventListener("click", () => this.openChestModal(ch));
        this.quickbar.querySelector("#btn-ch-lock")?.addEventListener("click", () => this.ctx.sendAction("update_chest", { chest_id: ch.id, locked: !ch.locked }));
        this.quickbar.querySelector("#btn-ch-hide")?.addEventListener("click", () => this.ctx.sendAction("update_chest", { chest_id: ch.id, hidden: !ch.hidden }));
        this.quickbar.querySelector("#btn-ch-more")?.addEventListener("click", (ev) => {
          const r = ev.currentTarget.getBoundingClientRect();
          this._openContextMenu(r.left, Math.max(12, r.top - 220), ch.x, ch.y, map);
        });
        this.quickbar.querySelector("#btn-ch-del")?.addEventListener("click", () => {
          this.ctx.sendAction("delete_chest", { chest_id: ch.id });
          this.selectedChestId = null;
          this.renderQuickbar();
        });
        this.quickbar.querySelector("#btn-close-qbar")?.addEventListener("click", () => { this.selectedChestId = null; this.renderQuickbar(); });
        return;
      }
      this.selectedChestId = null;
    }

    // Marker Quickbar with 3-dot (⋮) menu (DM or active encounter owner)
    if (state && map && canManage && !this.selectedTokenId && !this.selectedDecorationId && !this.selectedChestId && this.selectedMarkerId) {
      const mk = this.getMapMarkers().find((m) => m.id === this.selectedMarkerId);
      if (mk) {
        const mkSig = JSON.stringify({ mk: mk.id, label: mk.label, hidden: !!mk.hidden, linked: mk.linked_room_id, dm, canManage });
        if (mkSig === this._lastQuickbarSig) return;
        this._lastQuickbarSig = mkSig;
        this.quickbar.classList.remove("hidden");
        hintPill?.classList.add("hidden");
        this.quickbar.innerHTML = `
          <span class="badge">MARKER</span>
          <strong>${renderShortName(mk.label, 10)}</strong>
          ${dm && mk.linked_room_id && mk.linked_room_type !== "none" ? `<button id="btn-mk-enter" class="btn btn-primary btn-xs" type="button">Enter Room</button>` : ""}
          <button id="btn-mk-edit" class="btn btn-xs" type="button">Edit</button>
          <button id="btn-mk-more" class="btn btn-xs btn-kebab" type="button" aria-label="More marker actions" title="More actions">⋮</button>
          <button id="btn-mk-del" class="btn btn-xs btn-danger-ghost" type="button">Delete</button>
          <button id="btn-close-qbar" class="btn btn-ghost btn-xs" type="button" aria-label="Close quickbar">✕</button>
        `;
        this.quickbar.querySelector("#btn-mk-enter")?.addEventListener("click", () => this.triggerMarkerLinkedRoom(mk));
        this.quickbar.querySelector("#btn-mk-edit")?.addEventListener("click", () => this.openEditMarkerModal(mk));
        this.quickbar.querySelector("#btn-mk-more")?.addEventListener("click", (ev) => {
          const r = ev.currentTarget.getBoundingClientRect();
          this._openContextMenu(r.left, Math.max(12, r.top - 220), mk.x, mk.y, map);
        });
        this.quickbar.querySelector("#btn-mk-del")?.addEventListener("click", () => {
          this.ctx.sendAction("delete_map_marker", { map_id: map.id, marker_id: mk.id });
          this.selectedMarkerId = null;
          this.renderQuickbar();
        });
        this.quickbar.querySelector("#btn-close-qbar")?.addEventListener("click", () => { this.selectedMarkerId = null; this.renderQuickbar(); });
        return;
      }
      this.selectedMarkerId = null;
    }

    // Decoration touch quickbar with 3-dot (⋮) menu (DM or active encounter owner)
    if (state && map && canManage && !this.selectedTokenId && this.selectedDecorationId) {
      const dec = this.getMapDecorations().find((d) => d.id === this.selectedDecorationId);
      if (dec) {
        const meta = DECORATION_CATALOG.find((c) => c.kind === dec.kind);
        const dSig = JSON.stringify({
          decId: dec.id,
          label: dec.label || meta?.name || dec.kind,
          rot: dec.rotation || 0,
          scale: dec.scale || 1,
          hidden: !!dec.hidden,
        });
        if (dSig === this._lastQuickbarSig) return;
        this._lastQuickbarSig = dSig;
        this.quickbar.classList.remove("hidden");
        hintPill?.classList.add("hidden");
        this.quickbar.innerHTML = `
          <span class="badge">PROP</span>
          <strong>${renderShortName(dec.label || meta?.name || dec.kind, 10)}</strong>
          <button id="btn-dec-rot" class="btn btn-xs" type="button">↻ 45°</button>
          <button id="btn-dec-sm" class="btn btn-xs" type="button">− Size</button>
          <button id="btn-dec-lg" class="btn btn-xs" type="button">+ Size</button>
          <button id="btn-dec-hide" class="btn btn-xs btn-toggle ${dec.hidden ? "active" : ""}" type="button">${dec.hidden ? "Hidden" : "Visible"}</button>
          <button id="btn-dec-more" class="btn btn-xs btn-kebab" type="button" aria-label="More prop actions" title="More actions">⋮</button>
          <button id="btn-dec-del" class="btn btn-xs btn-danger-ghost" type="button">Delete</button>
          <button id="btn-close-qbar" class="btn btn-ghost btn-xs" type="button" aria-label="Close quickbar">✕</button>
        `;
        this.quickbar.querySelector("#btn-dec-rot")?.addEventListener("click", () => {
          this.ctx.sendAction("update_map_decoration", { map_id: map.id, decoration_id: dec.id, rotation: (Number(dec.rotation || 0) + 45) % 360 });
        });
        this.quickbar.querySelector("#btn-dec-sm")?.addEventListener("click", () => {
          this.ctx.sendAction("update_map_decoration", { map_id: map.id, decoration_id: dec.id, scale: Math.max(0.5, Number(dec.scale || 1) - 0.25) });
        });
        this.quickbar.querySelector("#btn-dec-lg")?.addEventListener("click", () => {
          this.ctx.sendAction("update_map_decoration", { map_id: map.id, decoration_id: dec.id, scale: Math.min(3.0, Number(dec.scale || 1) + 0.25) });
        });
        this.quickbar.querySelector("#btn-dec-hide")?.addEventListener("click", () => {
          this.ctx.sendAction("update_map_decoration", { map_id: map.id, decoration_id: dec.id, hidden: !dec.hidden });
        });
        this.quickbar.querySelector("#btn-dec-more")?.addEventListener("click", (ev) => {
          const r = ev.currentTarget.getBoundingClientRect();
          this._openContextMenu(r.left, Math.max(12, r.top - 240), dec.x, dec.y, map);
        });
        this.quickbar.querySelector("#btn-dec-del")?.addEventListener("click", () => {
          this.ctx.sendAction("delete_map_decoration", { map_id: map.id, decoration_id: dec.id });
          this.selectedDecorationId = null;
          this.renderQuickbar();
        });
        this.quickbar.querySelector("#btn-close-qbar")?.addEventListener("click", () => {
          this.selectedDecorationId = null;
          this.renderQuickbar();
        });
        return;
      }
      this.selectedDecorationId = null;
    }

    if (!state || !map || !this.selectedTokenId) {
      if (this._lastQuickbarSig !== "hidden") {
        this._lastQuickbarSig = "hidden";
        this.quickbar.classList.add("hidden");
        hintPill?.classList.remove("hidden");
      }
      return;
    }

    const tok = this.getMapTokens().find((t) => t.id === this.selectedTokenId);
    if (!tok) {
      this.selectedTokenId = null;
      if (this._lastQuickbarSig !== "hidden") {
        this._lastQuickbarSig = "hidden";
        this.quickbar.classList.add("hidden");
        hintPill?.classList.remove("hidden");
      }
      return;
    }

    const conds = Array.isArray(tok.conditions) ? tok.conditions : [];
    const isConc = conds.some((c) => String(c).toLowerCase() === "concentrating");
    const isDead = conds.some((c) => String(c).toLowerCase() === "dead");
    const barShown = tok.faction === "enemy" ? this._isEnemyBarVisibleToPlayers(tok, state) : true;
    const qSig = JSON.stringify({
      dm,
      canManage,
      id: tok.id,
      name: tok.name,
      faction: tok.faction,
      size: tok.size,
      hp: tok.hp,
      max_hp: tok.max_hp,
      temp_hp: tok.temp_hp,
      hp_status: tok.hp_status,
      hp_bar_visible: tok.hp_bar_visible,
      barShown,
      hidden: tok.hidden,
      isConc,
      isDead,
      owner: tok.owner_player_id,
      me: state.viewer?.player_id,
      mkind: map?.map_kind,
    });
    if (qSig === this._lastQuickbarSig) return;
    this._lastQuickbarSig = qSig;

    this.quickbar.classList.remove("hidden");
    hintPill?.classList.add("hidden");

    const openTokCtx = (btnEl) => {
      const r = btnEl.getBoundingClientRect();
      this._openContextMenu(r.left, Math.max(12, r.top - 280), tok.x, tok.y, map);
    };

    if (!canManage) {
      const hpText = tok.hp !== null && tok.hp !== undefined ? `${tok.hp}/${tok.max_hp}${tok.temp_hp ? ` (+${tok.temp_hp})` : ""} HP` : tok.hp_status || "";
      const isMine = tok.owner_player_id === state.viewer?.player_id;
      const isEB = Boolean(state.viewer?.permissions?.is_encounter_builder);
      const showSheetBtn = tok.owner_player_id && (!isEB || isMine);
      const canRemoveLiveEnemy = isEB && map?.map_kind === "builder_encounter" && tok.faction === "enemy";
      this.quickbar.innerHTML = `
        <span class="badge ${tok.faction === "enemy" ? "badge-enemy" : (isEB && isMine) ? "badge-eb" : "badge-ally"}">${esc((isEB && isMine) ? "YOU" : tok.faction.toUpperCase())}</span>
        <strong>${renderShortName(tok.name, 10)}</strong>
        <span class="badge">${esc(tok.size)}</span>
        ${hpText ? `<span class="mono" style="color:var(--text-secondary);">${esc(hpText)}</span>` : ""}
        ${showSheetBtn ? `<button id="btn-open-tok-sheet" class="btn btn-primary btn-xs" type="button">${isMine ? "Edit My Stats" : "View Sheet"}</button>` : ""}
        ${canRemoveLiveEnemy ? `<button id="btn-eb-del-tok" class="btn btn-xs btn-danger-ghost" type="button">Remove</button>` : ""}
        <button id="btn-tok-more" class="btn btn-xs btn-kebab" type="button" aria-label="More token actions" title="More actions">⋮</button>
        <button id="btn-close-qbar" class="btn btn-ghost btn-xs" type="button" aria-label="Close quickbar">✕</button>
      `;
      this.quickbar.querySelector("#btn-open-tok-sheet")?.addEventListener("click", () => this.ctx.openPanel("sheet", { playerId: tok.owner_player_id }));
      this.quickbar.querySelector("#btn-eb-del-tok")?.addEventListener("click", () => {
        this.ctx.sendAction("builder_live_remove_token", { token_id: tok.id });
        this.selectedTokenId = null;
        this.renderQuickbar();
      });
      this.quickbar.querySelector("#btn-tok-more")?.addEventListener("click", (ev) => openTokCtx(ev.currentTarget));
      this.quickbar.querySelector("#btn-close-qbar")?.addEventListener("click", () => { this.selectedTokenId = null; this.selectedTokenIds.clear(); this.renderQuickbar(); });
      return;
    }

    const sizeBtns = TOKEN_SIZES.map((s) => `<button class="size-btn ${tok.size === s.key ? "active" : ""}" data-size="${s.key}" title="${s.label}" type="button">${s.short}</button>`).join("");
    const canDeleteTok = tok.faction !== "player" || map?.map_kind === "builder_encounter";

    this.quickbar.innerHTML = `
      <div style="display:flex; align-items:center; gap:6px;">
        <span class="badge ${tok.faction === "enemy" ? "badge-enemy" : "badge-ally"}">${esc(tok.faction)}</span>
        <strong>${renderShortName(tok.name, 10)}</strong>
      </div>
      <div style="display:flex; align-items:center; gap:3px;">
        <button class="btn btn-xs btn-danger-ghost" data-hp-delta="-5" type="button">-5</button>
        <button class="btn btn-xs btn-danger-ghost" data-hp-delta="-1" type="button">-1</button>
        <span class="mono" style="padding:0 5px;">${tok.hp ?? 0}/${tok.max_hp ?? 1}${tok.temp_hp ? ` +${tok.temp_hp}` : ""}</span>
        <button class="btn btn-xs" data-hp-delta="1" type="button">+1</button>
        <button class="btn btn-xs" data-hp-delta="5" type="button">+5</button>
        <input id="tok-hp-math" class="input input-xs mono tok-hp-math" type="text" placeholder="±HP" title="Type e.g. -12 or +8 and press Enter" />
      </div>
      <div class="size-segmented">${sizeBtns}</div>
      <div style="display:flex; align-items:center; gap:4px;">
        <button id="btn-tok-conc" class="btn btn-xs btn-toggle ${isConc ? "active" : ""}" title="Toggle Concentrating (auto-prompts CON save DC when damaged)" type="button">Conc</button>
        <button id="btn-tok-dead" class="btn btn-xs btn-toggle ${isDead ? "active btn-danger-ghost" : ""}" title="Toggle Dead X-mark overlay" type="button">Dead</button>
        <button id="btn-tok-hide" class="btn btn-xs btn-toggle ${tok.hidden ? "active" : ""}" data-help="Hide or reveal this token completely on player screens." type="button">${tok.hidden ? "Hidden" : "Visible"}</button>
        ${
          tok.faction === "enemy"
            ? `<button id="btn-tok-hpbar" class="btn btn-xs btn-toggle ${barShown ? "active" : ""}" data-help="${barShown ? "Hide this enemy's health bar from players." : "Reveal this enemy's health bar to players."}" type="button">${barShown ? "HP Bar: On" : "HP Bar: Off"}</button>`
            : ""
        }
        <button id="btn-tok-init" class="btn btn-xs" type="button">+ Init</button>
        ${tok.owner_player_id ? `<button id="btn-tok-sheet" class="btn btn-primary btn-xs" type="button">Sheet</button>` : ""}
        <button id="btn-tok-edit" class="btn btn-xs" type="button">Edit</button>
        <button id="btn-tok-more" class="btn btn-xs btn-kebab" type="button" aria-label="More token actions" title="More actions">⋮</button>
        ${canDeleteTok ? `<button id="btn-tok-del" class="btn btn-xs btn-danger-ghost" type="button">${tok.faction === "player" ? "Remove" : "Delete"}</button>` : ""}
        <button id="btn-close-qbar" class="btn btn-ghost btn-xs" type="button" aria-label="Close quickbar">✕</button>
      </div>
    `;

    this.quickbar.querySelectorAll("[data-hp-delta]").forEach((btn) => btn.addEventListener("click", () => this.ctx.sendAction("update_token", { token_id: tok.id, hp_delta: Number(btn.dataset.hpDelta) })));
    const hpMathEl = this.quickbar.querySelector("#tok-hp-math");
    hpMathEl?.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter") return;
      ev.preventDefault();
      const raw = hpMathEl.value.trim();
      const m = raw.match(/^([+-]?\d+)$/);
      if (!m) {
        this.ctx.showToast("Enter a signed or plain number, e.g. -12 or +8.", "warning");
        return;
      }
      const delta = Number(m[1]);
      hpMathEl.value = "";
      this.ctx.sendAction("update_token", { token_id: tok.id, hp_delta: delta });
    });
    this.quickbar.querySelector("#btn-tok-conc")?.addEventListener("click", () => this.ctx.sendAction("update_token", { token_id: tok.id, toggle_condition: "Concentrating" }));
    this.quickbar.querySelector("#btn-tok-dead")?.addEventListener("click", () => this.ctx.sendAction("update_token", { token_id: tok.id, toggle_condition: "Dead" }));
    this.quickbar.querySelectorAll("[data-size]").forEach((btn) => btn.addEventListener("click", () => this.ctx.sendAction("update_token", { token_id: tok.id, size: btn.dataset.size })));
    this.quickbar.querySelector("#btn-tok-hide")?.addEventListener("click", () => this.ctx.sendAction("update_token", { token_id: tok.id, hidden: !tok.hidden }));
    this.quickbar.querySelector("#btn-tok-hpbar")?.addEventListener("click", () => this.ctx.sendAction("update_token", { token_id: tok.id, hp_bar_visible: !barShown }));
    this.quickbar.querySelector("#btn-tok-init")?.addEventListener("click", () => {
      this.ctx.sendAction("initiative_submit", { token_id: tok.id, name: tok.name, faction: tok.faction, player_id: tok.owner_player_id || null, source: "digital", hidden: !!tok.hidden });
      if (!state.settings.initiative_enabled) this.ctx.sendAction("initiative_toggle", { enabled: true });
    });
    this.quickbar.querySelector("#btn-tok-sheet")?.addEventListener("click", () => this.ctx.openPanel("sheet", { playerId: tok.owner_player_id }));
    this.quickbar.querySelector("#btn-tok-edit")?.addEventListener("click", () => this.openEditTokenModal(tok));
    this.quickbar.querySelector("#btn-tok-more")?.addEventListener("click", (ev) => openTokCtx(ev.currentTarget));
    this.quickbar.querySelector("#btn-tok-del")?.addEventListener("click", () => { this.ctx.sendAction("delete_token", { token_id: tok.id }); this.selectedTokenId = null; this.selectedTokenIds.clear(); this.renderQuickbar(); });
    this.quickbar.querySelector("#btn-close-qbar")?.addEventListener("click", () => { this.selectedTokenId = null; this.selectedTokenIds.clear(); this.renderQuickbar(); this.requestRender(); });
  }

  // --- Modals (Tokens, Chests, Room Zones) ---

  openNameZoneModal(mapId, x, y, w, h) {
    this.ctx.openModal(
      "Assign Room Zone",
      `<form id="zone-name-form" class="form-stack">
        <div><label class="field-label">Room Name</label><input id="zn-name" class="input" style="width:100%" placeholder="e.g. Guard Barracks, Treasure Vault" required autofocus /></div>
        <div><label class="field-label">DM Notes (Optional)</label><input id="zn-notes" class="input" style="width:100%" placeholder="Traps, secret doors, read-aloud text..." /></div>
        <label class="switch"><input id="zn-rev" type="checkbox" /><span>Start already open / visible to players</span></label>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn" id="modal-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Save Room Zone</button>
        </div>
      </form>`,
      (root) => {
        root.querySelector("#modal-cancel").addEventListener("click", () => this.ctx.closeModal());
        root.querySelector("#zone-name-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          await this.ctx.sendAction("add_map_zone", {
            map_id: mapId,
            name: root.querySelector("#zn-name").value.trim() || "New Room",
            notes: root.querySelector("#zn-notes").value.trim(),
            revealed: root.querySelector("#zn-rev").checked,
            x, y, w, h,
          });
          this.ctx.closeModal();
          this.ctx.showToast("Room zone saved! Right-click it or use Map Builder to open it for players.", "success");
        });
      }
    );
  }

  openAddChestModal(atX = null, atY = null) {
    const map = this.getActiveMap();
    if (!map) return;
    const itemTpls = this.ctx.getState()?.item_templates || [];
    const tplChecks = itemTpls
      .map((it) => `<label style="display:flex; align-items:center; gap:7px; padding:4px 0; font-size:12.5px; cursor:pointer;"><input type="checkbox" data-ch-tpl="${esc(it.id)}" /><strong>${esc(it.name)}</strong> <span style="color:var(--text-muted);">(${esc(it.category)})</span></label>`)
      .join("");

    this.ctx.openModal(
      "Place Treasure Chest",
      `<form id="add-chest-form" class="form-stack">
        <div><label class="field-label">Chest Name</label><input id="ch-name" class="input" style="width:100%" value="Treasure Chest" required autofocus /></div>
        <div style="display:flex; gap:14px; flex-wrap:wrap;">
          <label class="switch"><input id="ch-locked" type="checkbox" /><span>Locked</span></label>
          <label class="switch"><input id="ch-hidden" type="checkbox" /><span>Hidden from players</span></label>
        </div>
        <div>
          <label class="field-label">Pre-Load Loot from Item Library</label>
          <div style="max-height:160px; overflow-y:auto; background:var(--bg-surface); border:1px solid var(--border); border-radius:8px; padding:8px;">${tplChecks || "No items in library."}</div>
        </div>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn" id="modal-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Place Chest</button>
        </div>
      </form>`,
      (root) => {
        root.querySelector("#modal-cancel").addEventListener("click", () => this.ctx.closeModal());
        root.querySelector("#add-chest-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          const chosenIds = new Set(Array.from(root.querySelectorAll("[data-ch-tpl]:checked")).map((c) => c.dataset.chTpl));
          const items = itemTpls
            .filter((t) => chosenIds.has(t.id))
            .map((t) => ({ id: "itm_" + Math.random().toString(36).slice(2, 9), name: t.name, qty: 1, weight: t.weight, category: t.category, rarity: t.rarity, description: t.description, unidentified: !!t.unidentified }));
          const rect = this.viewport.getBoundingClientRect();
          const x = atX ?? (rect.width / 2 - this.panX) / this.zoom;
          const y = atY ?? (rect.height / 2 - this.panY) / this.zoom;
          await this.ctx.sendAction("add_chest", {
            map_id: map.id,
            name: root.querySelector("#ch-name").value.trim() || "Treasure Chest",
            locked: root.querySelector("#ch-locked").checked,
            hidden: root.querySelector("#ch-hidden").checked,
            x: Math.round(x),
            y: Math.round(y),
            items,
          });
          this.ctx.closeModal();
        });
      }
    );
  }

  openChestModal(chest) {
    const dm = this.canManageActiveMap();
    const state = this.ctx.getState();
    const isLockedForPlayer = !dm && chest.locked && !chest.opened;
    const itemTpls = state.item_templates || [];

    const itemsHtml = isLockedForPlayer
      ? `<div class="panel-card" style="text-align:center; padding:18px;">
           <strong>This chest is locked 🔒</strong>
           <p style="color:var(--text-secondary); font-size:12.5px; margin:6px 0 12px;">Roll Thieves' Tools or ask the DM to unlock it.</p>
           <button id="btn-ask-unlock-chest" class="btn btn-primary btn-sm" type="button">Request DM to Unlock</button>
         </div>`
      : (chest.items || []).length
        ? chest.items
            .map(
              (it) => `
              <div class="item-card">
                <div class="item-top">
                  <div><strong>${esc(it.name)}</strong> <span class="badge mono">×${it.qty}</span></div>
                  <div class="item-actions">
                    <button class="btn btn-primary btn-xs" data-loot-bag="${esc(it.id)}" type="button">→ Bag of Holding</button>
                    ${!dm ? `<button class="btn btn-xs" data-loot-me="${esc(it.id)}" type="button">→ My Backpack</button>` : ""}
                  </div>
                </div>
                ${it.description ? `<div style="font-size:12px; color:var(--text-secondary);">${esc(it.description)}</div>` : ""}
              </div>`
            )
            .join("")
        : `<div style="color:var(--text-muted); padding:8px 0;">Chest is empty.</div>`;

    const dmAddOpts = itemTpls.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("");

    this.ctx.openModal(
      `${chest.name} ${chest.locked ? "🔒" : ""}`,
      `<div class="form-stack">
        ${dm && chest.notes ? `<div style="font-size:12px; color:var(--text-secondary);">DM Notes: ${esc(chest.notes)}</div>` : ""}
        ${itemsHtml}
        ${
          !isLockedForPlayer && (chest.items || []).length > 0
            ? `<button id="btn-loot-all-bag" class="btn btn-primary btn-sm" type="button" style="width:100%;">Send All Loot → Bag of Holding</button>`
            : ""
        }
        ${
          dm
            ? `<div style="padding-top:10px; border-top:1px solid var(--border); display:flex; flex-direction:column; gap:8px;">
                <div style="display:flex; gap:6px;">
                  <select id="dm-chest-add-tpl" class="select select-sm" style="flex:1;"><option value="">Add item from Library...</option>${dmAddOpts}</select>
                  <button id="btn-dm-chest-add" class="btn btn-xs" type="button">+ Add</button>
                </div>
                <div style="display:flex; gap:6px; justify-content:space-between;">
                  <div style="display:flex; gap:6px;">
                    <button id="btn-dm-chest-lock" class="btn btn-xs" type="button">${chest.locked ? "Unlock" : "Lock"}</button>
                    <button id="btn-dm-chest-hide" class="btn btn-xs" type="button">${chest.hidden ? "Reveal" : "Hide"}</button>
                  </div>
                  <button id="btn-dm-chest-del" class="btn btn-danger-ghost btn-xs" type="button">Delete Chest</button>
                </div>
              </div>`
            : ""
        }
      </div>`,
      (root) => {
        root.querySelector("#btn-ask-unlock-chest")?.addEventListener("click", async () => {
          await this.ctx.sendAction("loot_chest", { chest_id: chest.id, to_type: "shared", to_id: "bag_of_holding" });
          this.ctx.closeModal();
        });
        root.querySelectorAll("[data-loot-bag]").forEach((b) =>
          b.addEventListener("click", async () => {
            await this.ctx.sendAction("loot_chest", { chest_id: chest.id, item_id: b.dataset.lootBag, to_type: "shared", to_id: "bag_of_holding" });
            this.ctx.closeModal();
          })
        );
        root.querySelectorAll("[data-loot-me]").forEach((b) =>
          b.addEventListener("click", async () => {
            await this.ctx.sendAction("loot_chest", { chest_id: chest.id, item_id: b.dataset.lootMe, to_type: "player", to_id: state.viewer?.player_id });
            this.ctx.closeModal();
          })
        );
        root.querySelector("#btn-loot-all-bag")?.addEventListener("click", async () => {
          await this.ctx.sendAction("loot_chest", { chest_id: chest.id, to_type: "shared", to_id: "bag_of_holding" });
          this.ctx.closeModal();
          this.ctx.showToast("All chest loot sent to Bag of Holding!", "success");
        });
        root.querySelector("#btn-dm-chest-add")?.addEventListener("click", async () => {
          const tid = root.querySelector("#dm-chest-add-tpl").value;
          if (!tid) return;
          await this.ctx.sendAction("spawn_item_template", { template_id: tid, target_type: "chest", target_id: chest.id });
          this.ctx.closeModal();
        });
        root.querySelector("#btn-dm-chest-lock")?.addEventListener("click", async () => {
          await this.ctx.sendAction("update_chest", { chest_id: chest.id, locked: !chest.locked });
          this.ctx.closeModal();
        });
        root.querySelector("#btn-dm-chest-hide")?.addEventListener("click", async () => {
          await this.ctx.sendAction("update_chest", { chest_id: chest.id, hidden: !chest.hidden });
          this.ctx.closeModal();
        });
        root.querySelector("#btn-dm-chest-del")?.addEventListener("click", async () => {
          await this.ctx.sendAction("delete_chest", { chest_id: chest.id });
          this.ctx.closeModal();
        });
      }
    );
  }

  openAddTokenModal(faction = "enemy", atX = null, atY = null) {
    const map = this.getActiveMap();
    if (!map) return;
    const isEnemy = faction === "enemy";
    const sizeOptions = TOKEN_SIZES.map((s) => `<option value="${s.key}" ${s.key === "medium" ? "selected" : ""}>${s.label}</option>`).join("");

    this.ctx.openModal(
      isEnemy ? "Add Red Enemy Marker" : "Add Blue Ally Marker",
      `<form id="modal-add-token-form" class="form-stack">
        <div><label class="field-label">Name</label><input id="tok-name" class="input" style="width:100%" placeholder="${isEnemy ? "e.g. Goblin Archer" : "e.g. Town Guard"}" required autofocus /></div>
        <div class="form-row">
          <div><label class="field-label">Size</label><select id="tok-size" class="select" style="width:100%">${sizeOptions}</select></div>
          <div><label class="field-label">HP</label><input id="tok-hp" class="input mono" type="number" min="1" value="${isEnemy ? 20 : 25}" style="width:100%" /></div>
        </div>
        <div class="form-row">
          <div><label class="field-label">Quantity</label><input id="tok-count" class="input mono" type="number" min="1" max="12" value="1" style="width:100%" /></div>
          <div style="display:flex; align-items:flex-end; padding-bottom:6px;"><label class="switch"><input id="tok-hidden" type="checkbox" /><span>Start hidden</span></label></div>
        </div>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn" id="modal-cancel">Cancel</button>
          <button type="submit" class="btn ${isEnemy ? "btn-enemy" : "btn-ally"}">Place on Map</button>
        </div>
      </form>`,
      (root) => {
        root.querySelector("#modal-cancel").addEventListener("click", () => this.ctx.closeModal());
        root.querySelector("#modal-add-token-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          const baseName = root.querySelector("#tok-name").value.trim() || (isEnemy ? "Enemy" : "Ally");
          const size = root.querySelector("#tok-size").value;
          const hp = Math.max(1, Number(root.querySelector("#tok-hp").value) || 20);
          const count = Math.max(1, Math.min(12, Number(root.querySelector("#tok-count").value) || 1));
          const hidden = root.querySelector("#tok-hidden").checked;
          const rect = this.viewport.getBoundingClientRect();
          const cx = atX ?? (rect.width / 2 - this.panX) / this.zoom;
          const cy = atY ?? (rect.height / 2 - this.panY) / this.zoom;
          const grid = Number(map.grid_size || 64);

          for (let i = 0; i < count; i++) {
            await this.ctx.sendAction("add_token", {
              map_id: map.id,
              name: count > 1 ? `${baseName} ${i + 1}` : baseName,
              faction,
              size,
              hp,
              max_hp: hp,
              hidden,
              x: Math.max(40, Math.min(map.width - 40, cx + (i % 4) * grid * 0.9)),
              y: Math.max(40, Math.min(map.height - 40, cy + Math.floor(i / 4) * grid * 0.9)),
            });
          }
          this.ctx.closeModal();
        });
      }
    );
  }

  openEditTokenModal(tok) {
    const state = this.ctx.getState();
    const sizeOptions = TOKEN_SIZES.map((s) => `<option value="${s.key}" ${tok.size === s.key ? "selected" : ""}>${s.label}</option>`).join("");
    const playerOpts = [`<option value="">None (DM controlled)</option>`]
      .concat((state.players || []).map((p) => `<option value="${esc(p.id)}" ${tok.owner_player_id === p.id ? "selected" : ""}>${esc(p.sheet?.character_name || p.name)}</option>`))
      .join("");
    const condsHtml = CONDITIONS.map((c) => `<button type="button" class="cond-chip ${(tok.conditions || []).includes(c) ? "active" : ""}" data-cond="${esc(c)}">${esc(c)}</button>`).join("");

    this.ctx.openModal(
      `Edit Marker: ${tok.name}`,
      `<form id="modal-edit-tok-form" class="form-stack">
        <div class="form-row">
          <div><label class="field-label">Name</label><input id="et-name" class="input" style="width:100%" value="${esc(tok.name)}" required /></div>
          <div><label class="field-label">Faction</label><select id="et-faction" class="select" style="width:100%"><option value="enemy" ${tok.faction === "enemy" ? "selected" : ""}>Enemy (Red)</option><option value="ally" ${tok.faction === "ally" ? "selected" : ""}>Ally (Blue)</option><option value="player" ${tok.faction === "player" ? "selected" : ""}>Player</option></select></div>
        </div>
        <div class="form-row">
          <div><label class="field-label">Size</label><select id="et-size" class="select" style="width:100%">${sizeOptions}</select></div>
          <div><label class="field-label">Assigned Player</label><select id="et-owner" class="select" style="width:100%">${playerOpts}</select></div>
        </div>
        <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:8px;">
          <div><label class="field-label">HP</label><input id="et-hp" class="input mono" type="number" min="0" style="width:100%" value="${tok.hp ?? 0}" /></div>
          <div><label class="field-label">Max HP</label><input id="et-maxhp" class="input mono" type="number" min="1" style="width:100%" value="${tok.max_hp ?? 1}" /></div>
          <div><label class="field-label">Bonus HP</label><input id="et-temphp" class="input mono" type="number" min="0" style="width:100%" value="${tok.temp_hp ?? 0}" /></div>
        </div>
        ${
          tok.faction === "enemy"
            ? `<div>
                 <label class="field-label">Enemy Health Bar (Player View)</label>
                 <select id="et-hp-vis" class="select" style="width:100%">
                   <option value="inherit" ${tok.hp_bar_visible === null || tok.hp_bar_visible === undefined ? "selected" : ""}>Follow Campaign Setting</option>
                   <option value="show" ${tok.hp_bar_visible === true ? "selected" : ""}>Always Reveal HP Bar to Players</option>
                   <option value="hide" ${tok.hp_bar_visible === false ? "selected" : ""}>Always Hide HP Bar from Players</option>
                 </select>
               </div>`
            : ""
        }
        <div><label class="field-label">Conditions</label><div class="condition-chips">${condsHtml}</div></div>
        <div><label class="field-label">DM Notes</label><textarea id="et-notes" class="textarea" rows="2">${esc(tok.notes || "")}</textarea></div>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn" id="modal-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Save</button>
        </div>
      </form>`,
      (root) => {
        const activeConds = new Set(tok.conditions || []);
        root.querySelectorAll("[data-cond]").forEach((btn) =>
          btn.addEventListener("click", () => {
            const c = btn.dataset.cond;
            if (activeConds.has(c)) { activeConds.delete(c); btn.classList.remove("active"); }
            else { activeConds.add(c); btn.classList.add("active"); }
          })
        );
        root.querySelector("#modal-cancel").addEventListener("click", () => this.ctx.closeModal());
        root.querySelector("#modal-edit-tok-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          const faction = root.querySelector("#et-faction").value;
          const hpVisVal = root.querySelector("#et-hp-vis")?.value;
          const hp_bar_visible = hpVisVal === "show" ? true : hpVisVal === "hide" ? false : null;
          await this.ctx.sendAction("update_token", {
            token_id: tok.id,
            name: root.querySelector("#et-name").value.trim() || tok.name,
            faction,
            color: faction === "enemy" ? "#dc2626" : faction === "ally" ? "#2563eb" : tok.color || "#2563eb",
            size: root.querySelector("#et-size").value,
            owner_player_id: root.querySelector("#et-owner").value || null,
            hp: Math.max(0, Number(root.querySelector("#et-hp").value) || 0),
            max_hp: Math.max(1, Number(root.querySelector("#et-maxhp").value) || 1),
            temp_hp: Math.max(0, Number(root.querySelector("#et-temphp").value) || 0),
            ...(tok.faction === "enemy" ? { hp_bar_visible } : {}),
            conditions: Array.from(activeConds),
            notes: root.querySelector("#et-notes").value,
          });
          this.ctx.closeModal();
        });
      }
    );
  }

  // --- Canvas Render Loop & Cache Hygiene ---

  _hashStrokeList(strokes) {
    if (!Array.isArray(strokes) || strokes.length === 0) return "0";
    const s = JSON.stringify(strokes);
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return `${strokes.length}:${(h >>> 0).toString(36)}`;
  }

  invalidateAllCaches() {
    this._lastFogBaseSig = "";
    this._lastFogCanvasSig = "";
    this._lastNoGoSig = "";
    this._lastNavSig = "";
    this._lastFogBarSig = "";
    this._lastQuickbarSig = "";
    for (const [url, entry] of Array.from(this.imgCache.entries())) {
      if (!entry.loaded || !entry.img?.complete || entry.img.naturalWidth === 0) {
        if (entry.retryTimer) clearTimeout(entry.retryTimer);
        this.imgCache.delete(url);
      }
    }
    this._cancelActiveCanvasInteractions();
    this.requestRender();
  }

  _getMapImage(url) {
    if (!url) return null;
    if (this.imgCache.has(url)) {
      const entry = this.imgCache.get(url);
      if (entry.loaded && entry.img.complete && entry.img.naturalWidth > 0) {
        return entry.img;
      }
      return null;
    }
    const entry = { img: new Image(), loaded: false, attempts: 0, retryTimer: null };
    this.imgCache.set(url, entry);

    const loadAttempt = (bust = false) => {
      const img = new Image();
      entry.img = img;
      entry.loaded = false;
      img.onload = () => {
        if (this.imgCache.get(url) !== entry) return;
        entry.loaded = img.naturalWidth > 0;
        entry.attempts = 0;
        this.requestRender();
      };
      img.onerror = () => {
        if (this.imgCache.get(url) !== entry) return;
        entry.loaded = false;
        entry.attempts += 1;
        if (entry.attempts <= 3) {
          const delays = [1000, 2500, 5000];
          const delay = delays[Math.min(entry.attempts - 1, delays.length - 1)];
          entry.retryTimer = setTimeout(() => {
            entry.retryTimer = null;
            if (this.imgCache.get(url) === entry) loadAttempt(true);
          }, delay);
        } else {
          // Evict so a later state sync or Sync Now can try again cleanly
          this.imgCache.delete(url);
        }
      };
      img.src = bust ? `${url}${url.includes("?") ? "&" : "?"}_retry=${entry.attempts}_${Date.now()}` : url;
    };

    loadAttempt(false);
    return null;
  }

  _scheduleRaf() {
    if (this._rafId || document.hidden) return;
    this._rafId = requestAnimationFrame((now) => {
      this._rafId = null;
      if (this.isPopout && this._lastDrawTs > 0) {
        const elapsed = now - this._lastDrawTs;
        if (elapsed < POPOUT_FRAME_MS - 2) {
          const waitMs = Math.max(1, Math.ceil(POPOUT_FRAME_MS - elapsed));
          if (!this._frameCapTimer) {
            this._frameCapTimer = setTimeout(() => {
              this._frameCapTimer = null;
              this._scheduleRaf();
            }, waitMs);
          }
          return;
        }
      }
      this._lastDrawTs = now;
      this._draw(now);
      this._scheduleNextFrameIfNeeded(now);
    });
  }

  requestRender() {
    if (document.hidden) return;
    if (this._idleAnimTimer) {
      clearTimeout(this._idleAnimTimer);
      this._idleAnimTimer = null;
    }
    if (this._rafId || this._frameCapTimer) return;
    if (this.isPopout && this._lastDrawTs > 0) {
      const elapsed = performance.now() - this._lastDrawTs;
      if (elapsed < POPOUT_FRAME_MS - 1) {
        const waitMs = Math.max(1, Math.ceil(POPOUT_FRAME_MS - elapsed));
        this._frameCapTimer = setTimeout(() => {
          this._frameCapTimer = null;
          this._scheduleRaf();
        }, waitMs);
        return;
      }
    }
    this._scheduleRaf();
  }

  _startLoop() {
    this.requestRender();
  }

  _hasAmbientAnimations(state, map) {
    if (!state || !map || state.map_hidden || this.lowDetail) return false;
    // Unopened hidden doors shimmer subtly
    if ((map.portals || []).some((p) => p.kind === "hidden_door" && !p.opened)) return true;
    // Torches, campfires, braziers, lanterns flicker softly
    if ((map.decorations || []).some((d) => ["torch", "campfire", "brazier", "lantern", "magic_circle"].includes(d.kind))) {
      return true;
    }
    // Active initiative turn halo or animated token status conditions
    if (state.settings?.initiative_enabled && (state.initiative?.entries || []).length > 0) return true;
    const toks = this.getMapTokens();
    if (toks.some((t) => Array.isArray(t.conditions) && t.conditions.length > 0)) return true;
    return false;
  }

  _scheduleNextFrameIfNeeded(now) {
    if (document.hidden) return;
    const state = this.ctx.getState();
    const map = this.getActiveMap();

    let needActiveRaf = false;
    if (this._camAnim) needActiveRaf = true;
    if (!needActiveRaf && this.isMasterControlLockedForViewer() && this._mirrorTarget) {
      const vw = this._viewWidth > 4 ? this._viewWidth : this.viewport.getBoundingClientRect().width;
      const vh = this._viewHeight > 4 ? this._viewHeight : this.viewport.getBoundingClientRect().height;
      const mt = this._mirrorTarget;
      const tPanX = vw / 2 - mt.cx * mt.zoom;
      const tPanY = vh / 2 - mt.cy * mt.zoom;
      if (
        Math.abs(mt.zoom - this.zoom) >= 0.002 ||
        Math.abs(tPanX - this.panX) >= 0.4 ||
        Math.abs(tPanY - this.panY) >= 0.4
      ) {
        needActiveRaf = true;
      }
    }
    if (!needActiveRaf && this.pings.length > 0) needActiveRaf = true;
    if (!needActiveRaf && this.remotePointers.size > 0) {
      for (const ptr of this.remotePointers.values()) {
        const age = now - ptr.lastUpdateTs;
        const moving = !ptr.isLocal && Math.hypot(ptr.x - ptr.drawX, ptr.y - ptr.drawY) >= 0.4;
        const pulsing = Boolean(ptr.pulses && ptr.pulses.length > 0);
        const fading = !ptr.active || age > 2350;
        if (moving || pulsing || fading) {
          needActiveRaf = true;
          break;
        }
      }
    }
    if (!needActiveRaf && this._longPress && !this._longPress.fired) needActiveRaf = true;
    if (!needActiveRaf && this._brushHudMsg && now < this._brushHudMsg.untilTs) needActiveRaf = true;
    if (!needActiveRaf && now - this._noGoBumpFlashTs < 1220) needActiveRaf = true;

    if (needActiveRaf) {
      this.requestRender();
      return;
    }

    // Throttle subtle ambient animations (torches, turn pulse, hidden door shimmer) to ~14 FPS
    // (10 FPS on pop-out TV displays); Low Detail skips ambient wakeups altogether (0% idle CPU)!
    if (!this.lowDetail && this._hasAmbientAnimations(state, map)) {
      if (!this._idleAnimTimer) {
        const delayMs = this.isPopout ? 100 : 72;
        this._idleAnimTimer = setTimeout(() => {
          this._idleAnimTimer = null;
          this.requestRender();
        }, delayMs);
      }
    }
  }

  _draw(now) {
    const g = this.g;
    let vw = this._viewWidth;
    let vh = this._viewHeight;
    if (!vw || vw < 4 || !vh || vh < 4) {
      const r = this.viewport.getBoundingClientRect();
      vw = r.width;
      vh = r.height;
      this._viewWidth = vw;
      this._viewHeight = vh;
    }
    if (vw < 4 || vh < 4) return;
    g.clearRect(0, 0, vw, vh);

    // Step smooth zoom-in / zoom-out camera transition if active
    if (this._camAnim) {
      const a = this._camAnim;
      const rawT = Math.min(1, (now - a.startTs) / Math.max(1, a.duration));
      const ease = a.phase === "depart" ? rawT * rawT : 1 - Math.pow(1 - rawT, 3);
      this.zoom = a.fromZoom + (a.toZoom - a.fromZoom) * ease;
      this.panX = a.fromPanX + (a.toPanX - a.fromPanX) * ease;
      this.panY = a.fromPanY + (a.toPanY - a.fromPanY) * ease;
      this._transitionFade = a.phase === "depart" ? rawT * 0.45 : (1 - rawT) * 0.45;
      if (rawT >= 1) {
        if (a.phase === "depart" && typeof a.onMidpoint === "function") {
          const cb = a.onMidpoint;
          this._camAnim = null;
          cb();
        } else {
          this._camAnim = null;
          this._transitionFade = 0;
          this._maybeBroadcastDMViewport(true);
        }
      }
    }

    // Smoothly mirror DM viewport when DM Master Control is active (centered for each player's screen!)
    if (!this._camAnim && this.isMasterControlLockedForViewer() && this._mirrorTarget) {
      const mt = this._mirrorTarget;
      const targetZoom = mt.zoom;
      const targetPanX = vw / 2 - mt.cx * targetZoom;
      const targetPanY = vh / 2 - mt.cy * targetZoom;
      const alpha = this.lowDetail ? 1 : 0.24;
      this.zoom += (targetZoom - this.zoom) * alpha;
      this.panX += (targetPanX - this.panX) * alpha;
      this.panY += (targetPanY - this.panY) * alpha;
      if (Math.abs(targetZoom - this.zoom) < 0.002) this.zoom = targetZoom;
      if (Math.abs(targetPanX - this.panX) < 0.4) this.panX = targetPanX;
      if (Math.abs(targetPanY - this.panY) < 0.4) this.panY = targetPanY;
    }

    const state = this.ctx.getState();
    const map = this.getActiveMap();
    if (!state || !map || state.map_hidden) return;

    const dm = this.isDM();
    const canManage = this.canManageActiveMap(map);
    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    const animNow = this.lowDetail ? 0 : now;

    g.save();
    g.translate(this.panX, this.panY);
    g.scale(this.zoom, this.zoom);

    // Map Frame Shadow (skipped blur in Low Detail Mode & Pop-Out Display)
    g.save();
    if (!this.lowDetail && !this.isPopout) {
      g.shadowColor = isLight ? "rgba(15,23,42,0.22)" : "rgba(0,0,0,0.58)";
      g.shadowBlur = 30;
      g.shadowOffsetY = 10;
    }
    g.fillStyle = isLight ? "#c4c7ce" : "#18191e";
    g.beginPath();
    g.roundRect(0, 0, map.width, map.height, 14);
    g.fill();
    g.restore();

    g.save();
    g.beginPath();
    g.roundRect(0, 0, map.width, map.height, 14);
    g.clip();

    const img = this._getMapImage(map.image_url);
    if (img) g.drawImage(img, 0, 0, map.width, map.height);

    // Grid
    if (map.grid_enabled) {
      const gs = Math.max(20, Number(map.grid_size || 64));
      const ox = Number(map.grid_offset_x || 0);
      const oy = Number(map.grid_offset_y || 0);
      g.strokeStyle = `rgba(255, 255, 255, ${Number(map.grid_opacity ?? 0.22)})`;
      g.lineWidth = Math.max(1 / this.zoom, 0.75);
      g.beginPath();
      for (let x = ox % gs; x <= map.width; x += gs) { if (x >= 0) { g.moveTo(x, 0); g.lineTo(x, map.height); } }
      for (let y = oy % gs; y <= map.height; y += gs) { if (y >= 0) { g.moveTo(0, y); g.lineTo(map.width, y); } }
      g.stroke();
    }

    // Room Exploration Mode: Mask unrevealed zones!
    const zones = map.zones || [];
    if (map.exploration_mode && zones.length > 0) {
      this._renderExplorationMask(g, map, zones, dm);
    }

    // DM sees labeled room outlines whenever zones exist
    if (dm && zones.length > 0) {
      for (const z of zones) {
        g.save();
        g.strokeStyle = z.revealed ? "rgba(255,255,255,0.45)" : "rgba(251,191,36,0.75)";
        g.lineWidth = 2 / this.zoom;
        g.setLineDash(z.revealed ? [] : [8 / this.zoom, 5 / this.zoom]);
        g.strokeRect(z.x, z.y, z.w, z.h);
        g.setLineDash([]);

        const lbl = `${z.name} · ${z.revealed ? "Open" : "Closed"}`;
        const fs = Math.max(10.5, Math.round(11.5 / Math.max(0.7, this.zoom)));
        g.font = `400 ${fs}px "Google Sans", "Plus Jakarta Sans", sans-serif`;
        const lw = g.measureText(lbl).width + 14;
        g.fillStyle = z.revealed ? "rgba(18, 20, 26, 0.78)" : "rgba(35, 26, 12, 0.88)";
        g.beginPath();
        g.roundRect(z.x + 8, z.y + 8, lw, fs + 8, 6);
        g.fill();
        g.fillStyle = z.revealed ? "#e4e4e7" : "#fcd34d";
        g.textBaseline = "middle";
        g.textAlign = "left";
        g.fillText(lbl, z.x + 15, z.y + 8 + (fs + 8) / 2);
        g.restore();
      }
    }

    // Map Decorations Layer (beds, torches, tables, rugs, traps, campfires, etc. — below tokens!)
    this._drawDecorationsLayer(g, animNow, canManage);

    // Live Zone Drawing Preview
    if (this.drawingZone) {
      const x = Math.min(this.drawingZone.startX, this.drawingZone.curX);
      const y = Math.min(this.drawingZone.startY, this.drawingZone.curY);
      const w = Math.abs(this.drawingZone.curX - this.drawingZone.startX);
      const h = Math.abs(this.drawingZone.curY - this.drawingZone.startY);
      g.save();
      g.fillStyle = "rgba(255,255,255,0.14)";
      g.fillRect(x, y, w, h);
      g.strokeStyle = "#ffffff";
      g.lineWidth = 2.5 / this.zoom;
      g.setLineDash([8 / this.zoom, 5 / this.zoom]);
      g.strokeRect(x, y, w, h);
      g.restore();
    }

    // Chests / Interactive Props
    for (const ch of this.getMapChests()) {
      const cx = this.draggingChest && this.draggingChest.chestId === ch.id ? this.draggingChest.curX : ch.x;
      const cy = this.draggingChest && this.draggingChest.chestId === ch.id ? this.draggingChest.curY : ch.y;
      g.save();
      if (ch.hidden && canManage) g.globalAlpha = 0.5;
      g.fillStyle = "rgba(0,0,0,0.4)";
      g.beginPath();
      g.roundRect(cx - 18, cy - 14, 36, 30, 7);
      g.fill();

      const chGrad = g.createLinearGradient(cx - 18, cy - 16, cx + 18, cy + 14);
      if (ch.opened) {
        chGrad.addColorStop(0, "#63666f");
        chGrad.addColorStop(1, "#3f4148");
      } else {
        chGrad.addColorStop(0, "#d97706");
        chGrad.addColorStop(1, "#92400e");
      }
      g.fillStyle = chGrad;
      g.strokeStyle = ch.locked ? "#fca5a5" : "#fde68a";
      g.lineWidth = 2.2;
      g.beginPath();
      g.roundRect(cx - 18, cy - 16, 36, 30, 7);
      g.fill();
      g.stroke();

      // Chest band & latch
      g.fillStyle = "#fde68a";
      g.fillRect(cx - 18, cy - 4, 36, 4);
      g.fillStyle = "#18181b";
      g.fillRect(cx - 4, cy - 6, 8, 8);

      const fs = Math.max(10, Math.round(11 / Math.max(0.75, this.zoom)));
      g.font = `400 ${fs}px "Google Sans", "Plus Jakarta Sans", sans-serif`;
      const clbl = `${ch.name}${ch.locked ? " 🔒" : ""}`;
      const cw = g.measureText(clbl).width + 10;
      g.fillStyle = "rgba(17,17,20,0.88)";
      g.beginPath();
      g.roundRect(cx - cw / 2, cy + 17, cw, fs + 6, 5);
      g.fill();
      g.fillStyle = "#fde68a";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(clbl, cx, cy + 17 + (fs + 6) / 2);
      g.restore();
    }

    // Active Initiative Turn Halo lookup
    const init = state.initiative || {};
    let activeTokenId = null;
    let activePlayerId = null;
    if (state.settings?.initiative_enabled && (init.entries || []).length > 0) {
      const activeEntry = init.active_entry_id
        ? init.entries.find((e) => e.id === init.active_entry_id)
        : init.entries[init.active_index || 0];
      if (activeEntry) {
        activeTokenId = activeEntry.token_id || null;
        activePlayerId = activeEntry.player_id || null;
      }
    }

    // Draw Sculpted Tokens (Remade Enemy Medallions + Polished Ally/Hero Markers)
    const myPlayerId = state.viewer?.player_id;
    const isEncounterBuilder = !dm && Boolean(state.viewer?.permissions?.is_encounter_builder);
    for (const tok of this.getMapTokens()) {
      let tx = tok.x;
      let ty = tok.y;
      if (this.draggingToken) {
        if (this.draggingToken.groupOrigins && this.draggingToken.groupOrigins[tok.id]) {
          const orig = this.draggingToken.groupOrigins[tok.id];
          tx = orig.x + (this.draggingToken.curX - this.draggingToken.startX);
          ty = orig.y + (this.draggingToken.curY - this.draggingToken.startY);
        } else if (this.draggingToken.tokenId === tok.id) {
          tx = this.draggingToken.curX;
          ty = this.draggingToken.curY;
        }
      }
      const drawSize = this.resizingToken && this.resizingToken.tokenId === tok.id ? this.resizingToken.previewSize : tok.size;
      const r = this.tokenRadius(tok, map, drawSize);
      const isSelected = this.selectedTokenId === tok.id || this.selectedTokenIds.has(tok.id);
      const isMine = !dm && tok.owner_player_id && tok.owner_player_id === myPlayerId;
      const isActiveTurn = (activeTokenId && tok.id === activeTokenId) || (activePlayerId && tok.owner_player_id === activePlayerId);

      drawSculptedToken(g, tok, tx, ty, r, {
        now: animNow,
        zoom: this.zoom,
        dm: canManage,
        isSelected,
        isMine,
        isEncounterBuilderMine: isEncounterBuilder && isMine,
        isActiveTurn,
        resizingToken: this.resizingToken,
        drawSize,
      });
    }

    // v2.2 Tactical Overlays: Spell AoE Templates, Distance Ruler, Grid Aligner & Marquee Box
    this._drawAoELayer(g, map);
    this._drawRulerPreview(g, map);
    this._drawGridAlignPreview(g);
    this._drawMarqueeBox(g);

    // Pass 1: Under-Fog Portals (Interaction Boxes / Doors), Markers & Annotations
    this._drawPortalsLayer(g, false, dm, animNow);
    this._drawAnnotationsLayer(g, false, dm);
    this._drawMarkersLayer(g, false, dm);

    // Freehand Fog of War Layer (procedurally textured dark grey, independent per map & room!)
    if (map.fog_enabled) this._renderFogLayer(g, map, dm);

    // Pass 2: Above-Fog Portals, Markers & Annotations
    this._drawPortalsLayer(g, true, dm, animNow);
    this._drawAnnotationsLayer(g, true, dm);
    this._drawMarkersLayer(g, true, dm);

    // No-Go Zones (Out-of-Bounds) Overlay (always shown to DM; shown to players if enabled or during bump flash)
    const bumpFlashAlpha = Math.max(0, 1 - (now - this._noGoBumpFlashTs) / 1200);
    const hasNoGo = (map.no_go_strokes || []).length > 0 || Boolean(this.pendingNoGoStroke);
    if (hasNoGo && (dm || map.no_go_visible_to_players || bumpFlashAlpha > 0.02)) {
      this._renderNoGoLayer(g, map, dm ? 0.92 : map.no_go_visible_to_players ? 0.65 : bumpFlashAlpha * 0.72);
    }

    // Live No-Go Box Drawing Preview
    if (dm && this.drawingNoGoBox) {
      const nb = this.drawingNoGoBox;
      const x = Math.min(nb.startX, nb.curX);
      const y = Math.min(nb.startY, nb.curY);
      const w = Math.abs(nb.curX - nb.startX);
      const h = Math.abs(nb.curY - nb.startY);
      g.save();
      g.fillStyle = "rgba(220, 38, 38, 0.24)";
      g.fillRect(x, y, w, h);
      g.strokeStyle = "#f87171";
      g.lineWidth = 2.4 / this.zoom;
      g.setLineDash([7 / this.zoom, 4 / this.zoom]);
      g.strokeRect(x, y, w, h);
      g.setLineDash([]);
      g.restore();
    }

    // DM Selected Portal Box or No-Go Rect Corner Resize Handles
    if (dm) {
      this._drawBoxResizeHandles(g, map);
    }

    // Live Out-of-Bounds Feedback while Player drags token over a No-Go Zone
    if (!dm && this.draggingToken && this.draggingToken.moved) {
      const dt = this.draggingToken;
      if (this.isPointInNoGoZone(map, dt.curX, dt.curY)) {
        g.save();
        g.beginPath();
        g.arc(dt.curX, dt.curY, 34, 0, Math.PI * 2);
        g.strokeStyle = "#ef4444";
        g.lineWidth = 3 / this.zoom;
        g.setLineDash([5 / this.zoom, 4 / this.zoom]);
        g.stroke();
        g.setLineDash([]);
        const fs = Math.max(10.5, Math.round(11.5 / Math.max(0.7, this.zoom)));
        g.font = `400 ${fs}px "Google Sans", sans-serif`;
        const msg = "OUT OF BOUNDS";
        const tw = g.measureText(msg).width + 12;
        g.fillStyle = "rgba(127, 29, 29, 0.94)";
        g.beginPath();
        g.roundRect(dt.curX - tw / 2, dt.curY - 54, tw, fs + 7, 6);
        g.fill();
        g.fillStyle = "#fecaca";
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText(msg, dt.curX, dt.curY - 54 + (fs + 7) / 2);
        g.restore();
      }
    }

    // Live Crop-Room / Interaction Box Drawing Preview
    if (dm && this.drawingPortalBox) {
      const pb = this.drawingPortalBox;
      const x = Math.min(pb.startX, pb.curX);
      const y = Math.min(pb.startY, pb.curY);
      const w = Math.abs(pb.curX - pb.startX);
      const h = Math.abs(pb.curY - pb.startY);
      const isCrop = pb.mode === "crop_room";
      g.save();
      g.fillStyle = isCrop ? "rgba(34, 197, 94, 0.16)" : "rgba(96, 165, 250, 0.18)";
      g.fillRect(x, y, w, h);
      g.strokeStyle = isCrop ? "#4ade80" : "#60a5fa";
      g.lineWidth = 2.5 / this.zoom;
      g.setLineDash([8 / this.zoom, 5 / this.zoom]);
      g.strokeRect(x, y, w, h);
      g.setLineDash([]);
      const lbl = isCrop ? `Crop Room (${Math.round(w)}×${Math.round(h)})` : `Room Box (${Math.round(w)}×${Math.round(h)})`;
      const fs = Math.max(11, Math.round(12 / Math.max(0.7, this.zoom)));
      g.font = `400 ${fs}px "Google Sans", "Plus Jakarta Sans", sans-serif`;
      const tw = g.measureText(lbl).width + 14;
      g.fillStyle = "rgba(15, 17, 22, 0.9)";
      g.beginPath();
      g.roundRect(x + 6, y + 6, tw, fs + 8, 6);
      g.fill();
      g.fillStyle = isCrop ? "#86efac" : "#93c5fd";
      g.textBaseline = "middle";
      g.textAlign = "left";
      g.fillText(lbl, x + 13, y + 6 + (fs + 8) / 2);
      g.restore();
    }

    // Live Annotation Drawing Preview
    if (this.drawingAnnotation) {
      this._drawSingleAnnotation(g, this.drawingAnnotation, true);
    }

    // Live Fog Box / Circle / Polygon Previews
    if (dm && map.fog_enabled) {
      if (this.drawingFogBox) {
        const x = Math.min(this.drawingFogBox.startX, this.drawingFogBox.curX);
        const y = Math.min(this.drawingFogBox.startY, this.drawingFogBox.curY);
        const w = Math.abs(this.drawingFogBox.curX - this.drawingFogBox.startX);
        const h = Math.abs(this.drawingFogBox.curY - this.drawingFogBox.startY);
        const isHide = this.drawingFogBox.mode === "hide";
        g.save();
        g.fillStyle = isHide ? "rgba(239,68,68,0.16)" : "rgba(255,255,255,0.16)";
        g.fillRect(x, y, w, h);
        g.strokeStyle = isHide ? "#ef4444" : "#ffffff";
        g.lineWidth = 2 / this.zoom;
        g.setLineDash([7 / this.zoom, 4 / this.zoom]);
        g.strokeRect(x, y, w, h);
        g.restore();
      }
      if (this.drawingFogCircle) {
        const isHide = this.drawingFogCircle.mode === "hide";
        g.save();
        g.beginPath();
        g.arc(this.drawingFogCircle.cx, this.drawingFogCircle.cy, this.drawingFogCircle.r, 0, Math.PI * 2);
        g.fillStyle = isHide ? "rgba(239,68,68,0.14)" : "rgba(255,255,255,0.14)";
        g.fill();
        g.strokeStyle = isHide ? "#ef4444" : "#ffffff";
        g.lineWidth = 2 / this.zoom;
        g.setLineDash([7 / this.zoom, 4 / this.zoom]);
        g.stroke();
        g.restore();
      }
      if (this.fogPolyPoints.length > 0) {
        const isHide = this.fogTool === "hide_poly";
        g.save();
        g.beginPath();
        g.moveTo(this.fogPolyPoints[0][0], this.fogPolyPoints[0][1]);
        for (let i = 1; i < this.fogPolyPoints.length; i++) {
          g.lineTo(this.fogPolyPoints[i][0], this.fogPolyPoints[i][1]);
        }
        if (this.hoverWorld) g.lineTo(this.hoverWorld.x, this.hoverWorld.y);
        g.fillStyle = isHide ? "rgba(239,68,68,0.14)" : "rgba(255,255,255,0.14)";
        if (this.fogPolyPoints.length >= 2) g.fill();
        g.strokeStyle = isHide ? "#ef4444" : "#ffffff";
        g.lineWidth = 2 / this.zoom;
        g.setLineDash([6 / this.zoom, 4 / this.zoom]);
        g.stroke();
        g.setLineDash([]);
        for (let i = 0; i < this.fogPolyPoints.length; i++) {
          const [px, py] = this.fogPolyPoints[i];
          g.beginPath();
          g.arc(px, py, (i === 0 ? 6.5 : 4.5) / Math.max(0.5, this.zoom), 0, Math.PI * 2);
          g.fillStyle = i === 0 ? "#22c55e" : "#ffffff";
          g.fill();
        }
        g.restore();
      }
    }

    // No-Go Brush Cursor Reticle
    if (dm && (this.noGoTool === "brush" || this.noGoTool === "erase") && this.hoverWorld) {
      g.save();
      g.beginPath();
      g.arc(this.hoverWorld.x, this.hoverWorld.y, this.noGoBrushRadius, 0, Math.PI * 2);
      g.strokeStyle = this.noGoTool === "erase" ? "rgba(255,255,255,0.88)" : "rgba(248,113,113,0.92)";
      g.lineWidth = 2 / this.zoom;
      g.setLineDash([6 / this.zoom, 4 / this.zoom]);
      g.stroke();
      g.setLineDash([]);
      g.restore();
    }

    // Fog Brush Cursor (shows soft feather inner core + outer fade boundary for Brush tools!)
    if (dm && map.fog_enabled && (this.fogTool === "reveal" || this.fogTool === "hide") && this.hoverWorld) {
      const featherFrac = Math.max(0, Math.min(1, (this.fogBrushFeather || 0) / 100));
      g.save();
      g.beginPath();
      g.arc(this.hoverWorld.x, this.hoverWorld.y, this.fogBrushRadius, 0, Math.PI * 2);
      g.strokeStyle = this.fogTool === "reveal" ? "rgba(255,255,255,0.88)" : "rgba(239,68,68,0.88)";
      g.lineWidth = 2 / this.zoom;
      g.setLineDash([6 / this.zoom, 4 / this.zoom]);
      g.stroke();
      if (featherFrac > 0.02) {
        const innerR = Math.max(4, this.fogBrushRadius * (1 - featherFrac * 0.58));
        g.beginPath();
        g.arc(this.hoverWorld.x, this.hoverWorld.y, innerR, 0, Math.PI * 2);
        g.strokeStyle = this.fogTool === "reveal" ? "rgba(255,255,255,0.42)" : "rgba(239,68,68,0.42)";
        g.lineWidth = 1.4 / this.zoom;
        g.setLineDash([3 / this.zoom, 4 / this.zoom]);
        g.stroke();
      }
      g.setLineDash([]);
      g.restore();
    }

    this._drawBuilderCropPreview(g);

    // Pings
    this.pings = this.pings.filter((p) => now - p.startTs < 2200);
    for (const p of this.pings) {
      if (p.map_id !== map.id) continue;
      const t = (now - p.startTs) / 2200;
      g.save();
      g.beginPath();
      g.arc(p.x, p.y, 14 + t * 88, 0, Math.PI * 2);
      g.strokeStyle = p.color || "#ffffff";
      g.globalAlpha = 1 - t;
      g.lineWidth = 3.5 / this.zoom;
      g.stroke();
      g.fillStyle = "#ffffff";
      g.font = `400 ${Math.round(12 / Math.max(0.75, this.zoom))}px "Google Sans", "Plus Jakarta Sans", sans-serif`;
      g.textAlign = "center";
      g.fillText(p.label || "Ping", p.x, p.y - 14);
      g.restore();
    }

    // Live Player Map Pointers (DM Pointer Mode)
    this._drawRemotePointers(g, map, now);

    g.restore();

    g.strokeStyle = isLight ? "rgba(15,23,42,0.18)" : "rgba(255,255,255,0.14)";
    g.lineWidth = 1.5 / this.zoom;
    g.beginPath();
    g.roundRect(0, 0, map.width, map.height, 14);
    g.stroke();
    g.restore();

    // Subtle radial feedback ring during touch long-press (context menu hold)
    if (this._longPress && !this._longPress.fired) {
      const elapsed = now - this._longPress.startTs;
      if (elapsed > 110) {
        const progress = Math.max(0, Math.min(1, (elapsed - 110) / 350));
        const vpRect = this.viewport.getBoundingClientRect();
        const sx = this._longPress.clientX - vpRect.left;
        const sy = this._longPress.clientY - vpRect.top;
        g.save();
        g.beginPath();
        g.arc(sx, sy, 26, 0, Math.PI * 2);
        g.strokeStyle = isLight ? "rgba(20, 21, 25, 0.2)" : "rgba(255, 255, 255, 0.22)";
        g.lineWidth = 3;
        g.stroke();
        g.beginPath();
        g.arc(sx, sy, 26, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progress);
        g.strokeStyle = isLight ? "#1b1d22" : "#f3f4f7";
        g.lineWidth = 3;
        g.lineCap = "round";
        g.stroke();
        g.restore();
      }
    }

    // Floating Brush Size Feedback Pill when using Scroll Wheel in Fog / No-Go Brush mode
    if (this._brushHudMsg && now < this._brushHudMsg.untilTs) {
      g.save();
      const text = this._brushHudMsg.text;
      g.font = '400 12.5px "Google Sans", "Plus Jakarta Sans", sans-serif';
      const tw = g.measureText(text).width + 24;
      const px = (vw - tw) / 2;
      const py = vh - 68;
      g.fillStyle = "rgba(15, 16, 21, 0.92)";
      g.beginPath();
      g.roundRect(px, py, tw, 30, 999);
      g.fill();
      g.strokeStyle = "rgba(255,255,255,0.18)";
      g.lineWidth = 1;
      g.stroke();
      g.fillStyle = "#f4f5f7";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(text, px + tw / 2, py + 15.5);
      g.restore();
    }

    // Smooth subtle vignette fade during zoom-in / zoom-out room switch
    if (this._transitionFade > 0.005) {
      g.save();
      g.fillStyle = isLight ? `rgba(244,245,248,${this._transitionFade})` : `rgba(12,13,17,${this._transitionFade})`;
      g.fillRect(0, 0, vw, vh);
      g.restore();
    }
  }

  _drawRemotePointers(g, map, now) {
    if (!this.remotePointers || this.remotePointers.size === 0) return;
    const invZoom = 1 / Math.max(0.35, this.zoom);
    const staleStartMs = 2400;
    const staleEndMs = 2900;
    const dt = Math.min(0.1, Math.max(0.001, (now - (this._lastPointerDrawTs || now)) / 1000));
    this._lastPointerDrawTs = now;
    const remoteAlpha = 1 - Math.exp(-dt * 20);

    for (const [id, ptr] of this.remotePointers.entries()) {
      const age = now - ptr.lastUpdateTs;
      if (ptr.pulses && ptr.pulses.length > 0) {
        ptr.pulses = ptr.pulses.filter((p) => now - p.startTs < 850);
      }
      const hasPulses = Boolean(ptr.pulses && ptr.pulses.length > 0);

      // Expire stale pointers automatically so stationary touch taps fade away cleanly
      if ((!ptr.active && !hasPulses) || (age > staleEndMs && !hasPulses)) {
        this.remotePointers.delete(id);
        continue;
      }
      if (ptr.map_id !== map.id) continue;

      if (ptr.isLocal || this.lowDetail) {
        ptr.drawX = ptr.x;
        ptr.drawY = ptr.y;
      } else {
        ptr.drawX += (ptr.x - ptr.drawX) * remoteAlpha;
        ptr.drawY += (ptr.y - ptr.drawY) * remoteAlpha;
        if (Math.abs(ptr.x - ptr.drawX) < 0.25) ptr.drawX = ptr.x;
        if (Math.abs(ptr.y - ptr.drawY) < 0.25) ptr.drawY = ptr.y;
      }

      const fadeAlpha = !ptr.active
        ? 0
        : age <= staleStartMs
          ? 1
          : Math.max(0, 1 - (age - staleStartMs) / (staleEndMs - staleStartMs));
      const color = ptr.color || "#3b82f6";

      g.save();

      // Expanding click/tap pulse rings
      if (hasPulses) {
        for (const p of ptr.pulses) {
          const t = Math.min(1, Math.max(0, (now - p.startTs) / 850));
          const easeOut = 1 - Math.pow(1 - t, 3);
          const ringR = (10 + easeOut * 44) * invZoom;
          g.save();
          g.beginPath();
          g.arc(ptr.drawX, ptr.drawY, ringR, 0, Math.PI * 2);
          g.strokeStyle = color;
          g.globalAlpha = (1 - t) * 0.92;
          g.lineWidth = Math.max(1.5, 3 * invZoom);
          g.stroke();
          g.restore();
        }
      }

      if (fadeAlpha > 0.02) {
        g.globalAlpha = fadeAlpha;
        const dotR = 7.5 * invZoom;
        const haloR = 14.5 * invZoom;

        // Soft outer halo ring
        g.beginPath();
        g.arc(ptr.drawX, ptr.drawY, haloR, 0, Math.PI * 2);
        g.fillStyle = color;
        g.globalAlpha = fadeAlpha * (this.lowDetail ? 0.18 : 0.26);
        g.fill();
        g.globalAlpha = fadeAlpha;

        // Main colored beacon dot with dark contrast ring
        g.beginPath();
        g.arc(ptr.drawX, ptr.drawY, dotR, 0, Math.PI * 2);
        g.fillStyle = color;
        g.fill();
        g.lineWidth = Math.max(1.5, 2.2 * invZoom);
        g.strokeStyle = "rgba(15, 16, 20, 0.9)";
        g.stroke();

        // Crisp white inner core
        g.beginPath();
        g.arc(ptr.drawX, ptr.drawY, dotR * 0.42, 0, Math.PI * 2);
        g.fillStyle = "#ffffff";
        g.fill();

        // Floating name pill next to pointer
        const lbl = String(ptr.label || "Player");
        const fs = Math.round(11.5 * invZoom);
        g.font = `400 ${fs}px "Google Sans", "Plus Jakarta Sans", sans-serif`;
        const padX = 8 * invZoom;
        const pillH = Math.round(20 * invZoom);
        const tw = g.measureText(lbl).width + padX * 2;
        const bx = ptr.drawX + 13 * invZoom;
        const by = ptr.drawY - pillH / 2;

        g.fillStyle = "rgba(15, 16, 21, 0.9)";
        g.beginPath();
        g.roundRect(bx, by, tw, pillH, 999);
        g.fill();
        g.strokeStyle = color;
        g.lineWidth = Math.max(1, 1.4 * invZoom);
        g.stroke();

        g.fillStyle = "#f4f5f7";
        g.textAlign = "left";
        g.textBaseline = "middle";
        g.fillText(lbl, bx + padX, by + pillH / 2 + 0.5 * invZoom);
      }

      g.restore();
    }
  }

  _renderNoGoLayer(g, map, alpha = 0.85) {
    const strokes = map.no_go_strokes || [];
    const pendingPts = this.pendingNoGoStroke ? this.pendingNoGoStroke.points.length : 0;
    const resizeKey = this.resizingBox && this.resizingBox.kind === "nogo"
      ? `${this.resizingBox.id}:${Math.round(this.resizingBox.x)},${Math.round(this.resizingBox.y)},${Math.round(this.resizingBox.w)},${Math.round(this.resizingBox.h)}`
      : "";
    const sig = `${map.id}|${map.width}x${map.height}|${this._hashStrokeList(strokes)}|${pendingPts}|${resizeKey}`;

    if (this._lastNoGoSig !== sig) {
      this._lastNoGoSig = sig;
      if (this.noGoCanvas.width !== map.width || this.noGoCanvas.height !== map.height) {
        this.noGoCanvas.width = map.width;
        this.noGoCanvas.height = map.height;
      }
      const ng = this.noGoCtx;
      ng.clearRect(0, 0, map.width, map.height);
      const pattern = ng.createPattern(this._noGoHatchTile, "repeat") || "rgba(220,38,38,0.28)";

      const drawStroke = (st) => {
        const isErase = st.mode === "erase";
        ng.save();
        ng.globalCompositeOperation = isErase ? "destination-out" : "source-over";
        ng.fillStyle = isErase ? "#000" : pattern;
        ng.strokeStyle = isErase ? "#000" : "rgba(248, 113, 113, 0.85)";
        const shape = st.shape || "rect";
        if (shape === "rect") {
          const isResizing = this.resizingBox && this.resizingBox.kind === "nogo" && this.resizingBox.id === st.id;
          const rx = isResizing ? this.resizingBox.x : st.x;
          const ry = isResizing ? this.resizingBox.y : st.y;
          const rw = isResizing ? this.resizingBox.w : st.w;
          const rh = isResizing ? this.resizingBox.h : st.h;
          ng.fillRect(rx, ry, rw, rh);
          if (!isErase) {
            ng.lineWidth = 2.2;
            ng.setLineDash([7, 4]);
            ng.strokeRect(rx, ry, rw, rh);
          }
        } else if (shape === "circle") {
          ng.beginPath();
          ng.arc(st.x, st.y, st.r || 36, 0, Math.PI * 2);
          ng.fill();
        } else if (shape === "path") {
          const pts = st.points || [];
          const r = Number(st.r || 36);
          if (pts.length === 1) {
            ng.beginPath();
            ng.arc(pts[0][0], pts[0][1], r, 0, Math.PI * 2);
            ng.fill();
          } else if (pts.length > 1) {
            ng.lineCap = "round";
            ng.lineJoin = "round";
            ng.lineWidth = r * 2;
            ng.strokeStyle = isErase ? "#000" : pattern;
            ng.beginPath();
            ng.moveTo(pts[0][0], pts[0][1]);
            for (let i = 1; i < pts.length; i++) ng.lineTo(pts[i][0], pts[i][1]);
            ng.stroke();
          }
        }
        ng.restore();
      };

      for (const st of strokes) drawStroke(st);
      if (this.pendingNoGoStroke) drawStroke(this.pendingNoGoStroke);
    }

    g.save();
    g.globalAlpha = Math.max(0, Math.min(1, alpha));
    g.drawImage(this.noGoCanvas, 0, 0);
    g.restore();
  }

  _drawBoxResizeHandles(g, map) {
    let target = null;
    if (this.resizingBox) {
      target = this.resizingBox;
    } else if (this.selectedPortalId) {
      const prt = this.getMapPortals().find((p) => p.id === this.selectedPortalId && p.kind === "room_box");
      if (prt) target = { kind: "portal", x: prt.x, y: prt.y, w: prt.w, h: prt.h };
    } else if (this.selectedNoGoId) {
      const ng = (map.no_go_strokes || []).find((s) => s.id === this.selectedNoGoId && s.shape === "rect" && s.mode !== "erase");
      if (ng) target = { kind: "nogo", x: ng.x, y: ng.y, w: ng.w, h: ng.h };
    }
    if (!target) return;

    const hr = Math.max(6, 7 / Math.max(0.55, this.zoom));
    g.save();
    g.strokeStyle = target.kind === "nogo" ? "#f87171" : "#ffffff";
    g.lineWidth = 2 / this.zoom;
    g.strokeRect(target.x, target.y, target.w, target.h);

    const pts = [
      [target.x, target.y],
      [target.x + target.w, target.y],
      [target.x, target.y + target.h],
      [target.x + target.w, target.y + target.h],
    ];
    for (const [hx, hy] of pts) {
      g.beginPath();
      g.arc(hx, hy, hr, 0, Math.PI * 2);
      g.fillStyle = "#ffffff";
      g.fill();
      g.strokeStyle = "#111216";
      g.lineWidth = 1.8 / this.zoom;
      g.stroke();
    }
    g.restore();
  }

  _drawDecorationsLayer(g, now, isDM) {
    const decs = this.getMapDecorations();
    for (const dec of decs) {
      const dx = this.draggingDecoration && this.draggingDecoration.decorationId === dec.id ? this.draggingDecoration.curX : dec.x;
      const dy = this.draggingDecoration && this.draggingDecoration.decorationId === dec.id ? this.draggingDecoration.curY : dec.y;
      drawDecoration(g, dec, now, isDM, dx, dy);
      if (isDM && this.selectedDecorationId === dec.id) {
        g.save();
        g.strokeStyle = "rgba(255,255,255,0.75)";
        g.lineWidth = 1.5 / this.zoom;
        g.setLineDash([4 / this.zoom, 3 / this.zoom]);
        g.beginPath();
        g.arc(dx, dy, 26 * Number(dec.scale || 1.0), 0, Math.PI * 2);
        g.stroke();
        g.restore();
      }
    }
  }

  _drawPortalsLayer(g, aboveFogPass, isDM, now) {
    const portals = this.getMapPortals();
    const state = this.ctx.getState();
    const maps = state?.maps || [];
    const hw = this.hoverWorld;

    for (const prt of portals) {
      if (Boolean(prt.above_fog) !== Boolean(aboveFogPass)) continue;
      const target = prt.target_map_id ? maps.find((m) => m.id === prt.target_map_id) : null;

      if (prt.kind === "room_box") {
        const hovered = hw && hw.x >= prt.x && hw.x <= prt.x + prt.w && hw.y >= prt.y && hw.y <= prt.y + prt.h;
        const col = prt.color || "#60a5fa";
        g.save();
        if (prt.hidden && isDM) g.globalAlpha = 0.5;
        g.fillStyle = hovered ? "rgba(96, 165, 250, 0.22)" : "rgba(96, 165, 250, 0.09)";
        g.beginPath();
        g.roundRect(prt.x, prt.y, prt.w, prt.h, 8);
        g.fill();

        g.strokeStyle = hovered ? "#ffffff" : col;
        g.lineWidth = (hovered ? 2.8 : 1.9) / this.zoom;
        g.setLineDash(target ? [] : [7 / this.zoom, 5 / this.zoom]);
        g.stroke();
        g.setLineDash([]);

        // Corner L-brackets for sleek tactical room-box feel
        const bl = Math.min(18, prt.w * 0.2, prt.h * 0.2);
        g.strokeStyle = "#ffffff";
        g.lineWidth = 2.4 / this.zoom;
        g.beginPath();
        g.moveTo(prt.x, prt.y + bl); g.lineTo(prt.x, prt.y); g.lineTo(prt.x + bl, prt.y);
        g.moveTo(prt.x + prt.w - bl, prt.y); g.lineTo(prt.x + prt.w, prt.y); g.lineTo(prt.x + prt.w, prt.y + bl);
        g.moveTo(prt.x, prt.y + prt.h - bl); g.lineTo(prt.x, prt.y + prt.h); g.lineTo(prt.x + bl, prt.y + prt.h);
        g.moveTo(prt.x + prt.w - bl, prt.y + prt.h); g.lineTo(prt.x + prt.w, prt.y + prt.h); g.lineTo(prt.x + prt.w, prt.y + prt.h - bl);
        g.stroke();

        // Floating Room Box Label Badge
        const fs = Math.max(11, Math.round(12 / Math.max(0.68, this.zoom)));
        g.font = `400 ${fs}px "Google Sans", "Plus Jakarta Sans", sans-serif`;
        const sub = hovered ? " · Double-Click to Enter" : target ? " ↗" : isDM ? " (Unlinked)" : "";
        const lbl = `${prt.label || target?.name || "Room"}${sub}`;
        const tw = g.measureText(lbl).width + 16;
        const th = fs + 8;
        const lx = prt.x + prt.w / 2;
        const ly = prt.y + prt.h / 2;
        g.fillStyle = "rgba(14, 16, 22, 0.88)";
        g.beginPath();
        g.roundRect(lx - tw / 2, ly - th / 2, tw, th, 7);
        g.fill();
        g.strokeStyle = hovered ? "#ffffff" : col;
        g.lineWidth = 1.2 / this.zoom;
        g.stroke();
        g.fillStyle = "#f4f5f7";
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText(lbl, lx, ly + 0.5);
        g.restore();
      } else {
        // Point Door or Hidden Door
        const px = this.draggingPortal && this.draggingPortal.portalId === prt.id ? this.draggingPortal.curX : prt.x;
        const py = this.draggingPortal && this.draggingPortal.portalId === prt.id ? this.draggingPortal.curY : prt.y;
        const isHiddenDoor = prt.kind === "hidden_door";
        const hovered = hw && Math.hypot(hw.x - px, hw.y - py) <= Math.max(22, 24 / Math.max(0.6, this.zoom));
        const r = 17;

        g.save();
        if (prt.hidden && isDM) g.globalAlpha = 0.5;

        // Subtle shimmer ring on unopened hidden door clue
        if (isHiddenDoor && !prt.opened) {
          const pulse = this.lowDetail ? 0.55 : (0.35 + 0.3 * Math.sin(now / 360));
          g.beginPath();
          g.arc(px, py, r + 5, 0, Math.PI * 2);
          g.strokeStyle = `rgba(192, 132, 252, ${pulse})`;
          g.lineWidth = 2.2;
          g.setLineDash([4, 3]);
          g.stroke();
          g.setLineDash([]);
        }

        // Badge body
        g.fillStyle = "rgba(0,0,0,0.45)";
        g.beginPath();
        g.arc(px, py + 2.5, r, 0, Math.PI * 2);
        g.fill();

        const fillCol = isHiddenDoor ? (prt.opened ? "#7e22ce" : "#4c1d95") : prt.locked ? "#991b1b" : "#b45309";
        g.beginPath();
        g.arc(px, py, r, 0, Math.PI * 2);
        g.fillStyle = fillCol;
        g.fill();
        g.strokeStyle = hovered ? "#ffffff" : isHiddenDoor ? "#d8b4fe" : "#fde68a";
        g.lineWidth = hovered ? 2.8 : 2;
        if (isHiddenDoor && !prt.opened) g.setLineDash([4, 3]);
        g.stroke();
        g.setLineDash([]);

        // Door / Secret glyph
        g.fillStyle = "#ffffff";
        g.font = '400 13px "Google Sans", "Plus Jakarta Sans", sans-serif';
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText(isHiddenDoor ? (prt.opened ? "◈" : "?") : prt.locked ? "🔒" : "🚪", px, py + 0.5);

        // Label pill
        const fs = Math.max(10.5, Math.round(11.5 / Math.max(0.72, this.zoom)));
        g.font = `400 ${fs}px "Google Sans", "Plus Jakarta Sans", sans-serif`;
        const lbl = isDM && isHiddenDoor
          ? `Secret: ${prt.label}${prt.opened ? " (Open)" : " (Closed)"}`
          : prt.label || (isHiddenDoor ? "Suspicious Wall (?)" : "Door");
        const lw = g.measureText(lbl).width + 12;
        const lh = fs + 6;
        g.fillStyle = "rgba(15, 16, 21, 0.9)";
        g.beginPath();
        g.roundRect(px - lw / 2, py + r + 4, lw, lh, 6);
        g.fill();
        g.strokeStyle = isHiddenDoor ? "rgba(216,180,254,0.55)" : "rgba(253,230,138,0.45)";
        g.lineWidth = 1;
        g.stroke();
        g.fillStyle = "#f4f5f7";
        g.fillText(lbl, px, py + r + 4 + lh / 2 + 0.5);
        g.restore();
      }
    }
  }

  // --- Crop Room & Portal Link Modals ---

  openCropRoomModal(sourceMap, x, y, w, h, existingPortalId = null) {
    this.ctx.openModal(
      "Crop Room from Big Map",
      `<form id="crop-room-form" class="form-stack">
        <div style="font-size:12px; color:var(--text-secondary);">
          Cropping region <span class="mono">${Math.round(w)}×${Math.round(h)} px</span> from <span>${esc(sourceMap.name)}</span> into a standalone linked Room map with its own independent Fog of War.
        </div>
        <div>
          <label class="field-label">New Room Name</label>
          <input id="cr-name" class="input" style="width:100%;" placeholder="e.g. Throne Room, Tavern Cellar, Guard Post" required autofocus />
        </div>
        <div class="form-row">
          <div>
            <label class="field-label">Room Grid Size (px)</label>
            <input id="cr-grid" class="input mono" type="number" min="20" max="200" value="${Number(sourceMap.grid_size || 64)}" style="width:100%;" />
          </div>
          <div style="display:flex; align-items:flex-end; padding-bottom:6px;">
            <label class="switch"><input id="cr-fog" type="checkbox" /><span>Start with Room Fog On</span></label>
          </div>
        </div>
        <label class="switch">
          <input id="cr-enter" type="checkbox" checked />
          <span>Zoom smoothly into the new Room immediately after cropping</span>
        </label>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn" id="modal-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary" id="btn-crop-submit">Crop &amp; Create Room</button>
        </div>
      </form>`,
      (root) => {
        root.querySelector("#modal-cancel").addEventListener("click", () => this.ctx.closeModal());
        root.querySelector("#crop-room-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          const btn = root.querySelector("#btn-crop-submit");
          if (btn) { btn.disabled = true; btn.textContent = "Cropping..."; }
          const name = root.querySelector("#cr-name").value.trim() || "Cropped Room";
          const grid_size = Number(root.querySelector("#cr-grid").value || 64);
          const fog_enabled = root.querySelector("#cr-fog").checked;
          const enterNow = root.querySelector("#cr-enter").checked;
          try {
            const res = await fetch("/api/maps/crop-room", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-DM-Token": this.ctx.getAuth().token,
              },
              body: JSON.stringify({
                source_map_id: sourceMap.id,
                name,
                x, y, w, h,
                grid_size,
                fog_enabled,
                portal_id: existingPortalId,
                create_portal: !existingPortalId,
                activate: false,
              }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.detail || "Could not crop room");
            this.ctx.closeModal();
            this.ctx.showToast(`Created linked room "${data.room.name}"! Double-click its box anytime to zoom in.`, "success");
            if (enterNow && data.room?.id) {
              setTimeout(() => {
                this.animateZoomToMap(data.room.id, {
                  direction: "in",
                  focusRect: { x, y, w, h },
                  syncServer: this.dmSyncParty,
                });
              }, 120);
            }
          } catch (err) {
            this.ctx.showToast(err.message, "error");
            if (btn) { btn.disabled = false; btn.textContent = "Crop & Create Room"; }
          }
        });
      }
    );
  }

  openAddPortalModal(kind = "room_box", x = 200, y = 200, w = 180, h = 140) {
    this._openPortalFormModal(null, this.getActiveMap(), kind, x, y, w, h);
  }

  openEditPortalModal(portal, map = null) {
    this._openPortalFormModal(portal, map || this.getActiveMap(), portal.kind, portal.x, portal.y, portal.w, portal.h);
  }

  _openPortalFormModal(existing, map, kind, x, y, w, h) {
    const state = this.ctx.getState();
    if (!map || !state) return;
    const otherMaps = (state.maps || []).filter((m) => m.id !== map.id);
    const rooms = otherMaps.filter((m) => m.map_kind === "room");
    const worlds = otherMaps.filter((m) => m.map_kind !== "room");
    const curTarget = existing?.target_map_id || "";

    const targetOpts = [
      `<option value="">— Link later (or crop room) —</option>`,
      ...(rooms.length ? [`<optgroup label="Rooms">${rooms.map((r) => `<option value="${esc(r.id)}" ${curTarget === r.id ? "selected" : ""}>${esc(r.name)}</option>`).join("")}</optgroup>`] : []),
      ...(worlds.length ? [`<optgroup label="Whole Maps">${worlds.map((m) => `<option value="${esc(m.id)}" ${curTarget === m.id ? "selected" : ""}>${esc(m.name)}</option>`).join("")}</optgroup>`] : []),
    ].join("");

    const isBox = kind === "room_box";
    const isHiddenDoor = kind === "hidden_door";
    const title = existing
      ? `Edit ${isHiddenDoor ? "Hidden Door" : isBox ? "Room Interaction Box" : "Linked Door"}`
      : isHiddenDoor
      ? "Place Hidden Door (Requires DM Approval)"
      : isBox
      ? "Link Room Interaction Box"
      : "Place Linked Door";

    this.ctx.openModal(
      title,
      `<form id="portal-form" class="form-stack">
        <div class="form-row">
          <div>
            <label class="field-label">Label / Name</label>
            <input id="pf-label" class="input" style="width:100%;" placeholder="${isHiddenDoor ? "e.g. Secret Bookcase Passage" : isBox ? "e.g. Guard Barracks" : "e.g. Oak Door to Kitchen"}" value="${esc(existing?.label || "")}" required autofocus />
          </div>
          <div>
            <label class="field-label">Portal Type</label>
            <select id="pf-kind" class="select" style="width:100%;">
              <option value="room_box" ${kind === "room_box" ? "selected" : ""}>Interaction Box (Double-Click Room)</option>
              <option value="door" ${kind === "door" ? "selected" : ""}>Standard Linked Door</option>
              <option value="hidden_door" ${kind === "hidden_door" ? "selected" : ""}>Hidden Door (Ask DM to Open)</option>
            </select>
          </div>
        </div>
        <div>
          <label class="field-label">Destination Room / Map</label>
          <select id="pf-target" class="select" style="width:100%;">${targetOpts}</select>
        </div>
        <div style="display:flex; flex-direction:column; gap:7px;">
          <label class="switch">
            <input id="pf-locked" type="checkbox" ${existing?.locked ? "checked" : ""} />
            <span>Locked (players must ask DM to unlock)</span>
          </label>
          <label class="switch">
            <input id="pf-clue" type="checkbox" ${(existing ? existing.clue_visible : true) ? "checked" : ""} />
            <span>Show subtle clue ("Suspicious Wall ?") to players before opening hidden door</span>
          </label>
          <label class="switch">
            <input id="pf-above-fog" type="checkbox" ${existing?.above_fog ? "checked" : ""} />
            <span>Show above Fog of War (unchecked = hidden until fog is cleared)</span>
          </label>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-top:4px; flex-wrap:wrap;">
          ${!existing && isBox ? `<button type="button" class="btn btn-sm" id="btn-pf-crop-instead">Crop This Box into New Room Instead</button>` : `<span></span>`}
          <div style="display:flex; gap:8px;">
            <button type="button" class="btn" id="modal-cancel">Cancel</button>
            <button type="submit" class="btn btn-primary">${existing ? "Save Link" : "Place"}</button>
          </div>
        </div>
      </form>`,
      (root) => {
        root.querySelector("#modal-cancel").addEventListener("click", () => this.ctx.closeModal());
        root.querySelector("#btn-pf-crop-instead")?.addEventListener("click", () => {
          this.openCropRoomModal(map, x, y, w, h);
        });
        root.querySelector("#portal-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          const selKind = root.querySelector("#pf-kind").value;
          const targetId = root.querySelector("#pf-target").value || null;
          const targetMap = otherMaps.find((m) => m.id === targetId);
          const payload = {
            map_id: map.id,
            kind: selKind,
            label: root.querySelector("#pf-label").value.trim() || targetMap?.name || (selKind === "hidden_door" ? "Hidden Door" : "Room"),
            target_map_id: targetId,
            locked: root.querySelector("#pf-locked").checked,
            clue_visible: root.querySelector("#pf-clue").checked,
            above_fog: root.querySelector("#pf-above-fog").checked,
          };
          if (existing) {
            await this.ctx.sendAction("update_map_portal", { ...payload, portal_id: existing.id });
          } else {
            await this.ctx.sendAction("add_map_portal", {
              ...payload,
              x: Math.round(x),
              y: Math.round(y),
              w: Math.round(w),
              h: Math.round(h),
              opened: selKind !== "hidden_door",
              discovered: selKind !== "hidden_door",
            });
          }
          this.ctx.closeModal();
          this.ctx.showToast(existing ? "Portal link updated." : "Room link / door placed!", "success");
        });
      }
    );
  }

  _markerGlyph(icon) {
    const glyphs = {
      door: "🚪",
      pin: "📍",
      stairs: "🪜",
      skull: "💀",
      star: "★",
      chest: "✦",
      tavern: "🍺",
      magic: "✧",
    };
    return glyphs[icon] || "📍";
  }

  _drawMarkersLayer(g, aboveFogPass, isDM) {
    const markers = this.getMapMarkers();
    for (const mk of markers) {
      if (Boolean(mk.above_fog) !== Boolean(aboveFogPass)) continue;
      const mx = this.draggingMarker && this.draggingMarker.markerId === mk.id ? this.draggingMarker.curX : mk.x;
      const my = this.draggingMarker && this.draggingMarker.markerId === mk.id ? this.draggingMarker.curY : mk.y;
      const r = 15;
      g.save();
      if (mk.hidden && isDM) g.globalAlpha = 0.55;

      // Drop shadow
      g.fillStyle = "rgba(0,0,0,0.45)";
      g.beginPath();
      g.arc(mx, my + 2.5, r, 0, Math.PI * 2);
      g.fill();

      // Teardrop / circular pin badge
      g.beginPath();
      g.arc(mx, my, r, 0, Math.PI * 2);
      g.fillStyle = mk.color || "#f59e0b";
      g.fill();
      g.lineWidth = 2.2;
      g.strokeStyle = "#ffffff";
      g.stroke();

      // Glyph
      g.fillStyle = "#111216";
      g.font = '400 13px "Google Sans", "Plus Jakarta Sans", sans-serif';
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(this._markerGlyph(mk.icon), mx, my + 0.5);

      // Label pill
      const fs = Math.max(10.5, Math.round(11.5 / Math.max(0.75, this.zoom)));
      g.font = `400 ${fs}px "Google Sans", "Plus Jakarta Sans", sans-serif`;
      const lbl = mk.linked_room_name && mk.linked_room_name !== mk.label ? `${mk.label} → ${mk.linked_room_name}` : mk.label;
      const lw = g.measureText(lbl).width + 12;
      const lh = fs + 6;
      g.fillStyle = "rgba(17, 18, 22, 0.88)";
      g.beginPath();
      g.roundRect(mx - lw / 2, my + r + 4, lw, lh, 6);
      g.fill();
      g.strokeStyle = mk.color || "#f59e0b";
      g.lineWidth = 1;
      g.stroke();
      g.fillStyle = "#f4f5f7";
      g.fillText(lbl, mx, my + r + 4 + lh / 2 + 0.5);
      g.restore();
    }
  }

  _drawAnnotationsLayer(g, aboveFogPass, isDM) {
    const anns = this.getMapAnnotations();
    for (const a of anns) {
      if (Boolean(a.above_fog) !== Boolean(aboveFogPass)) continue;
      this._drawSingleAnnotation(g, a, false, isDM);
    }
  }

  _drawSingleAnnotation(g, a, isPreview = false, isDM = true) {
    g.save();
    if (a.hidden && isDM) g.globalAlpha = 0.52;
    else if (isPreview) g.globalAlpha = 0.82;
    const col = a.color || "#f8fafc";

    if (a.kind === "text") {
      const ax = this.draggingAnnotation && this.draggingAnnotation.annotationId === a.id ? this.draggingAnnotation.curX : a.x;
      const ay = this.draggingAnnotation && this.draggingAnnotation.annotationId === a.id ? this.draggingAnnotation.curY : a.y;
      const fs = Math.max(11, Number(a.font_size || 14));
      g.font = `400 ${fs}px "Google Sans", "Plus Jakarta Sans", sans-serif`;
      const text = a.text || "Note";
      const tw = g.measureText(text).width + 16;
      const th = fs + 10;
      g.fillStyle = "rgba(17, 18, 22, 0.84)";
      g.beginPath();
      g.roundRect(ax - tw / 2, ay - th / 2, tw, th, 7);
      g.fill();
      g.strokeStyle = col;
      g.lineWidth = 1.4;
      g.stroke();
      g.fillStyle = col;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(text, ax, ay + 0.5);
    } else if (a.kind === "freehand" && Array.isArray(a.points) && a.points.length >= 2) {
      g.strokeStyle = col;
      g.lineWidth = 3.2;
      g.lineCap = "round";
      g.lineJoin = "round";
      g.beginPath();
      g.moveTo(a.points[0][0], a.points[0][1]);
      for (let i = 1; i < a.points.length; i++) g.lineTo(a.points[i][0], a.points[i][1]);
      g.stroke();
    } else if (a.kind === "arrow" && Array.isArray(a.points) && a.points.length >= 2) {
      const [x1, y1] = a.points[0];
      const [x2, y2] = a.points[1];
      const ang = Math.atan2(y2 - y1, x2 - x1);
      const head = 14;
      g.strokeStyle = col;
      g.fillStyle = col;
      g.lineWidth = 3;
      g.lineCap = "round";
      g.beginPath();
      g.moveTo(x1, y1);
      g.lineTo(x2, y2);
      g.stroke();
      g.beginPath();
      g.moveTo(x2, y2);
      g.lineTo(x2 - head * Math.cos(ang - 0.45), y2 - head * Math.sin(ang - 0.45));
      g.lineTo(x2 - head * Math.cos(ang + 0.45), y2 - head * Math.sin(ang + 0.45));
      g.closePath();
      g.fill();
    } else if (a.kind === "box") {
      const x = isPreview ? Math.min(a.startX, a.curX) : a.x;
      const y = isPreview ? Math.min(a.startY, a.curY) : a.y;
      const w = isPreview ? Math.abs(a.curX - a.startX) : a.w;
      const h = isPreview ? Math.abs(a.curY - a.startY) : a.h;
      g.strokeStyle = col;
      g.lineWidth = 2.4;
      g.setLineDash([7, 5]);
      g.strokeRect(x, y, w, h);
      g.setLineDash([]);
    }
    g.restore();
  }

  // --- Room-Linked Marker & Map Annotation Modals ---

  async triggerMarkerLinkedRoom(mk) {
    const map = this.getActiveMap();
    if (!map || !mk) return;
    if (mk.linked_room_type === "zone" && mk.linked_room_id) {
      const z = (map.zones || []).find((zn) => zn.id === mk.linked_room_id);
      if (!z) {
        this.ctx.showToast("Linked room zone no longer exists on this map.", "warning");
        return;
      }
      await this.ctx.sendAction("update_map_zone", { map_id: map.id, zone_id: z.id, revealed: !z.revealed });
      this.ctx.showToast(`${z.revealed ? "Closed" : "Opened"} room "${z.name}" for everyone!`, "success");
    } else if (mk.linked_room_type === "saved_room" && mk.linked_room_id) {
      const res = await this.ctx.sendAction("load_room", { room_id: mk.linked_room_id });
      if (res?.ok) this.ctx.showToast(`Loaded saved room "${mk.linked_room_name}" to table!`, "success");
      else this.ctx.showToast(res?.error || "Could not load linked room.", "error");
    }
  }

  openMarkerQuickModal(mk) {
    const dm = this.isDM();
    const map = this.getActiveMap();
    if (!map) return;
    const canManage = this.canManageActiveMap(map);
    const linkedZone = mk.linked_room_type === "zone" ? (map.zones || []).find((z) => z.id === mk.linked_room_id) : null;
    const roomBtnLabel =
      mk.linked_room_type === "saved_room"
        ? `Load Saved Room: ${mk.linked_room_name}`
        : linkedZone
        ? linkedZone.revealed
          ? `Close Room: ${linkedZone.name}`
          : `Open Room for Everyone: ${linkedZone.name}`
        : null;

    this.ctx.openModal(
      `${this._markerGlyph(mk.icon)} ${mk.label}`,
      `<div class="form-stack">
        <div style="display:flex; gap:6px; flex-wrap:wrap;">
          <span class="badge">${mk.above_fog ? "Visible Above Fog" : "Obstructed Under Fog"}</span>
          ${mk.linked_room_name ? `<span class="badge">Linked: ${esc(mk.linked_room_name)}</span>` : ""}
          ${canManage && mk.hidden ? `<span class="badge badge-warning">Hidden</span>` : ""}
        </div>
        ${canManage && mk.notes ? `<div class="panel-card" style="font-size:12.5px; color:var(--text-secondary);">${esc(mk.notes)}</div>` : ""}
        ${
          canManage
            ? `<div style="display:flex; gap:6px; flex-wrap:wrap;">
                 ${dm && roomBtnLabel ? `<button id="btn-mk-go-room" class="btn btn-primary btn-sm" type="button" style="flex:1;">${esc(roomBtnLabel)}</button>` : ""}
                 ${dm ? `<button id="btn-mk-toggle-fog" class="btn btn-sm" type="button">${mk.above_fog ? "Move Under Fog" : "Show Above Fog"}</button>` : ""}
                 <button id="btn-mk-open-edit" class="btn btn-sm" type="button">Edit</button>
                 <button id="btn-mk-del-now" class="btn btn-danger-ghost btn-sm" type="button">Delete</button>
               </div>`
            : `<div style="font-size:12px; color:var(--text-secondary);">Map waypoint placed by the Dungeon Master.</div>`
        }
      </div>`,
      (root) => {
        root.querySelector("#btn-mk-go-room")?.addEventListener("click", async () => {
          await this.triggerMarkerLinkedRoom(mk);
          this.ctx.closeModal();
        });
        root.querySelector("#btn-mk-toggle-fog")?.addEventListener("click", async () => {
          await this.ctx.sendAction("update_map_marker", { map_id: map.id, marker_id: mk.id, above_fog: !mk.above_fog });
          this.ctx.closeModal();
        });
        root.querySelector("#btn-mk-open-edit")?.addEventListener("click", () => {
          this.openEditMarkerModal(mk);
        });
        root.querySelector("#btn-mk-del-now")?.addEventListener("click", async () => {
          await this.ctx.sendAction("delete_map_marker", { map_id: map.id, marker_id: mk.id });
          this.ctx.closeModal();
        });
      }
    );
  }

  openAddMarkerModal(atX = null, atY = null, presetType = "none", presetId = "", presetName = "") {
    this._openMarkerFormModal(null, atX, atY, presetType, presetId, presetName);
  }

  openEditMarkerModal(mk) {
    this._openMarkerFormModal(mk, mk.x, mk.y, mk.linked_room_type, mk.linked_room_id, mk.linked_room_name);
  }

  _openMarkerFormModal(existing, atX, atY, presetType, presetId, presetName) {
    const map = this.getActiveMap();
    const state = this.ctx.getState();
    if (!map || !state) return;

    const zones = map.zones || [];
    const savedRooms = state.saved_rooms || [];
    const curVal = existing
      ? existing.linked_room_type !== "none" && existing.linked_room_id
        ? `${existing.linked_room_type}:${existing.linked_room_id}`
        : ""
      : presetType !== "none" && presetId
      ? `${presetType}:${presetId}`
      : "";

    const linkOpts = [
      `<option value="">No linked room (standalone map pin)</option>`,
      ...(zones.length
        ? [`<optgroup label="Room Zones on this Map">${zones.map((z) => `<option value="zone:${esc(z.id)}" ${curVal === `zone:${z.id}` ? "selected" : ""}>Zone: ${esc(z.name)}</option>`).join("")}</optgroup>`]
        : []),
      ...(savedRooms.length
        ? [`<optgroup label="Saved Room Presets">${savedRooms.map((r) => `<option value="saved_room:${esc(r.id)}" ${curVal === `saved_room:${r.id}` ? "selected" : ""}>Saved Room: ${esc(r.name)}</option>`).join("")}</optgroup>`]
        : []),
    ].join("");

    const iconOpts = [
      ["door", "Door / Entrance"],
      ["pin", "Location Pin"],
      ["stairs", "Stairs / Level"],
      ["skull", "Danger / Boss"],
      ["star", "Objective / Quest"],
      ["chest", "Treasure / Vault"],
      ["tavern", "Tavern / Camp"],
      ["magic", "Arcane / Portal"],
    ]
      .map(([k, l]) => `<option value="${k}" ${(existing?.icon || "door") === k ? "selected" : ""}>${this._markerGlyph(k)} ${l}</option>`)
      .join("");

    this.ctx.openModal(
      existing ? "Edit Room Marker" : "Place Room-Linked Map Marker",
      `<form id="mk-form" class="form-stack">
        <div class="form-row">
          <div><label class="field-label">Marker Label</label><input id="mk-label" class="input" style="width:100%;" placeholder="e.g. Secret Vault Door" value="${esc(existing?.label || presetName || "")}" required autofocus /></div>
          <div><label class="field-label">Icon</label><select id="mk-icon" class="select" style="width:100%;">${iconOpts}</select></div>
        </div>
        <div class="form-row">
          <div><label class="field-label">Link to Room (Optional)</label><select id="mk-link" class="select" style="width:100%;">${linkOpts}</select></div>
          <div><label class="field-label">Pin Color</label><input id="mk-color" type="color" class="input" style="width:100%; height:36px; padding:3px;" value="${esc(existing?.color || "#f59e0b")}" /></div>
        </div>
        <label class="switch" data-help="When enabled, this marker renders ON TOP of Fog of War so players can still see the pin through the fog.">
          <input id="mk-above-fog" type="checkbox" ${(existing ? existing.above_fog : true) ? "checked" : ""} />
          <span>Appear on top of Fog of War (not obstructed by fog)</span>
        </label>
        <label class="switch">
          <input id="mk-hidden" type="checkbox" ${existing?.hidden ? "checked" : ""} />
          <span>DM Only (hide marker completely from players)</span>
        </label>
        <div><label class="field-label">DM Notes</label><textarea id="mk-notes" class="textarea" rows="2" placeholder="Trap DC, key location, read-aloud description...">${esc(existing?.notes || "")}</textarea></div>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn" id="modal-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">${existing ? "Save Marker" : "Place Marker"}</button>
        </div>
      </form>`,
      (root) => {
        root.querySelector("#modal-cancel").addEventListener("click", () => this.ctx.closeModal());
        root.querySelector("#mk-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          const linkRaw = root.querySelector("#mk-link").value;
          let linked_room_type = "none";
          let linked_room_id = null;
          let linked_room_name = "";
          if (linkRaw.includes(":")) {
            const [t, id] = linkRaw.split(":");
            linked_room_type = t;
            linked_room_id = id;
            if (t === "zone") linked_room_name = zones.find((z) => z.id === id)?.name || "";
            if (t === "saved_room") linked_room_name = savedRooms.find((r) => r.id === id)?.name || "";
          }
          const rect = this.viewport.getBoundingClientRect();
          const x = atX ?? (rect.width / 2 - this.panX) / this.zoom;
          const y = atY ?? (rect.height / 2 - this.panY) / this.zoom;
          const payload = {
            map_id: map.id,
            label: root.querySelector("#mk-label").value.trim() || linked_room_name || "Marker",
            icon: root.querySelector("#mk-icon").value,
            color: root.querySelector("#mk-color").value,
            linked_room_type,
            linked_room_id,
            linked_room_name,
            above_fog: root.querySelector("#mk-above-fog").checked,
            hidden: root.querySelector("#mk-hidden").checked,
            notes: root.querySelector("#mk-notes").value.trim(),
          };
          if (existing) {
            await this.ctx.sendAction("update_map_marker", { ...payload, marker_id: existing.id });
          } else {
            await this.ctx.sendAction("add_map_marker", { ...payload, x: Math.round(x), y: Math.round(y) });
          }
          this.ctx.closeModal();
        });
      }
    );
  }

  openAddAnnotationModal(atX = null, atY = null) {
    const map = this.getActiveMap();
    if (!map) return;
    this.ctx.openModal(
      "Add Map Annotation",
      `<form id="ann-form" class="form-stack">
        <div><label class="field-label">Annotation Text</label><input id="ann-text" class="input" style="width:100%;" placeholder="e.g. Slippery Ice (DC 12 DEX), Ambush Point..." required autofocus /></div>
        <div class="form-row">
          <div><label class="field-label">Text Color</label><input id="ann-color" type="color" class="input" style="width:100%; height:36px; padding:3px;" value="${esc(this.annotationColor || "#f8fafc")}" /></div>
          <div><label class="field-label">Font Size (px)</label><input id="ann-size" type="number" min="10" max="30" class="input mono" style="width:100%;" value="14" /></div>
        </div>
        <label class="switch" data-help="Toggle whether this annotation stays visible on top of Fog of War or is obstructed until fog is revealed.">
          <input id="ann-above-fog" type="checkbox" ${this.annotationAboveFog ? "checked" : ""} />
          <span>Always visible even with Fog of War (unchecked = obstructed by fog)</span>
        </label>
        <label class="switch">
          <input id="ann-hidden" type="checkbox" />
          <span>DM Only (hide annotation from players)</span>
        </label>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn" id="modal-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Place Annotation</button>
        </div>
      </form>`,
      (root) => {
        root.querySelector("#modal-cancel").addEventListener("click", () => this.ctx.closeModal());
        root.querySelector("#ann-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          const rect = this.viewport.getBoundingClientRect();
          const x = atX ?? (rect.width / 2 - this.panX) / this.zoom;
          const y = atY ?? (rect.height / 2 - this.panY) / this.zoom;
          await this.ctx.sendAction("add_map_annotation", {
            map_id: map.id,
            kind: "text",
            text: root.querySelector("#ann-text").value.trim(),
            color: root.querySelector("#ann-color").value,
            font_size: Number(root.querySelector("#ann-size").value || 14),
            above_fog: root.querySelector("#ann-above-fog").checked,
            hidden: root.querySelector("#ann-hidden").checked,
            x: Math.round(x),
            y: Math.round(y),
          });
          this.ctx.closeModal();
        });
      }
    );
  }

  _renderExplorationMask(g, map, zones, isDM) {
    const scale = 0.5;
    const fw = Math.max(1, Math.round(map.width * scale));
    const fh = Math.max(1, Math.round(map.height * scale));
    if (this.zoneMaskCanvas.width !== fw || this.zoneMaskCanvas.height !== fh) {
      this.zoneMaskCanvas.width = fw;
      this.zoneMaskCanvas.height = fh;
    }
    const mg = this.zoneMaskCtx;
    const texOp = this.localFogTextureOverride ?? (map.fog_texture_opacity ?? 0.65);
    mg.save();
    mg.clearRect(0, 0, fw, fh);
    mg.fillStyle = this._getFogFillStyle(mg, texOp);
    mg.fillRect(0, 0, fw, fh);
    mg.globalCompositeOperation = "destination-out";
    for (const z of zones) {
      if (z.revealed) {
        mg.fillRect(z.x * scale, z.y * scale, z.w * scale, z.h * scale);
      }
    }
    mg.restore();

    g.save();
    g.globalAlpha = isDM ? (this.dmFogOpacity ?? 0.56) : 1.0;
    g.drawImage(this.zoneMaskCanvas, 0, 0, map.width, map.height);
    g.restore();
  }

  _drawFogStroke(fg, s, scale, fogFillStyle = "#343740") {
    const r = Math.max(4, (s.r || 85) * scale);
    const featherPct = Math.max(0, Math.min(100, Number(s.feather || 0)));
    const baseFeatherRef = s.shape === "rect" || s.shape === "polygon" ? 42 : r;
    const blurPx = !this.lowDetail && featherPct > 0 ? Math.max(1, baseFeatherRef * 0.55 * (featherPct / 100)) : 0;
    const coreR = blurPx > 0 ? Math.max(2, r - blurPx * 0.65) : r;

    fg.save();
    fg.globalCompositeOperation = s.mode === "reveal" ? "destination-out" : "source-over";
    fg.fillStyle = fogFillStyle;
    fg.strokeStyle = fogFillStyle;
    if (blurPx > 0 && "filter" in fg) {
      fg.filter = `blur(${blurPx.toFixed(1)}px)`;
    }

    if (s.shape === "path" && Array.isArray(s.points) && s.points.length > 0) {
      if (s.points.length === 1) {
        fg.beginPath();
        fg.arc(s.points[0][0] * scale, s.points[0][1] * scale, coreR, 0, Math.PI * 2);
        fg.fill();
      } else {
        fg.lineCap = "round";
        fg.lineJoin = "round";
        fg.lineWidth = coreR * 2;
        fg.beginPath();
        fg.moveTo(s.points[0][0] * scale, s.points[0][1] * scale);
        for (let i = 1; i < s.points.length; i++) {
          fg.lineTo(s.points[i][0] * scale, s.points[i][1] * scale);
        }
        fg.stroke();
      }
    } else if (s.shape === "polygon" && Array.isArray(s.points) && s.points.length >= 3) {
      fg.beginPath();
      fg.moveTo(s.points[0][0] * scale, s.points[0][1] * scale);
      for (let i = 1; i < s.points.length; i++) {
        fg.lineTo(s.points[i][0] * scale, s.points[i][1] * scale);
      }
      fg.closePath();
      fg.fill();
    } else {
      fg.beginPath();
      if (s.shape === "rect") fg.rect(s.x * scale, s.y * scale, s.w * scale, s.h * scale);
      else fg.arc(s.x * scale, s.y * scale, coreR, 0, Math.PI * 2);
      fg.fill();
    }

    if ("filter" in fg) fg.filter = "none";
    fg.restore();
  }

  _renderFogLayer(g, map, isDM) {
    const scale = this.lowDetail ? 0.25 : (this.isPopout ? 0.35 : 0.5);
    const fw = Math.max(1, Math.round(map.width * scale));
    const fh = Math.max(1, Math.round(map.height * scale));
    const strokes = map.fog_strokes || [];
    const pend = this.pendingFogStroke && this.pendingFogStroke.map_id === map.id ? this.pendingFogStroke : null;
    const texOp = this.lowDetail ? 0 : (this.localFogTextureOverride ?? (map.fog_texture_opacity ?? 0.65));
    const baseSig = `${map.id}|ld${this.lowDetail ? 1 : 0}|${fw}x${fh}|${map.fog_default_hidden !== false}|t${Math.round(texOp * 100)}|${this._hashStrokeList(strokes)}`;
    const fogSig = `${baseSig}|${pend ? `${pend.feather || 0}:${pend.points.length}` : "0"}`;

    // Rebuild cached base canvas only when committed strokes or texture intensity change
    if (baseSig !== this._lastFogBaseSig || this.fogBaseCanvas.width !== fw || this.fogBaseCanvas.height !== fh) {
      this._lastFogBaseSig = baseSig;
      if (this.fogBaseCanvas.width !== fw || this.fogBaseCanvas.height !== fh) {
        this.fogBaseCanvas.width = fw;
        this.fogBaseCanvas.height = fh;
      }
      const bg = this.fogBaseCtx;
      const fillPat = this._getFogFillStyle(bg, texOp);
      bg.save();
      bg.clearRect(0, 0, fw, fh);
      if (map.fog_default_hidden !== false) {
        bg.fillStyle = fillPat;
        bg.fillRect(0, 0, fw, fh);
      }
      for (const s of strokes) {
        this._drawFogStroke(bg, s, scale, fillPat);
      }
      bg.restore();
    }

    // Composite active pending stroke onto fogCanvas (ultra-fast 60fps even with heavy feathering)
    if (fogSig !== this._lastFogCanvasSig || this.fogCanvas.width !== fw || this.fogCanvas.height !== fh) {
      this._lastFogCanvasSig = fogSig;
      if (this.fogCanvas.width !== fw || this.fogCanvas.height !== fh) {
        this.fogCanvas.width = fw;
        this.fogCanvas.height = fh;
      }
      const fg = this.fogCtx;
      const fillPat = this._getFogFillStyle(fg, texOp);
      fg.save();
      fg.clearRect(0, 0, fw, fh);
      fg.drawImage(this.fogBaseCanvas, 0, 0);
      if (pend) {
        this._drawFogStroke(fg, pend, scale, fillPat);
      }
      fg.restore();
    }

    g.save();
    g.globalAlpha = isDM ? (this.dmFogOpacity ?? 0.56) : 1.0;
    g.drawImage(this.fogCanvas, 0, 0, map.width, map.height);
    g.restore();
  }
}
