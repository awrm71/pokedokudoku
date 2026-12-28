// Challenge a friend, finishing touches (FEATURES.md step 2b):
// • no empty bordered strip (the empty board frame) under the start card or
//   the bad-link card, at phone and desktop sizes;
// • losing all three lives ends the turn with a result and a stopped clock;
// • Rematch makes a new link and a new board of the same size.
// The Daily is unchanged afterwards.
const T = { timeout: 45000 };
// Opening a bad link on purpose logs a failed request; that one is expected.
const real = (errors) => errors.filter((e) => !/Failed to load resource|status of 404/i.test(e));
const CODE_LINK = /\/\?c=([A-HJ-KMNP-Z2-9]{8})$/;
// Common Pokémon to guess with. Most fit no given square; if one does, the
// square fills and the next guess goes to another square.
const GUESSES = ["Magikarp", "Caterpie", "Weedle", "Metapod", "Kakuna", "Zubat", "Geodude", "Psyduck",
  "Ditto", "Snorlax", "Pidgey", "Rattata", "Unown", "Wobbuffet", "Sunkern", "Bidoof", "Wurmple", "Patrat"];
const rx = (s) => new RegExp(`^${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);

async function makeChallenge(req, base) {
  const headers = { "X-Client-Id": `loss-maker-${Math.random().toString(36).slice(2, 10)}` };
  for (let t = 0; t < 6; t++) {
    const seed = String(100000 + Math.floor(Math.random() * 900000000));
    const r = await req.post(`${base}/challenge`, { headers, data: { seed, n_rows: 3, n_cols: 3 } });
    if (r.ok()) return (await r.json()).code;
  }
  throw new Error("couldn't make a 3x3 challenge");
}

async function serverState(page) {
  return page.evaluate(async () => {
    const h = { "X-Client-Id": localStorage.getItem("route81_client_id") };
    const [d, s] = await Promise.all([fetch("/pokedex", { headers: h }), fetch("/daily/state", { headers: h })]);
    return JSON.stringify([await d.json(), await s.json()]);
  });
}

const spent = (page) => page.locator("#livesDisplay .pip-life.spent").count();
const rulesOf = (page) => page.evaluate(() =>
  JSON.stringify([[...state.board.row_rule_ids].sort(), [...state.board.col_rule_ids].sort()]));

async function noStrip(page, where) {
  return [!(await page.locator("#boardWrap").isVisible()), `empty board frame shows under the ${where}`];
}

// Guess until all three lives are gone. Returns how many guesses it took.
async function loseAllLives(page) {
  let g = 0;
  while ((await spent(page)) < 3) {
    if (g >= GUESSES.length) throw new Error("ran out of guesses before losing three lives");
    const name = GUESSES[g++];
    if (!(await page.locator("#cellModal.open").isVisible())) {
      await page.locator("#boardWrap .cell:not(.locked)").first().click();
      await page.locator("#cellModal.open").waitFor(T);
    }
    const id = await page.locator("#boardWrap .cell.active, #boardWrap .cell:not(.locked)").first().getAttribute("data-cell-id");
    const before = await spent(page);
    await page.locator("#modalInput").fill(name);
    const sug = page.locator("#modalSuggestions .modal-suggestion-btn:not(.used)")
      .filter({ has: page.locator("span", { hasText: rx(name) }) }).first();
    try { await sug.click({ timeout: 8000 }); } catch (_) { continue; }   // not in the data or already used
    await page.locator("#modalOk").click();
    await page.waitForFunction(([cid, n]) =>
      document.querySelectorAll("#livesDisplay .pip-life.spent").length > n
      || !!document.querySelector(`#boardWrap .cell.locked[data-cell-id="${cid}"]`), [id, before], T);
  }
  return g;
}

export default async function ({ base, open, shot, check }) {
  const L = await open("phone");
  try {
    const code = await makeChallenge(L.page.request, base);
    const link = `${base}/?c=${code}`;

    // ── Start card: no empty strip under it ──
    await L.page.goto(link);
    await L.page.locator('#chView[data-state="intro"]').waitFor(T);
    check(...(await noStrip(L.page, "start card (phone)")));
    check(/3×3/.test(await L.page.locator("#chIntroSize").innerText()), "intro doesn't say 3×3");
    await shot(L.page, "challenge-intro-nostrip-phone");
    const dailyBefore = await serverState(L.page);

    // ── Lose all three lives ──
    await L.page.locator("#chStartBtn").click();
    await L.page.locator("#boardWrap .cell").nth(8).waitFor(T);
    check(await L.page.locator("#boardWrap").isVisible(), "board hidden while playing");
    const oldRules = await rulesOf(L.page);
    await loseAllLives(L.page);
    await L.page.locator('#chView[data-state="result"] #chResultCards .ch-card').first().waitFor(T);
    const mine = await L.page.locator("#chResultCards .ch-card.you dd").allTextContents();
    check(mine.length === 4 && mine[2].trim() === "0", `result doesn't show 0 lives left: ${mine.join(", ")}`);
    check(!/^9\//.test(mine[0] || ""), `a lost run shows a full board: ${mine[0]}`);
    check(await L.page.locator("#chWaiting").isVisible(), "no 'Waiting for your friend' when alone");
    check(!(await L.page.locator("#chEndBtn").isVisible()), "'End my turn' still shows after losing");
    const t1 = await L.page.locator("#chClock").innerText();
    await L.page.waitForTimeout(2200);          // longer than one tick of a running clock
    check(t1 === await L.page.locator("#chClock").innerText(), "clock kept running after the loss");
    await shot(L.page, "challenge-loss-phone");

    // A reload after the loss comes back to the same result, not a new run.
    await L.page.reload();
    await L.page.locator('#chView[data-state="result"] #chResultCards .ch-card.you').waitFor(T);
    check((await spent(L.page)) === 3, "lives came back after a reload");

    // ── Rematch: a new link, a new board, same size ──
    await L.page.locator("#chRematchBtn").click();
    await L.page.locator("#chSheet").waitFor({ state: "visible", ...T });
    const newLink = await L.page.locator("#chLink").inputValue();
    const m = CODE_LINK.exec(newLink);
    check(!!m, `bad rematch link: ${newLink}`);
    check(m && m[1] !== code, "Rematch reused the old link");
    await shot(L.page, "challenge-rematch-sheet-phone");
    await L.page.locator("#chPlayBtn").click();
    await L.page.locator('#chView[data-state="intro"]').waitFor(T);
    check(/3×3/.test(await L.page.locator("#chIntroSize").innerText()), "Rematch changed the board size");
    check(...(await noStrip(L.page, "rematch start card (phone)")));
    check(L.page.url().endsWith(`?c=${m && m[1]}`), `address isn't the new link: ${L.page.url()}`);
    await L.page.locator("#chStartBtn").click();
    await L.page.locator("#boardWrap .cell").nth(8).waitFor(T);
    check((await L.page.locator("#boardWrap .cell").count()) === 9, "rematch board isn't 3×3");
    check((await spent(L.page)) === 0, "rematch didn't start with 3 lives");
    check((await rulesOf(L.page)) !== oldRules, "Rematch dealt the same board again");

    // Leaving returns to the Daily, unchanged.
    await L.page.locator("#chLeaveBtn").click();
    await L.page.locator("#chView").waitFor({ state: "hidden", ...T });
    await L.page.locator("#boardWrap .cell").first().waitFor(T);
    check((await serverState(L.page)) === dailyBefore, "Pokédex or Daily changed");
    check(!real(L.errors).length, real(L.errors).join(" | "));
  } finally { await L.close(); }

  // ── Bad-link card: no empty strip under it, at both sizes ──
  for (const size of ["phone", "desktop"]) {
    const s = await open(size);
    try {
      await s.page.goto(`${base}/?c=ZZZZZZZZ`);
      await s.page.locator('#chView[data-state="error"]').waitFor(T);
      check(...(await noStrip(s.page, `bad-link card (${size})`)));
      await shot(s.page, `challenge-bad-link-nostrip-${size}`);
      check(!real(s.errors).length, real(s.errors).join(" | "));
    } finally { await s.close(); }
  }
}
