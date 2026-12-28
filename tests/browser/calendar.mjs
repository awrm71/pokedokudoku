// Calendar of past boards (FEATURES.md step 3). At 390 px (phone) and
// 1280 px (desktop): open the calendar from the Daily bar, check no future day
// can be picked, change month, open yesterday's board (double tap), answer two
// squares, reload halfway (they come back), then play to the end by losing all
// three lives. The calendar shows the day as finished, and the Pokédex,
// shinies, streak, daily stats and today's Daily are all unchanged.
// Also: the day changing at midnight, a future link, and blocked storage.
const T = { timeout: 45000 };
const real = (errors) => errors.filter((e) => !/Failed to load resource|status of 404/i.test(e));
const rx = (s) => new RegExp(`^${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
const WRONG = ["Magikarp", "Shuckle", "Smeargle", "Ditto", "Unown", "Delibird", "Luvdisc", "Spinda", "Pachirisu", "Furfrou"];

async function closeWelcome(page) {
  const dlg = page.locator("#howToDialog");
  try { await dlg.waitFor({ state: "visible", timeout: 2500 }); } catch (_) { return; }
  await dlg.locator("[data-close]").click();
  await dlg.waitFor({ state: "hidden" });
}

async function serverState(page) {
  return page.evaluate(async () => {
    const h = { "X-Client-Id": localStorage.getItem("route81_client_id") };
    const [d, s] = await Promise.all([fetch("/pokedex", { headers: h }), fetch("/daily/state", { headers: h })]);
    return JSON.stringify([await d.json(), await s.json()]);
  });
}

// Type a name, tap its suggestion, press OK. Returns "ok" or "err".
async function tryName(page, cellId, name) {
  if (!(await page.locator("#cellModal.open").count())) {
    await page.locator(`#boardWrap .cell[data-cell-id="${cellId}"]`).click();
    await page.locator("#cellModal.open").waitFor(T);
  }
  await page.locator("#modalInput").fill(name);
  await page.locator("#modalSuggestions .modal-suggestion-btn:not(.used)")
    .filter({ has: page.locator("span", { hasText: rx(name) }) }).first().click(T);
  await page.locator("#modalOk").click();
  const ok = page.locator(`#boardWrap .cell.locked[data-cell-id="${cellId}"]`);
  const err = page.locator("#modalStatus.err");
  await ok.or(err).first().waitFor(T);
  return (await ok.count()) ? "ok" : "err";
}

// A real answer for the page's square, found through /hint (past boards have no server limit).
async function answerFor(page, cellId) {
  return page.evaluate(async (id) => {
    const [i, j] = id.split(":").map(Number);
    const b = state.board;
    const used = [...state.cells.values()].filter((c) => c.key).map((c) => c.key).join(",");
    const r = await fetch(`/hint?seed=${b.seed}&n_rows=${b.n_rows}&n_cols=${b.n_cols}&row_i=${b.rowPerm[i]}&col_j=${b.colPerm[j]}&used_keys=${used}`);
    return (await r.json()).display_name;
  }, cellId);
}

export default async function ({ base, open, shot, check, sizes }) {
  for (const size of sizes) {
    const s = await open(size);
    const page = s.page;
    try {
      if (size !== "phone") await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(base + "/");
      await closeWelcome(page);
      await page.locator("#boardWrap .cell").first().waitFor(T);
      const range = await page.evaluate(async () => (await fetch("/boards/past")).json());
      const day = range.last;
      check(!!day, "no past board to play");

      // What must not change: Pokédex, shinies, streak, saved Daily, and the Daily on screen.
      const before = await serverState(page);
      const dailyProgress = await page.locator("#progressText").textContent();

      // ── Open the calendar ──
      await page.locator("#ctxCalendarBtn").click();
      await page.locator("#calSheet .cal-day").first().waitFor(T);
      const future = await page.evaluate((today) => [...document.querySelectorAll("#calSheet .cal-day")]
        .filter((b) => b.dataset.day > today && !b.disabled).length, range.today);
      check(future === 0, "a future day can be picked");
      const early = await page.evaluate((first) => [...document.querySelectorAll("#calSheet .cal-day")]
        .filter((b) => b.dataset.day < first && !b.disabled).length, range.first);
      check(early === 0, "a day before the first board can be picked");
      if (range.today.slice(0, 7) === day.slice(0, 7)) {
        check(await page.locator(`#calSheet .cal-day[data-day="${range.today}"][data-status="today"]`).count() === 1, "today isn't marked");
      }
      await shot(page, `calendar-${size}`);

      // ── Change month and back ──
      // One month sheet only (an earlier run failed with two #calMonth).
      const months = await page.locator("#calMonth").count();
      check(months === 1, `page has ${months} elements with id calMonth, expected 1`);
      check(await page.locator("#calSheet").count() === 1, "more than one calendar sheet on the page");
      const month = await page.locator("#calMonth").textContent();
      const back = (await page.locator("#calPrev").isDisabled()) ? ["#calNext", "#calPrev"] : ["#calPrev", "#calNext"];
      await page.locator(back[0]).click();
      check((await page.locator("#calMonth").textContent()) !== month, "month didn't change");
      await page.locator(back[1]).click();
      check((await page.locator("#calMonth").textContent()) === month, "month didn't come back");

      // ── Play yesterday's board (double tap opens it once) ──
      await page.locator(`#calSheet .cal-day[data-day="${day}"]`).dblclick();
      await page.locator("#calSheet").waitFor({ state: "hidden", ...T });
      await page.waitForFunction((d) => state.board?.seed === d && document.querySelectorAll("#boardWrap .cell").length === 81, day, T);
      check(await page.locator("#calNote").isVisible(), "the doesn't-count line isn't shown");
      check(/Past board/.test(await page.locator('.ctx-panel[data-ctx="calendar"] .board-chip').textContent()), "chip doesn't show a past board");
      check(new URL(page.url()).searchParams.get("day") === day, "address doesn't hold the day");

      // Phones show one row at a time (mobile.js, row 1 first), so stay in row 1.
      const cells = ["0:0", "0:1"];
      for (const id of cells) {
        check(await tryName(page, id, await answerFor(page, id)) === "ok", `answer for ${id} was refused`);
      }
      check(!(await page.locator("#boardWrap .cell.shiny").count()), "a shiny showed on a past board");
      await shot(page, `calendar-board-${size}`);

      // ── Reload halfway ──
      await page.reload();
      await page.waitForFunction((d) => state.board?.seed === d && document.querySelectorAll("#boardWrap .cell.locked").length >= 2, day, T);
      check((await page.locator("#progressText").textContent()).startsWith("2 /"), "progress wasn't restored after reload");

      // ── To the end: lose all three lives ──
      let wrong = 0;
      for (let n = 0, cell = 2; wrong < 3 && n < WRONG.length; n++) {
        const id = `0:${cell}`;
        const r = await tryName(page, id, WRONG[n]);
        if (r === "err") wrong++;
        else cell++;
      }
      check(wrong === 3, "couldn't lose three lives");
      await page.locator("#gameOverBanner.visible").waitFor(T);
      await page.locator("#cellModal.open").waitFor({ state: "hidden", ...T });

      await page.locator("#calPickBtn").click();
      await page.locator(`#calSheet .cal-day[data-day="${day}"][data-status="finished"]`).waitFor(T);
      await shot(page, `calendar-finished-${size}`);
      await page.keyboard.press("Escape");

      // ── Back to the Daily: exactly as it was ──
      await page.locator("#calLeaveBtn").click();
      await page.waitForFunction(() => state.board?.is_daily === true, null, T);
      check((await page.locator("#progressText").textContent()) === dailyProgress, "today's Daily changed");
      check((await serverState(page)) === before, "Pokédex, streak or Daily stats changed");
      check(!new URL(page.url()).searchParams.get("day"), "day stayed in the address");

      if (size !== "phone") {
        // ── Midnight: the server's day moves on, the calendar follows ──
        const next = new Date(range.today + "T12:00:00Z");
        next.setUTCDate(next.getUTCDate() + 1);
        const tomorrow = next.toISOString().slice(0, 10);
        await page.route("**/boards/past", (route) => route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({ first: range.first, last: range.today, today: tomorrow }),
        }));
        await page.locator("#ctxCalendarBtn").click();
        await page.locator("#calSheet .cal-day").first().waitFor(T);
        if (tomorrow.slice(0, 7) === range.today.slice(0, 7)) {
          check(await page.locator(`#calSheet .cal-day[data-day="${range.today}"]:not([disabled])`).count() === 1, "yesterday's Daily isn't pickable after midnight");
          check(await page.locator(`#calSheet .cal-day[data-day="${tomorrow}"][data-status="today"]`).count() === 1, "the new day isn't today after midnight");
        }
        await page.keyboard.press("Escape");
        await page.unroute("**/boards/past");

        // ── A future link: refused, back on the Daily ──
        const fut = await page.request.get(`${base}/board?seed=${tomorrow}&n=9`);
        check(fut.status() === 404, "server served a future board");
        await page.goto(`${base}/?day=${tomorrow}`);
        await page.waitForFunction(() => state.board?.is_daily === true, null, T);
        check(!(await page.evaluate(() => state.board?.is_past)), "a future board was shown");
      }
      check(!real(s.errors).length, real(s.errors).join(" | "));
    } finally { await s.close(); }
  }

  // ── Blocked storage: the past board still plays ──
  const b = await open("phone");
  try {
    await b.context.addInitScript(() => {
      Object.defineProperty(window, "localStorage", { get() { throw new DOMException("blocked", "SecurityError"); } });
    });
    const range = await (await b.page.request.get(`${base}/boards/past`)).json();
    await b.page.goto(`${base}/?day=${range.last}`);
    await closeWelcome(b.page);
    await b.page.waitForFunction((d) => state.board?.seed === d && document.querySelectorAll("#boardWrap .cell").length === 81, range.last, T);
    check(await tryName(b.page, "0:0", await answerFor(b.page, "0:0")) === "ok", "past board didn't play with storage blocked");
    await shot(b.page, "calendar-no-storage-phone");
  } finally { await b.close(); }
}
