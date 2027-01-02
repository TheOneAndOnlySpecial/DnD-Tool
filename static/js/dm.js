/** DM Player Management & Campaign Settings Side-Panel Controller */

import { copyText, esc, initials, renderShortName } from "./utils.js";

export class DMControlsController {
  constructor(ctx) {
    this.ctx = ctx;
  }

  // --- PLAYER MANAGEMENT TAB ---
  renderPlayersPanel(container) {
    const state = this.ctx.getState();
    if (!state || state.viewer?.role !== "dm" || !container) return;

    const settings = state.settings || {};
    const players = state.players || [];
    const approvals = state.approvals || [];
    const tokens = (state.tokens || []).filter((t) => t.map_id === state.active_map_id);

    const approvalsHtml = approvals.length
      ? approvals
          .map(
            (req) => `
          <div class="item-card" style="border-color:var(--warning);">
            <div class="item-top">
              <div>
                <span class="badge badge-warning">Exception</span>
                <strong style="margin-left:5px;">${esc(req.player_name)}</strong>
                <div style="margin-top:4px;">${esc(req.summary)}</div>
              </div>
              <div class="item-actions">
                <button class="btn btn-success btn-xs" data-dm-apr-ok="${esc(req.id)}" type="button">Approve</button>
                <button class="btn btn-danger-ghost btn-xs" data-dm-apr-no="${esc(req.id)}" type="button">Deny</button>
              </div>
            </div>
          </div>`
          )
          .join("")
      : `<div style="color:var(--text-muted); font-size:12px;">No pending approval requests.</div>`;

    const playerCards = players.length
      ? players
          .map((p) => {
            const perms = p.permissions || {};
            const extraCount = (perms.controlled_token_ids || []).length;
            const ptok = tokens.find((t) => t.owner_player_id === p.id);
            const s = p.sheet || {};
            return `
              <div class="item-card">
                <div class="item-top" style="margin-bottom:4px;">
                  <div style="display:flex; align-items:center; gap:8px;">
                    <span class="dot ${p.connected ? "dot-online" : "dot-offline"}"></span>
                    <div class="seat-avatar" style="width:26px; height:26px; font-size:10.5px; background:${esc(p.color)};">${esc(initials(s.character_name || p.name))}</div>
                    <div>
                      <strong>${renderShortName(s.character_name || p.name, 10)}</strong>${perms.is_encounter_builder ? ` <span class="badge badge-eb" style="margin-left:4px;">Encounter Builder</span>` : ""}
                      <div style="font-size:11px; color:var(--text-muted);">${renderShortName(p.name, 10)} · Lvl ${s.level ?? 1} ${esc(s.class_name || "")} · ${s.hp ?? 0}/${s.max_hp ?? 1} HP</div>
                    </div>
                  </div>
                  <div class="item-actions">
                    ${ptok ? `<button class="btn btn-xs" data-loc-tok="${esc(ptok.id)}" type="button">Locate</button>` : ""}
                    <button class="btn btn-primary btn-xs" data-open-psheet="${esc(p.id)}" type="button">Sheet</button>
                    <button class="btn btn-xs" data-delegate-pid="${esc(p.id)}" type="button">Tokens${extraCount ? ` (${extraCount})` : ""}</button>
                    <button class="btn btn-danger-ghost btn-xs" data-remove-pid="${esc(p.id)}" type="button">✕</button>
                  </div>
                </div>
                <div style="display:grid; grid-template-columns:1fr 1fr; gap:5px 10px; font-size:12px; color:var(--text-secondary);">
                  <label style="display:flex; align-items:center; gap:6px; cursor:pointer;"><input type="checkbox" data-perm-pid="${esc(p.id)}" data-perm-key="can_move_own_token" ${perms.can_move_own_token !== false ? "checked" : ""} /> Move own token</label>
                  <label style="display:flex; align-items:center; gap:6px; cursor:pointer;"><input type="checkbox" data-perm-pid="${esc(p.id)}" data-perm-key="can_move_other_tokens" ${perms.can_move_other_tokens ? "checked" : ""} /> Move allies/others</label>
                  <label style="display:flex; align-items:center; gap:6px; cursor:pointer;"><input type="checkbox" data-perm-pid="${esc(p.id)}" data-perm-key="can_edit_sheet" ${perms.can_edit_sheet !== false ? "checked" : ""} /> Edit sheet</label>
                  <label style="display:flex; align-items:center; gap:6px; cursor:pointer;"><input type="checkbox" data-perm-pid="${esc(p.id)}" data-perm-key="can_view_other_sheets" ${perms.can_view_other_sheets !== false ? "checked" : ""} /> View others</label>
                  <label style="display:flex; align-items:center; gap:6px; cursor:pointer;"><input type="checkbox" data-perm-pid="${esc(p.id)}" data-perm-key="can_add_to_shared" ${perms.can_add_to_shared !== false ? "checked" : ""} /> Put in Bag</label>
                  <label style="display:flex; align-items:center; gap:6px; cursor:pointer;"><input type="checkbox" data-perm-pid="${esc(p.id)}" data-perm-key="can_take_from_shared" ${perms.can_take_from_shared !== false ? "checked" : ""} /> Take from Bag</label>
                  <label class="${perms.is_encounter_builder ? "eb-perm-active" : ""}" style="display:flex; align-items:center; gap:6px; cursor:pointer; grid-column:1 / -1;${perms.is_encounter_builder ? "" : " color:var(--text-secondary);"}"><input type="checkbox" data-perm-pid="${esc(p.id)}" data-perm-key="is_encounter_builder" ${perms.is_encounter_builder ? "checked" : ""} /> Encounter Builder (Build Rooms, Move All Tokens, Green Self-Token, No Stats/Other Rooms)</label>
                </div>
              </div>`;
          })
          .join("")
      : `<div style="color:var(--text-muted); font-size:12.5px;">No players seated yet. Click "+ Add Seat" or load Default Test Data in Settings.</div>`;

    const rooms = (state.maps || []).filter((m) => m.map_kind === "room");
    const roomLocksHtml = rooms.length
      ? rooms
          .map((rm) => {
            const isUnlocked = Boolean(rm.player_unlocked);
            const parent = (state.maps || []).find((m) => m.id === rm.parent_map_id);
            return `
              <div class="setting-row" style="padding:7px 0;">
                <div>
                  <div>${esc(rm.name)} <span class="badge ${isUnlocked ? "" : "badge-warning"}" style="margin-left:4px;">${isUnlocked ? "Unlocked" : "Locked"}</span></div>
                  <div class="setting-desc">${parent ? `Inside ${esc(parent.name)} · ` : ""}${isUnlocked ? "Players can enter & exit freely" : "Asks DM approval on first entry"}</div>
                </div>
                <button type="button" class="btn btn-xs btn-toggle ${!isUnlocked ? "active" : ""}" data-dm-room-lock="${esc(rm.id)}" data-next-locked="${isUnlocked ? "1" : "0"}" data-help="Toggle whether players can enter this room freely or must ask DM approval again.">
                  ${isUnlocked ? "Lock Room" : "Unlock Room"}
                </button>
              </div>`;
          })
          .join("")
      : `<div style="color:var(--text-muted); font-size:12px;">No linked rooms yet — create rooms in Map Studio to manage room locks here.</div>`;

    const activeBuilderCombat = state.active_builder_combat || null;
    const activeBuilderHtml = activeBuilderCombat
      ? `
      <div class="panel-card eb-live-card">
        <div class="panel-card-header">
          <div style="display:flex; align-items:center; gap:6px;">
            <span class="badge badge-eb">ACTIVE COMBAT</span>
            <h3 style="margin:0;">${esc(activeBuilderCombat.encounter_name || "Encounter Room")}</h3>
          </div>
          <button type="button" class="btn btn-xs btn-danger-ghost" id="dm-btn-close-builder-combat">Close Combat</button>
        </div>
        <div class="setting-desc">Closes the temporary encounter map, removes encounter monsters, and returns everyone to the previous campaign map.</div>
      </div>`
      : "";

    container.innerHTML = `
      ${activeBuilderHtml}
      <div class="panel-card" style="background:var(--grad-upgrade);">
        <div class="panel-card-header">
          <h3>Master Control &amp; Screen Mirror</h3>
          <span class="badge ${settings.master_control_active ? "badge-warning" : ""}">${settings.master_control_active ? "ACTIVE" : "Off"}</span>
        </div>
        <div class="setting-row" style="padding:4px 0 0;">
          <div>
            <div>Lock Everyone &amp; Mirror DM Screen</div>
            <div class="setting-desc">Locks all player controls and makes every player's screen mirror your exact view (with Player Fog of War).</div>
          </div>
          <label class="switch"><input type="checkbox" id="dm-players-master-ctrl" ${settings.master_control_active ? "checked" : ""} /></label>
        </div>
        <div class="setting-row" style="padding:8px 0 0; margin-top:6px; border-top:1px solid var(--border);">
          <div>
            <div style="display:flex; align-items:center; gap:6px;">
              <span>Pointer Mode (Map-Only Player Pointing)</span>
              <span class="badge ${settings.pointer_mode_active ? "badge-accent" : ""}">${settings.pointer_mode_active ? "ON" : "Off"}</span>
            </div>
            <div class="setting-desc">Hides player toolbars &amp; panels so players only see the map and point with their live cursor — all DM panels stay fully unlocked.</div>
          </div>
          <label class="switch"><input type="checkbox" id="dm-players-pointer-mode" ${settings.pointer_mode_active ? "checked" : ""} /></label>
        </div>
      </div>

      <div class="panel-card">
        <div class="panel-card-header">
          <h3>Pending Approvals</h3>
          <span class="count-pill">${approvals.length}</span>
        </div>
        ${approvalsHtml}
      </div>

      <div class="panel-card">
        <div class="panel-card-header">
          <h3>Room Access &amp; Locks</h3>
          <span class="count-pill">${rooms.length}</span>
        </div>
        ${roomLocksHtml}
      </div>

      <div class="panel-card">
        <div class="panel-card-header">
          <h3>Party Seats &amp; Permissions (${players.length}/${settings.max_players || 10})</h3>
          <button id="btn-dm-add-seat" class="btn btn-primary btn-xs" type="button">+ Add Seat</button>
        </div>
        ${playerCards}
      </div>
    `;

    container.querySelector("#dm-btn-close-builder-combat")?.addEventListener("click", () => {
      this.ctx.sendAction("close_builder_combat", {});
    });
    container.querySelector("#dm-players-master-ctrl")?.addEventListener("change", async (e) => {
      await this.ctx.sendAction("update_settings", { master_control_active: e.target.checked });
      if (e.target.checked) {
        this.ctx.mapCtrl?._maybeBroadcastDMViewport(true);
        this.ctx.showToast("Master Control ON — players locked & mirroring your view!", "warning");
      } else {
        this.ctx.showToast("Master Control OFF — player controls restored.", "info");
      }
    });
    container.querySelector("#dm-players-pointer-mode")?.addEventListener("change", async (e) => {
      await this.ctx.sendAction("update_settings", { pointer_mode_active: e.target.checked });
      this.ctx.showToast(
        e.target.checked
          ? "Pointer Mode ON — players see map only and can point with their cursor (DM stays fully unlocked)."
          : "Pointer Mode OFF — full player interface restored.",
        e.target.checked ? "warning" : "info"
      );
    });
    container.querySelectorAll("[data-dm-room-lock]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const locked = btn.dataset.nextLocked === "1";
        await this.ctx.sendAction("set_room_lock", { map_id: btn.dataset.dmRoomLock, locked });
        this.ctx.showToast(locked ? "Room locked — players must ask DM to enter." : "Room unlocked — players can enter & exit freely.", "info");
      });
    });
    container.querySelectorAll("[data-dm-apr-ok]").forEach((b) => b.addEventListener("click", () => this.ctx.sendAction("resolve_approval", { request_id: b.dataset.dmAprOk, approved: true })));
    container.querySelectorAll("[data-dm-apr-no]").forEach((b) => b.addEventListener("click", () => this.ctx.sendAction("resolve_approval", { request_id: b.dataset.dmAprNo, approved: false })));
    container.querySelector("#btn-dm-add-seat")?.addEventListener("click", () => this.ctx.openAddPlayerModal());
    container.querySelectorAll("[data-loc-tok]").forEach((b) => b.addEventListener("click", () => this.ctx.mapCtrl.focusOnToken(b.dataset.locTok)));
    container.querySelectorAll("[data-open-psheet]").forEach((b) => b.addEventListener("click", () => this.ctx.openPanel("sheet", { playerId: b.dataset.openPsheet })));
    container.querySelectorAll("[data-perm-pid]").forEach((el) => {
      el.addEventListener("change", () => this.ctx.sendAction("update_player_permissions", { player_id: el.dataset.permPid, permissions: { [el.dataset.permKey]: el.checked } }));
    });
    container.querySelectorAll("[data-delegate-pid]").forEach((b) => b.addEventListener("click", () => this.openDelegateTokensModal(b.dataset.delegatePid)));
    container.querySelectorAll("[data-remove-pid]").forEach((b) => {
      b.addEventListener("click", () => {
        const pid = b.dataset.removePid;
        const p = players.find((x) => x.id === pid);
        if (!p) return;
        this.ctx.openModal(
          "Remove Player Seat?",
          `<p style="color:var(--text-secondary); margin-top:0;">Remove <strong>${esc(p.sheet?.character_name || p.name)}</strong> from the active table?</p>
           <div style="display:flex; justify-content:flex-end; gap:8px;">
             <button type="button" class="btn" id="modal-cancel">Cancel</button>
             <button type="button" class="btn btn-enemy" id="btn-confirm-rm">Remove</button>
           </div>`,
          (root) => {
            root.querySelector("#modal-cancel").addEventListener("click", () => this.ctx.closeModal());
            root.querySelector("#btn-confirm-rm").addEventListener("click", async () => {
              await this.ctx.sendAction("remove_player", { player_id: pid });
              this.ctx.closeModal();
            });
          }
        );
      });
    });
  }

  // --- SETTINGS TAB (Preferences, Controls, Pinning, Theme, Leave Table for everyone; Campaign Settings for DM) ---
  renderSettingsPanel(container) {
    const state = this.ctx.getState();
    if (!state || !container) return;

    const isDM = state.viewer?.role === "dm";
    const settings = state.settings || {};
    const lobby = this.ctx.getLobbyInfo() || {};
    const joinUrl = lobby.join_url || window.location.origin;
    const theme = this.ctx.getTheme?.() || document.documentElement.dataset.theme || "dark";
    const lowDetail = Boolean(this.ctx.getLowDetail?.());
    const pinnedIds = this.ctx.getPinnedIds?.() || [];
    const pinnableItems = this.ctx.getPinnableRailItems?.() || [];

    const pinChipsHtml = pinnableItems.length
      ? pinnableItems
          .map((item) => {
            const isPinned = pinnedIds.includes(item.id);
            return `<button type="button" class="btn btn-xs pin-chip ${isPinned ? "btn-primary" : ""}" data-pin-toggle="${esc(item.id)}" aria-pressed="${isPinned}">${isPinned ? "📌 " : ""}${esc(item.label)}</button>`;
          })
          .join("")
      : `<div style="font-size:11.5px; color:var(--text-muted);">No pinnable items available.</div>`;

    const prefsHtml = `
      <div class="panel-card">
        <div class="panel-card-header"><h3>Controls, Appearance &amp; Session</h3></div>

        <div class="setting-row">
          <div><strong>Mouse &amp; Map Controls</strong><div class="setting-desc">Drag/pan mode, scroll zoom, zoom sensitivity, and fog brush scroll.</div></div>
          <button id="btn-controls-prefs" class="btn btn-xs" type="button">Configure</button>
        </div>

        <div class="setting-row">
          <div><strong>Appearance Theme</strong><div class="setting-desc">Switch between Dark Mode and Light Mode (saved locally).</div></div>
          <button id="btn-theme-toggle" class="btn btn-xs" type="button" aria-pressed="${theme === "light"}">${theme === "dark" ? "Light Mode" : "Dark Mode"}</button>
        </div>

        <div class="setting-row">
          <div><strong>Low Detail Mode</strong><div class="setting-desc">Disable blur, shadows, fog noise &amp; Retina scaling to save CPU/battery.</div></div>
          <button id="btn-low-detail-toggle" class="btn btn-xs btn-toggle ${lowDetail ? "active" : ""}" type="button" aria-pressed="${lowDetail}">${lowDetail ? "Low Detail: ON" : "Low Detail: Off"}</button>
        </div>

        <div style="padding:10px 0 8px; border-top:1px solid var(--border); margin-top:4px;">
          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:6px;">
            <strong style="font-size:12.5px;">Pinned Bottom Toolbar</strong>
            <span class="mono" style="font-size:11px; color:var(--text-muted);">${pinnedIds.length} / 4 pinned (+ Settings)</span>
          </div>
          <div class="setting-desc" style="margin-bottom:7px;">Pin up to 4 shortcuts to the bottom of the left toolbar (right-click any sidebar icon too).</div>
          <div class="pin-chips-grid">${pinChipsHtml}</div>
        </div>

        <div class="setting-row" style="border-top:1px solid var(--border); padding-top:10px; margin-top:4px;">
          <div><strong>Live Sync</strong><div class="setting-desc">Force an immediate reconnect &amp; full table resync without refreshing the page.</div></div>
          <button id="btn-sync-now" class="btn btn-xs" type="button">Sync Now</button>
        </div>

        <div class="setting-row">
          <div><strong>Leave Table</strong><div class="setting-desc">Return to the Lobby to switch characters or sign in as DM (data stays saved).</div></div>
          <button id="btn-leave-seat" class="btn btn-xs btn-danger-ghost" type="button">Leave Table</button>
        </div>
      </div>
    `;

    const dmHtml = isDM
      ? `
      <div class="panel-card">
        <div class="panel-card-header"><h3>Visibility &amp; Table Rules</h3></div>

        <div class="setting-row">
          <div><strong>Master Control (Mirror DM Screen)</strong><div class="setting-desc">Lock everyone out of controls &amp; mirror DM camera (with Player Fog of War).</div></div>
          <label class="switch"><input type="checkbox" data-setting-bool="master_control_active" ${settings.master_control_active ? "checked" : ""} /></label>
        </div>
        <div class="setting-row">
          <div><strong>Pointer Mode (Map-Only Player Pointing)</strong><div class="setting-desc">Lock down player UI to map-only cursor pointing while keeping all DM panels fully unlocked.</div></div>
          <label class="switch"><input type="checkbox" data-setting-bool="pointer_mode_active" ${settings.pointer_mode_active ? "checked" : ""} /></label>
        </div>
        <div class="setting-row">
          <div><strong>Show Battle Map to Players</strong><div class="setting-desc">Hide map for an intermission screen.</div></div>
          <label class="switch"><input type="checkbox" data-setting-bool="map_visible_to_players" ${settings.map_visible_to_players ? "checked" : ""} /></label>
        </div>
        <div class="setting-row">
          <div><strong>Players Can Zoom Out to Whole Map</strong><div class="setting-desc">Let players view the parent Big Map (only seeing areas cleared of Whole-Map Fog).</div></div>
          <label class="switch"><input type="checkbox" data-setting-bool="allow_player_big_map_view" ${settings.allow_player_big_map_view !== false ? "checked" : ""} /></label>
        </div>
        <div class="setting-row">
          <div><strong>Freeze All Player Movement</strong><div class="setting-desc">Lock player tokens during narration.</div></div>
          <label class="switch"><input type="checkbox" data-setting-bool="freeze_all_tokens" ${settings.freeze_all_tokens ? "checked" : ""} /></label>
        </div>
        <div class="setting-row">
          <div><strong>Initiative &amp; Turn Tracker</strong><div class="setting-desc">Toggle floating turn order bar.</div></div>
          <label class="switch"><input type="checkbox" data-setting-bool="initiative_enabled" ${settings.initiative_enabled ? "checked" : ""} /></label>
        </div>
        <div class="setting-row">
          <div><strong>Active Player Can Click "Next Turn"</strong><div class="setting-desc">Allow active player to finish their turn.</div></div>
          <label class="switch"><input type="checkbox" data-setting-bool="allow_active_player_next_turn" ${settings.allow_active_player_next_turn !== false ? "checked" : ""} /></label>
        </div>
        <div class="setting-row">
          <div><strong>Auto-Center Camera on Active Turn</strong><div class="setting-desc">Smoothly center view on the active combatant when turns advance.</div></div>
          <label class="switch"><input type="checkbox" data-setting-bool="auto_center_active_turn" ${settings.auto_center_active_turn !== false ? "checked" : ""} /></label>
        </div>
        <div class="setting-row">
          <div><strong>Show Enemy Names</strong><div class="setting-desc">Mask as "Unknown Foe" when off.</div></div>
          <label class="switch"><input type="checkbox" data-setting-bool="show_enemy_names" ${settings.show_enemy_names !== false ? "checked" : ""} /></label>
        </div>
        <div class="setting-row">
          <div><strong>Enemy Health Display</strong><div class="setting-desc">Hide or reveal enemy HP bars for players.</div></div>
          <select id="dm-enemy-hp-mode" class="select select-sm" data-model-bound="1" data-help="Choose whether players see enemy HP bars hidden, status text only, visual HP bar without exact numbers, or exact HP numbers.">
            <option value="hidden" ${settings.enemy_hp_visibility === "hidden" ? "selected" : ""}>Hidden (No Bar)</option>
            <option value="status" ${settings.enemy_hp_visibility === "status" ? "selected" : ""}>Status Text Only</option>
            <option value="bar" ${settings.enemy_hp_visibility === "bar" ? "selected" : ""}>Reveal HP Bar (No Numbers)</option>
            <option value="exact" ${settings.enemy_hp_visibility === "exact" ? "selected" : ""}>Reveal Exact HP Bar</option>
          </select>
        </div>
        <div class="setting-row">
          <div><strong>Players View Teammates' Sheets</strong><div class="setting-desc">Read-only party stats access.</div></div>
          <label class="switch"><input type="checkbox" data-setting-bool="allow_players_view_other_sheets" ${settings.allow_players_view_other_sheets !== false ? "checked" : ""} /></label>
        </div>
        <div class="setting-row">
          <div><strong>Allow Player Item Trading</strong><div class="setting-desc">Pass items directly between players.</div></div>
          <label class="switch"><input type="checkbox" data-setting-bool="allow_player_trading" ${settings.allow_player_trading !== false ? "checked" : ""} /></label>
        </div>
      </div>

      <div class="panel-card">
        <div class="panel-card-header"><h3>Wi-Fi Hosting &amp; Session</h3></div>
        <div class="form-stack">
          <div>
            <label class="field-label">Local Wi-Fi URL (Up to ${settings.max_players || 10} Players)</label>
            <div style="display:flex; gap:6px;">
              <input class="input input-sm mono" readonly value="${esc(joinUrl)}" style="flex:1;" />
              <button id="btn-dm-copy-url" class="btn btn-primary btn-xs" type="button">Copy</button>
            </div>
          </div>
          <div>
            <label class="field-label">Campaign Title</label>
            <div style="display:flex; gap:6px;">
              <input id="dm-camp-name" class="input input-sm" style="flex:1;" value="${esc(settings.campaign_name || "")}" />
              <button id="btn-dm-save-name" class="btn btn-xs" type="button">Save</button>
            </div>
          </div>
          <div class="form-row">
            <div>
              <label class="field-label">DM PIN</label>
              <div style="display:flex; gap:5px;">
                <input id="dm-pin-edit" class="input input-sm mono" maxlength="6" inputmode="numeric" pattern="[0-9]{1,6}" placeholder="1-6 digits" style="width:100%;" value="${esc(settings.dm_pin || "1234")}" />
                <button id="btn-dm-save-pin" class="btn btn-xs" type="button">Set</button>
              </div>
            </div>
            <div>
              <label class="field-label">Max Players</label>
              <div style="display:flex; gap:5px;">
                <input id="dm-max-players" class="input input-sm mono" type="number" min="1" max="20" style="width:100%;" value="${settings.max_players || 10}" />
                <button id="btn-dm-save-maxp" class="btn btn-xs" type="button">Set</button>
              </div>
            </div>
          </div>
        </div>
      </div>

      ${(() => {
        const upd = this.ctx.getUpdateStatus?.() || null;
        const curVer = upd?.current_version || state.app_version || "2.4.0";
        const latestVer = upd?.latest_version || null;
        let badgeCls = "";
        let badgeTxt = "Not Checked";
        if (upd?.ok && upd.update_available) {
          badgeCls = "badge-accent";
          badgeTxt = `Update v${latestVer} Available`;
        } else if (upd?.ok) {
          badgeCls = "badge-eb";
          badgeTxt = "Up to Date";
        } else if (upd?.error) {
          badgeCls = "badge-warning";
          badgeTxt = "Offline / Check Failed";
        }
        const shaBadge = upd?.ok && upd.update_available
          ? upd.has_sha256
            ? `<span class="badge badge-eb">SHA-256 Verified</span>`
            : `<span class="badge badge-warning">No SHA-256 Hash</span>`
          : "";
        return `
      <div class="panel-card" id="dm-app-updates-card">
        <div class="panel-card-header" style="flex-wrap:wrap; gap:6px;">
          <h3 style="margin:0;">App Updates (Host Terminal Only)</h3>
          <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
            <span class="badge ${badgeCls}">${esc(badgeTxt)}</span>
            ${shaBadge}
          </div>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:8px; font-size:12px;">
          <div>
            <span>Current: <strong class="mono">v${esc(curVer)}</strong></span>
            ${latestVer ? `<span style="margin-left:10px; color:var(--text-secondary);">Latest: <strong class="mono">v${esc(latestVer)}</strong></span>` : ""}
          </div>
          <button id="btn-dm-check-update" class="btn btn-xs" type="button">Check for Updates</button>
        </div>
        <div class="setting-desc" style="padding:8px 10px; border:1px solid var(--border); border-radius:9px; background:var(--bg-subtle, rgba(255,255,255,0.03));">
          For security, updates can <strong>only</strong> be installed from the host PC. Click the open <strong class="mono">DnD-Tool</strong> server terminal window, type <strong class="mono">update</strong>, and press <strong>Enter</strong> (verifies SHA-256 hash &amp; backs up your campaign before restarting).
        </div>
        ${upd?.error ? `<div style="font-size:11.5px; color:var(--warning); margin-top:6px;">${esc(upd.error)}</div>` : ""}
        ${
          upd?.ok && upd.update_available && upd.release_notes
            ? `<div style="margin-top:8px; font-size:11.5px; color:var(--text-secondary); white-space:pre-wrap; max-height:110px; overflow-y:auto; padding:6px 8px; border-radius:8px; border:1px solid var(--border);">${esc(upd.release_notes)}</div>`
            : ""
        }
      </div>`;
      })()}

      <div class="panel-card">
        <div class="panel-card-header">
          <h3>Rolling Auto-Backups (Last 10)</h3>
          <button id="btn-dm-snap-now" class="btn btn-primary btn-xs" type="button">+ Snapshot Now</button>
        </div>
        <div class="setting-desc" style="margin-bottom:8px;">
          Automatic snapshots save before resets, room loads, map deletes, imports, and fog clears.
        </div>
        <div id="dm-backups-list" class="backups-list">
          ${
            (state.backups || []).length
              ? (state.backups || [])
                  .map((b) => {
                    const kb = Math.max(1, Math.round((Number(b.size_bytes) || 0) / 1024));
                    const dt = b.created_at ? new Date(b.created_at * 1000).toLocaleString() : "";
                    return `
                      <div class="backup-row">
                        <div style="min-width:0;">
                          <div style="font-size:12px; font-weight:500;">${esc(b.reason)} <span class="mono" style="color:var(--text-muted); font-size:11px;">(${kb} KB)</span></div>
                          <div style="font-size:10.5px; color:var(--text-muted);">${esc(dt)}</div>
                        </div>
                        <button type="button" class="btn btn-xs" data-restore-snap="${esc(b.filename)}">Restore</button>
                      </div>`;
                  })
                  .join("")
              : `<div style="font-size:12px; color:var(--text-muted);">No snapshots yet — click "+ Snapshot Now" to save one.</div>`
          }
        </div>
      </div>

      <div class="panel-card">
        <div class="panel-card-header"><h3>Test Data &amp; Campaign Backups</h3></div>
        <div style="display:flex; gap:7px; flex-wrap:wrap; margin-bottom:10px;">
          <button id="btn-dm-fill-test" class="btn btn-primary btn-xs" type="button">Fill with Default Test Data</button>
          <button id="btn-dm-reset-empty" class="btn btn-danger-ghost btn-xs" type="button">Reset to Empty Table</button>
        </div>
        <div style="display:flex; gap:7px; flex-wrap:wrap; padding-top:8px; border-top:1px solid var(--border);">
          <button id="btn-dm-export-camp" class="btn btn-xs" type="button">Export Backup (.json)</button>
          <label class="btn btn-xs" style="cursor:pointer;">
            Import Backup (.json)
            <input id="input-dm-import-camp" type="file" accept=".json" class="hidden" />
          </label>
        </div>
      </div>
    `
      : "";

    container.innerHTML = prefsHtml + dmHtml;

    // Shared Controls, Theme, Low Detail, Pinning & Leave Table (DM + Players)
    container.querySelector("#btn-controls-prefs")?.addEventListener("click", () => this.ctx.mapCtrl?.openControlsModal());
    container.querySelector("#btn-theme-toggle")?.addEventListener("click", () => this.ctx.toggleTheme?.());
    container.querySelector("#btn-low-detail-toggle")?.addEventListener("click", () => {
      const next = !Boolean(this.ctx.getLowDetail?.());
      this.ctx.setLowDetail?.(next);
      this.ctx.showToast(
        next
          ? "Low Detail Mode ON — blur, shadows, fog texture & Retina DPR disabled to save CPU/battery."
          : "Low Detail Mode OFF — full visual detail restored.",
        "info"
      );
    });
    container.querySelectorAll("[data-pin-toggle]").forEach((btn) => {
      btn.addEventListener("click", () => this.ctx.togglePinRailId?.(btn.dataset.pinToggle));
    });
    container.querySelector("#btn-sync-now")?.addEventListener("click", () => {
      this.ctx.syncNow?.();
      this.ctx.showToast("Syncing table with host...", "info");
    });
    container.querySelector("#btn-leave-seat")?.addEventListener("click", () => this.ctx.leaveTable?.());

    if (!isDM) return;

    container.querySelector("#btn-dm-check-update")?.addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      btn.textContent = "Checking...";
      try {
        await this.ctx.checkForUpdates?.(true);
      } finally {
        btn.disabled = false;
        btn.textContent = "Check for Updates";
      }
    });

    container.querySelectorAll("[data-setting-bool]").forEach((el) => {
      el.addEventListener("change", () => this.ctx.sendAction("update_settings", { [el.dataset.settingBool]: el.checked }));
    });
    container.querySelector("#dm-enemy-hp-mode")?.addEventListener("change", (e) => {
      this.ctx.sendAction("set_all_enemy_hp_bars", { mode: e.target.value, clear_overrides: true });
    });
    container.querySelector("#btn-dm-snap-now")?.addEventListener("click", async () => {
      const res = await this.ctx.sendAction("create_backup_now", { reason: "manual" });
      if (res?.ok) this.ctx.showToast("Backup snapshot saved!", "success");
    });
    container.querySelectorAll("[data-restore-snap]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const fname = btn.dataset.restoreSnap;
        this.ctx.openModal(
          "Restore Backup Snapshot?",
          `<p style="color:var(--text-secondary); margin-top:0;">Restore <strong class="mono">${esc(fname)}</strong>? A safety snapshot of your current campaign will be taken first.</p>
           <div style="display:flex; justify-content:flex-end; gap:8px;">
             <button type="button" class="btn" id="modal-cancel">Cancel</button>
             <button type="button" class="btn btn-primary" id="btn-confirm-restore">Restore Snapshot</button>
           </div>`,
          (root) => {
            root.querySelector("#modal-cancel").addEventListener("click", () => this.ctx.closeModal());
            root.querySelector("#btn-confirm-restore").addEventListener("click", async () => {
              const res = await this.ctx.sendAction("restore_backup", { filename: fname });
              this.ctx.closeModal();
              if (res?.ok) this.ctx.showToast("Campaign restored from snapshot!", "success");
            });
          }
        );
      });
    });
    container.querySelector("#btn-dm-copy-url")?.addEventListener("click", async () => {
      const ok = await copyText(joinUrl);
      this.ctx.showToast(ok ? "Wi-Fi URL copied!" : "Copy failed — select and copy the URL manually.", ok ? "success" : "error");
    });
    container.querySelector("#btn-dm-save-name")?.addEventListener("click", () => { this.ctx.sendAction("update_settings", { campaign_name: container.querySelector("#dm-camp-name").value.trim() || "Tabletop Campaign" }); this.ctx.showToast("Saved title.", "success"); });
    container.querySelector("#btn-dm-save-pin")?.addEventListener("click", async () => {
      const val = container.querySelector("#dm-pin-edit").value.trim();
      if (!/^[0-9]{1,6}$/.test(val)) {
        this.ctx.showToast("DM PIN must be 1 to 6 digits (numbers only).", "warning");
        return;
      }
      const res = await this.ctx.sendAction("update_settings", { dm_pin: val });
      if (res?.ok) this.ctx.showToast("DM PIN updated.", "success");
    });
    container.querySelector("#btn-dm-save-maxp")?.addEventListener("click", () => {
      const val = Math.max(1, Math.min(20, Number(container.querySelector("#dm-max-players").value) || 10));
      this.ctx.sendAction("update_settings", { max_players: val });
      this.ctx.showToast(`Max players set to ${val}.`, "success");
    });

    container.querySelector("#btn-dm-fill-test")?.addEventListener("click", async () => {
      const res = await this.ctx.sendAction("populate_test_data");
      if (res?.ok) this.ctx.showToast("Populated demo party, enemies, chests, Bag of Holding & Initiative!", "success");
    });
    container.querySelector("#btn-dm-reset-empty")?.addEventListener("click", () => {
      this.ctx.openModal(
        "Reset Campaign?",
        `<p style="color:var(--text-secondary); margin-top:0;">Clears active players &amp; custom tokens back to a clean starter table (Saved Characters stay safe).</p>
         <div style="display:flex; justify-content:flex-end; gap:8px;">
           <button type="button" class="btn" id="modal-cancel">Cancel</button>
           <button type="button" class="btn btn-enemy" id="btn-confirm-reset">Reset</button>
         </div>`,
        (root) => {
          root.querySelector("#modal-cancel").addEventListener("click", () => this.ctx.closeModal());
          root.querySelector("#btn-confirm-reset").addEventListener("click", async () => {
            await this.ctx.sendAction("reset_campaign");
            this.ctx.closeModal();
            this.ctx.showToast("Campaign reset.", "info");
          });
        }
      );
    });

    container.querySelector("#btn-dm-export-camp")?.addEventListener("click", async () => {
      try {
        const res = await fetch("/api/campaign/export", { headers: { "X-DM-Token": this.ctx.getAuth().token } });
        if (!res.ok) throw new Error("Export failed");
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "dnd-campaign-backup.json";
        a.click();
        URL.revokeObjectURL(url);
      } catch (err) {
        this.ctx.showToast(err.message, "error");
      }
    });

    container.querySelector("#input-dm-import-camp")?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const res = await fetch("/api/campaign/import", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-DM-Token": this.ctx.getAuth().token },
          body: await file.text(),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Import failed");
        this.ctx.showToast("Campaign backup imported!", "success");
      } catch (err) {
        this.ctx.showToast(err.message, "error");
      }
    });
  }

  openDelegateTokensModal(playerId) {
    const state = this.ctx.getState();
    const player = (state.players || []).find((p) => p.id === playerId);
    if (!player) return;

    const currentSet = new Set(player.permissions?.controlled_token_ids || []);
    const activeTokens = (state.tokens || []).filter((t) => t.map_id === state.active_map_id && t.owner_player_id !== playerId);

    const listHtml = activeTokens.length
      ? activeTokens
          .map(
            (t) => `
          <label class="setting-row" style="cursor:pointer;">
            <div style="display:flex; align-items:center; gap:8px;">
              <span class="badge ${t.faction === "enemy" ? "badge-enemy" : "badge-ally"}">${esc(t.faction)}</span>
              <strong>${esc(t.name)}</strong>
              <span style="font-size:11.5px; color:var(--text-muted);">(${esc(t.size)})</span>
            </div>
            <input type="checkbox" data-del-tok="${esc(t.id)}" ${currentSet.has(t.id) ? "checked" : ""} />
          </label>`
          )
          .join("")
      : `<div style="color:var(--text-muted); padding:8px 0;">No other tokens on the active map.</div>`;

    this.ctx.openModal(
      `Extra Token Control — ${player.sheet?.character_name || player.name}`,
      `<p style="color:var(--text-secondary); margin-top:0; font-size:12.5px;">Allow this player to move extra allies, pets, or absent party members.</p>
       <div style="max-height:260px; overflow-y:auto;">${listHtml}</div>
       <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:12px;">
         <button type="button" class="btn" id="modal-cancel">Cancel</button>
         <button type="button" class="btn btn-primary" id="btn-save-delegate">Save</button>
       </div>`,
      (root) => {
        root.querySelector("#modal-cancel").addEventListener("click", () => this.ctx.closeModal());
        root.querySelector("#btn-save-delegate").addEventListener("click", async () => {
          const ids = Array.from(root.querySelectorAll("[data-del-tok]:checked")).map((el) => el.dataset.delTok);
          await this.ctx.sendAction("update_player_permissions", { player_id: playerId, permissions: { controlled_token_ids: ids } });
          this.ctx.closeModal();
        });
      }
    );
  }
}
