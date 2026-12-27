// Calendar: days already played as the Daily (FEATURES.md step 3b). At 390 px
// (phone) and 1280 px (desktop):
//  • visitor A plays today's Daily (a wrong answer in the page, then ends the
//    board) and the server's day moves on by one. The real /boards/past reply
//    is passed through with only its dates shifted, so the player's Daily data
//    is the server's own. The calendar shows today's date with the tick and the
//    Daily corner square, and it can still be picked.
//  • a day replayed only from the calendar (saved on this device) has the tick
//    but no corner square, and a day never played has neither.
//  • opening the calendar changes nothing in the Pokédex, streak or Daily.
//  • visitor B, a different player, sees nothing on that day.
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

function addDay(day, n) {
  const d = new Date(day + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// The server's day moves on by one: the real reply, dates shifted only.
async function nextDay(page) {
  await page.route("**/boards/past", async (route) => {
    const res = await route.fetch();
    const j = await res.json();
    j.last = j.today;
    j.today = addDay(j.today, 1);
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(j) });
  });
}

async function openCalendar(page) {
  await page.locator("#ctxCalendarBtn").click();
  await page.locator("#calSheet .cal-day").first().waitFor(T);
}

export default async function ({ base, open, shot, check, sizes }) {
  for (const size of sizes) {
    const a = await open(size);
    const page = a.page;
    let today = null;
    try {
      if (size !== "phone") await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(base + "/");
      await closeWelcome(page);
      await page.locator("#boardWrap .cell").first().waitFor(T);
      await page.waitForFunction(() => state.board?.is_daily === true, null, T);
      const range = await page.evaluate(async () => (await fetch("/boards/past")).json());
      today = range.today;

      // ── Play today's Daily: one wrong answer in the page, then end the board ──
      let wrong = false;
      for (let n = 0, cell = 0; !wrong && n < WRONG.length; n++) {
        const r = await tryName(page, `0:${cell}`, WRONG[n]);
        if (r === "err") wrong = true; else cell++;
      }
      check(wrong, "couldn't give a wrong answer on the Daily");
      if (await page.locator("#cellModal.open").count()) await page.locator("#modalCancel").click();
      await page.locator("#cellModal.open").waitFor({ state: "hidden", ...T });
      const fin = await page.evaluate(async () => (await fetch("/daily/finish", {
        method: "POST", headers: { "X-Client-Id": localStorage.getItem("route81_client_id") },
      })).status);
      check(fin === 200, `ending the Daily failed (${fin})`);
      const daily = await page.evaluate(async () => (await fetch("/daily/state", {
        headers: { "X-Client-Id": localStorage.getItem("route81_client_id") },
      })).json());
      check(daily.finished === true, "today's Daily isn't finished");

      // Today, still on the server's clock: the calendar shows "today", not a tick.
      await openCalendar(page);
      check(await page.locator(`#calSheet .cal-day[data-day="${today}"][data-status="today"]`).count() === 1, "today isn't marked as today");
      check(!(await page.locator("#calSheet .cal-day.as-daily").count()), "today's own Daily shows as a past Daily");
      await page.keyboard.press("Escape");
      await page.locator("#calSheet").waitFor({ state: "hidden", ...T });

      // A day replayed only from the calendar, saved on this device.
      const replayed = range.last && range.last >= range.first ? range.last : null;
      if (replayed) {
        await page.evaluate((d) => {
          localStorage.setItem("pdd.pastBoards", JSON.stringify({ [d]: { picks: [], lives: 0, hints: 3, finished: true, t: Date.now() } }));
        }, replayed);
      }

      const before = await serverState(page);

      // ── The server's day moves on: yesterday's Daily is now a past board ──
      await nextDay(page);
      await openCalendar(page);
      const day = page.locator(`#calSheet .cal-day[data-day="${today}"]`);
      await day.waitFor(T);
      check(await day.getAttribute("data-status") === "finished", "the finished Daily doesn't show the tick");
      check(await day.getAttribute("data-daily") === "finished", "the day isn't marked as played as the Daily");
      check(/as-daily/.test(await day.getAttribute("class")), "the Daily corner square is missing");
      check((await day.locator(".cal-mark").textContent()) === "✓", "the tick isn't shown");
      check(!(await day.isDisabled()), "a day played as the Daily can't be replayed");
      check(/played as the Daily/.test(await day.getAttribute("aria-label")), "the day's label doesn't say it was played as the Daily");
      check(await page.locator("#calSheet .cal-day.as-daily").count() === 1, "other days show as played Dailies");
      check(await page.locator("#calSheet .cal-key li").count() === 3, "the legend isn't three items");
      check(/corner square/.test(await page.locator("#calMsg").textContent()), "the corner square isn't explained");
      if (replayed && replayed.slice(0, 7) === today.slice(0, 7)) {
        const r = page.locator(`#calSheet .cal-day[data-day="${replayed}"]`);
        check(await r.getAttribute("data-status") === "finished", "the replayed day lost its tick");
        check(!/as-daily/.test(await r.getAttribute("class")), "a replay-only day looks like a played Daily");
      }
      const plain = await page.evaluate((skip) => [...document.querySelectorAll("#calSheet .cal-day:not([disabled])")]
        .find((b) => !skip.includes(b.dataset.day) && b.dataset.status === "none")?.className || "", [today, replayed]);
      check(!/as-daily/.test(plain), "a day never played looks like a played Daily");
      await shot(page, `calendar-daily-${size}`);
      await page.keyboard.press("Escape");
      await page.unroute("**/boards/past");

      check((await serverState(page)) === before, "opening the calendar changed the Pokédex, streak or Daily");
      check(!real(a.errors).length, real(a.errors).join(" | "));
    } finally { await a.close(); }

    // ── A different player sees nothing on that day ──
    const b = await open(size);
    try {
      if (size !== "phone") await b.page.setViewportSize({ width: 1280, height: 800 });
      await b.page.goto(base + "/");
      await closeWelcome(b.page);
      await b.page.locator("#boardWrap .cell").first().waitFor(T);
      await nextDay(b.page);
      await openCalendar(b.page);
      const day = b.page.locator(`#calSheet .cal-day[data-day="${today}"]`);
      await day.waitFor(T);
      check(await day.getAttribute("data-status") === "none", "another player's Daily shows on this calendar");
      check(!(await b.page.locator("#calSheet .cal-day.as-daily").count()), "a stranger sees a played Daily");
      await shot(b.page, `calendar-daily-stranger-${size}`);
      check(!real(b.errors).length, real(b.errors).join(" | "));
    } finally { await b.close(); }
  }
}
