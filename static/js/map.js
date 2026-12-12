/** Interactive Battle Map Canvas:
 *  - LMB: Drag tokens/chests, click own character -> open stats, drag corner handle -> resize, drag empty -> pan/draw room/paint fog
 *  - RMB: Context-aware floating menu on Tokens, Chests, Pre-Assigned Room Zones, or Empty Map (plus RMB-drag pan!)
 *  - Drag & Drop: Drop Enemy templates directly from the Enemies panel onto the map at exact coordinates
 *  - Room Exploration Mode: Only shows opened rooms to players; DM opens any room with 1 click!
 */

import { CONDITIONS, SIZE_SCALE_MAP, TOKEN_SIZES, esc, initials } from "./utils.js";

export class BattleMapController {
  constructor(ctx) {
    this.ctx = ctx;
    this.canvas = document.getElementById("map-canvas");
    this.g = this.canvas.getContext("2d");
    this.viewport = document.getElementById("map-viewport");
    this.fogSubbar = document.getElementById("fog-subbar");
    this.quickbar = document.getElementById("token-quickbar");
    this.hiddenOverlay = document.getElementById("map-hidden-overlay");
    this.ctxMenu = document.getElementById("ctx-menu");

    this.zoom = 0.8;
    this.panX = 80;
    this.panY = 20;
    this.hasAutoFitMapId = null;

    this.imgCache = new Map();
    this.fogCanvas = document.createElement("canvas");
    this.fogCtx = this.fogCanvas.getContext("2d");
    this.fogBaseCanvas = document.createElement("canvas");
    this.fogBaseCtx = this.fogBaseCanvas.getContext("2d");
    this.zoneMaskCanvas = document.createElement("canvas");
    this.zoneMaskCtx = this.zoneMaskCanvas.getContext("2d");
    this._fogNoiseTile = this._buildProceduralFogTexture();
    this._fogPatternCache = { key: "", canvas: null };

    // Interaction state
    this.selectedTokenId = null;
    this.draggingToken = null;
    this.draggingChest = null;
    this.draggingMarker = null;
    this.draggingAnnotation = null;
    this.resizingToken = null;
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
    this._lastFogBaseSig = "";
    this._lastFogCanvasSig = "";
    this._lastFogBarSig = "";
    this._lastQuickbarSig = "";
    this.annotationTool = "off"; // "off" | "text" | "freehand" | "arrow" | "box"
    this.annotationAboveFog = false;
    this.annotationColor = "#f8fafc";
    this.drawingAnnotation = null;
    this.zoneDrawMode = false;
    this.drawingZone = null; // { startX, startY, curX, curY }
    this.hoverWorld = null;
    this.pings = [];

    this._bindEvents();
    this._startLoop();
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
    const tex = Math.max(0, Math.min(1, Number(textureOpacity ?? 0.65)));
    if (tex <= 0.02 || !this._fogNoiseTile) return "#343740";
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
    this.resizeCanvas();

    this.canvas.addEventListener("pointerdown", (e) => this._onPointerDown(e));
    window.addEventListener("pointermove", (e) => this._onPointerMove(e));
    window.addEventListener("pointerup", (e) => this._onPointerUp(e));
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
      if (e.key === "Escape") {
        this.hideContextMenu();
        if (this.zoneDrawMode) this.setZoneDrawMode(false);
        if (this.fogPolyPoints.length) {
          this.fogPolyPoints = [];
          this._lastFogBarSig = "";
          this.renderFogSubbar();
        }
        if (this.annotationTool !== "off") this.setAnnotationTool("off");
      } else if (e.key === "Enter" && this.fogPolyPoints.length >= 3) {
        this.commitFogPolygon();
      }
    });

    // HTML5 Drag & Drop onto the Battle Map (Enemies from Library -> Spawn at drop point!)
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
        const x = Math.max(30, Math.min(map.width - 30, Math.round(world.x)));
        const y = Math.max(30, Math.min(map.height - 30, Math.round(world.y)));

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
        }
      } catch {
        // ignore invalid drag data
      }
    });

    document.getElementById("btn-map-zoom-in")?.addEventListener("click", () => {
      this.zoom = Math.min(3.5, this.zoom * 1.18);
    });
    document.getElementById("btn-map-zoom-out")?.addEventListener("click", () => {
      this.zoom = Math.max(0.2, this.zoom * 0.84);
    });
    document.getElementById("btn-map-fit")?.addEventListener("click", () => this.fitToScreen());
  }

  resizeCanvas() {
    if (!this.viewport) return;
    const rect = this.viewport.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    this.canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  addPing(ping) {
    this.pings.push({ ...ping, startTs: performance.now() });
  }

  getActiveMap() {
    const state = this.ctx.getState();
    if (!state || !state.active_map_id) return null;
    return (state.maps || []).find((m) => m.id === state.active_map_id) || null;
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

  isDM() {
    return this.ctx.getState()?.viewer?.role === "dm";
  }

  setFogTool(mode) {
    this.fogTool = mode;
    this.fogPolyPoints = [];
    this.drawingFogBox = null;
    this.drawingFogCircle = null;
    if (mode !== "off") {
      this.zoneDrawMode = false;
      this.annotationTool = "off";
    }
    this._lastFogBarSig = "";
    this.renderFogSubbar();
  }

  setAnnotationTool(mode) {
    this.annotationTool = mode;
    this.drawingAnnotation = null;
    if (mode !== "off") {
      this.fogTool = "off";
      this.fogPolyPoints = [];
      this.zoneDrawMode = false;
    }
    this._lastFogBarSig = "";
    this.renderFogSubbar();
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
    }
    this.viewport.classList.toggle("zone-drawing", this.zoneDrawMode);
    this._lastFogBarSig = "";
    this.renderFogSubbar();
  }

  focusOnToken(tokenId) {
    const tok = this.getMapTokens().find((t) => t.id === tokenId);
    if (!tok) return;
    this.selectedTokenId = tok.id;
    const rect = this.viewport.getBoundingClientRect();
    this.panX = rect.width / 2 - tok.x * this.zoom;
    this.panY = rect.height / 2 - tok.y * this.zoom;
    this.renderQuickbar();
  }

  fitToScreen() {
    const map = this.getActiveMap();
    if (!map) return;
    const rect = this.viewport.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    const availW = Math.max(100, rect.width);
    const availH = Math.max(100, rect.height);
    const zx = availW / map.width;
    const zy = availH / map.height;
    this.zoom = Math.max(0.22, Math.min(2.4, Math.min(zx, zy)));
    this.panX = (availW - map.width * this.zoom) / 2;
    this.panY = (availH - map.height * this.zoom) / 2;
    this.hasAutoFitMapId = map.id;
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
    if (!this.isDM() || !this.selectedTokenId) return null;
    const tok = this.getMapTokens().find((t) => t.id === this.selectedTokenId);
    if (!tok) return null;
    const hp = this.resizeHandlePos(tok, map);
    return Math.hypot(wx - hp.x, wy - hp.y) <= Math.max(14 / this.zoom, 12) ? tok : null;
  }

  hitTestToken(wx, wy, map) {
    const tokens = this.getMapTokens();
    for (let i = tokens.length - 1; i >= 0; i--) {
      const t = tokens[i];
      if (Math.hypot(wx - t.x, wy - t.y) <= this.tokenRadius(t, map) + 4 / this.zoom) {
        return t;
      }
    }
    return null;
  }

  hitTestChest(wx, wy) {
    const chests = this.getMapChests();
    for (let i = chests.length - 1; i >= 0; i--) {
      const c = chests[i];
      if (Math.abs(wx - c.x) <= 22 && Math.abs(wy - c.y) <= 22) return c;
    }
    return null;
  }

  hitTestMarker(wx, wy) {
    const markers = this.getMapMarkers();
    for (let i = markers.length - 1; i >= 0; i--) {
      const mk = markers[i];
      if (Math.hypot(wx - mk.x, wy - mk.y) <= Math.max(18, 20 / Math.max(0.6, this.zoom))) return mk;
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

  // --- Pointer Events (Distinct LMB vs RMB) ---

  _onPointerDown(e) {
    const state = this.ctx.getState();
    const map = this.getActiveMap();
    if (!state || !map || state.map_hidden) return;
    this.hideContextMenu();

    const world = this.screenToWorld(e.clientX, e.clientY);
    this.hoverWorld = world;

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
      return;
    }

    // Middle click or Alt+LMB -> pan
    if (e.button === 1 || e.altKey) {
      this.panning = { startX: e.clientX, startY: e.clientY, origPanX: this.panX, origPanY: this.panY };
      this.viewport.classList.add("panning");
      return;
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

    // DM Token Resize Handle
    const resizeTok = this.hitTestResizeHandle(world.x, world.y, map);
    if (resizeTok) {
      this.resizingToken = { tokenId: resizeTok.id, previewSize: resizeTok.size };
      return;
    }

    // Hit Room Marker (LMB: DM drags or clicks for linked room quick actions; Player clicks to view label)
    const hitMk = this.hitTestMarker(world.x, world.y);
    if (hitMk) {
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
      return;
    }

    // Hit Token (LMB)
    const hitTok = this.hitTestToken(world.x, world.y, map);
    if (hitTok) {
      this.selectedTokenId = hitTok.id;
      this.renderQuickbar();
      this.draggingToken = {
        tokenId: hitTok.id,
        offsetX: world.x - hitTok.x,
        offsetY: world.y - hitTok.y,
        startX: hitTok.x,
        startY: hitTok.y,
        curX: hitTok.x,
        curY: hitTok.y,
        moved: false,
      };
      return;
    }

    // Hit Chest (LMB: DM drags or clicks to open; Player clicks to inspect/loot!)
    const hitChest = this.hitTestChest(world.x, world.y);
    if (hitChest) {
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
      return;
    }

    // Hit Text Annotation (DM can drag text annotations directly on canvas!)
    if (this.isDM()) {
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
        return;
      }
    }

    // Empty map LMB -> deselect & pan
    if (this.selectedTokenId) {
      this.selectedTokenId = null;
      this.renderQuickbar();
    }
    this.panning = { startX: e.clientX, startY: e.clientY, origPanX: this.panX, origPanY: this.panY };
    this.viewport.classList.add("panning");
  }

  _onPointerMove(e) {
    const map = this.getActiveMap();
    if (!map) return;
    const world = this.screenToWorld(e.clientX, e.clientY);
    this.hoverWorld = world;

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
      }
      return;
    }

    if (this.panning) {
      this.panX = this.panning.origPanX + (e.clientX - this.panning.startX);
      this.panY = this.panning.origPanY + (e.clientY - this.panning.startY);
      return;
    }

    if (this.drawingZone) {
      this.drawingZone.curX = Math.max(0, Math.min(map.width, world.x));
      this.drawingZone.curY = Math.max(0, Math.min(map.height, world.y));
      return;
    }

    if (this.drawingFogBox) {
      this.drawingFogBox.curX = Math.max(0, Math.min(map.width, world.x));
      this.drawingFogBox.curY = Math.max(0, Math.min(map.height, world.y));
      return;
    }

    if (this.drawingFogCircle) {
      this.drawingFogCircle.r = Math.max(12, Math.min(600, Math.hypot(world.x - this.drawingFogCircle.cx, world.y - this.drawingFogCircle.cy)));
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
      return;
    }

    if (this.fogPainting && this.pendingFogStroke && this.isDM() && map.fog_enabled && (this.fogTool === "reveal" || this.fogTool === "hide")) {
      if (!this.lastFogStamp || Math.hypot(world.x - this.lastFogStamp.x, world.y - this.lastFogStamp.y) >= Math.max(12, this.fogBrushRadius * 0.28)) {
        this.lastFogStamp = { x: world.x, y: world.y };
        if (this.pendingFogStroke.points.length < 550) {
          this.pendingFogStroke.points.push([Math.round(world.x), Math.round(world.y)]);
        }
      }
      return;
    }

    if (this.resizingToken) {
      const tok = this.getMapTokens().find((t) => t.id === this.resizingToken.tokenId);
      if (tok) {
        this.resizingToken.previewSize = this.sizeFromRadius(Math.hypot(world.x - tok.x, world.y - tok.y), map);
      }
      return;
    }

    if (this.draggingMarker && this.isDM()) {
      const nx = Math.max(16, Math.min(map.width - 16, world.x - this.draggingMarker.offsetX));
      const ny = Math.max(16, Math.min(map.height - 16, world.y - this.draggingMarker.offsetY));
      if (Math.hypot(nx - this.draggingMarker.startX, ny - this.draggingMarker.startY) > 4) {
        this.draggingMarker.moved = true;
      }
      this.draggingMarker.curX = nx;
      this.draggingMarker.curY = ny;
      return;
    }

    if (this.draggingAnnotation && this.isDM()) {
      const nx = Math.max(20, Math.min(map.width - 20, world.x - this.draggingAnnotation.offsetX));
      const ny = Math.max(20, Math.min(map.height - 20, world.y - this.draggingAnnotation.offsetY));
      if (Math.hypot(nx - this.draggingAnnotation.startX, ny - this.draggingAnnotation.startY) > 4) {
        this.draggingAnnotation.moved = true;
      }
      this.draggingAnnotation.curX = nx;
      this.draggingAnnotation.curY = ny;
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
      return;
    }

    if (this.draggingChest && this.isDM()) {
      let nx = Math.max(20, Math.min(map.width - 20, world.x - this.draggingChest.offsetX));
      let ny = Math.max(20, Math.min(map.height - 20, world.y - this.draggingChest.offsetY));
      if (Math.hypot(nx - this.draggingChest.startX, ny - this.draggingChest.startY) > 4) {
        this.draggingChest.moved = true;
      }
      this.draggingChest.curX = nx;
      this.draggingChest.curY = ny;
    }
  }

  async _onPointerUp(e) {
    const map = this.getActiveMap();
    const state = this.ctx.getState();

    // RMB release: if not dragged, open Context Menu!
    if (this.rmbDown) {
      const rmb = this.rmbDown;
      this.rmbDown = null;
      this.viewport.classList.remove("panning");
      if (!rmb.moved && map) {
        this._openContextMenu(e.clientX, e.clientY, rmb.worldX, rmb.worldY, map);
      }
      return;
    }

    if (this.panning) {
      this.panning = null;
      this.viewport.classList.remove("panning");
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
      if (dm.moved && this.isDM()) {
        await this.ctx.sendAction("update_map_marker", {
          map_id: map.id,
          marker_id: dm.markerId,
          x: Math.round(dm.curX),
          y: Math.round(dm.curY),
        });
      }
      return;
    }

    if (this.draggingAnnotation && map) {
      const da = this.draggingAnnotation;
      this.draggingAnnotation = null;
      if (da.moved && this.isDM()) {
        await this.ctx.sendAction("update_map_annotation", {
          map_id: map.id,
          annotation_id: da.annotationId,
          x: Math.round(da.curX),
          y: Math.round(da.curY),
        });
      }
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
      if (dc.moved && this.isDM()) {
        await this.ctx.sendAction("move_chest", { chest_id: dc.chestId, x: Math.round(dc.curX), y: Math.round(dc.curY) });
      }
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

      await this.ctx.sendAction("move_token", { token_id: drag.tokenId, x: Math.round(fx), y: Math.round(fy) });
    }
  }

  _onWheel(e) {
    const map = this.getActiveMap();
    if (!map) return;
    e.preventDefault();
    const rect = this.canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const wx = (mx - this.panX) / this.zoom;
    const wy = (my - this.panY) / this.zoom;
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    this.zoom = Math.max(0.2, Math.min(3.5, this.zoom * factor));
    this.panX = mx - wx * this.zoom;
    this.panY = my - wy * this.zoom;
  }

  _onDblClick(e) {
    const map = this.getActiveMap();
    if (!map || this.ctx.getState()?.map_hidden) return;
    // Double-click finishes an active Fog Polygon!
    if (this.isDM() && map.fog_enabled && (this.fogTool === "reveal_poly" || this.fogTool === "hide_poly")) {
      if (this.fogPolyPoints.length >= 3) this.commitFogPolygon();
      return;
    }
    if (this.isDM() && ((map.fog_enabled && this.fogTool !== "off") || this.zoneDrawMode || this.annotationTool !== "off")) return;
    const world = this.screenToWorld(e.clientX, e.clientY);
    this.ctx.sendAction("map_ping", { x: world.x, y: world.y, map_id: map.id });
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
    const rect = this.ctxMenu.getBoundingClientRect();
    const left = Math.min(window.innerWidth - rect.width - 12, Math.max(10, clientX));
    const top = Math.min(window.innerHeight - rect.height - 12, Math.max(10, clientY));
    this.ctxMenu.style.left = `${left}px`;
    this.ctxMenu.style.top = `${top}px`;
  }

  _openContextMenu(clientX, clientY, wx, wy, map) {
    const dm = this.isDM();
    const state = this.ctx.getState();

    // 0. Right-click on Room Marker
    const mk = this.hitTestMarker(wx, wy);
    if (mk) {
      if (dm) {
        const items = [
          ...(mk.linked_room_id && mk.linked_room_type !== "none"
            ? [{ label: mk.linked_room_type === "saved_room" ? `Load Room: ${mk.linked_room_name}` : `Toggle Room: ${mk.linked_room_name}`, hint: "Linked", onClick: () => this.triggerMarkerLinkedRoom(mk) }]
            : []),
          { label: mk.above_fog ? "Move Under Fog of War" : "Show Above Fog of War", hint: "Fog", onClick: () => this.ctx.sendAction("update_map_marker", { map_id: map.id, marker_id: mk.id, above_fog: !mk.above_fog }) },
          { label: mk.hidden ? "Reveal Marker to Players" : "Make Marker DM-Only", onClick: () => this.ctx.sendAction("update_map_marker", { map_id: map.id, marker_id: mk.id, hidden: !mk.hidden }) },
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

    // 1. Right-click on Token
    const tok = this.hitTestToken(wx, wy, map);
    if (tok) {
      this.selectedTokenId = tok.id;
      this.renderQuickbar();
      if (dm) {
        const barShown = tok.faction === "enemy" ? this._isEnemyBarVisibleToPlayers(tok, state) : true;
        const items = [
          { label: "Damage −5 HP", hint: "HP", onClick: () => this.ctx.sendAction("update_token", { token_id: tok.id, hp_delta: -5 }) },
          { label: "Heal +5 HP", hint: "HP", onClick: () => this.ctx.sendAction("update_token", { token_id: tok.id, hp_delta: 5 }) },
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
          { label: "Edit Marker Details", onClick: () => this.openEditTokenModal(tok) },
          ...(tok.faction !== "player" ? [{ label: "Duplicate Marker", onClick: () => this.ctx.sendAction("duplicate_token", { token_id: tok.id }) }] : []),
          ...(tok.faction !== "player" ? ["---", { label: "Delete Marker", danger: true, onClick: () => { this.ctx.sendAction("delete_token", { token_id: tok.id }); this.selectedTokenId = null; } }] : []),
        ];
        this._showContextMenuAt(clientX, clientY, `${tok.name} (${tok.size})`, items);
      } else {
        const items = [
          ...(tok.owner_player_id ? [{ label: tok.owner_player_id === state.viewer?.player_id ? "Edit My Character Sheet" : "Inspect Sheet", onClick: () => this.ctx.openPanel("sheet", { playerId: tok.owner_player_id }) }] : []),
          { label: "Ping Location", onClick: () => this.ctx.sendAction("map_ping", { x: tok.x, y: tok.y, map_id: map.id }) },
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
        ...(dm
          ? [
              "---",
              { label: chest.locked ? "Unlock Chest" : "Lock Chest", onClick: () => this.ctx.sendAction("update_chest", { chest_id: chest.id, locked: !chest.locked }) },
              { label: chest.hidden ? "Reveal Chest" : "Hide Chest", onClick: () => this.ctx.sendAction("update_chest", { chest_id: chest.id, hidden: !chest.hidden }) },
              { label: "Delete Chest", danger: true, onClick: () => this.ctx.sendAction("delete_chest", { chest_id: chest.id }) },
            ]
          : []),
      ];
      this._showContextMenuAt(clientX, clientY, chest.name, items);
      return;
    }

    // 2b. Right-click on Annotation (DM)
    const ann = dm ? this.hitTestAnnotation(wx, wy) : null;
    if (dm && ann) {
      this._showContextMenuAt(clientX, clientY, ann.text ? `Note: ${ann.text.slice(0, 24)}` : `Annotation (${ann.kind})`, [
        { label: ann.above_fog ? "Obstruct Under Fog of War" : "Always Show Over Fog of War", hint: "Fog", onClick: () => this.ctx.sendAction("update_map_annotation", { map_id: map.id, annotation_id: ann.id, above_fog: !ann.above_fog }) },
        { label: ann.hidden ? "Reveal to Players" : "Make DM-Only", onClick: () => this.ctx.sendAction("update_map_annotation", { map_id: map.id, annotation_id: ann.id, hidden: !ann.hidden }) },
        "---",
        { label: "Delete Annotation", danger: true, onClick: () => this.ctx.sendAction("delete_map_annotation", { map_id: map.id, annotation_id: ann.id }) },
      ]);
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
        "---",
        { label: "Delete Room Zone", danger: true, onClick: () => this.ctx.sendAction("delete_map_zone", { map_id: map.id, zone_id: zone.id }) },
      ]);
      return;
    }

    // 4. Right-click on Empty Map
    if (dm) {
      this._showContextMenuAt(clientX, clientY, map.name, [
        { label: "Add Red Enemy Here", onClick: () => this.openAddTokenModal("enemy", wx, wy) },
        { label: "Add Blue Ally Here", onClick: () => this.openAddTokenModal("ally", wx, wy) },
        { label: "Place Treasure Chest Here", onClick: () => this.openAddChestModal(wx, wy) },
        "---",
        { label: "Place Room-Linked Marker Here", onClick: () => this.openAddMarkerModal(wx, wy) },
        { label: "Add Text Annotation Here", onClick: () => this.openAddAnnotationModal(wx, wy) },
        { label: "Draw Pre-Assigned Room Zone", onClick: () => this.setZoneDrawMode(true) },
        "---",
        { label: "Ping Location", onClick: () => this.ctx.sendAction("map_ping", { x: wx, y: wy, map_id: map.id }) },
        { label: "Fit Map to Screen", onClick: () => this.fitToScreen() },
      ]);
    } else {
      this._showContextMenuAt(clientX, clientY, map.name, [
        { label: "Ping Here", onClick: () => this.ctx.sendAction("map_ping", { x: wx, y: wy, map_id: map.id }) },
        { label: "Fit Map to Screen", onClick: () => this.fitToScreen() },
      ]);
    }
  }

  // --- UI Bars ---

  syncUI() {
    const state = this.ctx.getState();
    if (!state) return;
    const map = this.getActiveMap();
    if (map && this.hasAutoFitMapId !== map.id) {
      requestAnimationFrame(() => {
        this.resizeCanvas();
        this.fitToScreen();
      });
    }
    this.hiddenOverlay.classList.toggle("hidden", !state.map_hidden);
    this.renderFogSubbar();
    this.renderQuickbar();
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

    if (this.zoneDrawMode) {
      this.fogSubbar.classList.remove("hidden");
      this.viewport.classList.add("zone-drawing");
      this.fogSubbar.innerHTML = `
        <strong>Draw Room Zone:</strong>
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

    const dm = this.isDM();
    const barShown = tok.faction === "enemy" ? this._isEnemyBarVisibleToPlayers(tok, state) : true;
    const qSig = JSON.stringify({
      dm,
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
      owner: tok.owner_player_id,
      me: state.viewer?.player_id,
    });
    if (qSig === this._lastQuickbarSig) return;
    this._lastQuickbarSig = qSig;

    this.quickbar.classList.remove("hidden");
    hintPill?.classList.add("hidden");

    if (!dm) {
      const hpText = tok.hp !== null && tok.hp !== undefined ? `${tok.hp}/${tok.max_hp}${tok.temp_hp ? ` (+${tok.temp_hp})` : ""} HP` : tok.hp_status || "";
      const isMine = tok.owner_player_id === state.viewer?.player_id;
      this.quickbar.innerHTML = `
        <span class="badge ${tok.faction === "enemy" ? "badge-enemy" : "badge-ally"}">${esc(tok.faction.toUpperCase())}</span>
        <strong>${esc(tok.name)}</strong>
        <span class="badge">${esc(tok.size)}</span>
        ${hpText ? `<span class="mono" style="color:var(--text-secondary);">${esc(hpText)}</span>` : ""}
        ${tok.owner_player_id ? `<button id="btn-open-tok-sheet" class="btn btn-primary btn-xs" type="button">${isMine ? "Edit My Stats" : "View Sheet"}</button>` : ""}
        <button id="btn-close-qbar" class="btn btn-ghost btn-xs" type="button">✕</button>
      `;
      this.quickbar.querySelector("#btn-open-tok-sheet")?.addEventListener("click", () => this.ctx.openPanel("sheet", { playerId: tok.owner_player_id }));
      this.quickbar.querySelector("#btn-close-qbar")?.addEventListener("click", () => { this.selectedTokenId = null; this.renderQuickbar(); });
      return;
    }

    const sizeBtns = TOKEN_SIZES.map((s) => `<button class="size-btn ${tok.size === s.key ? "active" : ""}" data-size="${s.key}" title="${s.label}" type="button">${s.short}</button>`).join("");

    this.quickbar.innerHTML = `
      <div style="display:flex; align-items:center; gap:6px;">
        <span class="badge ${tok.faction === "enemy" ? "badge-enemy" : "badge-ally"}">${esc(tok.faction)}</span>
        <strong style="max-width:125px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(tok.name)}</strong>
      </div>
      <div style="display:flex; align-items:center; gap:3px;">
        <button class="btn btn-xs btn-danger-ghost" data-hp-delta="-5" type="button">-5</button>
        <button class="btn btn-xs btn-danger-ghost" data-hp-delta="-1" type="button">-1</button>
        <span class="mono" style="padding:0 5px;">${tok.hp ?? 0}/${tok.max_hp ?? 1}${tok.temp_hp ? ` +${tok.temp_hp}` : ""}</span>
        <button class="btn btn-xs" data-hp-delta="1" type="button">+1</button>
        <button class="btn btn-xs" data-hp-delta="5" type="button">+5</button>
      </div>
      <div class="size-segmented">${sizeBtns}</div>
      <div style="display:flex; align-items:center; gap:4px;">
        <button id="btn-tok-hide" class="btn btn-xs btn-toggle ${tok.hidden ? "active" : ""}" data-help="Hide or reveal this token completely on player screens." type="button">${tok.hidden ? "Hidden" : "Visible"}</button>
        ${
          tok.faction === "enemy"
            ? `<button id="btn-tok-hpbar" class="btn btn-xs btn-toggle ${barShown ? "active" : ""}" data-help="${barShown ? "Hide this enemy's health bar from players." : "Reveal this enemy's health bar to players."}" type="button">${barShown ? "HP Bar: On" : "HP Bar: Off"}</button>`
            : ""
        }
        <button id="btn-tok-init" class="btn btn-xs" type="button">+ Init</button>
        ${tok.owner_player_id ? `<button id="btn-tok-sheet" class="btn btn-primary btn-xs" type="button">Sheet</button>` : ""}
        <button id="btn-tok-edit" class="btn btn-xs" type="button">Edit</button>
        ${tok.faction !== "player" ? `<button id="btn-tok-del" class="btn btn-xs btn-danger-ghost" type="button">Delete</button>` : ""}
        <button id="btn-close-qbar" class="btn btn-ghost btn-xs" type="button">✕</button>
      </div>
    `;

    this.quickbar.querySelectorAll("[data-hp-delta]").forEach((btn) => btn.addEventListener("click", () => this.ctx.sendAction("update_token", { token_id: tok.id, hp_delta: Number(btn.dataset.hpDelta) })));
    this.quickbar.querySelectorAll("[data-size]").forEach((btn) => btn.addEventListener("click", () => this.ctx.sendAction("update_token", { token_id: tok.id, size: btn.dataset.size })));
    this.quickbar.querySelector("#btn-tok-hide")?.addEventListener("click", () => this.ctx.sendAction("update_token", { token_id: tok.id, hidden: !tok.hidden }));
    this.quickbar.querySelector("#btn-tok-hpbar")?.addEventListener("click", () => this.ctx.sendAction("update_token", { token_id: tok.id, hp_bar_visible: !barShown }));
    this.quickbar.querySelector("#btn-tok-init")?.addEventListener("click", () => {
      this.ctx.sendAction("initiative_submit", { token_id: tok.id, name: tok.name, faction: tok.faction, player_id: tok.owner_player_id || null, source: "digital", hidden: !!tok.hidden });
      if (!state.settings.initiative_enabled) this.ctx.sendAction("initiative_toggle", { enabled: true });
    });
    this.quickbar.querySelector("#btn-tok-sheet")?.addEventListener("click", () => this.ctx.openPanel("sheet", { playerId: tok.owner_player_id }));
    this.quickbar.querySelector("#btn-tok-edit")?.addEventListener("click", () => this.openEditTokenModal(tok));
    this.quickbar.querySelector("#btn-tok-del")?.addEventListener("click", () => { this.ctx.sendAction("delete_token", { token_id: tok.id }); this.selectedTokenId = null; this.renderQuickbar(); });
    this.quickbar.querySelector("#btn-close-qbar")?.addEventListener("click", () => { this.selectedTokenId = null; this.renderQuickbar(); });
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
    const dm = this.isDM();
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

  // --- Canvas Render Loop ---

  _getMapImage(url) {
    if (!url) return null;
    if (this.imgCache.has(url)) {
      const entry = this.imgCache.get(url);
      return entry.loaded ? entry.img : null;
    }
    const img = new Image();
    const entry = { img, loaded: false };
    this.imgCache.set(url, entry);
    img.onload = () => { entry.loaded = true; };
    img.src = url;
    return null;
  }

  _startLoop() {
    const tick = (now) => { this._draw(now); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }

  _draw(now) {
    const g = this.g;
    const rect = this.viewport.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return;
    g.clearRect(0, 0, rect.width, rect.height);

    const state = this.ctx.getState();
    const map = this.getActiveMap();
    if (!state || !map || state.map_hidden) return;

    const dm = this.isDM();
    const isLight = document.documentElement.getAttribute("data-theme") === "light";

    g.save();
    g.translate(this.panX, this.panY);
    g.scale(this.zoom, this.zoom);

    // Map Frame Shadow
    g.save();
    g.shadowColor = isLight ? "rgba(15,23,42,0.22)" : "rgba(0,0,0,0.58)";
    g.shadowBlur = 30;
    g.shadowOffsetY = 10;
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
      if (ch.hidden && dm) g.globalAlpha = 0.5;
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

    // Draw Tokens
    const myPlayerId = state.viewer?.player_id;
    for (const tok of this.getMapTokens()) {
      const tx = this.draggingToken && this.draggingToken.tokenId === tok.id ? this.draggingToken.curX : tok.x;
      const ty = this.draggingToken && this.draggingToken.tokenId === tok.id ? this.draggingToken.curY : tok.y;
      const drawSize = this.resizingToken && this.resizingToken.tokenId === tok.id ? this.resizingToken.previewSize : tok.size;
      const r = this.tokenRadius(tok, map, drawSize);
      const isSelected = this.selectedTokenId === tok.id;
      const isMine = !dm && tok.owner_player_id && tok.owner_player_id === myPlayerId;
      const isActiveTurn = (activeTokenId && tok.id === activeTokenId) || (activePlayerId && tok.owner_player_id === activePlayerId);

      g.save();
      if (tok.hidden && dm) g.globalAlpha = 0.48;

      if (isActiveTurn) {
        const pulse = 0.65 + 0.35 * Math.sin(now / 260);
        g.beginPath();
        g.arc(tx, ty, r + 8, 0, Math.PI * 2);
        g.strokeStyle = `rgba(255,255,255,${pulse})`;
        g.lineWidth = 4.5;
        g.stroke();
      }

      g.beginPath();
      g.arc(tx, ty + 3, r, 0, Math.PI * 2);
      g.fillStyle = "rgba(0,0,0,0.45)";
      g.fill();

      let fill = tok.color || (tok.faction === "enemy" ? "#dc2626" : "#2563eb");
      if (tok.faction === "enemy") fill = "#dc2626";
      if (tok.faction === "ally") fill = "#2563eb";

      g.beginPath();
      g.arc(tx, ty, r, 0, Math.PI * 2);
      g.fillStyle = fill;
      g.fill();

      // Subtle glossy top-left gradient overlay on tokens
      const sheen = g.createLinearGradient(tx - r, ty - r, tx + r, ty + r);
      sheen.addColorStop(0, "rgba(255,255,255,0.24)");
      sheen.addColorStop(0.55, "rgba(255,255,255,0.02)");
      sheen.addColorStop(1, "rgba(0,0,0,0.24)");
      g.fillStyle = sheen;
      g.fill();

      g.lineWidth = isSelected ? 4 : isMine ? 3.5 : 2.5;
      g.strokeStyle = isSelected ? "#ffffff" : tok.faction === "enemy" ? "#fca5a5" : "#bfdbfe";
      g.stroke();

      if (tok.faction === "player") {
        g.beginPath();
        g.arc(tx, ty, Math.max(4, r - 4), 0, Math.PI * 2);
        g.strokeStyle = "#2563eb";
        g.lineWidth = 2.5;
        g.stroke();
      }

      if (tok.hp !== null && tok.hp !== undefined && tok.hp <= 0) {
        g.strokeStyle = "rgba(0,0,0,0.65)";
        g.lineWidth = 4;
        g.beginPath();
        g.moveTo(tx - r * 0.45, ty - r * 0.45);
        g.lineTo(tx + r * 0.45, ty + r * 0.45);
        g.moveTo(tx + r * 0.45, ty - r * 0.45);
        g.lineTo(tx - r * 0.45, ty + r * 0.45);
        g.stroke();
      }

      g.fillStyle = "#ffffff";
      g.font = `400 ${Math.max(11, Math.min(34, Math.round(r * 0.65)))}px "Google Sans", "Plus Jakarta Sans", sans-serif`;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(initials(tok.name), tx, ty);

      // Name pill
      const fontSize = Math.max(10.5, Math.round(12 / Math.max(0.7, this.zoom)));
      g.font = `400 ${fontSize}px "Google Sans", "Plus Jakarta Sans", sans-serif`;
      const labelText = isMine ? `${tok.name} (You)` : tok.hidden ? `${tok.name} (Hidden)` : tok.name;
      const tw = g.measureText(labelText).width;
      const pillW = tw + 12;
      const pillH = fontSize + 6;
      const pillY = ty + r + 5;

      g.fillStyle = "rgba(17, 18, 22, 0.88)";
      g.beginPath();
      g.roundRect(tx - pillW / 2, pillY, pillW, pillH, 6);
      g.fill();
      g.fillStyle = isMine ? "#93c5fd" : "#f4f5f7";
      g.fillText(labelText, tx, pillY + pillH / 2 + 0.5);

      // HP Bar or Status (supports exact HP, percentage-only bar, status badge, or hidden)
      const hasExactHp = tok.hp !== null && tok.hp !== undefined && tok.max_hp > 0;
      const hasRatioBar = !hasExactHp && tok.hp_ratio !== null && tok.hp_ratio !== undefined;
      if (hasExactHp || hasRatioBar) {
        const barW = Math.max(34, r * 1.6);
        const barH = 5.5;
        const bx = tx - barW / 2;
        const by = ty - r - 11;
        const ratio = hasExactHp
          ? Math.max(0, Math.min(1, tok.hp / tok.max_hp))
          : Math.max(0, Math.min(1, Number(tok.hp_ratio)));
        const tempRatio = hasExactHp
          ? (tok.temp_hp > 0 ? Math.min(1, tok.temp_hp / tok.max_hp) : 0)
          : Math.max(0, Math.min(1, Number(tok.temp_hp_ratio || 0)));
        g.fillStyle = "rgba(0,0,0,0.75)";
        g.fillRect(bx - 1, by - 1, barW + 2, barH + 2);
        g.fillStyle = ratio > 0.5 ? "#22c55e" : ratio > 0.25 ? "#f59e0b" : "#ef4444";
        g.fillRect(bx, by, barW * ratio, barH);
        if (tempRatio > 0) {
          g.fillStyle = "#3b82f6";
          g.fillRect(bx, by, barW * tempRatio, 2.5);
        }
      } else if (tok.hp_status && tok.faction === "enemy") {
        const stFont = Math.max(10, Math.round(11 / Math.max(0.75, this.zoom)));
        g.font = `400 ${stFont}px "Google Sans", "Plus Jakarta Sans", sans-serif`;
        const sw = g.measureText(tok.hp_status).width + 10;
        g.fillStyle = "rgba(17, 18, 22, 0.86)";
        g.beginPath();
        g.roundRect(tx - sw / 2, ty - r - stFont - 8, sw, stFont + 5, 5);
        g.fill();
        g.fillStyle = tok.hp_status === "Critical" || tok.hp_status === "Defeated" ? "#fca5a5" : "#e4e4e7";
        g.fillText(tok.hp_status, tx, ty - r - stFont / 2 - 5);
      }

      // DM Corner Drag Resize Handle
      if (dm && isSelected) {
        const hp = { x: tx + r * 0.78, y: ty + r * 0.78 };
        g.globalAlpha = 1;
        g.beginPath();
        g.arc(hp.x, hp.y, Math.max(9, 10 / Math.max(0.7, this.zoom)), 0, Math.PI * 2);
        g.fillStyle = "#f4f5f7";
        g.fill();
        g.strokeStyle = "#111216";
        g.lineWidth = 2;
        g.stroke();
        g.fillStyle = "#111216";
        g.font = '400 11px "Google Sans", "Plus Jakarta Sans", sans-serif';
        g.fillText("⤢", hp.x, hp.y + 0.5);
        if (this.resizingToken && this.resizingToken.tokenId === tok.id) {
          g.fillStyle = "rgba(17,18,22,0.95)";
          g.beginPath();
          g.roundRect(hp.x + 14, hp.y - 12, 86, 24, 6);
          g.fill();
          g.fillStyle = "#fff";
          g.font = '400 11.5px "Google Sans", "Plus Jakarta Sans", sans-serif';
          g.fillText(drawSize.toUpperCase(), hp.x + 57, hp.y + 1);
        }
      }
      g.restore();
    }

    // Pass 1: Under-Fog Markers & Annotations (obstructed by Fog of War!)
    this._drawAnnotationsLayer(g, false, dm);
    this._drawMarkersLayer(g, false, dm);

    // Freehand Fog of War Layer (procedurally textured dark grey!)
    if (map.fog_enabled) this._renderFogLayer(g, map, dm);

    // Pass 2: Above-Fog Markers & Annotations (always visible even on top of Fog of War!)
    this._drawAnnotationsLayer(g, true, dm);
    this._drawMarkersLayer(g, true, dm);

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

    g.restore();

    g.strokeStyle = isLight ? "rgba(15,23,42,0.18)" : "rgba(255,255,255,0.14)";
    g.lineWidth = 1.5 / this.zoom;
    g.beginPath();
    g.roundRect(0, 0, map.width, map.height, 14);
    g.stroke();
    g.restore();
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
          ${dm && mk.hidden ? `<span class="badge badge-warning">DM Only</span>` : ""}
        </div>
        ${dm && mk.notes ? `<div class="panel-card" style="font-size:12.5px; color:var(--text-secondary);">${esc(mk.notes)}</div>` : ""}
        ${
          dm
            ? `<div style="display:flex; gap:6px; flex-wrap:wrap;">
                 ${roomBtnLabel ? `<button id="btn-mk-go-room" class="btn btn-primary btn-sm" type="button" style="flex:1;">${esc(roomBtnLabel)}</button>` : ""}
                 <button id="btn-mk-toggle-fog" class="btn btn-sm" type="button">${mk.above_fog ? "Move Under Fog" : "Show Above Fog"}</button>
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
    const blurPx = featherPct > 0 ? Math.max(1, baseFeatherRef * 0.55 * (featherPct / 100)) : 0;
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
    const scale = 0.5;
    const fw = Math.max(1, Math.round(map.width * scale));
    const fh = Math.max(1, Math.round(map.height * scale));
    const strokes = map.fog_strokes || [];
    const pend = this.pendingFogStroke && this.pendingFogStroke.map_id === map.id ? this.pendingFogStroke : null;
    const lastS = strokes[strokes.length - 1];
    const texOp = this.localFogTextureOverride ?? (map.fog_texture_opacity ?? 0.65);
    const baseSig = `${map.id}|${fw}x${fh}|${map.fog_default_hidden !== false}|t${Math.round(texOp * 100)}|${strokes.length}|${lastS ? `${lastS.mode}:${lastS.shape}:${lastS.feather || 0}:${lastS.x || 0}:${(lastS.points || []).length}` : ""}`;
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
