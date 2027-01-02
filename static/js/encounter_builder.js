/** Encounter Builder Side-Panel Controller (v2.1.2)
 *  Lets DM-assigned Encounter Builders create location-only encounter rooms using
 *  premade battle backgrounds, place/move monsters & party players (own hero is Green),
 *  and send a load request to the DM. Zero stat viewing/leakage for enemies or other players.
 */

import { esc, initials, renderShortName } from "./utils.js";

const SIZE_SCALES = {
  tiny: 0.55,
  small: 0.8,
  medium: 1.0,
  large: 1.65,
  huge: 2.35,
  gargantuan: 3.1,
};

const QUICK_MONSTERS = [
  { name: "Goblin", size: "small" },
  { name: "Bandit", size: "medium" },
  { name: "Skeleton", size: "medium" },
  { name: "Wolf", size: "medium" },
  { name: "Orc", size: "medium" },
  { name: "Guard", size: "medium" },
  { name: "Ogre", size: "large" },
  { name: "Dragon", size: "huge" },
];

export class EncounterBuilderController {
  constructor(ctx) {
    this.ctx = ctx;
    this.selectedEncId = null;
    this.createBgId = "cave";
    this.imgCache = new Map();
    this._dragging = null;
  }

  _getBgImage(url) {
    if (!url) return null;
    if (this.imgCache.has(url)) {
      const entry = this.imgCache.get(url);
      return entry.loaded ? entry.img : null;
    }
    const img = new Image();
    const entry = { img, loaded: false };
    this.imgCache.set(url, entry);
    img.onload = () => {
      entry.loaded = true;
      this._drawDraftCanvas();
    };
    img.src = url;
    return null;
  }

  _getCurrentEncounter(state) {
    const list = state?.builder_encounters || [];
    if (!list.length) {
      this.selectedEncId = null;
      return null;
    }
    const found = list.find((e) => e.id === this.selectedEncId);
    if (found) return found;
    this.selectedEncId = list[0].id;
    return list[0];
  }

  renderInto(container) {
    const state = this.ctx.getState();
    if (!state || !container) return;

    const viewer = state.viewer || {};
    const isDM = viewer.role === "dm";
    const myPid = viewer.player_id || null;
    const isEB = isDM || Boolean(viewer.permissions?.is_encounter_builder);
    if (!isEB) {
      container.innerHTML = `<div class="panel-card"><div style="color:var(--text-muted); font-size:12.5px;">Ask the Dungeon Master to assign you the <strong>Encounter Builder</strong> role in Player Management.</div></div>`;
      return;
    }

    const backgrounds = state.encounter_builder_backgrounds || [];
    const encounters = state.builder_encounters || [];
    const curEnc = this._getCurrentEncounter(state);
    const activeCombat = state.active_builder_combat || null;
    const approvals = state.approvals || [];
    const players = state.players || [];

    const activeMap = (state.maps || []).find((m) => m.id === state.active_map_id);
    const liveActive = Boolean(activeCombat && activeMap && activeMap.map_kind === "builder_encounter");
    const liveTokens = liveActive ? (state.tokens || []).filter((t) => t.map_id === activeMap.id) : [];
    const isOwnerLive = liveActive && (isDM || Boolean(viewer.is_active_encounter_owner));
    const initEnabled = Boolean(state.settings?.initiative_enabled);
    const liveAoeCount = liveActive ? (state.aoe_templates || []).filter((a) => a.map_id === activeMap.id).length : 0;

    // Pending approval lookup per draft encounter
    const pendingByEncId = new Set(
      approvals
        .filter((a) => a.action_type === "load_builder_encounter" && a.payload?.encounter_id)
        .map((a) => a.payload.encounter_id)
    );

    const liveRosterHtml = isOwnerLive
      ? liveTokens.length
        ? liveTokens
            .map((t) => {
              const isMe = t.faction === "player" && t.owner_player_id && t.owner_player_id === myPid;
              const badgeCls = t.faction === "enemy" ? "badge-enemy" : isMe ? "badge-eb" : "badge-ally";
              const badgeTxt = t.faction === "enemy" ? "Enemy" : t.faction === "ally" ? "Ally" : isMe ? "You" : "Player";
              return `
              <div class="eb-token-row" style="flex-wrap:wrap; gap:6px; align-items:center;">
                <div style="display:flex; align-items:center; gap:6px; min-width:0; flex:1;">
                  <span class="badge ${badgeCls}">${badgeTxt}</span>
                  <span>${renderShortName(t.name, 10)}</span>
                  <span class="mono" style="font-size:11px; color:var(--text-secondary);">${t.hp ?? 0}/${t.max_hp ?? 1} HP</span>
                  ${t.hidden ? `<span class="badge badge-warning" style="font-size:9.5px;">Hidden</span>` : ""}
                </div>
                <div style="display:flex; align-items:center; gap:3px; flex-wrap:wrap;">
                  <button type="button" class="btn btn-xs btn-danger-ghost" data-eb-live-hp="${esc(t.id)}" data-eb-hp-delta="-5" title="Damage -5 HP">-5</button>
                  <button type="button" class="btn btn-xs" data-eb-live-hp="${esc(t.id)}" data-eb-hp-delta="5" title="Heal +5 HP">+5</button>
                  <button type="button" class="btn btn-xs" data-eb-live-edit="${esc(t.id)}" title="${t.owner_player_id ? "Open character sheet" : "Edit token"}">${t.owner_player_id ? "Sheet" : "Edit"}</button>
                  <button type="button" class="btn btn-xs btn-ghost" data-eb-live-hide="${esc(t.id)}" title="${t.hidden ? "Reveal to players" : "Hide from players"}">${t.hidden ? "Show" : "Hide"}</button>
                  <button type="button" class="btn btn-xs btn-danger-ghost" data-eb-live-rm="${esc(t.id)}" aria-label="Remove token from live encounter">✕</button>
                </div>
              </div>`;
            })
            .join("")
        : `<div style="font-size:11.5px; color:var(--text-muted);">No tokens on the live encounter map yet.</div>`
      : "";

    const liveCardHtml = liveActive
      ? `
      <div class="panel-card eb-live-card">
        <div class="panel-card-header" style="flex-wrap:wrap; gap:6px;">
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <span class="badge badge-eb">LIVE</span>
            ${isOwnerLive ? `<span class="badge badge-accent">DM-Mode Active (No Fog)</span>` : ""}
            <h3 style="margin:0;">${esc(activeCombat.encounter_name || "Active Encounter")}</h3>
          </div>
          ${isDM ? `<button type="button" class="btn btn-xs btn-danger-ghost" id="eb-btn-close-combat">Close Combat</button>` : ""}
        </div>
        <div style="font-size:12px; color:var(--text-secondary); margin-bottom:8px;">
          ${
            isOwnerLive
              ? `You have <strong>DM-like control</strong> over this active encounter — add, edit, damage, hide, and remove <strong>all enemies, allies, and players</strong> (plus initiative &amp; AoE). <strong>No Fog of War</strong> access.`
              : `Drag <strong>any monster or player</strong> on the main map to track locations. Your own hero token is highlighted in <strong style="color:#4ade80;">Green</strong>. Other players' stats and enemy stats remain hidden.`
          }
        </div>
        ${
          isOwnerLive
            ? `<div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:8px;">
                 <button type="button" class="btn btn-xs ${initEnabled ? "btn-primary" : ""}" id="eb-btn-toggle-init">${initEnabled ? "Initiative: ON" : "Turn On Initiative"}</button>
                 <button type="button" class="btn btn-xs btn-danger-ghost" id="eb-btn-remove-all-aoe">Remove All AoE${liveAoeCount ? ` (${liveAoeCount})` : ""}</button>
               </div>`
            : ""
        }
        ${
          isOwnerLive
            ? `<form id="eb-live-monster-form" class="eb-inline-form" style="flex-wrap:wrap; gap:5px;">
                <input id="eb-live-m-name" class="input input-sm" style="flex:1; min-width:110px;" placeholder="Enemy or ally name" required />
                <select id="eb-live-m-faction" class="select select-sm" aria-label="Faction">
                  <option value="enemy" selected>Enemy</option>
                  <option value="ally">Ally</option>
                </select>
                <select id="eb-live-m-size" class="select select-sm" aria-label="Size">
                  <option value="small">Small</option>
                  <option value="medium" selected>Med</option>
                  <option value="large">Large</option>
                  <option value="huge">Huge</option>
                  <option value="gargantuan">Garg</option>
                </select>
                <input id="eb-live-m-hp" class="input input-sm mono" type="number" min="1" max="999" value="15" style="width:58px;" title="Max HP" placeholder="HP" />
                <input id="eb-live-m-count" class="input input-sm mono" type="number" min="1" max="6" value="1" style="width:48px;" title="Count" />
                <button type="submit" class="btn btn-primary btn-xs">+ Add</button>
              </form>`
            : `<div style="font-size:11.5px; color:var(--text-muted); margin-bottom:4px;">Only the Encounter Builder who created this active encounter (or the DM) can modify live tokens.</div>`
        }
        ${
          players.length && isOwnerLive
            ? `<div style="margin-top:8px;">
                <div class="field-label" style="margin-bottom:4px;">Seated Players on Live Map</div>
                <div class="eb-chip-row">
                  ${players
                    .map((p) => {
                      const tok = liveTokens.find((t) => t.owner_player_id === p.id);
                      const cname = p.sheet?.character_name || p.name;
                      const isMe = p.id === myPid;
                      return `<div style="display:inline-flex; align-items:center; gap:2px;">
                        <button type="button" class="btn btn-xs ${tok ? "btn-ghost" : ""}" data-eb-live-add-player="${esc(p.id)}" ${tok ? 'title="Already on map — click to re-center"' : 'title="Place player on map"'}>${isMe ? "● " : ""}${renderShortName(cname, 10)}${tok ? " ✓" : " +"}</button>
                        ${tok ? `<button type="button" class="btn btn-xs btn-danger-ghost" style="padding:2px 5px;" data-eb-live-rm="${esc(tok.id)}" title="Remove ${esc(cname)} from encounter">✕</button>` : ""}
                      </div>`;
                    })
                    .join("")}
                </div>
              </div>`
            : ""
        }
        ${
          isOwnerLive
            ? `<div style="border-top:1px solid var(--border); padding-top:8px; margin-top:8px;">
                 <div class="field-label" style="margin-bottom:4px;">Live Combatants Roster (${liveTokens.length})</div>
                 <div class="eb-token-list">${liveRosterHtml}</div>
               </div>`
            : ""
        }
      </div>`
      : "";

    const bgPickerHtml = backgrounds
      .map(
        (bg) => `
      <button type="button" class="eb-bg-card ${this.createBgId === bg.id ? "active" : ""}" data-eb-pick-bg="${esc(bg.id)}" title="${esc(bg.description)}">
        <img src="${esc(bg.image_url)}" alt="${esc(bg.name)}" loading="lazy" />
        <div class="eb-bg-meta">
          <span class="eb-bg-name">${esc(bg.name)}</span>
          <span class="eb-bg-cat">${esc(bg.category)}</span>
        </div>
      </button>`
      )
      .join("");

    const roomListHtml = encounters.length
      ? encounters
          .map((enc) => {
            const isSel = curEnc && curEnc.id === enc.id;
            const eCnt = (enc.tokens || []).filter((t) => t.faction === "enemy").length;
            const pCnt = (enc.tokens || []).filter((t) => t.faction === "player").length;
            const pending = pendingByEncId.has(enc.id);
            return `
            <button type="button" class="eb-room-pill ${isSel ? "active" : ""}" data-eb-sel-enc="${esc(enc.id)}">
              <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(enc.name)}</span>
              <span class="eb-room-counts">${eCnt}M · ${pCnt}P${pending ? ' <span class="badge badge-warning" style="margin-left:3px;">Pending</span>' : ""}</span>
            </button>`;
          })
          .join("")
      : `<div style="font-size:12px; color:var(--text-muted);">No encounter rooms yet — create one below using a premade battle background.</div>`;

    let editorHtml = "";
    if (curEnc) {
      const isPending = pendingByEncId.has(curEnc.id);
      const placed = curEnc.tokens || [];
      const cropOptHtml =
        curEnc.background_id === "map_crop"
          ? `<option value="map_crop" selected>Loaded Map Crop (Fog-Safe)</option>`
          : "";
      const bgOptions =
        cropOptHtml +
        backgrounds
          .map(
            (bg) => `<option value="${esc(bg.id)}" ${curEnc.background_id === bg.id ? "selected" : ""}>${esc(bg.name)} (${esc(bg.category)})</option>`
          )
          .join("");
      const quickMonsterBtns = QUICK_MONSTERS.map(
        (m) => `<button type="button" class="btn btn-xs" data-eb-qmon="${esc(m.name)}" data-eb-qsize="${esc(m.size)}">+ ${esc(m.name)}</button>`
      ).join("");
      const playerChips = players
        .map((p) => {
          const already = placed.some((t) => t.owner_player_id === p.id);
          const cname = p.sheet?.character_name || p.name;
          const isMe = p.id === myPid;
          return `<button type="button" class="btn btn-xs ${isMe ? "eb-self-chip" : ""}" data-eb-add-player="${esc(p.id)}" ${already ? "disabled" : ""}>${renderShortName(cname, 10)}${isMe ? " (You)" : ""}${already ? " ✓" : " +"}</button>`;
        })
        .join("");

      const placedHtml = placed.length
        ? placed
            .map((t) => {
              const isMe = t.faction === "player" && t.owner_player_id && t.owner_player_id === myPid;
              const badgeCls = t.faction === "enemy" ? "badge-enemy" : isMe ? "badge-eb" : "badge-ally";
              const badgeTxt = t.faction === "enemy" ? "Monster" : isMe ? "You (Green)" : "Player";
              return `
              <div class="eb-token-row">
                <div style="display:flex; align-items:center; gap:6px; min-width:0;">
                  <span class="badge ${badgeCls}">${badgeTxt}</span>
                  <span>${renderShortName(t.name, 10)}</span>
                  ${t.faction === "enemy" ? `<span style="font-size:10.5px; color:var(--text-muted);">${esc(t.size)}</span>` : ""}
                </div>
                <button type="button" class="btn btn-ghost btn-xs" data-eb-rm-tok="${esc(t.id)}" aria-label="Remove token">✕</button>
              </div>`;
            })
            .join("")
        : `<div style="font-size:11.5px; color:var(--text-muted);">No tokens placed yet.</div>`;

      editorHtml = `
      <div class="panel-card">
        <div class="panel-card-header" style="gap:8px;">
          <input id="eb-edit-name" class="input input-sm" style="flex:1;" value="${esc(curEnc.name)}" aria-label="Encounter room name" />
          <button type="button" class="btn btn-xs" id="eb-btn-save-name">Save</button>
          <button type="button" class="btn btn-xs btn-danger-ghost" id="eb-btn-delete-enc" title="Delete draft room">Delete</button>
        </div>

        <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:8px;">
          <select id="eb-edit-bg" class="select select-sm" style="flex:1; min-width:140px;" aria-label="Battle background">${bgOptions}</select>
          <button type="button" class="btn btn-xs" id="eb-btn-crop-edit" title="Drag a box on the loaded battle map to use what you can see (Fog of War enforced) as this encounter's background">✂️ Crop Map</button>
          <label class="switch" style="font-size:12px;">
            <input id="eb-edit-grid" type="checkbox" ${curEnc.grid_enabled !== false ? "checked" : ""} />
            <span>Grid</span>
          </label>
          <button type="button" class="btn btn-xs btn-primary" id="eb-btn-enlarge-map" title="Open a large interactive encounter map window">⤢ Enlarge Map</button>
        </div>

        <div class="eb-canvas-wrap">
          <canvas id="eb-draft-canvas" class="eb-canvas" width="800" height="500"></canvas>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; font-size:11px; color:var(--text-muted); margin:5px 0 10px;">
          <span>Drag any token to position · <span style="color:#4ade80;">Green</span> = You · Red = Monster</span>
          <span class="mono">${placed.length} token${placed.length === 1 ? "" : "s"}</span>
        </div>

        <div style="border-top:1px solid var(--border); padding-top:8px; margin-bottom:8px;">
          <div class="field-label" style="margin-bottom:4px;">Add Monster (Location Only — No Stats)</div>
          <form id="eb-add-monster-form" class="eb-inline-form">
            <input id="eb-m-name" class="input input-sm" style="flex:1; min-width:105px;" placeholder="e.g. Goblin, Wolf, Orc" required />
            <select id="eb-m-size" class="select select-sm">
              <option value="tiny">Tiny</option>
              <option value="small">Small</option>
              <option value="medium" selected>Med</option>
              <option value="large">Large</option>
              <option value="huge">Huge</option>
              <option value="gargantuan">Garg</option>
            </select>
            <input id="eb-m-count" class="input input-sm" type="number" min="1" max="10" value="1" style="width:52px;" title="How many to add" />
            <button type="submit" class="btn btn-primary btn-xs">+ Add</button>
          </form>
          <div class="eb-chip-row" style="margin-top:6px;">${quickMonsterBtns}</div>
        </div>

        <div style="border-top:1px solid var(--border); padding-top:8px; margin-bottom:8px;">
          <div class="field-label" style="margin-bottom:4px;">Add Party Players</div>
          <div class="eb-chip-row">${playerChips || `<span style="font-size:11.5px; color:var(--text-muted);">No seated players yet.</span>`}</div>
        </div>

        <div style="border-top:1px solid var(--border); padding-top:8px; margin-bottom:10px;">
          <div class="field-label" style="margin-bottom:4px;">Placed Tokens</div>
          <div class="eb-token-list">${placedHtml}</div>
        </div>

        <button type="button" id="eb-btn-request-load" class="btn btn-primary" style="width:100%;" ${!isDM && isPending ? "disabled" : ""}>
          ${isDM ? "Load Encounter Room Now" : isPending ? "Waiting for DM Approval…" : "Request DM to Load Encounter"}
        </button>
      </div>`;
    }

    container.innerHTML = `
      <div class="form-stack">
        ${liveCardHtml}

        <div class="panel-card">
          <div class="panel-card-header">
            <h3>My Encounter Rooms</h3>
            <span class="count-pill">${encounters.length}</span>
          </div>
          <div class="eb-room-list">${roomListHtml}</div>
        </div>

        ${editorHtml}

        <div class="panel-card">
          <div class="panel-card-header">
            <h3>Create New Encounter Room</h3>
            <span class="badge">${backgrounds.length} Backgrounds</span>
          </div>
          <form id="eb-create-form" class="form-stack" style="gap:8px;">
            <div>
              <label class="field-label">Room / Encounter Name</label>
              <input id="eb-new-name" class="input" style="width:100%;" placeholder="e.g. Ambush at the Bridge" />
            </div>
            <div>
              <label class="field-label" style="margin-bottom:5px;">Choose a Premade Battle Background</label>
              <div class="eb-bg-grid">${bgPickerHtml}</div>
            </div>
            <label class="switch" style="font-size:12px;">
              <input id="eb-new-include-party" type="checkbox" checked />
              <span>Automatically place all seated party players (your token is Green)</span>
            </label>
            <div style="display:flex; flex-direction:column; gap:6px;">
              <button type="submit" class="btn btn-primary" style="width:100%;">+ Create Encounter Room</button>
              <button type="button" id="eb-btn-crop-create" class="btn" style="width:100%;">✂️ Or Create from Loaded Map Crop (Fog-Safe)</button>
            </div>
          </form>
        </div>
      </div>
    `;

    this._bindEvents(container, curEnc, activeCombat);
    this._drawDraftCanvas();
  }

  _bindEvents(container, curEnc, activeCombat) {
    // Live active encounter controls
    container.querySelector("#eb-btn-close-combat")?.addEventListener("click", () => {
      this.ctx.sendAction("close_builder_combat", {});
    });

    container.querySelector("#eb-btn-toggle-init")?.addEventListener("click", () => {
      const enabled = Boolean(this.ctx.getState()?.settings?.initiative_enabled);
      this.ctx.sendAction("initiative_toggle", { enabled: !enabled });
    });

    container.querySelector("#eb-btn-remove-all-aoe")?.addEventListener("click", async () => {
      const mid = this.ctx.getState()?.active_map_id;
      const res = await this.ctx.sendAction("clear_aoe_templates", { map_id: mid || null });
      if (res?.ok) this.ctx.showToast("Removed all AoE templates on this map.", "success");
    });

    container.querySelector("#eb-live-monster-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = container.querySelector("#eb-live-m-name")?.value.trim();
      if (!name) return;
      const faction = container.querySelector("#eb-live-m-faction")?.value || "enemy";
      const size = container.querySelector("#eb-live-m-size")?.value || "medium";
      const hpRaw = container.querySelector("#eb-live-m-hp")?.value;
      const hp = Math.max(1, Number(hpRaw || 15));
      const count = Math.max(1, Math.min(6, Number(container.querySelector("#eb-live-m-count")?.value || 1)));
      const res = await this.ctx.sendAction("builder_live_add_token", {
        faction,
        name,
        size,
        hp,
        max_hp: hp,
        count,
      });
      if (res?.ok) {
        container.querySelector("#eb-live-m-name").value = "";
        this.ctx.showToast(`Added ${count > 1 ? `${count}× ` : ""}${name} to the live map!`, "success");
      }
    });

    container.querySelectorAll("[data-eb-live-add-player]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.ctx.sendAction("builder_live_add_token", {
          faction: "player",
          owner_player_id: btn.dataset.ebLiveAddPlayer,
        });
      });
    });

    container.querySelectorAll("[data-eb-live-hp]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.ctx.sendAction("update_token", {
          token_id: btn.dataset.ebLiveHp,
          hp_delta: Number(btn.dataset.ebHpDelta || 0),
        });
      });
    });

    container.querySelectorAll("[data-eb-live-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tid = btn.dataset.ebLiveEdit;
        const tok = (this.ctx.getState()?.tokens || []).find((t) => t.id === tid);
        if (!tok) return;
        if (tok.owner_player_id) {
          this.ctx.openPanel("sheet", { playerId: tok.owner_player_id });
        } else {
          this.ctx.mapCtrl?.openEditTokenModal?.(tok);
        }
      });
    });

    container.querySelectorAll("[data-eb-live-hide]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tid = btn.dataset.ebLiveHide;
        const tok = (this.ctx.getState()?.tokens || []).find((t) => t.id === tid);
        if (!tok) return;
        this.ctx.sendAction("update_token", { token_id: tid, hidden: !tok.hidden });
      });
    });

    container.querySelectorAll("[data-eb-live-rm]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.ctx.sendAction("delete_token", { token_id: btn.dataset.ebLiveRm });
      });
    });

    // Background picker in Create form
    container.querySelectorAll("[data-eb-pick-bg]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.createBgId = btn.dataset.ebPickBg;
        container.querySelectorAll("[data-eb-pick-bg]").forEach((el) => {
          el.classList.toggle("active", el.dataset.ebPickBg === this.createBgId);
        });
      });
    });

    // Create Encounter Room
    container.querySelector("#eb-create-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = container.querySelector("#eb-new-name")?.value.trim() || "";
      const includeParty = Boolean(container.querySelector("#eb-new-include-party")?.checked);
      const res = await this.ctx.sendAction("builder_create_encounter", {
        name,
        background_id: this.createBgId,
        include_party: includeParty,
      });
      if (res?.ok && res.encounter) {
        this.selectedEncId = res.encounter.id;
        this.renderInto(container);
        this.ctx.showToast(`Created encounter room '${res.encounter.name}'!`, "success");
      }
    });

    // Select draft room
    container.querySelectorAll("[data-eb-sel-enc]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.selectedEncId = btn.dataset.ebSelEnc;
        this.renderInto(container);
      });
    });

    // Create from Loaded Map Crop (Fog-Safe)
    container.querySelector("#eb-btn-crop-create")?.addEventListener("click", () => {
      const name = container.querySelector("#eb-new-name")?.value.trim() || "";
      const includeParty = Boolean(container.querySelector("#eb-new-include-party")?.checked);
      this._startMapCropFor("create", null, { name, includeParty });
    });

    if (!curEnc) return;

    // Rename / Background / Grid / Delete / Crop / Enlarge
    container.querySelector("#eb-btn-save-name")?.addEventListener("click", () => {
      const nm = container.querySelector("#eb-edit-name")?.value.trim();
      if (nm) this.ctx.sendAction("builder_update_encounter", { encounter_id: curEnc.id, name: nm });
    });

    container.querySelector("#eb-edit-bg")?.addEventListener("change", (e) => {
      if (e.target.value === "map_crop") return;
      this.ctx.sendAction("builder_update_encounter", {
        encounter_id: curEnc.id,
        background_id: e.target.value,
      });
    });

    container.querySelector("#eb-btn-crop-edit")?.addEventListener("click", () => {
      this._startMapCropFor("edit", curEnc.id);
    });

    container.querySelector("#eb-btn-enlarge-map")?.addEventListener("click", () => {
      this._openEnlargedMapModal(curEnc);
    });

    container.querySelector("#eb-edit-grid")?.addEventListener("change", (e) => {
      this.ctx.sendAction("builder_update_encounter", {
        encounter_id: curEnc.id,
        grid_enabled: e.target.checked,
      });
    });

    container.querySelector("#eb-btn-delete-enc")?.addEventListener("click", async () => {
      const res = await this.ctx.sendAction("builder_delete_encounter", { encounter_id: curEnc.id });
      if (res?.ok) {
        this.selectedEncId = null;
        this.ctx.showToast("Encounter room deleted.", "info");
      }
    });

    // Add monsters
    container.querySelector("#eb-add-monster-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = container.querySelector("#eb-m-name")?.value.trim();
      if (!name) return;
      const size = container.querySelector("#eb-m-size")?.value || "medium";
      const count = Math.max(1, Math.min(10, Number(container.querySelector("#eb-m-count")?.value || 1)));
      const res = await this.ctx.sendAction("builder_add_token", {
        encounter_id: curEnc.id,
        faction: "enemy",
        name,
        size,
        count,
      });
      if (res?.ok) {
        container.querySelector("#eb-m-name").value = "";
      }
    });

    container.querySelectorAll("[data-eb-qmon]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.ctx.sendAction("builder_add_token", {
          encounter_id: curEnc.id,
          faction: "enemy",
          name: btn.dataset.ebQmon,
          size: btn.dataset.ebQsize || "medium",
          count: 1,
        });
      });
    });

    // Add party players
    container.querySelectorAll("[data-eb-add-player]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.ctx.sendAction("builder_add_token", {
          encounter_id: curEnc.id,
          faction: "player",
          owner_player_id: btn.dataset.ebAddPlayer,
        });
      });
    });

    // Remove token
    container.querySelectorAll("[data-eb-rm-tok]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.ctx.sendAction("builder_remove_token", {
          encounter_id: curEnc.id,
          token_id: btn.dataset.ebRmTok,
        });
      });
    });

    // Request DM to load
    container.querySelector("#eb-btn-request-load")?.addEventListener("click", async () => {
      const res = await this.ctx.sendAction("builder_request_load_encounter", { encounter_id: curEnc.id });
      if (res?.ok) {
        const isDM = this.ctx.getState()?.viewer?.role === "dm";
        this.ctx.showToast(
          isDM ? `Loaded '${curEnc.name}'!` : `Sent load request for '${curEnc.name}' to the DM!`,
          "success"
        );
      }
    });

    // Interactive Draft Canvas Drag-and-Drop (Mouse & Touch)
    const canvas = container.querySelector("#eb-draft-canvas");
    if (canvas) this._bindInteractiveCanvas(canvas);
  }

  _startMapCropFor(mode, encounterId = null, opts = {}) {
    if (!this.ctx.mapCtrl) return;
    this.ctx.closePanel?.();
    this.ctx.mapCtrl.startBuilderMapCrop(async ({ blob, width, height, mapName }) => {
      const auth = this.ctx.getAuth?.() || {};
      const headers = {};
      if (auth.role === "dm" && auth.token) {
        headers["X-DM-Token"] = auth.token;
      } else if (auth.player_id && auth.token) {
        headers["X-Player-Id"] = auth.player_id;
        headers["X-Player-Token"] = auth.token;
      }
      const fd = new FormData();
      fd.append("file", blob, "crop.png");
      try {
        const resp = await fetch("/api/builder/upload-crop", {
          method: "POST",
          headers,
          body: fd,
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.image_url) {
          throw new Error(data.detail || "Could not upload map crop.");
        }
        if (mode === "edit" && encounterId) {
          const res = await this.ctx.sendAction("builder_update_encounter", {
            encounter_id: encounterId,
            background_id: "map_crop",
            custom_image_url: data.image_url,
            width: data.width || width,
            height: data.height || height,
          });
          this.ctx.openPanel?.("encounter-builder");
          if (res?.ok) {
            this.ctx.showToast(`Applied fog-safe crop from '${mapName || "Map"}' as background!`, "success");
          }
        } else {
          const res = await this.ctx.sendAction("builder_create_encounter", {
            name: opts.name || `${mapName || "Map"} Crop`,
            background_id: "map_crop",
            custom_image_url: data.image_url,
            width: data.width || width,
            height: data.height || height,
            include_party: opts.includeParty !== false,
          });
          if (res?.ok && res.encounter) {
            this.selectedEncId = res.encounter.id;
          }
          this.ctx.openPanel?.("encounter-builder");
          if (res?.ok) {
            this.ctx.showToast(`Created encounter room from fog-safe crop of '${mapName || "Map"}'!`, "success");
          }
        }
      } catch (err) {
        this.ctx.openPanel?.("encounter-builder");
        this.ctx.showToast(err?.message || "Failed to apply map crop.", "error");
      }
    });
  }

  _openEnlargedMapModal(curEnc) {
    const state = this.ctx.getState();
    const myPid = state?.viewer?.player_id || null;
    const players = state?.players || [];
    const cw = 1280;
    const ch = Math.max(480, Math.min(920, Math.round(cw * ((curEnc.height || 800) / Math.max(1, curEnc.width || 1280)))));
    const quickMonsterBtns = QUICK_MONSTERS.map(
      (m) => `<button type="button" class="btn btn-xs" data-ebl-qmon="${esc(m.name)}" data-ebl-qsize="${esc(m.size)}">+ ${esc(m.name)}</button>`
    ).join("");
    const playerChips = players
      .map((p) => {
        const cname = p.sheet?.character_name || p.name;
        const isMe = p.id === myPid;
        return `<button type="button" class="btn btn-xs ${isMe ? "eb-self-chip" : ""}" data-ebl-add-player="${esc(p.id)}">${renderShortName(cname, 10)}${isMe ? " (You)" : ""} +</button>`;
      })
      .join("");

    this.ctx.openModal(
      `${curEnc.name} — Enlarged Map`,
      `<div class="form-stack" style="gap:10px;">
        <div class="eb-canvas-wrap">
          <canvas id="eb-large-canvas" class="eb-canvas eb-large-canvas" width="${cw}" height="${ch}"></canvas>
        </div>
        <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap;">
          <div style="font-size:11.5px; color:var(--text-secondary);">
            Drag any token to position · <span style="color:#4ade80;">Green</span> = You · Red = Monster
          </div>
          <label class="switch" style="font-size:12px;">
            <input id="ebl-grid-toggle" type="checkbox" ${curEnc.grid_enabled !== false ? "checked" : ""} />
            <span>Grid</span>
          </label>
        </div>
        <div style="display:flex; flex-direction:column; gap:6px;">
          <div class="eb-chip-row">${quickMonsterBtns}</div>
          <div class="eb-chip-row">${playerChips}</div>
        </div>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn btn-primary btn-sm" id="ebl-close-btn">Close</button>
        </div>
      </div>`,
      (root) => {
        const largeCanvas = root.querySelector("#eb-large-canvas");
        if (largeCanvas) {
          this._bindInteractiveCanvas(largeCanvas);
          this._drawCanvasTo(largeCanvas, this._getCurrentEncounter(this.ctx.getState()), this.ctx.getState());
        }
        root.querySelector("#ebl-grid-toggle")?.addEventListener("change", (e) => {
          this.ctx.sendAction("builder_update_encounter", {
            encounter_id: curEnc.id,
            grid_enabled: e.target.checked,
          });
        });
        root.querySelectorAll("[data-ebl-qmon]").forEach((btn) => {
          btn.addEventListener("click", () => {
            this.ctx.sendAction("builder_add_token", {
              encounter_id: curEnc.id,
              faction: "enemy",
              name: btn.dataset.eblQmon,
              size: btn.dataset.eblQsize || "medium",
              count: 1,
            });
          });
        });
        root.querySelectorAll("[data-ebl-add-player]").forEach((btn) => {
          btn.addEventListener("click", () => {
            this.ctx.sendAction("builder_add_token", {
              encounter_id: curEnc.id,
              faction: "player",
              owner_player_id: btn.dataset.eblAddPlayer,
            });
          });
        });
        root.querySelector("#ebl-close-btn")?.addEventListener("click", () => this.ctx.closeModal());
      },
      { wide: true }
    );
  }

  _bindInteractiveCanvas(canvas) {
    const toWorld = (ev) => {
      const rect = canvas.getBoundingClientRect();
      const enc = this._getCurrentEncounter(this.ctx.getState());
      if (!enc || rect.width < 1 || rect.height < 1) return { x: 0, y: 0 };
      return {
        x: ((ev.clientX - rect.left) / rect.width) * enc.width,
        y: ((ev.clientY - rect.top) / rect.height) * enc.height,
      };
    };

    canvas.addEventListener("pointerdown", (ev) => {
      const enc = this._getCurrentEncounter(this.ctx.getState());
      if (!enc) return;
      const w = toWorld(ev);
      const tokens = enc.tokens || [];
      let hit = null;
      for (let i = tokens.length - 1; i >= 0; i--) {
        const t = tokens[i];
        const r = (enc.grid_size || 64) * (SIZE_SCALES[t.size] || 1.0) * 0.48;
        if (Math.hypot(w.x - t.x, w.y - t.y) <= Math.max(30, r + 10)) {
          hit = t;
          break;
        }
      }
      if (hit) {
        canvas.setPointerCapture?.(ev.pointerId);
        this._dragging = {
          encId: enc.id,
          tokenId: hit.id,
          offsetX: w.x - hit.x,
          offsetY: w.y - hit.y,
          curX: hit.x,
          curY: hit.y,
        };
        this._drawDraftCanvas();
      }
    });

    canvas.addEventListener("pointermove", (ev) => {
      if (!this._dragging) return;
      const enc = this._getCurrentEncounter(this.ctx.getState());
      if (!enc || enc.id !== this._dragging.encId) return;
      const w = toWorld(ev);
      this._dragging.curX = Math.max(20, Math.min(enc.width - 20, w.x - this._dragging.offsetX));
      this._dragging.curY = Math.max(20, Math.min(enc.height - 20, w.y - this._dragging.offsetY));
      this._drawDraftCanvas();
    });

    const commitDrag = async () => {
      if (!this._dragging) return;
      const d = this._dragging;
      this._dragging = null;
      await this.ctx.sendAction("builder_move_token", {
        encounter_id: d.encId,
        token_id: d.tokenId,
        x: Math.round(d.curX),
        y: Math.round(d.curY),
      });
    };

    canvas.addEventListener("pointerup", commitDrag);
    canvas.addEventListener("pointercancel", () => {
      this._dragging = null;
      this._drawDraftCanvas();
    });
  }

  _drawDraftCanvas() {
    const state = this.ctx.getState();
    const enc = this._getCurrentEncounter(state);
    if (!enc) return;
    const draft = document.getElementById("eb-draft-canvas");
    if (draft) this._drawCanvasTo(draft, enc, state);
    const large = document.getElementById("eb-large-canvas");
    if (large) this._drawCanvasTo(large, enc, state);
  }

  _drawCanvasTo(canvas, enc, state) {
    if (!canvas || !enc) return;
    const g = canvas.getContext("2d");
    const cw = canvas.width;
    const ch = canvas.height;
    const sx = cw / Math.max(1, enc.width);
    const sy = ch / Math.max(1, enc.height);
    const myPid = state?.viewer?.player_id || null;

    g.clearRect(0, 0, cw, ch);
    g.fillStyle = "#18191e";
    g.fillRect(0, 0, cw, ch);

    const img = this._getBgImage(enc.image_url);
    if (img) {
      g.drawImage(img, 0, 0, cw, ch);
    }

    if (enc.grid_enabled !== false) {
      const gs = Math.max(24, Number(enc.grid_size || 64));
      g.strokeStyle = "rgba(255,255,255,0.2)";
      g.lineWidth = 1;
      g.beginPath();
      for (let x = 0; x <= enc.width; x += gs) {
        g.moveTo(x * sx, 0);
        g.lineTo(x * sx, ch);
      }
      for (let y = 0; y <= enc.height; y += gs) {
        g.moveTo(0, y * sy);
        g.lineTo(cw, y * sy);
      }
      g.stroke();
    }

    for (const t of enc.tokens || []) {
      const isDrag = this._dragging && this._dragging.tokenId === t.id;
      const wx = isDrag ? this._dragging.curX : t.x;
      const wy = isDrag ? this._dragging.curY : t.y;
      const px = wx * sx;
      const py = wy * sy;
      const baseR = (enc.grid_size || 64) * (SIZE_SCALES[t.size] || 1.0) * 0.44 * sx;
      const r = Math.max(11, Math.min(48, baseR));
      const isEnemy = t.faction === "enemy";
      const isMe = !isEnemy && t.owner_player_id && t.owner_player_id === myPid;

      g.save();
      if (isMe) {
        g.beginPath();
        g.arc(px, py, r + 5, 0, Math.PI * 2);
        g.fillStyle = "rgba(34, 197, 94, 0.32)";
        g.fill();
      }
      g.beginPath();
      g.arc(px, py, r, 0, Math.PI * 2);
      g.fillStyle = isEnemy ? "#b91c1c" : isMe ? "#16a34a" : (t.color || "#2563eb");
      g.fill();
      g.lineWidth = isDrag ? 3 : 2;
      g.strokeStyle = isDrag ? "#ffffff" : isEnemy ? "#fca5a5" : isMe ? "#86efac" : "#bfdbfe";
      g.stroke();

      g.fillStyle = "#ffffff";
      g.font = `400 ${Math.max(9, Math.round(r * 0.65))}px "Google Sans", sans-serif`;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(initials(t.name), px, py + 0.5);

      const lbl = isMe ? `${t.name} (You)` : t.name;
      g.font = '400 10.5px "Google Sans", sans-serif';
      const lw = g.measureText(lbl).width + 8;
      g.fillStyle = "rgba(12,13,17,0.88)";
      g.beginPath();
      g.roundRect(px - lw / 2, py + r + 3, lw, 16, 4);
      g.fill();
      g.fillStyle = isMe ? "#86efac" : "#f4f5f7";
      g.fillText(lbl, px, py + r + 11.5);
      g.restore();
    }
  }
}
