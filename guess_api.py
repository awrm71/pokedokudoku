"""
guess_api.py — Guess the Pokémon, once a day (FEATURES.md step 6). The page is
frontend/guess.html; the data lives in guess_store.py.

  GET  /guess/today   this player's game: guesses so far with their clues,
                      guesses left, finished/won. The answer is only included
                      once the game has ended.
  POST /guess         {"pokemon_key": "..."} (or {"name": "..."}): one guess.
                      Kept on the server, so a reload can't hand out more.

Each guess shows five clues against the day's Pokémon:
  type 1, type 2   "match", "elsewhere" (the answer has it in the other slot) or "miss"
  generation, height, weight
                   "match", "higher" (the answer is higher) or "lower";
                   "unknown" only when a number isn't listed (a Gmax form's
                   weight). Heights and weights come from guess_sizes.py.

Never touches the Pokédex, Shiny Dex, streak or the Daily: it only reads the
dataset and writes guess_store's own tables.
"""

from datetime import date, datetime, timedelta
from typing import Callable, Optional

import pandas as pd
from fastapi import Header, HTTPException
from pydantic import BaseModel

import guess_sizes
import guess_store

MAX_GUESSES = 8

# data/pokedex.csv has no height or weight, so they come from guess_sizes.py.


def _today() -> date:
    """The server's day, the same clock as the Daily (tests replace it)."""
    return date.today()


def _next_in() -> int:
    now = datetime.now()
    nxt = datetime.combine(now.date() + timedelta(days=1), datetime.min.time())
    return max(1, int((nxt - now).total_seconds()) + 1)


class GuessRequest(BaseModel):
    pokemon_key: Optional[str] = None
    name: Optional[str] = None


class _Data:
    def __init__(self, df_play: pd.DataFrame, resolve: Callable[[str], Optional[str]]):
        self.resolve = resolve
        self.mons = {}
        # A form's species National Dex number (forms have ids from 10001 up).
        dex_of = {}
        for _, r in df_play.iterrows():
            if pd.notna(r.get("pokemon_id")) and int(r["pokemon_id"]) < 10000:
                dex_of[str(r.get("species_key") or r["key"])] = int(r["pokemon_id"])
        for _, r in df_play.iterrows():
            if "pokemon_id" not in r or pd.isna(r["pokemon_id"]):
                continue                               # no sprite: can't be shown
            t2 = str(r.get("type2") or "").strip()
            pid = int(r["pokemon_id"])
            height, weight = guess_sizes.size(str(r["key"]),
                                              pid if pid < 10000 else dex_of.get(str(r.get("species_key") or "")))
            self.mons[str(r["key"])] = {
                "key": str(r["key"]),
                "display_name": str(r["display_name"]),
                "pokemon_id": int(r["pokemon_id"]),
                "type1": str(r.get("type1") or "").strip().lower() or None,
                "type2": t2.lower() or None,
                "gen": int(r["gen"]) if "gen" in r and pd.notna(r["gen"]) else None,
                "height": height,
                "weight": weight,
            }
        self.keys = sorted(self.mons)
        # The day's Pokémon always has all five clues (so never a Gmax form,
        # whose weight the games don't list). Any Pokémon can still be guessed.
        self.answer_keys = [k for k in self.keys if all(
            self.mons[k][f] is not None for f in ("type1", "gen", "height", "weight"))]


def _type_clue(mine, other_slot, theirs) -> str:
    if mine == theirs:
        return "match"
    if mine and mine == other_slot:
        return "elsewhere"
    return "miss"


def _arrow(mine, theirs) -> str:
    if mine is None or theirs is None:
        return "unknown"
    if mine == theirs:
        return "match"
    return "higher" if theirs > mine else "lower"


def clues(g: dict, a: dict) -> list:
    """The five clues for guess g against answer a."""
    return [
        {"field": "type1", "value": g["type1"], "result": _type_clue(g["type1"], a["type2"], a["type1"])},
        {"field": "type2", "value": g["type2"], "result": _type_clue(g["type2"], a["type1"], a["type2"])},
        {"field": "gen", "value": g["gen"], "result": _arrow(g["gen"], a["gen"])},
        {"field": "height", "value": g["height"], "result": _arrow(g["height"], a["height"])},
        {"field": "weight", "value": g["weight"], "result": _arrow(g["weight"], a["weight"])},
    ]


def attach(app, df_play: pd.DataFrame, resolve: Callable[[str], Optional[str]]) -> None:
    data = _Data(df_play, resolve)

    def today_answer():
        day = _today()
        key = guess_store.answer_for(day, data.answer_keys)
        if key is None:
            raise HTTPException(status_code=503, detail="No Pokémon to guess today.")
        return day.isoformat(), data.mons[key]

    def state(client_id, day, answer, run, status=None):
        rows = []
        for k in run["guesses"]:
            g = data.mons.get(k)
            if g is None:                              # left the dataset since: still counts
                continue
            rows.append({"key": k, "display_name": g["display_name"], "pokemon_id": g["pokemon_id"],
                         "correct": k == answer["key"], "clues": clues(g, answer)})
        out = {
            "day": day,
            "max_guesses": MAX_GUESSES,
            "guesses_left": max(0, MAX_GUESSES - len(run["guesses"])),
            "finished": run["finished"],
            "won": run["won"],
            "guesses": rows,
            "answer": None,
            "next_in": _next_in(),
        }
        if status:
            out["status"] = status
        if run["finished"]:
            out["answer"] = {k: answer[k] for k in ("key", "display_name", "pokemon_id", "type1", "type2",
                                                    "gen", "height", "weight")}
        return out

    @app.get("/guess/today")
    def guess_today(x_client_id: str | None = Header(default=None, alias="X-Client-Id")):
        day, answer = today_answer()
        return state(x_client_id, day, answer, guess_store.get_run(x_client_id, day))

    @app.post("/guess")
    def guess_post(payload: GuessRequest, x_client_id: str | None = Header(default=None, alias="X-Client-Id")):
        if not x_client_id:
            raise HTTPException(status_code=400, detail="Missing client id.")
        key = (payload.pokemon_key or "").strip()
        if key not in data.mons and payload.name:
            key = data.resolve(payload.name) or ""
        if key not in data.mons:
            raise HTTPException(status_code=404, detail="That isn't a Pokémon we know. Pick one from the list.")
        day, answer = today_answer()
        run = guess_store.add_guess(x_client_id, day, key, answer["key"], MAX_GUESSES)
        return state(x_client_id, day, answer, run, run["status"])
