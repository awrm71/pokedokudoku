"""
Calendar of past boards, the server (FEATURES.md step 3). Run from the repo root:

    python -m pytest tests/test_calendar.py -q

Uses a throwaway database (PDD_DB_PATH), so it never touches real progress.
"""

import os
import sys
import tempfile
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ.setdefault("PDD_DB_PATH", str(Path(tempfile.mkdtemp()) / "test.db"))

import api_main  # noqa: E402
import calendar_api  # noqa: E402
import daily_store  # noqa: E402
import engine  # noqa: E402
import pokedex_store  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

DF = api_main.df_play
RM = api_main.rule_masks
KEYS = DF["key"].astype(str).to_numpy()
TODAY = date.today()
YESTERDAY = TODAY - timedelta(days=1)


@pytest.fixture(scope="module")
def client():
    return TestClient(api_main.app)


def H(cid):
    return {"X-Client-Id": cid}


def solve(b):
    """A full answer with every Pokémon used once (a bipartite matching)."""
    cells = [(i, j) for i in range(b["n_rows"]) for j in range(b["n_cols"])]
    cands = {c: engine.candidates_for_cell(DF, RM, b["row_rule_ids"][c[0]], b["col_rule_ids"][c[1]])["key"]
             .astype(str).tolist() for c in cells}
    owner = {}

    def aug(c, seen):
        for k in cands[c]:
            if k in seen:
                continue
            seen.add(k)
            if k not in owner or aug(owner[k], seen):
                owner[k] = c
                return True
        return False

    for c in cells:
        assert aug(c, set()), "board has no distinct solution"
    return {c: k for k, c in owner.items()}


def wrong_for(b, i, j):
    m = (RM[b["row_rule_ids"][i]] & RM[b["col_rule_ids"][j]]).fillna(False).to_numpy(dtype=bool)
    return str(KEYS[np.flatnonzero(~m)[0]])


def validate(client, cid, seed, i, j, key, n=3, used=()):
    return client.post("/validate", json={"seed": seed, "n_rows": n, "n_cols": n, "row_i": i, "col_j": j,
                                          "pokemon_key": key, "used_keys": list(used)}, headers=H(cid))


# ── GET /boards/past ─────────────────────────────────────────────────────────

def test_range(client):
    r = client.get("/boards/past")
    assert r.status_code == 200
    out = r.json()
    assert out["first"] == calendar_api.FIRST_BOARD.isoformat()
    assert out["today"] == TODAY.isoformat()
    assert out["last"] == YESTERDAY.isoformat()


def test_past_board_plays(client):
    for d in (calendar_api.FIRST_BOARD, YESTERDAY):
        r = client.get(f"/board?seed={d.isoformat()}&n=3")
        assert r.status_code == 200, r.text
        b = r.json()
        assert b["seed"] == d.isoformat() and b["is_daily"] is False
    # Today is still the Daily.
    assert client.get(f"/board?seed={TODAY.isoformat()}&n=3").json()["is_daily"] is True


# ── Refused dates ────────────────────────────────────────────────────────────

def _all_refused(client, seed):
    assert client.get(f"/board?seed={seed}&n=3").status_code == 404, seed
    assert validate(client, "cal-refuse", seed, 0, 0, str(KEYS[0])).status_code == 404, seed
    assert client.get(f"/hint?seed={seed}&n=3&row_i=0&col_j=0", headers=H("cal-refuse")).status_code == 404, seed


def test_future_dates_refused(client):
    for d in (TODAY + timedelta(days=1), TODAY + timedelta(days=40), date(2099, 1, 1)):
        _all_refused(client, d.isoformat())


def test_dates_before_first_board_refused(client):
    for d in (calendar_api.FIRST_BOARD - timedelta(days=1), date(2020, 1, 1)):
        _all_refused(client, d.isoformat())


def test_bad_dates_refused(client):
    for seed in ("2026-13-40", "2026-02-30", "2026-11-03x"):
        assert client.get(f"/board?seed={seed}&n=3").status_code == 404, seed


def test_other_seeds_unaffected(client):
    assert client.get("/board?seed=12345&n=3").status_code == 200
    assert client.get("/board?n=3").status_code == 200          # no seed = today's Daily


def test_day_changes_at_midnight(client, monkeypatch):
    tomorrow = TODAY + timedelta(days=1)
    assert client.get(f"/board?seed={tomorrow.isoformat()}&n=3").status_code == 404
    # The server clock passes midnight: tomorrow becomes today, today becomes the newest past board.
    monkeypatch.setattr(calendar_api, "_today", lambda: tomorrow)
    out = client.get("/boards/past").json()
    assert out["today"] == tomorrow.isoformat() and out["last"] == TODAY.isoformat()
    assert client.get(f"/board?seed={tomorrow.isoformat()}&n=3").status_code == 200
    assert calendar_api.is_past_day(TODAY.isoformat())
    assert client.get(f"/board?seed={(tomorrow + timedelta(days=1)).isoformat()}&n=3").status_code == 404


# ── Past boards never count ──────────────────────────────────────────────────

def test_past_board_never_touches_pokedex_streak_or_daily(client, monkeypatch):
    cid = "cal-player"
    # Some real Daily progress first, so "unchanged" means something.
    today_b = client.get("/board?n=3").json()
    today_ans = solve(today_b)
    (i0, j0), k0 = next(iter(today_ans.items()))
    assert validate(client, cid, today_b["seed"], i0, j0, k0).json()["ok"]

    # Every shiny roll would succeed. Set before the snapshot, because the
    # Pokédex reply shows the odds and they must match in both snapshots.
    monkeypatch.setattr(api_main, "SHINY_BASE", 1)

    before_dex = client.get("/pokedex", headers=H(cid)).json()
    before_daily = client.get("/daily/state", headers=H(cid)).json()

    # Any Pokédex / streak / Daily write fails the test.

    def boom(*a, **k):
        raise AssertionError("a past board reached the Pokédex, streak or Daily stats")

    for name in ("record_catch", "record_shiny", "record_daily_activity", "roll_once", "record_rule_use"):
        monkeypatch.setattr(pokedex_store, name, boom)
    for name in ("record_pick", "add_miss", "finish", "add_revive"):
        monkeypatch.setattr(daily_store, name, boom)

    seed = YESTERDAY.isoformat()
    b = client.get(f"/board?seed={seed}&n=3").json()
    ans = solve(b)
    cells = sorted(ans)
    # A wrong pick and a hint, then every other square.
    r = validate(client, cid, seed, *cells[0], wrong_for(b, *cells[0]))
    assert r.status_code == 200 and r.json()["ok"] is False
    h = client.get(f"/hint?seed={seed}&n=3&row_i={cells[0][0]}&col_j={cells[0][1]}", headers=H(cid))
    assert h.status_code == 200, h.text
    used = [h.json()["key"]]
    for c in cells[1:]:
        key = ans[c]
        if key in used:           # the hint took this one; any other fitting Pokémon will do
            continue
        r = validate(client, cid, seed, *c, key, used=used)
        assert r.status_code == 200, r.text
        out = r.json()
        assert out["ok"] is True, (c, out)
        assert out["shiny"] is False and out["shiny_registered"] is False
        used.append(key)

    assert client.get("/pokedex", headers=H(cid)).json() == before_dex
    assert client.get("/daily/state", headers=H(cid)).json() == before_daily
