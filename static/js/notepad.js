/** Shared Party Notepad (DM + Players) & Private DM Scratchpad (DM-only) — v2.2 */

import { esc } from "./utils.js";

export class NotepadController {
  constructor(ctx) {
    this.ctx = ctx;
    this.tab = "party"; // "party" | "dm"
    this._saveTimer = null;
    this._pendingRemoteParty = null;
    this._pendingRemoteDm = null;
    this._lastRenderedTab = null;
    this._lastSavedParty = "";
    this._lastSavedDm = "";
  }

  _fmtTime(ts) {
    if (!ts) return "";
    try {
      return new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    } catch {
      return "";
    }
  }

  renderInto(container) {
    const state = this.ctx.getState();
    if (!state) return;
    const isDM = state.viewer?.role === "dm";
    if (!isDM) this.tab = "party";

    const party = state.party_notepad || { content: "", updated_at: 0, updated_by: "" };
    const dmPad = state.dm_scratchpad || { content: "", updated_at: 0 };

    const existingTextarea = container.querySelector("#notepad-textarea");
    const isTyping = existingTextarea && document.activeElement === existingTextarea && this._lastRenderedTab === this.tab;

    if (isTyping) {
      const serverVal = this.tab === "dm" ? (dmPad.content || "") : (party.content || "");
      const localVal = existingTextarea.value;
      const syncBanner = container.querySelector("#notepad-remote-pill");
      if (this.tab === "party" && serverVal !== localVal && serverVal !== this._lastSavedParty) {
        this._pendingRemoteParty = serverVal;
        if (syncBanner) syncBanner.classList.remove("hidden");
      } else if (this.tab === "dm" && serverVal !== localVal && serverVal !== this._lastSavedDm) {
        this._pendingRemoteDm = serverVal;
        if (syncBanner) syncBanner.classList.remove("hidden");
      }
      const metaEl = container.querySelector("#notepad-meta-line");
      if (metaEl) metaEl.textContent = this._metaText(this.tab, party, dmPad);
      return;
    }

    this._lastRenderedTab = this.tab;
    const activeVal = this.tab === "dm" ? (dmPad.content || "") : (party.content || "");
    if (this.tab === "party") this._lastSavedParty = activeVal;
    else this._lastSavedDm = activeVal;
    this._pendingRemoteParty = null;
    this._pendingRemoteDm = null;

    container.innerHTML = `
      ${
        isDM
          ? `<div class="segmented" style="width:100%; margin-bottom:10px;">
              <button type="button" class="seg-btn ${this.tab === "party" ? "active" : ""}" data-np-tab="party">Shared Party Notepad</button>
              <button type="button" class="seg-btn ${this.tab === "dm" ? "active" : ""}" data-np-tab="dm">DM Scratchpad (Private)</button>
            </div>`
          : ""
      }
      <div class="panel-card" style="display:flex; flex-direction:column; gap:8px;">
        <div class="panel-card-header" style="margin-bottom:0;">
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <h3 style="margin:0;">${this.tab === "dm" ? "DM Private Scratchpad" : "Shared Party Notepad"}</h3>
            <span class="badge ${this.tab === "dm" ? "badge-warning" : "badge-ally"}">${this.tab === "dm" ? "DM ONLY" : "EVERYONE"}</span>
          </div>
          <span id="notepad-save-status" style="font-size:11px; color:var(--text-muted);">Saved</span>
        </div>

        <div id="notepad-meta-line" style="font-size:11.5px; color:var(--text-secondary);">
          ${esc(this._metaText(this.tab, party, dmPad))}
        </div>

        <div id="notepad-remote-pill" class="notepad-remote-pill hidden">
          <span>Updated by another player —</span>
          <button type="button" id="btn-notepad-sync" class="btn btn-xs btn-primary">Sync Latest</button>
        </div>

        <textarea
          id="notepad-textarea"
          class="textarea notepad-textarea"
          maxlength="50000"
          placeholder="${
            this.tab === "dm"
              ? "Private DM notes — improvised NPC names, secret twists, HP reminders..."
              : "Shared party notes — clues, quest leads, NPC names, loot plans. Everyone at the table can edit!"
          }"
        >${esc(activeVal)}</textarea>

        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
          <span id="notepad-char-count" class="mono" style="font-size:11px; color:var(--text-muted);">${activeVal.length} / 50000</span>
          <div style="display:flex; gap:6px;">
            <button type="button" id="btn-notepad-clear" class="btn btn-xs btn-danger-ghost">Clear</button>
            <button type="button" id="btn-notepad-save" class="btn btn-xs btn-primary">Save Now</button>
          </div>
        </div>
      </div>
    `;

    container.querySelectorAll("[data-np-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this._flushPendingSave(container);
        this.tab = btn.dataset.npTab;
        this.renderInto(container);
      });
    });

    const ta = container.querySelector("#notepad-textarea");
    const statusEl = container.querySelector("#notepad-save-status");
    const countEl = container.querySelector("#notepad-char-count");

    const doSave = async () => {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
      const curTa = container.querySelector("#notepad-textarea");
      if (!curTa) return;
      const val = curTa.value;
      const activeTab = this.tab;
      if (statusEl) statusEl.textContent = "Saving...";
      const action = activeTab === "dm" ? "update_dm_scratchpad" : "update_party_notepad";
      const res = await this.ctx.sendAction(action, { content: val });
      if (res?.ok) {
        if (activeTab === "party") this._lastSavedParty = val;
        else this._lastSavedDm = val;
        if (statusEl) statusEl.textContent = "Saved";
      } else {
        if (statusEl) statusEl.textContent = "Save failed";
      }
    };

    ta?.addEventListener("input", () => {
      if (countEl) countEl.textContent = `${ta.value.length} / 50000`;
      if (statusEl) statusEl.textContent = "Unsaved...";
      clearTimeout(this._saveTimer);
      this._saveTimer = setTimeout(doSave, 700);
    });

    container.querySelector("#btn-notepad-save")?.addEventListener("click", doSave);
    container.querySelector("#btn-notepad-clear")?.addEventListener("click", () => {
      if (!ta) return;
      ta.value = "";
      if (countEl) countEl.textContent = "0 / 50000";
      doSave();
    });
    container.querySelector("#btn-notepad-sync")?.addEventListener("click", () => {
      const pending = this.tab === "dm" ? this._pendingRemoteDm : this._pendingRemoteParty;
      if (pending !== null && ta) {
        ta.value = pending;
        if (countEl) countEl.textContent = `${pending.length} / 50000`;
      }
      container.querySelector("#notepad-remote-pill")?.classList.add("hidden");
      this._pendingRemoteDm = null;
      this._pendingRemoteParty = null;
      if (statusEl) statusEl.textContent = "Synced";
    });
  }

  _metaText(tab, party, dmPad) {
    if (tab === "dm") {
      const t = this._fmtTime(dmPad.updated_at);
      return t ? `Private to the DM · Last saved at ${t}` : "Private to the DM — players cannot see this tab.";
    }
    const t = this._fmtTime(party.updated_at);
    const by = party.updated_by ? `Last edited by ${party.updated_by}` : "Shared with DM & all players";
    return t ? `${by} at ${t}` : `${by} — everyone can add notes here.`;
  }

  _flushPendingSave(container) {
    if (!this._saveTimer) return;
    clearTimeout(this._saveTimer);
    this._saveTimer = null;
    const ta = container?.querySelector("#notepad-textarea");
    if (!ta) return;
    const action = this.tab === "dm" ? "update_dm_scratchpad" : "update_party_notepad";
    this.ctx.sendAction(action, { content: ta.value });
  }
}
