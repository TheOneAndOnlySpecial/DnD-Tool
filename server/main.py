"""FastAPI application: REST endpoints, file uploads, and WebSocket hub."""

from __future__ import annotations

import copy
import json
import os
import socket
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, Header, HTTPException, Query, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image

from .models import clamp_basic_sheet_rules, new_id
from .state import CampaignManager, ClientConnection

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"
DATA_DIR = BASE_DIR / "data"
MAPS_DIR = DATA_DIR / "maps"
DB_PATH = DATA_DIR / "campaign.db"

MAPS_DIR.mkdir(parents=True, exist_ok=True)
STATIC_DIR.mkdir(parents=True, exist_ok=True)


def get_lan_ip() -> str:
    """Detect the host machine's local Wi-Fi/LAN IPv4 address."""
    for probe_ip, probe_port in (("8.8.8.8", 80), ("10.255.255.255", 1)):
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.settimeout(0.5)
            s.connect((probe_ip, probe_port))
            ip = s.getsockname()[0]
            s.close()
            if ip and not ip.startswith("127."):
                return ip
        except Exception:
            pass
    try:
        ip = socket.gethostbyname(socket.gethostname())
        if ip and not ip.startswith("127."):
            return ip
    except Exception:
        pass
    return "127.0.0.1"


DM_PIN_ENV = os.environ.get("DND_DM_PIN", "1234")
SERVER_PORT_ENV = int(os.environ.get("DND_PORT", "8000"))

manager = CampaignManager(db_path=DB_PATH, dm_pin=DM_PIN_ENV)
dm_session_tokens: set[str] = set()

app = FastAPI(title="Hearthstone & Hex — Local LAN D&D Tabletop")

app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
app.mount("/maps", StaticFiles(directory=str(MAPS_DIR)), name="maps")


def _verify_dm_token(token: str | None) -> None:
    if not token or token not in dm_session_tokens:
        raise HTTPException(status_code=403, detail="DM authentication required.")


@app.get("/")
async def index() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/favicon.ico")
async def favicon() -> JSONResponse:
    return JSONResponse(status_code=204, content=None)


@app.get("/api/lobby")
async def get_lobby() -> dict[str, Any]:
    lan_ip = get_lan_ip()
    online_ids = manager.connected_player_ids()
    seats = []
    for p in manager.state["players"]:
        seats.append(
            {
                "id": p["id"],
                "name": p["name"],
                "character_name": p["sheet"].get("character_name") or p["name"],
                "class_name": p["sheet"].get("class_name") or "",
                "level": p["sheet"].get("level", 1),
                "color": p["color"],
                "connected": p["id"] in online_ids,
            }
        )
    saved_chars = [
        {
            "id": c["id"],
            "name": c["name"],
            "class_name": c["class_name"],
            "level": c["level"],
            "owner_name": c["owner_name"],
        }
        for c in manager.db.list_saved_characters()
    ]
    return {
        "campaign_name": manager.state["settings"].get("campaign_name", "Tabletop Campaign"),
        "max_players": int(manager.state["settings"].get("max_players", 10)),
        "lan_ip": lan_ip,
        "port": SERVER_PORT_ENV,
        "join_url": f"http://{lan_ip}:{SERVER_PORT_ENV}",
        "dm_online": manager.dm_connected_count() > 0,
        "players": seats,
        "saved_characters": saved_chars,
    }


@app.post("/api/auth/dm")
async def auth_dm(body: dict[str, Any]) -> dict[str, Any]:
    pin = str(body.get("pin") or "").strip()
    expected = str(manager.state["settings"].get("dm_pin") or "1234").strip()
    if pin != expected:
        raise HTTPException(status_code=401, detail="Incorrect DM PIN. Check the terminal where you started the server.")
    tok = new_id("dmtok")
    dm_session_tokens.add(tok)
    return {"ok": True, "role": "dm", "token": tok}


@app.post("/api/auth/player")
async def auth_player(body: dict[str, Any]) -> dict[str, Any]:
    existing_id = body.get("player_id")
    name = str(body.get("name") or "").strip()
    character_name = body.get("character_name")
    saved_character_id = body.get("saved_character_id")

    try:
        player = manager.join_or_create_player(
            player_name=name,
            character_name=character_name,
            saved_character_id=saved_character_id,
            existing_player_id=existing_id,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

    await manager.broadcast_state()
    return {
        "ok": True,
        "role": "player",
        "player_id": player["id"],
        "token": player["session_token"],
        "name": player["name"],
    }


@app.post("/api/demo/populate")
async def api_populate_demo() -> dict[str, Any]:
    """Populate the table with 4 ready-to-play demo characters, varied enemies, and Bag of Holding loot."""
    manager.populate_test_data()
    await manager.broadcast_state()
    return {
        "ok": True,
        "players_count": len(manager.state["players"]),
        "tokens_count": len(manager.state["tokens"]),
    }


@app.post("/api/maps/upload")
async def upload_map(
    file: UploadFile = File(...),
    name: str = Form("Battle Map"),
    grid_size: int = Form(80),
    activate: bool = Form(True),
    x_dm_token: str | None = Header(default=None),
) -> dict[str, Any]:
    _verify_dm_token(x_dm_token)

    filename = file.filename or "map.png"
    ext = Path(filename).suffix.lower()
    if ext not in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"):
        raise HTTPException(status_code=400, detail="Unsupported image format. Use PNG, JPG, WebP, GIF, or SVG.")

    map_id = new_id("map")
    dest_name = f"{map_id}{ext}"
    dest_path = MAPS_DIR / dest_name
    content = await file.read()
    if len(content) > 25 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Map image is larger than 25 MB.")
    dest_path.write_bytes(content)

    width, height = 1600, 1000
    if ext != ".svg":
        try:
            with Image.open(dest_path) as img:
                width, height = img.size
        except Exception:
            pass

    new_map = {
        "id": map_id,
        "name": name.strip() or Path(filename).stem,
        "image_url": f"/maps/{dest_name}",
        "width": int(width),
        "height": int(height),
        "grid_enabled": True,
        "grid_size": max(20, min(300, int(grid_size or 64))),
        "grid_offset_x": 0,
        "grid_offset_y": 0,
        "grid_opacity": 0.22,
        "snap_to_grid": True,
        "fog_enabled": False,
        "fog_default_hidden": True,
        "fog_strokes": [],
        "exploration_mode": False,
        "zones": [],
    }
    manager.state["maps"].append(new_map)
    if activate:
        manager.state["active_map_id"] = map_id
        manager.ensure_player_tokens_on_map(map_id)
    manager.save()
    await manager.broadcast_state()
    return {"ok": True, "map": new_map}


@app.post("/api/rooms/upload-image")
async def upload_room_image(
    file: UploadFile = File(...),
    x_dm_token: str | None = Header(default=None),
) -> dict[str, Any]:
    """Upload a PNG/JPG/WebP image for a Saved Room without interrupting the live player map."""
    _verify_dm_token(x_dm_token)
    filename = file.filename or "room.png"
    ext = Path(filename).suffix.lower()
    if ext not in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"):
        raise HTTPException(status_code=400, detail="Unsupported image format. Use PNG, JPG, WebP, GIF, or SVG.")
    img_id = new_id("rmimg")
    dest_name = f"{img_id}{ext}"
    dest_path = MAPS_DIR / dest_name
    content = await file.read()
    if len(content) > 25 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Image is larger than 25 MB.")
    dest_path.write_bytes(content)

    width, height = 1344, 756
    if ext != ".svg":
        try:
            with Image.open(dest_path) as img:
                width, height = img.size
        except Exception:
            pass
    return {"ok": True, "image_url": f"/maps/{dest_name}", "width": int(width), "height": int(height)}


@app.get("/api/campaign/export")
async def export_campaign(x_dm_token: str | None = Header(default=None)) -> JSONResponse:
    _verify_dm_token(x_dm_token)
    bundle = {
        "version": 1,
        "state": copy.deepcopy(manager.state),
        "saved_characters": manager.db.list_saved_characters(),
    }
    return JSONResponse(
        content=bundle,
        headers={"Content-Disposition": 'attachment; filename="dnd-campaign-backup.json"'},
    )


@app.post("/api/campaign/import")
async def import_campaign(
    body: dict[str, Any],
    x_dm_token: str | None = Header(default=None),
) -> dict[str, Any]:
    _verify_dm_token(x_dm_token)
    imported_state = body.get("state")
    if not isinstance(imported_state, dict) or "settings" not in imported_state:
        raise HTTPException(status_code=400, detail="Invalid campaign backup JSON.")

    current_pin = manager.state["settings"].get("dm_pin", "1234")
    imported_state["settings"].setdefault("dm_pin", current_pin)
    manager.state = imported_state
    manager.save()

    for sc in body.get("saved_characters") or []:
        if isinstance(sc, dict) and isinstance(sc.get("sheet"), dict):
            manager.db.upsert_saved_character(
                sheet=clamp_basic_sheet_rules(sc["sheet"]),
                owner_name=str(sc.get("owner_name") or ""),
                char_id=sc.get("id"),
            )

    await manager.broadcast_state()
    return {"ok": True}


@app.get("/api/characters/{saved_id}/export")
async def export_character(saved_id: str) -> JSONResponse:
    saved = manager.db.get_saved_character(saved_id)
    if not saved:
        raise HTTPException(status_code=404, detail="Saved character not found.")
    safe_name = "".join(ch if ch.isalnum() or ch in ("-", "_") else "_" for ch in saved["name"])
    return JSONResponse(
        content={"version": 1, "character": saved["sheet"], "owner_name": saved["owner_name"]},
        headers={"Content-Disposition": f'attachment; filename="{safe_name or "character"}.json"'},
    )


@app.post("/api/characters/import-json")
async def import_character_json(body: dict[str, Any]) -> dict[str, Any]:
    sheet = body.get("character") or body.get("sheet") or body
    if not isinstance(sheet, dict) or not any(k in sheet for k in ("character_name", "hp", "abilities")):
        raise HTTPException(status_code=400, detail="File does not look like a character JSON export.")
    owner_name = str(body.get("owner_name") or sheet.get("player_name") or "")
    saved = manager.db.upsert_saved_character(
        sheet=clamp_basic_sheet_rules(sheet),
        owner_name=owner_name,
    )
    await manager.broadcast_state()
    return {"ok": True, "saved": saved}


@app.post("/api/characters/import-pdf")
async def import_character_pdf(
    file: UploadFile = File(...),
    player_id: str | None = Form(default=None),
) -> dict[str, Any]:
    """Extract a D&D 5e / 2024 PDF character sheet, save to Character Library, and optionally load into a seat."""
    from .pdf_parser import parse_character_pdf

    content = await file.read()
    if len(content) > 20 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="PDF file is larger than 20 MB.")
    try:
        sheet = parse_character_pdf(content)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Could not parse PDF: {e}")

    saved = manager.db.upsert_saved_character(
        sheet=sheet,
        owner_name=sheet.get("player_name") or "",
    )

    if player_id:
        target = manager.find_player(player_id)
        if target:
            loaded = copy.deepcopy(sheet)
            loaded["player_name"] = target["name"]
            target["sheet"] = loaded
            manager.sync_player_sheet_to_tokens(target)
            manager.save()

    await manager.broadcast_state()
    return {"ok": True, "saved": saved}


@app.websocket("/ws")
async def websocket_endpoint(
    ws: WebSocket,
    role: str = Query("player"),
    token: str = Query(""),
    player_id: str = Query(""),
) -> None:
    if role == "dm":
        if token not in dm_session_tokens:
            await ws.accept()
            await ws.close(code=4401, reason="Invalid DM session")
            return
        conn = ClientConnection(ws=ws, role="dm", player_id=None)
    else:
        player = manager.find_player(player_id)
        if not player or player.get("session_token") != token:
            await ws.accept()
            await ws.close(code=4401, reason="Invalid player session")
            return
        conn = ClientConnection(ws=ws, role="player", player_id=player["id"])

    await ws.accept()
    await manager.register_connection(conn)

    try:
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                await ws.send_json({"type": "ack", "ok": False, "error": "Invalid JSON message"})
                continue

            msg_id = msg.get("id")
            action = str(msg.get("action") or "")
            payload = msg.get("payload") if isinstance(msg.get("payload"), dict) else {}

            if action == "ping":
                await ws.send_json({"type": "pong", "id": msg_id})
                continue

            result = await manager.dispatch(conn=conn, action=action, payload=payload)
            await ws.send_json({"type": "ack", "id": msg_id, **result})
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        await manager.unregister_connection(conn)
