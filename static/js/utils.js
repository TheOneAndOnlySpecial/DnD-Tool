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
];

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

export function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
  }
  return fallbackCopy(text);
}

function fallbackCopy(text) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand("copy");
  } catch {
    // ignore
  }
  document.body.removeChild(ta);
}
