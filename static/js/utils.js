/** Shared utility helpers for Hearthstone & Hex */

export const TOKEN_SIZES = [
  { key: "tiny", label: "Tiny", short: "T", scale: 0.55 },
  { key: "small", label: "Small", short: "S", scale: 0.85 },
  { key: "medium", label: "Medium", short: "M", scale: 1.0 },
  { key: "large", label: "Large", short: "L", scale: 2.0 },
  { key: "huge", label: "Huge", short: "H", scale: 3.0 },
  { key: "gargantuan", label: "Gargantuan", short: "G", scale: 4.0 },
];

export const SIZE_SCALE_MAP = Object.fromEntries(TOKEN_SIZES.map((s) => [s.key, s.scale]));

export const SKILL_DEFS = [
  ["acrobatics", "Acrobatics", "dex"],
  ["animal_handling", "Animal Handling", "wis"],
  ["arcana", "Arcana", "int"],
  ["athletics", "Athletics", "str"],
  ["deception", "Deception", "cha"],
  ["history", "History", "int"],
  ["insight", "Insight", "wis"],
  ["intimidation", "Intimidation", "cha"],
  ["investigation", "Investigation", "int"],
  ["medicine", "Medicine", "wis"],
  ["nature", "Nature", "int"],
  ["perception", "Perception", "wis"],
  ["performance", "Performance", "cha"],
  ["persuasion", "Persuasion", "cha"],
  ["religion", "Religion", "int"],
  ["sleight_of_hand", "Sleight of Hand", "dex"],
  ["stealth", "Stealth", "dex"],
  ["survival", "Survival", "wis"],
];

export const CONDITIONS = [
  "On Fire",
  "Frozen",
  "Poisoned",
  "Bleeding",
  "Blinded",
  "Charmed",
  "Concentrating",
  "Deafened",
  "Exhausted",
  "Frightened",
  "Grappled",
  "Incapacitated",
  "Invisible",
  "Paralyzed",
  "Petrified",
  "Prone",
  "Restrained",
  "Stunned",
  "Unconscious",
  "Blessed",
  "Hasted",
  "Cursed",
  "Slowed",
  "Dead",
];

const STICKY_SELECT_PREFIX = "dnd_sticky_sel_v22_";

export function getStickySelectValue(key) {
  if (!key) return null;
  try {
    return sessionStorage.getItem(STICKY_SELECT_PREFIX + key);
  } catch {
    return null;
  }
}

export function setStickySelectValue(key, value) {
  if (!key) return;
  try {
    if (value === null || value === undefined || value === "") {
      sessionStorage.removeItem(STICKY_SELECT_PREFIX + key);
    } else {
      sessionStorage.setItem(STICKY_SELECT_PREFIX + key, String(value));
    }
  } catch {
    // ignore storage errors
  }
}

export function applyStickySelects(rootEl) {
  if (!rootEl) return;
  rootEl.querySelectorAll("select").forEach((sel) => {
    if (sel.dataset.noSticky === "1" || sel.dataset.modelBound === "1") return;
    const key = sel.dataset.stickyKey || sel.id || "";
    if (!key) return;
    const saved = getStickySelectValue(key);
    if (saved !== null && Array.from(sel.options).some((opt) => opt.value === saved)) {
      if (sel.value !== saved) sel.value = saved;
    }
    if (sel.dataset.stickyWired === "1") return;
    sel.dataset.stickyWired = "1";
    sel.addEventListener("change", () => setStickySelectValue(key, sel.value));
  });
}

export function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function abilityMod(score, override = null) {
  if (override !== null && override !== undefined && override !== "") {
    const n = Number(override);
    if (!Number.isNaN(n)) return n;
  }
  const s = Number(score);
  if (Number.isNaN(s)) return 0;
  return Math.floor((s - 10) / 2);
}

export function fmtMod(n) {
  const num = Number(n) || 0;
  return num >= 0 ? `+${num}` : `${num}`;
}

export function initials(name) {
  const parts = String(name || "?").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function shortName(name, maxLen = 10) {
  const str = String(name ?? "").trim();
  if (str.length <= maxLen) return str;
  return `${str.slice(0, maxLen).trimEnd()}…`;
}

export function renderShortName(name, maxLen = 10, extraClass = "") {
  const full = String(name ?? "").trim();
  const cls = String(extraClass || "").trim();
  if (full.length > maxLen) {
    const classAttr = cls ? `name-trunc ${esc(cls)}` : "name-trunc";
    return `<span class="${classAttr}" data-full-name="${esc(full)}" tabindex="0">${esc(shortName(full, maxLen))}</span>`;
  }
  return cls ? `<span class="${esc(cls)}">${esc(full)}</span>` : esc(full);
}

export async function copyText(text) {
  if (!text) return false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy fallback (e.g. non-HTTPS LAN IP or clipboard permission denial)
    }
  }
  return legacyCopy(text);
}

function legacyCopy(text) {
  const previousFocus = document.activeElement;
  const field = Object.assign(document.createElement("textarea"), { value: text });
  field.setAttribute("readonly", "");
  field.style.cssText = "position:fixed;inset-block-start:0;opacity:0;pointer-events:none";
  document.body.append(field);
  field.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus?.({ preventScroll: true });
  }
}
