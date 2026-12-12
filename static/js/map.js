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

    // Interaction state
    this.selectedTokenId = null;
    this.draggingToken = null;
    this.draggingChest = null;
    this.resizingToken = null;
    this.panning = null;
    this.rmbDown = null; // { clientX, clientY, worldX, worldY, moved }
    this.fogPainting = false;
    this.fogTool = "off"; // "off" | "reveal" | "hide"
    this.fogBrushRadius = 85;
    this.fogBrushFeather = 35; // 0 = hard border, 100 = soft cloud fade
    this.lastFogStamp = null;
    this.pendingFogStroke = null; // Deferred local brushstroke synced on pointerup!
    this._lastFogBaseSig = "";
    this._lastFogCanvasSig = "";
    this._lastFogBarSig = "";
    this._lastQuickbarSig = "";
    this.zoneDrawMode = false;
    this.drawingZone = null; // { startX, startY, curX, curY }
    this.hoverWorld = null;
    this.pings = [];

    this._bindEvents();
    this._startLoop();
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

  isDM() {
    return this.ctx.getState()?.viewer?.role === "dm";
  }

  setFogTool(mode) {
    this.fogTool = mode;
    if (mode !== "off") this.zoneDrawMode = false;
    this.renderFogSubbar();
  }

  setZoneDrawMode(enabled) {
    this.zoneDrawMode = Boolean(enabled);
    if (this.zoneDrawMode) this.fogTool = "off";
    this.viewport.classList.toggle("zone-drawing", this.zoneDrawMode);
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

    // DM Fog of War Brush Mode (LMB drag — paints locally at 60fps, syncs on release!)
    if (this.isDM() && map.fog_enabled && this.fogTool !== "off") {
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

    // DM Token Resize Handle
    const resizeTok = this.hitTestResizeHandle(world.x, world.y, map);
    if (resizeTok) {
      this.resizingToken = { tokenId: resizeTok.id, previewSize: resizeTok.size };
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

    if (this.fogPainting && this.pendingFogStroke && this.isDM() && map.fog_enabled && this.fogTool !== "off") {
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
    if (this.isDM() && ((map.fog_enabled && this.fogTool !== "off") || this.zoneDrawMode)) return;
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
        { label: "Draw Pre-Assigned Room Zone", onClick: () => this.setZoneDrawMode(true) },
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
    const sig = !dm || !map
      ? "hidden"
      : this.zoneDrawMode
      ? "zone-draw"
      : !map.fog_enabled
      ? "fog-off"
      : `fog:${map.id}:${this.fogTool}`;

    if (sig === this._lastFogBarSig) return;
    this._lastFogBarSig = sig;

    if (!dm || !map) {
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

    if (!map.fog_enabled) {
      this.fogSubbar.classList.add("hidden");
      this.viewport.classList.remove("fog-painting");
      return;
    }

    this.fogSubbar.classList.remove("hidden");
    this.viewport.classList.toggle("fog-painting", this.fogTool !== "off");

    this.fogSubbar.innerHTML = `
      <strong>Fog:</strong>
      <button class="btn btn-xs btn-pill btn-toggle ${this.fogTool === "off" ? "active" : ""}" data-fog-tool="off" data-help="Switch back to dragging tokens without painting Fog of War." type="button">Move Tokens</button>
      <button class="btn btn-xs btn-pill btn-toggle ${this.fogTool === "reveal" ? "active" : ""}" data-fog-tool="reveal" data-help="Drag on the map to reveal Fog of War — updates sync smoothly to players when you release the mouse." type="button">Reveal Brush</button>
      <button class="btn btn-xs btn-pill btn-toggle ${this.fogTool === "hide" ? "active" : ""}" data-fog-tool="hide" data-help="Drag on the map to re-cover areas in Fog of War — syncs to players when you release the mouse." type="button">Hide Brush</button>
      <label style="display:inline-flex; align-items:center; gap:5px; color:var(--text-secondary);" data-help="Adjust the Fog of War brush size (radius in map pixels).">
        <span>Size</span>
        <input id="fog-brush-range" type="range" min="30" max="220" value="${this.fogBrushRadius}" style="width:68px;" />
        <span id="fog-size-val" class="mono" style="min-width:26px; font-size:11px; color:var(--text-muted);">${this.fogBrushRadius}</span>
      </label>
      <label style="display:inline-flex; align-items:center; gap:5px; color:var(--text-secondary);" data-help="Soften the edges of the Fog of War brush (0% = hard crisp edge, 100% = wide soft cloud fade).">
        <span>Feather</span>
        <input id="fog-feather-range" type="range" min="0" max="100" value="${this.fogBrushFeather}" style="width:68px;" />
        <span id="fog-feather-val" class="mono" style="min-width:28px; font-size:11px; color:var(--text-muted);">${this.fogBrushFeather}%</span>
      </label>
      <button id="btn-fog-reveal-all" class="btn btn-xs btn-pill" data-help="Reveal the entire battle map to all players immediately." type="button">Reveal All</button>
      <button id="btn-fog-cover-all" class="btn btn-xs btn-pill" data-help="Cover the entire battle map in dark grey fog for players." type="button">Cover All</button>
      <button id="btn-fog-undo" class="btn btn-xs btn-pill" data-help="Undo the most recent Fog of War brushstroke." type="button">Undo</button>
    `;

    this.fogSubbar.querySelectorAll("[data-fog-tool]").forEach((btn) => {
      btn.addEventListener("click", () => { this.fogTool = btn.dataset.fogTool; this.renderFogSubbar(); });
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
    this.fogSubbar.querySelector("#btn-fog-reveal-all")?.addEventListener("click", () => this.ctx.sendAction("fog_stroke", { map_id: map.id, op: "reveal_all" }));
    this.fogSubbar.querySelector("#btn-fog-cover-all")?.addEventListener("click", () => this.ctx.sendAction("fog_stroke", { map_id: map.id, op: "cover_all" }));
    this.fogSubbar.querySelector("#btn-fog-undo")?.addEventListener("click", () => this.ctx.sendAction("fog_stroke", { map_id: map.id, op: "undo" }));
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

    // Freehand Fog of War Layer
    if (map.fog_enabled) this._renderFogLayer(g, map, dm);

    // Fog Brush Cursor (shows soft feather inner core + outer fade boundary!)
    if (dm && map.fog_enabled && this.fogTool !== "off" && this.hoverWorld) {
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

  _renderExplorationMask(g, map, zones, isDM) {
    const scale = 0.5;
    const fw = Math.max(1, Math.round(map.width * scale));
    const fh = Math.max(1, Math.round(map.height * scale));
    if (this.zoneMaskCanvas.width !== fw || this.zoneMaskCanvas.height !== fh) {
      this.zoneMaskCanvas.width = fw;
      this.zoneMaskCanvas.height = fh;
    }
    const mg = this.zoneMaskCtx;
    mg.save();
    mg.clearRect(0, 0, fw, fh);
    mg.fillStyle = "#343740";
    mg.fillRect(0, 0, fw, fh);
    mg.globalCompositeOperation = "destination-out";
    for (const z of zones) {
      if (z.revealed) {
        mg.fillRect(z.x * scale, z.y * scale, z.w * scale, z.h * scale);
      }
    }
    mg.restore();

    g.save();
    g.globalAlpha = isDM ? 0.56 : 1.0;
    g.drawImage(this.zoneMaskCanvas, 0, 0, map.width, map.height);
    g.restore();
  }

  _drawFogStroke(fg, s, scale) {
    const fogFill = "#343740";
    const r = Math.max(4, (s.r || 85) * scale);
    const featherPct = Math.max(0, Math.min(100, Number(s.feather || 0)));
    const blurPx = featherPct > 0 ? Math.max(1, r * 0.55 * (featherPct / 100)) : 0;
    const coreR = blurPx > 0 ? Math.max(2, r - blurPx * 0.65) : r;

    fg.save();
    fg.globalCompositeOperation = s.mode === "reveal" ? "destination-out" : "source-over";
    fg.fillStyle = fogFill;
    fg.strokeStyle = fogFill;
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
    const baseSig = `${map.id}|${fw}x${fh}|${map.fog_default_hidden !== false}|${strokes.length}|${lastS ? `${lastS.mode}:${lastS.shape}:${lastS.feather || 0}:${lastS.x || 0}:${(lastS.points || []).length}` : ""}`;
    const fogSig = `${baseSig}|${pend ? `${pend.feather || 0}:${pend.points.length}` : "0"}`;

    // Rebuild cached base canvas only when committed strokes change
    if (baseSig !== this._lastFogBaseSig || this.fogBaseCanvas.width !== fw || this.fogBaseCanvas.height !== fh) {
      this._lastFogBaseSig = baseSig;
      if (this.fogBaseCanvas.width !== fw || this.fogBaseCanvas.height !== fh) {
        this.fogBaseCanvas.width = fw;
        this.fogBaseCanvas.height = fh;
      }
      const bg = this.fogBaseCtx;
      bg.save();
      bg.clearRect(0, 0, fw, fh);
      if (map.fog_default_hidden !== false) {
        bg.fillStyle = "#343740";
        bg.fillRect(0, 0, fw, fh);
      }
      for (const s of strokes) {
        this._drawFogStroke(bg, s, scale);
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
      fg.save();
      fg.clearRect(0, 0, fw, fh);
      fg.drawImage(this.fogBaseCanvas, 0, 0);
      if (pend) {
        this._drawFogStroke(fg, pend, scale);
      }
      fg.restore();
    }

    g.save();
    g.globalAlpha = isDM ? 0.56 : 1.0;
    g.drawImage(this.fogCanvas, 0, 0, map.width, map.height);
    g.restore();
  }
}
