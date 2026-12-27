"""
Challenge a friend, the server (FEATURES.md step 1). Run from the repo root:

    python -m pytest tests/test_challenge.py -q

Uses a throwaway database (PDD_DB_PATH), so it never touches real progress.
"""

import os
import sys
import tempfile
import threading
import time
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ.setdefault("PDD_DB_PATH", str(Path(tempfile.mkdtemp()) / "test.db"))

import api_main  # noqa: E402
import challenge_api  # noqa: E402
import challenge_store as cs  # noqa: E402
import engine  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

DF = api_main.df_play
RM = api_main.rule_masks
KEYS = DF["key"].astype(str).to_numpy()


@pytest.fixture(scope="module")
def client():
    return TestClient(api_main.app)


@pytest.fixture
def clock(monkeypatch):
    """The server clock, under the test's control."""
    t = [time.time()]
    monkeypatch.setattr(cs, "_clock", lambda: t[0])
    return t


def H(cid):
    return {"X-Client-Id": cid}


def make(client, cid, seed, n=3):
    r = client.post("/challenge", json={"seed": seed, "n_rows": n, "n_cols": n}, headers=H(cid))
    assert r.status_code == 200, r.text
    return r.json()


def start(client, cid, code):
    r = client.post(f"/challenge/{code}/start", headers=H(cid))
    assert r.status_code == 200, r.text
    return r.json()


def pick(client, cid, code, i, j, key, n=3):
    r = client.post("/validate", json={"seed": f"vs-{code}", "n_rows": n, "n_cols": n,
                                       "row_i": i, "col_j": j, "pokemon_key": key}, headers=H(cid))
    assert r.status_code == 200, r.text
    return r.json()


def get_hint(client, cid, code, i, j, n=3):
    return client.get(f"/hint?seed=vs-{code}&n_rows={n}&n_cols={n}&row_i={i}&col_j={j}", headers=H(cid))


def candidates(b, i, j):
    return engine.candidates_for_cell(DF, RM, b["row_rule_ids"][i], b["col_rule_ids"][j])["key"].astype(str).tolist()


def solve(b):
    """A full answer with every Pokémon used once (a bipartite matching)."""
    cells = [(i, j) for i in range(b["n_rows"]) for j in range(b["n_cols"])]
    cands = {c: candidates(b, *c) for c in cells}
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


def wrong_for(b, i, j, nth=0):
    m = (RM[b["row_rule_ids"][i]] & RM[b["col_rule_ids"][j]]).fillna(False).to_numpy(dtype=bool)
    return str(KEYS[np.flatnonzero(~m)[nth]])


# ── POST /challenge ──────────────────────────────────────────────────────────

def test_code_and_same_board_every_time(client):
    made = make(client, "same-maker", "31337")
    code = made["code"]
    assert len(code) == 8 and all(ch in cs.CODE_ALPHABET for ch in code)
    assert not set(code) & set("0O1IL")
    assert made["seed"] == f"vs-{code}" and made["path"] == f"/?c={code}"

    first = start(client, "same-a", code)
    again = start(client, "same-a", code)
    other = start(client, "same-b", code)
    for b in (again, other):
        assert (b["row_rule_ids"], b["col_rule_ids"]) == (first["row_rule_ids"], first["col_rule_ids"])
        assert b["row_rule_labels"] == first["row_rule_labels"]
    # The board is the existing generator's board for that seed.
    gen = api_main._get_or_generate_board("31337", 3, 3)
    assert (first["row_rule_ids"], first["col_rule_ids"]) == (gen.row_rule_ids, gen.col_rule_ids)
    # Lowercase codes from a typed link still open it.
    assert client.get(f"/challenge/{code.lower()}").status_code == 200


def test_dated_and_bad_seeds_refused(client):
    for seed in (str(api_main.date.today()), "2026-01-01", "2030-05-05", f"vs-{cs.new_code()}", "abc", ""):
        r = client.post("/challenge", json={"seed": seed, "n": 3}, headers=H("dated-maker"))
        assert r.status_code == 422, (seed, r.text)
    for n in (2, 10):
        r = client.post("/challenge", json={"seed": "123", "n": n}, headers=H("dated-maker"))
        assert r.status_code == 422
    assert client.post("/challenge", json={"seed": "123", "n": 3}).status_code == 400    # no player id


def test_draft_seed(client):
    d = client.post("/board/draft", json={"allowed_rule_ids": list(api_main.rules), "n_rows": 3, "n_cols": 3})
    assert d.status_code == 200, d.text
    d = d.json()
    code = make(client, "draft-maker", d["seed"])["code"]
    b = start(client, "draft-a", code)
    assert (b["row_rule_ids"], b["col_rule_ids"]) == (d["row_rule_ids"], d["col_rule_ids"])
    api_main._draft_configs.clear()
    api_main._board_cache.clear()
    b2 = start(client, "draft-b", code)
    assert (b2["row_rule_ids"], b2["col_rule_ids"]) == (d["row_rule_ids"], d["col_rule_ids"])
    # A Draft board the server no longer has can't make a new challenge.
    r = client.post("/challenge", json={"seed": d["seed"], "n": 3}, headers=H("draft-maker"))
    assert r.status_code == 410


# ── GET /challenge/{code} and start ───────────────────────────────────────────

def test_rules_hidden_until_start_and_same_clock(client, clock):
    code = make(client, "hide-maker", "2468")["code"]
    info = client.get(f"/challenge/{code}", headers=H("hide-a")).json()
    assert info["started"] is False and info["n_rows"] == 3 and info["lives"] == 3 and info["hints"] == 3
    assert "rule" not in str(info.keys()) and "row_rule" not in str(info)
    t0 = clock[0]
    s1 = start(client, "hide-a", code)
    clock[0] += 30
    s2 = start(client, "hide-a", code)
    assert s1["started_at"] == s2["started_at"] == t0
    assert s2["elapsed"] == 30.0 and s2["lives_left"] == 3 and s2["hints_left"] == 3
    assert client.get(f"/challenge/{code}", headers=H("hide-a")).json()["started"] is True


def test_bad_code(client):
    for code in ("NOPE", "ABCDEFGH", "abcdefgh", "00000000"):
        assert client.get(f"/challenge/{code}").status_code == 404
        assert client.post(f"/challenge/{code}/start", headers=H("bad-a")).status_code == 404
    r = client.post("/validate", json={"seed": "vs-ZZZZZZZZ", "n_rows": 3, "n_cols": 3, "row_i": 0,
                                       "col_j": 0, "pokemon_key": "pikachu"}, headers=H("bad-a"))
    assert r.status_code == 404
    assert get_hint(client, "bad-a", "ZZZZZZZZ", 0, 0).status_code == 404


def test_never_started(client):
    code = make(client, "never-maker", "1357")["code"]
    b = start(client, "never-a", code)
    info = client.get(f"/challenge/{code}", headers=H("never-b")).json()
    assert info["started"] is False and info["finished"] is False
    assert info["results"] == []                      # never-a started but hasn't finished
    key = solve(b)[(0, 0)]
    r = client.post("/validate", json={"seed": f"vs-{code}", "n_rows": 3, "n_cols": 3, "row_i": 0,
                                       "col_j": 0, "pokemon_key": key}, headers=H("never-b"))
    assert r.status_code == 409
    assert get_hint(client, "never-b", code, 0, 0).status_code == 409
    assert client.get(f"/challenge/{code}", headers=H("never-b")).json()["started"] is False


# ── Playing ──────────────────────────────────────────────────────────────────

def test_full_win(client, clock):
    code = make(client, "win-maker", "8642")["code"]
    t0 = clock[0]
    b = start(client, "win-a", code)
    sol = solve(b)
    clock[0] = t0 + 42.5
    replies = [pick(client, "win-a", code, i, j, k) for (i, j), k in sorted(sol.items())]
    assert all(r["ok"] and r["lives_left"] == 3 for r in replies)
    assert [r["finished"] for r in replies] == [False] * 8 + [True]
    res = client.get(f"/challenge/{code}", headers=H("win-a")).json()
    assert res["finished"] and len(res["results"]) == 1
    me = res["results"][0]
    assert me == {"name": challenge_api.player_name("win-a"), "squares": 9, "lives_left": 3,
                  "hints_used": 0, "seconds": 42.5, "you": True}
    clock[0] = t0 + 500
    assert start(client, "win-a", code)["elapsed"] == 42.5   # the clock stopped at the last square


def test_loss(client):
    code = make(client, "loss-maker", "97531")["code"]
    b = start(client, "loss-a", code)
    # Three different wrong Pokémon (the same one again is free since step 2).
    lives = [pick(client, "loss-a", code, 0, 0, wrong_for(b, 0, 0, n)) for n in range(3)]
    assert [r["lives_left"] for r in lives] == [2, 1, 0]
    assert [r["finished"] for r in lives] == [False, False, True]
    assert pick(client, "loss-a", code, 1, 1, solve(b)[(1, 1)])["reason"] == "board_locked"
    res = client.get(f"/challenge/{code}").json()["results"]
    assert len(res) == 1 and res[0]["squares"] == 0 and res[0]["lives_left"] == 0 and res[0]["seconds"] is None


def test_hints(client):
    code = make(client, "hint-maker", "11235")["code"]
    b = start(client, "hint-a", code)
    h = get_hint(client, "hint-a", code, 0, 0)
    assert h.status_code == 200, h.text
    h = h.json()
    assert h["hints_left"] == 2 and h["finished"] is False and h["key"] in candidates(b, 0, 0)
    again = get_hint(client, "hint-a", code, 0, 0).json()           # a retried hint costs nothing
    assert again["key"] == h["key"] and again["hints_left"] == 2
    left = [get_hint(client, "hint-a", code, 0, j).json() for j in (1, 2)]
    assert [x["hints_left"] for x in left] == [1, 0]
    assert len({h["key"], left[0]["key"], left[1]["key"]}) == 3      # a Pokémon is used once
    r = get_hint(client, "hint-a", code, 1, 0)
    assert r.status_code == 409 and "hint" in r.json()["detail"].lower()
    # Answering a hinted square is refused without costing a life.
    assert pick(client, "hint-a", code, 0, 0, h["key"])["reason"] == "already_filled"
    s = start(client, "hint-a", code)
    assert s["lives_left"] == 3 and s["hints_left"] == 0 and len(s["picks"]) == 3
    assert all(p["hinted"] for p in s["picks"])
    assert client.get(f"/challenge/{code}").json()["results"] == []  # not finished yet


def test_repeated_pick(client):
    code = make(client, "rep-maker", "4321")["code"]
    b = start(client, "rep-a", code)
    sol = solve(b)
    k = sol[(0, 0)]
    first = pick(client, "rep-a", code, 0, 0, k)
    second = pick(client, "rep-a", code, 0, 0, k)
    assert first["ok"] and second["ok"] and second["lives_left"] == 3
    assert pick(client, "rep-a", code, 0, 0, wrong_for(b, 0, 0))["reason"] == "already_filled"
    s = start(client, "rep-a", code)
    assert len(s["picks"]) == 1 and s["lives_left"] == 3
    # The same Pokémon in a second square costs one life.
    dup = pick(client, "rep-a", code, 2, 2, k)
    assert not dup["ok"] and dup["reason"] == "duplicate" and dup["lives_left"] == 2


def test_two_picks_at_the_same_moment(client):
    code = make(client, "race-maker", "60606")["code"]
    cs.start(code, "race-a")
    check = lambda key: "ok" if key.startswith("ok") else "does_not_match"   # noqa: E731

    def at_once(n, fn):
        gate = threading.Barrier(n)
        out = [None] * n

        def run(i):
            gate.wait()
            out[i] = fn(i)
        threads = [threading.Thread(target=run, args=(i,)) for i in range(n)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        return out

    same = at_once(8, lambda i: cs.pick(code, "race-a", 0, 0, "ok-same", check, 9))
    assert all(r["ok"] for r in same)
    assert len(cs.get_run(code, "race-a")["picks"]) == 1
    wrong = at_once(2, lambda i: cs.pick(code, "race-a", 1, 1, f"bad-{i}", check, 9))
    assert sorted(r["lives_left"] for r in wrong) == [1, 2]
    assert cs.get_run(code, "race-a")["misses"] == 2
    one_mon = at_once(2, lambda i: cs.pick(code, "race-a", 2, i, "ok-shared", check, 9))
    assert sorted(r["reason"] for r in one_mon) == ["duplicate", "ok"]
    run = cs.get_run(code, "race-a")
    assert len(run["picks"]) == 2 and run["misses"] == 3 and run["finished_at"] is not None


def test_restart_keeps_the_board(client):
    code = make(client, "restart-maker", "5150")["code"]
    b = start(client, "restart-a", code)
    api_main._board_cache.clear()
    api_main._draft_configs.clear()
    after = start(client, "restart-b", code)
    assert (after["row_rule_ids"], after["col_rule_ids"]) == (b["row_rule_ids"], b["col_rule_ids"])
    assert pick(client, "restart-b", code, 0, 0, solve(b)[(0, 0)])["ok"]
    assert not any(k.startswith("vs-") for k in api_main._board_cache)   # read from the database, not regenerated


# ── Results ──────────────────────────────────────────────────────────────────

def test_results_order_and_names(client, clock):
    code = make(client, "order-maker", "24680")["code"]
    check = lambda key: "ok" if key.startswith("ok") else "does_not_match"   # noqa: E731
    cells = [(i, j) for i in range(3) for j in range(3)]
    t0 = clock[0]

    def play(cid, secs, fills=9, hints=0, wrong_before=0, wrong_after=0):
        clock[0] = t0
        cs.start(code, cid)
        clock[0] = t0 + secs
        for w in range(wrong_before):
            cs.pick(code, cid, *cells[8], f"bad-b{w}", check, 9)
        for h in range(hints):
            cs.hint(code, cid, *cells[h], lambda used, h=h: f"ok-h{h}", 9)
        for n, c in enumerate(cells[hints:fills]):
            cs.pick(code, cid, *c, f"ok-{n}", check, 9)
        for w in range(wrong_after):
            cs.pick(code, cid, *cells[8], f"bad-a{w}", check, 9)

    play("p1", 50, hints=1)               # full, 1 hint, 3 lives, fastest
    play("p2", 80, wrong_before=1)        # full, 0 hints, 2 lives
    play("p3", 90)                        # full, 0 hints, 3 lives, slower
    play("p4", 60)                        # full, 0 hints, 3 lives, faster
    play("p5", 10, fills=5, wrong_after=3)  # out of lives with 5 squares
    play("p6", 5, fills=2)                # still playing: not listed

    info = client.get(f"/challenge/{code}", headers=H("p4")).json()
    names = [r["name"] for r in info["results"]]
    expected = [challenge_api.player_name(c) for c in ("p4", "p3", "p2", "p1", "p5")]
    assert [n.rsplit(" ", 1)[0] if n.count(" ") > 1 else n for n in names] == expected
    assert [r["squares"] for r in info["results"]] == [9, 9, 9, 9, 5]
    assert [r["seconds"] for r in info["results"]] == [60.0, 90.0, 80.0, 50.0, 10.0]
    assert [r["you"] for r in info["results"]] == [True, False, False, False, False]
    assert info["players"] == 6
    for r in info["results"]:
        first, second = r["name"].split(" ")[:2]
        assert first.istitle() and second.istitle()
    assert "p4" not in str(info) and "order-maker" not in str(info)   # ids never shown


# ── Limits ───────────────────────────────────────────────────────────────────

def test_limits(client, clock):
    for _ in range(cs.MAX_NEW_PER_HOUR):
        make(client, "rate-a", "777")
    r = client.post("/challenge", json={"seed": "777", "n": 3}, headers=H("rate-a"))
    assert r.status_code == 429
    code = make(client, "rate-b", "777")["code"]          # someone else is fine

    for n in range(cs.MAX_PLAYERS):
        start(client, f"crowd-{n}", code)
    assert client.post(f"/challenge/{code}/start", headers=H("crowd-late")).status_code == 409
    start(client, "crowd-0", code)                         # existing players can still come back


def test_idle_challenges_removed(client, clock):
    now = clock[0]
    clock[0] = now - (cs.IDLE_DAYS + 1) * 86400
    old = make(client, "idle-a", "888")["code"]
    cs.start(old, "idle-player")
    clock[0] = now
    assert client.get(f"/challenge/{old}").status_code == 200   # still there until a new one is made
    fresh = make(client, "idle-b", "888")["code"]
    assert client.get(f"/challenge/{old}").status_code == 404
    assert cs.get_run(old, "idle-player") is None
    assert client.get(f"/challenge/{fresh}").status_code == 200


# ── Accounts ─────────────────────────────────────────────────────────────────

def test_merge_keeps_the_run_started_first(client, clock):
    t0 = clock[0]
    a = make(client, "merge-maker", "1111")["code"]
    b = make(client, "merge-maker", "2222")["code"]
    c = make(client, "merge-maker", "3333")["code"]
    check = lambda key: "ok"   # noqa: E731
    clock[0] = t0 + 1
    cs.start(a, "m-guest")
    cs.pick(a, "m-guest", 0, 0, "guest-mon", check, 9)
    cs.start(b, "acct_m")
    cs.pick(b, "acct_m", 0, 0, "acct-mon", check, 9)
    clock[0] = t0 + 2
    cs.start(a, "acct_m")
    cs.start(b, "m-guest")
    cs.start(c, "m-guest")
    assert cs.merge_client("m-guest", "acct_m") == 2
    ra, rb, rc = (cs.get_run(x, "acct_m") for x in (a, b, c))
    assert ra["started_at"] == t0 + 1 and ra["picks"][0]["pokemon_key"] == "guest-mon"
    assert rb["started_at"] == t0 + 1 and rb["picks"][0]["pokemon_key"] == "acct-mon"
    assert rc["started_at"] == t0 + 2
    assert all(cs.get_run(x, "m-guest") is None for x in (a, b, c))


def test_sign_in_carries_challenge_runs(client):
    code = make(client, "signin-maker", "4444")["code"]
    guest = "guest-signin-1"
    b = start(client, guest, code)
    assert pick(client, guest, code, 0, 0, solve(b)[(0, 0)])["ok"]
    acct = TestClient(api_main.app)          # its own cookie jar
    r = acct.post("/auth/register", json={"email": "challenge-merge@example.com", "password": "correct-horse-9",
                                          "trainer_name": "Merge Tester"}, headers=H(guest))
    assert r.status_code == 200, r.text
    mine = acct.post(f"/challenge/{code}/start", headers=H(guest)).json()
    assert mine["started_at"] == b["started_at"] and len(mine["picks"]) == 1
    assert client.get(f"/challenge/{code}", headers=H(guest)).json()["started"] is False


# ── The Pokédex rule ─────────────────────────────────────────────────────────

def test_pokedex_and_daily_untouched(client):
    cid = "pdx-player"
    before = (client.get("/pokedex", headers=H(cid)).json(), client.get("/daily/state", headers=H(cid)).json())
    code = make(client, cid, "13579")["code"]
    b = start(client, cid, code)
    sol = solve(b)
    assert pick(client, cid, code, 0, 0, sol[(0, 0)])["ok"]
    assert not pick(client, cid, code, 0, 1, wrong_for(b, 0, 1))["ok"]
    assert get_hint(client, cid, code, 1, 1).status_code == 200
    for (i, j), k in sorted(sol.items()):
        if (i, j) not in ((0, 0), (1, 1)):
            pick(client, cid, code, i, j, k)
    after = (client.get("/pokedex", headers=H(cid)).json(), client.get("/daily/state", headers=H(cid)).json())
    assert after == before
