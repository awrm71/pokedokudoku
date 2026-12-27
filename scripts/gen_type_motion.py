"""Generate frontend/type-motion.css: small looping animations for type icons.

Only the icon inside a board header moves. Each frame is a 9x9 bitmap (# = filled)
in the same box and colour as the still icon, so nothing on the page shifts.
PLAY lists the frames in order, one per tick. Run from the repo root:
    python scripts/gen_type_motion.py
"""
import re, urllib.parse
src = open("scripts/gen_type_icons.py", encoding="utf8").read()
BASE = dict(re.findall(r'"(\w+)": """\n(.*?)"""', src, re.S))

def edit(base, rows=None, off=(), on=()):
    """Copy a bitmap with whole rows replaced, then pixels (x, y) cleared or filled."""
    g = [list(r) for r in BASE[base].strip("\n").split("\n")]
    for y, r in (rows or {}).items(): g[y] = list(r)
    for x, y in off: g[y][x] = "."
    for x, y in on:
        assert g[y][x] == ".", (base, x, y)
        g[y][x] = "#"
    return "\n".join("".join(r) for r in g)

RIGHT = {0: ".....#...", 1: "....##..."}
LEFT = {0: "...#.....", 1: "...##...."}
SHINE = [(3, 5), (3, 6)]                     # the still drop's own highlight
fill = lambda *px: edit("water", on=[p for p in SHINE if p not in px], off=[p for p in px if p not in SHINE])
F = {
# The flame's body never moves. The tip sways, and the small side tongue breaks off and rises as a spark.
"fire": [BASE["fire"], edit("fire", RIGHT),
         edit("fire", off=[(7, 3)], on=[(7, 2)]),
         edit("fire", LEFT, off=[(7, 3)], on=[(7, 1)]),
         edit("fire", LEFT, off=[(7, 3)], on=[(7, 0)]),
         edit("fire", off=[(7, 3)])],
# The drop's outline never changes. Only its highlight slides down.
"water": [BASE["water"], fill((3, 6)), fill(), fill((3, 3)), fill((3, 3), (3, 4)), fill((3, 4), (3, 5))],
# The bolt never breaks. A short spark jumps off each side in turn.
"electric": [BASE["electric"],
             edit("electric", on=[(1, 0), (0, 1)]), edit("electric", on=[(8, 6), (7, 7)])],
# A glint slides across the ball.
"normal": [BASE["normal"], edit("normal", off=[(2, 2), (2, 3)]), edit("normal", off=[(3, 1), (2, 2)]), edit("normal", off=[(4, 1), (5, 1)]), edit("normal", off=[(6, 2), (6, 3)])],
# The leaf's tip bends in a breeze.
"grass": [BASE["grass"], edit("grass", {0: "...#####.", 1: ".#######."}), edit("grass", {0: "...#####.", 1: ".#######.", 2: "#######..", 3: "#####.#.."})],
# The tips glitter, straight ones then slanted ones.
"ice": [BASE["ice"], edit("ice", off=[(4, 0), (8, 4), (4, 8), (0, 4)]), edit("ice", off=[(1, 1), (7, 1), (1, 7), (7, 7)])],
# The fist pulls back, then jabs.
"fighting": [BASE["fighting"], "\n".join(r[1:] + "." for r in BASE["fighting"].strip("\n").split("\n"))],
# The big bubble swells, pops and comes back.
"poison": [BASE["poison"], edit("poison", {1: "....#...#", 2: "....#...#"}), edit("poison", {0: "....#...#", 1: ".........", 2: ".........", 3: "....#...#"}),
           edit("poison", {0: ".........", 1: ".........", 2: "......#..", 3: "........."}), edit("poison", {0: ".........", 1: ".....###.", 2: ".....###.", 3: "......#.."})],
# A tremor runs down through the layers.
"ground": [BASE["ground"], edit("ground", {4: ".########", 6: "########."}), edit("ground", {6: ".########", 8: "########."}), edit("ground", {8: ".########"})],
# The wing beats.
"flying": [BASE["flying"], edit("flying", {0: ".........", 1: "........#", 2: "......###", 3: "...######"}), edit("flying", {0: ".........", 1: ".........", 2: "........#", 3: "....#####"})],
# The eye pulses from the middle out.
"psychic": [BASE["psychic"], edit("psychic", {3: "#.......#", 4: "#...#...#", 5: "#.......#"}), edit("psychic", {3: "#...#...#", 4: "#..###..#", 5: "#...#...#"}), edit("psychic", {4: "#.#####.#"})],
# Legs and feelers take turns.
"bug": [BASE["bug"], edit("bug", {0: "..#...#..", 4: ".#.#.#.#.", 5: "#########", 6: ".#.#.#.#.", 7: "#########", 8: ".#.....#."})],
# Pebbles hop off the boulder.
"rock": [BASE["rock"], edit("rock", on=[(0, 2), (8, 0)]), edit("rock", on=[(0, 1)]), edit("rock", on=[(0, 3)])],
# The hem ripples, and it blinks.
"ghost": [BASE["ghost"], edit("ghost", {8: "##.##.##."}), edit("ghost", {8: ".##.##.##"}), edit("ghost", {2: "#########"})],
# The wings beat.
"dragon": [BASE["dragon"], edit("dragon", {0: ".........", 1: "#.......#", 2: "##.....##", 3: "###...###"}), edit("dragon", {0: ".........", 1: ".........", 2: "#.......#", 3: "###...###"})],
# A star twinkles inside the moon.
"dark": [BASE["dark"], edit("dark", on=[(6, 4)]), edit("dark", on=[(6, 4), (5, 4), (7, 4), (6, 3), (6, 5)])],
# A glint runs round the nut.
"steel": [BASE["steel"], edit("steel", off=[(2, 1)]), edit("steel", off=[(4, 1)]), edit("steel", off=[(6, 1)]), edit("steel", off=[(7, 4)])],
# The sparkle shrinks and small ones answer it.
"fairy": [BASE["fairy"], edit("fairy", {0: ".........", 4: ".#######.", 8: "........."}, on=[(1, 1), (7, 7)]), edit("fairy", {0: ".........", 4: ".#######.", 8: "........."}, on=[(7, 1), (1, 7)])],
}
# type: (seconds per tick, frame order)
PLAY = {
  "fire": (0.13, [0, 0, 1, 1, 2, 3, 4, 5, 0, 1, 0, 5]),
  "water": (0.14, [0, 0, 0, 0, 0, 1, 2, 2, 3, 4, 5, 0]),
  "electric": (0.10, [0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 2, 2, 0, 0]),
  "normal": (0.13, [0]*9 + [1, 2, 3, 4, 0]),
  "grass": (0.20, [0, 0, 0, 0, 1, 2, 2, 1, 0, 1]),
  "ice": (0.18, [0, 0, 0, 0, 1, 0, 2, 0, 0, 1]),
  "fighting": (0.12, [0]*8 + [1, 1, 1, 0, 1, 0, 0]),
  "poison": (0.15, [0]*7 + [1, 2, 3, 4, 4, 0]),
  "ground": (0.12, [0]*9 + [1, 2, 3, 0, 1, 2, 3]),
  "flying": (0.13, [0, 0, 0, 0, 1, 2, 1, 0, 1, 2, 1, 0]),
  "psychic": (0.17, [0, 0, 0, 3, 1, 2, 0, 0, 3, 1, 2]),
  "bug": (0.13, [0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 1, 0]),
  "rock": (0.12, [0]*9 + [3, 1, 2, 3, 0]),
  "ghost": (0.20, [0, 0, 1, 1, 0, 0, 2, 2, 0, 3]),
  "dragon": (0.14, [0, 0, 0, 0, 0, 1, 2, 1, 0, 1, 2, 1]),
  "dark": (0.18, [0, 0, 0, 1, 2, 2, 1, 0, 0, 0]),
  "steel": (0.12, [0]*9 + [1, 2, 3, 4, 0]),
  "fairy": (0.20, [0, 0, 0, 1, 1, 0, 0, 2, 2]),
}
GAP = 2  # empty columns between frames, so a neighbour never leaks in when the icon is a fractional size
SCOPE = [".type-badge-custom", ".rc-tile"]          # board headers, Cube rule chips
sel = lambda t="": ",\n".join(f"{s} .px-ti{t}" for s in SCOPE)
out = ["/* type-motion.css — generated by scripts/gen_type_motion.py; edit the frames there.",
"   The icon in a type header plays a short pixel loop. Size and colour come from the",
"   still icon (type-icons.css). Off for anyone who asks their device for less motion. */",
"@media (prefers-reduced-motion: no-preference) {",
"@keyframes px-ti-play { from { -webkit-mask-position: 0 0; mask-position: 0 0; } to { -webkit-mask-position: var(--ti-end) 0; mask-position: var(--ti-end) 0; } }"]
for t, (tick, order) in PLAY.items():
    n = len(order); rects = ""; size = n*(9+GAP)/9*100; end = (n-1)*(9+GAP)/(n*(9+GAP)-9)*100
    for i, k in enumerate(order):
        rows = F[t][k].strip("\n").split("\n")
        assert len(rows) == 9 and all(len(r) == 9 for r in rows), (t, k)
        for y, r in enumerate(rows):
            for m in re.finditer("#+", r):
                rects += f"M{i*(9+GAP)+m.start()} {y}h{len(m[0])}v1h-{len(m[0])}z"
    svg = f"<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 {(9+GAP)*n} 9' preserveAspectRatio='none' shape-rendering='crispEdges'><path d='{rects}'/></svg>"
    uri = "data:image/svg+xml," + urllib.parse.quote(svg, safe="/:=' ")
    out.append(f"""{sel('-'+t)} {{
  --ti: url("{uri}");
  -webkit-mask-size: {size:.3f}% 100%; mask-size: {size:.3f}% 100%;
  --ti-end: {end:.4f}%;
  animation: px-ti-play {tick*n:.2f}s steps({n}, jump-none) infinite;
}}""")
out += ["}"]
open("frontend/type-motion.css", "w", encoding="utf8", newline="\n").write("\n".join(out) + "\n")
print("wrote", ", ".join(PLAY))
