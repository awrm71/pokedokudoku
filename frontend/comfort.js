/* ============================================================================
   comfort.js — comfort settings: one gear button, four switches.
   ----------------------------------------------------------------------------
     • Light theme
     • Colorblind-safe right/wrong colours (blue and orange, plus ✓ and ✕)
     • Less motion (starts on when the device asks for reduced motion)
     • Vibration on right and wrong picks (only where the phone can vibrate)

   Loaded in <head> on index.html and cube.html, before the page draws, so
   the saved look is on the very first paint (no flash of the dark theme).
   The button and panel are added once the page has loaded.
   Saved on this device only (localStorage). If storage is blocked the
   switches still work until the page is closed, and the panel says so.
   ============================================================================ */
(function () {
  "use strict";

  const KEY = "route81_comfort";
  const root = document.documentElement;
  const reduced = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  const coarse = window.matchMedia ? window.matchMedia("(pointer: coarse)") : null;
  // Vibration: the API exists and this is a touch device (desktop Chrome has
  // the API but nothing to buzz).
  const canBuzz = typeof navigator !== "undefined" && typeof navigator.vibrate === "function" && !!coarse?.matches;
  const LIGHT_BAR = "#f4efe4";

  let saved = {};          // only what the player chose; missing = default
  let storageOk = true;
  // Declared up here because apply() (run straight away below) reads them.
  let btn = null;
  let panel = null;
  let openedAt = 0;

  function read() {
    let raw = null;
    try {
      raw = window.localStorage.getItem(KEY);
    } catch (_) {
      storageOk = false;     // blocked: keep this page's choices
      return;
    }
    // A damaged or old saved value just means "defaults".
    let v = {};
    try { v = raw ? JSON.parse(raw) : {}; } catch (_) { v = {}; }
    saved = v && typeof v === "object" && !Array.isArray(v) ? v : {};
  }

  function write() {
    try {
      window.localStorage.setItem(KEY, JSON.stringify(saved));
      storageOk = true;
    } catch (_) {
      storageOk = false;
    }
  }

  // The settings in force right now (saved choice, else the default).
  function current() {
    return {
      light: saved.light === true,
      cb: saved.cb === true,
      calm: typeof saved.calm === "boolean" ? saved.calm : !!reduced?.matches,
      buzz: canBuzz && saved.buzz === true,
    };
  }

  let barColor = null;     // the page's own theme-color, put back when leaving light
  function apply() {
    const c = current();
    root.classList.toggle("cf-light", c.light);
    root.classList.toggle("cf-cb", c.cb);
    root.classList.toggle("cf-calm", c.calm);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      if (barColor === null) barColor = meta.getAttribute("content") || "";
      meta.setAttribute("content", c.light ? LIGHT_BAR : barColor);
    }
    syncPanel();
  }

  read();
  apply();

  // Follow the device's motion setting until the player picks one.
  reduced?.addEventListener?.("change", () => { if (typeof saved.calm !== "boolean") apply(); });
  // A second tab changed the settings: match it.
  window.addEventListener("storage", (e) => { if (e.key === KEY) { read(); apply(); } });

  function set(name, on) {
    if (!["light", "cb", "calm", "buzz"].includes(name)) return;
    saved[name] = !!on;
    write();
    apply();
    if (name === "buzz" && on) buzz("ok");
  }

  // Called by app.js after a pick is checked.
  function buzz(kind) {
    if (!current().buzz) return;
    try { navigator.vibrate(kind === "err" ? [40, 60, 40] : 15); } catch (_) { /* not allowed right now */ }
  }

  // ── Panel ──────────────────────────────────────────────────────────────────
  const ROWS = [
    { key: "light", name: "Light theme", desc: "Light background, dark text." },
    { key: "cb", name: "Colorblind-safe colors", desc: "Blue for right, orange for wrong, with ✓ and ✕." },
    { key: "calm", name: "Less motion", desc: "Stops moving sprites, shakes and slides." },
    { key: "buzz", name: "Vibration", desc: "A short buzz on right and wrong picks." },
  ];

  const GEAR = '<svg viewBox="0 0 11 11" width="22" height="22" shape-rendering="crispEdges" aria-hidden="true" focusable="false">'
    + '<path fill="currentColor" d="M4 0h3v2h-3zM4 9h3v2h-3zM0 4h2v3h-2zM9 4h2v3h-2zM1 1h2v2h-2zM8 1h2v2h-2zM1 8h2v2h-2zM8 8h2v2h-2z'
    + 'M3 2h5v1h1v5h-1v1h-5v-1h-1v-5h1zM4 4v3h3v-3z" fill-rule="evenodd"/></svg>';

  function build() {
    const bar = document.querySelector(".topbar-actions");
    if (!bar || document.getElementById("comfortBtn")) return;

    btn = document.createElement("button");
    btn.type = "button";
    btn.id = "comfortBtn";
    btn.className = "icon-btn cf-btn";
    btn.setAttribute("aria-label", "Comfort settings");
    btn.setAttribute("aria-haspopup", "dialog");
    btn.setAttribute("aria-controls", "comfortPanel");
    btn.innerHTML = `<span class="cf-gear">${GEAR}</span><span class="icon-btn-label">Settings</span>`;
    bar.appendChild(btn);

    panel = document.createElement("dialog");
    panel.id = "comfortPanel";
    panel.className = "cf-panel";
    panel.setAttribute("aria-labelledby", "comfortTitle");
    panel.innerHTML = `
      <div class="cf-inner">
        <div class="cf-head">
          <h2 id="comfortTitle">Comfort</h2>
          <button type="button" class="cf-close" id="comfortClose" aria-label="Close settings">✕</button>
        </div>
        <div class="cf-rows">
          ${ROWS.map((r) => `
          <div class="cf-row" id="cf-row-${r.key}">
            <span class="cf-text">
              <span class="cf-name" id="cf-name-${r.key}">${r.name}</span>
              <span class="cf-desc">${r.desc}</span>
            </span>
            <button type="button" class="cf-switch" role="switch" id="cf-${r.key}" data-key="${r.key}"
              aria-checked="false" aria-labelledby="cf-name-${r.key}"><span class="cf-knob" aria-hidden="true"></span></button>
          </div>`).join("")}
        </div>
        <p class="cf-note" id="comfortNote" role="status"></p>
        <button type="button" class="cf-done" id="comfortDone">Done</button>
      </div>`;
    document.body.appendChild(panel);

    // Vibration only where the phone supports it.
    panel.querySelector("#cf-row-buzz").hidden = !canBuzz;

    btn.addEventListener("click", open);
    panel.querySelector("#comfortClose").addEventListener("click", close);
    panel.querySelector("#comfortDone").addEventListener("click", close);
    // A tap on the dim area around the panel closes it (not the second tap of
    // a quick double tap on the gear, which lands there too).
    panel.addEventListener("click", (e) => { if (e.target === panel && Date.now() - openedAt > 500) close(); });
    panel.querySelectorAll(".cf-switch").forEach((sw) => {
      sw.addEventListener("click", () => set(sw.dataset.key, sw.getAttribute("aria-checked") !== "true"));
    });
    syncPanel();
  }

  function syncPanel() {
    if (!panel) return;
    const c = current();
    panel.querySelectorAll(".cf-switch").forEach((sw) => {
      sw.setAttribute("aria-checked", c[sw.dataset.key] ? "true" : "false");
    });
    const note = panel.querySelector("#comfortNote");
    const lines = [];
    if (typeof saved.calm !== "boolean" && reduced?.matches) lines.push("Less motion is on because your device asks for it.");
    lines.push(storageOk ? "Saved on this device." : "This browser blocks saving, so these reset when you close the page.");
    note.textContent = lines.join(" ");
  }

  function open() {
    if (!panel) return;
    read();
    apply();
    if (!panel.open) {
      openedAt = Date.now();
      if (typeof panel.showModal === "function") panel.showModal();
      else panel.setAttribute("open", "");
    }
    btn?.setAttribute("aria-expanded", "true");
  }

  function close() {
    if (!panel) return;
    if (typeof panel.close === "function" && panel.open) panel.close();
    else panel.removeAttribute("open");
    btn?.setAttribute("aria-expanded", "false");
  }

  // Less motion also stops the moving Pokémon in the Pokédex (motion.js only
  // checks the device setting, so its entry points are wrapped here; board
  // squares are hidden by comfort.css).
  function wrapMotion() {
    const m = window.PDD_MOTION;
    if (!m || m.__cfWrapped) return;
    ["play", "celebrate", "hero"].forEach((fn) => {
      const orig = m[fn];
      if (typeof orig !== "function") return;
      m[fn] = function () { if (current().calm) return undefined; return orig.apply(this, arguments); };
    });
    m.__cfWrapped = true;
  }

  // Cube page: cube.js marks a wrong pick with .err (shake) and a placed
  // Pokémon with .pop on its square. Watch for those so vibration works there
  // too without changing cube.js. Only does anything if vibration is on.
  function watchCube() {
    const cube = document.getElementById("rkCube");
    if (!cube || !canBuzz || typeof MutationObserver !== "function") return;
    new MutationObserver((list) => {
      for (const m of list) {
        const el = m.target;
        if (!el.classList || !el.classList.contains("st")) continue;
        const was = " " + (m.oldValue || "") + " ";
        if (el.classList.contains("err") && !was.includes(" err ")) { buzz("err"); return; }
        if (el.classList.contains("pop") && !was.includes(" pop ")) { buzz("ok"); return; }
      }
    }).observe(cube, { subtree: true, attributes: true, attributeFilter: ["class"], attributeOldValue: true });
  }

  function init() {
    build();
    wrapMotion();
    watchCube();
    if (btn) btn.setAttribute("aria-expanded", "false");
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();

  window.PDD_COMFORT = { get: current, set, buzz, open, close, canBuzz };
})();
