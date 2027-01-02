"""Standalone, stdlib-only release updater with strict SHA-256 verification.

Security model:
- Read-only release checks may be surfaced in the DM web UI.
- Downloading, verifying, staging, and applying updates are ONLY triggered by the
  host physically typing ``update`` into the open server terminal (or running
  ``python -m server.updater --apply`` locally from the launcher).
- HTTPS-only allowlisted GitHub release hosts (redirects re-validated).
- Mandatory SHA-256 verification against ``SHA256SUMS.txt`` and/or GitHub's API
  asset ``digest`` field; mismatches or missing hashes abort immediately.
- Strict zip-slip, symlink, Windows reserved device name, and zip-bomb checks.
- Protected runtime directories (``data/``, ``.venv/``, ``.git/``, etc.) are never
  overwritten, and ``data/campaign.db`` is backed up before staging.
- Uses ONLY the Python standard library so ``--apply`` works even if packages
  change or before pip runs.
"""

from __future__ import annotations

import argparse
import hashlib
import hmac
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import sqlite3
import ssl
import subprocess
import sys
import threading
import time
from typing import Any, Callable
import urllib.error
import urllib.parse
import urllib.request
import zipfile

from server.version import APP_VERSION, GITHUB_REPO

ALLOWED_DOWNLOAD_HOSTS = frozenset({
    "github.com",
    "api.github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
    "codeload.github.com",
})

MAX_RELEASE_ZIP_BYTES = 100 * 1024 * 1024   # 100 MB
MAX_SHA256SUMS_BYTES = 64 * 1024            # 64 KB
MAX_EXTRACTED_BYTES = 200 * 1024 * 1024     # 200 MB
MAX_EXTRACTED_FILES = 2500

PROTECTED_TOP_LEVEL = frozenset({
    "data",
    ".venv",
    "venv",
    ".git",
    "_pending_update",
    ".dnd_linked_venv",
    ".env",
    "__pycache__",
})


def _is_protected_path(rel_posix: str) -> bool:
    """Return True if ``rel_posix`` targets a protected runtime or campaign-data path."""
    top = rel_posix.split("/", 1)[0]
    return top in PROTECTED_TOP_LEVEL or top.startswith("data_backup_")

REQUIRED_APP_FILES = (
    "app.py",
    "server/main.py",
    "static/index.html",
)

WINDOWS_RESERVED_NAMES = frozenset({
    "CON",
    "PRN",
    "AUX",
    "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
})

_HEX64_RE = re.compile(r"^[0-9a-f]{64}$")
_SEMVER_RE = re.compile(r"v?(\d+)\.(\d+)(?:\.(\d+))?")
_CACHE_LOCK = threading.Lock()
_UPDATE_CACHE: dict[str, Any] = {}
_UPDATE_CACHE_TS = 0.0

TERMINAL_INSTRUCTION = 'Type "update" in the host server terminal window and press Enter.'


def parse_semver(version: str) -> tuple[int, int, int]:
    """Parse a version tag like 'v2.4.0' or '2.4' into a comparable (major, minor, patch) tuple."""
    match = _SEMVER_RE.search(str(version or "").strip())
    if not match:
        return (0, 0, 0)
    major = int(match.group(1))
    minor = int(match.group(2))
    patch = int(match.group(3) or 0)
    return (major, minor, patch)


def is_newer_version(latest: str, current: str) -> bool:
    """Return True if ``latest`` is strictly newer than ``current``."""
    return parse_semver(latest) > parse_semver(current)


def validate_download_url(url: str) -> str:
    """Ensure ``url`` uses HTTPS and targets an allowlisted GitHub release host."""
    raw = str(url or "").strip()
    if not raw or any(ch in raw for ch in ("\r", "\n", "\x00")):
        raise ValueError("Invalid or empty download URL.")
    parsed = urllib.parse.urlparse(raw)
    if parsed.scheme.lower() != "https":
        raise ValueError(f"Refusing non-HTTPS URL: {parsed.scheme!r}")
    host = (parsed.hostname or "").lower()
    if host not in ALLOWED_DOWNLOAD_HOSTS:
        raise ValueError(f"Refusing URL from untrusted host: {host!r}")
    if parsed.username or parsed.password:
        raise ValueError("Refusing URL containing embedded credentials.")
    return raw


class _AllowlistRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Validate every HTTP redirect target against the HTTPS GitHub host allowlist."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        abs_url = urllib.parse.urljoin(req.full_url, newurl)
        validate_download_url(abs_url)
        return super().redirect_request(req, fp, code, msg, headers, abs_url)


def _http_get_bytes(
    url: str,
    max_bytes: int,
    timeout: float = 15.0,
    headers: dict[str, str] | None = None,
) -> bytes:
    """Download bytes over HTTPS from an allowlisted GitHub host with strict size limits."""
    safe_url = validate_download_url(url)
    req_headers = {
        "User-Agent": f"DnD-Tool-Updater/{APP_VERSION}",
        "Accept": "*/*",
    }
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(safe_url, headers=req_headers, method="GET")
    ssl_ctx = ssl.create_default_context()
    opener = urllib.request.build_opener(
        urllib.request.HTTPSHandler(context=ssl_ctx),
        _AllowlistRedirectHandler(),
    )
    chunks: list[bytes] = []
    total = 0
    with opener.open(req, timeout=timeout) as resp:
        validate_download_url(resp.geturl())
        cl_header = resp.headers.get("Content-Length")
        if cl_header and cl_header.isdigit() and int(cl_header) > max_bytes:
            raise ValueError(f"Download exceeds maximum allowed size ({max_bytes} bytes).")
        while True:
            chunk = resp.read(65536)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                raise ValueError(f"Download exceeded maximum allowed size ({max_bytes} bytes).")
            chunks.append(chunk)
    return b"".join(chunks)


def compute_sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest().lower()


def compute_sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest().lower()


def parse_sha256sums(text: str) -> dict[str, str]:
    """Parse standard ``sha256sum`` output lines into ``{filename: sha256_hex}``."""
    out: dict[str, str] = {}
    for raw_line in str(text or "").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split(None, 1)
        if len(parts) != 2:
            continue
        digest = parts[0].strip().lower()
        if not _HEX64_RE.fullmatch(digest):
            continue
        fname = parts[1].strip()
        if fname.startswith("*"):
            fname = fname[1:]
        fname = fname.replace("\\", "/")
        base = fname.rsplit("/", 1)[-1].strip()
        if base:
            out[base] = digest
            out[base.lower()] = digest
    return out


def _extract_api_digest(asset: dict[str, Any]) -> str | None:
    raw = str(asset.get("digest") or "").strip().lower()
    if raw.startswith("sha256:"):
        hex_part = raw[7:].strip()
        if _HEX64_RE.fullmatch(hex_part):
            return hex_part
    return None


def _base_status(current_version: str) -> dict[str, Any]:
    return {
        "ok": False,
        "current_version": current_version,
        "latest_version": None,
        "update_available": False,
        "release_name": "",
        "release_url": f"https://github.com/{GITHUB_REPO}/releases/latest",
        "release_notes": "",
        "zip_name": None,
        "zip_url": None,
        "sha256sums_url": None,
        "api_digest": None,
        "has_sha256": False,
        "checked_at": time.time(),
        "error": None,
        "terminal_required": True,
        "instruction": TERMINAL_INSTRUCTION,
    }


def check_for_update(
    current_version: str = APP_VERSION,
    *,
    _fetcher: Callable[[str], bytes] | None = None,
) -> dict[str, Any]:
    """Read-only check against GitHub Releases API for a newer version."""
    status = _base_status(current_version)
    api_url = f"https://api.github.com/repos/{GITHUB_REPO}/releases/latest"
    try:
        if _fetcher is not None:
            raw = _fetcher(api_url)
        else:
            raw = _http_get_bytes(
                api_url,
                max_bytes=1024 * 1024,
                timeout=12.0,
                headers={"Accept": "application/vnd.github+json"},
            )
        data = json.loads(raw.decode("utf-8"))
        if not isinstance(data, dict):
            raise ValueError("Unexpected release API response format.")
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            status["error"] = "No published GitHub release found yet."
        else:
            status["error"] = f"GitHub release check returned HTTP {exc.code}."
        return status
    except Exception as exc:
        status["error"] = f"Could not check for updates: {exc}"
        return status

    tag = str(data.get("tag_name") or "").strip()
    latest_clean = tag.lstrip("vV") if tag else ""
    release_url = str(data.get("html_url") or status["release_url"]).strip()
    if not release_url.startswith("https://github.com/"):
        release_url = f"https://github.com/{GITHUB_REPO}/releases/latest"
    body = str(data.get("body") or "").strip()
    if len(body) > 1200:
        body = body[:1197].rstrip() + "..."

    assets = data.get("assets") if isinstance(data.get("assets"), list) else []
    zip_asset: dict[str, Any] | None = None
    sums_asset: dict[str, Any] | None = None

    for asset in assets:
        if not isinstance(asset, dict):
            continue
        name = str(asset.get("name") or "").strip()
        lower = name.lower()
        dl_url = str(asset.get("browser_download_url") or "").strip()
        if not dl_url:
            continue
        if lower == "sha256sums.txt":
            sums_asset = asset
        elif lower.endswith(".zip"):
            if zip_asset is None or lower.startswith("dnd-tool-"):
                zip_asset = asset

    status["ok"] = True
    status["latest_version"] = latest_clean or None
    status["release_name"] = str(data.get("name") or tag or latest_clean).strip()
    status["release_url"] = release_url
    status["release_notes"] = body
    status["update_available"] = bool(latest_clean and is_newer_version(latest_clean, current_version))

    if zip_asset is not None:
        status["zip_name"] = str(zip_asset.get("name") or "").strip() or None
        status["zip_url"] = str(zip_asset.get("browser_download_url") or "").strip() or None
        status["api_digest"] = _extract_api_digest(zip_asset)
    if sums_asset is not None:
        status["sha256sums_url"] = str(sums_asset.get("browser_download_url") or "").strip() or None

    status["has_sha256"] = bool(status["sha256sums_url"] or status["api_digest"])
    return status


def get_cached_update_status(
    refresh: bool = False,
    min_refresh_interval: float = 15.0,
) -> dict[str, Any]:
    """Return cached read-only update status, optionally refreshing from GitHub."""
    global _UPDATE_CACHE, _UPDATE_CACHE_TS
    now = time.monotonic()
    with _CACHE_LOCK:
        cached = dict(_UPDATE_CACHE) if _UPDATE_CACHE else None
        age = now - _UPDATE_CACHE_TS if _UPDATE_CACHE_TS > 0 else float("inf")
    if cached is not None and (not refresh or age < min_refresh_interval):
        return cached
    if cached is None and not refresh:
        return _base_status(APP_VERSION)
    fresh = check_for_update(APP_VERSION)
    with _CACHE_LOCK:
        _UPDATE_CACHE = dict(fresh)
        _UPDATE_CACHE_TS = time.monotonic()
    return fresh


def _validate_rel_posix_path(raw_name: str) -> str:
    """Validate and normalize an archive/manifest relative POSIX path."""
    if not raw_name or "\x00" in raw_name:
        raise ValueError(f"Unsafe path in archive: {raw_name!r}")
    if "\\" in raw_name or re.match(r"^[A-Za-z]:", raw_name):
        raise ValueError(f"Refusing Windows drive/backslash path: {raw_name!r}")
    if raw_name.startswith("/"):
        raise ValueError(f"Refusing absolute path in archive: {raw_name!r}")
    pure = PurePosixPath(raw_name)
    parts = [p for p in pure.parts if p not in ("", ".")]
    if not parts:
        return ""
    for part in parts:
        if part == "..":
            raise ValueError(f"Refusing path traversal entry: {raw_name!r}")
        stem = part.split(".", 1)[0].upper()
        if stem in WINDOWS_RESERVED_NAMES:
            raise ValueError(f"Refusing Windows reserved device name: {raw_name!r}")
        if part.endswith((" ", ".")) and part not in (".gitignore",):
            raise ValueError(f"Refusing unsafe trailing space/dot segment: {raw_name!r}")
    return "/".join(parts)


def safe_extract_zip(zip_bytes: bytes, dest_dir: Path) -> dict[str, str]:
    """Safely extract a release ZIP into ``dest_dir`` and return ``{rel_posix_path: sha256}``."""
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest_root = dest_dir.resolve()
    manifest: dict[str, str] = {}

    with zipfile.ZipFile(io.BytesIO(zip_bytes), mode="r") as zf:
        infos = zf.infolist()
        normalized: list[tuple[zipfile.ZipInfo, str]] = []
        top_levels: set[str] = set()
        file_count = 0

        for info in infos:
            mode = (info.external_attr >> 16) & 0o170000
            if mode == 0o120000:
                raise ValueError(f"Refusing symlink entry in archive: {info.filename!r}")
            rel = _validate_rel_posix_path(info.filename)
            if not rel:
                continue
            normalized.append((info, rel))
            top_levels.add(rel.split("/", 1)[0])
            if not info.is_dir():
                file_count += 1

        if file_count > MAX_EXTRACTED_FILES:
            raise ValueError(f"Archive contains too many files ({file_count} > {MAX_EXTRACTED_FILES}).")

        # Strip a single wrapper folder (e.g. DnD-Tool-v2.5.0/) if all entries share it
        strip_prefix = ""
        if len(top_levels) == 1:
            only = next(iter(top_levels))
            if all(r == only or r.startswith(only + "/") for _, r in normalized) and any(
                r.startswith(only + "/") for _, r in normalized
            ):
                strip_prefix = only + "/"

        total_bytes = 0
        for info, rel in normalized:
            if info.is_dir():
                continue
            if strip_prefix:
                if not rel.startswith(strip_prefix):
                    continue
                rel = rel[len(strip_prefix):]
            if not rel:
                continue
            if _is_protected_path(rel):
                continue

            out_path = (dest_dir / Path(*rel.split("/"))).resolve()
            if not out_path.is_relative_to(dest_root):
                raise ValueError(f"Zip-slip path rejected: {info.filename!r}")
            out_path.parent.mkdir(parents=True, exist_ok=True)

            hasher = hashlib.sha256()
            with zf.open(info, mode="r") as src, out_path.open("wb") as dst:
                while True:
                    chunk = src.read(65536)
                    if not chunk:
                        break
                    total_bytes += len(chunk)
                    if total_bytes > MAX_EXTRACTED_BYTES:
                        raise ValueError("Archive expanded beyond maximum allowed size.")
                    hasher.update(chunk)
                    dst.write(chunk)
            manifest[rel] = hasher.hexdigest().lower()

    for req_file in REQUIRED_APP_FILES:
        if req_file not in manifest:
            raise ValueError(f"Release archive is missing required file: {req_file}")
    return manifest


def backup_campaign_db(base_dir: Path, current_version: str) -> Path | None:
    """Create a consistent SQLite backup of ``data/campaign.db`` before staging an update."""
    db_path = base_dir / "data" / "campaign.db"
    if not db_path.is_file():
        return None
    backups_dir = base_dir / "data" / "backups"
    backups_dir.mkdir(parents=True, exist_ok=True)
    ts = time.strftime("%Y%m%d_%H%M%S", time.gmtime())
    safe_ver = re.sub(r"[^0-9A-Za-z._-]", "_", str(current_version))
    dest = backups_dir / f"pre_update_v{safe_ver}_{ts}.db"
    try:
        with sqlite3.connect(str(db_path), timeout=10.0) as src_conn:
            with sqlite3.connect(str(dest), timeout=10.0) as dst_conn:
                src_conn.backup(dst_conn)
    except Exception:
        shutil.copy2(db_path, dest)
    return dest


def stage_release_update(
    base_dir: Path,
    current_version: str = APP_VERSION,
    *,
    force: bool = False,
    log: Callable[[str], None] = print,
    _check_fn: Callable[[str], dict[str, Any]] | None = None,
    _download_fn: Callable[[str, int], bytes] | None = None,
) -> dict[str, Any]:
    """Check, download, SHA-256 verify, backup DB, and stage the latest GitHub release."""
    base_dir = Path(base_dir).resolve()
    checker = _check_fn or check_for_update
    downloader = _download_fn or (lambda u, limit: _http_get_bytes(u, max_bytes=limit, timeout=60.0))

    log(f"[UPDATER] Checking GitHub Releases for {GITHUB_REPO} (current: v{current_version})...")
    info = checker(current_version)
    if not info.get("ok"):
        err = info.get("error") or "Update check failed."
        log(f"[UPDATER] {err}")
        return {"ok": False, "error": err}

    latest = str(info.get("latest_version") or "").strip()
    if not latest:
        err = "Latest release did not specify a version tag."
        log(f"[UPDATER] {err}")
        return {"ok": False, "error": err}

    if not info.get("update_available") and not force:
        msg = f"Already up to date (current v{current_version}, latest v{latest})."
        log(f"[UPDATER] {msg}")
        return {"ok": False, "up_to_date": True, "error": msg, "latest_version": latest}

    zip_name = str(info.get("zip_name") or "").strip()
    zip_url = str(info.get("zip_url") or "").strip()
    sums_url = str(info.get("sha256sums_url") or "").strip()
    api_digest = str(info.get("api_digest") or "").strip().lower() or None

    if not zip_name or not zip_url:
        err = f"Release v{latest} does not contain a downloadable .zip asset."
        log(f"[UPDATER] {err}")
        return {"ok": False, "error": err}

    if not sums_url and not api_digest:
        err = "Release does not provide a SHA-256 hash — refusing unverified update."
        log(f"[UPDATER] {err}")
        return {"ok": False, "error": err}

    try:
        validate_download_url(zip_url)
        if sums_url:
            validate_download_url(sums_url)
    except ValueError as exc:
        log(f"[UPDATER] Security check failed: {exc}")
        return {"ok": False, "error": str(exc)}

    expected_from_sums: str | None = None
    if sums_url:
        log("[UPDATER] Downloading SHA256SUMS.txt...")
        try:
            sums_bytes = downloader(sums_url, MAX_SHA256SUMS_BYTES)
            sums_map = parse_sha256sums(sums_bytes.decode("utf-8", errors="replace"))
            expected_from_sums = sums_map.get(zip_name) or sums_map.get(zip_name.lower())
        except Exception as exc:
            err = f"Failed to download SHA256SUMS.txt: {exc}"
            log(f"[UPDATER] {err}")
            return {"ok": False, "error": err}
        if not expected_from_sums:
            err = f"SHA256SUMS.txt did not contain an entry for {zip_name!r}."
            log(f"[UPDATER] {err}")
            return {"ok": False, "error": err}

    if expected_from_sums and api_digest and not hmac.compare_digest(expected_from_sums, api_digest):
        err = (
            "SHA-256 hash conflict between SHA256SUMS.txt and GitHub API digest — "
            "refusing update."
        )
        log(f"[UPDATER] {err}")
        log(f"          SHA256SUMS.txt: {expected_from_sums}")
        log(f"          API digest:     {api_digest}")
        return {"ok": False, "error": err}

    expected_sha256 = expected_from_sums or api_digest
    if not expected_sha256 or not _HEX64_RE.fullmatch(expected_sha256):
        err = "Release SHA-256 hash is invalid — refusing update."
        log(f"[UPDATER] {err}")
        return {"ok": False, "error": err}

    log(f"[UPDATER] Downloading {zip_name} for v{latest}...")
    try:
        zip_bytes = downloader(zip_url, MAX_RELEASE_ZIP_BYTES)
    except Exception as exc:
        err = f"Failed to download release archive: {exc}"
        log(f"[UPDATER] {err}")
        return {"ok": False, "error": err}

    actual_sha256 = compute_sha256_bytes(zip_bytes)
    if not hmac.compare_digest(actual_sha256, expected_sha256):
        err = "SHA-256 verification FAILED — archive hash does not match release hash."
        log(f"[ERROR] {err}")
        log(f"        Expected: {expected_sha256}")
        log(f"        Actual:   {actual_sha256}")
        return {
            "ok": False,
            "error": err,
            "expected_sha256": expected_sha256,
            "actual_sha256": actual_sha256,
        }

    log(f"[OK] SHA-256 verified: {actual_sha256}")

    pending_dir = base_dir / "_pending_update"
    payload_dir = pending_dir / "payload"
    if pending_dir.exists():
        shutil.rmtree(pending_dir, ignore_errors=True)
    payload_dir.mkdir(parents=True, exist_ok=True)

    try:
        files_manifest = safe_extract_zip(zip_bytes, payload_dir)
    except Exception as exc:
        shutil.rmtree(pending_dir, ignore_errors=True)
        err = f"Release archive failed safety checks: {exc}"
        log(f"[ERROR] {err}")
        return {"ok": False, "error": err}

    backup_path: Path | None = None
    try:
        backup_path = backup_campaign_db(base_dir, current_version)
        if backup_path:
            log(f"[OK] Campaign database backed up to {backup_path}")
    except Exception as exc:
        log(f"[WARNING] Could not create pre-update DB backup: {exc}")

    manifest = {
        "version": latest,
        "previous_version": current_version,
        "zip_name": zip_name,
        "zip_sha256": actual_sha256,
        "staged_at": time.time(),
        "files": files_manifest,
    }
    manifest_tmp = pending_dir / "manifest.json.tmp"
    manifest_path = pending_dir / "manifest.json"
    manifest_tmp.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    os.replace(manifest_tmp, manifest_path)

    log(f"[OK] Staged {len(files_manifest)} verified files for v{latest}.")
    return {
        "ok": True,
        "version": latest,
        "zip_sha256": actual_sha256,
        "file_count": len(files_manifest),
        "backup_path": str(backup_path) if backup_path else None,
    }


def apply_staged_update(
    base_dir: Path,
    *,
    run_pip: bool = True,
    log: Callable[[str], None] = print,
) -> dict[str, Any]:
    """Re-verify every staged file's SHA-256 and atomically swap them into ``base_dir``."""
    base_dir = Path(base_dir).resolve()
    pending_dir = base_dir / "_pending_update"
    payload_dir = pending_dir / "payload"
    manifest_path = pending_dir / "manifest.json"
    rollback_dir = pending_dir / "rollback"

    if not manifest_path.is_file() or not payload_dir.is_dir():
        err = "No staged update found in _pending_update/."
        log(f"[UPDATER] {err}")
        return {"ok": False, "error": err}

    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        files = manifest.get("files")
        if not isinstance(files, dict) or not files:
            raise ValueError("Manifest contains no files.")
    except Exception as exc:
        err = f"Invalid update manifest: {exc}"
        log(f"[ERROR] {err}")
        return {"ok": False, "error": err}

    # Phase 1: Re-verify every single staged file BEFORE modifying anything in base_dir
    verified: list[tuple[str, Path, Path]] = []
    payload_root = payload_dir.resolve()
    data_root = (base_dir / "data").resolve()
    for rel_raw, expected_hash in files.items():
        try:
            rel = _validate_rel_posix_path(str(rel_raw))
        except ValueError as exc:
            err = f"Invalid path in manifest: {exc}"
            log(f"[ERROR] {err}")
            return {"ok": False, "error": err}
        if not rel:
            continue
        if _is_protected_path(rel):
            continue
        if not _HEX64_RE.fullmatch(str(expected_hash or "").lower()):
            err = f"Invalid SHA-256 hash in manifest for {rel}."
            log(f"[ERROR] {err}")
            return {"ok": False, "error": err}
        src = (payload_dir / Path(*rel.split("/"))).resolve()
        dst = (base_dir / Path(*rel.split("/"))).resolve()
        if not src.is_relative_to(payload_root) or not src.is_file():
            err = f"Staged file missing or escaped payload dir: {rel}"
            log(f"[ERROR] {err}")
            return {"ok": False, "error": err}
        if not dst.is_relative_to(base_dir):
            err = f"Destination path escaped app directory: {rel}"
            log(f"[ERROR] {err}")
            return {"ok": False, "error": err}
        if dst == data_root or dst.is_relative_to(data_root):
            continue
        actual_hash = compute_sha256_file(src)
        if not hmac.compare_digest(actual_hash, str(expected_hash).lower()):
            err = f"Staged file SHA-256 mismatch for {rel} — aborting without touching app."
            log(f"[ERROR] {err}")
            return {"ok": False, "error": err}
        verified.append((rel, src, dst))

    for req_file in REQUIRED_APP_FILES:
        if not any(rel == req_file for rel, _, _ in verified):
            err = f"Staged update is missing required file: {req_file}"
            log(f"[ERROR] {err}")
            return {"ok": False, "error": err}

    req_path = base_dir / "requirements.txt"
    old_req_hash = compute_sha256_file(req_path) if req_path.is_file() else None

    # Phase 2: Save rollback copies and swap files
    if rollback_dir.exists():
        shutil.rmtree(rollback_dir, ignore_errors=True)
    rollback_dir.mkdir(parents=True, exist_ok=True)
    existed_before: list[tuple[Path, Path]] = []
    created_new: list[Path] = []

    try:
        for rel, src, dst in verified:
            if dst == data_root or dst.is_relative_to(data_root):
                raise RuntimeError(f"Refusing to modify protected campaign data path: {rel}")
            if dst.is_file():
                rb = rollback_dir / Path(*rel.split("/"))
                rb.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(dst, rb)
                existed_before.append((rb, dst))
            else:
                created_new.append(dst)
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
    except Exception as exc:
        log(f"[ERROR] Update failed during file swap ({exc}) — rolling back...")
        for rb, dst in existed_before:
            try:
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(rb, dst)
            except Exception:
                pass
        for dst in created_new:
            try:
                if dst.is_file() and not dst.is_relative_to(data_root):
                    dst.unlink()
            except Exception:
                pass
        return {"ok": False, "error": f"Update failed and was rolled back: {exc}"}

    # Phase 3: Reinstall pip requirements only if requirements.txt changed
    pip_ran = False
    new_req_hash = compute_sha256_file(req_path) if req_path.is_file() else None
    if run_pip and new_req_hash and new_req_hash != old_req_hash:
        log("[UPDATER] requirements.txt changed — updating Python packages...")
        pip_ran = True
        try:
            subprocess.run(
                [sys.executable, "-m", "pip", "install", "-r", str(req_path)],
                cwd=str(base_dir),
                check=True,
            )
            deps_marker = base_dir / ".venv" / ".deps_installed"
            if deps_marker.parent.is_dir():
                deps_marker.write_text("ok\n", encoding="utf-8")
        except Exception as exc:
            log(f"[WARNING] Package install failed: {exc}")

    shutil.rmtree(pending_dir, ignore_errors=True)
    target_ver = str(manifest.get("version") or "").strip()
    log(f"[OK] Successfully applied update v{target_ver} ({len(verified)} files updated).")
    log("[OK] Campaign data in data/ was preserved untouched.")
    return {
        "ok": True,
        "version": target_ver,
        "files_updated": len(verified),
        "pip_ran": pip_ran,
    }


def _cli_main() -> int:
    parser = argparse.ArgumentParser(description="DnD-Tool SHA-256 Verified Updater")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--check", action="store_true", help="Check GitHub Releases for updates")
    group.add_argument("--stage", action="store_true", help="Download, verify SHA-256, and stage update")
    group.add_argument("--apply", action="store_true", help="Verify staged files and apply update")
    parser.add_argument("--force", action="store_true", help="Re-stage even if same version")
    parser.add_argument("--no-pip", action="store_true", help="Skip pip install on --apply")
    parser.add_argument("--dir", default="", help="Target app directory (default: repo root)")
    args = parser.parse_args()

    base_dir = Path(args.dir).resolve() if args.dir else Path(__file__).resolve().parent.parent

    if args.check:
        res = check_for_update(APP_VERSION)
        print(json.dumps(res, indent=2))
        return 0 if res.get("ok") else 1

    if args.stage:
        res = stage_release_update(base_dir, APP_VERSION, force=args.force)
        return 0 if res.get("ok") else 1

    if args.apply:
        res = apply_staged_update(base_dir, run_pip=not args.no_pip)
        return 0 if res.get("ok") else 1

    return 1


if __name__ == "__main__":
    raise SystemExit(_cli_main())
