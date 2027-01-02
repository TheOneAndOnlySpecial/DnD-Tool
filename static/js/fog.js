/** DM Fog of War, Room Markers & Map Annotations Studio Panel:
 *  - Clicking the Fog of War tab opens this panel WITHOUT toggling fog directly;
 *    the Fog of War Master Toggle inside this panel controls enabling/disabling fog.
 *  - Full fog editing tools: Reveal/Hide Brush, Draggable Box, Polygon Shape, Circle Stamp,
 *    Brush Size, Edge Feather, Procedural Noise Texture intensity, DM Opacity, Undo & Redo.
 *  - Also includes quick Room-Linked Markers and Map Annotations management with
 *    explicit Above Fog / Obstructed by Fog toggles.
 */

import { esc } from "./utils.js";

const FOG_TOOLS = [
  { id: "off", label: "Move Tokens", group: "nav", help: "Exit fog drawing and return to dragging tokens & markers." },
  { id: "reveal", label: "Reveal Brush", group: "reveal", help: "Freehand feathered brush to reveal fog on mouse release." },
  { id: "hide", label: "Hide Brush", group: "hide", help: "Freehand feathered brush to re-cover areas in fog." },
  { id: "reveal_box", label: "Reveal Box", group: "reveal", help: "Click and drag a rectangle to reveal a room or corridor cleanly." },
  { id: "hide_box", label: "Hide Box", group: "hide", help: "Click and drag a rectangle to re-cover a room in fog." },
  { id: "reveal_poly", label: "Reveal Polygon", group: "reveal", help: "Click points around any angled room, then double-click (or click Finish) to reveal." },
  { id: "hide_poly", label: "Hide Polygon", group: "hide", help: "Click points around any angled area, then double-click to cover in fog." },
  { id: "reveal_circle", label: "Reveal Circle", group: "reveal", help: "Click center and drag outward to reveal an exact circular radius (e.g. torchlight)." },
  { id: "hide_circle", label: "Hide Circle", group: "hide", help: "Click center and drag outward to cover an exact circular radius in fog." },
];

const ANN_TOOLS = [
  { id: "off", label: "Pointer", help: "Normal map interaction." },
  { id: "text", label: "+ Text Note", help: "Click anywhere on the map to place a text annotation." },
  { id: "freehand", label: "Draw Pen", help: "Click and drag freehand ink annotations on the map." },
  { id: "arrow", label: "Arrow", help: "Click and drag to draw a directional arrow callout on the map." },
  { id: "box", label: "Highlight Box", help: "Click and drag a dashed outline box annotation on the map." },
];

export class FogStudioController {
  constructor(ctx) {
    this.ctx = ctx;
    this.subtab = "fog"; // "fog" | "overlays"
  }

  renderInto(container) {
    const state = this.ctx.getState();
    const mapCtrl = this.ctx.mapCtrl;
    if (!state || state.viewer?.role !== "dm" || !mapCtrl) {
      container.innerHTML = `<div class="panel-card" style="color:var(--text-secondary);">Fog of War &amp; Overlay tools are available in Dungeon Master View.</div>`;
      return;
    }

    const map = mapCtrl.getActiveMap();
    if (!map) {
      container.innerHTML = `<div class="panel-card" style="color:var(--text-muted);">No active battle map loaded.</div>`;
      return;
    }

    const markers = map.markers || [];
    const annotations = map.annotations || [];
    const strokesCount = (map.fog_strokes || []).length;
    const redoCount = (map.fog_redo || []).length;
    const texPct = Math.round(((map.fog_texture_opacity ?? 0.65) * 100));
    const dmOpPct = Math.round((mapCtrl.dmFogOpacity ?? 0.56) * 100);

    container.innerHTML = `
      <div class="subtabs">
        <button type="button" class="subtab ${this.subtab === "fog" ? "active" : ""}" data-fog-tab="fog" data-help="Toggle Fog of War, choose brush/box/polygon/circle tools, and adjust feather and noise texture.">
          Fog of War ${map.fog_enabled ? "(On)" : "(Off)"}
        </button>
        <button type="button" class="subtab ${this.subtab === "overlays" ? "active" : ""}" data-fog-tab="overlays" data-help="Place and manage Room-Linked Markers and Map Annotations with Above/Under Fog visibility toggles.">
          Markers &amp; Notes (${markers.length + annotations.length})
        </button>
      </div>

      ${this.subtab === "fog" ? this._renderFogTab(map, mapCtrl, strokesCount, redoCount, texPct, dmOpPct) : this._renderOverlaysTab(map, mapCtrl, markers, annotations)}
    `;

    container.querySelectorAll("[data-fog-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.subtab = btn.dataset.fogTab;
        this.renderInto(container);
      });
    });

    if (this.subtab === "fog") {
      this._bindFogEvents(container, map, mapCtrl);
    } else {
      this._bindOverlayEvents(container, map, mapCtrl, markers, annotations);
    }
  }

  _renderFogTab(map, mapCtrl, strokesCount, redoCount, texPct, dmOpPct) {
    const activeTool = mapCtrl.fogTool || "off";
    const polyPts = (mapCtrl.fogPolyPoints || []).length;

    return `
      <!-- Master Fog Toggle Card -->
      <div class="panel-card" style="background:var(--grad-upgrade);">
        <div class="setting-row" style="padding:0;">
          <div>
            <div style="font-size:14px;">Enable Fog of War</div>
            <div class="setting-desc">Controls Fog of War on <span>${esc(map.name)}</span>. Players see opaque textured dark grey fog.</div>
          </div>
          <label class="switch" data-help="Turn Fog of War on or off for the currently active battle map.">
            <input id="fog-panel-master-toggle" type="checkbox" ${map.fog_enabled ? "checked" : ""} />
          </label>
        </div>

        <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:10px; padding-top:9px; border-top:1px solid var(--border);">
          <button id="btn-fp-reveal-all" class="btn btn-xs" type="button" data-help="Clear all fog so the entire battle map is visible to players." ${!map.fog_enabled ? "disabled" : ""}>Reveal All</button>
          <button id="btn-fp-cover-all" class="btn btn-xs" type="button" data-help="Cover the entire battle map in textured dark grey fog for players." ${!map.fog_enabled ? "disabled" : ""}>Cover All</button>
          <button id="btn-fp-undo" class="btn btn-xs" type="button" data-help="Undo the most recent fog edit (${strokesCount} saved)." ${!map.fog_enabled || strokesCount === 0 ? "disabled" : ""}>Undo (${strokesCount})</button>
          <button id="btn-fp-redo" class="btn btn-xs" type="button" data-help="Restore the last undone fog edit." ${!map.fog_enabled || redoCount === 0 ? "disabled" : ""}>Redo (${redoCount})</button>
        </div>
      </div>

      <!-- Full Editing Tools Grid -->
      <div class="panel-card">
        <div class="panel-card-header">
          <h3>Fog Editing Tools</h3>
          <span class="badge">${map.fog_enabled ? "Active" : "Enable Fog Above"}</span>
        </div>

        ${
          polyPts > 0
            ? `<div style="display:flex; align-items:center; justify-content:space-between; gap:6px; padding:7px 9px; margin-bottom:8px; border-radius:8px; background:var(--bg-input); border:1px solid var(--border-strong); font-size:12px;">
                 <span>Polygon: ${polyPts} point${polyPts === 1 ? "" : "s"} placed</span>
                 <div style="display:flex; gap:4px;">
                   <button id="btn-fp-poly-finish" class="btn btn-primary btn-xs" type="button" ${polyPts < 3 ? "disabled" : ""}>Finish Shape</button>
                   <button id="btn-fp-poly-cancel" class="btn btn-ghost btn-xs" type="button">Cancel</button>
                 </div>
               </div>`
            : ""
        }

        <div class="fog-tool-grid">
          ${FOG_TOOLS.map(
            (t) => `
              <button
                type="button"
                class="btn btn-xs btn-toggle fog-tool-btn ${activeTool === t.id ? "active" : ""}"
                data-fp-tool="${t.id}"
                data-help="${esc(t.help)}"
                ${!map.fog_enabled && t.id !== "off" ? "disabled" : ""}
              >
                <span class="fog-dot ${t.group}"></span>
                <span>${esc(t.label)}</span>
              </button>
            `
          ).join("")}
        </div>
      </div>

      <!-- Brush, Feather & Procedural Texture Settings -->
      <div class="panel-card">
        <div class="panel-card-header"><h3>Brush, Feather &amp; Mist Texture</h3></div>
        <div class="form-stack">
          <div>
            <div style="display:flex; justify-content:space-between; font-size:12px; margin-bottom:4px;">
              <span style="color:var(--text-secondary);">Brush Size</span>
              <span id="fp-size-val" class="mono">${mapCtrl.fogBrushRadius} px</span>
            </div>
            <input id="fp-size-range" type="range" min="30" max="220" value="${mapCtrl.fogBrushRadius}" style="width:100%;" data-help="Adjust the diameter of the Reveal and Hide freehand brushes." />
          </div>

          <div>
            <div style="display:flex; justify-content:space-between; font-size:12px; margin-bottom:4px;">
              <span style="color:var(--text-secondary);">Edge Feather (Softness)</span>
              <span id="fp-feather-val" class="mono">${mapCtrl.fogBrushFeather}%</span>
            </div>
            <input id="fp-feather-range" type="range" min="0" max="100" value="${mapCtrl.fogBrushFeather}" style="width:100%;" data-help="Soften the borders of Brush, Box, Polygon, and Circle fog edits (0% = crisp edge, 100% = wide misty fade)." />
          </div>

          <div>
            <div style="display:flex; justify-content:space-between; font-size:12px; margin-bottom:4px;">
              <span style="color:var(--text-secondary);">Procedural Fog Noise Texture</span>
              <span id="fp-tex-val" class="mono">${texPct}%</span>
            </div>
            <input id="fp-tex-range" type="range" min="0" max="100" value="${texPct}" style="width:100%;" data-help="Adjust the intensity of the procedurally generated misty cloud & grain noise texture on the dark grey fog (syncs to players)." />
          </div>

          <div>
            <div style="display:flex; justify-content:space-between; font-size:12px; margin-bottom:4px;">
              <span style="color:var(--text-secondary);">DM Preview Opacity (DM Screen Only)</span>
              <span id="fp-dmop-val" class="mono">${dmOpPct}%</span>
            </div>
            <input id="fp-dmop-range" type="range" min="20" max="85" value="${dmOpPct}" style="width:100%;" data-help="Control how see-through the fog appears on your DM laptop. Players always see 100% solid opaque fog." />
          </div>
        </div>
      </div>
    `;
  }

  _renderOverlaysTab(map, mapCtrl, markers, annotations) {
    const annTool = mapCtrl.annotationTool || "off";
    const annAbove = !!mapCtrl.annotationAboveFog;
    const annColor = mapCtrl.annotationColor || "#f8fafc";

    return `
      <!-- Room-Linked Markers Card -->
      <div class="panel-card" style="background:var(--grad-upgrade);">
        <div class="panel-card-header">
          <h3>Room-Linked Map Markers</h3>
          <button id="btn-ov-add-marker" class="btn btn-primary btn-xs" type="button" data-help="Place a new map marker linked to a Room Zone or Saved Room, with a toggle for appearing above or under Fog of War.">+ Add Marker</button>
        </div>
        <div style="font-size:11.5px; color:var(--text-secondary); margin-bottom:8px;">
          Link pins to Room Zones (1-click Open/Close) or Saved Rooms (1-click Load). Toggle whether each marker sits <strong>Above Fog</strong> or is hidden under Fog.
        </div>

        ${
          markers.length === 0
            ? `<div style="font-size:12px; color:var(--text-muted); padding:6px 0;">No room markers placed on this map yet. Click <strong>+ Add Marker</strong> or Right-Click the map.</div>`
            : `<div style="display:flex; flex-direction:column; gap:6px;">
                ${markers
                  .map(
                    (mk) => `
                  <div class="item-card" style="margin-bottom:0;">
                    <div class="item-top">
                      <div style="min-width:0;">
                        <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                          <span style="display:inline-block; width:9px; height:9px; border-radius:50%; background:${esc(mk.color || "#f59e0b")};"></span>
                          <span>${esc(mk.label)}</span>
                          <span class="badge">${mk.above_fog ? "Above Fog" : "Under Fog"}</span>
                          ${mk.hidden ? `<span class="badge badge-warning">DM Only</span>` : ""}
                        </div>
                        ${
                          mk.linked_room_name
                            ? `<div style="font-size:11px; color:var(--text-muted); margin-top:2px;">Linked ${mk.linked_room_type === "saved_room" ? "Saved Room" : "Room Zone"}: ${esc(mk.linked_room_name)}</div>`
                            : ""
                        }
                      </div>
                      <div class="item-actions">
                        <button class="btn btn-xs btn-toggle ${mk.above_fog ? "active" : ""}" data-mk-fog="${esc(mk.id)}" data-help="Toggle whether this marker renders on top of Fog of War or gets covered by Fog." type="button">${mk.above_fog ? "Above Fog" : "Under Fog"}</button>
                        ${
                          mk.linked_room_id && mk.linked_room_type !== "none"
                            ? `<button class="btn btn-primary btn-xs" data-mk-trigger="${esc(mk.id)}" data-help="Open/close the linked Room Zone or load the linked Saved Room." type="button">${mk.linked_room_type === "saved_room" ? "Load Room" : "Toggle Room"}</button>`
                            : ""
                        }
                        <button class="btn btn-ghost btn-xs" data-mk-edit="${esc(mk.id)}" type="button">Edit</button>
                        <button class="btn btn-danger-ghost btn-xs" data-mk-del="${esc(mk.id)}" type="button">✕</button>
                      </div>
                    </div>
                  </div>`
                  )
                  .join("")}
              </div>`
        }
      </div>

      <!-- Map Annotations Card -->
      <div class="panel-card">
        <div class="panel-card-header">
          <h3>Map Annotations</h3>
          ${annotations.length ? `<button id="btn-ov-clear-ann" class="btn btn-danger-ghost btn-xs" type="button" data-help="Remove all annotations from this map.">Clear All</button>` : `<span class="count-pill">0</span>`}
        </div>

        <div style="display:flex; gap:5px; flex-wrap:wrap; margin-bottom:8px;">
          ${ANN_TOOLS.map(
            (t) =>
              `<button type="button" class="btn btn-xs btn-toggle ${annTool === t.id ? "active" : ""}" data-ann-tool="${t.id}" data-help="${esc(t.help)}">${esc(t.label)}</button>`
          ).join("")}
        </div>

        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; padding:7px 9px; border-radius:8px; background:var(--bg-input); border:1px solid var(--border); margin-bottom:9px;">
          <label style="display:inline-flex; align-items:center; gap:6px; font-size:12px; cursor:pointer;" data-help="When checked, newly drawn annotations always stay visible on top of Fog of War. When unchecked, Fog of War obstructs them.">
            <input id="ann-default-above-fog" type="checkbox" ${annAbove ? "checked" : ""} />
            <span>New annotations always visible over Fog</span>
          </label>
          <label style="display:inline-flex; align-items:center; gap:5px; font-size:11.5px; color:var(--text-secondary);">
            <span>Color</span>
            <input id="ann-color-picker" type="color" value="${esc(annColor)}" style="width:24px; height:20px; border:none; background:none; cursor:pointer;" />
          </label>
        </div>

        ${
          annotations.length === 0
            ? `<div style="font-size:12px; color:var(--text-muted);">No annotations on this map yet. Pick a tool above (Text Note, Draw Pen, Arrow, or Highlight Box) and click/drag on the map.</div>`
            : `<div style="display:flex; flex-direction:column; gap:5px;">
                ${annotations
                  .map(
                    (a) => `
                  <div class="item-card" style="margin-bottom:0;">
                    <div class="item-top">
                      <div style="min-width:0;">
                        <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                          <span style="display:inline-block; width:9px; height:9px; border-radius:2px; background:${esc(a.color || "#f8fafc")};"></span>
                          <span>${esc(a.text || `${a.kind.charAt(0).toUpperCase() + a.kind.slice(1)} annotation`)}</span>
                          <span class="badge">${a.above_fog ? "Always Over Fog" : "Obstructed by Fog"}</span>
                          ${a.hidden ? `<span class="badge badge-warning">DM Only</span>` : ""}
                        </div>
                      </div>
                      <div class="item-actions">
                        <button class="btn btn-xs btn-toggle ${a.above_fog ? "active" : ""}" data-ann-fog="${esc(a.id)}" data-help="Toggle whether this annotation is always visible over Fog of War or obstructed beneath it." type="button">${a.above_fog ? "Over Fog" : "Under Fog"}</button>
                        <button class="btn btn-xs" data-ann-hide="${esc(a.id)}" data-help="Toggle whether players can see this annotation." type="button">${a.hidden ? "DM Only" : "Players"}</button>
                        <button class="btn btn-danger-ghost btn-xs" data-ann-del="${esc(a.id)}" type="button">✕</button>
                      </div>
                    </div>
                  </div>`
                  )
                  .join("")}
              </div>`
        }
      </div>
    `;
  }

  _bindFogEvents(container, map, mapCtrl) {
    container.querySelector("#fog-panel-master-toggle")?.addEventListener("change", async (e) => {
      const enabled = e.target.checked;
      if (!enabled) mapCtrl.setFogTool("off");
      await this.ctx.sendAction("update_map", { map_id: map.id, fog_enabled: enabled });
    });

    container.querySelector("#btn-fp-reveal-all")?.addEventListener("click", () => {
      this.ctx.sendAction("fog_stroke", { map_id: map.id, op: "reveal_all" });
    });
    container.querySelector("#btn-fp-cover-all")?.addEventListener("click", () => {
      this.ctx.sendAction("fog_stroke", { map_id: map.id, op: "cover_all" });
    });
    container.querySelector("#btn-fp-undo")?.addEventListener("click", () => {
      this.ctx.sendAction("fog_stroke", { map_id: map.id, op: "undo" });
    });
    container.querySelector("#btn-fp-redo")?.addEventListener("click", () => {
      this.ctx.sendAction("fog_stroke", { map_id: map.id, op: "redo" });
    });

    container.querySelector("#btn-fp-poly-finish")?.addEventListener("click", () => {
      mapCtrl.commitFogPolygon();
      this.renderInto(container);
    });
    container.querySelector("#btn-fp-poly-cancel")?.addEventListener("click", () => {
      mapCtrl.fogPolyPoints = [];
      mapCtrl._lastFogBarSig = "";
      mapCtrl.renderFogSubbar();
      this.renderInto(container);
    });

    container.querySelectorAll("[data-fp-tool]").forEach((btn) => {
      btn.addEventListener("click", () => {
        mapCtrl.setFogTool(btn.dataset.fpTool);
        this.renderInto(container);
      });
    });

    container.querySelector("#fp-size-range")?.addEventListener("input", (e) => {
      mapCtrl.fogBrushRadius = Number(e.target.value);
      const lbl = container.querySelector("#fp-size-val");
      if (lbl) lbl.textContent = `${mapCtrl.fogBrushRadius} px`;
      mapCtrl.syncFogSlidersFromExternal();
    });

    container.querySelector("#fp-feather-range")?.addEventListener("input", (e) => {
      mapCtrl.fogBrushFeather = Number(e.target.value);
      const lbl = container.querySelector("#fp-feather-val");
      if (lbl) lbl.textContent = `${mapCtrl.fogBrushFeather}%`;
      mapCtrl.syncFogSlidersFromExternal();
    });

    container.querySelector("#fp-tex-range")?.addEventListener("input", (e) => {
      const pct = Number(e.target.value);
      const lbl = container.querySelector("#fp-tex-val");
      if (lbl) lbl.textContent = `${pct}%`;
      mapCtrl.localFogTextureOverride = pct / 100;
      mapCtrl._lastFogBaseSig = "";
      mapCtrl.requestRender?.();
    });
    container.querySelector("#fp-tex-range")?.addEventListener("change", (e) => {
      const val = Math.round(Number(e.target.value)) / 100;
      mapCtrl.localFogTextureOverride = null;
      this.ctx.sendAction("update_map", { map_id: map.id, fog_texture_opacity: val });
      mapCtrl.requestRender?.();
    });

    container.querySelector("#fp-dmop-range")?.addEventListener("input", (e) => {
      const pct = Number(e.target.value);
      mapCtrl.dmFogOpacity = pct / 100;
      const lbl = container.querySelector("#fp-dmop-val");
      if (lbl) lbl.textContent = `${pct}%`;
      mapCtrl.requestRender?.();
    });
  }

  _bindOverlayEvents(container, map, mapCtrl, markers, annotations) {
    container.querySelector("#btn-ov-add-marker")?.addEventListener("click", () => {
      mapCtrl.openAddMarkerModal();
    });

    container.querySelectorAll("[data-mk-fog]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mk = markers.find((x) => x.id === btn.dataset.mkFog);
        if (mk) {
          this.ctx.sendAction("update_map_marker", {
            map_id: map.id,
            marker_id: mk.id,
            above_fog: !mk.above_fog,
          });
        }
      });
    });

    container.querySelectorAll("[data-mk-trigger]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mk = markers.find((x) => x.id === btn.dataset.mkTrigger);
        if (mk) mapCtrl.triggerMarkerLinkedRoom(mk);
      });
    });

    container.querySelectorAll("[data-mk-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mk = markers.find((x) => x.id === btn.dataset.mkEdit);
        if (mk) mapCtrl.openEditMarkerModal(mk);
      });
    });

    container.querySelectorAll("[data-mk-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.ctx.sendAction("delete_map_marker", { map_id: map.id, marker_id: btn.dataset.mkDel });
      });
    });

    container.querySelectorAll("[data-ann-tool]").forEach((btn) => {
      btn.addEventListener("click", () => {
        mapCtrl.setAnnotationTool(btn.dataset.annTool);
        this.renderInto(container);
      });
    });

    container.querySelector("#ann-default-above-fog")?.addEventListener("change", (e) => {
      mapCtrl.annotationAboveFog = e.target.checked;
    });

    container.querySelector("#ann-color-picker")?.addEventListener("input", (e) => {
      mapCtrl.annotationColor = e.target.value;
    });

    container.querySelectorAll("[data-ann-fog]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const a = annotations.find((x) => x.id === btn.dataset.annFog);
        if (a) {
          this.ctx.sendAction("update_map_annotation", {
            map_id: map.id,
            annotation_id: a.id,
            above_fog: !a.above_fog,
          });
        }
      });
    });

    container.querySelectorAll("[data-ann-hide]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const a = annotations.find((x) => x.id === btn.dataset.annHide);
        if (a) {
          this.ctx.sendAction("update_map_annotation", {
            map_id: map.id,
            annotation_id: a.id,
            hidden: !a.hidden,
          });
        }
      });
    });

    container.querySelectorAll("[data-ann-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.ctx.sendAction("delete_map_annotation", { map_id: map.id, annotation_id: btn.dataset.annDel });
      });
    });

    container.querySelector("#btn-ov-clear-ann")?.addEventListener("click", () => {
      this.ctx.sendAction("clear_map_annotations", { map_id: map.id });
    });
  }
}
