/** Dedicated Map Studio Side-Panel Controller (v1.6 Overhaul):
 *  - Loading Map: Tree of Big Whole Maps + their nested Linked Rooms, 1-click Load/Zoom, Rename, Delete, DM Sync/Peek
 *  - Making Map: Upload a large PNG World/Dungeon Map with custom name, easy Resize presets / WxH & Grid
 *  - Editing Map: Rename, easy Resize Map (0.5x–2x presets + custom WxH), Whole-Map Fog of War toggle,
 *                 Draw Interaction Boxes, Crop Room directly from Big Map, manage linked Boxes & Grid
 *  - Making Room: 3 fast creation flows — Crop Directly from Big Map, Upload Room PNG, or Create Blank Starter Room
 *  - Editing Room: Rename, Resize, Independent Per-Room Fog of War toggle, Draggable/Clickable 22-item Decorations Palette
 *                  (Beds, Torches, Campfires, Tables, Chairs, Bookshelves, Traps, etc.), Doors & Hidden Doors linking rooms
 */

import { DECORATION_CATALOG } from "./decorations.js";
import { esc } from "./utils.js";

const RESIZE_PRESETS = [
  { label: "0.5×", factor: 0.5 },
  { label: "0.75×", factor: 0.75 },
  { label: "1.25×", factor: 1.25 },
  { label: "1.5×", factor: 1.5 },
  { label: "2×", factor: 2.0 },
  { label: "3×", factor: 3.0 },
];

const MAP_SIZE_PRESETS = [
  { label: "Small", w: 1200, h: 800 },
  { label: "Medium", w: 1800, h: 1200 },
  { label: "Large", w: 2800, h: 1800 },
  { label: "XL", w: 4800, h: 3200 },
  { label: "XXL", w: 7680, h: 4800 },
];

const GRID_SCALE_PRESETS = [0.125, 0.25, 0.5, 1, 2, 4, 8];

export class MapStudioController {
  constructor(ctx) {
    this.ctx = ctx;
    this.mode = "load-map"; // "load-map" | "make-map" | "edit-map" | "make-room" | "edit-room"
    this.decGroup = "All";
  }

  setMode(mode) {
    this.mode = mode;
    if (this.ctx.onStudioRefresh) this.ctx.onStudioRefresh();
  }

  renderInto(container) {
    const state = this.ctx.getState();
    const mapCtrl = this.ctx.mapCtrl;
    if (!state || state.viewer?.role !== "dm" || !mapCtrl) {
      container.innerHTML = `<div class="panel-card" style="color:var(--text-secondary);">Map Studio is available in Dungeon Master View.</div>`;
      return;
    }

    const maps = state.maps || [];
    const viewedMap = mapCtrl.getActiveMap();
    const worldMaps = maps.filter((m) => m.map_kind !== "room");
    const roomMaps = maps.filter((m) => m.map_kind === "room");

    const modeButtons = [
      { id: "load-map", label: "Load Map", help: "Browse all Big Maps and their linked Rooms, switch scenes, or toggle DM Peek." },
      { id: "make-map", label: "Make Map", help: "Upload a large PNG World or Dungeon map, assign a name, and set its size." },
      { id: "edit-map", label: "Edit Map", help: "Resize the current Big Map, toggle Whole-Map Fog of War, and draw/link Room Interaction Boxes." },
      { id: "make-room", label: "Make Room", help: "Create a new linked Room by cropping directly from the Big Map, uploading a PNG, or starting from a starter room." },
      { id: "edit-room", label: "Edit Room", help: "Place room decorations (beds, torches, tables, traps), link Doors & Hidden Doors, and control independent Per-Room Fog of War." },
    ];

    let bodyHtml = "";
    if (this.mode === "load-map") bodyHtml = this._renderLoadMapTab(state, viewedMap, worldMaps, roomMaps, mapCtrl);
    else if (this.mode === "make-map") bodyHtml = this._renderMakeMapTab();
    else if (this.mode === "edit-map") bodyHtml = this._renderEditMapTab(state, viewedMap, maps, mapCtrl);
    else if (this.mode === "make-room") bodyHtml = this._renderMakeRoomTab(viewedMap, worldMaps);
    else if (this.mode === "edit-room") bodyHtml = this._renderEditRoomTab(state, viewedMap, maps, mapCtrl);

    container.innerHTML = `
      <div class="studio-mode-bar">
        ${modeButtons
          .map(
            (b) => `
          <button
            type="button"
            class="btn btn-xs btn-toggle ${this.mode === b.id ? "active" : ""}"
            data-studio-mode="${b.id}"
            data-help="${esc(b.help)}"
          >${esc(b.label)}</button>`
          )
          .join("")}
      </div>
      ${bodyHtml}
    `;

    container.querySelectorAll("[data-studio-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.mode = btn.dataset.studioMode;
        this.renderInto(container);
      });
    });

    if (this.mode === "load-map") this._bindLoadMap(container, state, maps, mapCtrl);
    else if (this.mode === "make-map") this._bindMakeMap(container);
    else if (this.mode === "edit-map") this._bindEditMap(container, viewedMap, mapCtrl);
    else if (this.mode === "make-room") this._bindMakeRoom(container, viewedMap, worldMaps, mapCtrl);
    else if (this.mode === "edit-room") this._bindEditRoom(container, viewedMap, mapCtrl);
  }

  // =========================================================
  // 1. LOADING MAP (Big Maps + Nested Linked Rooms Tree)
  // =========================================================
  _renderLoadMapTab(state, viewedMap, worldMaps, roomMaps, mapCtrl) {
    const serverMapId = state.active_map_id;
    const orphanRooms = roomMaps.filter((r) => !worldMaps.some((w) => w.id === r.parent_map_id));

    const renderMapRow = (m, isNested = false) => {
      const isLive = m.id === serverMapId;
      const isViewing = viewedMap && viewedMap.id === m.id;
      const portalsCount = (m.portals || []).length;
      const decsCount = (m.decorations || []).length;
      const isRoom = m.map_kind === "room";
      const isUnlocked = Boolean(m.player_unlocked);
      return `
        <div class="item-card ${isNested ? "studio-nested-room" : ""}" style="margin-bottom:6px; ${isViewing ? "border-color:var(--text-primary);" : ""}">
          <div style="display:flex; align-items:center; gap:9px;">
            <img src="${esc(m.image_url)}" alt="${esc(m.name)}" style="width:${isNested ? 52 : 64}px; height:${isNested ? 34 : 40}px; object-fit:cover; border-radius:6px; border:1px solid var(--border); flex-shrink:0;" />
            <div style="flex:1; min-width:0;">
              <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                <span style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:140px;">${esc(m.name)}</span>
                ${isLive ? `<span class="badge badge-accent">Live Party</span>` : ""}
                ${!isLive && isViewing ? `<span class="badge">Peeking</span>` : ""}
                ${isRoom ? `<span class="badge ${isUnlocked ? "" : "badge-warning"}">${isUnlocked ? "Unlocked" : "Locked"}</span>` : ""}
              </div>
              <div style="font-size:11px; color:var(--text-muted); margin-top:2px;">
                ${m.width}×${m.height} · Fog: ${m.fog_enabled ? "On" : "Off"} · ${portalsCount} links${decsCount ? ` · ${decsCount} props` : ""}
              </div>
            </div>
          </div>
          <div class="item-actions" style="justify-content:flex-end; margin-top:6px;">
            <button class="btn btn-primary btn-xs" data-ms-load="${esc(m.id)}" type="button" data-help="Switch to this map with a smooth zoom animation (respects Sync Party vs DM Peek).">
              ${isViewing ? "Focus" : isNested ? "Zoom In" : "Load"}
            </button>
            <button class="btn btn-xs" data-ms-edit="${esc(m.id)}" data-ms-kind="${isRoom ? "room" : "world"}" type="button" data-help="Open this ${isRoom ? "room" : "map"} in the editor to resize, link doors, or add decorations.">Edit</button>
            ${
              isRoom
                ? `<button class="btn btn-xs btn-toggle ${!isUnlocked ? "active" : ""}" data-ms-lock="${esc(m.id)}" data-ms-locked="${isUnlocked ? "1" : "0"}" type="button" data-help="Lock or unlock this room for players. Locked rooms ask DM approval on first entry; unlocked rooms allow free entry and exit.">${isUnlocked ? "Lock Room" : "Unlock"}</button>`
                : ""
            }
            <button class="btn btn-xs" data-ms-fog="${esc(m.id)}" type="button" data-help="Toggle independent Fog of War for this ${isRoom ? "room" : "map"}.">Fog ${m.fog_enabled ? "On" : "Off"}</button>
            ${(state.maps || []).length > 1 ? `<button class="btn btn-danger-ghost btn-xs" data-ms-del="${esc(m.id)}" type="button" title="Delete map">✕</button>` : ""}
          </div>
        </div>`;
    };

    const atlasTreeHtml = worldMaps
      .map((wm) => {
        const children = roomMaps.filter((r) => r.parent_map_id === wm.id);
        return `
          <div class="studio-atlas-group">
            ${renderMapRow(wm, false)}
            ${
              children.length
                ? `<div class="studio-children-tree">
                     ${children.map((rm) => renderMapRow(rm, true)).join("")}
                   </div>`
                : `<div style="font-size:11px; color:var(--text-muted); margin:-2px 0 8px 14px;">No linked rooms yet — click <span>Make Room</span> to crop rooms directly from this map.</div>`
            }
          </div>`;
      })
      .join("");

    return `
      <div class="panel-card" style="background:var(--grad-upgrade);">
        <div class="panel-card-header">
          <h3>Map Atlas &amp; Linked Rooms</h3>
          <span class="count-pill">${worldMaps.length} Maps · ${roomMaps.length} Rooms</span>
        </div>
        <div style="font-size:12px; color:var(--text-secondary); margin-bottom:9px;">
          Double-click any <span>Interaction Box</span> or <span>Door</span> on the canvas to zoom smoothly into that room. Scroll all the way out (or click <span>↑ Whole Map</span>) to return to the Big Map.
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap;">
          <button id="btn-ms-quick-make-map" class="btn btn-primary btn-xs" type="button">+ Make Big Map</button>
          <button id="btn-ms-quick-make-room" class="btn btn-xs" type="button">+ Make / Crop Room</button>
          <button id="btn-ms-toggle-sync" class="btn btn-xs btn-toggle ${mapCtrl.dmSyncParty ? "active" : ""}" type="button" data-help="Sync Party moves everyone when you switch maps. DM Peek lets you inspect rooms privately.">
            ${mapCtrl.dmSyncParty ? "Mode: Sync Party" : "Mode: DM Peek"}
          </button>
          <button id="btn-ms-open-presets" class="btn btn-ghost btn-xs" type="button" data-help="Open Saved Room Encounter Presets (monsters + chests snapshots).">Saved Presets</button>
        </div>
      </div>

      <div class="panel-card">
        <div class="panel-card-header"><h3>Whole Maps &amp; Nested Rooms</h3></div>
        ${atlasTreeHtml || `<div style="color:var(--text-muted); font-size:12px;">No world maps yet.</div>`}
        ${
          orphanRooms.length
            ? `<div style="margin-top:10px; padding-top:8px; border-top:1px solid var(--border);">
                 <label class="field-label">Standalone Rooms</label>
                 ${orphanRooms.map((rm) => renderMapRow(rm, false)).join("")}
               </div>`
            : ""
        }
      </div>
    `;
  }

  _bindLoadMap(container, state, maps, mapCtrl) {
    container.querySelector("#btn-ms-quick-make-map")?.addEventListener("click", () => {
      this.mode = "make-map";
      this.renderInto(container);
    });
    container.querySelector("#btn-ms-quick-make-room")?.addEventListener("click", () => {
      this.mode = "make-room";
      this.renderInto(container);
    });
    container.querySelector("#btn-ms-toggle-sync")?.addEventListener("click", () => {
      mapCtrl.dmSyncParty = !mapCtrl.dmSyncParty;
      mapCtrl._lastNavSig = "";
      mapCtrl.renderNavBreadcrumb();
      this.renderInto(container);
    });
    container.querySelector("#btn-ms-open-presets")?.addEventListener("click", () => {
      this.ctx.openPanel("room-builder");
    });

    container.querySelectorAll("[data-ms-load]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const targetId = btn.dataset.msLoad;
        const target = maps.find((m) => m.id === targetId);
        if (!target) return;
        mapCtrl.animateZoomToMap(targetId, {
          direction: target.map_kind === "room" ? "in" : "out",
          syncServer: mapCtrl.dmSyncParty,
        });
      });
    });

    container.querySelectorAll("[data-ms-edit]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const targetId = btn.dataset.msEdit;
        const kind = btn.dataset.msKind;
        if (mapCtrl.getActiveMap()?.id !== targetId) {
          if (mapCtrl.dmSyncParty) await this.ctx.sendAction("select_map", { map_id: targetId });
          else {
            mapCtrl.localViewMapId = targetId;
            mapCtrl.fitToScreen();
            mapCtrl.renderNavBreadcrumb();
          }
        }
        this.mode = kind === "room" ? "edit-room" : "edit-map";
        this.renderInto(container);
      });
    });

    container.querySelectorAll("[data-ms-lock]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const locked = btn.dataset.msLocked === "1";
        await this.ctx.sendAction("set_room_lock", { map_id: btn.dataset.msLock, locked });
        this.ctx.showToast(locked ? "Room locked — players must ask DM approval." : "Room unlocked — players can enter & exit freely.", "info");
      });
    });

    container.querySelectorAll("[data-ms-fog]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = maps.find((m) => m.id === btn.dataset.msFog);
        if (!target) return;
        this.ctx.sendAction("update_map", { map_id: target.id, fog_enabled: !target.fog_enabled });
      });
    });

    container.querySelectorAll("[data-ms-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = maps.find((m) => m.id === btn.dataset.msDel);
        if (!target) return;
        this.ctx.openModal(
          `Delete "${target.name}"?`,
          `<p style="margin-top:0; color:var(--text-secondary); font-size:13px;">This removes the map and unlinks any interaction boxes or doors pointing to it.</p>
           <div style="display:flex; justify-content:flex-end; gap:8px;">
             <button type="button" class="btn" id="modal-cancel">Cancel</button>
             <button type="button" class="btn btn-enemy" id="btn-confirm-del-map">Delete</button>
           </div>`,
          (root) => {
            root.querySelector("#modal-cancel").addEventListener("click", () => this.ctx.closeModal());
            root.querySelector("#btn-confirm-del-map").addEventListener("click", async () => {
              await this.ctx.sendAction("delete_map", { map_id: target.id });
              this.ctx.closeModal();
            });
          }
        );
      });
    });
  }

  // =========================================================
  // 2. MAKING MAP (Load Large PNG + Resize + Name)
  // =========================================================
  _renderMakeMapTab() {
    return `
      <div class="panel-card" style="background:var(--grad-upgrade);">
        <div class="panel-card-header"><h3>Make New Large Map</h3></div>
        <p style="margin:0 0 10px; font-size:12px; color:var(--text-secondary);">
          Upload a large PNG dungeon floor, castle, or world map. After loading, you can easily resize it, draw <span>Interaction Boxes</span>, and crop individual rooms straight out of it.
        </p>
        <form id="ms-make-map-form" class="form-stack">
          <div id="ms-map-dropzone" class="upload-dropzone">
            <div style="margin-bottom:4px;">Drop Large Map PNG / JPG / WebP Here</div>
            <div style="font-size:11px; color:var(--text-muted); margin-bottom:8px;">Supports large multi-room maps up to 12,000px.</div>
            <input id="ms-up-file" type="file" accept=".png,.jpg,.jpeg,.webp" style="max-width:100%;" required />
          </div>
          <div>
            <label class="field-label">Map Name</label>
            <input id="ms-up-name" class="input input-sm" style="width:100%;" placeholder="e.g. Ravenkeep Dungeon Level 1" required />
          </div>
          <div class="form-row">
            <div>
              <label class="field-label">Display Width (optional px)</label>
              <input id="ms-up-w" class="input input-sm mono" type="number" min="320" max="12000" placeholder="Auto from PNG" style="width:100%;" />
            </div>
            <div>
              <label class="field-label">Display Height (optional px)</label>
              <input id="ms-up-h" class="input input-sm mono" type="number" min="240" max="12000" placeholder="Auto from PNG" style="width:100%;" />
            </div>
          </div>
          <div>
            <label class="field-label">Size Presets (Multi-Room Maps)</label>
            <div style="display:flex; gap:5px; flex-wrap:wrap;">
              ${MAP_SIZE_PRESETS.map((p) => `<button type="button" class="btn btn-xs" data-ms-up-preset="${p.w}x${p.h}" title="${p.w}×${p.h} px">${p.label} (${p.w}×${p.h})</button>`).join("")}
            </div>
          </div>
          <div class="form-row">
            <div>
              <label class="field-label">Grid Size (px)</label>
              <input id="ms-up-grid" class="input input-sm mono" type="number" min="8" max="512" step="0.5" value="64" style="width:100%;" />
            </div>
            <div style="display:flex; align-items:flex-end; padding-bottom:6px;">
              <label class="switch"><input id="ms-up-fog" type="checkbox" checked /><span>Start with Whole-Map Fog On</span></label>
            </div>
          </div>
          <button id="btn-ms-upload-map" type="submit" class="btn btn-primary btn-sm" style="width:100%;">Create &amp; Open Big Map</button>
        </form>
      </div>
    `;
  }

  _bindMakeMap(container) {
    const dz = container.querySelector("#ms-map-dropzone");
    const fi = container.querySelector("#ms-up-file");
    const nm = container.querySelector("#ms-up-name");

    fi?.addEventListener("change", () => {
      if (fi.files?.[0] && nm && !nm.value) {
        nm.value = fi.files[0].name.replace(/\.[^.]+$/, "");
      }
    });
    container.querySelectorAll("[data-ms-up-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [pw, ph] = String(btn.dataset.msUpPreset || "").split("x");
        const wEl = container.querySelector("#ms-up-w");
        const hEl = container.querySelector("#ms-up-h");
        if (wEl && pw) wEl.value = pw;
        if (hEl && ph) hEl.value = ph;
      });
    });
    if (dz && fi) {
      dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("dragover"); });
      dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
      dz.addEventListener("drop", (e) => {
        e.preventDefault();
        dz.classList.remove("dragover");
        if (e.dataTransfer?.files?.length) {
          fi.files = e.dataTransfer.files;
          if (nm && !nm.value) nm.value = e.dataTransfer.files[0].name.replace(/\.[^.]+$/, "");
        }
      });
    }

    container.querySelector("#ms-make-map-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!fi?.files?.[0]) return;
      const btn = container.querySelector("#btn-ms-upload-map");
      if (btn) { btn.disabled = true; btn.textContent = "Uploading..."; }
      const file = fi.files[0];
      const fd = new FormData();
      fd.append("file", file);
      fd.append("name", nm?.value.trim() || file.name.replace(/\.[^.]+$/, ""));
      fd.append("grid_size", container.querySelector("#ms-up-grid").value || "64");
      fd.append("map_kind", "world");
      fd.append("activate", "true");
      const tw = container.querySelector("#ms-up-w").value;
      const th = container.querySelector("#ms-up-h").value;
      if (tw) fd.append("target_width", tw);
      if (th) fd.append("target_height", th);
      const startFog = container.querySelector("#ms-up-fog").checked;

      try {
        const res = await fetch("/api/maps/upload", {
          method: "POST",
          headers: { "X-DM-Token": this.ctx.getAuth().token },
          body: fd,
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Upload failed");
        if (startFog && data.map?.id) {
          await this.ctx.sendAction("update_map", { map_id: data.map.id, fog_enabled: true });
        }
        this.ctx.mapCtrl.localViewMapId = null;
        this.mode = "edit-map";
        this.ctx.showToast(`Big Map "${data.map.name}" created! Draw Interaction Boxes or Crop Rooms next.`, "success");
        this.renderInto(container);
      } catch (err) {
        this.ctx.showToast(err.message, "error");
        if (btn) { btn.disabled = false; btn.textContent = "Create & Open Big Map"; }
      }
    });
  }

  // =========================================================
  // 3. EDITING MAP (Resize, Whole-Map Fog, Interaction Boxes)
  // =========================================================
  _renderEditMapTab(state, map, allMaps, mapCtrl) {
    if (!map) return `<div class="panel-card" style="color:var(--text-muted);">No map selected.</div>`;
    const portals = map.portals || [];
    const activeDraw = mapCtrl.portalDrawMode || "off";

    const portalRows = portals.length
      ? portals
          .map((p) => {
            const dest = allMaps.find((m) => m.id === p.target_map_id);
            const badge = p.kind === "hidden_door" ? "Hidden Door" : p.kind === "door" ? "Door" : "Room Box";
            return `
              <div class="item-card" style="margin-bottom:6px;">
                <div class="item-top">
                  <div style="min-width:0;">
                    <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                      <span class="badge">${badge}</span>
                      <span>${esc(p.label)}</span>
                    </div>
                    <div style="font-size:11px; color:var(--text-muted); margin-top:2px;">
                      ${dest ? `→ ${esc(dest.name)}` : "Not linked to a room yet"}
                    </div>
                  </div>
                  <div class="item-actions">
                    ${dest ? `<button class="btn btn-primary btn-xs" data-em-enter="${esc(p.id)}" type="button">Zoom In</button>` : ""}
                    <button class="btn btn-xs" data-em-edit-prt="${esc(p.id)}" type="button">Edit</button>
                    <button class="btn btn-danger-ghost btn-xs" data-em-del-prt="${esc(p.id)}" type="button">✕</button>
                  </div>
                </div>
              </div>`;
          })
          .join("")
      : `<div style="font-size:12px; color:var(--text-muted);">No interaction boxes or doors on this map yet. Click <span>+ Crop Room from Map</span> or <span>+ Draw Room Box</span> above!</div>`;

    return `
      <!-- Rename & Easy Map Resize -->
      <div class="panel-card" style="background:var(--grad-upgrade);">
        <div class="panel-card-header">
          <h3>Edit Map: ${esc(map.name)}</h3>
          <span class="badge">${map.map_kind === "room" ? "Room" : "Big Map"}</span>
        </div>

        <div class="form-stack">
          <div>
            <label class="field-label">Map Name</label>
            <div style="display:flex; gap:6px;">
              <input id="em-name" class="input input-sm" style="flex:1;" value="${esc(map.name)}" />
              <button id="btn-em-save-name" class="btn btn-xs" type="button">Rename</button>
            </div>
          </div>

          <div>
            <label class="field-label">Easy Map Resize (Current: <span class="mono">${map.width} × ${map.height} px</span>)</label>
            <div style="display:flex; gap:5px; flex-wrap:wrap; margin-bottom:6px;">
              ${MAP_SIZE_PRESETS.map(
                (p) => `<button type="button" class="btn btn-xs" data-em-size="${p.w}x${p.h}" title="Set map size to ${p.label} (${p.w}×${p.h} px)">${p.label}</button>`
              ).join("")}
            </div>
            <div style="display:flex; gap:5px; flex-wrap:wrap; margin-bottom:7px;">
              ${RESIZE_PRESETS.map(
                (r) => `<button type="button" class="btn btn-xs" data-em-scale="${r.factor}" data-help="Scale the map dimensions proportionally by ${r.label}.">${r.label}</button>`
              ).join("")}
            </div>
            <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
              <input id="em-w" class="input input-sm mono" type="number" min="320" max="12000" value="${map.width}" style="width:94px;" />
              <span style="color:var(--text-muted);">×</span>
              <input id="em-h" class="input input-sm mono" type="number" min="240" max="12000" value="${map.height}" style="width:94px;" />
              <button id="btn-em-apply-size" class="btn btn-primary btn-xs" type="button">Apply Size</button>
            </div>
            <label class="switch" style="margin-top:6px; font-size:11.5px;">
              <input id="em-scale-objects" type="checkbox" checked />
              <span>Scale placed tokens, chests &amp; markers proportionally</span>
            </label>
          </div>
        </div>
      </div>

      <!-- Whole-Map Independent Fog of War -->
      <div class="panel-card">
        <div class="panel-card-header">
          <h3>Whole-Map Fog of War</h3>
          <button id="btn-em-open-fog-studio" class="btn btn-xs" type="button" data-help="Open Fog Studio with Brush, Box, Polygon, Circle, Feather &amp; Mist Texture tools for this map.">Open Fog Tools</button>
        </div>
        <div class="setting-row" style="padding-top:0;">
          <div>
            <div>Independent Fog for "${esc(map.name)}"</div>
            <div class="setting-desc">Players viewing the Big Map only see areas you reveal here.</div>
          </div>
          <label class="switch"><input id="em-fog-toggle" type="checkbox" ${map.fog_enabled ? "checked" : ""} /></label>
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:6px;">
          <button id="btn-em-fog-reveal" class="btn btn-xs" type="button" ${!map.fog_enabled ? "disabled" : ""}>Reveal Brush</button>
          <button id="btn-em-fog-box" class="btn btn-xs" type="button" ${!map.fog_enabled ? "disabled" : ""}>Reveal Box</button>
          <button id="btn-em-fog-cover" class="btn btn-xs" type="button" ${!map.fog_enabled ? "disabled" : ""}>Cover All</button>
        </div>
      </div>

      <!-- Interaction Boxes & Room Linking -->
      <div class="panel-card">
        <div class="panel-card-header">
          <h3>Room Interaction Boxes &amp; Links</h3>
          <span class="count-pill">${portals.length}</span>
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:10px;">
          <button id="btn-em-crop-room" class="btn btn-primary btn-xs btn-toggle ${activeDraw === "crop_room" ? "active" : ""}" type="button" data-help="Drag a rectangle on the Big Map to slice out a new Room PNG and auto-link its double-click Interaction Box.">+ Crop Room from Map</button>
          <button id="btn-em-draw-box" class="btn btn-xs btn-toggle ${activeDraw === "room_box" ? "active" : ""}" type="button" data-help="Drag a rectangle on the map to create a double-clickable Interaction Box linked to any Room.">+ Draw Room Box</button>
          <button id="btn-em-place-door" class="btn btn-xs btn-toggle ${activeDraw === "door" ? "active" : ""}" type="button" data-help="Click on the map to place a standard door linking to another room.">+ Door</button>
          <button id="btn-em-place-hidden" class="btn btn-xs btn-toggle ${activeDraw === "hidden_door" ? "active" : ""}" type="button" data-help="Click on the map to place a Hidden Door (players must ask DM approval to open).">+ Hidden Door</button>
        </div>
        ${portalRows}
      </div>

      <!-- No-Go Zones (Out-of-Bounds Areas) -->
      <div class="panel-card">
        <div class="panel-card-header">
          <h3>No-Go Zones (Out of Bounds)</h3>
          <span class="count-pill">${(map.no_go_strokes || []).length}</span>
        </div>
        <div style="font-size:11.5px; color:var(--text-secondary); margin-bottom:8px;">
          Mark out-of-bounds areas where players cannot drop their tokens — draw rectangles or paint freehand like Fog of War.
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:8px;">
          <button id="btn-em-ng-box" class="btn btn-xs btn-toggle ${mapCtrl.noGoTool === "box" ? "active" : ""}" type="button" data-help="Drag a rectangle to mark an out-of-bounds No-Go Zone.">+ Draw No-Go Box</button>
          <button id="btn-em-ng-brush" class="btn btn-xs btn-toggle ${mapCtrl.noGoTool === "brush" ? "active" : ""}" type="button" data-help="Paint freehand No-Go areas (scroll wheel resizes brush).">+ Paint No-Go</button>
          <button id="btn-em-ng-erase" class="btn btn-xs btn-toggle ${mapCtrl.noGoTool === "erase" ? "active" : ""}" type="button" data-help="Erase parts of No-Go Zones.">Eraser</button>
          <button id="btn-em-ng-clear" class="btn btn-danger-ghost btn-xs" type="button">Clear All</button>
        </div>
        <div class="setting-row" style="padding:4px 0 0;">
          <div>
            <div>Show No-Go Hatching to Players</div>
            <div class="setting-desc">When off, players only see a flash if they try to move out of bounds.</div>
          </div>
          <label class="switch"><input id="em-ng-vis" type="checkbox" ${map.no_go_visible_to_players ? "checked" : ""} /></label>
        </div>
      </div>

      <!-- Grid Settings -->
      <div class="panel-card">
        <div class="panel-card-header"><h3>Grid &amp; Alignment</h3></div>
        <div class="setting-row"><span>Show Grid Overlay</span><label class="switch"><input id="em-grid-on" type="checkbox" ${map.grid_enabled ? "checked" : ""} /></label></div>
        <div class="setting-row"><span>Snap Tokens to Grid</span><label class="switch"><input id="em-snap-on" type="checkbox" ${map.snap_to_grid ? "checked" : ""} /></label></div>
        <div class="form-row" style="margin-top:8px;">
          <div><label class="field-label">Grid Size (px)</label><input id="em-grid-sz" class="input input-sm mono" type="number" min="8" max="512" step="0.5" value="${map.grid_size}" style="width:100%;" /></div>
          <div><label class="field-label">Grid Opacity</label><input id="em-grid-op" class="input input-sm mono" type="number" step="0.05" min="0.05" max="0.95" value="${map.grid_opacity}" style="width:100%;" /></div>
        </div>
        <div style="margin-top:10px; padding-top:8px; border-top:1px solid var(--border);">
          <button id="btn-em-grid-align" class="btn btn-primary btn-xs btn-toggle ${mapCtrl.gridAlignMode ? "active" : ""}" type="button" style="width:100%; margin-bottom:8px;">
            ${mapCtrl.gridAlignMode ? "Drawing 1 Square on Map… (Esc to Cancel)" : "Align to Pre-Drawn Grid (Select 1 Square)"}
          </button>
          <label class="field-label">Grid Scale Factor (0.125× to 8×)</label>
          <div style="display:flex; gap:4px; flex-wrap:wrap; margin-bottom:6px;">
            ${GRID_SCALE_PRESETS.map((f) => `<button type="button" class="btn btn-xs" data-em-grid-scale="${f}">${f}×</button>`).join("")}
          </div>
          <div style="display:flex; gap:6px; align-items:center;">
            <input id="em-grid-scale-range" type="range" min="0.125" max="8" step="0.125" value="1" style="flex:1;" />
            <input id="em-grid-scale-num" class="input input-sm mono" type="number" min="0.125" max="8" step="0.125" value="1" style="width:68px;" />
            <button id="btn-em-grid-scale-apply" class="btn btn-xs" type="button">Apply</button>
          </div>
        </div>
      </div>
    `;
  }

  _bindEditMap(container, map, mapCtrl) {
    if (!map) return;

    container.querySelector("#btn-em-save-name")?.addEventListener("click", () => {
      const name = container.querySelector("#em-name").value.trim();
      if (name) {
        this.ctx.sendAction("update_map", { map_id: map.id, name });
        this.ctx.showToast(`Renamed map to "${name}".`, "success");
      }
    });

    const getScaleObj = () => Boolean(container.querySelector("#em-scale-objects")?.checked ?? true);

    container.querySelectorAll("[data-em-size]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [pw, ph] = String(btn.dataset.emSize || "").split("x").map(Number);
        if (!pw || !ph) return;
        this.ctx.sendAction("update_map", { map_id: map.id, width: pw, height: ph, scale_objects: getScaleObj() });
        this.ctx.showToast(`Resized "${map.name}" to ${pw}×${ph}px.`, "success");
      });
    });

    container.querySelectorAll("[data-em-scale]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const factor = Number(btn.dataset.emScale || 1);
        const nw = Math.max(320, Math.min(12000, Math.round(map.width * factor)));
        const nh = Math.max(240, Math.min(12000, Math.round(map.height * factor)));
        this.ctx.sendAction("update_map", { map_id: map.id, width: nw, height: nh, scale_objects: getScaleObj() });
        this.ctx.showToast(`Resized "${map.name}" to ${nw}×${nh}px.`, "success");
      });
    });

    container.querySelector("#btn-em-apply-size")?.addEventListener("click", () => {
      const nw = Math.max(320, Math.min(12000, Number(container.querySelector("#em-w").value) || map.width));
      const nh = Math.max(240, Math.min(12000, Number(container.querySelector("#em-h").value) || map.height));
      this.ctx.sendAction("update_map", { map_id: map.id, width: nw, height: nh, scale_objects: getScaleObj() });
      this.ctx.showToast(`Resized "${map.name}" to ${nw}×${nh}px.`, "success");
    });

    container.querySelector("#em-fog-toggle")?.addEventListener("change", (e) => {
      this.ctx.sendAction("update_map", { map_id: map.id, fog_enabled: e.target.checked });
    });
    container.querySelector("#btn-em-open-fog-studio")?.addEventListener("click", () => this.ctx.openPanel("fog"));
    container.querySelector("#btn-em-fog-reveal")?.addEventListener("click", () => mapCtrl.setFogTool("reveal"));
    container.querySelector("#btn-em-fog-box")?.addEventListener("click", () => mapCtrl.setFogTool("reveal_box"));
    container.querySelector("#btn-em-fog-cover")?.addEventListener("click", () => this.ctx.sendAction("fog_stroke", { map_id: map.id, op: "cover_all" }));

    container.querySelector("#btn-em-ng-box")?.addEventListener("click", () => {
      mapCtrl.setNoGoTool(mapCtrl.noGoTool === "box" ? "off" : "box");
      this.renderInto(container);
    });
    container.querySelector("#btn-em-ng-brush")?.addEventListener("click", () => {
      mapCtrl.setNoGoTool(mapCtrl.noGoTool === "brush" ? "off" : "brush");
      this.renderInto(container);
    });
    container.querySelector("#btn-em-ng-erase")?.addEventListener("click", () => {
      mapCtrl.setNoGoTool(mapCtrl.noGoTool === "erase" ? "off" : "erase");
      this.renderInto(container);
    });
    container.querySelector("#btn-em-ng-clear")?.addEventListener("click", () => {
      this.ctx.sendAction("no_go_stroke", { map_id: map.id, op: "clear" });
      this.ctx.showToast("Cleared all No-Go Zones on this map.", "info");
    });
    container.querySelector("#em-ng-vis")?.addEventListener("change", (e) => {
      this.ctx.sendAction("update_map", { map_id: map.id, no_go_visible_to_players: e.target.checked });
    });

    container.querySelector("#btn-em-crop-room")?.addEventListener("click", () => {
      mapCtrl.setPortalDrawMode(mapCtrl.portalDrawMode === "crop_room" ? "off" : "crop_room");
      this.renderInto(container);
    });
    container.querySelector("#btn-em-draw-box")?.addEventListener("click", () => {
      mapCtrl.setPortalDrawMode(mapCtrl.portalDrawMode === "room_box" ? "off" : "room_box");
      this.renderInto(container);
    });
    container.querySelector("#btn-em-place-door")?.addEventListener("click", () => {
      mapCtrl.setPortalDrawMode(mapCtrl.portalDrawMode === "door" ? "off" : "door");
      this.renderInto(container);
    });
    container.querySelector("#btn-em-place-hidden")?.addEventListener("click", () => {
      mapCtrl.setPortalDrawMode(mapCtrl.portalDrawMode === "hidden_door" ? "off" : "hidden_door");
      this.renderInto(container);
    });

    container.querySelectorAll("[data-em-enter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const prt = (map.portals || []).find((p) => p.id === btn.dataset.emEnter);
        if (prt) mapCtrl.activatePortal(prt, map);
      });
    });
    container.querySelectorAll("[data-em-edit-prt]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const prt = (map.portals || []).find((p) => p.id === btn.dataset.emEditPrt);
        if (prt) mapCtrl.openEditPortalModal(prt, map);
      });
    });
    container.querySelectorAll("[data-em-del-prt]").forEach((btn) => {
      btn.addEventListener("click", () => this.ctx.sendAction("delete_map_portal", { map_id: map.id, portal_id: btn.dataset.emDelPrt }));
    });

    container.querySelector("#em-grid-on")?.addEventListener("change", (e) => this.ctx.sendAction("update_map", { map_id: map.id, grid_enabled: e.target.checked }));
    container.querySelector("#em-snap-on")?.addEventListener("change", (e) => this.ctx.sendAction("update_map", { map_id: map.id, snap_to_grid: e.target.checked }));
    container.querySelector("#em-grid-sz")?.addEventListener("change", (e) => this.ctx.sendAction("update_map", { map_id: map.id, grid_size: Math.max(8, Math.min(512, Number(e.target.value) || 64)) }));
    container.querySelector("#em-grid-op")?.addEventListener("change", (e) => this.ctx.sendAction("update_map", { map_id: map.id, grid_opacity: Math.max(0.05, Math.min(0.95, Number(e.target.value) || 0.22)) }));
    container.querySelector("#btn-em-grid-align")?.addEventListener("click", () => {
      mapCtrl.setGridAlignMode(!mapCtrl.gridAlignMode);
      this.renderInto(container);
    });
    const applyGridScale = (factor) => {
      const f = Math.max(0.125, Math.min(8, Number(factor) || 1));
      const next = Math.max(8, Math.min(512, Math.round(Number(map.grid_size || 64) * f * 100) / 100));
      this.ctx.sendAction("update_map", { map_id: map.id, grid_size: next });
      this.ctx.showToast(`Grid scaled by ${f}× → ${next}px.`, "info");
    };
    container.querySelectorAll("[data-em-grid-scale]").forEach((btn) => {
      btn.addEventListener("click", () => applyGridScale(btn.dataset.emGridScale));
    });
    const sr = container.querySelector("#em-grid-scale-range");
    const sn = container.querySelector("#em-grid-scale-num");
    sr?.addEventListener("input", () => { if (sn) sn.value = sr.value; });
    sn?.addEventListener("input", () => { if (sr) sr.value = sn.value; });
    container.querySelector("#btn-em-grid-scale-apply")?.addEventListener("click", () => applyGridScale(sn?.value || sr?.value || 1));
  }

  // =========================================================
  // 4. MAKING ROOM (Crop from Big Map / Upload PNG / Blank Room)
  // =========================================================
  _renderMakeRoomTab(viewedMap, worldMaps) {
    const defaultParentId = viewedMap?.map_kind === "room" ? viewedMap.parent_map_id || worldMaps[0]?.id || "" : viewedMap?.id || worldMaps[0]?.id || "";
    const parentOpts = [
      `<option value="">Standalone Room (no parent map)</option>`,
      ...worldMaps.map((w) => `<option value="${esc(w.id)}" ${w.id === defaultParentId ? "selected" : ""}>${esc(w.name)}</option>`),
    ].join("");

    return `
      <!-- Option A: Crop Directly from the Big Map (Fastest!) -->
      <div class="panel-card" style="background:var(--grad-upgrade);">
        <div class="panel-card-header">
          <h3>Option 1: Crop Room from Big Map</h3>
          <span class="badge badge-accent">Fastest</span>
        </div>
        <p style="margin:0 0 10px; font-size:12px; color:var(--text-secondary);">
          Click below, then drag a rectangle over any room on your Big Map. It slices that exact PNG region into a crisp new Room and auto-creates its double-clickable Interaction Box!
        </p>
        <div style="display:flex; gap:7px; align-items:center; flex-wrap:wrap;">
          <select id="mr-crop-source" class="select select-sm" style="flex:1; min-width:140px;">
            ${worldMaps.map((w) => `<option value="${esc(w.id)}" ${w.id === defaultParentId ? "selected" : ""}>Source: ${esc(w.name)}</option>`).join("")}
          </select>
          <button id="btn-mr-start-crop" class="btn btn-primary btn-sm" type="button" data-help="Switch to the Big Map and drag a crop box over the room you want to extract.">Start Drag-to-Crop</button>
        </div>
      </div>

      <!-- Option B: Upload Custom Room PNG -->
      <div class="panel-card">
        <div class="panel-card-header"><h3>Option 2: Upload Room PNG</h3></div>
        <form id="mr-upload-room-form" class="form-stack">
          <input id="mr-up-file" type="file" accept=".png,.jpg,.jpeg,.webp" required />
          <div class="form-row">
            <div><label class="field-label">Room Name</label><input id="mr-up-name" class="input input-sm" style="width:100%;" placeholder="e.g. Crypt Chamber" required /></div>
            <div><label class="field-label">Parent Big Map</label><select id="mr-up-parent" class="select select-sm" style="width:100%;">${parentOpts}</select></div>
          </div>
          <label class="switch"><input id="mr-up-fog" type="checkbox" /><span>Start with Per-Room Fog of War On</span></label>
          <button id="btn-mr-upload" type="submit" class="btn btn-sm" style="width:100%;">Upload &amp; Create Room</button>
        </form>
      </div>

      <!-- Option C: Create Starter Room with Decorations -->
      <div class="panel-card">
        <div class="panel-card-header"><h3>Option 3: Starter Room Floorplan</h3></div>
        <form id="mr-blank-room-form" class="form-stack">
          <div class="form-row">
            <div><label class="field-label">Room Name</label><input id="mr-bl-name" class="input input-sm" style="width:100%;" placeholder="e.g. Inn Bedroom, Secret Study" required /></div>
            <div><label class="field-label">Parent Big Map</label><select id="mr-bl-parent" class="select select-sm" style="width:100%;">${parentOpts}</select></div>
          </div>
          <div class="form-row">
            <div>
              <label class="field-label">Floor Style</label>
              <select id="mr-bl-bg" class="select select-sm" style="width:100%;">
                <option value="/static/assets/default-dungeon-map.png">Stone Dungeon Floor</option>
                <option value="/static/assets/default-tavern-map.png">Warm Tavern Timber</option>
              </select>
            </div>
            <div><label class="field-label">Dimensions (px)</label><select id="mr-bl-size" class="select select-sm" style="width:100%;"><option value="960x640">Small Room (960×640)</option><option value="1280x768" selected>Medium Room (1280×768)</option><option value="1600x960">Large Hall (1600×960)</option></select></div>
          </div>
          <button type="submit" class="btn btn-sm" style="width:100%;">Create Room &amp; Open Decorator</button>
        </form>
      </div>
    `;
  }

  _bindMakeRoom(container, viewedMap, worldMaps, mapCtrl) {
    container.querySelector("#btn-mr-start-crop")?.addEventListener("click", async () => {
      const srcId = container.querySelector("#mr-crop-source")?.value || worldMaps[0]?.id;
      if (srcId && mapCtrl.getActiveMap()?.id !== srcId) {
        if (mapCtrl.dmSyncParty) await this.ctx.sendAction("select_map", { map_id: srcId });
        else {
          mapCtrl.localViewMapId = srcId;
          mapCtrl.fitToScreen();
          mapCtrl.renderNavBreadcrumb();
        }
      }
      mapCtrl.setPortalDrawMode("crop_room");
      this.ctx.showToast("Drag a rectangle over the room on the Big Map to crop & link it!", "info");
    });

    container.querySelector("#mr-upload-room-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fi = container.querySelector("#mr-up-file");
      if (!fi?.files?.[0]) return;
      const fd = new FormData();
      fd.append("file", fi.files[0]);
      fd.append("name", container.querySelector("#mr-up-name").value.trim() || "New Room");
      fd.append("map_kind", "room");
      const pid = container.querySelector("#mr-up-parent").value;
      if (pid) fd.append("parent_map_id", pid);
      fd.append("activate", "true");
      const fogOn = container.querySelector("#mr-up-fog").checked;
      try {
        const res = await fetch("/api/maps/upload", { method: "POST", headers: { "X-DM-Token": this.ctx.getAuth().token }, body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Upload failed");
        if (fogOn && data.map?.id) await this.ctx.sendAction("update_map", { map_id: data.map.id, fog_enabled: true });
        mapCtrl.localViewMapId = null;
        this.mode = "edit-room";
        this.ctx.showToast(`Room "${data.map.name}" created! Decorate it or link doors below.`, "success");
        this.renderInto(container);
      } catch (err) {
        this.ctx.showToast(err.message, "error");
      }
    });

    container.querySelector("#mr-blank-room-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = container.querySelector("#mr-bl-name").value.trim() || "New Room";
      const parent_map_id = container.querySelector("#mr-bl-parent").value || null;
      const image_url = container.querySelector("#mr-bl-bg").value;
      const [w, h] = (container.querySelector("#mr-bl-size").value || "1280x768").split("x").map(Number);
      const res = await this.ctx.sendAction("create_blank_room", {
        name,
        parent_map_id,
        image_url,
        width: w,
        height: h,
        activate: true,
      });
      if (res?.ok) {
        mapCtrl.localViewMapId = null;
        this.mode = "edit-room";
        this.ctx.showToast(`Created room "${name}"! Drag decorations onto the map to furnish it.`, "success");
        this.renderInto(container);
      }
    });
  }

  // =========================================================
  // 5. EDITING ROOM (Decorations, Doors & Hidden Doors, Per-Room Fog)
  // =========================================================
  _renderEditRoomTab(state, map, allMaps, mapCtrl) {
    if (!map) return `<div class="panel-card" style="color:var(--text-muted);">No map or room active.</div>`;
    const parent = mapCtrl.getParentBigMap(map);
    const portals = map.portals || [];
    const decorations = map.decorations || [];
    const groups = ["All", "Furniture", "Dungeon", "Nature"];
    const filteredDecs = this.decGroup === "All" ? DECORATION_CATALOG : DECORATION_CATALOG.filter((d) => d.group === this.decGroup);

    const doorRows = portals.length
      ? portals
          .map((p) => {
            const dest = allMaps.find((m) => m.id === p.target_map_id);
            const isHidden = p.kind === "hidden_door";
            return `
              <div class="item-card" style="margin-bottom:6px; ${isHidden ? "border-style:dashed;" : ""}">
                <div class="item-top">
                  <div style="min-width:0;">
                    <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                      <span class="badge ${isHidden ? "badge-warning" : ""}">${isHidden ? (p.opened ? "Hidden (Open)" : "Hidden Door") : p.kind === "door" ? "Door" : "Room Box"}</span>
                      <span>${esc(p.label)}</span>
                    </div>
                    <div style="font-size:11px; color:var(--text-muted); margin-top:2px;">
                      ${dest ? `Links to: ${esc(dest.name)}` : "Unlinked"} ${p.locked ? "· Locked" : ""}
                    </div>
                  </div>
                  <div class="item-actions">
                    ${isHidden ? `<button class="btn btn-xs" data-er-toggle-hd="${esc(p.id)}" type="button">${p.opened ? "Close" : "Open"}</button>` : ""}
                    ${dest ? `<button class="btn btn-primary btn-xs" data-er-enter="${esc(p.id)}" type="button">Go</button>` : ""}
                    <button class="btn btn-xs" data-er-edit-prt="${esc(p.id)}" type="button">Edit</button>
                    <button class="btn btn-danger-ghost btn-xs" data-er-del-prt="${esc(p.id)}" type="button">✕</button>
                  </div>
                </div>
              </div>`;
          })
          .join("")
      : `<div style="font-size:12px; color:var(--text-muted);">No doors or hidden doors placed yet. Link this room to adjacent rooms or back to the Big Map!</div>`;

    return `
      <!-- Room Header & Independent Per-Room Fog -->
      <div class="panel-card" style="background:var(--grad-upgrade);">
        <div class="panel-card-header">
          <h3>Editing: ${esc(map.name)}</h3>
          ${parent ? `<button id="btn-er-zoom-out" class="btn btn-xs btn-pill" type="button">↑ ${esc(parent.name)}</button>` : `<span class="badge">${map.map_kind === "room" ? "Room" : "Map"}</span>`}
        </div>
        <div style="display:flex; gap:6px; margin-bottom:8px;">
          <input id="er-name" class="input input-sm" style="flex:1;" value="${esc(map.name)}" />
          <button id="btn-er-rename" class="btn btn-xs" type="button">Rename</button>
        </div>
        <div class="setting-row" style="padding:4px 0 0;">
          <div>
            <div>Independent Room Fog of War</div>
            <div class="setting-desc">Separate from the Whole-Map fog — toggle &amp; reveal this room independently.</div>
          </div>
          <label class="switch"><input id="er-fog-toggle" type="checkbox" ${map.fog_enabled ? "checked" : ""} /></label>
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:7px;">
          <button id="btn-er-fog-studio" class="btn btn-xs" type="button">Room Fog Tools</button>
          <button id="btn-er-add-chest" class="btn btn-xs" type="button">+ Place Chest</button>
          <button id="btn-er-resize-small" class="btn btn-xs" type="button" data-help="Shrink room dimensions by 0.85×">− Size</button>
          <button id="btn-er-resize-big" class="btn btn-xs" type="button" data-help="Enlarge room dimensions by 1.2×">+ Size</button>
        </div>
      </div>

      <!-- No-Go Zones (Out-of-Bounds Areas inside this Room) -->
      <div class="panel-card">
        <div class="panel-card-header">
          <h3>Room No-Go Zones (Out of Bounds)</h3>
          <span class="count-pill">${(map.no_go_strokes || []).length}</span>
        </div>
        <div style="font-size:11.5px; color:var(--text-secondary); margin-bottom:8px;">
          Block off walls, pits, or forbidden ledges so players can't place tokens outside the room.
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:8px;">
          <button id="btn-er-ng-box" class="btn btn-xs btn-toggle ${mapCtrl.noGoTool === "box" ? "active" : ""}" type="button">+ No-Go Box</button>
          <button id="btn-er-ng-brush" class="btn btn-xs btn-toggle ${mapCtrl.noGoTool === "brush" ? "active" : ""}" type="button">+ Paint No-Go</button>
          <button id="btn-er-ng-erase" class="btn btn-xs btn-toggle ${mapCtrl.noGoTool === "erase" ? "active" : ""}" type="button">Eraser</button>
          <button id="btn-er-ng-clear" class="btn btn-danger-ghost btn-xs" type="button">Clear</button>
        </div>
        <div class="setting-row" style="padding:4px 0 0;">
          <span>Show Out-of-Bounds Hatching to Players</span>
          <label class="switch"><input id="er-ng-vis" type="checkbox" ${map.no_go_visible_to_players ? "checked" : ""} /></label>
        </div>
      </div>

      <!-- Room Doors & Hidden Doors (Room-to-Room Links!) -->
      <div class="panel-card">
        <div class="panel-card-header">
          <h3>Doors &amp; Hidden Doors</h3>
          <span class="count-pill">${portals.length}</span>
        </div>
        <div style="font-size:11.5px; color:var(--text-secondary); margin-bottom:8px;">
          Link this room to any other room. When a player tries to open a <span>Hidden Door</span>, it pops up an approval request for you to decide if it opens.
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:9px;">
          <button id="btn-er-add-door" class="btn btn-primary btn-xs btn-toggle ${mapCtrl.portalDrawMode === "door" ? "active" : ""}" type="button">+ Place Linked Door</button>
          <button id="btn-er-add-hidden" class="btn btn-xs btn-toggle ${mapCtrl.portalDrawMode === "hidden_door" ? "active" : ""}" type="button">+ Place Hidden Door</button>
          <button id="btn-er-add-box" class="btn btn-xs btn-toggle ${mapCtrl.portalDrawMode === "room_box" ? "active" : ""}" type="button">+ Sub-Room Box</button>
        </div>
        ${doorRows}
      </div>

      <!-- Basic Room Decorations Palette (Drag & Drop or Click to Place!) -->
      <div class="panel-card">
        <div class="panel-card-header">
          <h3>Room Decorations</h3>
          <span class="count-pill">${decorations.length} placed</span>
        </div>
        <div style="font-size:11.5px; color:var(--text-secondary); margin-bottom:8px;">
          Click any prop to place it in the room, or <span>drag &amp; drop</span> directly onto the map. Select a prop &amp; press <span class="mono">R</span> (or Right-Click) to rotate, scale, or hide.
        </div>
        <div style="display:flex; gap:4px; flex-wrap:wrap; margin-bottom:8px;">
          ${groups
            .map(
              (grp) => `<button type="button" class="btn btn-xs btn-toggle ${this.decGroup === grp ? "active" : ""}" data-dec-group="${grp}">${grp}</button>`
            )
            .join("")}
        </div>
        ${
          (state.saved_decorations || []).length
            ? `<div style="margin-bottom:8px; padding-bottom:8px; border-bottom:1px solid var(--border);">
                 <div class="field-label" style="margin-bottom:4px;">Saved Compendium Props (${(state.saved_decorations || []).length})</div>
                 <div style="display:flex; gap:5px; flex-wrap:wrap;">
                   ${(state.saved_decorations || [])
                     .map(
                       (sd) => `<button type="button" class="btn btn-xs" data-place-saved-dec="${esc(sd.id)}" title="Place ${esc(sd.name)} (scale ${sd.scale}×, rot ${sd.rotation}°)">+ ${esc(sd.name)}</button>`
                     )
                     .join("")}
                 </div>
               </div>`
            : ""
        }
        <div class="decor-palette-grid">
          ${filteredDecs
            .map(
              (d) => `
            <button
              type="button"
              class="decor-tile"
              draggable="true"
              data-place-dec="${esc(d.kind)}"
              data-place-dec-name="${esc(d.name)}"
              data-help="Click to drop ${esc(d.name)} in the room center, or drag onto the exact spot on the map."
            >
              <span class="decor-ico">${d.icon}</span>
              <span class="decor-name">${esc(d.name)}</span>
            </button>`
            )
            .join("")}
        </div>
        ${
          decorations.length
            ? `<div style="margin-top:10px; padding-top:8px; border-top:1px solid var(--border); display:flex; justify-content:space-between; align-items:center;">
                 <span style="font-size:11.5px; color:var(--text-muted);">${decorations.length} decoration${decorations.length === 1 ? "" : "s"} in this room</span>
                 <button id="btn-er-clear-decs" class="btn btn-danger-ghost btn-xs" type="button">Clear All Props</button>
               </div>`
            : ""
        }
      </div>
    `;
  }

  _bindEditRoom(container, map, mapCtrl) {
    if (!map) return;

    container.querySelector("#btn-er-zoom-out")?.addEventListener("click", () => mapCtrl.zoomOutToParentMap());
    container.querySelector("#btn-er-rename")?.addEventListener("click", () => {
      const name = container.querySelector("#er-name").value.trim();
      if (name) {
        this.ctx.sendAction("update_map", { map_id: map.id, name });
        this.ctx.showToast(`Renamed room to "${name}".`, "success");
      }
    });
    container.querySelector("#er-fog-toggle")?.addEventListener("change", (e) => {
      this.ctx.sendAction("update_map", { map_id: map.id, fog_enabled: e.target.checked });
    });
    container.querySelector("#btn-er-fog-studio")?.addEventListener("click", () => this.ctx.openPanel("fog"));
    container.querySelector("#btn-er-add-chest")?.addEventListener("click", () => mapCtrl.openAddChestModal());
    container.querySelector("#btn-er-resize-small")?.addEventListener("click", () => {
      this.ctx.sendAction("update_map", { map_id: map.id, width: Math.max(320, Math.round(map.width * 0.85)), height: Math.max(240, Math.round(map.height * 0.85)) });
    });
    container.querySelector("#btn-er-resize-big")?.addEventListener("click", () => {
      this.ctx.sendAction("update_map", { map_id: map.id, width: Math.min(6000, Math.round(map.width * 1.2)), height: Math.min(6000, Math.round(map.height * 1.2)) });
    });

    container.querySelector("#btn-er-add-door")?.addEventListener("click", () => {
      mapCtrl.setPortalDrawMode(mapCtrl.portalDrawMode === "door" ? "off" : "door");
      this.renderInto(container);
    });
    container.querySelector("#btn-er-add-hidden")?.addEventListener("click", () => {
      mapCtrl.setPortalDrawMode(mapCtrl.portalDrawMode === "hidden_door" ? "off" : "hidden_door");
      this.renderInto(container);
    });
    container.querySelector("#btn-er-add-box")?.addEventListener("click", () => {
      mapCtrl.setPortalDrawMode(mapCtrl.portalDrawMode === "room_box" ? "off" : "room_box");
      this.renderInto(container);
    });
    container.querySelector("#btn-er-ng-box")?.addEventListener("click", () => {
      mapCtrl.setNoGoTool(mapCtrl.noGoTool === "box" ? "off" : "box");
      this.renderInto(container);
    });
    container.querySelector("#btn-er-ng-brush")?.addEventListener("click", () => {
      mapCtrl.setNoGoTool(mapCtrl.noGoTool === "brush" ? "off" : "brush");
      this.renderInto(container);
    });
    container.querySelector("#btn-er-ng-erase")?.addEventListener("click", () => {
      mapCtrl.setNoGoTool(mapCtrl.noGoTool === "erase" ? "off" : "erase");
      this.renderInto(container);
    });
    container.querySelector("#btn-er-ng-clear")?.addEventListener("click", () => {
      this.ctx.sendAction("no_go_stroke", { map_id: map.id, op: "clear" });
      this.ctx.showToast("Cleared room No-Go Zones.", "info");
    });
    container.querySelector("#er-ng-vis")?.addEventListener("change", (e) => {
      this.ctx.sendAction("update_map", { map_id: map.id, no_go_visible_to_players: e.target.checked });
    });

    container.querySelectorAll("[data-er-toggle-hd]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const prt = (map.portals || []).find((p) => p.id === btn.dataset.erToggleHd);
        if (!prt) return;
        this.ctx.sendAction("update_map_portal", {
          map_id: map.id,
          portal_id: prt.id,
          opened: !prt.opened,
          discovered: !prt.opened,
        });
      });
    });
    container.querySelectorAll("[data-er-enter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const prt = (map.portals || []).find((p) => p.id === btn.dataset.erEnter);
        if (prt) mapCtrl.activatePortal(prt, map);
      });
    });
    container.querySelectorAll("[data-er-edit-prt]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const prt = (map.portals || []).find((p) => p.id === btn.dataset.erEditPrt);
        if (prt) mapCtrl.openEditPortalModal(prt, map);
      });
    });
    container.querySelectorAll("[data-er-del-prt]").forEach((btn) => {
      btn.addEventListener("click", () => this.ctx.sendAction("delete_map_portal", { map_id: map.id, portal_id: btn.dataset.erDelPrt }));
    });

    container.querySelectorAll("[data-dec-group]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.decGroup = btn.dataset.decGroup;
        this.renderInto(container);
      });
    });

    container.querySelectorAll("[data-place-dec]").forEach((btn) => {
      const kind = btn.dataset.placeDec;
      const name = btn.dataset.placeDecName;
      btn.addEventListener("click", () => {
        const rect = mapCtrl.viewport.getBoundingClientRect();
        const cx = Math.max(40, Math.min(map.width - 40, Math.round((rect.width / 2 - mapCtrl.panX) / mapCtrl.zoom)));
        const cy = Math.max(40, Math.min(map.height - 40, Math.round((rect.height / 2 - mapCtrl.panY) / mapCtrl.zoom)));
        this.ctx.sendAction("add_map_decoration", {
          map_id: map.id,
          kind,
          label: name,
          x: cx,
          y: cy,
          scale: 1.0,
          rotation: 0,
          hidden: kind === "trap",
        });
        this.ctx.showToast(`Placed ${name} — drag to move, press R to rotate!`, "success");
      });
      btn.addEventListener("dragstart", (e) => {
        e.dataTransfer.setData("application/x-dnd-drag", JSON.stringify({ kind: "decoration", dec_kind: kind, name }));
      });
    });

    container.querySelectorAll("[data-place-saved-dec]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sd = (this.ctx.getState()?.saved_decorations || []).find((x) => x.id === btn.dataset.placeSavedDec);
        if (!sd) return;
        const rect = mapCtrl.viewport.getBoundingClientRect();
        const cx = Math.max(40, Math.min(map.width - 40, Math.round((rect.width / 2 - mapCtrl.panX) / mapCtrl.zoom)));
        const cy = Math.max(40, Math.min(map.height - 40, Math.round((rect.height / 2 - mapCtrl.panY) / mapCtrl.zoom)));
        this.ctx.sendAction("add_map_decoration", {
          map_id: map.id,
          kind: sd.kind,
          label: sd.label || sd.name,
          x: cx,
          y: cy,
          scale: Number(sd.scale || 1),
          rotation: Number(sd.rotation || 0),
          hidden: false,
        });
        this.ctx.showToast(`Placed saved prop "${sd.name}"!`, "success");
      });
    });

    container.querySelector("#btn-er-clear-decs")?.addEventListener("click", async () => {
      for (const d of [...(map.decorations || [])]) {
        await this.ctx.sendAction("delete_map_decoration", { map_id: map.id, decoration_id: d.id });
      }
      this.ctx.showToast("Cleared all decorations from this room.", "info");
    });
  }
}
