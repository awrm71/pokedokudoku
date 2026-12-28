/* ============================================================================
   guess.js — Guess the Pokémon, once a day (FEATURES.md step 6). Page:
   guess.html. Server: guess_api.py. The server keeps the guesses and the
   answer; this file only shows them, so a reload can't give more guesses.
   ============================================================================ */
(function () {
  "use strict";

  const CDN = "https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon";
  const CLIENT_ID_KEY = "route81_client_id";       // the same id as the boards
  const $ = (id) => document.getElementById(id);
  const FIELDS = ["Type 1", "Type 2", "Gen", "Height", "Weight"];
  const WORD = { match: "Right", elsewhere: "Other slot", miss: "No", higher: "Higher", lower: "Lower", unknown: "No data" };
  const MARK = { match: "✓", elsewhere: "↔", miss: "✕", higher: "▲", lower: "▼", unknown: "?" };
  const EMOJI = { match: "🟩", elsewhere: "🟨", miss: "⬛", higher: "🔼", lower: "🔽", unknown: "⬜" };

  let memId = null;
  function clientId() {
    let id = null;
    try { id = localStorage.getItem(CLIENT_ID_KEY); } catch (_) { /* storage blocked */ }
    if (!id) {
      id = memId || (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
      memId = id;
      try { localStorage.setItem(CLIENT_ID_KEY, id); } catch (_) { /* storage blocked: this visit only */ }
    }
    return id;
  }

  async function api(path, body) {
    const opts = { headers: { "X-Client-Id": clientId() } };
    if (body !== undefined) {
      opts.method = "POST";
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    let res;
    try { res = await fetch(path, opts); } catch (_) {
      throw new Error("Couldn't reach Route 81. Check your connection and try again. Your guesses so far are safe.");
    }
    if (!res.ok) {
      let detail = null;
      try { detail = (await res.json()).detail; } catch (_) { /* not JSON */ }
      throw new Error(typeof detail === "string" ? detail : `Something went wrong (${res.status}). Try again.`);
    }
    return res.json();
  }

  function sprite(id) {
    const img = document.createElement("img");
    img.alt = "";
    img.decoding = "async";
    img.className = "gs-sprite";
    if (id) img.src = `${CDN}/${id}.png`;
    img.onerror = () => { img.onerror = null; img.style.visibility = "hidden"; };
    return img;
  }

  const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : "None");
  function valueText(c) {
    if (c.field === "type1" || c.field === "type2") return cap(c.value);
    if (c.value === null || c.value === undefined) return "?";
    if (c.field === "gen") return `Gen ${c.value}`;
    if (c.field === "height") return `${c.value} m`;
    return `${c.value} kg`;
  }

  let S = null;            // the last state from the server
  let busy = false;

  function showMsg(text) {
    const m = $("guessMsg");
    m.textContent = text || "";
    m.hidden = !text;
  }

  function render() {
    if (!S) return;
    const left = S.guesses_left;
    $("guessLeft").textContent = S.finished ? `${S.guesses.length} / ${S.max_guesses} used`
      : `${left} guess${left === 1 ? "" : "es"} left`;
    $("guessChip").textContent = `Guess · ${prettyDay(S.day)}`;
    const list = $("guessList");
    list.replaceChildren(...S.guesses.slice().reverse().map(row));
    $("guessAsk").hidden = S.finished;
    $("guessInput").disabled = S.finished;
    const end = $("guessEnd");
    end.hidden = !S.finished;
    if (S.finished && S.answer) {
      $("guessEndImg").src = `${CDN}/${S.answer.pokemon_id}.png`;
      $("guessEndImg").alt = S.answer.display_name;
      $("guessEndTitle").textContent = S.won ? `You got it: ${S.answer.display_name}` : `It was ${S.answer.display_name}`;
      $("guessEndSub").textContent = S.won ? `In ${S.guesses.length} of ${S.max_guesses} guesses.` : "Out of guesses. A new one comes tomorrow.";
      tick();
    }
  }

  function row(g) {
    const li = document.createElement("li");
    li.className = "gs-row" + (g.correct ? " gs-win" : "");
    li.dataset.key = g.key;
    const who = document.createElement("div");
    who.className = "gs-who";
    const name = document.createElement("span");
    name.className = "gs-name";
    name.textContent = g.display_name;
    who.append(sprite(g.pokemon_id), name);
    const cells = document.createElement("div");
    cells.className = "gs-cells";
    g.clues.forEach((c, i) => {
      const d = document.createElement("div");
      d.className = `gs-cell r-${c.result}`;
      d.dataset.field = c.field;
      d.dataset.result = c.result;
      d.setAttribute("aria-label", `${FIELDS[i]}: ${valueText(c)}, ${WORD[c.result]}`);
      const lab = document.createElement("span"); lab.className = "gs-lab"; lab.textContent = FIELDS[i];
      const v = document.createElement("span"); v.className = "gs-val"; v.textContent = valueText(c);
      const w = document.createElement("span"); w.className = "gs-word"; w.textContent = `${MARK[c.result]} ${WORD[c.result]}`;
      d.append(lab, v, w);
      cells.append(d);
    });
    li.append(who, cells);
    return li;
  }

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function prettyDay(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
    return m ? `${MONTHS[+m[2] - 1]} ${+m[3]}` : "";
  }

  // ── Countdown to the next Pokémon ─────────────────────────────────────────
  let endAt = 0, timer = 0;
  function tick() {
    if (!S) return;
    if (!endAt) endAt = Date.now() + S.next_in * 1000;
    const s = Math.max(0, Math.round((endAt - Date.now()) / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    $("guessNext").textContent = s ? `Next Pokémon in ${h}h ${String(m).padStart(2, "0")}m` : "A new Pokémon is ready: reload the page.";
    clearTimeout(timer);
    if (s) timer = setTimeout(tick, 30000);
  }

  // ── Loading and guessing ──────────────────────────────────────────────────
  async function load() {
    try {
      S = await api("/guess/today");
      endAt = 0;
      showMsg("");
      render();
    } catch (e) {
      showMsg(e.message);
      const retry = document.createElement("button");
      retry.type = "button"; retry.className = "gs-btn gs-retry"; retry.textContent = "Try again";
      retry.addEventListener("click", load);
      $("guessMsg").append(" ", retry);
    }
  }

  async function submit(key) {
    if (busy || !S || S.finished) return;
    busy = true;
    $("guessInput").disabled = true;
    try {
      const out = await api("/guess", { pokemon_key: key });
      if (S && out.day !== S.day) endAt = 0;
      S = out;
      showMsg(out.status === "repeat" ? "You already guessed that one. It didn't cost a guess." : "");
      $("guessInput").value = "";
      clearSuggest();
      render();
    } catch (e) {
      showMsg(e.message);
    } finally {
      busy = false;
      if (S && !S.finished) { $("guessInput").disabled = false; $("guessInput").focus(); }
    }
  }

  // ── Name box: the same suggestion search as the boards ───────────────────
  let seq = 0, debounce = 0, options = [];
  function clearSuggest() { options = []; $("guessSuggest").replaceChildren(); }
  async function suggest(text) {
    const mine = ++seq;
    if (!text.trim()) { clearSuggest(); return; }
    let list = [];
    try { list = await api(`/pokemon/suggest?limit=8&prefix=${encodeURIComponent(text.trim())}`); } catch (_) { list = []; }
    if (mine !== seq) return;                        // a newer search is under way
    const tried = new Set((S?.guesses || []).map((g) => g.key));
    options = list.filter((m) => !tried.has(m.key));
    $("guessSuggest").replaceChildren(...options.map((m) => {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button"; b.className = "gs-opt"; b.dataset.key = m.key; b.setAttribute("role", "option");
      const n = document.createElement("span"); n.textContent = m.display_name;
      b.append(sprite(m.pokemon_id), n);
      b.addEventListener("click", () => submit(m.key));
      li.append(b);
      return li;
    }));
  }

  $("guessInput").addEventListener("input", (e) => {
    clearTimeout(debounce);
    debounce = setTimeout(() => suggest(e.target.value), 120);
  });
  $("guessInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && options.length) { e.preventDefault(); submit(options[0].key); }
  });

  // ── Share: spoiler-free (no names, just the clue marks) ──────────────────
  function shareText() {
    const n = S.won ? `${S.guesses.length}/${S.max_guesses}` : `X/${S.max_guesses}`;
    const lines = S.guesses.map((g) => g.clues.map((c) => EMOJI[c.result]).join(""));
    return `Route 81 Guess · ${prettyDay(S.day)} · ${n}\n${lines.join("\n")}\n${location.origin}/guess.html`;
  }
  $("guessShare").addEventListener("click", async () => {
    if (!S || !S.finished) return;
    const text = shareText();
    try {
      if (navigator.share && matchMedia("(pointer: coarse)").matches) { await navigator.share({ text }); return; }
    } catch (e) { if (e && e.name === "AbortError") return; }
    try { await navigator.clipboard.writeText(text); showMsg("Copied. Paste it anywhere."); }
    catch (_) { showMsg(text); }
  });

  // ── How to play ───────────────────────────────────────────────────────────
  const how = $("guessHow");
  const openHow = () => { if (how.showModal) how.showModal(); else how.setAttribute("open", ""); };
  $("guessHowBtn").addEventListener("click", openHow);
  how.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => how.close()));
  how.addEventListener("click", (e) => { if (e.target === how) how.close(); });

  // Back to the tab after midnight or from another tab: show the latest.
  document.addEventListener("visibilitychange", () => { if (!document.hidden && !busy) load(); });

  window.PDD_GUESS = { state: () => S, shareText: () => (S && S.finished ? shareText() : "") };
  load();
})();
