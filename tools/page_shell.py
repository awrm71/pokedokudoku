"""Shared page shell for the reading pages (head, nav, footer)."""
import html
from datetime import date

TODAY = date.today()


def esc(s):
    return html.escape(str(s))


def head(title, desc, path):
    return f"""<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="theme-color" content="#121117" />
    <title>{esc(title)} · Route 81</title>
    <meta name="description" content="{esc(desc)}" />
    <link rel="canonical" href="https://route81.app/{path}" />
    <meta property="og:site_name" content="Route 81" />
    <meta property="og:title" content="{esc(title)} · Route 81" />
    <meta property="og:description" content="{esc(desc)}" />
    <meta property="og:image" content="https://route81.app/brand/og-image.png" />
    <meta name="twitter:card" content="summary_large_image" />
    <link rel="icon" href="/favicon.ico" sizes="48x48" />
    <link rel="icon" type="image/png" sizes="32x32" href="/brand/favicon-32.png" />
    <link rel="apple-touch-icon" href="/brand/apple-touch-icon.png" />
    <link rel="manifest" href="/site.webmanifest" />
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=Pixelify+Sans:wght@600&display=swap" rel="stylesheet" />
    <link rel="stylesheet" href="./pages.css" />
  </head>
  <body>
    <main>
      {nav(path)}
"""


def nav(cur):
    items = [("how-to-play.html", "How to play"), ("categories.html", "Categories"),
             ("hardest-squares.html", "Hardest squares"), ("updates.html", "Updates"),
             ("about.html", "About")]
    links = "".join(
        f'<a href="./{h}"{" aria-current=\"page\"" if h == cur else ""}>{t}</a>' for h, t in items)
    return f'<nav class="page-nav" aria-label="Site"><a class="home" href="/">Route 81</a>{links}</nav>'


FOOT = """
      <a class="cta" href="/">Play today's board</a>

      <footer class="page-foot">
        <p>Route 81 is a free fan-made game. Not affiliated with Nintendo, Game Freak, Creatures Inc. or The Pokémon Company. Pokémon names and sprites belong to their owners.</p>
        <p><a href="/">Play today's board</a> · <a href="./privacy.html">Privacy</a> · <a href="./terms.html">Terms</a> · <a href="mailto:hello@route81.app">hello@route81.app</a></p>
      </footer>
    </main>
  </body>
</html>
"""


