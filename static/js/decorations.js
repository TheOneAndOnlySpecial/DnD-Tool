/** Procedural Top-Down Map Decorations & Sculpted Tabletop Token Renderer:
 *  - 22 crisp vector top-down decorations (beds, torches, campfires, tables, chairs, bookshelves,
 *    barrels, crates, pillars, rugs, altars, traps, trees, boulders, stairs, magic circles, etc.)
 *  - Remade sculpted medallion Enemy, Ally, and Player tokens with beveled metallic rims,
 *    enemy cardinal notches, subtle creature-type emblems, condition pips, and rounded HP bars.
 */

import { initials, shortName } from "./utils.js";

export const DECORATION_CATALOG = [
  // Furniture
  { kind: "bed", name: "Bed", group: "Furniture", icon: "🛏" },
  { kind: "table", name: "Table", group: "Furniture", icon: "▭" },
  { kind: "chair", name: "Chair", group: "Furniture", icon: "🪑" },
  { kind: "bookshelf", name: "Bookshelf", group: "Furniture", icon: "📚" },
  { kind: "bar", name: "Bar Counter", group: "Furniture", icon: "🍺" },
  { kind: "rug", name: "Woven Rug", group: "Furniture", icon: "❖" },
  { kind: "throne", name: "Throne", group: "Furniture", icon: "♛" },
  { kind: "altar", name: "Stone Altar", group: "Furniture", icon: "☥" },
  // Lighting & Dungeon
  { kind: "torch", name: "Wall Torch", group: "Dungeon", icon: "🔥" },
  { kind: "campfire", name: "Campfire", group: "Dungeon", icon: "🏕" },
  { kind: "brazier", name: "Brazier", group: "Dungeon", icon: "✦" },
  { kind: "pillar", name: "Stone Pillar", group: "Dungeon", icon: "●" },
  { kind: "barrel", name: "Barrel", group: "Dungeon", icon: "🛢" },
  { kind: "crate", name: "Wooden Crate", group: "Dungeon", icon: "☐" },
  { kind: "stairs", name: "Stairs", group: "Dungeon", icon: "▤" },
  { kind: "trap", name: "Floor Trap", group: "Dungeon", icon: "⚠" },
  // Nature & Arcane
  { kind: "tree", name: "Tree", group: "Nature", icon: "🌲" },
  { kind: "boulder", name: "Boulder", group: "Nature", icon: "🪨" },
  { kind: "water", name: "Water Pool", group: "Nature", icon: "💧" },
  { kind: "statue", name: "Statue", group: "Nature", icon: "🗿" },
  { kind: "anvil", name: "Anvil", group: "Nature", icon: "⚒" },
  { kind: "magic_circle", name: "Magic Circle", group: "Nature", icon: "✺" },
];

export function drawDecoration(g, dec, now, isDM, drawX = null, drawY = null) {
  const x = drawX ?? dec.x;
  const y = drawY ?? dec.y;
  const sc = Number(dec.scale || 1.0);
  const rot = ((Number(dec.rotation || 0)) * Math.PI) / 180;
  const flicker = 0.88 + 0.12 * Math.sin(now / 140 + x * 0.13 + y * 0.07);

  g.save();
  g.translate(x, y);
  g.rotate(rot);
  g.scale(sc, sc);
  if (dec.hidden && isDM) g.globalAlpha = 0.48;

  const k = dec.kind || "torch";

  if (k === "bed") {
    // Soft shadow
    g.fillStyle = "rgba(0,0,0,0.38)";
    g.beginPath();
    g.roundRect(-20, -28, 42, 60, 6);
    g.fill();
    // Wooden frame
    g.fillStyle = "#5c3a21";
    g.strokeStyle = "#2d1a0d";
    g.lineWidth = 2;
    g.beginPath();
    g.roundRect(-21, -30, 42, 60, 5);
    g.fill();
    g.stroke();
    // Mattress + blanket
    g.fillStyle = "#d6d3d1";
    g.beginPath();
    g.roundRect(-17, -25, 34, 50, 3);
    g.fill();
    g.fillStyle = dec.color || "#7f1d1d";
    g.beginPath();
    g.roundRect(-17, -7, 34, 32, 3);
    g.fill();
    // Folded sheet hem
    g.fillStyle = "#f5f5f4";
    g.fillRect(-17, -9, 34, 5);
    // Pillow
    g.fillStyle = "#fafaf9";
    g.strokeStyle = "#a8a29e";
    g.lineWidth = 1;
    g.beginPath();
    g.roundRect(-13, -23, 26, 11, 4);
    g.fill();
    g.stroke();
  } else if (k === "table") {
    g.fillStyle = "rgba(0,0,0,0.38)";
    g.beginPath();
    g.roundRect(-30, -16, 62, 36, 5);
    g.fill();
    g.fillStyle = dec.color || "#78492a";
    g.strokeStyle = "#361e0e";
    g.lineWidth = 2;
    g.beginPath();
    g.roundRect(-31, -18, 62, 36, 5);
    g.fill();
    g.stroke();
    // Plank lines
    g.strokeStyle = "rgba(30,15,5,0.45)";
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(-30, -6); g.lineTo(30, -6);
    g.moveTo(-30, 6); g.lineTo(30, 6);
    g.stroke();
  } else if (k === "chair") {
    g.fillStyle = "rgba(0,0,0,0.35)";
    g.beginPath();
    g.roundRect(-11, -10, 22, 22, 4);
    g.fill();
    g.fillStyle = "#855232";
    g.strokeStyle = "#331c0d";
    g.lineWidth = 1.8;
    g.beginPath();
    g.roundRect(-11, -11, 22, 22, 4);
    g.fill();
    g.stroke();
    // Backrest bar
    g.fillStyle = "#52301a";
    g.fillRect(-11, -12, 22, 5);
  } else if (k === "bookshelf") {
    g.fillStyle = "rgba(0,0,0,0.4)";
    g.fillRect(-30, -10, 62, 22);
    g.fillStyle = "#4a2c17";
    g.strokeStyle = "#241308";
    g.lineWidth = 2;
    g.fillRect(-31, -11, 62, 20);
    g.strokeRect(-31, -11, 62, 20);
    const cols = ["#991b1b", "#1e40af", "#166534", "#92400e", "#6b21a8", "#b45309", "#374151"];
    for (let i = 0; i < 10; i++) {
      g.fillStyle = cols[i % cols.length];
      g.fillRect(-27 + i * 5.4, -7, 4.2, 12);
    }
  } else if (k === "bar") {
    g.fillStyle = "rgba(0,0,0,0.36)";
    g.beginPath();
    g.roundRect(-42, -11, 86, 26, 5);
    g.fill();
    g.fillStyle = "#6c3f21";
    g.strokeStyle = "#2a160a";
    g.lineWidth = 2.2;
    g.beginPath();
    g.roundRect(-44, -13, 88, 26, 5);
    g.fill();
    g.stroke();
    g.fillStyle = "#d97706";
    g.beginPath();
    g.arc(-22, 0, 4, 0, Math.PI * 2);
    g.arc(16, 2, 4, 0, Math.PI * 2);
    g.fill();
  } else if (k === "rug") {
    g.fillStyle = dec.color || "#6b1d2f";
    g.strokeStyle = "#d4af37";
    g.lineWidth = 2.5;
    g.beginPath();
    g.roundRect(-44, -28, 88, 56, 3);
    g.fill();
    g.stroke();
    g.strokeStyle = "rgba(212,175,55,0.55)";
    g.lineWidth = 1.2;
    g.strokeRect(-36, -20, 72, 40);
    // Diamond medallion
    g.beginPath();
    g.moveTo(0, -14); g.lineTo(18, 0); g.lineTo(0, 14); g.lineTo(-18, 0); g.closePath();
    g.stroke();
  } else if (k === "throne") {
    g.fillStyle = "rgba(0,0,0,0.42)";
    g.beginPath();
    g.roundRect(-18, -18, 38, 38, 6);
    g.fill();
    g.fillStyle = "#52525b";
    g.strokeStyle = "#eab308";
    g.lineWidth = 2.2;
    g.beginPath();
    g.roundRect(-18, -20, 36, 38, 6);
    g.fill();
    g.stroke();
    g.fillStyle = "#7f1d1d";
    g.fillRect(-12, -10, 24, 22);
    g.fillStyle = "#eab308";
    g.fillRect(-18, -20, 36, 7);
  } else if (k === "altar") {
    g.fillStyle = "rgba(0,0,0,0.42)";
    g.fillRect(-30, -15, 62, 34);
    g.fillStyle = "#71717a";
    g.strokeStyle = "#27272a";
    g.lineWidth = 2;
    g.fillRect(-31, -17, 62, 34);
    g.strokeRect(-31, -17, 62, 34);
    g.fillStyle = "#991b1b";
    g.fillRect(-10, -17, 20, 34);
    g.strokeStyle = "#facc15";
    g.lineWidth = 1.6;
    g.beginPath();
    g.arc(0, 0, 6, 0, Math.PI * 2);
    g.stroke();
  } else if (k === "torch") {
    // Warm animated fire glow
    const glow = g.createRadialGradient(0, 0, 2, 0, 0, 38 * flicker);
    glow.addColorStop(0, "rgba(251, 146, 60, 0.55)");
    glow.addColorStop(0.5, "rgba(245, 158, 11, 0.18)");
    glow.addColorStop(1, "rgba(245, 158, 11, 0)");
    g.fillStyle = glow;
    g.beginPath();
    g.arc(0, 0, 38 * flicker, 0, Math.PI * 2);
    g.fill();
    // Iron sconce + flame
    g.fillStyle = "#27272a";
    g.beginPath();
    g.arc(0, 0, 7, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#f97316";
    g.beginPath();
    g.arc(0, 0, 5.2 * flicker, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#fef08a";
    g.beginPath();
    g.arc(0, 0, 2.6 * flicker, 0, Math.PI * 2);
    g.fill();
  } else if (k === "campfire") {
    const glow = g.createRadialGradient(0, 0, 4, 0, 0, 56 * flicker);
    glow.addColorStop(0, "rgba(251, 146, 60, 0.52)");
    glow.addColorStop(0.55, "rgba(234, 88, 12, 0.16)");
    glow.addColorStop(1, "rgba(234, 88, 12, 0)");
    g.fillStyle = glow;
    g.beginPath();
    g.arc(0, 0, 56 * flicker, 0, Math.PI * 2);
    g.fill();
    // Stone ring
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      g.fillStyle = "#52525b";
      g.beginPath();
      g.arc(Math.cos(a) * 16, Math.sin(a) * 16, 5, 0, Math.PI * 2);
      g.fill();
    }
    // Crossed logs
    g.strokeStyle = "#5c3a21";
    g.lineWidth = 4;
    g.beginPath();
    g.moveTo(-11, -10); g.lineTo(11, 10);
    g.moveTo(11, -10); g.lineTo(-11, 10);
    g.stroke();
    // Flame core
    g.fillStyle = "#ea580c";
    g.beginPath();
    g.arc(0, 0, 9.5 * flicker, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#fde047";
    g.beginPath();
    g.arc(0, 0, 5 * flicker, 0, Math.PI * 2);
    g.fill();
  } else if (k === "brazier") {
    const glow = g.createRadialGradient(0, 0, 3, 0, 0, 44 * flicker);
    glow.addColorStop(0, "rgba(249, 115, 22, 0.5)");
    glow.addColorStop(1, "rgba(249, 115, 22, 0)");
    g.fillStyle = glow;
    g.beginPath();
    g.arc(0, 0, 44 * flicker, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#3f3f46";
    g.strokeStyle = "#18181b";
    g.lineWidth = 2.5;
    g.beginPath();
    g.arc(0, 0, 14, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.fillStyle = "#f97316";
    g.beginPath();
    g.arc(0, 0, 8.5 * flicker, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#fef08a";
    g.beginPath();
    g.arc(0, 0, 4 * flicker, 0, Math.PI * 2);
    g.fill();
  } else if (k === "pillar") {
    g.fillStyle = "rgba(0,0,0,0.48)";
    g.beginPath();
    g.arc(3, 4, 18, 0, Math.PI * 2);
    g.fill();
    const grad = g.createRadialGradient(-5, -5, 2, 0, 0, 18);
    grad.addColorStop(0, "#a1a1aa");
    grad.addColorStop(0.6, "#71717a");
    grad.addColorStop(1, "#3f3f46");
    g.fillStyle = grad;
    g.strokeStyle = "#18181b";
    g.lineWidth = 2;
    g.beginPath();
    g.arc(0, 0, 18, 0, Math.PI * 2);
    g.fill();
    g.stroke();
  } else if (k === "barrel") {
    g.fillStyle = "rgba(0,0,0,0.38)";
    g.beginPath();
    g.arc(2, 3, 13, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#7c4a24";
    g.strokeStyle = "#27272a";
    g.lineWidth = 2.2;
    g.beginPath();
    g.arc(0, 0, 13, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.strokeStyle = "rgba(0,0,0,0.35)";
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(-10, -4); g.lineTo(10, -4);
    g.moveTo(-10, 4); g.lineTo(10, 4);
    g.stroke();
  } else if (k === "crate") {
    g.fillStyle = "rgba(0,0,0,0.38)";
    g.fillRect(-13, -12, 28, 28);
    g.fillStyle = "#926237";
    g.strokeStyle = "#3f240e";
    g.lineWidth = 2;
    g.fillRect(-14, -14, 28, 28);
    g.strokeRect(-14, -14, 28, 28);
    g.strokeStyle = "#5c3818";
    g.beginPath();
    g.moveTo(-14, -14); g.lineTo(14, 14);
    g.moveTo(14, -14); g.lineTo(-14, 14);
    g.stroke();
  } else if (k === "stairs") {
    g.fillStyle = "#52525b";
    g.strokeStyle = "#18181b";
    g.lineWidth = 2;
    g.fillRect(-22, -26, 44, 52);
    g.strokeRect(-22, -26, 44, 52);
    for (let i = 0; i < 6; i++) {
      g.fillStyle = i % 2 === 0 ? "#71717a" : "#63636e";
      g.fillRect(-20, -24 + i * 8.2, 40, 7.2);
    }
    // Direction arrow
    g.strokeStyle = "#e4e4e7";
    g.lineWidth = 1.6;
    g.beginPath();
    g.moveTo(0, 14); g.lineTo(0, -14);
    g.lineTo(-6, -7); g.moveTo(0, -14); g.lineTo(6, -7);
    g.stroke();
  } else if (k === "trap") {
    g.fillStyle = "rgba(220, 38, 38, 0.2)";
    g.strokeStyle = "#ef4444";
    g.lineWidth = 1.8;
    g.setLineDash([4, 3]);
    g.strokeRect(-18, -18, 36, 36);
    g.fillRect(-18, -18, 36, 36);
    g.setLineDash([]);
    g.fillStyle = "#fca5a5";
    g.font = '400 14px "Google Sans", sans-serif';
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText("⚠", 0, 1);
  } else if (k === "tree") {
    g.fillStyle = "rgba(0,0,0,0.36)";
    g.beginPath();
    g.arc(4, 5, 28, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#14532d";
    g.beginPath();
    g.arc(0, 0, 27, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#166534";
    g.beginPath();
    g.arc(-6, -5, 19, 0, Math.PI * 2);
    g.arc(8, 5, 16, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#15803d";
    g.beginPath();
    g.arc(-4, -7, 11, 0, Math.PI * 2);
    g.fill();
  } else if (k === "boulder") {
    g.fillStyle = "rgba(0,0,0,0.42)";
    g.beginPath();
    g.ellipse(3, 4, 22, 17, 0.2, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#646873";
    g.strokeStyle = "#27272a";
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(-18, -4); g.lineTo(-10, -16); g.lineTo(10, -14);
    g.lineTo(20, 0); g.lineTo(12, 14); g.lineTo(-12, 12); g.closePath();
    g.fill();
    g.stroke();
  } else if (k === "water") {
    const grad = g.createRadialGradient(-4, -4, 4, 0, 0, 36);
    grad.addColorStop(0, "rgba(56, 189, 248, 0.65)");
    grad.addColorStop(0.7, "rgba(2, 132, 199, 0.55)");
    grad.addColorStop(1, "rgba(12, 74, 110, 0.45)");
    g.fillStyle = grad;
    g.strokeStyle = "rgba(186, 230, 253, 0.55)";
    g.lineWidth = 1.6;
    g.beginPath();
    g.ellipse(0, 0, 36, 24, 0.1, 0, Math.PI * 2);
    g.fill();
    g.stroke();
  } else if (k === "statue") {
    g.fillStyle = "rgba(0,0,0,0.45)";
    g.fillRect(-15, -14, 34, 34);
    g.fillStyle = "#71717a";
    g.strokeStyle = "#27272a";
    g.lineWidth = 2;
    g.fillRect(-16, -16, 32, 32);
    g.strokeRect(-16, -16, 32, 32);
    g.fillStyle = "#d4d4d8";
    g.beginPath();
    g.arc(0, 0, 9, 0, Math.PI * 2);
    g.fill();
  } else if (k === "anvil") {
    g.fillStyle = "rgba(0,0,0,0.4)";
    g.fillRect(-14, -7, 30, 17);
    g.fillStyle = "#3f3f46";
    g.strokeStyle = "#18181b";
    g.lineWidth = 1.8;
    g.beginPath();
    g.moveTo(-16, 0); g.lineTo(-8, -8); g.lineTo(14, -8); g.lineTo(14, 8); g.lineTo(-8, 8); g.closePath();
    g.fill();
    g.stroke();
  } else if (k === "magic_circle") {
    const col = dec.color || "#a855f7";
    g.strokeStyle = col;
    g.lineWidth = 2;
    g.beginPath();
    g.arc(0, 0, 34, 0, Math.PI * 2);
    g.stroke();
    g.beginPath();
    g.arc(0, 0, 27, 0, Math.PI * 2);
    g.stroke();
    // 6-point arcane star
    g.beginPath();
    for (let i = 0; i < 3; i++) {
      const a = (i * 2 * Math.PI) / 3 - Math.PI / 2;
      const px = Math.cos(a) * 26;
      const py = Math.sin(a) * 26;
      if (i === 0) g.moveTo(px, py);
      else g.lineTo(px, py);
    }
    g.closePath();
    g.stroke();
    g.beginPath();
    for (let i = 0; i < 3; i++) {
      const a = (i * 2 * Math.PI) / 3 + Math.PI / 2;
      const px = Math.cos(a) * 26;
      const py = Math.sin(a) * 26;
      if (i === 0) g.moveTo(px, py);
      else g.lineTo(px, py);
    }
    g.closePath();
    g.stroke();
  }

  g.restore();
}

function _drawEnemyEmblemWatermark(g, tok, tx, ty, r) {
  const ct = String(tok.creature_type || "").toLowerCase();
  const crNum = parseFloat(String(tok.cr || "0").replace("1/8", "0.125").replace("1/4", "0.25").replace("1/2", "0.5")) || 0;
  const isBoss = crNum >= 5 || tok.size === "huge" || tok.size === "gargantuan";

  g.save();
  g.translate(tx, ty);
  g.fillStyle = "rgba(0, 0, 0, 0.24)";
  g.strokeStyle = "rgba(255, 220, 220, 0.16)";
  g.lineWidth = Math.max(1.2, r * 0.055);

  if (ct.includes("dragon")) {
    // Stylized dragon wings silhouette
    g.beginPath();
    g.moveTo(0, -r * 0.25);
    g.lineTo(-r * 0.62, -r * 0.42);
    g.lineTo(-r * 0.42, r * 0.28);
    g.lineTo(0, r * 0.08);
    g.lineTo(r * 0.42, r * 0.28);
    g.lineTo(r * 0.62, -r * 0.42);
    g.closePath();
    g.fill();
  } else if (ct.includes("undead")) {
    // Skull silhouette
    g.beginPath();
    g.arc(0, -r * 0.1, r * 0.34, 0, Math.PI * 2);
    g.fill();
    g.fillRect(-r * 0.18, r * 0.12, r * 0.36, r * 0.22);
  } else if (ct.includes("beast") || ct.includes("monstrosity")) {
    // Three diagonal claw slashes
    g.strokeStyle = "rgba(0, 0, 0, 0.28)";
    g.lineWidth = Math.max(2, r * 0.1);
    g.lineCap = "round";
    for (const off of [-0.26, 0, 0.26]) {
      g.beginPath();
      g.moveTo(r * (off - 0.24), -r * 0.38);
      g.lineTo(r * (off + 0.24), r * 0.38);
      g.stroke();
    }
  } else if (isBoss) {
    // Boss crown watermark
    g.beginPath();
    g.moveTo(-r * 0.42, r * 0.22);
    g.lineTo(-r * 0.42, -r * 0.22);
    g.lineTo(-r * 0.16, 0);
    g.lineTo(0, -r * 0.32);
    g.lineTo(r * 0.16, 0);
    g.lineTo(r * 0.42, -r * 0.22);
    g.lineTo(r * 0.42, r * 0.22);
    g.closePath();
    g.fill();
  } else {
    // Crossed blades emblem
    g.strokeStyle = "rgba(0, 0, 0, 0.24)";
    g.lineWidth = Math.max(2, r * 0.09);
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(-r * 0.36, -r * 0.36); g.lineTo(r * 0.36, r * 0.36);
    g.moveTo(r * 0.36, -r * 0.36); g.lineTo(-r * 0.36, r * 0.36);
    g.stroke();
  }
  g.restore();
}

export const STATUS_EFFECT_STYLES = {
  "On Fire": { color: "#f97316", tint: "rgba(249, 115, 22, 0.34)", rim: "#fb923c", glyph: "fire", priority: 10 },
  Frozen: { color: "#38bdf8", tint: "rgba(56, 189, 248, 0.38)", rim: "#7dd3fc", glyph: "ice", priority: 10 },
  Poisoned: { color: "#22c55e", tint: "rgba(34, 197, 94, 0.32)", rim: "#4ade80", glyph: "poison", priority: 9 },
  Bleeding: { color: "#ef4444", tint: "rgba(220, 38, 38, 0.28)", rim: "#f87171", glyph: "bleed", priority: 8 },
  Paralyzed: { color: "#facc15", tint: "rgba(250, 204, 21, 0.28)", rim: "#fde047", glyph: "bolt", priority: 8 },
  Stunned: { color: "#eab308", tint: "rgba(234, 179, 8, 0.26)", rim: "#facc15", glyph: "bolt", priority: 7 },
  Invisible: { color: "#cbd5e1", tint: "rgba(226, 232, 240, 0.14)", rim: "#e2e8f0", glyph: "ghost", priority: 9 },
  Charmed: { color: "#ec4899", tint: "rgba(236, 72, 153, 0.28)", rim: "#f472b6", glyph: "heart", priority: 6 },
  Frightened: { color: "#a855f7", tint: "rgba(168, 85, 247, 0.28)", rim: "#c084fc", glyph: "fear", priority: 6 },
  Blinded: { color: "#64748b", tint: "rgba(15, 23, 42, 0.42)", rim: "#94a3b8", glyph: "blind", priority: 5 },
  Unconscious: { color: "#71717a", tint: "rgba(24, 24, 27, 0.46)", rim: "#a1a1aa", glyph: "sleep", priority: 9 },
  Incapacitated: { color: "#71717a", tint: "rgba(39, 39, 42, 0.34)", rim: "#a1a1aa", glyph: "sleep", priority: 5 },
  Petrified: { color: "#94a3b8", tint: "rgba(148, 163, 184, 0.46)", rim: "#cbd5e1", glyph: "stone", priority: 8 },
  Concentrating: { color: "#60a5fa", tint: "rgba(96, 165, 250, 0.22)", rim: "#93c5fd", glyph: "focus", priority: 4 },
  Blessed: { color: "#fde047", tint: "rgba(254, 240, 138, 0.24)", rim: "#fef08a", glyph: "sparkle", priority: 5 },
  Hasted: { color: "#34d399", tint: "rgba(52, 211, 153, 0.22)", rim: "#6ee7b7", glyph: "sparkle", priority: 5 },
  Cursed: { color: "#9333ea", tint: "rgba(147, 51, 234, 0.32)", rim: "#c084fc", glyph: "curse", priority: 7 },
  Prone: { color: "#f59e0b", tint: "rgba(245, 158, 11, 0.2)", rim: "#fbbf24", glyph: "down", priority: 4 },
  Restrained: { color: "#d97706", tint: "rgba(217, 119, 6, 0.24)", rim: "#f59e0b", glyph: "chain", priority: 5 },
  Grappled: { color: "#ea580c", tint: "rgba(234, 88, 12, 0.22)", rim: "#fb923c", glyph: "chain", priority: 4 },
  Exhausted: { color: "#a16207", tint: "rgba(161, 98, 7, 0.26)", rim: "#ca8a04", glyph: "slow", priority: 4 },
  Slowed: { color: "#6366f1", tint: "rgba(99, 102, 241, 0.24)", rim: "#818cf8", glyph: "slow", priority: 5 },
  Deafened: { color: "#78716c", tint: "rgba(120, 113, 108, 0.22)", rim: "#a8a29e", glyph: "blind", priority: 3 },
};

function _drawStatusGlyph(g, glyph, cx, cy, sz) {
  g.save();
  g.translate(cx, cy);
  g.fillStyle = "#ffffff";
  g.strokeStyle = "#ffffff";
  g.lineWidth = Math.max(1.2, sz * 0.2);
  g.lineCap = "round";
  g.lineJoin = "round";

  if (glyph === "fire") {
    // Stylized teardrop flame
    g.beginPath();
    g.moveTo(0, -sz * 0.68);
    g.bezierCurveTo(sz * 0.52, -sz * 0.1, sz * 0.48, sz * 0.55, 0, sz * 0.65);
    g.bezierCurveTo(-sz * 0.48, sz * 0.55, -sz * 0.52, -sz * 0.1, 0, -sz * 0.68);
    g.fill();
    g.fillStyle = "#fef08a";
    g.beginPath();
    g.arc(0, sz * 0.22, sz * 0.22, 0, Math.PI * 2);
    g.fill();
  } else if (glyph === "ice") {
    // 6-spoke ice crystal snowflake
    for (let i = 0; i < 3; i++) {
      const a = (i * Math.PI) / 3;
      g.beginPath();
      g.moveTo(Math.cos(a) * -sz * 0.62, Math.sin(a) * -sz * 0.62);
      g.lineTo(Math.cos(a) * sz * 0.62, Math.sin(a) * sz * 0.62);
      g.stroke();
    }
    g.fillStyle = "#e0f2fe";
    g.beginPath();
    g.arc(0, 0, sz * 0.2, 0, Math.PI * 2);
    g.fill();
  } else if (glyph === "poison" || glyph === "bleed") {
    // Venom / blood droplet
    g.beginPath();
    g.moveTo(0, -sz * 0.62);
    g.quadraticCurveTo(sz * 0.56, sz * 0.12, 0, sz * 0.62);
    g.quadraticCurveTo(-sz * 0.56, sz * 0.12, 0, -sz * 0.62);
    g.fill();
  } else if (glyph === "bolt") {
    // Lightning bolt
    g.beginPath();
    g.moveTo(sz * 0.16, -sz * 0.64);
    g.lineTo(-sz * 0.34, sz * 0.05);
    g.lineTo(sz * 0.05, sz * 0.05);
    g.lineTo(-sz * 0.18, sz * 0.64);
    g.lineTo(sz * 0.36, -sz * 0.08);
    g.lineTo(-sz * 0.04, -sz * 0.08);
    g.closePath();
    g.fill();
  } else if (glyph === "heart") {
    g.beginPath();
    g.moveTo(0, sz * 0.52);
    g.bezierCurveTo(-sz * 0.68, sz * 0.05, -sz * 0.55, -sz * 0.55, 0, -sz * 0.18);
    g.bezierCurveTo(sz * 0.55, -sz * 0.55, sz * 0.68, sz * 0.05, 0, sz * 0.52);
    g.fill();
  } else if (glyph === "sparkle" || glyph === "focus") {
    // 4-point star / arcane diamond
    g.beginPath();
    g.moveTo(0, -sz * 0.65);
    g.quadraticCurveTo(0, 0, sz * 0.65, 0);
    g.quadraticCurveTo(0, 0, 0, sz * 0.65);
    g.quadraticCurveTo(0, 0, -sz * 0.65, 0);
    g.quadraticCurveTo(0, 0, 0, -sz * 0.65);
    g.fill();
  } else if (glyph === "ghost" || glyph === "blind") {
    // Crossed eye
    g.beginPath();
    g.ellipse(0, 0, sz * 0.56, sz * 0.34, 0, 0, Math.PI * 2);
    g.stroke();
    g.beginPath();
    g.moveTo(-sz * 0.52, sz * 0.48);
    g.lineTo(sz * 0.52, -sz * 0.48);
    g.stroke();
  } else if (glyph === "down") {
    // Downward chevron (Prone)
    g.beginPath();
    g.moveTo(-sz * 0.46, -sz * 0.22);
    g.lineTo(0, sz * 0.38);
    g.lineTo(sz * 0.46, -sz * 0.22);
    g.stroke();
  } else if (glyph === "chain") {
    // Interlocked ring links
    g.beginPath();
    g.arc(-sz * 0.22, 0, sz * 0.32, 0, Math.PI * 2);
    g.stroke();
    g.beginPath();
    g.arc(sz * 0.22, 0, sz * 0.32, 0, Math.PI * 2);
    g.stroke();
  } else if (glyph === "sleep") {
    g.font = `400 ${Math.max(8, Math.round(sz * 1.15))}px "Google Sans", sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText("z", 0, 0.5);
  } else if (glyph === "curse" || glyph === "fear") {
    g.beginPath();
    g.moveTo(0, -sz * 0.55);
    g.lineTo(0, sz * 0.14);
    g.stroke();
    g.beginPath();
    g.arc(0, sz * 0.45, sz * 0.12, 0, Math.PI * 2);
    g.fill();
  } else if (glyph === "stone" || glyph === "slow") {
    g.beginPath();
    g.moveTo(-sz * 0.44, -sz * 0.46);
    g.lineTo(sz * 0.44, -sz * 0.46);
    g.lineTo(0, 0);
    g.lineTo(sz * 0.44, sz * 0.46);
    g.lineTo(-sz * 0.44, sz * 0.46);
    g.lineTo(0, 0);
    g.closePath();
    g.stroke();
  }
  g.restore();
}

export function drawSculptedToken(g, tok, tx, ty, r, opts) {
  const { now, zoom, dm, isSelected, isMine, isEncounterBuilderMine, isActiveTurn, resizingToken, drawSize } = opts;
  const isEnemy = tok.faction === "enemy";
  const isAlly = tok.faction === "ally";
  const isDefeated = tok.hp !== null && tok.hp !== undefined && tok.hp <= 0;
  const conds = Array.isArray(tok.conditions) ? tok.conditions : [];
  const condSet = new Set(conds);

  // Pick primary visual status effect (highest priority) for token aura & color shift
  let primaryStatus = null;
  let primaryName = null;
  for (const cname of conds) {
    const meta = STATUS_EFFECT_STYLES[cname];
    if (meta && (!primaryStatus || meta.priority > primaryStatus.priority)) {
      primaryStatus = meta;
      primaryName = cname;
    }
  }
  const isInvisible = condSet.has("Invisible");
  const isOnFire = condSet.has("On Fire");
  const isFrozen = condSet.has("Frozen");
  const isPoisoned = condSet.has("Poisoned");
  const isParalyzed = condSet.has("Paralyzed") || condSet.has("Stunned");

  g.save();
  let baseAlpha = 1.0;
  if (tok.hidden && dm) baseAlpha *= 0.48;
  if (isInvisible) baseAlpha *= 0.46;
  g.globalAlpha = baseAlpha;

  // Active Initiative Turn Halo
  if (isActiveTurn) {
    const pulse = 0.65 + 0.35 * Math.sin(now / 260);
    g.beginPath();
    g.arc(tx, ty, r + 8, 0, Math.PI * 2);
    g.strokeStyle = isEnemy ? `rgba(252,165,165,${pulse})` : `rgba(255,255,255,${pulse})`;
    g.lineWidth = 4.2;
    g.stroke();
  }

  // Elemental / Status Effect Outer Aura (behind token body)
  if (primaryStatus && !isDefeated) {
    const wave = 0.68 + 0.32 * Math.sin(now / (isOnFire ? 130 : isParalyzed ? 110 : 320) + tx * 0.05);
    const auraR = r + (isOnFire ? 11 : 9) * (0.9 + 0.1 * wave);
    const sAura = g.createRadialGradient(tx, ty, r * 0.72, tx, ty, auraR);
    sAura.addColorStop(0, primaryStatus.tint);
    sAura.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = sAura;
    g.beginPath();
    g.arc(tx, ty, auraR, 0, Math.PI * 2);
    g.fill();

    // Animated flame tongues around rim when On Fire
    if (isOnFire) {
      g.save();
      for (let i = 0; i < 6; i++) {
        const ang = (i / 6) * Math.PI * 2 + Math.sin(now / 220 + i) * 0.16;
        const fx = tx + Math.cos(ang) * (r + 2.5);
        const fy = ty + Math.sin(ang) * (r + 2.5);
        const fr = Math.max(3, r * 0.16) * (0.8 + 0.3 * Math.sin(now / 110 + i * 1.9));
        g.fillStyle = i % 2 === 0 ? "rgba(249,115,22,0.85)" : "rgba(253,224,71,0.8)";
        g.beginPath();
        g.arc(fx, fy, fr, 0, Math.PI * 2);
        g.fill();
      }
      g.restore();
    }

    // Crystalline frost spikes around rim when Frozen
    if (isFrozen) {
      g.save();
      g.fillStyle = "rgba(186, 230, 253, 0.85)";
      g.strokeStyle = "rgba(14, 165, 233, 0.9)";
      g.lineWidth = 1.1;
      for (let i = 0; i < 6; i++) {
        const ang = (i / 6) * Math.PI * 2 + Math.PI / 6;
        const baseX = tx + Math.cos(ang) * (r - 1);
        const baseY = ty + Math.sin(ang) * (r - 1);
        const tipX = tx + Math.cos(ang) * (r + Math.max(4.5, r * 0.2));
        const tipY = ty + Math.sin(ang) * (r + Math.max(4.5, r * 0.2));
        const px = -Math.sin(ang) * 3;
        const py = Math.cos(ang) * 3;
        g.beginPath();
        g.moveTo(baseX - px, baseY - py);
        g.lineTo(tipX, tipY);
        g.lineTo(baseX + px, baseY + py);
        g.closePath();
        g.fill();
        g.stroke();
      }
      g.restore();
    }

    // Rising toxic bubbles when Poisoned
    if (isPoisoned) {
      g.save();
      for (let i = 0; i < 4; i++) {
        const phase = ((now / 700) + i * 0.27) % 1;
        const bx = tx + Math.sin(i * 2.1 + now / 500) * (r * 0.7);
        const by = ty + r * 0.4 - phase * (r * 1.45);
        g.fillStyle = `rgba(74, 222, 128, ${(1 - phase) * 0.85})`;
        g.beginPath();
        g.arc(bx, by, Math.max(2.2, r * 0.11 * (1 - phase * 0.4)), 0, Math.PI * 2);
        g.fill();
      }
      g.restore();
    }
  }

  // Deep ambient drop shadow
  g.beginPath();
  g.arc(tx, ty + 3.5, r + 1.5, 0, Math.PI * 2);
  g.fillStyle = "rgba(0,0,0,0.52)";
  g.fill();

  if (isEnemy) {
    // Subtle crimson threat glow beneath enemy medallion
    if (!isDefeated) {
      const aura = g.createRadialGradient(tx, ty, r * 0.7, tx, ty, r + 8);
      aura.addColorStop(0, "rgba(220, 38, 38, 0.34)");
      aura.addColorStop(1, "rgba(220, 38, 38, 0)");
      g.fillStyle = aura;
      g.beginPath();
      g.arc(tx, ty, r + 8, 0, Math.PI * 2);
      g.fill();
    }

    // Forged dark-iron beveled outer ring
    const ringGrad = g.createLinearGradient(tx - r, ty - r, tx + r, ty + r);
    if (isSelected) {
      ringGrad.addColorStop(0, "#ffffff");
      ringGrad.addColorStop(1, "#cbd5e1");
    } else if (isDefeated) {
      ringGrad.addColorStop(0, "#52525b");
      ringGrad.addColorStop(1, "#27272a");
    } else if (primaryStatus) {
      ringGrad.addColorStop(0, primaryStatus.rim);
      ringGrad.addColorStop(0.55, primaryStatus.color);
      ringGrad.addColorStop(1, "#1f1417");
    } else {
      ringGrad.addColorStop(0, "#fca5a5");
      ringGrad.addColorStop(0.45, "#7f1d1d");
      ringGrad.addColorStop(1, "#1f1417");
    }
    g.beginPath();
    g.arc(tx, ty, r, 0, Math.PI * 2);
    g.fillStyle = ringGrad;
    g.fill();

    // 4 Cardinal Forged Diamond Notches on enemy rim (distinct tactical silhouette!)
    const notchR = Math.max(3, Math.min(6.5, r * 0.14));
    g.fillStyle = isSelected ? "#ffffff" : isDefeated ? "#52525b" : primaryStatus ? primaryStatus.rim : "#ef4444";
    g.strokeStyle = "#18181b";
    g.lineWidth = 1.2;
    for (const ang of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
      const nx = tx + Math.cos(ang) * (r + 1);
      const ny = ty + Math.sin(ang) * (r + 1);
      g.save();
      g.translate(nx, ny);
      g.rotate(ang + Math.PI / 4);
      g.fillRect(-notchR * 0.65, -notchR * 0.65, notchR * 1.3, notchR * 1.3);
      g.strokeRect(-notchR * 0.65, -notchR * 0.65, notchR * 1.3, notchR * 1.3);
      g.restore();
    }

    // Sculpted Crimson Medallion Core
    const innerR = Math.max(4, r - Math.max(3, r * 0.11));
    const coreGrad = g.createRadialGradient(tx - innerR * 0.3, ty - innerR * 0.32, innerR * 0.1, tx, ty, innerR);
    if (isDefeated) {
      coreGrad.addColorStop(0, "#52464a");
      coreGrad.addColorStop(1, "#272125");
    } else {
      coreGrad.addColorStop(0, "#ef4444");
      coreGrad.addColorStop(0.62, "#b91c1c");
      coreGrad.addColorStop(1, "#570b0f");
    }
    g.beginPath();
    g.arc(tx, ty, innerR, 0, Math.PI * 2);
    g.fillStyle = coreGrad;
    g.fill();

    // Subtle creature-type emblem watermark
    _drawEnemyEmblemWatermark(g, tok, tx, ty, innerR);

    // Status Color Glaze over token core
    if (primaryStatus && !isDefeated) {
      g.beginPath();
      g.arc(tx, ty, innerR, 0, Math.PI * 2);
      g.fillStyle = primaryStatus.tint;
      g.fill();
    }

    // Inner specular bevel arc
    g.beginPath();
    g.arc(tx, ty, innerR - 0.8, -Math.PI * 0.85, -Math.PI * 0.15);
    g.strokeStyle = "rgba(255,255,255,0.28)";
    g.lineWidth = 1.6;
    g.stroke();
  } else {
    // Sculpted Ally (Blue) / Player Medallion (Encounter Builder's own token renders vibrant Green!)
    const useGreenSelf = Boolean(isEncounterBuilderMine);
    if (useGreenSelf && !isDefeated) {
      const ebAura = g.createRadialGradient(tx, ty, r * 0.72, tx, ty, r + 9);
      ebAura.addColorStop(0, "rgba(34, 197, 94, 0.36)");
      ebAura.addColorStop(1, "rgba(34, 197, 94, 0)");
      g.fillStyle = ebAura;
      g.beginPath();
      g.arc(tx, ty, r + 9, 0, Math.PI * 2);
      g.fill();
    }
    const baseFill = useGreenSelf ? "#16a34a" : isAlly ? "#2563eb" : tok.color || "#2563eb";
    g.beginPath();
    g.arc(tx, ty, r, 0, Math.PI * 2);
    g.fillStyle = baseFill;
    g.fill();

    // Status Color Glaze over player/ally token core (e.g. icy blue tint, fiery orange glow, toxic green)
    if (primaryStatus && !isDefeated) {
      g.beginPath();
      g.arc(tx, ty, r, 0, Math.PI * 2);
      g.fillStyle = primaryStatus.tint;
      g.fill();
    }

    const sheen = g.createRadialGradient(tx - r * 0.3, ty - r * 0.3, r * 0.1, tx, ty, r);
    sheen.addColorStop(0, "rgba(255,255,255,0.28)");
    sheen.addColorStop(0.6, "rgba(255,255,255,0.03)");
    sheen.addColorStop(1, "rgba(0,0,0,0.32)");
    g.fillStyle = sheen;
    g.fill();

    g.lineWidth = isSelected ? 3.8 : primaryStatus ? 3.4 : isMine ? 3.5 : 2.6;
    if (isInvisible) g.setLineDash([4, 3]);
    g.strokeStyle = isSelected ? "#ffffff" : primaryStatus ? primaryStatus.rim : useGreenSelf ? "#86efac" : "#bfdbfe";
    g.stroke();
    g.setLineDash([]);

    if (tok.faction === "player") {
      g.beginPath();
      g.arc(tx, ty, Math.max(4, r - 4), 0, Math.PI * 2);
      g.strokeStyle = primaryStatus ? primaryStatus.rim : useGreenSelf ? "rgba(220,252,231,0.68)" : "rgba(255,255,255,0.35)";
      g.lineWidth = 1.4;
      g.stroke();
    }
  }

  // Tactical Identification Ring (auto-assigned on duplicates / multi-spawns)
  if (tok.ring_color && !isEncounterBuilderMine) {
    g.save();
    g.beginPath();
    g.arc(tx, ty, r + 4.5, 0, Math.PI * 2);
    g.strokeStyle = tok.ring_color;
    g.lineWidth = 3.2;
    g.stroke();
    g.restore();
  }

  // Defeated / Dead slash
  const isDeadMarked = isDefeated || condSet.has("Dead");
  if (isDeadMarked) {
    g.strokeStyle = condSet.has("Dead") ? "rgba(220,38,38,0.92)" : "rgba(0,0,0,0.72)";
    g.lineWidth = condSet.has("Dead") ? 4.4 : 3.5;
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(tx - r * 0.46, ty - r * 0.46);
    g.lineTo(tx + r * 0.46, ty + r * 0.46);
    g.moveTo(tx + r * 0.46, ty - r * 0.46);
    g.lineTo(tx - r * 0.46, ty + r * 0.46);
    g.stroke();
  }

  // Crisp Initials
  g.fillStyle = isDeadMarked ? "rgba(255,255,255,0.55)" : "#ffffff";
  g.font = `400 ${Math.max(11, Math.min(34, Math.round(r * 0.62)))}px "Google Sans", "Plus Jakarta Sans", sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(initials(tok.name), tx, ty + 0.5);

  // Concentrating Badge (top-left rim)
  if (condSet.has("Concentrating") && !isDeadMarked) {
    const cr = Math.max(8, Math.min(11.5, r * 0.31));
    const cx = tx - Math.cos(Math.PI * 0.25) * (r + 1.5);
    const cy = ty - Math.sin(Math.PI * 0.25) * (r + 1.5);
    g.save();
    g.beginPath();
    g.arc(cx, cy, cr, 0, Math.PI * 2);
    g.fillStyle = "#7c3aed";
    g.fill();
    g.strokeStyle = "#fde68a";
    g.lineWidth = 1.8;
    g.stroke();
    g.fillStyle = "#ffffff";
    g.font = `700 ${Math.max(9, Math.round(cr * 1.15))}px "Google Sans", sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText("C", cx, cy + 0.5);
    g.restore();
  }

  // Sculpted Status Effect Icon Badges around top-right / perimeter rim (up to 4 crisp vector badges)
  const badgeConds = conds.filter((c) => c !== "Concentrating" && c !== "Dead");
  if (badgeConds.length > 0) {
    g.save();
    g.globalAlpha = tok.hidden && dm ? 0.65 : 1;
    const shown = badgeConds.slice(0, 4);
    const badgeR = Math.max(7, Math.min(11, r * 0.3));
    const orbitR = r + 1.5;
    const startAng = -Math.PI * 0.25; // top-right
    const stepAng = Math.max(0.48, (badgeR * 2.15) / Math.max(16, orbitR));
    shown.forEach((cname, idx) => {
      const meta = STATUS_EFFECT_STYLES[cname] || { color: "#facc15", rim: "#fef08a", glyph: "curse" };
      const ang = startAng + idx * stepAng;
      const bx = tx + Math.cos(ang) * orbitR;
      const by = ty + Math.sin(ang) * orbitR;
      g.beginPath();
      g.arc(bx, by, badgeR, 0, Math.PI * 2);
      g.fillStyle = meta.color;
      g.fill();
      g.strokeStyle = "#111216";
      g.lineWidth = 1.6;
      g.stroke();
      _drawStatusGlyph(g, meta.glyph, bx, by, badgeR * 0.85);
    });
    g.restore();
  }

  // Name pill
  const fontSize = Math.max(10.5, Math.round(12 / Math.max(0.7, zoom)));
  g.font = `400 ${fontSize}px "Google Sans", "Plus Jakarta Sans", sans-serif`;
  const dispName = shortName(tok.name, 10);
  const labelText = isMine ? `${dispName} (You)` : tok.hidden ? `${dispName} (Hidden)` : dispName;
  const tw = g.measureText(labelText).width;
  const pillW = tw + 12;
  const pillH = fontSize + 6;
  const pillY = ty + r + 6;

  g.fillStyle = "rgba(15, 16, 20, 0.9)";
  g.beginPath();
  g.roundRect(tx - pillW / 2, pillY, pillW, pillH, 6);
  g.fill();
  g.strokeStyle = isEnemy ? "rgba(239,68,68,0.45)" : isEncounterBuilderMine ? "#4ade80" : isMine ? "rgba(147,197,253,0.45)" : "rgba(255,255,255,0.14)";
  g.lineWidth = 1;
  g.stroke();
  g.fillStyle = isEncounterBuilderMine ? "#86efac" : isMine ? "#93c5fd" : "#f4f5f7";
  g.fillText(labelText, tx, pillY + pillH / 2 + 0.5);

  // Rounded Sleek HP Bar or Status
  const hasExactHp = tok.hp !== null && tok.hp !== undefined && tok.max_hp > 0;
  const hasRatioBar = !hasExactHp && tok.hp_ratio !== null && tok.hp_ratio !== undefined;
  if (hasExactHp || hasRatioBar) {
    const barW = Math.max(38, r * 1.65);
    const barH = 6;
    const bx = tx - barW / 2;
    const by = ty - r - 12;
    const ratio = hasExactHp
      ? Math.max(0, Math.min(1, tok.hp / tok.max_hp))
      : Math.max(0, Math.min(1, Number(tok.hp_ratio)));
    const tempRatio = hasExactHp
      ? (tok.temp_hp > 0 ? Math.min(1, tok.temp_hp / tok.max_hp) : 0)
      : Math.max(0, Math.min(1, Number(tok.temp_hp_ratio || 0)));

    g.fillStyle = "rgba(12,13,17,0.86)";
    g.beginPath();
    g.roundRect(bx - 1.5, by - 1.5, barW + 3, barH + 3, 4);
    g.fill();
    if (ratio > 0) {
      g.fillStyle = ratio > 0.5 ? "#22c55e" : ratio > 0.25 ? "#f59e0b" : "#ef4444";
      g.beginPath();
      g.roundRect(bx, by, Math.max(3, barW * ratio), barH, 3);
      g.fill();
    }
    if (tempRatio > 0) {
      g.fillStyle = "#60a5fa";
      g.beginPath();
      g.roundRect(bx, by, Math.max(3, barW * tempRatio), 2.5, 2);
      g.fill();
    }
  } else if (tok.hp_status && isEnemy) {
    const stFont = Math.max(10, Math.round(11 / Math.max(0.75, zoom)));
    g.font = `400 ${stFont}px "Google Sans", "Plus Jakarta Sans", sans-serif`;
    const sw = g.measureText(tok.hp_status).width + 10;
    g.fillStyle = "rgba(15, 16, 20, 0.88)";
    g.beginPath();
    g.roundRect(tx - sw / 2, ty - r - stFont - 9, sw, stFont + 5, 5);
    g.fill();
    g.fillStyle = tok.hp_status === "Critical" || tok.hp_status === "Defeated" ? "#fca5a5" : "#e4e4e7";
    g.fillText(tok.hp_status, tx, ty - r - stFont / 2 - 6);
  }

  // DM Corner Drag Resize Handle
  if (dm && isSelected) {
    const hp = { x: tx + r * 0.78, y: ty + r * 0.78 };
    g.globalAlpha = 1;
    g.beginPath();
    g.arc(hp.x, hp.y, Math.max(9, 10 / Math.max(0.7, zoom)), 0, Math.PI * 2);
    g.fillStyle = "#f4f5f7";
    g.fill();
    g.strokeStyle = "#111216";
    g.lineWidth = 2;
    g.stroke();
    g.fillStyle = "#111216";
    g.font = '400 11px "Google Sans", "Plus Jakarta Sans", sans-serif';
    g.fillText("⤢", hp.x, hp.y + 0.5);
    if (resizingToken && resizingToken.tokenId === tok.id) {
      g.fillStyle = "rgba(17,18,22,0.95)";
      g.beginPath();
      g.roundRect(hp.x + 14, hp.y - 12, 86, 24, 6);
      g.fill();
      g.fillStyle = "#fff";
      g.font = '400 11.5px "Google Sans", "Plus Jakarta Sans", sans-serif';
      g.fillText(drawSize.toUpperCase(), hp.x + 57, hp.y + 1);
    }
  }
  g.restore();
}
