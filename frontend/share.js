/* ============================================================================
   share.js — spoiler-free Share button for the Daily Board
   ----------------------------------------------------------------------------
   Once today's Daily ends (filled, out of lives, or ended early with Stats),
   a Share button appears under the result banner. It shares:

     route 81 · Daily 2026-12-27
     54/81
     🟩🟩⬛🟨...   (9 rows, in the order the board is shown)
     https://route81.app/?utm_source=share&utm_medium=social

   🟩 correct, 🟨 filled with a hint, ⬛ empty. No Pokémon names, sprites or
   categories, so it never spoils the board for anyone.

   Uses the phone's share sheet (navigator.share) when there is one; if not,
   or if sharing fails, the text is copied and "Copied" shows. Closing the
   share sheet does nothing.

   Loads after app.js and uses its globals: state, getCellId. app.js and
   stats.js call PDD_SHARE.sync() whenever the board's state changes.
   ============================================================================ */
(function () {
  "use strict";

  if (typeof state === "undefined") return;

  const SHARE_URL = "https://route81.app/?utm_source=share&utm_medium=social";
  const row = document.getElementById("shareRow");
  const btn = document.getElementById("shareBtn");
  const msg = document.getElementById("shareMsg");
  if (!row || !btn) return;

  let msgTimer = 0;

  function isDaily() {
    return !!state.board?.is_daily && state.runtimeMode === "api";
  }

  // Shown only on a Daily that's over (not while a revive is on offer).
  function sync() {
    const show = isDaily() && !!state.gameOver && !state.revivePending;
    row.hidden = !show;
    if (!show) say("");
  }

  function buildText() {
    const b = state.board;
    let correct = 0;
    const lines = [];
    for (let i = 0; i < b.n_rows; i++) {
      let line = "";
      for (let j = 0; j < b.n_cols; j++) {
        const cell = state.cells.get(getCellId(i, j));
        if (cell && cell.locked) {
          correct++;
          line += cell.isHint ? "🟨" : "🟩";
        } else {
          line += "⬛";
        }
      }
      lines.push(line);
    }
    return [
      `route 81 · Daily ${b.seed}`,
      `${correct}/${b.n_rows * b.n_cols}`,
      lines.join("\n"),
      SHARE_URL,
    ].join("\n");
  }

  function say(text) {
    clearTimeout(msgTimer);
    if (!msg) return;
    msg.textContent = text;
    if (text) msgTimer = setTimeout(() => { msg.textContent = ""; }, 2500);
  }

  // Older browsers and plain-http pages have no navigator.clipboard.
  function copyFallback(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.left = "0";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (_) { ok = false; }
    ta.remove();
    return ok;
  }

  async function copy(text) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) { /* fall through */ }
    return copyFallback(text);
  }

  async function share() {
    if (!isDaily() || !state.gameOver) return;
    const text = buildText();
    if (navigator.share) {
      try {
        await navigator.share({ text });
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return;   // closed the share sheet
        // anything else: copy instead
      }
    }
    say((await copy(text)) ? "Copied" : "Couldn't copy");
  }

  btn.addEventListener("click", share);

  // copy() is reused by challenge.js for the challenge link.
  window.PDD_SHARE = { sync, buildText, copy };
  sync();
})();
