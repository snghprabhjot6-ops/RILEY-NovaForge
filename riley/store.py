"""SQLite chat storage. Each operation owns its connection for thread safety."""

from __future__ import annotations

import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from .models import Message

CHAT_COLUMNS = "id, title, created_at, pinned, updated_at"
ORDER = "ORDER BY pinned DESC, COALESCE(updated_at, created_at) DESC, rowid DESC"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _chat(row: sqlite3.Row) -> dict:
    chat = dict(row)
    chat["pinned"] = bool(chat.get("pinned"))
    chat["updated_at"] = chat.get("updated_at") or chat["created_at"]
    return chat


def _like(text: str) -> str:
    escaped = text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def _snippet(content: str | None, query: str, width: int = 90) -> str:
    if not content:
        return ""
    flat = " ".join(content.split())
    at = flat.lower().find(query.lower())
    if at < 0:
        return flat[:width]
    start = max(0, at - width // 3)
    piece = flat[start:start + width]
    return ("…" if start else "") + piece + ("…" if start + width < len(flat) else "")


class ChatStore:
    def __init__(self, path: Path):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as db:
            db.executescript('''
                CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
                    role TEXT NOT NULL, content TEXT NOT NULL, language TEXT NOT NULL, created_at TEXT NOT NULL);
                CREATE INDEX IF NOT EXISTS messages_by_chat ON messages(chat_id, id);
            ''')
            # Upgrade databases created by older Riley versions.
            columns = {row[1] for row in db.execute("PRAGMA table_info(chats)")}
            if "pinned" not in columns:
                db.execute("ALTER TABLE chats ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0")
            if "updated_at" not in columns:
                db.execute("ALTER TABLE chats ADD COLUMN updated_at TEXT")
        # WAL lets the app read chats while a reply is being saved.
        db = sqlite3.connect(self.path, timeout=10)
        try:
            db.execute("PRAGMA journal_mode=WAL")
        finally:
            db.close()
        try:
            path.chmod(0o600)
        except OSError:
            pass

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA busy_timeout = 5000")
        db.execute("PRAGMA foreign_keys = ON")
        try:
            with db:
                yield db
        finally:
            db.close()

    @staticmethod
    def _require(db, chat_id: str) -> None:
        if not db.execute("SELECT 1 FROM chats WHERE id=?", (chat_id,)).fetchone():
            raise KeyError("Conversation not found")

    def list(self):
        with self.connect() as db:
            return [_chat(row) for row in db.execute(f"SELECT {CHAT_COLUMNS} FROM chats {ORDER}")]

    def create(self):
        now = _now()
        chat = {"id": uuid4().hex, "title": "New conversation", "created_at": now, "pinned": False, "updated_at": now}
        with self.connect() as db:
            db.execute("INSERT INTO chats(id, title, created_at, pinned, updated_at) VALUES (?, ?, ?, 0, ?)",
                       (chat["id"], chat["title"], now, now))
        return chat

    def messages(self, chat_id: str):
        with self.connect() as db:
            self._require(db, chat_id)
            rows = db.execute("SELECT role,content,language,created_at FROM messages WHERE chat_id=? ORDER BY id", (chat_id,)).fetchall()
            return [Message.from_dict(dict(row)) for row in rows]

    def append_turn(self, chat_id: str, prompt: Message, reply: Message, replace_last: bool = False):
        """Save a question and its reply. With replace_last, the previous turn is replaced (regenerate/edit)."""
        with self.connect() as db:
            self._require(db, chat_id)
            if replace_last:
                last = db.execute("SELECT id, role FROM messages WHERE chat_id=? ORDER BY id DESC LIMIT 2", (chat_id,)).fetchall()
                doomed = []
                if last and last[0]["role"] == "assistant":
                    doomed.append(last[0]["id"])
                    if len(last) > 1 and last[1]["role"] == "user":
                        doomed.append(last[1]["id"])
                elif last and last[0]["role"] == "user":
                    doomed.append(last[0]["id"])
                db.executemany("DELETE FROM messages WHERE id=?", [(i,) for i in doomed])
            first = not db.execute("SELECT 1 FROM messages WHERE chat_id=?", (chat_id,)).fetchone()
            for m in (prompt, reply):
                db.execute("INSERT INTO messages(chat_id,role,content,language,created_at) VALUES (?,?,?,?,?)",
                           (chat_id, m.role, m.content, m.language, m.created_at))
            if first:
                title = " ".join(prompt.content.split())[:55] or "New conversation"
                db.execute("UPDATE chats SET title=? WHERE id=?", (title, chat_id))
            db.execute("UPDATE chats SET updated_at=? WHERE id=?", (_now(), chat_id))

    def rename(self, chat_id: str, title: str):
        clean = " ".join(str(title).split())[:80]
        if not clean:
            raise ValueError("Enter a name for this conversation.")
        with self.connect() as db:
            self._require(db, chat_id)
            db.execute("UPDATE chats SET title=? WHERE id=?", (clean, chat_id))

    def set_pinned(self, chat_id: str, pinned: bool):
        with self.connect() as db:
            self._require(db, chat_id)
            db.execute("UPDATE chats SET pinned=? WHERE id=?", (1 if pinned else 0, chat_id))

    def search(self, query: str, limit: int = 30):
        query = " ".join(query.split())[:200]
        if not query:
            return []
        pattern = _like(query)
        with self.connect() as db:
            rows = db.execute(f'''
                SELECT {CHAT_COLUMNS},
                  (SELECT content FROM messages m WHERE m.chat_id = chats.id AND m.content LIKE :q ESCAPE '\\' ORDER BY m.id LIMIT 1) AS hit
                FROM chats
                WHERE title LIKE :q ESCAPE '\\'
                   OR EXISTS (SELECT 1 FROM messages m WHERE m.chat_id = chats.id AND m.content LIKE :q ESCAPE '\\')
                {ORDER} LIMIT :limit''', {"q": pattern, "limit": max(1, min(int(limit), 100))}).fetchall()
        results = []
        for row in rows:
            chat = _chat(row)
            chat["snippet"] = _snippet(chat.pop("hit", None), query)
            results.append(chat)
        return results

    def delete(self, chat_id: str):
        with self.connect() as db:
            if not db.execute("DELETE FROM chats WHERE id=?", (chat_id,)).rowcount:
                raise KeyError("Conversation not found")
