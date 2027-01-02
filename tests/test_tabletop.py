"""End-to-end integration tests for the Local LAN D&D Tabletop server."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

import websocket

PROJECT_DIR = Path(__file__).resolve().parent.parent
TEST_PORT = 8765
BASE_URL = f"http://127.0.0.1:{TEST_PORT}"
WS_URL = f"ws://127.0.0.1:{TEST_PORT}/ws"


def http_json(method: str, path: str, body: dict | None = None, headers: dict | None = None) -> tuple[int, dict]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(BASE_URL + path, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8")
        try:
            return err.code, json.loads(raw)
        except Exception:
            return err.code, {"detail": raw}


def ws_recv_until(ws: websocket.WebSocket, msg_type: str, msg_id: str | None = None) -> dict:
    for _ in range(30):
        raw = ws.recv()
        msg = json.loads(raw)
        if msg.get("type") == msg_type:
            if msg_id is None or msg.get("id") == msg_id:
                return msg
    raise AssertionError(f"Did not receive message type={msg_type} id={msg_id}")


def ws_call(ws: websocket.WebSocket, msg_id: str, action: str, payload: dict) -> tuple[dict, dict | None]:
    ws.send(json.dumps({"id": msg_id, "action": action, "payload": payload}))
    latest_state = None
    for _ in range(40):
        msg = json.loads(ws.recv())
        if msg.get("type") == "state":
            latest_state = msg["data"]
        elif msg.get("type") == "ack" and msg.get("id") == msg_id:
            return msg, latest_state
    raise AssertionError(f"Did not receive ack for {msg_id}")


def _build_sample_character_pdf() -> bytes:
    """Build a minimal valid AcroForm PDF fixture in memory (zero external files or PII)."""
    fields = [
        ("CharacterName", "Valen"),
        ("CLASS  LEVEL", "Paladin 4"),
        ("MaxHP", "36"),
        ("CurrentHP", "36"),
        ("AC", "21"),
        ("STR", "18"),
        ("CHA", "19"),
        ("spellHeader0", "=== 1st LEVEL ==="),
        ("spellSlotHeader0", "3 Slots OOO"),
        ("Eq Name0", "Longsword"),
        ("Eq Qty0", "1"),
        ("Eq Name1", "Shield"),
        ("Eq Qty1", "1"),
        ("Eq Name2", "Chain Mail"),
        ("Eq Qty2", "1"),
        ("Eq Name3", "Explorer's Pack"),
        ("Eq Qty3", "1"),
        ("Eq Name4", "Healing Potion"),
        ("Eq Qty4", "2"),
        ("Eq Name5", "Javelin"),
        ("Eq Qty5", "5"),
    ]
    def _pdf_esc(s: str) -> str:
        return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

    parts = [b"%PDF-1.4\n"]
    obj_num = 1
    parts.append(f"{obj_num} 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n".encode("latin1"))
    obj_num = 2
    parts.append(f"{obj_num} 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n".encode("latin1"))
    for k, v in fields:
        obj_num += 1
        entry = f"{obj_num} 0 obj\n<< /FT /Tx /T ({_pdf_esc(k)}) /V ({_pdf_esc(v)}) >>\nendobj\n"
        parts.append(entry.encode("latin1"))
    parts.append(b"%%EOF\n")
    return b"".join(parts)


class TabletopEndToEndTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._tmpdir = tempfile.TemporaryDirectory()
        wrapper = (
            "import os, pathlib; "
            "import server.main as sm; "
            f"sm.manager = sm.CampaignManager(pathlib.Path({cls._tmpdir.name!r}) / 'test.db', dm_pin='4242'); "
            "sm.player_auth_limiter.max_hits = 200; "
            "import uvicorn; "
            f"uvicorn.run(sm.app, host='127.0.0.1', port={TEST_PORT}, ws='wsproto', log_level='error')"
        )
        cls.proc = subprocess.Popen(
            [sys.executable, "-c", wrapper],
            cwd=str(PROJECT_DIR),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        for _ in range(40):
            try:
                status, _ = http_json("GET", "/api/lobby")
                if status == 200:
                    return
            except Exception:
                time.sleep(0.15)
        raise RuntimeError("Test server failed to start")

    @classmethod
    def tearDownClass(cls) -> None:
        cls.proc.terminate()
        try:
            cls.proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            cls.proc.kill()
        cls._tmpdir.cleanup()

    def test_full_campaign_workflow(self) -> None:
        # 1. DM Auth
        status, _ = http_json("POST", "/api/auth/dm", {"pin": "0000"})
        self.assertEqual(status, 401)

        status, dm_auth = http_json("POST", "/api/auth/dm", {"pin": "4242"})
        self.assertEqual(status, 200)
        dm_tok = dm_auth["token"]

        # 2. Join 2 players
        status, p1 = http_json("POST", "/api/auth/player", {"name": "Alice", "character_name": "Lyra"})
        self.assertEqual(status, 200)
        status, p2 = http_json("POST", "/api/auth/player", {"name": "Bob", "character_name": "Bram"})
        self.assertEqual(status, 200)

        # 3. Connect WebSockets for DM and Player 1
        ws_dm = websocket.create_connection(f"{WS_URL}?role=dm&token={dm_tok}", timeout=5)
        ws_p1 = websocket.create_connection(
            f"{WS_URL}?role=player&player_id={p1['player_id']}&token={p1['token']}", timeout=5
        )

        try:
            dm_state = ws_recv_until(ws_dm, "state")["data"]
            p1_state = ws_recv_until(ws_p1, "state")["data"]

            # Server-side visibility filtering: hidden enemy (tok_ogre_1) visible to DM, stripped for Player 1
            dm_tok_ids = {t["id"] for t in dm_state["tokens"]}
            p1_tok_ids = {t["id"] for t in p1_state["tokens"]}
            self.assertIn("tok_ogre_1", dm_tok_ids)
            self.assertNotIn("tok_ogre_1", p1_tok_ids)
            self.assertNotIn("dm_pin", p1_state["settings"])

            # 4. Token movement permissions & DM Approval flow
            p1_tok = next(t for t in p1_state["tokens"] if t.get("owner_player_id") == p1["player_id"])
            p2_tok = next(t for t in p1_state["tokens"] if t.get("owner_player_id") == p2["player_id"])

            # Player 1 CAN move own token
            ack, _ = ws_call(ws_p1, "m1", "move_token", {"token_id": p1_tok["id"], "x": 360, "y": 440})
            self.assertTrue(ack["ok"])

            # Player 1 CANNOT move Player 2's token — returns can_request_approval
            ack, _ = ws_call(ws_p1, "m2", "move_token", {"token_id": p2_tok["id"], "x": 600, "y": 600})
            self.assertFalse(ack["ok"])
            self.assertTrue(ack.get("can_request_approval"))

            # Player 1 submits DM approval request
            ack_req, _ = ws_call(ws_p1, "m3", "request_approval", ack["approval_hint"])
            self.assertTrue(ack_req["ok"])
            req_id = ack_req["request"]["id"]

            # DM approves the request -> Player 2's token moves to (600, 600)!
            ack_apr, st_after = ws_call(ws_dm, "d1", "resolve_approval", {"request_id": req_id, "approved": True})
            self.assertTrue(ack_apr["ok"])
            moved_p2 = next(t for t in st_after["tokens"] if t["id"] == p2_tok["id"])
            self.assertEqual(moved_p2["x"], 600.0)

            # 5. DM resizes enemy token & toggles Fog of War
            ack, _ = ws_call(ws_dm, "d2", "update_token", {"token_id": "tok_goblin_1", "size": "huge"})
            self.assertTrue(ack["ok"])
            ack, st_fog = ws_call(ws_dm, "d3", "update_map", {"map_id": "map_starter", "fog_enabled": True})
            self.assertTrue(ack["ok"])
            self.assertTrue(st_fog["maps"][0]["fog_enabled"])

            # 6. Character Sheet: HP >= 0 clamp, Bonus/Temp HP absorbs damage first, HP > Max asks DM approval
            ack, _ = ws_call(ws_p1, "m4", "quick_hp", {"mode": "temp", "amount": 5})
            self.assertTrue(ack["ok"])
            ack, st_hp = ws_call(ws_p1, "m5", "quick_hp", {"mode": "damage", "amount": 8})
            self.assertTrue(ack["ok"])
            me_p1 = next(p for p in st_hp["players"] if p["id"] == p1["player_id"])
            self.assertEqual(me_p1["sheet"]["temp_hp"], 0)
            self.assertEqual(me_p1["sheet"]["hp"], 17)  # 20 + 5 temp - 8 dmg = 17

            # Massive damage clamps at 0
            ack, st_zero = ws_call(ws_p1, "m6", "quick_hp", {"mode": "damage", "amount": 999})
            self.assertTrue(ack["ok"])
            me_p1 = next(p for p in st_zero["players"] if p["id"] == p1["player_id"])
            self.assertEqual(me_p1["sheet"]["hp"], 0)

            # Setting HP above Max HP prompts DM approval for players
            bad_sheet = dict(me_p1["sheet"])
            bad_sheet["hp"] = 50
            ack_over, _ = ws_call(ws_p1, "m7", "update_sheet", {"player_id": p1["player_id"], "sheet": bad_sheet})
            self.assertFalse(ack_over["ok"])
            self.assertTrue(ack_over.get("can_request_approval"))

            # 7. Saved Characters Library
            ack_save, _ = ws_call(ws_p1, "m8", "save_character", {"player_id": p1["player_id"]})
            self.assertTrue(ack_save["ok"])
            saved_id = ack_save["saved"]["id"]
            status, exported = http_json("GET", f"/api/characters/{saved_id}/export")
            self.assertEqual(status, 200)
            self.assertEqual(exported["character"]["character_name"], "Lyra")

            # 8. Bag of Holding: DM adds item -> gives to Player 1 -> Player 1 puts it back in Bag of Holding
            ack_item, _ = ws_call(
                ws_dm,
                "d4",
                "add_item",
                {"target_type": "shared", "target_id": "bag_of_holding", "item": {"name": "Sunblade", "qty": 1, "weight": 3}},
            )
            self.assertTrue(ack_item["ok"])
            sword_id = ack_item["item"]["id"]

            ack, _ = ws_call(
                ws_dm,
                "d5",
                "transfer_item",
                {"from_type": "shared", "from_id": "bag_of_holding", "to_type": "player", "to_id": p1["player_id"], "item_id": sword_id},
            )
            self.assertTrue(ack["ok"])

            # Player 1 puts Sunblade back into Bag of Holding
            ack, st_bag = ws_call(
                ws_p1,
                "m9",
                "transfer_item",
                {"from_type": "player", "from_id": p1["player_id"], "to_type": "shared", "to_id": "bag_of_holding", "item_id": sword_id},
            )
            self.assertTrue(ack["ok"])
            bag_items = st_bag["shared_inventories"][0]["items"]
            self.assertTrue(any(i["name"] == "Sunblade" for i in bag_items))

            # 9. Toggleable Initiative Tracker (Digital + Physical Roll + Next Turn)
            ack, _ = ws_call(ws_dm, "d6", "initiative_toggle", {"enabled": True})
            self.assertTrue(ack["ok"])
            ack, _ = ws_call(ws_p1, "m10", "initiative_submit", {"source": "physical", "value": 19})
            self.assertTrue(ack["ok"])
            ack, _ = ws_call(ws_dm, "d7", "initiative_submit", {"token_id": "tok_goblin_1", "source": "physical", "value": 12})
            self.assertTrue(ack["ok"])
            ack, st_init = ws_call(ws_dm, "d8", "initiative_next", {})
            self.assertTrue(ack["ok"])
            self.assertEqual(st_init["initiative"]["active_index"], 1)

            # 10. Capacity limit (10 players max)
            for i in range(3, 11):
                st_code, _ = http_json("POST", "/api/auth/player", {"name": f"Player {i}"})
                self.assertEqual(st_code, 200)
            st_code, err = http_json("POST", "/api/auth/player", {"name": "Player 11"})
            self.assertEqual(st_code, 400)
            self.assertIn("full", err["detail"].lower())

        finally:
            ws_dm.close()
            ws_p1.close()

    def test_pdf_import_rooms_zones_chests_and_libraries(self) -> None:
        # 1. Test PDF character sheet import using synthetic in-memory AcroForm PDF fixture
        boundary = "----TabletopTestBoundary"
        pdf_bytes = _build_sample_character_pdf()
        body = (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="Valen_Lvl4.pdf"\r\n'
            f"Content-Type: application/pdf\r\n\r\n"
        ).encode("utf-8") + pdf_bytes + f"\r\n--{boundary}--\r\n".encode("utf-8")
        req = urllib.request.Request(BASE_URL + "/api/characters/import-pdf", data=body, method="POST")
        req.add_header("Content-Type", f"multipart/form-data; boundary={boundary}")
        with urllib.request.urlopen(req, timeout=8) as resp:
            self.assertEqual(resp.status, 200)
            parsed = json.loads(resp.read().decode("utf-8"))
            sheet = parsed["saved"]["sheet"]
            self.assertEqual(sheet["character_name"], "Valen")
            self.assertEqual(sheet["level"], 4)
            self.assertEqual(sheet["max_hp"], 36)
            self.assertEqual(sheet["ac"], 21)
            self.assertEqual(sheet["abilities"]["str"]["score"], 18)
            self.assertEqual(sheet["abilities"]["cha"]["score"], 19)
            self.assertEqual(sheet["spellcasting"]["slots"]["1"]["max"], 3)
            self.assertEqual(len(sheet["inventory"]), 6)

        # 2. Authenticate DM and test Room Exploration Zones, Room Builder, Chests, Enemies & Items
        status, dm_auth = http_json("POST", "/api/auth/dm", {"pin": "4242"})
        self.assertEqual(status, 200)
        ws_dm = websocket.create_connection(f"{WS_URL}?role=dm&token={dm_auth['token']}", timeout=5)
        try:
            ws_recv_until(ws_dm, "state")

            # Reset to clean state and populate demo data
            ack, st_demo = ws_call(ws_dm, "t1", "populate_test_data", {})
            self.assertTrue(ack["ok"])
            self.assertEqual(len(st_demo["players"]), 4)

            # Switch to Dungeon map (which has exploration_mode=True & 3 pre-assigned zones)
            ack, st_dung = ws_call(ws_dm, "t2", "select_map", {"map_id": "map_dungeon"})
            self.assertTrue(ack["ok"])

            # Connect as Player Lyra and verify chest in unrevealed North Sanctum is hidden!
            lyra_id = "plr_demo_lyra"
            status, p_auth = http_json("POST", "/api/auth/player", {"player_id": lyra_id})
            self.assertEqual(status, 200)
            ws_p = websocket.create_connection(
                f"{WS_URL}?role=player&player_id={lyra_id}&token={p_auth['token']}", timeout=5
            )
            try:
                p_st = ws_recv_until(ws_p, "state")["data"]
                self.assertEqual(len(p_st["chests"]), 0)  # North Sanctum chest is hidden!

                # DM opens North Sanctum room in 1 click -> chest becomes visible to player!
                ack, _ = ws_call(ws_dm, "t3", "update_map_zone", {"map_id": "map_dungeon", "zone_id": "zn_north", "revealed": True})
                self.assertTrue(ack["ok"])
                p_st2 = ws_recv_until(ws_p, "state")["data"]
                self.assertEqual(len(p_st2["chests"]), 1)

                # DM creates custom enemy & spawns it
                ack_e, _ = ws_call(ws_dm, "t4", "save_enemy_template", {"name": "Shadow Drake", "size": "large", "hp": 95, "ac": 16})
                self.assertTrue(ack_e["ok"])
                ack_sp, _ = ws_call(ws_dm, "t5", "spawn_enemy_template", {"template_id": ack_e["template"]["id"], "x": 400, "y": 400})
                self.assertTrue(ack_sp["ok"])

                # DM creates custom item & sends to Bag of Holding
                ack_i, _ = ws_call(ws_dm, "t6", "save_item_template", {"name": "Frostbrand", "weight": 4.0, "category": "Weapon", "rarity": "Very Rare"})
                self.assertTrue(ack_i["ok"])
                ack_si, _ = ws_call(ws_dm, "t7", "spawn_item_template", {"template_id": ack_i["template"]["id"], "target_type": "shared", "target_id": "bag_of_holding"})
                self.assertTrue(ack_si["ok"])

                # DM loads a Saved Room preset -> pre-placed enemies & chests load immediately!
                ack_lr, st_room = ws_call(ws_dm, "t8", "load_room", {"room_id": "room_bridge_ambush"})
                self.assertTrue(ack_lr["ok"])
                loaded_mid = ack_lr["map_id"]
                room_chests = [c for c in st_room["chests"] if c["map_id"] == loaded_mid]
                self.assertEqual(len(room_chests), 2)

                # Loot unlocked chest -> Bag of Holding
                unlocked = next(c for c in room_chests if not c["locked"])
                ack_lt, _ = ws_call(ws_dm, "t9", "loot_chest", {"chest_id": unlocked["id"], "to_type": "shared", "to_id": "bag_of_holding"})
                self.assertTrue(ack_lt["ok"])
            finally:
                ws_p.close()
        finally:
            ws_dm.close()

    def test_presaved_upgrades_and_dm_secret_messages(self):
        """Test DM presaved player upgrades (non-destructive inventory add + stat overwrite) and DM-initiated secret messaging/groups."""
        http_json("POST", "/api/demo/populate", {})
        _, dm_auth = http_json("POST", "/api/auth/dm", {"pin": "4242"})
        _, lobby = http_json("GET", "/api/lobby")
        p1_id = lobby["players"][0]["id"]  # Lyra
        p2_id = lobby["players"][1]["id"]  # Bram
        _, p1_auth = http_json("POST", "/api/auth/player", {"player_id": p1_id})
        _, p2_auth = http_json("POST", "/api/auth/player", {"player_id": p2_id})

        ws_dm = websocket.create_connection(f"{WS_URL}?role=dm&token={dm_auth['token']}", timeout=5)
        ws_p1 = websocket.create_connection(
            f"{WS_URL}?role=player&player_id={p1_id}&token={p1_auth['token']}", timeout=5
        )
        ws_p2 = websocket.create_connection(
            f"{WS_URL}?role=player&player_id={p2_id}&token={p2_auth['token']}", timeout=5
        )
        try:
            dm_st = ws_recv_until(ws_dm, "state")["data"]
            ws_recv_until(ws_p1, "state")
            ws_recv_until(ws_p2, "state")

            p1_before = next(p for p in dm_st["players"] if p["id"] == p1_id)
            orig_inv_names = [it["name"] for it in p1_before["sheet"]["inventory"]]
            orig_gp = p1_before["sheet"]["currency"]["gp"]

            # 1. Player cannot create or push presaved upgrades
            ack_forb, _ = ws_call(ws_p1, "u0", "save_presaved_update", {"title": "Cheat Buff", "stat_overrides": {"ac": 30}})
            self.assertFalse(ack_forb["ok"])

            # 2. DM creates a presaved upgrade that overwrites Level, Max HP, AC, Temp HP, INT & adds items/gold/spell
            ack_save, _ = ws_call(
                ws_dm,
                "u1",
                "save_presaved_update",
                {
                    "title": "Archmage Boon",
                    "description": "Overwrites key stats and adds rare loot safely.",
                    "stat_overrides": {
                        "level": 7,
                        "max_hp": 58,
                        "temp_hp": 14,
                        "ac": 18,
                        "abilities": {"int": 20},
                    },
                    "heal_to_max": True,
                    "xp_add": 500,
                    "add_items": [
                        {"name": "Ring of Spell Storing", "qty": 1, "weight": 0.1, "category": "Wondrous", "rarity": "Rare"},
                        {"name": "Potion of Healing", "qty": 2, "weight": 0.5, "category": "Consumable", "rarity": "Common"},
                    ],
                    "add_currency": {"gp": 75},
                    "add_spells": [{"name": "Wall of Force", "level": 5, "prepared": True, "notes": "Invisible dome"}],
                    "append_notes": "Received Archmage Boon.",
                },
            )
            self.assertTrue(ack_save["ok"])
            upg_id = ack_save["presaved_update"]["id"]

            # 3. DM pushes upgrade to Player 1 -> verifies stats overwritten while existing inventory is PRESERVED & ADDED to!
            ack_push, st_after = ws_call(ws_dm, "u2", "push_presaved_update", {"update_id": upg_id, "player_ids": [p1_id]})
            self.assertTrue(ack_push["ok"])
            p1_after = next(p for p in st_after["players"] if p["id"] == p1_id)
            sh = p1_after["sheet"]
            self.assertEqual(sh["level"], 7)
            self.assertEqual(sh["max_hp"], 58)
            self.assertEqual(sh["hp"], 58)
            self.assertEqual(sh["temp_hp"], 14)
            self.assertEqual(sh["ac"], 18)
            self.assertEqual(sh["abilities"]["int"]["score"], 20)
            self.assertEqual(sh["currency"]["gp"], orig_gp + 75)

            after_inv_names = [it["name"] for it in sh["inventory"]]
            for existing_name in orig_inv_names:
                self.assertIn(existing_name, after_inv_names)  # Existing gear was NOT overwritten!
            self.assertIn("Ring of Spell Storing", after_inv_names)
            self.assertIn("Potion of Healing", after_inv_names)
            spell_names = [s["name"] for s in sh["spellcasting"]["spells"]]
            self.assertIn("Wall of Force", spell_names)
            self.assertIn("Received Archmage Boon.", sh["notes"])

            # 4. DM-initiated Direct Messages & Secret Groups
            # Player CANNOT initiate a thread
            ack_p_init, _ = ws_call(ws_p1, "m0", "create_dm_thread", {"kind": "dm", "member_player_ids": [p2_id]})
            self.assertFalse(ack_p_init["ok"])

            # DM creates a one-way 1-on-1 whisper to Player 1 (dm_only)
            ack_w, _ = ws_call(
                ws_dm,
                "m1",
                "create_dm_thread",
                {
                    "kind": "dm",
                    "title": "Secret Clue for Lyra",
                    "member_player_ids": [p1_id],
                    "reply_mode": "dm_only",
                    "initial_message": "You notice a hidden keyhole in the pillar.",
                },
            )
            self.assertTrue(ack_w["ok"])
            whisper_id = ack_w["thread"]["id"]

            # Player 1 cannot reply in dm_only whisper
            ack_no_rep, _ = ws_call(ws_p1, "m2", "send_dm_message", {"thread_id": whisper_id, "text": "Trying to reply"})
            self.assertFalse(ack_no_rep["ok"])

            # DM creates a secret group with Player 1 & Player 2 where ONLY Player 1 can reply!
            ack_g, _ = ws_call(
                ws_dm,
                "m3",
                "create_dm_thread",
                {
                    "kind": "group",
                    "title": "Vanguard Scouts",
                    "member_player_ids": [p1_id, p2_id],
                    "reply_mode": "selected",
                    "reply_allowed_player_ids": [p1_id],
                    "initial_message": "Only Lyra can report back.",
                },
            )
            self.assertTrue(ack_g["ok"])
            grp_id = ack_g["thread"]["id"]

            # Player 2 sees the secret group (with can_reply=False) and does NOT see Player 1's private whisper!
            # Drain to latest state on ws_p2
            p2_st = None
            for _ in range(8):
                ws_p2.settimeout(0.4)
                try:
                    frame = json.loads(ws_p2.recv())
                    if frame.get("type") == "state":
                        p2_st = frame["data"]
                except Exception:
                    break
            ws_p2.settimeout(5)
            self.assertIsNotNone(p2_st)
            p2_thr_ids = [t["id"] for t in p2_st["dm_threads"]]
            self.assertNotIn(whisper_id, p2_thr_ids)
            self.assertIn(grp_id, p2_thr_ids)
            p2_grp = next(t for t in p2_st["dm_threads"] if t["id"] == grp_id)
            self.assertFalse(p2_grp["can_reply"])

            # Player 2 blocked from replying, Player 1 allowed!
            ack_p2_rep, _ = ws_call(ws_p2, "m4", "send_dm_message", {"thread_id": grp_id, "text": "I want to talk"})
            self.assertFalse(ack_p2_rep["ok"])
            ack_p1_rep, _ = ws_call(ws_p1, "m5", "send_dm_message", {"thread_id": grp_id, "text": "Path is clear!"})
            self.assertTrue(ack_p1_rep["ok"])

            # DM removes Player 2 and closes the thread -> Player 1 can no longer reply
            ack_rm, _ = ws_call(ws_dm, "m6", "remove_thread_member", {"thread_id": grp_id, "player_id": p2_id})
            self.assertTrue(ack_rm["ok"])
            self.assertNotIn(p2_id, ack_rm["thread"]["member_player_ids"])

            ack_cls, _ = ws_call(ws_dm, "m7", "update_dm_thread", {"thread_id": grp_id, "closed": True})
            self.assertTrue(ack_cls["ok"])
            ack_closed_rep, _ = ws_call(ws_p1, "m8", "send_dm_message", {"thread_id": grp_id, "text": "Still here?"})
            self.assertFalse(ack_closed_rep["ok"])
        finally:
            ws_p1.close()
            ws_p2.close()
            ws_dm.close()

    def test_rn_v222_overlay_banners_truncation_popout_awake_privacy(self) -> None:
        # 1. HTML structure: overlay banners inside <main class="workspace-stage">, hover bubble, and pop-out keep-awake video/badge
        html = (PROJECT_DIR / "static" / "index.html").read_text(encoding="utf-8")
        stage_idx = html.index('<main class="workspace-stage">')
        overlay_idx = html.index('id="stage-banners-overlay"')
        stage_close_idx = html.index("</main>", stage_idx)
        self.assertLess(stage_idx, overlay_idx)
        self.assertLess(overlay_idx, stage_close_idx)
        overlay_section = html[overlay_idx:html.index("</div>", html.index('id="dm-approval-bar"'))]
        for bid in ("master-control-banner", "pointer-mode-banner", "preview-banner", "dm-approval-bar"):
            self.assertIn(f'id="{bid}"', overlay_section)
        self.assertIn('id="name-hover-bubble"', html)
        self.assertIn('id="popout-keepawake-video"', html)
        self.assertIn('id="popout-awake-badge"', html)

        # 2. JS helpers & wiring: shortName/renderShortName (10-char), decorations truncation, pop-out captureStream + wakeLock
        utils_js = (PROJECT_DIR / "static" / "js" / "utils.js").read_text(encoding="utf-8")
        self.assertIn("export function shortName(name, maxLen = 10)", utils_js)
        self.assertIn("export function renderShortName(name, maxLen = 10", utils_js)
        dec_js = (PROJECT_DIR / "static" / "js" / "decorations.js").read_text(encoding="utf-8")
        self.assertIn("shortName(tok.name, 10)", dec_js)
        app_js = (PROJECT_DIR / "static" / "js" / "app.js").read_text(encoding="utf-8")
        self.assertIn("_startPopoutKeepAwake()", app_js)
        self.assertIn("captureStream", app_js)
        self.assertIn("wakeLock", app_js)

        # 3. CSP media-src header permits MediaStream/blob playback for keep-awake video
        with urllib.request.urlopen(BASE_URL + "/", timeout=5) as resp:
            csp = resp.headers.get("Content-Security-Policy", "")
            self.assertIn("media-src 'self' blob: data:", csp)

        # 4. Public-repo hygiene: zero tracked .db/.pdf/.env files and zero hardcoded sandbox paths in tracked files
        forbidden_prefix = "/home/" + "antigravity"
        tracked = subprocess.check_output(["git", "ls-files"], cwd=str(PROJECT_DIR), text=True).splitlines()
        bad_exts = (".db", ".sqlite", ".sqlite3", ".pdf", ".env", ".pem", ".key")
        for rel in tracked:
            self.assertFalse(rel.lower().endswith(bad_exts), f"Unexpected tracked file: {rel}")
            p = PROJECT_DIR / rel
            if p.suffix.lower() in (".py", ".js", ".html", ".css", ".md", ".sh", ".ps1", ".bat", ".command", ".txt"):
                txt = p.read_text(encoding="utf-8", errors="ignore")
                self.assertNotIn(forbidden_prefix, txt, f"Hardcoded sandbox path in {rel}")

    def test_ro_v222_sync_resilience_rev_heartbeat_and_dead_socket(self) -> None:
        """Verify state_rev monotonicity, pong rev, request_state, pop-out dedup, dead-socket active closure, and frontend sync contract."""
        import asyncio
        from server.state import CampaignManager, ClientConnection

        # 1. Live WebSocket state_rev, ping/pong rev, request_state, and pop-out dedup
        _, dm_auth = http_json("POST", "/api/auth/dm", {"pin": "4242"})
        dm_tok = dm_auth["token"]
        http_json("POST", "/api/demo/populate", {}, headers={"X-DM-Token": dm_tok})
        _, lobby = http_json("GET", "/api/lobby")
        p1_id = lobby["players"][0]["id"]
        _, p1_auth = http_json("POST", "/api/auth/player", {"player_id": p1_id})

        ws_dm = websocket.create_connection(f"{WS_URL}?role=dm&token={dm_tok}", timeout=5)
        ws_p1 = websocket.create_connection(
            f"{WS_URL}?role=player&player_id={p1_id}&token={p1_auth['token']}", timeout=5
        )
        ws_pop = websocket.create_connection(
            f"{WS_URL}?role=dm&token={dm_tok}&popout=1&view=player", timeout=5
        )
        try:
            dm_st = ws_recv_until(ws_dm, "state")["data"]
            p1_st = ws_recv_until(ws_p1, "state")["data"]
            pop_st = ws_recv_until(ws_pop, "state")["data"]
            self.assertIsInstance(dm_st.get("state_rev"), int)
            self.assertIsInstance(p1_st.get("state_rev"), int)
            self.assertIsInstance(pop_st.get("state_rev"), int)
            rev0 = p1_st["state_rev"]

            # Drain any pending initial connection broadcast triggered when ws_pop joined
            ws_p1.settimeout(0.25)
            while True:
                try:
                    fr = json.loads(ws_p1.recv())
                    if fr.get("type") == "state":
                        rev0 = fr["data"]["state_rev"]
                except Exception:
                    break
            ws_p1.settimeout(5)

            # Trigger mutation via DM -> player receives strictly higher state_rev
            ack_m, _ = ws_call(ws_dm, "sr1", "update_settings", {"campaign_name": "Sync Test Table"})
            self.assertTrue(ack_m["ok"])
            p1_frame = ws_recv_until(ws_p1, "state")["data"]
            self.assertGreater(p1_frame["state_rev"], rev0)
            self.assertEqual(p1_frame["settings"]["campaign_name"], "Sync Test Table")

            # Non-map change (DM scratchpad) must NOT spam unchanged popout window even though state_rev bumped
            ws_pop.settimeout(0.35)
            while True:
                try:
                    ws_pop.recv()
                except Exception:
                    break
            ack_sp, _ = ws_call(ws_dm, "sr2", "update_dm_scratchpad", {"content": "Secret note only"})
            self.assertTrue(ack_sp["ok"])
            pop_spammed = False
            try:
                fr = json.loads(ws_pop.recv())
                if fr.get("type") == "state":
                    pop_spammed = True
            except Exception:
                pass
            self.assertFalse(pop_spammed, "Pop-out received redundant state frame on DM scratchpad edit")
            ws_pop.settimeout(5)

            # Ping returns pong carrying latest state_rev >= player's last rev
            ws_p1.send(json.dumps({"id": "hb_1", "action": "ping", "payload": {}}))
            pong = ws_recv_until(ws_p1, "pong", "hb_1")
            self.assertGreaterEqual(pong["state_rev"], p1_frame["state_rev"])

            # request_state forces a fresh state frame + ack
            ws_pop.send(json.dumps({"id": "rs_1", "action": "request_state", "payload": {}}))
            forced_pop = ws_recv_until(ws_pop, "state")["data"]
            self.assertEqual(forced_pop["state_rev"], pong["state_rev"])
            rs_ack = ws_recv_until(ws_pop, "ack", "rs_1")
            self.assertTrue(rs_ack["ok"])

            # Unknown/bad action keeps WebSocket alive and responds with ok=False
            bad_ack, _ = ws_call(ws_p1, "bad_1", "nonexistent_action_xyz", {"x": 1})
            self.assertFalse(bad_ack["ok"])
            ws_p1.send(json.dumps({"id": "hb_2", "action": "ping", "payload": {}}))
            self.assertEqual(ws_recv_until(ws_p1, "pong", "hb_2")["type"], "pong")
        finally:
            ws_pop.close()
            ws_p1.close()
            ws_dm.close()

        # 2. Direct unit test: dead socket is actively closed & removed while healthy client still gets broadcast
        with tempfile.TemporaryDirectory() as tmpd:
            mgr = CampaignManager(Path(tmpd) / "dead.db", dm_pin="1234")

            class _FakeWS:
                def __init__(self, fail_send: bool = False) -> None:
                    self.fail_send = fail_send
                    self.sent: list[dict] = []
                    self.closed = False
                    self.close_code = None

                async def send_json(self, payload: dict) -> None:
                    if self.fail_send:
                        raise RuntimeError("Simulated Wi-Fi drop")
                    self.sent.append(payload)

                async def close(self, code: int = 1000, reason: str = "") -> None:
                    self.closed = True
                    self.close_code = code

            dead_ws = _FakeWS(fail_send=True)
            good_ws = _FakeWS(fail_send=False)
            c_dead = ClientConnection(ws=dead_ws, role="dm")  # type: ignore[arg-type]
            c_good = ClientConnection(ws=good_ws, role="dm")  # type: ignore[arg-type]
            mgr.connections = [c_dead, c_good]

            async def _run() -> None:
                await mgr.broadcast_state()

            asyncio.run(_run())
            self.assertTrue(dead_ws.closed, "Dead socket must be actively closed so client reconnects")
            self.assertEqual(dead_ws.close_code, 1011)
            self.assertTrue(c_dead._closed)
            self.assertNotIn(c_dead, mgr.connections)
            self.assertIn(c_good, mgr.connections)
            self.assertEqual(len(good_ws.sent), 1)
            self.assertEqual(good_ws.sent[0]["type"], "state")

        # 3. Frontend sync resilience contract checks
        app_js = (PROJECT_DIR / "static" / "js" / "app.js").read_text(encoding="utf-8")
        for needle in (
            "_startWsHeartbeat()",
            "requestStateSync(",
            "_lastStateRev",
            "_initRecoveryListeners()",
            "_isTextEntryEl(",
            "_pendingPanelRender",
            'window.addEventListener("online"',
            'window.addEventListener("pageshow"',
            'action: "request_state"',
        ):
            self.assertIn(needle, app_js, f"Missing sync resilience symbol in app.js: {needle}")
        map_js = (PROJECT_DIR / "static" / "js" / "map.js").read_text(encoding="utf-8")
        for needle in ("invalidateAllCaches()", "_hashStrokeList(", "img.onerror", 'window.addEventListener("blur"'):
            self.assertIn(needle, map_js, f"Missing map sync resilience symbol in map.js: {needle}")
        dm_js = (PROJECT_DIR / "static" / "js" / "dm.js").read_text(encoding="utf-8")
        self.assertIn('id="btn-sync-now"', dm_js)

    def test_rp_v23_encounter_owner_dm_perms_and_aoe_edge_removal(self):
        """Verify v2.3 active Encounter Builder owner gets DM-like perms (no Fog), non-owner isolation, player restore on close, and AoE edge/remove-all perms."""
        def _sync_state(ws, req_id):
            ack, latest_state = ws_call(ws, req_id, "request_state", {})
            self.assertTrue(ack["ok"])
            if latest_state is not None:
                return latest_state
            return ws_recv_until(ws, "state")["data"]

        _, dm_auth = http_json("POST", "/api/auth/dm", {"pin": "4242"})
        ws_dm = websocket.create_connection(f"{WS_URL}?role=dm&token={dm_auth['token']}", timeout=5)
        ws_alice = None
        ws_bob = None
        ws_carol = None
        try:
            ws_recv_until(ws_dm, "state")
            ws_call(ws_dm, "v23_reset", "reset_campaign", {})

            _, alice_auth = http_json("POST", "/api/auth/player", {"name": "Alice", "character_name": "Aria"})
            _, bob_auth = http_json("POST", "/api/auth/player", {"name": "Bob", "character_name": "Bram"})
            _, carol_auth = http_json("POST", "/api/auth/player", {"name": "Carol", "character_name": "Cora"})
            alice_id = alice_auth["player_id"]
            bob_id = bob_auth["player_id"]
            carol_id = carol_auth["player_id"]

            ws_alice = websocket.create_connection(f"{WS_URL}?role=player&player_id={alice_id}&token={alice_auth['token']}", timeout=5)
            ws_bob = websocket.create_connection(f"{WS_URL}?role=player&player_id={bob_id}&token={bob_auth['token']}", timeout=5)
            ws_carol = websocket.create_connection(f"{WS_URL}?role=player&player_id={carol_id}&token={carol_auth['token']}", timeout=5)
            ws_recv_until(ws_alice, "state")
            ws_recv_until(ws_bob, "state")
            ws_recv_until(ws_carol, "state")

            # Assign Alice and Carol as Encounter Builders; Bob stays normal player
            self.assertTrue(ws_call(ws_dm, "v23_eb_a", "update_player_permissions", {"player_id": alice_id, "permissions": {"is_encounter_builder": True}})[0]["ok"])
            self.assertTrue(ws_call(ws_dm, "v23_eb_c", "update_player_permissions", {"player_id": carol_id, "permissions": {"is_encounter_builder": True}})[0]["ok"])

            # Before any encounter is loaded: Alice is NOT active encounter owner
            st_a_before = _sync_state(ws_alice, "v23_sa_pre")
            self.assertFalse(st_a_before["viewer"].get("is_active_encounter_owner", False))
            starter_enemy = next(t for t in st_a_before["tokens"] if t["faction"] == "enemy")
            self.assertIsNone(starter_enemy.get("hp"))
            self.assertFalse(ws_call(ws_alice, "v23_pre_add", "add_token", {"name": "No", "faction": "enemy"})[0]["ok"])
            self.assertFalse(ws_call(ws_alice, "v23_pre_upd", "update_token", {"token_id": starter_enemy["id"], "hp_delta": -5})[0]["ok"])
            bob_sheet = next(p for p in _sync_state(ws_dm, "v23_sdm_pre")["players"] if p["id"] == bob_id)["sheet"]
            self.assertFalse(ws_call(ws_alice, "v23_pre_sh", "update_sheet", {"player_id": bob_id, "sheet": bob_sheet})[0]["ok"])

            # Alice creates an encounter and requests load; DM approves
            ack_cr, _ = ws_call(ws_alice, "v23_cr", "builder_create_encounter", {"name": "Bridge Brawl", "background_id": "bridge", "include_party": True})
            self.assertTrue(ack_cr["ok"])
            enc_id = ack_cr["encounter"]["id"]
            ack_req, _ = ws_call(ws_alice, "v23_req", "builder_request_load_encounter", {"encounter_id": enc_id})
            self.assertTrue(ack_req["ok"])
            st_dm_ap = _sync_state(ws_dm, "v23_sdm_ap")
            ap = next(a for a in st_dm_ap["approvals"] if a["action_type"] == "load_builder_encounter" and a["payload"].get("encounter_id") == enc_id)
            ack_res, _ = ws_call(ws_dm, "v23_ap", "resolve_approval", {"request_id": ap["id"], "approved": True})
            self.assertTrue(ack_res["ok"])

            # During Alice's active encounter: Alice gets DM-like permissions (NO Fog)
            st_a_live = _sync_state(ws_alice, "v23_sa_live")
            self.assertTrue(st_a_live["viewer"].get("is_active_encounter_owner", False))
            live_map_id = st_a_live["active_map_id"]

            # Add enemy (with hidden flag) + ally + chest + decoration to verify owner sees full stats & hidden items
            ack_add_e, _ = ws_call(ws_alice, "v23_add_e", "add_token", {"map_id": live_map_id, "name": "Hobgoblin", "faction": "enemy", "hp": 30, "max_hp": 30, "ac": 16, "hidden": True, "notes": "Secret flank"})
            self.assertTrue(ack_add_e["ok"])
            e_id = ack_add_e["token"]["id"]
            ack_add_ally, _ = ws_call(ws_alice, "v23_add_ally", "add_token", {"map_id": live_map_id, "name": "Scout", "faction": "ally", "hp": 18, "max_hp": 18})
            self.assertTrue(ack_add_ally["ok"])
            ally_id = ack_add_ally["token"]["id"]

            ack_ch, _ = ws_call(ws_alice, "v23_add_ch", "add_chest", {"map_id": live_map_id, "name": "Hidden Crate", "hidden": True, "notes": "Trap"})
            self.assertTrue(ack_ch["ok"])
            ch_id = ack_ch["chest"]["id"]
            ack_dec, _ = ws_call(ws_alice, "v23_add_dec", "add_map_decoration", {"map_id": live_map_id, "kind": "trap", "hidden": True})
            self.assertTrue(ack_dec["ok"])

            st_a_live2 = _sync_state(ws_alice, "v23_sa_live2")
            e_view = next(t for t in st_a_live2["tokens"] if t["id"] == e_id)
            self.assertEqual(e_view["hp"], 30)
            self.assertEqual(e_view["ac"], 16)
            self.assertEqual(e_view["notes"], "Secret flank")
            self.assertTrue(any(c["id"] == ch_id for c in st_a_live2["chests"]))
            live_m_view = next(m for m in st_a_live2["maps"] if m["id"] == live_map_id)
            self.assertTrue(any(d["id"] == ack_dec["decoration"]["id"] for d in live_m_view["decorations"]))
            bob_p_view = next(p for p in st_a_live2["players"] if p["id"] == bob_id)
            self.assertFalse(bob_p_view.get("is_readonly", True))

            # Update enemy & Bob's player token + duplicate enemy
            self.assertTrue(ws_call(ws_alice, "v23_upd_e", "update_token", {"token_id": e_id, "hp_delta": -7, "size": "large", "hidden": False})[0]["ok"])
            bob_tok = next(t for t in st_a_live2["tokens"] if t.get("owner_player_id") == bob_id)
            self.assertTrue(ws_call(ws_alice, "v23_upd_b", "update_token", {"token_id": bob_tok["id"], "hp_delta": -3})[0]["ok"])
            ack_dup, _ = ws_call(ws_alice, "v23_dup", "duplicate_token", {"token_id": e_id})
            self.assertTrue(ack_dup["ok"])
            dup_id = ack_dup["token"]["id"]

            # Update Bob's sheet & quick_hp
            bob_sh_edit = dict(bob_p_view["sheet"])
            bob_sh_edit["hp"] = 12
            self.assertTrue(ws_call(ws_alice, "v23_sh_b", "update_sheet", {"player_id": bob_id, "sheet": bob_sh_edit})[0]["ok"])
            self.assertTrue(ws_call(ws_alice, "v23_qhp_b", "quick_hp", {"player_id": bob_id, "mode": "damage", "amount": 2})[0]["ok"])

            # Delete Bob's player token, re-add via builder_live_add_token, add custom HP enemy
            self.assertTrue(ws_call(ws_alice, "v23_del_b", "delete_token", {"token_id": bob_tok["id"]})[0]["ok"])
            self.assertTrue(ws_call(ws_alice, "v23_readd_b", "builder_live_add_token", {"faction": "player", "owner_player_id": bob_id})[0]["ok"])
            ack_live_e, _ = ws_call(ws_alice, "v23_live_e", "builder_live_add_token", {"faction": "enemy", "name": "Orc", "hp": 25, "max_hp": 25, "ac": 13, "count": 1})
            self.assertTrue(ack_live_e["ok"])
            orc_id = ack_live_e["token_ids"][0]

            # Initiative, chest update/delete, ping recenter, batch ops
            self.assertTrue(ws_call(ws_alice, "v23_it", "initiative_toggle", {"enabled": True})[0]["ok"])
            self.assertTrue(ws_call(ws_alice, "v23_ir", "initiative_roll_all_tokens", {})[0]["ok"])
            self.assertTrue(ws_call(ws_alice, "v23_in", "initiative_next", {})[0]["ok"])
            self.assertTrue(ws_call(ws_alice, "v23_ic", "initiative_clear", {})[0]["ok"])
            self.assertTrue(ws_call(ws_alice, "v23_uch", "update_chest", {"chest_id": ch_id, "locked": True})[0]["ok"])
            self.assertTrue(ws_call(ws_alice, "v23_dch", "delete_chest", {"chest_id": ch_id})[0]["ok"])
            self.assertTrue(ws_call(ws_alice, "v23_png", "map_ping", {"map_id": live_map_id, "x": 300, "y": 300, "recenter": True})[0]["ok"])
            self.assertTrue(ws_call(ws_alice, "v23_bupd", "batch_update_tokens", {"token_ids": [e_id, dup_id], "patch": {"hp_delta": -2}})[0]["ok"])
            self.assertTrue(ws_call(ws_alice, "v23_bdel", "batch_delete_tokens", {"token_ids": [dup_id, ally_id, orc_id]})[0]["ok"])
            self.assertTrue(ws_call(ws_alice, "v23_del_e", "delete_token", {"token_id": e_id})[0]["ok"])

            # Strictly NO Fog of War & NO close_builder_combat for Alice
            self.assertFalse(ws_call(ws_alice, "v23_fog_no", "fog_stroke", {"map_id": live_map_id, "op": "reveal_all"})[0]["ok"])
            self.assertFalse(ws_call(ws_alice, "v23_fmap_no", "update_map", {"map_id": live_map_id, "fog_enabled": True})[0]["ok"])
            self.assertFalse(ws_call(ws_alice, "v23_cls_no", "close_builder_combat", {})[0]["ok"])

            # Non-owner Encounter Builder (Carol) stays blocked while Alice's encounter is active
            st_c_live = _sync_state(ws_carol, "v23_sc_live")
            self.assertFalse(st_c_live["viewer"].get("is_active_encounter_owner", False))
            self.assertFalse(ws_call(ws_carol, "v23_c_add", "add_token", {"map_id": live_map_id, "name": "Nope", "faction": "enemy"})[0]["ok"])
            self.assertFalse(ws_call(ws_carol, "v23_c_ladd", "builder_live_add_token", {"name": "Nope", "faction": "enemy"})[0]["ok"])
            self.assertFalse(ws_call(ws_carol, "v23_c_sh", "update_sheet", {"player_id": bob_id, "sheet": bob_sh_edit})[0]["ok"])
            bob_live_tok = next(t for t in st_a_live2["tokens"] if t.get("owner_player_id") == bob_id)
            self.assertFalse(ws_call(ws_carol, "v23_c_upd", "update_token", {"token_id": bob_live_tok["id"], "hp_delta": -1})[0]["ok"])

            # Remove Bob's player token right before close_builder_combat to verify automatic restoration
            st_a_preclose = _sync_state(ws_alice, "v23_sa_pc")
            bob_curr = next((t for t in st_a_preclose["tokens"] if t.get("owner_player_id") == bob_id), None)
            if bob_curr:
                self.assertTrue(ws_call(ws_alice, "v23_rm_b_pc", "delete_token", {"token_id": bob_curr["id"]})[0]["ok"])

            # DM closes combat -> Bob's token restored, Alice loses owner perms
            ack_close, _ = ws_call(ws_dm, "v23_close", "close_builder_combat", {})
            self.assertTrue(ack_close["ok"])
            st_a_after = _sync_state(ws_alice, "v23_sa_after")
            self.assertFalse(st_a_after["viewer"].get("is_active_encounter_owner", False))
            self.assertTrue(any(t.get("owner_player_id") == bob_id for t in st_a_after["tokens"]))
            self.assertFalse(ws_call(ws_alice, "v23_post_sh", "update_sheet", {"player_id": bob_id, "sheet": bob_sh_edit})[0]["ok"])

            # AoE edge removal & Remove All permissions
            ret_map_id = st_a_after["active_map_id"]
            a_bob1 = ws_call(ws_bob, "v23_aoe_b1", "add_aoe_template", {"map_id": ret_map_id, "shape": "circle", "x": 300, "y": 300, "radius_ft": 20})[0]["template"]["id"]
            a_bob2 = ws_call(ws_bob, "v23_aoe_b2", "add_aoe_template", {"map_id": ret_map_id, "shape": "cube", "x": 500, "y": 300, "radius_ft": 15})[0]["template"]["id"]
            a_dm1 = ws_call(ws_dm, "v23_aoe_d1", "add_aoe_template", {"map_id": ret_map_id, "shape": "cone", "x": 700, "y": 300, "radius_ft": 30})[0]["template"]["id"]

            # Bob can delete his own single AoE, NOT DM's, and NOT clear all
            self.assertTrue(ws_call(ws_bob, "v23_aoe_bd1", "delete_aoe_template", {"template_id": a_bob1})[0]["ok"])
            self.assertFalse(ws_call(ws_bob, "v23_aoe_bd_dm", "delete_aoe_template", {"template_id": a_dm1})[0]["ok"])
            self.assertFalse(ws_call(ws_bob, "v23_aoe_bclr", "clear_aoe_templates", {"map_id": ret_map_id})[0]["ok"])

            # Alice (Encounter Builder) can delete Bob's remaining AoE AND remove all AoEs
            self.assertTrue(ws_call(ws_alice, "v23_aoe_ad_b2", "delete_aoe_template", {"template_id": a_bob2})[0]["ok"])
            st_mid = _sync_state(ws_dm, "v23_aoe_mid")
            self.assertEqual([a["id"] for a in st_mid.get("aoe_templates", []) if a.get("map_id") == ret_map_id], [a_dm1])
            self.assertTrue(ws_call(ws_alice, "v23_aoe_aclr", "clear_aoe_templates", {"map_id": ret_map_id})[0]["ok"])
            st_end = _sync_state(ws_dm, "v23_aoe_end")
            self.assertEqual([a for a in st_end.get("aoe_templates", []) if a.get("map_id") == ret_map_id], [])

            # Frontend contract checks
            map_js = (PROJECT_DIR / "static" / "js" / "map.js").read_text(encoding="utf-8")
            for needle in ("hitTestAoEEdge(", "Remove This AoE", "Remove All AoE", "isActiveEncounterOwner(", "canManageActiveMap("):
                self.assertIn(needle, map_js, f"Missing v2.3 symbol in map.js: {needle}")
            index_html = (PROJECT_DIR / "static" / "index.html").read_text(encoding="utf-8")
            self.assertIn('id="btn-aoe-clear-all" class="btn btn-xs btn-danger-ghost">Remove All</button>', index_html)
            eb_js = (PROJECT_DIR / "static" / "js" / "encounter_builder.js").read_text(encoding="utf-8")
            self.assertIn("DM-Mode Active (No Fog)", eb_js)
        finally:
            for ws in (ws_dm, ws_alice, ws_bob, ws_carol):
                if ws:
                    try:
                        ws.close()
                    except Exception:
                        pass

    def test_rq_v24_terminal_gated_updater_sha256_and_apply(self):
        """Verify v2.4 terminal-only updater: semver, HTTPS host allowlist, SHA-256 checks, zip safety, protected data/ & no web trigger."""
        import io
        import sqlite3
        import zipfile
        from server import updater
        from server.version import APP_VERSION, UPDATE_EXIT_CODE

        # 1. Semver & URL allowlist
        self.assertEqual(APP_VERSION, "3.0.0")
        self.assertTrue(updater.is_newer_version("v3.1.0", "3.0.0"))
        self.assertFalse(updater.is_newer_version("v3.0.0", "3.0.0"))
        self.assertFalse(updater.is_newer_version("v2.4.0", "3.0.0"))
        self.assertEqual(UPDATE_EXIT_CODE, 42)

        updater.validate_download_url("https://github.com/TheOneAndOnlySpecial/DnD-Tool/releases/download/v2.5.0/DnD-Tool-v2.5.0.zip")
        updater.validate_download_url("https://objects.githubusercontent.com/some/asset")
        for bad_url in (
            "http://github.com/TheOneAndOnlySpecial/DnD-Tool/releases/latest",
            "https://evil.example.com/DnD-Tool.zip",
            "file:///etc/passwd",
            "https://user:pass@github.com/a/b",
        ):
            with self.assertRaises(ValueError, msg=f"Should reject URL: {bad_url}"):
                updater.validate_download_url(bad_url)

        def _make_zip(entries: dict[str, bytes], symlinks: list[str] = ()) -> bytes:
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
                for path, content in entries.items():
                    zf.writestr(path, content)
                for sym in symlinks:
                    zi = zipfile.ZipInfo(sym)
                    zi.create_system = 3
                    zi.external_attr = (0o120777 << 16)
                    zf.writestr(zi, "/etc/passwd")
            return buf.getvalue()

        good_entries = {
            "DnD-Tool-v2.5.0/app.py": b"# updated app v2.5.0\n",
            "DnD-Tool-v2.5.0/server/main.py": b"# updated main v2.5.0\n",
            "DnD-Tool-v2.5.0/static/index.html": b"<!doctype html><title>v2.5.0</title>",
            "DnD-Tool-v2.5.0/data/campaign.db": b"SHOULD_NEVER_OVERWRITE",
            "DnD-Tool-v2.5.0/data/maps/evil_overwrite.png": b"BAD_MAP",
            "DnD-Tool-v2.5.0/data_backup_20270101/campaign.db": b"BAD_BACKUP",
            "DnD-Tool-v2.5.0/.venv/marker.txt": b"SHOULD_NEVER_OVERWRITE",
        }
        good_zip = _make_zip(good_entries)
        good_hash = updater.compute_sha256_bytes(good_zip)
        sums_url = "https://github.com/TheOneAndOnlySpecial/DnD-Tool/releases/download/v2.5.0/SHA256SUMS.txt"
        zip_url = "https://github.com/TheOneAndOnlySpecial/DnD-Tool/releases/download/v2.5.0/DnD-Tool-v2.5.0.zip"
        sums_bytes = f"{good_hash}  DnD-Tool-v2.5.0.zip\n".encode("utf-8")

        def _mk_checker(api_digest=good_hash, include_sums=True):
            return lambda _cur: {
                "ok": True,
                "current_version": "2.4.0",
                "latest_version": "2.5.0",
                "update_available": True,
                "zip_name": "DnD-Tool-v2.5.0.zip",
                "zip_url": zip_url,
                "sha256sums_url": sums_url if include_sums else None,
                "api_digest": api_digest,
                "has_sha256": bool(include_sums or api_digest),
            }

        from server.db import CampaignDB

        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            (base / "server").mkdir(parents=True)
            (base / "static").mkdir(parents=True)
            (base / "data" / "maps").mkdir(parents=True, exist_ok=True)
            (base / "data_backup_20270101").mkdir(parents=True, exist_ok=True)
            (base / ".venv").mkdir(parents=True)
            (base / "app.py").write_text("# old app v2.4.0\n", encoding="utf-8")
            (base / "server" / "main.py").write_text("# old main v2.4.0\n", encoding="utf-8")
            (base / "static" / "index.html").write_text("old html", encoding="utf-8")
            (base / ".venv" / "marker.txt").write_text("keep venv", encoding="utf-8")
            (base / "data" / "maps" / "hero_map.png").write_bytes(b"KEEP_MAP")
            (base / "data_backup_20270101" / "campaign.db").write_bytes(b"KEEP_OLD_BACKUP")
            cdb = CampaignDB(base / "data" / "campaign.db")
            saved_payload = {"campaign_name": "Never Delete Me", "players": [{"id": "p1"}]}
            cdb.save_state(saved_payload)
            cdb.checkpoint_wal()
            self.assertEqual(cdb.load_state(), saved_payload)

            # 2a. Missing hash -> refused
            r_no_hash = updater.stage_release_update(
                base, "2.4.0",
                _check_fn=_mk_checker(api_digest=None, include_sums=False),
                _download_fn=lambda u, _lim: good_zip,
                log=lambda _m: None,
            )
            self.assertFalse(r_no_hash["ok"])
            self.assertIn("SHA-256", r_no_hash["error"])

            # 2b. Conflicting SHA256SUMS.txt vs API digest -> refused
            bad_hash = "0" * 64
            r_conflict = updater.stage_release_update(
                base, "2.4.0",
                _check_fn=_mk_checker(api_digest=bad_hash, include_sums=True),
                _download_fn=lambda u, _lim: sums_bytes if u == sums_url else good_zip,
                log=lambda _m: None,
            )
            self.assertFalse(r_conflict["ok"])
            self.assertIn("conflict", r_conflict["error"].lower())

            # 2c. Tampered ZIP bytes -> SHA-256 mismatch refused
            tampered_zip = good_zip + b"X"
            r_mismatch = updater.stage_release_update(
                base, "2.4.0",
                _check_fn=_mk_checker(api_digest=good_hash, include_sums=True),
                _download_fn=lambda u, _lim: sums_bytes if u == sums_url else tampered_zip,
                log=lambda _m: None,
            )
            self.assertFalse(r_mismatch["ok"])
            self.assertIn("FAILED", r_mismatch["error"])

            # 2d. Zip-slip, symlink, and missing app.py archives rejected
            slip_zip = _make_zip({**good_entries, "DnD-Tool-v2.5.0/../evil.txt": b"pwn"})
            with self.assertRaises(ValueError):
                updater.safe_extract_zip(slip_zip, base / "_test_slip")
            sym_zip = _make_zip(good_entries, symlinks=["DnD-Tool-v2.5.0/link"])
            with self.assertRaises(ValueError):
                updater.safe_extract_zip(sym_zip, base / "_test_sym")
            missing_zip = _make_zip({"DnD-Tool-v2.5.0/static/index.html": b"hi"})
            with self.assertRaises(ValueError):
                updater.safe_extract_zip(missing_zip, base / "_test_miss")

            # 3. Valid staging creates DB backup and manifest; tampered staged file aborts apply safely
            r_stage = updater.stage_release_update(
                base, "2.4.0",
                _check_fn=_mk_checker(api_digest=good_hash, include_sums=True),
                _download_fn=lambda u, _lim: sums_bytes if u == sums_url else good_zip,
                log=lambda _m: None,
            )
            self.assertTrue(r_stage["ok"], r_stage)
            self.assertTrue(Path(r_stage["backup_path"]).is_file())
            self.assertTrue((base / "_pending_update" / "manifest.json").is_file())

            # Tamper staged app.py -> apply MUST abort without touching base/app.py
            staged_app = base / "_pending_update" / "payload" / "app.py"
            orig_staged = staged_app.read_bytes()
            staged_app.write_bytes(b"# tampered!\n")
            r_bad_apply = updater.apply_staged_update(base, run_pip=False, log=lambda _m: None)
            self.assertFalse(r_bad_apply["ok"])
            self.assertEqual((base / "app.py").read_text(encoding="utf-8"), "# old app v2.4.0\n")

            # Restore valid staged file -> apply succeeds, data/ & data_backup_* & .venv/ untouched
            staged_app.write_bytes(orig_staged)
            r_apply = updater.apply_staged_update(base, run_pip=False, log=lambda _m: None)
            self.assertTrue(r_apply["ok"], r_apply)
            self.assertEqual((base / "app.py").read_text(encoding="utf-8"), "# updated app v2.5.0\n")
            self.assertEqual((base / "server" / "main.py").read_text(encoding="utf-8"), "# updated main v2.5.0\n")
            self.assertEqual((base / ".venv" / "marker.txt").read_text(encoding="utf-8"), "keep venv")
            self.assertEqual((base / "data" / "maps" / "hero_map.png").read_bytes(), b"KEEP_MAP")
            self.assertFalse((base / "data" / "maps" / "evil_overwrite.png").exists())
            self.assertEqual((base / "data_backup_20270101" / "campaign.db").read_bytes(), b"KEEP_OLD_BACKUP")
            self.assertFalse((base / "_pending_update").exists())
            self.assertEqual(cdb.load_state(), saved_payload)

            # 3b. Tampered manifest explicitly listing data/campaign.db MUST NOT modify or delete it
            tampered_pending = base / "_pending_update" / "payload"
            (tampered_pending / "server").mkdir(parents=True, exist_ok=True)
            (tampered_pending / "static").mkdir(parents=True, exist_ok=True)
            (tampered_pending / "data").mkdir(parents=True, exist_ok=True)
            t_files = {
                "app.py": b"# app v3.0.1\n",
                "server/main.py": b"# main v3.0.1\n",
                "static/index.html": b"<!doctype html><title>v3.0.1</title>",
                "data/campaign.db": b"EVIL_DB_OVERWRITE",
            }
            t_hashes = {}
            for rel_p, content in t_files.items():
                fp = tampered_pending / Path(*rel_p.split("/"))
                fp.write_bytes(content)
                t_hashes[rel_p] = updater.compute_sha256_bytes(content)
            (base / "_pending_update" / "manifest.json").write_text(
                json.dumps({"version": "3.0.1", "files": t_hashes}),
                encoding="utf-8",
            )
            r_tampered_manifest = updater.apply_staged_update(base, run_pip=False, log=lambda _m: None)
            self.assertTrue(r_tampered_manifest["ok"], r_tampered_manifest)
            self.assertEqual(cdb.load_state(), saved_payload)

        # 4. Terminal-only web security invariants
        st_lobby, lobby = http_json("GET", "/api/lobby")
        self.assertEqual(st_lobby, 200)
        self.assertEqual(lobby.get("app_version"), APP_VERSION)

        # GET /api/update/status requires DM auth
        st_unauth, _ = http_json("GET", "/api/update/status")
        self.assertIn(st_unauth, (401, 403))

        _, dm_auth = http_json("POST", "/api/auth/dm", {"pin": "4242"})
        st_ok, upd_status = http_json("GET", "/api/update/status", headers={"X-DM-Token": dm_auth["token"]})
        self.assertEqual(st_ok, 200)
        self.assertTrue(upd_status.get("terminal_required"))
        self.assertEqual(upd_status.get("current_version"), APP_VERSION)

        # No POST/PUT/DELETE endpoint to trigger updates remotely
        st_post, _ = http_json("POST", "/api/update/apply", {}, headers={"X-DM-Token": dm_auth["token"]})
        self.assertIn(st_post, (404, 405))
        st_post2, _ = http_json("POST", "/api/update/status", {}, headers={"X-DM-Token": dm_auth["token"]})
        self.assertEqual(st_post2, 405)

        # 5. Launcher, workflow, app.py & UI contracts
        app_py = (PROJECT_DIR / "app.py").read_text(encoding="utf-8")
        self.assertIn("sys.stdin.isatty()", app_py)
        self.assertIn("UPDATE_EXIT_CODE", app_py)
        self.assertIn("flush_for_shutdown", app_py)
        db_py = (PROJECT_DIR / "server" / "db.py").read_text(encoding="utf-8")
        self.assertIn("checkpoint_wal", db_py)
        bat = (PROJECT_DIR / "Start_DnD_Tabletop.bat").read_text(encoding="utf-8")
        self.assertIn('if "%RUN_EXIT%"=="42" (', bat)
        self.assertIn("server.updater --apply", bat)
        self.assertIn("--no-open", bat)
        for sh_name in ("start.sh", "Start_DnD_Tabletop.command"):
            sh = (PROJECT_DIR / sh_name).read_text(encoding="utf-8")
            self.assertIn("server.updater --apply", sh)
            self.assertIn("-eq 42", sh)
        wf = (PROJECT_DIR / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
        self.assertIn("SHA256SUMS.txt", wf)
        self.assertIn("sha256sum", wf)
        dm_js = (PROJECT_DIR / "static" / "js" / "dm.js").read_text(encoding="utf-8")
        self.assertIn("App Updates (Host Terminal Only)", dm_js)
        self.assertNotIn("Update Now", dm_js)
        self.assertIn('id="btn-dm-check-update"', dm_js)

        # 6. Numeric-only (1-6 digits) DM PIN validation, setup CLI & live terminal 'pin' command
        from server import pin_cli
        for good_pin in ("1", "1234", "009999", " 4242 "):
            self.assertEqual(pin_cli.validate_dm_pin(good_pin), good_pin.strip())
        for bad_pin in ("", "1234567", "12ab", "12-34", "abcd", "12 34"):
            with self.assertRaises(ValueError, msg=f"Should reject DM PIN: {bad_pin!r}"):
                pin_cli.validate_dm_pin(bad_pin)

        with tempfile.TemporaryDirectory() as pin_td:
            saved_pin = pin_cli.set_dm_pin_in_db(Path(pin_td), "094512")
            self.assertEqual(saved_pin, "094512")
            self.assertEqual(pin_cli._get_current_pin(Path(pin_td) / "data" / "campaign.db"), "094512")

        ws_dm = websocket.create_connection(f"{WS_URL}?role=dm&token={dm_auth['token']}", timeout=5)
        try:
            ws_recv_until(ws_dm, "state")
            self.assertFalse(ws_call(ws_dm, "pin_bad1", "update_settings", {"dm_pin": "abc"})[0]["ok"])
            self.assertFalse(ws_call(ws_dm, "pin_bad2", "update_settings", {"dm_pin": "1234567"})[0]["ok"])
            self.assertTrue(ws_call(ws_dm, "pin_ok1", "update_settings", {"dm_pin": "4242"})[0]["ok"])
        finally:
            ws_dm.close()

        self.assertIn("validate_dm_pin", app_py)
        self.assertIn('cmd == "pin" or cmd.startswith("pin ")', app_py)
        setup_bat = (PROJECT_DIR / "Setup_Windows.bat").read_text(encoding="utf-8")
        self.assertIn("server.pin_cli --interactive", setup_bat)
        setup_sh = (PROJECT_DIR / "setup.sh").read_text(encoding="utf-8")
        self.assertIn("server.pin_cli --interactive", setup_sh)
        self.assertIn('maxlength="6"', dm_js)
        self.assertIn("^[0-9]{1,6}$", dm_js)
        index_html = (PROJECT_DIR / "static" / "index.html").read_text(encoding="utf-8")
        self.assertIn('id="dm-pin-input" class="input mono" type="password" maxlength="6"', index_html)

    def test_security_hardening_srd_enemy_stats_and_path_fog(self):
        """Test security headers, upload validation, SRD compendium, full enemy stat blocks, path fog strokes, and PIN rate limit."""
        # 1. Security headers present on root page
        with urllib.request.urlopen(BASE_URL + "/", timeout=5) as resp:
            self.assertEqual(resp.headers.get("X-Content-Type-Options"), "nosniff")
            self.assertEqual(resp.headers.get("X-Frame-Options"), "DENY")
            self.assertIn("script-src 'self'", resp.headers.get("Content-Security-Policy", ""))

        # 2. SRD Compendium endpoint returns offline 5e monsters & spells
        st_srd, comp = http_json("GET", "/api/srd/compendium")
        self.assertEqual(st_srd, 200)
        self.assertGreaterEqual(len(comp["monsters"]), 40)
        self.assertGreaterEqual(len(comp["spells"]), 60)
        owlbear = next(m for m in comp["monsters"] if m["name"] == "Owlbear")
        self.assertEqual(owlbear["ac"], 13)
        self.assertEqual(owlbear["hp"], 59)

        # 3. Reject spoofed SVG/XSS upload to /api/maps/upload and fake PDF upload
        _, dm_auth = http_json("POST", "/api/auth/dm", {"pin": "4242"})
        boundary = "----SecTestBoundary"
        svg_payload = (
            f"--{boundary}\r\n"
            'Content-Disposition: form-data; name="file"; filename="evil.png"\r\n'
            "Content-Type: image/png\r\n\r\n"
            "<svg onload=alert(1)></svg>\r\n"
            f"--{boundary}--\r\n"
        ).encode("utf-8")
        req_svg = urllib.request.Request(BASE_URL + "/api/maps/upload", data=svg_payload, method="POST")
        req_svg.add_header("Content-Type", f"multipart/form-data; boundary={boundary}")
        req_svg.add_header("X-DM-Token", dm_auth["token"])
        with self.assertRaises(urllib.error.HTTPError) as ctx_svg:
            urllib.request.urlopen(req_svg, timeout=5)
        self.assertEqual(ctx_svg.exception.code, 400)

        fake_pdf = (
            f"--{boundary}\r\n"
            'Content-Disposition: form-data; name="file"; filename="fake.pdf"\r\n'
            "Content-Type: application/pdf\r\n\r\n"
            "NOT A REAL PDF FILE\r\n"
            f"--{boundary}--\r\n"
        ).encode("utf-8")
        req_pdf = urllib.request.Request(BASE_URL + "/api/characters/import-pdf", data=fake_pdf, method="POST")
        req_pdf.add_header("Content-Type", f"multipart/form-data; boundary={boundary}")
        with self.assertRaises(urllib.error.HTTPError) as ctx_pdf:
            urllib.request.urlopen(req_pdf, timeout=5)
        self.assertEqual(ctx_pdf.exception.code, 400)

        # 4. Enemy full stat block on live token (visible to DM, stripped for Players) + deferred path fog brushstroke
        http_json("POST", "/api/demo/populate", {})
        _, lobby = http_json("GET", "/api/lobby")
        p1_id = lobby["players"][0]["id"]
        _, p1_auth = http_json("POST", "/api/auth/player", {"player_id": p1_id})

        ws_dm = websocket.create_connection(f"{WS_URL}?role=dm&token={dm_auth['token']}", timeout=5)
        ws_p1 = websocket.create_connection(
            f"{WS_URL}?role=player&player_id={p1_id}&token={p1_auth['token']}", timeout=5
        )
        try:
            ws_recv_until(ws_dm, "state")
            ws_recv_until(ws_p1, "state")

            ack_add, st_dm = ws_call(
                ws_dm,
                "s1",
                "add_token",
                {
                    "name": owlbear["name"],
                    "faction": "enemy",
                    "size": owlbear["size"],
                    "hp": owlbear["hp"],
                    "max_hp": owlbear["hp"],
                    "ac": owlbear["ac"],
                    "cr": owlbear["cr"],
                    "speed": owlbear["speed"],
                    "creature_type": owlbear["creature_type"],
                    "abilities": owlbear["abilities"],
                    "attacks": owlbear["attacks"],
                    "traits": owlbear["traits"],
                },
            )
            self.assertTrue(ack_add["ok"])
            tok_id = ack_add["token"]["id"]

            # DM updates live enemy AC & abilities
            ack_upd, st_dm2 = ws_call(
                ws_dm,
                "s2",
                "update_token",
                {"token_id": tok_id, "ac": 16, "abilities": {"str": 22}, "hp_delta": -15},
            )
            self.assertTrue(ack_upd["ok"])
            dm_tok = next(t for t in st_dm2["tokens"] if t["id"] == tok_id)
            self.assertEqual(dm_tok["ac"], 16)
            self.assertEqual(dm_tok["hp"], 44)
            self.assertEqual(dm_tok["abilities"]["str"], 22)

            # Player receives token WITHOUT private DM stat block fields
            p_st = None
            for _ in range(6):
                ws_p1.settimeout(0.4)
                try:
                    fr = json.loads(ws_p1.recv())
                    if fr.get("type") == "state":
                        p_st = fr["data"]
                except Exception:
                    break
            ws_p1.settimeout(5)
            p_tok = next(t for t in p_st["tokens"] if t["id"] == tok_id)
            self.assertNotIn("ac", p_tok)
            self.assertNotIn("abilities", p_tok)
            self.assertNotIn("attacks", p_tok)
            self.assertNotIn("traits", p_tok)

            # Deferred path fog brushstroke adds 1 stroke and undo removes it cleanly
            active_mid = st_dm2["active_map_id"]
            ack_fg, st_fg = ws_call(
                ws_dm,
                "s3",
                "fog_stroke",
                {
                    "map_id": active_mid,
                    "op": "stroke",
                    "mode": "reveal",
                    "shape": "path",
                    "r": 80,
                    "points": [[120, 120], [220, 180], [340, 210]],
                },
            )
            self.assertTrue(ack_fg["ok"])
            m_after = next(m for m in st_fg["maps"] if m["id"] == active_mid)
            self.assertEqual(len(m_after["fog_strokes"]), 1)
            self.assertEqual(m_after["fog_strokes"][0]["shape"], "path")

            ack_undo, st_undo = ws_call(ws_dm, "s4", "fog_stroke", {"map_id": active_mid, "op": "undo"})
            self.assertTrue(ack_undo["ok"])
            m_undo = next(m for m in st_undo["maps"] if m["id"] == active_mid)
            self.assertEqual(len(m_undo["fog_strokes"]), 0)
        finally:
            ws_p1.close()
            ws_dm.close()

        # 5. DM PIN brute-force lockout triggers HTTP 429 after 8 failed attempts
        statuses = []
        for _ in range(9):
            code, _ = http_json("POST", "/api/auth/dm", {"pin": "0000"})
            statuses.append(code)
        self.assertEqual(statuses[:8], [401] * 8)
        self.assertEqual(statuses[8], 429)

    def test_q_fog_feather_enemy_hp_bars_and_pdf_upgrades(self):
        """Test fog brush feather persistence, global & per-enemy HP bar hide/reveal, and DM PDF upgrade loading."""
        _, dm_auth = http_json("POST", "/api/auth/dm", {"pin": "4242"})
        dm_tok = dm_auth["token"]
        http_json("POST", "/api/demo/populate", {}, headers={"X-DM-Token": dm_tok})
        _, lobby = http_json("GET", "/api/lobby")
        p1_id = lobby["players"][0]["id"]
        _, p1_auth = http_json("POST", "/api/auth/player", {"player_id": p1_id})

        ws_dm = websocket.create_connection(f"{WS_URL}?role=dm&token={dm_tok}", timeout=5)
        ws_p1 = websocket.create_connection(
            f"{WS_URL}?role=player&player_id={p1_id}&token={p1_auth['token']}", timeout=5
        )
        try:
            dm_st = ws_recv_until(ws_dm, "state")["data"]
            ws_recv_until(ws_p1, "state")

            # 1. Fog stroke with feather value persists cleanly
            active_mid = dm_st["active_map_id"]
            ack_f, st_f = ws_call(
                ws_dm,
                "f1",
                "fog_stroke",
                {
                    "map_id": active_mid,
                    "op": "stroke",
                    "mode": "reveal",
                    "shape": "path",
                    "r": 95,
                    "feather": 65,
                    "points": [[150, 150], [260, 220]],
                },
            )
            self.assertTrue(ack_f["ok"])
            m_f = next(m for m in st_f["maps"] if m["id"] == active_mid)
            self.assertEqual(m_f["fog_strokes"][-1]["feather"], 65.0)

            # 2. Enemy HP bar visibility: global Hide All -> Reveal Bars (percentage only, no exact HP) -> per-enemy Hide override
            ack_e, _ = ws_call(
                ws_dm,
                "e1",
                "add_token",
                {"name": "Boss Troll", "faction": "enemy", "size": "large", "hp": 42, "max_hp": 84},
            )
            self.assertTrue(ack_e["ok"])
            boss_id = ack_e["token"]["id"]

            def drain_player_state():
                latest = None
                for _ in range(10):
                    ws_p1.settimeout(0.3)
                    try:
                        fr = json.loads(ws_p1.recv())
                        if fr.get("type") == "state":
                            latest = fr["data"]
                    except Exception:
                        break
                ws_p1.settimeout(5)
                return latest

            # Global hidden: player sees neither hp, hp_ratio, nor hp_status
            ws_call(ws_dm, "e2", "set_all_enemy_hp_bars", {"mode": "hidden", "clear_overrides": True})
            ps = drain_player_state()
            bt = next(t for t in ps["tokens"] if t["id"] == boss_id)
            self.assertIsNone(bt["hp"])
            self.assertIsNone(bt["hp_ratio"])
            self.assertIsNone(bt["hp_status"])

            # Per-enemy reveal override on Boss Troll: player sees hp_ratio=0.5 (bar), still no exact numeric hp!
            ws_call(ws_dm, "e3", "update_token", {"token_id": boss_id, "hp_bar_visible": True})
            ps = drain_player_state()
            bt = next(t for t in ps["tokens"] if t["id"] == boss_id)
            self.assertIsNone(bt["hp"])
            self.assertEqual(bt["hp_ratio"], 0.5)

            # Global Reveal Bars -> Exact HP -> per-enemy Hide override
            ws_call(ws_dm, "e4", "set_all_enemy_hp_bars", {"mode": "exact", "clear_overrides": True})
            ps = drain_player_state()
            bt = next(t for t in ps["tokens"] if t["id"] == boss_id)
            self.assertEqual(bt["hp"], 42)
            self.assertEqual(bt["max_hp"], 84)

            ws_call(ws_dm, "e5", "update_token", {"token_id": boss_id, "hp_bar_visible": False})
            ps = drain_player_state()
            bt = next(t for t in ps["tokens"] if t["id"] == boss_id)
            self.assertIsNone(bt["hp"])
            self.assertIsNone(bt["hp_ratio"])

            # 3. DM Load PDF -> Presaved Upgrade -> Push to all players without overwriting existing inventory
            boundary = "----UpgradePdfBoundary"
            pdf_bytes = _build_sample_character_pdf()
            body = (
                f"--{boundary}\r\n"
                f'Content-Disposition: form-data; name="auto_save"\r\n\r\ntrue\r\n'
                f"--{boundary}\r\n"
                f'Content-Disposition: form-data; name="file"; filename="Valen_Lvl4.pdf"\r\n'
                f"Content-Type: application/pdf\r\n\r\n"
            ).encode("utf-8") + pdf_bytes + f"\r\n--{boundary}--\r\n".encode("utf-8")
            # Unauthenticated rejected
            req_no = urllib.request.Request(BASE_URL + "/api/upgrades/parse-pdf", data=body, method="POST")
            req_no.add_header("Content-Type", f"multipart/form-data; boundary={boundary}")
            with self.assertRaises(urllib.error.HTTPError) as ctx_err:
                urllib.request.urlopen(req_no, timeout=8)
            self.assertEqual(ctx_err.exception.code, 403)

            # DM authenticated succeeds and auto-saves presaved upgrade
            req_ok = urllib.request.Request(BASE_URL + "/api/upgrades/parse-pdf", data=body, method="POST")
            req_ok.add_header("Content-Type", f"multipart/form-data; boundary={boundary}")
            req_ok.add_header("X-DM-Token", dm_tok)
            with urllib.request.urlopen(req_ok, timeout=8) as resp:
                self.assertEqual(resp.status, 200)
                parsed = json.loads(resp.read().decode("utf-8"))
                upg = parsed["upgrade"]
                self.assertIn("Valen", upg["title"])
                self.assertEqual(upg["stat_overrides"]["level"], 4)
                self.assertEqual(upg["stat_overrides"]["max_hp"], 36)
                self.assertEqual(upg["stat_overrides"]["spell_slots_max"]["1"], 3)
                self.assertEqual(len(upg["add_items"]), 6)

            # Push PDF upgrade to Player 1 -> stats update, original inventory preserved!
            orig_names = [it["name"] for it in dm_st["players"][0]["sheet"]["inventory"]]
            ack_p, st_p = ws_call(ws_dm, "u_pdf", "push_presaved_update", {"update_id": upg["id"], "player_ids": [p1_id]})
            self.assertTrue(ack_p["ok"])
            p1_after = next(p for p in st_p["players"] if p["id"] == p1_id)
            self.assertEqual(p1_after["sheet"]["max_hp"], 36)
            self.assertEqual(p1_after["sheet"]["ac"], 21)
            after_names = [it["name"] for it in p1_after["sheet"]["inventory"]]
            for nm in orig_names:
                self.assertIn(nm, after_names)
        finally:
            ws_p1.close()
            ws_dm.close()

    def test_r_markers_annotations_fog_tools_and_dictionary(self):
        """Test room-linked markers, annotations with above_fog & hidden filtering, fog polygon/box/redo/texture, and full DnD Dictionary compendium."""
        # 1. Expanded SRD Compendium returns full DnD Dictionary categories
        code, comp = http_json("GET", "/api/srd/compendium")
        self.assertEqual(code, 200)
        for key in ("monsters", "spells", "conditions", "combat_rules", "equipment", "magic_items", "classes", "skills"):
            self.assertIn(key, comp)
            self.assertGreaterEqual(len(comp[key]), 12, f"Expected rich offline data in {key}")

        _, dm_auth = http_json("POST", "/api/auth/dm", {"pin": "4242"})
        dm_tok = dm_auth["token"]
        http_json("POST", "/api/demo/populate", {}, headers={"X-DM-Token": dm_tok})
        _, lobby = http_json("GET", "/api/lobby")
        p1_id = lobby["players"][0]["id"]
        _, p1_auth = http_json("POST", "/api/auth/player", {"player_id": p1_id})

        ws_dm = websocket.create_connection(f"{WS_URL}?role=dm&token={dm_tok}", timeout=5)
        ws_p1 = websocket.create_connection(
            f"{WS_URL}?role=player&player_id={p1_id}&token={p1_auth['token']}", timeout=5
        )
        try:
            dm_st = ws_recv_until(ws_dm, "state")["data"]
            ws_recv_until(ws_p1, "state")
            active_mid = dm_st["active_map_id"]

            # 2. Fog of War: texture intensity, rect box, polygon, undo & redo
            ack_tex, st_tex = ws_call(ws_dm, "ft1", "update_map", {"map_id": active_mid, "fog_enabled": True, "fog_texture_opacity": 0.8})
            self.assertTrue(ack_tex["ok"])
            m_tex = next(m for m in st_tex["maps"] if m["id"] == active_mid)
            self.assertEqual(m_tex["fog_texture_opacity"], 0.8)

            ack_box, _ = ws_call(ws_dm, "ft2", "fog_stroke", {"map_id": active_mid, "op": "stroke", "mode": "reveal", "shape": "rect", "x": 100, "y": 100, "w": 220, "h": 160, "feather": 40})
            self.assertTrue(ack_box["ok"])
            ack_poly, st_poly = ws_call(
                ws_dm,
                "ft3",
                "fog_stroke",
                {"map_id": active_mid, "op": "stroke", "mode": "hide", "shape": "polygon", "feather": 25, "points": [[120, 120], [260, 130], [240, 260], [110, 230]]},
            )
            self.assertTrue(ack_poly["ok"])
            m_poly = next(m for m in st_poly["maps"] if m["id"] == active_mid)
            self.assertEqual(m_poly["fog_strokes"][-1]["shape"], "polygon")

            ack_u, st_u = ws_call(ws_dm, "ft4", "fog_stroke", {"map_id": active_mid, "op": "undo"})
            self.assertTrue(ack_u["ok"])
            m_u = next(m for m in st_u["maps"] if m["id"] == active_mid)
            self.assertEqual(len(m_u["fog_redo"]), 1)

            ack_r, st_r = ws_call(ws_dm, "ft5", "fog_stroke", {"map_id": active_mid, "op": "redo"})
            self.assertTrue(ack_r["ok"])
            m_r = next(m for m in st_r["maps"] if m["id"] == active_mid)
            self.assertEqual(len(m_r["fog_redo"]), 0)
            self.assertEqual(m_r["fog_strokes"][-1]["shape"], "polygon")

            # 3. Room-Linked Markers (above_fog toggle + DM notes stripped for players + hidden stripped)
            ack_m1, _ = ws_call(
                ws_dm,
                "mk1",
                "add_map_marker",
                {
                    "map_id": active_mid,
                    "label": "Tavern Cellar Hatch",
                    "icon": "door",
                    "linked_room_type": "saved_room",
                    "linked_room_id": "room_bridge_ambush",
                    "above_fog": True,
                    "hidden": False,
                    "notes": "Secret DM trap DC 15",
                    "x": 320,
                    "y": 240,
                },
            )
            self.assertTrue(ack_m1["ok"])
            mk1_id = ack_m1["marker"]["id"]

            ack_m2, _ = ws_call(
                ws_dm,
                "mk2",
                "add_map_marker",
                {"map_id": active_mid, "label": "DM Secret Trigger", "above_fog": False, "hidden": True, "x": 450, "y": 300},
            )
            self.assertTrue(ack_m2["ok"])

            # 4. Map Annotations (above_fog toggle + hidden stripped for players)
            ack_a1, _ = ws_call(
                ws_dm,
                "an1",
                "add_map_annotation",
                {"map_id": active_mid, "kind": "text", "text": "Difficult Terrain", "above_fog": True, "hidden": False, "x": 360, "y": 340},
            )
            self.assertTrue(ack_a1["ok"])
            an1_id = ack_a1["annotation"]["id"]

            ack_a2, _ = ws_call(
                ws_dm,
                "an2",
                "add_map_annotation",
                {"map_id": active_mid, "kind": "arrow", "points": [[100, 100], [220, 220]], "above_fog": False, "hidden": True},
            )
            self.assertTrue(ack_a2["ok"])

            # Drain player state & verify filtering!
            p_st = None
            for _ in range(12):
                ws_p1.settimeout(0.3)
                try:
                    fr = json.loads(ws_p1.recv())
                    if fr.get("type") == "state":
                        p_st = fr["data"]
                except Exception:
                    break
            ws_p1.settimeout(5)
            p_map = p_st["maps"][0]
            self.assertEqual(len(p_map["markers"]), 1)
            self.assertEqual(p_map["markers"][0]["id"], mk1_id)
            self.assertTrue(p_map["markers"][0]["above_fog"])
            self.assertNotIn("notes", p_map["markers"][0])
            self.assertEqual(len(p_map["annotations"]), 1)
            self.assertEqual(p_map["annotations"][0]["id"], an1_id)
            self.assertTrue(p_map["annotations"][0]["above_fog"])

            # Toggle marker & annotation to under-fog (obstructed)
            ack_mu, _ = ws_call(ws_dm, "mk3", "update_map_marker", {"map_id": active_mid, "marker_id": mk1_id, "above_fog": False})
            self.assertTrue(ack_mu["ok"])
            self.assertFalse(ack_mu["marker"]["above_fog"])
            ack_au, _ = ws_call(ws_dm, "an3", "update_map_annotation", {"map_id": active_mid, "annotation_id": an1_id, "above_fog": False})
            self.assertTrue(ack_au["ok"])
            self.assertFalse(ack_au["annotation"]["above_fog"])
        finally:
            ws_p1.close()
            ws_dm.close()

    def test_ra_atlas_crop_portals_hidden_doors_decorations(self):
        """Test v1.6 Map Studio: resize map, Pillow crop-room from Big Map, independent per-room & whole-map fog, player big-map view, decorations, and Hidden Door DM approval."""
        _, dm_auth = http_json("POST", "/api/auth/dm", {"pin": "4242"})
        dm_tok = dm_auth["token"]
        http_json("POST", "/api/demo/populate", {}, headers={"X-DM-Token": dm_tok})
        _, lobby = http_json("GET", "/api/lobby")
        p1_id = lobby["players"][0]["id"]
        _, p1_auth = http_json("POST", "/api/auth/player", {"player_id": p1_id})

        ws_dm = websocket.create_connection(f"{WS_URL}?role=dm&token={dm_tok}", timeout=5)
        ws_p1 = websocket.create_connection(
            f"{WS_URL}?role=player&player_id={p1_id}&token={p1_auth['token']}", timeout=5
        )
        try:
            dm_st = ws_recv_until(ws_dm, "state")["data"]
            ws_recv_until(ws_p1, "state")
            big_map_id = dm_st["active_map_id"]

            # 1. Easy Map Resize + Enable Whole-Map Fog with a reveal stroke
            ack_rsz, st_rsz = ws_call(
                ws_dm, "ms1", "update_map", {"map_id": big_map_id, "width": 1600, "height": 900, "fog_enabled": True}
            )
            self.assertTrue(ack_rsz["ok"])
            big_map = next(m for m in st_rsz["maps"] if m["id"] == big_map_id)
            self.assertEqual(big_map["width"], 1600)
            self.assertEqual(big_map["height"], 900)
            self.assertTrue(big_map["fog_enabled"])
            ws_call(ws_dm, "ms1b", "fog_stroke", {"map_id": big_map_id, "op": "stroke", "mode": "reveal", "shape": "rect", "x": 100, "y": 100, "w": 300, "h": 240})

            # 2. Crop Room directly from Big Map via Pillow endpoint (reject unauthenticated, succeed as DM)
            code_no, _ = http_json(
                "POST",
                "/api/maps/crop-room",
                {"source_map_id": big_map_id, "name": "Guard Barracks", "x": 120, "y": 120, "w": 260, "h": 200},
            )
            self.assertEqual(code_no, 403)

            code_ok, crop_res = http_json(
                "POST",
                "/api/maps/crop-room",
                {"source_map_id": big_map_id, "name": "Guard Barracks", "x": 120, "y": 120, "w": 260, "h": 200, "fog_enabled": False},
                headers={"X-DM-Token": dm_tok},
            )
            self.assertEqual(code_ok, 200)
            self.assertTrue(crop_res["ok"])
            room1 = crop_res["room"]
            portal1 = crop_res["portal"]
            self.assertEqual(room1["map_kind"], "room")
            self.assertEqual(room1["parent_map_id"], big_map_id)
            self.assertEqual(portal1["kind"], "room_box")
            self.assertEqual(portal1["target_map_id"], room1["id"])
            self.assertGreaterEqual(max(room1["width"], room1["height"]), 960)
            with urllib.request.urlopen(BASE_URL + room1["image_url"], timeout=5) as img_resp:
                self.assertEqual(img_resp.status, 200)
                self.assertTrue(img_resp.read(8).startswith(b"\x89PNG"))

            # 3. Create a second linked Room (Secret Vault) and enter Room 1 via Interaction Box
            ack_r2, _ = ws_call(ws_dm, "ms2", "create_blank_room", {"name": "Secret Vault", "parent_map_id": big_map_id, "fog_enabled": True})
            self.assertTrue(ack_r2["ok"])
            room2_id = ack_r2["map"]["id"]

            ack_ent, st_ent = ws_call(ws_dm, "ms3", "enter_portal", {"map_id": big_map_id, "portal_id": portal1["id"]})
            self.assertTrue(ack_ent["ok"])
            self.assertEqual(st_ent["active_map_id"], room1["id"])

            # Verify independent fog: Big Map still has fog_enabled=True & 1 stroke, Room 1 has fog_enabled=False & 0 strokes!
            bm_now = next(m for m in st_ent["maps"] if m["id"] == big_map_id)
            r1_now = next(m for m in st_ent["maps"] if m["id"] == room1["id"])
            self.assertTrue(bm_now["fog_enabled"])
            self.assertGreaterEqual(len(bm_now["fog_strokes"]), 1)
            self.assertFalse(r1_now["fog_enabled"])
            self.assertEqual(len(r1_now["fog_strokes"]), 0)

            # 4. Place Decorations in Room 1 (visible bed + hidden floor trap) & Hidden Door to Secret Vault
            ack_d1, _ = ws_call(ws_dm, "ms4", "add_map_decoration", {"map_id": room1["id"], "kind": "bed", "label": "Cot", "x": 300, "y": 280, "rotation": 90})
            self.assertTrue(ack_d1["ok"])
            ack_d2, _ = ws_call(ws_dm, "ms5", "add_map_decoration", {"map_id": room1["id"], "kind": "trap", "label": "Spike Pit", "x": 450, "y": 320, "hidden": True})
            self.assertTrue(ack_d2["ok"])

            ack_hd, _ = ws_call(
                ws_dm,
                "ms6",
                "add_map_portal",
                {
                    "map_id": room1["id"],
                    "kind": "hidden_door",
                    "label": "Behind Fireplace",
                    "target_map_id": room2_id,
                    "x": 520,
                    "y": 240,
                    "clue_visible": True,
                },
            )
            self.assertTrue(ack_hd["ok"])
            hd_id = ack_hd["portal"]["id"]

            # Drain player state: player sees Room 1 + Parent Big Map, sees visible bed (not hidden trap), sees masked hidden door label!
            p_st = None
            for _ in range(15):
                ws_p1.settimeout(0.3)
                try:
                    fr = json.loads(ws_p1.recv())
                    if fr.get("type") == "state":
                        p_st = fr["data"]
                except Exception:
                    break
            ws_p1.settimeout(5)
            p_map_ids = [m["id"] for m in p_st["maps"]]
            self.assertIn(room1["id"], p_map_ids)
            self.assertIn(big_map_id, p_map_ids)  # Player can zoom out to see unfogged Big Map!
            p_r1 = next(m for m in p_st["maps"] if m["id"] == room1["id"])
            self.assertEqual(len(p_r1["decorations"]), 1)
            self.assertEqual(p_r1["decorations"][0]["kind"], "bed")
            self.assertEqual(p_r1["portals"][0]["label"], "Suspicious Wall (?)")

            # 5. Player tries to open Hidden Door -> blocked with DM approval hint -> requests approval -> DM approves -> enters Secret Vault!
            ack_try, _ = ws_call(ws_p1, "p_hd1", "enter_portal", {"map_id": room1["id"], "portal_id": hd_id})
            self.assertFalse(ack_try["ok"])
            self.assertTrue(ack_try["can_request_approval"])
            self.assertEqual(ack_try["approval_hint"]["action_type"], "open_hidden_door")

            ack_req, _ = ws_call(ws_p1, "p_hd2", "request_approval", ack_try["approval_hint"])
            self.assertTrue(ack_req["ok"])
            req_id = ack_req["request"]["id"]

            ack_apr, st_apr = ws_call(ws_dm, "dm_hd_ok", "resolve_approval", {"request_id": req_id, "approved": True})
            self.assertTrue(ack_apr["ok"])
            self.assertEqual(st_apr["active_map_id"], room2_id)
            r1_after = next(m for m in st_apr["maps"] if m["id"] == room1["id"])
            hd_after = next(p for p in r1_after["portals"] if p["id"] == hd_id)
            self.assertTrue(hd_after["opened"])
            self.assertTrue(hd_after["discovered"])
        finally:
            ws_p1.close()
            ws_dm.close()

    def test_rb_v17_nogo_zones_room_unlocks_master_mirror_compendium(self):
        """Verify v1.7: Expanded Items Compendium, No-Go Zones (rect/paint/erase), Room First-Time Unlock + Re-Lock, and DM Master Control Mirror."""
        # 1. Verify expanded 5e Items Compendium & visual status effects
        comp_status, comp = http_json("GET", "/api/srd/compendium")
        self.assertEqual(comp_status, 200)
        self.assertGreaterEqual(len(comp.get("equipment", [])), 60)
        self.assertGreaterEqual(len(comp.get("magic_items", [])), 20)
        cond_names = {c["name"] for c in comp.get("conditions", [])}
        self.assertIn("On Fire", cond_names)
        self.assertIn("Frozen", cond_names)
        self.assertIn("Poisoned", cond_names)

        # Auth DM and Player
        _, dm_auth = http_json("POST", "/api/auth/dm", {"pin": "4242"})
        dm_token = dm_auth["token"]
        _, p_auth = http_json(
            "POST",
            "/api/auth/player",
            {"name": "Nova", "character_name": "Nova V17"},
        )
        p_id = p_auth["player_id"]
        p_token = p_auth["token"]

        ws_dm = websocket.create_connection(f"{WS_URL}?role=dm&token={dm_token}", timeout=5)
        ws_p = websocket.create_connection(f"{WS_URL}?role=player&player_id={p_id}&token={p_token}", timeout=5)
        try:
            init_dm = ws_recv_until(ws_dm, "state")["data"]
            ws_recv_until(ws_p, "state")
            big_map_id = init_dm["active_map_id"]
            p_tok = next(t for t in init_dm["tokens"] if t.get("owner_player_id") == p_id and t["map_id"] == big_map_id)

            # 2. No-Go Zones: rect + painted brush + erase opening
            ack_ng1, _ = ws_call(
                ws_dm,
                "ng1",
                "no_go_stroke",
                {"map_id": big_map_id, "op": "stroke", "mode": "block", "shape": "rect", "x": 100, "y": 100, "w": 200, "h": 200},
            )
            self.assertTrue(ack_ng1["ok"])
            ack_ng2, _ = ws_call(
                ws_dm,
                "ng2",
                "no_go_stroke",
                {"map_id": big_map_id, "op": "stroke", "mode": "block", "shape": "path", "r": 35, "points": [[450, 150], [520, 150]]},
            )
            self.assertTrue(ack_ng2["ok"])

            # Player blocked from moving into rect No-Go Zone AND painted No-Go Zone
            ack_blk1, _ = ws_call(ws_p, "pm1", "move_token", {"token_id": p_tok["id"], "x": 180, "y": 180})
            self.assertFalse(ack_blk1["ok"])
            self.assertIn("Out of bounds", ack_blk1["error"])

            ack_blk2, _ = ws_call(ws_p, "pm2", "move_token", {"token_id": p_tok["id"], "x": 485, "y": 150})
            self.assertFalse(ack_blk2["ok"])

            # DM erases an opening in the rect No-Go Zone -> Player CAN move there now!
            ack_er, _ = ws_call(
                ws_dm,
                "ng3",
                "no_go_stroke",
                {"map_id": big_map_id, "op": "stroke", "mode": "erase", "shape": "circle", "x": 180, "y": 180, "r": 45},
            )
            self.assertTrue(ack_er["ok"])
            ack_ok1, _ = ws_call(ws_p, "pm3", "move_token", {"token_id": p_tok["id"], "x": 180, "y": 180})
            self.assertTrue(ack_ok1["ok"])

            # DM can still move any token even inside a blocked No-Go Zone (complete DM control)
            ack_dm_mv, _ = ws_call(ws_dm, "dm_mv1", "move_token", {"token_id": p_tok["id"], "x": 120, "y": 120})
            self.assertTrue(ack_dm_mv["ok"])

            # 3. Room First-Time Approval -> Unlocked Free Entry -> DM Re-Lock Toggle
            ack_rm, _ = ws_call(
                ws_dm,
                "rm_v17",
                "create_blank_room",
                {"name": "Armory Chamber", "parent_map_id": big_map_id, "width": 960, "height": 640},
            )
            self.assertTrue(ack_rm["ok"])
            room_id = ack_rm["map"]["id"]
            self.assertFalse(ack_rm["map"]["player_unlocked"])

            ack_prt, _ = ws_call(
                ws_dm,
                "prt_v17",
                "add_map_portal",
                {"map_id": big_map_id, "kind": "room_box", "label": "Armory Door", "target_map_id": room_id, "x": 600, "y": 200, "w": 120, "h": 100},
            )
            self.assertTrue(ack_prt["ok"])
            prt_id = ack_prt["portal"]["id"]

            # First visit by player -> must ask DM for approval!
            ack_v1, _ = ws_call(ws_p, "pv1", "enter_portal", {"map_id": big_map_id, "portal_id": prt_id})
            self.assertFalse(ack_v1["ok"])
            self.assertTrue(ack_v1["can_request_approval"])

            ack_req, _ = ws_call(ws_p, "pv2", "request_approval", ack_v1["approval_hint"])
            self.assertTrue(ack_req["ok"])
            ack_apr, st_apr = ws_call(ws_dm, "dm_apr17", "resolve_approval", {"request_id": ack_req["request"]["id"], "approved": True})
            self.assertTrue(ack_apr["ok"])
            armory_now = next(m for m in st_apr["maps"] if m["id"] == room_id)
            self.assertTrue(armory_now["player_unlocked"])

            # Second visit by player (after switching party back to Big Map) -> unlocked, NO DM approval needed!
            ws_call(ws_dm, "dm_back_bm", "select_map", {"map_id": big_map_id})
            ack_v2, _ = ws_call(ws_p, "pv3", "enter_portal", {"map_id": big_map_id, "portal_id": prt_id})
            self.assertTrue(ack_v2["ok"])
            self.assertTrue(ack_v2["unlocked"])

            # DM re-locks the room from the DM panel -> player must ask DM again!
            ack_relock, st_relock = ws_call(ws_dm, "dm_lock17", "set_room_lock", {"map_id": room_id, "locked": True})
            self.assertTrue(ack_relock["ok"])
            self.assertFalse(ack_relock["player_unlocked"])
            ack_v3, _ = ws_call(ws_p, "pv4", "enter_portal", {"map_id": big_map_id, "portal_id": prt_id})
            self.assertFalse(ack_v3["ok"])
            self.assertTrue(ack_v3["can_request_approval"])

            # 4. DM Master Control (Lockout + Screen Mirror with Player Fog preserved)
            ack_mc_on, _ = ws_call(ws_dm, "mc1", "update_settings", {"master_control_active": True})
            self.assertTrue(ack_mc_on["ok"])

            # DM syncs viewport -> player receives dm_viewport packet!
            ack_vp, _ = ws_call(ws_dm, "mc2", "dm_viewport_sync", {"map_id": room_id, "cx": 480, "cy": 320, "zoom": 1.35})
            self.assertTrue(ack_vp["ok"])

            saw_vp = False
            saw_room_in_mirror = False
            for _ in range(15):
                ws_p.settimeout(0.3)
                try:
                    fr = json.loads(ws_p.recv())
                    if fr.get("type") == "dm_viewport" and fr["viewport"]["map_id"] == room_id:
                        saw_vp = True
                    elif fr.get("type") == "state" and any(m["id"] == room_id for m in fr["data"].get("maps", [])):
                        saw_room_in_mirror = True
                except Exception:
                    break
            ws_p.settimeout(5)
            self.assertTrue(saw_vp, "Player should receive live dm_viewport updates during Master Control")
            self.assertTrue(saw_room_in_mirror, "Player should receive mirrored DM map (filtered with Player Fog)")

            # Player actions are locked while Master Control is ON
            ack_locked_move, _ = ws_call(ws_p, "pm_lock", "move_token", {"token_id": p_tok["id"], "x": 350, "y": 350})
            self.assertFalse(ack_locked_move["ok"])
            self.assertIn("Master Control", ack_locked_move["error"])

            # DM turns Master Control OFF -> player controls restored!
            ack_mc_off, _ = ws_call(ws_dm, "mc3", "update_settings", {"master_control_active": False})
            self.assertTrue(ack_mc_off["ok"])
            ack_free_move, _ = ws_call(ws_p, "pm_free", "move_token", {"token_id": p_tok["id"], "x": 360, "y": 360})
            self.assertTrue(ack_free_move["ok"])
        finally:
            ws_p.close()
            ws_dm.close()

    def _latest_ws_state(self, ws: websocket.WebSocket) -> dict:
        """Read at least one state frame and drain any additional queued frames to return the freshest state."""
        latest = ws_recv_until(ws, "state")["data"]
        ws.settimeout(0.15)
        try:
            while True:
                msg = json.loads(ws.recv())
                if msg.get("type") == "state":
                    latest = msg["data"]
        except Exception:
            pass
        finally:
            ws.settimeout(5)
        return latest

    def test_rc_group_roll_prompts_blind_rolls_and_passives(self) -> None:
        """Verify DM passive stats, blind roll secrecy, physical/digital roll calls, and 1-click outcome application."""
        _, dm_auth = http_json("POST", "/api/auth/dm", {"pin": "4242"})
        dm_tok = dm_auth["token"]

        ws_dm = websocket.create_connection(f"{WS_URL}?role=dm&token={dm_tok}", timeout=5)
        ws_p1 = None
        ws_p2 = None
        try:
            ws_recv_until(ws_dm, "state")
            ws_call(ws_dm, "rst_rc", "reset_campaign", {})

            _, p1 = http_json("POST", "/api/auth/player", {"name": "Alice", "character_name": "Lyra"})
            _, p2 = http_json("POST", "/api/auth/player", {"name": "Bob", "character_name": "Bram"})
            p1_id, p2_id = p1["player_id"], p2["player_id"]

            ws_p1 = websocket.create_connection(f"{WS_URL}?role=player&player_id={p1_id}&token={p1['token']}", timeout=5)
            ws_p2 = websocket.create_connection(f"{WS_URL}?role=player&player_id={p2_id}&token={p2['token']}", timeout=5)
            self._latest_ws_state(ws_p1)
            self._latest_ws_state(ws_p2)
            dm_init = self._latest_ws_state(ws_dm)

            # 1. DM view carries computed passive stats for every seated player
            dm_p1 = next(p for p in dm_init["players"] if p["id"] == p1_id)
            self.assertIn("passives", dm_p1)
            for k in ("ac", "perception", "investigation", "insight", "spell_dc"):
                self.assertIn(k, dm_p1["passives"])

            # 2. Blind Roll Prompt: player must NOT see DC or rolled value, DM DOES see both
            ack_br, _ = ws_call(
                ws_dm,
                "br1",
                "create_roll_prompt",
                {"kind": "skill", "key": "stealth", "dc": 15, "blind": True, "target_player_ids": [p1_id]},
            )
            self.assertTrue(ack_br["ok"])
            br_id = ack_br["prompt"]["id"]

            p1_st = self._latest_ws_state(ws_p1)
            p1_br = next(pr for pr in p1_st["roll_prompts"] if pr["id"] == br_id)
            self.assertNotIn("dc", p1_br, "Hidden DC must never leak to players")
            self.assertTrue(p1_br["blind"])

            ack_resp, p1_after = ws_call(ws_p1, "br_r1", "respond_roll_prompt", {"prompt_id": br_id, "source": "digital"})
            self.assertTrue(ack_resp["ok"])
            self.assertTrue(ack_resp["blind"])
            self.assertNotIn("response", ack_resp)
            p1_br_after = next(pr for pr in p1_after["roll_prompts"] if pr["id"] == br_id)
            self.assertTrue(p1_br_after["responses"][p1_id]["responded"])
            self.assertNotIn("total", p1_br_after["responses"][p1_id], "Blind roll total must stay hidden from player")
            self.assertNotIn("passed", p1_br_after["responses"][p1_id])
            self.assertFalse(any("(Blind)" in r.get("label", "") for r in p1_after["rolls"]))

            dm_after_br = self._latest_ws_state(ws_dm)
            dm_br = next(pr for pr in dm_after_br["roll_prompts"] if pr["id"] == br_id)
            self.assertIn("total", dm_br["responses"][p1_id])
            self.assertIn("passed", dm_br["responses"][p1_id])

            # 3. Group DEX Save with Damage + Half-on-Pass + Condition-on-Fail
            ws_call(ws_dm, "hp_set1", "update_sheet", {"player_id": p1_id, "sheet": {**dm_p1["sheet"], "hp": 30, "max_hp": 30, "temp_hp": 0}})
            dm_p2 = next(p for p in dm_init["players"] if p["id"] == p2_id)
            ws_call(ws_dm, "hp_set2", "update_sheet", {"player_id": p2_id, "sheet": {**dm_p2["sheet"], "hp": 30, "max_hp": 30, "temp_hp": 0}})

            ack_fb, _ = ws_call(
                ws_dm,
                "fb1",
                "create_roll_prompt",
                {
                    "kind": "save",
                    "key": "dex",
                    "label": "Fireball DEX Save",
                    "dc": 15,
                    "blind": False,
                    "damage_expr": "20",
                    "half_on_save": True,
                    "condition_on_fail": "On Fire",
                    "target_player_ids": [p1_id, p2_id],
                },
            )
            self.assertTrue(ack_fb["ok"])
            fb_id = ack_fb["prompt"]["id"]

            # Player 1 passes (physical 18), Player 2 fails (physical 9)
            a1, _ = ws_call(ws_p1, "fb_r1", "respond_roll_prompt", {"prompt_id": fb_id, "source": "physical", "physical_mode": "total", "raw_value": 18})
            a2, _ = ws_call(ws_p2, "fb_r2", "respond_roll_prompt", {"prompt_id": fb_id, "source": "physical", "physical_mode": "total", "raw_value": 9})
            self.assertTrue(a1["ok"] and a2["ok"])

            ack_app, st_app = ws_call(
                ws_dm,
                "fb_apply",
                "apply_roll_prompt_outcomes",
                {"prompt_id": fb_id, "scope": "failed_and_half", "damage_override": 20, "apply_damage": True, "apply_condition": True},
            )
            self.assertTrue(ack_app["ok"])
            p1_post = next(p for p in st_app["players"] if p["id"] == p1_id)
            p2_post = next(p for p in st_app["players"] if p["id"] == p2_id)
            self.assertEqual(p1_post["sheet"]["hp"], 20, "Passed hero should take half damage (10)")
            self.assertNotIn("On Fire", p1_post["sheet"]["conditions"])
            self.assertEqual(p2_post["sheet"]["hp"], 10, "Failed hero should take full damage (20)")
            self.assertIn("On Fire", p2_post["sheet"]["conditions"])
        finally:
            if ws_p1:
                ws_p1.close()
            if ws_p2:
                ws_p2.close()
            ws_dm.close()

    def test_rd_saved_encounter_packs_capture_and_deploy(self) -> None:
        """Verify saving Encounter Packs, 1-click deployment + auto-initiative, and capturing map enemies."""
        _, dm_auth = http_json("POST", "/api/auth/dm", {"pin": "4242"})
        ws_dm = websocket.create_connection(f"{WS_URL}?role=dm&token={dm_auth['token']}", timeout=5)
        try:
            init_st = ws_recv_until(ws_dm, "state")["data"]
            active_map = init_st["active_map_id"]

            ack_save, _ = ws_call(
                ws_dm,
                "ep1",
                "save_encounter_pack",
                {
                    "name": "Crypt Ambush Pack",
                    "description": "2 Skeletons + 1 Ghoul",
                    "map_id": active_map,
                    "default_hidden": True,
                    "entries": [
                        {"name": "Crypt Skeleton", "cr": "1/4", "hp": 13, "ac": 13, "qty": 2, "hidden": True, "abilities": {"str": 10, "dex": 14, "con": 15, "int": 6, "wis": 8, "cha": 5}},
                        {"name": "Crypt Ghoul", "cr": "1", "hp": 22, "ac": 12, "qty": 1, "hidden": True, "abilities": {"str": 13, "dex": 15, "con": 10, "int": 7, "wis": 10, "cha": 6}},
                    ],
                },
            )
            self.assertTrue(ack_save["ok"])
            pack_id = ack_save["pack"]["id"]

            ack_dep, st_dep = ws_call(
                ws_dm,
                "ep2",
                "deploy_encounter_pack",
                {"pack_id": pack_id, "auto_roll_initiative": True},
            )
            self.assertTrue(ack_dep["ok"])
            self.assertEqual(ack_dep["spawned_count"], 3)
            self.assertTrue(st_dep["settings"]["initiative_enabled"])
            spawned_names = {t["name"] for t in ack_dep["tokens"]}
            self.assertEqual(spawned_names, {"Crypt Skeleton 1", "Crypt Skeleton 2", "Crypt Ghoul"})
            init_names = {e["name"] for e in st_dep["initiative"]["entries"]}
            self.assertTrue(spawned_names.issubset(init_names))

            # Capture active map enemies into a new pack
            ack_cap, st_cap = ws_call(ws_dm, "ep3", "capture_map_encounter_pack", {"name": "Captured Snapshot"})
            self.assertTrue(ack_cap["ok"])
            self.assertGreaterEqual(len(ack_cap["pack"]["entries"]), 3)
            self.assertTrue(any(p["id"] == ack_cap["pack"]["id"] for p in st_cap["encounter_packs"]))
        finally:
            ws_dm.close()

    def test_re_handouts_spotlight_codex_and_privacy(self) -> None:
        """Verify Handout creation, private DM notes stripping, targeted Spotlight reveal, and Party Codex notes."""
        _, dm_auth = http_json("POST", "/api/auth/dm", {"pin": "4242"})
        ws_dm = websocket.create_connection(f"{WS_URL}?role=dm&token={dm_auth['token']}", timeout=5)
        ws_p1 = None
        ws_p2 = None
        try:
            ws_recv_until(ws_dm, "state")
            ws_call(ws_dm, "rst_re", "reset_campaign", {})

            _, p1 = http_json("POST", "/api/auth/player", {"name": "Cara", "character_name": "Nyx"})
            _, p2 = http_json("POST", "/api/auth/player", {"name": "Dan", "character_name": "Toren"})
            p1_id, p2_id = p1["player_id"], p2["player_id"]

            ws_p1 = websocket.create_connection(f"{WS_URL}?role=player&player_id={p1_id}&token={p1['token']}", timeout=5)
            ws_p2 = websocket.create_connection(f"{WS_URL}?role=player&player_id={p2_id}&token={p2['token']}", timeout=5)
            self._latest_ws_state(ws_p1)
            self._latest_ws_state(ws_p2)

            ack_h, _ = ws_call(
                ws_dm,
                "h1",
                "save_handout",
                {
                    "title": "Ciphered Scroll",
                    "category": "Clue",
                    "body": "Meet beneath the northern archway at midnight.",
                    "dm_notes": "SECRET TRAP: Poison needle DC 15",
                    "visibility": "hidden",
                },
            )
            self.assertTrue(ack_h["ok"])
            hid = ack_h["handout"]["id"]

            # Hidden handout must not appear in player view
            st_p1_h = self._latest_ws_state(ws_p1)
            self.assertFalse(any(h["id"] == hid for h in st_p1_h["handouts"]))

            # Push targeted spotlight to Player 1 only -> archives to Player 1 Codex without dm_notes, stays hidden from Player 2
            ack_sp, _ = ws_call(
                ws_dm,
                "h2",
                "push_spotlight",
                {"handout_id": hid, "target": "selected", "target_player_ids": [p1_id]},
            )
            self.assertTrue(ack_sp["ok"])

            st_p1_sp = self._latest_ws_state(ws_p1)
            st_p2_sp = self._latest_ws_state(ws_p2)
            self.assertIsNotNone(st_p1_sp["active_spotlight"])
            self.assertEqual(st_p1_sp["active_spotlight"]["handout_id"], hid)
            self.assertIsNone(st_p2_sp["active_spotlight"])

            p1_entry = next(h for h in st_p1_sp["handouts"] if h["id"] == hid)
            self.assertNotIn("dm_notes", p1_entry, "DM private notes must never leak to players")
            self.assertFalse(any(h["id"] == hid for h in st_p2_sp["handouts"]))

            # Player 1 saves shared party notes on the codex entry
            ack_cn, st_p1_cn = ws_call(ws_p1, "h3", "update_codex_notes", {"handout_id": hid, "shared_notes": "Probably linked to the guild spy."})
            self.assertTrue(ack_cn["ok"])
            self.assertEqual(next(h for h in st_p1_cn["handouts"] if h["id"] == hid)["shared_notes"], "Probably linked to the guild spy.")

            # DM clears spotlight
            ack_cl, _ = ws_call(ws_dm, "h4", "clear_spotlight", {})
            self.assertTrue(ack_cl["ok"])
            self.assertIsNone(self._latest_ws_state(ws_p1)["active_spotlight"])
        finally:
            if ws_p1:
                ws_p1.close()
            if ws_p2:
                ws_p2.close()
            ws_dm.close()

    def test_rf_merchant_mode_typed_items_and_gold_splitter(self) -> None:
        """Verify Merchant Mode, typed item creation (Sword, Armor, Potion), Equip/AC/Attack sync, Drink/Heal, Sell, and Gold Splitter."""
        _, dm_auth = http_json("POST", "/api/auth/dm", {"pin": "4242"})
        ws_dm = websocket.create_connection(f"{WS_URL}?role=dm&token={dm_auth['token']}", timeout=5)
        ws_p1 = None
        try:
            ws_recv_until(ws_dm, "state")
            ws_call(ws_dm, "rst_rf", "reset_campaign", {})

            _, p1 = http_json("POST", "/api/auth/player", {"name": "Evan", "character_name": "Garrick"})
            _, p2 = http_json("POST", "/api/auth/player", {"name": "Fay", "character_name": "Sera"})
            p1_id, p2_id = p1["player_id"], p2["player_id"]

            ws_p1 = websocket.create_connection(f"{WS_URL}?role=player&player_id={p1_id}&token={p1['token']}", timeout=5)
            ws_recv_until(ws_p1, "state")

            # 1. Create a closed shop -> invisible to players
            ack_sh, _ = ws_call(ws_dm, "sh1", "save_shop", {"name": "Ironforge Emporium", "keeper_name": "Borin", "is_open": False, "buyback_rate": 0.5})
            self.assertTrue(ack_sh["ok"])
            shop_id = ack_sh["shop"]["id"]
            st_p_closed = ws_recv_until(ws_p1, "state")["data"]
            self.assertFalse(any(s["id"] == shop_id for s in st_p_closed["shops"]))

            # 2. Stock Typed Custom Sword (+save_to_library), Typed Heavy Armor, and Typed Healing Potion + Blacksmith Preset
            ack_sw, dm_sw = ws_call(
                ws_dm,
                "sh2",
                "shop_add_stock",
                {
                    "shop_id": shop_id,
                    "price_gp": 25,
                    "stock_qty": 2,
                    "save_to_library": True,
                    "item": {
                        "name": "Runed Longsword",
                        "item_type": "sword",
                        "weight": 3.0,
                        "rarity": "Uncommon",
                        "props": {
                            "subtype": "Longsword",
                            "damage_dice": "1d8",
                            "damage_type": "slashing",
                            "magic_bonus": 1,
                            "versatile_dice": "1d10",
                            "properties": ["Versatile", "Magical"],
                        },
                    },
                },
            )
            self.assertTrue(ack_sw["ok"])
            sword_stk_id = ack_sw["stock_item"]["id"]
            self.assertTrue(any(t["name"] == "Runed Longsword" and t["item_type"] == "sword" for t in dm_sw["item_templates"]))

            ack_ar, _ = ws_call(
                ws_dm,
                "sh3",
                "shop_add_stock",
                {
                    "shop_id": shop_id,
                    "price_gp": 20,
                    "stock_qty": 1,
                    "item": {
                        "name": "Dwarven Splint",
                        "item_type": "armor",
                        "weight": 55.0,
                        "rarity": "Common",
                        "props": {"armor_tier": "Heavy Armor", "base_ac": 17, "dex_cap": "none", "magic_bonus": 0, "min_str": 15, "stealth_disadvantage": True},
                    },
                },
            )
            self.assertTrue(ack_ar["ok"])
            armor_stk_id = ack_ar["stock_item"]["id"]

            ack_po, _ = ws_call(
                ws_dm,
                "sh4",
                "shop_add_stock",
                {
                    "shop_id": shop_id,
                    "price_gp": 10,
                    "stock_qty": 3,
                    "item": {
                        "name": "Alchemist's Elixir",
                        "item_type": "potion",
                        "weight": 0.5,
                        "rarity": "Common",
                        "props": {"effect_kind": "Healing", "effect_dice": "2d4+2", "action_type": "Action", "duration": "Instant", "max_uses": 1, "uses": 1},
                    },
                },
            )
            self.assertTrue(ack_po["ok"])
            potion_stk_id = ack_po["stock_item"]["id"]

            ack_pre, _ = ws_call(ws_dm, "sh5", "shop_stock_preset", {"shop_id": shop_id, "preset": "blacksmith"})
            self.assertTrue(ack_pre["ok"])
            self.assertGreater(ack_pre["added"], 10)

            # Open the shop!
            ws_call(ws_dm, "sh6", "save_shop", {"id": shop_id, "is_open": True})

            # 3. 1-Click Party Gold Splitter (101 gp split evenly between 2 players -> 50 gp 5 sp each!)
            ack_gs, dm_gs = ws_call(ws_dm, "gs1", "split_party_gold", {"gp": 101, "player_ids": [p1_id, p2_id]})
            self.assertTrue(ack_gs["ok"])
            self.assertEqual(ack_gs["each_cp"], 5050)
            p1_cur = next(p for p in dm_gs["players"] if p["id"] == p1_id)["sheet"]["currency"]
            self.assertEqual(p1_cur["gp"], 65)  # 15 starter + 50 split
            self.assertEqual(p1_cur["sp"], 5)

            # 4. Player buys Sword (25 gp), Armor (20 gp), Potion (10 gp) = 55 gp total -> leaves 10 gp 5 sp
            b1, _ = ws_call(ws_p1, "buy1", "shop_buy_item", {"shop_id": shop_id, "stock_id": sword_stk_id, "qty": 1, "destination": "personal"})
            b2, _ = ws_call(ws_p1, "buy2", "shop_buy_item", {"shop_id": shop_id, "stock_id": armor_stk_id, "qty": 1, "destination": "personal"})
            b3, st_after_buy = ws_call(ws_p1, "buy3", "shop_buy_item", {"shop_id": shop_id, "stock_id": potion_stk_id, "qty": 1, "destination": "personal"})
            self.assertTrue(b1["ok"] and b2["ok"] and b3["ok"])
            p1_after_buy = next(p for p in st_after_buy["players"] if p["id"] == p1_id)
            self.assertEqual(p1_after_buy["sheet"]["currency"]["gp"], 10)
            self.assertEqual(p1_after_buy["sheet"]["currency"]["sp"], 5)

            sword_itm_id = b1["item"]["id"]
            armor_itm_id = b2["item"]["id"]
            potion_itm_id = b3["item"]["id"]

            # 5. Equip Typed Sword -> auto-syncs attack entry into Character Sheet Attacks!
            eq1, st_eq1 = ws_call(ws_p1, "eq1", "toggle_equip_item", {"item_id": sword_itm_id, "sync_sheet": True})
            self.assertTrue(eq1["ok"] and eq1["equipped"])
            p1_eq1 = next(p for p in st_eq1["players"] if p["id"] == p1_id)
            self.assertTrue(any(a.get("source_item_id") == sword_itm_id and a["name"] == "Runed Longsword" for a in p1_eq1["sheet"]["attacks"]))

            # 6. Equip Typed Heavy Armor -> auto-syncs Sheet AC to 17!
            eq2, st_eq2 = ws_call(ws_p1, "eq2", "toggle_equip_item", {"item_id": armor_itm_id, "sync_sheet": True})
            self.assertTrue(eq2["ok"] and eq2["equipped"])
            self.assertEqual(eq2["ac"], 17)
            p1_eq2 = next(p for p in st_eq2["players"] if p["id"] == p1_id)
            self.assertEqual(p1_eq2["sheet"]["ac"], 17)

            # 7. Damage player then Drink Healing Potion -> auto-heals HP and consumes potion!
            ws_call(ws_dm, "hurt1", "quick_hp", {"player_id": p1_id, "delta": -12})
            use_res, st_heal = ws_call(ws_p1, "drink1", "use_item", {"item_id": potion_itm_id, "mode": "use"})
            self.assertTrue(use_res["ok"])
            self.assertGreaterEqual(use_res["healed"], 4)
            p1_healed = next(p for p in st_heal["players"] if p["id"] == p1_id)
            self.assertFalse(any(i["id"] == potion_itm_id for i in p1_healed["sheet"]["inventory"]))

            # 8. Sell Sword back to merchant at 50% buyback -> +12.5 gp (12 gp 5 sp) credited!
            sell_res, st_sold = ws_call(ws_p1, "sell1", "shop_sell_item", {"shop_id": shop_id, "item_id": sword_itm_id, "qty": 1})
            self.assertTrue(sell_res["ok"])
            self.assertAlmostEqual(sell_res["payout_gp"], 12.5, places=2)
            p1_sold = next(p for p in st_sold["players"] if p["id"] == p1_id)
            self.assertFalse(any(i["id"] == sword_itm_id for i in p1_sold["sheet"]["inventory"]))
            self.assertFalse(any(a.get("source_item_id") == sword_itm_id for a in p1_sold["sheet"]["attacks"]))
        finally:
            if ws_p1:
                ws_p1.close()
            ws_dm.close()

    def test_rg_v19_modern_web_guidance_frontend_contract(self):
        """Verify v1.9 Modern Web Guidance frontend upgrades & strict CSP integrity."""
        with urllib.request.urlopen(f"{BASE_URL}/", timeout=5) as resp:
            self.assertEqual(resp.status, 200)
            csp = resp.headers.get("Content-Security-Policy", "")
            self.assertIn("script-src 'self'", csp)
            self.assertNotIn("'unsafe-inline'", csp.split("script-src")[1].split(";")[0])
            html = resp.read().decode("utf-8")

        self.assertIn('<meta name="color-scheme" content="light dark"', html)
        self.assertIn('<script src="/static/js/theme-init.js"></script>', html)
        self.assertIn(
            '<dialog id="modal-root" class="modal-dialog" closedby="any" aria-labelledby="modal-title"></dialog>',
            html,
        )
        self.assertIn('id="btn-wifi-help"', html)
        self.assertIn('id="toast-stack" class="toast-stack" role="status" aria-live="polite"', html)

        status, lobby = http_json("GET", "/api/lobby")
        self.assertEqual(status, 200)
        self.assertIsInstance(lobby.get("all_join_urls"), list)
        self.assertGreaterEqual(len(lobby["all_join_urls"]), 1)
        self.assertEqual(lobby["all_join_urls"][0], lobby["join_url"])

        with urllib.request.urlopen(f"{BASE_URL}/static/js/theme-init.js", timeout=5) as resp:
            self.assertEqual(resp.status, 200)
            init_js = resp.read().decode("utf-8")
        self.assertIn("dnd_tabletop_theme_v1", init_js)
        self.assertIn('meta[name="color-scheme"]', init_js)

        self.assertIn("viewport-fit=cover", html)
        self.assertIn('<meta name="theme-color"', html)

        with urllib.request.urlopen(f"{BASE_URL}/static/css/styles.css", timeout=5) as resp:
            self.assertEqual(resp.status, 200)
            css = resp.read().decode("utf-8")
        self.assertIn("dialog.modal-dialog:modal", css)
        self.assertIn("overscroll-behavior: contain;", css)
        self.assertIn("transition-behavior: allow-discrete;", css)
        self.assertIn("@starting-style", css)
        self.assertIn(":user-invalid", css)
        self.assertIn("prefers-reduced-motion: reduce", css)
        self.assertIn("content-visibility: auto;", css)
        self.assertIn("@media (pointer: coarse)", css)
        self.assertIn("touch-action: manipulation;", css)
        self.assertIn("flex-direction: column-reverse;", css)

        with urllib.request.urlopen(f"{BASE_URL}/static/js/map.js", timeout=5) as resp:
            self.assertEqual(resp.status, 200)
            map_js = resp.read().decode("utf-8")
        self.assertIn("_touchPointers", map_js)
        self.assertIn("_pinchState", map_js)
        self.assertIn("_onPointerCancel", map_js)

    def test_rh_v19_security_hardening_no_file_browsing_or_rce(self):
        """Verify strict protection against path traversal, directory listing, symlink escape, zip-bombs, and seat hijack."""
        import http.client
        import zlib
        from server.pdf_parser import extract_pdf_acroform_fields

        def raw_get(path: str) -> int:
            conn = http.client.HTTPConnection("127.0.0.1", TEST_PORT, timeout=5)
            try:
                conn.request("GET", path)
                return conn.getresponse().status
            finally:
                conn.close()

        # 1. Path traversal, dotfiles, unmounted internals, and directory listings must all be blocked
        self.assertEqual(raw_get("/static/%2e%2e/server/main.py"), 400)
        self.assertEqual(raw_get("/maps/%2e%2e/campaign.db"), 400)
        self.assertEqual(raw_get("/static/.env"), 400)
        self.assertEqual(raw_get("/static/..%5cserver/main.py"), 400)
        self.assertEqual(raw_get("/static/"), 404)
        self.assertEqual(raw_get("/maps/"), 404)
        self.assertEqual(raw_get("/data/campaign.db"), 404)
        self.assertEqual(raw_get("/server/main.py"), 404)

        # 2. Symlink escape out of data/maps must be rejected (follow_symlink=False)
        maps_dir = PROJECT_DIR / "data" / "maps"
        maps_dir.mkdir(parents=True, exist_ok=True)
        sym_path = maps_dir / "_test_escape_link.txt"
        try:
            if sym_path.exists() or sym_path.is_symlink():
                sym_path.unlink()
            sym_path.symlink_to(PROJECT_DIR / "README.md")
            self.assertEqual(raw_get("/maps/_test_escape_link.txt"), 404)
        finally:
            if sym_path.exists() or sym_path.is_symlink():
                sym_path.unlink()

        # 3. Oversized character JSON (> 512 KB) must be rejected with 413
        big_payload = {"character_name": "Bloat", "notes": "A" * (600 * 1024)}
        st_big, _ = http_json("POST", "/api/characters/import-json", big_payload)
        self.assertEqual(st_big, 413)

        # 4. PDF FlateDecode zip-bomb (20 MB of zeros compressed to ~20 KB) must be safely ignored
        bomb_stream = zlib.compress(b"\x00" * (20 * 1024 * 1024))
        bomb_pdf = b"%PDF-1.7\n1 0 obj\n<< /Filter /FlateDecode >>\nstream\n" + bomb_stream + b"\nendstream\nendobj\n"
        fields = extract_pdf_acroform_fields(bomb_pdf)
        self.assertEqual(fields, {})

        # 5. Unauthenticated LAN caller cannot overwrite another player's seat via /api/characters/import-pdf
        _, dm_auth = http_json("POST", "/api/auth/dm", {"pin": "4242"})
        dm_token = dm_auth["token"]
        ws_dm = websocket.create_connection(f"{WS_URL}?role=dm&token={dm_token}", timeout=5)
        try:
            ws_recv_until(ws_dm, "state")
            ws_call(ws_dm, "sec_reset", "reset_campaign", {})
            _, p_auth = http_json("POST", "/api/auth/player", {"name": "SecHero", "character_name": "ProtectedHero"})
            p_id = p_auth["player_id"]
            p_token = p_auth["token"]

            boundary = "----SecTestBoundary"
            mini_pdf = b"%PDF-1.4\n1 0 obj\n<< /T (CharacterName) /V (Hijacked) >>\nendobj\n"
            multipart = (
                f"--{boundary}\r\n"
                f'Content-Disposition: form-data; name="player_id"\r\n\r\n'
                f"{p_id}\r\n"
                f"--{boundary}\r\n"
                f'Content-Disposition: form-data; name="file"; filename="test.pdf"\r\n'
                f"Content-Type: application/pdf\r\n\r\n"
            ).encode("utf-8") + mini_pdf + f"\r\n--{boundary}--\r\n".encode("utf-8")

            # Without token -> 403 Forbidden
            req_noauth = urllib.request.Request(BASE_URL + "/api/characters/import-pdf", data=multipart, method="POST")
            req_noauth.add_header("Content-Type", f"multipart/form-data; boundary={boundary}")
            with self.assertRaises(urllib.error.HTTPError) as ctx_err:
                urllib.request.urlopen(req_noauth, timeout=5)
            self.assertEqual(ctx_err.exception.code, 403)

            # With seat owner's X-Player-Token -> 200 OK
            req_ok = urllib.request.Request(BASE_URL + "/api/characters/import-pdf", data=multipart, method="POST")
            req_ok.add_header("Content-Type", f"multipart/form-data; boundary={boundary}")
            req_ok.add_header("X-Player-Token", p_token)
            with urllib.request.urlopen(req_ok, timeout=5) as resp:
                self.assertEqual(resp.status, 200)

            # 6. External/traversal image_url is stripped server-side
            ack_h, _ = ws_call(
                ws_dm,
                "sec_h1",
                "save_handout",
                {"title": "Test", "image_url": "https://evil.example/track.png"},
            )
            self.assertTrue(ack_h["ok"])
            self.assertEqual(ack_h["handout"]["image_url"], "")
        finally:
            ws_dm.close()

    def test_ri_v21_upgradability_low_detail_and_pointer_mode(self):
        """Verify v2.1 previous-env upgrade utility, Low Detail / on-demand rendering, and DM Pointer Mode."""
        import sqlite3
        import tempfile
        import upgrade

        # 1. Upgradability & Previous-Environment Migration (WAL-safe DB + maps + backup + linked venv)
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            old_dir = tmp_path / "DnD-Tool-v2.0"
            new_dir = tmp_path / "DnD-Tool-v2.1"
            new_dir_2 = tmp_path / "DnD-Tool-v2.1-data-only"
            (old_dir / "data" / "maps").mkdir(parents=True)
            (old_dir / ".venv" / "bin").mkdir(parents=True)
            fake_py = old_dir / ".venv" / "bin" / "python3"
            fake_py.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
            fake_py.chmod(0o755)

            # Create a WAL-mode SQLite DB in old_dir with active campaign data
            old_db = old_dir / "data" / "campaign.db"
            c_old = sqlite3.connect(str(old_db))
            c_old.execute("PRAGMA journal_mode=WAL;")
            c_old.execute("CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT);")
            c_old.execute("INSERT INTO kv VALUES ('title', 'Curse of Strahd v2.0');")
            c_old.commit()
            c_old.close()
            (old_dir / "data" / "maps" / "old_dungeon.png").write_bytes(b"\x89PNG\r\n\x1a\nOLDMAP")

            # Seed pre-existing data in new_dir so safety backup is exercised
            (new_dir / "data").mkdir(parents=True)
            (new_dir / "data" / "campaign.db").write_bytes(b"preexisting-placeholder")

            # Pointing directly at old .venv resolves parent project root & explicit venv
            resolved_root, resolved_venv = upgrade._resolve_source_root(str(old_dir / ".venv"))
            self.assertEqual(resolved_root, old_dir.resolve())
            self.assertEqual(resolved_venv, (old_dir / ".venv").resolve())

            res_link = upgrade.run_upgrade(str(old_dir), dst_root=new_dir, link_venv=True, no_pip=True)
            self.assertTrue(res_link["data"]["db_copied"])
            self.assertEqual(res_link["data"]["maps_copied"], 1)
            self.assertIsNotNone(res_link["data"]["backup_dir"])
            self.assertTrue(Path(res_link["data"]["backup_dir"]).is_dir())
            self.assertEqual(res_link["env"]["status"], "linked")
            linked_txt = (new_dir / ".dnd_linked_venv").read_text(encoding="utf-8").strip()
            self.assertEqual(linked_txt, str(fake_py.resolve()))
            self.assertEqual(
                (new_dir / "data" / "maps" / "old_dungeon.png").read_bytes(),
                b"\x89PNG\r\n\x1a\nOLDMAP",
            )

            c_new = sqlite3.connect(str(new_dir / "data" / "campaign.db"))
            row = c_new.execute("SELECT v FROM kv WHERE k = 'title';").fetchone()
            c_new.close()
            self.assertEqual(row, ("Curse of Strahd v2.0",))

            # Data-only migration skips venv cleanly
            new_dir_2.mkdir(parents=True)
            res_data = upgrade.run_upgrade(str(old_dir), dst_root=new_dir_2, data_only=True, no_pip=True)
            self.assertTrue(res_data["data"]["db_copied"])
            self.assertEqual(res_data["env"]["status"], "skipped")
            self.assertFalse((new_dir_2 / ".dnd_linked_venv").exists())

        # 2. Low Detail Mode, On-Demand Render Loop & Pointer Mode Frontend Contract
        with urllib.request.urlopen(f"{BASE_URL}/", timeout=5) as resp:
            html = resp.read().decode("utf-8")
        with urllib.request.urlopen(f"{BASE_URL}/static/js/dm.js", timeout=5) as resp:
            dm_js = resp.read().decode("utf-8")
        self.assertIn('id="btn-low-detail-toggle"', dm_js)
        self.assertIn('id="btn-controls-prefs"', dm_js)
        self.assertIn('id="btn-theme-toggle"', dm_js)
        self.assertIn('id="btn-leave-seat"', dm_js)
        self.assertIn('id="btn-top-pointer-mode"', html)
        self.assertIn('id="btn-rail-pointer-mode"', html)
        self.assertIn('id="pointer-mode-banner"', html)

        with urllib.request.urlopen(f"{BASE_URL}/static/js/theme-init.js", timeout=5) as resp:
            init_js = resp.read().decode("utf-8")
        self.assertIn("dnd_tabletop_low_detail_v1", init_js)

        with urllib.request.urlopen(f"{BASE_URL}/static/css/styles.css", timeout=5) as resp:
            css = resp.read().decode("utf-8")
        self.assertIn('data-low-detail="true"', css)
        self.assertIn("body.pointer-mode-player", css)

        with urllib.request.urlopen(f"{BASE_URL}/static/js/map.js", timeout=5) as resp:
            map_js = resp.read().decode("utf-8")
        self.assertIn("requestRender()", map_js)
        self.assertIn("_scheduleNextFrameIfNeeded(", map_js)
        self.assertIn("_drawRemotePointers(", map_js)
        self.assertIn("isPointerModeForViewer()", map_js)
        self.assertNotIn("requestAnimationFrame(tick)", map_js)

        # 3. DM Pointer Mode End-to-End WebSocket Behavior (Player Lockout + Live Pointers + DM Unlocked)
        _, dm_auth = http_json("POST", "/api/auth/dm", {"pin": "4242"})
        dm_token = dm_auth["token"]
        ws_dm = websocket.create_connection(f"{WS_URL}?role=dm&token={dm_token}", timeout=5)
        ws_p1 = None
        ws_p2 = None
        try:
            ws_recv_until(ws_dm, "state")
            ws_call(ws_dm, "v21_reset", "reset_campaign", {})

            _, p1_auth = http_json("POST", "/api/auth/player", {"name": "Alice", "character_name": "Aria"})
            _, p2_auth = http_json("POST", "/api/auth/player", {"name": "Bob", "character_name": "Bram"})
            p1_id, p1_tok = p1_auth["player_id"], p1_auth["token"]
            p2_id, p2_tok = p2_auth["player_id"], p2_auth["token"]

            ws_p1 = websocket.create_connection(f"{WS_URL}?role=player&player_id={p1_id}&token={p1_tok}", timeout=5)
            ws_p2 = websocket.create_connection(f"{WS_URL}?role=player&player_id={p2_id}&token={p2_tok}", timeout=5)
            st_p1 = ws_recv_until(ws_p1, "state")["data"]
            ws_recv_until(ws_p2, "state")

            self.assertFalse(st_p1["settings"].get("pointer_mode_active", False))
            active_map_id = st_p1["active_map_id"]
            p1_token_obj = next(t for t in st_p1["tokens"] if t.get("owner_player_id") == p1_id)

            # While Pointer Mode is OFF, player_pointer is rejected
            ack_off, _ = ws_call(ws_p1, "v21_ptr_off", "player_pointer", {"map_id": active_map_id, "x": 100, "y": 100})
            self.assertFalse(ack_off["ok"])

            # DM activates Pointer Mode
            ack_on, st_after_on = ws_call(ws_dm, "v21_ptr_on", "update_settings", {"pointer_mode_active": True})
            self.assertTrue(ack_on["ok"])
            self.assertTrue(st_after_on["settings"]["pointer_mode_active"])
            ws_recv_until(ws_p1, "state")
            ws_recv_until(ws_p2, "state")

            # Player actions (moving token, rolling dice) MUST be blocked during Pointer Mode
            ack_blk_move, _ = ws_call(
                ws_p1,
                "v21_blk_move",
                "move_token",
                {"token_id": p1_token_obj["id"], "x": 300, "y": 300},
            )
            self.assertFalse(ack_blk_move["ok"])
            self.assertIn("Pointer Mode", ack_blk_move["error"])

            ack_blk_roll, _ = ws_call(ws_p1, "v21_blk_roll", "roll_dice", {"formula": "1d20", "label": "Blocked"})
            self.assertFalse(ack_blk_roll["ok"])
            self.assertIn("Pointer Mode", ack_blk_roll["error"])

            # DM controls MUST remain 100% unlocked during Pointer Mode
            ack_dm_move, _ = ws_call(
                ws_dm,
                "v21_dm_move",
                "move_token",
                {"token_id": p1_token_obj["id"], "x": 350, "y": 240},
            )
            self.assertTrue(ack_dm_move["ok"])
            ack_dm_chest, _ = ws_call(
                ws_dm,
                "v21_dm_chest",
                "add_chest",
                {"map_id": active_map_id, "name": "DM Unlocked Chest", "x": 500, "y": 320, "locked": False, "items": []},
            )
            self.assertTrue(ack_dm_chest["ok"])

            # Player 1 points on the map -> BOTH DM and Player 2 receive live pointer broadcast with authoritative identity
            ws_p1.send(
                json.dumps(
                    {
                        "action": "player_pointer",
                        "payload": {
                            "map_id": active_map_id,
                            "x": 420.5,
                            "y": 260.2,
                            "active": True,
                            "pulse": True,
                        },
                    }
                )
            )
            dm_ptr_msg = ws_recv_until(ws_dm, "player_pointer")
            p2_ptr_msg = ws_recv_until(ws_p2, "player_pointer")
            for msg in (dm_ptr_msg, p2_ptr_msg):
                ptr = msg["pointer"]
                self.assertEqual(ptr["id"], p1_id)
                self.assertEqual(ptr["label"], "Aria")
                self.assertEqual(ptr["map_id"], active_map_id)
                self.assertEqual(ptr["x"], 420.5)
                self.assertEqual(ptr["y"], 260.2)
                self.assertTrue(ptr["active"])
                self.assertTrue(ptr["pulse"])

            # DM disables Pointer Mode -> active pointers are cleared and normal player actions resume
            ack_dis, st_after_off = ws_call(ws_dm, "v21_ptr_disable", "update_settings", {"pointer_mode_active": False})
            self.assertTrue(ack_dis["ok"])
            self.assertFalse(st_after_off["settings"]["pointer_mode_active"])
            clear_msg = ws_recv_until(ws_p2, "player_pointer")
            self.assertEqual(clear_msg["pointer"]["id"], p1_id)
            self.assertFalse(clear_msg["pointer"]["active"])

            ack_unblk, _ = ws_call(
                ws_p1,
                "v21_unblk_move",
                "move_token",
                {"token_id": p1_token_obj["id"], "x": 380, "y": 260},
            )
            self.assertTrue(ack_unblk["ok"])
        finally:
            if ws_p1:
                ws_p1.close()
            if ws_p2:
                ws_p2.close()
            ws_dm.close()

    def test_rj_v21_popout_efficiency_1080p_30fps(self):
        """Verify pop-out screen slimmed payloads, broadcast deduplication, and 1080p/30fps frontend contract."""
        # 1. Frontend 1080p / 30fps & zero-backdrop-filter contract
        with urllib.request.urlopen(f"{BASE_URL}/", timeout=5) as resp:
            html = resp.read().decode("utf-8")
        self.assertIn('id="popout-perf-badge"', html)
        self.assertIn("1080p · 30fps", html)

        with urllib.request.urlopen(f"{BASE_URL}/static/js/map.js", timeout=5) as resp:
            map_js = resp.read().decode("utf-8")
        self.assertIn("POPOUT_MAX_WIDTH = 1920", map_js)
        self.assertIn("POPOUT_MAX_HEIGHT = 1080", map_js)
        self.assertIn("POPOUT_MAX_FPS = 30", map_js)
        self.assertIn("_frameCapTimer", map_js)

        with urllib.request.urlopen(f"{BASE_URL}/static/css/styles.css", timeout=5) as resp:
            css = resp.read().decode("utf-8")
        hud_block = css.split(".popout-hud {", 1)[1].split("}", 1)[0]
        self.assertNotIn("backdrop-filter", hud_block)

        # 2. Backend pop-out WebSocket slimming & non-map broadcast deduplication
        _, dm_auth = http_json("POST", "/api/auth/dm", {"pin": "4242"})
        dm_token = dm_auth["token"]
        ws_dm = websocket.create_connection(f"{WS_URL}?role=dm&token={dm_token}", timeout=5)
        ws_pop = None
        try:
            ws_recv_until(ws_dm, "state")
            ws_call(ws_dm, "pop_reset", "reset_campaign", {})
            _, p1_auth = http_json("POST", "/api/auth/player", {"name": "Elena", "character_name": "Lyra"})
            self.assertIn("player_id", p1_auth)

            ws_pop = websocket.create_connection(
                f"{WS_URL}?role=dm&token={dm_token}&popout=1&view=player",
                timeout=5,
            )
            pop_msg = ws_recv_until(ws_pop, "state")
            pop_st = pop_msg["data"]
            self.assertEqual(pop_st["viewer"]["role"], "player")
            self.assertEqual(pop_st["viewer"]["player_id"], "__table_display__")
            self.assertEqual(pop_st["shared_inventories"], [])
            self.assertEqual(pop_st["rolls"], [])
            self.assertEqual(pop_st["shops"], [])
            self.assertEqual(pop_st["handouts"], [])
            self.assertEqual(pop_st["saved_characters"], [])
            self.assertGreaterEqual(len(pop_st["players"]), 1)
            for p_entry in pop_st["players"]:
                self.assertNotIn("inventory", p_entry.get("sheet", {}))
                self.assertNotIn("spells", p_entry.get("sheet", {}))

            active_map_id = pop_st["active_map_id"]

            # Drain the state broadcast on ws_dm caused by ws_pop connecting
            # then perform a non-map action (roll_dice) followed by a real map action (add_chest).
            # Because roll_dice does not change the slimmed pop-out snapshot, ws_pop MUST NOT receive
            # an intermediate state frame before the chest appears!
            ack_roll, _ = ws_call(ws_dm, "pop_roll", "roll_dice", {"formula": "1d20", "label": "Silent Check"})
            self.assertTrue(ack_roll["ok"])
            ack_chest, _ = ws_call(
                ws_dm,
                "pop_chest",
                "add_chest",
                {"map_id": active_map_id, "name": "Popout Sync Chest", "x": 300, "y": 220, "locked": False, "items": []},
            )
            self.assertTrue(ack_chest["ok"])

            next_pop_st = ws_recv_until(ws_pop, "state")["data"]
            chest_names = [c["name"] for c in next_pop_st["chests"]]
            self.assertIn("Popout Sync Chest", chest_names)

            # Switch pop-out to DM View -> maps/tokens/chests present, heavy DM panel catalogs stripped
            ack_dmv, dm_pop_st = ws_call(ws_pop, "pop_dmv", "set_preview_mode", {"player_id": None})
            self.assertTrue(ack_dmv["ok"])
            self.assertIsNotNone(dm_pop_st)

            self.assertEqual(dm_pop_st["viewer"]["role"], "dm")
            self.assertGreaterEqual(len(dm_pop_st["maps"]), 1)
            self.assertIn("Popout Sync Chest", [c["name"] for c in dm_pop_st["chests"]])
            self.assertEqual(dm_pop_st["enemy_templates"], [])
            self.assertEqual(dm_pop_st["item_templates"], [])
            self.assertEqual(dm_pop_st["encounter_packs"], [])
            self.assertEqual(dm_pop_st["saved_rooms"], [])
            self.assertEqual(dm_pop_st["presaved_updates"], [])
        finally:
            if ws_pop:
                ws_pop.close()
            ws_dm.close()

    def test_rk_v212_encounter_builder_role_and_approval_flow(self):
        """Verify v2.1.2 Encounter Builder role: room/stat isolation, premade BGs, move all tokens, approval load & DM close."""
        # 1. Verify all 10 premade battle map SVG backgrounds serve cleanly with HTTP 200
        bg_ids = (
            "cave", "arena", "battlefield", "forest", "tavern",
            "dungeon", "bridge", "crypt", "mountain", "ship",
        )
        for bg_id in bg_ids:
            with urllib.request.urlopen(f"{BASE_URL}/static/assets/battle_bg_{bg_id}.svg", timeout=5) as resp:
                self.assertEqual(resp.status, 200)
                body = resp.read().decode("utf-8")
                self.assertIn("<svg", body)

        # Verify frontend Encounter Builder & green self-token contract
        with urllib.request.urlopen(f"{BASE_URL}/", timeout=5) as resp:
            html = resp.read().decode("utf-8")
        self.assertIn('id="rail-btn-encounter-builder"', html)
        self.assertIn('id="btn-top-close-combat"', html)

        with urllib.request.urlopen(f"{BASE_URL}/static/js/decorations.js", timeout=5) as resp:
            dec_js = resp.read().decode("utf-8")
        self.assertIn("isEncounterBuilderMine", dec_js)
        self.assertIn("#16a34a", dec_js)

        with urllib.request.urlopen(f"{BASE_URL}/static/js/encounter_builder.js", timeout=5) as resp:
            self.assertEqual(resp.status, 200)
            eb_js = resp.read().decode("utf-8")
        self.assertIn("EncounterBuilderController", eb_js)

        with urllib.request.urlopen(f"{BASE_URL}/static/js/app.js", timeout=5) as resp:
            self.assertEqual(resp.status, 200)
            app_js = resp.read().decode("utf-8")
        self.assertIn('document.getElementById("rail-btn-encounter-builder")?.classList.toggle("hidden"', app_js)
        self.assertIn('document.getElementById("btn-top-close-combat")?.classList.toggle("hidden"', app_js)

        # 2. Full End-to-End WebSocket workflow
        _, dm_auth = http_json("POST", "/api/auth/dm", {"pin": "4242"})
        dm_token = dm_auth["token"]
        ws_dm = websocket.create_connection(f"{WS_URL}?role=dm&token={dm_token}", timeout=5)
        ws_eb = None
        ws_p2 = None
        try:
            ws_recv_until(ws_dm, "state")
            ws_call(ws_dm, "eb_reset", "reset_campaign", {})

            _, p1_auth = http_json("POST", "/api/auth/player", {"name": "Alice", "character_name": "Aria"})
            _, p2_auth = http_json("POST", "/api/auth/player", {"name": "Bob", "character_name": "Bram"})
            p1_id, p1_tok = p1_auth["player_id"], p1_auth["token"]
            p2_id, p2_tok = p2_auth["player_id"], p2_auth["token"]

            ws_eb = websocket.create_connection(f"{WS_URL}?role=player&player_id={p1_id}&token={p1_tok}", timeout=5)
            ws_p2 = websocket.create_connection(f"{WS_URL}?role=player&player_id={p2_id}&token={p2_tok}", timeout=5)
            st_eb_init = ws_recv_until(ws_eb, "state")["data"]
            ws_recv_until(ws_p2, "state")

            starter_map_id = st_eb_init["active_map_id"]

            # Normal player CANNOT create encounter rooms or move other players / enemies
            ack_denied, _ = ws_call(
                ws_eb, "eb_create_denied", "builder_create_encounter", {"name": "No Perm", "background_id": "cave"}
            )
            self.assertFalse(ack_denied["ok"])

            enemy_tok = next(t for t in st_eb_init["tokens"] if t["faction"] == "enemy")
            p1_tok_obj = next(t for t in st_eb_init["tokens"] if t.get("owner_player_id") == p1_id)
            p2_tok_obj = next(t for t in st_eb_init["tokens"] if t.get("owner_player_id") == p2_id)
            ack_mv_denied, _ = ws_call(ws_eb, "eb_mv_en_no", "move_token", {"token_id": enemy_tok["id"], "x": 500, "y": 400})
            self.assertFalse(ack_mv_denied["ok"])

            # DM creates a separate unlocked room & assigns Alice as Encounter Builder
            ack_rm, _ = ws_call(
                ws_dm,
                "eb_dm_room",
                "create_blank_room",
                {"name": "DM Secret Vault"},
            )
            self.assertTrue(ack_rm["ok"])
            secret_room_id = ack_rm["map"]["id"]

            # Explicitly set DM room unlocked just in case add_map defaults locked
            ws_call(ws_dm, "eb_dm_unlock", "set_room_lock", {"map_id": secret_room_id, "locked": False})

            ack_assign, _ = ws_call(
                ws_dm,
                "eb_assign",
                "update_player_permissions",
                {"player_id": p1_id, "permissions": {"is_encounter_builder": True}},
            )
            self.assertTrue(ack_assign["ok"])

            # Fetch latest state for Encounter Builder (Alice)
            # Send a harmless ping/action? Better: drain up to current state by reading after assign
            st_eb = None
            ws_eb.settimeout(2.0)
            while True:
                try:
                    m = json.loads(ws_eb.recv())
                    if m.get("type") == "state":
                        st_eb = m["data"]
                except Exception:
                    break
            ws_eb.settimeout(5.0)
            self.assertIsNotNone(st_eb)
            self.assertTrue(st_eb["viewer"]["permissions"]["is_encounter_builder"])
            self.assertEqual(len(st_eb["encounter_builder_backgrounds"]), 10)

            # Isolation check: Encounter Builder MUST NOT see DM's other room (even unlocked!)
            eb_map_ids = {m["id"] for m in st_eb["maps"]}
            self.assertEqual(eb_map_ids, {starter_map_id})
            self.assertNotIn(secret_room_id, eb_map_ids)

            # Zero stats check on ALL enemy tokens AND other players' tokens/sheets
            eb_enemy = next(t for t in st_eb["tokens"] if t["id"] == enemy_tok["id"])
            for k in ("hp", "max_hp", "temp_hp", "hp_ratio", "hp_status"):
                self.assertIsNone(eb_enemy.get(k))
            eb_p2_tok = next(t for t in st_eb["tokens"] if t["id"] == p2_tok_obj["id"])
            for k in ("hp", "max_hp", "temp_hp", "hp_ratio", "hp_status"):
                self.assertIsNone(eb_p2_tok.get(k))

            eb_p2_entry = next(p for p in st_eb["players"] if p["id"] == p2_id)
            self.assertTrue(eb_p2_entry.get("sheet_hidden"))
            self.assertEqual(set(eb_p2_entry["sheet"].keys()), {"character_name"})

            # Encounter Builder CAN move own token, other player token, AND enemy token!
            self.assertTrue(ws_call(ws_eb, "eb_mv_self", "move_token", {"token_id": p1_tok_obj["id"], "x": 300, "y": 300})[0]["ok"])
            self.assertTrue(ws_call(ws_eb, "eb_mv_p2", "move_token", {"token_id": p2_tok_obj["id"], "x": 380, "y": 300})[0]["ok"])
            self.assertTrue(ws_call(ws_eb, "eb_mv_en", "move_token", {"token_id": enemy_tok["id"], "x": 700, "y": 350})[0]["ok"])

            # Normal player (Bob) STILL cannot move Alice or enemies
            self.assertFalse(ws_call(ws_p2, "p2_mv_p1", "move_token", {"token_id": p1_tok_obj["id"], "x": 100, "y": 100})[0]["ok"])
            self.assertFalse(ws_call(ws_p2, "p2_mv_en", "move_token", {"token_id": enemy_tok["id"], "x": 100, "y": 100})[0]["ok"])

            # Encounter Builder creates a draft room with Arena background, adds 2 monsters, moves one
            ack_cr, st_after_cr = ws_call(
                ws_eb,
                "eb_cr_enc",
                "builder_create_encounter",
                {"name": "Gladiator Pit", "background_id": "arena", "include_party": True},
            )
            self.assertTrue(ack_cr["ok"])
            enc_id = ack_cr["encounter"]["id"]
            self.assertEqual(ack_cr["encounter"]["image_url"], "/static/assets/battle_bg_arena.svg")
            self.assertEqual(len(ack_cr["encounter"]["tokens"]), 2)

            ack_am, _ = ws_call(
                ws_eb,
                "eb_add_mon",
                "builder_add_token",
                {"encounter_id": enc_id, "faction": "enemy", "name": "Arena Brute", "size": "large", "count": 2},
            )
            self.assertTrue(ack_am["ok"])
            self.assertEqual(len(ack_am["tokens"]), 2)
            brute_id = ack_am["tokens"][0]["id"]

            ack_mv_draft, _ = ws_call(
                ws_eb,
                "eb_mv_draft",
                "builder_move_token",
                {"encounter_id": enc_id, "token_id": brute_id, "x": 960, "y": 480},
            )
            self.assertTrue(ack_mv_draft["ok"])

            # Normal player CANNOT see Encounter Builder's draft rooms
            ws_p2.settimeout(1.5)
            st_p2 = None
            while True:
                try:
                    m = json.loads(ws_p2.recv())
                    if m.get("type") == "state":
                        st_p2 = m["data"]
                except Exception:
                    break
            ws_p2.settimeout(5.0)
            self.assertIsNotNone(st_p2)
            self.assertEqual(st_p2["builder_encounters"], [])

            # Encounter Builder requests DM to load encounter -> DM approves -> live room loads!
            ack_req, _ = ws_call(ws_eb, "eb_req_load", "builder_request_load_encounter", {"encounter_id": enc_id})
            self.assertTrue(ack_req["ok"])
            req_id = ack_req["request"]["id"]
            self.assertEqual(ack_req["request"]["action_type"], "load_builder_encounter")

            ack_apr, st_dm_live = ws_call(ws_dm, "dm_apr_eb", "resolve_approval", {"request_id": req_id, "approved": True})
            self.assertTrue(ack_apr["ok"])
            self.assertIsNotNone(st_dm_live)
            live_map_id = st_dm_live["active_map_id"]
            live_map = next(m for m in st_dm_live["maps"] if m["id"] == live_map_id)
            self.assertEqual(live_map["map_kind"], "builder_encounter")
            self.assertEqual(live_map["image_url"], "/static/assets/battle_bg_arena.svg")
            self.assertIsNotNone(st_dm_live["active_builder_combat"])

            live_enemies = [t for t in st_dm_live["tokens"] if t["map_id"] == live_map_id and t["faction"] == "enemy"]
            live_players = [t for t in st_dm_live["tokens"] if t["map_id"] == live_map_id and t["faction"] == "player"]
            self.assertEqual(len(live_enemies), 2)
            self.assertEqual(len(live_players), 2)

            # Encounter Builder can add a monster live & move it on the active encounter map
            ack_live_add, _ = ws_call(
                ws_eb, "eb_live_add", "builder_live_add_token", {"faction": "enemy", "name": "Reinforcement", "size": "medium", "count": 1}
            )
            self.assertTrue(ack_live_add["ok"])
            new_tid = ack_live_add["token_ids"][0]
            self.assertTrue(ws_call(ws_eb, "eb_live_mv", "move_token", {"token_id": new_tid, "x": 850, "y": 500})[0]["ok"])

            # Non-DM cannot close combat
            self.assertFalse(ws_call(ws_eb, "eb_close_no", "close_builder_combat", {})[0]["ok"])

            # DM closes combat -> returns everyone to previous map, removes temp map/monsters, keeps draft room
            ack_close, st_dm_after = ws_call(ws_dm, "dm_close_eb", "close_builder_combat", {})
            self.assertTrue(ack_close["ok"])
            self.assertIsNone(st_dm_after["active_builder_combat"])
            self.assertEqual(st_dm_after["active_map_id"], starter_map_id)
            self.assertFalse(any(m["id"] == live_map_id for m in st_dm_after["maps"]))
            self.assertTrue(any(e["id"] == enc_id for e in st_dm_after["builder_encounters"]))
            p1_back = next(t for t in st_dm_after["tokens"] if t.get("owner_player_id") == p1_id)
            p2_back = next(t for t in st_dm_after["tokens"] if t.get("owner_player_id") == p2_id)
            self.assertEqual(p1_back["map_id"], starter_map_id)
            self.assertEqual(p2_back["map_id"], starter_map_id)
        finally:
            if ws_eb:
                ws_eb.close()
            if ws_p2:
                ws_p2.close()
            ws_dm.close()

    def test_rl_v22_qol_suite(self):
        """Verify v2.2 QoL suite: defaults, XL/XXL resize, duplicate/compendium, batch, undo/redo, conc, AoE, bookmarks, notepads, backups, rate limiter."""
        # Verify frontend v2.2 asset & element contract
        with urllib.request.urlopen(f"{BASE_URL}/", timeout=5) as resp:
            html = resp.read().decode("utf-8")
        for needle in (
            'id="rail-btn-notepad"',
            'id="btn-top-undo"',
            'id="btn-top-redo"',
            'id="btn-top-cmd-palette"',
            'id="turn-alert-banner"',
            'id="aoe-subbar"',
            'id="map-bookmarks-popover"',
            'id="map-zoom-sens-popover"',
            'id="cmd-palette-dialog"',
            'id="btn-map-focus-party"',
            'id="btn-map-ruler"',
            'id="btn-map-aoe"',
            'id="btn-map-selectbox"',
            'id="btn-map-lock-props"',
            'id="btn-map-zoom-sens"',
        ):
            self.assertIn(needle, html)

        for js_path in ("/static/js/notepad.js", "/static/js/command_palette.js"):
            with urllib.request.urlopen(f"{BASE_URL}{js_path}", timeout=5) as resp:
                self.assertEqual(resp.status, 200)

        _, dm_auth = http_json("POST", "/api/auth/dm", {"pin": "4242"})
        dm_token = dm_auth["token"]
        ws_dm = websocket.create_connection(f"{WS_URL}?role=dm&token={dm_token}", timeout=5)
        ws_p1 = None
        ws_p2 = None
        ws_spam = None
        try:
            ws_recv_until(ws_dm, "state")
            ws_call(ws_dm, "qol_reset", "reset_campaign", {})

            _, p1_auth = http_json("POST", "/api/auth/player", {"name": "Alice", "character_name": "Aria"})
            _, p2_auth = http_json("POST", "/api/auth/player", {"name": "Bob", "character_name": "Bram"})
            p1_id, p1_tok = p1_auth["player_id"], p1_auth["token"]
            p2_id, p2_tok = p2_auth["player_id"], p2_auth["token"]
            ws_p1 = websocket.create_connection(f"{WS_URL}?role=player&player_id={p1_id}&token={p1_tok}", timeout=5)
            ws_p2 = websocket.create_connection(f"{WS_URL}?role=player&player_id={p2_id}&token={p2_tok}", timeout=5)
            st_p1_init = ws_recv_until(ws_p1, "state")["data"]
            ws_recv_until(ws_p2, "state")

            # 1. Default snap_to_grid is False on starter maps and newly created blank rooms
            for m in st_p1_init["maps"]:
                self.assertFalse(m.get("snap_to_grid", True))

            ack_room, st_dm = ws_call(
                ws_dm, "qol_new_room", "create_blank_room", {"name": "Grand Hall", "width": 1600, "height": 1000, "grid_size": 50}
            )
            self.assertTrue(ack_room["ok"])
            room_id = ack_room["map"]["id"]
            self.assertFalse(ack_room["map"]["snap_to_grid"])
            ws_call(ws_dm, "qol_sel_room", "select_map", {"map_id": room_id})

            # 2. Add token + resize to XL (4800x3200) & XXL (7680x4800) with proportional scale_objects & float grid_size/offset
            ack_tok, _ = ws_call(
                ws_dm,
                "qol_add_gob",
                "add_token",
                {"map_id": room_id, "name": "Goblin", "faction": "enemy", "hp": 20, "max_hp": 20, "ac": 13, "x": 400, "y": 250},
            )
            self.assertTrue(ack_tok["ok"])
            gob1_id = ack_tok["token"]["id"]

            ack_xl, st_xl = ws_call(
                ws_dm,
                "qol_resize_xl",
                "update_map",
                {
                    "map_id": room_id,
                    "width": 4800,
                    "height": 3200,
                    "scale_objects": True,
                    "grid_size": 37.5,
                    "grid_offset_x": 12.25,
                    "grid_offset_y": -8.5,
                },
            )
            self.assertTrue(ack_xl["ok"])
            rm_xl = next(m for m in st_xl["maps"] if m["id"] == room_id)
            self.assertEqual((rm_xl["width"], rm_xl["height"]), (4800, 3200))
            self.assertAlmostEqual(rm_xl["grid_size"], 37.5, places=2)
            self.assertAlmostEqual(rm_xl["grid_offset_x"], 12.25, places=2)
            self.assertAlmostEqual(rm_xl["grid_offset_y"], -8.5, places=2)
            gob1_xl = next(t for t in st_xl["tokens"] if t["id"] == gob1_id)
            self.assertAlmostEqual(gob1_xl["x"], 1200.0, delta=2.0)  # 400 * (4800/1600)
            self.assertAlmostEqual(gob1_xl["y"], 800.0, delta=2.0)   # 250 * (3200/1000)

            ack_xxl, st_xxl = ws_call(
                ws_dm, "qol_resize_xxl", "update_map", {"map_id": room_id, "width": 7680, "height": 4800, "grid_size": 8.0}
            )
            self.assertTrue(ack_xxl["ok"])
            rm_xxl = next(m for m in st_xxl["maps"] if m["id"] == room_id)
            self.assertEqual((rm_xxl["width"], rm_xxl["height"]), (7680, 4800))
            self.assertAlmostEqual(rm_xxl["grid_size"], 8.0, places=2)

            # 3. Duplicate token adjacent + auto-numbering + ring_color, plus chest/decoration/marker duplicates
            ack_dup, _ = ws_call(ws_dm, "qol_dup_gob", "duplicate_token", {"token_id": gob1_id})
            self.assertTrue(ack_dup["ok"])
            gob2 = ack_dup["token"]
            gob2_id = gob2["id"]
            self.assertIn("2", gob2["name"])
            self.assertTrue(bool(gob2.get("ring_color")))
            self.assertNotEqual((gob2["x"], gob2["y"]), (gob1_xl["x"], gob1_xl["y"]))

            ack_ch, _ = ws_call(
                ws_dm,
                "qol_add_ch",
                "add_chest",
                {
                    "map_id": room_id,
                    "name": "Vault Chest",
                    "x": 500,
                    "y": 500,
                    "items": [{"name": "Sunblade Relic", "qty": 1, "item_type": "weapon", "damage": "1d8"}],
                },
            )
            self.assertTrue(ack_ch["ok"])
            ch_id = ack_ch["chest"]["id"]
            ack_dup_ch, _ = ws_call(ws_dm, "qol_dup_ch", "duplicate_chest", {"chest_id": ch_id})
            self.assertTrue(ack_dup_ch["ok"])
            self.assertNotEqual(ack_dup_ch["chest"]["id"], ch_id)

            ack_dec, _ = ws_call(
                ws_dm, "qol_add_dec", "add_map_decoration", {"map_id": room_id, "kind": "brazier", "label": "Iron Brazier", "x": 600, "y": 400}
            )
            self.assertTrue(ack_dec["ok"])
            dec_id = ack_dec["decoration"]["id"]
            ack_dup_dec, _ = ws_call(ws_dm, "qol_dup_dec", "duplicate_map_decoration", {"map_id": room_id, "decoration_id": dec_id})
            self.assertTrue(ack_dup_dec["ok"])
            self.assertNotEqual(ack_dup_dec["decoration"]["id"], dec_id)

            ack_mk, _ = ws_call(
                ws_dm, "qol_add_mk", "add_map_marker", {"map_id": room_id, "label": "Secret Lever", "x": 700, "y": 400}
            )
            self.assertTrue(ack_mk["ok"])
            mk_id = ack_mk["marker"]["id"]
            ack_dup_mk, _ = ws_call(ws_dm, "qol_dup_mk", "duplicate_map_marker", {"map_id": room_id, "marker_id": mk_id})
            self.assertTrue(ack_dup_mk["ok"])
            self.assertNotEqual(ack_dup_mk["marker"]["id"], mk_id)

            # 4. Save map entities to compendium (token, chest, decoration)
            ack_st, st_after_save = ws_call(
                ws_dm, "qol_save_tok", "save_map_entity_to_compendium", {"entity_type": "token", "entity_id": gob2_id}
            )
            self.assertTrue(ack_st["ok"])
            self.assertTrue(any(t["name"] == "Goblin" for t in st_after_save["enemy_templates"]))

            ack_sc, st_after_save = ws_call(
                ws_dm, "qol_save_ch", "save_map_entity_to_compendium", {"entity_type": "chest", "entity_id": ch_id}
            )
            self.assertTrue(ack_sc["ok"])
            self.assertTrue(any(i["name"] == "Sunblade Relic" for i in st_after_save["item_templates"]))

            ack_sd, st_after_save = ws_call(
                ws_dm, "qol_save_dec", "save_map_entity_to_compendium", {"entity_type": "decoration", "entity_id": dec_id, "map_id": room_id}
            )
            self.assertTrue(ack_sd["ok"])
            self.assertTrue(any(d["name"] == "Iron Brazier" for d in st_after_save["saved_decorations"]))

            # 5. Multi-select batch operations
            ack_bm, st_bm = ws_call(
                ws_dm,
                "qol_batch_mv",
                "batch_move_tokens",
                {"moves": [{"token_id": gob1_id, "x": 900, "y": 900}, {"token_id": gob2_id, "x": 980, "y": 900}]},
            )
            self.assertTrue(ack_bm["ok"])
            g1_mv = next(t for t in st_bm["tokens"] if t["id"] == gob1_id)
            self.assertAlmostEqual(g1_mv["x"], 900.0, delta=1.0)

            ack_bu, st_bu = ws_call(
                ws_dm, "qol_batch_upd", "batch_update_tokens", {"token_ids": [gob1_id, gob2_id], "patch": {"hidden": True}}
            )
            self.assertTrue(ack_bu["ok"])
            self.assertTrue(all(t["hidden"] for t in st_bu["tokens"] if t["id"] in (gob1_id, gob2_id)))

            ack_bd, st_bd = ws_call(ws_dm, "qol_batch_dup", "batch_duplicate_tokens", {"token_ids": [gob1_id, gob2_id]})
            self.assertTrue(ack_bd["ok"])
            new_ids = [t["id"] for t in ack_bd["tokens"]]
            self.assertEqual(len(new_ids), 2)

            ack_bdel, st_bdel = ws_call(ws_dm, "qol_batch_del", "batch_delete_tokens", {"token_ids": new_ids})
            self.assertTrue(ack_bdel["ok"])
            self.assertFalse(any(t["id"] in new_ids for t in st_bdel["tokens"]))

            # 6. Undo / Redo reverts and reapplies batch_delete_tokens
            self.assertGreater(st_bdel.get("undo_count", 0), 0)
            ack_undo, st_undo = ws_call(ws_dm, "qol_undo", "undo_action", {})
            self.assertTrue(ack_undo["ok"])
            self.assertTrue(any(t["id"] in new_ids for t in st_undo["tokens"]))
            self.assertGreater(st_undo.get("redo_count", 0), 0)

            ack_redo, st_redo = ws_call(ws_dm, "qol_redo", "redo_action", {})
            self.assertTrue(ack_redo["ok"])
            self.assertFalse(any(t["id"] in new_ids for t in st_redo["tokens"]))

            # 7. Concentration DC reminder on update_token & quick_hp (+ Dead toggle)
            ack_conc, _ = ws_call(
                ws_dm, "qol_set_conc", "update_token", {"token_id": gob1_id, "toggle_condition": "Concentrating"}
            )
            self.assertTrue(ack_conc["ok"])
            ack_dmg, _ = ws_call(ws_dm, "qol_dmg_conc", "update_token", {"token_id": gob1_id, "hp": 6})
            self.assertTrue(ack_dmg["ok"])
            self.assertIn("concentration_dc", ack_dmg)
            self.assertEqual(ack_dmg["concentration_dc"], 10)

            ack_dead, st_dead = ws_call(ws_dm, "qol_set_dead", "update_token", {"token_id": gob1_id, "toggle_condition": "Dead"})
            self.assertTrue(ack_dead["ok"])
            g1_d = next(t for t in st_dead["tokens"] if t["id"] == gob1_id)
            self.assertIn("Dead", g1_d.get("conditions", []))

            p1_sheet = next(p for p in st_dead["players"] if p["id"] == p1_id)["sheet"]
            p1_sheet_upd = dict(p1_sheet, conditions=["Concentrating"], hp=20, max_hp=20)
            ack_p1c, _ = ws_call(ws_p1, "qol_p1_conc", "update_sheet", {"player_id": p1_id, "sheet": p1_sheet_upd})
            self.assertTrue(ack_p1c["ok"])
            ack_qhp, _ = ws_call(ws_dm, "qol_qhp_conc", "quick_hp", {"player_id": p1_id, "mode": "damage", "amount": 10})
            self.assertTrue(ack_qhp["ok"])
            self.assertIn("concentration_dc", ack_qhp)

            # 8. Initiative Turn Alert & On Deck targeted player toasts
            ws_call(ws_dm, "qol_init_on", "initiative_toggle", {"enabled": True})
            ws_call(ws_dm, "qol_init_p1", "initiative_submit", {"name": "Aria", "player_id": p1_id, "faction": "player", "source": "physical", "value": 20})
            ws_call(ws_dm, "qol_init_p2", "initiative_submit", {"name": "Bram", "player_id": p2_id, "faction": "player", "source": "physical", "value": 15})
            ws_p2.settimeout(1.0)
            ws_p1.settimeout(1.0)
            # Drain buffered messages
            for sock in (ws_p1, ws_p2):
                while True:
                    try:
                        sock.recv()
                    except Exception:
                        break
            ack_next, _ = ws_call(ws_dm, "qol_init_next", "initiative_next", {})
            self.assertTrue(ack_next["ok"])
            p2_toasts = []
            p1_toasts = []
            for _ in range(8):
                try:
                    m = json.loads(ws_p2.recv())
                    if m.get("type") == "toast":
                        p2_toasts.append(m.get("message", ""))
                except Exception:
                    break
            for _ in range(8):
                try:
                    m = json.loads(ws_p1.recv())
                    if m.get("type") == "toast":
                        p1_toasts.append(m.get("message", ""))
                except Exception:
                    break
            ws_p1.settimeout(5.0)
            ws_p2.settimeout(5.0)
            self.assertTrue(any("turn" in t.lower() for t in p2_toasts), f"Expected turn toast for P2, got {p2_toasts}")
            self.assertTrue(any("on deck" in t.lower() or "next" in t.lower() for t in p1_toasts), f"Expected on-deck toast for P1, got {p1_toasts}")

            # 9. DM map_ping recenter=True allowed; Player recenter=True stripped to False
            ws_p1.send(json.dumps({"id": "qol_dm_ping_sub", "action": "noop_ignore"}))
            ws_call(ws_dm, "qol_dm_ping", "map_ping", {"map_id": room_id, "x": 321, "y": 654, "recenter": True})
            dm_ping_msg = ws_recv_until(ws_p1, "map_ping")
            self.assertTrue(dm_ping_msg.get("recenter"))

            ws_call(ws_p2, "qol_p2_ping", "map_ping", {"map_id": room_id, "x": 111, "y": 222, "recenter": True})
            p2_ping_msg = ws_recv_until(ws_p1, "map_ping")
            self.assertFalse(p2_ping_msg.get("recenter"))

            # 10. AoE templates & Camera Bookmarks
            ack_aoe, st_aoe = ws_call(
                ws_dm,
                "qol_aoe_add",
                "add_aoe_template",
                {"map_id": room_id, "shape": "circle", "x": 1000, "y": 1000, "radius_ft": 20, "color": "#f59e0b", "label": "Fireball"},
            )
            self.assertTrue(ack_aoe["ok"])
            aoe_id = ack_aoe["template"]["id"]
            self.assertTrue(any(a["id"] == aoe_id for a in st_aoe["aoe_templates"]))
            ack_aoe_del, st_aoe_del = ws_call(ws_dm, "qol_aoe_del", "delete_aoe_template", {"template_id": aoe_id})
            self.assertTrue(ack_aoe_del["ok"])
            self.assertFalse(any(a["id"] == aoe_id for a in st_aoe_del["aoe_templates"]))
            ws_call(ws_dm, "qol_aoe_add2", "add_aoe_template", {"map_id": room_id, "shape": "cone", "x": 900, "y": 900, "radius_ft": 15})
            ack_aoe_clr, st_aoe_clr = ws_call(ws_dm, "qol_aoe_clr", "clear_aoe_templates", {"map_id": room_id})
            self.assertTrue(ack_aoe_clr["ok"])
            self.assertEqual([a for a in st_aoe_clr["aoe_templates"] if a["map_id"] == room_id], [])

            ack_bm, st_bm2 = ws_call(
                ws_dm, "qol_bm_add", "add_camera_bookmark", {"map_id": room_id, "name": "Boss Gate", "x": 2400, "y": 1600, "zoom": 1.25}
            )
            self.assertTrue(ack_bm["ok"])
            bm_id = ack_bm["bookmark"]["id"]
            rm_bm = next(m for m in st_bm2["maps"] if m["id"] == room_id)
            self.assertTrue(any(b["id"] == bm_id for b in rm_bm["camera_bookmarks"]))
            ack_bm_del, st_bm_del = ws_call(ws_dm, "qol_bm_del", "delete_camera_bookmark", {"map_id": room_id, "bookmark_id": bm_id})
            self.assertTrue(ack_bm_del["ok"])
            rm_bm_del = next(m for m in st_bm_del["maps"] if m["id"] == room_id)
            self.assertFalse(any(b["id"] == bm_id for b in rm_bm_del["camera_bookmarks"]))

            def latest_state(sock):
                sock.settimeout(0.6)
                last = None
                while True:
                    try:
                        m = json.loads(sock.recv())
                        if m.get("type") == "state":
                            last = m["data"]
                    except Exception:
                        break
                sock.settimeout(5.0)
                return last

            # 11. Private DM Scratchpad (hidden from players!) & Shared Party Notepad (editable by players!)
            ack_sp, st_sp = ws_call(ws_dm, "qol_dm_sp", "update_dm_scratchpad", {"content": "Secret twist: the butler did it!"})
            self.assertTrue(ack_sp["ok"])
            self.assertEqual(st_sp["dm_scratchpad"]["content"], "Secret twist: the butler did it!")
            # Verify player state strictly strips dm_scratchpad & backups
            st_p1_chk = latest_state(ws_p1)
            self.assertIsNotNone(st_p1_chk)
            self.assertNotIn("dm_scratchpad", st_p1_chk)
            self.assertNotIn("backups", st_p1_chk)
            self.assertFalse(ws_call(ws_p1, "qol_p1_sp_deny", "update_dm_scratchpad", {"content": "hack"})[0]["ok"])

            ack_pn, _ = ws_call(ws_p1, "qol_p1_pn", "update_party_notepad", {"content": "Clue: Dragon fears lightning."})
            self.assertTrue(ack_pn["ok"])
            st_dm_pn = latest_state(ws_dm)
            st_p2_pn = latest_state(ws_p2)
            self.assertEqual(st_dm_pn["party_notepad"]["content"], "Clue: Dragon fears lightning.")
            self.assertEqual(st_p2_pn["party_notepad"]["content"], "Clue: Dragon fears lightning.")

            # 12. Rolling Auto-Backups: create, list, reject path traversal, and restore
            ack_bk, st_bk = ws_call(ws_dm, "qol_bk_now", "create_backup_now", {"reason": "qa"})
            self.assertTrue(ack_bk["ok"])
            snap_name = ack_bk["backup"]["filename"]
            ack_list, _ = ws_call(ws_dm, "qol_bk_list", "list_backups", {})
            self.assertTrue(ack_list["ok"])
            self.assertTrue(any(b["filename"] == snap_name for b in ack_list["backups"]))
            # Reject path traversal
            self.assertFalse(ws_call(ws_dm, "qol_bk_trav", "restore_backup", {"filename": "../campaign.db"})[0]["ok"])
            # Mutate notepad then restore snapshot
            ws_call(ws_dm, "qol_pn_mut", "update_party_notepad", {"content": "OVERWRITTEN"})
            ack_rst, st_rst = ws_call(ws_dm, "qol_bk_rst", "restore_backup", {"filename": snap_name})
            self.assertTrue(ack_rst["ok"])
            self.assertEqual(st_rst["party_notepad"]["content"], "Clue: Dragon fears lightning.")

            # 13. Rate limiter throttles heavy-action burst spam from a dedicated player socket
            _, spam_auth = http_json("POST", "/api/auth/player", {"name": "Spammer", "character_name": "Spam"})
            ws_spam = websocket.create_connection(
                f"{WS_URL}?role=player&player_id={spam_auth['player_id']}&token={spam_auth['token']}", timeout=5
            )
            ws_recv_until(ws_spam, "state")
            throttled = False
            for i in range(25):
                ws_spam.send(json.dumps({"id": f"sp_{i}", "action": "map_ping", "payload": {"map_id": room_id, "x": i, "y": i}}))
            ws_spam.settimeout(1.5)
            for _ in range(80):
                try:
                    msg = json.loads(ws_spam.recv())
                    if msg.get("type") == "ack" and not msg.get("ok"):
                        err = str(msg.get("error") or "").lower()
                        if "slow down" in err or "rate" in err or "too many" in err:
                            throttled = True
                            break
                except Exception:
                    break
            self.assertTrue(throttled, "Expected WS heavy-action rate limiter to throttle burst map_ping spam")
        finally:
            if ws_spam:
                ws_spam.close()
            if ws_p1:
                ws_p1.close()
            if ws_p2:
                ws_p2.close()
            ws_dm.close()

    def test_rm_v221_fixes_pointer_eb_crop_toolbar_hud(self):
        """Verify v2.2.1 fixes: msg clear, pointer no-self-echo/seq, EB pointer breakout, /api/builder/upload-crop auth/security, pinning & squircle HUD."""
        # 1. Frontend contract assertions
        with urllib.request.urlopen(f"{BASE_URL}/", timeout=5) as resp:
            html = resp.read().decode("utf-8")
        for needle in (
            'id="toolbar-pinned-slot"',
            'id="btn-eb-pointer-breakout"',
            'id="rail-hover-tip"',
        ):
            self.assertIn(needle, html)

        with urllib.request.urlopen(f"{BASE_URL}/static/css/styles.css", timeout=5) as resp:
            css = resp.read().decode("utf-8")
        self.assertIn("corner-shape: squircle", css)
        self.assertIn("opacity: 0.42", css)

        with urllib.request.urlopen(f"{BASE_URL}/static/js/messages.js", timeout=5) as resp:
            msg_js = resp.read().decode("utf-8")
        clr_idx = msg_js.find('msgInput.value = "";')
        send_idx = msg_js.find('sendAction("send_dm_message"')
        self.assertGreater(clr_idx, -1)
        self.assertGreater(send_idx, clr_idx, "messages.js must clear #dm-msg-input before awaiting send_dm_message")

        # Prepare minimal valid 64x64 PNG bytes
        import io as _io
        from PIL import Image as _Image

        png_buf = _io.BytesIO()
        _Image.new("RGBA", (64, 64), (40, 80, 60, 255)).save(png_buf, format="PNG")
        png_bytes = png_buf.getvalue()

        def upload_crop(headers):
            boundary = "----v221CropBoundary"
            body = (
                f"--{boundary}\r\n"
                'Content-Disposition: form-data; name="file"; filename="crop.png"\r\n'
                "Content-Type: image/png\r\n\r\n"
            ).encode("utf-8") + png_bytes + f"\r\n--{boundary}--\r\n".encode("utf-8")
            req = urllib.request.Request(f"{BASE_URL}/api/builder/upload-crop", data=body, method="POST")
            req.add_header("Content-Type", f"multipart/form-data; boundary={boundary}")
            for k, v in headers.items():
                req.add_header(k, v)
            try:
                with urllib.request.urlopen(req, timeout=5) as r:
                    return r.status, json.loads(r.read().decode("utf-8"))
            except urllib.error.HTTPError as e:
                return e.code, json.loads(e.read().decode("utf-8") or "{}")

        _, dm_auth = http_json("POST", "/api/auth/dm", {"pin": "4242"})
        dm_token = dm_auth["token"]
        ws_dm = websocket.create_connection(f"{WS_URL}?role=dm&token={dm_token}", timeout=5)
        ws_p1 = None
        ws_p2 = None
        try:
            ws_recv_until(ws_dm, "state")
            ws_call(ws_dm, "v221_reset", "reset_campaign", {})

            _, p1_auth = http_json("POST", "/api/auth/player", {"name": "Alice", "character_name": "Aria"})
            _, p2_auth = http_json("POST", "/api/auth/player", {"name": "Bob", "character_name": "Bram"})
            p1_id, p1_tok = p1_auth["player_id"], p1_auth["token"]
            p2_id, p2_tok = p2_auth["player_id"], p2_auth["token"]
            ws_p1 = websocket.create_connection(f"{WS_URL}?role=player&player_id={p1_id}&token={p1_tok}", timeout=5)
            ws_p2 = websocket.create_connection(f"{WS_URL}?role=player&player_id={p2_id}&token={p2_tok}", timeout=5)
            st_p1 = ws_recv_until(ws_p1, "state")["data"]
            ws_recv_until(ws_p2, "state")
            active_map_id = st_p1["active_map_id"]

            # 2. Pointer Mode: no self-echo + seq ordering drops stale frames
            ack_on, _ = ws_call(ws_dm, "v221_ptr_on", "update_settings", {"pointer_mode_active": True})
            self.assertTrue(ack_on["ok"])
            ws_recv_until(ws_p1, "state")
            ws_recv_until(ws_p2, "state")

            ws_p1.send(json.dumps({"action": "player_pointer", "payload": {"map_id": active_map_id, "x": 300, "y": 200, "active": True, "seq": 5}}))
            dm_ptr = ws_recv_until(ws_dm, "player_pointer")["pointer"]
            p2_ptr = ws_recv_until(ws_p2, "player_pointer")["pointer"]
            self.assertEqual((dm_ptr["x"], dm_ptr["y"], dm_ptr["seq"]), (300.0, 200.0, 5))
            self.assertEqual((p2_ptr["x"], p2_ptr["y"], p2_ptr["seq"]), (300.0, 200.0, 5))

            # Sender must NOT receive self-echo
            ws_p1.settimeout(0.35)
            got_self_echo = False
            try:
                while True:
                    m = json.loads(ws_p1.recv())
                    if m.get("type") == "player_pointer":
                        got_self_echo = True
                        break
            except Exception:
                pass
            ws_p1.settimeout(5.0)
            self.assertFalse(got_self_echo, "Sender must not receive own player_pointer self-echo")

            # Stale out-of-order seq=3 must be dropped; seq=6 must come through
            ws_p1.send(json.dumps({"action": "player_pointer", "payload": {"map_id": active_map_id, "x": 100, "y": 100, "active": True, "seq": 3}}))
            ws_p1.send(json.dumps({"action": "player_pointer", "payload": {"map_id": active_map_id, "x": 360, "y": 240, "active": True, "seq": 6}}))
            dm_next_ptr = ws_recv_until(ws_dm, "player_pointer")["pointer"]
            self.assertEqual((dm_next_ptr["x"], dm_next_ptr["y"], dm_next_ptr["seq"]), (360.0, 240.0, 6))

            # 3. Assign Player 1 as Encounter Builder -> builder_* allowed during Pointer Mode, roll_dice & P2 blocked
            ack_role, _ = ws_call(ws_dm, "v221_eb_role", "update_player_permissions", {"player_id": p1_id, "permissions": {"is_encounter_builder": True}})
            self.assertTrue(ack_role["ok"])
            ws_recv_until(ws_p1, "state")

            ack_cr, _ = ws_call(ws_p1, "v221_eb_cr", "builder_create_encounter", {"name": "Breakout Room", "background_id": "cave", "include_party": True})
            self.assertTrue(ack_cr["ok"])
            enc_id = ack_cr["encounter"]["id"]
            ack_am, _ = ws_call(ws_p1, "v221_eb_am", "builder_add_token", {"encounter_id": enc_id, "faction": "enemy", "name": "Wolf", "size": "medium", "count": 1})
            self.assertTrue(ack_am["ok"])
            wolf_id = ack_am["tokens"][0]["id"]
            self.assertTrue(ws_call(ws_p1, "v221_eb_mv", "builder_move_token", {"encounter_id": enc_id, "token_id": wolf_id, "x": 500, "y": 400})[0]["ok"])
            self.assertTrue(ws_call(ws_p1, "v221_eb_req", "builder_request_load_encounter", {"encounter_id": enc_id})[0]["ok"])
            # Non-builder action still blocked for EB during Pointer Mode
            self.assertFalse(ws_call(ws_p1, "v221_eb_roll", "roll_dice", {"source": "digital", "expression": "1d20"})[0]["ok"])
            # Normal player P2 still blocked from builder_*
            self.assertFalse(ws_call(ws_p2, "v221_p2_eb", "builder_create_encounter", {"name": "Nope"})[0]["ok"])

            # 4. Fog-safe Map Crop upload auth & strict /maps/ebcrop_ validation
            st_p2_crop, _ = upload_crop({"X-Player-Id": p2_id, "X-Player-Token": p2_tok})
            self.assertEqual(st_p2_crop, 403)

            st_p1_crop, body_p1_crop = upload_crop({"X-Player-Id": p1_id, "X-Player-Token": p1_tok})
            self.assertEqual(st_p1_crop, 200)
            crop_url = body_p1_crop["image_url"]
            self.assertTrue(crop_url.startswith("/maps/ebcrop_"), f"Unexpected crop URL: {crop_url}")

            ack_mc, _ = ws_call(
                ws_p1,
                "v221_mc",
                "builder_create_encounter",
                {"name": "Cropped Arena", "background_id": "map_crop", "custom_image_url": crop_url, "width": 960, "height": 640},
            )
            self.assertTrue(ack_mc["ok"])
            self.assertEqual(ack_mc["encounter"]["image_url"], crop_url)

            # Reject spoofed non-ebcrop_ map URL
            ack_spoof, _ = ws_call(
                ws_p1,
                "v221_spoof",
                "builder_update_encounter",
                {"encounter_id": enc_id, "background_id": "map_crop", "custom_image_url": "/maps/map_secret.png"},
            )
            self.assertFalse(ack_spoof["ok"])

            # Block non-DM crop upload when map is hidden from players
            ws_call(ws_dm, "v221_hide_map", "update_settings", {"map_visible_to_players": False})
            st_hidden, _ = upload_crop({"X-Player-Id": p1_id, "X-Player-Token": p1_tok})
            self.assertEqual(st_hidden, 403)
        finally:
            if ws_p1:
                ws_p1.close()
            if ws_p2:
                ws_p2.close()
            ws_dm.close()


if __name__ == "__main__":
    unittest.main()



