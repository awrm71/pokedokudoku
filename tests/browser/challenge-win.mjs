// Challenge a friend, a real win (FEATURES.md step 2b). A 3x3 challenge;
// valid answers are found through /hint by other visitors with their own runs
// (they never finish, so they never show in the results). Then two visitors,
// A (desktop) and B (phone), type every answer into the page until all nine
// squares are filled. Both see 9/9 for both, A (faster, same hints and lives)
// is marked as leader, and the clock stops. The Daily is unchanged.
const T = { timeout: 45000 };
const real = (errors) => errors.filter((e) => !/Failed to load resource|status of 404/i.test(e));
const CELLS = [];
for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) CELLS.push(`${i},${j}`);

const rx = (s) => new RegExp(`^${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
const secs = (t) => String(t).trim().split(":").reduce((a, p) => a * 60 + Number(p), 0);

async function makeChallenge(req, base) {
  const headers = { "X-Client-Id": `win-maker-${Math.random().toString(36).slice(2, 10)}` };
  for (let t = 0; t < 6; t++) {
    const seed = String(100000 + Math.floor(Math.random() * 900000000));
    const r = await req.post(`${base}/challenge`, { headers, data: { seed, n_rows: 3, n_cols: 3 } });
    if (r.ok()) return (await r.json()).code;
  }
  throw new Error("couldn't make a 3x3 challenge");
}

// Every square gets a different Pokémon (a bipartite matching), or null.
function match(cands) {
  const owner = new Map();
  const aug = (c, seen) => {
    for (const k of cands[c].keys()) {
      if (seen.has(k)) continue;
      seen.add(k);
      if (!owner.has(k) || aug(owner.get(k), seen)) { owner.set(k, c); return true; }
    }
    return false;
  };
  for (const c of CELLS) if (!aug(c, new Set())) return null;
  const out = {};
  for (const [k, c] of owner) out[c] = cands[c].get(k);
  return out;
}

// Helpers start their own run and spend their 3 hints on the squares with
// the fewest answers so far, until nine different answers are known.
async function findAnswers(req, base, code) {
  const cands = Object.fromEntries(CELLS.map((c) => [c, new Map()]));
  for (let h = 0; h < 30; h++) {
    const headers = { "X-Client-Id": `win-helper-${h}-${Math.random().toString(36).slice(2, 8)}` };
    const s = await req.post(`${base}/challenge/${code}/start`, { headers });
    if (!s.ok()) throw new Error(`helper couldn't start (${s.status()})`);
    for (const c of [...CELLS].sort((a, b) => cands[a].size - cands[b].size).slice(0, 3)) {
      const [i, j] = c.split(",");
      const r = await req.get(`${base}/hint?seed=vs-${code}&n_rows=3&n_cols=3&row_i=${i}&col_j=${j}`, { headers });
      if (!r.ok()) throw new Error(`helper hint failed (${r.status()})`);
      const k = await r.json();
      cands[c].set(k.key, k.display_name);
    }
    const sol = match(cands);
    if (sol) return sol;
  }
  throw new Error("couldn't find nine different answers through /hint");
}

async function serverState(page) {
  return page.evaluate(async () => {
    const h = { "X-Client-Id": localStorage.getItem("route81_client_id") };
    const [d, s] = await Promise.all([fetch("/pokedex", { headers: h }), fetch("/daily/state", { headers: h })]);
    return JSON.stringify([await d.json(), await s.json()]);
  });
}

// Server square "r,c" → the page's square (the page shuffles the display order).
async function cellIds(page) {
  const p = await page.evaluate(() => ({ r: state.board.rowPerm, c: state.board.colPerm }));
  return (key) => {
    const [r, c] = key.split(",").map(Number);
    return `${p.r.indexOf(r)}:${p.c.indexOf(c)}`;
  };
}

// Type the name, tap the exact suggestion, press OK, wait for the square to lock.
async function answer(page, cellId, name) {
  await page.locator(`#boardWrap .cell[data-cell-id="${cellId}"]`).click();
  await page.locator("#cellModal.open").waitFor(T);
  await page.locator("#modalInput").fill(name);
  await page.locator("#modalSuggestions .modal-suggestion-btn:not(.used)")
    .filter({ has: page.locator("span", { hasText: rx(name) }) }).first().click(T);
  await page.locator("#modalOk").click();
  await page.locator(`#boardWrap .cell.locked[data-cell-id="${cellId}"]`).waitFor(T);
}

async function startFromLink(page, link) {
  await page.goto(link);
  await page.locator('#chView[data-state="intro"]').waitFor(T);
  await page.locator("#chStartBtn").click();
  await page.locator("#boardWrap .cell").nth(8).waitFor(T);
}

// Every result card's [squares, hints, lives, time], leader first.
const cards = (page) => page.locator("#chResultCards .ch-card").evaluateAll((els) =>
  els.map((el) => ({ dd: [...el.querySelectorAll("dd")].map((d) => d.textContent.trim()),
    lead: el.classList.contains("lead"), you: el.classList.contains("you") })));

async function clockStopped(page, what) {
  const t1 = await page.locator("#chClock").innerText();
  await page.waitForTimeout(2200);            // longer than one tick of a running clock
  const t2 = await page.locator("#chClock").innerText();
  return [t1 === t2, `${what}: the clock kept running (${t1} → ${t2})`];
}

export default async function ({ base, open, shot, check }) {
  const A = await open("desktop");
  const B = await open("phone");
  try {
    const code = await makeChallenge(A.page.request, base);
    const link = `${base}/?c=${code}`;
    const sol = await findAnswers(A.page.request, base, code);

    // ── A plays first and fills all nine ──
    await startFromLink(A.page, link);
    const dailyBefore = await serverState(A.page);
    const idA = await cellIds(A.page);
    for (const c of CELLS) await answer(A.page, idA(c), sol[c]);
    await A.page.locator('#chView[data-state="result"] #chResultCards .ch-card').first().waitFor(T);
    let a = await cards(A.page);
    check(a.length === 1 && a[0].dd[0] === "9/9" && a[0].you, `A's own result isn't 9/9: ${JSON.stringify(a)}`);
    check(await A.page.locator("#chWaiting").isVisible(), "no 'Waiting for your friend' when alone");
    check(...(await clockStopped(A.page, "A")));
    const aSec = await A.page.evaluate(async (c) => {
      const h = { "X-Client-Id": localStorage.getItem("route81_client_id") };
      const info = await (await fetch(`/challenge/${c}`, { headers: h })).json();
      return info.results.find((r) => r.you).seconds;
    }, code);
    check(typeof aSec === "number" && aSec > 0, `A has no time: ${aSec}`);
    await shot(A.page, "challenge-win-alone-desktop");

    // ── B plays the same board on a phone, and is slower ──
    await startFromLink(B.page, link);
    const idB = await cellIds(B.page);
    for (const c of CELLS.slice(0, 8)) await answer(B.page, idB(c), sol[c]);
    await B.page.waitForFunction((min) => {
      const t = document.getElementById("chClock").textContent.trim().split(":").map(Number);
      return t.reduce((x, p) => x * 60 + p, 0) >= min;
    }, Math.ceil(aSec) + 2, { timeout: 60000 });
    await answer(B.page, idB(CELLS[8]), sol[CELLS[8]]);
    await B.page.locator('#chView[data-state="result"] #chResultCards .ch-card').nth(1).waitFor(T);
    const b = await cards(B.page);
    check(b.length === 2, `B doesn't see both results: ${JSON.stringify(b)}`);
    check(b.every((r) => r.dd[0] === "9/9" && r.dd[1] === "0" && r.dd[2] === "3"),
      `not both 9/9 with no hints and 3 lives: ${JSON.stringify(b)}`);
    check(b[0].lead && !b[0].you && !b[1].lead && b[1].you, `the faster player (A) isn't the leader on B's page: ${JSON.stringify(b)}`);
    check(secs(b[0].dd[3]) <= secs(b[1].dd[3]), `leader is slower: ${JSON.stringify(b)}`);
    check(!(await B.page.locator("#chWaiting").count()), "still 'Waiting for your friend' with two results");
    check(...(await clockStopped(B.page, "B")));
    await shot(B.page, "challenge-win-result-phone");

    // A comes back: both results, A marked as leader.
    await A.page.locator("#chRefreshBtn").click();
    await A.page.locator("#chResultCards .ch-card").nth(1).waitFor(T);
    a = await cards(A.page);
    check(a.length === 2 && a.every((r) => r.dd[0] === "9/9"), `A doesn't see 9/9 twice: ${JSON.stringify(a)}`);
    check(a[0].lead && a[0].you && (await A.page.locator(".ch-card.lead").count()) === 1, `A isn't marked as leader: ${JSON.stringify(a)}`);
    await shot(A.page, "challenge-win-result-desktop");

    // Back to the Daily: nothing about it changed.
    await A.page.locator("#chBackBtn").click();
    await A.page.locator("#chView").waitFor({ state: "hidden", ...T });
    await A.page.locator("#boardWrap .cell").first().waitFor(T);
    check((await serverState(A.page)) === dailyBefore, "Pokédex or Daily changed");

    check(!real(A.errors).length, real(A.errors).join(" | "));
    check(!real(B.errors).length, real(B.errors).join(" | "));
  } finally {
    await A.close();
    await B.close();
  }
}
