#!/usr/bin/env python3
"""Builds the terminal page: inlines web/engine.js into web/terminal.src.html and writes
crates/server/src/assets/terminal.html (compiled into the binary) and docs/index.html
(the GitHub Pages demo). Run it after editing anything in web/."""
from pathlib import Path

root = Path(__file__).resolve().parent.parent
src = (root / "web" / "terminal.src.html").read_text()
engine = (root / "web" / "engine.js").read_text()
marker = "<script>/*ENGINE*/</script>"
assert src.count(marker) == 1, "terminal.src.html must contain the engine marker once"
page = src.replace(marker, "<script>\n" + engine + "</script>")
for out in (root / "crates" / "server" / "src" / "assets" / "terminal.html", root / "docs" / "index.html"):
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(page)
    print(f"wrote {out.relative_to(root)} ({len(page.encode()) / 1024:.1f} KB)")
