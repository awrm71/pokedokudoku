"""
Challenge a friend, the two server gaps closed for the page (FEATURES.md step 2):
"End my turn" (POST /challenge/{code}/finish) and a repeated wrong pick that
costs no second life. Run from the repo root:

    python -m pytest tests/test_challenge_page.py -q
"""

import os
import sys
import tempfile
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests"))
os.environ.setdefault("PDD_DB_PATH", str(Path(tempfile.mkdtemp()) / "test.db"))

import challenge_store as cs  # noqa: E402
from test_challenge import H, client, clock, make, pick, solve, start, wrong_for  # noqa: E402,F401


def test_end_my_turn(client, clock):
    code = make(client, "end-maker", "70707")["code"]
    t0 = clock[0]
    b = start(client, "end-a", code)
    sol = solve(b)
    clock[0] = t0 + 12
    assert pick(client, "end-a", code, 0, 0, sol[(0, 0)])["ok"]
    clock[0] = t0 + 40
    r = client.post(f"/challenge/{code}/finish", headers=H("end-a"))
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["finished"] is True and out["squares"] == 1 and out["lives_left"] == 3
    assert out["elapsed"] == 12.0                       # time to the last square, not to the button
    # Ending again changes nothing; picks after the end are refused.
    clock[0] = t0 + 90
    again = client.post(f"/challenge/{code}/finish", headers=H("end-a")).json()
    assert again["elapsed"] == 12.0 and again["squares"] == 1
    assert pick(client, "end-a", code, 1, 1, sol[(1, 1)])["reason"] == "board_locked"
    info = client.get(f"/challenge/{code}", headers=H("end-a")).json()
    assert info["finished"] is True
    assert [(x["squares"], x["seconds"], x["you"]) for x in info["results"]] == [(1, 12.0, True)]
    s = start(client, "end-a", code)
    assert s["finished"] is True and len(s["picks"]) == 1


def test_end_my_turn_refused_without_a_run(client):
    code = make(client, "end2-maker", "80808")["code"]
    assert client.post(f"/challenge/{code}/finish", headers=H("end2-never")).status_code == 409
    assert client.post("/challenge/ZZZZZZZZ/finish", headers=H("end2-never")).status_code == 404
    assert client.post(f"/challenge/{code}/finish").status_code == 400


def test_same_wrong_pick_costs_one_life(client):
    code = make(client, "miss-maker", "90909")["code"]
    b = start(client, "miss-a", code)
    bad = wrong_for(b, 0, 0)
    first = pick(client, "miss-a", code, 0, 0, bad)
    again = pick(client, "miss-a", code, 0, 0, bad)            # a retry after a lost reply
    assert first == again
    assert not first["ok"] and first["reason"] == "does_not_match" and first["lives_left"] == 2
    # A different wrong Pokémon, or the same one in another square, still costs a life.
    assert pick(client, "miss-a", code, 0, 0, wrong_for(b, 0, 0, 1))["lives_left"] == 1
    assert pick(client, "miss-a", code, 0, 1, wrong_for(b, 0, 1))["lives_left"] == 0
    s = start(client, "miss-a", code)
    assert s["lives_left"] == 0 and s["finished"] is True
    # Retrying the final wrong pick gives the same answer, not a new one.
    assert pick(client, "miss-a", code, 0, 1, wrong_for(b, 0, 1))["reason"] == "does_not_match"


def test_same_wrong_pick_at_the_same_moment(client):
    code = make(client, "miss-race-maker", "50505")["code"]
    cs.start(code, "miss-race")
    check = lambda key: "ok" if key.startswith("ok") else "does_not_match"   # noqa: E731
    gate = threading.Barrier(6)
    out = [None] * 6

    def run(i):
        gate.wait()
        out[i] = cs.pick(code, "miss-race", 0, 0, "bad-same", check, 9)
    threads = [threading.Thread(target=run, args=(i,)) for i in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert all(r["lives_left"] == 2 and r["reason"] == "does_not_match" for r in out)
    assert cs.get_run(code, "miss-race")["misses"] == 1


def test_merge_carries_misses(client):
    code = make(client, "miss-merge-maker", "40404")["code"]
    check = lambda key: "does_not_match"   # noqa: E731
    cs.start(code, "mm-guest")
    cs.pick(code, "mm-guest", 0, 0, "bad-x", check, 9)
    assert cs.merge_client("mm-guest", "acct_mm") == 1
    again = cs.pick(code, "acct_mm", 0, 0, "bad-x", check, 9)
    assert again["lives_left"] == 2                            # already charged before the merge


def test_pokedex_and_daily_untouched_by_finish(client):
    cid = "pdx-finish"
    before = (client.get("/pokedex", headers=H(cid)).json(), client.get("/daily/state", headers=H(cid)).json())
    code = make(client, cid, "30303")["code"]
    b = start(client, cid, code)
    assert pick(client, cid, code, 0, 0, solve(b)[(0, 0)])["ok"]
    pick(client, cid, code, 1, 1, wrong_for(b, 1, 1))
    pick(client, cid, code, 1, 1, wrong_for(b, 1, 1))
    assert client.post(f"/challenge/{code}/finish", headers=H(cid)).status_code == 200
    after = (client.get("/pokedex", headers=H(cid)).json(), client.get("/daily/state", headers=H(cid)).json())
    assert after == before


def test_page_files_are_served(client):
    page = client.get("/")
    assert page.status_code == 200
    assert "challenge.js" in page.text and "challenge.css" in page.text
    assert client.get("/challenge.js").status_code == 200
    assert client.get("/challenge.css").status_code == 200
