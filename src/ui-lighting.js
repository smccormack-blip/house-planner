// Lighting & electrical UI: Lighting tab and fixture inspector. Installed onto the UI class (see ui.js).
import { FIXTURES, FIXTURE_CATS, isLight, effectiveLumens, kelvinToRGB, LM_PER_WATT, FC_STOPS, compass, pip, CHANDELIER_METALS, lampTypeOf } from '@hp/src/lighting.js';
import { CATALOG } from '@hp/src/catalog.js';

const TYPE_FAMILIES = [['recessed4', 'recessed6', 'gimbal', 'flush', 'pendant', 'pendantGlobe', 'pendantLinear', 'chandCandle', 'chandSputnik', 'chandWagon', 'chandDrum', 'chandOrb'], ['sconce', 'vanityBar'], ['floorLamp', 'tableLamp'], ['strip'], ['outlet', 'outletGFCI', 'outletUSB', 'outlet240', 'switch']];
export function compatibleTypes(t) { return TYPE_FAMILIES.find((f) => f.includes(t)) || [t]; }
import { ftIn } from '@hp/src/units.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtHour = (h) => { const hh = Math.floor(h), mm = Math.round((h - hh) * 60); const ap = hh >= 12 && hh < 24 ? 'PM' : 'AM'; return `${((hh + 11) % 12) + 1}:${String(mm).padStart(2, '0')} ${ap}`; };
const swatch = (k) => { const c = kelvinToRGB(k).clone().convertLinearToSRGB(); return `#${c.getHexString()}`; };

export function envControlsHTML(v) {
  const p = v.env.preset;
  return `<div class="seg" title="Outdoor light: daytime sun, evening, or night">
    ${[['day', '☀ Day'], ['evening', '◐ Evening'], ['night', '☾ Night']].map(([k, l]) => `<button data-env="${k}" class="${p === k ? 'on' : ''}">${l}</button>`).join('')}
  </div>`;
}

export function installLightingUI(UI) {
  UI.prototype._lighting = function (pane) {
    const v = this.viewer, doc = this.store.doc, ctx = v.fctx;
    const groups = doc.lighting?.groups || [];
    const objs = doc.objects || [];
    const lights = objs.filter(isLight);
    const sun = v.sunInfo(), alt = Math.round((sun.altitude * 180) / Math.PI);
    const dateStr = new Date(v.env.date).toISOString().slice(0, 10);
    pane.innerHTML = `
      <h3>Lighting & electrical</h3><div class="sub">Switch between day and night to see how the fixtures fill the space. Groups work like switched circuits.</div>
      <h4>Outdoor light</h4>
      ${envControlsHTML(v)}
      <div class="field" style="margin-top:8px"><label><span class="lbl">Time of day</span></label><div class="ro" data-hour-label>${fmtHour(v.env.hour)}</div></div>
      <input type="range" class="slider" min="0" max="24" step="0.25" value="${v.env.hour}" data-hour>
      <div class="field"><label><span class="lbl">Date</span></label><input type="date" value="${dateStr}" data-date></div>
      <div class="note" data-sun>${alt > 0 ? `Sun ${alt}° above the horizon, from the ${compass(sun.azimuth)}.` : `Sun below the horizon (${alt}°) — interior is lit by your fixtures only.`}</div>

      <h4>Light levels</h4>
      <div class="btnrow" style="margin-top:0">
        <button class="chip ${v.lightView === 'surfaces' ? 'on' : ''}" data-lv3d title="False-colour every wall, ceiling and floor by the light it receives; hover to read foot-candles">3D surfaces</button>
        <button class="chip ${v.lightLevels.enabled ? 'on' : ''}" data-ll>Floor / table plane</button>
        <select class="compact" data-plane><option value="2.5" ${v.lightLevels.plane === 2.5 ? 'selected' : ''}>at table height (2'-6")</option><option value="0" ${v.lightLevels.plane === 0 ? 'selected' : ''}>on the floor</option></select>
      </div>
      <div data-llstats></div>

      <h4>Select several lights</h4>
      <div class="btnrow" style="margin-top:0">
        <button class="btn small" data-sel="all" title="Ctrl+A">All lights (${lights.length})</button>
        <select class="compact" data-selroom><option value="">In a room…</option>${this.store.resolved.rooms.map((r) => `<option value="room:${r.id}">${esc(r.name.split(' (')[0])}</option>`).join('')}</select>
        <select class="compact" data-seltype><option value="">By type…</option>${[...new Set(lights.map((o) => o.type))].map((t) => `<option value="type:${t}">${esc(FIXTURES[t].name)}</option>`).join('')}</select>
      </div>
      <p class="hint" style="margin-top:4px">Or <kbd>Shift</kbd>/<kbd>Ctrl</kbd>+click fixtures in the 3D view. Then set colour temperature, brightness, dimmer, group or type for all of them at once.</p>

      <h4>Groups (${groups.length})</h4>
      <div class="btnrow" style="margin-top:0"><button class="btn small" data-all="on">All on</button><button class="btn small" data-all="off">All off</button><button class="btn small" data-newgroup>New group</button></div>
      <div class="groups" data-groups></div>

      <h4>Add fixtures</h4>
      <div class="field"><label><span class="lbl">New fixtures go into</span></label><select data-activegroup><option value="">(no group)</option>${groups.map((g) => `<option value="${g.id}" ${v._activeGroup === g.id ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}</select></div>
      <div data-palette></div>
      <p class="hint">Ceiling lights snap to the ceiling (including the sloped vault); wall items snap onto the wall face you point at; table lamps sit on the furniture under the cursor. In Walk view, aim at a light or switch and press <kbd>E</kbd>.</p>

      <h4>Fixture summary</h4>
      <div data-summary></div>`;

    // environment
    pane.querySelectorAll('[data-env]').forEach((b) => b.onclick = () => v.setEnvironment({ preset: b.dataset.env }));
    const hr = pane.querySelector('[data-hour]');
    hr.oninput = () => { v.setEnvironment({ preset: 'custom', hour: +hr.value }); pane.querySelector('[data-hour-label]').textContent = fmtHour(+hr.value); this._updateSunNote(pane); };
    pane.querySelector('[data-date]').onchange = (e) => { const [y, m, d] = e.target.value.split('-').map(Number); v.setEnvironment({ date: new Date(y, m - 1, d) }); this._updateSunNote(pane); };

    // light levels
    pane.querySelector('[data-ll]').onclick = () => v.setLightLevels({ enabled: !v.lightLevels.enabled });
    pane.querySelector('[data-lv3d]').onclick = () => v.setLightView(v.lightView === 'surfaces' ? 'off' : 'surfaces');
    pane.querySelector('[data-plane]').onchange = (e) => v.setLightLevels({ plane: +e.target.value });
    this._renderLLStats(pane.querySelector('[data-llstats]'));

    // groups
    const gwrap = pane.querySelector('[data-groups]');
    for (const g of groups) {
      const members = lights.filter((o) => o.group === g.id);
      const lm = members.reduce((s, o) => s + effectiveLumens(o, ctx), 0);
      const row = document.createElement('div'); row.className = 'grp';
      row.innerHTML = `<div class="grp-head">
          <label class="toggle"><input type="checkbox" ${g.on !== false ? 'checked' : ''}><span></span></label>
          <button class="grp-name" title="Show fixtures">${esc(g.name)}</button>
          <span class="meta">${members.length} · ${Math.round(lm).toLocaleString()} lm</span>
          ${members.length ? `<button class="btn small" data-selgrp title="Select all fixtures in this group to edit them together">Select</button>` : ''}
        </div>
        <div class="grp-dim"><input type="range" class="slider" min="0" max="100" step="1" value="${Math.round((g.dim ?? 1) * 100)}"><span class="meta">${Math.round((g.dim ?? 1) * 100)}%</span></div>
        <div class="grp-list" ${this._openGroup === g.id ? '' : 'hidden'}>${members.map((o) => `<div class="row" data-fx="${o.id}"><span class="sw" style="background:${swatch(o.cct || 3000)}"></span><span class="grow">${esc(o.name)}</span><span class="meta">${o.lumens} lm</span></div>`).join('') || '<div class="row"><span class="meta">No fixtures yet</span></div>'}
          <div class="row"><input type="text" value="${esc(g.name)}" data-rename style="flex:1;border:1px solid var(--line);border-radius:5px;padding:3px 6px"><button class="btn small danger" data-delgroup ${members.length ? 'disabled title="Move or delete its fixtures first"' : ''}>Delete group</button></div>
        </div>`;
      row.querySelector('input[type=checkbox]').onchange = (e) => this.store.commit(`${e.target.checked ? 'Turn on' : 'Turn off'} ${g.name}`, (d) => { d.lighting.groups.find((x) => x.id === g.id).on = e.target.checked; });
      const dim = row.querySelector('input[type=range]'), dimLbl = row.querySelector('.grp-dim .meta');
      dim.oninput = () => { dimLbl.textContent = `${dim.value}%`; v.previewGroupDim(g.id, dim.value / 100); };
      dim.onchange = () => this.store.commit(`Dim ${g.name} to ${dim.value}%`, (d) => { const x = d.lighting.groups.find((q) => q.id === g.id); x.dim = dim.value / 100; if (dim.value > 0) x.on = true; });
      const sg = row.querySelector('[data-selgrp]'); if (sg) sg.onclick = () => this.selectLights('group:' + g.id);
      row.querySelector('.grp-name').onclick = () => { this._openGroup = this._openGroup === g.id ? null : g.id; this.renderPanel(); };
      row.querySelectorAll('[data-fx]').forEach((r) => r.onclick = () => v.select({ kind: 'object', id: r.dataset.fx }));
      const rn = row.querySelector('[data-rename]'); if (rn) rn.onchange = () => this.store.commit('Rename group', (d) => { d.lighting.groups.find((x) => x.id === g.id).name = rn.value || g.name; });
      const dg = row.querySelector('[data-delgroup]'); if (dg) dg.onclick = () => this.store.commit(`Delete group ${g.name}`, (d) => { d.lighting.groups = d.lighting.groups.filter((x) => x.id !== g.id); d.objects.forEach((o) => { if (o.controls === g.id) o.controls = null; }); });
      gwrap.appendChild(row);
    }
    pane.querySelector('[data-sel]').onclick = () => this.selectLights('all');
    pane.querySelector('[data-selroom]').onchange = (e) => { if (e.target.value) this.selectLights(e.target.value); };
    pane.querySelector('[data-seltype]').onchange = (e) => { if (e.target.value) this.selectLights(e.target.value); };
    pane.querySelectorAll('[data-all]').forEach((b) => b.onclick = () => this.store.commit(b.dataset.all === 'on' ? 'All lights on' : 'All lights off', (d) => { d.lighting.groups.forEach((g) => { g.on = b.dataset.all === 'on'; }); d.objects.forEach((o) => { if (isLight(o) && !o.group) o.on = b.dataset.all === 'on'; }); }));
    pane.querySelector('[data-newgroup]').onclick = () => {
      const id = 'g-' + Date.now().toString(36);
      this.store.commit('New lighting group', (d) => { (d.lighting ||= { groups: [] }).groups.push({ id, name: `Group ${d.lighting.groups.length + 1}`, on: true, dim: 1 }); });
      this._openGroup = id; v._activeGroup = id; this.renderPanel();
    };
    pane.querySelector('[data-activegroup]').onchange = (e) => { v._activeGroup = e.target.value || null; };

    // palette
    const pal = pane.querySelector('[data-palette]');
    for (const cat of FIXTURE_CATS) {
      const h = document.createElement('div'); h.className = 'pal-cat'; h.textContent = cat; pal.appendChild(h);
      const grid = document.createElement('div'); grid.className = 'lib-grid';
      for (const [type, def] of Object.entries(FIXTURES).filter(([, d]) => d.cat === cat)) {
        const b = document.createElement('button');
        b.className = 'lib-item' + (v.tool === 'place' && v.placeType === type ? ' on' : '');
        const spec = def.category === 'light' ? `${def.defaults.lumens} lm · ${def.defaults.cct} K` : `${def.defaults.device} · ${ftIn(def.defaults.height)} AFF`;
        b.innerHTML = `<b>${esc(def.name)}</b><span>${esc(spec)}</span>`;
        b.onclick = () => { if (v.mode === 'walk') v.setMode('orbit'); v.setTool(v.tool === 'place' && v.placeType === type ? 'select' : 'place', type); };
        grid.appendChild(b);
      }
      pal.appendChild(grid);
    }

    // summary
    const byType = {};
    for (const o of objs.filter((x) => FIXTURES[x.type])) { const k = FIXTURES[o.type].name; byType[k] ||= { n: 0, lamps: 0, lm: 0, cat: FIXTURES[o.type].category }; byType[k].n++; byType[k].lamps += o.lamps || 1; byType[k].lm += isLight(o) ? (o.lumens || 0) : 0; }
    const totLm = lights.reduce((s, o) => s + (o.lumens || 0), 0);
    pane.querySelector('[data-summary]').innerHTML = `<div class="list">${Object.entries(byType).sort((a, b) => (a[1].cat > b[1].cat ? 1 : -1)).map(([k, x]) => `<div class="row" style="cursor:default"><span class="grow">${esc(k)}</span><span class="meta">× ${x.n}${x.cat === 'light' ? ` · ${x.lm.toLocaleString()} lm` : ''}</span></div>`).join('')}</div>
      <div class="stat-grid" style="margin-top:8px"><div class="stat"><b>${lights.length}</b><span>Light fixtures · ${lights.reduce((s, o) => s + (o.lamps || 1), 0)} lamps</span></div><div class="stat"><b>${totLm.toLocaleString()} lm</b><span>≈ ${Math.round(totLm / LM_PER_WATT)} W of LED at full output</span></div></div>`;
  };

  UI.prototype._updateSunNote = function (pane) {
    const s = this.viewer.sunInfo(), alt = Math.round((s.altitude * 180) / Math.PI);
    const el = pane.querySelector('[data-sun]');
    if (el) el.textContent = alt > 0 ? `Sun ${alt}° above the horizon, from the ${compass(s.azimuth)}.` : `Sun below the horizon (${alt}°) — interior is lit by your fixtures only.`;
    pane.querySelectorAll('[data-env]').forEach((b) => b.classList.toggle('on', b.dataset.env === this.viewer.env.preset));
  };

  UI.prototype._renderLLStats = function (el) {
    if (!el) return;
    const v = this.viewer, res = v.lightLevels.result;
    if (!v.lightLevels.enabled) { el.innerHTML = '<p class="hint">Shows the electric light reaching each spot, in foot-candles (fc), with the current switch and dimmer settings. Daylight is not included.</p>'; return; }
    if (!res) { el.innerHTML = '<p class="hint">Calculating…</p>'; return; }
    const targets = this.store.doc.lighting?.targets || {};
    const status = (avg, t) => !t ? '' : avg < t[0] ? `<span class="badge speculative">below ${t[0]}–${t[1]}</span>` : avg > t[1] * 1.25 ? `<span class="badge inferred">above ${t[0]}–${t[1]}</span>` : `<span class="badge ok">✓ ${t[0]}–${t[1]}</span>`;
    const legend = FC_STOPS.slice(0, -1).map(([fc, c]) => `<span><i style="background:rgb(${c.join(',')})"></i>${fc}</span>`).join('');
    el.innerHTML = `<div class="legend-fc">${legend}<span>fc</span></div>
      <div class="list">${[...res.stats.map((s) => ({ ...s, target: targets[s.id] })), ...res.zoneStats].map((s) => `<div class="row" style="cursor:default"><span class="grow">${esc(s.name)}</span><span class="meta">${s.avg.toFixed(1)} fc avg</span>${status(s.avg, s.target)}</div>`).join('')}</div>
      <p class="hint">Targets are typical residential recommendations (IES): ambient 5–20 fc, dining 20–30 fc, kitchen work surfaces 30–50 fc. ${res.level === 'lower' ? 'Lower level shown.' : ''}</p>`;
  };

  /** which room a fixture sits in (by plan position and level) */
  UI.prototype.roomOf = function (o) {
    const R = this.store.resolved, lvl = o.level || 'main';
    let x = o.x, y = o.y;
    if (FIXTURES[o.type]?.mount === 'wall') { const w = R.wallById[o.wall]; if (w) [x, y] = R.wallPoint(w, Math.min(w.len, o.at || 0), (o.side || 1) * (w.thickness / 2 + 0.3)); }
    return R.rooms.find((r) => r.level === lvl && pip([x, y], r.polygon)) || null;
  };

  /** select lights: 'all' | 'room:<id>' | 'group:<id>' | 'type:<type>' | 'on' */
  UI.prototype.selectLights = function (what) {
    const objs = this.store.doc.objects.filter(isLight);
    const [k, val] = what.split(':');
    const ids = objs.filter((o) => k === 'all' || (k === 'room' && this.roomOf(o)?.id === val) || (k === 'group' && o.group === val) || (k === 'type' && o.type === val) || (k === 'on' && o.on !== false)).map((o) => o.id);
    if (!ids.length) { this.toast('No lights match'); return; }
    this.viewer.selectMany(ids);
    this.tab = 'inspect'; this.renderPanel();
    this.toast(`${ids.length} light${ids.length > 1 ? 's' : ''} selected — changes apply to all of them`);
  };

  UI.prototype._multiPanel = function (pane, ids) {
    const v = this.viewer, doc = this.store.doc;
    const objs = ids.map((id) => doc.objects.find((o) => o.id === id)).filter(Boolean);
    const lights = objs.filter(isLight), lids = lights.map((o) => o.id);
    const groups = doc.lighting?.groups || [];
    const same = (arr, f) => { const vals = arr.map(f); return vals.every((x) => x === vals[0]) ? vals[0] : undefined; };
    const commitAll = (label, fn, which = lids) => this.store.commit(`${label} (${which.length})`, (d) => { for (const id of which) { const x = d.objects.find((q) => q.id === id); if (x) fn(x); } });
    const counts = {}; for (const o of objs) { const n = (FIXTURES[o.type] || CATALOG[o.type])?.name || o.type; counts[n] = (counts[n] || 0) + 1; }
    const fam = lights.length ? compatibleTypes(lights[0].type) : [];
    const oneFamily = lights.length && lights.every((o) => fam.includes(o.type));
    const typeNow = same(lights, (o) => o.type);
    const cctNow = same(lights, (o) => o.cct || 3000), lmNow = same(lights, (o) => o.lumens), dimNow = same(lights, (o) => Math.round((o.dim ?? 1) * 100));
    const grpNow = same(lights, (o) => o.group || '');
    const allChand = lights.length && lights.length === objs.length && lights.every((o) => FIXTURES[o.type].chandelier);
    const metalNow = allChand ? same(lights, (o) => o.metal || FIXTURES[o.type].defaults.metal) : undefined;
    pane.innerHTML = `<h3>${objs.length} items selected</h3>
      <div class="sub">${Object.entries(counts).map(([n, c]) => `${c} × ${esc(n)}`).join(' · ')}</div>
      <p class="hint" style="margin-top:0">Changes below apply to ${lights.length === objs.length ? 'every selected light' : `the ${lights.length} selected light${lights.length === 1 ? '' : 's'}`}. <kbd>Shift</kbd>/<kbd>Ctrl</kbd>+click adds or removes items; <kbd>Ctrl</kbd>+<kbd>A</kbd> selects every light.</p>
      ${lights.length ? `
        <div class="btnrow" style="margin-top:0"><button class="btn small" data-all="on">All on</button><button class="btn small" data-all="off">All off</button>${lights.length < objs.length ? '<button class="btn small" data-onlylights>Keep only the lights</button>' : ''}</div>
        <div class="field slider-field"><label><span class="lbl">Colour temperature</span><span class="meta" data-val="cct">${cctNow ? `${cctNow} K` : 'mixed'}</span></label><input type="range" class="slider cct" min="2200" max="6500" step="100" value="${cctNow || 3000}" data-s="cct"></div>
        <div class="cct-presets">${[2200, 2700, 3000, 3500, 4000, 5000].map((k) => `<button class="cct-chip ${cctNow === k ? 'on' : ''}" data-cct="${k}" title="${k} K"><i style="background:${swatch(k)}"></i>${k}K</button>`).join('')}</div>
        <div class="field slider-field"><label><span class="lbl">Dimmer</span><span class="meta" data-val="dim">${dimNow != null ? dimNow + '%' : 'mixed'}</span></label><input type="range" class="slider" min="0" max="100" step="1" value="${dimNow ?? 100}" data-s="dim"></div>
        <div class="field slider-field"><label><span class="lbl">Brightness (each fixture, full output)</span><span class="meta" data-val="lm">${lmNow ? lmNow + ' lm' : 'mixed'}</span></label><input type="range" class="slider" min="100" max="4000" step="50" value="${lmNow || 800}" data-s="lm"></div>
        <div class="field"><label><span class="lbl">Group / circuit</span></label><select data-grp>${grpNow === undefined ? '<option value="__" selected>(mixed)</option>' : ''}<option value="" ${grpNow === '' ? 'selected' : ''}>(none)</option>${groups.map((g) => `<option value="${g.id}" ${grpNow === g.id ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}</select></div>
        ${oneFamily ? `<div class="field"><label><span class="lbl">Fixture type</span></label><select data-type>${typeNow ? '' : '<option value="" selected>(mixed — keep each)</option>'}${fam.map((k) => `<option value="${k}" ${k === typeNow ? 'selected' : ''}>${esc(FIXTURES[k].name)}</option>`).join('')}</select></div>` : ''}
        ${allChand ? `<div class="field"><label><span class="lbl">Chandelier finish</span></label><select data-metal>${metalNow ? '' : '<option value="" selected>(mixed)</option>'}${Object.entries(CHANDELIER_METALS).map(([k, l]) => `<option value="${k}" ${k === metalNow ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>` : ''}
      ` : '<p class="hint">No lights in this selection.</p>'}
      <h4>Selected</h4>
      <div class="list" data-list>${objs.map((o) => `<div class="row" data-one="${o.id}">${isLight(o) ? `<span class="sw" style="background:${swatch(o.cct || 3000)}"></span>` : ''}<span class="grow">${esc(o.name)}</span><span class="meta">${esc(this.roomOf(o)?.name.split(' (')[0] || '')}</span><button class="x" data-drop="${o.id}" title="Remove from selection">×</button></div>`).join('')}</div>
      <div class="btnrow"><button class="btn" data-act="dup">Duplicate all</button><button class="btn" data-act="clear">Clear selection</button><button class="btn danger" data-act="del">Delete ${objs.length}</button></div>`;
    const q = (s) => pane.querySelector(s);
    pane.querySelectorAll('[data-all]').forEach((b) => b.onclick = () => commitAll(b.dataset.all === 'on' ? 'Turn on' : 'Turn off', (x) => { x.on = b.dataset.all === 'on'; }));
    const ol = q('[data-onlylights]'); if (ol) ol.onclick = () => v.selectMany(lids);
    const sl = (key, fmt, preview, commit) => { const inp = q(`[data-s=${key}]`); if (!inp) return; const lab = q(`[data-val=${key}]`); inp.oninput = () => { lab.textContent = fmt(+inp.value); preview?.(+inp.value); }; inp.onchange = () => commit(+inp.value); };
    sl('cct', (x) => `${x} K`, null, (val) => commitAll(`Colour temperature ${val} K`, (x) => { x.cct = val; }));
    sl('dim', (x) => `${x}%`, (x) => lids.forEach((id) => v.previewFixture(id, { dim: x / 100 })), (val) => commitAll(`Dim to ${val}%`, (x) => { x.dim = val / 100; if (val > 0) x.on = true; }));
    sl('lm', (x) => `${x} lm`, (x) => lids.forEach((id) => v.previewFixture(id, { lumens: x })), (val) => commitAll(`Brightness ${val} lm`, (x) => { x.lumens = val; }));
    pane.querySelectorAll('[data-cct]').forEach((b) => b.onclick = () => commitAll(`Colour temperature ${b.dataset.cct} K`, (x) => { x.cct = +b.dataset.cct; }));
    const gs = q('[data-grp]'); if (gs) gs.onchange = () => { if (gs.value !== '__') commitAll('Change group', (x) => { x.group = gs.value || null; }); };
    const ts = q('[data-type]'); if (ts) ts.onchange = () => { if (ts.value) this.changeFixtureTypes(lids, ts.value); };
    const ms = q('[data-metal]'); if (ms) ms.onchange = () => { if (ms.value) commitAll('Chandelier finish', (x) => { x.metal = ms.value; }); };
    pane.querySelectorAll('[data-one]').forEach((r) => r.onclick = (e) => { if (e.target.closest('[data-drop]')) return; v.select({ kind: 'object', id: r.dataset.one }); });
    pane.querySelectorAll('[data-drop]').forEach((b) => b.onclick = () => v.toggleInSelection(b.dataset.drop));
    q('[data-act=dup]').onclick = () => this.duplicateSelected();
    q('[data-act=del]').onclick = () => this.deleteSelected();
    q('[data-act=clear]').onclick = () => v.select(null);
  };

  UI.prototype._fixturePanel = function (pane, o) {
    const v = this.viewer, def = FIXTURES[o.type], doc = this.store.doc, R = this.store.resolved;
    const groups = doc.lighting?.groups || [];
    const light = def.category === 'light';
    const set = (label, fn) => (val) => this.store.commit(label, (d) => { const x = d.objects.find((q) => q.id === o.id); if (x) fn(x, val); });
    pane.innerHTML = `<h3>${esc(o.name)}</h3><div class="sub">${esc(def.name)} · ${light ? 'light fixture' : 'electrical device'}</div>
      ${light ? `<div class="fx-hero"><label class="toggle"><input type="checkbox" data-on ${o.on !== false ? 'checked' : ''}><span></span></label><b>${o.on !== false ? 'On' : 'Off'}</b><span class="meta">${Math.round(effectiveLumens(o, v.fctx))} lm now · ≈ ${Math.max(1, Math.round((o.lumens || 0) / LM_PER_WATT))} W</span></div>` : ''}
      <div data-g="main"></div><h4>Placement</h4><div data-g="pos"></div>
      <div class="btnrow"><button class="btn" data-act="dup">Duplicate</button><button class="btn danger" data-act="del">Delete</button></div>`;
    const main = pane.querySelector('[data-g=main]'), pos = pane.querySelector('[data-g=pos]');
    const selectRow = (container, label, options, value, onChange) => {
      const r = document.createElement('div'); r.className = 'field';
      r.innerHTML = `<label><span class="lbl">${esc(label)}</span></label><select>${options.map(([val, l]) => `<option value="${esc(val)}" ${val === value ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
      r.querySelector('select').onchange = (e) => onChange(e.target.value);
      container.appendChild(r); return r;
    };
    const slider = (container, { label, min, max, step, value, fmt, preview, commit }) => {
      const r = document.createElement('div'); r.className = 'field slider-field';
      r.innerHTML = `<label><span class="lbl">${esc(label)}</span><span class="meta" data-val>${fmt(value)}</span></label><input type="range" class="slider" min="${min}" max="${max}" step="${step}" value="${value}">`;
      const inp = r.querySelector('input'), lab = r.querySelector('[data-val]');
      inp.oninput = () => { lab.textContent = fmt(+inp.value); preview?.(+inp.value); };
      inp.onchange = () => commit(+inp.value);
      container.appendChild(r); return r;
    };
    if (light) {
      pane.querySelector('[data-on]').onchange = (e) => set(e.target.checked ? 'Turn on light' : 'Turn off light', (x, val) => { x.on = val; })(e.target.checked);
      selectRow(main, 'Group / circuit', [['', '(none)'], ...groups.map((g) => [g.id, g.name])], o.group || '', set('Change group', (x, val) => { x.group = val || null; }));
      slider(main, { label: 'Dimmer', min: 0, max: 100, step: 1, value: Math.round((o.dim ?? 1) * 100), fmt: (x) => `${x}%`, preview: (x) => v.previewFixture(o.id, { dim: x / 100 }), commit: set('Dim light', (x, val) => { x.dim = val / 100; }) });
      slider(main, { label: 'Brightness (full output)', min: 100, max: 4000, step: 50, value: o.lumens || 800, fmt: (x) => `${x} lm`, preview: (x) => v.previewFixture(o.id, { lumens: x }), commit: set('Change brightness', (x, val) => { x.lumens = val; }) });
      const cct = slider(main, { label: 'Colour temperature', min: 2200, max: 6500, step: 100, value: o.cct || 3000, fmt: (x) => `${x} K ${x <= 2700 ? '(warm)' : x <= 3500 ? '(soft white)' : x <= 4500 ? '(neutral)' : '(daylight)'}`, commit: set('Change colour temperature', (x, val) => { x.cct = val; }) });
      cct.querySelector('input').classList.add('cct');
      if (def.dist === 'spot') {
        slider(main, { label: 'Beam angle', min: 15, max: 90, step: 1, value: o.beam || 40, fmt: (x) => `${x}°`, commit: set('Change beam angle', (x, val) => { x.beam = val; }) });
        slider(main, { label: 'Tilt from vertical', min: 0, max: 45, step: 1, value: o.tilt || 0, fmt: (x) => `${x}°`, commit: set('Tilt light', (x, val) => { x.tilt = val; }) });
        if ((o.tilt || 0) > 0) slider(main, { label: 'Aim direction', min: 0, max: 359, step: 1, value: o.aim || 0, fmt: (x) => `${x}° (${['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(x / 45) % 8]})`, commit: set('Aim light', (x, val) => { x.aim = val; }) });
      }
      this._field(main, { label: 'Lamps / bulbs', raw: String(o.lamps || 1), kind: 'text', onCommit: (val) => { const n = parseInt(val, 10); if (!(n >= 1)) return new Error('Enter a whole number'); return set('Change lamp count', (x) => { x.lamps = n; })(); } });
      this._field(main, { label: 'Bulb / lamp type (for the schedule)', raw: lampTypeOf(o), kind: 'text', onCommit: set('Change lamp type', (x, val) => { x.lampType = String(val).trim() || undefined; }) });
      if (def.chandelier) {
        const metals = { ...CHANDELIER_METALS, ...(o.type === 'chandWagon' ? { wood: 'Reclaimed wood + black iron' } : {}) };
        selectRow(main, 'Finish', Object.entries(metals), o.metal || def.defaults.metal, set('Change chandelier finish', (x, val) => { x.metal = val; }));
        this._field(main, { label: 'Diameter', raw: o.w, env: {}, onCommit: set('Resize chandelier', (x, val) => { if (!(val >= 1 && val <= 8)) throw new Error('Between 1 and 8 ft'); const k = val / x.w; x.w = val; x.d = val; x.h = Math.round(x.h * k * 1000) / 1000; }) });
      }
    } else {
      this._field(main, { label: 'Device', raw: o.device || '', kind: 'text', onCommit: set('Change device', (x, val) => { x.device = val; }) });
      if (o.type === 'switch') selectRow(main, 'Controls group', [['', '(nothing)'], ...groups.map((g) => [g.id, g.name])], o.controls || '', set('Change switch group', (x, val) => { x.controls = val || null; }));
    }
    // breaker circuit (Framing → Circuits)
    const circuits = this.store.doc.electrical?.circuits || [];
    if (circuits.length) selectRow(main, 'Breaker circuit', [['', '(unassigned)'], ...circuits.map((c) => [c.id, `${c.breaker}${c.poles === 2 ? '/' + (c.breaker + 1) : ''} · ${c.name} (${c.amps} A)`])], o.circuit || '', set('Change circuit', (x, val) => { x.circuit = val || null; }));
    // placement
    const env = {};
    if (def.mount === 'wall') {
      const walls = R.walls.filter((w) => w.kind !== 'guard');
      selectRow(pos, 'Wall', walls.map((w) => [w.id, w.name]), o.wall, set('Move to wall', (x, val) => { x.wall = val; x.at = Math.min(x.at, R.wallById[val].len - 0.3); }));
      const w = R.wallById[o.wall];
      this._field(pos, { label: `Along wall (from its ${['east', 'west', 'north', 'south'][w ? (Math.abs(w.dir[0]) > Math.abs(w.dir[1]) ? (w.dir[0] > 0 ? 1 : 0) : (w.dir[1] > 0 ? 3 : 2)) : 0]} end)`, raw: o.at, env, onCommit: set('Move along wall', (x, val) => { if (typeof val !== 'number') throw new Error('Enter a dimension'); x.at = val; }) });
      this._field(pos, { label: 'Height above floor (centre)', raw: o.height ?? def.defaults.height, env, onCommit: set('Change mounting height', (x, val) => { if (typeof val !== 'number') throw new Error('Enter a dimension'); x.height = val; }) });
      selectRow(pos, 'Face', [['1', w ? 'Side A' : 'A'], ['-1', 'Side B (other face)']], String(o.side || 1), set('Flip to other face', (x, val) => { x.side = +val; }));
    } else {
      this._field(pos, { label: 'X — from west face', raw: o.x, env, onCommit: set('Move fixture', (x, val) => { if (typeof val !== 'number') throw new Error('Enter a dimension'); x.x = val; }) }).dataset.live = 'x';
      this._field(pos, { label: 'Y — from south face', raw: o.y, env, onCommit: set('Move fixture', (x, val) => { if (typeof val !== 'number') throw new Error('Enter a dimension'); x.y = val; }) }).dataset.live = 'y';
      if (def.mount === 'ceiling' || def.mount === 'pendant') {
        const cz = v.fctx.ceilingAt(o.x, o.y, o.level || 'main') - v.fctx.levelZ(o.level || 'main');
        this._field(pos, { label: 'Ceiling height here', raw: cz, readOnly: true });
        if (def.mount === 'pendant') {
          this._field(pos, { label: 'Bottom of fixture above floor', raw: o.bottom ?? def.defaults.bottom, env, onCommit: set('Change pendant height', (x, val) => { if (typeof val !== 'number') throw new Error('Enter a dimension'); x.bottom = val; }) });
          this._field(pos, { label: 'Cord / stem length', raw: Math.max(0, cz - (o.bottom ?? def.defaults.bottom) - o.h), readOnly: true });
        }
      } else {
        this._field(pos, { label: 'Elevation', raw: o.z || 0, env, onCommit: set('Change elevation', (x, val) => { if (typeof val !== 'number') throw new Error('Enter a dimension'); x.z = val; }) });
      }
      if (o.type === 'strip' || o.type === 'pendantLinear') {
        this._field(pos, { label: 'Length', raw: o.w, env, onCommit: set('Change length', (x, val) => { if (!(val > 0)) throw new Error('Must be > 0'); x.w = val; }) });
        this._field(pos, { label: 'Rotation', raw: o.rot || 0, kind: 'angle', onCommit: set('Rotate fixture', (x, val) => { x.rot = val; }) }).dataset.live = 'rot';
      }
    }
    pane.querySelector('[data-act=dup]').onclick = () => this.duplicateSelected();
    pane.querySelector('[data-act=del]').onclick = () => this.deleteSelected();
  };
}
