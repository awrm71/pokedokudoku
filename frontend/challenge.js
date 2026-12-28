/* ============================================================================
   challenge.js — "Challenge a friend", the page (FEATURES.md step 2)
   ----------------------------------------------------------------------------
   • "Challenge a friend" on shuffled and Draft boards makes a challenge
     (POST /challenge) and opens a small sheet with the link, Share and
     "Play my turn". A board you've already started gets a fresh one.
   • Opening https://route81.app/?c=CODE shows the size, the rules of play,
     results so far and Start (GET /challenge/CODE), before the welcome card.
   • Start (POST /challenge/CODE/start) plays the board through app.js with
     seed "vs-CODE"; the server keeps lives, hints, picks and the clock, so a
     reload comes back to the same run. "End my turn" ends it early
     (POST /challenge/CODE/finish).
   • At the end: everyone's result side by side, the leader marked, a refresh
     when you come back to the tab, and Rematch. Daily or Draft (or "Back to
     Daily") leaves; draft.js restores the Daily exactly as it was.

   Loads after app.js and draft.js. Uses app.js's globals (state, boardWrap,
   applyLoadedBoard, updateHUD, setMessage, closeCellModal, getCellId,
   getClientId, setCellSprites, spriteFromPokemonId, setPickedName,
   setResultMark, randomSeed) and draft.js's PDD_SETMODE. Nothing here touches
   the Pokédex, Shiny Dex, streak or the Daily.
   ============================================================================ */
(function () {
  "use strict";

  if (typeof state === "undefined" || typeof applyLoadedBoard !== "function") return;

  const CODE_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{8}$/;
  const NOTE_SEEN = (r, c) => `You've already seen this board, so the challenge uses a fresh ${r}×${c} one.`;
  const NOTE_FRESH = (r, c) => `That board couldn't be used, so the challenge uses a fresh ${r}×${c} one.`;

  const C = {
    on: false,         // the challenge "mode" is showing
    code: null,
    tok: 0,            // bumps on every new load, so late replies are dropped
    view: "",          // "", "loading", "intro", "result", "error"
    ended: false,
    making: false,
    clock: { base: 0, at: 0, frozen: true, timer: 0 },
  };

  const $ = (id) => document.getElementById(id);
  const clockEl = $("chClock");
  const endBtn = $("chEndBtn");
  const makeBtns = [$("ctxChallengeBtn"), $("ctxChallengeDraftBtn")].filter(Boolean);

  // The challenge card sits above the board, in the page flow (never over it).
  const view = document.createElement("section");
  view.id = "chView";
  view.className = "ch-view";
  view.hidden = true;
  view.setAttribute("aria-live", "polite");
  boardWrap.parentNode.insertBefore(view, boardWrap);

  // ── Server calls ──────────────────────────────────────────────────────────
  // Like app.js's fetchJson, but the error keeps the status so the page can
  // tell a bad link (404) from a lost connection (0) or blocked storage (-1).
  async function api(path, opts = {}) {
    let cid;
    try { cid = getClientId(); } catch (_) {
      throw Object.assign(new Error("storage"), { status: -1 });
    }
    const init = { method: opts.method || "GET", headers: { "X-Client-Id": cid } };
    if (opts.body) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(opts.body);
    }
    let res;
    try { res = await fetch(`${state.apiBase || ""}${path}`, init); } catch (_) {
      throw Object.assign(new Error("offline"), { status: 0 });
    }
    let data = null;
    try { data = await res.json(); } catch (_) { /* not JSON */ }
    if (!res.ok) {
      const detail = data && typeof data.detail === "string" ? data.detail : `Request failed (${res.status})`;
      throw Object.assign(new Error(detail), { status: res.status });
    }
    return data;
  }

  function errText(e) {
    if (e.status === -1) return "Your browser is blocking site storage, so a challenge can't remember your turn. Allow storage for this site and reload.";
    if (e.status === 0) return "Couldn't reach Route 81. Check your connection and try again.";
    if (e.status === 404) return "This challenge link doesn't exist or has expired.";
    return e.message || "Something went wrong. Try again.";
  }

  // ── Small helpers ─────────────────────────────────────────────────────────
  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  }
  function fmt(sec) {
    if (sec === null || sec === undefined || !isFinite(sec)) return "—";
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
  }
  function linkFor(code) { return `${location.origin}/?c=${code}`; }
  function norm(c) { return String(c || "").trim().toUpperCase(); }

  // ── Clock (server time since Start, ticking here between replies) ─────────
  function tick() {
    const k = C.clock;
    clockEl.textContent = fmt(k.frozen ? k.base : k.base + (performance.now() - k.at) / 1000);
  }
  function startClock(elapsed, finished) {
    const k = C.clock;
    clearInterval(k.timer);
    Object.assign(k, { base: Number(elapsed) || 0, at: performance.now(), frozen: !!finished });
    clockEl.hidden = false;
    tick();
    if (!finished) k.timer = setInterval(tick, 1000);
  }
  function stopClock(seconds) {
    const k = C.clock;
    if (!k.frozen) k.base += (performance.now() - k.at) / 1000;
    clearInterval(k.timer);
    k.frozen = true;
    if (typeof seconds === "number") k.base = seconds;
    tick();
  }

  // ── Mode in and out ───────────────────────────────────────────────────────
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

  function enter(code) {
    C.tok++;
    C.code = code;
    C.ended = false;
    if (!C.on) {
      C.on = true;
      window.PDD_SETMODE?.("challenge");      // draft.js stashes the Daily / Draft board
    }
    clearBoard();
    clearInterval(C.clock.timer);
    clockEl.hidden = true;
    endBtn.hidden = true;
    document.body.classList.add("ch-on");
    document.body.classList.remove("ch-playing");
    try { history.replaceState(null, "", `${location.pathname}?c=${encodeURIComponent(code)}`); } catch (_) { /* fine */ }
  }

  // Called by draft.js when the player switches to Daily or Draft.
  function exit() {
    if (!C.on) return;
    C.on = false;
    C.tok++;
    clearInterval(C.clock.timer);
    clearBoard();
    show("");
    clockEl.hidden = true;
    endBtn.hidden = true;
    document.body.classList.remove("ch-on", "ch-playing");
    if (/[?&]c=/.test(location.search)) {
      try { history.replaceState(null, "", location.pathname); } catch (_) { /* fine */ }
    }
    // A first-time visitor who came in by a link now gets the welcome card.
    setTimeout(() => window.PDD_HOWTO?.maybeOpen(), 300);
  }

  function leave() {
    if (window.PDD_SETMODE) window.PDD_SETMODE("daily");
    else location.href = "/";
  }

  function show(name, html = "") {
    C.view = name;
    view.dataset.state = name;
    view.hidden = !name;
    view.innerHTML = html;
  }

  // ── Opening a link ────────────────────────────────────────────────────────
  async function open(rawCode) {
    const code = norm(rawCode);
    enter(code || "-");
    if (!CODE_RE.test(code)) { showError({ status: 404 }); return; }
    const tok = C.tok;
    show("loading", `<p class="ch-loading">Loading the challenge…</p>`);
    let info;
    try { info = await api(`/challenge/${code}`); } catch (e) {
      if (tok === C.tok) showError(e, () => open(code));
      return;
    }
    if (tok !== C.tok) return;
    if (info.started) play();
    else showIntro(info);
  }

  function resultCards(info) {
    const total = info.n_rows * info.n_cols;
    if (!info.results.length) return `<p class="ch-empty">No one has finished yet.</p>`;
    return `<div class="ch-cards" id="chResultCards">${info.results.map((r, i) => `
      <div class="ch-card${r.you ? " you" : ""}${i === 0 ? " lead" : ""}">
        ${i === 0 ? `<span class="ch-lead">★ Leader</span>` : ""}
        <strong class="ch-name">${esc(r.name)}${r.you ? ` <em>(you)</em>` : ""}</strong>
        <dl>
          <dt>Squares</dt><dd>${r.squares}/${total}</dd>
          <dt>Hints</dt><dd>${r.hints_used}</dd>
          <dt>Lives</dt><dd>${r.lives_left}</dd>
          <dt>Time</dt><dd>${fmt(r.seconds)}</dd>
        </dl>
      </div>`).join("")}</div>`;
  }

  function showIntro(info) {
    const full = info.players >= info.max_players;
    show("intro", `
      <div class="ch-box">
        <p class="ch-kicker">Challenge</p>
        <h2 class="ch-title" id="chIntroSize">${info.n_rows}×${info.n_cols} board</h2>
        <p class="ch-rules">${info.lives} lives, ${info.hints} hints, the clock starts when you press Start</p>
        <h3 class="ch-h3">Results so far</h3>
        ${resultCards(info)}
        ${full ? `<p class="ch-warn">This challenge is full.</p>` : ""}
        <div class="ch-actions">
          ${full ? "" : `<button type="button" class="ch-primary" id="chStartBtn">Start</button>`}
          <button type="button" class="ghost" id="chDailyBtn">Play the Daily instead</button>
        </div>
      </div>`);
    $("chStartBtn")?.addEventListener("click", (e) => {
      e.currentTarget.disabled = true;           // a double tap starts once
      e.currentTarget.textContent = "Starting…";
      play();
    });
    $("chDailyBtn").addEventListener("click", leave);
  }

  function showError(e, retry) {
    const canRetry = retry && (e.status === 0 || e.status >= 500);
    show("error", `
      <div class="ch-box">
        <p class="ch-kicker">Challenge</p>
        <p class="ch-error" id="chErrorText">${esc(errText(e))}</p>
        <div class="ch-actions">
          ${canRetry ? `<button type="button" class="ch-primary" id="chRetryBtn">Try again</button>` : ""}
          <button type="button" class="${canRetry ? "ghost" : "ch-primary"}" id="chDailyBtn">Play the Daily</button>
        </div>
      </div>`);
    $("chRetryBtn")?.addEventListener("click", retry);
    $("chDailyBtn").addEventListener("click", leave);
  }

  // ── Playing ───────────────────────────────────────────────────────────────
  async function play() {
    const tok = C.tok;
    let run;
    try { run = await api(`/challenge/${C.code}/start`, { method: "POST" }); } catch (e) {
      if (tok === C.tok) showError(e, play);
      return;
    }
    if (tok !== C.tok) return;
    C.ended = false;
    const board = {
      seed: run.seed, n_rows: run.n_rows, n_cols: run.n_cols,
      row_rule_ids: run.row_rule_ids, col_rule_ids: run.col_rule_ids,
      row_rule_labels: run.row_rule_labels, col_rule_labels: run.col_rule_labels,
      is_daily: false, is_challenge: true, code: run.code, __slot: "challenge",
    };
    show("");
    document.body.classList.add("ch-playing");
    const filled = run.picks.length;
    applyLoadedBoard(board, "api", filled
      ? `Welcome back. ${filled} of ${run.n_rows * run.n_cols} squares filled.` : "Challenge started. Good luck!");
    if (state.board !== board) return;
    restorePicks(board, run.picks);
    state.lives = run.lives_left;
    state.hints = run.hints_left;
    startClock(run.elapsed, run.finished);
    endBtn.hidden = !!run.finished;
    endBtn.disabled = false;
    const total = run.n_rows * run.n_cols;
    if (run.finished && run.lives_left > 0 && filled < total) {
      state.gameOver = true;                    // ended early with "End my turn"
      boardWrap.classList.add("board-locked");
    }
    updateHUD();                                // calls ended() when the run is over
    if (run.finished && !C.ended) ended();
  }

  // Same as app.js's restoreDaily, for the server's saved challenge picks.
  function restorePicks(board, picks) {
    picks.forEach((p) => {
      const i = board.rowPerm ? board.rowPerm.indexOf(p.row_i) : p.row_i;
      const j = board.colPerm ? board.colPerm.indexOf(p.col_j) : p.col_j;
      const cellId = getCellId(i, j);
      const cell = state.cells.get(cellId);
      if (!cell) return;
      Object.assign(cell, {
        locked: true, key: p.key, displayName: p.display_name, pokemonId: p.pokemon_id,
        isHint: p.hinted, shiny: false, wrongAttempt: false, typed: "",
      });
      const cellEl = boardWrap.querySelector(`.cell[data-cell-id="${cellId}"]`);
      if (!cellEl) return;
      setCellSprites(cellEl, spriteFromPokemonId(p.pokemon_id), true);
      setPickedName(cellEl, p.display_name);
      setResultMark(cellEl, "ok");
      cellEl.classList.add("locked", "ok");
      cellEl.classList.toggle("hint-cell", !!p.hinted);
    });
  }

  // app.js calls this when the board is full or out of lives.
  function ended() {
    if (!active() || C.ended) return;
    C.ended = true;
    stopClock();
    endBtn.hidden = true;
    showResult();
  }

  async function endTurn() {
    if (!active() || C.ended || endBtn.disabled) return;
    if (!window.confirm("End your turn? You keep the squares you've filled, and you can't play this challenge again.")) return;
    endBtn.disabled = true;
    const tok = C.tok;
    try {
      const out = await api(`/challenge/${C.code}/finish`, { method: "POST" });
      if (tok !== C.tok) return;
      if ($("cellModal")?.classList.contains("open")) closeCellModal();
      state.gameOver = true;
      boardWrap.classList.add("board-locked");
      updateHUD();
      stopClock(out.elapsed);
      ended();
    } catch (e) {
      endBtn.disabled = false;
      setMessage(e.status === 0 ? "Couldn't end your turn. Check your connection and try again." : errText(e), "var(--err)");
    }
  }

  // ── Results ───────────────────────────────────────────────────────────────
  async function showResult() {
    const tok = C.tok;
    if (C.view !== "result") show("result", `<p class="ch-loading">Loading results…</p>`);
    let info;
    try { info = await api(`/challenge/${C.code}`); } catch (e) {
      if (tok !== C.tok) return;
      show("result", `
        <div class="ch-box">
          <p class="ch-error" id="chErrorText">${esc(errText(e))} Your result is saved.</p>
          <div class="ch-actions">
            <button type="button" class="ch-primary" id="chRefreshBtn">Refresh</button>
            <button type="button" class="ghost" id="chBackBtn">Back to Daily</button>
          </div>
        </div>`);
      $("chRefreshBtn").addEventListener("click", showResult);
      $("chBackBtn").addEventListener("click", leave);
      return;
    }
    if (tok !== C.tok || !C.on) return;
    const mine = info.results.find((r) => r.you);
    if (mine && typeof mine.seconds === "number") stopClock(mine.seconds);
    const alone = info.results.length < 2;
    show("result", `
      <div class="ch-box">
        <p class="ch-kicker">Challenge · ${info.n_rows}×${info.n_cols}</p>
        <h2 class="ch-title">Results</h2>
        ${resultCards(info)}
        ${alone ? `<p class="ch-waiting" id="chWaiting">Waiting for your friend. Their result shows here when they finish.</p>` : ""}
        <div class="ch-actions">
          <button type="button" class="ch-primary" id="chRematchBtn">Rematch</button>
          <button type="button" class="ghost" id="chResultShareBtn">Send the link</button>
          <button type="button" class="ghost" id="chRefreshBtn">Refresh</button>
          <button type="button" class="ghost" id="chBackBtn">Back to Daily</button>
        </div>
      </div>`);
    $("chRematchBtn").addEventListener("click", (e) => create({
      btn: e.currentTarget, seed: randomSeed(), n_rows: info.n_rows, n_cols: info.n_cols, note: "",
    }));
    $("chResultShareBtn").addEventListener("click", () => openSheet(info.code, ""));
    $("chRefreshBtn").addEventListener("click", showResult);
    $("chBackBtn").addEventListener("click", leave);
  }

  // Coming back to the tab (after sending the link) refreshes the results.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && active() && C.view === "result") showResult();
  });

  // ── Making a challenge ────────────────────────────────────────────────────
  function touched() {
    if (state.gameOver || state.lives < 3 || state.hints < 3) return true;
    for (const cell of state.cells.values()) if (cell.locked || cell.wrongAttempt) return true;
    return false;
  }

  async function create({ btn, seed, n_rows, n_cols, note }) {
    if (C.making) return;
    C.making = true;
    const label = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "Making a link…"; }
    try {
      let made = null;
      for (let tries = 0; !made; tries++) {
        try {
          made = await api("/challenge", { method: "POST", body: { seed, n_rows, n_cols } });
        } catch (e) {
          // The board couldn't be used (or the Draft expired): deal a fresh one.
          if ((e.status === 422 || e.status === 410) && tries < 2) {
            seed = randomSeed();
            note = NOTE_FRESH(n_rows, n_cols);
            continue;
          }
          throw e;
        }
      }
      openSheet(made.code, note);
    } catch (e) {
      setMessage(errText(e), "var(--err)");
    } finally {
      C.making = false;
      if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = label; }
    }
  }

  function createFromBoard(btn) {
    const b = state.board;
    if (!b || C.making) return;
    const seen = touched();
    create({
      btn, seed: seen ? randomSeed() : String(b.seed), n_rows: b.n_rows, n_cols: b.n_cols,
      note: seen ? NOTE_SEEN(b.n_rows, b.n_cols) : "",
    });
  }
  makeBtns.forEach((b) => b.addEventListener("click", () => createFromBoard(b)));

  // Shown on shuffled (number seed) and Draft boards, 3 to 9 squares a side.
  function syncMakeButtons() {
    const b = state.board;
    const ok = !!b && state.runtimeMode === "api" && !b.is_daily && !b.is_challenge
      && b.n_rows >= 3 && b.n_cols >= 3 && b.n_rows <= 9 && b.n_cols <= 9;
    const seed = String(b?.seed ?? "");
    if (makeBtns[0]) makeBtns[0].hidden = !(ok && /^\d{1,18}$/.test(seed));
    if (makeBtns[1]) makeBtns[1].hidden = !(ok && /^draft-/.test(seed));
  }
  new MutationObserver(syncMakeButtons).observe(boardWrap, { childList: true });
  syncMakeButtons();

  // ── The link sheet ────────────────────────────────────────────────────────
  const sheet = document.createElement("div");
  sheet.id = "chSheet";
  sheet.className = "ch-sheet";
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-modal", "true");
  sheet.setAttribute("aria-labelledby", "chSheetTitle");
  sheet.hidden = true;
  sheet.innerHTML = `
    <div class="ch-sheet-card">
      <button type="button" class="ch-x" id="chSheetClose" aria-label="Close">✕</button>
      <h2 class="ch-title" id="chSheetTitle">Challenge a friend</h2>
      <p class="ch-note" id="chSheetNote" hidden></p>
      <p class="ch-sub" id="chSheetSub"></p>
      <input type="text" class="ch-link" id="chLink" readonly aria-label="Challenge link" />
      <div class="ch-actions">
        <button type="button" class="ch-primary" id="chShareBtn">Share</button>
        <button type="button" class="ghost" id="chPlayBtn">Play my turn</button>
      </div>
      <p class="ch-msg" id="chSheetMsg" role="status" aria-live="polite"></p>
    </div>`;
  document.body.appendChild(sheet);
  let sheetCode = null;
  let msgTimer = 0;

  function sheetSay(text) {
    clearTimeout(msgTimer);
    $("chSheetMsg").textContent = text;
    if (text) msgTimer = setTimeout(() => { $("chSheetMsg").textContent = ""; }, 3000);
  }

  function openSheet(code, note) {
    sheetCode = code;
    const n = $("chSheetNote");
    n.textContent = note || "";
    n.hidden = !note;
    $("chSheetSub").textContent = "Send this link. You each get the same board, 3 lives and 3 hints, and see each other's results.";
    $("chLink").value = linkFor(code);
    $("chPlayBtn").hidden = active() && C.code === code && !C.ended;
    sheetSay("");
    sheet.hidden = false;
    $("chShareBtn").focus();
  }
  function closeSheet() { sheet.hidden = true; }

  async function copyText(text) {
    if (window.PDD_SHARE?.copy) return window.PDD_SHARE.copy(text);
    try { await navigator.clipboard.writeText(text); return true; } catch (_) { return false; }
  }

  $("chShareBtn").addEventListener("click", async () => {
    const url = $("chLink").value;
    if (navigator.share) {
      try {
        await navigator.share({ title: "Route 81 challenge", text: "Can you beat me on this Route 81 board?", url });
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return;      // closed the share sheet
      }
    }
    sheetSay((await copyText(url)) ? "Link copied" : "Couldn't copy. Press and hold the link to copy it.");
  });
  $("chLink").addEventListener("focus", (e) => e.target.select());
  $("chPlayBtn").addEventListener("click", () => { const c = sheetCode; closeSheet(); open(c); });
  $("chSheetClose").addEventListener("click", closeSheet);
  sheet.addEventListener("click", (e) => { if (e.target === sheet) closeSheet(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !sheet.hidden) closeSheet(); });

  // ── Context bar buttons ───────────────────────────────────────────────────
  endBtn.addEventListener("click", endTurn);
  $("chLeaveBtn")?.addEventListener("click", leave);

  function active() { return C.on && !!state.board?.is_challenge; }
  function reload() { if (C.on) play(); }

  window.PDD_CHALLENGE = { active, ended, reload, exit, open, openSheet };

  // A challenge link: show it straight away (before the welcome card).
  const want = new URLSearchParams(location.search).get("c");
  if (want !== null) open(want);
})();
