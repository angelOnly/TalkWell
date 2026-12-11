"""The shared household workspace, stored in a single SQLite file."""

import json
import re
import sqlite3
from contextlib import closing
from uuid import uuid4


KEY = re.compile(r"(chat|record|scene|example)/[a-zA-Z0-9_-]{1,96}|order|score/(?:[0-9]|1[0-4])-[01]")


class WorkspaceConflict(Exception):
    def __init__(self, keys):
        self.keys = keys


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def valid_value(key, value):
    if value is None:
        return True
    if key == "order":
        return value in ([0, 1], [1, 0])
    if key.startswith("score/"):
        return isinstance(value, list) and len(value) == 2 and all(type(n) is int and 1 <= n <= 5 for n in value)
    kind, _, item_id = key.partition("/")
    if not isinstance(value, dict) or value.get("id") != item_id:
        return False
    if kind == "chat":
        return (isinstance(value.get("messages"), list) and isinstance(value.get("key"), str)
                and isinstance(value.get("prefixTurns"), int) and isinstance(value.get("at"), (int, float)))
    if kind == "record":
        return (isinstance(value.get("title"), str) and isinstance(value.get("chats"), list)
                and isinstance(value.get("at"), (int, float)))
    required = ("title", "relationship", "facts", "cue", "method") if kind == "scene" else ("methodId", "relationship", "fact", "spoken")
    return all(isinstance(value.get(field), str) for field in required) and isinstance(value.get("version"), str)


class Workspace:
    def __init__(self, path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        with closing(self.connect()) as db, db:
            db.execute("PRAGMA journal_mode = WAL")
            db.execute("""CREATE TABLE IF NOT EXISTS workspace (
                key TEXT PRIMARY KEY,
                revision TEXT NOT NULL,
                value TEXT NOT NULL
            )""")

    def connect(self):
        return sqlite3.connect(self.path, timeout=8)

    def read(self):
        with closing(self.connect()) as db:
            return {key: {"revision": revision, "value": json.loads(value)}
                    for key, revision, value in db.execute("SELECT key, revision, value FROM workspace")}

    def write(self, changes):
        if not isinstance(changes, dict) or not changes:
            raise ValueError("需要提交修改内容。")
        items = {}
        for key, edit in changes.items():
            if not KEY.fullmatch(key) or not isinstance(edit, dict) or "value" not in edit or "revision" not in edit:
                raise ValueError("保存的数据格式有误。")
            revision, value = edit["revision"], edit["value"]
            if (revision is not None and not isinstance(revision, str)) or not valid_value(key, value):
                raise ValueError("保存的数据格式有误。")
            items[key] = (revision, encode(value))
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            result, conflicts = {}, []
            for key, (expected, value) in items.items():
                row = db.execute("SELECT revision, value FROM workspace WHERE key = ?", (key,)).fetchone()
                revision, previous = row or (None, "null")
                if value != previous:
                    if expected != revision:
                        conflicts.append(key)
                        continue
                    revision = uuid4().hex
                    db.execute("""INSERT INTO workspace VALUES (?, ?, ?)
                        ON CONFLICT(key) DO UPDATE SET revision=excluded.revision, value=excluded.value""",
                               (key, revision, value))
                result[key] = {"revision": revision, "value": changes[key]["value"]}
            if conflicts:
                raise WorkspaceConflict(conflicts)
        return result
