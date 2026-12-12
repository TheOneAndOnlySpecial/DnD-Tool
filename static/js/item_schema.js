/** Unified Typed D&D 5e Item Schema, Dynamic Form Builder, Compendium Parser & Stat Badges
 *  Used across:
 *   - DM Item Maker & Library (builders.js)
 *   - Personal Backpack & Bag of Holding Add/Edit Item (inventory.js)
 *   - Merchant Shop Custom Item Creator & Stock Editor (merchant.js)
 */

import { esc } from "./utils.js";

export const ITEM_TYPES = [
  { key: "sword", label: "Sword (Melee Blade)", category: "Weapon", equippable: true },
  { key: "melee_weapon", label: "Melee Weapon (Axe / Mace / Polearm / Dagger)", category: "Weapon", equippable: true },
  { key: "ranged_weapon", label: "Ranged Weapon (Bow / Crossbow / Sling)", category: "Weapon", equippable: true },
  { key: "armor", label: "Armor (Light / Medium / Heavy)", category: "Armor", equippable: true },
  { key: "shield", label: "Shield", category: "Armor", equippable: true },
  { key: "potion", label: "Potion / Elixir", category: "Consumable", consumable: true },
  { key: "scroll", label: "Spell Scroll", category: "Consumable", consumable: true },
  { key: "consumable", label: "Consumable / Throwable / Rations", category: "Consumable", consumable: true },
  { key: "wand_staff", label: "Wand / Staff / Rod (Charged Focus)", category: "Magic Item", equippable: true, charged: true },
  { key: "wondrous", label: "Wondrous / Wearable Magic Item (Ring, Cloak, Boots…)", category: "Magic Item", equippable: true },
  { key: "ammunition", label: "Ammunition (Arrows / Bolts / Bullets)", category: "Gear" },
  { key: "tool", label: "Tool / Kit / Instrument", category: "Gear" },
  { key: "container", label: "Container / Bag / Pack", category: "Gear" },
  { key: "gear", label: "Adventuring Gear / Light Source", category: "Gear" },
  { key: "treasure", label: "Treasure / Gem / Art Object", category: "Treasure" },
  { key: "quest", label: "Quest / Key Item", category: "Quest" },
];

export const ITEM_TYPE_MAP = Object.fromEntries(ITEM_TYPES.map((t) => [t.key, t]));

export const RARITIES = ["Common", "Uncommon", "Rare", "Very Rare", "Legendary"];

export const DAMAGE_TYPES = [
  "slashing",
  "piercing",
  "bludgeoning",
  "fire",
  "cold",
  "lightning",
  "thunder",
  "acid",
  "poison",
  "radiant",
  "necrotic",
  "force",
  "psychic",
];

const MELEE_PROPERTIES = ["Finesse", "Light", "Heavy", "Two-Handed", "Versatile", "Reach", "Thrown", "Silvered", "Magical"];
const RANGED_PROPERTIES = ["Ammunition", "Two-Handed", "Loading", "Heavy", "Light", "Finesse", "Magical"];

export function formatGp(gpVal) {
  const n = Number(gpVal || 0);
  if (Number.isNaN(n) || n <= 0) return "0 gp";
  const cpTotal = Math.round(n * 100);
  if (cpTotal < 10) return `${cpTotal} cp`;
  if (cpTotal < 100 && cpTotal % 10 === 0) return `${cpTotal / 10} sp`;
  if (cpTotal % 100 === 0) return `${(cpTotal / 100).toLocaleString()} gp`;
  return `${(cpTotal / 100).toFixed(2).replace(/\.?0+$/, "")} gp`;
}

export function parseCostToGp(raw) {
  if (raw === null || raw === undefined || raw === "") return 0;
  if (typeof raw === "number") return Math.max(0, Math.round(raw * 10000) / 10000);
  const text = String(raw).trim().toLowerCase().replace(/,/g, "");
  const m = text.match(/(\d+(?:\.\d+)?)\s*(pp|gp|ep|sp|cp)?/);
  if (!m) return 0;
  const val = parseFloat(m[1]);
  const unit = m[2] || "gp";
  const mult = { pp: 10, gp: 1, ep: 0.5, sp: 0.1, cp: 0.01 }[unit] || 1;
  return Math.max(0, Math.round(val * mult * 10000) / 10000);
}

export function inferItemType(category = "", name = "", subtype = "") {
  const ln = String(name || "").toLowerCase();
  const ls = String(subtype || "").toLowerCase();
  const lc = String(category || "").toLowerCase();

  if (/(sword|rapier|scimitar|blade|katana|sabre|saber|claymore)/.test(ln)) return "sword";
  if (ln.includes("shield") || ls.includes("shield")) return "shield";
  if (ln.includes("scroll")) return "scroll";
  if (/(potion|elixir|antitoxin)/.test(ln)) return "potion";
  if (/(wand|staff|rod)/.test(ln) || ["wand", "staff", "rod"].includes(lc)) return "wand_staff";
  if (/(arrow|bolt|bullet|needle)/.test(ln) || ls.includes("ammunition")) return "ammunition";
  if (/(bow|crossbow|sling|dart|blowgun)/.test(ln) || ls.includes("ranged")) return "ranged_weapon";
  if (lc.includes("weapon") || ls.includes("melee")) return "melee_weapon";
  if (lc.includes("armor") || ls.includes("armor") || /(mail|plate|leather|breastplate)/.test(ln)) return "armor";
  if (ls.includes("tool") || ln.includes("kit") || ln.includes("tools")) return "tool";
  if (ls.includes("container") || ls.includes("pack") || ln.includes("backpack") || ln.includes("bag of holding")) return "container";
  if (["magic item", "wondrous", "ring"].includes(lc)) return "wondrous";
  if (lc === "consumable") return "consumable";
  if (lc === "treasure") return "treasure";
  if (lc === "quest") return "quest";
  return "gear";
}

/** Parse a 5e SRD equipment or magic item entry into a fully structured typed item payload. */
export function compendiumItemToTyped(entry) {
  const isMagic = Boolean(entry.isMagic || ("rarity" in entry && !("stats" in entry)));
  const name = entry.name || "Item";
  const desc = entry.description || entry.stats || "";
  const itemType = inferItemType(entry.category || "", name, entry.subtype || "");
  const rarityDefaultGp = { Common: 50, Uncommon: 350, Rare: 1500, "Very Rare": 6000, Legendary: 25000 };
  const value_gp = entry.cost
    ? parseCostToGp(entry.cost)
    : isMagic
      ? rarityDefaultGp[entry.rarity || "Uncommon"] || 350
      : 5;

  const props = {};
  if (entry.attunement) props.requires_attunement = true;

  if (itemType === "sword" || itemType === "melee_weapon" || itemType === "ranged_weapon") {
    props.subtype = name;
    const dmgM = desc.match(/(\d+d\d+)\s+(slashing|piercing|bludgeoning|fire|cold|radiant|necrotic|lightning|force|psychic|acid|poison|thunder)/i);
    props.damage_dice = dmgM ? dmgM[1] : itemType === "sword" ? "1d8" : "1d6";
    props.damage_type = dmgM ? dmgM[2].toLowerCase() : "slashing";
    const plusM = (name + " " + desc).match(/\+(\d)\b/);
    props.magic_bonus = plusM ? Number(plusM[1]) : 0;
    const versM = desc.match(/Versatile\s*\(([^)]+)\)/i);
    if (versM) props.versatile_dice = versM[1];
    const rngM = desc.match(/Range\s+(\d+)\/(\d+)/i);
    if (rngM) {
      props.range_normal = Number(rngM[1]);
      props.range_long = Number(rngM[2]);
    }
    const thrM = desc.match(/Thrown\s*\(([^)]+)\)/i);
    if (thrM) props.thrown_range = thrM[1];
    const foundProps = [];
    for (const pr of [...MELEE_PROPERTIES, ...RANGED_PROPERTIES]) {
      if (desc.toLowerCase().includes(pr.toLowerCase()) && !foundProps.includes(pr)) foundProps.push(pr);
    }
    if (isMagic && !foundProps.includes("Magical")) foundProps.push("Magical");
    props.properties = foundProps;
  } else if (itemType === "armor") {
    props.armor_tier = entry.subtype || "Light Armor";
    const acM = desc.match(/AC\s+(\d+)/i);
    props.base_ac = acM ? Number(acM[1]) : 12;
    props.dex_cap = desc.toLowerCase().includes("max 2") ? "max2" : desc.toLowerCase().includes("+ dex") ? "full" : "none";
    const strM = desc.match(/STR\s+(\d+)/i);
    props.min_str = strM ? Number(strM[1]) : 0;
    props.stealth_disadvantage = desc.toLowerCase().includes("stealth disadvantage");
    props.magic_bonus = 0;
  } else if (itemType === "shield") {
    props.ac_bonus = 2;
    props.magic_bonus = 0;
  } else if (itemType === "potion") {
    const diceM = desc.match(/(\d+d\d+\s*\+\s*\d+|\d+d\d+)/i);
    props.effect_kind = desc.toLowerCase().includes("hp") || name.toLowerCase().includes("healing") ? "Healing" : "Buff / Resistance";
    props.effect_dice = diceM ? diceM[1].replace(/\s+/g, "") : "";
    props.action_type = "Action";
    props.duration = desc.toLowerCase().includes("1 hour") ? "1 hour" : "Instant";
    props.uses = 1;
    props.max_uses = 1;
  } else if (itemType === "wand_staff") {
    props.focus_kind = name.toLowerCase().includes("staff") ? "Staff" : name.toLowerCase().includes("rod") ? "Rod" : "Wand";
    const chM = desc.match(/(\d+)\s+charges/i);
    props.max_charges = chM ? Number(chM[1]) : 7;
    props.charges = props.max_charges;
    const rcM = desc.match(/regains\s+([^.)]+)/i);
    props.recharge = rcM ? rcM[1].trim() : "1d6+1 at dawn";
    props.spell_bonus = 0;
  } else if (itemType === "wondrous") {
    if (name.toLowerCase().includes("ring")) props.slot = "Ring";
    else if (name.toLowerCase().includes("cloak")) props.slot = "Cloak / Back";
    else if (name.toLowerCase().includes("boot")) props.slot = "Feet / Boots";
    else if (name.toLowerCase().includes("gauntlet") || name.toLowerCase().includes("glove")) props.slot = "Hands / Gloves";
    else if (name.toLowerCase().includes("bracer")) props.slot = "Wrists / Bracers";
    else if (name.toLowerCase().includes("hat") || name.toLowerCase().includes("goggle") || name.toLowerCase().includes("helm")) props.slot = "Head / Helm";
    else props.slot = "Wondrous / Pocket";
    const acB = desc.match(/\+(\d)\s+bonus\s+to\s+AC/i);
    if (acB) props.ac_bonus = Number(acB[1]);
    if (desc.toLowerCase().includes("all saving throws")) props.save_bonus = 1;
  } else if (itemType === "consumable") {
    const diceM = desc.match(/(\d+d\d+)/i);
    props.effect_kind = name.toLowerCase().includes("ration") ? "Food / Rations" : "Damage / Throwable";
    props.effect_dice = diceM ? diceM[1] : "";
    props.uses = 1;
    props.max_uses = 1;
  } else if (itemType === "ammunition") {
    props.ammo_kind = name.toLowerCase().includes("bolt") ? "Crossbow Bolts" : "Arrows";
    props.bundle_count = 20;
    props.magic_bonus = 0;
  } else if (itemType === "tool") {
    props.tool_kind = name;
    props.linked_ability = name.toLowerCase().includes("thieves") ? "dex" : "wis";
    const uM = desc.match(/(\d+)\s+uses/i);
    props.max_uses = uM ? Number(uM[1]) : 0;
    props.uses = props.max_uses;
  } else if (itemType === "container") {
    const lbM = desc.match(/(\d+)\s*lbs?/i);
    props.capacity_lb = lbM ? Number(lbM[1]) : 30;
    props.extradimensional = name.toLowerCase().includes("holding");
  } else if (itemType === "gear") {
    props.gear_subtype = entry.subtype || "Utility";
    const ltM = desc.match(/(\d+)\s*ft\s+bright/i);
    if (ltM) {
      props.bright_light_ft = Number(ltM[1]);
      props.dim_light_ft = Number(ltM[1]);
    }
  }

  return {
    name,
    item_type: itemType,
    category: ITEM_TYPE_MAP[itemType]?.category || "Gear",
    rarity: entry.rarity || "Common",
    weight: Number(entry.weight || 0),
    value_gp,
    description: desc,
    props,
  };
}

/** Render the dynamic form fields specific to the chosen item_type! */
export function renderTypeFieldsHtml(itemType, props = {}, compendium = {}) {
  const p = props || {};
  const dmgOpts = (cur) =>
    DAMAGE_TYPES.map((d) => `<option value="${d}" ${(cur || "slashing") === d ? "selected" : ""}>${d[0].toUpperCase() + d.slice(1)}</option>`).join("");

  const propChecks = (list, selected = []) => {
    const selSet = new Set((selected || []).map((x) => String(x).toLowerCase()));
    return `<div class="condition-chips" style="margin-top:4px;">
      ${list
        .map(
          (pr) => `
        <label class="cond-chip ${selSet.has(pr.toLowerCase()) ? "active" : ""}" style="cursor:pointer; display:inline-flex; align-items:center; gap:4px;">
          <input type="checkbox" class="it-prop-cb hidden" value="${esc(pr)}" ${selSet.has(pr.toLowerCase()) ? "checked" : ""} />
          <span>${esc(pr)}</span>
        </label>`
        )
        .join("")}
    </div>`;
  };

  if (itemType === "sword") {
    const swordSubs = ["Longsword", "Shortsword", "Greatsword", "Rapier", "Scimitar", "Katana", "Broadsword", "Cutlass", "Claymore", "Custom Blade"];
    return `
      <div class="typed-fields-box">
        <div class="typed-fields-title">Sword / Blade Specifications</div>
        <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:7px;">
          <div>
            <label class="field-label">Blade Type *</label>
            <select id="tp-subtype" class="select select-sm" style="width:100%" required>
              ${swordSubs.map((s) => `<option value="${s}" ${(p.subtype || "Longsword") === s ? "selected" : ""}>${s}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label">Damage Dice *</label>
            <input id="tp-damage-dice" class="input input-sm mono" style="width:100%" value="${esc(p.damage_dice || "1d8")}" placeholder="e.g. 1d8, 2d6" required />
          </div>
          <div>
            <label class="field-label">Damage Type *</label>
            <select id="tp-damage-type" class="select select-sm" style="width:100%">${dmgOpts(p.damage_type || "slashing")}</select>
          </div>
        </div>
        <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:7px; margin-top:7px;">
          <div>
            <label class="field-label">Magic Bonus</label>
            <select id="tp-magic-bonus" class="select select-sm mono" style="width:100%">
              ${[0, 1, 2, 3].map((b) => `<option value="${b}" ${Number(p.magic_bonus || 0) === b ? "selected" : ""}>${b === 0 ? "+0 (Non-magical)" : `+${b} Atk & Dmg`}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label">Versatile (2H) Dice</label>
            <input id="tp-versatile" class="input input-sm mono" style="width:100%" value="${esc(p.versatile_dice || "")}" placeholder="e.g. 1d10" />
          </div>
          <div>
            <label class="field-label">Extra Elemental Dmg</label>
            <input id="tp-extra-dmg" class="input input-sm" style="width:100%" value="${esc(p.extra_damage || "")}" placeholder="e.g. 2d6 fire" />
          </div>
        </div>
        <div style="margin-top:7px;">
          <label class="field-label">Weapon Properties (click to toggle)</label>
          ${propChecks(MELEE_PROPERTIES, p.properties || [])}
        </div>
        <div style="margin-top:7px; display:flex; gap:10px; align-items:center; flex-wrap:wrap;">
          <div style="flex:1; min-width:130px;">
            <label class="field-label">Thrown Range (if Thrown)</label>
            <input id="tp-thrown-range" class="input input-sm" style="width:100%" value="${esc(p.thrown_range || "")}" placeholder="e.g. 20/60 ft" />
          </div>
          <label class="switch" style="margin-top:14px;"><input id="tp-attune" type="checkbox" ${p.requires_attunement ? "checked" : ""} /><span>Requires Attunement</span></label>
        </div>
      </div>`;
  }

  if (itemType === "melee_weapon") {
    const subs = ["Battleaxe", "Greataxe", "Handaxe", "Dagger", "Warhammer", "Maul", "Mace", "Morningstar", "Flail", "Spear", "Javelin", "Quarterstaff", "Halberd / Glaive", "Pike", "Trident", "Whip", "Club", "Sickle", "Custom Melee"];
    return `
      <div class="typed-fields-box">
        <div class="typed-fields-title">Melee Weapon Specifications</div>
        <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:7px;">
          <div>
            <label class="field-label">Weapon Subtype *</label>
            <select id="tp-subtype" class="select select-sm" style="width:100%" required>
              ${subs.map((s) => `<option value="${s}" ${(p.subtype || "Battleaxe") === s ? "selected" : ""}>${s}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label">Damage Dice *</label>
            <input id="tp-damage-dice" class="input input-sm mono" style="width:100%" value="${esc(p.damage_dice || "1d8")}" placeholder="e.g. 1d8, 1d12" required />
          </div>
          <div>
            <label class="field-label">Damage Type *</label>
            <select id="tp-damage-type" class="select select-sm" style="width:100%">${dmgOpts(p.damage_type || "bludgeoning")}</select>
          </div>
        </div>
        <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:7px; margin-top:7px;">
          <div>
            <label class="field-label">Magic Bonus</label>
            <select id="tp-magic-bonus" class="select select-sm mono" style="width:100%">
              ${[0, 1, 2, 3].map((b) => `<option value="${b}" ${Number(p.magic_bonus || 0) === b ? "selected" : ""}>${b === 0 ? "+0" : `+${b} Atk & Dmg`}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label">Versatile Dice</label>
            <input id="tp-versatile" class="input input-sm mono" style="width:100%" value="${esc(p.versatile_dice || "")}" placeholder="e.g. 1d10" />
          </div>
          <div>
            <label class="field-label">Extra Damage</label>
            <input id="tp-extra-dmg" class="input input-sm" style="width:100%" value="${esc(p.extra_damage || "")}" placeholder="e.g. 1d6 cold" />
          </div>
        </div>
        <div style="margin-top:7px;">
          <label class="field-label">Weapon Properties</label>
          ${propChecks(MELEE_PROPERTIES, p.properties || [])}
        </div>
        <div style="margin-top:7px; display:flex; gap:10px; align-items:center; flex-wrap:wrap;">
          <div style="flex:1; min-width:130px;">
            <label class="field-label">Thrown Range (Optional)</label>
            <input id="tp-thrown-range" class="input input-sm" style="width:100%" value="${esc(p.thrown_range || "")}" placeholder="e.g. 20/60 ft" />
          </div>
          <label class="switch" style="margin-top:14px;"><input id="tp-attune" type="checkbox" ${p.requires_attunement ? "checked" : ""} /><span>Requires Attunement</span></label>
        </div>
      </div>`;
  }

  if (itemType === "ranged_weapon") {
    const subs = ["Longbow", "Shortbow", "Light Crossbow", "Heavy Crossbow", "Hand Crossbow", "Sling", "Dart", "Blowgun", "Custom Ranged"];
    const ammos = ["Arrows", "Crossbow Bolts", "Sling Bullets", "Blowgun Needles", "Thrown / Self"];
    return `
      <div class="typed-fields-box">
        <div class="typed-fields-title">Ranged Weapon Specifications</div>
        <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:7px;">
          <div>
            <label class="field-label">Weapon Subtype *</label>
            <select id="tp-subtype" class="select select-sm" style="width:100%" required>
              ${subs.map((s) => `<option value="${s}" ${(p.subtype || "Longbow") === s ? "selected" : ""}>${s}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label">Damage Dice *</label>
            <input id="tp-damage-dice" class="input input-sm mono" style="width:100%" value="${esc(p.damage_dice || "1d8")}" placeholder="e.g. 1d8" required />
          </div>
          <div>
            <label class="field-label">Damage Type *</label>
            <select id="tp-damage-type" class="select select-sm" style="width:100%">${dmgOpts(p.damage_type || "piercing")}</select>
          </div>
        </div>
        <div style="display:grid; grid-template-columns:1fr 1fr 1fr 1fr; gap:7px; margin-top:7px;">
          <div>
            <label class="field-label">Normal Range (ft) *</label>
            <input id="tp-range-normal" class="input input-sm mono" type="number" min="5" value="${p.range_normal ?? 80}" style="width:100%" required />
          </div>
          <div>
            <label class="field-label">Long Range (ft) *</label>
            <input id="tp-range-long" class="input input-sm mono" type="number" min="10" value="${p.range_long ?? 320}" style="width:100%" required />
          </div>
          <div>
            <label class="field-label">Ammo Type</label>
            <select id="tp-ammo-type" class="select select-sm" style="width:100%">
              ${ammos.map((a) => `<option value="${a}" ${(p.ammo_type || "Arrows") === a ? "selected" : ""}>${a}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label">Magic Bonus</label>
            <select id="tp-magic-bonus" class="select select-sm mono" style="width:100%">
              ${[0, 1, 2, 3].map((b) => `<option value="${b}" ${Number(p.magic_bonus || 0) === b ? "selected" : ""}>+${b}</option>`).join("")}
            </select>
          </div>
        </div>
        <div style="margin-top:7px;">
          <label class="field-label">Extra Damage (Optional)</label>
          <input id="tp-extra-dmg" class="input input-sm" style="width:100%" value="${esc(p.extra_damage || "")}" placeholder="e.g. 1d6 lightning" />
        </div>
        <div style="margin-top:7px;">
          <label class="field-label">Properties</label>
          ${propChecks(RANGED_PROPERTIES, p.properties || ["Ammunition"])}
        </div>
        <label class="switch" style="margin-top:7px;"><input id="tp-attune" type="checkbox" ${p.requires_attunement ? "checked" : ""} /><span>Requires Attunement</span></label>
      </div>`;
  }

  if (itemType === "armor") {
    return `
      <div class="typed-fields-box">
        <div class="typed-fields-title">Armor Specifications (Auto-Integrates with Sheet AC)</div>
        <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:7px;">
          <div>
            <label class="field-label">Armor Tier *</label>
            <select id="tp-armor-tier" class="select select-sm" style="width:100%">
              ${["Light Armor", "Medium Armor", "Heavy Armor"].map((t) => `<option value="${t}" ${(p.armor_tier || "Light Armor") === t ? "selected" : ""}>${t}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label">Base AC *</label>
            <input id="tp-base-ac" class="input input-sm mono" type="number" min="10" max="25" value="${p.base_ac ?? 12}" style="width:100%" required />
          </div>
          <div>
            <label class="field-label">DEX Mod Cap *</label>
            <select id="tp-dex-cap" class="select select-sm" style="width:100%">
              <option value="full" ${(p.dex_cap || "full") === "full" ? "selected" : ""}>Full DEX Mod</option>
              <option value="max2" ${p.dex_cap === "max2" ? "selected" : ""}>Max +2 DEX</option>
              <option value="none" ${p.dex_cap === "none" ? "selected" : ""}>No DEX (Heavy)</option>
            </select>
          </div>
        </div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:7px; margin-top:7px;">
          <div>
            <label class="field-label">Magic AC Bonus</label>
            <select id="tp-magic-bonus" class="select select-sm mono" style="width:100%">
              ${[0, 1, 2, 3].map((b) => `<option value="${b}" ${Number(p.magic_bonus || 0) === b ? "selected" : ""}>+${b} AC</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label">Min STR Required (0 = none)</label>
            <input id="tp-min-str" class="input input-sm mono" type="number" min="0" max="20" value="${p.min_str ?? 0}" style="width:100%" />
          </div>
        </div>
        <div style="display:flex; gap:14px; flex-wrap:wrap; margin-top:8px;">
          <label class="switch"><input id="tp-stealth-dis" type="checkbox" ${p.stealth_disadvantage ? "checked" : ""} /><span>Stealth Disadvantage</span></label>
          <label class="switch"><input id="tp-attune" type="checkbox" ${p.requires_attunement ? "checked" : ""} /><span>Requires Attunement</span></label>
        </div>
      </div>`;
  }

  if (itemType === "shield") {
    return `
      <div class="typed-fields-box">
        <div class="typed-fields-title">Shield Specifications (Auto-Integrates with Sheet AC)</div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:7px;">
          <div>
            <label class="field-label">Base AC Bonus *</label>
            <input id="tp-ac-bonus" class="input input-sm mono" type="number" min="1" max="5" value="${p.ac_bonus ?? 2}" style="width:100%" required />
          </div>
          <div>
            <label class="field-label">Magic Bonus</label>
            <select id="tp-magic-bonus" class="select select-sm mono" style="width:100%">
              ${[0, 1, 2, 3].map((b) => `<option value="${b}" ${Number(p.magic_bonus || 0) === b ? "selected" : ""}>+${b} AC</option>`).join("")}
            </select>
          </div>
        </div>
        <div style="margin-top:7px;">
          <label class="field-label">Special Shield Effect / Resistance</label>
          <input id="tp-special" class="input input-sm" style="width:100%" value="${esc(p.special_effect || "")}" placeholder="e.g. Advantage on initiative, missile snaring..." />
        </div>
        <label class="switch" style="margin-top:7px;"><input id="tp-attune" type="checkbox" ${p.requires_attunement ? "checked" : ""} /><span>Requires Attunement</span></label>
      </div>`;
  }

  if (itemType === "potion") {
    return `
      <div class="typed-fields-box">
        <div class="typed-fields-title">Potion / Elixir Specifications (1-Click Drink &amp; Auto-Heal)</div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:7px;">
          <div>
            <label class="field-label">Effect Type *</label>
            <select id="tp-effect-kind" class="select select-sm" style="width:100%">
              ${["Healing", "Buff / Resistance", "Utility", "Poison / Toxin"].map((k) => `<option value="${k}" ${(p.effect_kind || "Healing") === k ? "selected" : ""}>${k}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label">Healing / Effect Dice</label>
            <input id="tp-effect-dice" class="input input-sm mono" style="width:100%" value="${esc(p.effect_dice || "2d4+2")}" placeholder="e.g. 2d4+2, 4d4+4" />
          </div>
        </div>
        <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:7px; margin-top:7px;">
          <div>
            <label class="field-label">Action Economy</label>
            <select id="tp-action-type" class="select select-sm" style="width:100%">
              ${["Action", "Bonus Action", "Reaction"].map((a) => `<option value="${a}" ${(p.action_type || "Action") === a ? "selected" : ""}>${a}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label">Duration</label>
            <input id="tp-duration" class="input input-sm" style="width:100%" value="${esc(p.duration || "Instant")}" placeholder="Instant / 1 hour" />
          </div>
          <div>
            <label class="field-label">Doses / Uses *</label>
            <input id="tp-max-uses" class="input input-sm mono" type="number" min="1" value="${p.max_uses ?? 1}" style="width:100%" required />
          </div>
        </div>
      </div>`;
  }

  if (itemType === "scroll") {
    const spells = (compendium.spells || []).map((s) => s.name);
    return `
      <div class="typed-fields-box">
        <div class="typed-fields-title">Spell Scroll Specifications</div>
        <div style="display:grid; grid-template-columns:2fr 1fr; gap:7px;">
          <div>
            <label class="field-label">Spell Name *</label>
            <input id="tp-spell-name" list="tp-srd-spells-list" class="input input-sm" style="width:100%" value="${esc(p.spell_name || "")}" placeholder="e.g. Fireball, Revivify" required />
            <datalist id="tp-srd-spells-list">${spells.map((s) => `<option value="${esc(s)}"></option>`).join("")}</datalist>
          </div>
          <div>
            <label class="field-label">Spell Level *</label>
            <select id="tp-spell-level" class="select select-sm" style="width:100%">
              ${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((l) => `<option value="${l}" ${Number(p.spell_level ?? 1) === l ? "selected" : ""}>${l === 0 ? "Cantrip" : `Level ${l}`}</option>`).join("")}
            </select>
          </div>
        </div>
        <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:7px; margin-top:7px;">
          <div>
            <label class="field-label">Save DC</label>
            <input id="tp-save-dc" class="input input-sm mono" type="number" min="10" max="25" value="${p.save_dc ?? 13}" style="width:100%" />
          </div>
          <div>
            <label class="field-label">Spell Attack Bonus</label>
            <input id="tp-atk-bonus" class="input input-sm mono" style="width:100%" value="${esc(p.attack_bonus || "+5")}" placeholder="+5" />
          </div>
          <div>
            <label class="field-label">Effect / Damage Dice</label>
            <input id="tp-effect-dice" class="input input-sm mono" style="width:100%" value="${esc(p.effect_dice || "")}" placeholder="e.g. 8d6" />
          </div>
        </div>
      </div>`;
  }

  if (itemType === "consumable") {
    return `
      <div class="typed-fields-box">
        <div class="typed-fields-title">Consumable / Throwable Specifications</div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:7px;">
          <div>
            <label class="field-label">Effect Kind *</label>
            <select id="tp-effect-kind" class="select select-sm" style="width:100%">
              ${["Damage / Throwable", "Utility", "Food / Rations", "Poison / Coating", "Healing"].map((k) => `<option value="${k}" ${(p.effect_kind || "Damage / Throwable") === k ? "selected" : ""}>${k}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label">Effect / Damage Dice</label>
            <input id="tp-effect-dice" class="input input-sm mono" style="width:100%" value="${esc(p.effect_dice || "")}" placeholder="e.g. 2d6" />
          </div>
        </div>
        <div style="display:grid; grid-template-columns:1fr 1fr 1fr 1fr; gap:7px; margin-top:7px;">
          <div><label class="field-label">Save DC</label><input id="tp-save-dc" class="input input-sm mono" type="number" min="0" max="30" value="${p.save_dc ?? ""}" placeholder="e.g. 12" style="width:100%" /></div>
          <div>
            <label class="field-label">Save Stat</label>
            <select id="tp-save-ab" class="select select-sm" style="width:100%">
              <option value="">None</option>
              ${["STR", "DEX", "CON", "INT", "WIS", "CHA"].map((a) => `<option value="${a}" ${p.save_ability === a ? "selected" : ""}>${a}</option>`).join("")}
            </select>
          </div>
          <div><label class="field-label">Range (ft)</label><input id="tp-range-ft" class="input input-sm mono" type="number" min="0" value="${p.range_ft ?? 20}" style="width:100%" /></div>
          <div><label class="field-label">Uses / Unit *</label><input id="tp-max-uses" class="input input-sm mono" type="number" min="1" value="${p.max_uses ?? 1}" style="width:100%" required /></div>
        </div>
      </div>`;
  }

  if (itemType === "wand_staff") {
    return `
      <div class="typed-fields-box">
        <div class="typed-fields-title">Wand / Staff / Rod Specifications (Live Charge Tracker)</div>
        <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:7px;">
          <div>
            <label class="field-label">Focus Kind *</label>
            <select id="tp-focus-kind" class="select select-sm" style="width:100%">
              ${["Wand", "Staff", "Rod", "Orb / Crystal", "Tome"].map((k) => `<option value="${k}" ${(p.focus_kind || "Wand") === k ? "selected" : ""}>${k}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label">Max Charges *</label>
            <input id="tp-max-charges" class="input input-sm mono" type="number" min="1" max="50" value="${p.max_charges ?? 7}" style="width:100%" required />
          </div>
          <div>
            <label class="field-label">Spell Atk / DC Bonus</label>
            <select id="tp-spell-bonus" class="select select-sm mono" style="width:100%">
              ${[0, 1, 2, 3].map((b) => `<option value="${b}" ${Number(p.spell_bonus || 0) === b ? "selected" : ""}>+${b}</option>`).join("")}
            </select>
          </div>
        </div>
        <div style="display:grid; grid-template-columns:1fr 1.5fr; gap:7px; margin-top:7px;">
          <div><label class="field-label">Recharge Rule</label><input id="tp-recharge" class="input input-sm" style="width:100%" value="${esc(p.recharge || "1d6+1 at dawn")}" placeholder="e.g. 1d6+1 at dawn" /></div>
          <div><label class="field-label">Castable Spells</label><input id="tp-spells" class="input input-sm" style="width:100%" value="${esc(p.castable_spells || "")}" placeholder="e.g. Magic Missile (1), Fireball (3)" /></div>
        </div>
        <label class="switch" style="margin-top:7px;"><input id="tp-attune" type="checkbox" ${p.requires_attunement ? "checked" : ""} /><span>Requires Attunement</span></label>
      </div>`;
  }

  if (itemType === "wondrous") {
    const slots = ["Ring", "Neck / Amulet", "Cloak / Back", "Feet / Boots", "Hands / Gloves", "Wrists / Bracers", "Head / Helm", "Waist / Belt", "Wondrous / Pocket"];
    return `
      <div class="typed-fields-box">
        <div class="typed-fields-title">Wondrous / Wearable Magic Item Specifications</div>
        <div style="display:grid; grid-template-columns:1.3fr 1fr 1fr; gap:7px;">
          <div>
            <label class="field-label">Equip Slot *</label>
            <select id="tp-slot" class="select select-sm" style="width:100%">
              ${slots.map((s) => `<option value="${s}" ${(p.slot || "Ring") === s ? "selected" : ""}>${s}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label">AC Bonus</label>
            <input id="tp-ac-bonus" class="input input-sm mono" type="number" min="0" max="5" value="${p.ac_bonus ?? 0}" style="width:100%" />
          </div>
          <div>
            <label class="field-label">All Saves Bonus</label>
            <input id="tp-save-bonus" class="input input-sm mono" type="number" min="0" max="5" value="${p.save_bonus ?? 0}" style="width:100%" />
          </div>
        </div>
        <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:7px; margin-top:7px;">
          <div><label class="field-label">Damage Resistance</label><input id="tp-resistance" class="input input-sm" style="width:100%" value="${esc(p.resistance || "")}" placeholder="e.g. Fire, Poison" /></div>
          <div><label class="field-label">Stat Override / Bonus</label><input id="tp-ab-note" class="input input-sm" style="width:100%" value="${esc(p.ability_mod_note || "")}" placeholder="e.g. STR becomes 19" /></div>
          <div><label class="field-label">Max Charges (0 = passive)</label><input id="tp-max-charges" class="input input-sm mono" type="number" min="0" max="50" value="${p.max_charges ?? 0}" style="width:100%" /></div>
        </div>
        <label class="switch" style="margin-top:7px;"><input id="tp-attune" type="checkbox" ${p.requires_attunement ? "checked" : ""} /><span>Requires Attunement</span></label>
      </div>`;
  }

  if (itemType === "ammunition") {
    return `
      <div class="typed-fields-box">
        <div class="typed-fields-title">Ammunition Specifications</div>
        <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:7px;">
          <div>
            <label class="field-label">Ammo Kind *</label>
            <select id="tp-ammo-kind" class="select select-sm" style="width:100%">
              ${["Arrows", "Crossbow Bolts", "Sling Bullets", "Blowgun Needles", "Firearm Bullets"].map((a) => `<option value="${a}" ${(p.ammo_kind || "Arrows") === a ? "selected" : ""}>${a}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label">Magic Bonus</label>
            <select id="tp-magic-bonus" class="select select-sm mono" style="width:100%">
              ${[0, 1, 2, 3].map((b) => `<option value="${b}" ${Number(p.magic_bonus || 0) === b ? "selected" : ""}>+${b}</option>`).join("")}
            </select>
          </div>
          <div><label class="field-label">Bundle Count</label><input id="tp-bundle" class="input input-sm mono" type="number" min="1" value="${p.bundle_count ?? 20}" style="width:100%" /></div>
        </div>
        <div style="margin-top:7px;"><label class="field-label">Extra Damage / Special Effect</label><input id="tp-extra-dmg" class="input input-sm" style="width:100%" value="${esc(p.extra_damage || "")}" placeholder="e.g. +1d6 lightning, Silvered" /></div>
      </div>`;
  }

  if (itemType === "tool") {
    return `
      <div class="typed-fields-box">
        <div class="typed-fields-title">Tool / Kit Specifications</div>
        <div style="display:grid; grid-template-columns:1.5fr 1fr 1fr; gap:7px;">
          <div><label class="field-label">Tool / Kit Category *</label><input id="tp-tool-kind" class="input input-sm" style="width:100%" value="${esc(p.tool_kind || "Thieves' Tools")}" placeholder="e.g. Thieves' Tools, Healer's Kit" required /></div>
          <div>
            <label class="field-label">Linked Ability</label>
            <select id="tp-linked-ab" class="select select-sm" style="width:100%">
              ${["dex", "int", "wis", "str", "cha"].map((a) => `<option value="${a}" ${(p.linked_ability || "dex") === a ? "selected" : ""}>${a.toUpperCase()}</option>`).join("")}
            </select>
          </div>
          <div><label class="field-label">Uses (0 = unlimited)</label><input id="tp-max-uses" class="input input-sm mono" type="number" min="0" value="${p.max_uses ?? 0}" style="width:100%" /></div>
        </div>
      </div>`;
  }

  if (itemType === "container") {
    return `
      <div class="typed-fields-box">
        <div class="typed-fields-title">Container / Bag Specifications</div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:7px;">
          <div><label class="field-label">Weight Capacity (lb) *</label><input id="tp-cap-lb" class="input input-sm mono" type="number" min="1" value="${p.capacity_lb ?? 30}" style="width:100%" required /></div>
          <div><label class="field-label">Volume / Notes</label><input id="tp-cap-vol" class="input input-sm" style="width:100%" value="${esc(p.capacity_vol || "1 cu ft")}" placeholder="e.g. 64 cu ft" /></div>
        </div>
        <label class="switch" style="margin-top:7px;"><input id="tp-extra-dim" type="checkbox" ${p.extradimensional ? "checked" : ""} /><span>Extradimensional (contents weight ignored, like Bag of Holding)</span></label>
      </div>`;
  }

  if (itemType === "gear") {
    return `
      <div class="typed-fields-box">
        <div class="typed-fields-title">Adventuring Gear / Light Specifications</div>
        <div style="display:grid; grid-template-columns:1.2fr 1fr 1fr 1fr; gap:7px;">
          <div>
            <label class="field-label">Gear Subtype *</label>
            <select id="tp-gear-sub" class="select select-sm" style="width:100%">
              ${["Utility", "Light Source", "Camp / Travel", "Spell Focus", "Clothing", "Pack"].map((g) => `<option value="${g}" ${(p.gear_subtype || "Utility") === g ? "selected" : ""}>${g}</option>`).join("")}
            </select>
          </div>
          <div><label class="field-label">Bright Light (ft)</label><input id="tp-bright-lt" class="input input-sm mono" type="number" min="0" value="${p.bright_light_ft ?? 0}" style="width:100%" /></div>
          <div><label class="field-label">Dim Light (ft)</label><input id="tp-dim-lt" class="input input-sm mono" type="number" min="0" value="${p.dim_light_ft ?? 0}" style="width:100%" /></div>
          <div><label class="field-label">Duration</label><input id="tp-duration" class="input input-sm" style="width:100%" value="${esc(p.duration || "")}" placeholder="e.g. 1 hr" /></div>
        </div>
      </div>`;
  }

  if (itemType === "treasure") {
    return `
      <div class="typed-fields-box">
        <div class="typed-fields-title">Treasure / Gem / Art Object Specifications</div>
        <div style="display:grid; grid-template-columns:1fr 1.5fr; gap:7px;">
          <div>
            <label class="field-label">Form / Material *</label>
            <select id="tp-material" class="select select-sm" style="width:100%">
              ${["Gemstone", "Art Object", "Coin Pouch", "Trade Good", "Relic / Jewelry"].map((m) => `<option value="${m}" ${(p.material || "Gemstone") === m ? "selected" : ""}>${m}</option>`).join("")}
            </select>
          </div>
          <div><label class="field-label">Origin / Appraisal Note</label><input id="tp-origin" class="input input-sm" style="width:100%" value="${esc(p.origin || "")}" placeholder="e.g. Elven signet ruby from Old Keep" /></div>
        </div>
      </div>`;
  }

  // quest
  return `
    <div class="typed-fields-box">
      <div class="typed-fields-title">Quest / Key Item Specifications</div>
      <div style="display:grid; grid-template-columns:1fr 1fr; gap:7px;">
        <div><label class="field-label">Related Quest / Storyline *</label><input id="tp-quest-link" class="input input-sm" style="width:100%" value="${esc(p.quest_link || "")}" placeholder="e.g. The Chasm Bridge Mystery" required /></div>
        <div><label class="field-label">Unlocks / Key Target</label><input id="tp-unlock-target" class="input input-sm" style="width:100%" value="${esc(p.unlock_target || "")}" placeholder="e.g. North Sanctum Vault Door" /></div>
      </div>
      <label class="switch" style="margin-top:7px;"><input id="tp-non-sellable" type="checkbox" ${p.non_sellable !== false ? "checked" : ""} /><span>Prevent selling to merchants</span></label>
    </div>`;
}

/** Bind interactive toggle chips inside the dynamically rendered type fields box. */
export function bindTypeFieldInteractions(container) {
  container.querySelectorAll(".it-prop-cb").forEach((cb) => {
    cb.addEventListener("change", () => {
      cb.closest("label")?.classList.toggle("active", cb.checked);
    });
  });
}

/** Extract structured props object from the mounted form based on itemType. */
export function readTypeFieldsFromForm(root, itemType) {
  const val = (sel) => root.querySelector(sel)?.value?.trim() || "";
  const num = (sel, def = 0) => {
    const raw = root.querySelector(sel)?.value;
    if (raw === undefined || raw === "") return def;
    const n = Number(raw);
    return Number.isNaN(n) ? def : n;
  };
  const chk = (sel) => Boolean(root.querySelector(sel)?.checked);
  const checkedProps = () => [...root.querySelectorAll(".it-prop-cb:checked")].map((c) => c.value);

  if (itemType === "sword" || itemType === "melee_weapon") {
    return {
      subtype: val("#tp-subtype"),
      damage_dice: val("#tp-damage-dice") || "1d8",
      damage_type: val("#tp-damage-type") || "slashing",
      magic_bonus: num("#tp-magic-bonus", 0),
      versatile_dice: val("#tp-versatile"),
      extra_damage: val("#tp-extra-dmg"),
      thrown_range: val("#tp-thrown-range"),
      properties: checkedProps(),
      requires_attunement: chk("#tp-attune"),
    };
  }
  if (itemType === "ranged_weapon") {
    return {
      subtype: val("#tp-subtype"),
      damage_dice: val("#tp-damage-dice") || "1d8",
      damage_type: val("#tp-damage-type") || "piercing",
      range_normal: num("#tp-range-normal", 80),
      range_long: num("#tp-range-long", 320),
      ammo_type: val("#tp-ammo-type"),
      magic_bonus: num("#tp-magic-bonus", 0),
      extra_damage: val("#tp-extra-dmg"),
      properties: checkedProps(),
      requires_attunement: chk("#tp-attune"),
    };
  }
  if (itemType === "armor") {
    return {
      armor_tier: val("#tp-armor-tier") || "Light Armor",
      base_ac: num("#tp-base-ac", 12),
      dex_cap: val("#tp-dex-cap") || "full",
      magic_bonus: num("#tp-magic-bonus", 0),
      min_str: num("#tp-min-str", 0),
      stealth_disadvantage: chk("#tp-stealth-dis"),
      requires_attunement: chk("#tp-attune"),
    };
  }
  if (itemType === "shield") {
    return {
      ac_bonus: num("#tp-ac-bonus", 2),
      magic_bonus: num("#tp-magic-bonus", 0),
      special_effect: val("#tp-special"),
      requires_attunement: chk("#tp-attune"),
    };
  }
  if (itemType === "potion") {
    const mu = Math.max(1, num("#tp-max-uses", 1));
    return {
      effect_kind: val("#tp-effect-kind") || "Healing",
      effect_dice: val("#tp-effect-dice"),
      action_type: val("#tp-action-type") || "Action",
      duration: val("#tp-duration") || "Instant",
      max_uses: mu,
      uses: mu,
    };
  }
  if (itemType === "scroll") {
    return {
      spell_name: val("#tp-spell-name"),
      spell_level: num("#tp-spell-level", 1),
      save_dc: num("#tp-save-dc", 13),
      attack_bonus: val("#tp-atk-bonus") || "+5",
      effect_dice: val("#tp-effect-dice"),
    };
  }
  if (itemType === "consumable") {
    const mu = Math.max(1, num("#tp-max-uses", 1));
    return {
      effect_kind: val("#tp-effect-kind") || "Damage / Throwable",
      effect_dice: val("#tp-effect-dice"),
      save_dc: val("#tp-save-dc") ? num("#tp-save-dc", 0) : null,
      save_ability: val("#tp-save-ab"),
      range_ft: num("#tp-range-ft", 20),
      max_uses: mu,
      uses: mu,
    };
  }
  if (itemType === "wand_staff") {
    const mc = Math.max(1, num("#tp-max-charges", 7));
    return {
      focus_kind: val("#tp-focus-kind") || "Wand",
      max_charges: mc,
      charges: mc,
      spell_bonus: num("#tp-spell-bonus", 0),
      recharge: val("#tp-recharge"),
      castable_spells: val("#tp-spells"),
      requires_attunement: chk("#tp-attune"),
    };
  }
  if (itemType === "wondrous") {
    const mc = Math.max(0, num("#tp-max-charges", 0));
    return {
      slot: val("#tp-slot") || "Ring",
      ac_bonus: num("#tp-ac-bonus", 0),
      save_bonus: num("#tp-save-bonus", 0),
      resistance: val("#tp-resistance"),
      ability_mod_note: val("#tp-ab-note"),
      max_charges: mc,
      charges: mc,
      requires_attunement: chk("#tp-attune"),
    };
  }
  if (itemType === "ammunition") {
    return {
      ammo_kind: val("#tp-ammo-kind") || "Arrows",
      magic_bonus: num("#tp-magic-bonus", 0),
      bundle_count: Math.max(1, num("#tp-bundle", 20)),
      extra_damage: val("#tp-extra-dmg"),
    };
  }
  if (itemType === "tool") {
    const mu = Math.max(0, num("#tp-max-uses", 0));
    return {
      tool_kind: val("#tp-tool-kind") || "Tool",
      linked_ability: val("#tp-linked-ab") || "dex",
      max_uses: mu,
      uses: mu,
    };
  }
  if (itemType === "container") {
    return {
      capacity_lb: Math.max(1, num("#tp-cap-lb", 30)),
      capacity_vol: val("#tp-cap-vol"),
      extradimensional: chk("#tp-extra-dim"),
    };
  }
  if (itemType === "gear") {
    return {
      gear_subtype: val("#tp-gear-sub") || "Utility",
      bright_light_ft: Math.max(0, num("#tp-bright-lt", 0)),
      dim_light_ft: Math.max(0, num("#tp-dim-lt", 0)),
      duration: val("#tp-duration"),
    };
  }
  if (itemType === "treasure") {
    return {
      material: val("#tp-material") || "Gemstone",
      origin: val("#tp-origin"),
    };
  }
  return {
    quest_link: val("#tp-quest-link"),
    unlock_target: val("#tp-unlock-target"),
    non_sellable: chk("#tp-non-sellable"),
  };
}

/** Render compact mechanical stat pills for any structured item card across Inventory, Shop, and Library. */
export function renderItemStatBadges(item) {
  const itype = item.item_type || inferItemType(item.category, item.name);
  const p = item.props || {};
  const badges = [];
  const meta = ITEM_TYPE_MAP[itype];
  if (meta) badges.push(`<span class="badge">${esc(meta.label.split(" (")[0])}</span>`);

  if (itype === "sword" || itype === "melee_weapon" || itype === "ranged_weapon") {
    if (Number(p.magic_bonus || 0) > 0) badges.push(`<span class="badge badge-accent mono">+${p.magic_bonus}</span>`);
    if (p.damage_dice) badges.push(`<span class="badge mono">${esc(p.damage_dice)} ${esc(p.damage_type || "")}</span>`);
    if (p.extra_damage) badges.push(`<span class="badge">+${esc(p.extra_damage)}</span>`);
    if (p.versatile_dice) badges.push(`<span class="badge mono">2H: ${esc(p.versatile_dice)}</span>`);
    if (itype === "ranged_weapon" && p.range_normal) badges.push(`<span class="badge mono">${p.range_normal}/${p.range_long || p.range_normal * 4} ft</span>`);
  } else if (itype === "armor") {
    const base = Number(p.base_ac || 11) + Number(p.magic_bonus || 0);
    const dexTxt = p.dex_cap === "full" ? "+DEX" : p.dex_cap === "max2" ? "+DEX(2)" : "";
    badges.push(`<span class="badge badge-accent mono">AC ${base}${dexTxt}</span>`);
    if (p.stealth_disadvantage) badges.push(`<span class="badge badge-warning">Stealth Disadv</span>`);
  } else if (itype === "shield") {
    const b = Number(p.ac_bonus || 2) + Number(p.magic_bonus || 0);
    badges.push(`<span class="badge badge-accent mono">+${b} AC</span>`);
  } else if (itype === "potion" || itype === "consumable") {
    if (p.effect_dice) badges.push(`<span class="badge badge-success mono">${esc(p.effect_dice)}</span>`);
    if (Number(p.max_uses || 0) > 1) badges.push(`<span class="badge mono">${p.uses ?? p.max_uses}/${p.max_uses} uses</span>`);
  } else if (itype === "scroll") {
    if (p.spell_name) badges.push(`<span class="badge badge-accent">${esc(p.spell_name)}</span>`);
    if (p.save_dc) badges.push(`<span class="badge mono">DC ${p.save_dc}</span>`);
  } else if (itype === "wand_staff") {
    if (Number(p.max_charges || 0) > 0) badges.push(`<span class="badge badge-accent mono">${p.charges ?? p.max_charges}/${p.max_charges} chg</span>`);
    if (Number(p.spell_bonus || 0) > 0) badges.push(`<span class="badge mono">+${p.spell_bonus} Spell</span>`);
  } else if (itype === "wondrous") {
    if (p.slot) badges.push(`<span class="badge">${esc(p.slot)}</span>`);
    if (Number(p.ac_bonus || 0) > 0) badges.push(`<span class="badge badge-accent mono">+${p.ac_bonus} AC</span>`);
    if (Number(p.save_bonus || 0) > 0) badges.push(`<span class="badge mono">+${p.save_bonus} Saves</span>`);
    if (p.resistance) badges.push(`<span class="badge">Resist ${esc(p.resistance)}</span>`);
    if (Number(p.max_charges || 0) > 0) badges.push(`<span class="badge mono">${p.charges ?? p.max_charges}/${p.max_charges} chg</span>`);
  } else if (itype === "container" && p.capacity_lb) {
    badges.push(`<span class="badge mono">${p.capacity_lb} lb cap</span>`);
  } else if (itype === "gear" && Number(p.bright_light_ft || 0) > 0) {
    badges.push(`<span class="badge mono">Light ${p.bright_light_ft}/${p.dim_light_ft || p.bright_light_ft} ft</span>`);
  }

  if (p.requires_attunement) badges.push(`<span class="badge">Attunement</span>`);
  if (item.rarity && item.rarity !== "Common") badges.push(`<span class="badge">${esc(item.rarity)}</span>`);
  if (Number(item.value_gp || 0) > 0) badges.push(`<span class="badge mono">${esc(formatGp(item.value_gp))}</span>`);
  return badges.join(" ");
}

/** Unified Typed Item Creation / Editing Modal used across Item Maker, Inventory, and Merchant Shop. */
export function openTypedItemModal(ctx, opts = {}) {
  const existing = opts.existing || null;
  const comp = ctx.getCompendium?.() || {};
  const compItems = [
    ...(comp.equipment || []).map((e) => ({ key: `eq:${e.name}`, ...e, isMagic: false })),
    ...(comp.magic_items || []).map((m) => ({ key: `mag:${m.name}`, ...m, isMagic: true })),
  ];

  let curType = existing?.item_type || inferItemType(existing?.category || "", existing?.name || "") || "sword";
  let curProps = existing?.props ? structuredClone(existing.props) : {};

  const typeOptionsHtml = ITEM_TYPES.map(
    (t) => `<option value="${t.key}" ${t.key === curType ? "selected" : ""}>${esc(t.label)}</option>`
  ).join("");

  const rarityOptionsHtml = RARITIES.map(
    (r) => `<option value="${r}" ${(existing?.rarity || "Common") === r ? "selected" : ""}>${r}</option>`
  ).join("");

  ctx.openModal(
    opts.title || (existing ? `Edit Item: ${existing.name}` : "Create Typed Item"),
    `<form id="typed-item-form" class="form-stack" style="max-height:76vh; overflow-y:auto; padding-right:2px;">
      ${
        !existing && compItems.length > 0
          ? `<div style="padding:8px 10px; border-radius:9px; background:var(--bg-input); border:1px solid var(--border); display:flex; flex-direction:column; gap:6px;">
              <label class="field-label" style="margin:0;">Quick Autofill from 5e Compendium (${compItems.length} Items)</label>
              <div style="display:flex; gap:6px;">
                <input id="ti-comp-search" class="input input-sm" style="flex:1;" placeholder="Filter (e.g. Longsword, Plate, Potion, Wand)..." />
                <select id="ti-comp-sel" class="select select-sm" style="flex:1.4;">
                  <option value="">Choose compendium item...</option>
                  ${compItems.map((it) => `<option value="${esc(it.key)}">${esc(it.name)} (${esc(it.rarity || it.subtype || it.category)})</option>`).join("")}
                </select>
              </div>
            </div>`
          : ""
      }

      <div style="display:grid; grid-template-columns:1.4fr 1.2fr; gap:8px;">
        <div>
          <label class="field-label">Item Name *</label>
          <input id="ti-name" class="input input-sm" style="width:100%" value="${esc(existing?.name || "")}" placeholder="e.g. Frostbrand Longsword" required autofocus />
        </div>
        <div>
          <label class="field-label">Item Type * (Loads Relevant Fields)</label>
          <select id="ti-type" class="select select-sm" style="width:100%" required>${typeOptionsHtml}</select>
        </div>
      </div>

      <div style="display:grid; grid-template-columns:${opts.showQty ? "0.7fr " : ""}1fr 1fr 1fr; gap:8px;">
        ${opts.showQty ? `<div><label class="field-label">Qty</label><input id="ti-qty" class="input input-sm mono" type="number" min="1" value="${existing?.qty ?? 1}" style="width:100%" /></div>` : ""}
        <div>
          <label class="field-label">${opts.showStockFields ? "Shop Price (gp) *" : "Value (gp)"}</label>
          <input id="ti-value" class="input input-sm mono" type="number" step="0.01" min="0" value="${existing?.price_gp ?? existing?.value_gp ?? 10}" style="width:100%" ${opts.showStockFields ? "required" : ""} />
        </div>
        <div>
          <label class="field-label">Weight (lb)</label>
          <input id="ti-weight" class="input input-sm mono" type="number" step="0.1" min="0" value="${existing?.weight ?? 1}" style="width:100%" />
        </div>
        <div>
          <label class="field-label">Rarity</label>
          <select id="ti-rarity" class="select select-sm" style="width:100%">${rarityOptionsHtml}</select>
        </div>
      </div>

      ${
        opts.showStockFields
          ? `<div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
              <div>
                <label class="field-label">Merchant Stock (-1 = Unlimited)</label>
                <input id="ti-stock-qty" class="input input-sm mono" type="number" min="-1" value="${existing?.stock_qty ?? 1}" style="width:100%" />
              </div>
              <div style="display:flex; align-items:flex-end; padding-bottom:4px;">
                ${opts.showSaveToLibrary ? `<label class="switch"><input id="ti-save-lib" type="checkbox" checked /><span>Also save to Custom Item Library</span></label>` : ""}
              </div>
            </div>`
          : ""
      }

      <!-- Dynamic Type-Specific Fields Container -->
      <div id="ti-dynamic-fields">
        ${renderTypeFieldsHtml(curType, curProps, comp)}
      </div>

      <div>
        <label class="field-label">Lore / Extra Description (auto-summarizes stats if blank)</label>
        <textarea id="ti-desc" class="textarea" rows="2" placeholder="Special abilities, flavor text, or usage notes...">${esc(existing?.description || "")}</textarea>
      </div>

      ${
        opts.showDmFlags
          ? `<div style="display:flex; gap:14px; flex-wrap:wrap;">
              <label class="switch"><input id="ti-unid" type="checkbox" ${existing?.unidentified ? "checked" : ""} /><span>Unidentified</span></label>
              <label class="switch"><input id="ti-hid" type="checkbox" ${existing?.hidden ? "checked" : ""} /><span>Hidden from Players</span></label>
            </div>`
          : ""
      }

      <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:4px;">
        <button type="button" class="btn btn-sm" id="modal-cancel">Cancel</button>
        <button type="submit" class="btn btn-primary btn-sm">${esc(opts.submitLabel || (existing ? "Save Changes" : "Create Item"))}</button>
      </div>
    </form>`,
    (root) => {
      const dynHost = root.querySelector("#ti-dynamic-fields");
      const typeSel = root.querySelector("#ti-type");
      bindTypeFieldInteractions(dynHost);

      const rerenderTypeFields = (nextType, nextProps = {}) => {
        curType = nextType;
        curProps = nextProps;
        dynHost.innerHTML = renderTypeFieldsHtml(curType, curProps, comp);
        bindTypeFieldInteractions(dynHost);
      };

      typeSel?.addEventListener("change", () => {
        rerenderTypeFields(typeSel.value, {});
      });

      // Compendium search + autofill
      const cSearch = root.querySelector("#ti-comp-search");
      const cSel = root.querySelector("#ti-comp-sel");
      cSearch?.addEventListener("input", () => {
        const q = cSearch.value.trim().toLowerCase();
        const list = q
          ? compItems.filter((it) => it.name.toLowerCase().includes(q) || (it.category || "").toLowerCase().includes(q) || (it.subtype || "").toLowerCase().includes(q))
          : compItems;
        cSel.innerHTML =
          `<option value="">Choose compendium item...</option>` +
          list.map((it) => `<option value="${esc(it.key)}">${esc(it.name)} (${esc(it.rarity || it.subtype || it.category)})</option>`).join("");
      });
      cSel?.addEventListener("change", () => {
        const raw = compItems.find((x) => x.key === cSel.value);
        if (!raw) return;
        const parsed = compendiumItemToTyped(raw);
        root.querySelector("#ti-name").value = parsed.name;
        root.querySelector("#ti-value").value = parsed.value_gp;
        root.querySelector("#ti-weight").value = parsed.weight;
        root.querySelector("#ti-rarity").value = parsed.rarity;
        root.querySelector("#ti-desc").value = parsed.description;
        typeSel.value = parsed.item_type;
        rerenderTypeFields(parsed.item_type, parsed.props);
      });

      root.querySelector("#modal-cancel")?.addEventListener("click", () => ctx.closeModal());
      root.querySelector("#typed-item-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const chosenType = typeSel.value;
        const props = readTypeFieldsFromForm(root, chosenType);
        const valGp = Math.max(0, Number(root.querySelector("#ti-value")?.value || 0));
        const itemPayload = {
          id: existing?.id || null,
          name: root.querySelector("#ti-name").value.trim(),
          item_type: chosenType,
          category: ITEM_TYPE_MAP[chosenType]?.category || "Gear",
          rarity: root.querySelector("#ti-rarity").value || "Common",
          weight: Math.max(0, Number(root.querySelector("#ti-weight").value || 0)),
          value_gp: valGp,
          price_gp: valGp,
          qty: opts.showQty ? Math.max(1, Number(root.querySelector("#ti-qty")?.value || 1)) : 1,
          stock_qty: opts.showStockFields ? Number(root.querySelector("#ti-stock-qty")?.value ?? 1) : undefined,
          save_to_library: opts.showSaveToLibrary ? Boolean(root.querySelector("#ti-save-lib")?.checked) : false,
          description: root.querySelector("#ti-desc").value.trim(),
          props,
          unidentified: opts.showDmFlags ? Boolean(root.querySelector("#ti-unid")?.checked) : Boolean(existing?.unidentified),
          hidden: opts.showDmFlags ? Boolean(root.querySelector("#ti-hid")?.checked) : Boolean(existing?.hidden),
        };
        if (opts.onSubmit) {
          await opts.onSubmit(itemPayload);
        }
        ctx.closeModal();
      });
    }
  );
}
