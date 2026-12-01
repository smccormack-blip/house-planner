# House planner (Hillside House)

Interactive 3D planner for the Underhill ADU. Forked from `mccormackc127-vt/house-planner`.

Live page: `index.html` — a single self-contained file served by GitHub Pages.

## Editing

`index.html` is **generated**. Edit the sources, then rebuild:

| Path | What it is |
|---|---|
| `src/*.js` | the app (viewer, UI, lighting, model, plan, exports…) |
| `vendor/` | three.js and add-ons (leave alone unless upgrading) |
| `house-data.json` | the house model: walls, openings, rooms, objects, lighting |
| `designs.json` | saved design variants bundled with the page |
| `template/shell.html` | page markup + CSS (`{{HP_DATA}}` is where the data goes) |
| `build-config.json` | module order and page title |

```
python build.py          # rebuild index.html
python build.py --check  # is index.html current?
```

Commit both the source change and the rebuilt `index.html`.

## Render quality

Finishes → Render quality: **High** (ambient occlusion, bloom, anti-aliasing), **Standard** (no post-processing),
**Low** (integrated graphics: the 6 brightest fixtures on the current floor in real time, no fixture shadows,
cheaper sun shadow, no MSAA). The starting tier is picked from the GPU (older Intel HD/UHD → Low, Iris Xe →
Standard); resolution scales down automatically when frames are slow, and the tier drops if that isn't enough.
The view stops redrawing while nothing moves. Force a tier with `?quality=low|standard|high` in the URL.
