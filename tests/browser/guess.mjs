// Guess the Pokémon, once a day (FEATURES.md step 6). At 390 px (phone) and
// 1280 px (desktop): open Guess from the Daily page's tab, make a wrong guess
// (a row with five clues, words and marks; height and weight show real numbers
// with the right arrow against the answer), reload halfway (the guess and the
// count are kept), tap a suggestion twice (one guess only), make the right
// guess (the end card and the answer), reload (still won, no name box), share
// text with no Pokémon names, light theme contrast, and the Pokédex and Daily
// unchanged. The answer is found by a second visitor who uses up all 8
// guesses through the server, since the page never sends it early.
import { worstContrast } from "./comfort.mjs";

const T = { timeout: 45000 };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const NAMES = ["Bulbasaur", "Charmander", "Squirtle", "Pikachu", "Eevee", "Onix", "Magikarp", "Snorlax", "Psyduck"];

export default async function ({ base, open, shot, check, sizes }) {
  // A helper visitor plays to the end to learn today's answer.
  const bot = await open(sizes[0]);
  let answer, wrong;
  try {
    const H = { "X-Client-Id": `guess-bot-${Date.now()}` };
    let st = null;
    for (const name of NAMES) {
      const r = await bot.page.request.post(base + "/guess", { headers: H, data: { name } });
      check(r.ok(), `bot guess ${name}: ${r.status()}`);
      st = await r.json();
      if (st.finished) break;
    }
    check(st && st.finished && st.answer, "the bot's game did not end with the answer shown");
    answer = st.answer;
    wrong = (st.guesses.find((g) => g.key !== answer.key) || {}).display_name
      || NAMES.find((n) => n !== answer.display_name);
  } finally { await bot.close(); }

  for (const size of sizes) {
    const s = await open(size);
    const { page } = s;
    try {
      if (size !== "phone") await page.setViewportSize({ width: 1280, height: 800 });
      const id = `guess-${size}-${Date.now()}`;
      await page.addInitScript((v) => { try { localStorage.setItem("route81_client_id", v); } catch (_) {} }, id);
      const H = { "X-Client-Id": id };
      const dexBefore = await (await page.request.get(base + "/pokedex", { headers: H })).json();
      const dailyBefore = await (await page.request.get(base + "/daily/state", { headers: H })).json();

      // Opens from the Daily page, like the Cube.
      await page.goto(base + "/");
      const how = page.locator("#howToDialog [data-close]").first();
      // First visit: the welcome card opens shortly after load; close it like a player.
      await how.waitFor({ state: "visible", timeout: 4000 }).then(() => how.click()).catch(() => {});
      await page.locator('.mode-tab[data-mode="guess"]').click();
      await page.waitForURL(/guess\.html/, T);
      await page.locator("#guessLeft", { hasText: "8 guesses left" }).waitFor(T);
      const nav = await page.locator("nav.mode-tabs").boundingBox();
      check(nav.height < 90, `${size}: the five mode tabs wrapped (${nav.height}px)`);
      const tabW = await page.locator('.mode-tab[data-mode="guess"]').boundingBox();
      check(tabW.height >= 44, `${size}: Guess tab smaller than 44px`);

      async function pick(name, twice = false) {
        await page.locator("#guessInput").fill(name);
        const opt = page.locator("#guessSuggest button.gs-opt").filter({ hasText: new RegExp(`^${esc(name)}$`) });
        await opt.first().waitFor(T);
        if (twice) await opt.first().dblclick();
        else await opt.first().click();
      }

      // A wrong guess (tapped twice: still one guess).
      await pick(wrong, true);
      await page.locator("#guessLeft", { hasText: "7 guesses left" }).waitFor(T);
      check(await page.locator(".gs-row").count() === 1, `${size}: double tap made more than one guess`);
      const cells = page.locator(".gs-row").first().locator(".gs-cell");
      check(await cells.count() === 5, `${size}: a guess should show five clues`);
      const words = await cells.locator(".gs-word").allTextContents();
      check(words.every((w) => /^(✓ Right|↔ Other slot|✕ No|▲ Higher|▼ Lower)$/.test(w.trim())),
            `${size}: clue words missing or "No data": ${words.join(", ")}`);
      // Height and weight: a real number and the right arrow against the answer.
      for (const [field, unit] of [["height", "m"], ["weight", "kg"]]) {
        // data-field sits on the .gs-cell itself, not inside it.
        const cell = page.locator(".gs-row").first().locator(`.gs-cell[data-field="${field}"]`);
        const val = (await cell.locator(".gs-val").textContent()).trim();
        const m = new RegExp(`^([\\d.]+) ${unit}$`).exec(val);
        check(m, `${size}: ${field} shows "${val}", not a number`);
        const mine = m ? parseFloat(m[1]) : NaN, theirs = answer[field];
        const want = theirs === mine ? "match" : theirs > mine ? "higher" : "lower";
        const got = await cell.getAttribute("data-result");
        check(got === want, `${size}: ${field} ${mine} vs answer ${theirs} says ${got}, expected ${want}`);
        const word = (await cell.locator(".gs-word").textContent()).trim();
        check(word === { match: "✓ Right", higher: "▲ Higher", lower: "▼ Lower" }[want],
              `${size}: ${field} word is "${word}"`);
      }
      check(await page.locator("#guessEnd").isHidden(), `${size}: the game ended after one wrong guess`);
      await shot(page, `guess-wrong-${size}`);

      // Reload halfway: the guess and the count are kept.
      await page.reload();
      await page.locator("#guessLeft", { hasText: "7 guesses left" }).waitFor(T);
      check(await page.locator(".gs-row").count() === 1, `${size}: reload lost the guess`);

      // The right guess.
      await pick(answer.display_name);
      await page.locator("#guessEnd").waitFor({ state: "visible", ...T });
      const title = await page.locator("#guessEndTitle").textContent();
      check(title.includes(answer.display_name) && /got it/i.test(title), `${size}: win card says "${title}"`);
      check(await page.locator(".gs-row.gs-win").count() === 1, `${size}: winning row not marked`);
      const winWords = await page.locator(".gs-row.gs-win .gs-cell .gs-word").allTextContents();
      check(winWords.length === 5 && winWords.every((w) => w.trim() === "✓ Right"),
            `${size}: the right guess should show five ✓ Right clues (height and weight too): ${winWords.join(", ")}`);
      await shot(page, `guess-right-${size}`);

      // Reload after the end: still won, no name box, same rows.
      await page.reload();
      await page.locator("#guessEnd").waitFor({ state: "visible", ...T });
      check(await page.locator("#guessAsk").isHidden(), `${size}: name box came back after the game ended`);
      check(await page.locator(".gs-row").count() === 2, `${size}: reload changed the guesses`);
      const share = await page.evaluate(() => window.PDD_GUESS.shareText());
      check(share.includes("2/8") && !share.includes(answer.display_name) && !share.includes(wrong),
            `${size}: share text gives the answer away or lacks the score: ${share}`);
      await page.locator("#guessShare").click();            // copies (or shows) the text; must not throw

      // Contrast in both themes.
      const sels = [".gs-chip", ".gs-left", ".gs-name", ".gs-val", ".gs-word", ".gs-key", ".gs-end-title", ".gs-end-sub", ".mt-name"];
      const dark = await worstContrast(page, sels);
      check(dark.ratio >= 4.5, `${size}: dark contrast ${dark.ratio}:1 at ${dark.what}`);
      await page.evaluate(() => localStorage.setItem("route81_comfort", JSON.stringify({ light: true })));
      await page.reload();
      await page.locator("#guessEnd").waitFor({ state: "visible", ...T });
      check(await page.evaluate(() => document.documentElement.classList.contains("cf-light")), `${size}: light theme not applied`);
      const light = await worstContrast(page, sels);
      check(light.ratio >= 4.5, `${size}: light contrast ${light.ratio}:1 at ${light.what}`);
      await shot(page, `guess-light-${size}`);

      // Nothing outside Guess changed.
      const dexAfter = await (await page.request.get(base + "/pokedex", { headers: H })).json();
      const dailyAfter = await (await page.request.get(base + "/daily/state", { headers: H })).json();
      check(JSON.stringify(dexAfter) === JSON.stringify(dexBefore), `${size}: Guess changed the Pokédex`);
      check(JSON.stringify(dailyAfter) === JSON.stringify(dailyBefore), `${size}: Guess changed the Daily`);

      const errs = s.errors.filter((e) => !/Failed to load resource|status of 404/i.test(e));
      check(!errs.length, errs.join(" | "));
    } finally { await s.close(); }
  }

  // Bad input and a lost connection end in a clear message, not a dead page.
  const s = await open(sizes[0]);
  try {
    await s.page.goto(base + "/guess.html");
    await s.page.locator("#guessLeft", { hasText: "8 guesses left" }).waitFor(T);
    await s.page.locator("#guessInput").fill("Bulbasaur");
    await s.page.locator("#guessSuggest button.gs-opt").first().waitFor(T);
    await s.context.setOffline(true);
    await s.page.locator("#guessSuggest button.gs-opt").first().click();
    await s.page.locator("#guessMsg", { hasText: "Couldn't reach Route 81" }).waitFor(T);
    await s.context.setOffline(false);
    check(await s.page.locator("#guessInput").isEnabled(), "name box stuck after a lost connection");
    check(await s.page.locator(".gs-row").count() === 0, "an offline guess was counted");
    await shot(s.page, "guess-offline-phone");
  } finally { await s.close(); }
}
