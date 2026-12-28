"""
challenge_store.py — saved challenges ("Challenge a friend") and every
player's run on them. The endpoints are in challenge_api.py.

Three tables:

  challenges       one row per challenge: its 8-character code, who made it,
                   the board size and the board's rule ids. Saving the rule
                   ids (not just the seed) keeps a link working after a
                   restart or a data update.

  challenge_runs   one row per player per challenge: when they pressed Start,
                   wrong picks, hints used, when they filled their last
                   square and when the run ended. All times are the server's
                   clock (seconds since 1970), so the page can't fake them.

  challenge_picks  one row per filled square: the Pokémon (or the hint).
                   A square is filled once and a Pokémon is used once per
                   run (the table's keys enforce both).

Every pick and hint is one transaction (BEGIN IMMEDIATE), so two taps or
two tabs at the same moment can't fill a square twice or take two lives
for one wrong pick.

Same conventions as daily_store: stdlib sqlite3, one lock, an opaque
client_id (see merge_client), and the same database file.
"""

import math
import os
import secrets
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Callable, Dict, List, Optional

DB_PATH = Path(os.environ.get("PDD_DB_PATH") or (Path(__file__).resolve().parent / "data" / "pokedex.db"))

LIVES = 3
HINTS = 3
CODE_LEN = 8
CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"   # no 0, O, 1, I, L
MAX_NEW_PER_HOUR = 20
MAX_PLAYERS = 50
MIN_SIZE = 3
MAX_SIZE = 9
IDLE_DAYS = 60

_lock = threading.Lock()

# The server clock. Tests swap this out to check times.
_clock = time.time


class ChallengeError(Exception):
    """A request the rules refuse. reason is a short code for the API."""

    def __init__(self, reason: str, message: str):
        super().__init__(message)
        self.reason = reason
        self.message = message


def _connect() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    # isolation_level=None: we write BEGIN IMMEDIATE / COMMIT ourselves.
    conn = sqlite3.connect(DB_PATH, check_same_thread=False, isolation_level=None, timeout=10)
    conn.execute("PRAGMA journal_mode=WAL;")
    return conn


@contextmanager
def _tx():
    """One locked write transaction; rolled back if anything goes wrong."""
    with _lock:
        conn = _connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            yield conn
            conn.execute("COMMIT")
        except BaseException:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise
        finally:
            conn.close()


@contextmanager
def _read():
    with _lock:
        conn = _connect()
        try:
            yield conn
        finally:
            conn.close()


def init_db() -> None:
    with _lock:
        conn = _connect()
        try:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS challenges (
                    code          TEXT PRIMARY KEY,
                    creator       TEXT NOT NULL,
                    source_seed   TEXT NOT NULL,
                    n_rows        INTEGER NOT NULL,
                    n_cols        INTEGER NOT NULL,
                    row_rule_ids  TEXT NOT NULL,
                    col_rule_ids  TEXT NOT NULL,
                    created_at    REAL NOT NULL,
                    last_active   REAL NOT NULL
                );
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS challenge_runs (
                    code            TEXT NOT NULL,
                    client_id       TEXT NOT NULL,
                    started_at      REAL NOT NULL,
                    misses          INTEGER NOT NULL DEFAULT 0,
                    hints_used      INTEGER NOT NULL DEFAULT 0,
                    last_square_at  REAL,
                    finished_at     REAL,
                    PRIMARY KEY (code, client_id)
                );
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS challenge_picks (
                    code         TEXT NOT NULL,
                    client_id    TEXT NOT NULL,
                    row_i        INTEGER NOT NULL,
                    col_j        INTEGER NOT NULL,
                    pokemon_key  TEXT NOT NULL,
                    hinted       INTEGER NOT NULL DEFAULT 0,
                    picked_at    REAL NOT NULL,
                    PRIMARY KEY (code, client_id, row_i, col_j),
                    UNIQUE (code, client_id, pokemon_key)
                );
                """
            )
            # Wrong picks already charged, so the same wrong Pokémon sent again
            # for the same square (a retry after a lost reply) costs nothing.
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS challenge_misses (
                    code         TEXT NOT NULL,
                    client_id    TEXT NOT NULL,
                    row_i        INTEGER NOT NULL,
                    col_j        INTEGER NOT NULL,
                    pokemon_key  TEXT NOT NULL,
                    reason       TEXT NOT NULL,
                    PRIMARY KEY (code, client_id, row_i, col_j, pokemon_key)
                );
                """
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_challenges_creator ON challenges (creator, created_at);")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_challenges_active ON challenges (last_active);")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_challenge_runs_client ON challenge_runs (client_id);")
        finally:
            conn.close()


# ── Challenges ────────────────────────────────────────────────────────────────

def new_code() -> str:
    return "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_LEN))


def normalize_code(code: str) -> Optional[str]:
    """The code in capitals, or None if it can't be one of ours."""
    c = (code or "").strip().upper()
    if len(c) != CODE_LEN or any(ch not in CODE_ALPHABET for ch in c):
        return None
    return c


def created_recently(creator: str) -> int:
    """Challenges this player made in the last hour."""
    with _read() as conn:
        return conn.execute(
            "SELECT COUNT(*) FROM challenges WHERE creator = ? AND created_at > ?",
            (creator, _clock() - 3600),
        ).fetchone()[0]


def _remove_idle(conn: sqlite3.Connection, now: float) -> None:
    old = [(r[0],) for r in conn.execute(
        "SELECT code FROM challenges WHERE last_active < ?", (now - IDLE_DAYS * 86400,))]
    if old:
        for table in ("challenge_picks", "challenge_misses", "challenge_runs", "challenges"):
            conn.executemany(f"DELETE FROM {table} WHERE code = ?", old)


def create(creator: str, source_seed: str, n_rows: int, n_cols: int,
           row_rule_ids: List[str], col_rule_ids: List[str]) -> str:
    """Save a new challenge and return its code. Also clears out challenges
    nobody has touched for IDLE_DAYS."""
    now = _clock()
    with _tx() as conn:
        made = conn.execute(
            "SELECT COUNT(*) FROM challenges WHERE creator = ? AND created_at > ?",
            (creator, now - 3600),
        ).fetchone()[0]
        if made >= MAX_NEW_PER_HOUR:
            raise ChallengeError("rate_limited", "That's a lot of challenges. Try again in a little while.")
        _remove_idle(conn, now)
        for _ in range(10):
            code = new_code()
            try:
                conn.execute(
                    """
                    INSERT INTO challenges (code, creator, source_seed, n_rows, n_cols,
                                            row_rule_ids, col_rule_ids, created_at, last_active)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (code, creator, source_seed, n_rows, n_cols,
                     ",".join(row_rule_ids), ",".join(col_rule_ids), now, now),
                )
                return code
            except sqlite3.IntegrityError:
                continue
    raise ChallengeError("busy", "Couldn't make a challenge code. Try again.")


def get(code: str) -> Optional[dict]:
    with _read() as conn:
        row = conn.execute(
            "SELECT code, source_seed, n_rows, n_cols, row_rule_ids, col_rule_ids, created_at "
            "FROM challenges WHERE code = ?", (code,),
        ).fetchone()
    if not row:
        return None
    return {"code": row[0], "source_seed": row[1], "n_rows": row[2], "n_cols": row[3],
            "row_rule_ids": row[4].split(","), "col_rule_ids": row[5].split(","), "created_at": row[6]}


# ── Runs ──────────────────────────────────────────────────────────────────────

def _load_run(conn: sqlite3.Connection, code: str, client_id: str) -> Optional[dict]:
    row = conn.execute(
        "SELECT started_at, misses, hints_used, last_square_at, finished_at "
        "FROM challenge_runs WHERE code = ? AND client_id = ?", (code, client_id),
    ).fetchone()
    if not row:
        return None
    picks = conn.execute(
        "SELECT row_i, col_j, pokemon_key, hinted FROM challenge_picks "
        "WHERE code = ? AND client_id = ? ORDER BY picked_at ASC, rowid ASC", (code, client_id),
    ).fetchall()
    return {
        "started_at": row[0], "misses": row[1], "hints_used": row[2],
        "last_square_at": row[3], "finished_at": row[4],
        "picks": [{"row_i": r, "col_j": c, "pokemon_key": k, "hinted": bool(h)} for r, c, k, h in picks],
    }


def status(run: dict) -> dict:
    """lives_left, hints_left, finished for a run."""
    return {
        "lives_left": max(0, LIVES - run["misses"]),
        "hints_left": max(0, HINTS - run["hints_used"]),
        "finished": run["finished_at"] is not None,
    }


def get_run(code: str, client_id: str) -> Optional[dict]:
    """This player's run, or None if they haven't pressed Start."""
    if not client_id:
        return None
    with _read() as conn:
        return _load_run(conn, code, client_id)


def start(code: str, client_id: str) -> dict:
    """Start this player's run, once. Starting again returns the same run
    (same clock, same picks)."""
    now = _clock()
    with _tx() as conn:
        if not conn.execute("SELECT 1 FROM challenges WHERE code = ?", (code,)).fetchone():
            raise ChallengeError("not_found", "That challenge doesn't exist or has expired.")
        run = _load_run(conn, code, client_id)
        if run:
            return run
        players = conn.execute("SELECT COUNT(*) FROM challenge_runs WHERE code = ?", (code,)).fetchone()[0]
        if players >= MAX_PLAYERS:
            raise ChallengeError("full", "This challenge is full.")
        conn.execute("INSERT INTO challenge_runs (code, client_id, started_at) VALUES (?, ?, ?)",
                     (code, client_id, now))
        conn.execute("UPDATE challenges SET last_active = ? WHERE code = ?", (now, code))
        return _load_run(conn, code, client_id)


def _need_run(conn, code: str, client_id: str) -> dict:
    run = _load_run(conn, code, client_id) if client_id else None
    if run is None:
        if not conn.execute("SELECT 1 FROM challenges WHERE code = ?", (code,)).fetchone():
            raise ChallengeError("not_found", "That challenge doesn't exist or has expired.")
        raise ChallengeError("not_started", "Press Start to play this challenge.")
    return run


def _filled(conn, code: str, client_id: str, now: float, total: int) -> None:
    """After a square is filled: stamp the time, and end the run if full."""
    n = conn.execute("SELECT COUNT(*) FROM challenge_picks WHERE code = ? AND client_id = ?",
                     (code, client_id)).fetchone()[0]
    conn.execute(
        "UPDATE challenge_runs SET last_square_at = ?, "
        "finished_at = CASE WHEN ? >= ? THEN COALESCE(finished_at, ?) ELSE finished_at END "
        "WHERE code = ? AND client_id = ?",
        (now, n, total, now, code, client_id),
    )
    conn.execute("UPDATE challenges SET last_active = ? WHERE code = ?", (now, code))


def pick(code: str, client_id: str, row_i: int, col_j: int, pokemon_key: str,
         check: Callable[[str], str], total: int) -> dict:
    """One answer. check(key) says whether the key fits this square
    ("ok", "does_not_match" or "unknown_pokemon"); total is the number of
    squares. Returns {ok, reason, lives_left, hints_left, finished}.

    The same correct pick for the same square again returns ok and changes
    nothing, so a retry after a lost reply is safe. A wrong pick (or a
    Pokémon already used) costs exactly one life."""
    now = _clock()
    with _tx() as conn:
        run = _need_run(conn, code, client_id)
        have = next((p for p in run["picks"] if (p["row_i"], p["col_j"]) == (row_i, col_j)), None)
        if have is not None:
            same = have["pokemon_key"] == pokemon_key and not have["hinted"]
            return {"ok": same, "reason": "ok" if same else "already_filled", **status(run)}
        # The same wrong Pokémon for the same square again: same reply, no second life.
        missed = conn.execute(
            "SELECT reason FROM challenge_misses WHERE code = ? AND client_id = ? AND row_i = ? "
            "AND col_j = ? AND pokemon_key = ?", (code, client_id, row_i, col_j, pokemon_key),
        ).fetchone()
        if missed:
            return {"ok": False, "reason": missed[0], **status(run)}
        if run["finished_at"] is not None:
            return {"ok": False, "reason": "board_locked", **status(run)}
        used = {p["pokemon_key"] for p in run["picks"]}
        reason = "duplicate" if pokemon_key in used else check(pokemon_key)
        if reason == "ok":
            conn.execute(
                "INSERT INTO challenge_picks (code, client_id, row_i, col_j, pokemon_key, hinted, picked_at) "
                "VALUES (?, ?, ?, ?, ?, 0, ?)", (code, client_id, row_i, col_j, pokemon_key, now))
            _filled(conn, code, client_id, now, total)
        elif reason in ("does_not_match", "duplicate"):
            conn.execute(
                "UPDATE challenge_runs SET misses = misses + 1, "
                "finished_at = CASE WHEN misses + 1 >= ? THEN COALESCE(finished_at, ?) ELSE finished_at END "
                "WHERE code = ? AND client_id = ?", (LIVES, now, code, client_id))
            conn.execute(
                "INSERT OR IGNORE INTO challenge_misses (code, client_id, row_i, col_j, pokemon_key, reason) "
                "VALUES (?, ?, ?, ?, ?, ?)", (code, client_id, row_i, col_j, pokemon_key, reason))
            conn.execute("UPDATE challenges SET last_active = ? WHERE code = ?", (now, code))
        run = _load_run(conn, code, client_id)
        return {"ok": reason == "ok", "reason": reason, **status(run)}


def finish(code: str, client_id: str) -> dict:
    """End this player's run early ("End my turn"), keeping what they filled.
    Ending an already ended run changes nothing. Returns the run."""
    now = _clock()
    with _tx() as conn:
        run = _need_run(conn, code, client_id)
        if run["finished_at"] is None:
            conn.execute("UPDATE challenge_runs SET finished_at = ? WHERE code = ? AND client_id = ?",
                         (now, code, client_id))
            conn.execute("UPDATE challenges SET last_active = ? WHERE code = ?", (now, code))
            run = _load_run(conn, code, client_id)
        return run


def hint(code: str, client_id: str, row_i: int, col_j: int,
         choose: Callable[[set], Optional[str]], total: int) -> dict:
    """Spend a hint on one square. choose(used_keys) picks a Pokémon for it
    (None if none is left). Returns {pokemon_key, lives_left, hints_left,
    finished}. Asking again for a square this hint already filled returns
    the same Pokémon without spending another hint."""
    now = _clock()
    with _tx() as conn:
        run = _need_run(conn, code, client_id)
        have = next((p for p in run["picks"] if (p["row_i"], p["col_j"]) == (row_i, col_j)), None)
        if have is not None and have["hinted"]:
            return {"pokemon_key": have["pokemon_key"], **status(run)}
        if run["finished_at"] is not None:
            raise ChallengeError("finished", "This challenge is finished.")
        if have is not None:
            raise ChallengeError("already_filled", "That square is already filled.")
        if run["hints_used"] >= HINTS:
            raise ChallengeError("no_hints", "No hints left.")
        key = choose({p["pokemon_key"] for p in run["picks"]})
        if not key:
            raise ChallengeError("no_answer", "No valid answer available for this cell")
        conn.execute(
            "INSERT INTO challenge_picks (code, client_id, row_i, col_j, pokemon_key, hinted, picked_at) "
            "VALUES (?, ?, ?, ?, ?, 1, ?)", (code, client_id, row_i, col_j, key, now))
        conn.execute("UPDATE challenge_runs SET hints_used = hints_used + 1 WHERE code = ? AND client_id = ?",
                     (code, client_id))
        _filled(conn, code, client_id, now, total)
        run = _load_run(conn, code, client_id)
        return {"pokemon_key": key, **status(run)}


def seconds(run: dict) -> Optional[float]:
    """Seconds from Start to the last filled square (None if none filled)."""
    if run["last_square_at"] is None:
        return None
    return round(max(0.0, run["last_square_at"] - run["started_at"]), 1)


def results(code: str) -> List[dict]:
    """Every started run on this challenge, best first:
    most squares, then fewest hints, then most lives, then fastest.
    Each: {client_id, squares, lives_left, hints_used, seconds, finished}."""
    with _read() as conn:
        ids = [r[0] for r in conn.execute("SELECT client_id FROM challenge_runs WHERE code = ?", (code,))]
        runs = [(cid, _load_run(conn, code, cid)) for cid in ids]
    out = []
    for cid, run in runs:
        st = status(run)
        out.append({
            "client_id": cid,
            "squares": len(run["picks"]),
            "lives_left": st["lives_left"],
            "hints_used": run["hints_used"],
            "seconds": seconds(run),
            "finished": st["finished"],
            "_order": (-len(run["picks"]), run["hints_used"], -st["lives_left"],
                       seconds(run) if seconds(run) is not None else math.inf, run["started_at"]),
        })
    out.sort(key=lambda r: r["_order"])
    for r in out:
        del r["_order"]
    return out


# ── Accounts ──────────────────────────────────────────────────────────────────

def merge_client(from_client_id: str, to_client_id: str) -> int:
    """Move a guest's challenge runs onto an account. If both played the
    same challenge, the run that was started first is kept. Returns the
    number of runs moved."""
    if not from_client_id or not to_client_id or from_client_id == to_client_id:
        return 0
    moved = 0
    with _tx() as conn:
        guest = conn.execute("SELECT code, started_at FROM challenge_runs WHERE client_id = ?",
                             (from_client_id,)).fetchall()
        for code, started in guest:
            mine = conn.execute("SELECT started_at FROM challenge_runs WHERE code = ? AND client_id = ?",
                                (code, to_client_id)).fetchone()
            if mine is not None and mine[0] <= started:
                continue                      # the account's run came first: keep it
            for table in ("challenge_picks", "challenge_misses", "challenge_runs"):
                conn.execute(f"DELETE FROM {table} WHERE code = ? AND client_id = ?", (code, to_client_id))
                conn.execute(f"UPDATE {table} SET client_id = ? WHERE code = ? AND client_id = ?",
                             (to_client_id, code, from_client_id))
            moved += 1
        conn.execute("DELETE FROM challenge_picks WHERE client_id = ?", (from_client_id,))
        conn.execute("DELETE FROM challenge_misses WHERE client_id = ?", (from_client_id,))
        conn.execute("DELETE FROM challenge_runs WHERE client_id = ?", (from_client_id,))
        conn.execute("UPDATE challenges SET creator = ? WHERE creator = ?", (to_client_id, from_client_id))
    return moved
