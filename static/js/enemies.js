/** DM Live Enemy Combat Tracker & 5e SRD Bestiary Autofill Controller:
 *  - Subtab 1 ("Live Tracker"): Track & edit HP, Temp HP, AC, Ability Scores, Attacks,
 *    Conditions, Traits & Notes for every active enemy/ally on the battle map, with 1-click
 *    SRD quick-spawn and attack rolling.
 *  - Subtab 2 ("Bestiary & Maker"): Search 45+ built-in 5e SRD monsters to autofill stats,
 *    tweak any field, save reusable enemy templates, or drag & drop straight onto the map.
 */

import { abilityMod, esc, fmtMod, renderShortName } from "./utils.js";

const ABILITIES = ["str", "dex", "con", "int", "wis", "cha"];
const ENEMY_CONDITIONS = [
  "On Fire",
  "Frozen",
  "Poisoned",
  "Bleeding",
  "Blinded",
  "Charmed",
  "Concentrating",
  "Frightened",
  "Grappled",
  "Incapacitated",
  "Invisible",
  "Paralyzed",
  "Petrified",
  "Prone",
  "Restrained",
  "Stunned",
  "Unconscious",
  "Blessed",
  "Hasted",
  "Cursed",
  "Slowed",
];

const CR_XP_TABLE = {
  "0": 10, "1/8": 25, "1/4": 50, "1/2": 100, "1": 200, "2": 450, "3": 700, "4": 1100,
  "5": 1800, "6": 2300, "7": 2900, "8": 3900, "9": 5000, "10": 5900, "11": 7200,
  "12": 8400, "13": 10000, "14": 11500, "15": 13000, "16": 15000, "17": 18000,
  "18": 20000, "19": 22000, "20": 25000, "21": 33000, "22": 41000, "23": 50000, "24": 62000, "25": 75000, "30": 155000,
};

const LEVEL_XP_THRESHOLDS = {
  1: [25, 50, 75, 100], 2: [50, 100, 150, 200], 3: [75, 150, 225, 400], 4: [125, 250, 375, 500],
  5: [250, 500, 750, 1100], 6: [300, 600, 900, 1400], 7: [350, 750, 1100, 1700], 8: [450, 900, 1400, 2100],
  9: [550, 1100, 1600, 2400], 10: [600, 1200, 1900, 2800], 11: [800, 1600, 2400, 3600], 12: [1000, 2000, 3000, 4500],
  13: [1100, 2200, 3400, 5100], 14: [1250, 2500, 3800, 5700], 15: [1400, 2800, 4300, 6400], 16: [1600, 3200, 4800, 7200],
  17: [2000, 3900, 5900, 8800], 18: [2100, 4200, 6300, 9500], 19: [2400, 4900, 7300, 10900], 20: [2800, 5700, 8500, 12700],
};

export function calcEncounterDifficulty(entries, players) {
  const levels = (players && players.length > 0 ? players.map((p) => Math.max(1, Math.min(20, Number(p.sheet?.level || 1)))) : [1, 1, 1, 1]);
  const partySize = levels.length;
  let easy = 0, medium = 0, hard = 0, deadly = 0;
  for (const l of levels) {
    const t = LEVEL_XP_THRESHOLDS[l] || LEVEL_XP_THRESHOLDS[1];
    easy += t[0]; medium += t[1]; hard += t[2]; deadly += t[3];
  }
  let rawXp = 0, totalMonsters = 0;
  for (const e of entries || []) {
    const qty = Math.max(1, Number(e.qty || 1));
    const cr = String(e.cr || "1/4").trim();
    rawXp += (CR_XP_TABLE[cr] ?? 50) * qty;
    totalMonsters += qty;
  }
  const multSteps = [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 4.0, 5.0];
  let idx = totalMonsters <= 1 ? 1 : totalMonsters === 2 ? 2 : totalMonsters <= 6 ? 3 : totalMonsters <= 10 ? 4 : totalMonsters <= 14 ? 5 : 6;
  if (partySize < 3) idx = Math.min(multSteps.length - 1, idx + 1);
  else if (partySize >= 6) idx = Math.max(0, idx - 1);
  const multiplier = totalMonsters > 0 ? multSteps[idx] : 1.0;
  const adjustedXp = Math.round(rawXp * multiplier);

  let rating = "Trivial";
  if (totalMonsters > 0 && adjustedXp >= deadly) rating = "Deadly";
  else if (totalMonsters > 0 && adjustedXp >= hard) rating = "Hard";
  else if (totalMonsters > 0 && adjustedXp >= medium) rating = "Medium";
  else if (totalMonsters > 0 && adjustedXp >= easy) rating = "Easy";

  const pct = deadly > 0 ? Math.min(100, Math.round((adjustedXp / (deadly * 1.15)) * 100)) : 0;
  return { totalMonsters, rawXp, multiplier, adjustedXp, rating, thresholds: { easy, medium, hard, deadly }, partySize, pct };
}

export class EnemyTrackerController {
  constructor(ctx) {
    this.ctx = ctx;
    this.subtab = "live"; // "live" | "packs" | "maker"
    this.expandedIds = new Set();
    this.srdQuery = "";
    this.draftAttacks = [];
    this.editingTemplateId = null;
    this.editingPackDraft = null;
  }

  _getSrdMonsters() {
    return this.ctx.getCompendium?.()?.monsters || [];
  }

  renderInto(container) {
    const state = this.ctx.getState();
    if (!state || state.viewer?.role !== "dm") {
      container.innerHTML = `<div class="panel-card" style="color:var(--text-secondary);">Enemy Tracker &amp; Bestiary is only available in Dungeon Master View.</div>`;
      return;
    }

    const activeMapId = state.active_map_id;
    const mapTokens = (state.tokens || []).filter(
      (t) => t.map_id === activeMapId && (t.faction === "enemy" || t.faction === "ally")
    );
    const enemiesOnly = mapTokens.filter((t) => t.faction === "enemy");
    const templates = state.enemy_templates || [];
    const packs = state.encounter_packs || [];
    const srdMonsters = this._getSrdMonsters();

    container.innerHTML = `
      <div class="subtabs">
        <button type="button" class="subtab ${this.subtab === "live" ? "active" : ""}" data-et-tab="live" data-help="Track and edit HP, AC, stats, attacks, and conditions for all enemies currently on the battle map.">
          Live (${enemiesOnly.length})
        </button>
        <button type="button" class="subtab ${this.subtab === "packs" ? "active" : ""}" data-et-tab="packs" data-help="Pre-stage reusable Encounter Packs with live 5e CR difficulty scaling and 1-click ambush deployment + auto-initiative.">
          Encounters (${packs.length})
        </button>
        <button type="button" class="subtab ${this.subtab === "maker" ? "active" : ""}" data-et-tab="maker" data-help="Autofill monsters from the 5e SRD Bestiary, customize stats, and drag enemies onto the battle map.">
          Bestiary (${templates.length})
        </button>
      </div>

      ${
        this.subtab === "live"
          ? this._renderLiveTab(mapTokens, srdMonsters)
          : this.subtab === "packs"
            ? this._renderPacksTab(state, packs, templates, srdMonsters)
            : this._renderMakerTab(templates, srdMonsters)
      }
    `;

    container.querySelectorAll("[data-et-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.subtab = btn.dataset.etTab;
        if (this.subtab !== "packs") this.editingPackDraft = null;
        this.renderInto(container);
      });
    });

    if (this.subtab === "live") {
      this._bindLiveEvents(container, mapTokens, srdMonsters);
    } else if (this.subtab === "packs") {
      this._bindPacksEvents(container, state, packs, templates, srdMonsters);
    } else {
      this._bindMakerEvents(container, templates, srdMonsters);
    }
  }

  _renderLiveTab(mapTokens, srdMonsters) {
    const state = this.ctx.getState();
    const hpMode = state?.settings?.enemy_hp_visibility || "status";
    const aliveCount = mapTokens.filter((t) => t.faction === "enemy" && (t.hp || 0) > 0).length;
    const totalEnemies = mapTokens.filter((t) => t.faction === "enemy").length;

    return `
      <div class="panel-card" style="background:var(--grad-upgrade);">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:8px;">
          <div>
            <div style="font-size:13.5px;">Active Encounter Enemies</div>
            <div style="font-size:11.5px; color:var(--text-secondary);">
              ${aliveCount} of ${totalEnemies} enemies standing · Click any stat to edit live
            </div>
          </div>
          <span class="badge">${srdMonsters.length} SRD</span>
        </div>

        <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:9px;">
          <select id="live-srd-quick-select" class="select select-sm" style="flex:1; min-width:150px;">
            <option value="">Quick-spawn 5e SRD monster...</option>
            ${srdMonsters
              .map(
                (m, idx) =>
                  `<option value="${idx}">${esc(m.name)} (CR ${esc(m.cr)} · AC ${m.ac} · ${m.hp} HP)</option>`
              )
              .join("")}
          </select>
          <button id="btn-live-srd-spawn" class="btn btn-enemy btn-xs" type="button" data-help="Spawn the chosen 5e SRD monster straight onto the battle map with full autofilled stats.">
            + Spawn
          </button>
        </div>

        <!-- Global Enemy Health Bar Visibility Controls for Players -->
        <div style="padding-top:8px; border-top:1px solid var(--border); display:flex; align-items:center; justify-content:space-between; gap:6px; flex-wrap:wrap;">
          <span style="font-size:11.5px; color:var(--text-secondary);">Player Enemy HP Bars:</span>
          <div style="display:flex; gap:4px; flex-wrap:wrap;">
            <button type="button" class="btn btn-xs btn-toggle ${hpMode === "hidden" ? "active" : ""}" data-et-all-hp="hidden" data-help="Hide all enemy health bars and health status labels from players.">Hide All</button>
            <button type="button" class="btn btn-xs btn-toggle ${hpMode === "status" ? "active" : ""}" data-et-all-hp="status" data-help="Show only Healthy, Bloodied, or Critical badges to players (no HP bars).">Status</button>
            <button type="button" class="btn btn-xs btn-toggle ${hpMode === "bar" ? "active" : ""}" data-et-all-hp="bar" data-help="Reveal colored enemy health bars to players without showing exact HP numbers.">Reveal Bars</button>
            <button type="button" class="btn btn-xs btn-toggle ${hpMode === "exact" ? "active" : ""}" data-et-all-hp="exact" data-help="Reveal enemy health bars along with exact current and maximum HP numbers to players.">Exact HP</button>
          </div>
        </div>
      </div>

      ${
        mapTokens.length === 0
          ? `<div class="panel-card" style="color:var(--text-muted); text-align:center; padding:22px;">
               No enemies or allies on the active map yet. Pick a 5e SRD monster above or switch to <strong>Bestiary &amp; Maker</strong>.
             </div>`
          : mapTokens.map((t) => this._renderLiveEnemyCard(t, hpMode)).join("")
      }
    `;
  }

  _isEnemyBarRevealedToPlayers(tok, globalMode) {
    if (tok.hp_bar_visible === true) return true;
    if (tok.hp_bar_visible === false) return false;
    return globalMode === "bar" || globalMode === "exact";
  }

  _renderLiveEnemyCard(tok, globalMode = "status") {
    const isExpanded = this.expandedIds.has(tok.id);
    const hp = Number(tok.hp ?? 0);
    const maxHp = Math.max(1, Number(tok.max_hp ?? 1));
    const tempHp = Number(tok.temp_hp ?? 0);
    const pct = Math.max(0, Math.min(100, Math.round((hp / maxHp) * 100)));
    const tempPct = Math.max(0, Math.min(100, Math.round((tempHp / maxHp) * 100)));
    const hpColor = pct > 50 ? "linear-gradient(90deg,#22c55e,#16a34a)" : pct > 25 ? "linear-gradient(90deg,#f59e0b,#d97706)" : "linear-gradient(90deg,#ef4444,#b91c1c)";
    const ab = tok.abilities || { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };
    const attacks = tok.attacks || [];
    const conds = tok.conditions || [];
    const barRevealed = tok.faction === "enemy" ? this._isEnemyBarRevealedToPlayers(tok, globalMode) : true;

    return `
      <div class="enemy-tracker-card ${tok.faction === "ally" ? "ally-card" : ""} ${hp <= 0 ? "enemy-defeated" : ""}" data-live-tok="${esc(tok.id)}">
        <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:8px;">
          <div style="min-width:0; flex:1;">
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              <span style="font-size:14px;">${renderShortName(tok.name, 10)}</span>
              <span class="badge ${tok.faction === "enemy" ? "badge-enemy" : "badge-ally"}">${esc(tok.faction)}</span>
              ${tok.cr ? `<span class="badge">CR ${esc(tok.cr)}</span>` : ""}
              <span class="badge">${esc(tok.size || "medium")}</span>
              ${tok.hidden ? `<span class="badge badge-warning">Hidden</span>` : ""}
              ${tok.faction === "enemy" ? `<span class="badge">${barRevealed ? "HP Bar: Shown" : "HP Bar: Hidden"}</span>` : ""}
            </div>
            <div style="font-size:11px; color:var(--text-muted); margin-top:2px;">
              AC ${tok.ac ?? 12} · ${esc(tok.speed || "30 ft")}${tok.creature_type ? ` · ${esc(tok.creature_type)}` : ""}${conds.length ? ` · ${esc(conds.join(", "))}` : ""}
            </div>
          </div>

          <div style="display:flex; gap:4px; flex-shrink:0; flex-wrap:wrap; justify-content:flex-end;">
            ${
              tok.faction === "enemy"
                ? `<button class="btn btn-xs ${barRevealed ? "btn-toggle active" : ""}" data-et-hpbar="${esc(tok.id)}" data-hpbar-next="${barRevealed ? "false" : "true"}" data-help="${barRevealed ? "Hide this enemy's health bar from players." : "Reveal this enemy's health bar to players on the map."}" type="button">${barRevealed ? "Hide Bar" : "Reveal Bar"}</button>`
                : ""
            }
            <button class="btn btn-ghost btn-xs" data-et-focus="${esc(tok.id)}" data-help="Center the battle map camera on this token and select it." type="button">Find</button>
            <button class="btn btn-xs ${isExpanded ? "btn-toggle active" : ""}" data-et-expand="${esc(tok.id)}" data-help="Show or hide full editable stat block, ability scores, attacks, conditions, and notes." type="button">${isExpanded ? "Hide Stats" : "Stats"}</button>
          </div>
        </div>

        <!-- HP Bar + Instant Damage/Heal Controls -->
        <div class="hp-bar-track" style="margin:0;">
          <div class="hp-bar-fill" style="width:${pct}%; background:${hpColor};"></div>
          ${tempHp > 0 ? `<div class="hp-bar-temp" style="width:${tempPct}%;"></div>` : ""}
        </div>

        <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; flex-wrap:wrap;">
          <div style="display:flex; align-items:center; gap:4px;">
            <input type="number" class="input input-sm mono" data-et-field="hp" data-tok-id="${esc(tok.id)}" value="${hp}" min="0" style="width:58px; text-align:center;" data-help="Current HP (cannot drop below 0)." />
            <span style="color:var(--text-muted);">/</span>
            <input type="number" class="input input-sm mono" data-et-field="max_hp" data-tok-id="${esc(tok.id)}" value="${maxHp}" min="1" style="width:58px; text-align:center;" data-help="Maximum HP." />
            <span style="font-size:11px; color:var(--text-muted); margin-left:3px;">AC</span>
            <input type="number" class="input input-sm mono" data-et-field="ac" data-tok-id="${esc(tok.id)}" value="${tok.ac ?? 12}" min="1" style="width:46px; text-align:center;" data-help="Armor Class (AC)." />
          </div>
          <div style="display:flex; gap:3px; flex-wrap:wrap;">
            <button class="btn btn-danger-ghost btn-xs" data-et-dmg="-10" data-tok-id="${esc(tok.id)}" data-hp-delta="-10" type="button">-10</button>
            <button class="btn btn-danger-ghost btn-xs" data-et-dmg="-5" data-tok-id="${esc(tok.id)}" data-hp-delta="-5" type="button">-5</button>
            <button class="btn btn-danger-ghost btn-xs" data-et-dmg="-1" data-tok-id="${esc(tok.id)}" data-hp-delta="-1" type="button">-1</button>
            <button class="btn btn-xs" data-et-dmg="5" data-tok-id="${esc(tok.id)}" data-hp-delta="5" type="button">+5</button>
          </div>
        </div>

        ${
          isExpanded
            ? `
              <div style="display:flex; flex-direction:column; gap:8px; padding-top:8px; border-top:1px solid var(--border);">
                <!-- Quick meta row -->
                <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:6px;">
                  <div>
                    <label class="field-label">Temp HP</label>
                    <input type="number" min="0" class="input input-sm mono" style="width:100%;" data-et-field="temp_hp" data-tok-id="${esc(tok.id)}" value="${tempHp}" />
                  </div>
                  <div>
                    <label class="field-label">Speed</label>
                    <input type="text" class="input input-sm" style="width:100%;" data-et-field="speed" data-tok-id="${esc(tok.id)}" value="${esc(tok.speed || "30 ft")}" />
                  </div>
                  <div>
                    <label class="field-label">CR</label>
                    <input type="text" class="input input-sm" style="width:100%;" data-et-field="cr" data-tok-id="${esc(tok.id)}" value="${esc(tok.cr || "")}" placeholder="e.g. 2" />
                  </div>
                </div>

                <!-- 6 Ability Scores -->
                <div class="enemy-stat-strip">
                  ${ABILITIES.map((k) => {
                    const sc = Number(ab[k] ?? 10);
                    return `
                      <div class="enemy-ab-cell">
                        <div style="font-size:10px; color:var(--text-muted);">${k.toUpperCase()}</div>
                        <input type="number" min="1" max="30" class="mono" data-et-ab="${k}" data-tok-id="${esc(tok.id)}" value="${sc}" />
                        <div style="font-size:10.5px; color:var(--text-secondary);">${fmtMod(abilityMod(sc))}</div>
                      </div>
                    `;
                  }).join("")}
                </div>

                <!-- Attacks & 1-Click Roll -->
                <div>
                  <label class="field-label">Attacks &amp; Actions</label>
                  <div style="display:flex; flex-direction:column; gap:4px; margin-bottom:6px;">
                    ${
                      attacks.length === 0
                        ? `<div style="font-size:11.5px; color:var(--text-muted);">No attacks saved yet. Add one below or autofill from SRD Bestiary.</div>`
                        : attacks
                            .map(
                              (atk, idx) => `
                                <div class="enemy-attack-row">
                                  <div style="min-width:0;">
                                    <div>${esc(atk.name)} <span class="mono" style="color:var(--text-secondary);">(${esc(atk.bonus || "+0")})</span></div>
                                    <div style="font-size:11px; color:var(--text-muted);">${esc(atk.damage || "")}${atk.notes ? ` · ${esc(atk.notes)}` : ""}</div>
                                  </div>
                                  <div style="display:flex; gap:4px; flex-shrink:0;">
                                    <button class="btn btn-xs" data-et-roll-atk="${esc(tok.id)}" data-atk-idx="${idx}" data-help="Roll this enemy's attack (1d20 + bonus) as a secret DM roll." type="button">Roll</button>
                                    <button class="btn btn-ghost btn-xs" data-et-del-atk="${esc(tok.id)}" data-atk-idx="${idx}" type="button">✕</button>
                                  </div>
                                </div>
                              `
                            )
                            .join("")
                    }
                  </div>
                  <div style="display:flex; gap:4px; flex-wrap:wrap;">
                    <input class="input input-sm" data-new-atk-name="${esc(tok.id)}" placeholder="Attack name" style="flex:1.5; min-width:90px;" />
                    <input class="input input-sm mono" data-new-atk-bonus="${esc(tok.id)}" placeholder="+5" style="width:52px;" />
                    <input class="input input-sm" data-new-atk-dmg="${esc(tok.id)}" placeholder="1d8+3" style="width:76px;" />
                    <button class="btn btn-xs" data-et-add-atk="${esc(tok.id)}" type="button">+ Add</button>
                  </div>
                </div>

                <!-- Conditions -->
                <div>
                  <label class="field-label">Conditions</label>
                  <div class="condition-chips">
                    ${ENEMY_CONDITIONS.map(
                      (c) =>
                        `<button type="button" class="cond-chip ${conds.includes(c) ? "active" : ""}" data-et-cond="${esc(c)}" data-tok-id="${esc(tok.id)}">${esc(c)}</button>`
                    ).join("")}
                  </div>
                </div>

                <!-- Traits & Notes -->
                <div>
                  <label class="field-label">Traits / Special Abilities</label>
                  <textarea class="textarea" rows="2" style="min-height:46px;" data-et-field="traits" data-tok-id="${esc(tok.id)}" placeholder="Pack Tactics, Regeneration, Darkvision...">${esc(tok.traits || "")}</textarea>
                </div>
                <div>
                  <label class="field-label">DM Private Notes</label>
                  <textarea class="textarea" rows="2" style="min-height:42px;" data-et-field="notes" data-tok-id="${esc(tok.id)}" placeholder="Tactics, loot carried, triggers...">${esc(tok.notes || "")}</textarea>
                </div>

                <!-- Footer Controls -->
                <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; flex-wrap:wrap;">
                  <div style="display:flex; gap:4px;">
                    <button class="btn btn-xs" data-et-toggle-hide="${esc(tok.id)}" type="button">${tok.hidden ? "Reveal" : "Hide"}</button>
                    <button class="btn btn-xs" data-et-dup="${esc(tok.id)}" data-help="Create a duplicate copy of this enemy with the same stat block." type="button">Duplicate</button>
                    <button class="btn btn-xs" data-et-init="${esc(tok.id)}" data-help="Roll initiative for this enemy and add to the Initiative Tracker." type="button">+ Init</button>
                  </div>
                  <button class="btn btn-danger-ghost btn-xs" data-et-del-tok="${esc(tok.id)}" type="button">Remove</button>
                </div>
              </div>
            `
            : ""
        }
      </div>
    `;
  }

  _renderMakerTab(templates, srdMonsters) {
    const q = this.srdQuery.trim().toLowerCase();
    const filteredSrd = q
      ? srdMonsters.filter(
          (m) =>
            m.name.toLowerCase().includes(q) ||
            m.creature_type.toLowerCase().includes(q) ||
            String(m.cr).toLowerCase() === q
        )
      : srdMonsters;

    return `
      <!-- 5e SRD Monster Autofill Card -->
      <div class="panel-card" style="background:var(--grad-upgrade);">
        <div class="panel-card-header">
          <h3>5e SRD Monster Autofill (${srdMonsters.length} Creatures)</h3>
          <span class="badge">Editable</span>
        </div>
        <div style="display:flex; flex-direction:column; gap:7px;">
          <input id="srd-monster-search" class="input input-sm" placeholder="Search SRD monsters (e.g. Goblin, Owlbear, Dragon, Undead, CR 3)..." value="${esc(this.srdQuery)}" />
          <div style="display:flex; gap:6px;">
            <select id="srd-monster-select" class="select select-sm" style="flex:1;">
              ${filteredSrd
                .map(
                  (m) =>
                    `<option value="${esc(m.name)}">${esc(m.name)} — CR ${esc(m.cr)} ${esc(m.creature_type)} (AC ${m.ac}, ${m.hp} HP)</option>`
                )
                .join("")}
            </select>
            <button id="btn-srd-autofill" class="btn btn-primary btn-xs" type="button" data-help="Autofill the Enemy Maker form below with this SRD creature's stats, abilities, attacks, and traits so you can tweak anything you want.">
              Autofill
            </button>
          </div>
        </div>
      </div>

      <!-- Editable Enemy Maker Form -->
      <div class="panel-card">
        <div class="panel-card-header"><h3>Create / Customize Enemy Template</h3></div>
        <form id="et-maker-form" class="form-stack">
          <div class="form-row">
            <div><label class="field-label">Name</label><input id="et-name" class="input input-sm" style="width:100%;" placeholder="Goblin Boss" required /></div>
            <div>
              <label class="field-label">Size</label>
              <select id="et-size" class="select select-sm" style="width:100%;">
                <option value="tiny">Tiny</option>
                <option value="small">Small</option>
                <option value="medium" selected>Medium</option>
                <option value="large">Large</option>
                <option value="huge">Huge</option>
                <option value="gargantuan">Gargantuan</option>
              </select>
            </div>
          </div>
          <div style="display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:6px;">
            <div><label class="field-label">HP</label><input id="et-hp" type="number" min="1" value="24" class="input input-sm mono" style="width:100%;" /></div>
            <div><label class="field-label">AC</label><input id="et-ac" type="number" min="1" value="14" class="input input-sm mono" style="width:100%;" /></div>
            <div><label class="field-label">CR</label><input id="et-cr" value="1" class="input input-sm" style="width:100%;" /></div>
            <div><label class="field-label">Speed</label><input id="et-speed" value="30 ft" class="input input-sm" style="width:100%;" /></div>
          </div>
          <div><label class="field-label">Creature Type</label><input id="et-type" value="Humanoid" class="input input-sm" style="width:100%;" /></div>
          <div style="display:grid; grid-template-columns:repeat(6, minmax(0, 1fr)); gap:4px;">
            ${ABILITIES.map(
              (k) => `<div><label class="field-label">${k.toUpperCase()}</label><input id="et-ab-${k}" type="number" min="1" max="30" value="10" class="input input-sm mono" style="width:100%; text-align:center;" /></div>`
            ).join("")}
          </div>
          <div>
            <label class="field-label">Traits &amp; Special Abilities</label>
            <textarea id="et-traits" class="textarea" rows="2" style="min-height:48px;" placeholder="Darkvision 60 ft, Multiattack, Pack Tactics..."></textarea>
          </div>
          <div>
            <label class="field-label">DM Notes</label>
            <input id="et-notes" class="input input-sm" style="width:100%;" placeholder="Optional encounter notes..." />
          </div>
          <div id="et-draft-attacks-preview" style="font-size:11.5px; color:var(--text-secondary);"></div>
          <div style="display:flex; gap:6px;">
            <button class="btn btn-primary btn-sm" type="submit" style="flex:1;" data-help="Save this enemy to your reusable Bestiary Library so you can drag it onto maps anytime.">Save to Library</button>
            <button id="btn-et-spawn-direct" class="btn btn-enemy btn-sm" type="button" data-help="Spawn this enemy directly onto the active battle map right now with these exact stats.">Spawn Now</button>
          </div>
        </form>
      </div>

      <!-- Saved Reusable Enemy Library (Draggable onto Map!) -->
      <div class="panel-card">
        <div class="panel-card-header">
          <h3>Saved Enemy Library</h3>
          <span class="badge">Drag onto Map</span>
        </div>
        ${
          templates.length === 0
            ? `<div style="font-size:12px; color:var(--text-muted);">No saved enemy templates yet.</div>`
            : templates
                .map(
                  (e) => `
                    <div class="item-card" draggable="true" data-drag-enemy="${esc(e.id)}">
                      <div class="item-top">
                        <div>
                          <div>${esc(e.name)}</div>
                          <div style="font-size:11.5px; color:var(--text-secondary);">
                            ${esc(e.size)} · HP ${e.hp} · AC ${e.ac}${e.cr ? ` · CR ${esc(e.cr)}` : ""} · ${esc(e.speed || "30 ft")}
                          </div>
                          ${e.traits || e.notes ? `<div style="font-size:11px; color:var(--text-muted); margin-top:2px;">${esc((e.traits || e.notes).slice(0, 110))}</div>` : ""}
                        </div>
                        <div class="item-actions">
                          <button class="btn btn-enemy btn-xs" data-spawn-enemy="${esc(e.id)}" type="button">Spawn</button>
                          <button class="btn btn-danger-ghost btn-xs" data-del-enemy="${esc(e.id)}" type="button">✕</button>
                        </div>
                      </div>
                    </div>
                  `
                )
                .join("")
        }
      </div>
    `;
  }

  _bindLiveEvents(container, mapTokens, srdMonsters) {
    container.querySelectorAll("[data-et-all-hp]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const mode = btn.dataset.etAllHp;
        const res = await this.ctx.sendAction("set_all_enemy_hp_bars", { mode, clear_overrides: true });
        if (res?.ok) {
          const labels = {
            hidden: "Hidden all enemy HP bars from players.",
            status: "Players now see enemy health status text only.",
            bar: "Revealed enemy HP bars (without exact numbers) to players.",
            exact: "Revealed exact enemy HP bars and numbers to players.",
          };
          this.ctx.showToast(labels[mode] || "Updated enemy HP bar visibility.", "info");
        }
      });
    });

    container.querySelectorAll("[data-et-hpbar]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const tid = btn.dataset.etHpbar;
        const nextVis = btn.dataset.hpbarNext === "true";
        await this.ctx.sendAction("update_token", { token_id: tid, hp_bar_visible: nextVis });
      });
    });

    container.querySelector("#btn-live-srd-spawn")?.addEventListener("click", async () => {
      const idx = container.querySelector("#live-srd-quick-select")?.value;
      if (idx === "" || idx === undefined) {
        this.ctx.showToast("Choose a 5e SRD monster first.", "warning");
        return;
      }
      const m = srdMonsters[Number(idx)];
      if (!m) return;
      const res = await this.ctx.sendAction("add_token", {
        name: m.name,
        faction: "enemy",
        size: m.size,
        hp: m.hp,
        max_hp: m.hp,
        ac: m.ac,
        cr: m.cr,
        speed: m.speed,
        creature_type: m.creature_type,
        abilities: m.abilities,
        attacks: m.attacks,
        traits: m.traits,
        notes: "",
      });
      if (res.ok && res.token) {
        this.expandedIds.add(res.token.id);
        this.ctx.showToast(`Spawned ${m.name} with full 5e stats!`, "success");
      }
    });

    container.querySelectorAll("[data-et-expand]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.etExpand;
        if (this.expandedIds.has(id)) this.expandedIds.delete(id);
        else this.expandedIds.add(id);
        this.renderInto(container);
      });
    });

    container.querySelectorAll("[data-et-focus]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.ctx.mapCtrl?.focusToken(btn.dataset.etFocus);
      });
    });

    container.querySelectorAll("[data-et-dmg]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.ctx.sendAction("update_token", {
          token_id: btn.dataset.tokId,
          hp_delta: Number(btn.dataset.etDmg),
        });
      });
    });

    container.querySelectorAll("[data-et-field]").forEach((inp) => {
      inp.addEventListener("change", () => {
        const field = inp.dataset.etField;
        const val = ["hp", "max_hp", "temp_hp", "ac"].includes(field) ? Number(inp.value) : inp.value;
        this.ctx.sendAction("update_token", { token_id: inp.dataset.tokId, [field]: val });
      });
    });

    container.querySelectorAll("[data-et-ab]").forEach((inp) => {
      inp.addEventListener("change", () => {
        const tok = mapTokens.find((t) => t.id === inp.dataset.tokId);
        if (!tok) return;
        const ab = { ...(tok.abilities || { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }) };
        ab[inp.dataset.etAb] = Math.max(1, Math.min(30, Number(inp.value) || 10));
        this.ctx.sendAction("update_token", { token_id: tok.id, abilities: ab });
      });
    });

    container.querySelectorAll("[data-et-cond]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tok = mapTokens.find((t) => t.id === btn.dataset.tokId);
        if (!tok) return;
        const c = btn.dataset.etCond;
        const next = new Set(tok.conditions || []);
        if (next.has(c)) next.delete(c);
        else next.add(c);
        this.ctx.sendAction("update_token", { token_id: tok.id, conditions: Array.from(next) });
      });
    });

    container.querySelectorAll("[data-et-add-atk]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tid = btn.dataset.etAddAtk;
        const tok = mapTokens.find((t) => t.id === tid);
        if (!tok) return;
        const name = container.querySelector(`[data-new-atk-name="${tid}"]`)?.value.trim();
        if (!name) return;
        const bonus = container.querySelector(`[data-new-atk-bonus="${tid}"]`)?.value.trim() || "+0";
        const damage = container.querySelector(`[data-new-atk-dmg="${tid}"]`)?.value.trim() || "1d6";
        const nextAttacks = [...(tok.attacks || []), { name, bonus, damage, notes: "" }];
        this.ctx.sendAction("update_token", { token_id: tid, attacks: nextAttacks });
      });
    });

    container.querySelectorAll("[data-et-del-atk]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tid = btn.dataset.etDelAtk;
        const tok = mapTokens.find((t) => t.id === tid);
        if (!tok) return;
        const nextAttacks = (tok.attacks || []).filter((_, i) => i !== Number(btn.dataset.atkIdx));
        this.ctx.sendAction("update_token", { token_id: tid, attacks: nextAttacks });
      });
    });

    container.querySelectorAll("[data-et-roll-atk]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const tid = btn.dataset.etRollAtk;
        const tok = mapTokens.find((t) => t.id === tid);
        const atk = tok?.attacks?.[Number(btn.dataset.atkIdx)];
        if (!tok || !atk) return;
        const m = String(atk.bonus || "").match(/[+-]?\d+/);
        const mod = m ? Number(m[0]) : 0;
        const expr = mod === 0 ? "1d20" : `1d20${mod >= 0 ? "+" : ""}${mod}`;
        const res = await this.ctx.sendAction("roll_dice", {
          expression: expr,
          label: `${tok.name} — ${atk.name} (${atk.damage || "hit"})`,
          secret_dm: true,
        });
        if (res.ok && res.roll) {
          this.ctx.showToast(`Secret DM Roll: ${tok.name} ${atk.name} = ${res.roll.result} (${res.roll.details})`, "info");
        }
      });
    });

    container.querySelectorAll("[data-et-toggle-hide]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tok = mapTokens.find((t) => t.id === btn.dataset.etToggleHide);
        if (tok) this.ctx.sendAction("update_token", { token_id: tok.id, hidden: !tok.hidden });
      });
    });

    container.querySelectorAll("[data-et-dup]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.ctx.sendAction("duplicate_token", { token_id: btn.dataset.etDup });
      });
    });

    container.querySelectorAll("[data-et-init]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tok = mapTokens.find((t) => t.id === btn.dataset.etInit);
        if (!tok) return;
        const dex = Number(tok.abilities?.dex ?? 10);
        const dexMod = Math.floor((dex - 10) / 2);
        const rolled = Math.floor(Math.random() * 20) + 1 + dexMod;
        this.ctx.sendAction("initiative_set_entry", {
          name: tok.name,
          initiative: rolled,
          faction: tok.faction,
          token_id: tok.id,
          hidden: tok.hidden,
        });
        this.ctx.showToast(`Added ${tok.name} to Initiative (${rolled}).`, "success");
      });
    });

    container.querySelectorAll("[data-et-del-tok]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.ctx.sendAction("delete_token", { token_id: btn.dataset.etDelTok });
      });
    });
  }

  _bindMakerEvents(container, templates, srdMonsters) {
    const searchInp = container.querySelector("#srd-monster-search");
    searchInp?.addEventListener("input", () => {
      this.srdQuery = searchInp.value;
      const sel = container.querySelector("#srd-monster-select");
      if (!sel) return;
      const q = this.srdQuery.trim().toLowerCase();
      const filtered = q
        ? srdMonsters.filter(
            (m) =>
              m.name.toLowerCase().includes(q) ||
              m.creature_type.toLowerCase().includes(q) ||
              String(m.cr).toLowerCase() === q
          )
        : srdMonsters;
      sel.innerHTML = filtered
        .map(
          (m) =>
            `<option value="${esc(m.name)}">${esc(m.name)} — CR ${esc(m.cr)} ${esc(m.creature_type)} (AC ${m.ac}, ${m.hp} HP)</option>`
        )
        .join("");
    });

    const readFormPayload = () => {
      const abilities = {};
      for (const k of ABILITIES) {
        abilities[k] = Number(container.querySelector(`#et-ab-${k}`)?.value || 10);
      }
      return {
        name: container.querySelector("#et-name")?.value.trim() || "Custom Enemy",
        size: container.querySelector("#et-size")?.value || "medium",
        hp: Math.max(1, Number(container.querySelector("#et-hp")?.value || 20)),
        ac: Math.max(1, Number(container.querySelector("#et-ac")?.value || 12)),
        cr: container.querySelector("#et-cr")?.value.trim() || "1",
        speed: container.querySelector("#et-speed")?.value.trim() || "30 ft",
        creature_type: container.querySelector("#et-type")?.value.trim() || "Humanoid",
        abilities,
        attacks: this.draftAttacks,
        traits: container.querySelector("#et-traits")?.value.trim() || "",
        notes: container.querySelector("#et-notes")?.value.trim() || "",
      };
    };

    container.querySelector("#btn-srd-autofill")?.addEventListener("click", () => {
      const chosenName = container.querySelector("#srd-monster-select")?.value;
      const m = srdMonsters.find((x) => x.name === chosenName);
      if (!m) return;
      container.querySelector("#et-name").value = m.name;
      container.querySelector("#et-size").value = m.size;
      container.querySelector("#et-hp").value = m.hp;
      container.querySelector("#et-ac").value = m.ac;
      container.querySelector("#et-cr").value = m.cr;
      container.querySelector("#et-speed").value = m.speed;
      container.querySelector("#et-type").value = m.creature_type;
      for (const k of ABILITIES) {
        const el = container.querySelector(`#et-ab-${k}`);
        if (el) el.value = m.abilities?.[k] ?? 10;
      }
      container.querySelector("#et-traits").value = m.traits || "";
      this.draftAttacks = (m.attacks || []).map((a) => ({ ...a }));
      const preview = container.querySelector("#et-draft-attacks-preview");
      if (preview) {
        preview.textContent = this.draftAttacks.length
          ? `Autofilled attacks: ${this.draftAttacks.map((a) => `${a.name} (${a.bonus}, ${a.damage})`).join(" · ")}`
          : "";
      }
      this.ctx.showToast(`Autofilled ${m.name} — tweak any stat before saving or spawning!`, "success");
    });

    container.querySelector("#et-maker-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const res = await this.ctx.sendAction("save_enemy_template", readFormPayload());
      if (res.ok) {
        this.draftAttacks = [];
        this.ctx.showToast("Saved enemy to Bestiary Library!", "success");
      }
    });

    container.querySelector("#btn-et-spawn-direct")?.addEventListener("click", async () => {
      const p = readFormPayload();
      const res = await this.ctx.sendAction("add_token", {
        ...p,
        faction: "enemy",
        max_hp: p.hp,
      });
      if (res.ok) {
        this.ctx.showToast(`Spawned ${p.name} on the battle map!`, "success");
        this.subtab = "live";
        if (res.token) this.expandedIds.add(res.token.id);
        this.renderInto(container);
      }
    });

    container.querySelectorAll("[data-spawn-enemy]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const res = await this.ctx.sendAction("spawn_enemy_template", { template_id: btn.dataset.spawnEnemy });
        if (res.ok) this.ctx.showToast("Enemy spawned on active map!", "success");
      });
    });

    container.querySelectorAll("[data-del-enemy]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.ctx.sendAction("delete_enemy_template", { template_id: btn.dataset.delEnemy });
      });
    });

    container.querySelectorAll("[data-drag-enemy]").forEach((card) => {
      card.addEventListener("dragstart", (e) => {
        card.classList.add("dragging");
        e.dataTransfer.setData("application/x-dnd-enemy", card.dataset.dragEnemy);
        e.dataTransfer.effectAllowed = "copy";
      });
      card.addEventListener("dragend", () => card.classList.remove("dragging"));
    });
  }

  // =========================================================
  // SAVED ENCOUNTER PACKS + LIVE 5e CR DIFFICULTY GAUGE
  // =========================================================
  _renderDifficultyGauge(entries, players) {
    const diff = calcEncounterDifficulty(entries, players);
    const badgeCls =
      diff.rating === "Deadly"
        ? "badge-enemy"
        : diff.rating === "Hard"
          ? "badge-warning"
          : diff.rating === "Medium"
            ? "badge-accent"
            : "badge-success";
    const barColor =
      diff.rating === "Deadly"
        ? "linear-gradient(90deg,#ef4444,#b91c1c)"
        : diff.rating === "Hard"
          ? "linear-gradient(90deg,#f59e0b,#d97706)"
          : diff.rating === "Medium"
            ? "linear-gradient(90deg,#60a5fa,#2563eb)"
            : "linear-gradient(90deg,#22c55e,#16a34a)";
    const partyLabel =
      players && players.length > 0
        ? `${players.length} heroes (Lvls ${players.map((p) => p.sheet?.level || 1).join(", ")})`
        : "4 heroes (default Lvl 1)";

    return `
      <div class="cr-gauge-box">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; flex-wrap:wrap;">
          <div style="display:flex; align-items:center; gap:6px;">
            <span class="badge ${badgeCls}">${diff.rating}</span>
            <span class="mono" style="font-size:11.5px;">${diff.adjustedXp.toLocaleString()} adj XP</span>
            <span style="font-size:11px; color:var(--text-muted);">(${diff.rawXp.toLocaleString()} raw ×${diff.multiplier})</span>
          </div>
          <span style="font-size:10.5px; color:var(--text-muted);">${esc(partyLabel)}</span>
        </div>
        <div class="cr-bar-track"><div class="cr-bar-fill" style="width:${diff.pct}%; background:${barColor};"></div></div>
        <div class="mono" style="display:flex; justify-content:space-between; font-size:10px; color:var(--text-muted);">
          <span>Easy ${diff.thresholds.easy}</span>
          <span>Med ${diff.thresholds.medium}</span>
          <span>Hard ${diff.thresholds.hard}</span>
          <span>Deadly ${diff.thresholds.deadly}</span>
        </div>
      </div>`;
  }

  _renderPacksTab(state, packs, templates, srdMonsters) {
    const players = state.players || [];
    const maps = state.maps || [];

    if (this.editingPackDraft) {
      return this._renderPackEditor(this.editingPackDraft, state, templates, srdMonsters);
    }

    const cardsHtml = packs.length
      ? packs
          .map((pk) => {
            const linkedMap = maps.find((m) => m.id === pk.map_id);
            const totalQty = (pk.entries || []).reduce((acc, e) => acc + Math.max(1, Number(e.qty || 1)), 0);
            const rosterSummary = (pk.entries || [])
              .map((e) => `${e.qty > 1 ? `${e.qty}× ` : ""}${e.name} (CR ${e.cr || "?"})`)
              .join(" · ");
            return `
              <div class="panel-card" style="display:flex; flex-direction:column; gap:8px;">
                <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:8px;">
                  <div style="min-width:0;">
                    <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                      <strong style="font-size:14px;">${esc(pk.name)}</strong>
                      <span class="badge mono">${totalQty} foes</span>
                      ${pk.default_hidden ? `<span class="badge badge-warning">Ambush (Hidden)</span>` : ""}
                      ${linkedMap ? `<span class="badge">${esc(linkedMap.name)}</span>` : ""}
                    </div>
                    ${pk.description ? `<div style="font-size:11.5px; color:var(--text-secondary); margin-top:2px;">${esc(pk.description)}</div>` : ""}
                    <div style="font-size:11.5px; color:var(--text-muted); margin-top:3px;">${esc(rosterSummary || "No creatures added")}</div>
                  </div>
                  <div style="display:flex; gap:4px; flex-shrink:0;">
                    <button type="button" class="btn btn-xs" data-ep-edit="${esc(pk.id)}">Edit</button>
                    <button type="button" class="btn btn-ghost btn-xs" data-ep-del="${esc(pk.id)}">✕</button>
                  </div>
                </div>

                ${this._renderDifficultyGauge(pk.entries || [], players)}

                <div style="display:flex; gap:6px; flex-wrap:wrap; justify-content:flex-end;">
                  <button type="button" class="btn btn-xs" data-ep-deploy="${esc(pk.id)}" data-ep-init="0" data-help="Spawn all monsters from this pack onto the active battle map.">
                    Deploy to Map
                  </button>
                  <button type="button" class="btn btn-enemy btn-xs" data-ep-deploy="${esc(pk.id)}" data-ep-init="1" data-help="Spawn all monsters from this pack AND automatically roll initiative for every enemy!">
                    Deploy + Roll Init
                  </button>
                </div>
              </div>`;
          })
          .join("")
      : `<div class="panel-card" style="color:var(--text-muted); text-align:center; padding:22px;">
           No saved encounter packs yet. Build one ahead of time or capture enemies from the current map!
         </div>`;

    return `
      <div class="panel-card" style="background:var(--grad-upgrade);">
        <div class="panel-card-header">
          <h3>Saved Encounter Packs</h3>
          <span class="badge">${packs.length} Saved</span>
        </div>
        <p style="margin:0 0 9px; font-size:12px; color:var(--text-secondary);">
          Pre-stage ambushes and boss fights with live 5e CR difficulty scaling based on your active party's levels. Drop the whole pack + roll initiative in 1 click.
        </p>
        <div style="display:flex; gap:6px; flex-wrap:wrap;">
          <button id="btn-ep-new" class="btn btn-primary btn-xs" type="button">+ New Encounter Pack</button>
          <button id="btn-ep-capture" class="btn btn-xs" type="button" data-help="Snapshot all enemies currently on the active battle map (including their exact coordinates and hidden state) into a reusable Encounter Pack.">
            Capture Active Map Enemies
          </button>
        </div>
      </div>

      ${cardsHtml}
    `;
  }

  _renderPackEditor(draft, state, templates, srdMonsters) {
    const players = state.players || [];
    const maps = state.maps || [];
    const mapOpts = [`<option value="">Any Active Map</option>`]
      .concat(maps.map((m) => `<option value="${esc(m.id)}" ${draft.map_id === m.id ? "selected" : ""}>${esc(m.name)}</option>`))
      .join("");

    const entriesHtml = (draft.entries || []).length
      ? draft.entries
          .map(
            (e, idx) => `
          <div class="item-card" style="padding:7px 9px;">
            <div class="item-top">
              <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                <strong>${esc(e.name)}</strong>
                <span class="badge">CR ${esc(e.cr || "1/4")}</span>
                <span class="badge mono">${e.hp} HP · AC ${e.ac}</span>
              </div>
              <div class="item-actions">
                <label style="font-size:11px; display:inline-flex; align-items:center; gap:3px;">
                  Qty
                  <input type="number" min="1" max="20" class="input input-sm mono" data-ep-qty="${idx}" value="${e.qty || 1}" style="width:48px; padding:2px 4px; text-align:center;" />
                </label>
                <label style="font-size:11px; display:inline-flex; align-items:center; gap:3px;">
                  <input type="checkbox" data-ep-hid="${idx}" ${e.hidden ? "checked" : ""} />Hidden
                </label>
                <button type="button" class="btn btn-ghost btn-xs" data-ep-rm-entry="${idx}">✕</button>
              </div>
            </div>
          </div>`
          )
          .join("")
      : `<div style="color:var(--text-muted); font-size:12px;">Add creatures from the 5e SRD Bestiary or your Custom Templates below.</div>`;

    return `
      <div class="panel-card">
        <div class="panel-card-header">
          <h3>${draft.id ? "Edit Encounter Pack" : "New Encounter Pack"}</h3>
          <button id="btn-ep-back" class="btn btn-ghost btn-xs" type="button">← Back</button>
        </div>

        <div class="form-stack" style="gap:8px;">
          <div>
            <label class="field-label">Encounter Name</label>
            <input id="ep-name" class="input input-sm" style="width:100%;" value="${esc(draft.name || "")}" placeholder="e.g. Crypt Ambush" />
          </div>
          <div>
            <label class="field-label">Tactical Description / Trigger</label>
            <input id="ep-desc" class="input input-sm" style="width:100%;" value="${esc(draft.description || "")}" placeholder="e.g. Springs when party crosses the stone bridge" />
          </div>
          <div style="display:grid; grid-template-columns:1.2fr 1fr; gap:8px; align-items:center;">
            <div>
              <label class="field-label">Linked Map / Room (Optional)</label>
              <select id="ep-map-id" class="select select-sm" style="width:100%;">${mapOpts}</select>
            </div>
            <label class="switch" style="margin-top:14px;">
              <input id="ep-def-hid" type="checkbox" ${draft.default_hidden ? "checked" : ""} />
              <span>Spawn Hidden (Ambush)</span>
            </label>
          </div>
        </div>
      </div>

      <!-- Live 5e Difficulty Preview -->
      <div class="panel-card">
        <div class="panel-card-header"><h3>Live 5e Encounter Balance</h3></div>
        ${this._renderDifficultyGauge(draft.entries || [], players)}
      </div>

      <!-- Add Monsters to Pack -->
      <div class="panel-card">
        <div class="panel-card-header"><h3>Encounter Roster</h3><span class="count-pill">${(draft.entries || []).reduce((s, e) => s + Number(e.qty || 1), 0)}</span></div>
        <div style="display:flex; gap:5px; margin-bottom:7px; flex-wrap:wrap;">
          <select id="ep-srd-sel" class="select select-sm" style="flex:1.5; min-width:140px;">
            ${srdMonsters.map((m, i) => `<option value="${i}">${esc(m.name)} (CR ${esc(m.cr)} · ${m.hp} HP)</option>`).join("")}
          </select>
          <input id="ep-add-qty" class="input input-sm mono" type="number" min="1" max="20" value="1" style="width:52px; text-align:center;" title="Quantity" />
          <button id="btn-ep-add-srd" class="btn btn-enemy btn-xs" type="button">+ SRD</button>
        </div>
        ${
          templates.length
            ? `<div style="display:flex; gap:5px; margin-bottom:9px; flex-wrap:wrap;">
                <select id="ep-tpl-sel" class="select select-sm" style="flex:1.5; min-width:140px;">
                  ${templates.map((t) => `<option value="${esc(t.id)}">${esc(t.name)} (CR ${esc(t.cr || "?")} · ${t.hp} HP)</option>`).join("")}
                </select>
                <button id="btn-ep-add-tpl" class="btn btn-xs" type="button">+ Custom</button>
              </div>`
            : ""
        }
        ${entriesHtml}
      </div>

      <div style="display:flex; gap:8px;">
        <button id="btn-ep-save" class="btn btn-primary btn-sm" type="button" style="flex:1;">Save Encounter Pack</button>
        <button id="btn-ep-save-deploy" class="btn btn-enemy btn-sm" type="button">Save &amp; Deploy + Init</button>
      </div>
    `;
  }

  _bindPacksEvents(container, state, packs, templates, srdMonsters) {
    if (this.editingPackDraft) {
      const draft = this.editingPackDraft;
      const syncDraft = () => {
        draft.name = container.querySelector("#ep-name")?.value.trim() || "Untitled Encounter";
        draft.description = container.querySelector("#ep-desc")?.value.trim() || "";
        draft.map_id = container.querySelector("#ep-map-id")?.value || null;
        draft.default_hidden = Boolean(container.querySelector("#ep-def-hid")?.checked);
      };

      container.querySelector("#btn-ep-back")?.addEventListener("click", () => {
        this.editingPackDraft = null;
        this.renderInto(container);
      });

      container.querySelector("#btn-ep-add-srd")?.addEventListener("click", () => {
        syncDraft();
        const idx = Number(container.querySelector("#ep-srd-sel")?.value);
        const m = srdMonsters[idx];
        if (!m) return;
        const qty = Math.max(1, Math.min(20, Number(container.querySelector("#ep-add-qty")?.value || 1)));
        draft.entries.push({
          id: "ee_" + Math.random().toString(36).slice(2, 8),
          name: m.name,
          cr: m.cr,
          size: m.size,
          hp: m.hp,
          ac: m.ac,
          speed: m.speed,
          creature_type: m.creature_type,
          abilities: { ...m.abilities },
          attacks: (m.attacks || []).map((a) => ({ ...a })),
          traits: m.traits || "",
          notes: "",
          qty,
          hidden: draft.default_hidden,
        });
        this.renderInto(container);
      });

      container.querySelector("#btn-ep-add-tpl")?.addEventListener("click", () => {
        syncDraft();
        const tid = container.querySelector("#ep-tpl-sel")?.value;
        const t = templates.find((x) => x.id === tid);
        if (!t) return;
        const qty = Math.max(1, Math.min(20, Number(container.querySelector("#ep-add-qty")?.value || 1)));
        draft.entries.push({
          id: "ee_" + Math.random().toString(36).slice(2, 8),
          name: t.name,
          cr: t.cr || "1/4",
          size: t.size || "medium",
          hp: t.hp || 20,
          ac: t.ac || 12,
          speed: t.speed || "30 ft",
          creature_type: t.creature_type || "",
          abilities: { ...(t.abilities || { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }) },
          attacks: (t.attacks || []).map((a) => ({ ...a })),
          traits: t.traits || "",
          notes: t.notes || "",
          qty,
          hidden: draft.default_hidden,
        });
        this.renderInto(container);
      });

      container.querySelectorAll("[data-ep-qty]").forEach((inp) => {
        inp.addEventListener("change", () => {
          syncDraft();
          draft.entries[Number(inp.dataset.epQty)].qty = Math.max(1, Math.min(20, Number(inp.value) || 1));
          this.renderInto(container);
        });
      });
      container.querySelectorAll("[data-ep-hid]").forEach((cb) => {
        cb.addEventListener("change", () => {
          draft.entries[Number(cb.dataset.epHid)].hidden = cb.checked;
        });
      });
      container.querySelectorAll("[data-ep-rm-entry]").forEach((btn) => {
        btn.addEventListener("click", () => {
          syncDraft();
          draft.entries.splice(Number(btn.dataset.epRmEntry), 1);
          this.renderInto(container);
        });
      });

      const doSave = async (deployAfter = false) => {
        syncDraft();
        const res = await this.ctx.sendAction("save_encounter_pack", draft);
        if (res?.ok) {
          this.editingPackDraft = null;
          if (deployAfter && res.pack?.id) {
            const dep = await this.ctx.sendAction("deploy_encounter_pack", {
              pack_id: res.pack.id,
              auto_roll_initiative: true,
            });
            if (dep?.ok) {
              this.ctx.showToast(`Deployed ${dep.spawned_count} enemies & rolled initiative!`, "success");
              this.subtab = "live";
            }
          } else {
            this.ctx.showToast(`Saved Encounter Pack "${res.pack.name}"!`, "success");
          }
          this.renderInto(container);
        }
      };

      container.querySelector("#btn-ep-save")?.addEventListener("click", () => doSave(false));
      container.querySelector("#btn-ep-save-deploy")?.addEventListener("click", () => doSave(true));
      return;
    }

    container.querySelector("#btn-ep-new")?.addEventListener("click", () => {
      this.editingPackDraft = {
        id: null,
        name: "New Encounter Pack",
        description: "",
        map_id: state.active_map_id || null,
        default_hidden: false,
        entries: [],
      };
      this.renderInto(container);
    });

    container.querySelector("#btn-ep-capture")?.addEventListener("click", () => {
      this.ctx.openModal(
        "Capture Active Map Enemies as Pack",
        `<form id="cap-ep-form" class="form-stack">
          <div><label class="field-label">Encounter Pack Name</label><input id="cap-ep-name" class="input" style="width:100%;" placeholder="e.g. Tavern Courtyard Ambush" required autofocus /></div>
          <div><label class="field-label">Notes</label><input id="cap-ep-desc" class="input" style="width:100%;" placeholder="Optional description..." /></div>
          <div style="display:flex; justify-content:flex-end; gap:8px;">
            <button type="button" class="btn btn-sm" id="modal-cancel">Cancel</button>
            <button type="submit" class="btn btn-primary btn-sm">Capture Pack</button>
          </div>
        </form>`,
        (root) => {
          root.querySelector("#modal-cancel")?.addEventListener("click", () => this.ctx.closeModal());
          root.querySelector("#cap-ep-form")?.addEventListener("submit", async (e) => {
            e.preventDefault();
            const res = await this.ctx.sendAction("capture_map_encounter_pack", {
              name: root.querySelector("#cap-ep-name").value.trim(),
              description: root.querySelector("#cap-ep-desc").value.trim(),
            });
            if (res?.ok) {
              this.ctx.showToast(`Captured "${res.pack.name}" (${res.pack.entries.length} enemies)!`, "success");
              this.ctx.closeModal();
            }
          });
        }
      );
    });

    container.querySelectorAll("[data-ep-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const found = packs.find((p) => p.id === btn.dataset.epEdit);
        if (!found) return;
        this.editingPackDraft = structuredClone(found);
        this.renderInto(container);
      });
    });

    container.querySelectorAll("[data-ep-del]").forEach((btn) => {
      btn.addEventListener("click", () => this.ctx.sendAction("delete_encounter_pack", { pack_id: btn.dataset.epDel }));
    });

    container.querySelectorAll("[data-ep-deploy]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const autoInit = btn.dataset.epInit === "1";
        const res = await this.ctx.sendAction("deploy_encounter_pack", {
          pack_id: btn.dataset.epDeploy,
          auto_roll_initiative: autoInit,
        });
        if (res?.ok) {
          this.ctx.showToast(
            autoInit
              ? `Deployed ${res.spawned_count} foes & rolled initiative!`
              : `Deployed ${res.spawned_count} foes onto the active map!`,
            "success"
          );
          this.subtab = "live";
          this.renderInto(container);
        }
      });
    });
  }
}
