// Light theme on the screens around the Daily board: How to play, the Draft
// builder and the Cube must stay readable (contrast of at least 4.5 to 1).
import { worstContrast } from "./comfort.mjs";

const SCREENS = [
  ["howto", "/", "#howToBtn", "#howToDialog[open]", [".howto h2", ".howto-lede", ".howto-mode strong", ".howto-mode p", ".howto-tips li"]],
  ["draft", "/", "#modeDraftTab", ".db-title", [".db-title", ".db-kicker", ".db-summary", ".db-go"]],
  ["cube", "/cube.html", null, ".rc-name", [".rc-kind", ".rc-name", ".fl-name"]],
];

export default async ({ base, open, shot, check, sizes }) => {
  for (const size of sizes) for (const [name, path, button, ready, words] of SCREENS) {
    const s = await open(size);
    try {
      await s.context.addInitScript(() => {
        localStorage.setItem("pdd.seenHowTo", "1");
        localStorage.setItem("route81.cube54.seenHow", "1");
        localStorage.setItem("route81_comfort", JSON.stringify({ light: true }));
      });
      await s.page.goto(base + path, { waitUntil: "load" });
      if (button) await s.page.locator(button).click();
      await s.page.locator(ready).first().waitFor();
      await s.page.waitForTimeout(1200);
      const found = await s.page.evaluate((w) => w.filter((x) => !document.querySelector(x)), words);
      check(!found.length, `${name} ${size}: not on the page: ${found}`);
      const c = await worstContrast(s.page, words);
      check(c.ratio >= 4.5, `${name} ${size}: light theme contrast ${c.ratio}:1 at ${c.what}`);
      await shot(s.page, `comfort-light-${name}-${size}`);
      check(!s.errors.length, s.errors.join(" | "));
    } finally { await s.close(); }
  }
};
