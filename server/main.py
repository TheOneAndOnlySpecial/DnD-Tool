"""FastAPI application: hardened REST endpoints, verified uploads, SRD compendium, and WebSocket hub."""

from __future__ import annotations

import asyncio
import copy
import io
import json
import os
import secrets
import socket
import time
from collections import defaultdict, deque
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

from fastapi import FastAPI, File, Form, Header, HTTPException, Query, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image

from .models import clamp_basic_sheet_rules, new_id
from .srd_data import get_compendium
from .state import CampaignManager, ClientConnection
from .updater import get_cached_update_status
from .version import APP_VERSION

# Prevent image decompression bomb attacks (~40 megapixels max)
Image.MAX_IMAGE_PIXELS = 40_000_000

ALLOWED_IMAGE_FORMATS: dict[str, str] = {
    "PNG": ".png",
    "JPEG": ".jpg",
    "WEBP": ".webp",
    "GIF": ".gif",
}

MAX_WS_MESSAGE_BYTES = 256 * 1024  # 256 KB per WS frame
MAX_UPLOAD_IMAGE_BYTES = 25 * 1024 * 1024
MAX_UPLOAD_PDF_BYTES = 15 * 1024 * 1024
MAX_HTTP_BODY_BYTES = 30 * 1024 * 1024
MAX_CHAR_JSON_BYTES = 512 * 1024

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"
DATA_DIR = BASE_DIR / "data"
MAPS_DIR = DATA_DIR / "maps"
DB_PATH = DATA_DIR / "campaign.db"

MAPS_DIR.mkdir(parents=True, exist_ok=True)
STATIC_DIR.mkdir(parents=True, exist_ok=True)


class SlidingWindowLimiter:
    """Lightweight in-memory per-key sliding-window rate limiter (zero external dependencies)."""

    def __init__(self, max_hits: int, window_sec: float) -> None:
        self.max_hits = max_hits
        self.window_sec = window_sec
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    def _prune(self, key: str, now: float) -> deque[float]:
        q = self._hits[key]
        cutoff = now - self.window_sec
        while q and q[0] < cutoff:
            q.popleft()
        return q

    def check_and_record(self, key: str) -> tuple[bool, int]:
        now = time.monotonic()
        q = self._prune(key, now)
        if len(q) >= self.max_hits:
            retry_after = max(1, int(self.window_sec - (now - q[0])))
            return False, retry_after
        q.append(now)
        return True, 0

    def is_blocked(self, key: str) -> tuple[bool, int]:
        now = time.monotonic()
        q = self._prune(key, now)
        if len(q) >= self.max_hits:
            retry_after = max(1, int(self.window_sec - (now - q[0])))
            return True, retry_after
        return False, 0

    def record_failure(self, key: str) -> None:
        now = time.monotonic()
        q = self._prune(key, now)
        q.append(now)

    def reset(self, key: str) -> None:
        self._hits.pop(key, None)


dm_pin_fail_limiter = SlidingWindowLimiter(max_hits=8, window_sec=60.0)
player_auth_limiter = SlidingWindowLimiter(max_hits=30, window_sec=60.0)
import_limiter = SlidingWindowLimiter(max_hits=20, window_sec=60.0)
api_rate_limiter = SlidingWindowLimiter(max_hits=180, window_sec=15.0)
ws_ip_limiter = SlidingWindowLimiter(max_hits=150, window_sec=5.0)
HEAVY_WS_ACTIONS = frozenset(
    {
        "roll_dice",
        "map_ping",
        "request_approval",
        "builder_request_load_encounter",
        "send_dm_message",
        "update_party_notepad",
        "duplicate_token",
        "add_token",
        "add_aoe_template",
    }
)


def _client_ip(request: Request) -> str:
    return (request.client.host if request.client else "unknown") or "unknown"


def _is_loopback_ip(ip: str) -> bool:
    return ip in ("127.0.0.1", "::1", "localhost")


def _lan_ip_priority(ip: str, default_route_ip: str | None) -> tuple[int, int, str]:
    """Rank candidate local IPv4 addresses so real Wi-Fi/LAN IPs beat VPN/virtual adapters."""
    parts = ip.split(".")
    try:
        o1, o2 = int(parts[0]), int(parts[1])
    except (ValueError, IndexError):
        return (9, 1, ip)

    # 192.168.x.x is almost always the real Wi-Fi router or phone hotspot
    if o1 == 192 and o2 == 168:
        tier = 0
    # 10.x.x.x (LAN / hotspot / sometimes VPN)
    elif o1 == 10:
        tier = 1
    # 172.16.0.0 - 172.31.255.255 (LAN or WSL/Docker/Hyper-V virtual switch)
    elif o1 == 172 and 16 <= o2 <= 31:
        tier = 2
    # 100.64.0.0 - 100.127.255.255 (Tailscale / CGNAT VPN tunnels)
    elif o1 == 100 and 64 <= o2 <= 127:
        tier = 4
    else:
        tier = 3

    is_default = 0 if ip == default_route_ip else 1
    return (tier, is_default, ip)


def get_all_lan_ips() -> list[str]:
    """Detect all candidate non-loopback local IPv4 addresses, ranked Wi-Fi/LAN first."""
    candidates: set[str] = set()
    default_route_ip: str | None = None

    for probe_ip, probe_port in (("8.8.8.8", 80), ("192.168.1.1", 80), ("10.255.255.255", 1)):
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.settimeout(0.5)
            s.connect((probe_ip, probe_port))
            ip = s.getsockname()[0]
            s.close()
            if ip and not ip.startswith(("127.", "0.", "169.254.")):
                candidates.add(ip)
                if default_route_ip is None:
                    default_route_ip = ip
        except Exception:
            pass

    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            ip = info[4][0]
            if ip and not ip.startswith(("127.", "0.", "169.254.")):
                candidates.add(ip)
    except Exception:
        pass

    try:
        _, _, addrs = socket.gethostbyname_ex(socket.gethostname())
        for ip in addrs:
            if ip and not ip.startswith(("127.", "0.", "169.254.")):
                candidates.add(ip)
    except Exception:
        pass

    if not candidates:
        return ["127.0.0.1"]
    return sorted(candidates, key=lambda ip: _lan_ip_priority(ip, default_route_ip))


def get_lan_ip() -> str:
    """Detect the host machine's best local Wi-Fi/LAN IPv4 address."""
    return get_all_lan_ips()[0]


DM_PIN_ENV = os.environ.get("DND_DM_PIN", "1234")
SERVER_PORT_ENV = int(os.environ.get("DND_PORT", "8000"))

manager = CampaignManager(db_path=DB_PATH, dm_pin=DM_PIN_ENV)
dm_session_tokens: deque[str] = deque(maxlen=32)

app = FastAPI(
    title="DnD-Tool — Local LAN D&D Tabletop",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    # Reject path traversal, backslashes, null bytes, and hidden dotfiles before routing
    raw_path_bytes = request.scope.get("raw_path") or b""
    raw_path = raw_path_bytes.decode("latin1", "ignore") if raw_path_bytes else request.url.path
    decoded_path = unquote(raw_path)
    if any(
        bad in raw_path or bad in decoded_path
        for bad in ("..", "\\", "\x00", "/.")
    ):
        return JSONResponse(status_code=400, content={"detail": "Invalid request path."})

    # Enforce HTTP body size bounds before buffering large requests
    content_length = request.headers.get("content-length")
    if content_length:
        try:
            cl_val = int(content_length)
        except ValueError:
            return JSONResponse(status_code=400, content={"detail": "Invalid Content-Length header."})
        limit = MAX_CHAR_JSON_BYTES if request.url.path == "/api/characters/import-json" else MAX_HTTP_BODY_BYTES
        if cl_val > limit:
            return JSONResponse(status_code=413, content={"detail": "Request payload exceeds maximum allowed size."})

    # Per-IP rate limit on general /api/* routes (auth routes use stricter dedicated limiters)
    req_path = request.url.path
    if req_path.startswith("/api/") and req_path not in ("/api/auth/dm", "/api/auth/player"):
        allowed, retry_after = api_rate_limiter.check_and_record(_client_ip(request))
        if not allowed:
            return JSONResponse(
                status_code=429,
                headers={"Retry-After": str(retry_after)},
                content={"detail": f"Too many requests — slow down slightly (retry in {retry_after}s)."},
            )

    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; "
        "script-src 'self'; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com data:; "
        "img-src 'self' data: blob:; "
        "media-src 'self' blob: data:; "
        "connect-src 'self' ws: wss:; "
        "object-src 'none'; "
        "base-uri 'self'; "
        "frame-ancestors 'none'"
    )
    return response


app.mount("/static", StaticFiles(directory=str(STATIC_DIR), html=False, follow_symlink=False), name="static")
app.mount("/maps", StaticFiles(directory=str(MAPS_DIR), html=False, follow_symlink=False), name="maps")


def _is_valid_dm_token(token: str | None) -> bool:
    if not token:
        return False
    return any(secrets.compare_digest(token, t) for t in list(dm_session_tokens))


def _verify_dm_token(token: str | None) -> None:
    if not _is_valid_dm_token(token):
        raise HTTPException(status_code=403, detail="DM authentication required.")


async def _read_upload_bounded(file: UploadFile, max_bytes: int, label: str = "File") -> bytes:
    """Read an uploaded file in bounded chunks so oversized payloads cannot exhaust RAM."""
    chunks: list[bytes] = []
    total = 0
    chunk_size = 64 * 1024
    while True:
        chunk = await file.read(chunk_size)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            mb = max_bytes // (1024 * 1024)
            raise HTTPException(status_code=413, detail=f"{label} is larger than {mb} MB.")
        chunks.append(chunk)
    return b"".join(chunks)


def _validate_and_save_raster_image(content: bytes, prefix: str) -> tuple[str, int, int]:
    """Validate actual image bytes with Pillow (blocking spoofed files & SVG XSS) and save safely."""
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded image file is empty.")
    if len(content) > MAX_UPLOAD_IMAGE_BYTES:
        raise HTTPException(status_code=400, detail="Image is larger than 25 MB.")

    try:
        with Image.open(io.BytesIO(content)) as probe:
            fmt = (probe.format or "").upper()
            probe.verify()
    except Exception:
        raise HTTPException(
            status_code=400,
            detail="Invalid or corrupted image file. Upload a valid PNG, JPG, WebP, or GIF image.",
        )

    if fmt not in ALLOWED_IMAGE_FORMATS:
        raise HTTPException(
            status_code=400,
            detail="Unsupported image format. For security, upload PNG, JPG, WebP, or GIF raster images.",
        )

    try:
        with Image.open(io.BytesIO(content)) as img:
            width, height = img.size
    except Exception:
        raise HTTPException(status_code=400, detail="Could not read image dimensions.")

    if width < 16 or height < 16 or width > 12000 or height > 12000:
        raise HTTPException(status_code=400, detail="Image dimensions must be between 16x16 and 12000x12000 pixels.")

    ext = ALLOWED_IMAGE_FORMATS[fmt]
    file_id = new_id(prefix)
    dest_name = f"{file_id}{ext}"
    dest_path = (MAPS_DIR / dest_name).resolve()
    if dest_path.parent != MAPS_DIR.resolve():
        raise HTTPException(status_code=400, detail="Invalid upload destination path.")
    dest_path.write_bytes(content)
    return dest_name, int(width), int(height)


@app.get("/")
async def index() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/favicon.ico")
async def favicon() -> JSONResponse:
    return JSONResponse(status_code=204, content=None)


@app.get("/api/srd/compendium")
async def api_srd_compendium() -> dict[str, Any]:
    """Return offline D&D 5e SRD monsters and spells database for DM/player autofill."""
    return get_compendium()


@app.get("/api/lobby")
async def get_lobby() -> dict[str, Any]:
    all_ips = get_all_lan_ips()
    lan_ip = all_ips[0]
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
        "all_join_urls": [f"http://{ip}:{SERVER_PORT_ENV}" for ip in all_ips],
        "dm_online": manager.dm_connected_count() > 0,
        "app_version": APP_VERSION,
        "players": seats,
        "saved_characters": saved_chars,
    }


@app.get("/api/update/status")
async def get_update_status(
    refresh: bool = Query(default=False),
    x_dm_token: str | None = Header(default=None),
) -> dict[str, Any]:
    """Strictly read-only release status for the DM UI. Updates can ONLY be triggered in the host terminal."""
    _verify_dm_token(x_dm_token)
    return await asyncio.to_thread(get_cached_update_status, refresh)


@app.post("/api/auth/dm")
async def auth_dm(body: dict[str, Any], request: Request) -> dict[str, Any]:
    ip = _client_ip(request)
    blocked, retry_after = dm_pin_fail_limiter.is_blocked(ip)
    if blocked:
        raise HTTPException(
            status_code=429,
            detail=f"Too many failed DM PIN attempts. Try again in {retry_after}s.",
            headers={"Retry-After": str(retry_after)},
        )

    pin = str(body.get("pin") or "").strip()
    expected = str(manager.state["settings"].get("dm_pin") or "1234").strip()
    if not secrets.compare_digest(pin.encode("utf-8"), expected.encode("utf-8")):
        dm_pin_fail_limiter.record_failure(ip)
        raise HTTPException(
            status_code=401,
            detail="Incorrect DM PIN. Check the terminal where you started the server.",
        )

    dm_pin_fail_limiter.reset(ip)
    tok = f"dmtok_{secrets.token_urlsafe(24)}"
    dm_session_tokens.append(tok)
    return {"ok": True, "role": "dm", "token": tok}


@app.post("/api/auth/player")
async def auth_player(body: dict[str, Any], request: Request) -> dict[str, Any]:
    ip = _client_ip(request)
    allowed, retry_after = player_auth_limiter.check_and_record(ip)
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail=f"Too many join requests. Wait {retry_after}s and try again.",
        )

    existing_id = body.get("player_id")
    name = str(body.get("name") or "").strip()[:64]
    character_name = str(body.get("character_name") or "").strip()[:64] or None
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
async def api_populate_demo(
    request: Request,
    x_dm_token: str | None = Header(default=None),
) -> dict[str, Any]:
    """Populate the table with 4 ready-to-play demo characters, varied enemies, and Bag of Holding loot.

    Once a live campaign already has seated players, only the DM (via X-DM-Token) or the host
    laptop itself (loopback) can reset/re-populate demo data, preventing LAN players from wiping an active session.
    """
    ip = _client_ip(request)
    has_active_players = len(manager.state.get("players", [])) > 0
    if has_active_players and not (_is_valid_dm_token(x_dm_token) or _is_loopback_ip(ip)):
        raise HTTPException(
            status_code=403,
            detail="Only the Dungeon Master can reset an active table with demo data.",
        )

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
    map_kind: str = Form("world"),
    parent_map_id: str | None = Form(default=None),
    target_width: int | None = Form(default=None),
    target_height: int | None = Form(default=None),
    x_dm_token: str | None = Header(default=None),
) -> dict[str, Any]:
    _verify_dm_token(x_dm_token)

    filename = Path(file.filename or "map.png").name
    content = await _read_upload_bounded(file, MAX_UPLOAD_IMAGE_BYTES, label="Image")
    dest_name, width, height = _validate_and_save_raster_image(content, prefix="map")
    map_id = Path(dest_name).stem

    final_w = max(320, min(12000, int(target_width))) if target_width else width
    final_h = max(240, min(12000, int(target_height))) if target_height else height
    kind = "room" if map_kind == "room" else "world"

    new_map = {
        "id": map_id,
        "name": (name.strip() or Path(filename).stem)[:80],
        "map_kind": kind,
        "parent_map_id": parent_map_id if kind == "room" else None,
        "image_url": f"/maps/{dest_name}",
        "width": final_w,
        "height": final_h,
        "grid_enabled": True,
        "grid_size": max(8.0, min(512.0, round(float(grid_size or 64), 2))),
        "grid_offset_x": 0,
        "grid_offset_y": 0,
        "grid_opacity": 0.22,
        "snap_to_grid": False,
        "camera_bookmarks": [],
        "fog_enabled": False,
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
        "player_unlocked": kind != "room",
        "no_go_strokes": [],
        "no_go_redo": [],
        "no_go_visible_to_players": False,
    }
    manager.state["maps"].append(new_map)
    if activate:
        manager.state["active_map_id"] = map_id
        manager.ensure_player_tokens_on_map(map_id)
    manager.save()
    await manager.broadcast_state()
    return {"ok": True, "map": new_map}


def _resolve_local_map_image_path(image_url: str) -> Path | None:
    """Safely resolve a map's local /maps/... or /static/... image URL to an on-disk file inside the repo."""
    if not image_url or ".." in image_url:
        return None
    if image_url.startswith("/maps/"):
        rel = image_url[len("/maps/"):]
        cand = (MAPS_DIR / rel).resolve()
        if cand.parent == MAPS_DIR.resolve() and cand.is_file():
            return cand
    elif image_url.startswith("/static/"):
        rel = image_url[len("/static/"):]
        cand = (STATIC_DIR / rel).resolve()
        try:
            cand.relative_to(STATIC_DIR.resolve())
            if cand.is_file():
                return cand
        except ValueError:
            return None
    return None


@app.post("/api/builder/upload-crop")
async def upload_builder_crop(
    file: UploadFile = File(...),
    x_dm_token: str | None = Header(default=None),
    x_player_id: str | None = Header(default=None),
    x_player_token: str | None = Header(default=None),
) -> dict[str, Any]:
    """Upload a fog-of-war-safe map crop PNG from an Encounter Builder or DM for use as an encounter background."""
    is_dm = _is_valid_dm_token(x_dm_token)
    if not is_dm:
        player = manager.find_player(x_player_id)
        expected_tok = str(player.get("session_token") or "") if player else ""
        if not player or not x_player_token or not expected_tok or not secrets.compare_digest(x_player_token, expected_tok):
            raise HTTPException(status_code=403, detail="DM or Encounter Builder authentication required.")
        if not manager.is_encounter_builder(x_player_id):
            raise HTTPException(status_code=403, detail="Encounter Builder role required to upload a map crop.")
        settings = manager.state.get("settings") or {}
        if settings.get("master_control_active", False):
            raise HTTPException(status_code=403, detail="DM Master Control is currently active.")
        if not settings.get("map_visible_to_players", True):
            raise HTTPException(status_code=403, detail="Map is currently hidden from players.")

    content = await _read_upload_bounded(file, 6 * 1024 * 1024, label="Map crop image")
    dest_name, width, height = _validate_and_save_raster_image(content, prefix="ebcrop")
    return {
        "ok": True,
        "image_url": f"/maps/{dest_name}",
        "width": int(width),
        "height": int(height),
    }


@app.post("/api/maps/crop-room")
async def crop_room_from_big_map(
    body: dict[str, Any],
    x_dm_token: str | None = Header(default=None),
) -> dict[str, Any]:
    """Crop a region from a large World Map PNG into a dedicated linked Room map (with optional auto-linked Interaction Box)."""
    _verify_dm_token(x_dm_token)

    source_map_id = str(body.get("source_map_id") or manager.state.get("active_map_id") or "")
    src_map = manager.find_map(source_map_id)
    if not src_map:
        raise HTTPException(status_code=404, detail="Source map not found.")

    img_path = _resolve_local_map_image_path(str(src_map.get("image_url") or ""))
    if not img_path:
        raise HTTPException(status_code=400, detail="Source map image could not be located on disk for cropping.")

    src_w = max(1.0, float(src_map.get("width") or 1344))
    src_h = max(1.0, float(src_map.get("height") or 756))
    rx = max(0.0, min(src_w - 20.0, float(body.get("x") or 0)))
    ry = max(0.0, min(src_h - 20.0, float(body.get("y") or 0)))
    rw = max(24.0, min(src_w - rx, float(body.get("w") or 200)))
    rh = max(24.0, min(src_h - ry, float(body.get("h") or 200)))

    try:
        with Image.open(img_path) as im:
            im = im.convert("RGBA")
            real_w, real_h = im.size
            scale_x = real_w / src_w
            scale_y = real_h / src_h
            left = max(0, min(real_w - 8, int(round(rx * scale_x))))
            top = max(0, min(real_h - 8, int(round(ry * scale_y))))
            right = max(left + 8, min(real_w, int(round((rx + rw) * scale_x))))
            bottom = max(top + 8, min(real_h, int(round((ry + rh) * scale_y))))
            cropped = im.crop((left, top, right, bottom))

            # Upscale small crops smoothly so they work nicely as full battle maps
            cw, ch = cropped.size
            min_target = 960
            if max(cw, ch) < min_target:
                factor = min_target / max(1, max(cw, ch))
                cw = max(320, min(2400, int(round(cw * factor))))
                ch = max(240, min(2400, int(round(ch * factor))))
                cropped = cropped.resize((cw, ch), Image.Resampling.LANCZOS)

            room_id = new_id("room")
            dest_name = f"{room_id}.png"
            dest_path = (MAPS_DIR / dest_name).resolve()
            cropped.save(dest_path, format="PNG")
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Could not crop room image: {e}")

    room_name = str(body.get("name") or "Cropped Room").strip()[:80] or "Cropped Room"
    grid_sz = max(8.0, min(512.0, round(float(body.get("grid_size") or src_map.get("grid_size") or 64), 2)))

    new_room = {
        "id": room_id,
        "name": room_name,
        "map_kind": "room",
        "parent_map_id": src_map["id"],
        "image_url": f"/maps/{dest_name}",
        "width": cw,
        "height": ch,
        "grid_enabled": True,
        "grid_size": grid_sz,
        "grid_offset_x": 0,
        "grid_offset_y": 0,
        "grid_opacity": 0.22,
        "snap_to_grid": False,
        "camera_bookmarks": [],
        "fog_enabled": bool(body.get("fog_enabled", False)),
        "fog_default_hidden": True,
        "fog_strokes": [],
        "fog_redo": [],
        "fog_texture_opacity": float(src_map.get("fog_texture_opacity", 0.65)),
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
    manager.state["maps"].append(new_room)

    # Link an existing portal or create a brand-new Interaction Box on the Big Map!
    portal_obj = None
    portal_id = body.get("portal_id")
    if portal_id:
        for prt in src_map.setdefault("portals", []):
            if prt["id"] == portal_id:
                prt["target_map_id"] = room_id
                if not prt.get("label"):
                    prt["label"] = room_name
                portal_obj = prt
                break
    elif body.get("create_portal", True):
        portal_obj = {
            "id": new_id("prt"),
            "kind": "room_box",
            "label": room_name,
            "target_map_id": room_id,
            "x": round(rx, 1),
            "y": round(ry, 1),
            "w": round(rw, 1),
            "h": round(rh, 1),
            "locked": False,
            "opened": True,
            "clue_visible": True,
            "discovered": True,
            "above_fog": False,
            "hidden": False,
            "color": "#60a5fa",
            "notes": "",
        }
        src_map.setdefault("portals", []).append(portal_obj)

    if body.get("activate", False):
        manager.state["active_map_id"] = room_id
        manager.ensure_player_tokens_on_map(room_id)

    manager.save()
    await manager.broadcast_state()
    return {"ok": True, "room": new_room, "portal": portal_obj}


@app.post("/api/rooms/upload-image")
async def upload_room_image(
    file: UploadFile = File(...),
    x_dm_token: str | None = Header(default=None),
) -> dict[str, Any]:
    """Upload a verified PNG/JPG/WebP/GIF image for a Saved Room without interrupting the live player map."""
    _verify_dm_token(x_dm_token)
    content = await _read_upload_bounded(file, MAX_UPLOAD_IMAGE_BYTES, label="Image")
    dest_name, width, height = _validate_and_save_raster_image(content, prefix="rmimg")
    return {"ok": True, "image_url": f"/maps/{dest_name}", "width": width, "height": height}


@app.post("/api/handouts/upload-image")
async def upload_handout_image(
    file: UploadFile = File(...),
    x_dm_token: str | None = Header(default=None),
) -> dict[str, Any]:
    """Upload a verified PNG/JPG/WebP/GIF image for a Handout / Scene Spotlight / Codex entry."""
    _verify_dm_token(x_dm_token)
    content = await _read_upload_bounded(file, MAX_UPLOAD_IMAGE_BYTES, label="Image")
    dest_name, width, height = _validate_and_save_raster_image(content, prefix="handout")
    return {"ok": True, "image_url": f"/maps/{dest_name}", "width": width, "height": height}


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
    manager.create_backup_snapshot("pre_import")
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
async def import_character_json(body: dict[str, Any], request: Request) -> dict[str, Any]:
    allowed, retry_after = import_limiter.check_and_record(_client_ip(request))
    if not allowed:
        raise HTTPException(status_code=429, detail=f"Too many imports. Wait {retry_after}s.")

    if len(json.dumps(body, ensure_ascii=False).encode("utf-8")) > MAX_CHAR_JSON_BYTES:
        raise HTTPException(status_code=413, detail="Character JSON file exceeds 512 KB limit.")

    sheet = body.get("character") or body.get("sheet") or body
    if not isinstance(sheet, dict) or not any(k in sheet for k in ("character_name", "hp", "abilities")):
        raise HTTPException(status_code=400, detail="File does not look like a character JSON export.")
    owner_name = str(body.get("owner_name") or sheet.get("player_name") or "")[:64]
    saved = manager.db.upsert_saved_character(
        sheet=clamp_basic_sheet_rules(sheet),
        owner_name=owner_name,
    )
    await manager.broadcast_state()
    return {"ok": True, "saved": saved}


@app.post("/api/characters/import-pdf")
async def import_character_pdf(
    request: Request,
    file: UploadFile = File(...),
    player_id: str | None = Form(default=None),
    x_dm_token: str | None = Header(default=None),
    x_player_token: str | None = Header(default=None),
) -> dict[str, Any]:
    """Extract a D&D 5e / 2024 PDF character sheet, save to Character Library, and optionally load into a seat."""
    from .pdf_parser import parse_character_pdf

    allowed, retry_after = import_limiter.check_and_record(_client_ip(request))
    if not allowed:
        raise HTTPException(status_code=429, detail=f"Too many PDF imports. Wait {retry_after}s.")

    # If targeting a live seated player, verify the caller is the DM or the owner of that seat
    target = None
    if player_id:
        target = manager.find_player(player_id)
        if not target:
            raise HTTPException(status_code=404, detail="Target player seat not found.")
        expected_tok = str(target.get("session_token") or "")
        is_owner = bool(x_player_token and expected_tok and secrets.compare_digest(x_player_token, expected_tok))
        if not (_is_valid_dm_token(x_dm_token) or is_owner):
            raise HTTPException(
                status_code=403,
                detail="Only the Dungeon Master or the owner of this seat can overwrite its character sheet.",
            )

    content = await _read_upload_bounded(file, MAX_UPLOAD_PDF_BYTES, label="PDF file")
    if not content.startswith(b"%PDF-"):
        raise HTTPException(status_code=400, detail="Uploaded file is not a valid PDF document.")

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

    if target:
        loaded = copy.deepcopy(sheet)
        loaded["player_name"] = target["name"]
        target["sheet"] = loaded
        manager.sync_player_sheet_to_tokens(target)
        manager.save()

    await manager.broadcast_state()
    return {"ok": True, "saved": saved}


@app.post("/api/upgrades/parse-pdf")
async def parse_upgrade_pdf(
    request: Request,
    file: UploadFile = File(...),
    auto_save: bool = Form(default=False),
    x_dm_token: str | None = Header(default=None),
) -> dict[str, Any]:
    """Parse a D&D 5e / 2024 character sheet PDF into a Presaved Player Upgrade draft (or auto-save it)."""
    from .models import now_ts
    from .pdf_parser import parse_character_pdf

    _verify_dm_token(x_dm_token)

    allowed, retry_after = import_limiter.check_and_record(_client_ip(request))
    if not allowed:
        raise HTTPException(status_code=429, detail=f"Too many PDF imports. Wait {retry_after}s.")

    content = await _read_upload_bounded(file, MAX_UPLOAD_PDF_BYTES, label="PDF file")
    if not content.startswith(b"%PDF-"):
        raise HTTPException(status_code=400, detail="Uploaded file is not a valid PDF document.")

    try:
        sheet = parse_character_pdf(content)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Could not parse PDF: {e}")

    char_name = str(sheet.get("character_name") or "Hero").strip() or "Hero"
    player_name_pdf = str(sheet.get("player_name") or "").strip()
    cls_name = str(sheet.get("class_name") or "").strip()
    lvl = int(sheet.get("level") or 1)
    clean_filename = Path(file.filename or "character.pdf").name[:80]

    # Try auto-matching an existing seated player by character name or player name
    matched_player = None
    cn_low = char_name.lower()
    pn_low = player_name_pdf.lower()
    for p in manager.state.get("players", []):
        p_char = str((p.get("sheet") or {}).get("character_name") or "").strip().lower()
        p_name = str(p.get("name") or "").strip().lower()
        if (p_char and (p_char == cn_low or cn_low in p_char or p_char in cn_low)) or (
            pn_low and p_name and p_name == pn_low
        ):
            matched_player = p
            break

    stat_overrides: dict[str, Any] = {
        "level": lvl,
        "max_hp": int(sheet.get("max_hp") or 20),
        "hp": int(sheet.get("hp") or sheet.get("max_hp") or 20),
        "ac": int(sheet.get("ac") or 10),
        "proficiency_bonus": int(sheet.get("proficiency_bonus") or 2),
        "initiative_bonus": int(sheet.get("initiative_bonus") or 0),
        "speed": str(sheet.get("speed") or "30 ft"),
    }
    if int(sheet.get("temp_hp") or 0) > 0:
        stat_overrides["temp_hp"] = int(sheet["temp_hp"])
    if sheet.get("hit_dice"):
        stat_overrides["hit_dice"] = str(sheet["hit_dice"])
    if cls_name:
        stat_overrides["class_name"] = cls_name
    if sheet.get("race"):
        stat_overrides["race"] = str(sheet["race"])

    ab_out: dict[str, int] = {}
    for ab_k in ("str", "dex", "con", "int", "wis", "cha"):
        ab_obj = (sheet.get("abilities") or {}).get(ab_k)
        if isinstance(ab_obj, dict) and ab_obj.get("score") is not None:
            ab_out[ab_k] = max(1, min(30, int(ab_obj["score"])))
    if ab_out:
        stat_overrides["abilities"] = ab_out

    slots_out: dict[str, int] = {}
    raw_slots = (sheet.get("spellcasting") or {}).get("slots") or {}
    for sl_lvl in range(1, 10):
        sl_obj = raw_slots.get(str(sl_lvl))
        if isinstance(sl_obj, dict) and int(sl_obj.get("max") or 0) > 0:
            slots_out[str(sl_lvl)] = int(sl_obj["max"])
    if slots_out:
        stat_overrides["spell_slots_max"] = slots_out

    add_items = [
        {
            "name": str(it.get("name") or "").strip(),
            "qty": max(1, int(it.get("qty") or 1)),
            "weight": max(0.0, float(it.get("weight") or 0.0)),
            "category": str(it.get("category") or "Gear"),
            "rarity": str(it.get("rarity") or "Common"),
            "description": str(it.get("description") or ""),
            "unidentified": bool(it.get("unidentified", False)),
        }
        for it in (sheet.get("inventory") or [])
        if str(it.get("name") or "").strip()
    ]

    raw_cur = sheet.get("currency") or {}
    add_currency = {
        coin: max(0, int(raw_cur.get(coin) or 0)) for coin in ("cp", "sp", "ep", "gp", "pp")
    }

    add_spells = [
        {
            "name": str(sp.get("name") or "").strip(),
            "level": max(0, min(9, int(sp.get("level") or 0))),
            "prepared": bool(sp.get("prepared", True)),
            "notes": str(sp.get("notes") or ""),
        }
        for sp in ((sheet.get("spellcasting") or {}).get("spells") or [])
        if str(sp.get("name") or "").strip()
    ]

    title_cls = f" {cls_name}" if cls_name else ""
    draft: dict[str, Any] = {
        "title": f"{char_name} — Lvl {lvl}{title_cls} (PDF)",
        "description": f"Loaded from {clean_filename} · Overwrites filled stats; adds items, coins & spells safely.",
        "target_player_id": matched_player["id"] if matched_player else None,
        "stat_overrides": stat_overrides,
        "heal_to_max": False,
        "xp_add": 0,
        "add_items": add_items,
        "add_currency": add_currency,
        "add_spells": add_spells,
        "add_conditions": [],
        "append_features": str(sheet.get("features") or "").strip()[:1200],
        "append_notes": "",
    }

    matched_name = (
        (matched_player.get("sheet") or {}).get("character_name") or matched_player.get("name")
        if matched_player
        else None
    )

    if auto_save:
        record = {
            "id": new_id("upg"),
            **draft,
            "pushed_history": [],
            "created_at": now_ts(),
        }
        manager.state.setdefault("presaved_updates", []).insert(0, record)
        manager.save()
        await manager.broadcast_state()
        return {
            "ok": True,
            "upgrade": record,
            "draft": draft,
            "matched_player_name": matched_name,
        }

    return {
        "ok": True,
        "draft": draft,
        "matched_player_name": matched_name,
        "parsed_summary": {
            "character_name": char_name,
            "level": lvl,
            "class_name": cls_name,
            "items_count": len(add_items),
            "spells_count": len(add_spells),
            "slots_count": len(slots_out),
        },
    }


def _check_ws_origin(ws: WebSocket) -> bool:
    """Prevent Cross-Site WebSocket Hijacking (CSWSH) from unrelated websites."""
    origin = ws.headers.get("origin")
    if not origin:
        return True  # Non-browser clients / native tools
    host_header = ws.headers.get("host") or ""
    origin_host = (urlparse(origin).hostname or "").lower()
    req_host = host_header.split(":")[0].lower()
    if not origin_host:
        return False
    if origin_host == req_host:
        return True
    if origin_host in ("localhost", "127.0.0.1") and req_host in ("localhost", "127.0.0.1"):
        return True
    return False


@app.websocket("/ws")
async def websocket_endpoint(
    ws: WebSocket,
    role: str = Query("player"),
    token: str = Query(""),
    player_id: str = Query(""),
    popout: str = Query(""),
    view: str = Query(""),
) -> None:
    if not _check_ws_origin(ws):
        await ws.accept()
        await ws.close(code=4403, reason="Cross-origin WebSocket rejected")
        return

    is_popout = popout == "1"

    if role == "dm":
        if not _is_valid_dm_token(token):
            await ws.accept()
            await ws.close(code=4401, reason="Invalid DM session")
            return
        conn = ClientConnection(ws=ws, role="dm", player_id=None, is_popout=is_popout)
        if is_popout and view != "dm":
            conn.preview_as_player_id = "__table_display__"
    else:
        player = manager.find_player(player_id)
        expected_tok = str(player.get("session_token") or "") if player else ""
        if not player or not expected_tok or not secrets.compare_digest(token, expected_tok):
            await ws.accept()
            await ws.close(code=4401, reason="Invalid player session")
            return
        conn = ClientConnection(ws=ws, role="player", player_id=player["id"], is_popout=is_popout)

    await ws.accept()
    await manager.register_connection(conn)

    # Per-connection & tiered anti-flood limiters so spam cannot crawl the host or table
    client_ip = (ws.client.host if ws.client else "unknown") or "unknown"
    is_dm_conn = role == "dm"
    ws_limiter = SlidingWindowLimiter(max_hits=90 if is_dm_conn else 45, window_sec=5.0)
    heavy_ws_limiter = SlidingWindowLimiter(max_hits=60 if is_dm_conn else 15, window_sec=5.0)
    pointer_limiter = SlidingWindowLimiter(max_hits=200, window_sec=5.0)

    try:
        while True:
            raw = await ws.receive_text()
            if len(raw.encode("utf-8")) > MAX_WS_MESSAGE_BYTES:
                await manager.send_to_conn(conn, {"type": "ack", "ok": False, "error": "Message exceeds maximum allowed size."})
                continue

            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                await manager.send_to_conn(conn, {"type": "ack", "ok": False, "error": "Invalid JSON message"})
                continue

            if not isinstance(msg, dict):
                await manager.send_to_conn(conn, {"type": "ack", "ok": False, "error": "Malformed message"})
                continue

            msg_id = msg.get("id")
            action = str(msg.get("action") or "")
            payload = msg.get("payload") if isinstance(msg.get("payload"), dict) else {}

            if action == "ping":
                await manager.send_to_conn(conn, {"type": "pong", "id": msg_id, "state_rev": manager.state_rev})
                continue

            if action == "request_state":
                allowed, _ = pointer_limiter.check_and_record("sync")
                if not allowed:
                    continue
                ok = await manager.send_state_to_conn(conn, force=True)
                if msg_id is not None:
                    await manager.send_to_conn(conn, {"type": "ack", "id": msg_id, "ok": ok, "state_rev": manager.state_rev})
                continue

            if action in ("player_pointer", "dm_viewport"):
                allowed, _ = pointer_limiter.check_and_record("ptr")
                if not allowed:
                    continue
                try:
                    result = await manager.dispatch(conn=conn, action=action, payload=payload)
                except Exception:
                    continue
                if msg_id is not None:
                    await manager.send_to_conn(conn, {"type": "ack", "id": msg_id, **result})
                continue

            allowed, retry_after = ws_limiter.check_and_record("ws")
            if not allowed:
                await manager.send_to_conn(
                    conn,
                    {
                        "type": "ack",
                        "id": msg_id,
                        "ok": False,
                        "throttled": True,
                        "retry_after": retry_after,
                        "error": f"Rate limit reached — please wait {retry_after}s.",
                    },
                )
                continue

            if action in HEAVY_WS_ACTIONS:
                h_ok, h_retry = heavy_ws_limiter.check_and_record("heavy")
                if not h_ok:
                    await manager.send_to_conn(
                        conn,
                        {
                            "type": "ack",
                            "id": msg_id,
                            "ok": False,
                            "throttled": True,
                            "retry_after": h_retry,
                            "error": f"Too many rapid actions — please wait {h_retry}s.",
                        },
                    )
                    continue

            if not is_dm_conn:
                ip_ok, ip_retry = ws_ip_limiter.check_and_record(client_ip)
                if not ip_ok:
                    await manager.send_to_conn(
                        conn,
                        {
                            "type": "ack",
                            "id": msg_id,
                            "ok": False,
                            "throttled": True,
                            "retry_after": ip_retry,
                            "error": f"Network rate limit reached — please wait {ip_retry}s.",
                        },
                    )
                    continue

            try:
                result = await manager.dispatch(conn=conn, action=action, payload=payload)
            except Exception:
                await manager.send_to_conn(
                    conn,
                    {
                        "type": "ack",
                        "id": msg_id,
                        "ok": False,
                        "error": "Action could not be applied — syncing table state.",
                    },
                )
                await manager.send_state_to_conn(conn, force=True)
                continue
            await manager.send_to_conn(conn, {"type": "ack", "id": msg_id, **result})
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        await manager.unregister_connection(conn)
