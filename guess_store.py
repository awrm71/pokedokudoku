"""
guess_store.py — Guess the Pokémon, once a day (FEATURES.md step 6).

Three tables, in the same database file as daily_store:

  guess_order  the order the day's Pokémon are drawn in. Made once, the first
               time it's needed, from a hash of each key (no secret and no
               randomness, but not published), then saved so a data update
               never reshuffles it. New Pokémon are added at the end.
  guess_days   which Pokémon each day got, saved the first time that day is
               asked for. A day never gets a Pokémon used within 365 days.
  guess_runs   one row per player per day: their guesses (a JSON list of
               keys, in order), whether they won, and when it ended.

Same conventions as daily_store: stdlib sqlite3, one lock, an opaque
client_id. Every guess is one BEGIN IMMEDIATE transaction, so a double tap or
a second tab can't get more than 8 guesses.
"""

import hashlib
import json
import sqlite3
import threading
from datetime import date, datetime, timedelta, timezone
from typing import Iterable, List, Optional

from daily_store import DB_PATH

_lock = threading.Lock()

# Day 0 of the order. Any fixed date works; it only sets where the cycle starts.
EPOCH = date(2026, 12, 28)
NO_REPEAT_DAYS = 365
_SALT = "route81-guess-v1:"


def _connect() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, check_same_thread=False, isolation_level=None, timeout=10)
    conn.execute("PRAGMA journal_mode=WAL;")
    return conn


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def init_db() -> None:
    with _lock:
        conn = _connect()
        try:
            conn.execute(
                "CREATE TABLE IF NOT EXISTS guess_order ("
                " pos INTEGER PRIMARY KEY, pokemon_key TEXT NOT NULL UNIQUE)"
            )
            conn.execute(
                "CREATE TABLE IF NOT EXISTS guess_days ("
                " day TEXT PRIMARY KEY, pokemon_key TEXT NOT NULL, created_at TEXT NOT NULL)"
            )
            conn.execute(
                "CREATE TABLE IF NOT EXISTS guess_runs ("
                " day TEXT NOT NULL, client_id TEXT NOT NULL,"
                " guesses TEXT NOT NULL DEFAULT '[]', won INTEGER NOT NULL DEFAULT 0,"
                " finished_at TEXT, started_at TEXT NOT NULL,"
                " PRIMARY KEY (day, client_id))"
            )
        finally:
            conn.close()


def _rank(key: str) -> str:
    return hashlib.sha256((_SALT + key).encode("utf-8")).hexdigest()


def _order(conn: sqlite3.Connection, keys: List[str]) -> List[str]:
    """The saved order, made (or extended with new keys) inside the caller's transaction."""
    saved = [k for (k,) in conn.execute("SELECT pokemon_key FROM guess_order ORDER BY pos")]
    have = set(saved)
    new = sorted((k for k in set(keys) if k not in have), key=_rank)
    if new:
        start = len(saved)
        conn.executemany("INSERT INTO guess_order (pos, pokemon_key) VALUES (?, ?)",
                         [(start + i, k) for i, k in enumerate(new)])
        saved += new
    return saved


def answer_for(day: date, keys: Iterable[str]) -> Optional[str]:
    """The day's Pokémon key. Same day, same Pokémon, for everyone; keys is
    the current pool (Pokémon that can be guessed)."""
    pool = set(str(k) for k in keys)
    if not pool:
        return None
    d = day.isoformat()
    with _lock:
        conn = _connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            try:
                row = conn.execute("SELECT pokemon_key FROM guess_days WHERE day = ?", (d,)).fetchone()
                if row and row[0] in pool:
                    conn.execute("COMMIT")
                    return row[0]
                order = [k for k in _order(conn, sorted(pool)) if k in pool]
                lo = (day - timedelta(days=NO_REPEAT_DAYS - 1)).isoformat()
                hi = (day + timedelta(days=NO_REPEAT_DAYS - 1)).isoformat()
                recent = {k for (k,) in conn.execute(
                    "SELECT pokemon_key FROM guess_days WHERE day BETWEEN ? AND ? AND day != ?", (lo, hi, d))}
                start = (day - EPOCH).days % len(order)
                pick = None
                for step in range(len(order)):
                    k = order[(start + step) % len(order)]
                    if k not in recent:
                        pick = k
                        break
                if pick is None:                       # pool smaller than a year: just take the cycle
                    pick = order[start]
                conn.execute("INSERT OR REPLACE INTO guess_days (day, pokemon_key, created_at) VALUES (?, ?, ?)",
                             (d, pick, _now()))
                conn.execute("COMMIT")
                return pick
            except Exception:
                conn.execute("ROLLBACK")
                raise
        finally:
            conn.close()


def get_run(client_id: Optional[str], day: str) -> dict:
    """{guesses: [keys], won, finished}. Nothing is written for a new player."""
    out = {"guesses": [], "won": False, "finished": False}
    if not client_id:
        return out
    with _lock:
        conn = _connect()
        try:
            row = conn.execute("SELECT guesses, won, finished_at FROM guess_runs WHERE day = ? AND client_id = ?",
                               (day, client_id)).fetchone()
        finally:
            conn.close()
    if row:
        out = {"guesses": _load(row[0]), "won": bool(row[1]), "finished": row[2] is not None}
    return out


def _load(raw) -> List[str]:
    try:
        v = json.loads(raw or "[]")
        return [str(k) for k in v] if isinstance(v, list) else []
    except ValueError:
        return []


def add_guess(client_id: str, day: str, key: str, answer: str, max_guesses: int) -> dict:
    """Add one guess in one transaction. Returns the run plus "status":
    "added", "repeat" (already guessed: costs nothing) or "finished"."""
    with _lock:
        conn = _connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            try:
                conn.execute("INSERT OR IGNORE INTO guess_runs (day, client_id, started_at) VALUES (?, ?, ?)",
                             (day, client_id, _now()))
                raw, won, fin = conn.execute(
                    "SELECT guesses, won, finished_at FROM guess_runs WHERE day = ? AND client_id = ?",
                    (day, client_id)).fetchone()
                guesses = _load(raw)
                if fin is not None or len(guesses) >= max_guesses:
                    status = "finished"
                elif key in guesses:
                    status = "repeat"
                else:
                    status = "added"
                    guesses.append(key)
                    won = 1 if key == answer else 0
                    done = won or len(guesses) >= max_guesses
                    conn.execute(
                        "UPDATE guess_runs SET guesses = ?, won = ?, finished_at = ? WHERE day = ? AND client_id = ?",
                        (json.dumps(guesses), won, _now() if done else None, day, client_id))
                    fin = _now() if done else None
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
        finally:
            conn.close()
    return {"guesses": guesses, "won": bool(won), "finished": fin is not None, "status": status}
