"""
Challenge a friend, finishing touches (FEATURES.md step 2b). The server side
of what tests/browser/challenge-win.mjs and challenge-loss.mjs play through
the page. Run from the repo root:

    python -m pytest tests/test_challenge_finish.py -q
"""

import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests"))
os.environ.setdefault("PDD_DB_PATH", str(Path(tempfile.mkdtemp()) / "test.db"))

from test_challenge import H, client, clock, get_hint, make, pick, solve, start, wrong_for  # noqa: E402,F401

CELLS = [(i, j) for i in range(3) for j in range(3)]


def _match(found):
    """Nine different Pokémon, one per square, from the answers found so far."""
    owner = {}

    def aug(c, seen):
        for k in found[c]:
            if k in seen:
                continue
            seen.add(k)
            if k not in owner or aug(owner[k], seen):
                owner[k] = c
                return True
        return False

    if not all(aug(c, set()) for c in CELLS):
        return None
    return {c: k for k, c in owner.items()}


def _state(client, cid):
    return (client.get("/pokedex", headers=H(cid)).json(), client.get("/daily/state", headers=H(cid)).json())


def test_answers_found_through_helper_hints_win(client):
    """The browser test's way of finding answers: other visitors start their
    own runs and spend their hints. Their answers fill a whole board, and the
    helpers (never finished) don't show in the results."""
    code = make(client, "fin-help-maker", "8642")["code"]
    found = {c: [] for c in CELLS}
    sol = None
    for h in range(30):
        cid = f"fin-helper-{h}"
        start(client, cid, code)
        for c in sorted(CELLS, key=lambda c: len(found[c]))[:3]:
            r = get_hint(client, cid, code, *c)
            assert r.status_code == 200, r.text
            k = r.json()["key"]
            if k not in found[c]:
                found[c].append(k)
        sol = _match(found)
        if sol:
            break
    assert sol, "no nine different answers through /hint"
    start(client, "fin-help-player", code)
    replies = [pick(client, "fin-help-player", code, i, j, k) for (i, j), k in sorted(sol.items())]
    assert all(r["ok"] and r["lives_left"] == 3 for r in replies)
    assert replies[-1]["finished"] is True
    res = client.get(f"/challenge/{code}", headers=H("fin-help-player")).json()["results"]
    assert [(r["squares"], r["hints_used"], r["lives_left"], r["you"]) for r in res] == [(9, 0, 3, True)]


def test_two_players_win_faster_leads_and_clock_stops(client, clock):
    a, b = "fin-a", "fin-b"
    before = (_state(client, a), _state(client, b))
    code = make(client, "fin-maker", "8642")["code"]
    t0 = clock[0]
    board = start(client, a, code)
    clock[0] = t0 + 5
    start(client, b, code)
    sol = solve(board)
    clock[0] = t0 + 30                                       # A: 30 s
    assert all(pick(client, a, code, i, j, k)["ok"] for (i, j), k in sorted(sol.items()))
    clock[0] = t0 + 50                                       # B: 45 s, same hints and lives
    assert all(pick(client, b, code, i, j, k)["ok"] for (i, j), k in sorted(sol.items()))
    for me, other in ((a, b), (b, a)):
        res = client.get(f"/challenge/{code}", headers=H(me)).json()["results"]
        assert [(r["squares"], r["hints_used"], r["lives_left"], r["seconds"]) for r in res] == \
            [(9, 0, 3, 30.0), (9, 0, 3, 45.0)]
        assert [r["you"] for r in res] == ([True, False] if me == a else [False, True])
    # The clock stopped at each player's last square.
    clock[0] = t0 + 900
    assert start(client, a, code)["elapsed"] == 30.0
    assert start(client, b, code)["elapsed"] == 45.0
    assert (_state(client, a), _state(client, b)) == before


def test_loss_then_rematch_is_a_new_board_of_the_same_size(client, clock):
    cid = "fin-loser"
    before = _state(client, cid)
    first = make(client, "fin-re-maker", "8642")
    b = start(client, cid, first["code"])
    t0 = clock[0]
    lives = [pick(client, cid, first["code"], 0, 0, wrong_for(b, 0, 0, n))["lives_left"] for n in range(3)]
    assert lives == [2, 1, 0]
    clock[0] = t0 + 100
    lost = start(client, cid, first["code"])
    assert lost["finished"] is True and lost["lives_left"] == 0
    assert lost["elapsed"] == 0.0                            # no square filled: the clock never ran on
    # Rematch: the page asks for a fresh shuffle seed of the same size.
    again = make(client, cid, "97531")
    assert again["code"] != first["code"]
    assert (again["n_rows"], again["n_cols"]) == (first["n_rows"], first["n_cols"]) == (3, 3)
    nb = start(client, cid, again["code"])
    assert (nb["row_rule_ids"], nb["col_rule_ids"]) != (b["row_rule_ids"], b["col_rule_ids"])
    assert nb["lives_left"] == 3 and nb["hints_left"] == 3 and nb["picks"] == [] and nb["finished"] is False
    # The lost run is kept as it was.
    assert start(client, cid, first["code"])["lives_left"] == 0
    assert _state(client, cid) == before


def test_empty_board_frame_hidden_before_start():
    """The empty bordered strip under the start and bad-link cards was the
    empty board frame; challenge.css hides it until Start."""
    css = (ROOT / "frontend" / "challenge.css").read_text(encoding="utf-8")
    assert "body.ch-on:not(.ch-playing) #boardWrap" in css
