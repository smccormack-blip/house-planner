// Finishes UI: interchangeable PBR materials per surface category / room, plus per-wall-face overrides.
import { LIBRARY, optionsFor, swatchURL, DEFAULT_ASSIGNMENTS, SCHEMES } from '@hp/src/materials.js';
import { resolveFinishes } from '@hp/src/build3d.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const ROWS = [
  ['Interior', [['walls', 'wall', 'Walls (paint / finish)'], ['ceiling', 'ceiling', 'Ceilings'], ['trim', 'trim', 'Trim, baseboards & casings'], ['window', 'window', 'Window & door frames'], ['stair', 'stair', 'Stair treads']]],
  ['Kitchen & bath', [['counter', 'counter', 'Countertops'], ['cabinet', 'cabinet', 'Cabinetry'], ['island', 'cabinet', 'Kitchen island']]],
  ['Exterior', [['exterior', 'exterior', 'Siding / cladding'], ['roof', 'roof', 'Roof'], ['deck', 'deck', 'Deck']]],
];

export function installFinishesUI(UI) {
  UI.prototype._finishes = function (pane) {
    const doc = this.store.doc, F = resolveFinishes(doc), R = this.store.resolved;
    const v = this.viewer;
    pane.innerHTML = `<h3>Finishes</h3><div class="sub">Swap physically based materials. Geometry never changes — only surfaces. Paintable finishes take any colour.</div>
      <div class="field"><label><span class="lbl">Render quality</span></label><select data-quality><option value="high" ${v.quality === 'high' ? 'selected' : ''}>High (AO, bloom, AA)</option><option value="standard" ${v.quality === 'standard' || v.quality === 'phone' ? 'selected' : ''}>Standard (faster)</option><option value="low" ${v.quality === 'low' ? 'selected' : ''}>Low (integrated graphics)</option></select></div>
      <p class="hint" style="margin-top:-4px">${v.quality === 'low' ? `Low shows the ${v.shadowStats?.lightsShown ?? 6} brightest fixtures on this floor in real time; ◉ Render still uses every light.` : ''}${v.gpu?.name ? ` Graphics: ${esc(v.gpu.name.replace(/^ANGLE \((.*)\)$/, '$1'))}.` : ''}</p>
      <h4>Design schemes</h4>
      <div class="scheme-grid">${Object.entries(SCHEMES).map(([k, sc]) => `<button class="scheme" data-scheme="${k}"><span class="scheme-sw">${['floors', 'walls', 'counter', 'cabinet'].map((slot) => { const val = slot === 'floors' ? sc.a.floors.great : sc.a[slot]; return `<img src="${swatchURL(val.id, val.color)}" alt="">`; }).join('')}</span><b>${esc(sc.name)}</b><span>${esc(sc.note)}</span></button>`).join('')}</div>
      <h4>Floors by room</h4><div data-floors></div>
      <div class="btnrow" style="margin-top:4px"><button class="btn small" data-floorsall>Use the great-room floor everywhere (except bath)</button></div>
      <div data-groups></div>
      <p class="hint">Tip: click a wall in the 3D view to give just that face its own finish (an accent wall, or tile behind the vanity).</p>`;
    pane.querySelector('[data-quality]').onchange = (e) => v.setQuality(e.target.value);
    pane.querySelectorAll('[data-scheme]').forEach((b) => b.onclick = () => this.applyScheme(b.dataset.scheme));
    const floors = pane.querySelector('[data-floors]');
    for (const r of R.rooms) {
      floors.appendChild(this._finishRow({ key: 'floor:' + r.id, label: r.name.split(' (')[0], slot: 'floor', value: F.floors[r.id] || F.floors.great,
        set: (val) => this.store.commit(`Floor: ${r.name.split(' (')[0]}`, (d) => { ((d.materials ||= {}).assignments ||= {}).floors ||= {}; d.materials.assignments.floors[r.id] = val; }) }));
    }
    pane.querySelector('[data-floorsall]').onclick = () => this.store.commit('Same floor in all rooms', (d) => {
      ((d.materials ||= {}).assignments ||= {}).floors ||= {};
      for (const r of R.rooms) if (r.id !== 'bath' && r.level === 'main') d.materials.assignments.floors[r.id] = structuredClone(F.floors.great);
    });
    const groups = pane.querySelector('[data-groups]');
    for (const [title, rows] of ROWS) {
      const h = document.createElement('h4'); h.textContent = title; groups.appendChild(h);
      for (const [key, slot, label] of rows) {
        groups.appendChild(this._finishRow({ key, label, slot, value: F[key],
          set: (val) => this.store.commit(`Finish: ${label}`, (d) => { ((d.materials ||= {}).assignments ||= {})[key] = val; }) }));
      }
    }
    const reset = document.createElement('div'); reset.className = 'btnrow';
    reset.innerHTML = '<button class="btn small">Reset all finishes to defaults</button>';
    reset.querySelector('button').onclick = () => this.store.commit('Reset finishes', (d) => { if (d.materials) d.materials.assignments = structuredClone(DEFAULT_ASSIGNMENTS); (d.walls || []).forEach((w) => delete w.finish); });
    pane.appendChild(reset);
  };

  UI.prototype.applyScheme = function (key) {
    const sc = SCHEMES[key]; if (!sc) return;
    this.store.commit(`Apply scheme: ${sc.name}`, (d) => { (d.materials ||= {}).assignments = structuredClone(sc.a); });
  };

  /** one finish row: swatch + name + optional colour + expandable option grid */
  UI.prototype._finishRow = function ({ key, label, slot, value, set, allowDefault = false }) {
    const v = typeof value === 'string' ? { id: value } : (value || {});
    const def = LIBRARY[v.id];
    const row = document.createElement('div'); row.className = 'fin-row';
    const open = this._openFinish === key;
    row.innerHTML = `<div class="fin-head">
        <img class="fin-sw" src="${v.id ? swatchURL(v.id, v.color) : ''}" alt="">
        <div class="fin-txt"><b>${esc(label)}</b><span>${v.id ? esc(def?.name || v.id) : 'Default'}</span></div>
        ${def?.tint ? `<input type="color" value="${esc(v.color || def.tint)}" title="Colour">` : ''}
        <button class="btn small" data-change>${open ? 'Close' : 'Change'}</button>
      </div>
      ${open ? `<div class="fin-grid">${allowDefault ? `<button class="fin-opt ${!v.id ? 'on' : ''}" data-opt=""><span class="fin-sw empty"></span><span>Default</span></button>` : ''}${optionsFor(slot).map((o) => `<button class="fin-opt ${o.id === v.id ? 'on' : ''}" data-opt="${o.id}"><img src="${swatchURL(o.id)}" alt=""><span>${esc(o.name)}</span></button>`).join('')}</div>` : ''}`;
    row.querySelector('[data-change]').onclick = () => { this._openFinish = open ? null : key; this.renderPanel(); };
    const col = row.querySelector('input[type=color]');
    if (col) col.onchange = () => set({ id: v.id, color: col.value });
    row.querySelectorAll('[data-opt]').forEach((b) => b.onclick = () => {
      const id = b.dataset.opt;
      if (!id) { set(null); return; }
      const nd = LIBRARY[id];
      set(nd.tint ? { id, color: (LIBRARY[v.id]?.tint && v.color) || nd.tint } : { id });
    });
    return row;
  };
}
