/** Quick Search / Command Palette (Ctrl+K) — v2.2 */

import { esc } from "./utils.js";

export class CommandPaletteController {
  constructor(ctx) {
    this.ctx = ctx;
    this.dialog = null;
    this.input = null;
    this.listEl = null;
    this.items = [];
    this.activeIndex = 0;
    this._wired = false;
    this._srdMonsters = null;
  }

  _ensureWired() {
    if (this._wired) return;
    this.dialog = document.getElementById("cmd-palette-dialog");
    if (!this.dialog) return;
    this.input = this.dialog.querySelector("#cmd-palette-input");
    this.listEl = this.dialog.querySelector("#cmd-palette-list");
    this._wired = true;

    this.dialog.addEventListener("click", (e) => {
      if (e.target === this.dialog) this.close();
    });
    this.input?.addEventListener("input", () => {
      this.activeIndex = 0;
      this._renderResults();
    });
    this.input?.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (this.items.length) {
          this.activeIndex = (this.activeIndex + 1) % this.items.length;
          this._highlightActive();
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (this.items.length) {
          this.activeIndex = (this.activeIndex - 1 + this.items.length) % this.items.length;
          this._highlightActive();
        }
      } else if (e.key === "Enter") {
        e.preventDefault();
        const chosen = this.items[this.activeIndex];
        if (chosen) {
          this.close();
          chosen.run();
        }
      } else if (e.key === "Escape") {
        e.preventDefault();
        this.close();
      }
    });
  }

  async open() {
    this._ensureWired();
    if (!this.dialog) return;
    if (this.ctx.getState()?.viewer?.role !== "dm" && this.ctx.getState()?.settings?.pointer_mode_active) return;
    this.activeIndex = 0;
    if (this.input) this.input.value = "";
    this._renderResults();
    if (!this.dialog.open) this.dialog.showModal();
    requestAnimationFrame(() => this.input?.focus());

    // Load SRD bestiary once for DM quick spawning (uses cached compendium or /api/srd/compendium)
    if (!this._srdMonsters && this.ctx.getState()?.viewer?.role === "dm") {
      const cached = this.ctx.getCompendium?.()?.monsters;
      if (Array.isArray(cached) && cached.length > 0) {
        this._srdMonsters = cached;
        if (this.dialog.open) this._renderResults();
      } else {
        try {
          const res = await fetch("/api/srd/compendium");
          if (res.ok) {
            const data = await res.json();
            this._srdMonsters = data.monsters || [];
            if (this.dialog.open) this._renderResults();
          }
        } catch {
          this._srdMonsters = [];
        }
      }
    }
  }

  close() {
    if (this.dialog?.open) this.dialog.close();
  }

  _collectCandidates(query) {
    const state = this.ctx.getState();
    if (!state) return [];
    const isDM = state.viewer?.role === "dm";
    const isEB = !isDM && Boolean(state.viewer?.permissions?.is_encounter_builder);
    const mapCtrl = this.ctx.mapCtrl;
    const activeMap = mapCtrl?.getActiveMap();
    const out = [];

    const add = (group, label, hint, run, keywords = "") => {
      out.push({ group, label, hint, run, hay: `${group} ${label} ${hint} ${keywords}`.toLowerCase() });
    };

    // Quick Actions
    add("Actions", "Fit Map to Screen", "F", () => mapCtrl?.fitToScreen(), "zoom reset center");
    add("Actions", "Focus Party Tokens", "P", () => mapCtrl?.focusParty(), "snap center players");
    add("Actions", "Toggle Distance Ruler", "R", () => mapCtrl?.toggleRulerMode(), "measure feet distance");
    add("Actions", "Open Shared Party Notepad", "Notes", () => this.ctx.openPanel("notepad"), "notes scratchpad");
    add("Actions", "Open Character Sheet", "Panel", () => this.ctx.openPanel("sheet"), "stats hp");
    add("Actions", "Open Spells & Slots", "Panel", () => this.ctx.openPanel("spells"), "magic");
    add("Actions", "Open Bag of Holding", "Panel", () => this.ctx.openPanel("inventory"), "loot shared");
    add("Actions", "Open Dice & Rolls", "Panel", () => this.ctx.openPanel("dice"), "d20 roll");
    add("Actions", "Open Codex & Lore", "Panel", () => this.ctx.openPanel("journal"), "handouts");
    add("Actions", "Open Merchant / Shop", "Panel", () => this.ctx.openPanel("merchant"), "buy sell gold");
    if (isEB) {
      add("Actions", "Open Encounter Builder", "Role", () => this.ctx.openPanel("encounter-builder"), "rooms monsters");
    }
    add("Actions", "Show Keyboard Shortcuts", "?", () => this.ctx.openShortcutsModal?.(), "hotkeys help keys");
    add("Actions", "Mouse & Zoom Controls", "Prefs", () => this.ctx.mapCtrl?.openControlsModal?.(), "sensitivity pan wheel");

    if (isDM) {
      add("DM Actions", "Undo Last Map Action", "Ctrl+Z", () => this.ctx.sendAction("undo_action"), "revert");
      add("DM Actions", "Redo Map Action", "Ctrl+Y", () => this.ctx.sendAction("redo_action"), "reapply");
      add("DM Actions", "Toggle Grid Overlay", "G", () => activeMap && this.ctx.sendAction("update_map", { map_id: activeMap.id, grid_enabled: !activeMap.grid_enabled }), "grid");
      add("DM Actions", "Toggle Lock Props / Decorations", "L", () => mapCtrl?.toggleLockProps(), "lock click through");
      add("DM Actions", "Align to Pre-Drawn Grid (1 Square)", "Grid", () => mapCtrl?.setGridAlignMode(true), "sizer calibrate");
      add("DM Actions", "Open Fog of War Studio", "DM", () => this.ctx.openPanel("fog"), "mist hide reveal");
      add("DM Actions", "Open Map Studio", "DM", () => this.ctx.openPanel("map-builder"), "resize xl xxl room");
      add("DM Actions", "Open Enemy Tracker & Bestiary", "DM", () => this.ctx.openPanel("enemies"), "monsters spawn");
      add("DM Actions", "Open Group Roll Calls", "DM", () => this.ctx.openPanel("roll-calls"), "save check blind");
      add("DM Actions", "Open DnD Dictionary", "DM", () => this.ctx.openPanel("dictionary"), "srd rules spells conditions");
      add("DM Actions", "Open Player Management", "DM", () => this.ctx.openPanel("players"), "approvals permissions");
      add("DM Actions", "Open Campaign Settings & Backups", "DM", () => this.ctx.openPanel("settings"), "backup snapshot pin");
      add("DM Actions", "Clear All Spell AoE Templates", "AoE", () => activeMap && this.ctx.sendAction("clear_aoe_templates", { map_id: activeMap.id }), "spell template");
      add("DM Actions", "Open DM Private Scratchpad", "Notes", () => this.ctx.openScratchpad?.(), "notes private");
    }

    // Maps & Rooms
    for (const m of state.maps || []) {
      add(
        "Maps & Rooms",
        m.name,
        m.map_kind === "room" ? "Room" : "Big Map",
        () => {
          if (isDM) this.ctx.sendAction("select_map", { map_id: m.id });
          else {
            mapCtrl.localViewMapId = m.id;
            mapCtrl.fitToScreen();
          }
        },
        "switch jump load"
      );
    }

    // Players
    for (const p of state.players || []) {
      const nm = p.sheet?.character_name || p.name;
      const tok = (state.tokens || []).find((t) => t.owner_player_id === p.id && t.map_id === activeMap?.id);
      add("Players", nm, tok ? "Locate" : "Sheet", () => {
        if (tok) mapCtrl?.focusOnWorldPoint(tok.x, tok.y);
        else this.ctx.openPanel("sheet", { playerId: p.id });
      }, p.name);
    }

    // DM Enemy Templates & SRD Monsters (1-click spawn on active map center!)
    if (isDM && activeMap) {
      for (const et of state.enemy_templates || []) {
        add("Spawn Enemy", et.name, `HP ${et.hp} · AC ${et.ac}`, () => {
          this.ctx.sendAction("add_token", {
            map_id: activeMap.id,
            name: et.name,
            faction: "enemy",
            size: et.size || "medium",
            hp: et.hp || 15,
            max_hp: et.hp || 15,
            ac: et.ac || 12,
            cr: et.cr || "",
            speed: et.speed || "30 ft",
            creature_type: et.creature_type || "",
            abilities: et.abilities || undefined,
            attacks: et.attacks || [],
            traits: et.traits || "",
            notes: et.notes || "",
            x: activeMap.width / 2,
            y: activeMap.height / 2,
          });
          this.ctx.showToast(`Spawned ${et.name} on ${activeMap.name}`, "success");
        }, "monster template enemy");
      }
      if (this._srdMonsters && query.length >= 2) {
        let added = 0;
        for (const mon of this._srdMonsters) {
          if (added >= 10) break;
          if (!String(mon.name || "").toLowerCase().includes(query)) continue;
          add("SRD Bestiary", mon.name, `CR ${mon.cr || "?"} · HP ${mon.hp}`, () => {
            this.ctx.sendAction("add_token", {
              map_id: activeMap.id,
              name: mon.name,
              faction: "enemy",
              size: mon.size || "medium",
              hp: mon.hp || 15,
              max_hp: mon.hp || 15,
              ac: mon.ac || 12,
              cr: mon.cr || "",
              speed: mon.speed || "30 ft",
              creature_type: mon.type || "",
              abilities: mon.abilities || undefined,
              attacks: mon.attacks || [],
              traits: mon.traits || "",
              x: activeMap.width / 2,
              y: activeMap.height / 2,
            });
            this.ctx.showToast(`Spawned ${mon.name} from SRD Bestiary`, "success");
          }, "srd monster spawn");
          added++;
        }
      }
    }

    if (!query) return out.slice(0, 22);
    return out.filter((item) => item.hay.includes(query)).slice(0, 30);
  }

  _renderResults() {
    if (!this.listEl) return;
    const q = (this.input?.value || "").trim().toLowerCase();
    this.items = this._collectCandidates(q);
    if (this.activeIndex >= this.items.length) this.activeIndex = 0;
    if (!this.items.length) {
      this.listEl.innerHTML = `<div class="cmd-empty">No matching commands, rooms, or creatures.</div>`;
      return;
    }
    this.listEl.innerHTML = this.items
      .map(
        (it, i) => `
        <button type="button" class="cmd-item ${i === this.activeIndex ? "active" : ""}" data-cmd-idx="${i}">
          <span class="cmd-group">${esc(it.group)}</span>
          <span class="cmd-label">${esc(it.label)}</span>
          <span class="cmd-hint">${esc(it.hint)}</span>
        </button>`
      )
      .join("");
    this.listEl.querySelectorAll("[data-cmd-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.cmdIdx);
        const item = this.items[idx];
        if (item) {
          this.close();
          item.run();
        }
      });
    });
  }

  _highlightActive() {
    if (!this.listEl) return;
    this.listEl.querySelectorAll("[data-cmd-idx]").forEach((btn, i) => {
      btn.classList.toggle("active", i === this.activeIndex);
      if (i === this.activeIndex) btn.scrollIntoView({ block: "nearest" });
    });
  }
}
