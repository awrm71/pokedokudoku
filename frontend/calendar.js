/* ============================================================================
   calendar.js — Calendar of past boards (FEATURES.md step 3)
   ----------------------------------------------------------------------------
   • "Past boards" in the Daily bar opens a month grid (GET /boards/past gives
     the first day, the newest past day and today, by the server's clock).
     Earlier / later arrows; each day shows not played, started (•) or
     finished (✓). Today opens the Daily. Days before the first board and
     future days can't be picked (the server refuses them too).
   • Days the player played as that day's Daily come from the server too
     (step 3b). They get the same dot or tick plus a corner square, a replay
     can only raise them from started to finished, and they can be replayed.
   • A past board plays like a Shuffle board through app.js: 3 lives, 3 hints,
     its date in the chip, one small line saying it doesn't count. The server
     never rolls a shiny for it and never writes the Pokédex, streak or Daily.
   • Progress is saved on this device only (localStorage, newest 60 boards).
     If storage is blocked the board still plays, it just isn't kept.
   • ?day=YYYY-MM-DD in the address brings a reload back to the same board.

   Loads after app.js, draft.js and challenge.js. Uses app.js's globals
   (state, boardWrap, updateHUD, setMessage, closeCellModal, getCellId,
   setCellSprites, spriteFromPokemonId, setPickedName, setResultMark,
   getClientId), app.js's PDD_APPLY_BOARD and draft.js's PDD_SETMODE.
   ============================================================================ */
(function () {
  "use strict";

  if (typeof state === "undefined" || typeof window.PDD_APPLY_BOARD !== "function") return;

  const STORE_KEY = "pdd.pastBoards";
  const KEEP = 60;
  const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July",
    "August", "September", "October", "November", "December"];
  const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

  const $ = (id) => document.getElementById(id);
  const panel = document.querySelector('.ctx-panel[data-ctx="calendar"]');
  const openBtn = $("ctxCalendarBtn");
  if (!panel || !openBtn) return;
  // Build once: a second run of this file would add a second month sheet
  // (two #calMonth) and wrap updateHUD and getClientId twice.
  if (document.getElementById("calSheet")) return;

  const K = {
    on: false,         // the calendar "mode" is showing a past board
    day: null,         // the past board on screen
    tok: 0,            // bumps on every load, so late replies are dropped
    range: null,       // { first, last, today } from the server
    month: null,       // { y, m } shown in the grid (m is 0-11)
    mem: {},           // stand-in for storage when it's blocked
    storageOk: true,
    restoring: false,
    memCid: null,
  };

  // ── Device storage (never the server) ─────────────────────────────────────
  function readAll() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      const all = raw ? JSON.parse(raw) : {};
      return all && typeof all === "object" && !Array.isArray(all) ? all : {};
    } catch (_) {
      K.storageOk = false;
      return { ...K.mem };
    }
  }

  function writeAll(all) {
    const days = Object.keys(all).filter((d) => DAY_RE.test(d) && all[d])
      .sort((a, b) => (all[b].t || 0) - (all[a].t || 0));
    const kept = {};
    days.slice(0, KEEP).forEach((d) => { kept[d] = all[d]; });
    K.mem = kept;
    try { localStorage.setItem(STORE_KEY, JSON.stringify(kept)); } catch (_) { K.storageOk = false; }
  }

  function statusOf(entry) {
    if (!entry) return "none";
    if (entry.finished) return "finished";
    if ((entry.picks || []).length || entry.lives < 3 || entry.hints < 3) return "started";
    return "none";
  }

  // Blocked storage also breaks app.js's player id; a past board doesn't need
  // a lasting one, so it gets a throwaway id and keeps playing.
  const baseCid = window.getClientId;
  if (typeof baseCid === "function") {
    window.getClientId = function () {
      try { return baseCid(); } catch (e) {
        if (!active()) throw e;
        return K.memCid || (K.memCid = `past-${Math.random().toString(36).slice(2, 12)}`);
      }
    };
  }

  // Every pick, hint and lost life ends in updateHUD: save then.
  const baseHUD = window.updateHUD;
  window.updateHUD = function () {
    const out = baseHUD.apply(this, arguments);
    if (active() && !K.restoring) save();
    return out;
  };

  function save() {
    const b = state.board;
    if (!b || !b.is_past) return;
    const picks = [];
    for (const [id, c] of state.cells.entries()) {
      if (!c.locked || !c.key) continue;
      const [i, j] = id.split(":").map(Number);
      picks.push({
        r: b.rowPerm ? b.rowPerm[i] : i, c: b.colPerm ? b.colPerm[j] : j,
        k: c.key, n: c.displayName, p: c.pokemonId ?? null, h: !!c.isHint,
      });
    }
    const all = readAll();
    all[b.seed] = {
      picks, lives: state.lives, hints: state.hints,
      finished: state.lives <= 0 || picks.length >= b.n_rows * b.n_cols || !!state.gameOver,
      t: Date.now(),
    };
    writeAll(all);
  }

  function restore(board, saved) {
    if (!saved) return 0;
    let n = 0;
    (saved.picks || []).forEach((p) => {
      const i = board.rowPerm ? board.rowPerm.indexOf(p.r) : p.r;
      const j = board.colPerm ? board.colPerm.indexOf(p.c) : p.c;
      const cellId = getCellId(i, j);
      const cell = state.cells.get(cellId);
      if (!cell || !p.k) return;
      Object.assign(cell, {
        locked: true, key: p.k, displayName: p.n, pokemonId: p.p,
        isHint: !!p.h, shiny: false, wrongAttempt: false, typed: "",
      });
      n++;
      const cellEl = boardWrap.querySelector(`.cell[data-cell-id="${cellId}"]`);
      if (!cellEl) return;
      setCellSprites(cellEl, spriteFromPokemonId(p.p), true);
      setPickedName(cellEl, p.n || "");
      setResultMark(cellEl, "ok");
      cellEl.classList.add("locked", "ok");
      cellEl.classList.toggle("hint-cell", !!p.h);
    });
    const clamp = (v) => Math.max(0, Math.min(3, Number.isFinite(v) ? v : 3));
    state.lives = clamp(saved.lives);
    state.hints = clamp(saved.hints);
    return n;
  }

  // ── Server calls (no player id needed) ────────────────────────────────────
  async function getJson(path, headers) {
    let res;
    try { res = await fetch(`${state.apiBase || ""}${path}`, headers ? { headers } : undefined); } catch (_) {
      throw Object.assign(new Error("Couldn't reach Route 81. Check your connection and try again."), { status: 0 });
    }
    let data = null;
    try { data = await res.json(); } catch (_) { /* not JSON */ }
    if (!res.ok) {
      const detail = data && typeof data.detail === "string" ? data.detail : `Request failed (${res.status})`;
      throw Object.assign(new Error(detail), { status: res.status });
    }
    return data;
  }

  // Asked fresh every time, so the calendar follows the server past midnight.
  // The player id lets the server add the days this player played as the
  // Daily (step 3b); with storage blocked there's no id, so none are known.
  async function getRange() {
    let cid = "";
    try { cid = window.getClientId?.() || ""; } catch (_) { /* storage blocked */ }
    K.range = await getJson("/boards/past", cid ? { "X-Client-Id": cid } : undefined);
    return K.range;
  }

  // A day's status from both places: replays on this device and the player's
  // own Daily. The higher one wins, so a replay can only raise a day.
  const RANK = { none: 0, started: 1, finished: 2 };
  function dayStatus(local, daily) {
    const d = RANK[daily] ? daily : "none";
    return RANK[local] >= RANK[d] ? local : d;
  }

  // ── Dates ─────────────────────────────────────────────────────────────────
  function iso(y, m, d) { return `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`; }
  function ym(day) { return { y: +day.slice(0, 4), m: +day.slice(5, 7) - 1 }; }
  function ymKey(o) { return o.y * 12 + o.m; }
  function longDate(day) { const o = ym(day); return `${MONTHS[o.m]} ${+day.slice(8, 10)}, ${o.y}`; }

  // ── Mode in and out ───────────────────────────────────────────────────────
  function active() { return K.on && !!state.board?.is_past; }

  function clearBoard() {
    if ($("cellModal")?.classList.contains("open")) closeCellModal();
    state.board = null;
    state.cells = new Map();
    state.activeCellId = null;
    state.gameOver = false;
    boardWrap.replaceChildren();
    boardWrap.classList.remove("board-locked");
    $("winBanner")?.classList.remove("visible");
    $("gameOverBanner")?.classList.remove("visible");
  }

  function setUrl(day) {
    try {
      const q = new URLSearchParams(location.search);
      if (day) q.set("day", day); else q.delete("day");
      const s = q.toString();
      history.replaceState(null, "", `${location.pathname}${s ? `?${s}` : ""}${location.hash}`);
    } catch (_) { /* fine */ }
  }

  // draft.js hides this panel when the player picks Daily, Draft or Reverse.
  function exit() {
    if (!K.on) return;
    K.on = false;
    K.tok++;
    K.day = null;
    if (state.board?.is_past) clearBoard();
    document.body.classList.remove("cal-on");
    setUrl(null);
  }
  new MutationObserver(() => { if (panel.classList.contains("hidden")) exit(); })
    .observe(panel, { attributes: true, attributeFilter: ["class"] });

  function goDaily() {
    closeSheet();
    if (K.on && window.PDD_SETMODE) window.PDD_SETMODE("daily");
  }

  function failTo(text) {
    goDaily();
    setTimeout(() => setMessage(text, "var(--err)"), 0);
  }

  // ── Playing a past board ──────────────────────────────────────────────────
  async function play(day, { fresh = false } = {}) {
    if (!DAY_RE.test(day || "")) { failTo("There's no board for that date."); return; }
    const tok = ++K.tok;
    let range;
    try { range = await getRange(); } catch (e) { if (tok === K.tok) failTo(e.message); return; }
    if (tok !== K.tok) return;
    if (day === range.today) { setUrl(null); goDaily(); return; }
    if (day > range.today) { setUrl(null); failTo("That board isn't out yet."); return; }
    if (day < range.first) { setUrl(null); failTo("There's no board for that date."); return; }

    closeSheet();
    if (!K.on) {
      K.on = true;
      window.PDD_SETMODE?.("calendar");      // draft.js stashes the Daily as it was
      K.tok = tok;
    }
    document.body.classList.add("cal-on");
    K.day = day;
    clearBoard();
    setUrl(day);
    if (fresh) { const all = readAll(); delete all[day]; writeAll(all); }
    setMessage("Loading board...");

    let board;
    try { board = await getJson(`/board?seed=${encodeURIComponent(day)}&n=9`); } catch (e) {
      if (tok === K.tok) failTo(e.message);
      return;
    }
    if (tok !== K.tok || !K.on) return;
    Object.assign(board, { is_daily: false, is_past: true, __slot: "calendar" });

    K.restoring = true;
    let filled = 0;
    try {
      window.PDD_APPLY_BOARD(board, "api", `Past board: ${longDate(day)}`);
      filled = restore(board, readAll()[day]);
    } finally {
      K.restoring = false;
    }
    updateHUD();                                 // win / out-of-lives banners when due
    if (filled && !state.gameOver) {
      setMessage(`Welcome back. ${filled} of ${board.n_rows * board.n_cols} squares filled.`, "var(--ok)");
    }
    if (!K.storageOk) setMessage("Your browser is blocking storage, so this board won't be kept after you leave.", "var(--warn)");
  }

  // Try again / New board on a past board: replay it, or pick another day.
  window.addEventListener("click", (e) => {
    if (!active()) return;
    const btn = e.target.closest?.("#retryBtn, #newAfterWinBtn");
    if (!btn) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    if (btn.id === "retryBtn") play(K.day, { fresh: true });
    else openSheet();
  }, true);

  // ── The month sheet ───────────────────────────────────────────────────────
  const sheet = document.createElement("div");
  sheet.id = "calSheet";
  sheet.className = "cal-sheet";
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-modal", "true");
  sheet.setAttribute("aria-labelledby", "calTitle");
  sheet.hidden = true;
  sheet.innerHTML = `
    <div class="cal-card">
      <button type="button" class="cal-x" id="calClose" aria-label="Close">✕</button>
      <h2 class="cal-title" id="calTitle">Past boards</h2>
      <div class="cal-nav">
        <button type="button" class="cal-arrow" id="calPrev" aria-label="Earlier month">‹</button>
        <span class="cal-month" id="calMonth" aria-live="polite"></span>
        <button type="button" class="cal-arrow" id="calNext" aria-label="Later month">›</button>
      </div>
      <div class="cal-grid" id="calGrid"></div>
      <ul class="cal-key">
        <li><b>·</b>Not played</li>
        <li class="k-started"><b>•</b>Started</li>
        <li class="k-finished"><b>✓</b>Finished</li>
      </ul>
      <p class="cal-msg" id="calMsg" role="status"></p>
      <button type="button" class="ghost cal-retry" id="calRetry" hidden>Try again</button>
    </div>`;
  document.body.appendChild(sheet);
  const grid = $("calGrid");

  function say(text, err) {
    $("calMsg").textContent = text || "";
    $("calMsg").classList.toggle("err", !!err);
  }

  function render() {
    const r = K.range;
    if (!r || !K.month) return;
    const { y, m } = K.month;
    const minKey = ymKey(ym(r.first));
    const maxKey = ymKey(ym(r.today));
    $("calMonth").textContent = `${MONTHS[m]} ${y}`;
    $("calPrev").disabled = ymKey(K.month) <= minKey;
    $("calNext").disabled = ymKey(K.month) >= maxKey;

    const saved = readAll();
    const daily = (r.daily && typeof r.daily === "object") ? r.daily : {};
    const lead = (new Date(y, m, 1).getDay() + 6) % 7;     // Monday first
    const days = new Date(y, m + 1, 0).getDate();
    let html = WEEKDAYS.map((w) => `<span class="cal-wd" aria-hidden="true">${w}</span>`).join("");
    for (let i = 0; i < lead; i++) html += `<span aria-hidden="true"></span>`;
    for (let d = 1; d <= days; d++) {
      const day = iso(y, m, d);
      const isToday = day === r.today;
      const off = day > r.today || day < r.first;
      const st = off || isToday ? "none" : dayStatus(statusOf(saved[day]), daily[day]);
      // Played as that day's Daily: same dot or tick, plus a corner square.
      const asDaily = !off && !isToday && !!RANK[daily[day]];
      const mark = isToday ? "TODAY" : st === "finished" ? "✓" : st === "started" ? "•" : "";
      const what = isToday ? "today's Daily" : off ? "not available"
        : (st === "finished" ? "finished" : st === "started" ? "started" : "not played")
          + (asDaily ? `, played as the Daily (${daily[day]})` : "");
      html += `<button type="button" class="cal-day${isToday ? " today" : ""}${day === K.day ? " current" : ""}${asDaily ? " as-daily" : ""}"
        data-day="${day}" data-status="${isToday ? "today" : st}"${asDaily ? ` data-daily="${daily[day]}"` : ""} ${off ? "disabled" : ""}
        ${asDaily ? 'title="Played as the Daily" ' : ""}aria-label="${longDate(day)}, ${what}">${d}<span class="cal-mark" aria-hidden="true">${mark}</span></button>`;
    }
    grid.innerHTML = html;
  }

  async function openSheet() {
    sheet.hidden = false;
    say("Loading…");
    $("calRetry").hidden = true;
    // Drop the grid from last time: it may be from before midnight, and an old
    // "today" must not be tapped while the server's dates are on their way.
    grid.replaceChildren();
    $("calPrev").disabled = true;
    $("calNext").disabled = true;
    try { await getRange(); } catch (e) {
      say(e.message, true);
      $("calRetry").hidden = false;
      return;
    }
    if (sheet.hidden) return;
    const r = K.range;
    if (!K.month || ymKey(K.month) > ymKey(ym(r.today)) || ymKey(K.month) < ymKey(ym(r.first))) {
      K.month = ym(K.day || r.last || r.today);
    }
    const playedDaily = Object.keys(r.daily || {}).some((d) => d < r.today && d >= r.first);
    say(r.last ? "Pick a day. Past boards don't count toward your Pokédex or streak."
      + (playedDaily ? " A corner square marks a day you played as the Daily." : "")
      : "No past boards yet. Come back tomorrow.");
    render();
    $("calClose").focus();
  }
  function closeSheet() { sheet.hidden = true; }

  function shift(by) {
    if (!K.month) return;
    const k = ymKey(K.month) + by;
    K.month = { y: Math.floor(k / 12), m: k % 12 };
    render();
  }

  grid.addEventListener("click", (e) => {
    const btn = e.target.closest(".cal-day");
    if (!btn || btn.disabled) return;
    grid.querySelectorAll(".cal-day").forEach((b) => { b.disabled = true; });   // a double tap opens once
    play(btn.dataset.day);
  });
  $("calPrev").addEventListener("click", () => shift(-1));
  $("calNext").addEventListener("click", () => shift(1));
  $("calRetry").addEventListener("click", openSheet);
  $("calClose").addEventListener("click", closeSheet);
  sheet.addEventListener("click", (e) => { if (e.target === sheet) closeSheet(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !sheet.hidden) closeSheet(); });
  // Back on the tab after a while (maybe past midnight): ask the server again.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !sheet.hidden) openSheet();
  });

  openBtn.addEventListener("click", openSheet);
  $("calPickBtn")?.addEventListener("click", openSheet);
  $("calLeaveBtn")?.addEventListener("click", goDaily);

  window.PDD_CALENDAR = { active, open: openSheet, play };

  // A reload (or a shared address) with ?day= comes back to that board.
  const q = new URLSearchParams(location.search);
  if (q.get("day") !== null && q.get("c") === null) play(q.get("day"));
})();
