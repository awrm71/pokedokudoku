"""
Guess the Pokémon, once a day (FEATURES.md step 6). Run from the repo root:

    python -m pytest tests/test_guess.py -q

Uses a throwaway database (PDD_DB_PATH), so it never touches real progress.
"""

import os
import sys
import tempfile
import threading
from datetime import date, timedelta
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ.setdefault("PDD_DB_PATH", str(Path(tempfile.mkdtemp()) / "test.db"))

import api_main  # noqa: E402
import guess_api  # noqa: E402
import guess_sizes  # noqa: E402
import guess_store  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

DF = api_main.df_play
DATA = guess_api._Data(DF, lambda name: None)
POOL = DATA.answer_keys                # the Pokémon that can be the day's answer
TODAY = date.today()


@pytest.fixture(scope="module")
def client():
    return TestClient(api_main.app)


def H(cid):
    return {"X-Client-Id": cid}


def answer_key():
    return guess_store.answer_for(guess_api._today(), POOL)


def wrong_keys(n):
    a = answer_key()
    return [k for k in POOL if k != a][:n]


def guess(client, cid, key):
    return client.post("/guess", json={"pokemon_key": key}, headers=H(cid))


# ── The day's Pokémon ────────────────────────────────────────────────────────

def test_same_date_same_pokemon_and_different_date_different():
    d1, d2 = date(2027, 3, 1), date(2027, 3, 2)
    a1 = guess_store.answer_for(d1, POOL)
    assert a1 in POOL
    assert guess_store.answer_for(d1, POOL) == a1          # asked again: same
    assert guess_store.answer_for(d2, POOL) != a1          # another day: different

    # No randomness: forget the saved day and it's worked out the same again.
    conn = guess_store._connect()
    try:
        conn.execute("DELETE FROM guess_days WHERE day = ?", (d1.isoformat(),))
    finally:
        conn.close()
    assert guess_store.answer_for(d1, POOL) == a1


def test_no_repeat_within_365_days():
    start = date(2028, 1, 1)
    keys = [guess_store.answer_for(start + timedelta(days=i), POOL) for i in range(365)]
    assert len(set(keys)) == 365


def test_order_is_saved_and_survives_a_data_update():
    d = date(2029, 6, 1)
    first = guess_store.answer_for(d, POOL)
    # A data update adds a Pokémon: days already made keep theirs.
    assert guess_store.answer_for(d, POOL + ["zz-new-form"]) == first


def test_everyone_gets_the_same_pokemon(client):
    a = client.get("/guess/today", headers=H("g-same-a")).json()
    b = client.get("/guess/today", headers=H("g-same-b")).json()
    assert a["day"] == b["day"] == TODAY.isoformat()
    for cid in ("g-same-a", "g-same-b"):
        for k in wrong_keys(8):
            guess(client, cid, k)
    ra = client.get("/guess/today", headers=H("g-same-a")).json()["answer"]
    rb = client.get("/guess/today", headers=H("g-same-b")).json()["answer"]
    assert ra["key"] == rb["key"] == answer_key()


# ── Playing ──────────────────────────────────────────────────────────────────

def test_answer_hidden_until_the_end(client):
    cid = "g-hidden"
    s = client.get("/guess/today", headers=H(cid)).json()
    assert s["answer"] is None and s["guesses_left"] == 8 and not s["finished"]
    r = guess(client, cid, wrong_keys(1)[0]).json()
    assert r["answer"] is None and r["guesses_left"] == 7
    assert answer_key() not in str(r)
    assert len(r["guesses"][0]["clues"]) == 5


def test_right_guess_wins(client):
    cid = "g-win"
    guess(client, cid, wrong_keys(1)[0])
    r = guess(client, cid, answer_key()).json()
    assert r["won"] and r["finished"] and r["answer"]["key"] == answer_key()
    assert all(c["result"] == "match" for c in r["guesses"][-1]["clues"])
    assert r["answer"]["height"] is not None and r["answer"]["weight"] is not None
    # Over: no more guesses count.
    r2 = guess(client, cid, wrong_keys(2)[1]).json()
    assert r2["status"] == "finished" and len(r2["guesses"]) == 2


def test_eight_guesses_then_it_ends(client):
    cid = "g-lose"
    for i, k in enumerate(wrong_keys(9)):
        r = guess(client, cid, k).json()
        if i < 7:
            assert not r["finished"]
    assert r["finished"] and not r["won"] and len(r["guesses"]) == 8
    assert r["answer"]["key"] == answer_key()


def test_repeat_guess_costs_nothing(client):
    cid = "g-repeat"
    k = wrong_keys(1)[0]
    guess(client, cid, k)
    r = guess(client, cid, k).json()
    assert r["status"] == "repeat" and r["guesses_left"] == 7


def test_reload_keeps_progress(client):
    cid = "g-reload"
    for k in wrong_keys(3):
        guess(client, cid, k)
    s = client.get("/guess/today", headers=H(cid)).json()
    assert [g["key"] for g in s["guesses"]] == wrong_keys(3) and s["guesses_left"] == 5


def test_two_tabs_at_once_never_pass_eight(client):
    cid = "g-race"
    keys = wrong_keys(16)
    threads = [threading.Thread(target=guess, args=(client, cid, k)) for k in keys]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    s = client.get("/guess/today", headers=H(cid)).json()
    assert len(s["guesses"]) == 8 and s["finished"]


def test_bad_input(client):
    assert guess(client, "g-bad", "not-a-pokemon").status_code == 404
    assert client.post("/guess", json={"pokemon_key": POOL[0]}).status_code == 400
    by_name = client.post("/guess", json={"name": "Pikachu"}, headers=H("g-name"))
    assert by_name.status_code == 200 and by_name.json()["guesses"][0]["display_name"] == "Pikachu"


def test_clues():
    a = {"type1": "fire", "type2": "flying", "gen": 1, "height": 1.7, "weight": 90.5}
    g = {"type1": "flying", "type2": None, "gen": 3, "height": 1.7, "weight": None}
    res = [c["result"] for c in guess_api.clues(g, a)]
    assert res == ["elsewhere", "miss", "lower", "match", "unknown"]
    g2 = {"type1": "fire", "type2": "flying", "gen": 1, "height": 0.5, "weight": 100.0}
    assert [c["result"] for c in guess_api.clues(g2, a)] == ["match", "match", "match", "higher", "lower"]
    # Both single-type: type 2 matches.
    assert guess_api.clues({**g2, "type2": None}, {**a, "type2": None})[1]["result"] == "match"


# ── Height and weight ────────────────────────────────────────────────────────

def test_size_table_covers_every_dex_number():
    assert sorted(guess_sizes.BY_DEX) == list(range(1, 1026))
    unknown = set(guess_sizes.FORMS) - set(str(k) for k in api_main.df["key"])
    assert not unknown, f"forms in guess_sizes that aren't in the dataset: {sorted(unknown)}"


def test_every_pokemon_has_height_and_weight():
    no_h = [k for k, m in DATA.mons.items() if m["height"] is None]
    no_w = [k for k, m in DATA.mons.items() if m["weight"] is None and not k.endswith("-gmax")]
    assert not no_h and not no_w, (no_h[:10], no_w[:10])
    assert len(POOL) > 1200 and not any(k.endswith("-gmax") for k in POOL)


def test_known_sizes():
    want = {"pikachu": (0.4, 6.0), "snorlax": (2.1, 460.0), "wailord": (14.5, 398.0),
            "bulbasaur": (0.7, 6.9), "pecharunt": (0.3, 0.3),
            "charizard-mega-x": (1.7, 110.5), "exeggutor-alola": (10.9, 415.6),
            "rotom-wash": (0.3, 0.3)}                       # a form with its species' size
    for k, (h, w) in want.items():
        assert (DATA.mons[k]["height"], DATA.mons[k]["weight"]) == (h, w), k
    assert DATA.mons["snorlax-gmax"]["height"] == 35.0 and DATA.mons["snorlax-gmax"]["weight"] is None


def test_height_and_weight_arrows_on_real_pokemon():
    res = {c["field"]: c["result"] for c in guess_api.clues(DATA.mons["pikachu"], DATA.mons["snorlax"])}
    assert res["height"] == "higher" and res["weight"] == "higher"
    res = {c["field"]: c["result"] for c in guess_api.clues(DATA.mons["wailord"], DATA.mons["pikachu"])}
    assert res["height"] == "lower" and res["weight"] == "lower"


def test_api_guess_shows_height_and_weight(client):
    r = guess(client, "g-size", wrong_keys(1)[0]).json()
    by = {c["field"]: c for c in r["guesses"][0]["clues"]}
    for f in ("height", "weight"):
        assert by[f]["value"] is not None and by[f]["result"] in ("match", "higher", "lower")


def test_day_changes_at_midnight(client, monkeypatch):
    today = client.get("/guess/today", headers=H("g-mid")).json()
    monkeypatch.setattr(guess_api, "_today", lambda: TODAY + timedelta(days=1))
    tomorrow = client.get("/guess/today", headers=H("g-mid")).json()
    assert tomorrow["day"] != today["day"] and tomorrow["guesses_left"] == 8


# ── Never touches the Pokédex, streak or Daily ───────────────────────────────

def test_never_touches_pokedex_or_daily(client):
    cid = "g-dex"
    before = (client.get("/pokedex", headers=H(cid)).json(), client.get("/daily/state", headers=H(cid)).json())
    guess(client, cid, wrong_keys(1)[0])
    guess(client, cid, answer_key())
    after = (client.get("/pokedex", headers=H(cid)).json(), client.get("/daily/state", headers=H(cid)).json())
    assert after == before
