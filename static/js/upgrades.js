/** DM Presaved Player Updates / Upgrades Controller:
 *  - Presave stat overwrites (HP, Max HP, Temp HP, AC, Level, Speed, Abilities, Spell Slots)
 *  - Load Character Sheet PDFs (single review or multi-PDF batch) straight into Presaved Upgrades
 *  - Strictly ADD items, coins, spells, and notes without overwriting existing player inventory
 *  - Push to a single player, selected players, or the entire party with 1 click
 */

import { esc } from "./utils.js";

const ABILITIES = ["str", "dex", "con", "int", "wis", "cha"];
const SPELL_LEVELS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

export class UpgradesController {
  constructor(ctx) {
    this.ctx = ctx;
    this.editingId = null;
    this.draftData = null; // Pre-filled draft (e.g. from PDF upload or existing upgrade)
    this.draftItems = [];
    this.draftSpells = [];
    this.showForm = false;
    this.pdfStatusMsg = "";
  }

  _startDraft(existing = null) {
    this.showForm = true;
    this.editingId = existing && existing.id ? existing.id : null;
    this.draftData = existing ? JSON.parse(JSON.stringify(existing)) : null;
    this.draftItems = existing ? (existing.add_items || []).map((x) => ({ ...x })) : [];
    this.draftSpells = existing ? (existing.add_spells || []).map((x) => ({ ...x })) : [];
  }

  _snapshotFormIntoDraft(container) {
    const form = container.querySelector("#upg-editor-form");
    if (!form) return;
    const readVal = (sel) => {
      const v = form.querySelector(sel)?.value?.trim();
      return v === "" || v === undefined ? null : v;
    };
    const stat_overrides = {};
    const lvl = readVal("#upg-st-level");
    const maxHp = readVal("#upg-st-maxhp");
    const hp = readVal("#upg-st-hp");
    const tempHp = readVal("#upg-st-temphp");
    const ac = readVal("#upg-st-ac");
    const prof = readVal("#upg-st-prof");
    const speed = readVal("#upg-st-speed");
    if (lvl !== null) stat_overrides.level = Number(lvl);
    if (maxHp !== null) stat_overrides.max_hp = Number(maxHp);
    if (hp !== null) stat_overrides.hp = Number(hp);
    if (tempHp !== null) stat_overrides.temp_hp = Number(tempHp);
    if (ac !== null) stat_overrides.ac = Number(ac);
    if (prof !== null) stat_overrides.proficiency_bonus = Number(prof);
    if (speed !== null) stat_overrides.speed = speed;

    const abilities = {};
    for (const k of ABILITIES) {
      const v = readVal(`#upg-ab-${k}`);
      if (v !== null) abilities[k] = Number(v);
    }
    if (Object.keys(abilities).length) stat_overrides.abilities = abilities;

    const spell_slots_max = {};
    for (const sl of SPELL_LEVELS) {
      const v = readVal(`#upg-slot-${sl}`);
      if (v !== null) spell_slots_max[sl] = Math.max(0, Number(v));
    }
    if (Object.keys(spell_slots_max).length) stat_overrides.spell_slots_max = spell_slots_max;

    // Preserve extra PDF-extracted text overrides like class_name/race/hit_dice if present
    if (this.draftData?.stat_overrides?.class_name) stat_overrides.class_name = this.draftData.stat_overrides.class_name;
    if (this.draftData?.stat_overrides?.race) stat_overrides.race = this.draftData.stat_overrides.race;
    if (this.draftData?.stat_overrides?.hit_dice) stat_overrides.hit_dice = this.draftData.stat_overrides.hit_dice;

    this.draftData = {
      id: this.editingId,
      title: form.querySelector("#upg-title")?.value || "",
      description: form.querySelector("#upg-desc")?.value || "",
      target_player_id: form.querySelector("#upg-default-target")?.value || null,
      stat_overrides,
      heal_to_max: !!form.querySelector("#upg-heal-max")?.checked,
      xp_add: Math.max(0, Number(form.querySelector("#upg-xp-add")?.value || 0)),
      add_items: this.draftItems,
      add_currency: {
        pp: Math.max(0, Number(form.querySelector("#upg-coin-pp")?.value || 0)),
        gp: Math.max(0, Number(form.querySelector("#upg-coin-gp")?.value || 0)),
        sp: Math.max(0, Number(form.querySelector("#upg-coin-sp")?.value || 0)),
        cp: Math.max(0, Number(form.querySelector("#upg-coin-cp")?.value || 0)),
        ep: 0,
      },
      add_spells: this.draftSpells,
      append_features: form.querySelector("#upg-app-feat")?.value || "",
      append_notes: form.querySelector("#upg-app-notes")?.value || "",
    };
  }

  async _handlePdfFiles(files, container) {
    const pdfs = Array.from(files || []).filter(
      (f) => f && (f.name.toLowerCase().endsWith(".pdf") || f.type === "application/pdf")
    );
    if (!pdfs.length) {
      this.ctx.showToast("Please select one or more D&D 5e character sheet PDF files.", "warning");
      return;
    }

    const dmToken = this.ctx.getAuth()?.token || "";

    // Single PDF -> parse and open directly inside the editor form so DM can review/trim/push!
    if (pdfs.length === 1) {
      const fd = new FormData();
      fd.append("file", pdfs[0]);
      fd.append("auto_save", "false");
      try {
        const res = await fetch("/api/upgrades/parse-pdf", {
          method: "POST",
          headers: { "X-DM-Token": dmToken },
          body: fd,
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Could not parse PDF.");
        this._startDraft(data.draft);
        const matchNote = data.matched_player_name
          ? `Auto-matched to ${data.matched_player_name}.`
          : "Choose a player or All Party Players when pushing.";
        this.pdfStatusMsg = `Loaded from ${pdfs[0].name} (${data.parsed_summary?.items_count || 0} items, ${data.parsed_summary?.spells_count || 0} spells). ${matchNote}`;
        this.renderInto(container);
        this.ctx.showToast(`Loaded "${data.draft.title}" from PDF — review & click Presave Upgrade!`, "success");
      } catch (err) {
        this.ctx.showToast(err.message, "error");
      }
      return;
    }

    // Multiple PDFs -> batch parse and auto-save ready-to-push Presaved Upgrades for the party!
    let created = 0;
    let failed = 0;
    for (const file of pdfs) {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("auto_save", "true");
      try {
        const res = await fetch("/api/upgrades/parse-pdf", {
          method: "POST",
          headers: { "X-DM-Token": dmToken },
          body: fd,
        });
        if (res.ok) created++;
        else failed++;
      } catch {
        failed++;
      }
    }
    if (created > 0) {
      this.ctx.showToast(
        `Loaded ${created} presaved upgrade${created === 1 ? "" : "s"} from PDFs${failed ? ` (${failed} failed)` : ""}! Ready to push.`,
        "success"
      );
    } else {
      this.ctx.showToast("Could not parse the selected PDF files.", "error");
    }
  }

  renderInto(container) {
    const state = this.ctx.getState();
    if (!state || state.viewer?.role !== "dm") {
      container.innerHTML = `<div class="panel-card" style="color:var(--text-secondary);">Presaved Upgrades are managed by the Dungeon Master.</div>`;
      return;
    }

    const updates = state.presaved_updates || [];
    const players = state.players || [];
    const itemTemplates = state.item_templates || [];
    const editing = this.draftData || (this.editingId ? updates.find((u) => u.id === this.editingId) : null);

    container.innerHTML = `
      <div class="panel-card" style="background:var(--grad-upgrade);">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin-bottom:8px;">
          <div>
            <div style="font-size:14px;">Presaved Player Upgrades</div>
            <div style="font-size:11.5px; color:var(--text-secondary); margin-top:2px;">
              Filled stats overwrite player values · Items, gold, spells &amp; notes always ADD without erasing inventory.
            </div>
          </div>
          <div style="display:flex; gap:5px; flex-wrap:wrap;">
            <label class="btn btn-xs" style="cursor:pointer;" data-help="Load 1 PDF to review in the upgrade form, or select multiple party PDFs at once to auto-create presaved upgrades.">
              Load PDF(s)
              <input id="upg-pdf-upload-input" type="file" accept=".pdf,application/pdf" multiple class="hidden" />
            </label>
            <button id="btn-upg-toggle-new" class="btn btn-primary btn-xs" type="button" data-help="Open or close the manual Presaved Upgrade editor.">
              ${this.showForm ? "Cancel Form" : "+ New Upgrade"}
            </button>
          </div>
        </div>

        <div id="upg-pdf-dropzone" class="dropzone" style="padding:10px 12px; font-size:12px;" data-help="Drag and drop 1 or more D&D 5e character sheet PDFs here to prepare upgrades for one player or the entire party.">
          Drop D&amp;D 5e Character Sheet PDF(s) here — loads stats, spell slots, spells &amp; gear ready to push to 1 player or everyone
        </div>
      </div>

      ${this.showForm ? this._renderEditorForm(editing, players, itemTemplates) : ""}

      <div style="display:flex; flex-direction:column; gap:10px;">
        ${
          updates.length === 0
            ? `<div class="panel-card" style="color:var(--text-muted); text-align:center; padding:20px;">
                 No presaved upgrades yet. Click <strong>Load PDF(s)</strong> or <strong>+ New Upgrade</strong> to prepare level-ups, buffs, or reward drops ahead of time.
               </div>`
            : updates.map((u) => this._renderUpgradeCard(u, players)).join("")
        }
      </div>
    `;

    this._bindEvents(container, updates, players, itemTemplates);
  }

  _renderUpgradeCard(u, players) {
    const stats = u.stat_overrides || {};
    const statPills = [];
    const labelMap = {
      level: "Level",
      max_hp: "Max HP",
      hp: "HP",
      temp_hp: "Temp HP",
      ac: "AC",
      speed: "Speed",
      proficiency_bonus: "Prof",
      hit_dice: "Hit Dice",
      initiative_bonus: "Init",
    };
    for (const [k, lbl] of Object.entries(labelMap)) {
      if (stats[k] !== undefined && stats[k] !== null && stats[k] !== "") {
        statPills.push(`<span class="upgrade-pill stat-overwrite">${lbl} → ${esc(stats[k])}</span>`);
      }
    }
    if (u.heal_to_max) {
      statPills.push(`<span class="upgrade-pill stat-overwrite">Heal to Max HP</span>`);
    }
    if (stats.abilities) {
      for (const [ab, val] of Object.entries(stats.abilities)) {
        statPills.push(`<span class="upgrade-pill stat-overwrite">${ab.toUpperCase()} → ${val}</span>`);
      }
    }
    if (stats.spell_slots_max) {
      for (const [lvl, mx] of Object.entries(stats.spell_slots_max)) {
        statPills.push(`<span class="upgrade-pill stat-overwrite">L${lvl} Slots → ${mx}</span>`);
      }
    }

    const addPills = [];
    if (u.xp_add > 0) addPills.push(`<span class="upgrade-pill inv-add">+${u.xp_add} XP</span>`);
    for (const it of (u.add_items || []).slice(0, 12)) {
      addPills.push(`<span class="upgrade-pill inv-add">+${it.qty || 1}× ${esc(it.name)}</span>`);
    }
    if ((u.add_items || []).length > 12) {
      addPills.push(`<span class="upgrade-pill inv-add">+${u.add_items.length - 12} more items</span>`);
    }
    const cur = u.add_currency || {};
    for (const coin of ["pp", "gp", "ep", "sp", "cp"]) {
      if ((cur[coin] || 0) > 0) {
        addPills.push(`<span class="upgrade-pill inv-add">+${cur[coin]} ${coin.toUpperCase()}</span>`);
      }
    }
    for (const sp of (u.add_spells || []).slice(0, 8)) {
      addPills.push(`<span class="upgrade-pill inv-add">+Spell: ${esc(sp.name)}</span>`);
    }
    if ((u.add_spells || []).length > 8) {
      addPills.push(`<span class="upgrade-pill inv-add">+${u.add_spells.length - 8} more spells</span>`);
    }
    if (u.append_features) addPills.push(`<span class="upgrade-pill inv-add">+Features</span>`);
    if (u.append_notes) addPills.push(`<span class="upgrade-pill inv-add">+Notes</span>`);

    const hist = u.pushed_history || [];
    const defaultTarget = u.target_player_id || "__all__";

    return `
      <div class="upgrade-card" data-upg-id="${esc(u.id)}">
        <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:8px;">
          <div style="min-width:0;">
            <div style="font-size:14px;">${esc(u.title)}</div>
            ${u.description ? `<div style="font-size:12px; color:var(--text-secondary); margin-top:2px;">${esc(u.description)}</div>` : ""}
          </div>
          <div style="display:flex; gap:4px; flex-shrink:0;">
            <button class="btn btn-ghost btn-xs" data-upg-edit="${esc(u.id)}" type="button">Edit</button>
            <button class="btn btn-danger-ghost btn-xs" data-upg-del="${esc(u.id)}" type="button">✕</button>
          </div>
        </div>

        ${
          statPills.length
            ? `<div class="upgrade-pill-row">${statPills.join("")}</div>`
            : ""
        }
        ${
          addPills.length
            ? `<div class="upgrade-pill-row">${addPills.join("")}</div>`
            : ""
        }

        <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; padding-top:6px; border-top:1px solid var(--border);">
          <select class="select select-sm" data-upg-target="${esc(u.id)}" style="flex:1; min-width:140px;">
            <option value="__all__" ${defaultTarget === "__all__" ? "selected" : ""}>All Party Players (${players.length})</option>
            ${players
              .map(
                (p) =>
                  `<option value="${esc(p.id)}" ${p.id === defaultTarget ? "selected" : ""}>${esc(
                    p.sheet.character_name || p.name
                  )} (${esc(p.name)})</option>`
              )
              .join("")}
          </select>
          <button class="btn btn-primary btn-xs" data-upg-push="${esc(u.id)}" data-help="Apply this upgrade immediately to the selected player or everyone in the party without erasing their existing inventory." type="button" ${players.length === 0 ? "disabled" : ""}>
            Push Upgrade
          </button>
        </div>

        ${
          hist.length
            ? `<div style="font-size:11px; color:var(--text-muted);">
                 Last pushed to ${esc(hist[0].player_name)} (${hist.length} total push${hist.length === 1 ? "" : "es"})
               </div>`
            : ""
        }
      </div>
    `;
  }

  _renderEditorForm(existing, players, itemTemplates) {
    const s = existing?.stat_overrides || {};
    const ab = s.abilities || {};
    const slotsMax = s.spell_slots_max || {};
    const cur = existing?.add_currency || {};
    return `
      <div class="panel-card" style="border-color:var(--border-strong);">
        <div class="panel-card-header">
          <h3>${this.editingId ? "Edit Presaved Upgrade" : "Create Presaved Upgrade"}</h3>
          <div style="display:flex; align-items:center; gap:5px;">
            <label class="btn btn-xs" style="cursor:pointer;" data-help="Fill this form automatically from a D&D 5e character sheet PDF.">
              Import PDF into Form
              <input id="upg-form-pdf-input" type="file" accept=".pdf,application/pdf" class="hidden" />
            </label>
            <span class="badge">Safe Inventory Merge</span>
          </div>
        </div>

        ${
          this.pdfStatusMsg
            ? `<div style="font-size:11.5px; color:var(--success-text); background:var(--success-soft); border:1px solid var(--border); padding:6px 9px; border-radius:8px; margin-bottom:9px;">
                 ${esc(this.pdfStatusMsg)}
               </div>`
            : ""
        }

        <form id="upg-editor-form" class="form-stack">
          <div class="form-row">
            <div>
              <label class="field-label">Upgrade Title</label>
              <input id="upg-title" class="input input-sm" style="width:100%;" placeholder="e.g. Level 5 Power Spike" value="${esc(existing?.title || "")}" required />
            </div>
            <div>
              <label class="field-label">Default Target (Optional)</label>
              <select id="upg-default-target" class="select select-sm" style="width:100%;">
                <option value="">All Party / Choose on Push</option>
                ${players
                  .map(
                    (p) =>
                      `<option value="${esc(p.id)}" ${existing?.target_player_id === p.id ? "selected" : ""}>${esc(
                        p.sheet.character_name || p.name
                      )}</option>`
                  )
                  .join("")}
              </select>
            </div>
          </div>

          <div>
            <label class="field-label">Summary / Description</label>
            <input id="upg-desc" class="input input-sm" style="width:100%;" placeholder="What this upgrade grants..." value="${esc(existing?.description || "")}" />
          </div>

          <!-- Selective Stat Overwrites -->
          <div style="padding:10px; border-radius:9px; background:var(--bg-input); border:1px solid var(--border);">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; margin-bottom:7px;">
              <span style="font-size:11.5px; color:var(--warning-text);">
                Stat Overwrites — Leave any field blank to keep the player's current value
              </span>
              <button id="btn-upg-clear-stats" class="btn btn-ghost btn-xs" type="button" data-help="Clear all stat overwrite fields so this upgrade only adds items, coins, or spells.">Clear Stats</button>
            </div>
            <div style="display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:6px;">
              <div><label class="field-label">Level</label><input id="upg-st-level" type="number" class="input input-sm" style="width:100%;" placeholder="—" value="${s.level ?? ""}" /></div>
              <div><label class="field-label">Max HP</label><input id="upg-st-maxhp" type="number" class="input input-sm" style="width:100%;" placeholder="—" value="${s.max_hp ?? ""}" /></div>
              <div><label class="field-label">Current HP</label><input id="upg-st-hp" type="number" class="input input-sm" style="width:100%;" placeholder="—" value="${s.hp ?? ""}" /></div>
              <div><label class="field-label">Temp HP</label><input id="upg-st-temphp" type="number" class="input input-sm" style="width:100%;" placeholder="—" value="${s.temp_hp ?? ""}" /></div>
              <div><label class="field-label">AC</label><input id="upg-st-ac" type="number" class="input input-sm" style="width:100%;" placeholder="—" value="${s.ac ?? ""}" /></div>
              <div><label class="field-label">Prof Bonus</label><input id="upg-st-prof" type="number" class="input input-sm" style="width:100%;" placeholder="—" value="${s.proficiency_bonus ?? ""}" /></div>
              <div><label class="field-label">Speed</label><input id="upg-st-speed" type="text" class="input input-sm" style="width:100%;" placeholder="—" value="${esc(s.speed ?? "")}" /></div>
              <div><label class="field-label">+XP (Add)</label><input id="upg-xp-add" type="number" class="input input-sm" style="width:100%;" placeholder="0" value="${existing?.xp_add || ""}" /></div>
            </div>

            <div style="display:grid; grid-template-columns:repeat(6, minmax(0, 1fr)); gap:5px; margin-top:8px;">
              ${ABILITIES.map(
                (k) => `
                  <div>
                    <label class="field-label">${k.toUpperCase()}</label>
                    <input id="upg-ab-${k}" type="number" class="input input-sm" style="width:100%;" placeholder="—" value="${ab[k] ?? ""}" />
                  </div>
                `
              ).join("")}
            </div>

            <div style="margin-top:8px;">
              <label class="field-label">Max Spell Slots Overwrite (L1–L9, optional)</label>
              <div style="display:grid; grid-template-columns:repeat(9, minmax(0, 1fr)); gap:4px;">
                ${SPELL_LEVELS.map(
                  (sl) => `
                    <div>
                      <div style="font-size:10px; color:var(--text-muted); text-align:center;">L${sl}</div>
                      <input id="upg-slot-${sl}" type="number" min="0" class="input input-sm mono" style="width:100%; padding:4px 2px; text-align:center;" placeholder="—" value="${slotsMax[sl] ?? ""}" />
                    </div>
                  `
                ).join("")}
              </div>
            </div>

            <label style="display:inline-flex; align-items:center; gap:6px; margin-top:8px; font-size:12px; cursor:pointer;">
              <input id="upg-heal-max" type="checkbox" ${existing?.heal_to_max ? "checked" : ""} />
              Restore HP to full Max HP when pushed
            </label>
          </div>

          <!-- Strictly Additive Inventory & Currency -->
          <div style="padding:10px; border-radius:9px; background:var(--bg-input); border:1px solid var(--border);">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; margin-bottom:7px; flex-wrap:wrap;">
              <span style="font-size:11.5px; color:var(--success-text);">
                Add to Inventory &amp; Coins — Safely stacks/appends without overwriting existing gear
              </span>
              <div style="display:flex; gap:4px;">
                ${this.draftItems.length ? `<button id="btn-upg-clear-items" class="btn btn-ghost btn-xs" type="button" data-help="Remove all queued items from this upgrade (useful if the player already owns their PDF gear).">Clear Items (${this.draftItems.length})</button>` : ""}
                <button id="btn-upg-zero-coins" class="btn btn-ghost btn-xs" type="button" data-help="Reset all additive currency fields to 0.">Zero Coins</button>
              </div>
            </div>

            <div style="display:flex; gap:5px; flex-wrap:wrap; margin-bottom:7px;">
              <input id="upg-item-name" class="input input-sm" style="flex:2; min-width:120px;" placeholder="Item name to add..." />
              <input id="upg-item-qty" type="number" min="1" value="1" class="input input-sm" style="width:58px;" title="Quantity" />
              <select id="upg-item-rarity" class="select select-sm" style="width:100px;">
                <option>Common</option><option>Uncommon</option><option>Rare</option><option>Very Rare</option><option>Legendary</option>
              </select>
              <button id="btn-upg-add-item" class="btn btn-xs" type="button">+ Add</button>
            </div>

            ${
              itemTemplates.length
                ? `<div style="display:flex; gap:5px; margin-bottom:7px;">
                     <select id="upg-pick-tpl" class="select select-sm" style="flex:1;">
                       <option value="">Quick-add from Custom Item Library...</option>
                       ${itemTemplates.map((t) => `<option value="${esc(t.id)}">${esc(t.name)} (${esc(t.rarity)})</option>`).join("")}
                     </select>
                     <button id="btn-upg-add-tpl" class="btn btn-xs" type="button">Add Item</button>
                   </div>`
                : ""
            }

            <div id="upg-draft-items" style="display:flex; flex-direction:column; gap:4px; margin-bottom:8px; max-height:170px; overflow-y:auto;">
              ${
                this.draftItems.length === 0
                  ? `<div style="font-size:11.5px; color:var(--text-muted);">No items queued yet.</div>`
                  : this.draftItems
                      .map(
                        (it, idx) => `
                          <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; padding:4px 8px; background:var(--bg-surface); border-radius:7px; font-size:12px;">
                            <span>+${it.qty}× ${esc(it.name)} <span style="color:var(--text-muted);">(${esc(it.rarity)})</span></span>
                            <button class="btn btn-ghost btn-xs" data-upg-rm-item="${idx}" type="button">✕</button>
                          </div>
                        `
                      )
                      .join("")
              }
            </div>

            <div style="display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:6px;">
              <div><label class="field-label">+PP</label><input id="upg-coin-pp" type="number" min="0" class="input input-sm" style="width:100%;" value="${cur.pp || 0}" /></div>
              <div><label class="field-label">+GP</label><input id="upg-coin-gp" type="number" min="0" class="input input-sm" style="width:100%;" value="${cur.gp || 0}" /></div>
              <div><label class="field-label">+SP</label><input id="upg-coin-sp" type="number" min="0" class="input input-sm" style="width:100%;" value="${cur.sp || 0}" /></div>
              <div><label class="field-label">+CP</label><input id="upg-coin-cp" type="number" min="0" class="input input-sm" style="width:100%;" value="${cur.cp || 0}" /></div>
            </div>
          </div>

          <!-- Append Spells & Notes -->
          <div style="padding:10px; border-radius:9px; background:var(--bg-input); border:1px solid var(--border);">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; margin-bottom:6px;">
              <span style="font-size:11.5px; color:var(--text-secondary);">Add Spells &amp; Append Notes (Non-Destructive)</span>
              ${this.draftSpells.length ? `<button id="btn-upg-clear-spells" class="btn btn-ghost btn-xs" type="button">Clear Spells (${this.draftSpells.length})</button>` : ""}
            </div>
            <div style="display:flex; gap:5px; margin-bottom:6px;">
              <input id="upg-sp-name" class="input input-sm" style="flex:1;" placeholder="Spell name (e.g. Revivify)" />
              <input id="upg-sp-lvl" type="number" min="0" max="9" value="1" class="input input-sm" style="width:56px;" title="Spell level" />
              <button id="btn-upg-add-spell" class="btn btn-xs" type="button">+ Spell</button>
            </div>
            ${
              this.draftSpells.length
                ? `<div style="display:flex; flex-wrap:wrap; gap:4px; margin-bottom:7px;">
                     ${this.draftSpells
                       .map(
                         (sp, idx) => `
                           <span class="upgrade-pill inv-add">
                             ${esc(sp.name)} (L${sp.level})
                             <button type="button" data-upg-rm-sp="${idx}" style="border:none; background:none; color:inherit; cursor:pointer; padding:0 0 0 4px;">✕</button>
                           </span>
                         `
                       )
                       .join("")}
                   </div>`
                : ""
            }
            <div class="form-row">
              <div>
                <label class="field-label">Append Features</label>
                <input id="upg-app-feat" class="input input-sm" style="width:100%;" placeholder="Appends to Features..." value="${esc(existing?.append_features || "")}" />
              </div>
              <div>
                <label class="field-label">Append Notes</label>
                <input id="upg-app-notes" class="input input-sm" style="width:100%;" placeholder="Appends to Notes..." value="${esc(existing?.append_notes || "")}" />
              </div>
            </div>
          </div>

          <button class="btn btn-primary btn-sm" type="submit">${this.editingId ? "Save Changes" : "Presave Upgrade"}</button>
        </form>
      </div>
    `;
  }

  _bindEvents(container, updates, players, itemTemplates) {
    // PDF file picker (header — supports 1 or multiple PDFs)
    container.querySelector("#upg-pdf-upload-input")?.addEventListener("change", async (e) => {
      const files = e.target.files;
      if (files && files.length) await this._handlePdfFiles(files, container);
      e.target.value = "";
    });

    // PDF file picker (inside form)
    container.querySelector("#upg-form-pdf-input")?.addEventListener("change", async (e) => {
      const files = e.target.files;
      if (files && files.length) await this._handlePdfFiles([files[0]], container);
      e.target.value = "";
    });

    // Drag & Drop PDF dropzone
    const dz = container.querySelector("#upg-pdf-dropzone");
    if (dz) {
      dz.addEventListener("dragover", (e) => {
        e.preventDefault();
        dz.classList.add("drag-over");
      });
      dz.addEventListener("dragleave", () => dz.classList.remove("drag-over"));
      dz.addEventListener("drop", async (e) => {
        e.preventDefault();
        dz.classList.remove("drag-over");
        if (e.dataTransfer?.files?.length) {
          await this._handlePdfFiles(e.dataTransfer.files, container);
        }
      });
    }

    container.querySelector("#btn-upg-toggle-new")?.addEventListener("click", () => {
      if (this.showForm) {
        this.showForm = false;
        this.editingId = null;
        this.draftData = null;
        this.pdfStatusMsg = "";
      } else {
        this.pdfStatusMsg = "";
        this._startDraft(null);
      }
      this.renderInto(container);
    });

    container.querySelectorAll("[data-upg-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const u = updates.find((x) => x.id === btn.dataset.upgEdit);
        if (u) {
          this.pdfStatusMsg = "";
          this._startDraft(u);
          this.renderInto(container);
        }
      });
    });

    container.querySelectorAll("[data-upg-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await this.ctx.sendAction("delete_presaved_update", { update_id: btn.dataset.upgDel });
        this.ctx.showToast("Presaved upgrade deleted.", "info");
      });
    });

    container.querySelectorAll("[data-upg-push]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const upgId = btn.dataset.upgPush;
        const sel = container.querySelector(`[data-upg-target="${upgId}"]`);
        const val = sel?.value || "";
        const playerIds = val === "__all__" ? players.map((p) => p.id) : val ? [val] : [];
        if (!playerIds.length) {
          this.ctx.showToast("No target players seated yet.", "warning");
          return;
        }
        const res = await this.ctx.sendAction("push_presaved_update", {
          update_id: upgId,
          player_ids: playerIds,
        });
        if (res.ok) {
          this.ctx.showToast(`Pushed upgrade to ${(res.pushed_to || []).join(", ")}!`, "success");
        } else {
          this.ctx.showToast(res.error || "Could not push upgrade.", "error");
        }
      });
    });

    // Quick clear buttons inside editor form (preserves other inputs!)
    container.querySelector("#btn-upg-clear-stats")?.addEventListener("click", () => {
      this._snapshotFormIntoDraft(container);
      if (this.draftData) this.draftData.stat_overrides = {};
      this.renderInto(container);
    });

    container.querySelector("#btn-upg-clear-items")?.addEventListener("click", () => {
      this._snapshotFormIntoDraft(container);
      this.draftItems = [];
      if (this.draftData) this.draftData.add_items = [];
      this.renderInto(container);
    });

    container.querySelector("#btn-upg-zero-coins")?.addEventListener("click", () => {
      ["#upg-coin-pp", "#upg-coin-gp", "#upg-coin-sp", "#upg-coin-cp"].forEach((s) => {
        const el = container.querySelector(s);
        if (el) el.value = "0";
      });
    });

    container.querySelector("#btn-upg-clear-spells")?.addEventListener("click", () => {
      this._snapshotFormIntoDraft(container);
      this.draftSpells = [];
      if (this.draftData) this.draftData.add_spells = [];
      this.renderInto(container);
    });

    // Draft item / spell management inside form (preserving typed form inputs!)
    container.querySelector("#btn-upg-add-item")?.addEventListener("click", () => {
      const name = container.querySelector("#upg-item-name")?.value.trim();
      if (!name) return;
      this._snapshotFormIntoDraft(container);
      const qty = Math.max(1, Number(container.querySelector("#upg-item-qty")?.value || 1));
      const rarity = container.querySelector("#upg-item-rarity")?.value || "Common";
      this.draftItems.push({ name, qty, weight: 0.5, category: "Gear", rarity, description: "" });
      this.renderInto(container);
    });

    container.querySelector("#btn-upg-add-tpl")?.addEventListener("click", () => {
      const tid = container.querySelector("#upg-pick-tpl")?.value;
      const tpl = itemTemplates.find((t) => t.id === tid);
      if (!tpl) return;
      this._snapshotFormIntoDraft(container);
      this.draftItems.push({
        name: tpl.name,
        qty: 1,
        weight: tpl.weight || 0,
        category: tpl.category || "Gear",
        rarity: tpl.rarity || "Common",
        description: tpl.description || "",
      });
      this.renderInto(container);
    });

    container.querySelectorAll("[data-upg-rm-item]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this._snapshotFormIntoDraft(container);
        this.draftItems.splice(Number(btn.dataset.upgRmItem), 1);
        this.renderInto(container);
      });
    });

    container.querySelector("#btn-upg-add-spell")?.addEventListener("click", () => {
      const name = container.querySelector("#upg-sp-name")?.value.trim();
      if (!name) return;
      this._snapshotFormIntoDraft(container);
      const level = Math.max(0, Math.min(9, Number(container.querySelector("#upg-sp-lvl")?.value || 0)));
      this.draftSpells.push({ name, level, prepared: true, notes: "" });
      this.renderInto(container);
    });

    container.querySelectorAll("[data-upg-rm-sp]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this._snapshotFormIntoDraft(container);
        this.draftSpells.splice(Number(btn.dataset.upgRmSp), 1);
        this.renderInto(container);
      });
    });

    container.querySelector("#upg-editor-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      this._snapshotFormIntoDraft(container);
      const d = this.draftData;
      const res = await this.ctx.sendAction("save_presaved_update", {
        id: this.editingId || undefined,
        title: (d?.title || "").trim(),
        description: (d?.description || "").trim(),
        target_player_id: d?.target_player_id || null,
        stat_overrides: d?.stat_overrides || {},
        heal_to_max: !!d?.heal_to_max,
        xp_add: d?.xp_add || 0,
        add_items: this.draftItems,
        add_currency: d?.add_currency || { pp: 0, gp: 0, sp: 0, cp: 0, ep: 0 },
        add_spells: this.draftSpells,
        append_features: (d?.append_features || "").trim(),
        append_notes: (d?.append_notes || "").trim(),
      });
      if (res.ok) {
        this.showForm = false;
        this.editingId = null;
        this.draftData = null;
        this.draftItems = [];
        this.draftSpells = [];
        this.pdfStatusMsg = "";
        this.ctx.showToast("Presaved upgrade saved!", "success");
      } else {
        this.ctx.showToast(res.error || "Could not save upgrade.", "error");
      }
    });
  }
}
