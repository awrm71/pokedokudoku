"""
challenge_api.py — "Challenge a friend", the server (FEATURES.md step 1).
Saved in challenge_store.py; attached in api_main.py like cube_api.

What step 2 (frontend/challenge.js) should call. Every call sends the usual
X-Client-Id header; the link to share is https://route81.app/?c=CODE.

  POST /challenge                  {seed, n_rows, n_cols} (or {seed, n}) from a
                                   shuffled board (number seed) or a Draft board
                                   ("draft-..." seed, while the server still has
                                   it). Today's Daily and dated seeds are refused.
                                   -> {code, seed: "vs-CODE", n_rows, n_cols, path: "/?c=CODE"}
  GET  /challenge/{code}           size, lives, hints, whether you've started or
                                   finished, and finished players' results, best
                                   first. No rules until you press Start.
  POST /challenge/{code}/start     start your run (once) -> the board in /board's
                                   shape with seed "vs-CODE", plus your saved
                                   picks, lives_left, hints_left, finished and
                                   the clock (started_at, server_now, elapsed).
                                   Calling it again returns the same run.
  POST /challenge/{code}/finish    "End my turn": ends your run early, keeping
                                   what you filled -> {squares, lives_left,
                                   hints_left, finished, elapsed, ...}
  POST /validate                   the page's usual pick call, with seed "vs-CODE"
                                   -> {ok, reason, lives_left, finished}
  GET  /hint?seed=vs-CODE&...      the page's usual hint call
                                   -> {key, display_name, pokemon_id, hints_left, finished}

The server keeps the score (3 lives, 3 hints, picks, times), so editing the
page or closing it can't change a result. Nothing here touches the Pokédex,
Shiny Dex, streaks or the Daily.
"""

from __future__ import annotations

import asyncio
import hashlib
import re
from datetime import date
from typing import Callable, Dict, List, Optional

import pandas as pd
from fastapi import Header, HTTPException
from pydantic import BaseModel

import challenge_store as cs
import engine

SEED_PREFIX = "vs-"
_TIMEOUT = 25.0
_SHUFFLE_SEED = re.compile(r"^\d{1,18}$")
_DRAFT_SEED = re.compile(r"^draft-[0-9a-f]{8,64}$")

_STATUS = {"not_found": 404, "not_started": 409, "full": 409, "finished": 409, "no_hints": 409,
           "already_filled": 409, "no_answer": 404, "rate_limited": 429, "busy": 503}

# Players show as "<adjective> <noun>" made from their id, never the id itself.
_ADJECTIVES = [
    "Swift", "Brave", "Calm", "Bold", "Quiet", "Lucky", "Sunny", "Misty", "Rapid", "Gentle",
    "Clever", "Fierce", "Mellow", "Nimble", "Jolly", "Hasty", "Sly", "Steady", "Wild", "Bright",
    "Frosty", "Dusty", "Stormy", "Mossy", "Rocky", "Sandy", "Velvet", "Silver", "Golden", "Crimson",
    "Amber", "Azure", "Humble", "Plucky", "Breezy", "Cosmic", "Daring", "Eager", "Fuzzy", "Hardy",
]
_NOUNS = [
    "Ember", "Pebble", "Breeze", "Thorn", "Ripple", "Spark", "Cinder", "Fern", "Comet", "Drift",
    "Moss", "Petal", "Flint", "Gust", "Tide", "Echo", "Frost", "Blaze", "Dune", "Grove",
    "Meadow", "Willow", "Boulder", "Lantern", "Feather", "Acorn", "Bramble", "Canyon", "Harbor", "Summit",
    "Thistle", "Marsh", "Cobble", "Glacier", "Hollow", "Orchard", "Quartz", "Reef", "Sprout", "Valley",
]


def player_name(client_id: str) -> str:
    h = hashlib.sha256(("route81-challenge:" + str(client_id)).encode("utf-8")).digest()
    return f"{_ADJECTIVES[h[0] % len(_ADJECTIVES)]} {_NOUNS[h[1] % len(_NOUNS)]}"


class Ctx:
    def __init__(self, df_play, rules, rule_masks, executor, compact_rule_label,
                 get_board: Callable, draft_known: Callable[[str], bool]):
        self.df_play = df_play
        self.rules = rules
        self.rule_masks = rule_masks
        self.executor = executor
        self.label = lambda rid: compact_rule_label(rules[rid].label)
        self.get_board = get_board            # api_main._get_or_generate_board (the existing generator)
        self.draft_known = draft_known        # is this Draft seed still on the server?
        self.mons: Dict[str, dict] = {}
        for k, n, pid in zip(df_play["key"].astype(str), df_play["display_name"].astype(str), df_play["pokemon_id"]):
            self.mons[k] = {"key": k, "display_name": n, "pokemon_id": int(pid) if pd.notna(pid) else None}


_ctx: Optional[Ctx] = None


class CreateIn(BaseModel):
    seed: str
    n: Optional[int] = None
    n_rows: Optional[int] = None
    n_cols: Optional[int] = None


# ── Helpers ───────────────────────────────────────────────────────────────────

def _fail(err: cs.ChallengeError):
    raise HTTPException(status_code=_STATUS.get(err.reason, 400), detail=err.message)


def _not_found():
    raise HTTPException(status_code=404, detail="That challenge doesn't exist or has expired.")


def _is_dated(seed: str) -> bool:
    try:
        date.fromisoformat(seed)
        return True
    except ValueError:
        return False


def _challenge(code: str) -> dict:
    c = cs.normalize_code(code)
    ch = cs.get(c) if c else None
    if not ch:
        _not_found()
    return ch


def _board(ch: dict) -> engine.Board:
    """The saved board, rebuilt from its rule ids (no generator needed)."""
    if not all(r in _ctx.rules for r in ch["row_rule_ids"] + ch["col_rule_ids"]):
        raise HTTPException(status_code=410, detail="This challenge's board can't be played any more.")
    return engine.Board(n_rows=ch["n_rows"], n_cols=ch["n_cols"], seed=SEED_PREFIX + ch["code"],
                        row_rule_ids=list(ch["row_rule_ids"]), col_rule_ids=list(ch["col_rule_ids"]))


def _code_from_seed(seed: str) -> dict:
    return _challenge(seed[len(SEED_PREFIX):])


def _cell_ok(board: engine.Board, row_i: int, col_j: int) -> None:
    if not (0 <= row_i < board.n_rows and 0 <= col_j < board.n_cols):
        raise HTTPException(status_code=400, detail="That square isn't on the board.")


def _need_player(client_id: Optional[str]) -> str:
    if not client_id:
        raise HTTPException(status_code=400, detail="Missing X-Client-Id header")
    return client_id


def _clock_out(run: dict) -> dict:
    now = cs._clock()
    sec = cs.seconds(run)
    elapsed = sec if run["finished_at"] is not None and sec is not None else (
        (run["finished_at"] or now) - run["started_at"])
    return {"started_at": run["started_at"], "server_now": now, "elapsed": round(max(0.0, elapsed), 1)}


# ── /validate and /hint for "vs-" seeds (called from api_main) ───────────────

def validate(payload, client_id: Optional[str]) -> dict:
    ch = _code_from_seed(payload.seed)
    cid = _need_player(client_id)
    board = _board(ch)
    _cell_ok(board, payload.row_i, payload.col_j)

    def check(key: str) -> str:
        return engine.validate_pick(df=_ctx.df_play, rule_masks=_ctx.rule_masks, board=board,
                                    row_i=payload.row_i, col_j=payload.col_j,
                                    pokemon_key=key, used_keys=set()).reason
    try:
        out = cs.pick(ch["code"], cid, payload.row_i, payload.col_j, payload.pokemon_key,
                      check, board.n_rows * board.n_cols)
    except cs.ChallengeError as e:
        _fail(e)
    return {"ok": out["ok"], "reason": out["reason"], "lives_left": out["lives_left"],
            "finished": out["finished"], "shiny": False, "shiny_registered": False}


def hint(seed: str, row_i: int, col_j: int, client_id: Optional[str]) -> dict:
    ch = _code_from_seed(seed)
    cid = _need_player(client_id)
    board = _board(ch)
    _cell_ok(board, row_i, col_j)

    def choose(used: set) -> Optional[str]:
        cands = engine.candidates_for_cell(_ctx.df_play, _ctx.rule_masks,
                                           board.row_rule_ids[row_i], board.col_rule_ids[col_j])
        cands = cands[~cands["key"].astype(str).isin(used)]
        return None if cands.empty else str(cands.sample(1).iloc[0]["key"])
    try:
        out = cs.hint(ch["code"], cid, row_i, col_j, choose, board.n_rows * board.n_cols)
    except cs.ChallengeError as e:
        _fail(e)
    mon = _ctx.mons.get(out["pokemon_key"], {"key": out["pokemon_key"], "display_name": out["pokemon_key"],
                                             "pokemon_id": None})
    return {**mon, "hints_left": out["hints_left"], "lives_left": out["lives_left"], "finished": out["finished"]}


# ── Attach ────────────────────────────────────────────────────────────────────

def attach(app, ctx: Ctx) -> None:
    global _ctx
    _ctx = ctx
    cs.init_db()

    @app.post("/challenge")
    async def create_challenge(body: CreateIn,
                               x_client_id: Optional[str] = Header(default=None, alias="X-Client-Id")):
        cid = _need_player(x_client_id)
        seed = (body.seed or "").strip()
        n_rows = body.n_rows if body.n_rows is not None else body.n
        n_cols = body.n_cols if body.n_cols is not None else (body.n if body.n is not None else n_rows)
        if n_rows is None or n_cols is None or not (cs.MIN_SIZE <= n_rows <= cs.MAX_SIZE
                                                    and cs.MIN_SIZE <= n_cols <= cs.MAX_SIZE):
            raise HTTPException(status_code=422, detail=f"Challenge boards are {cs.MIN_SIZE} to {cs.MAX_SIZE} squares a side.")
        # A dated board (today's Daily or any other day) would be a practice run for the Daily.
        if seed == str(date.today()) or _is_dated(seed):
            raise HTTPException(status_code=422, detail="The Daily can't be a challenge. Try a shuffled or Draft board.")
        if _DRAFT_SEED.match(seed):
            if not ctx.draft_known(seed):
                raise HTTPException(status_code=410, detail="That Draft board has expired. Make a new one.")
        elif not _SHUFFLE_SEED.match(seed):
            raise HTTPException(status_code=422, detail="That board can't be used for a challenge.")
        if cs.created_recently(cid) >= cs.MAX_NEW_PER_HOUR:
            _fail(cs.ChallengeError("rate_limited", "That's a lot of challenges. Try again in a little while."))

        loop = asyncio.get_event_loop()
        try:
            board = await asyncio.wait_for(
                loop.run_in_executor(ctx.executor, lambda: ctx.get_board(seed, n_rows, n_cols)), timeout=_TIMEOUT)
        except asyncio.TimeoutError:
            raise HTTPException(status_code=503, detail="Board generation timed out. Try again.")
        if board is None or not engine.has_distinct_solution(ctx.df_play, ctx.rule_masks,
                                                             board.row_rule_ids, board.col_rule_ids):
            raise HTTPException(status_code=422, detail="That board can't be used for a challenge. Try another.")
        try:
            code = cs.create(cid, seed, board.n_rows, board.n_cols, board.row_rule_ids, board.col_rule_ids)
        except cs.ChallengeError as e:
            _fail(e)
        return {"code": code, "seed": SEED_PREFIX + code, "n_rows": board.n_rows, "n_cols": board.n_cols,
                "path": f"/?c={code}"}

    @app.get("/challenge/{code}")
    def challenge_info(code: str, x_client_id: Optional[str] = Header(default=None, alias="X-Client-Id")):
        ch = _challenge(code)
        rows = cs.results(ch["code"])
        mine = next((r for r in rows if x_client_id and r["client_id"] == x_client_id), None)
        seen: Dict[str, int] = {}
        results: List[dict] = []
        for r in rows:
            if not r["finished"]:
                continue
            name = player_name(r["client_id"])
            seen[name] = seen.get(name, 0) + 1
            results.append({
                "name": name if seen[name] == 1 else f"{name} {seen[name]}",
                "squares": r["squares"], "lives_left": r["lives_left"], "hints_used": r["hints_used"],
                "seconds": r["seconds"], "you": r is mine,
            })
        return {
            "code": ch["code"], "seed": SEED_PREFIX + ch["code"],
            "n_rows": ch["n_rows"], "n_cols": ch["n_cols"],
            "lives": cs.LIVES, "hints": cs.HINTS,
            "started": mine is not None, "finished": bool(mine and mine["finished"]),
            "you": player_name(x_client_id) if x_client_id else None,
            "players": len(rows), "max_players": cs.MAX_PLAYERS,
            "results": results,
        }

    @app.post("/challenge/{code}/start")
    def challenge_start(code: str, x_client_id: Optional[str] = Header(default=None, alias="X-Client-Id")):
        cid = _need_player(x_client_id)
        ch = _challenge(code)
        board = _board(ch)
        try:
            run = cs.start(ch["code"], cid)
        except cs.ChallengeError as e:
            _fail(e)
        picks = []
        for p in run["picks"]:
            mon = ctx.mons.get(p["pokemon_key"], {"display_name": p["pokemon_key"], "pokemon_id": None})
            picks.append({"row_i": p["row_i"], "col_j": p["col_j"], "key": p["pokemon_key"],
                          "display_name": mon["display_name"], "pokemon_id": mon["pokemon_id"],
                          "hinted": p["hinted"]})
        return {
            "code": ch["code"], "seed": board.seed, "n_rows": board.n_rows, "n_cols": board.n_cols,
            "row_rule_ids": board.row_rule_ids, "col_rule_ids": board.col_rule_ids,
            "row_rule_labels": [ctx.label(r) for r in board.row_rule_ids],
            "col_rule_labels": [ctx.label(c) for c in board.col_rule_ids],
            "is_daily": False, "is_challenge": True,
            **cs.status(run), **_clock_out(run),
            "picks": picks,
        }

    @app.post("/challenge/{code}/finish")
    def challenge_finish(code: str, x_client_id: Optional[str] = Header(default=None, alias="X-Client-Id")):
        """"End my turn": a stuck player with lives left still gets a result."""
        cid = _need_player(x_client_id)
        ch = _challenge(code)
        try:
            run = cs.finish(ch["code"], cid)
        except cs.ChallengeError as e:
            _fail(e)
        return {"code": ch["code"], "squares": len(run["picks"]), **cs.status(run), **_clock_out(run)}
