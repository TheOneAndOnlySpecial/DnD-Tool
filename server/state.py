"""Authoritative campaign state manager, permission engine, visibility filter, and WebSocket hub."""

from __future__ import annotations

import asyncio
import copy
import json
import math
import random
import re
import sqlite3
import time
from pathlib import Path
from typing import Any

from fastapi import WebSocket

from .db import CampaignDB
from .pin_cli import validate_dm_pin
from .version import APP_VERSION
from .models import (
    ENCOUNTER_BUILDER_BACKGROUNDS,
    PLAYER_COLORS,
    SKILL_LIST,
    TOKEN_RING_PALETTE,
    TOKEN_SIZE_SCALES,
    add_cp_to_currency,
    build_demo_players_and_tokens,
    build_weapon_attack_from_item,
    calculate_encounter_difficulty,
    clamp_basic_sheet_rules,
    compute_ability_mod,
    compute_equipped_ac,
    compute_save_mod,
    compute_sheet_passives,
    compute_skill_mod,
    currency_to_cp,
    deduct_cp_from_currency,
    default_character_sheet,
    default_demo_threads,
    default_encounter_packs,
    default_enemy_templates,
    default_handouts,
    default_initiative,
    default_item_templates,
    default_permissions,
    default_presaved_updates,
    default_saved_rooms,
    default_settings,
    default_shared_inventories,
    default_shops,
    default_starter_chests,
    hp_status_label,
    make_dungeon_map,
    make_starter_map,
    new_id,
    normalize_item,
    now_ts,
    parse_cost_to_gp,
)


DICE_RE = re.compile(r"^\s*(\d*)d(\d+)\s*([+-]\s*\d+)?\s*(adv|dis)?\s*$", re.IGNORECASE)


def _sanitize_local_image_url(value: Any, default: str = "") -> str:
    """Allow only safe local /maps/ or /static/ image paths (blocks traversal & external URLs)."""
    url = str(value or "").strip()[:300]
    if not url:
        return default
    if any(bad in url for bad in ("..", "\\", "\x00", "\r", "\n", "//")):
        return default
    if url.startswith("/maps/") or url.startswith("/static/"):
        return url
    return default


def parse_and_roll_dice(expression: str) -> dict[str, Any]:
    """Parse a simple tabletop dice expression like '1d20+5', '2d6+3', 'd20 adv'."""
    expr = expression.strip()
    m = DICE_RE.match(expr)
    if not m:
        raise ValueError("Use dice format like 1d20, 1d20+5, 2d6+3, or 1d20 adv")
    count = int(m.group(1)) if m.group(1) else 1
    sides = int(m.group(2))
    mod_str = (m.group(3) or "").replace(" ", "")
    mod = int(mod_str) if mod_str else 0
    mode = (m.group(4) or "").lower()

    if count < 1 or count > 50:
        raise ValueError("Dice count must be between 1 and 50")
    if sides < 2 or sides > 1000:
        raise ValueError("Dice sides must be between 2 and 1000")

    if mode in ("adv", "dis") and count == 1 and sides == 20:
        r1 = random.randint(1, 20)
        r2 = random.randint(1, 20)
        chosen = max(r1, r2) if mode == "adv" else min(r1, r2)
        total = chosen + mod
        tag = "Advantage" if mode == "adv" else "Disadvantage"
        mod_disp = f"{mod:+d}" if mod else ""
        return {
            "expression": f"1d20{mod_disp} ({tag})",
            "rolls": [r1, r2],
            "chosen": chosen,
            "modifier": mod,
            "total": total,
            "details": f"[{r1}, {r2}] -> {chosen}{mod_disp}",
        }

    rolls = [random.randint(1, sides) for _ in range(count)]
    subtotal = sum(rolls)
    total = subtotal + mod
    mod_disp = f"{mod:+d}" if mod else ""
    return {
        "expression": f"{count}d{sides}{mod_disp}",
        "rolls": rolls,
        "chosen": subtotal,
        "modifier": mod,
        "total": total,
        "details": f"[{', '.join(str(r) for r in rolls)}]{mod_disp}",
    }


class ClientConnection:
    """Represents a connected WebSocket browser session."""

    def __init__(
        self,
        ws: WebSocket,
        role: str,
        player_id: str | None = None,
        is_popout: bool = False,
    ) -> None:
        self.ws = ws
        self.role = role  # "dm" | "player"
        self.player_id = player_id
        self.preview_as_player_id: str | None = None
        self.is_popout = bool(is_popout)
        self._last_popout_state_sig: str | None = None
        self._send_lock = asyncio.Lock()
        self._last_sent_rev: int = -1
        self._closed: bool = False


class CampaignManager:
    """Single source of truth for the entire LAN D&D campaign."""

    def __init__(self, db_path: Path, dm_pin: str = "1234") -> None:
        self.db = CampaignDB(db_path)
        self.connections: list[ClientConnection] = []
        self._lock = asyncio.Lock()
        self._state_rev: int = 0
        self._broadcast_lock = asyncio.Lock()
        self._broadcast_pending: bool = False
        self.dm_viewport: dict[str, Any] | None = None
        self.active_pointers: dict[str, dict[str, Any]] = {}
        self._undo_stack: list[dict[str, Any]] = []
        self._redo_stack: list[dict[str, Any]] = []
        self._undo_limit = 30
        self.state = self._load_or_init(dm_pin)

    @property
    def state_rev(self) -> int:
        return self._state_rev

    def bump_state_rev(self) -> int:
        self._state_rev += 1
        return self._state_rev

    def _backups_dir(self) -> Path:
        return self.db.db_path.parent / "backups"

    def _snapshot_editable(self) -> dict[str, Any]:
        return {
            "maps": copy.deepcopy(self.state.get("maps", [])),
            "tokens": copy.deepcopy(self.state.get("tokens", [])),
            "chests": copy.deepcopy(self.state.get("chests", [])),
            "active_map_id": self.state.get("active_map_id"),
            "aoe_templates": copy.deepcopy(self.state.get("aoe_templates", [])),
        }

    def _push_undo(self, label: str = "Edit") -> None:
        self._undo_stack.append({"label": label[:60], "snap": self._snapshot_editable()})
        if len(self._undo_stack) > self._undo_limit:
            self._undo_stack = self._undo_stack[-self._undo_limit :]
        self._redo_stack.clear()

    def create_backup_snapshot(self, reason: str = "auto") -> dict[str, Any] | None:
        if not self.db.db_path.is_file():
            return None
        bdir = self._backups_dir()
        bdir.mkdir(parents=True, exist_ok=True)
        clean_reason = re.sub(r"[^a-z0-9_-]+", "_", str(reason or "auto").lower()).strip("_")[:24] or "auto"
        stamp = time.strftime("%Y%m%d_%H%M%S")
        fname = f"snap_{stamp}_{clean_reason}.db"
        dest = bdir / fname
        idx = 1
        while dest.exists():
            fname = f"snap_{stamp}_{idx}_{clean_reason}.db"
            dest = bdir / fname
            idx += 1
        try:
            src_conn = sqlite3.connect(str(self.db.db_path))
            dst_conn = sqlite3.connect(str(dest))
            try:
                src_conn.backup(dst_conn)
            finally:
                dst_conn.close()
                src_conn.close()
        except Exception:
            return None

        # Keep at most 10 rolling snapshots
        snaps = sorted(
            [p for p in bdir.glob("snap_*.db") if p.is_file() and not p.is_symlink()],
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        for old in snaps[10:]:
            try:
                old.unlink()
            except OSError:
                pass
        stat = dest.stat()
        return {
            "filename": fname,
            "reason": clean_reason,
            "created_at": round(stat.st_mtime, 1),
            "size_bytes": stat.st_size,
        }

    def list_backup_snapshots(self) -> list[dict[str, Any]]:
        bdir = self._backups_dir()
        if not bdir.is_dir():
            return []
        out: list[dict[str, Any]] = []
        for p in sorted(
            [x for x in bdir.glob("snap_*.db") if x.is_file() and not x.is_symlink()],
            key=lambda x: x.stat().st_mtime,
            reverse=True,
        )[:10]:
            m = re.fullmatch(r"snap_[0-9_]+_([a-z0-9_-]+)\.db", p.name)
            reason = m.group(1) if m else "backup"
            st = p.stat()
            out.append(
                {
                    "filename": p.name,
                    "reason": reason,
                    "created_at": round(st.st_mtime, 1),
                    "size_bytes": st.st_size,
                }
            )
        return out

    def restore_backup_snapshot(self, filename: str) -> dict[str, Any]:
        fname = str(filename or "").strip()
        if not re.fullmatch(r"snap_[0-9_]+_[a-z0-9_-]+\.db", fname):
            return {"ok": False, "error": "Invalid backup filename."}
        bdir = self._backups_dir().resolve()
        src = (bdir / fname).resolve()
        if src.parent != bdir or not src.is_file() or src.is_symlink():
            return {"ok": False, "error": "Backup snapshot not found."}
        self.create_backup_snapshot("pre_restore")
        current_pin = str(self.state.get("settings", {}).get("dm_pin") or "1234")
        try:
            src_conn = sqlite3.connect(str(src))
            dst_conn = sqlite3.connect(str(self.db.db_path))
            try:
                src_conn.backup(dst_conn)
            finally:
                dst_conn.close()
                src_conn.close()
        except Exception as e:
            return {"ok": False, "error": f"Restore failed: {e}"}
        self.state = self._load_or_init(current_pin)
        self._undo_stack.clear()
        self._redo_stack.clear()
        return {"ok": True, "restored": fname}

    def _next_numbered_name_and_ring(
        self, map_id: str, base_name: str, faction: str, force_number: bool = False
    ) -> tuple[str, str | None]:
        clean = str(base_name or "Token").strip() or "Token"
        if faction == "player":
            return clean, None
        root = re.sub(r"\s+\d+$", "", clean).strip() or clean
        pat = re.compile(rf"^{re.escape(root)}(?:\s+(\d+))?$", re.IGNORECASE)
        matches = []
        used_nums: set[int] = set()
        used_rings: list[str] = []
        for t in self.state.get("tokens", []):
            if t.get("map_id") != map_id or t.get("faction") != faction:
                continue
            m = pat.match(str(t.get("name") or "").strip())
            if m:
                matches.append(t)
                if m.group(1):
                    used_nums.add(int(m.group(1)))
                else:
                    used_nums.add(1)
                if t.get("ring_color"):
                    used_rings.append(str(t["ring_color"]))
        if not matches and not force_number:
            return clean, None
        # Assign ring color to the first uncolored matching token so pairs stand out cleanly
        if matches and not matches[0].get("ring_color"):
            matches[0]["ring_color"] = TOKEN_RING_PALETTE[0]
            used_rings.append(TOKEN_RING_PALETTE[0])
        num = 1
        while num in used_nums:
            num += 1
        ring = TOKEN_RING_PALETTE[len(used_rings) % len(TOKEN_RING_PALETTE)]
        for c in TOKEN_RING_PALETTE:
            if c not in used_rings:
                ring = c
                break
        return f"{root} {num}"[:48], ring

    def _find_adjacent_spot(
        self, map_obj: dict[str, Any] | None, x: float, y: float, step: float = 64.0
    ) -> tuple[float, float]:
        mw = float(map_obj.get("width", 1400)) if map_obj else 1400.0
        mh = float(map_obj.get("height", 900)) if map_obj else 900.0
        mid = map_obj.get("id") if map_obj else None
        existing = [
            (float(t["x"]), float(t["y"]))
            for t in self.state.get("tokens", [])
            if t.get("map_id") == mid
        ]
        offsets = [
            (step, 0),
            (0, step),
            (step, step),
            (-step, 0),
            (0, -step),
            (-step, step),
            (step, -step),
            (-step, -step),
            (step * 2, 0),
            (0, step * 2),
            (-step * 2, 0),
            (0, -step * 2),
        ]
        for dx, dy in offsets:
            cx = max(24.0, min(mw - 24.0, x + dx))
            cy = max(24.0, min(mh - 24.0, y + dy))
            if all(math.hypot(cx - ex, cy - ey) > step * 0.45 for ex, ey in existing):
                return round(cx, 1), round(cy, 1)
        return round(max(24.0, min(mw - 24.0, x + step)), 1), round(max(24.0, min(mh - 24.0, y)), 1)

    def _load_or_init(self, dm_pin: str) -> dict[str, Any]:
        loaded = self.db.load_state()
        if loaded:
            self.create_backup_snapshot("startup")
            # Ensure newer keys exist if upgrading
            defaults = self._fresh_state(dm_pin)
            for k, v in defaults.items():
                if k not in loaded:
                    loaded[k] = v
            for k, v in defaults["settings"].items():
                if k not in loaded["settings"]:
                    loaded["settings"][k] = v
            for m in loaded.get("maps") or []:
                m.setdefault("camera_bookmarks", [])
            def_perms = default_permissions()
            for p in loaded.get("players") or []:
                perms = p.setdefault("permissions", {})
                for pk, pv in def_perms.items():
                    if pk not in perms:
                        perms[pk] = copy.deepcopy(pv)
            if dm_pin and dm_pin != "1234":
                loaded["settings"]["dm_pin"] = dm_pin
            self.db.save_state(loaded)
            return loaded

        fresh = self._fresh_state(dm_pin)
        self.db.save_state(fresh)
        return fresh

    def _fresh_state(self, dm_pin: str) -> dict[str, Any]:
        starter_map = make_starter_map()
        dungeon_map = make_dungeon_map()
        starter_tokens = [
            {
                "id": "tok_goblin_1",
                "map_id": starter_map["id"],
                "name": "Goblin Scout",
                "faction": "enemy",
                "owner_player_id": None,
                "size": "medium",
                "x": 928,
                "y": 320,
                "hp": 12,
                "max_hp": 12,
                "temp_hp": 0,
                "hidden": False,
                "conditions": [],
                "color": "#dc2626",
                "notes": "Scouting near the courtyard well.",
            },
            {
                "id": "tok_ogre_1",
                "map_id": starter_map["id"],
                "name": "Cave Ogre",
                "faction": "enemy",
                "owner_player_id": None,
                "size": "large",
                "x": 1088,
                "y": 448,
                "hp": 59,
                "max_hp": 59,
                "temp_hp": 0,
                "hidden": True,
                "conditions": [],
                "color": "#dc2626",
                "notes": "Hidden ambush enemy — click Reveal when ready.",
            },
            {
                "id": "tok_ally_1",
                "map_id": starter_map["id"],
                "name": "Captain Rowan",
                "faction": "ally",
                "owner_player_id": None,
                "size": "medium",
                "x": 672,
                "y": 448,
                "hp": 32,
                "max_hp": 32,
                "temp_hp": 0,
                "hidden": False,
                "conditions": [],
                "color": "#2563eb",
                "notes": "Friendly town guard captain.",
            },
        ]
        return {
            "settings": default_settings(dm_pin=dm_pin),
            "active_map_id": starter_map["id"],
            "maps": [starter_map, dungeon_map],
            "tokens": starter_tokens,
            "chests": default_starter_chests(),
            "players": [],
            "shared_inventories": default_shared_inventories(),
            "saved_rooms": default_saved_rooms(),
            "enemy_templates": default_enemy_templates(),
            "item_templates": default_item_templates(),
            "encounter_packs": default_encounter_packs(),
            "builder_encounters": [],
            "active_builder_combat": None,
            "aoe_templates": [],
            "dm_scratchpad": {"content": "", "updated_at": 0},
            "party_notepad": {"content": "", "updated_at": 0, "updated_by": ""},
            "saved_decorations": [],
            "handouts": default_handouts(),
            "active_spotlight": None,
            "shops": default_shops(),
            "roll_prompts": [],
            "presaved_updates": default_presaved_updates(),
            "dm_threads": [],
            "initiative": default_initiative(),
            "approvals": [],
            "rolls": [],
        }

    def populate_test_data(self) -> None:
        """Populate the campaign with 4 full demo characters, varied enemies, chests, Bag of Holding loot, and saved characters."""
        demo = build_demo_players_and_tokens()
        starter_map = make_starter_map()
        dungeon_map = make_dungeon_map()

        custom_maps = [m for m in self.state.get("maps", []) if m["id"] not in ("map_starter", "map_dungeon")]
        self.state["maps"] = [starter_map, dungeon_map] + custom_maps
        self.state["active_map_id"] = starter_map["id"]
        self.state["players"] = demo["players"]
        self.state["tokens"] = demo["tokens"]
        self.state["chests"] = default_starter_chests()
        self.state["shared_inventories"] = demo["shared_inventories"]
        self.state["saved_rooms"] = self.state.get("saved_rooms") or default_saved_rooms()
        self.state["enemy_templates"] = self.state.get("enemy_templates") or default_enemy_templates()
        self.state["item_templates"] = self.state.get("item_templates") or default_item_templates()
        self.state["encounter_packs"] = self.state.get("encounter_packs") or default_encounter_packs()
        self.state["handouts"] = self.state.get("handouts") or default_handouts()
        self.state["active_spotlight"] = None
        self.state["shops"] = self.state.get("shops") or default_shops()
        self.state["roll_prompts"] = []
        self.state["presaved_updates"] = self.state.get("presaved_updates") or default_presaved_updates()
        self.state["dm_threads"] = default_demo_threads(demo["players"])
        self.state["initiative"] = demo["initiative"]
        self.state["rolls"] = demo["rolls"]
        self.state["approvals"] = []
        self.state["settings"]["map_visible_to_players"] = True
        self.state["settings"]["freeze_all_tokens"] = False
        self.state["settings"]["initiative_enabled"] = True

        self.ensure_player_tokens_on_map(dungeon_map["id"])

        for p in demo["players"]:
            self.db.upsert_saved_character(
                sheet=p["sheet"],
                owner_name=p["name"],
                char_id=f"saved_{p['id']}",
            )
        self.save()

    def reset_campaign(self) -> None:
        """Reset back to a clean empty campaign while preserving the DM PIN."""
        pin = str(self.state["settings"].get("dm_pin", "1234"))
        self.state = self._fresh_state(dm_pin=pin)
        self.save()

    def save(self) -> None:
        self._state_rev += 1
        self.db.save_state(self.state)

    def flush_for_shutdown(self) -> None:
        """Persist latest in-memory campaign state and checkpoint SQLite WAL cleanly."""
        self.save()
        self.db.checkpoint_wal()

    # --- Helpers ---

    def find_player(self, player_id: str | None) -> dict[str, Any] | None:
        if not player_id:
            return None
        for p in self.state["players"]:
            if p["id"] == player_id:
                return p
        return None

    def find_map(self, map_id: str | None) -> dict[str, Any] | None:
        if not map_id:
            return None
        for m in self.state["maps"]:
            if m["id"] == map_id:
                return m
        return None

    def find_token(self, token_id: str | None) -> dict[str, Any] | None:
        if not token_id:
            return None
        for t in self.state["tokens"]:
            if t["id"] == token_id:
                return t
        return None

    def find_chest(self, chest_id: str | None) -> dict[str, Any] | None:
        if not chest_id:
            return None
        for ch in self.state.get("chests", []):
            if ch["id"] == chest_id:
                return ch
        return None

    def find_shared_inv(self, inv_id: str | None) -> dict[str, Any] | None:
        if not inv_id:
            return None
        for inv in self.state["shared_inventories"]:
            if inv["id"] == inv_id:
                return inv
        return None

    def is_encounter_builder(self, player_id: str | None) -> bool:
        if not player_id:
            return False
        p = self.find_player(player_id)
        if not p:
            return False
        return bool((p.get("permissions") or {}).get("is_encounter_builder", False))

    def is_active_encounter_builder_owner(self, player_id: str | None, map_id: str | None = None) -> bool:
        """True iff player_id is an Encounter Builder who created the currently active live combat encounter."""
        if not player_id or not self.is_encounter_builder(player_id):
            return False
        abc = self.state.get("active_builder_combat")
        if not isinstance(abc, dict):
            return False
        combat_map_id = abc.get("map_id")
        if not combat_map_id or self.state.get("active_map_id") != combat_map_id:
            return False
        if map_id is not None and map_id != combat_map_id:
            return False
        active_m = self.find_map(combat_map_id)
        if not active_m or active_m.get("map_kind") != "builder_encounter":
            return False
        return abc.get("owner_player_id") == player_id

    def find_builder_encounter(self, encounter_id: str | None) -> dict[str, Any] | None:
        if not encounter_id:
            return None
        for enc in self.state.get("builder_encounters", []):
            if enc["id"] == encounter_id:
                return enc
        return None

    def connected_player_ids(self) -> set[str]:
        return {
            c.player_id
            for c in self.connections
            if c.role == "player" and c.player_id is not None
        }

    def dm_connected_count(self) -> int:
        return sum(1 for c in self.connections if c.role == "dm")

    # --- Connection Management ---

    async def register_connection(self, conn: ClientConnection) -> None:
        self.connections.append(conn)
        self._state_rev += 1
        await self.broadcast_state()

    async def unregister_connection(self, conn: ClientConnection) -> None:
        conn._closed = True
        if conn in self.connections:
            self.connections.remove(conn)
        self._state_rev += 1
        ptr_key = conn.player_id if conn.player_id else ("dm" if conn.role == "dm" else None)
        if ptr_key and ptr_key in self.active_pointers:
            old = self.active_pointers.pop(ptr_key, None)
            if old:
                await self.broadcast_player_pointer({**old, "active": False, "pulse": False})
        await self.broadcast_state()

    async def _drop_dead_connections(self, dead: list[ClientConnection]) -> None:
        """Remove broken connections AND actively close their sockets so clients immediately reconnect."""
        unique: list[ClientConnection] = []
        seen: set[int] = set()
        for d in dead:
            if id(d) in seen:
                continue
            seen.add(id(d))
            unique.append(d)
            d._closed = True
            if d in self.connections:
                self.connections.remove(d)
        if not unique:
            return
        async def _close_one(c: ClientConnection) -> None:
            try:
                await asyncio.wait_for(c.ws.close(code=1011, reason="Sync lost"), timeout=1.0)
            except Exception:
                pass
        await asyncio.gather(*(_close_one(c) for c in unique), return_exceptions=True)

    async def send_to_conn(
        self,
        conn: ClientConnection,
        payload: dict[str, Any],
        timeout: float = 4.0,
    ) -> bool:
        if conn._closed:
            return False
        try:
            async with conn._send_lock:
                if conn._closed:
                    return False
                await asyncio.wait_for(conn.ws.send_json(payload), timeout=timeout)
            return True
        except Exception:
            return False

    async def _send_ephemeral_to_conn(
        self,
        conn: ClientConnection,
        payload: dict[str, Any],
        timeout: float = 2.0,
    ) -> str:
        """Returns 'ok', 'timeout' (skip without kicking on transient jitter), or 'dead'."""
        if conn._closed:
            return "dead"
        try:
            async with conn._send_lock:
                if conn._closed:
                    return "dead"
                await asyncio.wait_for(conn.ws.send_json(payload), timeout=timeout)
            return "ok"
        except asyncio.TimeoutError:
            return "timeout"
        except Exception:
            return "dead"

    async def send_state_to_conn(self, conn: ClientConnection, force: bool = False) -> bool:
        if conn._closed:
            return False
        view = self.build_view_for(
            role=conn.role,
            player_id=conn.player_id,
            preview_as_player_id=conn.preview_as_player_id,
            is_popout=conn.is_popout,
        )
        if conn.is_popout:
            sig = json.dumps(view, sort_keys=True, separators=(",", ":"))
            if not force and sig == conn._last_popout_state_sig:
                return True
            conn._last_popout_state_sig = sig
        rev = self._state_rev
        view["state_rev"] = rev
        view["app_version"] = APP_VERSION
        ok = await self.send_to_conn(conn, {"type": "state", "data": view}, timeout=5.0)
        if ok:
            conn._last_sent_rev = rev
        return ok

    async def send_toast(
        self,
        message: str,
        level: str = "info",
        target_role: str | None = None,
        target_player_id: str | None = None,
    ) -> None:
        targets = [
            conn
            for conn in list(self.connections)
            if not conn.is_popout
            and (not target_role or conn.role == target_role)
            and (not target_player_id or conn.player_id == target_player_id)
        ]
        if not targets:
            return
        payload = {"type": "toast", "message": message, "level": level}
        results = await asyncio.gather(
            *(self.send_to_conn(c, payload) for c in targets),
            return_exceptions=True,
        )
        dead = [c for c, res in zip(targets, results) if res is not True]
        if dead:
            await self._drop_dead_connections(dead)

    async def broadcast_ping(
        self, x: float, y: float, map_id: str, label: str, color: str, recenter: bool = False
    ) -> None:
        targets = list(self.connections)
        if not targets:
            return
        payload = {
            "type": "map_ping",
            "x": x,
            "y": y,
            "map_id": map_id,
            "label": label,
            "color": color,
            "recenter": bool(recenter),
        }
        results = await asyncio.gather(
            *(self.send_to_conn(c, payload) for c in targets),
            return_exceptions=True,
        )
        dead = [c for c, res in zip(targets, results) if res is not True]
        if dead:
            await self._drop_dead_connections(dead)

    async def broadcast_state(self) -> None:
        self._state_rev += 1
        if self._broadcast_lock.locked():
            self._broadcast_pending = True
            return
        async with self._broadcast_lock:
            while True:
                self._broadcast_pending = False
                targets = list(self.connections)
                if targets:
                    results = await asyncio.gather(
                        *(self.send_state_to_conn(c) for c in targets),
                        return_exceptions=True,
                    )
                    dead = [c for c, res in zip(targets, results) if res is not True]
                    if dead:
                        await self._drop_dead_connections(dead)
                if not self._broadcast_pending:
                    break

    async def broadcast_player_pointer(
        self,
        pointer: dict[str, Any],
        exclude_conn: ClientConnection | None = None,
    ) -> None:
        """Broadcast a lightweight live map pointer update to all connected clients (zero DB write)."""
        targets = [
            conn
            for conn in list(self.connections)
            if not (exclude_conn is not None and conn is exclude_conn)
        ]
        if not targets:
            return
        msg = {"type": "player_pointer", "pointer": pointer}
        results = await asyncio.gather(
            *(self._send_ephemeral_to_conn(c, msg, timeout=2.0) for c in targets),
            return_exceptions=True,
        )
        dead = [c for c, res in zip(targets, results) if res == "dead" or isinstance(res, Exception)]
        if dead:
            await self._drop_dead_connections(dead)

    async def broadcast_dm_viewport(self, viewport: dict[str, Any]) -> None:
        """Broadcast the DM's live camera viewport to players & player-preview clients (no full state flicker)."""
        targets = [
            conn
            for conn in list(self.connections)
            if not (conn.role == "dm" and not conn.preview_as_player_id)
        ]
        if not targets:
            return
        msg = {"type": "dm_viewport", "viewport": viewport}
        results = await asyncio.gather(
            *(self._send_ephemeral_to_conn(c, msg, timeout=2.0) for c in targets),
            return_exceptions=True,
        )
        dead = [c for c, res in zip(targets, results) if res == "dead" or isinstance(res, Exception)]
        if dead:
            await self._drop_dead_connections(dead)

    # --- Server-Side Visibility & No-Go Zone Filtering ---

    @staticmethod
    def _dist_point_to_segment(px: float, py: float, x1: float, y1: float, x2: float, y2: float) -> float:
        dx = x2 - x1
        dy = y2 - y1
        if dx == 0 and dy == 0:
            return math.hypot(px - x1, py - y1)
        t = max(0.0, min(1.0, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)))
        return math.hypot(px - (x1 + t * dx), py - (y1 + t * dy))

    def is_point_in_no_go_zone(self, m: dict[str, Any] | None, x: float, y: float) -> bool:
        """Evaluate ordered No-Go Zone strokes (rect, circle, path, erase) at world coordinates (x, y)."""
        if not m:
            return False
        strokes = m.get("no_go_strokes") or []
        if not strokes:
            return False
        blocked = False
        for st in strokes:
            shape = st.get("shape") or "rect"
            hit = False
            if shape == "rect":
                rx = float(st.get("x", 0))
                ry = float(st.get("y", 0))
                rw = float(st.get("w", 0))
                rh = float(st.get("h", 0))
                if rx <= x <= rx + rw and ry <= y <= ry + rh:
                    hit = True
            elif shape == "circle":
                cx = float(st.get("x", 0))
                cy = float(st.get("y", 0))
                cr = max(1.0, float(st.get("r", 32)))
                if math.hypot(x - cx, y - cy) <= cr:
                    hit = True
            elif shape == "path":
                pts = st.get("points") or []
                cr = max(4.0, float(st.get("r", 36)))
                if len(pts) == 1:
                    if math.hypot(x - float(pts[0][0]), y - float(pts[0][1])) <= cr:
                        hit = True
                else:
                    for i in range(len(pts) - 1):
                        d = self._dist_point_to_segment(
                            x, y,
                            float(pts[i][0]), float(pts[i][1]),
                            float(pts[i + 1][0]), float(pts[i + 1][1]),
                        )
                        if d <= cr:
                            hit = True
                            break
            if hit:
                blocked = (st.get("mode") != "erase")
        return blocked

    def _is_in_revealed_zone(self, active_map: dict[str, Any] | None, x: float, y: float) -> bool:
        if not active_map or not active_map.get("exploration_mode"):
            return True
        zones = active_map.get("zones") or []
        if not zones:
            return True
        for z in zones:
            if not z.get("revealed"):
                continue
            if z["x"] <= x <= z["x"] + z["w"] and z["y"] <= y <= z["y"] + z["h"]:
                return True
        return False

    def build_view_for(
        self,
        role: str,
        player_id: str | None = None,
        preview_as_player_id: str | None = None,
        is_popout: bool = False,
    ) -> dict[str, Any]:
        """Build a filtered snapshot tailored strictly to the viewer's role and DM permissions."""
        settings = copy.deepcopy(self.state["settings"])
        online_ids = self.connected_player_ids()

        effective_role = role
        effective_player_id = player_id
        is_preview = False
        if role == "dm" and preview_as_player_id:
            effective_role = "player"
            effective_player_id = preview_as_player_id
            is_preview = True

        popout_slim = bool(is_popout or effective_player_id == "__table_display__")
        saved_chars = [] if popout_slim else self.db.list_saved_characters()

        def _slim_players() -> list[dict[str, Any]]:
            return [
                {
                    "id": p["id"],
                    "name": p["name"],
                    "color": p["color"],
                    "connected": p["id"] in online_ids,
                    "sheet": {
                        "character_name": (p.get("sheet") or {}).get("character_name", ""),
                    },
                }
                for p in self.state["players"]
            ]

        # --- DM Full View ---
        if effective_role == "dm":
            if popout_slim:
                players_out = _slim_players()
                return {
                    "viewer": {
                        "role": "dm",
                        "player_id": None,
                        "is_preview": False,
                        "dm_online": self.dm_connected_count() > 0,
                    },
                    "settings": settings,
                    "active_map_id": self.state["active_map_id"],
                    "dm_viewport": copy.deepcopy(self.dm_viewport) if settings.get("master_control_active") else None,
                    "map_hidden": False,
                    "maps": copy.deepcopy(self.state["maps"]),
                    "tokens": copy.deepcopy(self.state["tokens"]),
                    "chests": copy.deepcopy(self.state.get("chests", [])),
                    "players": players_out,
                    "shared_inventories": [],
                    "saved_rooms": [],
                    "enemy_templates": [],
                    "item_templates": [],
                    "encounter_packs": [],
                    "builder_encounters": [],
                    "active_builder_combat": copy.deepcopy(self.state.get("active_builder_combat")),
                    "encounter_builder_backgrounds": [],
                    "aoe_templates": copy.deepcopy(self.state.get("aoe_templates", [])),
                    "handouts": [],
                    "active_spotlight": copy.deepcopy(self.state.get("active_spotlight")),
                    "shops": [],
                    "roll_prompts": [],
                    "presaved_updates": [],
                    "dm_threads": [],
                    "initiative": copy.deepcopy(self.state["initiative"]),
                    "approvals": [],
                    "rolls": [],
                    "saved_characters": [],
                }

            players_out = []
            for p in self.state["players"]:
                pc = copy.deepcopy(p)
                pc["connected"] = p["id"] in online_ids
                pc["passives"] = compute_sheet_passives(p.get("sheet") or {})
                pc.pop("session_token", None)
                players_out.append(pc)

            return {
                "viewer": {
                    "role": "dm",
                    "player_id": None,
                    "is_preview": False,
                    "dm_online": self.dm_connected_count() > 0,
                },
                "settings": settings,
                "active_map_id": self.state["active_map_id"],
                "dm_viewport": copy.deepcopy(self.dm_viewport) if settings.get("master_control_active") else None,
                "map_hidden": False,
                "maps": copy.deepcopy(self.state["maps"]),
                "tokens": copy.deepcopy(self.state["tokens"]),
                "chests": copy.deepcopy(self.state.get("chests", [])),
                "players": players_out,
                "shared_inventories": copy.deepcopy(self.state["shared_inventories"]),
                "saved_rooms": copy.deepcopy(self.state.get("saved_rooms", [])),
                "enemy_templates": copy.deepcopy(self.state.get("enemy_templates", [])),
                "item_templates": copy.deepcopy(self.state.get("item_templates", [])),
                "encounter_packs": copy.deepcopy(self.state.get("encounter_packs", [])),
                "builder_encounters": copy.deepcopy(self.state.get("builder_encounters", [])),
                "active_builder_combat": copy.deepcopy(self.state.get("active_builder_combat")),
                "encounter_builder_backgrounds": ENCOUNTER_BUILDER_BACKGROUNDS,
                "aoe_templates": copy.deepcopy(self.state.get("aoe_templates", [])),
                "dm_scratchpad": copy.deepcopy(self.state.get("dm_scratchpad") or {"content": "", "updated_at": 0}),
                "party_notepad": copy.deepcopy(self.state.get("party_notepad") or {"content": "", "updated_at": 0, "updated_by": ""}),
                "saved_decorations": copy.deepcopy(self.state.get("saved_decorations", [])),
                "backups": self.list_backup_snapshots(),
                "undo_count": len(self._undo_stack),
                "redo_count": len(self._redo_stack),
                "handouts": copy.deepcopy(self.state.get("handouts", [])),
                "active_spotlight": copy.deepcopy(self.state.get("active_spotlight")),
                "shops": copy.deepcopy(self.state.get("shops", [])),
                "roll_prompts": copy.deepcopy(self.state.get("roll_prompts", [])[-25:]),
                "presaved_updates": copy.deepcopy(self.state.get("presaved_updates", [])),
                "dm_threads": copy.deepcopy(self.state.get("dm_threads", [])),
                "initiative": copy.deepcopy(self.state["initiative"]),
                "approvals": copy.deepcopy(self.state["approvals"]),
                "rolls": copy.deepcopy(self.state["rolls"][-40:]),
                "saved_characters": saved_chars,
            }

        # --- Player Filtered View (also used for DM "Preview as Player") ---
        me = self.find_player(effective_player_id)
        my_perms = copy.deepcopy(me["permissions"]) if me else default_permissions()

        public_settings = copy.deepcopy(settings)
        public_settings.pop("dm_pin", None)

        map_visible = bool(settings.get("map_visible_to_players", True))
        master_control = bool(settings.get("master_control_active", False))
        active_map_id = self.state["active_map_id"]
        active_map = self.find_map(active_map_id) if map_visible else None

        def _filter_map_for_player(src: dict[str, Any]) -> dict[str, Any]:
            mc = copy.deepcopy(src)
            is_owner_on_this_map = bool(
                (not popout_slim) and self.is_active_encounter_builder_owner(effective_player_id, mc.get("id"))
            )
            if mc.get("zones"):
                mc["zones"] = [
                    {k: v for k, v in z.items() if k != "notes"}
                    for z in mc["zones"]
                    if z.get("revealed")
                ]
            if not is_owner_on_this_map:
                mc["markers"] = [
                    {k: v for k, v in mk.items() if k != "notes"}
                    for mk in (mc.get("markers") or [])
                    if not mk.get("hidden")
                ]
                mc["annotations"] = [
                    ann
                    for ann in (mc.get("annotations") or [])
                    if not ann.get("hidden")
                ]
            # Filter portals (interaction boxes, doors, hidden doors)
            filtered_portals = []
            for prt in (mc.get("portals") or []):
                if prt.get("hidden"):
                    continue
                if prt.get("kind") == "hidden_door" and not prt.get("opened") and not prt.get("discovered") and not prt.get("clue_visible", True):
                    continue
                pc = {k: v for k, v in prt.items() if k != "notes"}
                if pc.get("kind") == "hidden_door" and not pc.get("opened") and not pc.get("discovered"):
                    pc["label"] = "Suspicious Wall (?)"
                # Annotate whether target room is already unlocked for free player entry
                t_id = pc.get("target_map_id")
                t_map = self.find_map(t_id) if t_id else None
                if t_map:
                    pc["target_unlocked"] = bool(
                        t_map.get("map_kind") != "room" or t_map.get("player_unlocked", False)
                    ) and not bool(pc.get("locked", False)) and (
                        pc.get("kind") != "hidden_door" or bool(pc.get("opened", False))
                    )
                filtered_portals.append(pc)
            mc["portals"] = filtered_portals
            # Filter decorations (hide DM-only traps/props unless viewer is active encounter owner on active encounter map)
            if not is_owner_on_this_map:
                mc["decorations"] = [
                    dec
                    for dec in (mc.get("decorations") or [])
                    if not dec.get("hidden")
                ]
            mc.pop("no_go_redo", None)
            mc.pop("fog_redo", None)
            return mc

        is_eb = (not popout_slim) and bool(my_perms.get("is_encounter_builder", False))
        is_active_eb_owner = (not popout_slim) and self.is_active_encounter_builder_owner(effective_player_id)
        active_eb_map_id = (
            (self.state.get("active_builder_combat") or {}).get("map_id")
            if is_active_eb_owner
            else None
        )

        visible_map_objs: dict[str, dict[str, Any]] = {}
        if map_visible and active_map:
            visible_map_objs[active_map["id"]] = active_map
            if not is_eb:
                parent_id = active_map.get("parent_map_id")
                if parent_id and bool(settings.get("allow_player_big_map_view", True)):
                    parent_map = self.find_map(parent_id)
                    if parent_map:
                        visible_map_objs[parent_map["id"]] = parent_map
                # Include any unlocked rooms so players can freely enter & exit them after first DM approval
                for rm in self.state.get("maps", []):
                    if rm.get("map_kind") == "room" and rm.get("player_unlocked", False):
                        visible_map_objs[rm["id"]] = rm
                        r_parent = rm.get("parent_map_id")
                        if r_parent and bool(settings.get("allow_player_big_map_view", True)):
                            pm = self.find_map(r_parent)
                            if pm:
                                visible_map_objs[pm["id"]] = pm
            # When DM Master Control / Screen Mirror is active, ensure the mirrored DM map is available (still filtered with Player Fog of War!)
            if master_control and self.dm_viewport and self.dm_viewport.get("map_id"):
                dm_m = self.find_map(self.dm_viewport["map_id"])
                if dm_m:
                    visible_map_objs[dm_m["id"]] = dm_m
            maps_out = [_filter_map_for_player(m) for m in visible_map_objs.values()]
        else:
            maps_out = []

        # Filter tokens across all visible maps (hide hidden tokens & non-player tokens inside unrevealed zones)
        tokens_out = []
        if map_visible and visible_map_objs:
            enemy_hp_mode = settings.get("enemy_hp_visibility", "status")
            show_enemy_names = bool(settings.get("show_enemy_names", True))
            for t in self.state["tokens"]:
                t_map = visible_map_objs.get(t["map_id"])
                if not t_map:
                    continue
                is_owner_tok_map = bool(is_active_eb_owner and t["map_id"] == active_eb_map_id)
                if not is_owner_tok_map:
                    if t.get("hidden"):
                        continue
                    if t["faction"] != "player" and not self._is_in_revealed_zone(t_map, t["x"], t["y"]):
                        continue
                tc = copy.deepcopy(t)
                if is_owner_tok_map:
                    # Active Encounter Builder owner gets DM-like live token stats & controls on their own encounter map (no Fog)
                    raw_hp = int(t.get("hp") or 0)
                    raw_max = max(1, int(t.get("max_hp") or 1))
                    raw_temp = max(0, int(t.get("temp_hp") or 0))
                    tc["hp_status"] = hp_status_label(raw_hp, raw_max)
                    tc["hp_ratio"] = round(max(0.0, min(1.0, raw_hp / raw_max)), 3)
                    tc["temp_hp_ratio"] = round(max(0.0, min(1.0, raw_temp / raw_max)), 3) if raw_temp > 0 else 0.0
                    tc["can_move"] = not master_control
                    tokens_out.append(tc)
                    continue
                for secret_key in ("notes", "ac", "cr", "speed", "creature_type", "abilities", "attacks", "traits", "hp_bar_visible"):
                    tc.pop(secret_key, None)
                is_own_token = bool(effective_player_id and t.get("owner_player_id") == effective_player_id)
                if is_eb and (tc["faction"] == "enemy" or not is_own_token):
                    # Encounter Builder tracks locations only — NEVER expose stats/HP/status for enemies or other players!
                    if tc["faction"] == "enemy" and not show_enemy_names:
                        tc["name"] = "Unknown Foe"
                    tc["hp"] = None
                    tc["max_hp"] = None
                    tc["temp_hp"] = None
                    tc["hp_ratio"] = None
                    tc["temp_hp_ratio"] = None
                    tc["hp_status"] = None
                elif tc["faction"] == "enemy":
                    if not show_enemy_names:
                        tc["name"] = "Unknown Foe"
                    raw_hp = int(t.get("hp") or 0)
                    raw_max = max(1, int(t.get("max_hp") or 1))
                    raw_temp = max(0, int(t.get("temp_hp") or 0))
                    override = t.get("hp_bar_visible")
                    if override is False:
                        eff_mode = "hidden"
                    elif override is True:
                        eff_mode = "exact" if enemy_hp_mode == "exact" else "bar"
                    else:
                        eff_mode = enemy_hp_mode

                    if eff_mode == "hidden":
                        tc["hp"] = None
                        tc["max_hp"] = None
                        tc["temp_hp"] = None
                        tc["hp_ratio"] = None
                        tc["temp_hp_ratio"] = None
                        tc["hp_status"] = None
                    elif eff_mode == "status":
                        tc["hp_status"] = hp_status_label(raw_hp, raw_max)
                        tc["hp"] = None
                        tc["max_hp"] = None
                        tc["temp_hp"] = None
                        tc["hp_ratio"] = None
                        tc["temp_hp_ratio"] = None
                    elif eff_mode == "bar":
                        tc["hp_status"] = hp_status_label(raw_hp, raw_max)
                        tc["hp_ratio"] = round(max(0.0, min(1.0, raw_hp / raw_max)), 3)
                        tc["temp_hp_ratio"] = round(max(0.0, min(1.0, raw_temp / raw_max)), 3) if raw_temp > 0 else 0.0
                        tc["hp"] = None
                        tc["max_hp"] = None
                        tc["temp_hp"] = None
                    else:
                        tc["hp_status"] = hp_status_label(raw_hp, raw_max)
                        tc["hp_ratio"] = round(max(0.0, min(1.0, raw_hp / raw_max)), 3)
                        tc["temp_hp_ratio"] = round(max(0.0, min(1.0, raw_temp / raw_max)), 3) if raw_temp > 0 else 0.0
                else:
                    tc["hp_status"] = hp_status_label(
                        int(tc.get("hp") or 0), int(tc.get("max_hp") or 1)
                    )
                tc["can_move"] = (not master_control) and self.can_player_move_token(effective_player_id, t)
                tokens_out.append(tc)

        # Filter chests/props across visible maps & revealed rooms
        chests_out = []
        if map_visible and visible_map_objs:
            for ch in self.state.get("chests", []):
                c_map = visible_map_objs.get(ch["map_id"])
                if not c_map:
                    continue
                is_owner_ch_map = bool(is_active_eb_owner and ch["map_id"] == active_eb_map_id)
                if not is_owner_ch_map:
                    if ch.get("hidden"):
                        continue
                    if not self._is_in_revealed_zone(c_map, ch["x"], ch["y"]):
                        continue
                chc = copy.deepcopy(ch)
                if not is_owner_ch_map:
                    chc.pop("notes", None)
                    if chc.get("locked") and not chc.get("opened"):
                        chc["items"] = []
                    else:
                        for it in chc.get("items", []):
                            if it.get("unidentified"):
                                it["description"] = "Unidentified item — ask your DM."
                chests_out.append(chc)

        # Filter players & sheets (slimmed for pop-out TV displays & Encounter Builder privacy)
        if popout_slim:
            players_out = _slim_players()
            shared_out = []
        else:
            can_see_others = is_active_eb_owner or (
                (not is_eb) and bool(
                    settings.get("allow_players_view_other_sheets", True)
                    and my_perms.get("can_view_other_sheets", True)
                )
            )
            players_out = []
            for p in self.state["players"]:
                is_self = p["id"] == effective_player_id
                if is_self or can_see_others:
                    pc = copy.deepcopy(p)
                    pc["connected"] = p["id"] in online_ids
                    pc.pop("session_token", None)
                    if is_active_eb_owner:
                        pc["is_readonly"] = False
                    elif not is_self:
                        # Hide other players' personal notes? Keep sheet readable as teammates
                        pc["is_readonly"] = True
                    else:
                        pc["is_readonly"] = not bool(my_perms.get("can_edit_sheet", True))
                    players_out.append(pc)
                elif is_eb:
                    players_out.append(
                        {
                            "id": p["id"],
                            "name": p["name"],
                            "color": p["color"],
                            "connected": p["id"] in online_ids,
                            "sheet_hidden": True,
                            "sheet": {
                                "character_name": p["sheet"].get("character_name", p["name"]),
                            },
                        }
                    )
                else:
                    players_out.append(
                        {
                            "id": p["id"],
                            "name": p["name"],
                            "color": p["color"],
                            "connected": p["id"] in online_ids,
                            "sheet_hidden": True,
                            "sheet": {
                                "character_name": p["sheet"].get("character_name", p["name"]),
                                "class_name": p["sheet"].get("class_name", ""),
                                "level": p["sheet"].get("level", 1),
                            },
                        }
                    )

            # Filter shared inventories
            shared_out = []
            if my_perms.get("can_access_shared_inventory", True):
                for inv in self.state["shared_inventories"]:
                    if not inv.get("visible_to_players", True):
                        continue
                    ic = copy.deepcopy(inv)
                    filtered_items = []
                    for item in ic.get("items", []):
                        if item.get("hidden"):
                            continue
                        itc = copy.deepcopy(item)
                        if itc.get("unidentified"):
                            itc["description"] = "Unidentified item — ask your DM to inspect."
                            itc["rarity"] = "Unknown"
                        filtered_items.append(itc)
                    ic["items"] = filtered_items
                    shared_out.append(ic)

        # Filter initiative
        init_raw = self.state["initiative"]
        init_entries = []
        visible_active_id = None
        if init_raw.get("entries"):
            idx = init_raw.get("active_index", 0)
            if 0 <= idx < len(init_raw["entries"]):
                visible_active_id = init_raw["entries"][idx]["id"]
        for entry in init_raw.get("entries", []):
            if entry.get("hidden"):
                continue
            ec = copy.deepcopy(entry)
            if ec.get("faction") == "enemy" and not settings.get("show_enemy_names", True):
                ec["name"] = "Unknown Foe"
            init_entries.append(ec)

        if popout_slim:
            my_approvals = []
            public_rolls = []
            my_threads = []
            prompts_out = []
            handouts_out = []
            shops_out = []
        else:
            # Filter pending approvals to only this player's own requests
            my_approvals = [
                copy.deepcopy(a)
                for a in self.state["approvals"]
                if a.get("player_id") == effective_player_id
            ]

            # Filter rolls (strip secret DM rolls)
            public_rolls = [
                copy.deepcopy(r)
                for r in self.state["rolls"][-40:]
                if not r.get("secret_dm")
            ]

            # Filter DM-initiated secret message threads strictly to threads this player belongs to
            my_threads = []
            if effective_player_id:
                for thr in self.state.get("dm_threads", []):
                    members = thr.get("member_player_ids") or []
                    if effective_player_id not in members:
                        continue
                    tc = copy.deepcopy(thr)
                    rmode = tc.get("reply_mode", "dm_only")
                    allowed_ids = tc.get("reply_allowed_player_ids") or []
                    can_reply = (
                        not bool(tc.get("closed", False))
                        and (
                            rmode == "all_members"
                            or (rmode == "selected" and effective_player_id in allowed_ids)
                        )
                    )
                    tc["can_reply"] = can_reply
                    my_threads.append(tc)

            # Filter Group Roll Prompts for player (NEVER leak hidden DC or blind roll results!)
            prompts_out = []
            for pr in self.state.get("roll_prompts", [])[-15:]:
                targets = pr.get("target_player_ids") or []
                if targets and effective_player_id not in targets:
                    continue
                pc_pr = {
                    "id": pr["id"],
                    "kind": pr.get("kind", "skill"),
                    "key": pr.get("key", "perception"),
                    "label": pr.get("label", "Check"),
                    "blind": bool(pr.get("blind", False)),
                    "note": pr.get("note", ""),
                    "target_player_ids": list(targets),
                    "active": bool(pr.get("active", True)),
                    "created_at": pr.get("created_at"),
                    "responses": {},
                }
                for pid_k, resp in (pr.get("responses") or {}).items():
                    if pr.get("blind"):
                        pc_pr["responses"][pid_k] = {
                            "player_id": pid_k,
                            "player_name": resp.get("player_name", ""),
                            "responded": True,
                            "blind": True,
                            "timestamp": resp.get("timestamp"),
                        }
                    else:
                        pc_pr["responses"][pid_k] = {
                            "player_id": pid_k,
                            "player_name": resp.get("player_name", ""),
                            "responded": True,
                            "blind": False,
                            "source": resp.get("source", "digital"),
                            "total": resp.get("total"),
                            "details": resp.get("details", ""),
                            "timestamp": resp.get("timestamp"),
                        }
                prompts_out.append(pc_pr)

            # Filter Handouts & Party Codex strictly by visibility and strip dm_notes
            handouts_out = []
            for h in self.state.get("handouts", []):
                vis = h.get("visibility", "hidden")
                vis_ids = h.get("visible_player_ids") or []
                is_visible = vis == "all" or (vis == "selected" and effective_player_id in vis_ids)
                if not is_visible:
                    continue
                hc = copy.deepcopy(h)
                hc.pop("dm_notes", None)
                handouts_out.append(hc)

            # Filter Merchant Shops (players only see currently open shops)
            shops_out = []
            for sh in self.state.get("shops", []):
                if not sh.get("is_open", False):
                    continue
                shc = copy.deepcopy(sh)
                filtered_stock = []
                for st in shc.get("stock", []):
                    if st.get("hidden"):
                        continue
                    stc = copy.deepcopy(st)
                    if stc.get("unidentified"):
                        stc["description"] = "Mysterious item — inspect with the merchant or DM."
                        stc["rarity"] = "Unknown"
                    filtered_stock.append(stc)
                shc["stock"] = filtered_stock
                shops_out.append(shc)

        # Filter Active Scene Spotlight (supports Pop-Out TV __table_display__ as well as players)
        spotlight_out = None
        raw_spot = self.state.get("active_spotlight")
        if isinstance(raw_spot, dict):
            s_target = raw_spot.get("target", "all")
            s_pids = raw_spot.get("target_player_ids") or []
            if effective_player_id == "__table_display__":
                if s_target in ("all", "tv_only"):
                    spotlight_out = copy.deepcopy(raw_spot)
            elif s_target == "all" or (s_target == "selected" and effective_player_id in s_pids):
                spotlight_out = copy.deepcopy(raw_spot)

        return {
            "viewer": {
                "role": "player",
                "actual_role": role,
                "player_id": effective_player_id,
                "is_preview": is_preview,
                "permissions": my_perms,
                "is_active_encounter_owner": is_active_eb_owner,
                "dm_online": self.dm_connected_count() > 0,
            },
            "settings": public_settings,
            "active_map_id": active_map_id if map_visible else None,
            "dm_viewport": copy.deepcopy(self.dm_viewport) if master_control else None,
            "map_hidden": not map_visible,
            "maps": maps_out,
            "tokens": tokens_out,
            "chests": chests_out,
            "players": players_out,
            "shared_inventories": shared_out,
            "builder_encounters": (
                [
                    copy.deepcopy(e)
                    for e in self.state.get("builder_encounters", [])
                    if e.get("owner_player_id") == effective_player_id
                ]
                if is_eb
                else []
            ),
            "active_builder_combat": copy.deepcopy(self.state.get("active_builder_combat")),
            "encounter_builder_backgrounds": ENCOUNTER_BUILDER_BACKGROUNDS if is_eb else [],
            "aoe_templates": [
                copy.deepcopy(a)
                for a in self.state.get("aoe_templates", [])
                if a.get("map_id") in {m["id"] for m in maps_out}
            ] if map_visible else [],
            "party_notepad": (
                {"content": "", "updated_at": 0, "updated_by": ""}
                if popout_slim
                else copy.deepcopy(self.state.get("party_notepad") or {"content": "", "updated_at": 0, "updated_by": ""})
            ),
            "dm_threads": my_threads,
            "roll_prompts": prompts_out,
            "handouts": handouts_out,
            "active_spotlight": spotlight_out,
            "shops": shops_out,
            "initiative": {
                "round": init_raw.get("round", 1),
                "active_entry_id": visible_active_id,
                "entries": init_entries,
            },
            "approvals": my_approvals,
            "rolls": public_rolls,
            "saved_characters": saved_chars,
        }

    # --- Permission Helpers ---

    def can_player_move_token(self, player_id: str | None, token: dict[str, Any]) -> bool:
        if not player_id:
            return False
        if self.state["settings"].get("master_control_active", False):
            return False
        if self.state["settings"].get("pointer_mode_active", False):
            return False
        if self.state["settings"].get("freeze_all_tokens", False):
            return False
        player = self.find_player(player_id)
        if not player:
            return False
        perms = player.get("permissions") or default_permissions()
        if perms.get("is_encounter_builder", False):
            return True
        if token.get("owner_player_id") == player_id and perms.get("can_move_own_token", True):
            return True
        if token["id"] in (perms.get("controlled_token_ids") or []):
            return True
        if perms.get("can_move_other_tokens", False) and token.get("faction") in ("player", "ally"):
            return True
        return False

    # --- Player Join / Seat Management ---

    def join_or_create_player(
        self,
        player_name: str,
        character_name: str | None = None,
        saved_character_id: str | None = None,
        existing_player_id: str | None = None,
    ) -> dict[str, Any]:
        if existing_player_id:
            existing = self.find_player(existing_player_id)
            if not existing:
                raise ValueError("Selected player seat no longer exists")
            return existing

        max_players = int(self.state["settings"].get("max_players", 10))
        if len(self.state["players"]) >= max_players:
            raise ValueError(
                f"Table is full ({max_players} players). Ask the DM to free a seat or raise the limit."
            )

        clean_name = player_name.strip() or f"Player {len(self.state['players']) + 1}"
        char_name = (character_name or "").strip() or clean_name

        sheet = default_character_sheet(character_name=char_name, player_name=clean_name)
        if saved_character_id:
            saved = self.db.get_saved_character(saved_character_id)
            if saved:
                sheet = clamp_basic_sheet_rules(copy.deepcopy(saved["sheet"]))
                sheet["player_name"] = clean_name
                char_name = sheet.get("character_name") or char_name

        idx = len(self.state["players"])
        color = PLAYER_COLORS[idx % len(PLAYER_COLORS)]
        pid = new_id("plr")
        session_token = new_id("sess")

        player = {
            "id": pid,
            "name": clean_name,
            "color": color,
            "session_token": session_token,
            "permissions": default_permissions(),
            "sheet": sheet,
        }
        self.state["players"].append(player)

        # Spawn a default player token on the active map
        active_map = self.find_map(self.state["active_map_id"])
        if active_map:
            grid = int(active_map.get("grid_size") or 80)
            spawn_x = int(grid * (2.5 + (idx % 4)))
            spawn_y = int(grid * (3.5 + (idx // 4)))
            self.state["tokens"].append(
                {
                    "id": new_id("tok"),
                    "map_id": active_map["id"],
                    "name": sheet.get("character_name") or clean_name,
                    "faction": "player",
                    "owner_player_id": pid,
                    "size": "medium",
                    "x": min(active_map["width"] - grid, spawn_x),
                    "y": min(active_map["height"] - grid, spawn_y),
                    "hp": sheet["hp"],
                    "max_hp": sheet["max_hp"],
                    "temp_hp": sheet["temp_hp"],
                    "hidden": False,
                    "conditions": list(sheet.get("conditions") or []),
                    "color": color,
                    "notes": "",
                }
            )

        self.save()
        return player

    def ensure_player_tokens_on_map(self, map_id: str) -> None:
        """Ensure every player has a token on the specified map when switching/creating maps."""
        target_map = self.find_map(map_id)
        if not target_map:
            return
        grid = int(target_map.get("grid_size") or 80)
        width = int(target_map.get("width") or 1344)
        height = int(target_map.get("height") or 756)

        occupied = [
            (float(t["x"]), float(t["y"]))
            for t in self.state["tokens"]
            if t["map_id"] == map_id
        ]

        for idx, p in enumerate(self.state["players"]):
            exists = any(
                t["map_id"] == map_id and t.get("owner_player_id") == p["id"]
                for t in self.state["tokens"]
            )
            if not exists:
                sheet = p["sheet"]
                # Spawn party cleanly in the southern entry gallery away from north-half ambush enemies
                x = min(width - grid * 2, int(grid * (2.6 + (idx % 5) * 2.4)))
                y = max(grid * 2, int(height - grid * (1.8 + (idx // 5) * 1.6)))
                # Nudge horizontally if another token occupies nearly the same spot
                for _ in range(8):
                    if any(abs(ox - x) < grid * 0.9 and abs(oy - y) < grid * 0.9 for ox, oy in occupied):
                        x = int(min(width - grid * 1.5, x + grid * 1.25))
                    else:
                        break
                occupied.append((float(x), float(y)))
                self.state["tokens"].append(
                    {
                        "id": new_id("tok"),
                        "map_id": map_id,
                        "name": sheet.get("character_name") or p["name"],
                        "faction": "player",
                        "owner_player_id": p["id"],
                        "size": "medium",
                        "x": x,
                        "y": y,
                        "hp": sheet["hp"],
                        "max_hp": sheet["max_hp"],
                        "temp_hp": sheet["temp_hp"],
                        "hidden": False,
                        "conditions": list(sheet.get("conditions") or []),
                        "color": p["color"],
                        "notes": "",
                    }
                )

    def sync_player_sheet_to_tokens(self, player: dict[str, Any]) -> None:
        sheet = player["sheet"]
        for t in self.state["tokens"]:
            if t.get("owner_player_id") == player["id"]:
                t["name"] = sheet.get("character_name") or player["name"]
                t["hp"] = sheet["hp"]
                t["max_hp"] = sheet["max_hp"]
                t["temp_hp"] = sheet["temp_hp"]
                t["conditions"] = list(sheet.get("conditions") or [])
        for entry in self.state["initiative"].get("entries", []):
            if entry.get("player_id") == player["id"]:
                entry["name"] = sheet.get("character_name") or player["name"]

    def sync_token_hp_to_player(self, token: dict[str, Any]) -> None:
        owner_id = token.get("owner_player_id")
        if not owner_id:
            return
        player = self.find_player(owner_id)
        if not player:
            return
        if token.get("hp") is not None:
            player["sheet"]["hp"] = max(0, int(token["hp"]))
        if token.get("max_hp") is not None:
            player["sheet"]["max_hp"] = max(1, int(token["max_hp"]))
        if token.get("temp_hp") is not None:
            player["sheet"]["temp_hp"] = max(0, int(token["temp_hp"]))
        if token.get("conditions") is not None:
            player["sheet"]["conditions"] = list(token["conditions"])

    # --- Action Dispatcher ---

    async def handle_action(
        self,
        conn: ClientConnection,
        action: str,
        payload: dict[str, Any],
        bypass_permissions: bool = False,
        override_role: str | None = None,
        override_player_id: str | None = None,
    ) -> dict[str, Any]:
        """Process a client action with server-side validation, persistence, and broadcast."""
        async with self._lock:
            role = override_role or conn.role
            player_id = override_player_id if override_player_id is not None else conn.player_id
            is_dm = role == "dm" or bypass_permissions
            is_active_eb_owner = (not is_dm) and self.is_active_encounter_builder_owner(player_id)
            active_combat_map_id = (
                (self.state.get("active_builder_combat") or {}).get("map_id")
                if is_active_eb_owner
                else None
            )

            def can_manage_map(target_map_id: str | None) -> bool:
                if is_dm:
                    return True
                return bool(is_active_eb_owner and target_map_id and target_map_id == active_combat_map_id)

            if is_dm and action in (
                "add_chest",
                "delete_chest",
                "add_map_decoration",
                "update_map_decoration",
                "delete_map_decoration",
                "add_map_marker",
                "update_map_marker",
                "delete_map_marker",
                "add_map_annotation",
                "delete_map_annotation",
                "add_map_zone",
                "delete_map_zone",
                "add_map_portal",
                "delete_map_portal",
            ):
                self._push_undo(action.replace("_", " ").title())

            # --- Preview as Player (DM only) ---
            if action == "set_preview_mode":
                if conn.role != "dm":
                    return {"ok": False, "error": "Only the DM can toggle preview mode."}
                conn.preview_as_player_id = payload.get("player_id") or None
                conn._last_popout_state_sig = None
                self._state_rev += 1
                await self.send_state_to_conn(conn, force=True)
                return {"ok": True}

            # --- DM Live Viewport Mirror Sync (DM only, lightweight — no full state flicker!) ---
            if action == "dm_viewport_sync":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can broadcast screen mirror viewport."}
                vp_map_id = str(payload.get("map_id") or self.state["active_map_id"])
                prev_map_id = (self.dm_viewport or {}).get("map_id")
                self.dm_viewport = {
                    "map_id": vp_map_id,
                    "cx": round(float(payload.get("cx", 0)), 1),
                    "cy": round(float(payload.get("cy", 0)), 1),
                    "zoom": max(0.15, min(4.0, round(float(payload.get("zoom", 1.0)), 4))),
                    "ts": now_ts(),
                }
                if self.state["settings"].get("master_control_active", False):
                    if prev_map_id != vp_map_id:
                        await self.broadcast_state()
                    await self.broadcast_dm_viewport(self.dm_viewport)
                return {"ok": True}

            # --- Live Map Pointer (Pointer Mode — ultra-lightweight ephemeral broadcast, zero DB writes) ---
            if action == "player_pointer":
                ptr_mode = bool(self.state["settings"].get("pointer_mode_active", False))
                if not is_dm and not ptr_mode:
                    return {"ok": False, "error": "Pointer Mode is currently off."}
                if not is_dm and self.state["settings"].get("master_control_active", False):
                    return {"ok": False, "error": "DM Master Control is active."}
                ptr_map_id = str(payload.get("map_id") or self.state["active_map_id"])
                active = bool(payload.get("active", True))
                pulse = bool(payload.get("pulse", False))
                try:
                    px = round(float(payload.get("x", 0)), 1)
                    py = round(float(payload.get("y", 0)), 1)
                except (TypeError, ValueError):
                    return {"ok": False, "error": "Invalid pointer coordinates."}
                try:
                    seq = max(0, int(payload.get("seq") or 0))
                except (TypeError, ValueError):
                    seq = 0

                if is_dm and not conn.preview_as_player_id:
                    ptr_key = "dm"
                    label = "DM"
                    color = "#f59e0b"
                else:
                    eff_pid = conn.preview_as_player_id if (is_dm and conn.preview_as_player_id) else player_id
                    p = self.find_player(eff_pid)
                    ptr_key = str(eff_pid or "player")
                    label = (
                        (p["sheet"].get("character_name") or p["name"])
                        if p
                        else "Player"
                    )
                    color = p["color"] if p else "#3b82f6"

                if active and seq > 0:
                    prev_ptr = self.active_pointers.get(ptr_key)
                    if prev_ptr and int(prev_ptr.get("seq") or 0) > seq:
                        return {"ok": True}

                ptr_obj = {
                    "id": ptr_key,
                    "map_id": ptr_map_id,
                    "x": px,
                    "y": py,
                    "label": str(label)[:40],
                    "color": str(color)[:24],
                    "active": active,
                    "pulse": pulse,
                    "seq": seq,
                    "ts": now_ts(),
                }
                if active:
                    self.active_pointers[ptr_key] = ptr_obj
                else:
                    self.active_pointers.pop(ptr_key, None)
                await self.broadcast_player_pointer(ptr_obj, exclude_conn=conn)
                return {"ok": True}

            # --- Master Control Lockout (locks all player controls while mirroring DM screen) ---
            if not is_dm and self.state["settings"].get("master_control_active", False):
                return {
                    "ok": False,
                    "error": "DM Master Control is active — your screen is mirroring the DM and controls are locked.",
                }

            # --- Pointer Mode Lockout (players can ONLY see the map and point; Encounter Builders may break out for builder_* actions; DM stays 100% unlocked!) ---
            if not is_dm and self.state["settings"].get("pointer_mode_active", False):
                if not (self.is_encounter_builder(player_id) and action.startswith("builder_")):
                    return {
                        "ok": False,
                        "error": "Pointer Mode is active — only pointing on the map is enabled.",
                    }

            # --- Map Ping ---
            if action == "map_ping":
                x = float(payload.get("x", 0))
                y = float(payload.get("y", 0))
                map_id = str(payload.get("map_id") or self.state["active_map_id"])
                recenter = bool(can_manage_map(map_id) and payload.get("recenter", False))
                if is_dm:
                    label = "DM"
                    color = "#d97706"
                else:
                    p = self.find_player(player_id)
                    label = p["sheet"].get("character_name") if p else "Player"
                    color = p["color"] if p else "#2563eb"
                await self.broadcast_ping(x, y, map_id, label, color, recenter=recenter)
                return {"ok": True, "recenter": recenter}

            # --- Settings (DM only) ---
            if action == "update_settings":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can change campaign settings."}
                if "dm_pin" in payload:
                    try:
                        payload = dict(payload)
                        payload["dm_pin"] = validate_dm_pin(payload["dm_pin"])
                    except ValueError as exc:
                        return {"ok": False, "error": str(exc)}
                prev_ptr_mode = bool(self.state["settings"].get("pointer_mode_active", False))
                for key, val in payload.items():
                    if key in self.state["settings"]:
                        self.state["settings"][key] = val
                if prev_ptr_mode and not bool(self.state["settings"].get("pointer_mode_active", False)):
                    for old in list(self.active_pointers.values()):
                        await self.broadcast_player_pointer({**old, "active": False, "pulse": False})
                    self.active_pointers.clear()
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            # --- Player Permissions & Seat Controls (DM only) ---
            if action == "update_player_permissions":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can edit player permissions."}
                target = self.find_player(payload.get("player_id"))
                if not target:
                    return {"ok": False, "error": "Player not found."}
                perms = payload.get("permissions") or {}
                allowed_perm_keys = default_permissions()
                target_perms = target.setdefault("permissions", default_permissions())
                for k, v in perms.items():
                    if k in allowed_perm_keys:
                        target_perms[k] = v
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "remove_player":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can remove a player seat."}
                pid = payload.get("player_id")
                self.state["players"] = [p for p in self.state["players"] if p["id"] != pid]
                self.state["tokens"] = [
                    t for t in self.state["tokens"] if t.get("owner_player_id") != pid
                ]
                self.state["initiative"]["entries"] = [
                    e for e in self.state["initiative"]["entries"] if e.get("player_id") != pid
                ]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "dm_add_player":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can pre-create a player seat."}
                try:
                    self.join_or_create_player(
                        player_name=str(payload.get("name") or "Player"),
                        character_name=payload.get("character_name"),
                        saved_character_id=payload.get("saved_character_id"),
                    )
                except ValueError as e:
                    return {"ok": False, "error": str(e)}
                await self.broadcast_state()
                return {"ok": True}

            # --- Map Actions (DM only) ---
            if action == "select_map":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can switch maps."}
                mid = payload.get("map_id")
                if not self.find_map(mid):
                    return {"ok": False, "error": "Map not found."}
                self.state["active_map_id"] = mid
                self.ensure_player_tokens_on_map(mid)
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "update_map":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can edit map settings."}
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                self._push_undo(f"Update map: {m.get('name', 'Map')}")
                old_w = float(m.get("width") or 1)
                old_h = float(m.get("height") or 1)
                allowed_fields = (
                    "name",
                    "map_kind",
                    "parent_map_id",
                    "width",
                    "height",
                    "grid_enabled",
                    "grid_size",
                    "grid_offset_x",
                    "grid_offset_y",
                    "grid_opacity",
                    "snap_to_grid",
                    "fog_enabled",
                    "fog_default_hidden",
                    "fog_texture_opacity",
                    "exploration_mode",
                    "player_unlocked",
                    "no_go_visible_to_players",
                )
                for f in allowed_fields:
                    if f in payload:
                        if f == "fog_texture_opacity":
                            m[f] = max(0.0, min(1.0, round(float(payload[f]), 2)))
                        elif f in ("width", "height"):
                            m[f] = max(320 if f == "width" else 240, min(12000, int(payload[f])))
                        elif f == "grid_size":
                            m[f] = max(8.0, min(512.0, round(float(payload[f]), 2)))
                        elif f in ("grid_offset_x", "grid_offset_y"):
                            m[f] = max(-512.0, min(512.0, round(float(payload[f]), 2)))
                        elif f == "grid_opacity":
                            m[f] = max(0.05, min(0.95, round(float(payload[f]), 2)))
                        elif f == "map_kind":
                            m[f] = "room" if payload[f] == "room" else "world"
                        elif f in ("player_unlocked", "no_go_visible_to_players", "grid_enabled", "snap_to_grid", "fog_enabled", "fog_default_hidden", "exploration_mode"):
                            m[f] = bool(payload[f])
                        else:
                            m[f] = payload[f]
                new_w = float(m.get("width") or old_w)
                new_h = float(m.get("height") or old_h)
                if payload.get("scale_objects") and old_w > 0 and old_h > 0 and (new_w != old_w or new_h != old_h):
                    sx = new_w / old_w
                    sy = new_h / old_h
                    mid = m["id"]
                    for tok in self.state.get("tokens", []):
                        if tok.get("map_id") == mid:
                            tok["x"] = round(float(tok["x"]) * sx, 1)
                            tok["y"] = round(float(tok["y"]) * sy, 1)
                    for ch in self.state.get("chests", []):
                        if ch.get("map_id") == mid:
                            ch["x"] = round(float(ch["x"]) * sx, 1)
                            ch["y"] = round(float(ch["y"]) * sy, 1)
                    for dec in m.get("decorations") or []:
                        dec["x"] = round(float(dec["x"]) * sx, 1)
                        dec["y"] = round(float(dec["y"]) * sy, 1)
                    for mk in m.get("markers") or []:
                        mk["x"] = round(float(mk["x"]) * sx, 1)
                        mk["y"] = round(float(mk["y"]) * sy, 1)
                    for z in m.get("zones") or []:
                        z["x"] = round(float(z["x"]) * sx, 1)
                        z["y"] = round(float(z["y"]) * sy, 1)
                        z["w"] = round(float(z["w"]) * sx, 1)
                        z["h"] = round(float(z["h"]) * sy, 1)
                    for prt in m.get("portals") or []:
                        prt["x"] = round(float(prt["x"]) * sx, 1)
                        prt["y"] = round(float(prt["y"]) * sy, 1)
                        if "w" in prt and prt["w"] is not None:
                            prt["w"] = round(float(prt["w"]) * sx, 1)
                        if "h" in prt and prt["h"] is not None:
                            prt["h"] = round(float(prt["h"]) * sy, 1)
                    for ann in m.get("annotations") or []:
                        if "x" in ann:
                            ann["x"] = round(float(ann["x"]) * sx, 1)
                        if "y" in ann:
                            ann["y"] = round(float(ann["y"]) * sy, 1)
                        if "x2" in ann:
                            ann["x2"] = round(float(ann["x2"]) * sx, 1)
                        if "y2" in ann:
                            ann["y2"] = round(float(ann["y2"]) * sy, 1)
                    for aoe in self.state.get("aoe_templates", []):
                        if aoe.get("map_id") == mid:
                            aoe["x"] = round(float(aoe["x"]) * sx, 1)
                            aoe["y"] = round(float(aoe["y"]) * sy, 1)
                            if "tx" in aoe and aoe["tx"] is not None:
                                aoe["tx"] = round(float(aoe["tx"]) * sx, 1)
                            if "ty" in aoe and aoe["ty"] is not None:
                                aoe["ty"] = round(float(aoe["ty"]) * sy, 1)
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "set_room_lock":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can lock or unlock rooms."}
                m = self.find_map(payload.get("map_id"))
                if not m:
                    return {"ok": False, "error": "Room not found."}
                locked = bool(payload.get("locked", True))
                m["player_unlocked"] = not locked
                # Keep portals pointing to this room consistent with lock state when re-locking/unlocking
                for other_m in self.state.get("maps", []):
                    for prt in other_m.get("portals") or []:
                        if prt.get("target_map_id") == m["id"]:
                            if locked:
                                prt["locked"] = True
                            else:
                                prt["locked"] = False
                                if prt.get("kind") == "hidden_door":
                                    prt["opened"] = True
                                    prt["discovered"] = True
                self.save()
                await self.broadcast_state()
                return {"ok": True, "map_id": m["id"], "player_unlocked": m["player_unlocked"]}

            if action == "no_go_stroke":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can edit No-Go Zones."}
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                op = str(payload.get("op") or "stroke")
                if op == "clear":
                    m["no_go_strokes"] = []
                    m["no_go_redo"] = []
                elif op == "undo":
                    if m.get("no_go_strokes"):
                        popped = m["no_go_strokes"].pop()
                        m.setdefault("no_go_redo", []).append(popped)
                elif op == "redo":
                    if m.get("no_go_redo"):
                        restored = m["no_go_redo"].pop()
                        m.setdefault("no_go_strokes", []).append(restored)
                elif op == "update_rect":
                    sid = payload.get("stroke_id")
                    for st in m.get("no_go_strokes") or []:
                        if st.get("id") == sid and st.get("shape") == "rect":
                            for nf in ("x", "y", "w", "h"):
                                if nf in payload and payload[nf] is not None:
                                    st[nf] = round(float(payload[nf]), 1)
                            break
                else:
                    shape = str(payload.get("shape") or "rect")
                    mode = "erase" if payload.get("mode") == "erase" else "block"
                    if shape == "path":
                        raw_pts = payload.get("points") or []
                        pts = [
                            [round(float(pt[0]), 1), round(float(pt[1]), 1)]
                            for pt in raw_pts[:600]
                            if isinstance(pt, (list, tuple)) and len(pt) >= 2
                        ]
                        if pts:
                            stroke = {
                                "id": new_id("ngz"),
                                "mode": mode,
                                "shape": "path",
                                "r": max(8.0, min(300.0, round(float(payload.get("r", 36)), 1))),
                                "points": pts,
                            }
                            m.setdefault("no_go_strokes", []).append(stroke)
                            m["no_go_redo"] = []
                    elif shape == "circle":
                        stroke = {
                            "id": new_id("ngz"),
                            "mode": mode,
                            "shape": "circle",
                            "x": round(float(payload.get("x", 0)), 1),
                            "y": round(float(payload.get("y", 0)), 1),
                            "r": max(8.0, min(400.0, round(float(payload.get("r", 48)), 1))),
                        }
                        m.setdefault("no_go_strokes", []).append(stroke)
                        m["no_go_redo"] = []
                    else:
                        w = max(8.0, round(float(payload.get("w", 0)), 1))
                        h = max(8.0, round(float(payload.get("h", 0)), 1))
                        stroke = {
                            "id": new_id("ngz"),
                            "mode": mode,
                            "shape": "rect",
                            "x": round(float(payload.get("x", 0)), 1),
                            "y": round(float(payload.get("y", 0)), 1),
                            "w": w,
                            "h": h,
                            "label": str(payload.get("label") or "")[:40],
                        }
                        m.setdefault("no_go_strokes", []).append(stroke)
                        m["no_go_redo"] = []
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "create_blank_room":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can create rooms."}
                room_id = new_id("room")
                name = str(payload.get("name") or "New Room").strip()[:80] or "New Room"
                parent_id = payload.get("parent_map_id") or None
                bg_choice = _sanitize_local_image_url(
                    payload.get("image_url"),
                    default="/static/assets/default-dungeon-map.png",
                )
                w = max(320, min(12000, int(payload.get("width") or 1152)))
                h = max(240, min(12000, int(payload.get("height") or 704)))
                grid_sz = max(8.0, min(512.0, round(float(payload.get("grid_size") or 64), 2)))
                new_room = {
                    "id": room_id,
                    "name": name,
                    "map_kind": "room",
                    "parent_map_id": parent_id,
                    "image_url": bg_choice,
                    "width": w,
                    "height": h,
                    "grid_enabled": True,
                    "grid_size": grid_sz,
                    "grid_offset_x": 0,
                    "grid_offset_y": 0,
                    "grid_opacity": 0.22,
                    "snap_to_grid": False,
                    "camera_bookmarks": [],
                    "fog_enabled": bool(payload.get("fog_enabled", False)),
                    "fog_default_hidden": True,
                    "fog_strokes": [],
                    "fog_redo": [],
                    "fog_texture_opacity": 0.65,
                    "exploration_mode": False,
                    "zones": [],
                    "portals": [],
                    "decorations": [],
                    "markers": [],
                    "annotations": [],
                    "player_unlocked": False,
                    "no_go_strokes": [],
                    "no_go_redo": [],
                    "no_go_visible_to_players": False,
                }
                self.state["maps"].append(new_room)
                if payload.get("activate", False):
                    self.state["active_map_id"] = room_id
                    self.ensure_player_tokens_on_map(room_id)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "map": new_room}

            # --- Map Portals: Interaction Boxes, Doors & Hidden Doors ---
            if action == "add_map_portal":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can add room links or doors."}
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                kind = str(payload.get("kind") or "room_box")
                if kind not in ("room_box", "door", "hidden_door"):
                    kind = "room_box"
                target_id = payload.get("target_map_id") or None
                target_map = self.find_map(target_id) if target_id else None
                default_lbl = target_map["name"] if target_map else ("Hidden Door" if kind == "hidden_door" else "Door" if kind == "door" else "Room Box")
                portal = {
                    "id": new_id("prt"),
                    "kind": kind,
                    "label": str(payload.get("label") or default_lbl).strip()[:64],
                    "target_map_id": target_id,
                    "x": round(float(payload.get("x", m["width"] / 2)), 1),
                    "y": round(float(payload.get("y", m["height"] / 2)), 1),
                    "w": round(max(24.0, float(payload.get("w", 180 if kind == "room_box" else 42))), 1),
                    "h": round(max(24.0, float(payload.get("h", 140 if kind == "room_box" else 42))), 1),
                    "locked": bool(payload.get("locked", False)),
                    "opened": bool(payload.get("opened", kind != "hidden_door")),
                    "clue_visible": bool(payload.get("clue_visible", True)),
                    "discovered": bool(payload.get("discovered", kind != "hidden_door")),
                    "above_fog": bool(payload.get("above_fog", False)),
                    "hidden": bool(payload.get("hidden", False)),
                    "color": str(payload.get("color") or ("#a855f7" if kind == "hidden_door" else "#f59e0b" if kind == "door" else "#60a5fa"))[:24],
                    "notes": str(payload.get("notes") or "")[:400],
                }
                m.setdefault("portals", []).append(portal)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "portal": portal}

            if action == "update_map_portal":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can edit room links or doors."}
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                prt = next((p for p in (m.get("portals") or []) if p["id"] == payload.get("portal_id")), None)
                if not prt:
                    return {"ok": False, "error": "Portal not found."}
                for f in ("label", "kind", "target_map_id", "locked", "opened", "clue_visible", "discovered", "above_fog", "hidden", "color", "notes"):
                    if f in payload:
                        prt[f] = payload[f]
                for nf in ("x", "y", "w", "h"):
                    if nf in payload and payload[nf] is not None:
                        prt[nf] = round(float(payload[nf]), 1)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "portal": prt}

            if action == "delete_map_portal":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can delete room links or doors."}
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                pid = payload.get("portal_id")
                m["portals"] = [p for p in (m.get("portals") or []) if p["id"] != pid]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "enter_portal":
                src_map = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not src_map:
                    return {"ok": False, "error": "Map not found."}
                prt = next((p for p in (src_map.get("portals") or []) if p["id"] == payload.get("portal_id")), None)
                if not prt:
                    return {"ok": False, "error": "Room link or door not found."}
                target_id = prt.get("target_map_id")
                target_map = self.find_map(target_id) if target_id else None

                # Player interacting with Hidden Door, Locked Door, or First-Time Room Entry -> Ask DM once!
                if not is_dm:
                    if prt.get("kind") == "hidden_door" and not prt.get("opened"):
                        dest_desc = f" → {target_map['name']}" if target_map else ""
                        return {
                            "ok": False,
                            "error": "This hidden door requires DM approval to open.",
                            "can_request_approval": True,
                            "approval_hint": {
                                "action_type": "open_hidden_door",
                                "summary": f"Open Hidden Door \"{prt.get('label') or 'Hidden Door'}\"{dest_desc}",
                                "payload": {
                                    "map_id": src_map["id"],
                                    "portal_id": prt["id"],
                                    "enter": bool(target_map is not None),
                                },
                            },
                        }
                    if prt.get("locked"):
                        return {
                            "ok": False,
                            "error": f"{prt.get('label') or 'This door'} is locked — ask the DM to unlock it.",
                            "can_request_approval": True,
                            "approval_hint": {
                                "action_type": "open_hidden_door",
                                "summary": f"Unlock & enter \"{prt.get('label') or 'Door'}\"",
                                "payload": {
                                    "map_id": src_map["id"],
                                    "portal_id": prt["id"],
                                    "enter": bool(target_map is not None),
                                },
                            },
                        }
                    if not target_map:
                        return {"ok": False, "error": "No room is linked to this door yet."}

                    # First time entering a room (while player_unlocked is False) -> Ask DM for approval once!
                    is_room_locked = target_map.get("map_kind") == "room" and not bool(target_map.get("player_unlocked", False))
                    if is_room_locked:
                        return {
                            "ok": False,
                            "error": f"First time entering {target_map['name']} — ask the DM to unlock it.",
                            "can_request_approval": True,
                            "approval_hint": {
                                "action_type": "open_hidden_door",
                                "summary": f"Unlock & enter \"{target_map['name']}\" (first visit)",
                                "payload": {
                                    "map_id": src_map["id"],
                                    "portal_id": prt["id"],
                                    "enter": True,
                                },
                            },
                        }

                    # Already unlocked! Players may go in and out freely without asking DM again.
                    self.ensure_player_tokens_on_map(target_map["id"])
                    self.save()
                    await self.broadcast_state()
                    return {"ok": True, "map_id": target_map["id"], "unlocked": True, "local_only": True}

                # DM enters immediately!
                if not target_map:
                    return {"ok": False, "error": "Link a room to this box/door first in Map Studio."}
                self.state["active_map_id"] = target_map["id"]
                self.ensure_player_tokens_on_map(target_map["id"])
                self.save()
                await self.broadcast_state()
                return {"ok": True, "map_id": target_map["id"]}

            if action == "open_hidden_door":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can approve opening a door or unlocking a room."}
                src_map = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not src_map:
                    return {"ok": False, "error": "Map not found."}
                prt = next((p for p in (src_map.get("portals") or []) if p["id"] == payload.get("portal_id")), None)
                if not prt:
                    return {"ok": False, "error": "Door not found."}
                prt["opened"] = True
                prt["discovered"] = True
                prt["locked"] = False
                entered_map_id = None
                if prt.get("target_map_id"):
                    dest = self.find_map(prt["target_map_id"])
                    if dest:
                        # Mark target room unlocked so players can freely enter & leave afterwards until DM re-locks!
                        dest["player_unlocked"] = True
                        if payload.get("enter", True):
                            self.state["active_map_id"] = dest["id"]
                            self.ensure_player_tokens_on_map(dest["id"])
                            entered_map_id = dest["id"]
                self.save()
                await self.broadcast_state()
                return {"ok": True, "portal": prt, "entered_map_id": entered_map_id}

            # --- Map Decorations / Props (Beds, Torches, Tables, Traps, etc.) ---
            if action == "add_map_decoration":
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                if not can_manage_map(m["id"]):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can place map decorations."}
                dec = {
                    "id": new_id("dec"),
                    "kind": str(payload.get("kind") or "torch")[:28],
                    "label": str(payload.get("label") or "")[:48],
                    "x": round(float(payload.get("x", m["width"] / 2)), 1),
                    "y": round(float(payload.get("y", m["height"] / 2)), 1),
                    "scale": max(0.4, min(3.5, round(float(payload.get("scale", 1.0) or 1.0), 2))),
                    "rotation": int(payload.get("rotation", 0) or 0) % 360,
                    "hidden": bool(payload.get("hidden", False)),
                    "color": str(payload.get("color") or "")[:24],
                }
                m.setdefault("decorations", []).append(dec)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "decoration": dec}

            if action == "update_map_decoration":
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                if not can_manage_map(m["id"]):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can edit map decorations."}
                dec = next((d for d in (m.get("decorations") or []) if d["id"] == payload.get("decoration_id")), None)
                if not dec:
                    return {"ok": False, "error": "Decoration not found."}
                for f in ("kind", "label", "hidden", "color"):
                    if f in payload:
                        dec[f] = payload[f]
                if "x" in payload and payload["x"] is not None:
                    dec["x"] = round(float(payload["x"]), 1)
                if "y" in payload and payload["y"] is not None:
                    dec["y"] = round(float(payload["y"]), 1)
                if "scale" in payload and payload["scale"] is not None:
                    dec["scale"] = max(0.4, min(3.5, round(float(payload["scale"]), 2)))
                if "rotation" in payload and payload["rotation"] is not None:
                    dec["rotation"] = int(payload["rotation"]) % 360
                self.save()
                await self.broadcast_state()
                return {"ok": True, "decoration": dec}

            if action == "delete_map_decoration":
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                if not can_manage_map(m["id"]):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can delete map decorations."}
                did = payload.get("decoration_id")
                m["decorations"] = [d for d in (m.get("decorations") or []) if d["id"] != did]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "delete_map":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can delete a map."}
                mid = payload.get("map_id")
                if len(self.state["maps"]) <= 1:
                    return {"ok": False, "error": "Keep at least one map in the campaign."}
                self.create_backup_snapshot("pre_delete_map")
                self._push_undo("Delete map")
                self.state["maps"] = [m for m in self.state["maps"] if m["id"] != mid]
                # Unlink portals pointing to the deleted map
                for m in self.state["maps"]:
                    for prt in m.get("portals") or []:
                        if prt.get("target_map_id") == mid:
                            prt["target_map_id"] = None
                self.state["tokens"] = [t for t in self.state["tokens"] if t["map_id"] != mid]
                self.state["chests"] = [c for c in self.state.get("chests", []) if c["map_id"] != mid]
                if self.state["active_map_id"] == mid:
                    self.state["active_map_id"] = self.state["maps"][0]["id"]
                    self.ensure_player_tokens_on_map(self.state["active_map_id"])
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "fog_stroke":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can edit Fog of War."}
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                op = payload.get("op", "stroke")
                if op == "reveal_all":
                    self.create_backup_snapshot("pre_fog_reveal")
                    self._push_undo("Reveal all fog")
                    m["fog_default_hidden"] = False
                    m["fog_strokes"] = []
                    m["fog_redo"] = []
                elif op == "cover_all":
                    self.create_backup_snapshot("pre_fog_cover")
                    self._push_undo("Cover all fog")
                    m["fog_default_hidden"] = True
                    m["fog_strokes"] = []
                    m["fog_redo"] = []
                elif op == "undo":
                    if m.get("fog_strokes"):
                        popped = m["fog_strokes"].pop()
                        m.setdefault("fog_redo", []).append(popped)
                elif op == "redo":
                    if m.get("fog_redo"):
                        restored = m["fog_redo"].pop()
                        m.setdefault("fog_strokes", []).append(restored)
                else:
                    shape = str(payload.get("shape") or "circle")
                    feather = max(0.0, min(100.0, round(float(payload.get("feather", 0) or 0), 1)))
                    mode = "hide" if payload.get("mode") == "hide" else "reveal"
                    if shape in ("path", "polygon"):
                        raw_pts = payload.get("points") or []
                        pts = [
                            [round(float(pt[0]), 1), round(float(pt[1]), 1)]
                            for pt in raw_pts[:600]
                            if isinstance(pt, (list, tuple)) and len(pt) >= 2
                        ]
                        min_pts = 3 if shape == "polygon" else 1
                        if len(pts) >= min_pts:
                            stroke = {
                                "mode": mode,
                                "shape": shape,
                                "r": max(10.0, min(400.0, round(float(payload.get("r", 90)), 1))),
                                "feather": feather,
                                "points": pts,
                            }
                            m.setdefault("fog_strokes", []).append(stroke)
                            m["fog_redo"] = []
                    else:
                        stroke = {
                            "mode": mode,
                            "shape": "rect" if shape == "rect" else "circle",
                            "x": round(float(payload.get("x", 0)), 1),
                            "y": round(float(payload.get("y", 0)), 1),
                            "r": max(10.0, min(600.0, round(float(payload.get("r", 90)), 1))),
                            "feather": feather,
                            "w": round(float(payload.get("w", 0)), 1),
                            "h": round(float(payload.get("h", 0)), 1),
                        }
                        m.setdefault("fog_strokes", []).append(stroke)
                        m["fog_redo"] = []
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            # --- Room-Linked Map Markers (DM or active Encounter Builder owner) ---
            if action == "add_map_marker":
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                if not can_manage_map(m["id"]):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can place map markers."}
                link_type = str(payload.get("linked_room_type") or "none")
                if not is_dm or link_type not in ("none", "zone", "saved_room"):
                    link_type = "none"
                link_id = payload.get("linked_room_id") or None if is_dm else None
                link_name = str(payload.get("linked_room_name") or "").strip() if is_dm else ""
                if is_dm and link_type == "zone" and link_id and not link_name:
                    z = next((zn for zn in (m.get("zones") or []) if zn["id"] == link_id), None)
                    if z:
                        link_name = z.get("name", "")
                elif is_dm and link_type == "saved_room" and link_id and not link_name:
                    rm = next((r for r in self.state.get("saved_rooms", []) if r["id"] == link_id), None)
                    if rm:
                        link_name = rm.get("name", "")
                marker = {
                    "id": new_id("mrk"),
                    "label": str(payload.get("label") or link_name or "Room Marker").strip()[:64],
                    "icon": str(payload.get("icon") or "door")[:20],
                    "color": str(payload.get("color") or "#f59e0b")[:24],
                    "x": round(float(payload.get("x", m["width"] / 2)), 1),
                    "y": round(float(payload.get("y", m["height"] / 2)), 1),
                    "linked_room_type": link_type,
                    "linked_room_id": link_id,
                    "linked_room_name": link_name[:64],
                    "above_fog": bool(payload.get("above_fog", True)) if is_dm else False,
                    "hidden": bool(payload.get("hidden", False)),
                    "notes": str(payload.get("notes") or "")[:600],
                }
                m.setdefault("markers", []).append(marker)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "marker": marker}

            if action == "update_map_marker":
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                if not can_manage_map(m["id"]):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can update map markers."}
                mk = next((x for x in (m.get("markers") or []) if x["id"] == payload.get("marker_id")), None)
                if not mk:
                    return {"ok": False, "error": "Marker not found."}
                allowed_fields = ("label", "icon", "color", "linked_room_type", "linked_room_id", "linked_room_name", "above_fog", "hidden", "notes") if is_dm else ("label", "icon", "color", "hidden", "notes")
                for f in allowed_fields:
                    if f in payload:
                        mk[f] = payload[f]
                if "x" in payload and payload["x"] is not None:
                    mk["x"] = round(float(payload["x"]), 1)
                if "y" in payload and payload["y"] is not None:
                    mk["y"] = round(float(payload["y"]), 1)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "marker": mk}

            if action == "delete_map_marker":
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                if not can_manage_map(m["id"]):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can delete map markers."}
                mk_id = payload.get("marker_id")
                m["markers"] = [x for x in (m.get("markers") or []) if x["id"] != mk_id]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            # --- Map Annotations (DM or active Encounter Builder owner) ---
            if action == "add_map_annotation":
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                if not can_manage_map(m["id"]):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can add map annotations."}
                kind = str(payload.get("kind") or "text")
                if kind not in ("text", "freehand", "arrow", "box"):
                    kind = "text"
                raw_pts = payload.get("points") or []
                pts = [
                    [round(float(pt[0]), 1), round(float(pt[1]), 1)]
                    for pt in raw_pts[:600]
                    if isinstance(pt, (list, tuple)) and len(pt) >= 2
                ]
                ann = {
                    "id": new_id("ann"),
                    "kind": kind,
                    "text": str(payload.get("text") or "").strip()[:300],
                    "x": round(float(payload.get("x", m["width"] / 2)), 1),
                    "y": round(float(payload.get("y", m["height"] / 2)), 1),
                    "w": round(float(payload.get("w", 0)), 1),
                    "h": round(float(payload.get("h", 0)), 1),
                    "points": pts,
                    "color": str(payload.get("color") or "#f8fafc")[:24],
                    "font_size": max(10, min(32, int(payload.get("font_size") or 14))),
                    "above_fog": bool(payload.get("above_fog", False)) if is_dm else False,
                    "hidden": bool(payload.get("hidden", False)),
                }
                m.setdefault("annotations", []).append(ann)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "annotation": ann}

            if action == "update_map_annotation":
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                if not can_manage_map(m["id"]):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can update map annotations."}
                ann = next((x for x in (m.get("annotations") or []) if x["id"] == payload.get("annotation_id")), None)
                if not ann:
                    return {"ok": False, "error": "Annotation not found."}
                allowed_ann = ("text", "color", "above_fog", "hidden") if is_dm else ("text", "color", "hidden")
                for f in allowed_ann:
                    if f in payload:
                        ann[f] = payload[f]
                if "font_size" in payload and payload["font_size"] is not None:
                    ann["font_size"] = max(10, min(32, int(payload["font_size"])))
                if "x" in payload and payload["x"] is not None:
                    ann["x"] = round(float(payload["x"]), 1)
                if "y" in payload and payload["y"] is not None:
                    ann["y"] = round(float(payload["y"]), 1)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "annotation": ann}

            if action == "delete_map_annotation":
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                if not can_manage_map(m["id"]):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can delete map annotations."}
                ann_id = payload.get("annotation_id")
                m["annotations"] = [x for x in (m.get("annotations") or []) if x["id"] != ann_id]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "clear_map_annotations":
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                if not can_manage_map(m["id"]):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can clear map annotations."}
                m["annotations"] = []
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            # --- Token Actions ---
            if action == "set_all_enemy_hp_bars":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can change enemy health bar visibility."}
                mode = str(payload.get("mode") or "hidden")
                if mode not in ("hidden", "status", "bar", "exact"):
                    mode = "hidden"
                self.state["settings"]["enemy_hp_visibility"] = mode
                if payload.get("clear_overrides", True):
                    for tok in self.state.get("tokens", []):
                        if tok.get("faction") == "enemy":
                            tok["hp_bar_visible"] = None
                self.save()
                await self.broadcast_state()
                return {"ok": True, "mode": mode}

            if action == "add_token":
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "No active map."}
                if not can_manage_map(m["id"]):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can place new tokens."}
                self._push_undo("Add token")
                faction = payload.get("faction", "enemy")
                if faction not in ("enemy", "ally", "player"):
                    faction = "enemy"
                size = payload.get("size", "medium")
                if size not in TOKEN_SIZE_SCALES:
                    size = "medium"
                owner_pid = payload.get("owner_player_id") or None
                if faction == "player" and owner_pid:
                    existing_ptok = next(
                        (
                            t
                            for t in self.state.get("tokens", [])
                            if t.get("owner_player_id") == owner_pid and t.get("faction") == "player"
                        ),
                        None,
                    )
                    px = round(max(10.0, min(float(m["width"]) - 10.0, float(payload.get("x", m["width"] / 2)))), 1)
                    py = round(max(10.0, min(float(m["height"]) - 10.0, float(payload.get("y", m["height"] / 2)))), 1)
                    if existing_ptok:
                        existing_ptok["map_id"] = m["id"]
                        existing_ptok["x"] = px
                        existing_ptok["y"] = py
                        existing_ptok["hidden"] = bool(payload.get("hidden", False))
                        self.save()
                        await self.broadcast_state()
                        return {"ok": True, "token": existing_ptok}
                default_color = "#dc2626" if faction == "enemy" else "#2563eb"
                hp = max(0, int(payload.get("hp", 20)))
                max_hp = max(1, int(payload.get("max_hp", max(hp, 20))))
                raw_hp_vis = payload.get("hp_bar_visible", None)
                hp_bar_vis = raw_hp_vis if isinstance(raw_hp_vis, bool) else None
                raw_name = str(payload.get("name") or ("Enemy" if faction == "enemy" else "Ally")).strip()
                final_name, auto_ring = self._next_numbered_name_and_ring(m["id"], raw_name, faction)
                token = {
                    "id": new_id("tok"),
                    "map_id": m["id"],
                    "name": final_name,
                    "faction": faction,
                    "owner_player_id": owner_pid,
                    "size": size,
                    "x": float(payload.get("x", m["width"] / 2)),
                    "y": float(payload.get("y", m["height"] / 2)),
                    "hp": hp,
                    "max_hp": max_hp,
                    "temp_hp": max(0, int(payload.get("temp_hp", 0))),
                    "ac": max(1, int(payload.get("ac", 12) or 12)),
                    "cr": str(payload.get("cr") or ""),
                    "speed": str(payload.get("speed") or "30 ft"),
                    "creature_type": str(payload.get("creature_type") or ""),
                    "abilities": copy.deepcopy(payload.get("abilities"))
                    if isinstance(payload.get("abilities"), dict)
                    else {"str": 10, "dex": 10, "con": 10, "int": 10, "wis": 10, "cha": 10},
                    "attacks": copy.deepcopy(payload.get("attacks"))
                    if isinstance(payload.get("attacks"), list)
                    else [],
                    "traits": str(payload.get("traits") or ""),
                    "hidden": bool(payload.get("hidden", False)),
                    "hp_bar_visible": hp_bar_vis,
                    "conditions": list(payload.get("conditions") or []),
                    "color": payload.get("color") or default_color,
                    "ring_color": payload.get("ring_color") or auto_ring,
                    "notes": str(payload.get("notes") or ""),
                }
                self.state["tokens"].append(token)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "token": token}

            if action == "move_token":
                tok = self.find_token(payload.get("token_id"))
                if not tok:
                    return {"ok": False, "error": "Token not found."}
                tok_manage = can_manage_map(tok.get("map_id"))
                if not tok_manage and not self.can_player_move_token(player_id, tok):
                    return {
                        "ok": False,
                        "error": f"You don't have permission to move {tok['name']}.",
                        "can_request_approval": True,
                        "approval_hint": {
                            "action_type": "move_token",
                            "summary": f"Move {tok['name']} on the map",
                            "payload": {
                                "token_id": tok["id"],
                                "x": float(payload.get("x", tok["x"])),
                                "y": float(payload.get("y", tok["y"])),
                            },
                        },
                    }
                m = self.find_map(tok["map_id"])
                nx = float(payload.get("x", tok["x"]))
                ny = float(payload.get("y", tok["y"]))
                if m:
                    nx = max(10.0, min(float(m["width"]) - 10.0, nx))
                    ny = max(10.0, min(float(m["height"]) - 10.0, ny))
                    if not tok_manage and self.is_point_in_no_go_zone(m, nx, ny):
                        return {
                            "ok": False,
                            "error": "Out of bounds — the DM marked this area as a No-Go Zone.",
                        }
                if is_dm:
                    self._push_undo(f"Move {tok['name']}")
                tok["x"] = round(nx, 1)
                tok["y"] = round(ny, 1)
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "update_token":
                tok = self.find_token(payload.get("token_id"))
                if not tok:
                    return {"ok": False, "error": "Token not found."}
                if not can_manage_map(tok.get("map_id")):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can modify token properties."}
                self._push_undo(f"Update {tok['name']}")
                old_hp = int(tok.get("hp") or 0)
                old_temp = int(tok.get("temp_hp") or 0)
                for field in (
                    "name",
                    "faction",
                    "size",
                    "hidden",
                    "conditions",
                    "color",
                    "ring_color",
                    "notes",
                    "owner_player_id",
                    "cr",
                    "speed",
                    "creature_type",
                    "traits",
                ):
                    if field in payload:
                        if field == "size" and payload[field] not in TOKEN_SIZE_SCALES:
                            continue
                        tok[field] = payload[field]
                if payload.get("toggle_condition"):
                    cname = str(payload["toggle_condition"]).strip()[:40]
                    if cname:
                        conds = list(tok.get("conditions") or [])
                        existing_idx = next((i for i, c in enumerate(conds) if str(c).lower() == cname.lower()), None)
                        if existing_idx is not None:
                            conds.pop(existing_idx)
                        else:
                            conds.append(cname)
                        tok["conditions"] = conds
                if "hp_bar_visible" in payload:
                    raw_vis = payload["hp_bar_visible"]
                    tok["hp_bar_visible"] = raw_vis if isinstance(raw_vis, bool) else None
                if "ac" in payload and payload["ac"] is not None:
                    tok["ac"] = max(1, int(payload["ac"]))
                if "abilities" in payload and isinstance(payload["abilities"], dict):
                    ab = tok.setdefault(
                        "abilities",
                        {"str": 10, "dex": 10, "con": 10, "int": 10, "wis": 10, "cha": 10},
                    )
                    for ab_k in ("str", "dex", "con", "int", "wis", "cha"):
                        if ab_k in payload["abilities"] and payload["abilities"][ab_k] is not None:
                            ab[ab_k] = max(1, min(30, int(payload["abilities"][ab_k])))
                if "attacks" in payload and isinstance(payload["attacks"], list):
                    tok["attacks"] = copy.deepcopy(payload["attacks"])
                if "max_hp" in payload and payload["max_hp"] is not None:
                    tok["max_hp"] = max(1, int(payload["max_hp"]))
                if "hp" in payload and payload["hp"] is not None:
                    tok["hp"] = max(0, int(payload["hp"]))
                if "temp_hp" in payload and payload["temp_hp"] is not None:
                    tok["temp_hp"] = max(0, int(payload["temp_hp"]))
                if "hp_delta" in payload:
                    delta = int(payload["hp_delta"])
                    if delta < 0:
                        dmg = abs(delta)
                        temp = int(tok.get("temp_hp") or 0)
                        if temp > 0:
                            absorbed = min(temp, dmg)
                            tok["temp_hp"] = temp - absorbed
                            dmg -= absorbed
                        tok["hp"] = max(0, int(tok.get("hp") or 0) - dmg)
                    else:
                        tok["hp"] = max(0, int(tok.get("hp") or 0) + delta)
                self.sync_token_hp_to_player(tok)
                self.save()
                await self.broadcast_state()
                total_dmg = max(0, (old_hp + old_temp) - (int(tok.get("hp") or 0) + int(tok.get("temp_hp") or 0)))
                is_conc = any(str(c).lower() == "concentrating" for c in (tok.get("conditions") or []))
                conc_dc = None
                if total_dmg > 0 and is_conc:
                    conc_dc = max(10, total_dmg // 2)
                    msg = f"{tok['name']} took {total_dmg} dmg — Roll Concentration (CON) Save DC {conc_dc}!"
                    await self.send_toast(msg, level="warning", target_role="dm")
                    if tok.get("owner_player_id"):
                        await self.send_toast(msg, level="warning", target_player_id=tok["owner_player_id"])
                out: dict[str, Any] = {"ok": True}
                if conc_dc is not None:
                    out["concentration_dc"] = conc_dc
                return out

            if action == "delete_token":
                tid = payload.get("token_id")
                tok = self.find_token(tid)
                if not tok:
                    return {"ok": False, "error": "Token not found."}
                if not can_manage_map(tok.get("map_id")):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can remove tokens."}
                self._push_undo("Delete token")
                self.state["tokens"] = [t for t in self.state["tokens"] if t["id"] != tid]
                self.state["initiative"]["entries"] = [
                    e for e in self.state["initiative"]["entries"] if e.get("token_id") != tid
                ]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            # --- Character Sheet Actions ---
            if action == "update_sheet":
                target_pid = payload.get("player_id") or player_id
                target_player = self.find_player(target_pid)
                if not target_player:
                    return {"ok": False, "error": "Player character not found."}

                new_sheet = payload.get("sheet")
                if not isinstance(new_sheet, dict):
                    return {"ok": False, "error": "Invalid character sheet payload."}

                if not (is_dm or is_active_eb_owner):
                    if target_pid != player_id:
                        return {"ok": False, "error": "You can only edit your own character sheet."}
                    perms = target_player.get("permissions") or default_permissions()
                    if not perms.get("can_edit_sheet", True):
                        return {
                            "ok": False,
                            "error": "Your character sheet is currently locked by the DM.",
                            "can_request_approval": True,
                            "approval_hint": {
                                "action_type": "update_sheet",
                                "summary": f"Apply character sheet edits for {target_player['sheet'].get('character_name')}",
                                "payload": {"player_id": target_pid, "sheet": new_sheet},
                            },
                        }

                cleaned = clamp_basic_sheet_rules(new_sheet)

                # Basic exception check for players: HP > Max HP asks DM for approval!
                if not (is_dm or is_active_eb_owner) and cleaned["hp"] > cleaned["max_hp"]:
                    return {
                        "ok": False,
                        "error": f"HP ({cleaned['hp']}) exceeds Max HP ({cleaned['max_hp']}). Use Bonus/Temp HP, or ask the DM to approve an exception.",
                        "can_request_approval": True,
                        "approval_hint": {
                            "action_type": "update_sheet",
                            "summary": f"Allow {cleaned.get('character_name', 'Player')} HP = {cleaned['hp']} (above Max HP {cleaned['max_hp']})",
                            "payload": {"player_id": target_pid, "sheet": cleaned},
                        },
                    }

                target_player["sheet"] = cleaned
                self.sync_player_sheet_to_tokens(target_player)
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "quick_hp":
                target_pid = payload.get("player_id") or player_id
                target_player = self.find_player(target_pid)
                if not target_player:
                    return {"ok": False, "error": "Player not found."}
                if not (is_dm or is_active_eb_owner):
                    if target_pid != player_id:
                        return {"ok": False, "error": "You can only adjust your own HP."}
                    perms = target_player.get("permissions") or default_permissions()
                    if not perms.get("can_edit_sheet", True):
                        return {
                            "ok": False,
                            "error": "Your sheet is locked by the DM.",
                            "can_request_approval": True,
                            "approval_hint": {
                                "action_type": "quick_hp",
                                "summary": f"Adjust HP by {payload.get('delta', 0)} for {target_player['sheet'].get('character_name')}",
                                "payload": payload,
                            },
                        }
                sheet = target_player["sheet"]
                mode = payload.get("mode", "damage")  # "damage" | "heal" | "temp"
                amount = max(0, int(payload.get("amount", 0)))
                total_dmg = 0
                if mode == "damage":
                    old_total = int(sheet.get("hp") or 0) + int(sheet.get("temp_hp") or 0)
                    rem = amount
                    temp = int(sheet.get("temp_hp") or 0)
                    if temp > 0:
                        absorbed = min(temp, rem)
                        sheet["temp_hp"] = temp - absorbed
                        rem -= absorbed
                    sheet["hp"] = max(0, int(sheet.get("hp") or 0) - rem)
                    total_dmg = max(0, old_total - (int(sheet.get("hp") or 0) + int(sheet.get("temp_hp") or 0)))
                elif mode == "heal":
                    new_hp = int(sheet.get("hp") or 0) + amount
                    max_hp = int(sheet.get("max_hp") or 1)
                    if not (is_dm or is_active_eb_owner) and new_hp > max_hp and payload.get("allow_overheal"):
                        return {
                            "ok": False,
                            "error": f"Healing to {new_hp} exceeds Max HP ({max_hp}).",
                            "can_request_approval": True,
                            "approval_hint": {
                                "action_type": "quick_hp",
                                "summary": f"Heal {sheet.get('character_name')} to {new_hp}/{max_hp} HP (over Max HP)",
                                "payload": {"player_id": target_pid, "mode": "heal_force", "amount": amount},
                            },
                        }
                    sheet["hp"] = min(max_hp, new_hp) if not is_dm else new_hp
                elif mode == "heal_force":
                    sheet["hp"] = int(sheet.get("hp") or 0) + amount
                elif mode == "temp":
                    sheet["temp_hp"] = max(0, amount)
                self.sync_player_sheet_to_tokens(target_player)
                self.save()
                await self.broadcast_state()
                conc_dc = None
                is_conc = any(str(c).lower() == "concentrating" for c in (sheet.get("conditions") or []))
                if total_dmg > 0 and is_conc:
                    conc_dc = max(10, total_dmg // 2)
                    msg = f"{sheet.get('character_name') or target_player['name']} took {total_dmg} dmg — Roll Concentration (CON) Save DC {conc_dc}!"
                    await self.send_toast(msg, level="warning", target_role="dm")
                    await self.send_toast(msg, level="warning", target_player_id=target_pid)
                out_qh: dict[str, Any] = {"ok": True}
                if conc_dc is not None:
                    out_qh["concentration_dc"] = conc_dc
                return out_qh

            if action == "rest_character":
                target_pid = payload.get("player_id") or player_id
                target_player = self.find_player(target_pid)
                if not target_player:
                    return {"ok": False, "error": "Player not found."}
                if not is_dm and target_pid != player_id:
                    return {"ok": False, "error": "You can only rest your own character."}
                rest_type = payload.get("rest_type", "long")
                sheet = target_player["sheet"]
                if rest_type == "long":
                    sheet["hp"] = max(int(sheet.get("hp") or 0), int(sheet.get("max_hp") or 1))
                    sheet["death_saves"] = {"successes": 0, "failures": 0}
                    for slot in (sheet.get("spellcasting", {}).get("slots") or {}).values():
                        slot["used"] = 0
                elif rest_type == "short":
                    # Short rest clears temp death saves only (player decides hit dice manually)
                    sheet["death_saves"] = {"successes": 0, "failures": 0}
                self.sync_player_sheet_to_tokens(target_player)
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            # --- Saved Characters Library ---
            if action == "save_character":
                target_pid = payload.get("player_id") or player_id
                target_player = self.find_player(target_pid)
                sheet = payload.get("sheet")
                if not sheet and target_player:
                    sheet = target_player["sheet"]
                if not isinstance(sheet, dict):
                    return {"ok": False, "error": "No character sheet to save."}
                owner_name = (
                    target_player["name"]
                    if target_player
                    else str(payload.get("owner_name") or "DM")
                )
                saved = self.db.upsert_saved_character(
                    sheet=clamp_basic_sheet_rules(sheet),
                    owner_name=owner_name,
                    char_id=payload.get("saved_id") or None,
                )
                await self.broadcast_state()
                return {"ok": True, "saved": saved}

            if action == "load_saved_character":
                saved_id = payload.get("saved_id")
                target_pid = payload.get("player_id") or player_id
                target_player = self.find_player(target_pid)
                if not target_player:
                    return {"ok": False, "error": "Target player not found."}
                if not is_dm:
                    if target_pid != player_id:
                        return {"ok": False, "error": "You can only load into your own character seat."}
                    perms = target_player.get("permissions") or default_permissions()
                    if not perms.get("can_edit_sheet", True):
                        return {"ok": False, "error": "Your character sheet is locked by the DM."}
                saved = self.db.get_saved_character(saved_id)
                if not saved:
                    return {"ok": False, "error": "Saved character not found."}
                loaded_sheet = clamp_basic_sheet_rules(copy.deepcopy(saved["sheet"]))
                loaded_sheet["player_name"] = target_player["name"]
                target_player["sheet"] = loaded_sheet
                self.sync_player_sheet_to_tokens(target_player)
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "delete_saved_character":
                saved_id = payload.get("saved_id")
                if not saved_id:
                    return {"ok": False, "error": "Missing saved_id."}
                if not is_dm:
                    # Allow players to delete only if DM isn't blocking? Actually let DM delete or anyone delete their own saved char
                    saved = self.db.get_saved_character(saved_id)
                    me = self.find_player(player_id)
                    if not saved or not me or saved.get("owner_name") != me.get("name"):
                        return {"ok": False, "error": "Only the DM or the character's owner can delete this saved character."}
                self.db.delete_saved_character(saved_id)
                await self.broadcast_state()
                return {"ok": True}

            # --- Shared Inventories & Item Transfers ---
            if action == "create_shared_inventory":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can create shared inventories."}
                name = str(payload.get("name") or "Party Stash").strip()
                inv = {
                    "id": new_id("inv"),
                    "name": name,
                    "description": str(payload.get("description") or "").strip(),
                    "max_weight": float(payload.get("max_weight", 500.0) or 0),
                    "visible_to_players": bool(payload.get("visible_to_players", True)),
                    "locked": bool(payload.get("locked", False)),
                    "items": [],
                }
                self.state["shared_inventories"].append(inv)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "inventory": inv}

            if action == "update_shared_inventory":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can configure shared inventories."}
                inv = self.find_shared_inv(payload.get("inventory_id"))
                if not inv:
                    return {"ok": False, "error": "Shared inventory not found."}
                for f in ("name", "description", "max_weight", "visible_to_players", "locked"):
                    if f in payload:
                        inv[f] = payload[f]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "delete_shared_inventory":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can delete shared inventories."}
                inv_id = payload.get("inventory_id")
                if inv_id == "bag_of_holding":
                    return {"ok": False, "error": "The primary Bag of Holding cannot be deleted (you can hide or lock it instead)."}
                self.state["shared_inventories"] = [
                    i for i in self.state["shared_inventories"] if i["id"] != inv_id
                ]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "add_item":
                target_type = payload.get("target_type", "shared")  # "shared" | "player"
                target_id = payload.get("target_id")
                item_data = payload.get("item") or {}
                item = normalize_item(item_data, keep_id=False, is_dm=is_dm)
                if target_type == "shared":
                    inv = self.find_shared_inv(target_id)
                    if not inv:
                        return {"ok": False, "error": "Shared container not found."}
                    if not is_dm:
                        me = self.find_player(player_id)
                        perms = me["permissions"] if me else default_permissions()
                        if inv.get("locked") or not perms.get("can_add_to_shared", True):
                            return {
                                "ok": False,
                                "error": f"Adding to {inv['name']} requires DM permission.",
                                "can_request_approval": True,
                                "approval_hint": {
                                    "action_type": "add_item",
                                    "summary": f"Add {item['qty']}x {item['name']} to {inv['name']}",
                                    "payload": payload,
                                },
                            }
                    inv["items"].append(item)
                else:
                    target_player = self.find_player(target_id or player_id)
                    if not target_player:
                        return {"ok": False, "error": "Player not found."}
                    if not is_dm and target_player["id"] != player_id:
                        return {"ok": False, "error": "Only the DM can add items to another player."}
                    if not is_dm and not target_player["permissions"].get("can_edit_sheet", True):
                        return {
                            "ok": False,
                            "error": "Your inventory is locked by the DM.",
                            "can_request_approval": True,
                            "approval_hint": {
                                "action_type": "add_item",
                                "summary": f"Add {item['qty']}x {item['name']} to personal inventory",
                                "payload": payload,
                            },
                        }
                    target_player["sheet"].setdefault("inventory", []).append(item)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "item": item}

            if action == "update_item":
                target_type = payload.get("target_type", "shared")
                target_id = payload.get("target_id")
                item_id = payload.get("item_id")
                updates = payload.get("updates") or {}
                items_list = self._resolve_item_list(target_type, target_id)
                if items_list is None:
                    return {"ok": False, "error": "Inventory not found."}
                if not is_dm:
                    if target_type == "shared":
                        return {"ok": False, "error": "Only the DM can edit shared container items directly."}
                    if target_id != player_id:
                        return {"ok": False, "error": "You can only edit your own items."}
                for idx_i, it in enumerate(items_list):
                    if it["id"] == item_id:
                        merged = copy.deepcopy(it)
                        for f in ("name", "item_type", "qty", "weight", "value_gp", "category", "rarity", "description", "props", "equipped", "attuned"):
                            if f in updates:
                                merged[f] = updates[f]
                        if is_dm:
                            for f in ("unidentified", "hidden"):
                                if f in updates:
                                    merged[f] = bool(updates[f])
                        items_list[idx_i] = normalize_item(merged, keep_id=True, is_dm=is_dm)
                        break
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "delete_item":
                target_type = payload.get("target_type", "shared")
                target_id = payload.get("target_id")
                item_id = payload.get("item_id")
                items_list = self._resolve_item_list(target_type, target_id)
                if items_list is None:
                    return {"ok": False, "error": "Inventory not found."}
                if not is_dm:
                    if target_type == "shared":
                        return {"ok": False, "error": "Only the DM can delete items from shared storage."}
                    if target_id != player_id:
                        return {"ok": False, "error": "You can only delete items from your own inventory."}
                items_list[:] = [it for it in items_list if it["id"] != item_id]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "transfer_item":
                from_type = payload.get("from_type")  # "shared" | "player"
                from_id = payload.get("from_id")
                to_type = payload.get("to_type")  # "shared" | "player"
                to_id = payload.get("to_id")
                item_id = payload.get("item_id")
                qty = int(payload.get("qty", 0) or 0)

                src_list = self._resolve_item_list(from_type, from_id)
                dst_list = self._resolve_item_list(to_type, to_id)
                if src_list is None or dst_list is None:
                    return {"ok": False, "error": "Source or destination inventory not found."}

                item = next((i for i in src_list if i["id"] == item_id), None)
                if not item:
                    return {"ok": False, "error": "Item no longer exists in source inventory."}

                move_qty = item["qty"] if qty <= 0 else min(qty, item["qty"])

                if not is_dm:
                    me = self.find_player(player_id)
                    perms = me["permissions"] if me else default_permissions()

                    # Player -> Shared (e.g. putting into Bag of Holding)
                    if from_type == "player" and to_type == "shared":
                        inv = self.find_shared_inv(to_id)
                        if from_id != player_id:
                            return {"ok": False, "error": "You can only move items from your own inventory."}
                        if not perms.get("can_add_to_shared", True) or (inv and inv.get("locked")):
                            return {
                                "ok": False,
                                "error": f"Putting items into {inv['name'] if inv else 'shared storage'} is currently restricted.",
                                "can_request_approval": True,
                                "approval_hint": {
                                    "action_type": "transfer_item",
                                    "summary": f"Put {move_qty}x {item['name']} into {inv['name'] if inv else 'Bag of Holding'}",
                                    "payload": payload,
                                },
                            }
                    # Shared -> Player (taking from Bag of Holding)
                    elif from_type == "shared" and to_type == "player":
                        inv = self.find_shared_inv(from_id)
                        if to_id != player_id:
                            return {"ok": False, "error": "Take items into your own inventory first."}
                        if not perms.get("can_take_from_shared", True) or (inv and inv.get("locked")):
                            return {
                                "ok": False,
                                "error": f"Taking items from {inv['name'] if inv else 'shared storage'} requires DM approval.",
                                "can_request_approval": True,
                                "approval_hint": {
                                    "action_type": "transfer_item",
                                    "summary": f"Take {move_qty}x {item['name']} from {inv['name'] if inv else 'Bag of Holding'}",
                                    "payload": payload,
                                },
                            }
                    # Player -> Player (trading)
                    elif from_type == "player" and to_type == "player":
                        if from_id != player_id:
                            return {"ok": False, "error": "You can only give items from your own inventory."}
                        if not self.state["settings"].get("allow_player_trading", True) or not perms.get("can_trade", True):
                            target_p = self.find_player(to_id)
                            return {
                                "ok": False,
                                "error": "Player-to-player trading is currently disabled by the DM.",
                                "can_request_approval": True,
                                "approval_hint": {
                                    "action_type": "transfer_item",
                                    "summary": f"Give {move_qty}x {item['name']} to {target_p['name'] if target_p else 'player'}",
                                    "payload": payload,
                                },
                            }
                    else:
                        return {"ok": False, "error": "Only the DM can transfer directly between shared containers."}

                # Perform transfer (split stack if partial)
                if move_qty >= item["qty"]:
                    src_list.remove(item)
                    moved = copy.deepcopy(item)
                else:
                    item["qty"] -= move_qty
                    moved = copy.deepcopy(item)
                    moved["id"] = new_id("itm")
                    moved["qty"] = move_qty

                # Merge if exact same item name & description exists in destination
                existing = next(
                    (
                        d
                        for d in dst_list
                        if d["name"].lower() == moved["name"].lower()
                        and d.get("description", "") == moved.get("description", "")
                        and bool(d.get("unidentified")) == bool(moved.get("unidentified"))
                    ),
                    None,
                )
                if existing:
                    existing["qty"] += moved["qty"]
                else:
                    dst_list.append(moved)

                self.save()
                await self.broadcast_state()
                return {"ok": True}

            # --- Initiative Tracker ---
            if action == "initiative_toggle":
                if not (is_dm or is_active_eb_owner):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can toggle the initiative tracker."}
                self.state["settings"]["initiative_enabled"] = bool(payload.get("enabled"))
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "initiative_submit":
                # Both players and DM (or active Encounter Builder owner) can roll digitally or enter a physical dice value
                can_run_init = is_dm or is_active_eb_owner
                source = payload.get("source", "digital")  # "digital" | "physical"
                target_pid = payload.get("player_id")
                token_id = payload.get("token_id")
                name = str(payload.get("name") or "").strip()
                faction = payload.get("faction", "player")
                hidden = bool(payload.get("hidden", False)) if can_run_init else False

                if not can_run_init:
                    target_pid = player_id
                    p = self.find_player(player_id)
                    if not p:
                        return {"ok": False, "error": "Player not found."}
                    name = p["sheet"].get("character_name") or p["name"]
                    faction = "player"
                    # Find player's token on active map
                    ptok = next(
                        (
                            t
                            for t in self.state["tokens"]
                            if t.get("owner_player_id") == player_id
                            and t["map_id"] == self.state["active_map_id"]
                        ),
                        None,
                    )
                    token_id = ptok["id"] if ptok else None
                    bonus = int(p["sheet"].get("initiative_bonus") or 0)
                else:
                    bonus = int(payload.get("bonus") or 0)
                    if target_pid:
                        p = self.find_player(target_pid)
                        if p and not name:
                            name = p["sheet"].get("character_name") or p["name"]
                        if p and "bonus" not in payload:
                            bonus = int(p["sheet"].get("initiative_bonus") or 0)
                    elif token_id:
                        t = self.find_token(token_id)
                        if t:
                            name = name or t["name"]
                            faction = t["faction"]
                            hidden = bool(payload.get("hidden", t.get("hidden", False)))

                if not name:
                    return {"ok": False, "error": "Combatant name is required."}

                if source == "physical":
                    try:
                        val = int(payload.get("value"))
                    except (ValueError, TypeError):
                        return {"ok": False, "error": "Enter a valid number for your physical roll."}
                    roll_note = f"Physical roll: {val}"
                else:
                    die = random.randint(1, 20)
                    val = die + bonus
                    mod_s = f"{bonus:+d}" if bonus else ""
                    roll_note = f"Rolled d20 ({die}){mod_s} = {val}"
                    # Also log into roll feed
                    self._append_roll(
                        actor_name=name,
                        actor_role="dm" if can_run_init and faction != "player" else "player",
                        label="Initiative",
                        expression=f"1d20{mod_s}",
                        result=val,
                        details=f"[{die}]{mod_s}",
                        source="digital",
                        secret_dm=hidden,
                    )

                if source == "physical":
                    self._append_roll(
                        actor_name=name,
                        actor_role="dm" if can_run_init and faction != "player" else "player",
                        label="Initiative (Physical)",
                        expression="Physical d20",
                        result=val,
                        details=f"Entered {val}",
                        source="physical",
                        secret_dm=hidden,
                    )

                init = self.state["initiative"]
                entries = init["entries"]
                # Preserve currently active entry across re-sort
                active_id = (
                    entries[init["active_index"]]["id"]
                    if entries and 0 <= init["active_index"] < len(entries)
                    else None
                )

                # Update existing entry for same player or token, or add new
                existing = None
                if target_pid:
                    existing = next((e for e in entries if e.get("player_id") == target_pid), None)
                elif token_id:
                    existing = next((e for e in entries if e.get("token_id") == token_id), None)

                if existing:
                    existing["value"] = val
                    existing["source"] = source
                    existing["name"] = name
                    existing["hidden"] = hidden
                    existing["note"] = roll_note
                else:
                    entries.append(
                        {
                            "id": new_id("ini"),
                            "name": name,
                            "faction": faction,
                            "player_id": target_pid,
                            "token_id": token_id,
                            "value": val,
                            "source": source,
                            "hidden": hidden,
                            "note": roll_note,
                        }
                    )

                entries.sort(key=lambda e: (-e["value"], e["name"].lower()))
                if active_id:
                    new_idx = next((i for i, e in enumerate(entries) if e["id"] == active_id), 0)
                    init["active_index"] = new_idx
                else:
                    init["active_index"] = 0

                self.save()
                await self.broadcast_state()
                return {"ok": True, "value": val}

            if action == "initiative_next":
                init = self.state["initiative"]
                entries = init["entries"]
                if not entries:
                    return {"ok": False, "error": "No combatants in initiative order."}
                current = entries[init["active_index"] % len(entries)]
                if not (is_dm or is_active_eb_owner):
                    allowed = (
                        self.state["settings"].get("allow_active_player_next_turn", True)
                        and current.get("player_id") == player_id
                    )
                    if not allowed:
                        return {"ok": False, "error": "Only the DM (or the active player) can advance the turn."}
                next_idx = init["active_index"] + 1
                if next_idx >= len(entries):
                    next_idx = 0
                    init["round"] = int(init.get("round", 1)) + 1
                init["active_index"] = next_idx
                self.save()
                await self.broadcast_state()
                active_entry = entries[next_idx]
                if active_entry.get("player_id"):
                    await self.send_toast(
                        f"It's YOUR turn! ({active_entry.get('name', 'Player')})",
                        level="success",
                        target_player_id=active_entry["player_id"],
                    )
                if len(entries) > 1:
                    on_deck = entries[(next_idx + 1) % len(entries)]
                    if on_deck.get("player_id") and on_deck.get("player_id") != active_entry.get("player_id"):
                        await self.send_toast(
                            f"On Deck — you're up next after {active_entry.get('name', 'active turn')}!",
                            level="info",
                            target_player_id=on_deck["player_id"],
                        )
                return {"ok": True}

            if action == "initiative_prev":
                if not (is_dm or is_active_eb_owner):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can go back a turn."}
                init = self.state["initiative"]
                entries = init["entries"]
                if not entries:
                    return {"ok": False, "error": "No combatants in initiative order."}
                prev_idx = init["active_index"] - 1
                if prev_idx < 0:
                    prev_idx = len(entries) - 1
                    init["round"] = max(1, int(init.get("round", 1)) - 1)
                init["active_index"] = prev_idx
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "initiative_remove":
                if not (is_dm or is_active_eb_owner):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can remove combatants."}
                eid = payload.get("entry_id")
                init = self.state["initiative"]
                init["entries"] = [e for e in init["entries"] if e["id"] != eid]
                if init["entries"]:
                    init["active_index"] = min(init["active_index"], len(init["entries"]) - 1)
                else:
                    init["active_index"] = 0
                    init["round"] = 1
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "initiative_clear":
                if not (is_dm or is_active_eb_owner):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can clear initiative."}
                self.state["initiative"] = default_initiative()
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "initiative_roll_all_tokens":
                if not (is_dm or is_active_eb_owner):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can auto-roll map tokens."}
                active_map_id = self.state["active_map_id"]
                init = self.state["initiative"]
                entries = init["entries"]
                for t in self.state["tokens"]:
                    if t["map_id"] != active_map_id:
                        continue
                    already = any(
                        (e.get("token_id") == t["id"])
                        or (t.get("owner_player_id") and e.get("player_id") == t.get("owner_player_id"))
                        for e in entries
                    )
                    if already:
                        continue
                    bonus = 0
                    if t.get("owner_player_id"):
                        p = self.find_player(t["owner_player_id"])
                        if p:
                            bonus = int(p["sheet"].get("initiative_bonus") or 0)
                    die = random.randint(1, 20)
                    entries.append(
                        {
                            "id": new_id("ini"),
                            "name": t["name"],
                            "faction": t["faction"],
                            "player_id": t.get("owner_player_id"),
                            "token_id": t["id"],
                            "value": die + bonus,
                            "source": "digital",
                            "hidden": bool(t.get("hidden", False)),
                            "note": f"Auto-rolled d20 ({die}){bonus:+d}" if bonus else f"Auto-rolled d20 ({die})",
                        }
                    )
                entries.sort(key=lambda e: (-e["value"], e["name"].lower()))
                init["active_index"] = 0
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            # --- Dice Roller (Digital & Physical) ---
            if action == "roll_dice":
                source = payload.get("source", "digital")  # "digital" | "physical"
                label = str(payload.get("label") or "Roll").strip()
                secret_dm = bool(payload.get("secret_dm", False)) if is_dm else False

                if is_dm:
                    actor_name = str(payload.get("actor_name") or "DM")
                    actor_role = "dm"
                else:
                    p = self.find_player(player_id)
                    actor_name = p["sheet"].get("character_name") if p else "Player"
                    actor_role = "player"

                if source == "physical":
                    try:
                        val = int(payload.get("value"))
                    except (ValueError, TypeError):
                        return {"ok": False, "error": "Enter the number you rolled on your physical dice."}
                    die_label = str(payload.get("expression") or "Physical Dice").strip()
                    roll = self._append_roll(
                        actor_name=actor_name,
                        actor_role=actor_role,
                        label=label,
                        expression=die_label,
                        result=val,
                        details="Physical dice roll",
                        source="physical",
                        secret_dm=secret_dm,
                    )
                else:
                    expr = str(payload.get("expression") or "1d20").strip()
                    try:
                        parsed = parse_and_roll_dice(expr)
                    except ValueError as e:
                        return {"ok": False, "error": str(e)}
                    roll = self._append_roll(
                        actor_name=actor_name,
                        actor_role=actor_role,
                        label=label,
                        expression=parsed["expression"],
                        result=parsed["total"],
                        details=parsed["details"],
                        source="digital",
                        secret_dm=secret_dm,
                    )
                self.save()
                await self.broadcast_state()
                return {"ok": True, "roll": roll}

            # --- DM Approval Queue (Exceptions & Restricted Actions) ---
            if action == "request_approval":
                if is_dm:
                    return {"ok": False, "error": "DM does not need approval."}
                me = self.find_player(player_id)
                if not me:
                    return {"ok": False, "error": "Player session not found."}
                req = {
                    "id": new_id("apr"),
                    "player_id": player_id,
                    "player_name": me["sheet"].get("character_name") or me["name"],
                    "action_type": str(payload.get("action_type") or "custom"),
                    "summary": str(payload.get("summary") or "Requested DM exception").strip(),
                    "payload": payload.get("payload") or {},
                    "created_at": now_ts(),
                }
                self.state["approvals"].append(req)
                self.save()
                await self.broadcast_state()
                await self.send_toast(
                    f"Approval requested by {req['player_name']}: {req['summary']}",
                    level="warning",
                    target_role="dm",
                )
                return {"ok": True, "request": req}

            if action == "populate_test_data":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can load test campaign data."}
                self.create_backup_snapshot("pre_demo")
                self.populate_test_data()
                await self.broadcast_state()
                return {"ok": True}

            if action == "reset_campaign":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can reset the campaign."}
                self.create_backup_snapshot("pre_reset")
                self.reset_campaign()
                await self.broadcast_state()
                return {"ok": True}

            # --- Map Room Zones (Pre-assigned rooms with 1-click reveal!) ---
            if action == "add_map_zone":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can assign room zones."}
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                zone = {
                    "id": new_id("zn"),
                    "name": str(payload.get("name") or f"Room {len(m.get('zones', [])) + 1}").strip(),
                    "x": round(float(payload.get("x", 60)), 1),
                    "y": round(float(payload.get("y", 60)), 1),
                    "w": max(40.0, round(float(payload.get("w", 260)), 1)),
                    "h": max(40.0, round(float(payload.get("h", 200)), 1)),
                    "revealed": bool(payload.get("revealed", False)),
                    "notes": str(payload.get("notes") or ""),
                }
                m.setdefault("zones", []).append(zone)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "zone": zone}

            if action == "update_map_zone":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can update room zones."}
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                zid = payload.get("zone_id")
                z = next((zn for zn in m.get("zones", []) if zn["id"] == zid), None)
                if not z:
                    return {"ok": False, "error": "Room zone not found."}
                was_revealed = bool(z.get("revealed"))
                for f in ("name", "x", "y", "w", "h", "revealed", "notes"):
                    if f in payload:
                        z[f] = payload[f]
                self.save()
                await self.broadcast_state()
                if not was_revealed and z.get("revealed"):
                    await self.send_toast(f"Room opened: {z['name']}", level="info")
                return {"ok": True, "zone": z}

            if action == "delete_map_zone":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can remove room zones."}
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                zid = payload.get("zone_id")
                m["zones"] = [zn for zn in m.get("zones", []) if zn["id"] != zid]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            # --- Chests / Interactive Map Props ---
            if action == "add_chest":
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "No active map."}
                if not can_manage_map(m["id"]):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can place chests or props."}
                chest = {
                    "id": new_id("ch"),
                    "map_id": m["id"],
                    "name": str(payload.get("name") or "Treasure Chest").strip(),
                    "kind": str(payload.get("kind") or "chest"),
                    "x": round(float(payload.get("x", m["width"] / 2)), 1),
                    "y": round(float(payload.get("y", m["height"] / 2)), 1),
                    "locked": bool(payload.get("locked", False)),
                    "opened": bool(payload.get("opened", False)),
                    "hidden": bool(payload.get("hidden", False)),
                    "notes": str(payload.get("notes") or ""),
                    "items": list(payload.get("items") or []),
                }
                self.state.setdefault("chests", []).append(chest)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "chest": chest}

            if action == "move_chest":
                ch = next((c for c in self.state.get("chests", []) if c["id"] == payload.get("chest_id")), None)
                if not ch:
                    return {"ok": False, "error": "Chest not found."}
                if not can_manage_map(ch.get("map_id")):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can move chests."}
                ch["x"] = round(float(payload.get("x", ch["x"])), 1)
                ch["y"] = round(float(payload.get("y", ch["y"])), 1)
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "update_chest":
                ch = next((c for c in self.state.get("chests", []) if c["id"] == payload.get("chest_id")), None)
                if not ch:
                    return {"ok": False, "error": "Chest not found."}
                if not can_manage_map(ch.get("map_id")):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can edit chests."}
                for f in ("name", "kind", "locked", "opened", "hidden", "notes", "items"):
                    if f in payload:
                        ch[f] = payload[f]
                self.save()
                await self.broadcast_state()
                return {"ok": True, "chest": ch}

            if action == "delete_chest":
                cid = payload.get("chest_id")
                ch = next((c for c in self.state.get("chests", []) if c["id"] == cid), None)
                if not ch:
                    return {"ok": False, "error": "Chest not found."}
                if not can_manage_map(ch.get("map_id")):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can delete chests."}
                self.state["chests"] = [c for c in self.state.get("chests", []) if c["id"] != cid]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "loot_chest":
                ch = next((c for c in self.state.get("chests", []) if c["id"] == payload.get("chest_id")), None)
                if not ch:
                    return {"ok": False, "error": "Chest not found."}
                if not is_dm and ch.get("locked") and not ch.get("opened"):
                    return {
                        "ok": False,
                        "error": f"{ch['name']} is locked! Ask the DM to unlock it.",
                        "can_request_approval": True,
                        "approval_hint": {
                            "action_type": "loot_chest",
                            "summary": f"Unlock & loot {ch['name']}",
                            "payload": payload,
                        },
                    }
                dest_type = payload.get("to_type") or "shared"
                dest_id = payload.get("to_id") or ("bag_of_holding" if dest_type == "shared" else player_id)
                dst_list = self._resolve_item_list(dest_type, dest_id)
                if dst_list is None:
                    return {"ok": False, "error": "Destination inventory not found."}

                item_id = payload.get("item_id")
                if item_id:
                    found = next((i for i in ch.get("items", []) if i["id"] == item_id), None)
                    if not found:
                        return {"ok": False, "error": "Item no longer in chest."}
                    ch["items"].remove(found)
                    dst_list.append(copy.deepcopy(found))
                else:
                    for it in list(ch.get("items", [])):
                        dst_list.append(copy.deepcopy(it))
                    ch["items"] = []
                ch["locked"] = False
                ch["opened"] = True
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            # --- Saved Rooms / Room Builder (DM only) ---
            if action == "save_room":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can save rooms."}
                rid = payload.get("id") or new_id("room")
                room = {
                    "id": rid,
                    "name": str(payload.get("name") or "New Room").strip(),
                    "description": str(payload.get("description") or "").strip(),
                    "image_url": _sanitize_local_image_url(
                        payload.get("image_url"),
                        default="/static/assets/default-dungeon-map.png",
                    ),
                    "width": int(payload.get("width") or 1344),
                    "height": int(payload.get("height") or 756),
                    "grid_size": max(20, min(240, int(payload.get("grid_size") or 64))),
                    "tokens": list(payload.get("tokens") or []),
                    "chests": list(payload.get("chests") or []),
                }
                rooms = self.state.setdefault("saved_rooms", [])
                idx = next((i for i, r in enumerate(rooms) if r["id"] == rid), None)
                if idx is not None:
                    rooms[idx] = room
                else:
                    rooms.append(room)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "room": room}

            if action == "save_current_map_as_room":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can save rooms."}
                m = self.find_map(self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "No active map."}
                rname = str(payload.get("name") or f"{m['name']} Preset").strip()
                room_tokens = [
                    copy.deepcopy(t)
                    for t in self.state["tokens"]
                    if t["map_id"] == m["id"] and t.get("faction") != "player"
                ]
                room_chests = [
                    copy.deepcopy(c)
                    for c in self.state.get("chests", [])
                    if c["map_id"] == m["id"]
                ]
                room = {
                    "id": new_id("room"),
                    "name": rname,
                    "description": str(payload.get("description") or "Saved from live battle map.").strip(),
                    "image_url": m["image_url"],
                    "width": m["width"],
                    "height": m["height"],
                    "grid_size": m.get("grid_size", 64),
                    "tokens": room_tokens,
                    "chests": room_chests,
                }
                self.state.setdefault("saved_rooms", []).append(room)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "room": room}

            if action == "load_room":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can load saved rooms."}
                rid = payload.get("room_id")
                room = next((r for r in self.state.get("saved_rooms", []) if r["id"] == rid), None)
                if not room:
                    return {"ok": False, "error": "Saved room not found."}
                self.create_backup_snapshot("pre_load_room")

                map_id = f"loaded_{room['id']}"
                existing_map = self.find_map(map_id)
                new_map = {
                    "id": map_id,
                    "name": room["name"],
                    "image_url": room["image_url"],
                    "width": room["width"],
                    "height": room["height"],
                    "grid_enabled": True,
                    "grid_size": room.get("grid_size", 64),
                    "grid_offset_x": 0,
                    "grid_offset_y": 0,
                    "grid_opacity": 0.22,
                    "snap_to_grid": False,
                    "camera_bookmarks": [],
                    "fog_enabled": False,
                    "fog_default_hidden": True,
                    "fog_strokes": [],
                    "exploration_mode": False,
                    "zones": [],
                }
                if existing_map:
                    idx = self.state["maps"].index(existing_map)
                    self.state["maps"][idx] = new_map
                else:
                    self.state["maps"].append(new_map)

                # Clear previous non-player tokens and chests on this room's loaded map, then spawn fresh copies
                self.state["tokens"] = [
                    t for t in self.state["tokens"] if not (t["map_id"] == map_id and t.get("faction") != "player")
                ]
                self.state["chests"] = [c for c in self.state.get("chests", []) if c["map_id"] != map_id]

                for rt in room.get("tokens", []):
                    tc = copy.deepcopy(rt)
                    tc["id"] = new_id("tok")
                    tc["map_id"] = map_id
                    tc.setdefault("owner_player_id", None)
                    tc.setdefault("temp_hp", 0)
                    tc.setdefault("conditions", [])
                    self.state["tokens"].append(tc)

                for rc in room.get("chests", []):
                    cc = copy.deepcopy(rc)
                    cc["id"] = new_id("ch")
                    cc["map_id"] = map_id
                    self.state.setdefault("chests", []).append(cc)

                self.state["active_map_id"] = map_id
                self.ensure_player_tokens_on_map(map_id)
                self.save()
                await self.broadcast_state()
                await self.send_toast(f"Loaded room: {room['name']}", level="info")
                return {"ok": True, "map_id": map_id}

            if action == "delete_room":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can delete saved rooms."}
                rid = payload.get("room_id")
                self.state["saved_rooms"] = [r for r in self.state.get("saved_rooms", []) if r["id"] != rid]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            # --- Custom Enemy Library (DM only) ---
            if action == "save_enemy_template":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can edit the Enemy Library."}
                tid = payload.get("id") or new_id("et")
                raw_ab = payload.get("abilities") if isinstance(payload.get("abilities"), dict) else {}
                abilities = {
                    k: max(1, min(30, int(raw_ab.get(k, 10) or 10)))
                    for k in ("str", "dex", "con", "int", "wis", "cha")
                }
                raw_attacks = payload.get("attacks") if isinstance(payload.get("attacks"), list) else []
                attacks = [
                    {
                        "name": str(a.get("name") or "Attack").strip(),
                        "bonus": str(a.get("bonus") or "+0").strip(),
                        "damage": str(a.get("damage") or "1d6").strip(),
                        "notes": str(a.get("notes") or "").strip(),
                    }
                    for a in raw_attacks
                    if isinstance(a, dict) and str(a.get("name") or "").strip()
                ]
                tpl = {
                    "id": tid,
                    "name": str(payload.get("name") or "Custom Enemy").strip(),
                    "size": payload.get("size") if payload.get("size") in TOKEN_SIZE_SCALES else "medium",
                    "creature_type": str(payload.get("creature_type") or "Humanoid").strip(),
                    "cr": str(payload.get("cr") or "1").strip(),
                    "hp": max(1, int(payload.get("hp", 20) or 20)),
                    "ac": max(1, int(payload.get("ac", 12) or 12)),
                    "speed": str(payload.get("speed") or "30 ft").strip(),
                    "abilities": abilities,
                    "attacks": attacks,
                    "traits": str(payload.get("traits") or "").strip(),
                    "notes": str(payload.get("notes") or "").strip(),
                    "color": "#dc2626",
                }
                lst = self.state.setdefault("enemy_templates", [])
                idx = next((i for i, e in enumerate(lst) if e["id"] == tid), None)
                if idx is not None:
                    lst[idx] = tpl
                else:
                    lst.append(tpl)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "template": tpl}

            if action == "delete_enemy_template":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can delete enemy templates."}
                tid = payload.get("template_id")
                self.state["enemy_templates"] = [e for e in self.state.get("enemy_templates", []) if e["id"] != tid]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "spawn_enemy_template":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can spawn enemies."}
                tpl = next((e for e in self.state.get("enemy_templates", []) if e["id"] == payload.get("template_id")), None)
                if not tpl:
                    return {"ok": False, "error": "Enemy template not found."}
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "No active map."}
                token = {
                    "id": new_id("tok"),
                    "map_id": m["id"],
                    "name": tpl["name"],
                    "faction": "enemy",
                    "owner_player_id": None,
                    "size": tpl["size"],
                    "x": round(float(payload.get("x", m["width"] / 2)), 1),
                    "y": round(float(payload.get("y", m["height"] / 2)), 1),
                    "hp": tpl["hp"],
                    "max_hp": tpl["hp"],
                    "temp_hp": 0,
                    "ac": int(tpl.get("ac", 12) or 12),
                    "cr": str(tpl.get("cr") or ""),
                    "speed": str(tpl.get("speed") or "30 ft"),
                    "creature_type": str(tpl.get("creature_type") or ""),
                    "abilities": copy.deepcopy(
                        tpl.get("abilities")
                        or {"str": 10, "dex": 10, "con": 10, "int": 10, "wis": 10, "cha": 10}
                    ),
                    "attacks": copy.deepcopy(tpl.get("attacks") or []),
                    "traits": str(tpl.get("traits") or ""),
                    "hidden": bool(payload.get("hidden", False)),
                    "conditions": [],
                    "color": "#dc2626",
                    "notes": str(tpl.get("notes") or "").strip(),
                }
                self.state["tokens"].append(token)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "token": token}

            # --- Custom Item Library (DM only) ---
            if action == "save_item_template":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can edit the Item Library."}
                tid = payload.get("id") or new_id("it")
                tpl = normalize_item(payload, keep_id=False, is_dm=True)
                tpl["id"] = tid
                tpl["qty"] = 1
                lst = self.state.setdefault("item_templates", [])
                idx = next((i for i, it in enumerate(lst) if it["id"] == tid), None)
                if idx is not None:
                    lst[idx] = tpl
                else:
                    lst.append(tpl)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "template": tpl}

            if action == "delete_item_template":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can delete item templates."}
                tid = payload.get("template_id")
                self.state["item_templates"] = [it for it in self.state.get("item_templates", []) if it["id"] != tid]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "spawn_item_template":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can spawn items from the library."}
                tpl = next((it for it in self.state.get("item_templates", []) if it["id"] == payload.get("template_id")), None)
                if not tpl:
                    return {"ok": False, "error": "Item template not found."}
                qty = max(1, int(payload.get("qty", 1) or 1))
                item = normalize_item(tpl, keep_id=False, is_dm=True)
                item["qty"] = qty
                item["hidden"] = False
                t_type = payload.get("target_type", "shared")
                t_id = payload.get("target_id") or "bag_of_holding"
                if t_type == "chest":
                    ch = next((c for c in self.state.get("chests", []) if c["id"] == t_id), None)
                    if not ch:
                        return {"ok": False, "error": "Chest not found."}
                    ch.setdefault("items", []).append(item)
                else:
                    dst = self._resolve_item_list(t_type, t_id)
                    if dst is None:
                        return {"ok": False, "error": "Target inventory not found."}
                    dst.append(item)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "item": item}

            if action == "duplicate_token":
                tok = self.find_token(payload.get("token_id"))
                if not tok:
                    return {"ok": False, "error": "Token not found."}
                if not can_manage_map(tok.get("map_id")):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can duplicate tokens."}
                self._push_undo(f"Duplicate {tok['name']}")
                clone = copy.deepcopy(tok)
                clone["id"] = new_id("tok")
                clone["owner_player_id"] = None
                if clone["faction"] == "player":
                    clone["faction"] = "ally"
                clone_name, clone_ring = self._next_numbered_name_and_ring(
                    clone["map_id"], clone["name"], clone["faction"], force_number=True
                )
                clone["name"] = clone_name
                if clone_ring:
                    clone["ring_color"] = clone_ring
                m_obj = self.find_map(clone["map_id"])
                step = float((m_obj or {}).get("grid_size") or 64.0)
                nx, ny = self._find_adjacent_spot(m_obj, float(tok["x"]), float(tok["y"]), step=max(44.0, min(96.0, step)))
                clone["x"] = nx
                clone["y"] = ny
                self.state["tokens"].append(clone)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "token": clone}

            # =========================================================
            # PRESAVED PLAYER UPDATES / UPGRADES (DM-ONLY)
            # Overwrites selected stats while ADDING to inventory/coins/spells
            # =========================================================
            if action == "save_presaved_update":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can manage presaved upgrades."}
                updates = self.state.setdefault("presaved_updates", [])
                upd_id = str(payload.get("id") or "").strip() or new_id("upg")
                title = str(payload.get("title") or "Untitled Upgrade").strip() or "Untitled Upgrade"
                description = str(payload.get("description") or "").strip()
                target_pid = payload.get("target_player_id") or None

                # Parse selective stat overrides (only non-None keys are saved)
                raw_stats = payload.get("stat_overrides") or {}
                stat_overrides: dict[str, Any] = {}
                for int_key in ("level", "max_hp", "hp", "temp_hp", "ac", "proficiency_bonus", "initiative_bonus"):
                    v = raw_stats.get(int_key)
                    if v is not None and str(v).strip() != "":
                        try:
                            stat_overrides[int_key] = int(v)
                        except (ValueError, TypeError):
                            pass
                for str_key in ("speed", "hit_dice", "class_name", "race"):
                    v = raw_stats.get(str_key)
                    if v is not None and str(v).strip() != "":
                        stat_overrides[str_key] = str(v).strip()

                raw_ab = raw_stats.get("abilities") or {}
                ab_clean: dict[str, int] = {}
                for ab_k in ("str", "dex", "con", "int", "wis", "cha"):
                    v = raw_ab.get(ab_k)
                    if v is not None and str(v).strip() != "":
                        try:
                            ab_clean[ab_k] = max(1, min(30, int(v)))
                        except (ValueError, TypeError):
                            pass
                if ab_clean:
                    stat_overrides["abilities"] = ab_clean

                raw_slots = raw_stats.get("spell_slots_max") or {}
                slots_clean: dict[str, int] = {}
                for lvl in range(1, 10):
                    v = raw_slots.get(str(lvl))
                    if v is not None and str(v).strip() != "":
                        try:
                            slots_clean[str(lvl)] = max(0, int(v))
                        except (ValueError, TypeError):
                            pass
                if slots_clean:
                    stat_overrides["spell_slots_max"] = slots_clean

                add_items_clean = []
                for it in payload.get("add_items") or []:
                    iname = str(it.get("name") or "").strip()
                    if not iname:
                        continue
                    add_items_clean.append(
                        {
                            "name": iname,
                            "qty": max(1, int(it.get("qty") or 1)),
                            "weight": max(0.0, float(it.get("weight") or 0.0)),
                            "category": str(it.get("category") or "Gear").strip() or "Gear",
                            "rarity": str(it.get("rarity") or "Common").strip() or "Common",
                            "description": str(it.get("description") or "").strip(),
                            "unidentified": bool(it.get("unidentified", False)),
                        }
                    )

                raw_cur = payload.get("add_currency") or {}
                add_currency = {}
                for coin in ("cp", "sp", "ep", "gp", "pp"):
                    try:
                        add_currency[coin] = max(0, int(raw_cur.get(coin) or 0))
                    except (ValueError, TypeError):
                        add_currency[coin] = 0

                add_spells_clean = []
                for sp in payload.get("add_spells") or []:
                    sname = str(sp.get("name") or "").strip()
                    if not sname:
                        continue
                    add_spells_clean.append(
                        {
                            "name": sname,
                            "level": max(0, min(9, int(sp.get("level") or 0))),
                            "prepared": bool(sp.get("prepared", True)),
                            "notes": str(sp.get("notes") or "").strip(),
                        }
                    )

                add_conditions = [
                    str(c).strip()
                    for c in (payload.get("add_conditions") or [])
                    if str(c).strip()
                ]

                existing = next((u for u in updates if u["id"] == upd_id), None)
                record = {
                    "id": upd_id,
                    "title": title,
                    "description": description,
                    "target_player_id": target_pid,
                    "stat_overrides": stat_overrides,
                    "heal_to_max": bool(payload.get("heal_to_max", False)),
                    "xp_add": max(0, int(payload.get("xp_add") or 0)),
                    "add_items": add_items_clean,
                    "add_currency": add_currency,
                    "add_spells": add_spells_clean,
                    "add_conditions": add_conditions,
                    "append_features": str(payload.get("append_features") or "").strip(),
                    "append_notes": str(payload.get("append_notes") or "").strip(),
                    "pushed_history": existing.get("pushed_history", []) if existing else [],
                    "created_at": existing.get("created_at", now_ts()) if existing else now_ts(),
                }
                if existing:
                    existing.clear()
                    existing.update(record)
                else:
                    updates.insert(0, record)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "presaved_update": record}

            if action == "delete_presaved_update":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can delete presaved upgrades."}
                upd_id = payload.get("update_id")
                self.state["presaved_updates"] = [
                    u for u in self.state.get("presaved_updates", []) if u["id"] != upd_id
                ]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "push_presaved_update":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can push presaved upgrades."}
                upd_id = payload.get("update_id")
                upd = next(
                    (u for u in self.state.get("presaved_updates", []) if u["id"] == upd_id),
                    None,
                )
                if not upd:
                    return {"ok": False, "error": "Presaved upgrade not found."}

                raw_pids = payload.get("player_ids")
                if not raw_pids:
                    if upd.get("target_player_id"):
                        raw_pids = [upd["target_player_id"]]
                    else:
                        return {"ok": False, "error": "Select at least one player to push this upgrade to."}

                targets = [self.find_player(pid) for pid in raw_pids]
                targets = [p for p in targets if p is not None]
                if not targets:
                    return {"ok": False, "error": "No valid target players found."}

                stats = upd.get("stat_overrides") or {}
                add_items = upd.get("add_items") or []
                add_cur = upd.get("add_currency") or {}
                add_spells = upd.get("add_spells") or []
                add_conds = upd.get("add_conditions") or []
                xp_add = int(upd.get("xp_add") or 0)
                heal_to_max = bool(upd.get("heal_to_max", False))
                app_feat = str(upd.get("append_features") or "").strip()
                app_notes = str(upd.get("append_notes") or "").strip()

                pushed_names: list[str] = []
                for p in targets:
                    sheet = p["sheet"]
                    # 1. Selective stat overwrites (only fields present in stat_overrides!)
                    for k in (
                        "level",
                        "max_hp",
                        "hp",
                        "temp_hp",
                        "ac",
                        "proficiency_bonus",
                        "initiative_bonus",
                        "speed",
                        "hit_dice",
                        "class_name",
                        "race",
                    ):
                        if k in stats and stats[k] is not None:
                            sheet[k] = stats[k]
                    if heal_to_max:
                        sheet["hp"] = sheet["max_hp"]
                    if xp_add > 0:
                        sheet["xp"] = int(sheet.get("xp") or 0) + xp_add

                    if isinstance(stats.get("abilities"), dict):
                        ab_dict = sheet.setdefault("abilities", {})
                        for ab_k, score_val in stats["abilities"].items():
                            if ab_k in ab_dict:
                                ab_dict[ab_k]["score"] = int(score_val)

                    if isinstance(stats.get("spell_slots_max"), dict):
                        sc = sheet.setdefault("spellcasting", {})
                        slots = sc.setdefault("slots", {})
                        for lvl_s, mx_val in stats["spell_slots_max"].items():
                            slot_obj = slots.setdefault(str(lvl_s), {"max": 0, "used": 0})
                            slot_obj["max"] = max(0, int(mx_val))

                    # 2. ADD to inventory — NEVER overwrites existing items!
                    inv = sheet.setdefault("inventory", [])
                    for it in add_items:
                        iname = str(it.get("name") or "").strip()
                        if not iname:
                            continue
                        qty_add = max(1, int(it.get("qty") or 1))
                        match = next(
                            (
                                ex
                                for ex in inv
                                if ex.get("name", "").strip().lower() == iname.lower()
                                and ex.get("rarity", "Common") == it.get("rarity", "Common")
                            ),
                            None,
                        )
                        if match:
                            match["qty"] = int(match.get("qty") or 1) + qty_add
                        else:
                            inv.append(
                                {
                                    "id": new_id("itm"),
                                    "name": iname,
                                    "qty": qty_add,
                                    "weight": max(0.0, float(it.get("weight") or 0.0)),
                                    "category": it.get("category") or "Gear",
                                    "rarity": it.get("rarity") or "Common",
                                    "description": it.get("description") or "",
                                    "unidentified": bool(it.get("unidentified", False)),
                                }
                            )

                    # 3. ADD currency without overwriting existing coins
                    cur = sheet.setdefault("currency", {"cp": 0, "sp": 0, "ep": 0, "gp": 0, "pp": 0})
                    for coin in ("cp", "sp", "ep", "gp", "pp"):
                        add_c = int(add_cur.get(coin) or 0)
                        if add_c > 0:
                            cur[coin] = int(cur.get(coin) or 0) + add_c

                    # 4. ADD spells without wiping known spells
                    if add_spells:
                        sc = sheet.setdefault("spellcasting", {})
                        sp_list = sc.setdefault("spells", [])
                        existing_sp_names = {s.get("name", "").strip().lower() for s in sp_list}
                        for sp in add_spells:
                            sname = str(sp.get("name") or "").strip()
                            if sname and sname.lower() not in existing_sp_names:
                                sp_list.append(
                                    {
                                        "id": new_id("sp"),
                                        "name": sname,
                                        "level": max(0, min(9, int(sp.get("level") or 0))),
                                        "prepared": bool(sp.get("prepared", True)),
                                        "notes": sp.get("notes") or "",
                                    }
                                )
                                existing_sp_names.add(sname.lower())

                    # 5. ADD conditions & append features/notes cleanly
                    if add_conds:
                        conds = sheet.setdefault("conditions", [])
                        for c in add_conds:
                            if c not in conds:
                                conds.append(c)
                    if app_feat:
                        prev_f = str(sheet.get("features") or "").strip()
                        sheet["features"] = f"{prev_f}\n{app_feat}".strip() if prev_f else app_feat
                    if app_notes:
                        prev_n = str(sheet.get("notes") or "").strip()
                        sheet["notes"] = f"{prev_n}\n{app_notes}".strip() if prev_n else app_notes

                    p["sheet"] = clamp_basic_sheet_rules(sheet)
                    self.sync_player_sheet_to_tokens(p)
                    char_label = p["sheet"].get("character_name") or p["name"]
                    pushed_names.append(char_label)
                    upd.setdefault("pushed_history", []).insert(
                        0,
                        {
                            "player_id": p["id"],
                            "player_name": char_label,
                            "pushed_at": now_ts(),
                        },
                    )
                    upd["pushed_history"] = upd["pushed_history"][:20]

                self.save()
                await self.broadcast_state()
                for p in targets:
                    item_note = f" (+{len(add_items)} item type(s) added to inventory)" if add_items else ""
                    await self.send_toast(
                        f"DM pushed upgrade: {upd['title']}{item_note}",
                        level="success",
                        target_player_id=p["id"],
                    )
                return {"ok": True, "pushed_to": pushed_names}

            # =========================================================
            # DM-INITIATED DIRECT MESSAGES & SECRET GROUP CHANNELS
            # Players can NEVER initiate threads or message each other freely
            # =========================================================
            if action == "create_dm_thread":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can initiate secret messages or groups."}
                kind = str(payload.get("kind") or "dm").lower()
                if kind not in ("dm", "group"):
                    kind = "dm"
                raw_members = payload.get("member_player_ids") or []
                member_ids = []
                for pid in raw_members:
                    if self.find_player(pid) and pid not in member_ids:
                        member_ids.append(pid)
                if not member_ids:
                    return {"ok": False, "error": "Select at least one player for this thread."}
                if kind == "dm":
                    member_ids = member_ids[:1]

                reply_mode = str(payload.get("reply_mode") or "dm_only")
                if reply_mode not in ("dm_only", "all_members", "selected"):
                    reply_mode = "dm_only"
                raw_reply_ids = payload.get("reply_allowed_player_ids") or []
                reply_allowed = [pid for pid in raw_reply_ids if pid in member_ids]
                if reply_mode == "all_members":
                    reply_allowed = list(member_ids)
                elif reply_mode == "dm_only":
                    reply_allowed = []

                title = str(payload.get("title") or "").strip()
                if not title:
                    if kind == "dm":
                        tp = self.find_player(member_ids[0])
                        cname = (tp["sheet"].get("character_name") or tp["name"]) if tp else "Player"
                        title = f"Secret Whisper · {cname}"
                    else:
                        title = "Secret DM Group"

                messages: list[dict[str, Any]] = []
                init_text = str(payload.get("initial_message") or "").strip()
                if init_text:
                    messages.append(
                        {
                            "id": new_id("msg"),
                            "sender_role": "dm",
                            "sender_player_id": None,
                            "sender_name": "Dungeon Master",
                            "text": init_text,
                            "created_at": now_ts(),
                        }
                    )

                thread = {
                    "id": new_id("thr"),
                    "title": title,
                    "kind": kind,
                    "member_player_ids": member_ids,
                    "reply_mode": reply_mode,
                    "reply_allowed_player_ids": reply_allowed,
                    "closed": False,
                    "created_at": now_ts(),
                    "updated_at": now_ts(),
                    "messages": messages,
                }
                self.state.setdefault("dm_threads", []).insert(0, thread)
                self.save()
                await self.broadcast_state()
                for pid in member_ids:
                    await self.send_toast(
                        f"New secret message from DM: {title}",
                        level="info",
                        target_player_id=pid,
                    )
                return {"ok": True, "thread": thread}

            if action == "update_dm_thread":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can update message thread settings."}
                thr_id = payload.get("thread_id")
                thr = next((t for t in self.state.get("dm_threads", []) if t["id"] == thr_id), None)
                if not thr:
                    return {"ok": False, "error": "Message thread not found."}
                if "title" in payload and str(payload["title"]).strip():
                    thr["title"] = str(payload["title"]).strip()
                if "member_player_ids" in payload:
                    valid_m = []
                    for pid in payload["member_player_ids"] or []:
                        if self.find_player(pid) and pid not in valid_m:
                            valid_m.append(pid)
                    thr["member_player_ids"] = valid_m
                    if len(valid_m) > 1:
                        thr["kind"] = "group"
                    thr["reply_allowed_player_ids"] = [
                        pid for pid in thr.get("reply_allowed_player_ids", []) if pid in valid_m
                    ]
                if "reply_mode" in payload and payload["reply_mode"] in ("dm_only", "all_members", "selected"):
                    thr["reply_mode"] = payload["reply_mode"]
                    if thr["reply_mode"] == "all_members":
                        thr["reply_allowed_player_ids"] = list(thr["member_player_ids"])
                    elif thr["reply_mode"] == "dm_only":
                        thr["reply_allowed_player_ids"] = []
                if "reply_allowed_player_ids" in payload:
                    thr["reply_allowed_player_ids"] = [
                        pid
                        for pid in (payload["reply_allowed_player_ids"] or [])
                        if pid in thr["member_player_ids"]
                    ]
                if "closed" in payload:
                    thr["closed"] = bool(payload["closed"])
                thr["updated_at"] = now_ts()
                self.save()
                await self.broadcast_state()
                return {"ok": True, "thread": thr}

            if action == "remove_thread_member":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can remove players from threads."}
                thr_id = payload.get("thread_id")
                pid = payload.get("player_id")
                thr = next((t for t in self.state.get("dm_threads", []) if t["id"] == thr_id), None)
                if not thr:
                    return {"ok": False, "error": "Message thread not found."}
                thr["member_player_ids"] = [m for m in thr.get("member_player_ids", []) if m != pid]
                thr["reply_allowed_player_ids"] = [
                    m for m in thr.get("reply_allowed_player_ids", []) if m != pid
                ]
                thr["updated_at"] = now_ts()
                self.save()
                await self.broadcast_state()
                return {"ok": True, "thread": thr}

            if action == "delete_dm_thread":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can delete message threads."}
                thr_id = payload.get("thread_id")
                self.state["dm_threads"] = [
                    t for t in self.state.get("dm_threads", []) if t["id"] != thr_id
                ]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "send_dm_message":
                thr_id = payload.get("thread_id")
                text = str(payload.get("text") or "").strip()
                if not text:
                    return {"ok": False, "error": "Message cannot be empty."}
                thr = next((t for t in self.state.get("dm_threads", []) if t["id"] == thr_id), None)
                if not thr:
                    return {"ok": False, "error": "Message thread not found."}

                if is_dm:
                    msg = {
                        "id": new_id("msg"),
                        "sender_role": "dm",
                        "sender_player_id": None,
                        "sender_name": "Dungeon Master",
                        "text": text,
                        "created_at": now_ts(),
                    }
                    thr.setdefault("messages", []).append(msg)
                    thr["updated_at"] = now_ts()
                    self.save()
                    await self.broadcast_state()
                    for pid in thr.get("member_player_ids", []):
                        await self.send_toast(
                            f"DM whisper ({thr['title']}): {text[:60]}",
                            level="info",
                            target_player_id=pid,
                        )
                    return {"ok": True, "message": msg}
                else:
                    # Player reply — strictly verify membership, open status, and reply permission!
                    if player_id not in (thr.get("member_player_ids") or []):
                        return {"ok": False, "error": "You are not a member of this thread."}
                    if thr.get("closed"):
                        return {"ok": False, "error": "This thread has been closed by the DM."}
                    rmode = thr.get("reply_mode", "dm_only")
                    allowed_ids = thr.get("reply_allowed_player_ids") or []
                    can_reply = rmode == "all_members" or (
                        rmode == "selected" and player_id in allowed_ids
                    )
                    if not can_reply:
                        return {"ok": False, "error": "Replies are disabled for you in this DM thread."}
                    sender = self.find_player(player_id)
                    sender_name = (
                        (sender["sheet"].get("character_name") or sender["name"]) if sender else "Player"
                    )
                    msg = {
                        "id": new_id("msg"),
                        "sender_role": "player",
                        "sender_player_id": player_id,
                        "sender_name": sender_name,
                        "text": text,
                        "created_at": now_ts(),
                    }
                    thr.setdefault("messages", []).append(msg)
                    thr["updated_at"] = now_ts()
                    self.save()
                    await self.broadcast_state()
                    await self.send_toast(
                        f"{sender_name} replied in {thr['title']}",
                        level="info",
                        target_role="dm",
                    )
                    return {"ok": True, "message": msg}

            # =========================================================
            # TYPED ITEM INTEGRATION: EQUIP / USE / CHARGES
            # =========================================================
            if action == "toggle_equip_item":
                target_pid = payload.get("player_id") or player_id
                target_player = self.find_player(target_pid)
                if not target_player:
                    return {"ok": False, "error": "Player not found."}
                if not is_dm and target_player["id"] != player_id:
                    return {"ok": False, "error": "You can only equip your own items."}
                if not is_dm and not target_player["permissions"].get("can_edit_sheet", True):
                    return {"ok": False, "error": "Your character sheet is locked by the DM."}

                item_id = str(payload.get("item_id") or "")
                inv = target_player["sheet"].setdefault("inventory", [])
                target_item = next((it for it in inv if it.get("id") == item_id), None)
                if not target_item:
                    return {"ok": False, "error": "Item not found in inventory."}

                new_eq = bool(payload.get("equipped")) if "equipped" in payload else (not bool(target_item.get("equipped", False)))
                itype = target_item.get("item_type") or ""

                # Only one suit of armor or shield equipped at once
                if new_eq and itype in ("armor", "shield"):
                    for other in inv:
                        if other.get("id") != item_id and other.get("item_type") == itype and other.get("equipped"):
                            other["equipped"] = False

                target_item["equipped"] = new_eq
                if "attuned" in payload:
                    target_item["attuned"] = bool(payload.get("attuned"))
                elif not new_eq:
                    target_item["attuned"] = False

                sync_sheet = bool(payload.get("sync_sheet", True))
                if sync_sheet:
                    sheet = target_player["sheet"]
                    # Sync weapon attack entry automatically
                    if itype in ("sword", "melee_weapon", "ranged_weapon"):
                        attacks = sheet.setdefault("attacks", [])
                        atk_id = f"atk_itm_{target_item['id']}"
                        attacks[:] = [a for a in attacks if a.get("id") != atk_id and a.get("source_item_id") != target_item["id"]]
                        if new_eq:
                            attacks.append(build_weapon_attack_from_item(sheet, target_item))
                    # Sync AC automatically when armor/shield/AC wondrous item changes
                    if itype in ("armor", "shield") or (itype == "wondrous" and int((target_item.get("props") or {}).get("ac_bonus", 0) or 0) != 0):
                        calc_ac = compute_equipped_ac(sheet)
                        if calc_ac is not None:
                            sheet["ac"] = calc_ac

                self.save()
                await self.broadcast_state()
                return {"ok": True, "equipped": new_eq, "ac": target_player["sheet"].get("ac")}

            if action == "use_item":
                target_pid = payload.get("player_id") or player_id
                target_player = self.find_player(target_pid)
                if not target_player:
                    return {"ok": False, "error": "Player not found."}
                if not is_dm and target_player["id"] != player_id:
                    return {"ok": False, "error": "You can only use your own items."}
                if not is_dm and not target_player["permissions"].get("can_edit_sheet", True):
                    return {"ok": False, "error": "Your inventory is locked by the DM."}

                item_id = str(payload.get("item_id") or "")
                mode = str(payload.get("mode") or "use")  # "use" | "spend_charge" | "recharge"
                inv = target_player["sheet"].setdefault("inventory", [])
                idx_item = next((i for i, it in enumerate(inv) if it.get("id") == item_id), None)
                if idx_item is None:
                    return {"ok": False, "error": "Item not found."}
                it = inv[idx_item]
                props = it.setdefault("props", {})
                actor_name = target_player["sheet"].get("character_name") or target_player["name"]
                sheet = target_player["sheet"]

                if mode == "recharge":
                    mc = int(props.get("max_charges", 0) or 0)
                    if mc <= 0:
                        return {"ok": False, "error": "This item does not have charges."}
                    amt = int(payload.get("amount", 0) or 0)
                    cur_c = int(props.get("charges", 0) or 0)
                    props["charges"] = mc if amt <= 0 else min(mc, cur_c + amt)
                    self.save()
                    await self.broadcast_state()
                    return {"ok": True, "charges": props["charges"]}

                if mode == "spend_charge" or (int(props.get("max_charges", 0) or 0) > 0 and it.get("item_type") in ("wand_staff", "wondrous")):
                    mc = int(props.get("max_charges", 0) or 0)
                    cur_c = int(props.get("charges", mc) or 0)
                    spend = max(1, int(payload.get("amount", 1) or 1))
                    if cur_c < spend:
                        return {"ok": False, "error": f"Not enough charges ({cur_c}/{mc} remaining)."}
                    props["charges"] = cur_c - spend
                    self._append_roll(
                        actor_name=actor_name,
                        actor_role="player" if not is_dm else "dm",
                        label=f"Used {it['name']}",
                        expression=f"-{spend} charge ({props['charges']}/{mc} left)",
                        result=props["charges"],
                        details=it.get("description") or "Expended magical charge.",
                        source="digital",
                    )
                    self.save()
                    await self.broadcast_state()
                    return {"ok": True, "charges": props["charges"]}

                # Consumable / Potion / Scroll / Tool with uses
                roll_info = None
                healed = 0
                effect_dice = str(props.get("effect_dice") or "").strip()
                if effect_dice:
                    try:
                        roll_info = parse_and_roll_dice(effect_dice)
                    except ValueError:
                        roll_info = None

                if it.get("item_type") == "potion" and str(props.get("effect_kind") or "").lower() == "healing" and roll_info:
                    healed = max(0, int(roll_info["total"]))
                    max_hp = max(1, int(sheet.get("max_hp", 1) or 1))
                    sheet["hp"] = min(max_hp, int(sheet.get("hp", 0) or 0) + healed)
                    for tok in self.state["tokens"]:
                        if tok.get("owner_player_id") == target_player["id"]:
                            tok["hp"] = sheet["hp"]

                # Decrement uses or qty
                max_uses = int(props.get("max_uses", 0) or 0)
                if max_uses > 1:
                    cur_u = int(props.get("uses", max_uses) or 0)
                    if cur_u <= 1:
                        if int(it.get("qty", 1) or 1) > 1:
                            it["qty"] = int(it["qty"]) - 1
                            props["uses"] = max_uses
                        else:
                            inv.pop(idx_item)
                    else:
                        props["uses"] = cur_u - 1
                else:
                    if int(it.get("qty", 1) or 1) > 1:
                        it["qty"] = int(it["qty"]) - 1
                    else:
                        inv.pop(idx_item)

                if roll_info:
                    detail_txt = f"{roll_info['details']}" + (f" (Healed +{healed} HP -> {sheet['hp']}/{sheet['max_hp']})" if healed > 0 else "")
                    self._append_roll(
                        actor_name=actor_name,
                        actor_role="player" if not is_dm else "dm",
                        label=f"Used {it['name']}",
                        expression=roll_info["expression"],
                        result=roll_info["total"],
                        details=detail_txt,
                        source="digital",
                    )
                else:
                    self._append_roll(
                        actor_name=actor_name,
                        actor_role="player" if not is_dm else "dm",
                        label=f"Used {it['name']}",
                        expression="Consumable",
                        result=1,
                        details=it.get("description") or "Item used.",
                        source="digital",
                    )

                self.save()
                await self.broadcast_state()
                return {"ok": True, "healed": healed, "roll": roll_info}

            # =========================================================
            # FEATURE 1: GROUP ROLL PROMPTS & BLIND ROLLS
            # =========================================================
            if action == "create_roll_prompt":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can call a group roll."}
                kind = str(payload.get("kind") or "skill")  # "save" | "skill" | "ability" | "custom"
                key = str(payload.get("key") or "perception").strip().lower()
                label = str(payload.get("label") or "").strip()
                if not label:
                    if kind == "save":
                        label = f"{key.upper()} Saving Throw"
                    elif kind == "ability":
                        label = f"{key.upper()} Ability Check"
                    elif kind == "skill":
                        sk_lbl = next((lbl for k, lbl, _ab in SKILL_LIST if k == key), key.title())
                        label = f"{sk_lbl} Check"
                    else:
                        label = "Group Roll"

                raw_dc = payload.get("dc")
                dc = None
                if raw_dc not in (None, ""):
                    try:
                        dc = max(1, min(40, int(raw_dc)))
                    except (ValueError, TypeError):
                        dc = None

                raw_targets = payload.get("target_player_ids")
                if isinstance(raw_targets, list) and len(raw_targets) > 0:
                    valid_ids = {p["id"] for p in self.state["players"]}
                    target_pids = [str(pid) for pid in raw_targets if str(pid) in valid_ids]
                else:
                    target_pids = [p["id"] for p in self.state["players"]]

                prompt = {
                    "id": new_id("prp"),
                    "kind": kind,
                    "key": key,
                    "label": label[:80],
                    "dc": dc,
                    "blind": bool(payload.get("blind", False)),
                    "target_player_ids": target_pids,
                    "damage_expr": str(payload.get("damage_expr") or "").strip()[:40],
                    "half_on_save": bool(payload.get("half_on_save", True)),
                    "condition_on_fail": str(payload.get("condition_on_fail") or "").strip()[:40],
                    "note": str(payload.get("note") or "").strip()[:200],
                    "active": True,
                    "responses": {},
                    "outcomes_applied": False,
                    "applied_summary": "",
                    "created_at": now_ts(),
                }
                prompts = self.state.setdefault("roll_prompts", [])
                prompts.append(prompt)
                if len(prompts) > 25:
                    self.state["roll_prompts"] = prompts[-25:]

                self.save()
                await self.broadcast_state()
                for pid_t in target_pids:
                    await self.send_toast(
                        f"DM Roll Call: {prompt['label']}" + (" (Secret Blind Roll)" if prompt["blind"] else ""),
                        level="info",
                        target_player_id=pid_t,
                    )
                return {"ok": True, "prompt": prompt}

            if action == "respond_roll_prompt":
                prompt_id = str(payload.get("prompt_id") or "")
                prompt = next((p for p in self.state.get("roll_prompts", []) if p["id"] == prompt_id), None)
                if not prompt:
                    return {"ok": False, "error": "Roll prompt not found."}
                if not prompt.get("active", True) and not is_dm:
                    return {"ok": False, "error": "This roll call is already closed."}

                target_pid = str(payload.get("player_id") or "") if is_dm else player_id
                target_player = self.find_player(target_pid)
                if not target_player:
                    return {"ok": False, "error": "Player not found."}
                targets = prompt.get("target_player_ids") or []
                if targets and target_player["id"] not in targets and not is_dm:
                    return {"ok": False, "error": "You were not targeted by this roll call."}

                sheet = target_player.get("sheet") or {}
                char_name = sheet.get("character_name") or target_player["name"]
                kind = prompt.get("kind", "skill")
                key = prompt.get("key", "perception")
                if kind == "save":
                    mod = compute_save_mod(sheet, key)
                elif kind == "ability":
                    mod = compute_ability_mod(sheet, key)
                elif kind == "skill":
                    mod = compute_skill_mod(sheet, key)
                else:
                    mod = int(payload.get("custom_mod", 0) or 0)

                source = str(payload.get("source") or "digital")
                mode = str(payload.get("mode") or "normal").lower()  # "normal" | "adv" | "dis"

                if source == "physical":
                    try:
                        raw_val = int(payload.get("raw_value"))
                    except (ValueError, TypeError):
                        return {"ok": False, "error": "Enter a valid number for your physical roll."}
                    phys_mode = str(payload.get("physical_mode") or "total")
                    if phys_mode == "raw_d20":
                        d20 = raw_val
                        total = d20 + mod
                        mod_disp = f"{mod:+d}" if mod else ""
                        details = f"Physical d20 ({d20}){mod_disp} = {total}"
                        rolls_arr = [d20]
                    else:
                        d20 = None
                        total = raw_val
                        details = f"Physical total: {total}"
                        rolls_arr = []
                    expr_str = "Physical Dice"
                else:
                    mod_disp = f"{mod:+d}" if mod else ""
                    if mode in ("adv", "dis"):
                        r1, r2 = random.randint(1, 20), random.randint(1, 20)
                        d20 = max(r1, r2) if mode == "adv" else min(r1, r2)
                        rolls_arr = [r1, r2]
                        tag = "Adv" if mode == "adv" else "Dis"
                        total = d20 + mod
                        expr_str = f"1d20{mod_disp} ({tag})"
                        details = f"[{r1}, {r2}] -> {d20}{mod_disp}"
                    else:
                        d20 = random.randint(1, 20)
                        rolls_arr = [d20]
                        total = d20 + mod
                        expr_str = f"1d20{mod_disp}"
                        details = f"[{d20}]{mod_disp}"

                dc = prompt.get("dc")
                passed = (total >= dc) if dc is not None else None
                resp = {
                    "player_id": target_player["id"],
                    "player_name": char_name,
                    "source": source,
                    "mode": mode,
                    "d20": d20,
                    "rolls": rolls_arr,
                    "modifier": mod,
                    "total": total,
                    "passed": passed,
                    "details": details,
                    "blind": bool(prompt.get("blind", False)),
                    "timestamp": now_ts(),
                }
                prompt.setdefault("responses", {})[target_player["id"]] = resp

                self._append_roll(
                    actor_name=char_name,
                    actor_role="player",
                    label=f"{prompt['label']}" + (" (Blind)" if prompt.get("blind") else ""),
                    expression=expr_str,
                    result=total,
                    details=details + (f" vs DC {dc} ({'PASS' if passed else 'FAIL'})" if (dc is not None and prompt.get("blind")) else ""),
                    source=source,
                    secret_dm=bool(prompt.get("blind", False)),
                )

                self.save()
                await self.broadcast_state()
                if prompt.get("blind"):
                    await self.send_toast(
                        f"Blind Roll · {char_name}: {total} ({details})" + (f" — {'PASS' if passed else 'FAIL'} vs DC {dc}" if dc is not None else ""),
                        level="info",
                        target_role="dm",
                    )
                    return {"ok": True, "blind": True}
                return {"ok": True, "blind": False, "response": resp}

            if action == "apply_roll_prompt_outcomes":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can apply roll outcomes."}
                prompt_id = str(payload.get("prompt_id") or "")
                prompt = next((p for p in self.state.get("roll_prompts", []) if p["id"] == prompt_id), None)
                if not prompt:
                    return {"ok": False, "error": "Roll prompt not found."}

                apply_damage = bool(payload.get("apply_damage", True))
                apply_condition = bool(payload.get("apply_condition", True))
                scope = str(payload.get("scope") or "failed_and_half")  # "failed_and_half" | "failed_only" | "all" | "single"
                single_pid = payload.get("target_player_id")
                dmg_override = payload.get("damage_override")
                dmg_expr = str(payload.get("damage_expr") or prompt.get("damage_expr") or "").strip()
                half_on_save = bool(payload.get("half_on_save", prompt.get("half_on_save", True)))
                cond_name = str(payload.get("condition_on_fail") or prompt.get("condition_on_fail") or "").strip()

                base_dmg = 0
                dmg_detail = ""
                if apply_damage:
                    if dmg_override not in (None, ""):
                        try:
                            base_dmg = max(0, int(dmg_override))
                            dmg_detail = f"{base_dmg} dmg"
                        except (ValueError, TypeError):
                            base_dmg = 0
                    elif dmg_expr:
                        # Extract leading dice expression e.g. '8d6 fire' -> '8d6'
                        m_d = re.match(r"^\s*(\d*d\d+(?:\s*[+-]\s*\d+)?)", dmg_expr, re.IGNORECASE)
                        if m_d:
                            try:
                                r_d = parse_and_roll_dice(m_d.group(1))
                                base_dmg = max(0, int(r_d["total"]))
                                dmg_detail = f"{base_dmg} ({dmg_expr}: {r_d['details']})"
                            except ValueError:
                                base_dmg = 0
                        else:
                            try:
                                base_dmg = max(0, int(dmg_expr))
                                dmg_detail = f"{base_dmg} dmg"
                            except ValueError:
                                base_dmg = 0

                affected_notes: list[str] = []
                responses = prompt.get("responses") or {}
                for pid_t in (prompt.get("target_player_ids") or []):
                    if scope == "single" and pid_t != single_pid:
                        continue
                    pl = self.find_player(pid_t)
                    if not pl:
                        continue
                    resp = responses.get(pid_t)
                    passed = resp.get("passed") if resp else False
                    char_name = pl["sheet"].get("character_name") or pl["name"]

                    dmg_to_take = 0
                    give_cond = False
                    if scope == "all":
                        dmg_to_take = base_dmg
                        give_cond = bool(cond_name)
                    elif scope == "single":
                        dmg_to_take = (base_dmg // 2) if (passed and half_on_save) else base_dmg
                        give_cond = bool(cond_name) and not passed
                    elif scope == "failed_only":
                        if not passed:
                            dmg_to_take = base_dmg
                            give_cond = bool(cond_name)
                    else:  # "failed_and_half"
                        if not passed:
                            dmg_to_take = base_dmg
                            give_cond = bool(cond_name)
                        elif half_on_save and base_dmg > 0:
                            dmg_to_take = base_dmg // 2

                    applied_bits: list[str] = []
                    if apply_damage and dmg_to_take > 0:
                        sh = pl["sheet"]
                        temp = max(0, int(sh.get("temp_hp", 0) or 0))
                        rem_dmg = dmg_to_take
                        if temp > 0:
                            absorbed = min(temp, rem_dmg)
                            sh["temp_hp"] = temp - absorbed
                            rem_dmg -= absorbed
                        sh["hp"] = max(0, int(sh.get("hp", 0) or 0) - rem_dmg)
                        for tok in self.state["tokens"]:
                            if tok.get("owner_player_id") == pl["id"]:
                                tok["hp"] = sh["hp"]
                                tok["temp_hp"] = sh["temp_hp"]
                        applied_bits.append(f"-{dmg_to_take} HP")

                    if apply_condition and give_cond and cond_name:
                        conds = pl["sheet"].setdefault("conditions", [])
                        if cond_name not in conds:
                            conds.append(cond_name)
                        for tok in self.state["tokens"]:
                            if tok.get("owner_player_id") == pl["id"]:
                                t_conds = tok.setdefault("conditions", [])
                                if cond_name not in t_conds:
                                    t_conds.append(cond_name)
                        applied_bits.append(f"+{cond_name}")

                    if applied_bits:
                        affected_notes.append(f"{char_name} ({', '.join(applied_bits)})")

                summary = (f"Rolled {dmg_detail} · " if dmg_detail else "") + (", ".join(affected_notes) if affected_notes else "No targets affected")
                prompt["outcomes_applied"] = True
                prompt["applied_summary"] = summary
                if apply_damage and base_dmg > 0:
                    self._append_roll(
                        actor_name="Dungeon Master",
                        actor_role="dm",
                        label=f"{prompt['label']} Outcomes",
                        expression=dmg_expr or str(base_dmg),
                        result=base_dmg,
                        details=summary,
                        source="digital",
                    )
                self.save()
                await self.broadcast_state()
                return {"ok": True, "summary": summary, "base_damage": base_dmg}

            if action == "close_roll_prompt":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can close roll calls."}
                pid_pr = str(payload.get("prompt_id") or "")
                for pr in self.state.get("roll_prompts", []):
                    if pr["id"] == pid_pr:
                        pr["active"] = bool(payload.get("active", False))
                        break
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "delete_roll_prompt":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can delete roll calls."}
                pid_pr = str(payload.get("prompt_id") or "")
                self.state["roll_prompts"] = [p for p in self.state.get("roll_prompts", []) if p["id"] != pid_pr]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            # =========================================================
            # FEATURE 2: SAVED ENCOUNTER PACKS + 1-CLICK DEPLOY
            # =========================================================
            if action == "save_encounter_pack":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can manage Encounter Packs."}
                pack_id = str(payload.get("id") or "") or new_id("enc")
                raw_entries = payload.get("entries") or []
                clean_entries = []
                for e in raw_entries:
                    if not isinstance(e, dict):
                        continue
                    clean_entries.append(
                        {
                            "id": str(e.get("id") or new_id("ee")),
                            "name": str(e.get("name") or "Monster").strip()[:80],
                            "cr": str(e.get("cr") or "1/4").strip()[:10],
                            "size": str(e.get("size") or "medium"),
                            "hp": max(1, int(e.get("hp", 15) or 15)),
                            "ac": max(1, int(e.get("ac", 12) or 12)),
                            "speed": str(e.get("speed") or "30 ft"),
                            "creature_type": str(e.get("creature_type") or ""),
                            "abilities": copy.deepcopy(e.get("abilities") or {"str": 10, "dex": 10, "con": 10, "int": 10, "wis": 10, "cha": 10}),
                            "attacks": copy.deepcopy(e.get("attacks") or []),
                            "traits": str(e.get("traits") or ""),
                            "notes": str(e.get("notes") or ""),
                            "qty": max(1, min(20, int(e.get("qty", 1) or 1))),
                            "hidden": bool(e.get("hidden", payload.get("default_hidden", False))),
                            "x": e.get("x"),
                            "y": e.get("y"),
                            "faction": "ally" if e.get("faction") == "ally" else "enemy",
                        }
                    )
                pack = {
                    "id": pack_id,
                    "name": str(payload.get("name") or "Untitled Encounter").strip()[:80],
                    "description": str(payload.get("description") or "").strip()[:300],
                    "map_id": payload.get("map_id") or None,
                    "default_hidden": bool(payload.get("default_hidden", False)),
                    "entries": clean_entries,
                    "created_at": payload.get("created_at") or now_ts(),
                }
                packs = self.state.setdefault("encounter_packs", [])
                idx = next((i for i, p in enumerate(packs) if p["id"] == pack_id), None)
                if idx is not None:
                    packs[idx] = pack
                else:
                    packs.append(pack)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "pack": pack}

            if action == "capture_map_encounter_pack":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can capture map encounters."}
                map_id = payload.get("map_id") or self.state["active_map_id"]
                m = self.find_map(map_id)
                if not m:
                    return {"ok": False, "error": "Map not found."}
                enemies = [t for t in self.state["tokens"] if t["map_id"] == map_id and t.get("faction") == "enemy"]
                if not enemies:
                    return {"ok": False, "error": "No enemies currently on this map to capture."}
                entries = []
                for t in enemies:
                    entries.append(
                        {
                            "id": new_id("ee"),
                            "name": t["name"],
                            "cr": str(t.get("cr") or "1/4"),
                            "size": t.get("size") or "medium",
                            "hp": max(1, int(t.get("max_hp") or t.get("hp") or 15)),
                            "ac": max(1, int(t.get("ac") or 12)),
                            "speed": str(t.get("speed") or "30 ft"),
                            "creature_type": str(t.get("creature_type") or ""),
                            "abilities": copy.deepcopy(t.get("abilities") or {"str": 10, "dex": 10, "con": 10, "int": 10, "wis": 10, "cha": 10}),
                            "attacks": copy.deepcopy(t.get("attacks") or []),
                            "traits": str(t.get("traits") or ""),
                            "notes": str(t.get("notes") or ""),
                            "qty": 1,
                            "hidden": bool(t.get("hidden", False)),
                            "x": round(float(t.get("x", 400)), 1),
                            "y": round(float(t.get("y", 300)), 1),
                            "faction": "enemy",
                        }
                    )
                pack = {
                    "id": new_id("enc"),
                    "name": str(payload.get("name") or f"{m['name']} Encounter").strip()[:80],
                    "description": str(payload.get("description") or f"Captured {len(entries)} enemies from {m['name']}.").strip()[:300],
                    "map_id": map_id,
                    "default_hidden": all(e["hidden"] for e in entries),
                    "entries": entries,
                    "created_at": now_ts(),
                }
                self.state.setdefault("encounter_packs", []).append(pack)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "pack": pack}

            if action == "delete_encounter_pack":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can delete Encounter Packs."}
                pid_e = str(payload.get("pack_id") or "")
                self.state["encounter_packs"] = [p for p in self.state.get("encounter_packs", []) if p["id"] != pid_e]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "deploy_encounter_pack":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can deploy Encounter Packs."}
                pack_id = str(payload.get("pack_id") or "")
                pack = next((p for p in self.state.get("encounter_packs", []) if p["id"] == pack_id), None)
                if not pack:
                    return {"ok": False, "error": "Encounter pack not found."}

                target_map_id = payload.get("map_id") or (pack.get("map_id") if payload.get("switch_to_linked_map") else None) or self.state["active_map_id"]
                t_map = self.find_map(target_map_id) or self.find_map(self.state["active_map_id"])
                if not t_map:
                    return {"ok": False, "error": "Target map not found."}
                if payload.get("switch_to_linked_map") and t_map["id"] != self.state["active_map_id"]:
                    self.state["active_map_id"] = t_map["id"]
                    self.ensure_player_tokens_on_map(t_map["id"])

                grid = int(t_map.get("grid_size") or 64)
                w, h = int(t_map.get("width") or 1344), int(t_map.get("height") or 756)
                override_hidden = payload.get("override_hidden", None)
                auto_roll_init = bool(payload.get("auto_roll_initiative", False))

                spawned_tokens: list[dict[str, Any]] = []
                spawn_idx = 0
                for entry in pack.get("entries", []):
                    qty = max(1, min(20, int(entry.get("qty", 1) or 1)))
                    base_x = entry.get("x")
                    base_y = entry.get("y")
                    for copy_i in range(qty):
                        tok_name = f"{entry['name']} {copy_i + 1}" if qty > 1 else entry["name"]
                        if base_x is not None and base_y is not None:
                            tx = max(grid, min(w - grid, float(base_x) + (copy_i % 3) * (grid * 0.85)))
                            ty = max(grid, min(h - grid, float(base_y) + (copy_i // 3) * (grid * 0.85)))
                        else:
                            col = spawn_idx % 4
                            row = spawn_idx // 4
                            tx = max(grid, min(w - grid, w * 0.52 + (col - 1.5) * grid * 1.15))
                            ty = max(grid, min(h - grid, h * 0.36 + row * grid * 1.15))
                        is_hid = bool(override_hidden) if override_hidden is not None else bool(entry.get("hidden", pack.get("default_hidden", False)))
                        faction = "ally" if entry.get("faction") == "ally" else "enemy"
                        tok = {
                            "id": new_id("tok"),
                            "map_id": t_map["id"],
                            "name": tok_name,
                            "faction": faction,
                            "owner_player_id": None,
                            "size": entry.get("size") or "medium",
                            "x": round(tx, 1),
                            "y": round(ty, 1),
                            "hp": max(1, int(entry.get("hp", 15) or 15)),
                            "max_hp": max(1, int(entry.get("hp", 15) or 15)),
                            "temp_hp": 0,
                            "ac": max(1, int(entry.get("ac", 12) or 12)),
                            "cr": str(entry.get("cr") or ""),
                            "speed": str(entry.get("speed") or "30 ft"),
                            "creature_type": str(entry.get("creature_type") or ""),
                            "abilities": copy.deepcopy(entry.get("abilities") or {"str": 10, "dex": 10, "con": 10, "int": 10, "wis": 10, "cha": 10}),
                            "attacks": copy.deepcopy(entry.get("attacks") or []),
                            "traits": str(entry.get("traits") or ""),
                            "hidden": is_hid,
                            "conditions": [],
                            "color": "#2563eb" if faction == "ally" else "#dc2626",
                            "notes": str(entry.get("notes") or ""),
                        }
                        self.state["tokens"].append(tok)
                        spawned_tokens.append(tok)
                        spawn_idx += 1

                if auto_roll_init and spawned_tokens:
                    self.state["settings"]["initiative_enabled"] = True
                    init = self.state["initiative"]
                    entries_list = init.setdefault("entries", [])
                    for tok in spawned_tokens:
                        dex_score = int((tok.get("abilities") or {}).get("dex", 10) or 10)
                        dex_mod = (dex_score - 10) // 2
                        roll_val = random.randint(1, 20) + dex_mod
                        entries_list.append(
                            {
                                "id": new_id("ini"),
                                "name": tok["name"],
                                "faction": tok["faction"],
                                "token_id": tok["id"],
                                "player_id": None,
                                "value": roll_val,
                                "source": "digital",
                                "hidden": bool(tok.get("hidden", False)),
                                "note": f"1d20{dex_mod:+d}",
                            }
                        )
                    entries_list.sort(key=lambda e: (-int(e.get("value", 0)), str(e.get("name", ""))))

                self.save()
                await self.broadcast_state()
                return {"ok": True, "spawned_count": len(spawned_tokens), "tokens": spawned_tokens}

            # =========================================================
            # FEATURE 3A & 3B: HANDOUTS, SCENE SPOTLIGHT & PARTY CODEX
            # =========================================================
            if action == "save_handout":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can create or edit handouts."}
                hid = str(payload.get("id") or "") or new_id("hnd")
                existing = next((h for h in self.state.get("handouts", []) if h["id"] == hid), None)
                vis = str(payload.get("visibility") or (existing.get("visibility") if existing else "hidden"))
                if vis not in ("hidden", "all", "selected"):
                    vis = "hidden"
                vis_pids = [str(x) for x in (payload.get("visible_player_ids") or [])] if vis == "selected" else []
                handout = {
                    "id": hid,
                    "title": str(payload.get("title") or "Untitled Handout").strip()[:100],
                    "category": str(payload.get("category") or "Lore")[:30],
                    "image_url": _sanitize_local_image_url(payload.get("image_url")),
                    "summary": str(payload.get("summary") or "").strip()[:240],
                    "body": str(payload.get("body") or "").strip(),
                    "dm_notes": str(payload.get("dm_notes") or "").strip(),
                    "shared_notes": str(payload.get("shared_notes") if "shared_notes" in payload else (existing.get("shared_notes", "") if existing else "")).strip(),
                    "visibility": vis,
                    "visible_player_ids": vis_pids,
                    "revealed_at": (existing.get("revealed_at") if existing else None) or (now_ts() if vis != "hidden" else None),
                    "created_at": existing.get("created_at") if existing else now_ts(),
                }
                lst = self.state.setdefault("handouts", [])
                idx = next((i for i, h in enumerate(lst) if h["id"] == hid), None)
                if idx is not None:
                    lst[idx] = handout
                else:
                    lst.insert(0, handout)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "handout": handout}

            if action == "delete_handout":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can delete handouts."}
                hid = str(payload.get("handout_id") or "")
                self.state["handouts"] = [h for h in self.state.get("handouts", []) if h["id"] != hid]
                if (self.state.get("active_spotlight") or {}).get("handout_id") == hid:
                    self.state["active_spotlight"] = None
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "set_handout_visibility":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can change handout visibility."}
                hid = str(payload.get("handout_id") or "")
                h = next((x for x in self.state.get("handouts", []) if x["id"] == hid), None)
                if not h:
                    return {"ok": False, "error": "Handout not found."}
                vis = str(payload.get("visibility") or "hidden")
                if vis not in ("hidden", "all", "selected"):
                    vis = "hidden"
                h["visibility"] = vis
                h["visible_player_ids"] = [str(x) for x in (payload.get("visible_player_ids") or [])] if vis == "selected" else []
                if vis != "hidden" and not h.get("revealed_at"):
                    h["revealed_at"] = now_ts()
                self.save()
                await self.broadcast_state()
                return {"ok": True, "handout": h}

            if action == "push_spotlight":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can spotlight scenes or handouts."}
                hid = payload.get("handout_id")
                target = str(payload.get("target") or "all")  # "all" | "selected" | "tv_only"
                if target not in ("all", "selected", "tv_only"):
                    target = "all"
                target_pids = [str(x) for x in (payload.get("target_player_ids") or [])] if target == "selected" else []

                h = next((x for x in self.state.get("handouts", []) if x["id"] == hid), None) if hid else None
                if h:
                    # Auto-reveal handout to targeted players so it archives in their Party Codex!
                    if target == "all":
                        h["visibility"] = "all"
                        h["revealed_at"] = h.get("revealed_at") or now_ts()
                    elif target == "selected" and target_pids:
                        if h.get("visibility") != "all":
                            h["visibility"] = "selected"
                            existing_ids = set(h.get("visible_player_ids") or [])
                            h["visible_player_ids"] = list(existing_ids | set(target_pids))
                            h["revealed_at"] = h.get("revealed_at") or now_ts()
                    spotlight = {
                        "id": new_id("spt"),
                        "handout_id": h["id"],
                        "title": h["title"],
                        "category": h.get("category", "Lore"),
                        "image_url": h.get("image_url", ""),
                        "summary": h.get("summary", ""),
                        "body": h.get("body", ""),
                        "target": target,
                        "target_player_ids": target_pids,
                        "pushed_at": now_ts(),
                    }
                else:
                    spotlight = {
                        "id": new_id("spt"),
                        "handout_id": None,
                        "title": str(payload.get("title") or "Scene Spotlight").strip()[:100],
                        "category": str(payload.get("category") or "Scene")[:30],
                        "image_url": _sanitize_local_image_url(payload.get("image_url")),
                        "summary": str(payload.get("summary") or "").strip()[:240],
                        "body": str(payload.get("body") or "").strip(),
                        "target": target,
                        "target_player_ids": target_pids,
                        "pushed_at": now_ts(),
                    }

                self.state["active_spotlight"] = spotlight
                self.save()
                await self.broadcast_state()
                return {"ok": True, "spotlight": spotlight}

            if action == "clear_spotlight":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can clear the active spotlight."}
                self.state["active_spotlight"] = None
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "update_codex_notes":
                hid = payload.get("handout_id")
                if hid:
                    h = next((x for x in self.state.get("handouts", []) if x["id"] == hid), None)
                    if not h:
                        return {"ok": False, "error": "Codex entry not found."}
                    if not is_dm:
                        vis = h.get("visibility", "hidden")
                        if not (vis == "all" or (vis == "selected" and player_id in (h.get("visible_player_ids") or []))):
                            return {"ok": False, "error": "You cannot edit a hidden codex entry."}
                    h["shared_notes"] = str(payload.get("shared_notes") or "").strip()[:3000]
                    self.save()
                    await self.broadcast_state()
                    return {"ok": True, "handout": h}
                else:
                    # Allow players or DM to add a new shared Party Journal Note
                    author = "Dungeon Master"
                    if not is_dm:
                        me = self.find_player(player_id)
                        author = (me["sheet"].get("character_name") or me["name"]) if me else "Player"
                    note_entry = {
                        "id": new_id("hnd"),
                        "title": str(payload.get("title") or "Party Note").strip()[:100],
                        "category": str(payload.get("category") or "Lore")[:30],
                        "image_url": "",
                        "summary": f"Party journal note by {author}",
                        "body": str(payload.get("body") or "").strip()[:3000],
                        "dm_notes": "",
                        "shared_notes": "",
                        "visibility": "all",
                        "visible_player_ids": [],
                        "revealed_at": now_ts(),
                        "created_at": now_ts(),
                    }
                    self.state.setdefault("handouts", []).insert(0, note_entry)
                    self.save()
                    await self.broadcast_state()
                    return {"ok": True, "handout": note_entry}

            # =========================================================
            # FEATURE 3C: MERCHANT / SHOPFRONT MODE & PARTY GOLD SPLITTER
            # =========================================================
            if action == "save_shop":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can manage merchant shops."}
                sid = str(payload.get("id") or "") or new_id("shop")
                existing = next((s for s in self.state.get("shops", []) if s["id"] == sid), None)
                shop = {
                    "id": sid,
                    "name": str(payload.get("name") or (existing["name"] if existing else "Town Merchant")).strip()[:80],
                    "keeper_name": str(payload.get("keeper_name") if "keeper_name" in payload else (existing.get("keeper_name", "") if existing else "")).strip()[:80],
                    "description": str(payload.get("description") if "description" in payload else (existing.get("description", "") if existing else "")).strip()[:300],
                    "is_open": bool(payload.get("is_open")) if "is_open" in payload else bool(existing.get("is_open", False) if existing else False),
                    "price_multiplier": max(0.1, min(5.0, round(float(payload.get("price_multiplier", existing.get("price_multiplier", 1.0) if existing else 1.0) or 1.0), 2))),
                    "buyback_rate": max(0.0, min(1.0, round(float(payload.get("buyback_rate", existing.get("buyback_rate", 0.5) if existing else 0.5) or 0.5), 2))),
                    "require_approval": bool(payload.get("require_approval")) if "require_approval" in payload else bool(existing.get("require_approval", False) if existing else False),
                    "allow_player_selling": bool(payload.get("allow_player_selling")) if "allow_player_selling" in payload else bool(existing.get("allow_player_selling", True) if existing else True),
                    "stock": copy.deepcopy(existing.get("stock", [])) if existing else [],
                }
                shops = self.state.setdefault("shops", [])
                idx = next((i for i, s in enumerate(shops) if s["id"] == sid), None)
                if idx is not None:
                    shops[idx] = shop
                else:
                    shops.append(shop)
                self.save()
                await self.broadcast_state()
                if "is_open" in payload and shop["is_open"] and (not existing or not existing.get("is_open")):
                    await self.send_toast(f"Merchant Open: {shop['name']} is now open for trading!", level="success", target_role="player")
                return {"ok": True, "shop": shop}

            if action == "delete_shop":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can delete shops."}
                sid = str(payload.get("shop_id") or "")
                self.state["shops"] = [s for s in self.state.get("shops", []) if s["id"] != sid]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "shop_add_stock":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can stock merchant shops."}
                sid = str(payload.get("shop_id") or "")
                shop = next((s for s in self.state.get("shops", []) if s["id"] == sid), None)
                if not shop:
                    return {"ok": False, "error": "Shop not found."}
                item_payload = payload.get("item") or payload
                norm = normalize_item(item_payload, keep_id=False, is_dm=True)
                norm["id"] = new_id("stk")
                price_gp = parse_cost_to_gp(payload.get("price_gp", item_payload.get("price_gp", norm.get("value_gp", 10.0))))
                norm["value_gp"] = price_gp
                norm["price_gp"] = price_gp
                raw_sq = payload.get("stock_qty", item_payload.get("stock_qty", 1))
                try:
                    sq = int(raw_sq)
                except (ValueError, TypeError):
                    sq = 1
                norm["stock_qty"] = -1 if sq < 0 else max(0, sq)
                shop.setdefault("stock", []).append(norm)

                # Optionally also save to DM Custom Item Library
                if payload.get("save_to_library"):
                    tpl = normalize_item(norm, keep_id=False, is_dm=True)
                    tpl["id"] = new_id("it")
                    tpl["qty"] = 1
                    self.state.setdefault("item_templates", []).append(tpl)

                self.save()
                await self.broadcast_state()
                return {"ok": True, "stock_item": norm}

            if action == "shop_update_stock":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can update shop stock."}
                sid = str(payload.get("shop_id") or "")
                stock_id = str(payload.get("stock_id") or "")
                shop = next((s for s in self.state.get("shops", []) if s["id"] == sid), None)
                if not shop:
                    return {"ok": False, "error": "Shop not found."}
                updates = payload.get("updates") or payload
                for idx_s, st in enumerate(shop.get("stock", [])):
                    if st["id"] == stock_id:
                        merged = copy.deepcopy(st)
                        for k in ("name", "item_type", "weight", "value_gp", "category", "rarity", "description", "props", "unidentified", "hidden"):
                            if k in updates:
                                merged[k] = updates[k]
                        norm = normalize_item(merged, keep_id=True, is_dm=True)
                        norm["price_gp"] = parse_cost_to_gp(updates.get("price_gp", st.get("price_gp", norm["value_gp"])))
                        norm["value_gp"] = norm["price_gp"]
                        if "stock_qty" in updates:
                            try:
                                sq = int(updates["stock_qty"])
                                norm["stock_qty"] = -1 if sq < 0 else max(0, sq)
                            except (ValueError, TypeError):
                                norm["stock_qty"] = st.get("stock_qty", 1)
                        else:
                            norm["stock_qty"] = st.get("stock_qty", 1)
                        shop["stock"][idx_s] = norm
                        break
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "shop_remove_stock":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can remove shop stock."}
                sid = str(payload.get("shop_id") or "")
                stock_id = str(payload.get("stock_id") or "")
                shop = next((s for s in self.state.get("shops", []) if s["id"] == sid), None)
                if not shop:
                    return {"ok": False, "error": "Shop not found."}
                shop["stock"] = [st for st in shop.get("stock", []) if st["id"] != stock_id]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "shop_stock_preset":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can stock presets."}
                sid = str(payload.get("shop_id") or "")
                preset = str(payload.get("preset") or "general").lower()
                shop = next((s for s in self.state.get("shops", []) if s["id"] == sid), None)
                if not shop:
                    return {"ok": False, "error": "Shop not found."}

                from .srd_data import SRD_EQUIPMENT, SRD_MAGIC_ITEMS

                existing_names = {st["name"].lower() for st in shop.get("stock", [])}
                added = 0
                if preset == "blacksmith":
                    pool = [e for e in SRD_EQUIPMENT if e.get("category") == "Weapon"]
                elif preset == "armorer":
                    pool = [e for e in SRD_EQUIPMENT if e.get("category") == "Armor"]
                elif preset == "apothecary":
                    pool = [e for e in SRD_EQUIPMENT if e.get("category") == "Consumable"] + [
                        m for m in SRD_MAGIC_ITEMS if m.get("category") == "Consumable"
                    ]
                elif preset == "arcane":
                    pool = [e for e in SRD_EQUIPMENT if e.get("subtype") == "Focus"] + list(SRD_MAGIC_ITEMS)
                else:
                    pool = [e for e in SRD_EQUIPMENT if e.get("category") in ("Gear", "Consumable")][:18]

                rarity_default_gp = {"Common": 50.0, "Uncommon": 350.0, "Rare": 1500.0, "Very Rare": 6000.0, "Legendary": 25000.0}
                for entry in pool:
                    if entry["name"].lower() in existing_names:
                        continue
                    is_mag = "rarity" in entry
                    price_gp = rarity_default_gp.get(entry.get("rarity", "Common"), 200.0) if is_mag else parse_cost_to_gp(entry.get("cost", "5 gp"))
                    if price_gp <= 0:
                        price_gp = 1.0
                    raw_item = {
                        "name": entry["name"],
                        "category": "Magic Item" if is_mag and entry.get("category") not in ("Weapon", "Armor", "Consumable") else entry.get("category", "Gear"),
                        "subtype": entry.get("subtype", ""),
                        "rarity": entry.get("rarity", "Common"),
                        "weight": float(entry.get("weight", 0.0) or 0.0),
                        "value_gp": price_gp,
                        "description": entry.get("description") or entry.get("stats") or "",
                    }
                    norm = normalize_item(raw_item, keep_id=False, is_dm=True)
                    norm["id"] = new_id("stk")
                    norm["price_gp"] = price_gp
                    norm["stock_qty"] = 1 if is_mag else (5 if norm["item_type"] in ("potion", "consumable", "ammunition", "gear") else 2)
                    shop.setdefault("stock", []).append(norm)
                    existing_names.add(entry["name"].lower())
                    added += 1

                self.save()
                await self.broadcast_state()
                return {"ok": True, "added": added}

            if action == "shop_buy_item":
                sid = str(payload.get("shop_id") or "")
                stock_id = str(payload.get("stock_id") or "")
                qty = max(1, min(99, int(payload.get("qty", 1) or 1)))
                destination = str(payload.get("destination") or "personal")  # "personal" | "bag_of_holding"
                buyer_pid = str(payload.get("player_id") or "") if is_dm else player_id

                shop = next((s for s in self.state.get("shops", []) if s["id"] == sid), None)
                if not shop:
                    return {"ok": False, "error": "Merchant shop not found."}
                if not is_dm and not shop.get("is_open", False):
                    return {"ok": False, "error": "This shop is currently closed."}
                buyer = self.find_player(buyer_pid)
                if not buyer:
                    return {"ok": False, "error": "Buyer character not found."}
                stock_item = next((st for st in shop.get("stock", []) if st["id"] == stock_id), None)
                if not stock_item or (not is_dm and stock_item.get("hidden")):
                    return {"ok": False, "error": "Item is no longer in stock."}
                sq = int(stock_item.get("stock_qty", 0))
                if sq != -1 and sq < qty:
                    return {"ok": False, "error": f"Only {sq} left in stock."}

                mult = float(shop.get("price_multiplier", 1.0) or 1.0)
                unit_gp = float(stock_item.get("price_gp", stock_item.get("value_gp", 0.0)) or 0.0)
                total_cp = int(round(unit_gp * mult * qty * 100))

                if not is_dm and shop.get("require_approval", False) and not bypass_permissions:
                    return {
                        "ok": False,
                        "error": f"Buying {qty}x {stock_item['name']} requires DM approval.",
                        "can_request_approval": True,
                        "approval_hint": {
                            "action_type": "shop_buy_item",
                            "summary": f"Buy {qty}x {stock_item['name']} from {shop['name']} ({round(total_cp / 100, 2)} gp)",
                            "payload": {**payload, "player_id": buyer["id"]},
                        },
                    }

                cur = buyer["sheet"].get("currency") or {}
                ok_pay, new_cur = deduct_cp_from_currency(cur, total_cp)
                if not ok_pay:
                    have_gp = round(currency_to_cp(cur) / 100, 2)
                    need_gp = round(total_cp / 100, 2)
                    return {"ok": False, "error": f"Not enough coin! Need {need_gp} gp (you have {have_gp} gp total)."}

                buyer["sheet"]["currency"] = new_cur
                if sq != -1:
                    stock_item["stock_qty"] = max(0, sq - qty)

                bought = normalize_item(stock_item, keep_id=False, is_dm=True)
                bought["qty"] = qty
                bought["hidden"] = False
                bought["equipped"] = False
                bought["attuned"] = False
                if destination == "bag_of_holding":
                    bag = self.find_shared_inv("bag_of_holding")
                    if bag:
                        bag.setdefault("items", []).append(bought)
                    else:
                        buyer["sheet"].setdefault("inventory", []).append(bought)
                else:
                    buyer["sheet"].setdefault("inventory", []).append(bought)

                self.save()
                await self.broadcast_state()
                buyer_name = buyer["sheet"].get("character_name") or buyer["name"]
                await self.send_toast(
                    f"{buyer_name} bought {qty}x {bought['name']} ({round(total_cp / 100, 2)} gp) from {shop['name']}.",
                    level="info",
                    target_role="dm",
                )
                return {"ok": True, "item": bought, "cost_gp": round(total_cp / 100, 2)}

            if action == "shop_sell_item":
                sid = str(payload.get("shop_id") or "")
                item_id = str(payload.get("item_id") or "")
                qty = max(1, int(payload.get("qty", 1) or 1))
                seller_pid = str(payload.get("player_id") or "") if is_dm else player_id

                shop = next((s for s in self.state.get("shops", []) if s["id"] == sid), None)
                if not shop:
                    return {"ok": False, "error": "Merchant shop not found."}
                if not is_dm and not shop.get("is_open", False):
                    return {"ok": False, "error": "This shop is currently closed."}
                if not is_dm and not shop.get("allow_player_selling", True):
                    return {"ok": False, "error": "This merchant is not buying items right now."}
                seller = self.find_player(seller_pid)
                if not seller:
                    return {"ok": False, "error": "Player not found."}

                inv = seller["sheet"].setdefault("inventory", [])
                idx_s = next((i for i, it in enumerate(inv) if it.get("id") == item_id), None)
                if idx_s is None:
                    return {"ok": False, "error": "Item not found in inventory."}
                item = inv[idx_s]
                if item.get("item_type") == "quest" and (item.get("props") or {}).get("non_sellable", True) and not is_dm:
                    return {"ok": False, "error": "Quest items cannot be sold to merchants."}

                sell_qty = min(qty, max(1, int(item.get("qty", 1) or 1)))
                val_gp = float(item.get("value_gp", 0.0) or 0.0)
                rate = float(shop.get("buyback_rate", 0.5) or 0.5)
                payout_cp = max(0, int(round(val_gp * rate * sell_qty * 100)))

                # Unequip cleanly if selling whole stack
                if sell_qty >= int(item.get("qty", 1) or 1):
                    sold_copy = copy.deepcopy(item)
                    inv.pop(idx_s)
                    if sold_copy.get("equipped"):
                        atk_id = f"atk_itm_{sold_copy['id']}"
                        seller["sheet"]["attacks"] = [
                            a for a in (seller["sheet"].get("attacks") or [])
                            if a.get("id") != atk_id and a.get("source_item_id") != sold_copy["id"]
                        ]
                else:
                    sold_copy = copy.deepcopy(item)
                    item["qty"] = int(item["qty"]) - sell_qty

                seller["sheet"]["currency"] = add_cp_to_currency(seller["sheet"].get("currency") or {}, payout_cp)

                # Add sold item back into merchant stock so players can buy it back if needed
                existing_stock = next((st for st in shop.get("stock", []) if st["name"].lower() == sold_copy["name"].lower() and st.get("stock_qty", 0) != -1), None)
                if existing_stock:
                    existing_stock["stock_qty"] = int(existing_stock.get("stock_qty", 0)) + sell_qty
                else:
                    restock = normalize_item(sold_copy, keep_id=False, is_dm=True)
                    restock["id"] = new_id("stk")
                    restock["price_gp"] = max(0.01, val_gp)
                    restock["stock_qty"] = sell_qty
                    restock["equipped"] = False
                    shop.setdefault("stock", []).append(restock)

                self.save()
                await self.broadcast_state()
                return {"ok": True, "payout_gp": round(payout_cp / 100, 2)}

            if action == "split_party_gold":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can split party loot coins."}
                raw_pids = payload.get("player_ids") or [p["id"] for p in self.state["players"]]
                targets = [self.find_player(pid_t) for pid_t in raw_pids]
                targets = [p for p in targets if p is not None]
                if not targets:
                    return {"ok": False, "error": "Select at least one player to receive coins."}

                haul = {
                    "pp": max(0, int(payload.get("pp", 0) or 0)),
                    "gp": max(0, int(payload.get("gp", 0) or 0)),
                    "ep": max(0, int(payload.get("ep", 0) or 0)),
                    "sp": max(0, int(payload.get("sp", 0) or 0)),
                    "cp": max(0, int(payload.get("cp", 0) or 0)),
                }
                total_cp = currency_to_cp(haul)
                if total_cp <= 0:
                    return {"ok": False, "error": "Enter a positive coin amount to split."}

                n = len(targets)
                each_cp = total_cp // n
                rem_cp = total_cp % n
                for idx_p, pl in enumerate(targets):
                    share = each_cp + (1 if idx_p < rem_cp else 0)
                    pl["sheet"]["currency"] = add_cp_to_currency(pl["sheet"].get("currency") or {}, share)

                self.save()
                await self.broadcast_state()
                each_gp_str = f"{each_cp // 100} gp" + (f" {(each_cp % 100) // 10} sp" if (each_cp % 100) // 10 else "") + (f" {each_cp % 10} cp" if each_cp % 10 else "")
                await self.send_toast(f"Party Loot Split! Each hero received {each_gp_str.strip()} ({n} players).", level="success")
                return {"ok": True, "each_cp": each_cp, "remainder_cp": rem_cp, "recipients": n}

            # --- Encounter Builder Role (Player-built location-only rooms + DM approval to load + Close Combat) ---
            if action == "builder_create_encounter":
                if not (is_dm or self.is_encounter_builder(player_id)):
                    return {"ok": False, "error": "Only the DM or an assigned Encounter Builder can create encounter rooms."}
                bg_id = str(payload.get("background_id") or "cave").strip().lower()
                if bg_id == "map_crop":
                    custom_url = _sanitize_local_image_url(payload.get("custom_image_url"), "")
                    if not custom_url.startswith("/maps/ebcrop_"):
                        return {"ok": False, "error": "Invalid map crop image URL."}
                    bg_name = "Map Crop"
                    enc_img_url = custom_url
                    try:
                        enc_w = max(400, min(2400, int(payload.get("width") or 1280)))
                        enc_h = max(300, min(1800, int(payload.get("height") or 800)))
                    except (TypeError, ValueError):
                        enc_w, enc_h = 1280, 800
                    enc_gs = max(24, min(160, int(payload.get("grid_size") or 64)))
                else:
                    bg = next((b for b in ENCOUNTER_BUILDER_BACKGROUNDS if b["id"] == bg_id), ENCOUNTER_BUILDER_BACKGROUNDS[0])
                    bg_id = bg["id"]
                    bg_name = bg["name"]
                    enc_img_url = bg["image_url"]
                    enc_w = int(bg.get("width", 1600))
                    enc_h = int(bg.get("height", 1000))
                    enc_gs = max(24, min(160, int(payload.get("grid_size", bg.get("grid_size", 64)))))
                enc_name = str(payload.get("name") or "").strip()[:60] or f"{bg_name} Encounter"
                owner_p = self.find_player(player_id) if player_id else None
                owner_name = (
                    (owner_p["sheet"].get("character_name") or owner_p["name"])
                    if owner_p
                    else "DM"
                )
                tokens: list[dict[str, Any]] = []
                if payload.get("include_party", True):
                    for idx_p, pl in enumerate(self.state.get("players", [])):
                        py = min(enc_h - 60.0, 220.0 + (idx_p % 6) * 90.0)
                        px = min(enc_w - 60.0, 180.0 + (idx_p // 6) * 95.0)
                        tokens.append(
                            {
                                "id": new_id("btok"),
                                "name": str((pl.get("sheet") or {}).get("character_name") or pl["name"])[:48],
                                "faction": "player",
                                "owner_player_id": pl["id"],
                                "size": "medium",
                                "x": round(px, 1),
                                "y": round(py, 1),
                                "color": str(pl.get("color") or "#2563eb"),
                            }
                        )
                ts = now_ts()
                enc = {
                    "id": new_id("benc"),
                    "owner_player_id": player_id if not is_dm else None,
                    "owner_name": owner_name,
                    "name": enc_name,
                    "background_id": bg_id,
                    "image_url": enc_img_url,
                    "width": enc_w,
                    "height": enc_h,
                    "grid_enabled": bool(payload.get("grid_enabled", True)),
                    "grid_size": enc_gs,
                    "tokens": tokens,
                    "created_at": ts,
                    "updated_at": ts,
                }
                self.state.setdefault("builder_encounters", []).append(enc)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "encounter": copy.deepcopy(enc)}

            if action == "builder_update_encounter":
                if not (is_dm or self.is_encounter_builder(player_id)):
                    return {"ok": False, "error": "Encounter Builder permission required."}
                enc = self.find_builder_encounter(payload.get("encounter_id"))
                if not enc:
                    return {"ok": False, "error": "Encounter room not found."}
                if not is_dm and enc.get("owner_player_id") != player_id:
                    return {"ok": False, "error": "You can only edit your own encounter rooms."}
                if "name" in payload:
                    nm = str(payload.get("name") or "").strip()[:60]
                    if nm:
                        enc["name"] = nm
                if "background_id" in payload:
                    bg_id = str(payload.get("background_id") or "").strip().lower()
                    if bg_id == "map_crop":
                        custom_url = _sanitize_local_image_url(payload.get("custom_image_url"), "")
                        if not custom_url.startswith("/maps/ebcrop_"):
                            return {"ok": False, "error": "Invalid map crop image URL."}
                        enc["background_id"] = "map_crop"
                        enc["image_url"] = custom_url
                        try:
                            if payload.get("width"):
                                enc["width"] = max(400, min(2400, int(payload["width"])))
                            if payload.get("height"):
                                enc["height"] = max(300, min(1800, int(payload["height"])))
                        except (TypeError, ValueError):
                            pass
                        # Clamp existing tokens cleanly inside the cropped dimensions
                        for t in enc.get("tokens") or []:
                            t["x"] = round(max(24.0, min(float(enc["width"]) - 24.0, float(t.get("x", 100)))), 1)
                            t["y"] = round(max(24.0, min(float(enc["height"]) - 24.0, float(t.get("y", 100)))), 1)
                    else:
                        bg = next((b for b in ENCOUNTER_BUILDER_BACKGROUNDS if b["id"] == bg_id), None)
                        if not bg:
                            return {"ok": False, "error": "Invalid premade battle background."}
                        enc["background_id"] = bg["id"]
                        enc["image_url"] = bg["image_url"]
                        enc["width"] = int(bg.get("width", 1600))
                        enc["height"] = int(bg.get("height", 1000))
                if "grid_enabled" in payload:
                    enc["grid_enabled"] = bool(payload["grid_enabled"])
                if "grid_size" in payload:
                    try:
                        enc["grid_size"] = max(24, min(160, int(payload["grid_size"])))
                    except (TypeError, ValueError):
                        pass
                enc["updated_at"] = now_ts()
                self.save()
                await self.broadcast_state()
                return {"ok": True, "encounter": copy.deepcopy(enc)}

            if action == "builder_delete_encounter":
                if not (is_dm or self.is_encounter_builder(player_id)):
                    return {"ok": False, "error": "Encounter Builder permission required."}
                enc = self.find_builder_encounter(payload.get("encounter_id"))
                if not enc:
                    return {"ok": False, "error": "Encounter room not found."}
                if not is_dm and enc.get("owner_player_id") != player_id:
                    return {"ok": False, "error": "You can only delete your own encounter rooms."}
                enc_id = enc["id"]
                self.state["builder_encounters"] = [
                    e for e in self.state.get("builder_encounters", []) if e["id"] != enc_id
                ]
                self.state["approvals"] = [
                    a
                    for a in self.state.get("approvals", [])
                    if not (
                        a.get("action_type") == "load_builder_encounter"
                        and (a.get("payload") or {}).get("encounter_id") == enc_id
                    )
                ]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "builder_add_token":
                if not (is_dm or self.is_encounter_builder(player_id)):
                    return {"ok": False, "error": "Encounter Builder permission required."}
                enc = self.find_builder_encounter(payload.get("encounter_id"))
                if not enc:
                    return {"ok": False, "error": "Encounter room not found."}
                if not is_dm and enc.get("owner_player_id") != player_id:
                    return {"ok": False, "error": "You can only edit your own encounter rooms."}
                faction = str(payload.get("faction") or "enemy").strip().lower()
                if faction not in ("enemy", "player"):
                    faction = "enemy"
                enc_tokens = enc.setdefault("tokens", [])
                ew = float(enc.get("width", 1600))
                eh = float(enc.get("height", 1000))
                added: list[dict[str, Any]] = []

                if faction == "player":
                    target_pid = str(payload.get("owner_player_id") or "")
                    target_p = self.find_player(target_pid)
                    if not target_p:
                        return {"ok": False, "error": "Selected player not found."}
                    if any(t.get("owner_player_id") == target_pid for t in enc_tokens):
                        return {"ok": False, "error": "That player is already placed in this room."}
                    idx_p = sum(1 for t in enc_tokens if t.get("faction") == "player")
                    px = float(payload["x"]) if "x" in payload and payload["x"] is not None else 240.0 + (idx_p // 6) * 100.0
                    py = float(payload["y"]) if "y" in payload and payload["y"] is not None else 220.0 + (idx_p % 6) * 105.0
                    btok = {
                        "id": new_id("btok"),
                        "name": str((target_p.get("sheet") or {}).get("character_name") or target_p["name"])[:48],
                        "faction": "player",
                        "owner_player_id": target_p["id"],
                        "size": "medium",
                        "x": round(max(20.0, min(ew - 20.0, px)), 1),
                        "y": round(max(20.0, min(eh - 20.0, py)), 1),
                        "color": str(target_p.get("color") or "#2563eb"),
                    }
                    enc_tokens.append(btok)
                    added.append(btok)
                else:
                    base_name = str(payload.get("name") or "Monster").strip()[:48] or "Monster"
                    size = str(payload.get("size") or "medium").strip().lower()
                    if size not in TOKEN_SIZE_SCALES:
                        size = "medium"
                    try:
                        count = max(1, min(10, int(payload.get("count", 1))))
                    except (TypeError, ValueError):
                        count = 1
                    existing_e = sum(1 for t in enc_tokens if t.get("faction") == "enemy")
                    for i in range(count):
                        seq = existing_e + i
                        if "x" in payload and payload["x"] is not None:
                            px = float(payload["x"]) + (i % 3) * 84.0
                        else:
                            px = 1120.0 + (seq % 4) * 95.0
                        if "y" in payload and payload["y"] is not None:
                            py = float(payload["y"]) + (i // 3) * 84.0
                        else:
                            py = 240.0 + ((seq // 4) % 5) * 105.0
                        lbl = f"{base_name} {i + 1}" if count > 1 else base_name
                        btok = {
                            "id": new_id("btok"),
                            "name": lbl[:48],
                            "faction": "enemy",
                            "owner_player_id": None,
                            "size": size,
                            "x": round(max(20.0, min(ew - 20.0, px)), 1),
                            "y": round(max(20.0, min(eh - 20.0, py)), 1),
                            "color": "#dc2626",
                        }
                        enc_tokens.append(btok)
                        added.append(btok)

                enc["updated_at"] = now_ts()
                self.save()
                await self.broadcast_state()
                return {"ok": True, "tokens": copy.deepcopy(added)}

            if action == "builder_move_token":
                if not (is_dm or self.is_encounter_builder(player_id)):
                    return {"ok": False, "error": "Encounter Builder permission required."}
                enc = self.find_builder_encounter(payload.get("encounter_id"))
                if not enc:
                    return {"ok": False, "error": "Encounter room not found."}
                if not is_dm and enc.get("owner_player_id") != player_id:
                    return {"ok": False, "error": "You can only edit your own encounter rooms."}
                tid = str(payload.get("token_id") or "")
                tok = next((t for t in enc.get("tokens", []) if t["id"] == tid), None)
                if not tok:
                    return {"ok": False, "error": "Token not found in encounter room."}
                ew = float(enc.get("width", 1600))
                eh = float(enc.get("height", 1000))
                try:
                    nx = max(20.0, min(ew - 20.0, float(payload.get("x", tok["x"]))))
                    ny = max(20.0, min(eh - 20.0, float(payload.get("y", tok["y"]))))
                except (TypeError, ValueError):
                    return {"ok": False, "error": "Invalid token coordinates."}
                tok["x"] = round(nx, 1)
                tok["y"] = round(ny, 1)
                enc["updated_at"] = now_ts()
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "builder_remove_token":
                if not (is_dm or self.is_encounter_builder(player_id)):
                    return {"ok": False, "error": "Encounter Builder permission required."}
                enc = self.find_builder_encounter(payload.get("encounter_id"))
                if not enc:
                    return {"ok": False, "error": "Encounter room not found."}
                if not is_dm and enc.get("owner_player_id") != player_id:
                    return {"ok": False, "error": "You can only edit your own encounter rooms."}
                tid = str(payload.get("token_id") or "")
                before = len(enc.get("tokens", []))
                enc["tokens"] = [t for t in enc.get("tokens", []) if t["id"] != tid]
                if len(enc["tokens"]) == before:
                    return {"ok": False, "error": "Token not found."}
                enc["updated_at"] = now_ts()
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "builder_request_load_encounter":
                if not (is_dm or self.is_encounter_builder(player_id)):
                    return {"ok": False, "error": "Encounter Builder permission required."}
                enc = self.find_builder_encounter(payload.get("encounter_id"))
                if not enc:
                    return {"ok": False, "error": "Encounter room not found."}
                if not is_dm and enc.get("owner_player_id") != player_id:
                    return {"ok": False, "error": "You can only request to load your own encounter rooms."}
                if is_dm:
                    # DM skips approval queue and loads immediately
                    return await self.handle_action(
                        conn=conn,
                        action="load_builder_encounter",
                        payload={"encounter_id": enc["id"]},
                        bypass_permissions=True,
                        override_role="dm",
                        override_player_id=player_id,
                    )
                for a in self.state.get("approvals", []):
                    if (
                        a.get("action_type") == "load_builder_encounter"
                        and (a.get("payload") or {}).get("encounter_id") == enc["id"]
                    ):
                        return {"ok": False, "error": "Load request is already waiting for DM approval."}
                me = self.find_player(player_id)
                req_name = ((me.get("sheet") or {}).get("character_name") or me["name"]) if me else "Encounter Builder"
                if enc.get("background_id") == "map_crop":
                    bg_name = "Map Crop"
                else:
                    bg = next((b for b in ENCOUNTER_BUILDER_BACKGROUNDS if b["id"] == enc.get("background_id")), None)
                    bg_name = bg["name"] if bg else "Custom"
                enemy_cnt = sum(1 for t in enc.get("tokens", []) if t.get("faction") == "enemy")
                player_cnt = sum(1 for t in enc.get("tokens", []) if t.get("faction") == "player")
                req = {
                    "id": new_id("apr"),
                    "player_id": player_id,
                    "player_name": req_name,
                    "action_type": "load_builder_encounter",
                    "summary": f"Load Encounter Room '{enc['name']}' ({bg_name} · {enemy_cnt} monsters, {player_cnt} players)",
                    "payload": {"encounter_id": enc["id"]},
                    "created_at": now_ts(),
                }
                self.state.setdefault("approvals", []).append(req)
                self.save()
                await self.broadcast_state()
                await self.send_toast(
                    f"{req_name} requested to load encounter room '{enc['name']}'",
                    level="warning",
                    target_role="dm",
                )
                return {"ok": True, "request": req}

            if action == "load_builder_encounter":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can approve and load an encounter room."}
                enc = self.find_builder_encounter(payload.get("encounter_id"))
                if not enc:
                    return {"ok": False, "error": "Encounter room no longer exists."}

                prev_abc = self.state.get("active_builder_combat")
                prev_map_id = None
                if isinstance(prev_abc, dict) and prev_abc.get("previous_map_id"):
                    if self.find_map(prev_abc["previous_map_id"]):
                        prev_map_id = prev_abc["previous_map_id"]
                if not prev_map_id:
                    cur_m = self.find_map(self.state.get("active_map_id"))
                    if cur_m and cur_m.get("map_kind") != "builder_encounter":
                        prev_map_id = cur_m["id"]
                    else:
                        first_std = next(
                            (m for m in self.state.get("maps", []) if m.get("map_kind") != "builder_encounter"),
                            None,
                        )
                        prev_map_id = first_std["id"] if first_std else self.state.get("active_map_id")

                # Remove any previous live builder_encounter map and its enemy tokens cleanly
                old_builder_map_ids = {
                    m["id"] for m in self.state.get("maps", []) if m.get("map_kind") == "builder_encounter"
                }
                if old_builder_map_ids:
                    self.state["maps"] = [
                        m for m in self.state.get("maps", []) if m["id"] not in old_builder_map_ids
                    ]
                    removed_tok_ids = {
                        t["id"]
                        for t in self.state.get("tokens", [])
                        if t["map_id"] in old_builder_map_ids and t.get("faction") != "player"
                    }
                    self.state["tokens"] = [
                        t
                        for t in self.state.get("tokens", [])
                        if not (t["map_id"] in old_builder_map_ids and t.get("faction") != "player")
                    ]
                    if removed_tok_ids:
                        self.state["initiative"]["entries"] = [
                            e
                            for e in self.state["initiative"].get("entries", [])
                            if e.get("token_id") not in removed_tok_ids
                        ]

                live_map = {
                    "id": new_id("map"),
                    "name": enc["name"],
                    "map_kind": "builder_encounter",
                    "builder_encounter_id": enc["id"],
                    "builder_owner_player_id": enc.get("owner_player_id"),
                    "image_url": _sanitize_local_image_url(enc.get("image_url"), "/static/assets/battle_bg_cave.svg"),
                    "width": int(enc.get("width", 1600)),
                    "height": int(enc.get("height", 1000)),
                    "grid_enabled": bool(enc.get("grid_enabled", True)),
                    "grid_size": max(24, min(160, int(enc.get("grid_size", 64)))),
                    "grid_opacity": 0.2,
                    "grid_offset_x": 0,
                    "grid_offset_y": 0,
                    "snap_to_grid": False,
                    "camera_bookmarks": [],
                    "fog_enabled": False,
                    "fog_default_hidden": False,
                    "fog_texture_opacity": 0.65,
                    "fog_strokes": [],
                    "exploration_mode": False,
                    "no_go_strokes": [],
                    "no_go_visible_to_players": False,
                    "zones": [],
                    "markers": [],
                    "annotations": [],
                    "portals": [],
                    "decorations": [],
                }
                self.state["maps"].append(live_map)

                placed_player_ids: set[str] = set()
                for bt in enc.get("tokens", []):
                    if bt.get("faction") == "player" and bt.get("owner_player_id"):
                        pid = bt["owner_player_id"]
                        target_p = self.find_player(pid)
                        if not target_p:
                            continue
                        placed_player_ids.add(pid)
                        existing_tok = next(
                            (t for t in self.state["tokens"] if t.get("owner_player_id") == pid and t.get("faction") == "player"),
                            None,
                        )
                        if existing_tok:
                            existing_tok["map_id"] = live_map["id"]
                            existing_tok["x"] = round(float(bt.get("x", 240)), 1)
                            existing_tok["y"] = round(float(bt.get("y", 240)), 1)
                            existing_tok["hidden"] = False
                        else:
                            sh = target_p.get("sheet") or {}
                            self.state["tokens"].append(
                                {
                                    "id": new_id("tok"),
                                    "map_id": live_map["id"],
                                    "name": str(sh.get("character_name") or target_p["name"]),
                                    "faction": "player",
                                    "owner_player_id": pid,
                                    "size": "medium",
                                    "x": round(float(bt.get("x", 240)), 1),
                                    "y": round(float(bt.get("y", 240)), 1),
                                    "hp": int(sh.get("hp", 20)),
                                    "max_hp": max(1, int(sh.get("max_hp", 20))),
                                    "temp_hp": int(sh.get("temp_hp", 0)),
                                    "hidden": False,
                                    "conditions": list(sh.get("conditions") or []),
                                    "color": str(target_p.get("color") or "#2563eb"),
                                    "notes": "",
                                }
                            )
                    else:
                        sz = str(bt.get("size") or "medium").lower()
                        if sz not in TOKEN_SIZE_SCALES:
                            sz = "medium"
                        self.state["tokens"].append(
                            {
                                "id": new_id("tok"),
                                "map_id": live_map["id"],
                                "name": str(bt.get("name") or "Monster")[:48],
                                "faction": "enemy",
                                "owner_player_id": None,
                                "size": sz,
                                "x": round(float(bt.get("x", 1100)), 1),
                                "y": round(float(bt.get("y", 400)), 1),
                                "hp": 10,
                                "max_hp": 10,
                                "temp_hp": 0,
                                "hidden": False,
                                "conditions": [],
                                "color": "#dc2626",
                                "notes": "",
                            }
                        )

                # Move any remaining seated player tokens left on old deleted builder maps onto live_map
                if old_builder_map_ids:
                    for t in self.state["tokens"]:
                        if t["map_id"] in old_builder_map_ids and t.get("faction") == "player":
                            t["map_id"] = live_map["id"]

                self.state["active_map_id"] = live_map["id"]
                self.state["active_builder_combat"] = {
                    "map_id": live_map["id"],
                    "encounter_id": enc["id"],
                    "encounter_name": enc["name"],
                    "owner_player_id": enc.get("owner_player_id"),
                    "previous_map_id": prev_map_id,
                }
                self.save()
                await self.broadcast_state()
                await self.send_toast(f"Encounter room loaded: {enc['name']}!", level="success")
                return {"ok": True, "map_id": live_map["id"]}

            if action == "builder_live_add_token":
                if not (is_dm or is_active_eb_owner):
                    return {"ok": False, "error": "Only the DM or the Encounter Builder who created this active encounter can modify it."}
                active_m = self.find_map(self.state.get("active_map_id"))
                if not active_m or active_m.get("map_kind") != "builder_encounter":
                    return {"ok": False, "error": "No Encounter Builder combat map is currently active."}
                faction = str(payload.get("faction") or "enemy").strip().lower()
                if faction not in ("enemy", "ally", "player"):
                    faction = "enemy"
                mw = float(active_m.get("width", 1600))
                mh = float(active_m.get("height", 1000))
                if faction == "player":
                    target_pid = str(payload.get("owner_player_id") or "")
                    target_p = self.find_player(target_pid)
                    if not target_p:
                        return {"ok": False, "error": "Player not found."}
                    existing_tok = next(
                        (t for t in self.state["tokens"] if t.get("owner_player_id") == target_pid and t.get("faction") == "player"),
                        None,
                    )
                    px = round(max(20.0, min(mw - 20.0, float(payload.get("x", 260)))), 1)
                    py = round(max(20.0, min(mh - 20.0, float(payload.get("y", 420)))), 1)
                    if existing_tok:
                        existing_tok["map_id"] = active_m["id"]
                        existing_tok["x"] = px
                        existing_tok["y"] = py
                        existing_tok["hidden"] = False
                        self.save()
                        await self.broadcast_state()
                        return {"ok": True, "token_id": existing_tok["id"]}
                    sh = target_p.get("sheet") or {}
                    tok = {
                        "id": new_id("tok"),
                        "map_id": active_m["id"],
                        "name": str(sh.get("character_name") or target_p["name"]),
                        "faction": "player",
                        "owner_player_id": target_pid,
                        "size": "medium",
                        "x": px,
                        "y": py,
                        "hp": int(sh.get("hp", 20)),
                        "max_hp": max(1, int(sh.get("max_hp", 20))),
                        "temp_hp": int(sh.get("temp_hp", 0)),
                        "hidden": False,
                        "conditions": list(sh.get("conditions") or []),
                        "color": str(target_p.get("color") or "#2563eb"),
                        "notes": "",
                    }
                    self.state["tokens"].append(tok)
                    self.save()
                    await self.broadcast_state()
                    return {"ok": True, "token_id": tok["id"]}

                base_name = str(payload.get("name") or ("Ally" if faction == "ally" else "Monster")).strip()[:48] or "Monster"
                sz = str(payload.get("size") or "medium").lower()
                if sz not in TOKEN_SIZE_SCALES:
                    sz = "medium"
                try:
                    count = max(1, min(6, int(payload.get("count", 1))))
                except (TypeError, ValueError):
                    count = 1
                try:
                    hp_val = max(0, int(payload.get("hp", 10) if payload.get("hp") not in (None, "") else 10))
                except (TypeError, ValueError):
                    hp_val = 10
                try:
                    max_hp_val = max(1, int(payload.get("max_hp", max(hp_val, 1)) if payload.get("max_hp") not in (None, "") else max(hp_val, 1)))
                except (TypeError, ValueError):
                    max_hp_val = max(1, hp_val)
                try:
                    ac_val = max(1, int(payload.get("ac", 12) if payload.get("ac") not in (None, "") else 12))
                except (TypeError, ValueError):
                    ac_val = 12
                default_col = "#2563eb" if faction == "ally" else "#dc2626"
                created_ids: list[str] = []
                existing_e = sum(
                    1 for t in self.state["tokens"] if t["map_id"] == active_m["id"] and t.get("faction") == faction
                )
                for i in range(count):
                    seq = existing_e + i
                    px = float(payload["x"]) + (i % 3) * 84.0 if "x" in payload and payload["x"] is not None else 1100.0 + (seq % 4) * 95.0
                    py = float(payload["y"]) + (i // 3) * 84.0 if "y" in payload and payload["y"] is not None else 240.0 + ((seq // 4) % 5) * 105.0
                    tok = {
                        "id": new_id("tok"),
                        "map_id": active_m["id"],
                        "name": f"{base_name} {i + 1}"[:48] if count > 1 else base_name,
                        "faction": faction,
                        "owner_player_id": None,
                        "size": sz,
                        "x": round(max(20.0, min(mw - 20.0, px)), 1),
                        "y": round(max(20.0, min(mh - 20.0, py)), 1),
                        "hp": hp_val,
                        "max_hp": max_hp_val,
                        "temp_hp": 0,
                        "ac": ac_val,
                        "hidden": False,
                        "conditions": [],
                        "color": str(payload.get("color") or default_col),
                        "notes": "",
                    }
                    self.state["tokens"].append(tok)
                    created_ids.append(tok["id"])
                self.save()
                await self.broadcast_state()
                return {"ok": True, "token_ids": created_ids}

            if action == "builder_live_remove_token":
                if not (is_dm or is_active_eb_owner):
                    return {"ok": False, "error": "Only the DM or the Encounter Builder who created this active encounter can remove tokens."}
                active_m = self.find_map(self.state.get("active_map_id"))
                if not active_m or active_m.get("map_kind") != "builder_encounter":
                    return {"ok": False, "error": "No Encounter Builder combat map is currently active."}
                tok = self.find_token(payload.get("token_id"))
                if not tok or tok["map_id"] != active_m["id"]:
                    return {"ok": False, "error": "Token not found on active encounter map."}
                self.state["tokens"] = [t for t in self.state["tokens"] if t["id"] != tok["id"]]
                self.state["initiative"]["entries"] = [
                    e for e in self.state["initiative"].get("entries", []) if e.get("token_id") != tok["id"]
                ]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "close_builder_combat":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can close an active encounter combat."}
                abc = self.state.get("active_builder_combat")
                prev_id = abc.get("previous_map_id") if isinstance(abc, dict) else None
                return_map = self.find_map(prev_id) if prev_id else None
                if not return_map or return_map.get("map_kind") == "builder_encounter":
                    return_map = next(
                        (m for m in self.state.get("maps", []) if m.get("map_kind") != "builder_encounter"),
                        None,
                    )
                if not return_map:
                    return {"ok": False, "error": "No campaign map available to return to."}

                builder_map_ids = {
                    m["id"] for m in self.state.get("maps", []) if m.get("map_kind") == "builder_encounter"
                }
                removed_tok_ids = {
                    t["id"]
                    for t in self.state.get("tokens", [])
                    if t["map_id"] in builder_map_ids and t.get("faction") != "player"
                }
                self.state["maps"] = [
                    m for m in self.state.get("maps", []) if m["id"] not in builder_map_ids
                ]
                rw = float(return_map.get("width", 1400))
                rh = float(return_map.get("height", 900))
                kept_tokens: list[dict[str, Any]] = []
                p_idx = 0
                for t in self.state.get("tokens", []):
                    if t["map_id"] in builder_map_ids:
                        if t.get("faction") == "player":
                            t["map_id"] = return_map["id"]
                            t["x"] = round(max(40.0, min(rw - 40.0, 240.0 + (p_idx % 5) * 90.0)), 1)
                            t["y"] = round(max(40.0, min(rh - 40.0, 260.0 + (p_idx // 5) * 90.0)), 1)
                            p_idx += 1
                            kept_tokens.append(t)
                    else:
                        kept_tokens.append(t)
                self.state["tokens"] = kept_tokens
                if removed_tok_ids:
                    self.state["initiative"]["entries"] = [
                        e
                        for e in self.state["initiative"].get("entries", [])
                        if e.get("token_id") not in removed_tok_ids
                    ]
                self.state["active_map_id"] = return_map["id"]
                self.state["active_builder_combat"] = None
                self.ensure_player_tokens_on_map(return_map["id"])
                self.save()
                await self.broadcast_state()
                await self.send_toast(
                    f"DM closed combat and returned to {return_map['name']}.",
                    level="info",
                )
                return {"ok": True, "return_map_id": return_map["id"]}

            # =========================================================
            # v2.2 QUALITY-OF-LIFE ACTIONS
            # Undo/Redo, Rolling Auto-Backups, Adjacent Duplicate & Save to Compendium,
            # Batch Multi-Select, Spell AoE Templates, Camera Bookmarks, Notepads
            # =========================================================
            if action == "undo_action":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can undo tabletop edits."}
                if not self._undo_stack:
                    return {"ok": False, "error": "Nothing to undo."}
                entry = self._undo_stack.pop()
                self._redo_stack.append({"label": entry["label"], "snap": self._snapshot_editable()})
                for k, v in entry["snap"].items():
                    self.state[k] = copy.deepcopy(v)
                self.save()
                await self.broadcast_state()
                return {
                    "ok": True,
                    "label": entry["label"],
                    "undo_count": len(self._undo_stack),
                    "redo_count": len(self._redo_stack),
                }

            if action == "redo_action":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can redo tabletop edits."}
                if not self._redo_stack:
                    return {"ok": False, "error": "Nothing to redo."}
                entry = self._redo_stack.pop()
                self._undo_stack.append({"label": entry["label"], "snap": self._snapshot_editable()})
                for k, v in entry["snap"].items():
                    self.state[k] = copy.deepcopy(v)
                self.save()
                await self.broadcast_state()
                return {
                    "ok": True,
                    "label": entry["label"],
                    "undo_count": len(self._undo_stack),
                    "redo_count": len(self._redo_stack),
                }

            if action == "list_backups":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can view backups."}
                return {"ok": True, "backups": self.list_backup_snapshots()}

            if action == "create_backup_now":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can create backups."}
                snap = self.create_backup_snapshot(str(payload.get("reason") or "manual"))
                if not snap:
                    return {"ok": False, "error": "Could not create backup snapshot."}
                await self.broadcast_state()
                return {"ok": True, "backup": snap, "backups": self.list_backup_snapshots()}

            if action == "restore_backup":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can restore backups."}
                res = self.restore_backup_snapshot(str(payload.get("filename") or ""))
                if not res.get("ok"):
                    return res
                await self.broadcast_state()
                await self.send_toast(f"Restored backup snapshot: {res['restored']}", level="success")
                return res

            if action == "duplicate_chest":
                ch = self.find_chest(payload.get("chest_id"))
                if not ch:
                    return {"ok": False, "error": "Chest not found."}
                if not can_manage_map(ch.get("map_id")):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can duplicate chests."}
                self._push_undo(f"Duplicate {ch['name']}")
                m_obj = self.find_map(ch.get("map_id"))
                nx, ny = self._find_adjacent_spot(m_obj, float(ch.get("x", 100)), float(ch.get("y", 100)), step=56.0)
                clone = copy.deepcopy(ch)
                clone["id"] = new_id("chst")
                clone["name"] = f"{ch['name']} (Copy)"[:60]
                clone["x"] = nx
                clone["y"] = ny
                for itm in clone.get("items") or []:
                    itm["id"] = new_id("itm")
                self.state.setdefault("chests", []).append(clone)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "chest": clone}

            if action == "duplicate_map_decoration":
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                if not can_manage_map(m["id"]):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can duplicate props."}
                dec = next((d for d in (m.get("decorations") or []) if d.get("id") == payload.get("decoration_id")), None)
                if not dec:
                    return {"ok": False, "error": "Decoration not found."}
                self._push_undo("Duplicate prop")
                clone = copy.deepcopy(dec)
                clone["id"] = new_id("dec")
                clone["x"] = round(max(16.0, min(float(m["width"]) - 16.0, float(dec.get("x", 100)) + 48.0)), 1)
                clone["y"] = round(max(16.0, min(float(m["height"]) - 16.0, float(dec.get("y", 100)) + 28.0)), 1)
                m.setdefault("decorations", []).append(clone)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "decoration": clone}

            if action == "duplicate_map_marker":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can duplicate markers."}
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                mk = next((x for x in (m.get("markers") or []) if x.get("id") == payload.get("marker_id")), None)
                if not mk:
                    return {"ok": False, "error": "Marker not found."}
                self._push_undo("Duplicate marker")
                clone = copy.deepcopy(mk)
                clone["id"] = new_id("mrk")
                clone["label"] = f"{mk.get('label', 'Marker')} (Copy)"[:60]
                clone["x"] = round(max(16.0, min(float(m["width"]) - 16.0, float(mk.get("x", 100)) + 46.0)), 1)
                clone["y"] = round(max(16.0, min(float(m["height"]) - 16.0, float(mk.get("y", 100)) + 28.0)), 1)
                m.setdefault("markers", []).append(clone)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "marker": clone}

            if action == "save_map_entity_to_compendium":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can save entities to the compendium."}
                etype = str(payload.get("entity_type") or "").strip().lower()
                eid = str(payload.get("entity_id") or "").strip()
                if etype == "token":
                    tok = self.find_token(eid)
                    if not tok:
                        return {"ok": False, "error": "Token not found."}
                    base_name = re.sub(r"\s+\d+$", "", str(tok.get("name") or "Creature")).strip() or "Creature"
                    tpl = {
                        "id": new_id("et"),
                        "name": base_name[:60],
                        "size": tok.get("size", "medium"),
                        "hp": max(1, int(tok.get("max_hp") or tok.get("hp") or 10)),
                        "ac": max(1, int(tok.get("ac") or 12)),
                        "cr": str(tok.get("cr") or ""),
                        "speed": str(tok.get("speed") or "30 ft"),
                        "creature_type": str(tok.get("creature_type") or ""),
                        "abilities": copy.deepcopy(tok.get("abilities") or {"str": 10, "dex": 10, "con": 10, "int": 10, "wis": 10, "cha": 10}),
                        "attacks": copy.deepcopy(tok.get("attacks") or []),
                        "traits": str(tok.get("traits") or ""),
                        "notes": str(tok.get("notes") or ""),
                        "color": str(tok.get("color") or "#dc2626"),
                    }
                    templates = self.state.setdefault("enemy_templates", [])
                    existing = next((t for t in templates if str(t.get("name", "")).lower() == base_name.lower()), None)
                    if existing:
                        tpl["id"] = existing["id"]
                        existing.update(tpl)
                    else:
                        templates.insert(0, tpl)
                    self.save()
                    await self.broadcast_state()
                    return {"ok": True, "entity_type": "token", "name": tpl["name"], "template": tpl}

                if etype == "chest":
                    ch = self.find_chest(eid)
                    if not ch:
                        return {"ok": False, "error": "Chest not found."}
                    templates = self.state.setdefault("item_templates", [])
                    existing_names = {str(t.get("name", "")).lower() for t in templates}
                    saved_count = 0
                    for itm in ch.get("items") or []:
                        nm = str(itm.get("name") or "").strip()
                        if not nm or nm.lower() in existing_names:
                            continue
                        tpl = normalize_item(itm)
                        tpl["id"] = new_id("itpl")
                        tpl["qty"] = 1
                        templates.insert(0, tpl)
                        existing_names.add(nm.lower())
                        saved_count += 1
                    self.save()
                    await self.broadcast_state()
                    return {"ok": True, "entity_type": "chest", "saved_count": saved_count}

                if etype == "decoration":
                    m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                    if not m:
                        return {"ok": False, "error": "Map not found."}
                    dec = next((d for d in (m.get("decorations") or []) if d.get("id") == eid), None)
                    if not dec:
                        return {"ok": False, "error": "Decoration not found."}
                    saved = self.state.setdefault("saved_decorations", [])
                    rec = {
                        "id": new_id("sdec"),
                        "name": str(dec.get("label") or dec.get("kind") or "Prop")[:48],
                        "kind": str(dec.get("kind") or "crate"),
                        "label": str(dec.get("label") or "")[:48],
                        "scale": float(dec.get("scale") or 1.0),
                        "rotation": float(dec.get("rotation") or 0.0),
                    }
                    saved.insert(0, rec)
                    self.state["saved_decorations"] = saved[:60]
                    self.save()
                    await self.broadcast_state()
                    return {"ok": True, "entity_type": "decoration", "decoration": rec}

                return {"ok": False, "error": "Unsupported entity type."}

            if action == "batch_move_tokens":
                moves = payload.get("moves") or []
                if not isinstance(moves, list) or not moves:
                    return {"ok": False, "error": "No token moves supplied."}
                if len(moves) > 40:
                    return {"ok": False, "error": "Too many tokens in a single batch move."}
                validated: list[tuple[dict[str, Any], float, float]] = []
                for mv in moves:
                    if not isinstance(mv, dict):
                        continue
                    tok = self.find_token(mv.get("token_id"))
                    if not tok:
                        continue
                    if not is_dm and not self.can_player_move_token(player_id, tok):
                        return {"ok": False, "error": f"You don't have permission to move {tok['name']}."}
                    m_obj = self.find_map(tok["map_id"])
                    nx = float(mv.get("x", tok["x"]))
                    ny = float(mv.get("y", tok["y"]))
                    if m_obj:
                        nx = max(10.0, min(float(m_obj["width"]) - 10.0, nx))
                        ny = max(10.0, min(float(m_obj["height"]) - 10.0, ny))
                        if not can_manage_map(m_obj["id"]) and self.is_point_in_no_go_zone(m_obj, nx, ny):
                            return {"ok": False, "error": "One or more tokens would land in a No-Go Zone."}
                    validated.append((tok, round(nx, 1), round(ny, 1)))
                if not validated:
                    return {"ok": False, "error": "No movable tokens matched."}
                if is_dm:
                    self._push_undo(f"Move {len(validated)} tokens")
                for tok, nx, ny in validated:
                    tok["x"] = nx
                    tok["y"] = ny
                self.save()
                await self.broadcast_state()
                return {"ok": True, "moved": len(validated)}

            if action == "batch_update_tokens":
                if not (is_dm or is_active_eb_owner):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can batch-update tokens."}
                tids = payload.get("token_ids") or []
                patch = payload.get("patch") or {}
                if not tids or not isinstance(patch, dict):
                    return {"ok": False, "error": "Invalid batch update payload."}
                self._push_undo(f"Update {len(tids)} tokens")
                count = 0
                for tid in tids[:40]:
                    tok = self.find_token(tid)
                    if not tok:
                        continue
                    if not can_manage_map(tok.get("map_id")):
                        continue
                    if "hidden" in patch:
                        tok["hidden"] = bool(patch["hidden"])
                    if "hp_delta" in patch:
                        delta = int(patch["hp_delta"])
                        if delta < 0:
                            dmg = abs(delta)
                            temp = int(tok.get("temp_hp") or 0)
                            if temp > 0:
                                absorbed = min(temp, dmg)
                                tok["temp_hp"] = temp - absorbed
                                dmg -= absorbed
                            tok["hp"] = max(0, int(tok.get("hp") or 0) - dmg)
                        else:
                            tok["hp"] = max(0, int(tok.get("hp") or 0) + delta)
                        self.sync_token_hp_to_player(tok)
                    if patch.get("add_condition"):
                        c = str(patch["add_condition"]).strip()[:40]
                        if c and c not in (tok.get("conditions") or []):
                            tok.setdefault("conditions", []).append(c)
                    if patch.get("remove_condition"):
                        rc = str(patch["remove_condition"]).strip().lower()
                        tok["conditions"] = [x for x in (tok.get("conditions") or []) if str(x).lower() != rc]
                    count += 1
                self.save()
                await self.broadcast_state()
                return {"ok": True, "updated": count}

            if action == "batch_duplicate_tokens":
                if not (is_dm or is_active_eb_owner):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can duplicate tokens."}
                tids = payload.get("token_ids") or []
                if not tids:
                    return {"ok": False, "error": "No tokens selected."}
                self._push_undo(f"Duplicate {len(tids)} tokens")
                clones: list[dict[str, Any]] = []
                for tid in tids[:20]:
                    tok = self.find_token(tid)
                    if not tok or tok.get("faction") == "player":
                        continue
                    if not can_manage_map(tok.get("map_id")):
                        continue
                    clone = copy.deepcopy(tok)
                    clone["id"] = new_id("tok")
                    clone["owner_player_id"] = None
                    clone_name, clone_ring = self._next_numbered_name_and_ring(
                        clone["map_id"], clone["name"], clone["faction"], force_number=True
                    )
                    clone["name"] = clone_name
                    if clone_ring:
                        clone["ring_color"] = clone_ring
                    m_obj = self.find_map(clone["map_id"])
                    step = float((m_obj or {}).get("grid_size") or 64.0)
                    nx, ny = self._find_adjacent_spot(m_obj, float(tok["x"]), float(tok["y"]), step=max(44.0, min(96.0, step)))
                    clone["x"] = nx
                    clone["y"] = ny
                    self.state["tokens"].append(clone)
                    clones.append(clone)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "tokens": clones, "duplicated": len(clones)}

            if action == "batch_delete_tokens":
                if not (is_dm or is_active_eb_owner):
                    return {"ok": False, "error": "Only the DM (or active Encounter Builder owner) can delete tokens."}
                tids = {str(x) for x in (payload.get("token_ids") or [])}
                if not tids:
                    return {"ok": False, "error": "No tokens selected."}
                self._push_undo("Delete selected tokens")
                removed_ids = set()
                for t in self.state.get("tokens", []):
                    if t["id"] not in tids:
                        continue
                    if not can_manage_map(t.get("map_id")):
                        continue
                    m_obj = self.find_map(t.get("map_id"))
                    if t.get("faction") == "player" and (not m_obj or m_obj.get("map_kind") != "builder_encounter"):
                        continue
                    removed_ids.add(t["id"])
                if not removed_ids:
                    return {"ok": False, "error": "No removable tokens selected to delete."}
                self.state["tokens"] = [t for t in self.state.get("tokens", []) if t["id"] not in removed_ids]
                self.state["initiative"]["entries"] = [
                    e for e in self.state["initiative"].get("entries", []) if e.get("token_id") not in removed_ids
                ]
                self.save()
                await self.broadcast_state()
                return {"ok": True, "deleted": len(removed_ids)}

            if action == "add_aoe_template":
                if not is_dm and self.state["settings"].get("pointer_mode_active", False):
                    return {"ok": False, "error": "Pointer Mode is active."}
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                shape = str(payload.get("shape") or "circle").strip().lower()
                if shape not in ("circle", "cone", "cube", "line"):
                    shape = "circle"
                templates = self.state.setdefault("aoe_templates", [])
                if len(templates) >= 30:
                    templates.pop(0)
                if is_dm:
                    self._push_undo(f"Add {shape} AoE")
                color = str(payload.get("color") or "#f97316")[:16]
                if not re.fullmatch(r"#[0-9a-fA-F]{3,8}", color):
                    color = "#f97316"
                aoe = {
                    "id": new_id("aoe"),
                    "map_id": m["id"],
                    "shape": shape,
                    "x": round(float(payload.get("x", 0)), 1),
                    "y": round(float(payload.get("y", 0)), 1),
                    "tx": round(float(payload["tx"]), 1) if payload.get("tx") is not None else None,
                    "ty": round(float(payload["ty"]), 1) if payload.get("ty") is not None else None,
                    "radius_ft": max(5.0, min(180.0, float(payload.get("radius_ft") or 20))),
                    "width_ft": max(5.0, min(60.0, float(payload.get("width_ft") or 5))),
                    "color": color,
                    "label": str(payload.get("label") or "")[:40],
                    "created_by_role": role,
                    "created_by_player_id": player_id,
                }
                templates.append(aoe)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "template": aoe}

            if action == "delete_aoe_template":
                tid = str(payload.get("template_id") or "")
                templates = self.state.get("aoe_templates", [])
                target = next((a for a in templates if a["id"] == tid), None)
                if not target:
                    return {"ok": False, "error": "AoE template not found."}
                if not (is_dm or self.is_encounter_builder(player_id) or target.get("created_by_player_id") == player_id):
                    return {"ok": False, "error": "Only the DM, Encounter Builder, or creator can remove this template."}
                if is_dm:
                    self._push_undo("Delete AoE template")
                self.state["aoe_templates"] = [a for a in templates if a["id"] != tid]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "clear_aoe_templates":
                if not (is_dm or self.is_encounter_builder(player_id)):
                    return {"ok": False, "error": "Only the DM or Encounter Builder can remove all AoE templates."}
                if is_dm:
                    self._push_undo("Clear AoE templates")
                mid = payload.get("map_id")
                if mid:
                    self.state["aoe_templates"] = [a for a in self.state.get("aoe_templates", []) if a.get("map_id") != mid]
                else:
                    self.state["aoe_templates"] = []
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "add_camera_bookmark":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can save camera bookmarks."}
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                bms = m.setdefault("camera_bookmarks", [])
                if len(bms) >= 12:
                    return {"ok": False, "error": "Maximum of 12 camera bookmarks per map."}
                bm = {
                    "id": new_id("cbm"),
                    "name": str(payload.get("name") or f"View {len(bms) + 1}").strip()[:40] or f"View {len(bms) + 1}",
                    "x": round(float(payload.get("x", 0)), 1),
                    "y": round(float(payload.get("y", 0)), 1),
                    "zoom": max(0.15, min(3.5, round(float(payload.get("zoom", 1.0)), 3))),
                }
                bms.append(bm)
                self.save()
                await self.broadcast_state()
                return {"ok": True, "bookmark": bm}

            if action == "delete_camera_bookmark":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can delete camera bookmarks."}
                m = self.find_map(payload.get("map_id") or self.state["active_map_id"])
                if not m:
                    return {"ok": False, "error": "Map not found."}
                bid = str(payload.get("bookmark_id") or "")
                m["camera_bookmarks"] = [b for b in (m.get("camera_bookmarks") or []) if b.get("id") != bid]
                self.save()
                await self.broadcast_state()
                return {"ok": True}

            if action == "update_dm_scratchpad":
                if not is_dm:
                    return {"ok": False, "error": "Only the DM can access the private DM scratchpad."}
                content = str(payload.get("content") or "")[:50000]
                self.state["dm_scratchpad"] = {"content": content, "updated_at": now_ts()}
                self.save()
                await self.broadcast_state()
                return {"ok": True, "dm_scratchpad": self.state["dm_scratchpad"]}

            if action == "update_party_notepad":
                if not is_dm and self.state["settings"].get("pointer_mode_active", False):
                    return {"ok": False, "error": "Pointer Mode is active."}
                content = str(payload.get("content") or "")[:50000]
                if is_dm:
                    editor = "DM"
                else:
                    p = self.find_player(player_id)
                    editor = ((p.get("sheet") or {}).get("character_name") or p["name"]) if p else "Player"
                self.state["party_notepad"] = {
                    "content": content,
                    "updated_at": now_ts(),
                    "updated_by": str(editor)[:48],
                }
                self.save()
                await self.broadcast_state()
                return {"ok": True, "party_notepad": self.state["party_notepad"]}

            return {"ok": False, "error": f"Unknown action: {action}"}

    async def dispatch(
        self,
        conn: ClientConnection,
        action: str,
        payload: dict[str, Any],
    ) -> dict[str, Any]:
        """Top-level entry point for client actions."""
        if action == "resolve_approval":
            return await self.resolve_approval_and_execute(
                conn=conn,
                request_id=str(payload.get("request_id") or ""),
                approved=bool(payload.get("approved", False)),
            )
        return await self.handle_action(conn=conn, action=action, payload=payload)

    async def resolve_approval_and_execute(
        self, conn: ClientConnection, request_id: str, approved: bool
    ) -> dict[str, Any]:
        """Resolve a DM approval request and immediately execute the approved action if applicable."""
        if conn.role != "dm":
            return {"ok": False, "error": "Only the DM can approve or deny requests."}

        async with self._lock:
            req = next((a for a in self.state["approvals"] if a["id"] == request_id), None)
            if not req:
                return {"ok": False, "error": "Request not found."}
            self.state["approvals"] = [a for a in self.state["approvals"] if a["id"] != request_id]
            self.save()

        if approved and req["action_type"] != "custom":
            res = await self.handle_action(
                conn=conn,
                action=req["action_type"],
                payload=req.get("payload") or {},
                bypass_permissions=True,
                override_role="dm",
                override_player_id=req["player_id"],
            )
            await self.send_toast(
                f"DM approved: {req['summary']}",
                level="success",
                target_player_id=req["player_id"],
            )
            return res

        await self.broadcast_state()
        await self.send_toast(
            f"DM {'approved' if approved else 'denied'}: {req['summary']}",
            level="success" if approved else "error",
            target_player_id=req["player_id"],
        )
        return {"ok": True}

    def _resolve_item_list(self, target_type: str | None, target_id: str | None) -> list[dict[str, Any]] | None:
        if target_type == "shared":
            inv = self.find_shared_inv(target_id)
            return inv["items"] if inv else None
        if target_type == "player":
            p = self.find_player(target_id)
            if not p:
                return None
            return p["sheet"].setdefault("inventory", [])
        return None

    def _append_roll(
        self,
        actor_name: str,
        actor_role: str,
        label: str,
        expression: str,
        result: int,
        details: str,
        source: str,
        secret_dm: bool = False,
    ) -> dict[str, Any]:
        roll = {
            "id": new_id("rol"),
            "actor_name": actor_name,
            "actor_role": actor_role,
            "label": label,
            "expression": expression,
            "result": result,
            "details": details,
            "source": source,
            "secret_dm": secret_dm,
            "timestamp": now_ts(),
        }
        self.state["rolls"].append(roll)
        if len(self.state["rolls"]) > 80:
            self.state["rolls"] = self.state["rolls"][-80:]
        return roll
