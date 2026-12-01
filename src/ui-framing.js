// Framing tab: framing view layers, wall elevations (studs, openings, boxes, runs, bores), boxes-on-studs,
// circuits + panel schedule, cable runs & bore counts, and code checks.
import { ftIn } from '@hp/src/units.js';
import { MEMBER_TYPES, T } from '@hp/src/framing.js';
import { proposeElectrical, cableFor, PROTECT, CIRCUIT_COLORS, isReceptacle } from '@hp/src/wiring.js';
import { FIXTURES, newFixture } from '@hp/src/lighting.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const hex = (n) => '#' + n.toString(16).padStart(6, '0');
const SHORT = { outlet: 'R', outletUSB: 'R+USB', outletGFCI: 'GFCI', outlet240: '240', switch: 'S', sconce: 'Sconce', vanityBar: 'Vanity', smoke: 'Smoke' };
const compass = (v) => (Math.abs(v[0]) > Math.abs(v[1]) ? (v[0] > 0 ? 'east' : 'west') : (v[1] > 0 ? 'north' : 'south'));

let cssDone = false;
function css() {
  if (cssDone) return; cssDone = true;
  const st = document.createElement('style');
  st.textContent = `
  .fr-sec { border-top: 1px solid var(--line); margin-top: 10px; }
  .fr-sec > summary { cursor: pointer; padding: 10px 0 6px; font-size: 11px; letter-spacing: .07em; text-transform: uppercase; color: var(--muted); font-weight: 700; list-style: none; }
  .fr-sec > summary::before { content: '▸ '; } .fr-sec[open] > summary::before { content: '▾ '; }
  .fr-layers { display: flex; flex-wrap: wrap; gap: 6px; }
  .fr-legend { display: grid; grid-template-columns: 1fr 1fr; gap: 2px 10px; font-size: 11.5px; color: var(--ink-2); margin-top: 8px; }
  .fr-legend i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 5px; vertical-align: -1px; border: 1px solid rgba(0,0,0,.15); }
  .fr-tbl { width: 100%; border-collapse: collapse; font-size: 11.5px; }
  .fr-tbl th { text-align: left; font-weight: 600; color: var(--muted); padding: 3px 4px; border-bottom: 1px solid var(--line); }
  .fr-tbl td { padding: 3px 4px; border-bottom: 1px solid #f0f0ee; vertical-align: middle; }
  .fr-tbl input, .fr-tbl select { font-size: 11.5px; border: 1px solid var(--line); border-radius: 4px; padding: 2px 3px; background: #fff; width: 100%; }
  .fr-tbl input[type=color] { padding: 0; height: 20px; width: 24px; }
  .fr-sw { display: inline-block; width: 10px; height: 10px; border-radius: 50%; vertical-align: -1px; margin-right: 4px; }
  .fr-elev { width: 100%; border: 1px solid var(--line); border-radius: 6px; background: #fbfaf7; overflow: auto; max-height: 360px; }
  .fr-check { display: grid; grid-template-columns: 18px 1fr; gap: 6px; font-size: 12px; padding: 4px 0; border-bottom: 1px solid #f0f0ee; cursor: default; }
  .fr-check[data-go] { cursor: pointer; } .fr-check[data-go]:hover { background: var(--accent-soft); }
  .fr-check b { font-weight: 600; color: var(--muted); font-size: 11px; display: block; }
  .fr-pick { background: var(--accent-soft); border-radius: 6px; padding: 6px 8px; font-size: 12px; margin-top: 8px; }
  .fr-row { display: flex; gap: 6px; flex-wrap: wrap; margin: 6px 0; }
  .fr-small { font-size: 11.5px; color: var(--muted); }
  `;
  document.head.appendChild(st);
}

export function installFramingUI(UI) {
  UI.prototype._framing = function (pane) {
    css();
    const v = this.viewer, doc = this.store.doc, R = this.store.resolved;
    if (!v.framingView) v.setFramingView(true);
    const W = v.wiring, F = v.framing, L = v.framingLayers;
    const E = doc.electrical;
    this.framingOpen ??= { elev: true, boxes: false, circuits: true, runs: false, checks: true };
    const open = (k) => (this.framingOpen[k] ? 'open' : '');
    const nStuds = F ? F.members.filter((m) => ['stud', 'king', 'jack', 'cripple', 'backer'].includes(m.type)).length : 0;
    const wallsList = R.walls.filter((w) => w.kind === 'exterior' || w.kind === 'interior');
    this.framingWall ??= wallsList[0]?.id;
    const pick = v.framingPick;
    pane.innerHTML = `<h3>Framing & wiring</h3>
      <div class="sub">Auto-framed from the model: 16" o.c. studs, king/jack studs, headers, sills and cripples at every opening, rim boards, floor I-joists and 24" o.c. rafters. Use it to plan boxes and cable runs; correct it against the framing plan and photos as you go.</div>
      <div class="fr-layers">
        ${[['walls', 'Walls'], ['floors', 'Floor joists'], ['roof', 'Roof'], ['wiring', 'Wiring'], ['ghost', 'Ghost walls']].map(([k, l]) => `<button class="chip ${L[k] ? 'on' : ''}" data-layer="${k}">${l}</button>`).join('')}
      </div>
      <div class="fr-legend">${Object.entries(MEMBER_TYPES).filter(([k]) => F?.members.some((m) => m.type === k)).map(([k, t]) => `<span><i style="background:${hex(t.color)}"></i>${esc(t.label)}</span>`).join('')}</div>
      <p class="fr-small" style="margin-top:8px">${nStuds} studs · ${F?.members.filter((m) => m.type === 'header').length || 0} headers · ${F?.members.filter((m) => m.type === 'joist').length || 0} joists · ${F?.members.filter((m) => m.type === 'rafter').length || 0} rafters. Floor joists are assumed to span east–west — confirm the direction and any beam. Click any member for details.</p>
      ${pick ? `<div class="fr-pick">${pickText(pick, R, W)}</div>` : ''}

      <details class="fr-sec" data-sec="elev" ${open('elev')}><summary>Wall elevation</summary>
        <div class="field wide"><select data-wall>${wallsList.map((w) => `<option value="${w.id}" ${w.id === this.framingWall ? 'selected' : ''}>${esc(w.name || w.id)}</option>`).join('')}</select></div>
        <div class="fr-elev" data-elev></div>
        <div class="fr-row"><button class="chip" data-elevbig>Open full size / print</button></div>
      </details>

      <details class="fr-sec" data-sec="boxes" ${open('boxes')}><summary>Boxes on studs</summary><div data-boxes></div></details>
      <details class="fr-sec" data-sec="circuits" ${open('circuits')}><summary>Circuits & panel schedule</summary><div data-circuits></div></details>
      <details class="fr-sec" data-sec="runs" ${open('runs')}><summary>Cable runs & bore holes</summary><div data-runs></div></details>
      <details class="fr-sec" data-sec="checks" ${open('checks')}><summary>Code checks</summary><div data-checks></div></details>`;

    pane.querySelectorAll('[data-layer]').forEach((b) => b.onclick = () => { v.setFramingLayer(b.dataset.layer, !L[b.dataset.layer]); this.renderPanel(); });
    pane.querySelectorAll('details[data-sec]').forEach((d) => d.addEventListener('toggle', () => { this.framingOpen[d.dataset.sec] = d.open; }));
    const ws = pane.querySelector('[data-wall]');
    ws.onchange = () => { this.framingWall = ws.value; this.renderPanel(); };
    pane.querySelector('[data-elev]').innerHTML = F ? wallElevationSVG(v, this.framingWall, {}) : '';
    pane.querySelector('[data-elevbig]').onclick = () => {
      const svg = wallElevationSVG(v, this.framingWall, { big: true });
      const w = window.open('', '_blank');
      if (w) { w.document.write(`<!doctype html><title>${esc(R.wallById[this.framingWall]?.name || '')} — framing</title><body style="margin:16px;font-family:system-ui">${svg}</body>`); w.document.close(); }
      else this.toast('Pop-up blocked — allow pop-ups to open the full-size elevation.', { err: true });
    };
    this._framingBoxes(pane.querySelector('[data-boxes]'));
    this._framingCircuits(pane.querySelector('[data-circuits]'));
    this._framingRuns(pane.querySelector('[data-runs]'));
    this._framingChecks(pane.querySelector('[data-checks]'));
  };

  // ---------------------------------------------------------------- boxes on studs
  UI.prototype._framingBoxes = function (el) {
    const v = this.viewer, W = v.wiring, R = this.store.resolved;
    if (!W) { el.innerHTML = '<p class="hint">Wiring data unavailable.</p>'; return; }
    const wallDevs = W.devices.filter((d) => d.kind === 'wall');
    const off = wallDevs.filter((d) => d.snap && Math.abs(d.snap.delta) > 0.01);
    el.innerHTML = `<p class="hint">Each wall box sits in a stud bay. “Snap” moves the box sideways so it's tight against the nearest stud (nail-on side), keeping clear of openings and neighbouring studs. Heights are to the centre of the box, from the finished floor.</p>
      <div class="fr-row"><button class="chip" data-snapall ${off.length ? '' : 'disabled'}>Snap all ${off.length} box${off.length === 1 ? '' : 'es'} to studs</button></div>
      <table class="fr-tbl"><tr><th>Device</th><th>Wall</th><th>Height</th><th>Stud</th><th></th></tr>
      ${wallDevs.map((d) => {
        const sn = d.snap, w = R.wallById[d.wall], lvlZ = d.level === 'lower' ? R.env.lowerZ : 0;
        const gap = sn ? Math.abs(d.snap.delta) : null;
        return `<tr><td><span class="fr-sw" style="background:${circuitColor(this.store.doc, d.o.circuit)}"></span><a href="#" data-sel="${d.id}">${esc(d.o.name || FIXTURES[d.o.type]?.name)}</a></td>
          <td>${esc((w?.name || d.wall).replace(/\s*\(.*\)/, ''))} @ ${ftIn(d.s)}</td><td>${ftIn(d.z - lvlZ)}</td>
          <td>${sn ? (gap < 0.01 ? '✓ on stud' : `${(gap * 12).toFixed(1)}" off`) : '—'}</td>
          <td>${sn && gap >= 0.01 ? `<button class="chip" data-snap="${d.id}">Snap</button>` : ''}</td></tr>`;
      }).join('')}</table>`;
    el.querySelectorAll('[data-sel]').forEach((a) => a.onclick = (e) => { e.preventDefault(); v.select({ kind: 'object', id: a.dataset.sel }); });
    const snap = (list) => this.store.commit(list.length > 1 ? 'Snap boxes to studs' : 'Snap box to stud', (doc) => { for (const d of list) { const o = doc.objects.find((x) => x.id === d.id); if (o) o.at = Math.round(d.snap.s * 1000) / 1000; } });
    el.querySelector('[data-snapall]').onclick = () => snap(off);
    el.querySelectorAll('[data-snap]').forEach((b) => b.onclick = () => snap(off.filter((d) => d.id === b.dataset.snap)));
  };

  // ---------------------------------------------------------------- circuits + panel schedule
  UI.prototype._framingCircuits = function (el) {
    const v = this.viewer, doc = this.store.doc, W = v.wiring, R = this.store.resolved;
    const E = doc.electrical;
    if (!E) {
      el.innerHTML = `<p class="hint">No circuits yet. I can propose a first-pass panel schedule from the devices already placed — two kitchen small-appliance circuits, range, fridge, bath, bedrooms, lighting, laundry, dryer and the heat-pump water heater — and assign every device. Everything stays editable.</p>
        <div class="fr-row"><button class="chip on" data-propose>Set up circuits</button></div>`;
      el.querySelector('[data-propose]').onclick = () => {
        const { electrical, assign } = proposeElectrical(doc, R, v.fctx);
        this.store.commit('Set up circuits', (d) => { d.electrical = electrical; for (const o of d.objects) if (assign[o.id]) o.circuit = assign[o.id]; });
        this.framingOpen.circuits = true;
      };
      return;
    }
    const C = W?.circuits || [];
    const spaces = C.reduce((a, c) => a + c.poles, 0), P = E.panel || {};
    const va = C.reduce((a, c) => a + c.load, 0);
    const exts = R.walls.filter((w) => w.kind === 'exterior');
    el.innerHTML = `
      <div class="field"><label><span class="lbl">Panel</span></label><input type="text" data-pn value="${esc(P.name || '')}" style="text-align:left"></div>
      <div class="field"><label><span class="lbl">Panel wall</span></label><select data-pw>${exts.map((w) => `<option value="${w.id}" ${w.id === P.wall ? 'selected' : ''}>${esc(w.name || w.id)}</option>`).join('')}</select></div>
      <div class="field"><label><span class="lbl">Distance along wall</span></label><input type="text" data-pa value="${ftIn(P.at ?? 0)}"></div>
      <div class="field"><label><span class="lbl">Floor</span></label><select data-pl><option value="lower" ${P.level === 'lower' ? 'selected' : ''}>First floor</option><option value="main" ${P.level === 'main' ? 'selected' : ''}>Second floor</option></select></div>
      ${P.placeholder ? '<p class="hint" style="color:var(--danger)">Panel location is a placeholder — set it where the subpanel really is so home-run lengths are right.</p>' : ''}
      <p class="fr-small">${spaces} of ${P.spaces || 24} spaces · connected load ≈ ${(va / 1000).toFixed(1)} kVA (${Math.round(va / 240)} A at 240 V before demand factors) on a ${P.amps || 100} A panel.</p>
      <table class="fr-tbl"><tr><th>#</th><th>Circuit</th><th>A</th><th>Protection</th><th></th></tr>
      ${C.map((c) => `<tr data-c="${c.id}">
        <td style="width:34px"><input type="number" min="1" max="60" value="${c.breaker}" data-f="breaker"></td>
        <td><div style="display:flex;gap:4px;align-items:center"><input type="color" value="${c.color}" data-f="color"><input type="text" value="${esc(c.name)}" data-f="name"></div>
            <div class="fr-small">${c.nodes.length} device${c.nodes.length === 1 ? '' : 's'} · ${c.cable.name} · ${Math.round(c.length)} ft${c.load ? ` · ${c.load} VA` : ''}${c.note ? ' · ' + esc(c.note) : ''}</div></td>
        <td style="width:62px"><select data-f="amps">${[15, 20, 30, 40, 50].map((a) => `<option ${a === c.amps ? 'selected' : ''}>${a}</option>`).join('')}</select>
            <select data-f="poles"><option value="1" ${c.poles === 1 ? 'selected' : ''}>1P</option><option value="2" ${c.poles === 2 ? 'selected' : ''}>2P</option></select></td>
        <td style="width:84px"><select data-f="protect">${Object.entries(PROTECT).map(([k, l]) => `<option value="${k}" ${k === c.protect ? 'selected' : ''}>${k === 'DF' ? 'AFCI+GFCI' : l}</option>`).join('')}</select></td>
        <td style="width:18px"><button class="iconbtn" title="Delete circuit" data-del="${c.id}" style="width:22px;height:22px">×</button></td></tr>
        <tr><td></td><td colspan="4"><details><summary class="fr-small" style="cursor:pointer">Devices</summary>${c.nodes.map((d) => deviceRow(doc, d)).join('') || '<span class="fr-small">none</span>'}</details></td></tr>`).join('')}
      </table>
      <div class="fr-row"><button class="chip" data-addc>+ Add circuit</button></div>
      ${W?.unassigned.length ? `<h4>Not on a circuit (${W.unassigned.length})</h4>${W.unassigned.map((d) => deviceRow(doc, d)).join('')}` : ''}
      <h4>Run heights</h4>
      <div class="field"><label><span class="lbl">Receptacle runs (above floor)</span></label><input type="text" data-set="receptacleRun" value="${ftIn(W.settings.receptacleRun)}"></div>
      <div class="field"><label><span class="lbl">Switch / lighting runs</span></label><input type="text" data-set="switchRun" value="${ftIn(W.settings.switchRun)}"></div>`;
    const setPanel = (label, fn) => this.store.commit(label, (d) => { fn(d.electrical.panel); d.electrical.panel.placeholder = false; });
    el.querySelector('[data-pn]').onchange = (e) => this.store.commit('Rename panel', (d) => { d.electrical.panel.name = e.target.value; });
    el.querySelector('[data-pw]').onchange = (e) => setPanel('Move panel', (p) => { p.wall = e.target.value; });
    el.querySelector('[data-pl]').onchange = (e) => setPanel('Move panel', (p) => { p.level = e.target.value; });
    el.querySelector('[data-pa]').onchange = (e) => { const ft = parseFt(e.target.value); if (ft == null) { e.target.classList.add('err'); return; } setPanel('Move panel', (p) => { p.at = ft; }); };
    el.querySelectorAll('tr[data-c]').forEach((tr) => {
      const id = tr.dataset.c;
      tr.querySelectorAll('[data-f]').forEach((inp) => inp.onchange = () => this.store.commit('Edit circuit', (d) => {
        const c = d.electrical.circuits.find((x) => x.id === id); const f = inp.dataset.f;
        c[f] = ['breaker', 'amps', 'poles'].includes(f) ? +inp.value : inp.value;
      }));
    });
    el.querySelectorAll('[data-del]').forEach((b) => b.onclick = () => this.store.commit('Delete circuit', (d) => {
      d.electrical.circuits = d.electrical.circuits.filter((c) => c.id !== b.dataset.del);
      for (const o of d.objects) if (o.circuit === b.dataset.del) o.circuit = null;
    }));
    el.querySelector('[data-addc]').onclick = () => this.store.commit('Add circuit', (d) => {
      const cs = d.electrical.circuits, n = cs.reduce((a, c) => Math.max(a, c.breaker + c.poles), 1);
      cs.push({ id: 'c' + Date.now().toString(36), breaker: n, name: 'New circuit', amps: 15, poles: 1, protect: 'AFCI', color: CIRCUIT_COLORS[cs.length % CIRCUIT_COLORS.length] });
    });
    el.querySelectorAll('select[data-dev]').forEach((s) => s.onchange = () => this.store.commit('Change circuit', (d) => { const o = d.objects.find((x) => x.id === s.dataset.dev); if (o) o.circuit = s.value || null; }));
    el.querySelectorAll('a[data-sel]').forEach((a) => a.onclick = (e) => { e.preventDefault(); v.select({ kind: 'object', id: a.dataset.sel }); });
    el.querySelectorAll('[data-set]').forEach((inp) => inp.onchange = () => { const ft = parseFt(inp.value); if (ft == null) { inp.classList.add('err'); return; } this.store.commit('Change run height', (d) => { d.electrical.settings = { ...(d.electrical.settings || {}), [inp.dataset.set]: ft }; }); });
  };

  // ---------------------------------------------------------------- runs + bores
  UI.prototype._framingRuns = function (el) {
    const W = this.viewer.wiring;
    if (!W || !this.store.doc.electrical) { el.innerHTML = '<p class="hint">Set up circuits first — runs are routed per circuit from the panel.</p>'; return; }
    const tot = Object.entries(W.totals);
    el.innerHTML = `<p class="hint">Runs are auto-routed: along a wall they're drilled through the studs at the run height (under windows where needed); between walls they drop through the bottom plate into the floor-joist bays, or go up through the top plates into the ceiling. Lengths include 8" of slack at each box. Treat them as estimates for ordering wire, not as an install drawing.</p>
      <table class="fr-tbl"><tr><th>Circuit</th><th>Cable</th><th>Length</th><th>Stud</th><th>Plate</th><th>Joist</th></tr>
      ${W.circuits.map((c) => `<tr><td><span class="fr-sw" style="background:${c.color}"></span>${c.breaker}. ${esc(c.name)}</td><td>${c.cable.name.replace(' NM-B', '')}</td><td>${Math.round(c.length)}'</td><td>${c.studBores}</td><td>${c.plateBores}</td><td>${c.joistBores}</td></tr>`).join('')}
      </table>
      <h4>Wire to order (+10%)</h4>
      ${tot.map(([k, ft]) => `<div class="field"><label><span class="lbl">${esc(k)}</span></label><div class="ro">${Math.ceil(ft * 1.1)} ft</div></div>`).join('')}
      <p class="fr-small">Bore 3/4"–1" holes centred in studs (≥ 1¼" from the face, or add a nail plate). In I-joists, use the knock-outs or bore the web per the manufacturer's hole chart — never cut the flanges.</p>`;
  };

  // ---------------------------------------------------------------- code checks
  UI.prototype._framingChecks = function (el) {
    const W = this.viewer.wiring, v = this.viewer, doc = this.store.doc, R = this.store.resolved;
    if (!W) { el.innerHTML = ''; return; }
    const icon = { fail: '✖', warn: '⚠', pass: '✓', info: 'ℹ' }, col = { fail: 'var(--danger)', warn: '#c98a00', pass: '#2f9e44', info: 'var(--muted)' };
    const order = { fail: 0, warn: 1, info: 2, pass: 3 };
    const list = [...W.checks].sort((a, b) => order[a.level] - order[b.level]);
    const counts = list.reduce((a, c) => ({ ...a, [c.level]: (a[c.level] || 0) + 1 }), {});
    const needSmoke = list.some((c) => /smoke/i.test(c.msg) && c.level === 'fail');
    el.innerHTML = `<p class="fr-small">${counts.fail || 0} to fix · ${counts.warn || 0} to review · ${counts.pass || 0} passing</p>
      ${needSmoke ? '<div class="fr-row"><button class="chip" data-smoke>Add smoke/CO alarms where required</button></div>' : ''}
      ${list.map((c, i) => `<div class="fr-check" ${c.object || c.room || c.at ? `data-go="${i}"` : ''}><span style="color:${col[c.level]}">${icon[c.level]}</span><div><b>${esc(c.rule)}</b>${esc(c.msg)}</div></div>`).join('')}`;
    el.querySelectorAll('[data-go]').forEach((d) => d.onclick = () => {
      const c = list[+d.dataset.go];
      if (c.object && doc.objects.some((o) => o.id === c.object)) v.select({ kind: 'object', id: c.object });
      else if (c.room) v.select({ kind: 'room', id: c.room });
    });
    const sm = el.querySelector('[data-smoke]');
    if (sm) sm.onclick = () => {
      const have = W.devices.filter((d) => d.o.type === 'smoke');
      const spots = [];
      const roomC = (r) => { const P = r.polygon; return [P.reduce((a, p) => a + p[0], 0) / P.length, P.reduce((a, p) => a + p[1], 0) / P.length]; };
      for (const r of R.rooms.filter((x) => /bed|hall/i.test(x.name) || x.id === 'vest' || x.id === 'entry')) {
        const lvl = r.level || 'main';
        if (!have.some((d) => d.level === lvl && Math.hypot(d.x - roomC(r)[0], d.y - roomC(r)[1]) < 4)) spots.push({ level: lvl, xy: roomC(r), name: r.name });
      }
      const hall = doc.electrical?.circuits?.find((c) => /smoke|hall/i.test(c.name));
      this.store.commit('Add smoke/CO alarms', (d) => {
        for (const s of spots) {
          const f = newFixture('smoke', { x: s.xy[0], y: s.xy[1], level: s.level, z: 0 }, 'el-sm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5));
          f.name = `Smoke/CO alarm – ${s.name}`; if (hall) f.circuit = hall.id;
          d.objects.push(f);
        }
      });
      this.toast(`Added ${spots.length} smoke/CO alarm${spots.length === 1 ? '' : 's'} (interconnected, on the hall circuit). Move them as needed.`);
    };
  };
}

function circuitColor(doc, id) { return doc.electrical?.circuits?.find((c) => c.id === id)?.color || '#c9ced6'; }
function deviceRow(doc, d) {
  const cs = doc.electrical?.circuits || [];
  return `<div class="field"><label><span class="lbl"><a href="#" data-sel="${d.id}">${esc(d.o.name || FIXTURES[d.o.type]?.name)}</a></span></label>
    <select data-dev="${d.id}"><option value="">(none)</option>${cs.map((c) => `<option value="${c.id}" ${c.id === d.o.circuit ? 'selected' : ''}>${c.breaker}. ${esc(c.name)}</option>`).join('')}</select></div>`;
}
function parseFt(s) {
  s = String(s).trim(); const m = s.match(/^(-?\d+(?:\.\d+)?)\s*'\s*-?\s*(\d+(?:\.\d+)?)?\s*"?$/) || s.match(/^(-?\d+(?:\.\d+)?)$/);
  if (!m) { const im = s.match(/^(\d+(?:\.\d+)?)\s*"$/); return im ? +im[1] / 12 : null; }
  return +m[1] + (m[2] ? +m[2] / 12 : 0);
}
function pickText(p, R, W) {
  if (p.kind === 'framing') {
    const m = p.member, t = MEMBER_TYPES[m.type]?.label || m.type;
    if (m.wall) {
      const w = R.wallById[m.wall], lz = m.z0 < -1 ? R.env.lowerZ : 0;
      const where = m.s != null ? `${ftIn(m.s)} from the ${compass([-w.dir[0], -w.dir[1]])} end (centre)` : `${ftIn(m.s0)} – ${ftIn(m.s1)} along the wall`;
      return `<b>${esc(t)}</b> in ${esc(w.name || w.id)}<br>${where}<br>${ftIn(m.z0 - lz)} to ${ftIn(m.z1 - lz)} above the floor · ${m.s1 - m.s0 > 0.2 ? ftIn(m.s1 - m.s0) + ' long' : `${(w.thickness * 12).toFixed(1)}" deep (2x${w.thickness > 0.4 ? 6 : 4})`}`;
    }
    if (m.line) { const [a, b] = m.line; return `<b>${esc(t)}</b> · ${ftIn(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]))} long`; }
    return `<b>${esc(t)}</b> · ${ftIn(Math.max(m.x1 - m.x0, m.y1 - m.y0))} long, ${((m.z1 - m.z0) * 12).toFixed(1)}" deep`;
  }
  if (p.kind === 'run') { const c = W?.circuits.find((x) => x.id === p.circuit); return c ? `<b>Cable run</b> · circuit ${c.breaker}: ${esc(c.name)} (${c.cable.name}, ≈${Math.round(c.length)} ft)` : 'Cable run'; }
  if (p.kind === 'bores') return '<b>Bore hole</b> for a cable run';
  if (p.kind === 'panel') return '<b>Subpanel</b>';
  return '';
}

// ---------------------------------------------------------------- wall elevation (SVG)
export function wallElevationSVG(v, wallId, { big = false } = {}) {
  const R = v.R, w = R.wallById[wallId], F = v.framing, Wr = v.wiring;
  if (!w || !F) return '';
  const wf = F.walls.get(wallId);
  const zs = [...wf.bands.map((b) => b.z0), ...w.breaks.map((s) => w.topAt(s))];
  const z0 = Math.min(...zs) - 2.2, z1 = Math.max(...zs) + 2.2, L = w.len;
  const X = (s) => L - s + 0.8, Y = (z) => z1 - z;   // viewed from face A (interior of exterior walls): wall start on the right
  const VW = L + 1.6, VH = z1 - z0;
  const px = big ? 40 : 18, fs = (k) => (k * 11 / px).toFixed(3); // font sizes in ft that stay legible at this scale
  const ms = F.members.filter((m) => m.wall === wallId);
  const parts = [];
  parts.push(`<rect x="0" y="0" width="${VW}" height="${VH}" fill="#fbfaf7"/>`);
  for (const b of wf.bands) parts.push(`<line x1="0.3" x2="${VW - 0.3}" y1="${Y(b.z0)}" y2="${Y(b.z0)}" stroke="#9aa" stroke-width="0.03" stroke-dasharray="0.2 0.15"/><text x="0.35" y="${Y(b.z0) - 0.12}" font-size="${fs(1)}" fill="#789">${b.level === 'lower' ? 'First floor' : b.level === 'main' ? 'Second floor' : b.level}</text>`);
  const order = ['plate', 'ptplate', 'block', 'rim', 'sill', 'header', 'stud', 'cripple', 'backer', 'king', 'jack', 'rake'];
  ms.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
  for (const m of ms) {
    const col = hex(MEMBER_TYPES[m.type]?.color ?? 0xd8c090);
    if (m.sloped) {
      const pts = [[m.s0, m.z0], [m.s1, m.z1], [m.s1, m.z1 + m.h], [m.s0, m.z0 + m.h]].map(([s, z]) => `${X(s)},${Y(z)}`).join(' ');
      parts.push(`<polygon points="${pts}" fill="${col}" stroke="#7a6545" stroke-width="0.015"/>`);
    } else parts.push(`<rect x="${X(m.s1)}" y="${Y(m.z1)}" width="${m.s1 - m.s0}" height="${m.z1 - m.z0}" fill="${col}" stroke="#7a6545" stroke-width="0.015"/>`);
  }
  // openings (rough openings) + labels
  for (const o of w.openings) {
    const pts = o.poly.map(([s, z]) => `${X(s)},${Y(z)}`).join(' ');
    parts.push(`<polygon points="${pts}" fill="rgba(120,170,220,.12)" stroke="#3b78b8" stroke-width="0.03" stroke-dasharray="0.15 0.08"/>`);
    const zt = Math.max(...o.poly.map((p) => p[1]));
    parts.push(`<text x="${X(o.at)}" y="${Y((o.z0 + zt) / 2)}" font-size="${fs(1.05)}" text-anchor="middle" fill="#2b5d91" font-weight="600">${esc(o.mark || o.id)}</text><text x="${X(o.at)}" y="${Y((o.z0 + zt) / 2) + 1.2 * fs(1)}" font-size="${fs(.85)}" text-anchor="middle" fill="#2b5d91">${ftIn(o.s1 - o.s0)} × ${ftIn(zt - o.z0)}</text>`);
  }
  // wiring: runs on this wall, boxes, bores
  if (Wr) {
    const onWall = (p) => Math.abs((p[0] - w.a[0]) * w.normal[0] + (p[1] - w.a[1]) * w.normal[1]) < 0.1;
    const sOf = (p) => (p[0] - w.a[0]) * w.dir[0] + (p[1] - w.a[1]) * w.dir[1];
    for (const r of Wr.runs) {
      const col = Wr.circuits.find((c) => c.id === r.circuit)?.color || '#888';
      for (let i = 1; i < r.pts.length; i++) {
        const a = r.pts[i - 1], b = r.pts[i];
        if (!onWall(a) || !onWall(b)) continue;
        const sa = sOf(a), sb = sOf(b); if (sa < -0.1 || sa > L + 0.1) continue;
        parts.push(`<line x1="${X(sa)}" y1="${Y(a[2])}" x2="${X(sb)}" y2="${Y(b[2])}" stroke="${col}" stroke-width="0.06" stroke-linecap="round"${r.switchLeg ? ' stroke-dasharray="0.2 0.1"' : ''}/>`);
      }
      for (const b of r.bores) if (b.wall === wallId) parts.push(`<circle cx="${X(b.s)}" cy="${Y(b.z)}" r="0.06" fill="#222"/>`);
    }
    for (const d of [...Wr.devices, ...(Wr.panel ? [Wr.panel] : [])].filter((x) => x.kind === 'wall' && x.wall === wallId)) {
      const col = d.panel ? '#8b9199' : (Wr.circuits.find((c) => c.id === d.o.circuit)?.color || '#6aa9ff');
      const lz = d.level === 'lower' ? R.env.lowerZ : 0;
      parts.push(`<rect x="${X(d.s + d.box.w / 2)}" y="${Y(d.z + d.box.h / 2)}" width="${d.box.w}" height="${d.box.h}" fill="${col}" stroke="#222" stroke-width="0.02"${d.side === -1 ? ' fill-opacity="0.45"' : ''}/>`);
      if (d.snap && Math.abs(d.snap.delta) > 0.01) parts.push(`<rect x="${X(d.snap.s + d.box.w / 2)}" y="${Y(d.z + d.box.h / 2)}" width="${d.box.w}" height="${d.box.h}" fill="none" stroke="${col}" stroke-width="0.025" stroke-dasharray="0.06 0.04"/>`);
      parts.push(`<text x="${X(d.s)}" y="${Y(d.z + d.box.h / 2) - 0.1}" font-size="${fs(.8)}" text-anchor="middle" fill="#222">${esc(d.panel ? 'Panel' : SHORT[d.o.type] || 'Box')} ${ftIn(d.z - lz)}</text>`);
    }
  }
  // stud layout dimensions along the bottom (distance from the left end as drawn)
  const studs = wf.studs.filter((m) => ['stud', 'king', 'backer'].includes(m.type) && m.z0 < wf.bands[0].z0 + 0.5).sort((a, b) => X(a.s) - X(b.s));
  const yDim = Y(wf.bands[0].z0) + 0.5;
  for (const st of studs) parts.push(`<text transform="translate(${X(st.s) + 0.08},${yDim}) rotate(90)" font-size="${fs(.7)}" fill="#666">${ftIn(L - st.s)}</text>`);
  const leftEnd = compass(w.dir), rightEnd = compass([-w.dir[0], -w.dir[1]]);
  parts.push(`<text x="0.3" y="${1.3 * fs(1.2)}" font-size="${fs(1.2)}" fill="#333" font-weight="600">${esc(w.name || w.id)} — seen from ${w.kind === 'exterior' ? 'inside' : 'face A'}</text>`);
  parts.push(`<text x="0.3" y="${2.7 * fs(1.2)}" font-size="${fs(.9)}" fill="#666">← ${leftEnd} end · dimensions to stud centres from the left end · ${rightEnd} end →</text>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${VW} ${VH}" width="${VW * px}" height="${VH * px}" style="display:block;font-family:system-ui,sans-serif">${parts.join('')}</svg>`;
}
void T; void cableFor; void isReceptacle;
