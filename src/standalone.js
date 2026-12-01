// Builds a single, self-contained HTML file of the planner (all code, styles and designs inlined) that
// opens by double-click — no server, no install. Runs in the browser (Share → "Download app file") and in
// Node (tools/build-standalone.mjs). Modules are kept as ES modules: each is loaded from a Blob URL through
// an import map created at start-up, so the code is byte-for-byte the same as the served app.

const BARE = { three: 'vendor/three.module.js', 'three-mesh-bvh': 'vendor/three-mesh-bvh.module.js', 'three-gpu-pathtracer': 'vendor/three-gpu-pathtracer.module.js' };
const PREFIX = [['three/addons/', 'vendor/addons/'], ['three/examples/jsm/', 'vendor/addons/'], ['@hp/', '']];
// static `import … from '…'`, side-effect `import '…'`, `export … from '…'`, dynamic `import('…')`
const IMPORT_RE = /(\bimport\s*(?:[\w$*{}\s,]+?\s*from\s*)?|\bexport\s*(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s*from\s*|\bimport\s*\(\s*)(['"])([^'"\n]+)\2/g;

function normalize(path) {
  const out = [];
  for (const part of path.split('/')) { if (part === '..') out.pop(); else if (part && part !== '.') out.push(part); }
  return out.join('/');
}
function resolveSpec(spec, from) {
  if (BARE[spec]) return BARE[spec];
  for (const [p, r] of PREFIX) if (spec.startsWith(p)) return r + spec.slice(p.length);
  if (spec.startsWith('./') || spec.startsWith('../')) return normalize(from.split('/').slice(0, -1).join('/') + '/' + spec);
  return null;
}

/** crawl the module graph from `entry`, returning { path: rewrittenSource } */
export async function collectModules(readText, entry = 'src/app.js') {
  const mods = {}, queue = [entry];
  while (queue.length) {
    const path = queue.shift();
    if (path in mods) continue;
    const src = await readText(path);
    mods[path] = src.replace(IMPORT_RE, (m, head, q, spec) => {
      const dep = resolveSpec(spec, path);
      if (!dep) return m;
      if (!(dep in mods) && !queue.includes(dep)) queue.push(dep);
      return `${head}${q}@hp/${dep}${q}`;
    });
  }
  return mods;
}

const SHELL = `<div id="shell">
  <header id="topbar"></header>
  <nav id="rail"></nav>
  <main id="viewport">
    <div id="walk-hint" hidden>
      <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> or arrows to move · <b>drag</b> to look around · <kbd>Shift</kbd> faster · <kbd>E</kbd> switch a light · <kbd>1</kbd> leave
    </div>
    <div id="toasts"></div>
  </main>
  <aside id="panel"></aside>
  <footer id="status"></footer>
</div>
<div id="loading">Loading the planner…</div>`;

// bootstrap: Blob URL per module → import map → start the app. (Classic script so it runs before any module.)
const BOOT = `(function () {
  var data = JSON.parse(document.getElementById('hp-data').textContent);
  var imports = {};
  for (var p in data.modules) imports['@hp/' + p] = URL.createObjectURL(new Blob([data.modules[p]], { type: 'text/javascript' }));
  window.__HP_EMBED = { reference: data.reference, designs: data.designs || [], builtAt: data.builtAt, title: data.title, data: data };
  var im = document.createElement('script'); im.type = 'importmap'; im.textContent = JSON.stringify({ imports: imports });
  document.head.appendChild(im);
  var m = document.createElement('script'); m.type = 'module'; m.textContent = "import '@hp/src/app.js';";
  m.onerror = function () { document.getElementById('loading').textContent = 'This browser could not start the planner. Please open the file in a current version of Chrome, Edge, Firefox or Safari.'; };
  document.body.appendChild(m);
})();`;

/** JSON that is safe inside a <script> element */
const scriptJSON = (obj) => JSON.stringify(obj).replace(/[<\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

/**
 * @param {object} o
 * @param {(path:string)=>Promise<string>} [o.readText]  reads app files (relative to /app); not needed if o.modules given
 * @param {object} [o.modules]  pre-collected modules (re-export from a standalone file)
 * @param {string} o.css        styles.css contents
 * @param {object} o.reference  the design the file opens with
 * @param {Array}  [o.designs]  extra saved designs to bundle ({ name, doc, thumb })
 * @param {string} [o.title]
 */
export async function buildStandaloneHTML({ readText, modules, css, reference, designs = [], title = 'House Planner' }) {
  const mods = modules || await collectModules(readText);
  const data = { modules: mods, reference, designs, title, builtAt: new Date().toISOString() };
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(title)}</title>
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover">
<!-- Self-contained 3D house planner. Open this file in Chrome, Edge, Firefox or Safari — no install or internet needed. -->
<style>${css.replace(/<\/style/gi, '<\\/style')}</style>
</head>
<body>
${SHELL}
<script type="application/json" id="hp-data">${scriptJSON(data)}</script>
<script>${BOOT}</script>
</body>
</html>
`;
}
