/** DM Builders & Libraries:
 *  - Map Builder: Upload large PNG maps, Exploration Mode (only show visited rooms), draw & 1-click Open Room Zones
 *  - Room Builder: Pre-build reusable rooms with PNG map, pre-placed monsters & chests, save & 1-click Load to Table
 *  - Enemies Library: Create custom monsters & drag-and-drop them onto the battle map
 *  - Items Library: Create custom items & send to Bag of Holding, Players, or Chests
 */

import { TOKEN_SIZES, esc } from "./utils.js";

export class BuildersController {
  constructor(ctx) {
    this.ctx = ctx;
    this.enemySearch = "";
    this.itemSearch = "";
    this.editingRoomDraft = null; // When creating/editing a room preset in Room Builder
  }

  // =====================================================
  // 1. MAP BUILDER (Large Maps + Pre-Assigned Room Zones)
  // =====================================================
  renderMapBuilder(container) {
    const state = this.ctx.getState();
    if (!state || state.viewer?.role !== "dm") return;

    const maps = state.maps || [];
    const activeMap = maps.find((m) => m.id === state.active_map_id) || maps[0] || null;
    const zones = activeMap?.zones || [];
    const chests = (state.chests || []).filter((c) => c.map_id === activeMap?.id);

    const zonesHtml = zones.length
      ? `<div class="tree-group">` +
        zones
          .map(
            (z) => `
            <div class="item-card" style="margin-bottom:0; ${z.revealed ? "" : "border-style:dashed;"}">
              <div class="item-top">
                <div style="min-width:0;">
                  <strong>${esc(z.name)}</strong>
                  <span class="badge ${z.revealed ? "badge-success" : "badge-warning"}" style="margin-left:5px;">
                    ${z.revealed ? "Open" : "Closed"}
                  </span>
                  ${z.notes ? `<div style="font-size:11.5px; color:var(--text-muted); margin-top:2px;">${esc(z.notes)}</div>` : ""}
                </div>
                <div class="item-actions">
                  <button class="btn ${z.revealed ? "btn-xs" : "btn-primary btn-xs"}" data-toggle-zone="${esc(z.id)}" type="button">
                    ${z.revealed ? "Close" : "Open Room"}
                  </button>
                  <button class="btn btn-ghost btn-xs" data-del-zone="${esc(z.id)}" type="button" title="Delete zone">✕</button>
                </div>
              </div>
            </div>`
          )
          .join("") +
        `</div>`
      : `<div style="color:var(--text-muted); font-size:12px;">No room zones assigned on this map yet. Click "+ Draw Room Zone" and drag a rectangle on the map.</div>`;

    const mapListHtml = maps
      .map((m) => {
        const isAct = m.id === state.active_map_id;
        return `
          <div class="item-card" style="${isAct ? "border-color:var(--text-primary);" : ""}">
            <div style="display:flex; align-items:center; gap:10px;">
              <img src="${esc(m.image_url)}" alt="${esc(m.name)}" style="width:68px; height:40px; object-fit:cover; border-radius:7px; border:1px solid var(--border); flex-shrink:0;" />
              <div style="flex:1; min-width:0;">
                <div style="font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(m.name)}</div>
                <div style="font-size:11px; color:var(--text-muted);">${(m.zones || []).length} rooms · Grid ${m.grid_size}px</div>
              </div>
              <div style="display:flex; gap:4px;">
                ${isAct ? `<span class="badge badge-accent">Active</span>` : `<button class="btn btn-primary btn-xs" data-mb-select="${esc(m.id)}" type="button">Load</button>`}
                ${maps.length > 1 ? `<button class="btn btn-ghost btn-xs" data-mb-del="${esc(m.id)}" type="button">✕</button>` : ""}
              </div>
            </div>
          </div>`;
      })
      .join("");

    container.innerHTML = `
      <!-- Room Exploration & Pre-Assigned Rooms -->
      ${
        activeMap
          ? `
        <div class="panel-card">
          <div class="panel-card-header">
            <h3>Room Exploration (${esc(activeMap.name)})</h3>
            <span class="count-pill">${zones.length}</span>
          </div>
          <div class="setting-row" style="padding-top:0;">
            <div>
              <strong>Only Show Visited / Opened Rooms</strong>
              <div class="setting-desc">Players only see rooms you open; hidden rooms conceal enemies &amp; chests inside them.</div>
            </div>
            <label class="switch">
              <input id="mb-explore-mode" type="checkbox" ${activeMap.exploration_mode ? "checked" : ""} />
            </label>
          </div>
          <div style="display:flex; gap:6px; flex-wrap:wrap; margin:8px 0 10px;">
            <button id="btn-mb-draw-zone" class="btn btn-primary btn-xs" type="button">+ Draw Room Zone on Map</button>
            <button id="btn-mb-open-all" class="btn btn-xs" type="button">Open All Rooms</button>
            <button id="btn-mb-close-all" class="btn btn-xs" type="button">Close All Rooms</button>
            <button id="btn-mb-add-chest" class="btn btn-xs" type="button">+ Place Chest (${chests.length})</button>
          </div>
          ${zonesHtml}
        </div>
      `
          : ""
      }

      <!-- Upload Large Map PNG -->
      <div class="panel-card">
        <div class="panel-card-header"><h3>Upload New Map (PNG / JPG / WebP)</h3></div>
        <form id="mb-upload-form" class="form-stack">
          <div id="mb-dropzone" class="upload-dropzone">
            <div style="font-weight:600; margin-bottom:4px;">Drop PNG Map Here or Browse</div>
            <div style="font-size:11.5px; color:var(--text-muted); margin-bottom:8px;">Instantly available for room allocation &amp; players.</div>
            <input id="mb-up-file" type="file" accept=".png,.jpg,.jpeg,.webp,.gif,.svg" style="max-width:100%;" required />
          </div>
          <div class="form-row">
            <div><label class="field-label">Map Name</label><input id="mb-up-name" class="input input-sm" style="width:100%" placeholder="e.g. Castle Floor 1" /></div>
            <div><label class="field-label">Grid Size (px)</label><input id="mb-up-grid" class="input input-sm mono" type="number" min="20" max="240" value="64" style="width:100%" /></div>
          </div>
          <button type="submit" class="btn btn-primary btn-sm" style="width:100%;">Upload &amp; Switch to Map</button>
        </form>
      </div>

      <!-- Campaign Maps -->
      <div class="panel-card">
        <div class="panel-card-header">
          <h3>All Maps</h3>
          <span class="count-pill">${maps.length}</span>
        </div>
        ${mapListHtml}
      </div>

      <!-- Grid & Fog -->
      ${
        activeMap
          ? `
        <div class="panel-card">
          <div class="panel-card-header"><h3>Grid &amp; Freehand Fog</h3></div>
          <div class="setting-row"><span>Show Grid Overlay</span><label class="switch"><input id="mb-grid-on" type="checkbox" ${activeMap.grid_enabled ? "checked" : ""} /></label></div>
          <div class="setting-row"><span>Snap Tokens to Grid</span><label class="switch"><input id="mb-snap-on" type="checkbox" ${activeMap.snap_to_grid ? "checked" : ""} /></label></div>
          <div class="setting-row"><span>Freehand Fog of War Brush</span><label class="switch"><input id="mb-fog-on" type="checkbox" ${activeMap.fog_enabled ? "checked" : ""} /></label></div>
          <div class="form-row" style="margin-top:8px;">
            <div><label class="field-label">Grid Size</label><input id="mb-grid-sz" class="input input-sm mono" type="number" min="20" max="240" value="${activeMap.grid_size}" style="width:100%" /></div>
            <div><label class="field-label">Grid Opacity</label><input id="mb-grid-op" class="input input-sm mono" type="number" step="0.05" min="0.05" max="0.9" value="${activeMap.grid_opacity}" style="width:100%" /></div>
          </div>
        </div>
      `
          : ""
      }
    `;

    // Bind Map Builder Events
    if (activeMap) {
      container.querySelector("#mb-explore-mode")?.addEventListener("change", (e) => {
        this.ctx.sendAction("update_map", { map_id: activeMap.id, exploration_mode: e.target.checked });
      });
      container.querySelector("#btn-mb-draw-zone")?.addEventListener("click", () => {
        this.ctx.mapCtrl.setZoneDrawMode(true);
        this.ctx.showToast("Drag a rectangle on the map with LMB to assign a new room!", "info");
      });
      container.querySelector("#btn-mb-open-all")?.addEventListener("click", async () => {
        for (const z of zones) {
          if (!z.revealed) await this.ctx.sendAction("update_map_zone", { map_id: activeMap.id, zone_id: z.id, revealed: true });
        }
      });
      container.querySelector("#btn-mb-close-all")?.addEventListener("click", async () => {
        for (const z of zones) {
          if (z.revealed) await this.ctx.sendAction("update_map_zone", { map_id: activeMap.id, zone_id: z.id, revealed: false });
        }
      });
      container.querySelector("#btn-mb-add-chest")?.addEventListener("click", () => this.ctx.mapCtrl.openAddChestModal());

      container.querySelectorAll("[data-toggle-zone]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const z = zones.find((x) => x.id === btn.dataset.toggleZone);
          if (!z) return;
          this.ctx.sendAction("update_map_zone", { map_id: activeMap.id, zone_id: z.id, revealed: !z.revealed });
        });
      });
      container.querySelectorAll("[data-del-zone]").forEach((btn) => {
        btn.addEventListener("click", () => this.ctx.sendAction("delete_map_zone", { map_id: activeMap.id, zone_id: btn.dataset.delZone }));
      });

      container.querySelector("#mb-grid-on")?.addEventListener("change", (e) => this.ctx.sendAction("update_map", { map_id: activeMap.id, grid_enabled: e.target.checked }));
      container.querySelector("#mb-snap-on")?.addEventListener("change", (e) => this.ctx.sendAction("update_map", { map_id: activeMap.id, snap_to_grid: e.target.checked }));
      container.querySelector("#mb-fog-on")?.addEventListener("change", (e) => {
        this.ctx.mapCtrl.setFogTool(e.target.checked ? "reveal" : "off");
        this.ctx.sendAction("update_map", { map_id: activeMap.id, fog_enabled: e.target.checked });
      });
      container.querySelector("#mb-grid-sz")?.addEventListener("change", (e) => this.ctx.sendAction("update_map", { map_id: activeMap.id, grid_size: Math.max(20, Math.min(240, Number(e.target.value) || 64)) }));
      container.querySelector("#mb-grid-op")?.addEventListener("change", (e) => this.ctx.sendAction("update_map", { map_id: activeMap.id, grid_opacity: Math.max(0.05, Math.min(0.9, Number(e.target.value) || 0.22)) }));
    }

    container.querySelectorAll("[data-mb-select]").forEach((b) => b.addEventListener("click", () => this.ctx.sendAction("select_map", { map_id: b.dataset.mbSelect })));
    container.querySelectorAll("[data-mb-del]").forEach((b) => b.addEventListener("click", () => this.ctx.sendAction("delete_map", { map_id: b.dataset.mbDel })));

    const dz = container.querySelector("#mb-dropzone");
    const fi = container.querySelector("#mb-up-file");
    if (dz && fi) {
      dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("dragover"); });
      dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
      dz.addEventListener("drop", (e) => {
        e.preventDefault();
        dz.classList.remove("dragover");
        if (e.dataTransfer?.files?.length) {
          fi.files = e.dataTransfer.files;
          const nm = container.querySelector("#mb-up-name");
          if (nm && !nm.value) nm.value = e.dataTransfer.files[0].name.replace(/\.[^.]+$/, "");
        }
      });
    }

    container.querySelector("#mb-upload-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!fi?.files?.[0]) return;
      const file = fi.files[0];
      const fd = new FormData();
      fd.append("file", file);
      fd.append("name", container.querySelector("#mb-up-name").value.trim() || file.name.replace(/\.[^.]+$/, ""));
      fd.append("grid_size", container.querySelector("#mb-up-grid").value || "64");
      fd.append("activate", "true");
      try {
        const res = await fetch("/api/maps/upload", { method: "POST", headers: { "X-DM-Token": this.ctx.getAuth().token }, body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Upload failed");
        this.ctx.showToast(`Map "${data.map.name}" uploaded!`, "success");
      } catch (err) {
        this.ctx.showToast(err.message, "error");
      }
    });
  }

  // =====================================================
  // 2. ROOM BUILDER (Pre-Place Monsters & Chests, Save & Load Mid-Game)
  // =====================================================
  renderRoomBuilder(container) {
    const state = this.ctx.getState();
    if (!state || state.viewer?.role !== "dm") return;

    if (this.editingRoomDraft) {
      this._renderRoomEditor(container, state);
      return;
    }

    const rooms = state.saved_rooms || [];
    const roomsHtml = rooms.length
      ? `<div class="tree-group">` +
        rooms
          .map(
            (r) => `
          <div class="item-card" style="margin-bottom:0;">
            <div style="display:flex; gap:10px; align-items:center;">
              <img src="${esc(r.image_url)}" alt="${esc(r.name)}" style="width:74px; height:46px; object-fit:cover; border-radius:8px; border:1px solid var(--border); flex-shrink:0;" />
              <div style="flex:1; min-width:0;">
                <strong style="display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(r.name)}</strong>
                <div style="font-size:11.5px; color:var(--text-muted); display:flex; gap:6px; flex-wrap:wrap; margin-top:2px;">
                  <span>${(r.tokens || []).length} monsters/NPCs</span>
                  <span>·</span>
                  <span>${(r.chests || []).length} chests</span>
                </div>
              </div>
            </div>
            ${r.description ? `<div style="font-size:12px; color:var(--text-secondary);">${esc(r.description)}</div>` : ""}
            <div class="item-actions" style="justify-content:flex-end;">
              <button class="btn btn-primary btn-xs" data-room-load="${esc(r.id)}" type="button">Load Room to Table</button>
              <button class="btn btn-xs" data-room-edit="${esc(r.id)}" type="button">Edit</button>
              <button class="btn btn-danger-ghost btn-xs" data-room-del="${esc(r.id)}" type="button">Delete</button>
            </div>
          </div>`
          )
          .join("") +
        `</div>`
      : `<div style="color:var(--text-muted); font-size:12.5px;">No saved rooms yet. Create one ahead of time so you never have to place monsters mid-session!</div>`;

    container.innerHTML = `
      <div class="panel-card">
        <div class="panel-card-header">
          <h3>Room Prep Studio</h3>
          <span class="count-pill">${rooms.length}</span>
        </div>
        <p style="margin:0 0 10px; font-size:12px; color:var(--text-secondary);">
          Build encounters ahead of time with a custom PNG image, pre-placed monsters, and loot-filled chests. Click <strong>Load Room to Table</strong> mid-game to launch it instantly.
        </p>
        <div style="display:flex; gap:7px; flex-wrap:wrap;">
          <button id="btn-rb-new" class="btn btn-primary btn-sm" type="button">+ Build New Room</button>
          <button id="btn-rb-snapshot" class="btn btn-sm" type="button">Save Current Map as Room</button>
        </div>
      </div>

      <div class="panel-card">
        <div class="panel-card-header"><h3>Saved Rooms</h3></div>
        ${roomsHtml}
      </div>
    `;

    container.querySelector("#btn-rb-new")?.addEventListener("click", () => {
      this.editingRoomDraft = {
        id: null,
        name: "New Encounter Room",
        description: "",
        image_url: "/static/assets/default-dungeon-map.png",
        width: 1344,
        height: 756,
        grid_size: 64,
        tokens: [],
        chests: [],
      };
      this.renderRoomBuilder(container);
    });

    container.querySelector("#btn-rb-snapshot")?.addEventListener("click", () => {
      this.ctx.openModal(
        "Save Current Map as Room Preset",
        `<form id="snap-room-form" class="form-stack">
          <div><label class="field-label">Room Preset Name</label><input id="sr-name" class="input" style="width:100%" placeholder="e.g. Tavern Ambush" required autofocus /></div>
          <div><label class="field-label">Description</label><input id="sr-desc" class="input" style="width:100%" placeholder="Enemies and chests from current scene..." /></div>
          <div style="display:flex; justify-content:flex-end; gap:8px;">
            <button type="button" class="btn" id="modal-cancel">Cancel</button>
            <button type="submit" class="btn btn-primary">Save Room</button>
          </div>
        </form>`,
        (root) => {
          root.querySelector("#modal-cancel").addEventListener("click", () => this.ctx.closeModal());
          root.querySelector("#snap-room-form").addEventListener("submit", async (e) => {
            e.preventDefault();
            await this.ctx.sendAction("save_current_map_as_room", {
              name: root.querySelector("#sr-name").value.trim(),
              description: root.querySelector("#sr-desc").value.trim(),
            });
            this.ctx.closeModal();
            this.ctx.showToast("Saved current scene to Room Builder!", "success");
          });
        }
      );
    });

    container.querySelectorAll("[data-room-load]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const res = await this.ctx.sendAction("load_room", { room_id: btn.dataset.roomLoad });
        if (res?.ok) this.ctx.showToast("Room loaded live for all players!", "success");
      });
    });

    container.querySelectorAll("[data-room-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const found = rooms.find((r) => r.id === btn.dataset.roomEdit);
        if (!found) return;
        this.editingRoomDraft = structuredClone(found);
        this.renderRoomBuilder(container);
      });
    });

    container.querySelectorAll("[data-room-del]").forEach((btn) => {
      btn.addEventListener("click", () => this.ctx.sendAction("delete_room", { room_id: btn.dataset.roomDel }));
    });
  }

  _renderRoomEditor(container, state) {
    const draft = this.editingRoomDraft;
    const enemyTpls = state.enemy_templates || [];
    const itemTpls = state.item_templates || [];

    const enemyOpts = enemyTpls.map((e) => `<option value="${esc(e.id)}">${esc(e.name)} (${e.size}, ${e.hp} HP)</option>`).join("");
    const itemOpts = itemTpls.map((it) => `<option value="${esc(it.id)}">${esc(it.name)}</option>`).join("");

    const tokensHtml = (draft.tokens || []).length
      ? draft.tokens
          .map(
            (t, idx) => `
          <div class="item-card" style="padding:7px 9px;">
            <div class="item-top">
              <div>
                <span class="badge ${t.faction === "enemy" ? "badge-enemy" : "badge-ally"}">${esc(t.faction)}</span>
                <strong style="margin-left:4px;">${esc(t.name)}</strong>
                <span class="badge">${esc(t.size)}</span>
                <span class="mono" style="font-size:11.5px; color:var(--text-muted);">${t.hp} HP</span>
              </div>
              <div class="item-actions">
                <label style="font-size:11px; display:flex; align-items:center; gap:4px;"><input type="checkbox" data-draft-tok-hid="${idx}" ${t.hidden ? "checked" : ""} />Hidden</label>
                <button class="btn btn-ghost btn-xs" data-draft-tok-del="${idx}" type="button">✕</button>
              </div>
            </div>
          </div>`
          )
          .join("")
      : `<div style="color:var(--text-muted); font-size:12px;">No pre-placed monsters yet. Add from your Enemy Library below!</div>`;

    const chestsHtml = (draft.chests || []).length
      ? draft.chests
          .map(
            (c, idx) => `
          <div class="item-card" style="padding:7px 9px;">
            <div class="item-top">
              <div>
                <span class="badge badge-chest">Chest</span>
                <strong style="margin-left:4px;">${esc(c.name)}</strong>
                <span class="badge">${(c.items || []).length} items</span>
              </div>
              <div class="item-actions">
                <label style="font-size:11px; display:flex; align-items:center; gap:4px;"><input type="checkbox" data-draft-ch-lock="${idx}" ${c.locked ? "checked" : ""} />Locked</label>
                <button class="btn btn-ghost btn-xs" data-draft-ch-del="${idx}" type="button">✕</button>
              </div>
            </div>
            <div style="font-size:11.5px; color:var(--text-secondary);">
              ${(c.items || []).map((i) => esc(i.name)).join(", ") || "Empty chest"}
            </div>
          </div>`
          )
          .join("")
      : `<div style="color:var(--text-muted); font-size:12px;">No pre-placed chests yet.</div>`;

    container.innerHTML = `
      <div class="panel-card">
        <div class="panel-card-header">
          <h3>${draft.id ? "Edit Saved Room" : "Build New Room"}</h3>
          <button id="btn-rb-back" class="btn btn-ghost btn-xs" type="button">← Back</button>
        </div>

        <div class="form-stack">
          <div><label class="field-label">Room Name</label><input id="dr-name" class="input input-sm" style="width:100%" value="${esc(draft.name)}" /></div>
          <div><label class="field-label">Description</label><input id="dr-desc" class="input input-sm" style="width:100%" value="${esc(draft.description)}" placeholder="Room read-aloud notes or encounter overview..." /></div>

          <div>
            <label class="field-label">Room Map Image (Upload PNG or Pick Preset)</label>
            <div style="display:flex; gap:8px; align-items:center; margin-bottom:6px;">
              <img src="${esc(draft.image_url)}" alt="Preview" style="width:86px; height:50px; object-fit:cover; border-radius:8px; border:1px solid var(--border);" />
              <div style="flex:1; display:flex; flex-direction:column; gap:5px;">
                <select id="dr-preset-img" class="select select-sm" style="width:100%;">
                  <option value="/static/assets/default-dungeon-map.png" ${draft.image_url.includes("dungeon") ? "selected" : ""}>Preset: Chasm Bridge Dungeon</option>
                  <option value="/static/assets/default-tavern-map.png" ${draft.image_url.includes("tavern") ? "selected" : ""}>Preset: Crossroads Tavern</option>
                  ${!draft.image_url.includes("default-") ? `<option value="${esc(draft.image_url)}" selected>Uploaded Custom PNG</option>` : ""}
                </select>
                <label class="btn btn-xs" style="cursor:pointer; width:fit-content;">
                  Upload Custom PNG
                  <input id="dr-up-png" type="file" accept=".png,.jpg,.jpeg,.webp,.gif,.svg" class="hidden" />
                </label>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Pre-Place Monsters -->
      <div class="panel-card">
        <div class="panel-card-header"><h3>Pre-Placed Monsters &amp; Allies</h3><span class="count-pill">${draft.tokens.length}</span></div>
        <div style="display:flex; gap:6px; margin-bottom:8px;">
          <select id="dr-add-enemy-sel" class="select select-sm" style="flex:1;">${enemyOpts}</select>
          <button id="btn-dr-add-enemy" class="btn btn-enemy btn-xs" type="button">+ Add</button>
        </div>
        ${tokensHtml}
      </div>

      <!-- Pre-Place Chests -->
      <div class="panel-card">
        <div class="panel-card-header"><h3>Pre-Placed Chests &amp; Loot</h3><span class="count-pill">${draft.chests.length}</span></div>
        <div style="display:flex; gap:6px; margin-bottom:8px;">
          <select id="dr-add-chest-item" class="select select-sm" style="flex:1;"><option value="">Empty Chest (or pre-fill item...)</option>${itemOpts}</select>
          <button id="btn-dr-add-chest" class="btn btn-xs" type="button">+ Add Chest</button>
        </div>
        ${chestsHtml}
      </div>

      <div style="display:flex; gap:8px;">
        <button id="btn-dr-save" class="btn btn-primary" type="button" style="flex:1;">Save Room Preset</button>
        <button id="btn-dr-save-load" class="btn" type="button">Save &amp; Load Now</button>
      </div>
    `;

    const syncInputs = () => {
      draft.name = container.querySelector("#dr-name").value.trim() || "Untitled Room";
      draft.description = container.querySelector("#dr-desc").value.trim();
    };

    container.querySelector("#btn-rb-back")?.addEventListener("click", () => {
      this.editingRoomDraft = null;
      this.renderRoomBuilder(container);
    });

    container.querySelector("#dr-preset-img")?.addEventListener("change", (e) => {
      syncInputs();
      draft.image_url = e.target.value;
      draft.width = 1344;
      draft.height = 756;
      this.renderRoomBuilder(container);
    });

    container.querySelector("#dr-up-png")?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      syncInputs();
      const fd = new FormData();
      fd.append("file", file);
      try {
        const res = await fetch("/api/rooms/upload-image", { method: "POST", headers: { "X-DM-Token": this.ctx.getAuth().token }, body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Upload failed");
        draft.image_url = data.image_url;
        draft.width = data.width;
        draft.height = data.height;
        this.ctx.showToast("Room PNG uploaded silently (players' screen untouched)!", "success");
        this.renderRoomBuilder(container);
      } catch (err) {
        this.ctx.showToast(err.message, "error");
      }
    });

    container.querySelector("#btn-dr-add-enemy")?.addEventListener("click", () => {
      syncInputs();
      const tpl = enemyTpls.find((e) => e.id === container.querySelector("#dr-add-enemy-sel").value);
      if (!tpl) return;
      const n = draft.tokens.length;
      draft.tokens.push({
        id: "rt_" + Math.random().toString(36).slice(2, 8),
        name: tpl.name,
        faction: "enemy",
        size: tpl.size,
        x: Math.round(draft.width * 0.62 + (n % 3) * 90),
        y: Math.round(draft.height * 0.32 + Math.floor(n / 3) * 95),
        hp: tpl.hp,
        max_hp: tpl.hp,
        hidden: false,
        color: "#dc2626",
        notes: tpl.notes || "",
      });
      this.renderRoomBuilder(container);
    });

    container.querySelectorAll("[data-draft-tok-hid]").forEach((cb) => {
      cb.addEventListener("change", () => { draft.tokens[Number(cb.dataset.draftTokHid)].hidden = cb.checked; });
    });
    container.querySelectorAll("[data-draft-tok-del]").forEach((btn) => {
      btn.addEventListener("click", () => { syncInputs(); draft.tokens.splice(Number(btn.dataset.draftTokDel), 1); this.renderRoomBuilder(container); });
    });

    container.querySelector("#btn-dr-add-chest")?.addEventListener("click", () => {
      syncInputs();
      const tid = container.querySelector("#dr-add-chest-item").value;
      const tpl = itemTpls.find((i) => i.id === tid);
      const n = draft.chests.length;
      draft.chests.push({
        id: "rc_" + Math.random().toString(36).slice(2, 8),
        name: `Room Chest ${n + 1}`,
        kind: "chest",
        x: Math.round(draft.width * 0.25 + n * 110),
        y: Math.round(draft.height * 0.22),
        locked: false,
        opened: false,
        hidden: false,
        notes: "",
        items: tpl ? [{ id: "itm_" + Math.random().toString(36).slice(2, 8), name: tpl.name, qty: 1, weight: tpl.weight, category: tpl.category, rarity: tpl.rarity, description: tpl.description, unidentified: !!tpl.unidentified }] : [],
      });
      this.renderRoomBuilder(container);
    });

    container.querySelectorAll("[data-draft-ch-lock]").forEach((cb) => {
      cb.addEventListener("change", () => { draft.chests[Number(cb.dataset.draftChLock)].locked = cb.checked; });
    });
    container.querySelectorAll("[data-draft-ch-del]").forEach((btn) => {
      btn.addEventListener("click", () => { syncInputs(); draft.chests.splice(Number(btn.dataset.draftChDel), 1); this.renderRoomBuilder(container); });
    });

    const saveDraft = async (loadAfter = false) => {
      syncInputs();
      const res = await this.ctx.sendAction("save_room", draft);
      if (res?.ok) {
        this.editingRoomDraft = null;
        if (loadAfter && res.room?.id) {
          await this.ctx.sendAction("load_room", { room_id: res.room.id });
          this.ctx.showToast(`Saved & loaded "${res.room.name}"!`, "success");
        } else {
          this.ctx.showToast(`Room "${res.room.name}" saved!`, "success");
        }
        this.renderRoomBuilder(container);
      }
    };

    container.querySelector("#btn-dr-save")?.addEventListener("click", () => saveDraft(false));
    container.querySelector("#btn-dr-save-load")?.addEventListener("click", () => saveDraft(true));
  }

  // =====================================================
  // 3. ENEMIES MAKER & DRAG-AND-DROP BESTIARY
  // =====================================================
  renderEnemiesPanel(container) {
    const state = this.ctx.getState();
    if (!state || state.viewer?.role !== "dm") return;
    const all = state.enemy_templates || [];

    const renderListHtml = () => {
      const q = this.enemySearch.trim().toLowerCase();
      const filtered = q ? all.filter((e) => e.name.toLowerCase().includes(q) || (e.notes || "").toLowerCase().includes(q)) : all;
      return filtered.length
        ? filtered
            .map(
              (e) => `
          <div class="item-card" draggable="true" data-drag-enemy="${esc(e.id)}" data-drag-name="${esc(e.name)}">
            <div class="item-top">
              <div>
                <span class="badge badge-enemy">${esc(e.size)}</span>
                <strong style="margin-left:4px;">${esc(e.name)}</strong>
                <span class="mono" style="font-size:11.5px; color:var(--text-muted); margin-left:6px;">${e.hp} HP · AC ${e.ac}</span>
              </div>
              <div class="item-actions">
                <button class="btn btn-enemy btn-xs" data-spawn-enemy="${esc(e.id)}" type="button">+ Spawn</button>
                <button class="btn btn-xs" data-edit-enemy="${esc(e.id)}" type="button">Edit</button>
                <button class="btn btn-ghost btn-xs" data-del-enemy="${esc(e.id)}" type="button">✕</button>
              </div>
            </div>
            ${e.notes ? `<div style="font-size:11.5px; color:var(--text-secondary);">${esc(e.notes)}</div>` : ""}
          </div>`
            )
            .join("")
        : `<div style="color:var(--text-muted); font-size:12px;">No matching enemies. Create a custom enemy above!</div>`;
    };

    container.innerHTML = `
      <div class="panel-card">
        <div class="panel-card-header">
          <h3>Enemy Maker &amp; Bestiary</h3>
          <button id="btn-new-enemy-tpl" class="btn btn-enemy btn-xs" type="button">+ Create Enemy</button>
        </div>
        <p style="margin:0 0 8px; font-size:12px; color:var(--text-secondary);">
          <strong>Drag &amp; drop</strong> any enemy card directly onto the Battle Map to place it, or click <strong>+ Spawn</strong>.
        </p>
        <input id="enemy-search-input" class="input input-sm" style="width:100%;" placeholder="Search enemies..." value="${esc(this.enemySearch)}" />
      </div>

      <div id="enemy-list-host" class="panel-card">
        ${renderListHtml()}
      </div>
    `;

    const bindListEvents = () => {
      const host = container.querySelector("#enemy-list-host");
      if (!host) return;
      host.querySelectorAll("[data-drag-enemy]").forEach((card) => {
        card.addEventListener("dragstart", (e) => {
          card.classList.add("dragging");
          e.dataTransfer.setData("application/x-dnd-drag", JSON.stringify({ kind: "enemy_template", template_id: card.dataset.dragEnemy, name: card.dataset.dragName }));
        });
        card.addEventListener("dragend", () => card.classList.remove("dragging"));
      });

      host.querySelectorAll("[data-spawn-enemy]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const map = this.ctx.mapCtrl.getActiveMap();
          this.ctx.sendAction("spawn_enemy_template", {
            template_id: btn.dataset.spawnEnemy,
            map_id: map?.id,
            x: map ? Math.round(map.width * 0.65) : 600,
            y: map ? Math.round(map.height * 0.45) : 400,
          });
        });
      });

      host.querySelectorAll("[data-edit-enemy]").forEach((btn) => {
        btn.addEventListener("click", () => this.openEnemyTemplateModal(all.find((x) => x.id === btn.dataset.editEnemy)));
      });
      host.querySelectorAll("[data-del-enemy]").forEach((btn) => {
        btn.addEventListener("click", () => this.ctx.sendAction("delete_enemy_template", { template_id: btn.dataset.delEnemy }));
      });
    };

    bindListEvents();

    container.querySelector("#enemy-search-input")?.addEventListener("input", (e) => {
      this.enemySearch = e.target.value;
      const host = container.querySelector("#enemy-list-host");
      if (host) {
        host.innerHTML = renderListHtml();
        bindListEvents();
      }
    });

    container.querySelector("#btn-new-enemy-tpl")?.addEventListener("click", () => this.openEnemyTemplateModal(null));
  }

  openEnemyTemplateModal(existing = null) {
    const sizeOpts = TOKEN_SIZES.map((s) => `<option value="${s.key}" ${(existing?.size || "medium") === s.key ? "selected" : ""}>${s.label}</option>`).join("");
    this.ctx.openModal(
      existing ? `Edit Enemy: ${existing.name}` : "Create Custom Enemy",
      `<form id="enemy-tpl-form" class="form-stack">
        <div><label class="field-label">Enemy Name</label><input id="et-n" class="input" style="width:100%" value="${esc(existing?.name || "")}" placeholder="e.g. Shadow Drake" required autofocus /></div>
        <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:8px;">
          <div><label class="field-label">Size</label><select id="et-sz" class="select" style="width:100%">${sizeOpts}</select></div>
          <div><label class="field-label">HP</label><input id="et-hp" class="input mono" type="number" min="1" value="${existing?.hp || 30}" style="width:100%" /></div>
          <div><label class="field-label">AC</label><input id="et-ac" class="input mono" type="number" min="1" value="${existing?.ac || 14}" style="width:100%" /></div>
        </div>
        <div><label class="field-label">Speed</label><input id="et-spd" class="input" style="width:100%" value="${esc(existing?.speed || "30 ft")}" /></div>
        <div><label class="field-label">Attacks &amp; Special Abilities</label><textarea id="et-nts" class="textarea" rows="3" placeholder="Multiattack, breath weapon, immunities...">${esc(existing?.notes || "")}</textarea></div>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn" id="modal-cancel">Cancel</button>
          <button type="submit" class="btn btn-enemy">Save Enemy</button>
        </div>
      </form>`,
      (root) => {
        root.querySelector("#modal-cancel").addEventListener("click", () => this.ctx.closeModal());
        root.querySelector("#enemy-tpl-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          await this.ctx.sendAction("save_enemy_template", {
            id: existing?.id || null,
            name: root.querySelector("#et-n").value.trim(),
            size: root.querySelector("#et-sz").value,
            hp: Number(root.querySelector("#et-hp").value) || 20,
            ac: Number(root.querySelector("#et-ac").value) || 12,
            speed: root.querySelector("#et-spd").value.trim() || "30 ft",
            notes: root.querySelector("#et-nts").value.trim(),
          });
          this.ctx.closeModal();
        });
      }
    );
  }

  // =====================================================
  // 4. ITEMS MAKER, LIBRARY & 5e COMPENDIUM
  // =====================================================
  _getCompendiumItems() {
    const comp = this.ctx.getCompendium?.() || {};
    const eq = (comp.equipment || []).map((e) => ({
      key: `eq:${e.name}`,
      name: e.name,
      category: e.category || "Gear",
      subtype: e.subtype || e.category || "Gear",
      rarity: "Common",
      weight: Number(e.weight || 0),
      cost: e.cost || "",
      description: e.stats || "",
      isMagic: false,
    }));
    const mag = (comp.magic_items || []).map((m) => ({
      key: `mag:${m.name}`,
      name: m.name,
      category: m.category || "Magic Item",
      subtype: m.rarity || "Uncommon",
      rarity: m.rarity || "Uncommon",
      weight: Number(m.weight || 0),
      cost: m.attunement ? "Attunement" : "",
      description: m.description || "",
      isMagic: true,
    }));
    return [...eq, ...mag];
  }

  renderItemsPanel(container) {
    const state = this.ctx.getState();
    if (!state || state.viewer?.role !== "dm") return;
    const all = state.item_templates || [];
    const players = state.players || [];
    const compItems = this._getCompendiumItems();
    if (!this.itemSourceTab) this.itemSourceTab = "compendium"; // "compendium" | "custom"
    if (!this.itemCompCat) this.itemCompCat = "All";

    const playerOpts = players.map((p) => `<option value="${esc(p.id)}">${esc(p.sheet?.character_name || p.name)}</option>`).join("");
    const compCats = ["All", "Weapon", "Armor", "Consumable", "Gear", "Magic"];

    const renderListHtml = () => {
      const q = this.itemSearch.trim().toLowerCase();

      if (this.itemSourceTab === "custom") {
        const filtered = q
          ? all.filter((it) => it.name.toLowerCase().includes(q) || (it.description || "").toLowerCase().includes(q) || (it.category || "").toLowerCase().includes(q))
          : all;
        return filtered.length
          ? filtered
              .map(
                (it) => `
            <div class="item-card">
              <div class="item-top">
                <div>
                  <strong>${esc(it.name)}</strong>
                  <span class="badge">${esc(it.category)}</span>
                  <span class="badge mono">${it.weight} lb</span>
                  ${it.unidentified ? `<span class="badge badge-warning">Unidentified</span>` : ""}
                </div>
                <div class="item-actions">
                  <button class="btn btn-primary btn-xs" data-send-bag="${esc(it.id)}" type="button" data-help="Add this custom item to the party Bag of Holding.">→ Bag</button>
                  ${
                    players.length
                      ? `<select class="select select-sm" data-send-player="${esc(it.id)}" style="padding:2px 6px; font-size:11.5px;"><option value="">Give...</option>${playerOpts}</select>`
                      : ""
                  }
                  <button class="btn btn-xs" data-edit-item="${esc(it.id)}" type="button">Edit</button>
                  <button class="btn btn-ghost btn-xs" data-del-item="${esc(it.id)}" type="button">✕</button>
                </div>
              </div>
              ${it.description ? `<div style="font-size:11.5px; color:var(--text-secondary);">${esc(it.description)}</div>` : ""}
            </div>`
              )
              .join("")
          : `<div style="color:var(--text-muted); font-size:12px; padding:10px 0;">No matching custom items. Click "+ Create Item" or save items from the 5e Compendium!</div>`;
      }

      // 5e Items Compendium tab
      const filtered = compItems.filter((it) => {
        if (this.itemCompCat !== "All") {
          if (this.itemCompCat === "Magic") {
            if (!it.isMagic) return false;
          } else if (it.isMagic && this.itemCompCat !== it.category) {
            return false;
          } else if (!it.isMagic && it.category !== this.itemCompCat) {
            return false;
          }
        }
        if (!q) return true;
        return (
          it.name.toLowerCase().includes(q) ||
          it.category.toLowerCase().includes(q) ||
          it.subtype.toLowerCase().includes(q) ||
          it.description.toLowerCase().includes(q)
        );
      });

      return filtered.length
        ? filtered
            .map(
              (it) => `
          <div class="item-card">
            <div class="item-top">
              <div>
                <strong>${esc(it.name)}</strong>
                <span class="badge">${esc(it.subtype)}</span>
                <span class="badge mono">${it.weight} lb</span>
                ${it.cost ? `<span class="badge">${esc(it.cost)}</span>` : ""}
              </div>
              <div class="item-actions">
                <button class="btn btn-primary btn-xs" data-comp-bag="${esc(it.key)}" type="button" data-help="Add this compendium item straight into the party Bag of Holding.">→ Bag</button>
                ${
                  players.length
                    ? `<select class="select select-sm" data-comp-player="${esc(it.key)}" style="padding:2px 6px; font-size:11.5px;"><option value="">Give...</option>${playerOpts}</select>`
                    : ""
                }
                <button class="btn btn-xs" data-comp-save="${esc(it.key)}" type="button" data-help="Save a customizable copy into your Custom Item Library.">+ Lib</button>
              </div>
            </div>
            ${it.description ? `<div style="font-size:11.5px; color:var(--text-secondary); margin-top:3px;">${esc(it.description)}</div>` : ""}
          </div>`
            )
            .join("")
        : `<div style="color:var(--text-muted); font-size:12px; padding:10px 0;">No compendium items matched "${esc(this.itemSearch)}".</div>`;
    };

    container.innerHTML = `
      <div class="panel-card">
        <div class="panel-card-header">
          <h3>Item Compendium &amp; Maker</h3>
          <button id="btn-new-item-tpl" class="btn btn-primary btn-xs" type="button">+ Create Item</button>
        </div>
        <p style="margin:0 0 8px; font-size:12px; color:var(--text-secondary);">
          Assign built-in 5e weapons, armor, potions, gear &amp; magic items in one click, or craft custom loot.
        </p>
        <div style="display:flex; gap:6px; margin-bottom:8px;">
          <button type="button" class="btn btn-xs btn-toggle ${this.itemSourceTab === "compendium" ? "active" : ""}" data-item-tab="compendium">5e Compendium (${compItems.length})</button>
          <button type="button" class="btn btn-xs btn-toggle ${this.itemSourceTab === "custom" ? "active" : ""}" data-item-tab="custom">Custom Library (${all.length})</button>
        </div>
        <input id="item-search-input" class="input input-sm" style="width:100%;" placeholder="Search items (e.g. Longsword, Plate, Potion, Rope, Cloak)..." value="${esc(this.itemSearch)}" />
        ${
          this.itemSourceTab === "compendium"
            ? `<div style="display:flex; gap:4px; flex-wrap:wrap; margin-top:8px;">
                ${compCats
                  .map(
                    (c) =>
                      `<button type="button" class="btn btn-xs btn-pill btn-toggle ${this.itemCompCat === c ? "active" : ""}" data-item-cat="${c}">${c}</button>`
                  )
                  .join("")}
               </div>`
            : ""
        }
      </div>

      <div id="item-list-host" class="panel-card">
        ${renderListHtml()}
      </div>
    `;

    const bindListEvents = () => {
      const host = container.querySelector("#item-list-host");
      if (!host) return;
      // Custom item buttons
      host.querySelectorAll("[data-send-bag]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          await this.ctx.sendAction("spawn_item_template", { template_id: btn.dataset.sendBag, target_type: "shared", target_id: "bag_of_holding" });
          this.ctx.showToast("Item added to Bag of Holding!", "success");
        });
      });
      host.querySelectorAll("[data-send-player]").forEach((sel) => {
        sel.addEventListener("change", async () => {
          if (!sel.value) return;
          await this.ctx.sendAction("spawn_item_template", { template_id: sel.dataset.sendPlayer, target_type: "player", target_id: sel.value });
          sel.value = "";
          this.ctx.showToast("Item given to player!", "success");
        });
      });
      host.querySelectorAll("[data-edit-item]").forEach((btn) => {
        btn.addEventListener("click", () => this.openItemTemplateModal(all.find((x) => x.id === btn.dataset.editItem)));
      });
      host.querySelectorAll("[data-del-item]").forEach((btn) => {
        btn.addEventListener("click", () => this.ctx.sendAction("delete_item_template", { template_id: btn.dataset.delItem }));
      });

      // Compendium item buttons
      host.querySelectorAll("[data-comp-bag]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const it = compItems.find((x) => x.key === btn.dataset.compBag);
          if (!it) return;
          const res = await this.ctx.sendAction("add_item", {
            target_type: "shared",
            target_id: "bag_of_holding",
            item: {
              name: it.name,
              qty: 1,
              weight: it.weight,
              category: it.isMagic ? "Magic Item" : it.category,
              rarity: it.rarity,
              description: it.description,
            },
          });
          if (res?.ok) this.ctx.showToast(`Added ${it.name} to Bag of Holding!`, "success");
        });
      });
      host.querySelectorAll("[data-comp-player]").forEach((sel) => {
        sel.addEventListener("change", async () => {
          if (!sel.value) return;
          const it = compItems.find((x) => x.key === sel.dataset.compPlayer);
          const pid = sel.value;
          sel.value = "";
          if (!it) return;
          const res = await this.ctx.sendAction("add_item", {
            target_type: "player",
            target_id: pid,
            item: {
              name: it.name,
              qty: 1,
              weight: it.weight,
              category: it.isMagic ? "Magic Item" : it.category,
              rarity: it.rarity,
              description: it.description,
            },
          });
          const p = players.find((x) => x.id === pid);
          if (res?.ok) this.ctx.showToast(`Gave ${it.name} to ${p?.sheet?.character_name || p?.name || "player"}!`, "success");
        });
      });
      host.querySelectorAll("[data-comp-save]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const it = compItems.find((x) => x.key === btn.dataset.compSave);
          if (!it) return;
          const res = await this.ctx.sendAction("save_item_template", {
            name: it.name,
            weight: it.weight,
            category: it.isMagic ? "Magic Item" : it.category,
            rarity: it.rarity,
            description: it.description,
            unidentified: false,
          });
          if (res?.ok) this.ctx.showToast(`Saved ${it.name} to Custom Library!`, "success");
        });
      });
    };

    bindListEvents();

    container.querySelector("#item-search-input")?.addEventListener("input", (e) => {
      this.itemSearch = e.target.value;
      const host = container.querySelector("#item-list-host");
      if (host) {
        host.innerHTML = renderListHtml();
        bindListEvents();
      }
    });

    container.querySelectorAll("[data-item-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.itemSourceTab = btn.dataset.itemTab;
        this.renderItemsPanel(container);
      });
    });

    container.querySelectorAll("[data-item-cat]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.itemCompCat = btn.dataset.itemCat;
        container.querySelectorAll("[data-item-cat]").forEach((b) => b.classList.toggle("active", b.dataset.itemCat === this.itemCompCat));
        const host = container.querySelector("#item-list-host");
        if (host) {
          host.innerHTML = renderListHtml();
          bindListEvents();
        }
      });
    });

    container.querySelector("#btn-new-item-tpl")?.addEventListener("click", () => this.openItemTemplateModal(null));
  }

  openItemTemplateModal(existing = null) {
    this.ctx.openModal(
      existing ? `Edit Item: ${existing.name}` : "Create Custom Item",
      `<form id="item-tpl-form" class="form-stack">
        <div><label class="field-label">Item Name</label><input id="it-n" class="input" style="width:100%" value="${esc(existing?.name || "")}" placeholder="e.g. Frostbrand Greatsword" required autofocus /></div>
        <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:8px;">
          <div><label class="field-label">Weight (lb)</label><input id="it-w" class="input mono" type="number" step="0.5" min="0" value="${existing?.weight ?? 1}" style="width:100%" /></div>
          <div><label class="field-label">Category</label><select id="it-c" class="select" style="width:100%">${["Gear", "Weapon", "Armor", "Consumable", "Magic Item", "Treasure", "Quest"].map((c) => `<option ${existing?.category === c ? "selected" : ""}>${c}</option>`).join("")}</select></div>
          <div><label class="field-label">Rarity</label><select id="it-r" class="select" style="width:100%">${["Common", "Uncommon", "Rare", "Very Rare", "Legendary"].map((r) => `<option ${existing?.rarity === r ? "selected" : ""}>${r}</option>`).join("")}</select></div>
        </div>
        <div><label class="field-label">Description &amp; Effects</label><textarea id="it-d" class="textarea" rows="3">${esc(existing?.description || "")}</textarea></div>
        <label class="switch"><input id="it-u" type="checkbox" ${existing?.unidentified ? "checked" : ""} /><span>Unidentified by default</span></label>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn" id="modal-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Save Item</button>
        </div>
      </form>`,
      (root) => {
        root.querySelector("#modal-cancel").addEventListener("click", () => this.ctx.closeModal());
        root.querySelector("#item-tpl-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          await this.ctx.sendAction("save_item_template", {
            id: existing?.id || null,
            name: root.querySelector("#it-n").value.trim(),
            weight: Number(root.querySelector("#it-w").value) || 0,
            category: root.querySelector("#it-c").value,
            rarity: root.querySelector("#it-r").value,
            description: root.querySelector("#it-d").value.trim(),
            unidentified: root.querySelector("#it-u").checked,
          });
          this.ctx.closeModal();
        });
      }
    );
  }
}
