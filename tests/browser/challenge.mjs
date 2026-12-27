// Challenge a friend, the page (FEATURES.md step 2). Two separate visitors:
// A (desktop) makes a challenge from a shuffled board and copies the link;
// B (phone) opens it, double-taps Start, plays, reloads halfway, loses the
// connection during a hint, and ends the turn. Both see both results.
// Then a bad link at both sizes, and A's Daily is unchanged.
const T = { timeout: 45000 };
// Going offline and opening a bad link on purpose makes the browser log
// failed requests; those are expected here. Anything else still fails.
const real = (errors) => errors.filter((e) => !/Failed to load resource|ERR_INTERNET_DISCONNECTED|Failed to fetch|status of 404/i.test(e));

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

async function useHint(page) {
  await page.locator(".cell:not(.locked)").first().click();
  await page.locator("#cellModal.open").waitFor();
  await page.locator('.modal-pip-hint:not(:disabled)').first().click();
}

async function endTurn(page) {
  page.once("dialog", (d) => d.accept());
  await page.locator("#chEndBtn").click();
  await page.locator('#chView[data-state="result"] #chResultCards').waitFor(T);
}

export default async function ({ base, open, shot, check }) {
  const A = await open("desktop");
  const B = await open("phone");
  try {
    // ── A: shuffled board → Challenge a friend → link ──
    await A.page.goto(base + "/");
    await closeWelcome(A.page);
    await A.page.locator("#boardWrap .cell").first().waitFor(T);
    const dailyBefore = await serverState(A.page);
    await A.page.locator("#ctxShuffleBtn").click();
    await A.page.locator("#ctxChallengeBtn").waitFor({ state: "visible", ...T });
    await A.page.locator("#ctxChallengeBtn").click();
    await A.page.locator("#chSheet").waitFor({ state: "visible", ...T });
    // Hidden Chrome has no phone share sheet, so this checks the copy fallback.
    await A.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base }).catch(() => {});
    await A.page.evaluate(() => Object.defineProperty(navigator, "share", { value: undefined, configurable: true }));
    await A.page.locator("#chShareBtn").click();
    await A.page.locator("#chSheetMsg").filter({ hasText: /Link copied/ }).waitFor();
    const link = await A.page.locator("#chLink").inputValue();
    check(/\/\?c=[A-HJ-KMNP-Z2-9]{8}$/.test(link), `bad link: ${link}`);
    await shot(A.page, "challenge-sheet-desktop");

    // ── B (phone, first visit): the challenge shows, not the welcome card ──
    await B.page.goto(link);
    await B.page.locator('#chView[data-state="intro"]').waitFor(T);
    check(await B.page.locator("#chView .ch-rules").innerText().then((t) => /3 lives, 3 hints, the clock starts when you press Start/.test(t)), "intro rules text missing");
    check(!(await B.page.locator("#howToDialog").isVisible()), "welcome card covered the challenge");
    await shot(B.page, "challenge-intro-phone");
    await B.page.locator("#chStartBtn").dblclick();                     // double tap
    await B.page.locator("#boardWrap .cell").first().waitFor(T);
    // textContent, not innerText: the chip is styled in capitals ("CHALLENGE"),
    // and innerText returns the capitalised version.
    check(((await B.page.locator(".board-chip:visible").first().textContent()) || "").trim() === "Challenge", "chip doesn't say Challenge");
    check(await B.page.locator("#chClock").isVisible(), "no clock");
    await useHint(B.page);
    await B.page.locator(".cell.hint-cell").first().waitFor(T);

    // Reload halfway: same picks, hints and clock.
    const clockBefore = await B.page.locator("#chClock").innerText();
    await B.page.reload();
    await B.page.locator(".cell.hint-cell").first().waitFor(T);
    check((await B.page.locator(".modal-pip-hint.spent, .pip-hint.spent").count()) >= 1, "hint lost on reload");
    check(await B.page.locator("#chClock").innerText() >= clockBefore, "clock went backwards on reload");

    // Connection lost during a pick: a clear message and no life lost. The
    // same pick sent again once back online gets its answer (at most one life).
    await B.page.locator(".cell:not(.locked)").first().click();
    await B.page.locator("#cellModal.open").waitFor();
    await B.page.locator("#modalInput").fill("pikachu");
    await B.page.locator("#modalSuggestions .modal-suggestion-btn:not(.used)").first().click(T);
    await B.context.setOffline(true);
    await B.page.locator("#modalOk").click();
    await B.page.locator("#modalStatus").filter({ hasText: /Couldn't check that pick/ }).waitFor(T);
    check((await B.page.locator(".pip-life.spent").count()) === 0, "a lost connection cost a life");
    await B.context.setOffline(false);
    await B.page.locator("#modalOk").click();
    await B.page.waitForFunction(() => !document.querySelector("#cellModal.open")
      || /life/i.test(document.getElementById("modalStatus").textContent), null, T);
    const livesSpent = await B.page.locator(".pip-life.spent").count();
    check(livesSpent <= 1, "one pick cost more than one life");
    if (await B.page.locator("#cellModal.open").isVisible()) await B.page.locator("#modalCancel").click();
    const lockedNow = await B.page.locator(".cell.locked").count();
    await B.page.reload();
    await B.page.locator(".cell.hint-cell").first().waitFor(T);
    check((await B.page.locator(".pip-life.spent").count()) === livesSpent, "lives changed on reload");
    check((await B.page.locator(".cell.locked").count()) === lockedNow, "filled squares changed on reload");
    await shot(B.page, "challenge-playing-phone");
    await endTurn(B.page);
    check((await B.page.locator("#chWaiting").count()) === 1, "no 'Waiting for your friend' when alone");

    // ── A plays the same link at desktop width ──
    await A.page.locator("#chPlayBtn").click();
    await A.page.locator("#chStartBtn").waitFor(T);
    check((await A.page.locator("#chResultCards .ch-card").count()) === 1, "A doesn't see B's result before starting");
    await A.page.locator("#chStartBtn").click();
    await A.page.locator("#boardWrap .cell").first().waitFor(T);
    await useHint(A.page);
    await A.page.locator(".cell.hint-cell").first().waitFor(T);
    await endTurn(A.page);
    await A.page.locator("#chResultCards .ch-card").nth(1).waitFor(T);
    check((await A.page.locator(".ch-card.lead .ch-lead").count()) === 1, "leader not marked");
    await shot(A.page, "challenge-result-desktop");

    // B comes back: both results.
    await B.page.locator("#chRefreshBtn").click();
    await B.page.locator("#chResultCards .ch-card").nth(1).waitFor(T);
    await shot(B.page, "challenge-result-phone");

    // A third visitor opens the link at desktop width: intro with both results.
    const V = await open("desktop");
    try {
      await V.page.goto(link);
      await V.page.locator('#chView[data-state="intro"] #chResultCards .ch-card').nth(1).waitFor(T);
      check(/3 lives, 3 hints, the clock starts when you press Start/.test(await V.page.locator("#chView .ch-rules").innerText()), "desktop intro rules text missing");
      check(await V.page.locator("#chStartBtn").isVisible(), "no Start button on desktop");
      check(!(await V.page.locator("#howToDialog").isVisible()), "welcome card covered the challenge on desktop");
      await shot(V.page, "challenge-intro-desktop");
      check(!real(V.errors).length, real(V.errors).join(" | "));
    } finally { await V.close(); }

    // Leaving returns to the Daily exactly as it was.
    await A.page.locator("#chBackBtn").click();
    await A.page.locator("#boardWrap .cell").first().waitFor(T);
    check(!(await A.page.locator("#chView").isVisible()), "challenge card still showing on the Daily");
    check((await serverState(A.page)) === dailyBefore, "Pokédex or Daily changed");

    check(!real(A.errors).length, real(A.errors).join(" | "));
    check(!real(B.errors).length, real(B.errors).join(" | "));
  } finally {
    await A.close();
    await B.close();
  }

  // ── Bad and expired links at both sizes ──
  for (const size of ["phone", "desktop"]) {
    const s = await open(size);
    try {
      for (const code of ["ZZZZZZZZ", "not-a-code"]) {
        await s.page.goto(`${base}/?c=${code}`);
        await s.page.locator('#chView[data-state="error"]').waitFor(T);
        check(/doesn't exist or has expired/.test(await s.page.locator("#chErrorText").innerText()), "no clear bad-link message");
      }
      await shot(s.page, `challenge-bad-link-${size}`);
      await s.page.locator("#chDailyBtn").click();
      await s.page.locator("#boardWrap .cell").first().waitFor(T);
      check(!/[?&]c=/.test(s.page.url()), "link stayed in the address after leaving");
      check(!real(s.errors).length, real(s.errors).join(" | "));
    } finally { await s.close(); }
  }
}
