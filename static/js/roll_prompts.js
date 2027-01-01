/** Feature 1: Group Roll Prompts, Secret Blind Rolls, Live Pass/Fail Resolver & DM Passive Stats Bar */

import { CONDITIONS, SKILL_DEFS, abilityMod, esc, fmtMod, initials, renderShortName } from "./utils.js";

const ABILITIES = [
  ["str", "Strength (STR)"],
  ["dex", "Dexterity (DEX)"],
  ["con", "Constitution (CON)"],
  ["int", "Intelligence (INT)"],
  ["wis", "Wisdom (WIS)"],
  ["cha", "Charisma (CHA)"],
];

export class RollPromptsController {
  constructor(ctx) {
    this.ctx = ctx;
    this.passiveBarCollapsed = false;
    this.draftKind = "save"; // "save" | "skill" | "ability" | "custom"
    this.draftKey = "dex";
    this.dismissedBannerPromptIds = new Set();
    this._lastPassiveSig = "";
    this._lastBannerSig = "";
  }

  _computePlayerMod(player, kind, key) {
    const s = player?.sheet;
    if (!s) return 0;
    const pb = Number(s.proficiency_bonus ?? 2);
    if (kind === "ability") {
      const ab = s.abilities?.[key] || {};
      return abilityMod(ab.score ?? 10, ab.mod_override);
    }
    if (kind === "save") {
      const ab = s.abilities?.[key] || {};
      if (ab.save_override !== null && ab.save_override !== undefined && ab.save_override !== "") {
        return Number(ab.save_override) || 0;
      }
      const base = abilityMod(ab.score ?? 10, ab.mod_override) + (ab.save_prof ? pb : 0);
      const itemBonus = (s.inventory || []).reduce((acc, it) => acc + (it.equipped ? Number(it.props?.save_bonus || 0) : 0), 0);
      return base + itemBonus;
    }
    if (kind === "skill") {
      const def = SKILL_DEFS.find((d) => d[0] === key);
      const abKey = def ? def[2] : "wis";
      const sk = s.skills?.[key] || {};
      if (sk.override !== null && sk.override !== undefined && sk.override !== "") {
        return Number(sk.override) || 0;
      }
      const ab = s.abilities?.[abKey] || {};
      return abilityMod(ab.score ?? 10, ab.mod_override) + pb * Number(sk.prof || 0);
    }
    return 0;
  }

  // =========================================================
  // DM PASSIVE STATS CHEAT-SHEET BAR (Below DM Topbar)
  // =========================================================
  renderPassiveBar(barEl) {
    if (!barEl) return;
    const state = this.ctx.getState();
    const isDM = state?.viewer?.role === "dm";
    const players = state?.players || [];
    const activePrompts = (state?.roll_prompts || []).filter((p) => p.active);

    const sig = JSON.stringify({
      isDM,
      collapsed: this.passiveBarCollapsed,
      activeCount: activePrompts.length,
      p: players.map((p) => [p.id, p.name, p.color, p.sheet?.character_name, p.sheet?.hp, p.sheet?.max_hp, p.passives]),
    });
    if (sig === this._lastPassiveSig) return;
    this._lastPassiveSig = sig;

    if (!isDM || players.length === 0) {
      barEl.classList.add("hidden");
      barEl.innerHTML = "";
      return;
    }

    barEl.classList.remove("hidden");
    if (this.passiveBarCollapsed) {
      barEl.innerHTML = `
        <div style="display:flex; align-items:center; justify-content:space-between; width:100%; gap:8px;">
          <span style="font-size:11px; color:var(--text-muted);">Party Passives (${players.length} heroes)</span>
          <div style="display:flex; gap:6px; align-items:center;">
            <button id="btn-passive-call-roll" class="btn btn-primary btn-xs" type="button">
              Call Roll${activePrompts.length ? ` (${activePrompts.length} live)` : ""}
            </button>
            <button id="btn-passive-toggle" class="btn btn-ghost btn-xs" type="button">Show Passives ▾</button>
          </div>
        </div>
      `;
    } else {
      const chipsHtml = players
        .map((p) => {
          const ps = p.passives || { ac: p.sheet?.ac ?? 10, perception: 10, investigation: 10, insight: 10, spell_dc: 10 };
          const cname = p.sheet?.character_name || p.name;
          return `
            <button type="button" class="passive-chip" data-open-sheet-pid="${esc(p.id)}" data-help="Click to open ${esc(cname)}'s character sheet. AC ${ps.ac} · Passive Perception ${ps.perception} · Passive Investigation ${ps.investigation} · Passive Insight ${ps.insight} · Spell DC ${ps.spell_dc}.">
              <span class="passive-dot" style="background:${esc(p.color)};">${esc(initials(cname))}</span>
              <span class="passive-name">${renderShortName(cname, 10)}</span>
              <span class="passive-stat mono">AC <b>${ps.ac}</b></span>
              <span class="passive-stat mono">PP <b>${ps.perception}</b></span>
              <span class="passive-stat mono">Inv <b>${ps.investigation}</b></span>
              <span class="passive-stat mono">Ins <b>${ps.insight}</b></span>
              <span class="passive-stat mono">DC <b>${ps.spell_dc}</b></span>
            </button>`;
        })
        .join("");

      barEl.innerHTML = `
        <div class="passive-chips-scroll">${chipsHtml}</div>
        <div style="display:flex; gap:5px; align-items:center; flex-shrink:0;">
          <button id="btn-passive-call-roll" class="btn btn-primary btn-xs" type="button" data-help="Broadcast a Group Saving Throw, Skill Check, or Secret Blind Roll to the party.">
            Call Roll${activePrompts.length ? ` (${activePrompts.length})` : ""}
          </button>
          <button id="btn-passive-toggle" class="btn btn-ghost btn-xs" type="button" title="Collapse passive strip">▴</button>
        </div>
      `;
    }

    barEl.querySelector("#btn-passive-toggle")?.addEventListener("click", () => {
      this.passiveBarCollapsed = !this.passiveBarCollapsed;
      this._lastPassiveSig = "";
      this.renderPassiveBar(barEl);
    });
    barEl.querySelector("#btn-passive-call-roll")?.addEventListener("click", () => {
      this.ctx.openPanel("roll-calls");
    });
    barEl.querySelectorAll("[data-open-sheet-pid]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.ctx.openPanel("sheet", { playerId: btn.dataset.openSheetPid });
      });
    });
  }

  // =========================================================
  // PLAYER FLOATING ROLL CALL BANNER (Digital or Physical Dice)
  // =========================================================
  renderPlayerBanner(bannerEl, isPopout = false) {
    if (!bannerEl) return;
    const state = this.ctx.getState();
    const isDM = state?.viewer?.role === "dm";
    const myPid = state?.viewer?.player_id;
    const prompts = (state?.roll_prompts || []).filter((p) => p.active);

    // Find newest active prompt targeting me that I haven't dismissed
    const activePrompt = [...prompts].reverse().find((p) => !this.dismissedBannerPromptIds.has(p.id)) || null;
    const myResp = activePrompt && myPid ? activePrompt.responses?.[myPid] || null : null;

    const sig = JSON.stringify({ isDM, isPopout, myPid, activePrompt, myResp });
    if (sig === this._lastBannerSig) return;
    this._lastBannerSig = sig;

    if (isDM || isPopout || !activePrompt || !myPid) {
      bannerEl.classList.add("hidden");
      bannerEl.innerHTML = "";
      return;
    }

    const me = (state.players || []).find((p) => p.id === myPid);
    const mod = this._computePlayerMod(me, activePrompt.kind, activePrompt.key);

    bannerEl.classList.remove("hidden");
    if (myResp) {
      bannerEl.innerHTML = `
        <div class="roll-prompt-card responded">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <span class="badge ${activePrompt.blind ? "badge-warning" : "badge-success"}">
              ${activePrompt.blind ? "Secret Blind Roll Sent" : `Rolled ${myResp.total}`}
            </span>
            <span>${esc(activePrompt.label)}</span>
            ${
              activePrompt.blind
                ? `<span style="font-size:12px; color:var(--text-secondary);">Only the Dungeon Master can see your result.</span>`
                : `<span class="mono" style="font-size:12px; color:var(--text-secondary);">${esc(myResp.details || "")}</span>`
            }
          </div>
          <button id="btn-prp-dismiss" class="btn btn-ghost btn-xs" type="button">Dismiss</button>
        </div>
      `;
      bannerEl.querySelector("#btn-prp-dismiss")?.addEventListener("click", () => {
        this.dismissedBannerPromptIds.add(activePrompt.id);
        this._lastBannerSig = "";
        this.renderPlayerBanner(bannerEl, isPopout);
      });
      return;
    }

    bannerEl.innerHTML = `
      <div class="roll-prompt-card">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
          <div style="display:flex; align-items:center; gap:7px; flex-wrap:wrap;">
            <span class="badge ${activePrompt.blind ? "badge-warning" : "badge-accent"}">
              ${activePrompt.blind ? "Blind Roll (Secret to DM)" : "DM Roll Call"}
            </span>
            <strong style="font-size:14px;">${esc(activePrompt.label)}</strong>
            <span class="badge mono">Your Mod: ${fmtMod(mod)}</span>
          </div>
          <button id="btn-prp-dismiss" class="btn btn-ghost btn-xs" type="button" title="Hide banner">✕</button>
        </div>
        ${activePrompt.note ? `<div style="font-size:12px; color:var(--text-secondary);">${esc(activePrompt.note)}</div>` : ""}

        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin-top:4px;">
          <div style="display:flex; gap:5px; align-items:center; flex-wrap:wrap;">
            <button id="btn-prp-dig" class="btn btn-primary btn-xs" type="button">Roll Digital (1d20${fmtMod(mod)})</button>
            <button id="btn-prp-adv" class="btn btn-xs" type="button">Adv</button>
            <button id="btn-prp-dis" class="btn btn-xs" type="button">Dis</button>
          </div>
          <form id="prp-phys-form" style="display:flex; gap:5px; align-items:center; flex-wrap:wrap;">
            <input id="prp-phys-num" class="input input-sm mono" type="number" placeholder="Physical #" style="width:86px;" required />
            <select id="prp-phys-mode" class="select select-sm" style="padding:3px 6px; font-size:11.5px;">
              <option value="total">Total</option>
              <option value="raw_d20">d20 (${fmtMod(mod)})</option>
            </select>
            <button class="btn btn-xs" type="submit">Send Physical</button>
          </form>
        </div>
      </div>
    `;

    bannerEl.querySelector("#btn-prp-dismiss")?.addEventListener("click", () => {
      this.dismissedBannerPromptIds.add(activePrompt.id);
      this._lastBannerSig = "";
      this.renderPlayerBanner(bannerEl, isPopout);
    });

    const submitDigital = async (mode) => {
      const res = await this.ctx.sendAction("respond_roll_prompt", {
        prompt_id: activePrompt.id,
        source: "digital",
        mode,
      });
      if (res?.ok && res.blind) {
        this.ctx.showToast("Secret blind roll sent directly to the DM!", "info");
      }
    };
    bannerEl.querySelector("#btn-prp-dig")?.addEventListener("click", () => submitDigital("normal"));
    bannerEl.querySelector("#btn-prp-adv")?.addEventListener("click", () => submitDigital("adv"));
    bannerEl.querySelector("#btn-prp-dis")?.addEventListener("click", () => submitDigital("dis"));

    bannerEl.querySelector("#prp-phys-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const raw = bannerEl.querySelector("#prp-phys-num").value;
      if (raw === "") return;
      const physMode = bannerEl.querySelector("#prp-phys-mode").value;
      const res = await this.ctx.sendAction("respond_roll_prompt", {
        prompt_id: activePrompt.id,
        source: "physical",
        physical_mode: physMode,
        raw_value: Number(raw),
      });
      if (res?.ok && res.blind) {
        this.ctx.showToast("Secret physical roll sent directly to the DM!", "info");
      }
    });
  }

  // =========================================================
  // DM ROLL CALLS & LIVE PASS/FAIL RESOLVER SIDE PANEL
  // =========================================================
  renderPanel(container) {
    const state = this.ctx.getState();
    if (!state || state.viewer?.role !== "dm") {
      container.innerHTML = `<div class="panel-card" style="color:var(--text-secondary);">Group Roll Calls are controlled by the Dungeon Master.</div>`;
      return;
    }

    const players = state.players || [];
    const prompts = [...(state.roll_prompts || [])].reverse();

    const keyOptionsHtml = () => {
      if (this.draftKind === "save" || this.draftKind === "ability") {
        return ABILITIES.map(([k, lbl]) => `<option value="${k}" ${this.draftKey === k ? "selected" : ""}>${esc(lbl)}</option>`).join("");
      }
      if (this.draftKind === "skill") {
        return SKILL_DEFS.map(([k, lbl, ab]) => `<option value="${k}" ${this.draftKey === k ? "selected" : ""}>${esc(lbl)} (${ab.toUpperCase()})</option>`).join("");
      }
      return `<option value="custom">Custom Check</option>`;
    };

    const condOpts = [`<option value="">No condition on fail</option>`]
      .concat(CONDITIONS.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`))
      .join("");

    const playerCheckboxes = players.length
      ? players
          .map(
            (p) => `
          <label class="cond-chip active" style="cursor:pointer; display:inline-flex; align-items:center; gap:4px;">
            <input type="checkbox" class="rc-target-cb hidden" value="${esc(p.id)}" checked />
            <span>${esc(p.sheet?.character_name || p.name)}</span>
          </label>`
          )
          .join("")
      : `<span style="font-size:11.5px; color:var(--text-muted);">No players seated yet.</span>`;

    container.innerHTML = `
      <div class="panel-card" style="background:var(--grad-upgrade);">
        <div class="panel-card-header">
          <h3>Call Group Roll / Save</h3>
          <span class="badge">${players.length} Players</span>
        </div>

        <!-- 1-Click Common Presets -->
        <div style="display:flex; gap:4px; flex-wrap:wrap; margin-bottom:9px;">
          <button type="button" class="btn btn-xs btn-pill" data-rc-preset="dex_save">DEX Save</button>
          <button type="button" class="btn btn-xs btn-pill" data-rc-preset="con_save">CON Save</button>
          <button type="button" class="btn btn-xs btn-pill" data-rc-preset="wis_save">WIS Save</button>
          <button type="button" class="btn btn-xs btn-pill" data-rc-preset="perception">Perception</button>
          <button type="button" class="btn btn-xs btn-pill" data-rc-preset="stealth_blind">Stealth (Blind)</button>
          <button type="button" class="btn btn-xs btn-pill" data-rc-preset="insight_blind">Insight (Blind)</button>
        </div>

        <form id="rc-create-form" class="form-stack" style="gap:8px;">
          <div style="display:grid; grid-template-columns:1fr 1.3fr; gap:7px;">
            <div>
              <label class="field-label">Roll Type</label>
              <select id="rc-kind" class="select select-sm" style="width:100%;">
                <option value="save" ${this.draftKind === "save" ? "selected" : ""}>Saving Throw</option>
                <option value="skill" ${this.draftKind === "skill" ? "selected" : ""}>Skill Check</option>
                <option value="ability" ${this.draftKind === "ability" ? "selected" : ""}>Ability Check</option>
                <option value="custom" ${this.draftKind === "custom" ? "selected" : ""}>Custom Check</option>
              </select>
            </div>
            <div>
              <label class="field-label">Ability / Skill</label>
              <select id="rc-key" class="select select-sm" style="width:100%;">${keyOptionsHtml()}</select>
            </div>
          </div>

          <div style="display:grid; grid-template-columns:1.5fr 0.7fr; gap:7px;">
            <div>
              <label class="field-label">Prompt Title (Optional)</label>
              <input id="rc-label" class="input input-sm" style="width:100%;" placeholder="Auto-filled (e.g. Fireball DEX Save)" />
            </div>
            <div>
              <label class="field-label">Hidden DC</label>
              <input id="rc-dc" class="input input-sm mono" type="number" min="1" max="40" placeholder="e.g. 15" style="width:100%;" />
            </div>
          </div>

          <div style="display:grid; grid-template-columns:1fr 1fr; gap:7px;">
            <div>
              <label class="field-label">Damage on Fail (Optional)</label>
              <input id="rc-dmg" class="input input-sm mono" style="width:100%;" placeholder="e.g. 8d6 fire or 14" />
            </div>
            <div>
              <label class="field-label">Condition on Fail</label>
              <select id="rc-cond" class="select select-sm" style="width:100%;">${condOpts}</select>
            </div>
          </div>

          <div style="display:flex; gap:14px; flex-wrap:wrap; align-items:center;">
            <label class="switch" data-help="Players click roll without seeing their own number — only the DM sees the true result.">
              <input id="rc-blind" type="checkbox" />
              <span>Secret Blind Roll</span>
            </label>
            <label class="switch" data-help="When applying damage, players who passed the DC automatically take half damage.">
              <input id="rc-half" type="checkbox" checked />
              <span>Half Damage on Pass</span>
            </label>
          </div>

          <div>
            <label class="field-label">Note to Players (Optional)</label>
            <input id="rc-note" class="input input-sm" style="width:100%;" placeholder="e.g. A burst of flame erupts from the chest!" />
          </div>

          <div>
            <label class="field-label">Target Players (click to toggle)</label>
            <div class="condition-chips">${playerCheckboxes}</div>
          </div>

          <button type="submit" class="btn btn-primary btn-sm" style="width:100%;" ${players.length === 0 ? "disabled" : ""}>
            Broadcast Roll Prompt to Selected Players
          </button>
        </form>
      </div>

      <!-- Active & Recent Prompts Resolver -->
      ${
        prompts.length === 0
          ? `<div class="panel-card" style="color:var(--text-muted); text-align:center; padding:18px;">No roll calls yet. Launch a group save, skill check, or blind roll above!</div>`
          : prompts.map((pr) => this._renderPromptResolverCard(pr, players)).join("")
      }
    `;

    this._bindPanelEvents(container, players, prompts);
  }

  _renderPromptResolverCard(pr, players) {
    const targets = pr.target_player_ids || [];
    const responses = pr.responses || {};
    const respondedCount = targets.filter((pid) => Boolean(responses[pid])).length;
    const failedCount = targets.filter((pid) => responses[pid] && responses[pid].passed === false).length;

    const rowsHtml = targets
      .map((pid) => {
        const pl = players.find((x) => x.id === pid);
        const cname = pl?.sheet?.character_name || pl?.name || "Player";
        const resp = responses[pid];
        let statusBadge = `<span class="badge">Waiting…</span>`;
        if (resp) {
          const natTag = resp.d20 === 20 ? " ★20" : resp.d20 === 1 ? " !1" : "";
          if (resp.passed === true) {
            statusBadge = `<span class="badge badge-success mono">PASS · ${resp.total}${natTag}</span>`;
          } else if (resp.passed === false) {
            statusBadge = `<span class="badge badge-enemy mono">FAIL · ${resp.total}${natTag}</span>`;
          } else {
            statusBadge = `<span class="badge badge-accent mono">${resp.total}${natTag}</span>`;
          }
        }
        return `
          <div class="rc-player-row">
            <div style="min-width:0;">
              <div style="font-size:12.5px;">${esc(cname)}</div>
              <div class="mono" style="font-size:10.5px; color:var(--text-muted);">
                ${resp ? esc(resp.details || "") : "Has not rolled yet"}
              </div>
            </div>
            <div style="display:flex; align-items:center; gap:5px; flex-shrink:0;">
              ${statusBadge}
              ${
                !resp && pr.active
                  ? `<button type="button" class="btn btn-xs" data-rc-dm-roll="${esc(pr.id)}" data-rc-pid="${esc(pid)}" title="Roll on behalf of player">Roll</button>`
                  : ""
              }
            </div>
          </div>`;
      })
      .join("");

    const hasOutcomeConfig = Boolean(pr.damage_expr || pr.condition_on_fail);

    return `
      <div class="panel-card" style="${pr.active ? "border-color:var(--border-strong);" : "opacity:0.78;"}">
        <div class="panel-card-header" style="margin-bottom:6px;">
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <strong>${esc(pr.label)}</strong>
            ${pr.dc !== null && pr.dc !== undefined ? `<span class="badge badge-accent mono">DC ${pr.dc}</span>` : ""}
            ${pr.blind ? `<span class="badge badge-warning">Blind</span>` : ""}
            <span class="badge mono">${respondedCount}/${targets.length}</span>
            ${!pr.active ? `<span class="badge">Closed</span>` : ""}
          </div>
          <div style="display:flex; gap:4px;">
            ${
              pr.active
                ? `<button type="button" class="btn btn-xs" data-rc-close="${esc(pr.id)}">Close</button>`
                : ""
            }
            <button type="button" class="btn btn-ghost btn-xs" data-rc-del="${esc(pr.id)}">✕</button>
          </div>
        </div>

        <div style="display:flex; flex-direction:column; gap:5px; margin-bottom:8px;">
          ${rowsHtml}
        </div>

        <!-- 1-Click Outcome Resolver -->
        <div style="padding-top:8px; border-top:1px solid var(--border); display:flex; flex-direction:column; gap:6px;">
          <div style="display:flex; gap:5px; align-items:center; flex-wrap:wrap;">
            <input type="text" class="input input-sm mono" data-rc-dmg-in="${esc(pr.id)}" value="${esc(pr.damage_expr || "")}" placeholder="Damage dice or flat # (e.g. 8d6 or 18)" style="flex:1; min-width:135px;" />
            <button type="button" class="btn btn-enemy btn-xs" data-rc-apply="${esc(pr.id)}" data-rc-scope="failed_and_half" data-help="Roll/apply full damage + condition to Failed players, and half damage to Passed players (if Half on Pass enabled).">
              Apply ${pr.half_on_save ? "Fail / ½ Pass" : "to Failed"}
            </button>
            ${
              pr.half_on_save
                ? `<button type="button" class="btn btn-xs" data-rc-apply="${esc(pr.id)}" data-rc-scope="failed_only">Failed Only (${failedCount})</button>`
                : ""
            }
          </div>
          ${
            pr.condition_on_fail
              ? `<div style="font-size:11px; color:var(--text-muted);">Condition on fail: <strong>${esc(pr.condition_on_fail)}</strong></div>`
              : hasOutcomeConfig
                ? ""
                : ""
          }
          ${
            pr.applied_summary
              ? `<div style="font-size:11.5px; color:var(--success-text); padding:5px 8px; border-radius:7px; background:var(--success-soft);">Applied: ${esc(pr.applied_summary)}</div>`
              : ""
          }
        </div>
      </div>`;
  }

  _bindPanelEvents(container, players, prompts) {
    const kindSel = container.querySelector("#rc-kind");
    const keySel = container.querySelector("#rc-key");

    const populateKeys = (kind, preferredKey = null) => {
      if (!keySel) return;
      if (kind === "save" || kind === "ability") {
        keySel.innerHTML = ABILITIES.map(([k, lbl]) => `<option value="${k}">${esc(lbl)}</option>`).join("");
        keySel.value = preferredKey && ABILITIES.some((a) => a[0] === preferredKey) ? preferredKey : "dex";
      } else if (kind === "skill") {
        keySel.innerHTML = SKILL_DEFS.map(([k, lbl, ab]) => `<option value="${k}">${esc(lbl)} (${ab.toUpperCase()})</option>`).join("");
        keySel.value = preferredKey && SKILL_DEFS.some((s) => s[0] === preferredKey) ? preferredKey : "perception";
      } else {
        keySel.innerHTML = `<option value="custom">Custom Check</option>`;
      }
      this.draftKind = kind;
      this.draftKey = keySel.value;
    };

    kindSel?.addEventListener("change", () => populateKeys(kindSel.value));
    keySel?.addEventListener("change", () => {
      this.draftKey = keySel.value;
    });

    // Quick preset pills
    const presets = {
      dex_save: { kind: "save", key: "dex", blind: false, label: "DEX Saving Throw" },
      con_save: { kind: "save", key: "con", blind: false, label: "CON Saving Throw" },
      wis_save: { kind: "save", key: "wis", blind: false, label: "WIS Saving Throw" },
      perception: { kind: "skill", key: "perception", blind: false, label: "Perception Check" },
      stealth_blind: { kind: "skill", key: "stealth", blind: true, label: "Stealth Check" },
      insight_blind: { kind: "skill", key: "insight", blind: true, label: "Insight Check" },
    };
    container.querySelectorAll("[data-rc-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pr = presets[btn.dataset.rcPreset];
        if (!pr) return;
        kindSel.value = pr.kind;
        populateKeys(pr.kind, pr.key);
        container.querySelector("#rc-label").value = pr.label;
        container.querySelector("#rc-blind").checked = pr.blind;
      });
    });

    container.querySelectorAll(".rc-target-cb").forEach((cb) => {
      cb.addEventListener("change", () => cb.closest("label")?.classList.toggle("active", cb.checked));
    });

    container.querySelector("#rc-create-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const targetIds = [...container.querySelectorAll(".rc-target-cb:checked")].map((cb) => cb.value);
      if (targetIds.length === 0) {
        this.ctx.showToast("Select at least one player to prompt.", "warning");
        return;
      }
      const dcRaw = container.querySelector("#rc-dc").value.trim();
      const res = await this.ctx.sendAction("create_roll_prompt", {
        kind: kindSel.value,
        key: keySel.value,
        label: container.querySelector("#rc-label").value.trim(),
        dc: dcRaw !== "" ? Number(dcRaw) : null,
        blind: container.querySelector("#rc-blind").checked,
        damage_expr: container.querySelector("#rc-dmg").value.trim(),
        half_on_save: container.querySelector("#rc-half").checked,
        condition_on_fail: container.querySelector("#rc-cond").value,
        note: container.querySelector("#rc-note").value.trim(),
        target_player_ids: targetIds,
      });
      if (res?.ok) {
        this.ctx.showToast(`Roll prompt broadcast to ${targetIds.length} player(s)!`, "success");
      }
    });

    container.querySelectorAll("[data-rc-dm-roll]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.ctx.sendAction("respond_roll_prompt", {
          prompt_id: btn.dataset.rcDmRoll,
          player_id: btn.dataset.rcPid,
          source: "digital",
          mode: "normal",
        });
      });
    });

    container.querySelectorAll("[data-rc-apply]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const prId = btn.dataset.rcApply;
        const scope = btn.dataset.rcScope || "failed_and_half";
        const dmgVal = container.querySelector(`[data-rc-dmg-in="${CSS.escape(prId)}"]`)?.value.trim() || "";
        const res = await this.ctx.sendAction("apply_roll_prompt_outcomes", {
          prompt_id: prId,
          scope,
          damage_expr: dmgVal,
          apply_damage: Boolean(dmgVal),
          apply_condition: true,
        });
        if (res?.ok) {
          this.ctx.showToast(res.summary || "Outcomes applied!", "success");
        }
      });
    });

    container.querySelectorAll("[data-rc-close]").forEach((btn) => {
      btn.addEventListener("click", () => this.ctx.sendAction("close_roll_prompt", { prompt_id: btn.dataset.rcClose, active: false }));
    });
    container.querySelectorAll("[data-rc-del]").forEach((btn) => {
      btn.addEventListener("click", () => this.ctx.sendAction("delete_roll_prompt", { prompt_id: btn.dataset.rcDel }));
    });
  }
}
