"""SQLite persistence layer for campaign state and saved character library."""

from __future__ import annotations

import json
import sqlite3
import threading
from pathlib import Path
from typing import Any

from .models import new_id, now_ts


class CampaignDB:
    """Thread-safe SQLite store for campaign state and saved characters."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        return conn

    def _init_schema(self) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS kv_store (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_at REAL NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS saved_characters (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    class_name TEXT NOT NULL DEFAULT '',
                    level INTEGER NOT NULL DEFAULT 1,
                    owner_name TEXT NOT NULL DEFAULT '',
                    sheet_json TEXT NOT NULL,
                    updated_at REAL NOT NULL
                )
                """
            )
            conn.commit()

    def load_state(self) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT value FROM kv_store WHERE key = 'campaign_state'"
            ).fetchone()
            if not row:
                return None
            return json.loads(row["value"])

    def save_state(self, state: dict[str, Any]) -> None:
        payload = json.dumps(state, ensure_ascii=False)
        ts = now_ts()
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO kv_store (key, value, updated_at)
                VALUES ('campaign_state', ?, ?)
                ON CONFLICT(key) DO UPDATE SET
                    value = excluded.value,
                    updated_at = excluded.updated_at
                """,
                (payload, ts),
            )
            conn.commit()

    def checkpoint_wal(self) -> None:
        """Flush SQLite WAL frames into the main campaign.db file cleanly."""
        with self._lock, self._connect() as conn:
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE);")
            conn.commit()

    # --- Saved Character Library ---

    def list_saved_characters(self) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT id, name, class_name, level, owner_name, sheet_json, updated_at
                FROM saved_characters
                ORDER BY updated_at DESC
                """
            ).fetchall()
            out: list[dict[str, Any]] = []
            for r in rows:
                out.append(
                    {
                        "id": r["id"],
                        "name": r["name"],
                        "class_name": r["class_name"],
                        "level": r["level"],
                        "owner_name": r["owner_name"],
                        "sheet": json.loads(r["sheet_json"]),
                        "updated_at": r["updated_at"],
                    }
                )
            return out

    def get_saved_character(self, char_id: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            r = conn.execute(
                """
                SELECT id, name, class_name, level, owner_name, sheet_json, updated_at
                FROM saved_characters
                WHERE id = ?
                """,
                (char_id,),
            ).fetchone()
            if not r:
                return None
            return {
                "id": r["id"],
                "name": r["name"],
                "class_name": r["class_name"],
                "level": r["level"],
                "owner_name": r["owner_name"],
                "sheet": json.loads(r["sheet_json"]),
                "updated_at": r["updated_at"],
            }

    def upsert_saved_character(
        self,
        sheet: dict[str, Any],
        owner_name: str = "",
        char_id: str | None = None,
    ) -> dict[str, Any]:
        cid = char_id or new_id("char")
        name = (sheet.get("character_name") or "Unnamed Hero").strip() or "Unnamed Hero"
        class_name = str(sheet.get("class_name") or "Adventurer").strip()
        try:
            level = max(1, int(sheet.get("level", 1)))
        except (ValueError, TypeError):
            level = 1
        ts = now_ts()
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO saved_characters (id, name, class_name, level, owner_name, sheet_json, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    class_name = excluded.class_name,
                    level = excluded.level,
                    owner_name = excluded.owner_name,
                    sheet_json = excluded.sheet_json,
                    updated_at = excluded.updated_at
                """,
                (cid, name, class_name, level, owner_name, json.dumps(sheet, ensure_ascii=False), ts),
            )
            conn.commit()
        return {
            "id": cid,
            "name": name,
            "class_name": class_name,
            "level": level,
            "owner_name": owner_name,
            "sheet": sheet,
            "updated_at": ts,
        }

    def delete_saved_character(self, char_id: str) -> bool:
        with self._lock, self._connect() as conn:
            cur = conn.execute("DELETE FROM saved_characters WHERE id = ?", (char_id,))
            conn.commit()
            return cur.rowcount > 0
