#!/usr/bin/env python3
"""Rebuild index.html (the single self-contained page served by GitHub Pages)
from the unpacked sources.

    python build.py            # writes index.html with a fresh build timestamp
    python build.py --check    # rebuilds keeping the existing timestamp and
                               # reports whether index.html is already current

Sources:
  src/, vendor/        JavaScript modules (order listed in build-config.json)
  house-data.json      the house model (walls, openings, rooms, objects, lighting...)
  designs.json         saved design variants bundled with the page
  template/shell.html  page markup + CSS; {{HP_DATA}} marks where the data goes
"""
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
TAG = '<script type="application/json" id="hp-data">'


def read(p):
    return (ROOT / p).read_text(encoding="utf-8", newline="") if isinstance(p, str) else p.read_text(encoding="utf-8", newline="")


def existing_built_at():
    try:
        html = read("index.html")
    except FileNotFoundError:
        return None
    m = re.search(r'"builtAt":"([^"]*)"', html[-400:]) or re.search(r'"builtAt":"([^"]*)"', html)
    return m.group(1) if m else None


def build(built_at):
    cfg = json.loads(read("build-config.json"))
    order = list(cfg["order"])
    # Pick up any new module files not yet listed, so adding a file "just works".
    for folder in ("src", "vendor"):
        for f in sorted((ROOT / folder).rglob("*.js")):
            rel = f.relative_to(ROOT).as_posix()
            if rel not in order:
                order.append(rel)
    modules = {p: read(p) for p in order if (ROOT / p).exists()}
    data = {
        "modules": modules,
        "reference": json.loads(read("house-data.json")),
        "designs": json.loads(read("designs.json")),
        "title": cfg["title"],
        "builtAt": built_at,
    }
    blob = json.dumps(data, separators=(",", ":"), ensure_ascii=False)
    # Keep the JSON from ever closing the <script> tag early.
    blob = blob.replace("<", "\\u003c").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
    shell = read("template/shell.html")
    assert "{{HP_DATA}}" in shell, "template/shell.html is missing {{HP_DATA}}"
    return shell.replace("{{HP_DATA}}", blob, 1)


def main():
    check = "--check" in sys.argv
    if check:
        built_at = existing_built_at()
    else:
        built_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + \
            f"{datetime.now(timezone.utc).microsecond // 1000:03d}Z"
    html = build(built_at)
    if check:
        current = read("index.html")
        ok = current == html
        print("index.html is up to date" if ok else "index.html is OUT OF DATE - run: python build.py")
        sys.exit(0 if ok else 1)
    (ROOT / "index.html").write_text(html, encoding="utf-8", newline="")
    print(f"Wrote index.html ({len(html.encode('utf-8')) / 1e6:.2f} MB, built {built_at})")


if __name__ == "__main__":
    main()
