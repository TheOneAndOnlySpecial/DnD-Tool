/** DM-Initiated Direct Messages & Secret Group Channels Controller:
 *  - Strictly DM-initiated (players can NEVER create threads or freely message other players)
 *  - Supports 1-on-1 Direct Whispers and Custom Secret Groups
 *  - Full DM controls: pick players, remove players, set reply permissions (DM-only / All / Selected),
 *    close/reopen threads, and delete threads
 */

import { esc, renderShortName } from "./utils.js";

function fmtTime(ts) {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export class MessagesController {
  constructor(ctx) {
    this.ctx = ctx;
    this.selectedThreadId = null;
    this.showCreateKind = null; // null | "dm" | "group"
    this.showSettings = false;
    this.seenMessageCounts = {};
  }

  getUnreadCount(state) {
    const threads = state?.dm_threads || [];
    let total = 0;
    for (const t of threads) {
      const count = (t.messages || []).length;
      const seen = this.seenMessageCounts[t.id] || 0;
      if (count > seen) total += count - seen;
    }
    return total;
  }

  markThreadSeen(thread) {
    if (!thread) return;
    this.seenMessageCounts[thread.id] = (thread.messages || []).length;
  }

  markAllSeen(state) {
    for (const t of state?.dm_threads || []) {
      this.seenMessageCounts[t.id] = (t.messages || []).length;
    }
  }

  renderInto(container) {
    const state = this.ctx.getState();
    if (!state) return;

    const isDM = state.viewer?.role === "dm";
    const threads = state.dm_threads || [];
    const players = state.players || [];

    if (!this.selectedThreadId || !threads.some((t) => t.id === this.selectedThreadId)) {
      this.selectedThreadId = threads[0]?.id || null;
    }
    const activeThread = threads.find((t) => t.id === this.selectedThreadId) || null;
    if (activeThread) this.markThreadSeen(activeThread);

    const playerNameById = (pid) => {
      const p = players.find((x) => x.id === pid);
      return p ? p.sheet?.character_name || p.name : "Unknown";
    };

    container.innerHTML = `
      ${
        isDM
          ? `
            <div class="panel-card" style="background:var(--grad-upgrade);">
              <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
                <div>
                  <div style="font-size:14px;">DM Secret Whispers &amp; Groups</div>
                  <div style="font-size:11.5px; color:var(--text-secondary);">
                    Only you can start channels, add/remove players, control replies, or close threads.
                  </div>
                </div>
                <div style="display:flex; gap:5px;">
                  <button id="btn-msg-new-dm" class="btn btn-primary btn-xs" type="button">+ Whisper</button>
                  <button id="btn-msg-new-group" class="btn btn-xs" type="button">+ Secret Group</button>
                </div>
              </div>
            </div>
            ${this.showCreateKind ? this._renderCreateForm(players) : ""}
          `
          : `
            <div class="panel-card" style="background:var(--grad-upgrade);">
              <div style="font-size:13.5px;">Secret Messages from Dungeon Master</div>
              <div style="font-size:11.5px; color:var(--text-secondary); margin-top:2px;">
                Private whispers and secret group briefings pushed by your DM appear here.
              </div>
            </div>
          `
      }

      ${
        threads.length === 0
          ? `<div class="panel-card" style="color:var(--text-muted); text-align:center; padding:22px;">
               ${
                 isDM
                   ? "No secret channels yet. Start a 1-on-1 Whisper or Secret Group above."
                   : "No secret messages from the DM yet."
               }
             </div>`
          : `
            <div style="display:flex; flex-direction:column; gap:6px;">
              ${threads
                .map((t) => {
                  const last = (t.messages || [])[t.messages.length - 1];
                  const active = t.id === activeThread?.id;
                  const memberLabels = (t.member_player_ids || []).map(playerNameById).join(", ");
                  return `
                    <button type="button" class="thread-list-item ${active ? "active" : ""}" data-select-thread="${esc(t.id)}">
                      <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; width:100%;">
                        <span style="font-size:13px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(t.title)}</span>
                        <div style="display:flex; gap:4px; flex-shrink:0;">
                          <span class="badge">${t.kind === "group" ? "Group" : "DM"}</span>
                          ${t.closed ? `<span class="badge badge-warning">Closed</span>` : ""}
                        </div>
                      </div>
                      <div style="font-size:11px; color:var(--text-muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                        ${esc(memberLabels || "No members")} · ${(t.messages || []).length} msg${(t.messages || []).length === 1 ? "" : "s"}
                      </div>
                      ${
                        last
                          ? `<div style="font-size:11.5px; color:var(--text-secondary); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                               ${esc(last.sender_name)}: ${esc(last.text)}
                             </div>`
                          : ""
                      }
                    </button>
                  `;
                })
                .join("")}
            </div>
          `
      }

      ${activeThread ? this._renderActiveThread(activeThread, isDM, players, playerNameById) : ""}
    `;

    this._bindEvents(container, isDM, players, activeThread);
    const stream = container.querySelector(".chat-stream");
    if (stream) stream.scrollTop = stream.scrollHeight;
  }

  _renderCreateForm(players) {
    const isGroup = this.showCreateKind === "group";
    return `
      <div class="panel-card" style="border-color:var(--border-strong);">
        <div class="panel-card-header">
          <h3>${isGroup ? "New Secret DM Group" : "New 1-on-1 DM Whisper"}</h3>
          <button id="btn-msg-cancel-create" class="btn btn-ghost btn-xs" type="button">Cancel</button>
        </div>

        <form id="dm-create-thread-form" class="form-stack">
          <div>
            <label class="field-label">Channel Title ${isGroup ? "" : "(Optional)"}</label>
            <input id="thr-new-title" class="input input-sm" style="width:100%;" placeholder="${isGroup ? "e.g. Stealth Scouts" : "Auto-named from player"}" />
          </div>

          <div>
            <label class="field-label">${isGroup ? "Select Players in Group" : "Select Target Player"}</label>
            ${
              players.length === 0
                ? `<div style="font-size:12px; color:var(--text-muted);">No players seated yet.</div>`
                : isGroup
                ? `<div style="display:flex; flex-direction:column; gap:5px; max-height:140px; overflow-y:auto; padding:6px; background:var(--bg-input); border-radius:8px;">
                     ${players
                       .map(
                         (p) => `
                           <label style="display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:12.5px; cursor:pointer;">
                             <span style="display:flex; align-items:center; gap:6px;">
                               <input type="checkbox" class="thr-new-member" value="${esc(p.id)}" />
                               ${esc(p.sheet.character_name || p.name)} <span style="color:var(--text-muted);">(${esc(p.name)})</span>
                             </span>
                             <span class="thr-sel-reply-wrap" style="font-size:11px; color:var(--text-secondary);">
                               <input type="checkbox" class="thr-new-reply-pid" value="${esc(p.id)}" checked /> Can reply
                             </span>
                           </label>
                         `
                       )
                       .join("")}
                   </div>`
                : `<select id="thr-new-single-player" class="select select-sm" style="width:100%;">
                     ${players
                       .map(
                         (p) =>
                           `<option value="${esc(p.id)}">${esc(p.sheet.character_name || p.name)} (${esc(p.name)})</option>`
                       )
                       .join("")}
                   </select>`
            }
          </div>

          <div>
            <label class="field-label">Who Can Reply</label>
            <select id="thr-new-reply-mode" class="select select-sm" style="width:100%;">
              <option value="all_members">All Members Can Reply</option>
              <option value="dm_only">DM Only (One-Way Secret Push)</option>
              ${isGroup ? `<option value="selected">Selected Players Only (Use checkboxes above)</option>` : ""}
            </select>
          </div>

          <div>
            <label class="field-label">Initial Secret Message</label>
            <textarea id="thr-new-initial" class="textarea" rows="2" placeholder="Write a secret clue, perception note, or private briefing..."></textarea>
          </div>

          <button class="btn btn-primary btn-sm" type="submit" ${players.length === 0 ? "disabled" : ""}>
            Create &amp; Push Message
          </button>
        </form>
      </div>
    `;
  }

  _renderActiveThread(thr, isDM, players, playerNameById) {
    const members = thr.member_player_ids || [];
    const replyAllowed = thr.reply_allowed_player_ids || [];
    const replyLabel =
      thr.closed
        ? "Closed by DM"
        : thr.reply_mode === "dm_only"
        ? "DM Only (No Replies)"
        : thr.reply_mode === "all_members"
        ? "All Members Can Reply"
        : `Selected Replies (${replyAllowed.length})`;

    const canSend = isDM || Boolean(thr.can_reply);

    return `
      <div class="panel-card" style="display:flex; flex-direction:column; gap:10px;">
        <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:8px;">
          <div style="min-width:0;">
            <div style="font-size:14.5px;">${esc(thr.title)}</div>
            <div style="font-size:11.5px; color:var(--text-secondary); margin-top:2px;">
              ${replyLabel}
            </div>
          </div>
          ${
            isDM
              ? `<div style="display:flex; gap:4px; flex-shrink:0;">
                   <button id="btn-thr-settings" class="btn btn-xs ${this.showSettings ? "btn-toggle active" : ""}" type="button">Settings</button>
                   <button id="btn-thr-close-toggle" class="btn btn-xs" type="button">${thr.closed ? "Reopen" : "Close"}</button>
                 </div>`
              : ""
          }
        </div>

        <!-- Participant chips (DM gets quick-remove buttons!) -->
        <div style="display:flex; flex-wrap:wrap; gap:5px; align-items:center;">
          <span class="badge badge-accent">Dungeon Master</span>
          ${members
            .map((pid) => {
              const canRep =
                !thr.closed &&
                (thr.reply_mode === "all_members" ||
                  (thr.reply_mode === "selected" && replyAllowed.includes(pid)));
              return `
                <span class="badge" style="gap:4px;">
                  ${renderShortName(playerNameById(pid), 10)}
                  ${isDM ? `<span style="color:var(--text-muted); font-size:10px;">${canRep ? "· reply" : "· read"}</span>` : ""}
                  ${
                    isDM
                      ? `<button type="button" data-thr-rm-member="${esc(pid)}" title="Remove player from thread" style="border:none; background:none; color:var(--enemy-text); cursor:pointer; padding:0 0 0 3px; font-size:11px;">✕</button>`
                      : ""
                  }
                </span>
              `;
            })
            .join("")}
        </div>

        ${isDM && this.showSettings ? this._renderThreadSettings(thr, players) : ""}

        <!-- Chat Bubble Stream -->
        <div class="chat-stream">
          ${
            (thr.messages || []).length === 0
              ? `<div style="font-size:12px; color:var(--text-muted); text-align:center; padding:14px;">No messages in this channel yet.</div>`
              : (thr.messages || [])
                  .map(
                    (m) => `
                      <div class="chat-bubble ${m.sender_role === "dm" ? "from-dm" : "from-player"}">
                        <div class="chat-meta">
                          <span>${esc(m.sender_name)}</span>
                          <span>${fmtTime(m.created_at)}</span>
                        </div>
                        <div class="chat-text">${esc(m.text)}</div>
                      </div>
                    `
                  )
                  .join("")
          }
        </div>

        <!-- Reply / Push Composer -->
        ${
          canSend
            ? `
              <form id="dm-send-msg-form" style="display:flex; gap:6px; align-items:flex-end;">
                <textarea id="dm-msg-input" class="textarea" rows="2" style="min-height:42px; flex:1;" placeholder="${
                  isDM ? "Push a secret message to this channel..." : "Reply to the Dungeon Master..."
                }"></textarea>
                <button class="btn btn-primary btn-sm" type="submit" style="height:42px;">Send</button>
              </form>
            `
            : `
              <div style="font-size:12px; color:var(--text-muted); padding:8px 10px; background:var(--bg-input); border-radius:8px; text-align:center;">
                ${
                  thr.closed
                    ? "This thread was closed by the Dungeon Master."
                    : "Replies are disabled for you in this DM whisper."
                }
              </div>
            `
        }
      </div>
    `;
  }

  _renderThreadSettings(thr, players) {
    const members = thr.member_player_ids || [];
    const replyAllowed = thr.reply_allowed_player_ids || [];
    return `
      <form id="dm-thread-settings-form" class="form-stack" style="padding:10px; background:var(--bg-input); border:1px solid var(--border-strong); border-radius:10px;">
        <div style="font-size:12px; color:var(--text-secondary);">Thread Controls &amp; Permissions</div>

        <div>
          <label class="field-label">Channel Title</label>
          <input id="thr-edit-title" class="input input-sm" style="width:100%;" value="${esc(thr.title)}" />
        </div>

        <div>
          <label class="field-label">Reply Policy</label>
          <select id="thr-edit-reply-mode" class="select select-sm" style="width:100%;">
            <option value="dm_only" ${thr.reply_mode === "dm_only" ? "selected" : ""}>DM Only (One-Way Secret Push)</option>
            <option value="all_members" ${thr.reply_mode === "all_members" ? "selected" : ""}>All Members Can Reply</option>
            <option value="selected" ${thr.reply_mode === "selected" ? "selected" : ""}>Selected Players Can Reply</option>
          </select>
        </div>

        <div>
          <label class="field-label">Members &amp; Per-Player Reply Access</label>
          <div style="display:flex; flex-direction:column; gap:5px; max-height:150px; overflow-y:auto;">
            ${players
              .map((p) => {
                const inThr = members.includes(p.id);
                const canRep = replyAllowed.includes(p.id);
                return `
                  <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:12px; padding:4px 6px; border-radius:6px; background:var(--bg-surface);">
                    <label style="display:flex; align-items:center; gap:6px; cursor:pointer;">
                      <input type="checkbox" class="thr-edit-member" value="${esc(p.id)}" ${inThr ? "checked" : ""} />
                      ${esc(p.sheet.character_name || p.name)}
                    </label>
                    <label style="display:flex; align-items:center; gap:4px; font-size:11px; color:var(--text-secondary); cursor:pointer;">
                      <input type="checkbox" class="thr-edit-reply-pid" value="${esc(p.id)}" ${canRep ? "checked" : ""} />
                      Can reply
                    </label>
                  </div>
                `;
              })
              .join("")}
          </div>
        </div>

        <div style="display:flex; align-items:center; justify-content:space-between; gap:6px;">
          <button id="btn-thr-delete" class="btn btn-danger-ghost btn-xs" type="button">Delete Thread</button>
          <button class="btn btn-primary btn-xs" type="submit">Save Thread Settings</button>
        </div>
      </form>
    `;
  }

  _bindEvents(container, isDM, players, activeThread) {
    container.querySelector("#btn-msg-new-dm")?.addEventListener("click", () => {
      this.showCreateKind = this.showCreateKind === "dm" ? null : "dm";
      this.renderInto(container);
    });

    container.querySelector("#btn-msg-new-group")?.addEventListener("click", () => {
      this.showCreateKind = this.showCreateKind === "group" ? null : "group";
      this.renderInto(container);
    });

    container.querySelector("#btn-msg-cancel-create")?.addEventListener("click", () => {
      this.showCreateKind = null;
      this.renderInto(container);
    });

    container.querySelectorAll("[data-select-thread]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.selectedThreadId = btn.dataset.selectThread;
        this.showSettings = false;
        this.renderInto(container);
      });
    });

    container.querySelector("#dm-create-thread-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const isGroup = this.showCreateKind === "group";
      let memberIds = [];
      let replyAllowed = [];
      if (isGroup) {
        memberIds = Array.from(container.querySelectorAll(".thr-new-member:checked")).map((c) => c.value);
        replyAllowed = Array.from(container.querySelectorAll(".thr-new-reply-pid:checked")).map((c) => c.value);
      } else {
        const pid = container.querySelector("#thr-new-single-player")?.value;
        if (pid) memberIds = [pid];
        replyAllowed = [...memberIds];
      }
      if (!memberIds.length) {
        this.ctx.showToast("Select at least one player.", "warning");
        return;
      }
      const replyMode = container.querySelector("#thr-new-reply-mode")?.value || "dm_only";
      const res = await this.ctx.sendAction("create_dm_thread", {
        kind: isGroup ? "group" : "dm",
        title: container.querySelector("#thr-new-title")?.value.trim() || "",
        member_player_ids: memberIds,
        reply_mode: replyMode,
        reply_allowed_player_ids: replyAllowed,
        initial_message: container.querySelector("#thr-new-initial")?.value.trim() || "",
      });
      if (res.ok) {
        this.showCreateKind = null;
        this.selectedThreadId = res.thread?.id || null;
        this.ctx.showToast("Secret channel created!", "success");
      } else {
        this.ctx.showToast(res.error || "Could not create channel.", "error");
      }
    });

    if (!activeThread) return;

    container.querySelector("#btn-thr-settings")?.addEventListener("click", () => {
      this.showSettings = !this.showSettings;
      this.renderInto(container);
    });

    container.querySelector("#btn-thr-close-toggle")?.addEventListener("click", async () => {
      const nextClosed = !activeThread.closed;
      await this.ctx.sendAction("update_dm_thread", {
        thread_id: activeThread.id,
        closed: nextClosed,
      });
      this.ctx.showToast(nextClosed ? "Thread closed." : "Thread reopened.", "info");
    });

    container.querySelectorAll("[data-thr-rm-member]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await this.ctx.sendAction("remove_thread_member", {
          thread_id: activeThread.id,
          player_id: btn.dataset.thrRmMember,
        });
        this.ctx.showToast("Player removed from thread.", "info");
      });
    });

    container.querySelector("#dm-thread-settings-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const members = Array.from(container.querySelectorAll(".thr-edit-member:checked")).map((c) => c.value);
      const replyIds = Array.from(container.querySelectorAll(".thr-edit-reply-pid:checked")).map((c) => c.value);
      const res = await this.ctx.sendAction("update_dm_thread", {
        thread_id: activeThread.id,
        title: container.querySelector("#thr-edit-title")?.value.trim() || activeThread.title,
        member_player_ids: members,
        reply_mode: container.querySelector("#thr-edit-reply-mode")?.value || "dm_only",
        reply_allowed_player_ids: replyIds,
      });
      if (res.ok) {
        this.showSettings = false;
        this.ctx.showToast("Thread settings updated.", "success");
      } else {
        this.ctx.showToast(res.error || "Failed to update thread.", "error");
      }
    });

    container.querySelector("#btn-thr-delete")?.addEventListener("click", async () => {
      await this.ctx.sendAction("delete_dm_thread", { thread_id: activeThread.id });
      this.selectedThreadId = null;
      this.showSettings = false;
      this.ctx.showToast("Thread deleted.", "info");
    });

    const msgInput = container.querySelector("#dm-msg-input");
    const sendForm = container.querySelector("#dm-send-msg-form");
    if (msgInput && sendForm) {
      msgInput.addEventListener("keydown", (e) => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          sendForm.requestSubmit();
        }
      });
      sendForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const text = msgInput.value.trim();
        if (!text) {
          msgInput.value = "";
          return;
        }
        msgInput.value = "";
        const res = await this.ctx.sendAction("send_dm_message", {
          thread_id: activeThread.id,
          text,
        });
        const cur = container.querySelector("#dm-msg-input");
        if (res?.ok) {
          if (cur && (cur.value.trim() === "" || cur.value.trim() === text)) cur.value = "";
          cur?.focus();
        } else {
          if (cur && !cur.value.trim()) cur.value = text;
          this.ctx.showToast(res?.error || "Could not send message.", "error");
        }
      });
    }
  }
}
