/** DM Offline DnD Dictionary Controller:
 *  - Complete searchable 5e SRD 5.1 compendium reference built directly into the DM toolbar
 *  - Categories: Monsters (Full Enemy Stat Cards + 1-click Spawn), Spells, Conditions,
 *    Combat Rules, Equipment (Weapons/Armor/Gear), Magic Items (1-click Send to Bag), Classes & Skills
 */

import { abilityMod, esc, fmtMod } from "./utils.js";

const CATEGORIES = [
  { id: "all", label: "All" },
  { id: "monsters", label: "Enemy Cards" },
  { id: "spells", label: "Spells" },
  { id: "conditions", label: "Conditions" },
  { id: "rules", label: "Combat Rules" },
  { id: "equipment", label: "Equipment" },
  { id: "magic_items", label: "Magic Items" },
  { id: "classes", label: "Classes & Skills" },
];

const ABILITIES = ["str", "dex", "con", "int", "wis", "cha"];

export class DictionaryController {
  constructor(ctx) {
    this.ctx = ctx;
    this.category = "monsters";
    this.query = "";
  }

  renderInto(container) {
    const state = this.ctx.getState();
    if (!state || state.viewer?.role !== "dm") {
      container.innerHTML = `<div class="panel-card" style="color:var(--text-secondary);">DnD Dictionary is available in Dungeon Master View.</div>`;
      return;
    }

    const comp = this.ctx.getCompendium?.() || {};
    const totalEntries =
      (comp.monsters?.length || 0) +
      (comp.spells?.length || 0) +
      (comp.conditions?.length || 0) +
      (comp.combat_rules?.length || 0) +
      (comp.equipment?.length || 0) +
      (comp.magic_items?.length || 0) +
      (comp.classes?.length || 0) +
      (comp.skills?.length || 0);

    container.innerHTML = `
      <div class="panel-card" style="background:var(--grad-upgrade);">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:8px;">
          <div>
            <div style="font-size:14px;">DnD Dictionary (5e SRD Compendium)</div>
            <div style="font-size:11.5px; color:var(--text-secondary);">${totalEntries} offline entries · Enemy stat cards, spells, conditions, rules &amp; gear</div>
          </div>
          <span class="badge">Offline</span>
        </div>

        <input id="dict-search-input" class="input input-sm" style="width:100%; margin-bottom:8px;" placeholder="Search anything (e.g. Goblin, Fireball, Paralyzed, Cover, Longsword, Cloak)..." value="${esc(this.query)}" />

        <div class="dict-cat-bar">
          ${CATEGORIES.map(
            (c) =>
              `<button type="button" class="btn btn-xs btn-toggle ${this.category === c.id ? "active" : ""}" data-dict-cat="${c.id}">${esc(c.label)}</button>`
          ).join("")}
        </div>
      </div>

      <div id="dict-results-host" style="display:flex; flex-direction:column; gap:8px;">
        ${this._renderResultsHtml(comp)}
      </div>
    `;

    this._bindEvents(container, comp);
  }

  _matches(text) {
    const q = this.query.trim().toLowerCase();
    if (!q) return true;
    return String(text || "").toLowerCase().includes(q);
  }

  _renderResultsHtml(comp) {
    const q = this.query.trim();
    const cat = this.category;
    const chunks = [];

    const want = (id) => cat === "all" || cat === id;
    const limitInAll = cat === "all" && !q ? 4 : 999;

    // 1. Enemy Stat Cards
    if (want("monsters")) {
      const list = (comp.monsters || []).filter(
        (m) =>
          this._matches(m.name) ||
          this._matches(m.creature_type) ||
          this._matches(m.cr) ||
          this._matches(m.traits) ||
          (m.attacks || []).some((a) => this._matches(a.name) || this._matches(a.damage))
      );
      if (list.length) {
        chunks.push(`<div class="dict-section-title">Enemy Stat Cards (${list.length})</div>`);
        for (const m of list.slice(0, limitInAll)) {
          chunks.push(this._renderMonsterCard(m));
        }
      }
    }

    // 2. Spells
    if (want("spells")) {
      const list = (comp.spells || []).filter(
        (s) =>
          this._matches(s.name) ||
          this._matches(s.school) ||
          this._matches(s.notes) ||
          (q && String(s.level) === q)
      );
      if (list.length) {
        chunks.push(`<div class="dict-section-title">Spells (${list.length})</div>`);
        for (const s of list.slice(0, limitInAll)) {
          chunks.push(`
            <div class="dict-card">
              <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; flex-wrap:wrap;">
                <span style="font-size:13.5px;">${esc(s.name)}</span>
                <span class="badge">${s.level === 0 ? "Cantrip" : `Level ${s.level}`} · ${esc(s.school)}</span>
              </div>
              <div style="font-size:11px; color:var(--text-muted); margin-top:3px;">
                Cast: ${esc(s.casting_time)} · Range: ${esc(s.range)} · Duration: ${esc(s.duration)}
              </div>
              <div style="font-size:12px; color:var(--text-secondary); margin-top:5px;">${esc(s.notes)}</div>
            </div>
          `);
        }
      }
    }

    // 3. Conditions
    if (want("conditions")) {
      const list = (comp.conditions || []).filter(
        (c) => this._matches(c.name) || this._matches(c.summary) || (c.bullets || []).some((b) => this._matches(b))
      );
      if (list.length) {
        chunks.push(`<div class="dict-section-title">Conditions (${list.length})</div>`);
        for (const c of list.slice(0, limitInAll)) {
          chunks.push(`
            <div class="dict-card">
              <div style="display:flex; align-items:center; justify-content:space-between; gap:6px;">
                <span style="font-size:13.5px;">${esc(c.name)}</span>
                <span class="badge badge-warning">Condition</span>
              </div>
              <div style="font-size:12px; color:var(--text-secondary); margin-top:3px;">${esc(c.summary)}</div>
              <ul class="dict-bullets">
                ${(c.bullets || []).map((b) => `<li>${esc(b)}</li>`).join("")}
              </ul>
            </div>
          `);
        }
      }
    }

    // 4. Combat Rules
    if (want("rules")) {
      const list = (comp.combat_rules || []).filter(
        (r) =>
          this._matches(r.name) ||
          this._matches(r.category) ||
          this._matches(r.summary) ||
          (r.bullets || []).some((b) => this._matches(b))
      );
      if (list.length) {
        chunks.push(`<div class="dict-section-title">Combat &amp; Exploration Rules (${list.length})</div>`);
        for (const r of list.slice(0, limitInAll)) {
          chunks.push(`
            <div class="dict-card">
              <div style="display:flex; align-items:center; justify-content:space-between; gap:6px;">
                <span style="font-size:13.5px;">${esc(r.name)}</span>
                <span class="badge">${esc(r.category)}</span>
              </div>
              <div style="font-size:12px; color:var(--text-secondary); margin-top:3px;">${esc(r.summary)}</div>
              <ul class="dict-bullets">
                ${(r.bullets || []).map((b) => `<li>${esc(b)}</li>`).join("")}
              </ul>
            </div>
          `);
        }
      }
    }

    // 5. Equipment
    const players = this.ctx.getState()?.players || [];
    const playerOpts = players.map((p) => `<option value="${esc(p.id)}">${esc(p.sheet?.character_name || p.name)}</option>`).join("");
    if (want("equipment")) {
      const list = (comp.equipment || []).filter(
        (e) => this._matches(e.name) || this._matches(e.category) || this._matches(e.subtype) || this._matches(e.stats)
      );
      if (list.length) {
        chunks.push(`<div class="dict-section-title">Weapons, Armor &amp; Gear (${list.length})</div>`);
        for (const e of list.slice(0, limitInAll)) {
          chunks.push(`
            <div class="dict-card">
              <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; flex-wrap:wrap;">
                <div>
                  <span style="font-size:13px;">${esc(e.name)}</span>
                  <span class="badge" style="margin-left:5px;">${esc(e.subtype)}</span>
                </div>
                <div style="display:flex; gap:4px; align-items:center;">
                  <button type="button" class="btn btn-xs" data-dict-give-eq="${esc(e.name)}" data-help="Add this item directly into the party Bag of Holding.">→ Bag</button>
                  ${players.length ? `<select class="select select-sm" data-dict-give-eq-player="${esc(e.name)}" style="padding:2px 6px; font-size:11px;"><option value="">Give...</option>${playerOpts}</select>` : ""}
                </div>
              </div>
              <div style="font-size:12px; color:var(--text-secondary); margin-top:4px;">${esc(e.stats)}</div>
              <div style="font-size:11px; color:var(--text-muted); margin-top:2px;">Cost: ${esc(e.cost)} · Weight: ${e.weight} lb</div>
            </div>
          `);
        }
      }
    }

    // 6. Magic Items
    if (want("magic_items")) {
      const list = (comp.magic_items || []).filter(
        (m) => this._matches(m.name) || this._matches(m.rarity) || this._matches(m.category) || this._matches(m.description)
      );
      if (list.length) {
        chunks.push(`<div class="dict-section-title">Magic Items (${list.length})</div>`);
        for (const it of list.slice(0, limitInAll)) {
          chunks.push(`
            <div class="dict-card">
              <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; flex-wrap:wrap;">
                <div>
                  <span style="font-size:13.5px;">${esc(it.name)}</span>
                  <span class="badge" style="margin-left:5px;">${esc(it.rarity)}</span>
                  ${it.attunement ? `<span class="badge badge-warning">Attunement</span>` : ""}
                </div>
                <div style="display:flex; gap:4px; align-items:center;">
                  <button type="button" class="btn btn-primary btn-xs" data-dict-give-magic="${esc(it.name)}" data-help="Send this magic item directly into the party Bag of Holding.">→ Bag</button>
                  ${players.length ? `<select class="select select-sm" data-dict-give-magic-player="${esc(it.name)}" style="padding:2px 6px; font-size:11px;"><option value="">Give...</option>${playerOpts}</select>` : ""}
                </div>
              </div>
              <div style="font-size:12px; color:var(--text-secondary); margin-top:4px;">${esc(it.description)}</div>
            </div>
          `);
        }
      }
    }

    // 7. Classes & Skills
    if (want("classes")) {
      const clsList = (comp.classes || []).filter(
        (c) => this._matches(c.name) || this._matches(c.primary) || this._matches(c.features) || this._matches(c.proficiencies)
      );
      if (clsList.length) {
        chunks.push(`<div class="dict-section-title">5e Classes (${clsList.length})</div>`);
        for (const c of clsList.slice(0, limitInAll)) {
          chunks.push(`
            <div class="dict-card">
              <div style="display:flex; align-items:center; justify-content:space-between; gap:6px;">
                <span style="font-size:13.5px;">${esc(c.name)}</span>
                <span class="badge mono">Hit Die ${esc(c.hit_die)} · Saves: ${esc(c.saves)}</span>
              </div>
              <div style="font-size:11.5px; color:var(--text-muted); margin-top:3px;">Primary: ${esc(c.primary)} · Proficiencies: ${esc(c.proficiencies)}</div>
              <div style="font-size:12px; color:var(--text-secondary); margin-top:4px;">Core Features: ${esc(c.features)}</div>
            </div>
          `);
        }
      }

      const skList = (comp.skills || []).filter(
        (sk) => this._matches(sk.name) || this._matches(sk.ability) || this._matches(sk.uses)
      );
      if (skList.length) {
        chunks.push(`<div class="dict-section-title">Skills Reference (${skList.length})</div>`);
        for (const sk of skList.slice(0, limitInAll)) {
          chunks.push(`
            <div class="dict-card" style="padding:8px 10px;">
              <div style="display:flex; align-items:center; justify-content:space-between; gap:6px;">
                <span style="font-size:13px;">${esc(sk.name)}</span>
                <span class="badge mono">${esc(sk.ability)}</span>
              </div>
              <div style="font-size:12px; color:var(--text-secondary); margin-top:2px;">${esc(sk.uses)}</div>
            </div>
          `);
        }
      }
    }

    if (!chunks.length) {
      return `<div class="panel-card" style="color:var(--text-muted); text-align:center; padding:22px;">No compendium entries matched "${esc(this.query)}".</div>`;
    }
    return chunks.join("");
  }

  _renderMonsterCard(m) {
    const ab = m.abilities || { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };
    return `
      <div class="dict-card dict-monster-card">
        <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:8px;">
          <div>
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              <span style="font-size:14px;">${esc(m.name)}</span>
              <span class="badge badge-enemy">CR ${esc(m.cr)}</span>
              <span class="badge">${esc(m.size)} ${esc(m.creature_type)}</span>
            </div>
            <div style="font-size:12px; color:var(--text-secondary); margin-top:3px;">
              AC <span class="mono">${m.ac}</span> · HP <span class="mono">${m.hp}</span> · Speed ${esc(m.speed)}
            </div>
          </div>
          <div style="display:flex; gap:4px; flex-shrink:0;">
            <button type="button" class="btn btn-enemy btn-xs" data-dict-spawn="${esc(m.name)}" data-help="Spawn this creature onto the active battle map with full stats.">Spawn</button>
            <button type="button" class="btn btn-xs" data-dict-save-m="${esc(m.name)}" data-help="Save a copy of this monster into your custom Bestiary Library.">+ Library</button>
          </div>
        </div>

        <div class="enemy-stat-strip" style="margin-top:8px;">
          ${ABILITIES.map((k) => {
            const sc = Number(ab[k] ?? 10);
            return `
              <div class="enemy-ab-cell">
                <div style="font-size:10px; color:var(--text-muted);">${k.toUpperCase()}</div>
                <div class="mono" style="font-size:12.5px;">${sc}</div>
                <div style="font-size:10.5px; color:var(--text-secondary);">${fmtMod(abilityMod(sc))}</div>
              </div>
            `;
          }).join("")}
        </div>

        ${
          (m.attacks || []).length
            ? `<div style="display:flex; flex-direction:column; gap:4px; margin-top:8px;">
                 ${m.attacks
                   .map(
                     (a) => `
                   <div class="enemy-attack-row">
                     <div>
                       <span>${esc(a.name)}</span>
                       <span class="mono" style="color:var(--text-secondary); margin-left:4px;">(${esc(a.bonus)})</span>
                     </div>
                     <span style="font-size:11.5px; color:var(--text-muted);">${esc(a.damage)}${a.notes ? ` · ${esc(a.notes)}` : ""}</span>
                   </div>`
                   )
                   .join("")}
               </div>`
            : ""
        }

        ${m.traits ? `<div style="font-size:11.5px; color:var(--text-secondary); margin-top:7px; padding-top:6px; border-top:1px solid var(--border);">${esc(m.traits)}</div>` : ""}
      </div>
    `;
  }

  _bindEvents(container, comp) {
    const searchEl = container.querySelector("#dict-search-input");
    const resultsHost = container.querySelector("#dict-results-host");

    const bindResultActions = () => {
      resultsHost?.querySelectorAll("[data-dict-spawn]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const m = (comp.monsters || []).find((x) => x.name === btn.dataset.dictSpawn);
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
          });
          if (res?.ok) this.ctx.showToast(`Spawned ${m.name} on the battle map!`, "success");
        });
      });

      resultsHost?.querySelectorAll("[data-dict-save-m]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const m = (comp.monsters || []).find((x) => x.name === btn.dataset.dictSaveM);
          if (!m) return;
          const res = await this.ctx.sendAction("save_enemy_template", m);
          if (res?.ok) this.ctx.showToast(`Saved ${m.name} to Bestiary Library!`, "success");
        });
      });

      resultsHost?.querySelectorAll("[data-dict-give-eq]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const eq = (comp.equipment || []).find((x) => x.name === btn.dataset.dictGiveEq);
          if (!eq) return;
          const res = await this.ctx.sendAction("add_item", {
            target_type: "shared",
            target_id: "bag_of_holding",
            item: {
              name: eq.name,
              qty: 1,
              weight: eq.weight || 0,
              category: eq.category || "Gear",
              rarity: "Common",
              description: eq.stats || "",
            },
          });
          if (res?.ok) this.ctx.showToast(`Added ${eq.name} to Bag of Holding!`, "success");
        });
      });

      resultsHost?.querySelectorAll("[data-dict-give-magic]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const it = (comp.magic_items || []).find((x) => x.name === btn.dataset.dictGiveMagic);
          if (!it) return;
          const res = await this.ctx.sendAction("add_item", {
            target_type: "shared",
            target_id: "bag_of_holding",
            item: {
              name: it.name,
              qty: 1,
              weight: it.weight || 0,
              category: it.category || "Wondrous",
              rarity: it.rarity || "Uncommon",
              description: it.description || "",
            },
          });
          if (res?.ok) this.ctx.showToast(`Sent ${it.name} to Bag of Holding!`, "success");
        });
      });

      resultsHost?.querySelectorAll("[data-dict-give-eq-player]").forEach((sel) => {
        sel.addEventListener("change", async () => {
          const pid = sel.value;
          sel.value = "";
          if (!pid) return;
          const eq = (comp.equipment || []).find((x) => x.name === sel.dataset.dictGiveEqPlayer);
          if (!eq) return;
          const res = await this.ctx.sendAction("add_item", {
            target_type: "player",
            target_id: pid,
            item: {
              name: eq.name,
              qty: 1,
              weight: eq.weight || 0,
              category: eq.category || "Gear",
              rarity: "Common",
              description: eq.stats || "",
            },
          });
          if (res?.ok) this.ctx.showToast(`Assigned ${eq.name} to player!`, "success");
        });
      });

      resultsHost?.querySelectorAll("[data-dict-give-magic-player]").forEach((sel) => {
        sel.addEventListener("change", async () => {
          const pid = sel.value;
          sel.value = "";
          if (!pid) return;
          const it = (comp.magic_items || []).find((x) => x.name === sel.dataset.dictGiveMagicPlayer);
          if (!it) return;
          const res = await this.ctx.sendAction("add_item", {
            target_type: "player",
            target_id: pid,
            item: {
              name: it.name,
              qty: 1,
              weight: it.weight || 0,
              category: it.category || "Magic Item",
              rarity: it.rarity || "Uncommon",
              description: it.description || "",
            },
          });
          if (res?.ok) this.ctx.showToast(`Assigned ${it.name} to player!`, "success");
        });
      });
    };

    bindResultActions();

    searchEl?.addEventListener("input", () => {
      this.query = searchEl.value;
      if (resultsHost) {
        resultsHost.innerHTML = this._renderResultsHtml(comp);
        bindResultActions();
      }
    });

    container.querySelectorAll("[data-dict-cat]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.category = btn.dataset.dictCat;
        this.renderInto(container);
      });
    });
  }
}
