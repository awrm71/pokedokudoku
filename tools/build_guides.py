"""Build the data-driven guide pages from the live Pokémon data.

    python tools/build_guides.py

Writes frontend/categories.html and frontend/hardest-squares.html. Run it again
whenever the data or the category list changes; the numbers come straight from
the same rule masks the boards use, so the pages never drift from the game.
"""
from __future__ import annotations

import html
import itertools
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import api_main as app  # noqa: E402  (loads data, rules and masks)
sys.path.insert(0, str(ROOT / "tools"))
from page_shell import FOOT, TODAY, esc, head  # noqa: E402

df = app.df_play
rules = app.rules
masks = app.rule_masks
label = {rid: app.compact_rule_label(r.label).replace("Pokemon", "Pokémon") for rid, r in rules.items()}
SKIP = {"not_legendary", "evo_premature"}  # internal / duplicate of Baby
TOTAL = len(df)

FAMILIES = [
    ("Types", lambda r: r.startswith("type_")),
    ("Regions", lambda r: r.startswith("region_")),
    ("Evolution", lambda r: r.startswith(("evo_", "evolves_by_")) or r in {"branched", "baby"}),
    ("Special", lambda r: r in {"legendary", "mythical", "starter", "fossil", "ultra_beast",
                                "paradox", "mega", "gmax", "regional_form", "single_type", "dual_type"}),
    ("Moves", lambda r: r.startswith("move_")),
    ("Abilities", lambda r: r.startswith("ability_")),
]


def fam_of(rid):
    for name, test in FAMILIES:
        if test(rid):
            return name
    return None


RIDS = [r for r in rules if r not in SKIP and fam_of(r)]


def names(mask, n=None, famous_first=True):
    sub = df[mask]
    if famous_first:
        sub = sub.sort_values(["is_default", "pokemon_id"], ascending=[False, True])
    out = sub["display_name"].tolist()
    return out if n is None else out[:n]


# ---------------------------------------------------------------- categories
def build_categories():
    counts = {r: int(masks[r].sum()) for r in RIDS}
    body = [head(
        "Every category, with numbers",
        f"How many Pokémon fit each of Route 81's {len(RIDS)} categories, with example answers. "
        "Types, regions, evolution, moves and abilities, counted from the game's own data.",
        "categories.html")]
    body.append(f"""      <h1>Every category, with numbers</h1>
      <p class="lede">Route 81 has {len(RIDS)} categories. This page counts how many of the {TOTAL:,} playable Pokémon and forms fit each one, straight from the data the boards are built from. Small numbers are the categories to plan around.</p>
      <p class="muted">Counts include Mega, Gigantamax and regional forms, since each one is its own answer. Last rebuilt {TODAY:%B} {TODAY.day}, {TODAY.year}.</p>
""")
    jump = " · ".join(f'<a href="#{n.lower()}">{n}</a>' for n, _ in FAMILIES)
    body.append(f'      <p class="jump">Jump to: {jump}</p>\n')

    for fam, test in FAMILIES:
        rids = sorted((r for r in RIDS if test(r)), key=lambda r: counts[r])
        lo, hi = rids[0], rids[-1]
        body.append(f'      <h2 id="{fam.lower()}">{fam} ({len(rids)})</h2>\n')
        body.append(f"      <p>Tightest: <strong>{esc(label[lo])}</strong> with {counts[lo]}. "
                    f"Widest: <strong>{esc(label[hi])}</strong> with {counts[hi]}.</p>\n")
        body.append('      <table class="stats"><thead><tr><th>Category</th><th>Pokémon</th><th>Share</th><th>For example</th></tr></thead><tbody>\n')
        for r in rids:
            ex = ", ".join(esc(n) for n in names(masks[r], 3))
            body.append(f"        <tr><td>{esc(label[r])}</td><td>{counts[r]}</td>"
                        f"<td>{counts[r] / TOTAL:.0%}</td><td>{ex}</td></tr>\n")
        body.append("      </tbody></table>\n")

    # Most flexible Pokémon: fit the most categories.
    fit = sum(masks[r].astype(int) for r in RIDS)
    top = df.assign(_fit=fit.values).sort_values(["_fit", "pokemon_id"], ascending=[False, True]).head(15)
    body.append("""      <h2 id="flexible">The most flexible Pokémon</h2>
      <p>These fit the most categories at once, mostly because they learn a huge spread of moves. They are the ones worth holding back until the board forces your hand.</p>
      <ol class="flex">
""")
    for _, row in top.iterrows():
        body.append(f"        <li>{esc(row['display_name'])} <span class=\"muted\">fits {int(row['_fit'])}</span></li>\n")
    body.append("      </ol>\n")
    body.append(FOOT)
    (ROOT / "frontend" / "categories.html").write_text("".join(body), encoding="utf-8")


# ----------------------------------------------------------- hardest squares
def build_hardest():
    core = [r for r in RIDS if fam_of(r) in {"Types", "Regions", "Evolution", "Special"}]
    pairs = []
    for a, b in itertools.combinations(core, 2):
        if fam_of(a) == fam_of(b) and fam_of(a) != "Special":
            continue  # same family: usually impossible or overlapping, never on a board together
        m = masks[a] & masks[b]
        n = int(m.sum())
        if 1 <= n <= 2:
            pairs.append((n, label[a], label[b], names(m)))
    pairs.sort(key=lambda p: (p[0], p[1], p[2]))
    ones = [p for p in pairs if p[0] == 1]
    twos = [p for p in pairs if p[0] == 2]

    # Type x region grid: how many answers each square has.
    types = sorted((r for r in core if r.startswith("type_")), key=lambda r: label[r])
    regions = [f"region_{x}" for x in ["kanto", "johto", "hoenn", "sinnoh", "unova", "kalos",
                                       "alola", "galar", "hisui", "paldea"]]

    body = [head(
        "The hardest squares",
        f"The Route 81 pairings with only one or two possible answers: {len(ones)} squares with a single "
        "answer, plus a type-by-region table of how many Pokémon fit every combination.",
        "hardest-squares.html")]
    body.append(f"""      <h1>The hardest squares</h1>
      <p class="lede">Some row and column pairs leave almost no room. These are every pairing of the main categories (types, regions, evolution and special groups) that only one or two Pokémon can fill. If one shows up on your board, fill it first, before something else uses the answer.</p>
      <p class="muted">Moves and abilities are left out here because the lists would run to hundreds of rows. Last rebuilt {TODAY:%B} {TODAY.day}, {TODAY.year}.</p>

      <h2>Only one answer ({len(ones)})</h2>
      <table class="stats"><thead><tr><th>Row</th><th>Column</th><th>The only answer</th></tr></thead><tbody>
""")
    for _, a, b, ns in ones:
        body.append(f"        <tr><td>{esc(a)}</td><td>{esc(b)}</td><td>{esc(ns[0])}</td></tr>\n")
    body.append(f"""      </tbody></table>

      <h2>Only two answers ({len(twos)})</h2>
      <table class="stats"><thead><tr><th>Row</th><th>Column</th><th>The two answers</th></tr></thead><tbody>
""")
    for _, a, b, ns in twos:
        body.append(f"        <tr><td>{esc(a)}</td><td>{esc(b)}</td><td>{esc(' and '.join(ns))}</td></tr>\n")
    body.append("""      </tbody></table>

      <h2>Types by region</h2>
      <p>How many Pokémon fit each type and region square. A dash means none do, so that pair never appears on a board.</p>
      <div class="wide"><table class="grid"><thead><tr><th></th>
""")
    body.append("".join(f"<th>{esc(label[r])}</th>" for r in regions) + "</tr></thead><tbody>\n")
    for t in types:
        cells = []
        for g in regions:
            n = int((masks[t] & masks[g]).sum())
            cls = ' class="lo"' if 0 < n <= 2 else ""
            cells.append(f"<td{cls}>{n if n else '–'}</td>")
        body.append(f"        <tr><th>{esc(label[t])}</th>{''.join(cells)}</tr>\n")
    body.append("      </tbody></table></div>\n")
    body.append(FOOT)
    (ROOT / "frontend" / "hardest-squares.html").write_text("".join(body), encoding="utf-8")


if __name__ == "__main__":
    build_categories()
    build_hardest()
    print("wrote categories.html and hardest-squares.html")
