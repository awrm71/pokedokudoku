"""
calendar_api.py — Calendar of past boards, the server side (FEATURES.md step 3).

  GET /boards/past   the first and last day that can be replayed, and today,
                     plus this player's own Dailies (step 3b): {"daily":
                     {"2026-11-03": "finished", ...}}, read from daily_runs and
                     daily_picks and never written.

A past board is just an earlier day's dated seed ("2026-11-03") played
through the usual /board, /validate and /hint. Those three call
check_day() first, so a future day (a sneak look at a coming Daily) or a
day before the first real board is refused, whatever the page asks for.

Past boards never touch the Pokédex, Shiny Dex, streak, daily answer stats or
saved Daily: api_main only does that for today's seed (is_daily_seed), and
no_shiny() tells it not to roll a shiny either, since one couldn't be kept.
Lives, hints and picks for past boards are kept by the page, on the device.
"""

import re
from datetime import date, timedelta

from fastapi import Header, HTTPException

# The first day with a real Daily Board. The site became Route 81 in
# October 2026 (updates.html); change this if the first board was another day.
FIRST_BOARD = date(2026, 10, 1)

_DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _today() -> date:
    """The server's day, the same clock that picks the Daily (tests replace it)."""
    return date.today()


def as_day(seed) -> "date | None":
    """The date a seed stands for, or None if it isn't a dated seed."""
    s = str(seed or "")
    if not _DAY_RE.match(s):
        return None
    try:
        return date.fromisoformat(s)
    except ValueError:
        return None


def check_day(seed) -> None:
    """Refuse a dated seed after today or before the first board. Seeds that
    aren't dates (shuffles, drafts, challenges) pass straight through."""
    s = str(seed or "")
    if not re.match(r"^\d{4}-\d{2}-\d{2}", s):
        return
    d = as_day(s)
    if d is None:
        raise HTTPException(status_code=404, detail="There's no board for that date.")
    if d > _today():
        raise HTTPException(status_code=404, detail="That board isn't out yet.")
    if d < FIRST_BOARD:
        raise HTTPException(status_code=404, detail="There's no board for that date. The first one was "
                                                    f"{FIRST_BOARD.isoformat()}.")


def is_past_day(seed) -> bool:
    """An earlier day's board, playable from the calendar."""
    d = as_day(seed)
    return d is not None and FIRST_BOARD <= d < _today()


def no_shiny(seed) -> bool:
    """True when a correct pick must not roll a shiny (past boards)."""
    return is_past_day(seed)


def played_dailies(client_id, today: "date | None" = None) -> dict:
    """{day: "started" | "finished"} for this player's own Dailies, from the
    first board up to today. Read only: SELECTs on daily_store's tables.

    Finished = the run was ended (won, out of lives, or ended early), or it ran
    out of lives: a past day's revive can't be used any more, so it's over."""
    if not client_id:
        return {}
    import ads_api
    import daily_store

    today = today or _today()
    lo, hi = FIRST_BOARD.isoformat(), today.isoformat()
    out = {}
    with daily_store._lock:
        conn = daily_store._connect()
        try:
            for day, misses, revives, finished_at in conn.execute(
                "SELECT day_seed, misses, revives, finished_at FROM daily_runs "
                "WHERE client_id = ? AND day_seed BETWEEN ? AND ?",
                (client_id, lo, hi),
            ):
                # 3 is api_main.DAILY_LIVES (not imported: api_main imports this file).
                lives = 3 + (revives or 0) * ads_api.REVIVE_LIVES - (misses or 0)
                out[day] = "finished" if finished_at is not None or lives <= 0 else "started"
            for (day,) in conn.execute(
                "SELECT DISTINCT day_seed FROM daily_picks WHERE client_id = ? AND day_seed BETWEEN ? AND ?",
                (client_id, lo, hi),
            ):
                out.setdefault(day, "started")
        finally:
            conn.close()
    return {d: s for d, s in out.items() if as_day(d) is not None}


def attach(app) -> None:
    @app.get("/boards/past")
    def boards_past(x_client_id: str | None = Header(default=None, alias="X-Client-Id")):
        today = _today()
        last = today - timedelta(days=1)
        return {
            "first": FIRST_BOARD.isoformat(),
            "last": last.isoformat() if last >= FIRST_BOARD else None,
            "today": today.isoformat(),
            "daily": played_dailies(x_client_id, today),
        }
