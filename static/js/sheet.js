/** Side-Panel Character Sheet Controller (Tracker-First D&D 5e + Saved Characters Library) */

import { CONDITIONS, SKILL_DEFS, abilityMod, esc, fmtMod } from "./utils.js";

export class CharacterSheetController {
  constructor(ctx) {
    this.ctx = ctx;
    this.selectedPlayerId = null;
    this.subtab = "vitals"; // "vitals" | "abilities" | "spells" | "notes"
  }

  setTargetPlayer(playerId) {
    if (playerId) this.selectedPlayerId = playerId;
  }

  setSubtab(tab) {
    if (tab) this.subtab = tab;
  }

  getTargetPlayer() {
    const state = this.ctx.getState();
    if (!state) return null;
    const players = state.players || [];
    if (players.length === 0) return null;
    const isDM = state.viewer?.role === "dm";
    const canManageAll = isDM || Boolean(state.viewer?.is_active_encounter_owner);
    if (!canManageAll && !this.selectedPlayerId) {
      this.selectedPlayerId = state.viewer?.player_id;
    }
    let target = players.find((p) => p.id === this.selectedPlayerId);
    if (!target) {
      target = canManageAll ? players[0] : players.find((p) => p.id === state.viewer?.player_id) || players[0];
      this.selectedPlayerId = target?.id || null;
    }
    return target;
  }

  render(container) {
    const state = this.ctx.getState();
    if (!state || !container) return;

    const activeEl = document.activeElement;
    if (activeEl && container.contains(activeEl) && ["INPUT", "TEXTAREA"].includes(activeEl.tagName)) {
      return;
    }

    const isDM = state.viewer?.role === "dm";
    const canManageAll = isDM || Boolean(state.viewer?.is_active_encounter_owner);
    const players = state.players || [];

    if (players.length === 0) {
      container.innerHTML = `
        <div class="panel-card" style="text-align:center; padding:26px;">
          <h3 style="margin-bottom:6px;">No Players Seated Yet</h3>
          <p style="color:var(--text-secondary); margin:0 0 14px;">
            Players can join via your Wi-Fi URL, or you can populate the default demo party to test right away.
          </p>
          ${
            isDM
              ? `<div style="display:flex; gap:8px; justify-content:center; flex-wrap:wrap;">
                  <button id="btn-sheet-fill-demo" class="btn btn-primary btn-sm" type="button">Fill with Test Data</button>
                  <button id="btn-sheet-add-player" class="btn btn-sm" type="button">+ Add Player Seat</button>
                </div>`
              : ""
          }
        </div>
      `;
      container.querySelector("#btn-sheet-fill-demo")?.addEventListener("click", () => {
        this.ctx.sendAction("populate_test_data");
      });
      container.querySelector("#btn-sheet-add-player")?.addEventListener("click", () => {
        this.ctx.openAddPlayerModal();
      });
      return;
    }

    const player = this.getTargetPlayer();
    if (!player) return;

    const isOwn = !isDM && player.id === state.viewer?.player_id;
    const canEdit = canManageAll || (isOwn && !player.is_readonly);
    const sheetHidden = !!player.sheet_hidden && !canManageAll;
    const dis = canEdit ? "" : "disabled";

    const playerSwitcherOpts = players
      .map(
        (p) =>
          `<option value="${esc(p.id)}" ${p.id === player.id ? "selected" : ""}>${esc(p.sheet?.character_name || p.name)} (${esc(p.name)})${p.connected ? " ●" : ""}</option>`
      )
      .join("");

    if (sheetHidden) {
      container.innerHTML = `
        <div style="display:flex; align-items:center; gap:8px;">
          <select id="sheet-player-select" class="select select-sm" data-model-bound="1" style="flex:1;">${playerSwitcherOpts}</select>
        </div>
        <div class="panel-card" style="text-align:center; padding:28px;">
          <h3>Sheet Private</h3>
          <p style="color:var(--text-secondary); margin:6px 0 0;">The DM has hidden other players' character sheets.</p>
        </div>
      `;
      container.querySelector("#sheet-player-select")?.addEventListener("change", (e) => {
        this.selectedPlayerId = e.target.value;
        this.render(container);
      });
      return;
    }

    const s = player.sheet;
    const profBonus = Number(s.proficiency_bonus ?? 2);
    const hpPct = Math.max(0, Math.min(100, (Number(s.hp || 0) / Math.max(1, Number(s.max_hp || 1))) * 100));
    const tempPct = Math.max(0, Math.min(40, (Number(s.temp_hp || 0) / Math.max(1, Number(s.max_hp || 1))) * 100));
    const hpBarColor = hpPct > 50 ? "#22c55e" : hpPct > 25 ? "#f59e0b" : "#ef4444";

    let bodyHtml = "";

    if (this.subtab === "vitals") {
      const attacks = s.attacks || [];
      const attacksHtml = attacks
        .map(
          (atk) => `
          <div style="display:grid; grid-template-columns:1.3fr 0.6fr 1fr auto; gap:5px; margin-bottom:5px; align-items:center;">
            <input class="input input-sm" data-atk-field="name" data-atk-id="${esc(atk.id)}" value="${esc(atk.name)}" placeholder="Weapon" ${dis} />
            <input class="input input-sm mono" data-atk-field="bonus" data-atk-id="${esc(atk.id)}" value="${esc(atk.bonus)}" placeholder="+5" ${dis} />
            <input class="input input-sm mono" data-atk-field="damage" data-atk-id="${esc(atk.id)}" value="${esc(atk.damage)}" placeholder="1d8+3" ${dis} />
            ${canEdit ? `<button type="button" class="btn btn-ghost btn-xs" data-atk-del="${esc(atk.id)}">✕</button>` : ""}
          </div>
        `
        )
        .join("");

      const activeConds = new Set(s.conditions || []);
      const condsHtml = CONDITIONS.map(
        (c) => `<button type="button" class="cond-chip ${activeConds.has(c) ? "active" : ""}" data-sheet-cond="${esc(c)}" ${dis}>${esc(c)}</button>`
      ).join("");

      const ds = s.death_saves || { successes: 0, failures: 0 };
      const dsPass = [1, 2, 3]
        .map((i) => `<button type="button" class="prof-pip ${ds.successes >= i ? "prof-1" : ""}" data-ds-type="successes" data-ds-val="${i}" ${dis}>${ds.successes >= i ? "✓" : ""}</button>`)
        .join("");
      const dsFail = [1, 2, 3]
        .map((i) => `<button type="button" class="prof-pip" style="${ds.failures >= i ? "background:#dc2626;border-color:#dc2626;color:#fff;" : ""}" data-ds-type="failures" data-ds-val="${i}" ${dis}>${ds.failures >= i ? "✕" : ""}</button>`)
        .join("");

      bodyHtml = `
        <!-- Identity Compact -->
        <div class="panel-card">
          <div class="form-row" style="margin-bottom:8px;">
            <div>
              <label class="field-label">Character Name</label>
              <input class="input input-sm" style="width:100%; font-weight:700;" data-sheet-field="character_name" value="${esc(s.character_name)}" ${dis} />
            </div>
            <div>
              <label class="field-label">Class</label>
              <input class="input input-sm" style="width:100%;" data-sheet-field="class_name" value="${esc(s.class_name)}" ${dis} />
            </div>
          </div>
          <div style="display:grid; grid-template-columns:1fr 68px 1fr; gap:8px;">
            <div>
              <label class="field-label">Race</label>
              <input class="input input-sm" style="width:100%;" data-sheet-field="race" value="${esc(s.race)}" ${dis} />
            </div>
            <div>
              <label class="field-label">Lvl</label>
              <input class="input input-sm mono" type="number" min="1" style="width:100%;" data-sheet-field="level" value="${s.level ?? 1}" ${dis} />
            </div>
            <div>
              <label class="field-label">Hit Dice</label>
              <input class="input input-sm mono" style="width:100%;" data-sheet-field="hit_dice" value="${esc(s.hit_dice || "1d8")}" ${dis} />
            </div>
          </div>
        </div>

        <!-- HP, Bonus HP & Vitals -->
        <div class="panel-card">
          <div class="vitals-row">
            <div class="vital-stat">
              <label class="field-label">AC</label>
              <input type="number" data-sheet-field="ac" value="${s.ac ?? 10}" ${dis} />
            </div>
            <div class="vital-stat">
              <label class="field-label">Init</label>
              <input type="number" data-sheet-field="initiative_bonus" value="${s.initiative_bonus ?? 0}" ${dis} />
            </div>
            <div class="vital-stat">
              <label class="field-label">Speed</label>
              <input type="text" data-sheet-field="speed" value="${esc(s.speed || "30 ft")}" ${dis} />
            </div>
            <div class="vital-stat">
              <label class="field-label">Prof</label>
              <input type="number" data-sheet-field="proficiency_bonus" value="${s.proficiency_bonus ?? 2}" ${dis} />
            </div>
          </div>

          <div class="hp-panel">
            <div class="hp-numbers">
              <div class="hp-box">
                <label class="field-label">HP</label>
                <input id="sheet-hp-input" type="number" min="0" value="${s.hp ?? 0}" ${dis} />
              </div>
              <div class="hp-box">
                <label class="field-label">Max HP</label>
                <input id="sheet-maxhp-input" type="number" min="1" value="${s.max_hp ?? 1}" ${dis} />
              </div>
              <div class="hp-box temp-box">
                <label class="field-label" style="color:var(--ally-text);">Bonus HP</label>
                <input id="sheet-temphp-input" type="number" min="0" value="${s.temp_hp ?? 0}" ${dis} />
              </div>
            </div>
            <div class="hp-bar-track">
              <div class="hp-bar-fill" style="width:${hpPct}%; background:${hpBarColor};"></div>
              <div class="hp-bar-temp" style="width:${tempPct}%;"></div>
            </div>
            ${
              canEdit
                ? `<div class="hp-quick-controls">
                    <input id="quick-hp-amt" class="input input-sm mono" type="number" min="1" value="5" style="width:58px; text-align:center;" />
                    <button id="btn-quick-dmg" class="btn btn-enemy btn-xs" type="button">Damage</button>
                    <button id="btn-quick-heal" class="btn btn-success btn-xs" type="button">Heal</button>
                    <button id="btn-quick-temp" class="btn btn-ally btn-xs" type="button">Set Bonus</button>
                  </div>`
                : ""
            }
          </div>

          <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px; font-size:12px;">
            <label class="switch">
              <input type="checkbox" data-sheet-bool="inspiration" ${s.inspiration ? "checked" : ""} ${dis} />
              <span>Inspiration</span>
            </label>
            <div style="display:flex; align-items:center; gap:8px;">
              <span style="color:var(--text-muted);">Death Saves:</span>
              <span style="display:inline-flex; gap:3px;">${dsPass}</span>
              <span style="display:inline-flex; gap:3px;">${dsFail}</span>
            </div>
          </div>
        </div>

        <!-- Attacks -->
        <div class="panel-card">
          <div class="panel-card-header">
            <h3>Attacks &amp; Actions</h3>
            ${canEdit ? `<button id="btn-add-attack" class="btn btn-xs" type="button">+ Add</button>` : ""}
          </div>
          ${attacksHtml || `<div style="color:var(--text-muted); font-size:12px;">No attacks added yet.</div>`}
        </div>

        <!-- Conditions -->
        <div class="panel-card">
          <div class="panel-card-header">
            <h3>Conditions</h3>
            <span style="font-size:11px; color:var(--text-muted);">Syncs to map</span>
          </div>
          <div class="condition-chips">${condsHtml}</div>
        </div>
      `;
    } else if (this.subtab === "abilities") {
      const abLabels = [["str", "STR"], ["dex", "DEX"], ["con", "CON"], ["int", "INT"], ["wis", "WIS"], ["cha", "CHA"]];
      const abilitiesHtml = abLabels
        .map(([key, label]) => {
          const ab = (s.abilities && s.abilities[key]) || { score: 10, save_prof: false };
          const mod = abilityMod(ab.score, ab.mod_override);
          const saveTotal = mod + (ab.save_prof ? profBonus : 0);
          return `
            <div class="ability-card">
              <div style="font-size:10.5px; font-weight:700; color:var(--text-muted);">${label}</div>
              <div class="ability-mod" data-roll-ability="${key}" title="Click to roll ${label}">${fmtMod(mod)}</div>
              <input class="input ability-score-input" type="number" data-ab-score="${key}" value="${ab.score ?? 10}" ${dis} />
              <div style="margin-top:5px; display:flex; align-items:center; justify-content:center; gap:4px; font-size:11px; color:var(--text-secondary);">
                <button type="button" class="prof-pip ${ab.save_prof ? "prof-1" : ""}" data-ab-save="${key}" ${dis}>${ab.save_prof ? "✓" : ""}</button>
                <span data-roll-save="${key}" style="cursor:pointer;">Save ${fmtMod(saveTotal)}</span>
              </div>
            </div>
          `;
        })
        .join("");

      const skillsHtml = SKILL_DEFS.map(([key, label, abKey]) => {
        const sk = (s.skills && s.skills[key]) || { prof: 0, override: null };
        const ab = (s.abilities && s.abilities[abKey]) || { score: 10 };
        const baseMod = abilityMod(ab.score, ab.mod_override);
        const profLevel = Number(sk.prof || 0);
        const total =
          sk.override !== null && sk.override !== undefined && sk.override !== ""
            ? Number(sk.override)
            : baseMod + profLevel * profBonus;
        return `
          <div class="skill-row">
            <div style="display:flex; align-items:center; gap:7px; min-width:0;">
              <button type="button" class="prof-pip ${profLevel === 1 ? "prof-1" : profLevel === 2 ? "prof-2" : ""}" data-skill-prof="${key}" ${dis}>
                ${profLevel === 1 ? "✓" : profLevel === 2 ? "★" : ""}
              </button>
              <span style="cursor:pointer;" data-roll-skill="${key}" data-skill-label="${esc(label)}" data-skill-mod="${total}">
                ${esc(label)} <span style="color:var(--text-muted); font-size:11px;">(${abKey.toUpperCase()})</span>
              </span>
            </div>
            <span class="mono" style="font-weight:700; cursor:pointer;" data-roll-skill="${key}" data-skill-label="${esc(label)}" data-skill-mod="${total}">${fmtMod(total)}</span>
          </div>
        `;
      }).join("");

      bodyHtml = `
        <div class="panel-card">
          <div class="panel-card-header">
            <h3>Abilities &amp; Saving Throws</h3>
            <span style="font-size:11px; color:var(--text-muted);">Click modifier to roll</span>
          </div>
          <div class="ability-grid">${abilitiesHtml}</div>
        </div>
        <div class="panel-card">
          <div class="panel-card-header">
            <h3>Skills</h3>
            <span style="font-size:11px; color:var(--text-muted);">✓ Prof · ★ Expertise</span>
          </div>
          <div class="skill-list">${skillsHtml}</div>
        </div>
      `;
    } else if (this.subtab === "spells") {
      const slots = s.spellcasting?.slots || {};
      const spellSlotsHtml = [1, 2, 3, 4, 5, 6, 7, 8, 9]
        .map((lvl) => {
          const sl = slots[String(lvl)] || { max: 0, used: 0 };
          const maxN = Math.max(0, Number(sl.max || 0));
          const usedN = Math.max(0, Number(sl.used || 0));
          const avail = Math.max(0, maxN - usedN);
          let pips = "";
          for (let i = 0; i < Math.min(maxN, 12); i++) {
            const isUsed = i >= avail;
            pips += `<button type="button" class="slot-pip ${isUsed ? "used" : ""}" data-slot-toggle="${lvl}" ${dis}></button>`;
          }
          return `
            <div class="spell-slot-row">
              <span class="mono" style="font-weight:700; width:42px; font-size:12px;">Lvl ${lvl}</span>
              <div class="slot-pips">${pips || `<span style="color:var(--text-muted); font-size:11.5px;">—</span>`}</div>
              <div style="display:flex; align-items:center; gap:5px; font-size:11.5px;">
                <span class="mono" style="color:var(--text-secondary);">${avail}/${maxN}</span>
                <input class="input input-sm mono" type="number" min="0" max="12" style="width:46px; text-align:center;" data-slot-max="${lvl}" value="${maxN}" ${dis} />
              </div>
            </div>
          `;
        })
        .join("");

      const spells = s.spellcasting?.spells || [];
      const spellsHtml = spells.length
        ? spells
            .map(
              (sp) => `
            <div class="item-card">
              <div class="item-top">
                <div style="display:flex; align-items:center; gap:6px;">
                  <input type="checkbox" data-spell-prep="${esc(sp.id)}" ${sp.prepared ? "checked" : ""} ${dis} />
                  <strong>${esc(sp.name)}</strong>
                  <span class="badge">${sp.level == 0 ? "Cantrip" : `Lvl ${sp.level}`}</span>
                </div>
                ${canEdit ? `<button type="button" class="btn btn-ghost btn-xs" data-spell-del="${esc(sp.id)}">✕</button>` : ""}
              </div>
              ${sp.notes ? `<div style="font-size:12px; color:var(--text-secondary);">${esc(sp.notes)}</div>` : ""}
            </div>
          `
            )
            .join("")
        : `<div style="color:var(--text-muted); font-size:12px;">No spells listed yet.</div>`;

      bodyHtml = `
        <div class="panel-card">
          <div class="panel-card-header">
            <h3>Spell Slots</h3>
            <span style="font-size:11px; color:var(--text-muted);">Click boxes to expend</span>
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:8px; margin-bottom:10px;">
            <div>
              <label class="field-label">Ability</label>
              <select class="select select-sm" style="width:100%;" data-sc-field="ability" ${dis}>
                ${["int", "wis", "cha"].map((a) => `<option value="${a}" ${(s.spellcasting?.ability || "int") === a ? "selected" : ""}>${a.toUpperCase()}</option>`).join("")}
              </select>
            </div>
            <div>
              <label class="field-label">Save DC</label>
              <input class="input input-sm mono" style="width:100%;" data-sc-field="save_dc" value="${esc(s.spellcasting?.save_dc ?? "")}" placeholder="15" ${dis} />
            </div>
            <div>
              <label class="field-label">Spell Atk</label>
              <input class="input input-sm mono" style="width:100%;" data-sc-field="attack_bonus" value="${esc(s.spellcasting?.attack_bonus ?? "")}" placeholder="+7" ${dis} />
            </div>
          </div>
          ${spellSlotsHtml}
        </div>

        <div class="panel-card">
          <div class="panel-card-header">
            <h3>Spells Prepared / Known</h3>
            ${canEdit ? `<button id="btn-add-spell" class="btn btn-xs" type="button">+ Add Spell</button>` : ""}
          </div>
          ${spellsHtml}
        </div>
      `;
    } else {
      const cur = s.currency || { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 };
      bodyHtml = `
        <div class="panel-card">
          <div class="panel-card-header"><h3>Coin Purse</h3></div>
          <div style="display:grid; grid-template-columns:repeat(5, 1fr); gap:6px;">
            ${["cp", "sp", "ep", "gp", "pp"]
              .map(
                (coin) => `
                <div style="text-align:center;">
                  <label class="field-label">${coin.toUpperCase()}</label>
                  <input class="input input-sm mono" type="number" min="0" style="width:100%; text-align:center;" data-coin="${coin}" value="${cur[coin] ?? 0}" ${dis} />
                </div>`
              )
              .join("")}
          </div>
        </div>

        <div class="panel-card">
          <div class="form-stack">
            <div>
              <label class="field-label">Features &amp; Traits</label>
              <textarea class="textarea" rows="4" data-sheet-field="features" ${dis}>${esc(s.features || "")}</textarea>
            </div>
            <div>
              <label class="field-label">Proficiencies &amp; Languages</label>
              <textarea class="textarea" rows="2" data-sheet-field="proficiencies" ${dis}>${esc(s.proficiencies || "")}</textarea>
            </div>
            <div>
              <label class="field-label">Session Notes</label>
              <textarea class="textarea" rows="4" data-sheet-field="notes" ${dis}>${esc(s.notes || "")}</textarea>
            </div>
          </div>
        </div>
      `;
    }

    container.innerHTML = `
      <!-- Character Picker & Save Controls -->
      <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
        <select id="sheet-player-select" class="select select-sm" data-model-bound="1" style="flex:1; min-width:150px;">${playerSwitcherOpts}</select>
        ${canEdit ? `<button id="btn-sheet-long-rest" class="btn btn-xs" type="button" title="Restore HP & Spell Slots">Long Rest</button>` : ""}
        <button id="btn-save-char-lib" class="btn btn-primary btn-xs" type="button">Save</button>
        <button id="btn-open-char-lib" class="btn btn-xs" type="button">Saved / Import</button>
      </div>
      ${!canEdit && isOwn ? `<div style="display:flex; justify-content:space-between; align-items:center; padding:6px 10px; border-radius:8px; background:var(--warning-soft); font-size:12px;"><span>Sheet locked by DM</span><button id="btn-ask-unlock-sheet" class="btn btn-xs btn-primary" type="button">Ask DM to Unlock</button></div>` : ""}

      <!-- Clean Sub-tabs -->
      <div class="subtabs">
        <button type="button" class="subtab ${this.subtab === "vitals" ? "active" : ""}" data-sheet-sub="vitals">Combat &amp; HP</button>
        <button type="button" class="subtab ${this.subtab === "abilities" ? "active" : ""}" data-sheet-sub="abilities">Stats &amp; Skills</button>
        <button type="button" class="subtab ${this.subtab === "spells" ? "active" : ""}" data-sheet-sub="spells">Spell Slots</button>
        <button type="button" class="subtab ${this.subtab === "notes" ? "active" : ""}" data-sheet-sub="notes">Coins &amp; Notes</button>
      </div>

      ${bodyHtml}
    `;

    this._bindEvents(container, player, canEdit);
  }

  _commitSheet(player, mutator) {
    const copy = structuredClone(player.sheet);
    mutator(copy);
    this.ctx.sendAction("update_sheet", { player_id: player.id, sheet: copy });
  }

  _bindEvents(container, player, canEdit) {
    container.querySelector("#sheet-player-select")?.addEventListener("change", (e) => {
      this.selectedPlayerId = e.target.value;
      this.render(container);
    });

    container.querySelectorAll("[data-sheet-sub]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.subtab = btn.dataset.sheetSub;
        this.render(container);
      });
    });

    container.querySelector("#btn-save-char-lib")?.addEventListener("click", async () => {
      const res = await this.ctx.sendAction("save_character", { player_id: player.id, sheet: player.sheet });
      if (res?.ok) this.ctx.showToast(`Saved "${player.sheet.character_name}" to Saved Characters!`, "success");
    });

    container.querySelector("#btn-open-char-lib")?.addEventListener("click", () => {
      this.openSavedCharactersModal(player, canEdit);
    });

    container.querySelector("#btn-ask-unlock-sheet")?.addEventListener("click", () => {
      this.ctx.sendAction("request_approval", {
        action_type: "update_player_permissions",
        summary: `Unlock character sheet editing for ${player.sheet.character_name}`,
        payload: { player_id: player.id, permissions: { can_edit_sheet: true } },
      });
      this.ctx.showToast("Sent unlock request to DM!", "info");
    });

    // Click-to-roll abilities, saves, skills
    container.querySelectorAll("[data-roll-ability]").forEach((el) => {
      el.addEventListener("click", () => {
        const key = el.dataset.rollAbility;
        const ab = player.sheet.abilities?.[key] || { score: 10 };
        const mod = abilityMod(ab.score, ab.mod_override);
        this.ctx.sendAction("roll_dice", {
          source: "digital",
          expression: `1d20${mod >= 0 ? `+${mod}` : mod}`,
          label: `${key.toUpperCase()} Check`,
        });
        this.ctx.showToast(`Rolled ${key.toUpperCase()} check — see Dice panel`, "info");
      });
    });

    container.querySelectorAll("[data-roll-save]").forEach((el) => {
      el.addEventListener("click", () => {
        const key = el.dataset.rollSave;
        const ab = player.sheet.abilities?.[key] || { score: 10 };
        const prof = Number(player.sheet.proficiency_bonus || 2);
        const mod = abilityMod(ab.score, ab.mod_override) + (ab.save_prof ? prof : 0);
        this.ctx.sendAction("roll_dice", {
          source: "digital",
          expression: `1d20${mod >= 0 ? `+${mod}` : mod}`,
          label: `${key.toUpperCase()} Save`,
        });
        this.ctx.showToast(`Rolled ${key.toUpperCase()} save — see Dice panel`, "info");
      });
    });

    container.querySelectorAll("[data-roll-skill]").forEach((el) => {
      el.addEventListener("click", () => {
        const mod = Number(el.dataset.skillMod || 0);
        this.ctx.sendAction("roll_dice", {
          source: "digital",
          expression: `1d20${mod >= 0 ? `+${mod}` : mod}`,
          label: `${el.dataset.skillLabel}`,
        });
        this.ctx.showToast(`Rolled ${el.dataset.skillLabel} — see Dice panel`, "info");
      });
    });

    if (!canEdit) return;

    container.querySelector("#btn-sheet-long-rest")?.addEventListener("click", () => {
      this.ctx.sendAction("rest_character", { player_id: player.id, rest_type: "long" });
      this.ctx.showToast("Long Rest: HP & Spell Slots restored!", "success");
    });

    container.querySelector("#sheet-hp-input")?.addEventListener("change", (e) => {
      this._commitSheet(player, (s) => { s.hp = Math.max(0, Number(e.target.value) || 0); });
    });
    container.querySelector("#sheet-maxhp-input")?.addEventListener("change", (e) => {
      this._commitSheet(player, (s) => { s.max_hp = Math.max(1, Number(e.target.value) || 1); });
    });
    container.querySelector("#sheet-temphp-input")?.addEventListener("change", (e) => {
      this._commitSheet(player, (s) => { s.temp_hp = Math.max(0, Number(e.target.value) || 0); });
    });

    const getAmt = () => Math.max(0, Number(container.querySelector("#quick-hp-amt")?.value) || 0);
    container.querySelector("#btn-quick-dmg")?.addEventListener("click", () => {
      this.ctx.sendAction("quick_hp", { player_id: player.id, mode: "damage", amount: getAmt() });
    });
    container.querySelector("#btn-quick-heal")?.addEventListener("click", () => {
      this.ctx.sendAction("quick_hp", { player_id: player.id, mode: "heal", amount: getAmt() });
    });
    container.querySelector("#btn-quick-temp")?.addEventListener("click", () => {
      this.ctx.sendAction("quick_hp", { player_id: player.id, mode: "temp", amount: getAmt() });
    });

    container.querySelectorAll("[data-sheet-field]").forEach((el) => {
      el.addEventListener("change", () => {
        const f = el.dataset.sheetField;
        const val = el.type === "number" ? Number(el.value || 0) : el.value;
        this._commitSheet(player, (s) => { s[f] = val; });
      });
    });

    container.querySelectorAll("[data-sheet-bool]").forEach((el) => {
      el.addEventListener("change", () => {
        const f = el.dataset.sheetBool;
        this._commitSheet(player, (s) => { s[f] = el.checked; });
      });
    });

    container.querySelectorAll("[data-ab-score]").forEach((el) => {
      el.addEventListener("change", () => {
        const k = el.dataset.abScore;
        this._commitSheet(player, (s) => { s.abilities[k].score = Number(el.value || 10); });
      });
    });

    container.querySelectorAll("[data-ab-save]").forEach((el) => {
      el.addEventListener("click", () => {
        const k = el.dataset.abSave;
        this._commitSheet(player, (s) => { s.abilities[k].save_prof = !s.abilities[k].save_prof; });
      });
    });

    container.querySelectorAll("[data-skill-prof]").forEach((el) => {
      el.addEventListener("click", () => {
        const k = el.dataset.skillProf;
        this._commitSheet(player, (s) => { s.skills[k].prof = ((s.skills[k].prof || 0) + 1) % 3; });
      });
    });

    container.querySelectorAll("[data-ds-type]").forEach((el) => {
      el.addEventListener("click", () => {
        const type = el.dataset.dsType;
        const val = Number(el.dataset.dsVal);
        this._commitSheet(player, (s) => {
          s.death_saves[type] = s.death_saves[type] === val ? val - 1 : val;
        });
      });
    });

    container.querySelectorAll("[data-sheet-cond]").forEach((el) => {
      el.addEventListener("click", () => {
        const c = el.dataset.sheetCond;
        this._commitSheet(player, (s) => {
          const set = new Set(s.conditions || []);
          if (set.has(c)) set.delete(c);
          else set.add(c);
          s.conditions = Array.from(set);
        });
      });
    });

    container.querySelectorAll("[data-sc-field]").forEach((el) => {
      el.addEventListener("change", () => {
        this._commitSheet(player, (s) => { s.spellcasting[el.dataset.scField] = el.value; });
      });
    });

    container.querySelectorAll("[data-slot-max]").forEach((el) => {
      el.addEventListener("change", () => {
        const lvl = el.dataset.slotMax;
        const maxVal = Math.max(0, Math.min(12, Number(el.value) || 0));
        this._commitSheet(player, (s) => {
          s.spellcasting.slots[lvl].max = maxVal;
          s.spellcasting.slots[lvl].used = Math.min(s.spellcasting.slots[lvl].used, maxVal);
        });
      });
    });

    container.querySelectorAll("[data-slot-toggle]").forEach((el) => {
      el.addEventListener("click", () => {
        const lvl = el.dataset.slotToggle;
        const isUsed = el.classList.contains("used");
        this._commitSheet(player, (s) => {
          const sl = s.spellcasting.slots[lvl];
          sl.used = isUsed ? Math.max(0, (sl.used || 0) - 1) : Math.min(sl.max || 0, (sl.used || 0) + 1);
        });
      });
    });

    container.querySelector("#btn-add-spell")?.addEventListener("click", () => {
      const srdSpells = this.ctx.getCompendium?.()?.spells || [];
      this.ctx.openModal(
        "Add Spell (with 5e SRD Autofill)",
        `
        <form id="add-spell-form" class="form-stack">
          ${
            srdSpells.length
              ? `
                <div style="padding:9px; border-radius:9px; background:var(--bg-input); border:1px solid var(--border); display:flex; flex-direction:column; gap:6px;">
                  <label class="field-label" style="margin:0;">Autofill from 5e SRD Spellbook (${srdSpells.length} Spells)</label>
                  <input id="sp-srd-search" class="input input-sm" placeholder="Filter by spell name, level, or school..." />
                  <div style="display:flex; gap:6px;">
                    <select id="sp-srd-select" class="select select-sm" style="flex:1;">
                      <option value="">Choose a 5e SRD spell to autofill...</option>
                      ${srdSpells
                        .map(
                          (sp) =>
                            `<option value="${esc(sp.name)}">${esc(sp.name)} (${sp.level === 0 ? "Cantrip" : `Lvl ${sp.level}`} · ${esc(sp.school)})</option>`
                        )
                        .join("")}
                    </select>
                    <button type="button" class="btn btn-xs" id="btn-sp-srd-fill">Autofill</button>
                  </div>
                </div>
              `
              : ""
          }
          <div class="form-row">
            <div>
              <label class="field-label">Spell Name</label>
              <input id="sp-name" class="input" style="width:100%" placeholder="e.g. Fireball" required autofocus />
            </div>
            <div>
              <label class="field-label">Level (0 = Cantrip)</label>
              <input id="sp-lvl" class="input mono" type="number" min="0" max="9" value="1" style="width:100%" />
            </div>
          </div>
          <div>
            <label class="field-label">Notes (Editable)</label>
            <textarea id="sp-notes" class="textarea" rows="2" style="width:100%; min-height:56px;" placeholder="8d6 fire, 20ft sphere, DEX save"></textarea>
          </div>
          <div style="display:flex; justify-content:flex-end; gap:8px;">
            <button type="button" class="btn" id="modal-cancel">Cancel</button>
            <button type="submit" class="btn btn-primary">Add Spell</button>
          </div>
        </form>
        `,
        (root) => {
          const searchEl = root.querySelector("#sp-srd-search");
          const selEl = root.querySelector("#sp-srd-select");
          searchEl?.addEventListener("input", () => {
            const q = searchEl.value.trim().toLowerCase();
            const list = q
              ? srdSpells.filter(
                  (sp) =>
                    sp.name.toLowerCase().includes(q) ||
                    sp.school.toLowerCase().includes(q) ||
                    String(sp.level) === q
                )
              : srdSpells;
            selEl.innerHTML =
              `<option value="">Choose a 5e SRD spell to autofill...</option>` +
              list
                .map(
                  (sp) =>
                    `<option value="${esc(sp.name)}">${esc(sp.name)} (${sp.level === 0 ? "Cantrip" : `Lvl ${sp.level}`} · ${esc(sp.school)})</option>`
                )
                .join("");
          });
          const applyFill = () => {
            const sp = srdSpells.find((x) => x.name === selEl?.value);
            if (!sp) return;
            root.querySelector("#sp-name").value = sp.name;
            root.querySelector("#sp-lvl").value = sp.level;
            root.querySelector("#sp-notes").value = sp.notes || sp.summary || "";
          };
          root.querySelector("#btn-sp-srd-fill")?.addEventListener("click", applyFill);
          selEl?.addEventListener("change", applyFill);

          root.querySelector("#modal-cancel").addEventListener("click", () => this.ctx.closeModal());
          root.querySelector("#add-spell-form").addEventListener("submit", (e) => {
            e.preventDefault();
            const name = root.querySelector("#sp-name").value.trim();
            if (!name) return;
            this._commitSheet(player, (s) => {
              s.spellcasting.spells.push({
                id: "sp_" + Math.random().toString(36).slice(2, 9),
                name,
                level: Math.max(0, Math.min(9, Number(root.querySelector("#sp-lvl").value) || 0)),
                prepared: true,
                notes: root.querySelector("#sp-notes").value.trim(),
              });
            });
            this.ctx.closeModal();
          });
        }
      );
    });

    container.querySelectorAll("[data-spell-prep]").forEach((el) => {
      el.addEventListener("change", () => {
        this._commitSheet(player, (s) => {
          const sp = (s.spellcasting.spells || []).find((x) => x.id === el.dataset.spellPrep);
          if (sp) sp.prepared = el.checked;
        });
      });
    });

    container.querySelectorAll("[data-spell-del]").forEach((el) => {
      el.addEventListener("click", () => {
        this._commitSheet(player, (s) => {
          s.spellcasting.spells = (s.spellcasting.spells || []).filter((x) => x.id !== el.dataset.spellDel);
        });
      });
    });

    container.querySelector("#btn-add-attack")?.addEventListener("click", () => {
      this._commitSheet(player, (s) => {
        s.attacks = s.attacks || [];
        s.attacks.push({ id: "atk_" + Math.random().toString(36).slice(2, 9), name: "New Attack", bonus: "+3", damage: "1d6", notes: "" });
      });
    });

    container.querySelectorAll("[data-atk-field]").forEach((el) => {
      el.addEventListener("change", () => {
        this._commitSheet(player, (s) => {
          const a = (s.attacks || []).find((x) => x.id === el.dataset.atkId);
          if (a) a[el.dataset.atkField] = el.value;
        });
      });
    });

    container.querySelectorAll("[data-atk-del]").forEach((el) => {
      el.addEventListener("click", () => {
        this._commitSheet(player, (s) => {
          s.attacks = (s.attacks || []).filter((x) => x.id !== el.dataset.atkDel);
        });
      });
    });

    container.querySelectorAll("[data-coin]").forEach((el) => {
      el.addEventListener("change", () => {
        this._commitSheet(player, (s) => { s.currency[el.dataset.coin] = Math.max(0, Number(el.value) || 0); });
      });
    });
  }

  openSavedCharactersModal(player, canEdit) {
    const saved = this.ctx.getState()?.saved_characters || [];
    const listHtml = saved.length
      ? saved
          .map(
            (c) => `
          <div class="item-card">
            <div class="item-top">
              <div>
                <strong>${esc(c.name)}</strong>
                <div style="font-size:12px; color:var(--text-muted);">Lvl ${c.level} ${esc(c.class_name || "Adventurer")}${c.owner_name ? ` · ${esc(c.owner_name)}` : ""}</div>
              </div>
              <div class="item-actions">
                ${canEdit ? `<button class="btn btn-primary btn-xs" data-load-saved="${esc(c.id)}" type="button">Load</button>` : ""}
                <a class="btn btn-xs" href="/api/characters/${esc(c.id)}/export" download>Export</a>
                <button class="btn btn-danger-ghost btn-xs" data-del-saved="${esc(c.id)}" type="button">Delete</button>
              </div>
            </div>
          </div>
        `
          )
          .join("")
      : `<div style="color:var(--text-muted); padding:8px 0;">No saved characters yet. Click "Save" to keep your hero for future sessions.</div>`;

    this.ctx.openModal(
      "Saved Characters & Import",
      `
      <div class="form-stack">
        <div style="max-height:250px; overflow-y:auto;">${listHtml}</div>
        <div style="padding-top:10px; border-top:1px solid var(--border); display:flex; flex-direction:column; gap:10px;">
          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
            <div>
              <strong>Import Character (.json)</strong>
              <div style="font-size:12px; color:var(--text-muted);">Restore a previously exported character file.</div>
            </div>
            <label class="btn btn-sm" style="cursor:pointer;">
              Choose JSON
              <input id="input-import-char-json" type="file" accept=".json" class="hidden" />
            </label>
          </div>
          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; padding:10px; border-radius:10px; background:var(--bg-surface); border:1px solid var(--border-strong);">
            <div>
              <strong>Import D&amp;D 5e PDF Character Sheet</strong>
              <div style="font-size:12px; color:var(--text-muted);">Extracts stats, HP, AC, skills, spells, slots, weapons &amp; gear directly from D&amp;D Beyond / 5e PDFs.</div>
            </div>
            <label class="btn btn-primary btn-sm" style="cursor:pointer;">
              Import PDF
              <input id="input-import-char-pdf" type="file" accept=".pdf" class="hidden" />
            </label>
          </div>
        </div>
        <div style="display:flex; justify-content:flex-end;">
          <button type="button" class="btn" id="modal-cancel">Close</button>
        </div>
      </div>
      `,
      (root) => {
        root.querySelector("#modal-cancel").addEventListener("click", () => this.ctx.closeModal());
        root.querySelectorAll("[data-load-saved]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const res = await this.ctx.sendAction("load_saved_character", { saved_id: btn.dataset.loadSaved, player_id: player.id });
            if (res?.ok) {
              this.ctx.showToast("Character loaded!", "success");
              this.ctx.closeModal();
            }
          });
        });
        root.querySelectorAll("[data-del-saved]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const res = await this.ctx.sendAction("delete_saved_character", { saved_id: btn.dataset.delSaved });
            if (res?.ok) {
              this.ctx.showToast("Saved character deleted.", "info");
              this.ctx.closeModal();
            }
          });
        });
        root.querySelector("#input-import-char-json")?.addEventListener("change", async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          try {
            const parsed = JSON.parse(await file.text());
            const res = await fetch("/api/characters/import-json", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(parsed),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.detail || "Import failed");
            this.ctx.showToast(`Imported "${data.saved.name}"!`, "success");
            this.ctx.closeModal();
          } catch (err) {
            this.ctx.showToast(err.message, "error");
          }
        });
        root.querySelector("#input-import-char-pdf")?.addEventListener("change", async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          const fd = new FormData();
          fd.append("file", file);
          const headers = {};
          if (canEdit && player?.id) {
            fd.append("player_id", player.id);
            const auth = this.ctx.getAuth?.();
            if (auth?.role === "dm" && auth?.token) {
              headers["X-DM-Token"] = auth.token;
            } else if (auth?.token) {
              headers["X-Player-Token"] = auth.token;
            }
          }
          try {
            const res = await fetch("/api/characters/import-pdf", { method: "POST", headers, body: fd });
            const data = await res.json();
            if (!res.ok) throw new Error(data.detail || "PDF import failed");
            this.ctx.showToast(`Imported "${data.saved.name}" (Lvl ${data.saved.level} ${data.saved.class_name}) from PDF!`, "success");
            this.ctx.closeModal();
          } catch (err) {
            this.ctx.showToast(err.message, "error");
          }
        });
      }
    );
  }
}
