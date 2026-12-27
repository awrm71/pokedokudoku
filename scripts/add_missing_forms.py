#!/usr/bin/env python3
"""Add six forms the dataset was missing: the three Paldean Tauros breeds,
Bloodmoon Ursaluna, Origin Dialga and Origin Palkia.

    .venv\\Scripts\\python.exe scripts/add_missing_forms.py

Appends rows to data/pokedex.csv (existing lines are not touched) and refreshes
data/pokedex.parquet when it exists. Safe to run again. Like the other forms,
gen and region follow the original species. Origin forms are the same Pokémon
holding an item, so they also keep every move the normal form learns.
"""
import csv, io, json, pathlib, urllib.request
import pandas as pd

DATA = pathlib.Path(__file__).resolve().parent.parent / "data"
CSV, PQ = DATA / "pokedex.csv", DATA / "pokedex.parquet"
FORMS = [   # PokeAPI name, base key, display name, overrides
    ("tauros-paldea-combat-breed", "tauros", "Tauros (Paldea) Combat", {"is_regional_form": True}),
    ("tauros-paldea-blaze-breed", "tauros", "Tauros (Paldea) Blaze", {"is_regional_form": True}),
    ("tauros-paldea-aqua-breed", "tauros", "Tauros (Paldea) Aqua", {"is_regional_form": True}),
    # Bloodmoon Ursaluna doesn't evolve from Ursaring.
    ("ursaluna-bloodmoon", "ursaluna", "Ursaluna Bloodmoon",
     {"is_alt_form": True, "evo_position": "none", "evolves_by_item": False}),
    ("dialga-origin", "dialga", "Dialga Origin", {"is_alt_form": True}),
    ("palkia-origin", "palkia", "Palkia Origin", {"is_alt_form": True}),
]


def fetch(name):
    req = urllib.request.Request(f"https://pokeapi.co/api/v2/pokemon/{name}", headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def main():
    raw = CSV.read_bytes()
    eol = "\r\n" if b"\r\n" in raw[:20000] else "\n"
    df = pd.read_csv(CSV, keep_default_na=False)
    rows = []
    for name, base_key, display, over in FORMS:
        if (df["key"] == name).any():
            print("already there:", name)
            continue
        p = fetch(name)
        row = df[df["key"] == base_key].iloc[0].to_dict()
        types = [t["type"]["name"] for t in sorted(p["types"], key=lambda t: t["slot"])]
        abilities = [a["ability"]["name"] for a in p["abilities"]]
        moves = [m["move"]["name"] for m in p["moves"]]
        if name.endswith("-origin"):
            own = set(moves)
            moves += [m for m in __import__("ast").literal_eval(row["moves"]) if m not in own]
        row.update(key=name, display_name=display, pokemon_id=p["id"],
                   type1=types[0], type2=types[1] if len(types) > 1 else "",
                   is_default=False, is_monotype=len(types) == 1, is_dual_type=len(types) == 2,
                   has_mega=False, has_gmax=False, is_regional_form=False, is_alt_form=False,
                   abilities=str(abilities), moves=str(moves))
        have, can = {a.replace("-", "_") for a in abilities}, {m.replace("-", "_") for m in moves}
        for c in df.columns:
            if c.startswith("has_ability_"):
                row[c] = c[12:] in have
            elif c.startswith("learns_"):
                row[c] = c[7:] in can
        row.update(over)
        rows.append([row[c] for c in df.columns])
        print("added:", name)
    if rows:
        buf = io.StringIO()
        csv.writer(buf, lineterminator=eol).writerows(rows)
        CSV.write_bytes(raw + (b"" if raw.endswith(b"\n") else eol.encode()) + buf.getvalue().encode("utf-8"))
    if PQ.exists():
        # The live site reads the CSV, so the local copy is rebuilt from it.
        new = pd.read_csv(CSV)
        new["type2"] = new["type2"].fillna("")
        new.to_parquet(PQ, index=False)
        print("parquet rebuilt:", len(new))


if __name__ == "__main__":
    main()
