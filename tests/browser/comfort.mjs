// Comfort settings (FEATURES.md step 5). At 390 px (phone) and 1280 px
// (desktop): open the gear, check the panel fits the screen, turn on light
// theme, colorblind-safe colours and less motion, reload (they still apply,
// and were on before the page body existed, so no flash), check text contrast
// of at least 4.5:1 in both themes, and the same settings on cube.html.
// Vibration: only offered where the phone can vibrate; buzzes on a pick.
// Also: device asks for reduced motion (Less motion starts on, animations
// stop), a damaged saved value, blocked storage, a second visitor, double taps,
// and a switch tapped ON then OFF on a phone looking like any other OFF switch
// (computed colour and real screen pixels). Phone light theme: the view tabs
// are readable and the small map is light.
const T = { timeout: 45000 };
const real = (errors) => errors.filter((e) => !/Failed to load resource|status of 404/i.test(e));
const rx = (s) => new RegExp(`^${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
const KEY = "route81_comfort";
// Set from the runner's `check` at the start of the test, so helpers below can use it.
let check = () => { throw new Error("check used before the test started"); };

async function closeWelcome(page) {
  const dlg = page.locator("#howToDialog");
  try { await dlg.waitFor({ state: "visible", timeout: 2500 }); } catch (_) { return; }
  await dlg.locator("[data-close]").click();
  await dlg.waitFor({ state: "hidden" });
}

// The Cube page opens its "how it works" window on a first visit.
async function closeCubeHow(page) {
  const dlg = page.locator("#cmHow");
  try { await dlg.waitFor({ state: "visible", timeout: 2500 }); } catch (_) { return; }
  await dlg.locator(".cm-x").first().click();
  await dlg.waitFor({ state: "hidden" });
}

// Record the <html> classes at the moment <body> is parsed (before first paint)
// and every vibration request.
async function instrument(context) {
  await context.addInitScript(() => {
    window.__buzz = [];
    try {
      Object.defineProperty(Navigator.prototype, "vibrate", {
        configurable: true,
        value: function (p) { window.__buzz.push(p); return true; },
      });
    } catch (_) { /* leave the real one */ }
    new MutationObserver((list, obs) => {
      for (const m of list) for (const n of m.addedNodes) {
        if (n.nodeName === "BODY") { window.__firstPaintClass = document.documentElement.className; obs.disconnect(); return; }
      }
    }).observe(document, { childList: true, subtree: true });
  });
}

async function openPanel(page) {
  await page.locator("#comfortBtn").click();
  await page.locator("#comfortPanel[open]").waitFor(T);
}
async function closePanel(page) {
  await page.locator("#comfortDone").click();
  await page.locator("#comfortPanel").waitFor({ state: "hidden" });
}
const isOn = async (page, key) => (await page.locator(`#cf-${key}`).getAttribute("aria-checked")) === "true";
const htmlHas = (page, cls) => page.evaluate((c) => document.documentElement.classList.contains(c), cls);

// Panel and gear stay inside the screen; nothing inside the panel scrolls sideways.
async function checkFits(page, label) {
  const r = await page.evaluate(() => {
    const p = document.getElementById("comfortPanel").getBoundingClientRect();
    const b = document.getElementById("comfortBtn").getBoundingClientRect();
    const el = document.getElementById("comfortPanel");
    return { vw: window.innerWidth, pl: p.left, pr: p.right, br: b.right, bl: b.left, sw: el.scrollWidth, cw: el.clientWidth };
  });
  check(r.pl >= 0 && r.pr <= r.vw + 0.5, `${label}: panel spills sideways (${r.pl}-${r.pr} of ${r.vw})`);
  check(r.sw <= r.cw + 1, `${label}: panel content scrolls sideways (${r.sw} > ${r.cw})`);
  check(r.bl >= 0 && r.br <= r.vw + 0.5, `${label}: gear button off screen (${r.bl}-${r.br} of ${r.vw})`);
}

// Average colour of a screenshot (PNG bytes), decoded by the page's own canvas.
async function avgColour(page, png) {
  return page.evaluate(async (b64) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const img = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const c = document.createElement("canvas");
    c.width = img.width; c.height = img.height;
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const sum = [0, 0, 0];
    for (let i = 0; i < d.length; i += 4) { sum[0] += d[i]; sum[1] += d[i + 1]; sum[2] += d[i + 2]; }
    return sum.map((v) => Math.round(v / (d.length / 4)));
  }, png.toString("base64"));
}

// Lowest text contrast among the listed elements (WCAG formula).
export async function worstContrast(page, selectors) {
  return page.evaluate((sels) => {
    const parse = (s) => {
      let m = s.match(/color\(srgb ([\d.e+-]+) ([\d.e+-]+) ([\d.e+-]+)(?: \/ ([\d.]+))?\)/);
      if (m) return [m[1] * 255, m[2] * 255, m[3] * 255, m[4] == null ? 1 : +m[4]];
      m = s.match(/rgba?\(([\d.]+),?\s*([\d.]+),?\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\)/);
      if (m) return [+m[1], +m[2], +m[3], m[4] == null ? 1 : +m[4]];
      return null;
    };
    const over = (top, bot) => [0, 1, 2].map((i) => top[i] * top[3] + bot[i] * (1 - top[3])).concat(1);
    const lum = (c) => {
      const [r, g, b] = c.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const bgOf = (el) => {
      const layers = [];
      for (let n = el; n; n = n.parentElement) {
        const c = parse(getComputedStyle(n).backgroundColor);
        if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; }
      }
      let out = [255, 255, 255, 1];
      for (let i = layers.length - 1; i >= 0; i--) out = over(layers[i], out);
      return out;
    };
    let worst = { ratio: 99, what: "" };
    for (const sel of sels) {
      [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length && e.textContent.trim()).slice(0, 6).forEach((el) => {
        const bg = bgOf(el);
        const fg = over(parse(getComputedStyle(el).color) || [0, 0, 0, 1], bg);
        const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
        const ratio = (a + 0.05) / (b + 0.05);
        if (ratio < worst.ratio) worst = { ratio: Math.round(ratio * 100) / 100, what: `${sel} "${el.textContent.trim().slice(0, 20)}"` };
      });
    }
    return worst;
  }, selectors);
}

export default async function ({ base, open, shot, check: runnerCheck, sizes }) {
  check = runnerCheck;
  for (const size of sizes) {
    const s = await open(size);
    const page = s.page;
    try {
      if (size !== "phone") await page.setViewportSize({ width: 1280, height: 800 });
      await instrument(s.context);
      await page.goto(base + "/");
      await closeWelcome(page);
      await page.locator("#boardWrap .cell").first().waitFor(T);

      // Defaults: dark, normal colours, and Less motion only if the device asks for it.
      const deviceCalm = await page.evaluate(() => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
      const look = { light: await htmlHas(page, "cf-light"), cb: await htmlHas(page, "cf-cb"), calm: await htmlHas(page, "cf-calm") };
      check(!look.light && !look.cb && look.calm === deviceCalm,
        `${size}: a new visitor didn't get the default look (${JSON.stringify(look)}, device asks for less motion: ${deviceCalm})`);

      const textSels = [".cf-head h2", ".cf-name", ".cf-desc", ".cf-note", ".mt-sub", ".site-foot", ".site-foot a", ".hud-score"];
      if (size !== "phone") textSels.push("#boardWrap .cell:not(.ok) .q-row", "#boardWrap .cell:not(.ok) .q-col");

      // Tapping the gear twice still opens one panel.
      await page.locator("#comfortBtn").dblclick();
      await page.locator("#comfortPanel[open]").waitFor(T);
      await checkFits(page, size);
      const dark = await worstContrast(page, textSels);
      check(dark.ratio >= 4.5, `${size}: dark theme contrast ${dark.ratio}:1 at ${dark.what}`);
      await shot(page, `comfort-panel-dark-${size}`);

      // Vibration only where the phone can vibrate.
      const canBuzz = await page.evaluate(() => !!window.PDD_COMFORT?.canBuzz);
      const buzzShown = await page.locator("#cf-row-buzz").isVisible();
      check(buzzShown === canBuzz, `${size}: vibration row shown=${buzzShown} but device can vibrate=${canBuzz}`);
      if (size !== "phone") check(!buzzShown, "desktop shows the vibration switch");

      // A double tap on a switch is two changes: back where it started.
      await page.locator("#cf-cb").dblclick();
      check(!(await isOn(page, "cb")), `${size}: double tap on a switch didn't toggle twice`);

      // Turn on light, colorblind and less motion.
      for (const k of ["light", "cb", "calm"]) {
        // Less motion may already be on if the device asks for it.
        if (!(await isOn(page, k))) await page.locator(`#cf-${k}`).click();
        check(await isOn(page, k), `${size}: ${k} switch didn't turn on`);
      }
      check(await htmlHas(page, "cf-light") && await htmlHas(page, "cf-cb") && await htmlHas(page, "cf-calm"),
        `${size}: switches didn't change the page`);
      if (canBuzz) {
        await page.locator("#cf-buzz").click();
        check(await isOn(page, "buzz"), `${size}: vibration switch didn't turn on`);
        check((await page.evaluate(() => window.__buzz.length)) > 0, `${size}: turning vibration on gave no buzz`);
      }
      const light = await worstContrast(page, textSels);
      check(light.ratio >= 4.5, `${size}: light theme contrast ${light.ratio}:1 at ${light.what}`);
      await checkFits(page, `${size} light`);
      await shot(page, `comfort-panel-light-${size}`);
      await closePanel(page);
      check((await page.evaluate(() => getComputedStyle(document.body).backgroundColor)) === "rgb(244, 239, 228)",
        `${size}: light theme background not applied`);

      // Colorblind: right and wrong are blue and orange, not green and red.
      const okErr = await page.evaluate(() => {
        const cs = getComputedStyle(document.documentElement);
        return [cs.getPropertyValue("--ok").trim(), cs.getPropertyValue("--err").trim()];
      });
      check(okErr[0] === "#1f5fb8" && okErr[1] === "#a64b00", `${size}: colorblind colours are ${okErr.join(", ")}`);

      // A pick: buzzes when vibration is on, and shows a ✓ or ✕ (not only colour).
      await page.locator('#boardWrap .cell[data-cell-id="0:0"]').click();
      await page.locator("#cellModal.open").waitFor(T);
      await page.locator("#modalInput").fill("Magikarp");
      await page.locator("#modalSuggestions .modal-suggestion-btn:not(.used)")
        .filter({ has: page.locator("span", { hasText: rx("Magikarp") }) }).first().click(T);
      const before = await page.evaluate(() => window.__buzz.length);
      await page.locator("#modalOk").click();
      const okCell = page.locator('#boardWrap .cell.locked[data-cell-id="0:0"]');
      const errMsg = page.locator("#modalStatus.err");
      await okCell.or(errMsg).first().waitFor(T);
      if (await page.locator("#cellModal.open").count()) await page.locator("#modalClose").click();
      // The pick window fades out; wait until it is really gone from the screen.
      const modalGone = await page.waitForFunction(() => {
        const m = document.getElementById("cellModal");
        return !m.classList.contains("open") && getComputedStyle(m).opacity === "0";
      }, null, T).then(() => true, () => false);
      check(modalGone, `${size}: the pick window didn't close`);
      const mark = await page.locator('#boardWrap .cell[data-cell-id="0:0"] .result-mark').textContent();
      check(/[✓✕]/.test(mark || ""), `${size}: the square shows no ✓ or ✕ after a pick`);
      if (canBuzz) check((await page.evaluate(() => window.__buzz.length)) > before, `${size}: no buzz on a pick`);
      // The board picture: light theme and colorblind colours on, comfort and pick windows closed.
      check(!(await page.locator("#comfortPanel[open]").count()), `${size}: comfort window still open for the board picture`);
      check(!(await page.locator("#cellModal.open").count()), `${size}: pick window still open for the board picture`);
      check(await htmlHas(page, "cf-light") && await htmlHas(page, "cf-cb"), `${size}: light or colorblind off for the board picture`);
      await shot(page, `comfort-board-light-cb-${size}`);

      // Phone, light theme: the Rows / Columns / Full grid tabs are readable
      // whichever one is chosen, and the small map beside the rule is light.
      if (size === "phone") {
        const tabs = page.locator(".m-bar-fwd .m-view-btn");
        await tabs.first().waitFor(T);
        check((await tabs.count()) === 3, `phone light: expected 3 view tabs, found ${await tabs.count()}`);
        const tabSel = (v) => `.m-bar-fwd .m-view-btn[data-view="${v}"]`;
        for (const v of ["grid", "cols", "rows"]) {
          await page.locator(tabSel(v)).click();
          check((await page.locator(tabSel(v)).getAttribute("aria-pressed")) === "true", `phone light: ${v} tab didn't get chosen`);
          for (const t of ["rows", "cols", "grid"]) {
            check(await page.locator(tabSel(t)).isVisible(), `phone light: ${t} tab not visible`);
            const c = await worstContrast(page, [tabSel(t)]);
            check(c.ratio >= 4.5, `phone light, ${v} chosen: ${t} tab contrast ${c.ratio}:1`);
          }
        }
        await page.locator(".m-bar-fwd .m-mini").waitFor(T);
        // Map squares are buttons, and the site-wide button rule fades their
        // background over 120 ms. After the last tab tap, squares that just left
        // the current line are still fading from its red tint, so wait for
        // running fades (CSS transitions, never the endless animations) to end.
        await page.evaluate(() => Promise.all(document.getAnimations()
          .filter((a) => "transitionProperty" in a)
          .map((a) => a.finished.catch(() => {}))));
        const lum =await page.evaluate((sels) => sels.map((s) => {
          const el = document.querySelector(s);
          if (!el) return { s, l: -1, a: 0 };
          const m = (getComputedStyle(el).backgroundColor.match(/rgba?\(([^)]+)\)/) || [, ""])[1].split(/[\s,/]+/).filter(Boolean).map(Number);
          if (m.length < 3) return { s, l: -1, a: 0, raw: getComputedStyle(el).backgroundColor };
          const [r, g, b] = m.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
          return { s, l: Math.round((0.2126 * r + 0.7152 * g + 0.0722 * b) * 100) / 100, a: m.length > 3 ? m[3] : 1 };
        }), [".m-bar-fwd .m-views", ".m-bar-fwd .m-mini", '.m-bar-fwd .m-sq[data-state=""]:not(.is-line)']);
        for (const x of lum) check(x.l >= 0.6 && x.a === 1, `phone light: ${x.s} is still dark (luminance ${x.l}, alpha ${x.a}${x.raw ? `, ${x.raw}` : ""})`);
        await shot(page, "comfort-phone-tabs-map-light");
      }

      // Less motion: no animation runs longer than a blink.
      const longAnim = await page.evaluate(() => [...document.querySelectorAll("*")].some((el) => {
        const cs = getComputedStyle(el);
        return cs.animationName !== "none" && cs.animationDuration.split(",").some((d) => parseFloat(d) > 0.01);
      }));
      check(!longAnim, `${size}: an animation still runs with Less motion on`);

      // Reload: everything still applies, and was on before the body was drawn.
      await page.reload();
      await closeWelcome(page);
      await page.locator("#comfortBtn").waitFor(T);
      const first = await page.evaluate(() => window.__firstPaintClass || "");
      check(/cf-light/.test(first) && /cf-cb/.test(first) && /cf-calm/.test(first),
        `${size}: settings not applied before the first paint (html class was "${first}")`);
      await openPanel(page);
      for (const k of ["light", "cb", "calm"]) check(await isOn(page, k), `${size}: ${k} was lost on reload`);
      if (canBuzz) check(await isOn(page, "buzz"), `${size}: vibration was lost on reload`);
      check(/Saved on this device/.test(await page.locator("#comfortNote").textContent()), `${size}: panel doesn't say it saved`);
      await closePanel(page);

      // Same settings on the Cube page.
      await page.goto(base + "/cube.html");
      await page.locator("#comfortBtn").waitFor(T);
      await closeCubeHow(page);
      check(await htmlHas(page, "cf-light") && await htmlHas(page, "cf-cb") && await htmlHas(page, "cf-calm"),
        `${size}: cube.html ignored the saved settings`);
      const cubeFirst = await page.evaluate(() => window.__firstPaintClass || "");
      check(/cf-light/.test(cubeFirst), `${size}: cube.html flashed the dark theme first`);
      await openPanel(page);
      await checkFits(page, `${size} cube`);
      const cubeLight = await worstContrast(page, [".cf-name", ".cf-desc", ".rk-help", ".fl-note", ".mt-sub"]);
      check(cubeLight.ratio >= 4.5, `${size}: cube light contrast ${cubeLight.ratio}:1 at ${cubeLight.what}`);
      await shot(page, `comfort-cube-light-${size}`);
      // Back to dark from the Cube; the main page follows.
      await page.locator("#cf-light").click();
      await closePanel(page);
      const cubeDark = await worstContrast(page, [".rk-help", ".fl-note", ".mt-sub"]);
      check(cubeDark.ratio >= 4.5, `${size}: cube dark contrast ${cubeDark.ratio}:1 at ${cubeDark.what}`);
      await page.goto(base + "/");
      await page.locator("#comfortBtn").waitFor(T);
      check(!(await htmlHas(page, "cf-light")) && await htmlHas(page, "cf-cb"), `${size}: change made on the Cube didn't carry over`);

      // A second visitor at the same time keeps the defaults.
      const o = await open(size);
      try {
        await o.page.goto(base + "/");
        await o.page.locator("#comfortBtn").waitFor(T);
        check(!(await htmlHas(o.page, "cf-cb")) && (await htmlHas(o.page, "cf-calm")) === deviceCalm, `${size}: settings leaked to another visitor`);
        check(!real(o.errors).length, real(o.errors).join(" | "));
      } finally { await o.close(); }

      check(!real(s.errors).length, real(s.errors).join(" | "));
    } finally { await s.close(); }
  }

  // Device asks for reduced motion: Less motion starts on, nothing animates,
  // and the player can still turn it off (the device setting keeps animations short).
  const r = await open("phone");
  try {
    await r.page.emulateMedia({ reducedMotion: "reduce" });
    await r.page.goto(base + "/");
    await closeWelcome(r.page);
    await r.page.locator("#comfortBtn").waitFor(T);
    check(await htmlHas(r.page, "cf-calm"), "reduced-motion device: Less motion didn't start on");
    await openPanel(r.page);
    check(await isOn(r.page, "calm"), "reduced-motion device: switch shows off");
    check(/device asks/.test(await r.page.locator("#comfortNote").textContent()), "reduced-motion device: panel doesn't say why");
    const knob = await r.page.locator("#cf-calm .cf-knob").evaluate((el) => parseFloat(getComputedStyle(el).transitionDuration));
    check(knob <= 0.01, `reduced-motion device: switch knob still slides (${knob}s)`);
    await r.page.locator("#cf-calm").click();
    check(!(await htmlHas(r.page, "cf-calm")), "reduced-motion device: Less motion couldn't be turned off");
    const longAnim = await r.page.evaluate(() => [...document.querySelectorAll("*")].some((el) => {
      const cs = getComputedStyle(el);
      return cs.animationName !== "none" && cs.animationDuration.split(",").some((d) => parseFloat(d) > 0.01);
    }));
    check(!longAnim, "reduced-motion device: an animation runs longer than a blink");
    await shot(r.page, "comfort-reduced-motion-phone");
    check(!real(r.errors).length, real(r.errors).join(" | "));
  } finally { await r.close(); }

  // Phone with touch: a switch tapped ON then OFF looks like an untouched OFF
  // switch. styles.css's button:hover sticks after a tap on phones and used to
  // leave it solid red.
  const t = await open("phone");
  try {
    const p = t.page;
    await p.goto(base + "/");
    await closeWelcome(p);
    await p.locator("#comfortBtn").tap();
    await p.locator("#comfortPanel[open]").waitFor(T);
    check(!(await isOn(p, "light")) && !(await isOn(p, "cb")), "tap test: a new visitor's switches aren't off");
    // Chrome paints a see-through blue "tap highlight" over tapped buttons;
    // a computed background can't see it, so check it's off and compare pixels.
    const highlights = await p.evaluate(() => ["#cf-cb", "#cf-light", "#comfortClose", "#comfortDone"]
      .map((s) => [s, document.querySelector(s) && getComputedStyle(document.querySelector(s)).webkitTapHighlightColor]));
    for (const [s, c] of highlights) check(c === "rgba(0, 0, 0, 0)", `tap test: ${s} still gets the blue tap highlight (${c})`);
    const sw = p.locator("#cf-cb");
    const untouched = p.locator("#cf-light");
    await sw.tap();
    check(await isOn(p, "cb"), "tap test: switch didn't turn on with a tap");
    // Let the short colour fade and knob slide finish before taking pixels.
    const settled = () => p.waitForFunction(() => !document.getElementById("cf-cb").getAnimations({ subtree: true }).length, null, T);
    await settled();
    // The pixel check can tell ON from OFF (so it can see a colour change at all).
    const onPx = await avgColour(p, await sw.screenshot());
    const offPx = await avgColour(p, await untouched.screenshot());
    check(onPx.some((v, i) => Math.abs(v - offPx[i]) > 6), `tap test: pixel check can't tell ON (${onPx}) from OFF (${offPx})`);
    await sw.tap();
    check(!(await isOn(p, "cb")), "tap test: switch didn't turn off with a second tap");
    // Waits out the short colour transition, then compares.
    const sameBg = () => p.waitForFunction(() => {
      const bg = (id) => getComputedStyle(document.getElementById(id)).backgroundColor;
      return bg("cf-cb") === bg("cf-light");
    }, null, { timeout: 3000 }).then(() => true, () => false);
    const colours = () => p.evaluate(() => ["cf-cb", "cf-light"]
      .map((id) => getComputedStyle(document.getElementById(id)).backgroundColor).join(" vs untouched "));
    check(await sameBg(), `tap test: switch turned off by a tap has background ${await colours()}`);
    // What is really on screen, straight after the tap: same colour as an untouched OFF switch.
    await settled();
    const tappedPx = await avgColour(p, await sw.screenshot());
    const restPx = await avgColour(p, await untouched.screenshot());
    check(tappedPx.every((v, i) => Math.abs(v - restPx[i]) <= 4),
      `tap test: on screen the switch just tapped OFF is rgb(${tappedPx}) but an untouched OFF switch is rgb(${restPx})`);
    await shot(p, "comfort-switch-after-tap-phone");
    // The pointer still resting on it (a stuck hover) changes nothing either.
    await sw.hover();
    check(await sameBg(), `tap test: hovered OFF switch has background ${await colours()}`);
    await p.locator("#comfortDone").tap();
    await p.locator("#comfortPanel").waitFor({ state: "hidden" });
    check(!real(t.errors).length, real(t.errors).join(" | "));
  } finally { await t.close(); }

  // A damaged saved value: the page loads with defaults and can save again.
  const d = await open("desktop");
  try {
    await d.page.setViewportSize({ width: 1280, height: 800 });
    await d.context.addInitScript((k) => { if (!sessionStorage.getItem("seeded")) { sessionStorage.setItem("seeded", "1"); localStorage.setItem(k, "{not json"); } }, KEY);
    await d.page.goto(base + "/");
    await closeWelcome(d.page);
    await openPanel(d.page);
    check(!(await isOn(d.page, "light")), "damaged value: light theme turned on by itself");
    check(/Saved on this device/.test(await d.page.locator("#comfortNote").textContent()), "damaged value: panel claims saving is blocked");
    await d.page.locator("#cf-light").click();
    const stored = await d.page.evaluate((k) => localStorage.getItem(k), KEY);
    check(/"light":true/.test(stored || ""), `damaged value: new choice not saved (${stored})`);
    check(!real(d.errors).length, real(d.errors).join(" | "));
  } finally { await d.close(); }

  // Blocked storage: switches still work for this page, and the panel says they won't be kept.
  const b = await open("phone");
  try {
    await b.context.addInitScript(() => {
      Object.defineProperty(window, "localStorage", { get() { throw new DOMException("blocked", "SecurityError"); } });
    });
    await b.page.goto(base + "/");
    await closeWelcome(b.page);
    await openPanel(b.page);
    await b.page.locator("#cf-light").click();
    check(await htmlHas(b.page, "cf-light"), "blocked storage: light theme didn't apply");
    check(/blocks saving/.test(await b.page.locator("#comfortNote").textContent()), "blocked storage: panel doesn't explain");
    await checkFits(b.page, "blocked storage");
    await shot(b.page, "comfort-no-storage-phone");
  } finally { await b.close(); }
}
