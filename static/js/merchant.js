/** Feature 3C: Elaborated Merchant / Shopfront Mode, Typed Custom Item Stocking & 1-Click Party Gold Splitter */

import {
  ITEM_TYPES,
  compendiumItemToTyped,
  formatGp,
  inferItemType,
  openTypedItemModal,
  renderItemStatBadges,
} from "./item_schema.js";
import { esc } from "./utils.js";

const SHOP_FILTER_CATS = ["All", "Weapon", "Armor", "Consumable", "Magic Item", "Gear", "Treasure"];

export class MerchantController {
  constructor(ctx) {
    this.ctx = ctx;
    this.selectedShopId = null;
    this.dmTab = "stock"; // "stock" | "catalog" | "gold"
    this.playerTab = "buy"; // "buy" | "sell"
    this.search = "";
    this.filterCat = "All";
    this.catalogSearch = "";
  }

  _totalGpOfCurrency(cur) {
    if (!cur) return 0;
    const cp =
      (Number(cur.pp || 0) * 1000) +
      (Number(cur.gp || 0) * 100) +
      (Number(cur.ep || 0) * 50) +
      (Number(cur.sp || 0) * 10) +
      Number(cur.cp || 0);
    return cp / 100;
  }

  _getAllCatalogItems(state) {
    const comp = this.ctx.getCompendium?.() || {};
    const custom = (state.item_templates || []).map((t) => ({
      key: `tpl:${t.id}`,
      source: "Custom Library",
      typed: { ...t, qty: 1 },
    }));
    const eq = (comp.equipment || []).map((e) => ({
      key: `eq:${e.name}`,
      source: "5e Compendium",
      typed: compendiumItemToTyped(e),
    }));
    const mag = (comp.magic_items || []).map((m) => ({
      key: `mag:${m.name}`,
      source: "5e Magic Items",
      typed: compendiumItemToTyped({ ...m, isMagic: true }),
    }));
    return [...custom, ...eq, ...mag];
  }

  renderPanel(container) {
    const state = this.ctx.getState();
    if (!state || !container) return;

    const isDM = state.viewer?.role === "dm";
    const shops = state.shops || [];

    if (!shops.some((s) => s.id === this.selectedShopId)) {
      this.selectedShopId = shops[0]?.id || null;
    }
    const activeShop = shops.find((s) => s.id === this.selectedShopId) || null;

    if (isDM) {
      this._renderDMView(container, state, shops, activeShop);
    } else {
      this._renderPlayerView(container, state, shops, activeShop);
    }
  }

  // =========================================================
  // DM MERCHANT MANAGER, TYPED ITEM STOCKING & GOLD SPLITTER
  // =========================================================
  _renderDMView(container, state, shops, shop) {
    const players = state.players || [];

    const shopPills = shops
      .map(
        (s) => `
        <button type="button" class="btn btn-xs btn-pill btn-toggle ${s.id === shop?.id ? "active" : ""}" data-select-shop="${esc(s.id)}">
          ${esc(s.name)} ${s.is_open ? "●" : "(Closed)"}
        </button>`
      )
      .join("");

    container.innerHTML = `
      <div class="panel-card" style="background:var(--grad-upgrade);">
        <div class="panel-card-header">
          <h3>Merchant &amp; Town Economy</h3>
          <button id="btn-new-shop" class="btn btn-primary btn-xs" type="button">+ New Shop</button>
        </div>
        <div style="display:flex; gap:5px; flex-wrap:wrap; margin-bottom:8px;">
          ${shopPills || `<span style="font-size:12px; color:var(--text-muted);">No shops yet — click + New Shop.</span>`}
        </div>

        <div class="subtabs" style="margin-bottom:0;">
          <button type="button" class="subtab ${this.dmTab === "stock" ? "active" : ""}" data-dm-shop-tab="stock">
            Shop Stock (${shop ? (shop.stock || []).length : 0})
          </button>
          <button type="button" class="subtab ${this.dmTab === "catalog" ? "active" : ""}" data-dm-shop-tab="catalog">
            Add Compendium / Lib
          </button>
          <button type="button" class="subtab ${this.dmTab === "gold" ? "active" : ""}" data-dm-shop-tab="gold">
            Split Party Gold
          </button>
        </div>
      </div>

      ${
        this.dmTab === "gold"
          ? this._renderGoldSplitterCard(players)
          : !shop
            ? `<div class="panel-card" style="color:var(--text-muted); text-align:center; padding:20px;">Create a shop above to stock items and open it for players!</div>`
            : this.dmTab === "catalog"
              ? this._renderDMCatalogPicker(state, shop)
              : this._renderDMShopStock(shop)
      }
    `;

    this._bindDMEvents(container, state, shops, shop, players);
  }

  _renderDMShopStock(shop) {
    const mult = Number(shop.price_multiplier || 1.0);
    const stock = shop.stock || [];
    const q = this.search.trim().toLowerCase();
    const filtered = stock.filter((st) => {
      if (this.filterCat !== "All" && st.category !== this.filterCat) return false;
      if (!q) return true;
      return (st.name || "").toLowerCase().includes(q) || (st.description || "").toLowerCase().includes(q);
    });

    const stockCards = filtered.length
      ? filtered
          .map((st) => {
            const effGp = Number(st.price_gp ?? st.value_gp ?? 0) * mult;
            const qtyLabel = Number(st.stock_qty) < 0 ? "∞" : `${st.stock_qty} left`;
            return `
              <div class="item-card ${st.hidden ? "item-hidden-dm" : ""}">
                <div class="item-top">
                  <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                    <strong>${esc(st.name)}</strong>
                    <span class="badge badge-accent mono">${esc(formatGp(effGp))}</span>
                    <span class="badge mono">${qtyLabel}</span>
                    ${renderItemStatBadges(st)}
                    ${st.hidden ? `<span class="badge">Hidden</span>` : ""}
                  </div>
                  <div class="item-actions">
                    <button type="button" class="btn btn-xs" data-stk-edit="${esc(st.id)}">Edit</button>
                    <button type="button" class="btn btn-xs" data-stk-hide="${esc(st.id)}">${st.hidden ? "Show" : "Hide"}</button>
                    <button type="button" class="btn btn-ghost btn-xs" data-stk-del="${esc(st.id)}">✕</button>
                  </div>
                </div>
                ${st.description ? `<div style="font-size:11.5px; color:var(--text-secondary);">${esc(st.description)}</div>` : ""}
              </div>`;
          })
          .join("")
      : `<div style="color:var(--text-muted); font-size:12px; padding:12px 0; text-align:center;">No items stocked yet. Create a Typed Custom Item, browse the 5e Compendium, or click a Quick Stock Preset!</div>`;

    return `
      <!-- Shop Settings & Open/Close Controls -->
      <div class="panel-card">
        <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:8px; margin-bottom:8px;">
          <div>
            <strong style="font-size:14.5px;">${esc(shop.name)}</strong>
            ${shop.keeper_name ? `<div style="font-size:11.5px; color:var(--text-muted);">Merchant: ${esc(shop.keeper_name)}</div>` : ""}
            ${shop.description ? `<div style="font-size:12px; color:var(--text-secondary); margin-top:2px;">${esc(shop.description)}</div>` : ""}
          </div>
          <div style="display:flex; gap:5px; flex-shrink:0;">
            <button id="btn-shop-toggle-open" class="btn btn-xs ${shop.is_open ? "btn-success" : "btn-primary"}" type="button">
              ${shop.is_open ? "Open to Players" : "Closed (Click to Open)"}
            </button>
            <button id="btn-shop-del" class="btn btn-danger-ghost btn-xs" type="button" title="Delete Shop">✕</button>
          </div>
        </div>

        <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; padding-top:8px; border-top:1px solid var(--border);">
          <div>
            <label class="field-label">Price Multiplier (${Math.round(mult * 100)}%)</label>
            <div style="display:flex; gap:4px; flex-wrap:wrap;">
              ${[0.75, 1.0, 1.25, 1.5]
                .map(
                  (m) =>
                    `<button type="button" class="btn btn-xs btn-toggle ${Math.abs(mult - m) < 0.02 ? "active" : ""}" data-shop-mult="${m}">${Math.round(m * 100)}%</button>`
                )
                .join("")}
            </div>
          </div>
          <div>
            <label class="field-label">Sell Buyback Rate (${Math.round((shop.buyback_rate ?? 0.5) * 100)}%)</label>
            <div style="display:flex; gap:4px; flex-wrap:wrap;">
              ${[0.25, 0.5, 0.75]
                .map(
                  (r) =>
                    `<button type="button" class="btn btn-xs btn-toggle ${Math.abs((shop.buyback_rate ?? 0.5) - r) < 0.02 ? "active" : ""}" data-shop-buyback="${r}">${Math.round(r * 100)}%</button>`
                )
                .join("")}
            </div>
          </div>
        </div>

        <div style="display:flex; gap:14px; flex-wrap:wrap; margin-top:8px;">
          <label class="switch"><input id="shop-allow-sell" type="checkbox" ${shop.allow_player_selling !== false ? "checked" : ""} /><span>Players Can Sell Items</span></label>
          <label class="switch"><input id="shop-req-appr" type="checkbox" ${shop.require_approval ? "checked" : ""} /><span>Require DM Approval to Buy</span></label>
        </div>

        <!-- Create Custom Typed Item + Quick Stock Presets -->
        <div style="margin-top:10px; padding-top:9px; border-top:1px solid var(--border); display:flex; flex-direction:column; gap:7px;">
          <div style="display:flex; gap:6px; flex-wrap:wrap;">
            <button id="btn-shop-create-custom" class="btn btn-primary btn-xs" type="button" data-help="Create any custom item (Sword, Armor, Shield, Potion, Scroll, Wand, Ring, etc.) with dynamic type-specific fields and add it directly to this shop.">
              + Create Custom Typed Item
            </button>
            <button id="btn-shop-go-catalog" class="btn btn-xs" type="button">+ Pick from 5e Compendium / Library</button>
          </div>
          <div style="display:flex; align-items:center; gap:4px; flex-wrap:wrap;">
            <span style="font-size:11px; color:var(--text-muted);">Quick Stock:</span>
            <button type="button" class="btn btn-ghost btn-xs" data-shop-preset="blacksmith">Blacksmith</button>
            <button type="button" class="btn btn-ghost btn-xs" data-shop-preset="armorer">Armorer</button>
            <button type="button" class="btn btn-ghost btn-xs" data-shop-preset="apothecary">Apothecary</button>
            <button type="button" class="btn btn-ghost btn-xs" data-shop-preset="arcane">Arcane</button>
            <button type="button" class="btn btn-ghost btn-xs" data-shop-preset="general">General</button>
          </div>
        </div>
      </div>

      <!-- Current Stock List -->
      <div class="panel-card">
        <div class="panel-card-header">
          <h3>Stock Inventory</h3>
          <span class="count-pill">${stock.length}</span>
        </div>
        <input id="shop-stock-search" class="input input-sm" style="width:100%; margin-bottom:7px;" placeholder="Filter stocked items..." value="${esc(this.search)}" />
        <div style="display:flex; gap:4px; flex-wrap:wrap; margin-bottom:8px;">
          ${SHOP_FILTER_CATS.map(
            (c) => `<button type="button" class="btn btn-xs btn-pill btn-toggle ${this.filterCat === c ? "active" : ""}" data-shop-cat="${c}">${c}</button>`
          ).join("")}
        </div>
        <div id="shop-stock-list" style="display:flex; flex-direction:column; gap:6px;">
          ${stockCards}
        </div>
      </div>
    `;
  }

  _renderDMCatalogPicker(state, shop) {
    const allCatalog = this._getAllCatalogItems(state);
    const q = this.catalogSearch.trim().toLowerCase();
    const filtered = q
      ? allCatalog.filter(
          (x) =>
            x.typed.name.toLowerCase().includes(q) ||
            (x.typed.category || "").toLowerCase().includes(q) ||
            (x.typed.item_type || "").toLowerCase().includes(q) ||
            (x.typed.description || "").toLowerCase().includes(q) ||
            x.source.toLowerCase().includes(q)
        )
      : allCatalog;

    const listHtml = filtered
      .slice(0, 80)
      .map(
        (entry) => `
        <div class="item-card" style="padding:8px 10px;">
          <div class="item-top">
            <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
              <strong>${esc(entry.typed.name)}</strong>
              <span class="badge">${esc(entry.source)}</span>
              ${renderItemStatBadges(entry.typed)}
            </div>
            <div class="item-actions">
              <input type="number" step="0.1" min="0" class="input input-sm mono" data-cat-price="${esc(entry.key)}" value="${entry.typed.value_gp || 5}" style="width:66px; padding:2px 5px;" title="Shop Price (gp)" />
              <input type="number" min="-1" class="input input-sm mono" data-cat-qty="${esc(entry.key)}" value="3" style="width:48px; padding:2px 5px; text-align:center;" title="Stock Qty (-1 = unlimited)" />
              <button type="button" class="btn btn-primary btn-xs" data-cat-add="${esc(entry.key)}">+ Stock</button>
            </div>
          </div>
          ${entry.typed.description ? `<div style="font-size:11px; color:var(--text-secondary);">${esc(entry.typed.description)}</div>` : ""}
        </div>`
      )
      .join("");

    return `
      <div class="panel-card">
        <div class="panel-card-header">
          <h3>Stock "${esc(shop.name)}" from Catalog</h3>
          <button id="btn-cat-create-custom" class="btn btn-primary btn-xs" type="button">+ Create Custom Typed Item</button>
        </div>
        <p style="margin:0 0 8px; font-size:11.5px; color:var(--text-secondary);">
          Add any item from your Custom Library or the 5e Compendium (adjust gp price &amp; stock qty; use -1 for unlimited), or craft a brand-new item by type.
        </p>
        <input id="shop-cat-search" class="input input-sm" style="width:100%; margin-bottom:8px;" placeholder="Search 100+ items (Sword, Plate, Potion, Wand, Ring, Rope...)" value="${esc(this.catalogSearch)}" />
        <div id="shop-cat-list" style="display:flex; flex-direction:column; gap:6px; max-height:58vh; overflow-y:auto;">
          ${listHtml || `<div style="color:var(--text-muted); font-size:12px;">No matching items found. Click "+ Create Custom Typed Item" to forge it!</div>`}
        </div>
      </div>
    `;
  }

  _renderGoldSplitterCard(players) {
    const playerChips = players.length
      ? players
          .map(
            (p) => `
          <label class="cond-chip active" style="cursor:pointer; display:inline-flex; align-items:center; gap:4px;">
            <input type="checkbox" class="gs-pid-cb hidden" value="${esc(p.id)}" checked />
            <span>${esc(p.sheet?.character_name || p.name)}</span>
          </label>`
          )
          .join("")
      : `<div style="font-size:12px; color:var(--text-muted);">No seated players yet.</div>`;

    return `
      <div class="panel-card">
        <div class="panel-card-header">
          <h3>1-Click Party Gold Splitter</h3>
          <span class="badge">${players.length} Heroes</span>
        </div>
        <p style="margin:0 0 10px; font-size:12px; color:var(--text-secondary);">
          Enter a treasure haul and divide it evenly across selected heroes. Odd remainders are automatically converted down to silver/copper so not a single coin is lost!
        </p>
        <form id="gold-split-form" class="form-stack">
          <div style="display:grid; grid-template-columns:repeat(5, 1fr); gap:6px;">
            ${[
              ["pp", "PP"],
              ["gp", "GP"],
              ["ep", "EP"],
              ["sp", "SP"],
              ["cp", "CP"],
            ]
              .map(
                ([k, lbl]) => `
              <div>
                <label class="field-label" style="text-align:center;">${lbl}</label>
                <input id="gs-${k}" class="input input-sm mono" type="number" min="0" value="${k === "gp" ? 100 : 0}" style="width:100%; text-align:center;" />
              </div>`
              )
              .join("")}
          </div>
          <div>
            <label class="field-label">Split Among Heroes</label>
            <div class="condition-chips">${playerChips}</div>
          </div>
          <div id="gs-preview" class="mono" style="font-size:12px; color:var(--text-secondary); padding:7px 10px; border-radius:8px; background:var(--bg-input);"></div>
          <button type="submit" class="btn btn-primary btn-sm" style="width:100%;" ${players.length === 0 ? "disabled" : ""}>
            Split &amp; Credit Character Sheets
          </button>
        </form>
      </div>
    `;
  }

  _bindDMEvents(container, state, shops, shop, players) {
    container.querySelectorAll("[data-select-shop]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.selectedShopId = btn.dataset.selectShop;
        this.renderPanel(container);
      });
    });
    container.querySelectorAll("[data-dm-shop-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.dmTab = btn.dataset.dmShopTab;
        this.renderPanel(container);
      });
    });

    container.querySelector("#btn-new-shop")?.addEventListener("click", () => {
      this.ctx.openModal(
        "Create New Merchant Shop",
        `<form id="new-shop-form" class="form-stack">
          <div><label class="field-label">Shop Name *</label><input id="ns-shop-name" class="input input-sm" style="width:100%;" placeholder="e.g. Ironforge Smithy, Arcane Emporium" required autofocus /></div>
          <div><label class="field-label">Merchant / Shopkeeper Name</label><input id="ns-shop-keeper" class="input input-sm" style="width:100%;" placeholder="e.g. Borin Ironbeard" /></div>
          <div><label class="field-label">Description</label><textarea id="ns-shop-desc" class="textarea" rows="2" placeholder="Atmosphere, specialties, or haggling notes..."></textarea></div>
          <label class="switch"><input id="ns-shop-open" type="checkbox" checked /><span>Open to Players Immediately</span></label>
          <div style="display:flex; justify-content:flex-end; gap:8px;">
            <button type="button" class="btn btn-sm" id="modal-cancel">Cancel</button>
            <button type="submit" class="btn btn-primary btn-sm">Create Shop</button>
          </div>
        </form>`,
        (root) => {
          root.querySelector("#modal-cancel")?.addEventListener("click", () => this.ctx.closeModal());
          root.querySelector("#new-shop-form")?.addEventListener("submit", async (e) => {
            e.preventDefault();
            const res = await this.ctx.sendAction("save_shop", {
              name: root.querySelector("#ns-shop-name").value.trim(),
              keeper_name: root.querySelector("#ns-shop-keeper").value.trim(),
              description: root.querySelector("#ns-shop-desc").value.trim(),
              is_open: root.querySelector("#ns-shop-open").checked,
            });
            if (res?.shop?.id) this.selectedShopId = res.shop.id;
            this.ctx.closeModal();
          });
        }
      );
    });

    // Gold Splitter Events
    if (this.dmTab === "gold") {
      const updatePreview = () => {
        const preview = container.querySelector("#gs-preview");
        if (!preview) return;
        const n = container.querySelectorAll(".gs-pid-cb:checked").length;
        const cpTotal =
          (Number(container.querySelector("#gs-pp")?.value || 0) * 1000) +
          (Number(container.querySelector("#gs-gp")?.value || 0) * 100) +
          (Number(container.querySelector("#gs-ep")?.value || 0) * 50) +
          (Number(container.querySelector("#gs-sp")?.value || 0) * 10) +
          Number(container.querySelector("#gs-cp")?.value || 0);
        if (n <= 0 || cpTotal <= 0) {
          preview.textContent = "Select players and enter coins to preview each hero's share.";
          return;
        }
        const eachCp = Math.floor(cpTotal / n);
        const rem = cpTotal % n;
        preview.textContent = `Each hero (${n}): ${formatGp(eachCp / 100)}` + (rem > 0 ? ` (+1 cp to first ${rem})` : "");
      };
      updatePreview();
      container.querySelectorAll(".gs-pid-cb").forEach((cb) => {
        cb.addEventListener("change", () => {
          cb.closest("label")?.classList.toggle("active", cb.checked);
          updatePreview();
        });
      });
      ["pp", "gp", "ep", "sp", "cp"].forEach((k) => {
        container.querySelector(`#gs-${k}`)?.addEventListener("input", updatePreview);
      });
      container.querySelector("#gold-split-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const pids = [...container.querySelectorAll(".gs-pid-cb:checked")].map((cb) => cb.value);
        const res = await this.ctx.sendAction("split_party_gold", {
          pp: Number(container.querySelector("#gs-pp").value || 0),
          gp: Number(container.querySelector("#gs-gp").value || 0),
          ep: Number(container.querySelector("#gs-ep").value || 0),
          sp: Number(container.querySelector("#gs-sp").value || 0),
          cp: Number(container.querySelector("#gs-cp").value || 0),
          player_ids: pids,
        });
        if (res?.ok) this.ctx.showToast(`Split loot evenly among ${res.recipients} heroes!`, "success");
      });
      return;
    }

    if (!shop) return;

    const openCustomStockCreator = (existingStock = null) => {
      openTypedItemModal(this.ctx, {
        title: existingStock ? `Edit Stock: ${existingStock.name}` : `Create Custom Item for ${shop.name}`,
        submitLabel: existingStock ? "Update Stock" : "Add to Shop Stock",
        existing: existingStock,
        showQty: false,
        showStockFields: true,
        showDmFlags: true,
        showSaveToLibrary: !existingStock,
        onSubmit: async (payload) => {
          if (existingStock) {
            await this.ctx.sendAction("shop_update_stock", {
              shop_id: shop.id,
              stock_id: existingStock.id,
              updates: payload,
            });
            this.ctx.showToast(`Updated "${payload.name}" in ${shop.name}!`, "success");
          } else {
            await this.ctx.sendAction("shop_add_stock", {
              shop_id: shop.id,
              item: payload,
              price_gp: payload.price_gp,
              stock_qty: payload.stock_qty,
              save_to_library: payload.save_to_library,
            });
            this.ctx.showToast(`Stocked "${payload.name}" in ${shop.name}!`, "success");
          }
        },
      });
    };

    if (this.dmTab === "catalog") {
      const allCatalog = this._getAllCatalogItems(state);
      const bindCatRows = () => {
        container.querySelectorAll("[data-cat-add]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const key = btn.dataset.catAdd;
            const entry = allCatalog.find((x) => x.key === key);
            if (!entry) return;
            const priceGp = Number(container.querySelector(`[data-cat-price="${CSS.escape(key)}"]`)?.value || entry.typed.value_gp || 1);
            const stockQty = Number(container.querySelector(`[data-cat-qty="${CSS.escape(key)}"]`)?.value ?? 3);
            const res = await this.ctx.sendAction("shop_add_stock", {
              shop_id: shop.id,
              item: entry.typed,
              price_gp: priceGp,
              stock_qty: stockQty,
            });
            if (res?.ok) this.ctx.showToast(`Added ${entry.typed.name} to ${shop.name}!`, "success");
          });
        });
      };
      bindCatRows();
      container.querySelector("#btn-cat-create-custom")?.addEventListener("click", () => openCustomStockCreator(null));
      container.querySelector("#shop-cat-search")?.addEventListener("input", (e) => {
        this.catalogSearch = e.target.value;
        this.renderPanel(container);
        const inp = container.querySelector("#shop-cat-search");
        if (inp) {
          inp.focus();
          inp.setSelectionRange(inp.value.length, inp.value.length);
        }
      });
      return;
    }

    // DM Stock tab bindings
    container.querySelector("#btn-shop-toggle-open")?.addEventListener("click", () => {
      this.ctx.sendAction("save_shop", { id: shop.id, is_open: !shop.is_open });
    });
    container.querySelector("#btn-shop-del")?.addEventListener("click", () => {
      this.ctx.sendAction("delete_shop", { shop_id: shop.id });
    });
    container.querySelectorAll("[data-shop-mult]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.ctx.sendAction("save_shop", { id: shop.id, price_multiplier: Number(btn.dataset.shopMult) });
      });
    });
    container.querySelectorAll("[data-shop-buyback]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.ctx.sendAction("save_shop", { id: shop.id, buyback_rate: Number(btn.dataset.shopBuyback) });
      });
    });
    container.querySelector("#shop-allow-sell")?.addEventListener("change", (e) => {
      this.ctx.sendAction("save_shop", { id: shop.id, allow_player_selling: e.target.checked });
    });
    container.querySelector("#shop-req-appr")?.addEventListener("change", (e) => {
      this.ctx.sendAction("save_shop", { id: shop.id, require_approval: e.target.checked });
    });

    container.querySelector("#btn-shop-create-custom")?.addEventListener("click", () => openCustomStockCreator(null));
    container.querySelector("#btn-shop-go-catalog")?.addEventListener("click", () => {
      this.dmTab = "catalog";
      this.renderPanel(container);
    });

    container.querySelectorAll("[data-shop-preset]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const res = await this.ctx.sendAction("shop_stock_preset", { shop_id: shop.id, preset: btn.dataset.shopPreset });
        if (res?.ok) this.ctx.showToast(`Stocked ${res.added} thematic items into ${shop.name}!`, "success");
      });
    });

    container.querySelector("#shop-stock-search")?.addEventListener("input", (e) => {
      this.search = e.target.value;
      this.renderPanel(container);
      const inp = container.querySelector("#shop-stock-search");
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    });
    container.querySelectorAll("[data-shop-cat]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.filterCat = btn.dataset.shopCat;
        this.renderPanel(container);
      });
    });

    container.querySelectorAll("[data-stk-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const st = (shop.stock || []).find((x) => x.id === btn.dataset.stkEdit);
        if (st) openCustomStockCreator(st);
      });
    });
    container.querySelectorAll("[data-stk-hide]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const st = (shop.stock || []).find((x) => x.id === btn.dataset.stkHide);
        if (st) this.ctx.sendAction("shop_update_stock", { shop_id: shop.id, stock_id: st.id, updates: { hidden: !st.hidden } });
      });
    });
    container.querySelectorAll("[data-stk-del]").forEach((btn) => {
      btn.addEventListener("click", () => this.ctx.sendAction("shop_remove_stock", { shop_id: shop.id, stock_id: btn.dataset.stkDel }));
    });
  }

  // =========================================================
  // PLAYER SHOPFRONT (BROWSE & BUY + SELL MY ITEMS)
  // =========================================================
  _renderPlayerView(container, state, shops, shop) {
    const myPid = state.viewer?.player_id;
    const me = (state.players || []).find((p) => p.id === myPid);
    const cur = me?.sheet?.currency || { pp: 0, gp: 0, ep: 0, sp: 0, cp: 0 };
    const totalGp = this._totalGpOfCurrency(cur);

    if (!shops.length || !shop) {
      container.innerHTML = `
        <div class="panel-card" style="text-align:center; padding:26px;">
          <h3 style="margin-bottom:6px;">No Shops Open Right Now</h3>
          <div style="font-size:12.5px; color:var(--text-secondary);">
            When your Dungeon Master opens a town merchant, blacksmith, or apothecary, you can browse, buy, and sell gear right here.
          </div>
          <div class="mono" style="margin-top:12px; font-size:12px; color:var(--text-muted);">
            Your Purse: ${cur.pp ? `${cur.pp} pp · ` : ""}${cur.gp || 0} gp · ${cur.sp || 0} sp · ${cur.cp || 0} cp
          </div>
        </div>`;
      return;
    }

    const mult = Number(shop.price_multiplier || 1.0);
    const buyback = Number(shop.buyback_rate ?? 0.5);
    const shopTabs =
      shops.length > 1
        ? `<div style="display:flex; gap:5px; flex-wrap:wrap; margin-bottom:8px;">
            ${shops
              .map(
                (s) =>
                  `<button type="button" class="btn btn-xs btn-pill btn-toggle ${s.id === shop.id ? "active" : ""}" data-select-shop="${esc(s.id)}">${esc(s.name)}</button>`
              )
              .join("")}
           </div>`
        : "";

    let bodyHtml = "";
    if (this.playerTab === "sell") {
      const inv = me?.sheet?.inventory || [];
      bodyHtml = !shop.allow_player_selling
        ? `<div class="panel-card" style="color:var(--text-muted); text-align:center; padding:18px;">This merchant is not buying items right now.</div>`
        : inv.length === 0
          ? `<div class="panel-card" style="color:var(--text-muted); text-align:center; padding:18px;">Your personal backpack is empty.</div>`
          : `<div class="panel-card">
               <div class="panel-card-header">
                 <h3>Sell from My Backpack</h3>
                 <span class="badge mono">Buyback: ${Math.round(buyback * 100)}%</span>
               </div>
               <div style="display:flex; flex-direction:column; gap:6px;">
                 ${inv
                   .map((it) => {
                     const isQuestLocked = it.item_type === "quest" && it.props?.non_sellable !== false;
                     const unitPayout = Number(it.value_gp || 0) * buyback;
                     return `
                       <div class="item-card">
                         <div class="item-top">
                           <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                             <strong>${esc(it.name)}</strong>
                             <span class="badge mono">×${it.qty}</span>
                             ${renderItemStatBadges(it)}
                           </div>
                           <div class="item-actions">
                             ${
                               isQuestLocked
                                 ? `<span class="badge">Quest Item</span>`
                                 : `<button type="button" class="btn btn-xs btn-primary" data-sell-item="${esc(it.id)}">Sell 1 (+${esc(formatGp(unitPayout))})</button>`
                             }
                           </div>
                         </div>
                       </div>`;
                   })
                   .join("")}
               </div>
             </div>`;
    } else {
      const q = this.search.trim().toLowerCase();
      const stock = (shop.stock || []).filter((st) => {
        if (Number(st.stock_qty) === 0) return false;
        if (this.filterCat !== "All" && st.category !== this.filterCat) return false;
        if (!q) return true;
        return (st.name || "").toLowerCase().includes(q) || (st.description || "").toLowerCase().includes(q);
      });

      bodyHtml = `
        <div class="panel-card">
          <input id="pl-shop-search" class="input input-sm" style="width:100%; margin-bottom:7px;" placeholder="Search wares (Sword, Shield, Potion, Scroll...)" value="${esc(this.search)}" />
          <div style="display:flex; gap:4px; flex-wrap:wrap; margin-bottom:9px;">
            ${SHOP_FILTER_CATS.map(
              (c) => `<button type="button" class="btn btn-xs btn-pill btn-toggle ${this.filterCat === c ? "active" : ""}" data-shop-cat="${c}">${c}</button>`
            ).join("")}
          </div>
          <div style="display:flex; flex-direction:column; gap:7px;">
            ${
              stock.length === 0
                ? `<div style="color:var(--text-muted); font-size:12px; text-align:center; padding:14px;">No items match your filter.</div>`
                : stock
                    .map((st) => {
                      const effGp = Number(st.price_gp ?? st.value_gp ?? 0) * mult;
                      const canAfford = totalGp + 0.0001 >= effGp;
                      const qtyTxt = Number(st.stock_qty) < 0 ? "In Stock" : `${st.stock_qty} left`;
                      return `
                        <div class="item-card">
                          <div class="item-top">
                            <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                              <strong>${esc(st.name)}</strong>
                              <span class="badge ${canAfford ? "badge-accent" : "badge-enemy"} mono">${esc(formatGp(effGp))}</span>
                              <span class="badge mono">${qtyTxt}</span>
                              ${!st.unidentified ? renderItemStatBadges(st) : ""}
                            </div>
                            <div class="item-actions">
                              <button type="button" class="btn btn-primary btn-xs" data-buy-stk="${esc(st.id)}" data-buy-dst="personal" ${canAfford ? "" : "disabled"}>Buy</button>
                              <button type="button" class="btn btn-xs" data-buy-stk="${esc(st.id)}" data-buy-dst="bag_of_holding" ${canAfford ? "" : "disabled"} title="Buy directly into party Bag of Holding">→ Bag</button>
                            </div>
                          </div>
                          ${st.description ? `<div style="font-size:11.5px; color:var(--text-secondary);">${esc(st.description)}</div>` : ""}
                        </div>`;
                    })
                    .join("")
            }
          </div>
        </div>`;
    }

    container.innerHTML = `
      <div class="panel-card" style="background:var(--grad-upgrade);">
        ${shopTabs}
        <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:8px;">
          <div>
            <h3 style="margin:0;">${esc(shop.name)}</h3>
            ${shop.keeper_name ? `<div style="font-size:11.5px; color:var(--text-muted);">Merchant: ${esc(shop.keeper_name)}</div>` : ""}
            ${shop.description ? `<div style="font-size:12px; color:var(--text-secondary); margin-top:2px;">${esc(shop.description)}</div>` : ""}
          </div>
          <span class="badge badge-success">OPEN</span>
        </div>

        <div class="purse-strip mono">
          <span>Your Purse:</span>
          <strong>${cur.pp ? `${cur.pp} pp · ` : ""}${cur.gp || 0} gp · ${cur.sp || 0} sp · ${cur.cp || 0} cp</strong>
          <span style="color:var(--text-muted); margin-left:auto;">(${formatGp(totalGp)})</span>
        </div>

        <div class="subtabs" style="margin:8px 0 0;">
          <button type="button" class="subtab ${this.playerTab === "buy" ? "active" : ""}" data-pl-shop-tab="buy">Browse &amp; Buy</button>
          <button type="button" class="subtab ${this.playerTab === "sell" ? "active" : ""}" data-pl-shop-tab="sell">Sell My Items</button>
        </div>
      </div>

      ${bodyHtml}
    `;

    container.querySelectorAll("[data-select-shop]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.selectedShopId = btn.dataset.selectShop;
        this.renderPanel(container);
      });
    });
    container.querySelectorAll("[data-pl-shop-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.playerTab = btn.dataset.plShopTab;
        this.renderPanel(container);
      });
    });
    container.querySelector("#pl-shop-search")?.addEventListener("input", (e) => {
      this.search = e.target.value;
      this.renderPanel(container);
      const inp = container.querySelector("#pl-shop-search");
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    });
    container.querySelectorAll("[data-shop-cat]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.filterCat = btn.dataset.shopCat;
        this.renderPanel(container);
      });
    });

    container.querySelectorAll("[data-buy-stk]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const res = await this.ctx.sendAction("shop_buy_item", {
          shop_id: shop.id,
          stock_id: btn.dataset.buyStk,
          qty: 1,
          destination: btn.dataset.buyDst || "personal",
        });
        if (res?.ok) {
          this.ctx.showToast(`Purchased ${res.item?.name || "item"} for ${formatGp(res.cost_gp)}!`, "success");
        }
      });
    });

    container.querySelectorAll("[data-sell-item]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const res = await this.ctx.sendAction("shop_sell_item", {
          shop_id: shop.id,
          item_id: btn.dataset.sellItem,
          qty: 1,
        });
        if (res?.ok) {
          this.ctx.showToast(`Sold item for +${formatGp(res.payout_gp)}!`, "success");
        }
      });
    });
  }
}
