/** Side-Panel Inventory & Bag of Holding Controller with Full Drag-and-Drop Transfers & Typed Item Integration */

import { ITEM_TYPE_MAP, inferItemType, openTypedItemModal, renderItemStatBadges } from "./item_schema.js";
import { esc } from "./utils.js";

export class InventoryController {
  constructor(ctx) {
    this.ctx = ctx;
    this.selectedPlayerId = null;
    this.selectedSharedId = "bag_of_holding";
    this.focusMode = "both"; // "both" | "bag" | "personal"
  }

  setFocusMode(mode) {
    this.focusMode = mode || "both";
  }

  render(container) {
    const state = this.ctx.getState();
    if (!state || !container) return;

    const isDM = state.viewer?.role === "dm";
    const players = state.players || [];
    const sharedList = state.shared_inventories || [];

    if (!isDM) {
      this.selectedPlayerId = state.viewer?.player_id;
    } else if (!players.some((p) => p.id === this.selectedPlayerId)) {
      this.selectedPlayerId = players[0]?.id || null;
    }
    const targetPlayer = players.find((p) => p.id === this.selectedPlayerId) || null;

    if (!sharedList.some((s) => s.id === this.selectedSharedId)) {
      this.selectedSharedId = sharedList[0]?.id || null;
    }
    const activeShared = sharedList.find((s) => s.id === this.selectedSharedId) || null;

    const perms = state.viewer?.permissions || {};
    const canTrade = isDM || (state.settings?.allow_player_trading && perms.can_trade !== false);

    // --- Shared Storage (Bag of Holding) ---
    const sharedTabs = sharedList
      .map(
        (inv) => `
        <button type="button" class="btn btn-xs btn-pill btn-toggle ${inv.id === activeShared?.id ? "active" : ""}" data-select-shared="${esc(inv.id)}">
          ${esc(inv.name)}${inv.locked ? " 🔒" : ""}${!inv.visible_to_players ? " (Hidden)" : ""}
        </button>`
      )
      .join("");

    let sharedBodyHtml = `<div style="color:var(--text-muted); font-size:12.5px;">Shared storage is currently hidden by the DM.</div>`;
    if (activeShared) {
      const items = activeShared.items || [];
      const totalWt = items.reduce((sum, it) => sum + Number(it.weight || 0) * Number(it.qty || 1), 0);
      const maxWt = Number(activeShared.max_weight || 0);
      const wtPct = maxWt > 0 ? Math.min(100, (totalWt / maxWt) * 100) : 0;

      const itemsHtml = items.length
        ? items
            .map((it) => {
              const assignOpts = players.map((p) => `<option value="${esc(p.id)}">${esc(p.sheet?.character_name || p.name)}</option>`).join("");
              return `
                <div class="item-card ${it.hidden ? "item-hidden-dm" : ""}" draggable="true" data-drag-item="${esc(it.id)}" data-drag-from-type="shared" data-drag-from-id="${esc(activeShared.id)}">
                  <div class="item-top">
                    <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                      <strong>${esc(it.name)}</strong>
                      <span class="badge mono">×${it.qty}</span>
                      ${!it.unidentified ? renderItemStatBadges(it) : ""}
                      ${it.weight > 0 ? `<span class="badge mono">${(it.weight * it.qty).toFixed(1)} lb</span>` : ""}
                      ${it.unidentified ? `<span class="badge badge-warning">Unidentified</span>` : ""}
                      ${it.hidden ? `<span class="badge">Hidden</span>` : ""}
                    </div>
                    <div class="item-actions">
                      ${!isDM && targetPlayer ? `<button class="btn btn-primary btn-xs" data-take-shared="${esc(it.id)}" type="button">Take</button>` : ""}
                      ${
                        isDM && players.length > 0
                          ? `<select class="select select-sm" data-dm-assign-item="${esc(it.id)}" style="padding:2px 6px; font-size:11.5px;"><option value="">Give to...</option>${assignOpts}</select>`
                          : ""
                      }
                      ${
                        isDM
                          ? `<button class="btn btn-xs" data-edit-shared="${esc(it.id)}" type="button">Edit</button>
                             <button class="btn btn-xs" data-dm-toggle-unid="${esc(it.id)}" type="button">${it.unidentified ? "Identify" : "Mask"}</button>
                             <button class="btn btn-xs" data-dm-toggle-hide="${esc(it.id)}" type="button">${it.hidden ? "Show" : "Hide"}</button>
                             <button class="btn btn-ghost btn-xs" data-del-shared="${esc(it.id)}" type="button">✕</button>`
                          : ""
                      }
                    </div>
                  </div>
                  ${it.description ? `<div style="font-size:12px; color:var(--text-secondary);">${esc(it.description)}</div>` : ""}
                </div>`;
            })
            .join("")
        : `<div style="color:var(--text-muted); font-size:12.5px; padding:8px 0;">Empty — tap → Bag or drag items here from Personal Backpack to store them!</div>`;

      sharedBodyHtml = `
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:12px;">
          <span style="color:var(--text-secondary);">${esc(activeShared.description || "")}</span>
          <span class="mono" style="color:var(--text-muted);">${totalWt.toFixed(1)}${maxWt > 0 ? ` / ${maxWt} lb` : " lb"}</span>
        </div>
        ${maxWt > 0 ? `<div class="weight-bar"><div class="weight-bar-fill" style="width:${wtPct}%;"></div></div>` : ""}
        ${
          isDM
            ? `<div style="display:flex; gap:5px; flex-wrap:wrap; margin-bottom:10px;">
                <button id="btn-dm-add-shared-item" class="btn btn-primary btn-xs" type="button">+ Add Loot</button>
                <button id="btn-dm-lock-shared" class="btn btn-xs btn-toggle ${activeShared.locked ? "active" : ""}" type="button">${activeShared.locked ? "Locked" : "Unlocked"}</button>
                <button id="btn-dm-vis-shared" class="btn btn-xs btn-toggle ${!activeShared.visible_to_players ? "active" : ""}" type="button">${activeShared.visible_to_players ? "Visible" : "Hidden"}</button>
                ${activeShared.id !== "bag_of_holding" ? `<button id="btn-dm-del-shared-inv" class="btn btn-danger-ghost btn-xs" type="button">Delete</button>` : ""}
              </div>`
            : ""
        }
        ${itemsHtml}
      `;
    }

    // --- Personal Inventory ---
    const playerOpts = players.map((p) => `<option value="${esc(p.id)}" ${p.id === targetPlayer?.id ? "selected" : ""}>${esc(p.sheet?.character_name || p.name)}</option>`).join("");
    const personalItems = targetPlayer?.sheet?.inventory || [];
    const personalWeight = personalItems.reduce((sum, it) => sum + Number(it.weight || 0) * Number(it.qty || 1), 0);

    const personalItemsHtml = !targetPlayer
      ? `<div style="color:var(--text-muted); font-size:12.5px;">No players seated yet.</div>`
      : personalItems.length === 0
        ? `<div style="color:var(--text-muted); font-size:12.5px; padding:8px 0;">Empty — tap Take or drag items here from the Bag of Holding!</div>`
        : personalItems
            .map((it) => {
              const otherPlayers = players.filter((p) => p.id !== targetPlayer.id);
              const giveOpts = otherPlayers.map((op) => `<option value="${esc(op.id)}">${esc(op.sheet?.character_name || op.name)}</option>`).join("");
              const itype = it.item_type || inferItemType(it.category, it.name);
              const meta = ITEM_TYPE_MAP[itype] || {};
              const props = it.props || {};
              const isEquippable = Boolean(meta.equippable);
              const isConsumable = Boolean(meta.consumable) || (itype === "tool" && Number(props.max_uses || 0) > 0);
              const hasCharges = Number(props.max_charges || 0) > 0;

              return `
                <div class="item-card ${it.equipped ? "item-equipped" : ""}" draggable="true" data-drag-item="${esc(it.id)}" data-drag-from-type="player" data-drag-from-id="${esc(targetPlayer.id)}">
                  <div class="item-top">
                    <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                      <strong>${esc(it.name)}</strong>
                      ${it.equipped ? `<span class="badge badge-success">Equipped</span>` : ""}
                      <span class="badge mono">×${it.qty}</span>
                      ${renderItemStatBadges(it)}
                      ${it.weight > 0 ? `<span class="badge mono">${(it.weight * it.qty).toFixed(1)} lb</span>` : ""}
                    </div>
                    <div class="item-actions">
                      ${
                        isEquippable
                          ? `<button class="btn btn-xs ${it.equipped ? "btn-toggle active" : ""}" data-equip-item="${esc(it.id)}" type="button" data-help="${it.equipped ? "Unequip this item (syncs attacks/AC on your sheet)." : "Equip this item (auto-syncs weapon attacks or armor/shield AC to your character sheet)."}">${it.equipped ? "Unequip" : "Equip"}</button>`
                          : ""
                      }
                      ${
                        isConsumable
                          ? `<button class="btn btn-success btn-xs" data-use-item="${esc(it.id)}" type="button" data-help="Use or drink this item (auto-rolls healing/effects and decrements uses).">${itype === "potion" ? "Drink" : itype === "scroll" ? "Cast" : "Use"}</button>`
                          : ""
                      }
                      ${
                        hasCharges
                          ? `<button class="btn btn-xs" data-spend-chg="${esc(it.id)}" type="button" title="Spend 1 charge">-1 Chg</button>
                             <button class="btn btn-ghost btn-xs" data-rechg="${esc(it.id)}" type="button" title="Recharge to full">↻</button>`
                          : ""
                      }
                      ${activeShared ? `<button class="btn btn-primary btn-xs" data-to-shared="${esc(it.id)}" type="button">→ Bag</button>` : ""}
                      ${
                        canTrade && otherPlayers.length > 0
                          ? `<select class="select select-sm" data-give-player="${esc(it.id)}" style="padding:2px 6px; font-size:11.5px;"><option value="">Give...</option>${giveOpts}</select>`
                          : ""
                      }
                      <button class="btn btn-xs" data-edit-personal="${esc(it.id)}" type="button">Edit</button>
                      <button class="btn btn-ghost btn-xs" data-del-personal="${esc(it.id)}" type="button">✕</button>
                    </div>
                  </div>
                  ${it.description ? `<div style="font-size:12px; color:var(--text-secondary);">${esc(it.description)}</div>` : ""}
                </div>`;
            })
            .join("");

    const bagCard = `
      <div class="panel-card" id="dropzone-shared" data-drop-type="shared" data-drop-id="${esc(activeShared?.id || "bag_of_holding")}">
        <div class="panel-card-header">
          <h3>Bag of Holding &amp; Shared Loot</h3>
          ${isDM ? `<button id="btn-new-shared-inv" class="btn btn-xs" type="button">+ Container</button>` : ""}
        </div>
        <div style="display:flex; gap:5px; flex-wrap:wrap; margin-bottom:10px;">${sharedTabs}</div>
        ${sharedBodyHtml}
      </div>
    `;

    const personalCard = `
      <div class="panel-card" id="dropzone-personal" data-drop-type="player" data-drop-id="${esc(targetPlayer?.id || "")}">
        <div class="panel-card-header">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <h3>${isDM ? "Personal Inventory" : "My Backpack"}</h3>
            ${isDM && players.length > 0 ? `<select id="inv-player-select" class="select select-sm">${playerOpts}</select>` : ""}
          </div>
          <div style="display:flex; align-items:center; gap:6px;">
            <span class="mono" style="font-size:11.5px; color:var(--text-muted);">${personalWeight.toFixed(1)} lb</span>
            ${targetPlayer ? `<button id="btn-add-personal-item" class="btn btn-primary btn-xs" type="button">+ ${isDM ? "Give Item" : "Add"}</button>` : ""}
          </div>
        </div>
        ${personalItemsHtml}
      </div>
    `;

    const dragTip = `<div style="font-size:11.5px; color:var(--text-muted); padding:0 2px;">Tip: <strong>Drag &amp; drop</strong> items between Backpack and Bag of Holding · Click <strong>Equip</strong> on weapons/armor to auto-sync attacks &amp; AC, or <strong>Drink/Use</strong> on consumables!</div>`;

    container.innerHTML =
      this.focusMode === "personal"
        ? `${dragTip}${personalCard}${bagCard}`
        : `${dragTip}${bagCard}${personalCard}`;

    this._bindEvents(container, targetPlayer, activeShared, isDM);
  }

  _bindEvents(container, targetPlayer, activeShared, isDM) {
    // HTML5 Drag & Drop between Bag of Holding <-> Personal Backpack
    container.querySelectorAll("[data-drag-item]").forEach((card) => {
      card.addEventListener("dragstart", (e) => {
        card.classList.add("dragging");
        e.dataTransfer.setData(
          "application/x-dnd-item",
          JSON.stringify({
            item_id: card.dataset.dragItem,
            from_type: card.dataset.dragFromType,
            from_id: card.dataset.dragFromId,
          })
        );
      });
      card.addEventListener("dragend", () => card.classList.remove("dragging"));
    });

    container.querySelectorAll("[data-drop-type]").forEach((zone) => {
      zone.addEventListener("dragover", (e) => {
        if (!e.dataTransfer?.types?.includes("application/x-dnd-item")) return;
        e.preventDefault();
        zone.classList.add("drop-target-active");
      });
      zone.addEventListener("dragleave", () => zone.classList.remove("drop-target-active"));
      zone.addEventListener("drop", async (e) => {
        zone.classList.remove("drop-target-active");
        const raw = e.dataTransfer?.getData("application/x-dnd-item");
        if (!raw) return;
        e.preventDefault();
        try {
          const src = JSON.parse(raw);
          const toType = zone.dataset.dropType;
          const toId = zone.dataset.dropId;
          if (!toId || (src.from_type === toType && src.from_id === toId)) return;
          const res = await this.ctx.sendAction("transfer_item", {
            from_type: src.from_type,
            from_id: src.from_id,
            to_type: toType,
            to_id: toId,
            item_id: src.item_id,
            qty: 0,
          });
          if (res?.ok) this.ctx.showToast("Item moved!", "success");
        } catch {
          // ignore
        }
      });
    });

    container.querySelector("#inv-player-select")?.addEventListener("change", (e) => {
      this.selectedPlayerId = e.target.value;
      this.render(container);
    });
    container.querySelectorAll("[data-select-shared]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.selectedSharedId = btn.dataset.selectShared;
        this.render(container);
      });
    });

    container.querySelector("#btn-add-personal-item")?.addEventListener("click", () => {
      if (!targetPlayer) return;
      this.openAddItemModal("player", targetPlayer.id, `Add Item to ${targetPlayer.sheet?.character_name || targetPlayer.name}`, isDM);
    });
    container.querySelector("#btn-dm-add-shared-item")?.addEventListener("click", () => {
      if (!activeShared) return;
      this.openAddItemModal("shared", activeShared.id, `Add Item to ${activeShared.name}`, true);
    });

    // Typed Item Integration Actions (Equip, Drink/Use, Charges, Edit)
    container.querySelectorAll("[data-equip-item]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!targetPlayer) return;
        const res = await this.ctx.sendAction("toggle_equip_item", {
          player_id: targetPlayer.id,
          item_id: btn.dataset.equipItem,
          sync_sheet: true,
        });
        if (res?.ok) {
          this.ctx.showToast(res.equipped ? `Equipped! (Sheet AC: ${res.ac})` : "Unequipped item.", "success");
        }
      });
    });

    container.querySelectorAll("[data-use-item]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!targetPlayer) return;
        const res = await this.ctx.sendAction("use_item", {
          player_id: targetPlayer.id,
          item_id: btn.dataset.useItem,
          mode: "use",
        });
        if (res?.ok) {
          if (res.healed > 0) this.ctx.showToast(`Healed +${res.healed} HP!`, "success");
          else if (res.roll) this.ctx.showToast(`Used item — rolled ${res.roll.total} (${res.roll.details})`, "info");
          else this.ctx.showToast("Item used!", "info");
        }
      });
    });

    container.querySelectorAll("[data-spend-chg]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!targetPlayer) return;
        const res = await this.ctx.sendAction("use_item", {
          player_id: targetPlayer.id,
          item_id: btn.dataset.spendChg,
          mode: "spend_charge",
          amount: 1,
        });
        if (res?.ok) this.ctx.showToast(`Spent 1 charge (${res.charges} remaining).`, "info");
      });
    });

    container.querySelectorAll("[data-rechg]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!targetPlayer) return;
        const res = await this.ctx.sendAction("use_item", {
          player_id: targetPlayer.id,
          item_id: btn.dataset.rechg,
          mode: "recharge",
          amount: 0,
        });
        if (res?.ok) this.ctx.showToast(`Recharged to ${res.charges} charges!`, "success");
      });
    });

    container.querySelectorAll("[data-edit-personal]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!targetPlayer) return;
        const it = (targetPlayer.sheet?.inventory || []).find((x) => x.id === btn.dataset.editPersonal);
        if (!it) return;
        openTypedItemModal(this.ctx, {
          title: `Edit ${it.name}`,
          submitLabel: "Save Item",
          existing: it,
          showQty: true,
          showDmFlags: isDM,
          onSubmit: async (payload) => {
            await this.ctx.sendAction("update_item", {
              target_type: "player",
              target_id: targetPlayer.id,
              item_id: it.id,
              updates: payload,
            });
            this.ctx.showToast("Item updated!", "success");
          },
        });
      });
    });

    container.querySelectorAll("[data-edit-shared]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!activeShared) return;
        const it = (activeShared.items || []).find((x) => x.id === btn.dataset.editShared);
        if (!it) return;
        openTypedItemModal(this.ctx, {
          title: `Edit ${it.name}`,
          submitLabel: "Save Item",
          existing: it,
          showQty: true,
          showDmFlags: true,
          onSubmit: async (payload) => {
            await this.ctx.sendAction("update_item", {
              target_type: "shared",
              target_id: activeShared.id,
              item_id: it.id,
              updates: payload,
            });
            this.ctx.showToast("Loot updated!", "success");
          },
        });
      });
    });

    container.querySelectorAll("[data-to-shared]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!targetPlayer || !activeShared) return;
        this.ctx.sendAction("transfer_item", {
          from_type: "player", from_id: targetPlayer.id, to_type: "shared", to_id: activeShared.id, item_id: btn.dataset.toShared, qty: 0,
        });
      });
    });
    container.querySelectorAll("[data-give-player]").forEach((sel) => {
      sel.addEventListener("change", () => {
        if (!sel.value || !targetPlayer) return;
        this.ctx.sendAction("transfer_item", {
          from_type: "player", from_id: targetPlayer.id, to_type: "player", to_id: sel.value, item_id: sel.dataset.givePlayer, qty: 0,
        });
        sel.value = "";
      });
    });
    container.querySelectorAll("[data-del-personal]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!targetPlayer) return;
        this.ctx.sendAction("delete_item", { target_type: "player", target_id: targetPlayer.id, item_id: btn.dataset.delPersonal });
      });
    });
    container.querySelectorAll("[data-take-shared]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!targetPlayer || !activeShared) return;
        this.ctx.sendAction("transfer_item", {
          from_type: "shared", from_id: activeShared.id, to_type: "player", to_id: targetPlayer.id, item_id: btn.dataset.takeShared, qty: 0,
        });
      });
    });
    container.querySelectorAll("[data-dm-assign-item]").forEach((sel) => {
      sel.addEventListener("change", () => {
        if (!sel.value || !activeShared) return;
        this.ctx.sendAction("transfer_item", {
          from_type: "shared", from_id: activeShared.id, to_type: "player", to_id: sel.value, item_id: sel.dataset.dmAssignItem, qty: 0,
        });
        sel.value = "";
      });
    });

    container.querySelector("#btn-dm-lock-shared")?.addEventListener("click", () => activeShared && this.ctx.sendAction("update_shared_inventory", { inventory_id: activeShared.id, locked: !activeShared.locked }));
    container.querySelector("#btn-dm-vis-shared")?.addEventListener("click", () => activeShared && this.ctx.sendAction("update_shared_inventory", { inventory_id: activeShared.id, visible_to_players: !activeShared.visible_to_players }));
    container.querySelector("#btn-dm-del-shared-inv")?.addEventListener("click", () => activeShared && this.ctx.sendAction("delete_shared_inventory", { inventory_id: activeShared.id }));

    container.querySelectorAll("[data-dm-toggle-unid]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const it = activeShared?.items.find((x) => x.id === btn.dataset.dmToggleUnid);
        if (it) this.ctx.sendAction("update_item", { target_type: "shared", target_id: activeShared.id, item_id: it.id, updates: { unidentified: !it.unidentified } });
      });
    });
    container.querySelectorAll("[data-dm-toggle-hide]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const it = activeShared?.items.find((x) => x.id === btn.dataset.dmToggleHide);
        if (it) this.ctx.sendAction("update_item", { target_type: "shared", target_id: activeShared.id, item_id: it.id, updates: { hidden: !it.hidden } });
      });
    });
    container.querySelectorAll("[data-del-shared]").forEach((btn) => {
      btn.addEventListener("click", () => activeShared && this.ctx.sendAction("delete_item", { target_type: "shared", target_id: activeShared.id, item_id: btn.dataset.delShared }));
    });

    container.querySelector("#btn-new-shared-inv")?.addEventListener("click", () => {
      this.ctx.openModal(
        "New Shared Container",
        `<form id="new-shared-form" class="form-stack">
          <div><label class="field-label">Name</label><input id="ns-name" class="input" style="width:100%" placeholder="e.g. Party Wagon, Loot Chest" required autofocus /></div>
          <div><label class="field-label">Description</label><input id="ns-desc" class="input" style="width:100%" /></div>
          <div><label class="field-label">Max Weight (lb, 0 = unlimited)</label><input id="ns-wt" class="input mono" type="number" min="0" value="500" style="width:100%" /></div>
          <label class="switch"><input id="ns-vis" type="checkbox" checked /><span>Visible to players</span></label>
          <div style="display:flex; justify-content:flex-end; gap:8px;">
            <button type="button" class="btn" id="modal-cancel">Cancel</button>
            <button type="submit" class="btn btn-primary">Create</button>
          </div>
        </form>`,
        (root) => {
          root.querySelector("#modal-cancel").addEventListener("click", () => this.ctx.closeModal());
          root.querySelector("#new-shared-form").addEventListener("submit", async (e) => {
            e.preventDefault();
            const res = await this.ctx.sendAction("create_shared_inventory", {
              name: root.querySelector("#ns-name").value.trim(),
              description: root.querySelector("#ns-desc").value.trim(),
              max_weight: Number(root.querySelector("#ns-wt").value || 0),
              visible_to_players: root.querySelector("#ns-vis").checked,
            });
            if (res?.inventory?.id) this.selectedSharedId = res.inventory.id;
            this.ctx.closeModal();
          });
        }
      );
    });
  }

  openAddItemModal(targetType, targetId, title, isDM) {
    openTypedItemModal(this.ctx, {
      title,
      submitLabel: "Add Item",
      showQty: true,
      showDmFlags: Boolean(isDM && targetType === "shared"),
      onSubmit: async (payload) => {
        await this.ctx.sendAction("add_item", {
          target_type: targetType,
          target_id: targetId,
          item: payload,
        });
        this.ctx.showToast(`Added "${payload.name}"!`, "success");
      },
    });
  }
}

