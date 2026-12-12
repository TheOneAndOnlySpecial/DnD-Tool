/** Feature 3A & 3B: Scene Spotlight, Interactive Handouts & Party Lore Codex */

import { esc } from "./utils.js";

const CODEX_CATEGORIES = ["All", "NPC", "Quest", "Clue", "Location", "Item", "Lore"];

export class JournalController {
  constructor(ctx) {
    this.ctx = ctx;
    this.category = "All";
    this.search = "";
    this.expandedId = null;
    this.dismissedSpotlightId = null;
    this._lastSpotlightSig = "";
  }

  // =========================================================
  // FULL-SCREEN SPOTLIGHT OVERLAY (Players & Pop-Out TV!)
  // =========================================================
  renderSpotlightOverlay(overlayEl, isPopout = false) {
    if (!overlayEl) return;
    const state = this.ctx.getState();
    const isDM = state?.viewer?.role === "dm";
    const spot = state?.active_spotlight || null;

    // For main DM view, don't force-block the DM workspace — DM manages spotlight from Codex panel (or previews in Pop-Out TV).
    const shouldShow =
      Boolean(spot) &&
      (!isDM || isPopout) &&
      this.dismissedSpotlightId !== spot.id;

    const sig = JSON.stringify({ shouldShow, spotId: spot?.id || null, isPopout });
    if (sig === this._lastSpotlightSig) return;
    this._lastSpotlightSig = sig;

    if (!shouldShow || !spot) {
      overlayEl.classList.add("hidden");
      overlayEl.innerHTML = "";
      if (this._spotKeyHandler) {
        window.removeEventListener("keydown", this._spotKeyHandler);
        this._spotKeyHandler = null;
      }
      return;
    }

    overlayEl.classList.remove("hidden");
    overlayEl.innerHTML = `
      <div class="spotlight-card">
        <div class="spotlight-header">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <span class="badge badge-accent">${esc(spot.category || "Spotlight")}</span>
            <h2 style="margin:0; font-size:18px;">${esc(spot.title || "Scene Spotlight")}</h2>
          </div>
          ${
            !isPopout
              ? `<button id="btn-spot-dismiss" class="btn btn-sm" type="button">Close (Saved to Codex)</button>`
              : `<span class="badge">Live Spotlight</span>`
          }
        </div>
        ${
          spot.image_url
            ? `<div class="spotlight-img-wrap"><img src="${esc(spot.image_url)}" alt="${esc(spot.title)}" /></div>`
            : ""
        }
        ${spot.summary ? `<div style="font-size:13px; color:var(--text-secondary);">${esc(spot.summary)}</div>` : ""}
        ${
          spot.body
            ? `<div class="spotlight-body">${esc(spot.body)}</div>`
            : ""
        }
      </div>
    `;

    const dismissSpotlight = () => {
      this.dismissedSpotlightId = spot.id;
      this._lastSpotlightSig = "";
      this.renderSpotlightOverlay(overlayEl, isPopout);
    };

    overlayEl.querySelector("#btn-spot-dismiss")?.addEventListener("click", dismissSpotlight);

    if (!isPopout) {
      if (this._spotKeyHandler) {
        window.removeEventListener("keydown", this._spotKeyHandler);
      }
      this._spotKeyHandler = (e) => {
        if (e.key === "Escape" && !overlayEl.classList.contains("hidden")) {
          window.removeEventListener("keydown", this._spotKeyHandler);
          this._spotKeyHandler = null;
          dismissSpotlight();
        }
      };
      window.addEventListener("keydown", this._spotKeyHandler);
    }
  }

  // =========================================================
  // HANDOUTS & PARTY CODEX SIDE PANEL (DM & Players)
  // =========================================================
  renderPanel(container) {
    const state = this.ctx.getState();
    if (!state || !container) return;

    const isDM = state.viewer?.role === "dm";
    const players = state.players || [];
    const handouts = state.handouts || [];
    const spot = state.active_spotlight || null;

    const renderCards = () => {
      const q = this.search.trim().toLowerCase();
      const filtered = handouts.filter((h) => {
        if (this.category !== "All" && h.category !== this.category) return false;
        if (!q) return true;
        return (
          (h.title || "").toLowerCase().includes(q) ||
          (h.summary || "").toLowerCase().includes(q) ||
          (h.body || "").toLowerCase().includes(q) ||
          (h.shared_notes || "").toLowerCase().includes(q) ||
          (h.dm_notes || "").toLowerCase().includes(q)
        );
      });

      if (filtered.length === 0) {
        return `<div style="color:var(--text-muted); font-size:12.5px; text-align:center; padding:18px;">
          ${isDM ? "No handouts in this category yet. Click <strong>+ New Handout</strong> to prep an NPC, letter, or clue!" : "No revealed lore or handouts in this category yet."}
        </div>`;
      }

      return filtered
        .map((h) => {
          const isExp = this.expandedId === h.id;
          const isSpotlit = spot && spot.handout_id === h.id;
          const visBadge =
            h.visibility === "all"
              ? `<span class="badge badge-success">Revealed</span>`
              : h.visibility === "selected"
                ? `<span class="badge badge-ally">Selected (${(h.visible_player_ids || []).length})</span>`
                : `<span class="badge">Hidden</span>`;

          return `
            <div class="item-card" style="${isSpotlit ? "border-color:var(--text-primary);" : ""}">
              <div style="display:flex; gap:10px; align-items:flex-start;">
                ${
                  h.image_url
                    ? `<img src="${esc(h.image_url)}" alt="${esc(h.title)}" class="codex-thumb" data-codex-zoom="${esc(h.id)}" />`
                    : ""
                }
                <div style="flex:1; min-width:0;">
                  <div style="display:flex; align-items:center; justify-content:space-between; gap:6px;">
                    <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                      <strong>${esc(h.title)}</strong>
                      <span class="badge">${esc(h.category || "Lore")}</span>
                      ${isDM ? visBadge : ""}
                      ${isSpotlit ? `<span class="badge badge-accent">On Screen</span>` : ""}
                    </div>
                    <button type="button" class="btn btn-ghost btn-xs" data-codex-expand="${esc(h.id)}">${isExp ? "▴" : "▾"}</button>
                  </div>
                  ${h.summary ? `<div style="font-size:12px; color:var(--text-secondary); margin-top:2px;">${esc(h.summary)}</div>` : ""}
                </div>
              </div>

              ${
                isExp
                  ? `
                    <div style="display:flex; flex-direction:column; gap:8px; padding-top:8px; border-top:1px solid var(--border);">
                      ${
                        h.image_url
                          ? `<img src="${esc(h.image_url)}" alt="${esc(h.title)}" style="width:100%; max-height:240px; object-fit:contain; border-radius:9px; background:var(--bg-input); cursor:zoom-in;" data-codex-zoom="${esc(h.id)}" />`
                          : ""
                      }
                      ${h.body ? `<div class="codex-body-text">${esc(h.body)}</div>` : ""}

                      ${
                        isDM && h.dm_notes
                          ? `<div class="codex-dm-secret">
                               <div style="font-size:10.5px; color:var(--warning-text); margin-bottom:2px;">DM Private Notes (Hidden from Players)</div>
                               <div style="font-size:12px; white-space:pre-wrap;">${esc(h.dm_notes)}</div>
                             </div>`
                          : ""
                      }

                      <div>
                        <label class="field-label">Shared Party Notes</label>
                        <textarea class="textarea" rows="2" data-codex-notes-in="${esc(h.id)}" placeholder="Party observations, theories, NPC details...">${esc(h.shared_notes || "")}</textarea>
                        <div style="display:flex; justify-content:flex-end; margin-top:4px;">
                          <button type="button" class="btn btn-xs" data-codex-save-notes="${esc(h.id)}">Save Party Notes</button>
                        </div>
                      </div>
                    </div>`
                  : ""
              }

              <div class="item-actions" style="justify-content:flex-end; margin-top:2px;">
                <button type="button" class="btn btn-xs" data-codex-zoom="${esc(h.id)}">View</button>
                ${
                  isDM
                    ? `
                      <button type="button" class="btn btn-primary btn-xs" data-spot-all="${esc(h.id)}" data-help="Push full-screen spotlight to all players & Pop-Out TV and archive it in the Party Codex.">Spotlight All</button>
                      <button type="button" class="btn btn-xs" data-spot-tv="${esc(h.id)}" data-help="Display this handout on the Pop-Out second-screen TV only.">TV Only</button>
                      ${
                        players.length
                          ? `<button type="button" class="btn btn-xs" data-spot-pick="${esc(h.id)}" data-help="Push this handout secretly to specific players only (e.g. whoever passed the check).">To Players…</button>`
                          : ""
                      }
                      <button type="button" class="btn btn-xs" data-hnd-toggle-vis="${esc(h.id)}">${h.visibility === "hidden" ? "Reveal" : "Hide"}</button>
                      <button type="button" class="btn btn-xs" data-hnd-edit="${esc(h.id)}">Edit</button>
                      <button type="button" class="btn btn-ghost btn-xs" data-hnd-del="${esc(h.id)}">✕</button>
                    `
                    : ""
                }
              </div>
            </div>`;
        })
        .join("");
    };

    container.innerHTML = `
      ${
        isDM && spot
          ? `<div class="panel-card" style="border-color:var(--text-primary); background:var(--grad-upgrade);">
               <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
                 <div>
                   <span class="badge badge-accent">Live Spotlight Active</span>
                   <div style="font-size:13px; margin-top:3px;">${esc(spot.title)} <span style="color:var(--text-muted); font-size:11.5px;">(${esc(spot.target)})</span></div>
                 </div>
                 <button id="btn-clear-spotlight" class="btn btn-danger-ghost btn-xs" type="button">Clear Spotlight</button>
               </div>
             </div>`
          : ""
      }

      <div class="panel-card" style="background:var(--grad-upgrade);">
        <div class="panel-card-header">
          <h3>${isDM ? "Handouts, Spotlight &amp; Codex" : "Party Lore Codex &amp; Handouts"}</h3>
          <div style="display:flex; gap:5px;">
            ${
              isDM
                ? `<button id="btn-new-handout" class="btn btn-primary btn-xs" type="button">+ New Handout</button>`
                : `<button id="btn-new-party-note" class="btn btn-primary btn-xs" type="button">+ Party Note</button>`
            }
          </div>
        </div>
        <p style="margin:0 0 8px; font-size:12px; color:var(--text-secondary);">
          ${
            isDM
              ? "Push NPC portraits, letters, clues, or scene art straight to player screens &amp; the Pop-Out TV. Revealed handouts automatically archive into the Party Codex."
              : "All handouts, NPCs, clues, and quests revealed by your Dungeon Master — plus shared party session notes."
          }
        </p>
        <input id="codex-search" class="input input-sm" style="width:100%; margin-bottom:7px;" placeholder="Search NPCs, quests, clues, notes..." value="${esc(this.search)}" />
        <div style="display:flex; gap:4px; flex-wrap:wrap;">
          ${CODEX_CATEGORIES.map(
            (cat) =>
              `<button type="button" class="btn btn-xs btn-pill btn-toggle ${this.category === cat ? "active" : ""}" data-codex-cat="${cat}">${cat}</button>`
          ).join("")}
        </div>
      </div>

      <div id="codex-list-host" style="display:flex; flex-direction:column; gap:8px;">
        ${renderCards()}
      </div>
    `;

    const bindListEvents = () => {
      const host = container.querySelector("#codex-list-host");
      if (!host) return;

      host.querySelectorAll("[data-codex-expand]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const id = btn.dataset.codexExpand;
          this.expandedId = this.expandedId === id ? null : id;
          host.innerHTML = renderCards();
          bindListEvents();
        });
      });

      host.querySelectorAll("[data-codex-zoom]").forEach((el) => {
        el.addEventListener("click", () => {
          const h = handouts.find((x) => x.id === el.dataset.codexZoom);
          if (!h) return;
          this.ctx.openModal(
            `${h.title} (${h.category || "Lore"})`,
            `<div class="form-stack">
              ${h.image_url ? `<img src="${esc(h.image_url)}" alt="${esc(h.title)}" style="width:100%; max-height:56vh; object-fit:contain; border-radius:10px; background:var(--bg-input);" />` : ""}
              ${h.summary ? `<div style="font-size:13px; color:var(--text-secondary);">${esc(h.summary)}</div>` : ""}
              ${h.body ? `<div class="codex-body-text" style="max-height:30vh; overflow-y:auto;">${esc(h.body)}</div>` : ""}
              ${h.shared_notes ? `<div style="padding:8px 10px; border-radius:8px; background:var(--bg-input); font-size:12px;"><strong>Party Notes:</strong><div style="white-space:pre-wrap; margin-top:3px;">${esc(h.shared_notes)}</div></div>` : ""}
              <div style="display:flex; justify-content:flex-end;">
                <button type="button" class="btn btn-primary btn-sm" id="modal-close-zoom">Close</button>
              </div>
            </div>`,
            (root) => root.querySelector("#modal-close-zoom")?.addEventListener("click", () => this.ctx.closeModal())
          );
        });
      });

      host.querySelectorAll("[data-codex-save-notes]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const hid = btn.dataset.codexSaveNotes;
          const val = host.querySelector(`[data-codex-notes-in="${CSS.escape(hid)}"]`)?.value || "";
          const res = await this.ctx.sendAction("update_codex_notes", { handout_id: hid, shared_notes: val });
          if (res?.ok) this.ctx.showToast("Party notes saved!", "success");
        });
      });

      host.querySelectorAll("[data-spot-all]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const res = await this.ctx.sendAction("push_spotlight", { handout_id: btn.dataset.spotAll, target: "all" });
          if (res?.ok) this.ctx.showToast("Spotlight pushed to all players & Pop-Out TV!", "success");
        });
      });
      host.querySelectorAll("[data-spot-tv]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const res = await this.ctx.sendAction("push_spotlight", { handout_id: btn.dataset.spotTv, target: "tv_only" });
          if (res?.ok) this.ctx.showToast("Spotlight pushed to Pop-Out TV!", "success");
        });
      });
      host.querySelectorAll("[data-spot-pick]").forEach((btn) => {
        btn.addEventListener("click", () => this._openTargetedSpotlightModal(btn.dataset.spotPick, players));
      });
      host.querySelectorAll("[data-hnd-toggle-vis]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const h = handouts.find((x) => x.id === btn.dataset.hndToggleVis);
          if (!h) return;
          const nextVis = h.visibility === "hidden" ? "all" : "hidden";
          this.ctx.sendAction("set_handout_visibility", { handout_id: h.id, visibility: nextVis });
        });
      });
      host.querySelectorAll("[data-hnd-edit]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const h = handouts.find((x) => x.id === btn.dataset.hndEdit);
          if (h) this.openHandoutModal(h);
        });
      });
      host.querySelectorAll("[data-hnd-del]").forEach((btn) => {
        btn.addEventListener("click", () => this.ctx.sendAction("delete_handout", { handout_id: btn.dataset.hndDel }));
      });
    };

    bindListEvents();

    container.querySelector("#btn-clear-spotlight")?.addEventListener("click", () => {
      this.ctx.sendAction("clear_spotlight", {});
    });
    container.querySelector("#btn-new-handout")?.addEventListener("click", () => this.openHandoutModal(null));
    container.querySelector("#btn-new-party-note")?.addEventListener("click", () => this.openPartyNoteModal());

    container.querySelector("#codex-search")?.addEventListener("input", (e) => {
      this.search = e.target.value;
      const host = container.querySelector("#codex-list-host");
      if (host) {
        host.innerHTML = renderCards();
        bindListEvents();
      }
    });

    container.querySelectorAll("[data-codex-cat]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.category = btn.dataset.codexCat;
        container.querySelectorAll("[data-codex-cat]").forEach((b) => b.classList.toggle("active", b.dataset.codexCat === this.category));
        const host = container.querySelector("#codex-list-host");
        if (host) {
          host.innerHTML = renderCards();
          bindListEvents();
        }
      });
    });
  }

  _openTargetedSpotlightModal(handoutId, players) {
    this.ctx.openModal(
      "Push Secret Handout / Spotlight to Specific Players",
      `<form id="spot-pick-form" class="form-stack">
        <div style="font-size:12px; color:var(--text-secondary);">Selected players will immediately receive this handout overlay and keep it archived privately in their Codex.</div>
        <div class="condition-chips">
          ${players
            .map(
              (p) => `
            <label class="cond-chip" style="cursor:pointer; display:inline-flex; align-items:center; gap:4px;">
              <input type="checkbox" class="sp-pid-cb hidden" value="${esc(p.id)}" />
              <span>${esc(p.sheet?.character_name || p.name)}</span>
            </label>`
            )
            .join("")}
        </div>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn btn-sm" id="modal-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary btn-sm">Push Secret Spotlight</button>
        </div>
      </form>`,
      (root) => {
        root.querySelectorAll(".sp-pid-cb").forEach((cb) => cb.addEventListener("change", () => cb.closest("label")?.classList.toggle("active", cb.checked)));
        root.querySelector("#modal-cancel")?.addEventListener("click", () => this.ctx.closeModal());
        root.querySelector("#spot-pick-form")?.addEventListener("submit", async (e) => {
          e.preventDefault();
          const pids = [...root.querySelectorAll(".sp-pid-cb:checked")].map((cb) => cb.value);
          if (!pids.length) return this.ctx.showToast("Select at least one player.", "warning");
          const res = await this.ctx.sendAction("push_spotlight", {
            handout_id: handoutId,
            target: "selected",
            target_player_ids: pids,
          });
          if (res?.ok) this.ctx.showToast(`Pushed spotlight to ${pids.length} player(s)!`, "success");
          this.ctx.closeModal();
        });
      }
    );
  }

  openHandoutModal(existing = null) {
    let imageUrl = existing?.image_url || "";
    const cats = CODEX_CATEGORIES.filter((c) => c !== "All");

    this.ctx.openModal(
      existing ? `Edit Handout: ${existing.title}` : "Create Handout / Codex Entry",
      `<form id="hnd-form" class="form-stack">
        <div style="display:grid; grid-template-columns:1.5fr 1fr; gap:8px;">
          <div><label class="field-label">Title *</label><input id="hnd-title" class="input input-sm" style="width:100%;" value="${esc(existing?.title || "")}" placeholder="e.g. Cipher Letter, Lady Sera" required autofocus /></div>
          <div>
            <label class="field-label">Category</label>
            <select id="hnd-cat" class="select select-sm" style="width:100%;">
              ${cats.map((c) => `<option value="${c}" ${(existing?.category || "Clue") === c ? "selected" : ""}>${c}</option>`).join("")}
            </select>
          </div>
        </div>

        <div>
          <label class="field-label">Artwork / Portrait / Letter Image (PNG / JPG / WebP)</label>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <img id="hnd-img-prev" src="${esc(imageUrl)}" alt="" class="${imageUrl ? "" : "hidden"}" style="width:72px; height:48px; object-fit:cover; border-radius:8px; border:1px solid var(--border);" />
            <label class="btn btn-xs" style="cursor:pointer;">
              Upload Image
              <input id="hnd-img-file" type="file" accept=".png,.jpg,.jpeg,.webp,.gif" class="hidden" />
            </label>
            <button type="button" id="hnd-img-clear" class="btn btn-ghost btn-xs ${imageUrl ? "" : "hidden"}">Remove Image</button>
          </div>
        </div>

        <div><label class="field-label">Short Summary</label><input id="hnd-sum" class="input input-sm" style="width:100%;" value="${esc(existing?.summary || "")}" placeholder="One-line subtitle shown on the codex card..." /></div>
        <div><label class="field-label">Player-Visible Text / Lore</label><textarea id="hnd-body" class="textarea" rows="4" placeholder="Write letter contents, NPC bio, riddle, or lore description...">${esc(existing?.body || "")}</textarea></div>
        <div><label class="field-label">DM Private Notes (Never Sent to Players)</label><textarea id="hnd-dm" class="textarea" rows="2" placeholder="Secret motives, DCs, plot hooks...">${esc(existing?.dm_notes || "")}</textarea></div>

        <div>
          <label class="field-label">Initial Visibility</label>
          <select id="hnd-vis" class="select select-sm" style="width:100%;">
            <option value="hidden" ${(existing?.visibility || "hidden") === "hidden" ? "selected" : ""}>Hidden (DM Prep Only)</option>
            <option value="all" ${existing?.visibility === "all" ? "selected" : ""}>Revealed to All Players in Codex</option>
          </select>
        </div>

        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn btn-sm" id="modal-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary btn-sm">Save Handout</button>
        </div>
      </form>`,
      (root) => {
        const prevImg = root.querySelector("#hnd-img-prev");
        const clearBtn = root.querySelector("#hnd-img-clear");
        root.querySelector("#hnd-img-file")?.addEventListener("change", async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          const fd = new FormData();
          fd.append("file", file);
          try {
            const res = await fetch("/api/handouts/upload-image", {
              method: "POST",
              headers: { "X-DM-Token": this.ctx.getAuth().token },
              body: fd,
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.detail || "Upload failed");
            imageUrl = data.image_url;
            prevImg.src = imageUrl;
            prevImg.classList.remove("hidden");
            clearBtn.classList.remove("hidden");
            this.ctx.showToast("Handout image uploaded!", "success");
          } catch (err) {
            this.ctx.showToast(err.message, "error");
          }
        });
        clearBtn?.addEventListener("click", () => {
          imageUrl = "";
          prevImg.src = "";
          prevImg.classList.add("hidden");
          clearBtn.classList.add("hidden");
        });
        root.querySelector("#modal-cancel")?.addEventListener("click", () => this.ctx.closeModal());
        root.querySelector("#hnd-form")?.addEventListener("submit", async (e) => {
          e.preventDefault();
          const res = await this.ctx.sendAction("save_handout", {
            id: existing?.id || null,
            title: root.querySelector("#hnd-title").value.trim(),
            category: root.querySelector("#hnd-cat").value,
            image_url: imageUrl,
            summary: root.querySelector("#hnd-sum").value.trim(),
            body: root.querySelector("#hnd-body").value.trim(),
            dm_notes: root.querySelector("#hnd-dm").value.trim(),
            visibility: root.querySelector("#hnd-vis").value,
          });
          if (res?.ok) {
            this.expandedId = res.handout?.id || null;
            this.ctx.showToast("Handout saved!", "success");
          }
          this.ctx.closeModal();
        });
      }
    );
  }

  openPartyNoteModal() {
    const cats = CODEX_CATEGORIES.filter((c) => c !== "All");
    this.ctx.openModal(
      "Add Shared Party Journal Note",
      `<form id="pnote-form" class="form-stack">
        <div style="display:grid; grid-template-columns:1.5fr 1fr; gap:8px;">
          <div><label class="field-label">Title *</label><input id="pn-title" class="input input-sm" style="width:100%;" placeholder="e.g. Clue from Tavern Keeper" required autofocus /></div>
          <div><label class="field-label">Category</label><select id="pn-cat" class="select select-sm" style="width:100%;">${cats.map((c) => `<option value="${c}">${c}</option>`).join("")}</select></div>
        </div>
        <div><label class="field-label">Note Contents *</label><textarea id="pn-body" class="textarea" rows="4" required placeholder="Write shared notes for the party..."></textarea></div>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn btn-sm" id="modal-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary btn-sm">Add to Codex</button>
        </div>
      </form>`,
      (root) => {
        root.querySelector("#modal-cancel")?.addEventListener("click", () => this.ctx.closeModal());
        root.querySelector("#pnote-form")?.addEventListener("submit", async (e) => {
          e.preventDefault();
          const res = await this.ctx.sendAction("update_codex_notes", {
            title: root.querySelector("#pn-title").value.trim(),
            category: root.querySelector("#pn-cat").value,
            body: root.querySelector("#pn-body").value.trim(),
          });
          if (res?.ok) this.ctx.showToast("Party note added to Codex!", "success");
          this.ctx.closeModal();
        });
      }
    );
  }
}
