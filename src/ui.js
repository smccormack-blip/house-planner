// DOM user interface: top bar, tool rail, right-hand panel (Overview/Inspector, Dimensions, Library, Measure), status bar.
import { CATALOG, CATEGORIES } from '@hp/src/catalog.js';
import { parseLength, parseAngle, ftIn, fmtArea } from '@hp/src/units.js';
import { evalExpr } from '@hp/src/model.js';
import { FIXTURES, isLight } from '@hp/src/lighting.js';
import { installLightingUI, envControlsHTML, compatibleTypes } from '@hp/src/ui-lighting.js';
import { installFinishesUI } from '@hp/src/ui-finishes.js';
import { installDesignsUI } from '@hp/src/ui-designs.js';
import { installFramingUI } from '@hp/src/ui-framing.js';
import { LIBRARY, optionsFor } from '@hp/src/materials.js';
import { resolveFinishes } from '@hp/src/build3d.js';
import { fcColor } from '@hp/src/lighting.js';

const PARAM_GROUPS = [
  ['Footprint', ['W', 'L', 'gD', 'tExt', 'tInt']],
  ['Heights', ['plateH', 'ridgeH', 'northCeilH', 'loftThk', 'winSill', 'winHead']],
  ['Levels & stair', ['f2f', 'floorThk', 'riser', 'tread', 'stairW', 'wellE', 'wellN']],
  ['Roof', ['roofThk', 'overhang']],
];
const WINDOW_STYLES = ['casement-pair', 'casement', 'double-hung', 'fixed', 'awning', 'unknown'];
const LEVEL_NAMES = { loft: 'Loft', main: 'Main floor', lower: 'Lower level' };
const DOOR_STYLES = ['interior', 'entry-half-lite', 'slider-2-panel', 'french-pair', 'cased-opening'];

const I = {
  orbit: '<path d="M12 3a9 9 0 1 0 9 9"/><path d="M21 3v6h-6"/>',
  walk: '<circle cx="13" cy="4" r="2"/><path d="M9 21l2-6 3 2v4M7 12l3-4 4 1 3 4M11 15l-1-4"/>',
  plan: '<rect x="3" y="3" width="18" height="18" rx="1"/><path d="M3 12h9v9M12 3v5"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
  redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h3"/>',
  select: '<path d="M5 3l14 8-6 2-2 6z"/>',
  move: '<path d="M12 2v20M2 12h20M12 2l-3 3M12 2l3 3M12 22l-3-3M12 22l3-3M2 12l3-3M2 12l3 3M22 12l-3-3M22 12l-3 3"/>',
  rotate: '<path d="M20 12a8 8 0 1 1-3-6.2"/><path d="M20 3v5h-5"/>',
  measure: '<path d="M3 17L17 3l4 4L7 21z"/><path d="M7 13l2 2M10 10l2 2M13 7l2 2"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
  home: '<path d="M3 11l9-8 9 8M5 9v11h14V9"/>',
  save: '<path d="M5 3h11l3 3v15H5z"/><path d="M8 3v5h8V3M8 21v-7h8v7"/>',
  more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
};
const icon = (n) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${I[n]}</svg>`;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export class UI {
  constructor(store, viewer, reference) {
    this.store = store; this.viewer = viewer; this.reference = reference;
    this.tab = 'inspect';
    this.el = { top: q('#topbar'), rail: q('#rail'), panel: q('#panel'), status: q('#status'), toasts: q('#toasts'), walk: q('#walk-hint'), view: q('#viewport') };
    this.el.dock = document.createElement('div'); this.el.dock.id = 'bottom-dock'; this.el.view.appendChild(this.el.dock);
    this.el.dock.appendChild(this.el.walk); // walk / fly hint sits above the edit bar
    this.el.hud = document.createElement('div'); this.el.hud.id = 'edit-hud'; this.el.dock.appendChild(this.el.hud);
    this.el.probe = document.createElement('div'); this.el.probe.id = 'light-probe'; this.el.probe.hidden = true; this.el.view.appendChild(this.el.probe);
    this.el.lmLegend = document.createElement('div'); this.el.lmLegend.id = 'lm-legend'; this.el.lmLegend.hidden = true; this.el.view.appendChild(this.el.lmLegend);
    this.el.photo = document.createElement('div'); this.el.photo.id = 'photo-bar'; this.el.photo.hidden = true; this.el.view.appendChild(this.el.photo);
    this.cursor = null;
    this.walkLocked = false;
    // phone layout: 3D view fills the screen, the panel becomes a bottom sheet (tabs always visible, tap to open)
    this.sheetOpen = false;
    this._mqPhone = matchMedia('(max-width: 760px), (max-height: 500px) and (pointer: coarse)');
    this.phoneLayout = this._mqPhone.matches;
    document.body.classList.toggle('phone', this.phoneLayout);
    this._mqPhone.addEventListener?.('change', () => { this.phoneLayout = this._mqPhone.matches; document.body.classList.toggle('phone', this.phoneLayout); this.renderAll(); });
    this._initTouchWalk();
    store.subscribe((e) => { this.renderAll(); if (e.type !== 'commit') this.toast(`${e.type === 'undo' ? 'Undid' : 'Redid'}: ${e.label}`); });
    for (const ev of ['selection', 'mode', 'tool', 'toggles', 'gizmo']) viewer.addEventListener(ev, () => this.renderAll());
    for (const ev of ['framingpick', 'wiring']) viewer.addEventListener(ev, () => { if (this.tab === 'framing') this.renderPanel(); });
    viewer.addEventListener('perf', (e) => this.toast(e.detail.message));
    viewer.addEventListener('measure', () => { if (this.tab === 'measure') this.renderPanel(); this.renderStatus(); });
    viewer.addEventListener('cursor', (e) => { this.cursor = e.detail; this.renderStatus(); });
    viewer.addEventListener('objectmoving', (e) => this._liveObject(e.detail));
    viewer.addEventListener('walklock', (e) => { this.walkLocked = e.detail.locked; this._renderWalkHint(); });
    viewer.addEventListener('walkpos', (e) => { this.walkPos = e.detail; this.renderStatus(); });
    viewer.addEventListener('lightprobe', (e) => this._showProbe(e.detail));
    viewer.addEventListener('lightview', () => { this.renderTop(); this._renderLightLegend(); if (this.tab === 'lighting') this.renderPanel(); });
    viewer.addEventListener('photo', (e) => this._renderPhotoBar(e.detail));
    viewer.addEventListener('flyspeed', (e) => this.renderStatus(`Fly speed ${e.detail.speed.toFixed(1)} ft/s`));
    viewer.addEventListener('environment', () => { this.el.top.querySelectorAll('[data-env]').forEach((b) => b.classList.toggle('on', b.dataset.env === viewer.env.preset)); });
    viewer.addEventListener('lightlevels', () => { if (this.tab === 'lighting') { const el = this.el.panel.querySelector('[data-llstats]'); if (el) this._renderLLStats(el); const c = this.el.panel.querySelector('[data-ll]'); if (c) c.classList.toggle('on', viewer.lightLevels.enabled); } });
    viewer.addEventListener('selection', (e) => {
      const sel = e.detail.selection;
      if (sel?.kind === 'surface') this._openFinish = sel.id === 'trim' ? 'trim' : sel.id === 'window' ? 'window' : sel.id;
      else if (sel?.kind === 'room') this._openFinish = 'floor:' + sel.id;
      else if (sel?.kind === 'wall' && sel.side) this._openFinish = `wall:${sel.id}:${sel.side}`;
      if (sel && this.tab !== 'inspect') { this.tab = 'inspect'; }
      if (sel && this.phoneLayout) this._setSheet(true);
      this.renderPanel();
    });
    this.renderAll();
    this._initDesigns().catch((e) => console.warn('designs storage unavailable', e));
    this._installDrop();
  }

  renderAll() { this.renderTop(); this.renderRail(); this.renderPanel(); this.renderStatus(); this._renderWalkHint(); this._renderEditHUD(); }

  // ------------------------------------------------------------ top bar
  renderTop() {
    const v = this.viewer, s = this.store, t = v.toggles, plan = v.mode === 'plan';
    this.el.top.innerHTML = `
      <div class="brand"><b>${esc(s.doc.meta?.short || 'Hillside House')}</b><button class="design-badge" data-design></button></div>
      <button class="iconbtn" data-act="save" title="Save design (Ctrl+S)">${icon('save')}</button>
      <div class="tb-tools">
      <div class="seg" role="tablist">
        ${['orbit', 'walk', 'plan'].map((m) => `<button data-mode="${m}" class="${v.mode === m ? 'on' : ''}" title="${{ orbit: '3D orbit (1)', walk: 'First-person walkthrough (2)', plan: 'Overhead floor plan (3)' }[m]}">${icon(m)}${{ orbit: 'Orbit', walk: 'Walk', plan: 'Plan' }[m]}</button>`).join('')}
      </div>
      <div class="sep"></div>
      <button class="iconbtn" data-act="undo" ${s.canUndo ? '' : 'disabled'} title="Undo ${esc(s.undoLabel || '')} (Ctrl+Z)">${icon('undo')}</button>
      <button class="iconbtn" data-act="redo" ${s.canRedo ? '' : 'disabled'} title="Redo ${esc(s.redoLabel || '')} (Ctrl+Y)">${icon('redo')}</button>
      <div class="sep"></div>
      ${plan ? `
        <div class="seg">${['loft', 'main', 'lower'].map((l) => `<button data-level="${l}" class="${v.level === l ? 'on' : ''}">${LEVEL_NAMES[l]}</button>`).join('')}</div>
        <button class="chip ${t.grid ? 'on' : ''}" data-toggle="grid">Grid</button>
        <button class="chip ${t.labels ? 'on' : ''}" data-toggle="labels">Room labels</button>
      ` : `
        ${v.mode === 'walk' ? `<div class="seg" title="Go to floor (Page Up / Page Down)">${['loft', 'main', 'lower'].map((l) => `<button data-level="${l}" class="${v.level === l ? 'on' : ''}">${LEVEL_NAMES[l]}</button>`).join('')}</div>` : ''}
        ${v.mode === 'walk' ? `<button class="chip ${v.walkEdit ? 'on' : ''}" data-walkedit title="Edit mode (Tab): click objects to select and adjust them while you walk">✎ Edit</button>
          <button class="chip desk-only ${v.fly ? 'on' : ''}" data-fly title="Fly (F): W A S D move where you look, E up, Q down, scroll changes speed">✈ Fly</button>` : ''}
        <button class="chip ${v.lightView === 'surfaces' ? 'on' : ''}" data-lightview title="Colour every surface by how much light reaches it (foot-candles); hover to read values">▦ Light map</button>
        <button class="chip ${v.isPhone ? 'desk-only' : ''} ${v.photo.active && !v.photo.auto ? 'on' : ''}" data-photo title="Photoreal render: path-traced bounce light & soft shadows from this view">◉ Render</button>
        <div class="menu"><button class="chip" data-showmenu>Show ▾</button>${this.showMenu ? `<div class="menu-pop">
          ${[['roof', 'Roof'], ['ceilings', 'Ceilings'], ['extWalls', 'Exterior walls'], ['section', 'Section cut (4 ft 6 in)']].map(([k, l]) => `<label class="menu-check"><input type="checkbox" data-toggle2="${k}" ${t[k] ? 'checked' : ''}> ${l}</label>`).join('')}
          <hr><label class="menu-check" title="When you stop moving for a moment, the view refines into a path-traced, photoreal image. Moving returns to the live view instantly."><input type="checkbox" data-autophoto ${v.autoPhoto ? 'checked' : ''}> ✦ Photoreal when still</label>
        </div>` : ''}</div>
        ${v.mode === 'orbit' ? `<select class="compact" data-view title="Camera preset"><option value="">View…</option><option value="home">South-east</option><option value="sw">South-west</option><option value="ne">North-east</option><option value="nw">North-west</option><option value="interior">Interior, looking south</option><option value="kitchen">Kitchen</option><option value="living">Living room</option></select>` : ''}
      `}
      <div class="spacer"></div>
      <label title="${esc(`Render quality. High: ambient occlusion, bloom, anti-aliasing. Standard: faster. Low: for integrated graphics (only the brightest fixtures on this floor are lit live; ◉ Render still uses every light).${v.gpu?.name ? ' Graphics: ' + v.gpu.name.replace(/^ANGLE \((.*)\)$/, '$1') : ''}`)}" style="display:flex;align-items:center;gap:6px;color:var(--ink-2);font-size:12.5px">Quality
        <select class="compact" data-quality>${[['high', 'High'], ['standard', 'Standard'], ['low', 'Low']].map(([val, lab]) => `<option value="${val}" ${(v.quality === 'phone' ? 'standard' : v.quality) === val ? 'selected' : ''}>${lab}</option>`).join('')}</select></label>
      ${envControlsHTML(v)}
      <label class="desk-only" title="Grid snapping for moving, placing and measuring" style="display:flex;align-items:center;gap:6px;color:var(--ink-2);font-size:12.5px">Snap
        <select class="compact" data-snap>
          ${[['off', 'Off'], ['0.0833', '1"'], ['0.25', '3"'], ['0.5', '6"'], ['1', "1'"], ['2', "2'"]].map(([val, lab]) => `<option value="${val}" ${(!v.snap.enabled && val === 'off') || (v.snap.enabled && Math.abs(+val - v.snap.step) < 1e-4) ? 'selected' : ''}>${lab}</option>`).join('')}
        </select></label>
      </div>
      <div class="menu">
        <button class="iconbtn" data-act="menu" title="More">${icon('more')}</button>
        ${this.menuOpen ? `<div class="menu-pop">
          <button data-act="reset-model">Reset to reference model (undoable)</button>
          <button data-act="clear-objects">Remove all placed objects</button>
          <button data-act="help">Keyboard shortcuts</button>
        </div>` : ''}
      </div>`;
    this.el.top.querySelectorAll('[data-mode]').forEach((b) => b.onclick = () => v.setMode(b.dataset.mode));
    this.el.top.querySelectorAll('[data-toggle]').forEach((b) => b.onclick = () => v.setToggle(b.dataset.toggle, !t[b.dataset.toggle]));
    const we = this.el.top.querySelector('[data-walkedit]'); if (we) we.onclick = () => v.setWalkEdit(!v.walkEdit);
    const fl = this.el.top.querySelector('[data-fly]'); if (fl) fl.onclick = () => v.setFly(!v.fly);
    const lv = this.el.top.querySelector('[data-lightview]'); if (lv) lv.onclick = () => v.setLightView(v.lightView === 'surfaces' ? 'off' : 'surfaces');
    const ph = this.el.top.querySelector('[data-photo]'); if (ph) ph.onclick = () => (v.photo.active && !v.photo.auto ? v.stopPhoto() : v.startPhoto());
    const sm = this.el.top.querySelector('[data-showmenu]'); if (sm) sm.onclick = (e) => { e.stopPropagation(); this.showMenu = !this.showMenu; this.renderTop(); if (this.showMenu) { const close = (ev) => { if (ev.target.closest?.('.menu-pop')) return; this.showMenu = false; this.renderTop(); removeEventListener('click', close); }; setTimeout(() => addEventListener('click', close), 0); } };
    this.el.top.querySelectorAll('[data-toggle2]').forEach((c) => c.onchange = () => v.setToggle(c.dataset.toggle2, c.checked));
    const ap = this.el.top.querySelector('[data-autophoto]'); if (ap) ap.onchange = () => v.setAutoPhoto(ap.checked);
    this.el.top.querySelectorAll('[data-level]').forEach((b) => b.onclick = () => v.goToFloor(b.dataset.level));
    this.el.top.querySelectorAll('[data-env]').forEach((b) => b.onclick = () => { v.setEnvironment({ preset: b.dataset.env }); if (this.tab === 'lighting') this.renderPanel(); });
    const vs = this.el.top.querySelector('[data-view]'); if (vs) vs.onchange = () => { if (vs.value) v.setView(vs.value); vs.value = ''; };
    const qs = this.el.top.querySelector('[data-quality]'); if (qs) qs.onchange = () => v.setQuality(qs.value);
    const sn = this.el.top.querySelector('[data-snap]'); sn.onchange = () => v.setSnap(sn.value === 'off' ? { enabled: false } : { enabled: true, step: +sn.value });
    this.el.top.querySelector('[data-act=save]').onclick = () => this.quickSave();
    this._renderDesignBadge?.();
    this.el.top.querySelector('[data-act=undo]').onclick = () => s.undo();
    this.el.top.querySelector('[data-act=redo]').onclick = () => s.redo();
    this.el.top.querySelector('[data-act=menu]').onclick = (e) => { e.stopPropagation(); this.menuOpen = !this.menuOpen; this.renderTop(); };
    if (this.menuOpen) {
      const close = () => { this.menuOpen = false; this.renderTop(); removeEventListener('click', close); };
      setTimeout(() => addEventListener('click', close), 0);
      this.el.top.querySelector('[data-act=reset-model]').onclick = () => { s.replace(JSON.parse(JSON.stringify(this.reference)), 'Reset to reference model'); this.toast('Reference model restored — Ctrl+Z to go back'); };
      this.el.top.querySelector('[data-act=clear-objects]').onclick = () => s.commit('Remove all objects', (d) => { d.objects = []; });
      this.el.top.querySelector('[data-act=help]').onclick = () => { this.tab = 'help'; this.renderPanel(); };
    }
  }

  // ------------------------------------------------------------ rail
  renderRail() {
    const v = this.viewer, sel = v.selection, isObj = sel?.kind === 'object', any = v.selectedIds.length > 0, walk = v.mode === 'walk';
    const b = (act, ic, title, on, dis) => `<button class="iconbtn ${on ? 'on' : ''}" data-act="${act}" title="${title}" ${dis ? 'disabled' : ''}>${icon(ic)}</button>`;
    this.el.rail.innerHTML = [
      b('select', 'select', 'Select (V)', v.tool === 'select' && !(isObj), walk),
      b('move', 'move', 'Move selected object (G)', isObj && v.tool === 'select' && v.gizmoMode === 'translate', walk || !isObj),
      b('rotate', 'rotate', 'Rotate selected object (R)', isObj && v.tool === 'select' && v.gizmoMode === 'rotate', walk || !isObj),
      b('measure', 'measure', 'Measure (M) — click two points; hold Shift to lock to an axis', v.tool === 'measure', walk),
      '<div class="rail-sep"></div>',
      b('dup', 'copy', 'Duplicate (Ctrl+D)', false, walk || !any),
      b('del', 'trash', 'Delete (Del)', false, walk || !any),
      '<div class="rail-sep"></div>',
      b('home', 'home', 'Reset view', false, walk),
    ].join('');
    const on = (a, fn) => { const el = this.el.rail.querySelector(`[data-act=${a}]`); if (el) el.onclick = fn; };
    on('select', () => v.setTool('select'));
    on('move', () => { v.setTool('select'); v.setGizmoMode('translate'); });
    on('rotate', () => { v.setTool('select'); v.setGizmoMode('rotate'); });
    on('measure', () => { v.setTool(v.tool === 'measure' ? 'select' : 'measure'); this.tab = 'measure'; this.renderPanel(); });
    on('dup', () => this.duplicateSelected());
    on('del', () => this.deleteSelected());
    on('home', () => v.setView(v.mode === 'plan' ? 'plan' : 'home'));
  }

  // ------------------------------------------------------------ panel
  renderPanel() {
    const tabs = [['inspect', this.viewer.selection ? 'Inspector' : 'Overview'], ['dims', 'Dimensions'], ['library', 'Furniture'], ['lighting', 'Lighting'], ['framing', 'Framing'], ['finishes', 'Finishes'], ['designs', 'Designs'], ['measure', 'Measure']];
    // framing view follows the Framing tab, and stays on while you inspect something you clicked in it
    this.viewer.setFramingView(this.tab === 'framing' || !!this.framingSticky);
    if (this.tab === 'help') tabs.push(['help', 'Shortcuts']);
    this.el.panel.innerHTML = `<button class="sheet-handle" data-sheet title="Show or hide the panel"><i></i></button><div class="tabs">${tabs.map(([k, l]) => `<button data-tab="${k}" class="${this.tab === k ? 'on' : ''}">${l}</button>`).join('')}</div><div class="pane"></div>`;
    this.el.panel.querySelectorAll('[data-tab]').forEach((b) => b.onclick = () => {
      const same = this.tab === b.dataset.tab; this.tab = b.dataset.tab; this.framingSticky = this.tab === 'framing';
      if (this.phoneLayout) this._setSheet(!(same && this.sheetOpen)); // phone: tap a tab to open it, tap it again to close
      this.renderPanel();
    });
    this.el.panel.querySelector('[data-sheet]').onclick = () => this._setSheet(!this.sheetOpen);
    if (this.phoneLayout) this.el.panel.querySelector('.tabs .on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const pane = this.el.panel.querySelector('.pane');
    ({ inspect: () => this._inspect(pane), dims: () => this._dims(pane), library: () => this._library(pane), lighting: () => this._lighting(pane), framing: () => this._framing(pane), finishes: () => this._finishes(pane), designs: () => this._designs(pane), measure: () => this._measure(pane), help: () => this._help(pane) })[this.tab]();
  }

  _inspect(pane) {
    const sel = this.viewer.selection;
    if (!sel) return this._overview(pane);
    ({ multi: () => this._multiPanel(pane, sel.ids), object: () => this._objectPanel(pane, sel.id), wall: () => this._wallPanel(pane, sel.id), opening: () => this._openingPanel(pane, sel.id), room: () => this._roomPanel(pane, sel.id), stair: () => this._stairPanel(pane, sel.id), surface: () => this._surfacePanel(pane, sel.id) })[sel.kind]?.();
  }

  _overview(pane) {
    const R = this.store.resolved, env = R.env, doc = this.store.doc;
    const mainArea = R.rooms.filter((r) => r.level === 'main').reduce((s, r) => s + r.area, 0);
    const great = R.rooms.find((r) => r.id === 'great');
    pane.innerHTML = `
      <h3>Property overview</h3><div class="sub">${esc(doc.meta?.name || '')}</div>
      <div class="stat-grid">
        <div class="stat"><b>${ftIn(env.W)} × ${ftIn(env.L)}</b><span>Footprint (exterior)</span></div>
        <div class="stat"><b>${fmtArea(mainArea)}</b><span>Main floor, interior</span></div>
        <div class="stat"><b>${great ? fmtArea(great.area) : '—'}</b><span>Great room</span></div>
        <div class="stat"><b>${ftIn(env.ridgeH)}</b><span>Vault peak</span></div>
        <div class="stat"><b>${R.openings.length}</b><span>Windows / doors</span></div>
        <div class="stat"><b>${(doc.objects || []).filter((o) => !FIXTURES[o.type]).length} · ${(doc.objects || []).filter(isLight).length}</b><span>Furniture · light fixtures</span></div>
      </div>
      ${doc.params.L?.confidence === 'conflict' ? `<div class="note warn"><b>Length unconfirmed.</b> ${esc(doc.params.L.source)}</div>` : ''}
      <h4>Rooms</h4>
      <div class="list">${R.rooms.map((r) => `<div class="row" data-room="${r.id}"><span class="dot ${r.confidence}"></span><span class="grow">${esc(r.name.split(' (')[0])}</span><span class="meta">${fmtArea(r.area)}</span></div>`).join('')}</div>
      <h4>Getting around</h4>
      <p class="hint">Click anything to inspect it. Walls and windows show their dimensions and can be edited; placed furniture can be moved (<kbd>G</kbd>), rotated (<kbd>R</kbd>) and deleted (<kbd>Del</kbd>). Use the <b>Dimensions</b> tab to change the building itself — everything regenerates from those numbers.</p>`;
    pane.querySelectorAll('[data-room]').forEach((r) => r.onclick = () => this.viewer.select({ kind: 'room', id: r.dataset.room }));
  }

  // generic numeric/expression field bound to a doc path
  _field(container, { label, raw, env, onCommit, conf, title, kind = 'length', readOnly = false }) {
    const row = document.createElement('div'); row.className = 'field';
    const isExpr = typeof raw === 'string' && kind === 'length';
    let shown;
    if (kind === 'angle') shown = `${Math.round((raw || 0) * 10) / 10}°`;
    else if (kind === 'text') shown = raw ?? '';
    else shown = isExpr ? raw : ftIn(raw);
    row.innerHTML = `<label title="${esc(title || '')}">${conf ? `<span class="dot ${conf}"></span>` : ''}<span class="lbl">${esc(label)}</span></label>` +
      (readOnly ? `<div class="ro">${esc(shown)}</div>` : `<input type="text" value="${esc(shown)}" class="${isExpr ? 'expr' : ''}" title="${isExpr ? esc(`${raw} = ${ftIn(evalExpr(raw, env))}`) : 'Enter e.g. 6\'-2", 74", 6.5, 1.9m or an expression like winHead + 1'}">`);
    container.appendChild(row);
    const inp = row.querySelector('input');
    if (inp) {
      const commit = () => {
        try {
          let val;
          if (kind === 'angle') val = parseAngle(inp.value);
          else if (kind === 'text') val = inp.value;
          else val = parseLength(inp.value, env).store;
          const err = onCommit(val);
          if (err) throw err;
          inp.classList.remove('err');
        } catch (e) { inp.classList.add('err'); this.toast(e.message || String(e), { err: true }); }
      };
      inp.addEventListener('change', commit);
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); if (e.key === 'Escape') { inp.value = shown; inp.blur(); } });
    }
    return row;
  }

  _objectPanel(pane, id) {
    const o = this.store.doc.objects.find((x) => x.id === id); if (!o) return;
    if (FIXTURES[o.type]) return this._fixturePanel(pane, o);
    const def = CATALOG[o.type] || {};
    pane.innerHTML = `<h3>${esc(o.name)}</h3><div class="sub">${esc(def.name || o.type)} · placed object</div><h4>Position</h4><div data-g="pos"></div><h4>Size</h4><div data-g="size"></div><h4>Appearance</h4><div data-g="look"></div>
      <div class="btnrow"><button class="btn" data-act="dup">Duplicate</button><button class="btn danger" data-act="del">Delete</button></div>
      <p class="hint">Drag the arrows to move; switch to rotate with <kbd>R</kbd>. Arrow keys nudge by the snap step.</p>`;
    const set = (label, fn) => (v) => this.store.commit(label, (d) => { const x = d.objects.find((q) => q.id === id); if (x) fn(x, v); });
    const env = {};
    const g = (n) => pane.querySelector(`[data-g=${n}]`);
    this._field(g('pos'), { label: 'X — from west face', raw: o.x, env, onCommit: set('Move object', (x, v) => { x.x = num(v); }) }).dataset.live = 'x';
    this._field(g('pos'), { label: 'Y — from south face', raw: o.y, env, onCommit: set('Move object', (x, v) => { x.y = num(v); }) }).dataset.live = 'y';
    this._field(g('pos'), { label: 'Elevation', raw: o.z || 0, env, onCommit: set('Change elevation', (x, v) => { x.z = num(v); }) });
    this._field(g('pos'), { label: 'Rotation', raw: o.rot || 0, kind: 'angle', env, onCommit: set('Rotate object', (x, v) => { x.rot = v; }) }).dataset.live = 'rot';
    this._field(g('size'), { label: 'Width', raw: o.w, env, onCommit: set('Resize object', (x, v) => { x.w = pos(v); }) });
    this._field(g('size'), { label: 'Depth', raw: o.d, env, onCommit: set('Resize object', (x, v) => { x.d = pos(v); }) });
    this._field(g('size'), { label: 'Height', raw: o.h, env, onCommit: set('Resize object', (x, v) => { x.h = pos(v); }) });
    this._field(g('look'), { label: 'Name', raw: o.name, kind: 'text', env, onCommit: set('Rename object', (x, v) => { x.name = v || x.name; }) });
    const CAB = ['baseCabinets', 'upperCabinets', 'island', 'vanity'], TOP = ['baseCabinets', 'island', 'vanity'];
    if (CAB.includes(o.type)) {
      g('look').appendChild(this._finishRow({ key: 'obj-cab:' + id, label: o.type === 'island' ? 'Island body' : 'Cabinet finish', slot: 'cabinet', allowDefault: true,
        value: o.finish ? { id: o.finish, color: o.color } : null,
        set: (val) => this.store.commit('Cabinet finish', (d) => { const x = d.objects.find((q) => q.id === id); if (!val) { delete x.finish; delete x.color; } else { x.finish = val.id; if (val.color) x.color = val.color; else delete x.color; } }) }));
      if (TOP.includes(o.type)) g('look').appendChild(this._finishRow({ key: 'obj-top:' + id, label: 'Countertop', slot: 'counter', allowDefault: true,
        value: o.counter ? { id: o.counter } : null,
        set: (val) => this.store.commit('Countertop', (d) => { const x = d.objects.find((q) => q.id === id); if (!val) delete x.counter; else x.counter = val.id; }) }));
      const hwRow = document.createElement('div'); hwRow.className = 'field';
      hwRow.innerHTML = `<label><span class="lbl">Pulls / hardware</span></label><select>${[['black', 'Matte black bar pulls'], ['brass', 'Brass bar pulls'], ['nickel', 'Brushed nickel bar pulls'], ['none', 'None (push-to-open)']].map(([k, l]) => `<option value="${k}" ${(o.hardware || 'black') === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
      hwRow.querySelector('select').onchange = (e) => this.store.commit('Change cabinet hardware', (d) => { d.objects.find((q) => q.id === id).hardware = e.target.value; });
      g('look').appendChild(hwRow);
      if (o.type === 'island') this._field(g('look'), { label: 'Seating overhang (stool side)', raw: o.overhang ?? (o.d >= 2.8 ? 1 : 0.083), env, onCommit: set('Change island overhang', (x, v) => { if (typeof v !== 'number' || v < 0 || v > x.d - 1) throw new Error(`Between 0 and ${ftIn(x.d - 1)}`); x.overhang = v; }) });
      const p2 = document.createElement('p'); p2.className = 'hint'; p2.textContent = '"Default" follows the kitchen-wide choice in the Finishes tab.'; g('look').appendChild(p2);
    }
    const WOODY = ['diningTable', 'roundTable', 'chair', 'coffeeTable', 'sideTable', 'tvConsole', 'bookshelf', 'nightstand', 'dresser', 'desk', 'barStool', 'bedQueen', 'bedKing', 'bedFull', 'bedTwin'];
    if (WOODY.includes(o.type)) {
      const tones = [['Oak', '#c9a77c'], ['Walnut', '#6e4b33'], ['Maple', '#e2cfae'], ['Cherry', '#8e4f33'], ['Black', '#2b2b2b'], ['White', '#eeeae3']];
      const tr = document.createElement('div'); tr.className = 'field wide';
      tr.innerHTML = `<label><span class="lbl">Wood tone</span></label><div class="tones">${tones.map(([n, c]) => `<button class="tone" data-tone="${c}" title="${n}" style="background:${c}"></button>`).join('')}</div>`;
      tr.querySelectorAll('[data-tone]').forEach((b) => b.onclick = () => this.store.commit('Wood tone', (d) => { d.objects.find((q) => q.id === id).color = b.dataset.tone; }));
      g('look').appendChild(tr);
    }
    const crow = document.createElement('div'); crow.className = 'field';
    crow.innerHTML = `<label><span class="lbl">${CAB.includes(o.type) ? 'Cabinet colour' : 'Colour'}</span></label><input type="color" value="${esc(o.color || '#b9b3a8')}">`;
    crow.querySelector('input').onchange = (e) => this.store.commit('Recolour object', (d) => { const x = d.objects.find((q) => q.id === id); if (x) x.color = e.target.value; });
    g('look').appendChild(crow);
    pane.querySelector('[data-act=dup]').onclick = () => this.duplicateSelected();
    pane.querySelector('[data-act=del]').onclick = () => this.deleteSelected();
  }

  _liveObject(d) {
    const pane = this.el.panel.querySelector('.pane'); if (!pane || this.viewer.selection?.id !== d.id) return;
    const set = (k, txt) => { const inp = pane.querySelector(`[data-live=${k}] input`); if (inp && document.activeElement !== inp) inp.value = txt; };
    set('x', ftIn(d.x)); set('y', ftIn(d.y)); set('rot', `${Math.round(((d.rot % 360) + 540) % 360 - 180)}°`);
    this.renderStatus(`Moving · X ${ftIn(d.x)} · Y ${ftIn(d.y)}`);
  }

  _wallPanel(pane, id) {
    const R = this.store.resolved, w = R.wallById[id], dw = this.store.doc.walls.find((x) => x.id === id);
    const dirName = wallDirName(w);
    pane.innerHTML = `<h3>${esc(w.name)}</h3><div class="sub">${esc(w.kind)} wall · <span class="badge ${w.confidence}">${w.confidence}</span></div>
      <div data-g="f"></div>${w.source ? `<div class="note">Source: ${esc(w.source)}</div>` : ''}
      <h4>Openings (${w.openings.length})</h4>
      <div class="list">${w.openings.map((o) => `<div class="row" data-op="${o.id}"><span class="dot ${o.confidence}"></span><span class="grow">${esc(o.id)} · ${esc(o.style || o.type)}</span><span class="meta">${ftIn(o.width)} wide</span></div>`).join('') || '<div class="row"><span class="meta">None</span></div>'}</div>
      <div class="btnrow"><button class="btn" data-add="window">Add window</button><button class="btn" data-add="door">Add door</button></div>`;
    const f = pane.querySelector('[data-g=f]');
    this._field(f, { label: 'Length (centreline)', raw: w.len, readOnly: true });
    this._field(f, { label: 'Thickness', raw: dw.thickness, env: R.env, onCommit: (v) => this.store.commit('Change wall thickness', (d) => { d.walls.find((x) => x.id === id).thickness = v; }) });
    if (w.top.type === 'flat') {
      this._field(f, { label: 'Height', raw: dw.top.h, env: R.env, onCommit: (v) => this.store.commit('Change wall height', (d) => { d.walls.find((x) => x.id === id).top.h = v; }) });
    } else {
      this._field(f, { label: 'Eave height', raw: w.top.eave, readOnly: true });
      this._field(f, { label: 'Peak height', raw: w.top.peak, readOnly: true });
    }
    pane.querySelectorAll('[data-op]').forEach((r) => r.onclick = () => this.viewer.select({ kind: 'opening', id: r.dataset.op }));
    if (w.kind !== 'guard') {
      const fh = document.createElement('h4'); fh.textContent = 'Surface finish'; pane.insertBefore(fh, pane.querySelector('h4'));
      const box = document.createElement('div'); pane.insertBefore(box, fh.nextSibling);
      const sides = w.kind === 'exterior' ? [['A', 'Inside face'], ['B', 'Outside face']] : [['A', 'Face A'], ['B', 'Face B']];
      const clicked = this.viewer.selection?.side;
      for (const [side, lbl] of sides) {
        const slot = w.kind === 'exterior' && side === 'B' ? 'exterior' : 'wall';
        box.appendChild(this._finishRow({ key: `wall:${id}:${side}`, label: `${lbl}${clicked === side ? ' (clicked)' : ''}`, slot, value: dw.finish?.[side] || null, allowDefault: true,
          set: (val) => this.store.commit(`Wall finish: ${w.name}`, (d) => { const x = d.walls.find((q) => q.id === id); if (!val) { if (x.finish) delete x.finish[side]; } else (x.finish ||= {})[side] = val; }) }));
      }
    }
    pane.querySelectorAll('[data-add]').forEach((b) => b.onclick = () => this.addOpening(id, b.dataset.add));
    const hint = document.createElement('p'); hint.className = 'hint';
    hint.textContent = `Opening positions on this wall are measured from its ${dirName} end. Gable walls take their height from the roof parameters (Dimensions tab).`;
    pane.appendChild(hint);
  }

  _openingPanel(pane, id) {
    const R = this.store.resolved, o = R.openings.find((x) => x.id === id), d0 = this.store.doc.openings.find((x) => x.id === id), w = R.wallById[o.wall];
    pane.innerHTML = `<h3>${esc(o.id)}</h3><div class="sub">${esc(o.type)} on ${esc(w.name)} · <span class="badge ${o.confidence}">${o.confidence}</span></div>
      <div data-g="f"></div>${d0.source ? `<div class="note">Source: ${esc(d0.source)}</div>` : ''}
      <div class="btnrow"><button class="btn" data-act="wall">Select wall</button><button class="btn danger" data-act="del">Remove opening</button></div>
      <p class="hint">Values can be numbers (6'-2", 74", 6.5) or expressions using the Dimensions parameters (e.g. <code>winHead</code>) so they follow future changes.</p>`;
    const f = pane.querySelector('[data-g=f]');
    const set = (label, key) => (v) => this.store.commit(label, (d) => { d.openings.find((x) => x.id === id)[key] = v; });
    const styles = o.type === 'window' ? WINDOW_STYLES : DOOR_STYLES;
    const srow = document.createElement('div'); srow.className = 'field';
    srow.innerHTML = `<label><span class="lbl">Style</span></label><select>${[...new Set([d0.style, ...styles])].filter(Boolean).map((s) => `<option ${s === d0.style ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>`;
    srow.querySelector('select').onchange = (e) => this.store.commit('Change opening style', (d) => { d.openings.find((x) => x.id === id).style = e.target.value; });
    f.appendChild(srow);
    this._field(f, { label: `Centre from ${wallDirName(w)} end`, raw: d0.at, env: R.env, onCommit: set('Move opening', 'at') });
    this._field(f, { label: 'Width', raw: d0.width, env: R.env, onCommit: set('Resize opening', 'width') });
    this._field(f, { label: o.type === 'window' ? 'Sill height' : 'Threshold', raw: d0.sill, env: R.env, onCommit: set('Change sill', 'sill') });
    if (o.shape === 'rake') this._field(f, { label: 'Gap below roof', raw: d0.rakeGap ?? 0.9, env: R.env, onCommit: set('Change transom', 'rakeGap') });
    else this._field(f, { label: o.shape === 'pentagon' ? 'Peak height' : 'Head height', raw: d0.head, env: R.env, onCommit: set('Change head', 'head') });
    if (o.shape === 'pentagon') this._field(f, { label: 'Shoulder height', raw: d0.shoulder, env: R.env, onCommit: set('Change shoulder', 'shoulder') });
    this._field(f, { label: 'Opening height', raw: o.z1 - o.z0, readOnly: true });
    pane.querySelector('[data-act=wall]').onclick = () => this.viewer.select({ kind: 'wall', id: o.wall });
    pane.querySelector('[data-act=del]').onclick = () => { this.store.commit(`Remove ${id}`, (d) => { d.openings = d.openings.filter((x) => x.id !== id); }); this.viewer.select(null); };
  }

  _roomPanel(pane, id) {
    const R = this.store.resolved, r = R.rooms.find((x) => x.id === id), dr = this.store.doc.rooms.find((x) => x.id === id);
    pane.innerHTML = `<h3>${esc(r.name.split(' (')[0])}</h3><div class="sub">${LEVEL_NAMES[r.level] || 'Main floor'} · <span class="badge ${r.confidence}">${r.confidence}</span></div><div data-g="f"></div>
      ${r.note ? `<div class="note">${esc(r.note)}</div>` : ''}`;
    const f = pane.querySelector('[data-g=f]');
    const F = resolveFinishes(this.store.doc);
    const fh = document.createElement('h4'); fh.textContent = 'Floor finish'; f.before(fh);
    const fr = this._finishRow({ key: 'floor:' + id, label: 'Floor', slot: 'floor', value: F.floors[id] || F.floors.great,
      set: (val) => this.store.commit(`Floor: ${r.name.split(' (')[0]}`, (d) => { (((d.materials ||= {}).assignments ||= {}).floors ||= {})[id] = val; }) });
    fh.after(fr);
    if (r.ceiling) {
      const cr = this._finishRow({ key: 'ceiling:' + id, label: 'Ceiling', slot: 'ceiling', value: F.ceilings[id] || F.ceiling,
        set: (val) => this.store.commit(`Ceiling: ${r.name.split(' (')[0]}`, (d) => { (((d.materials ||= {}).assignments ||= {}).ceilings ||= {})[id] = val; }) });
      fr.after(cr);
    }
    this._field(f, { label: 'Name', raw: dr.name, kind: 'text', onCommit: (v) => this.store.commit('Rename room', (d) => { d.rooms.find((x) => x.id === id).name = v; }) });
    const row = document.createElement('div'); row.className = 'field'; row.innerHTML = `<label><span class="lbl">Floor area</span></label><div class="ro">${fmtArea(r.area)}</div>`; f.appendChild(row);
    const xs = r.polygon.map((p) => p[0]), ys = r.polygon.map((p) => p[1]);
    this._field(f, { label: 'Width (E–W)', raw: Math.max(...xs) - Math.min(...xs), readOnly: true });
    this._field(f, { label: 'Depth (N–S)', raw: Math.max(...ys) - Math.min(...ys), readOnly: true });
    const ceil = r.ceiling?.type === 'vault' ? `Vaulted ${ftIn(R.env.plateH)} – ${ftIn(R.env.ridgeH)}` : r.ceiling?.h ? ftIn(r.ceiling.h) : '—';
    const crow = document.createElement('div'); crow.className = 'field'; crow.innerHTML = `<label><span class="lbl">Ceiling</span></label><div class="ro">${esc(ceil)}</div>`; f.appendChild(crow);
    const p = document.createElement('p'); p.className = 'hint'; p.textContent = 'Room sizes follow the Dimensions parameters (footprint, great-room depth, wall thicknesses).'; pane.appendChild(p);
  }

  _stairPanel(pane, id) {
    const env = this.store.resolved.env, st = this.store.resolved.stairs.find((x) => x.id === id) || this.store.resolved.stairs[0];
    if (st.type === 'spiral') {
      pane.innerHTML = `<h3>${esc(st.name)}</h3><div class="sub"><span class="badge ${st.confidence}">${st.confidence}</span></div><div data-g="f"></div><div class="note">${esc(st.source || '')}</div>`;
      const f = pane.querySelector('[data-g=f]');
      this._field(f, { label: 'Diameter', raw: st.radius * 2, readOnly: true });
      this._field(f, { label: 'Risers', raw: String(st.risers), kind: 'text', readOnly: true });
      this._field(f, { label: 'Riser height', raw: st.riser, readOnly: true });
      return;
    }
    pane.innerHTML = `<h3>${esc(st.name)}</h3><div class="sub"><span class="badge ${st.confidence}">${st.confidence}</span></div><div data-g="f"></div><div class="note">${esc(st.source)}</div>
      <p class="hint">Stair geometry is driven by the riser, tread, width and floor-to-floor parameters in the Dimensions tab.</p>`;
    const f = pane.querySelector('[data-g=f]');
    const F = resolveFinishes(this.store.doc);
    const sh = document.createElement('h4'); sh.textContent = 'Finishes'; f.before(sh);
    sh.after(this._finishRow({ key: 'stair', label: 'Treads', slot: 'stair', value: F.stair, set: (val) => this.store.commit('Stair treads', (d) => { ((d.materials ||= {}).assignments ||= {}).stair = val; }) }));
    this._field(f, { label: 'Risers', raw: '15', kind: 'text', readOnly: true });
    this._field(f, { label: 'Riser height', raw: env.riser, readOnly: true });
    this._field(f, { label: 'Tread run', raw: env.tread, readOnly: true });
    this._field(f, { label: 'Width', raw: env.stairW, readOnly: true });
  }

  _dims(pane) {
    const doc = this.store.doc, env = this.store.resolved.env, ref = this.reference.params;
    pane.innerHTML = `<h3>Architectural dimensions</h3><div class="sub">Every wall, opening, room and roof is computed from these values. Coloured dots show confidence; hover a label for its source.</div>`;
    for (const [group, keys] of PARAM_GROUPS) {
      const h = document.createElement('h4'); h.textContent = group; pane.appendChild(h);
      for (const k of keys) {
        const p = doc.params[k]; if (!p) continue;
        const row = this._field(pane, {
          label: p.label, raw: p.value, env, conf: p.confidence, title: `${k} — ${p.source || ''}`,
          onCommit: (v) => {
            if (typeof v === 'string') return new Error('Parameters must be plain dimensions, not expressions');
            if (v <= 0 && !['overhang'].includes(k)) return new Error('Must be greater than zero');
            return this.store.commit(`Set ${p.label}`, (d) => { d.params[k].value = v; });
          },
        });
        if (ref[k] && Math.abs(ref[k].value - p.value) > 1e-6) {
          const b = document.createElement('button'); b.className = 'btn small'; b.textContent = '↺'; b.title = `Reset to reference ${ftIn(ref[k].value)}`;
          b.style.marginLeft = '4px'; b.onclick = () => this.store.commit(`Reset ${p.label}`, (d) => { d.params[k].value = ref[k].value; });
          row.querySelector('label').appendChild(b);
        }
      }
    }
    const note = document.createElement('div'); note.className = 'note';
    note.innerHTML = 'Tip: change <b>Footprint length</b> to 34\'-0" to see the alternative you described — the north rooms shrink to fit.';
    pane.appendChild(note);
  }

  _library(pane) {
    const v = this.viewer;
    pane.innerHTML = `<h3>Furniture & fixtures</h3><div class="sub">Pick an item, then click in the view to place it. <kbd>R</kbd> rotates while placing, <kbd>Esc</kbd> cancels. Lighting and electrical come in Phase 3.</div>`;
    for (const cat of CATEGORIES) {
      const h = document.createElement('h4'); h.textContent = cat; pane.appendChild(h);
      const grid = document.createElement('div'); grid.className = 'lib-grid';
      for (const [type, def] of Object.entries(CATALOG).filter(([, d]) => d.cat === cat)) {
        const b = document.createElement('button');
        b.className = 'lib-item' + (v.tool === 'place' && v.placeType === type ? ' on' : '');
        b.innerHTML = `<b>${esc(def.name)}</b><span>${ftIn(def.size[0])} × ${ftIn(def.size[1])}</span>`;
        b.onclick = () => { if (v.mode === 'walk') v.setMode('orbit'); v.setTool(v.tool === 'place' && v.placeType === type ? 'select' : 'place', type); };
        grid.appendChild(b);
      }
      pane.appendChild(grid);
    }
  }

  _measure(pane) {
    const v = this.viewer;
    pane.innerHTML = `<h3>Measurements</h3><div class="sub">Press <kbd>M</kbd> or the ruler tool, then click two points on any surface. Hold <kbd>Shift</kbd> to lock to the dominant axis. In plan view points snap to the grid.</div>
      <div class="btnrow" style="margin-top:0"><button class="btn ${v.tool === 'measure' ? 'primary' : ''}" data-act="tool">${v.tool === 'measure' ? 'Measuring… (Esc to stop)' : 'Start measuring'}</button>${v.measurements.length ? '<button class="btn" data-act="clear">Clear all</button>' : ''}</div>
      <h4>Taken (${v.measurements.length})</h4>
      <div class="list">${v.measurements.map((m, i) => {
        const d = m.b.clone().sub(m.a); const horiz = Math.hypot(d.x, d.z);
        return `<div class="row"><span class="grow"><b>${ftIn(m.a.distanceTo(m.b))}</b> <span class="meta">#${i + 1}${Math.abs(d.y) > 0.04 ? ` · ↔ ${ftIn(horiz)} · ↕ ${ftIn(Math.abs(d.y))}` : ''}</span></span><button class="btn small" data-del="${m.id}">✕</button></div>`;
      }).join('') || '<div class="row"><span class="meta">No measurements yet</span></div>'}</div>
      <p class="hint">Measurements are temporary annotations for this session; they are not part of the saved design.</p>`;
    pane.querySelector('[data-act=tool]').onclick = () => { v.setTool(v.tool === 'measure' ? 'select' : 'measure'); };
    pane.querySelector('[data-act=clear]')?.addEventListener('click', () => v.clearMeasurements());
    pane.querySelectorAll('[data-del]').forEach((b) => b.onclick = () => v.deleteMeasurement(b.dataset.del));
  }

  _help(pane) {
    const rows = [['1 / 2 / 3', 'Orbit / Walk / Plan view'], ['V', 'Select'], ['G', 'Move selected object'], ['R', 'Rotate selected object (or the item being placed)'], ['M', 'Measure'],
      ['Del', 'Delete selected object'], ['Ctrl+D', 'Duplicate selected object'], ['Arrow keys', 'Nudge selected object by the snap step'], ['Ctrl+Z / Ctrl+Y', 'Undo / Redo'], ['Esc', 'Cancel tool / clear selection'], ['Shift / Ctrl + click', 'Add or remove an item from the selection'], ['Ctrl+A', 'Select every light'], ['Ctrl+S', 'Save the current design'],
      ['F', 'Fly (in Walk view) · frame the selection (Orbit)'], ['E / Q', 'Fly up / down'], ['Tab', 'Walk: toggle edit mode'],
      ['W A S D', 'Walk (in Walk view)'], ['Shift', 'Walk faster · lock measurement to an axis'], ['Right-drag', 'Pan (Orbit) · left or right drag pans in Plan'], ['Scroll', 'Zoom']];
    pane.innerHTML = `<h3>Keyboard & mouse</h3><div class="list">${rows.map(([k, d]) => `<div class="row" style="cursor:default"><span class="grow">${esc(d)}</span><span class="meta"><kbd>${esc(k)}</kbd></span></div>`).join('')}</div>`;
  }

  // ------------------------------------------------------------ status
  renderStatus(extra) {
    const v = this.viewer;
    const hint = v.mode === 'walk' ? (this.walkLocked ? 'Walking (mouse captured) — W A S D to move, Shift to run, Esc to release' : 'Walking — W A S D / arrows to move, drag to look, F to fly')
      : v.tool === 'measure' ? (v.measureStart ? 'Click the second point (Shift = lock axis, Esc = cancel)' : 'Click the first point to measure')
      : v.tool === 'place' ? `Placing ${(CATALOG[v.placeType] || FIXTURES[v.placeType])?.name} — click to place${FIXTURES[v.placeType]?.mount === 'wall' ? ' on a wall face' : ''}, R to rotate, Esc to cancel`
      : v.mode === 'plan' ? 'Plan — drag to pan, scroll to zoom, click to select' : 'Orbit — drag to rotate, right-drag to pan, scroll to zoom, click to select';
    const c = v.mode === 'walk' && this.walkPos ? `X ${ftIn(this.walkPos.x)} · Y ${ftIn(this.walkPos.y)} · floor ${ftIn(this.walkPos.feet)}` : this.cursor ? `X ${ftIn(this.cursor.x)} · Y ${ftIn(this.cursor.y)}` : '';
    const sel = v.selection?.kind === 'multi' ? `${v.selection.ids.length} items selected` : v.selection ? `${v.selection.kind}: ${v.selection.kind === 'object' ? (this.store.doc.objects.find((o) => o.id === v.selection.id)?.name || '') : v.selection.id}` : 'Nothing selected';
    this.el.status.innerHTML = `<span class="grow">${esc(extra || hint)}</span><span>${esc(c)}</span><span>Snap ${v.snap.enabled ? ftIn(v.snap.step) : 'off'}</span><span>${esc(sel)}</span>`;
  }

  _setSheet(open) {
    if (this.sheetOpen === open) return;
    this.sheetOpen = open;
    q('#shell').classList.toggle('sheet-open', open);
  }

  /** touch screens: on-screen joystick for walking + a button that flips the light under the centre dot */
  _initTouchWalk() {
    const el = this.el.stick = document.createElement('div'); el.id = 'stick'; el.hidden = true; el.innerHTML = '<i></i>';
    this.el.view.appendChild(el);
    const knob = el.firstChild, R = 40; let id = null, cx = 0, cy = 0;
    const set = (dx, dy) => {
      const m = Math.hypot(dx, dy), k = m > R ? R / m : 1; dx *= k; dy *= k;
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
      const dead = Math.hypot(dx, dy) < R * 0.12;
      this.viewer.stick = dead ? { f: 0, s: 0 } : { f: -dy / R, s: dx / R };
    };
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation(); id = e.pointerId; el.setPointerCapture?.(id);
      const r = el.getBoundingClientRect(); cx = r.left + r.width / 2; cy = r.top + r.height / 2; set(e.clientX - cx, e.clientY - cy);
    });
    el.addEventListener('pointermove', (e) => { if (e.pointerId === id) set(e.clientX - cx, e.clientY - cy); });
    const end = (e) => { if (e.pointerId !== id) return; id = null; set(0, 0); };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    const act = this.el.walkAct = document.createElement('button'); act.id = 'walk-act'; act.hidden = true;
    act.innerHTML = '💡<span>Switch</span>'; act.title = 'Switch the light (or wall switch) in the middle of the view';
    act.onclick = () => { const n = this.viewer.interact(); this.toast(n ? `Switched: ${n}` : 'Aim the centre dot at a light or switch, then tap 💡'); };
    this.el.view.appendChild(act);
  }

  _renderWalkHint() {
    const walk = this.viewer.mode === 'walk';
    this.el.walk.hidden = !walk || (this.viewer.walkEdit && !this.viewer.fly && !this.phoneLayout); // in edit mode the edit bar carries the instructions
    const touch = this.viewer.touch;
    this.el.stick.hidden = this.el.walkAct.hidden = !(walk && touch);
    this.el.view.classList.toggle('walking-touch', walk && touch);
    this.el.walk.innerHTML = touch
      ? (this.viewer.walkEdit ? '<b>Drag</b> to look · <b>stick</b> to walk · <b>tap</b> a light or object to edit it' : '<b>Drag</b> to look · <b>stick</b> to walk · 💡 switches the light you aim at')
      : this.viewer.fly
      ? '✈ Flying · <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> move where you look · <kbd>E</kbd> up · <kbd>Q</kbd> down · drag or right-drag to look · scroll = speed · <kbd>Shift</kbd> fast · <kbd>F</kbd> land'
      : this.viewer.walkEdit
      ? '<kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> walk · <b>drag</b> look · <b>click</b> an object to edit it · <kbd>E</kbd> flip a switch · <kbd>Tab</kbd> edit mode off'
      : '<kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> or arrows to move · <b>drag</b> to look · <kbd>Shift</kbd> faster · <kbd>E</kbd> switch a light · <kbd>Tab</kbd> edit mode';
    let ch = this.el.view.querySelector('.crosshair');
    if (walk && !ch) { ch = document.createElement('div'); ch.className = 'crosshair'; this.el.view.appendChild(ch); }
    if (!walk && ch) ch.remove();
  }

  // ------------------------------------------------------------ surfaces (ceilings, roof, trim, frames, deck)
  _surfacePanel(pane, sid) {
    const F = resolveFinishes(this.store.doc), R = this.store.resolved;
    const commitA = (label, key) => (val) => this.store.commit(label, (d) => { ((d.materials ||= {}).assignments ||= {})[key] = val; });
    pane.innerHTML = '';
    const h = (t, sub) => { pane.insertAdjacentHTML('beforeend', `<h3>${esc(t)}</h3><div class="sub">${esc(sub)}</div>`); };
    if (sid.startsWith('ceiling:')) {
      const room = sid.split(':')[1], r = R.rooms.find((x) => x.id === room);
      const name = r ? r.name.split(' (')[0] : room;
      h(`Ceiling — ${name}`, r?.ceiling?.type === 'vault' ? `Vaulted ${ftIn(R.env.plateH)} – ${ftIn(R.env.ridgeH)}` : r?.ceiling?.h ? `Flat, ${ftIn(r.ceiling.h)}` : '');
      pane.appendChild(this._finishRow({ key: sid, label: 'This ceiling', slot: 'ceiling', value: F.ceilings[room] || F.ceiling,
        set: (val) => this.store.commit(`Ceiling: ${name}`, (d) => { (((d.materials ||= {}).assignments ||= {}).ceilings ||= {})[room] = val; }) }));
      const b = document.createElement('div'); b.className = 'btnrow'; b.innerHTML = '<button class="btn small">Use this finish on every ceiling</button>';
      b.querySelector('button').onclick = () => this.store.commit('All ceilings', (d) => { const a = ((d.materials ||= {}).assignments ||= {}); a.ceiling = structuredClone(F.ceilings[room] || F.ceiling); a.ceilings = {}; });
      pane.appendChild(b);
    } else if (sid === 'roof') {
      h('Roof', 'Exterior roofing (not observed — placeholder)');
      pane.appendChild(this._finishRow({ key: 'roof', label: 'Roof', slot: 'roof', value: F.roof, set: commitA('Roof finish', 'roof') }));
    } else if (sid === 'trim' || sid === 'window') {
      h(sid === 'trim' ? 'Trim' : 'Window & door frames', 'Applies throughout the house');
      pane.appendChild(this._finishRow({ key: 'window', label: 'Window & door frames', slot: 'window', value: F.window, set: commitA('Window frames', 'window') }));
      pane.appendChild(this._finishRow({ key: 'trim', label: 'Casings, baseboards & stools', slot: 'trim', value: F.trim, set: commitA('Trim finish', 'trim') }));
    } else if (sid === 'deck') {
      h('Deck', 'Extent unknown (placeholder)');
      pane.appendChild(this._finishRow({ key: 'deck', label: 'Decking', slot: 'deck', value: F.deck, set: commitA('Deck finish', 'deck') }));
    }
    const p = document.createElement('p'); p.className = 'hint'; p.textContent = 'Pick a swatch to change it; paintable finishes also take any colour. Ctrl+Z undoes.'; pane.appendChild(p);
  }

  _showProbe(d) {
    const el = this.el.probe;
    if (d.fc == null || this.viewer.lightView !== 'surfaces') { el.hidden = true; return; }
    const r = this.el.view.getBoundingClientRect();
    el.hidden = false;
    el.style.left = `${d.x - r.left + 14}px`; el.style.top = `${d.y - r.top + 14}px`;
    const fc = d.fc, lux = fc * 10.764;
    el.innerHTML = `<b>${fc < 10 ? fc.toFixed(1) : Math.round(fc)} fc</b><span>${Math.round(lux)} lux · ${fc < 2 ? 'dark' : fc < 5 ? 'dim' : fc < 10 ? 'low ambient' : fc < 20 ? 'comfortable ambient' : fc < 50 ? 'task level' : 'very bright'}</span>`;
  }

  _renderLightLegend() {
    const v = this.viewer, el = this.el.lmLegend;
    el.hidden = v.lightView !== 'surfaces';
    if (el.hidden) { this.el.probe.hidden = true; return; }
    const stops = [0, 1, 2, 5, 10, 20, 30, 50, 80, 150];
    el.innerHTML = `<b>Light reaching each surface</b><div class="lm-ramp">${stops.map((fc) => { const c = fcColor(fc); return `<span><i style="background:rgb(${c.join(',')})"></i>${fc}</span>`; }).join('')}<span>fc</span></div>
      <span class="meta">Hover to read values · contour lines at 1, 2, 5, 10, 20, 50 fc · ${v.envState?.day > 0.1 ? 'includes daylight (approximate)' : 'electric light only'}</span>`;
  }

  _renderPhotoBar(d) {
    const el = this.el.photo, v = this.viewer, P = v.photo;
    if (d.state === 'preparing') { if (d.auto) return; el.hidden = false; el.className = ''; el.innerHTML = '<span>Preparing photoreal render… (building scene acceleration structure)</span>'; return; }
    if (d.state === 'error') { el.hidden = true; if (!d.auto) this.toast('Photoreal render is not available on this device: ' + d.message, { err: true }); return; }
    if (d.state === 'off') { el.hidden = true; this.renderTop(); return; }
    el.hidden = false;
    if (P.auto) { // ✦ automatic pass: a small, quiet indicator
      const n = d.samples ?? P.samples, pct = Math.min(100, Math.round((n / v.photoTarget) * 100));
      el.className = 'auto';
      el.innerHTML = `<span class="auto-ic">✦</span><span>${P.done ? 'Photoreal' : `Photoreal · ${pct}%`}</span><button class="btn small" data-save title="Download this image">⤓</button>`;
      el.querySelector('[data-save]').onclick = () => this.saveImage({ download: true, kind: 'render' });
      return;
    }
    el.className = '';
    const n = d.samples ?? P.samples, target = v.photoTarget + (P.extra || 0);
    const pct = Math.min(100, Math.round((n / target) * 100));
    const eta = P.rate > 0 ? Math.max(0, Math.ceil((target - n) / P.rate)) : null;
    const fmtT = (s) => (s >= 60 ? `${Math.floor(s / 60)} min ${s % 60 ? (s % 60) + ' s' : ''}` : `${s} s`);
    const done = d.state === 'done' || P.done;
    el.classList.toggle('done', done);
    el.innerHTML = `
      ${done ? '<span class="ok-dot">✓</span>' : '<span class="dot-live"></span>'}
      <div class="pb-main"><b>${done ? 'Render finished' : 'Rendering…'}</b>
        <div class="pb-bar"><i style="width:${pct}%"></i></div>
        <span class="meta">${done ? `${n} samples · ${fmtT(Math.round(P.elapsed))} · saved to <a href="#" data-gallery>Images</a>` : `${n} / ${target} samples${eta != null && n > 3 ? ` · about ${fmtT(eta)} left` : ''} · hold still (moving restarts)`}</span></div>
      <label class="pb-q" title="How long to refine. More samples = less grain.">Quality <select class="compact" data-q>${[['draft', 'Draft · 64'], ['good', 'Good · 256'], ['final', 'Final · 640']].map(([k, l]) => `<option value="${k}" ${P.quality === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="pb-q" title="Edge-preserving smoothing of leftover grain"><input type="checkbox" data-dn ${P.denoise ? 'checked' : ''}> Smooth</label>
      ${done ? '<button class="btn small" data-more title="Keep refining for another round">Refine more</button>' : ''}
      <button class="btn small ${done ? 'primary' : ''}" data-save title="Download this image as a PNG">⤓ Save image</button>
      <button class="btn small" data-exit>Exit</button>`;
    el.querySelector('[data-exit]').onclick = () => v.stopPhoto();
    el.querySelector('[data-q]').onchange = (e) => v.setPhotoQuality(e.target.value);
    el.querySelector('[data-dn]').onchange = (e) => { P.denoise = e.target.checked; };
    el.querySelector('[data-save]').onclick = () => this.saveImage({ download: true, kind: 'render' });
    const more = el.querySelector('[data-more]'); if (more) more.onclick = () => v.refineMore();
    const gl = el.querySelector('[data-gallery]'); if (gl) gl.onclick = (e) => { e.preventDefault(); this.tab = 'designs'; this.renderPanel(); };
    if (d.state === 'done' && !P.savedKey && !P.auto) { P.savedKey = v._photoCamKey + n; this.saveImage({ download: false, kind: 'render', quiet: true }); }
    if (d.state === 'on' && d.samples === 0) P.savedKey = null;
    if (d.state === 'on' && d.samples == null) this.renderTop();
  }

  // ------------------------------------------------------------ edit HUD (Walk + edit mode)
  _renderEditHUD() {
    const v = this.viewer, hud = this.el.hud;
    const show = v.mode === 'walk' && v.walkEdit;
    hud.hidden = !show || (v.fly && !v.selection) || this.phoneLayout; // phone: the bottom sheet is the editor
    if (!show) { hud.innerHTML = ''; return; }
    const sel = v.selection;
    if (sel?.kind === 'multi') {
      const lids = sel.ids.filter((id) => isLight(this.store.doc.objects.find((x) => x.id === id)));
      hud.className = 'hud-compact';
      hud.innerHTML = `<b>${sel.ids.length} selected</b>${lids.length ? `<span class="meta">${lids.length} light${lids.length > 1 ? 's' : ''}</span>
        <button class="btn small" data-m="on">On</button><button class="btn small" data-m="off">Off</button>
        ${[2700, 3000, 3500, 4000].map((k) => `<button class="btn small" data-mk="${k}">${k}K</button>`).join('')}` : ''}
        <button class="btn small danger" data-m="del">Delete</button><button class="btn small" data-m="clear">Done</button>
        <span class="meta"><kbd>Shift</kbd>+click to add/remove · arrows move all</span>`;
      const all = (label, fn) => this.store.commit(`${label} (${lids.length})`, (d) => { for (const id of lids) { const x = d.objects.find((q) => q.id === id); if (x) fn(x); } });
      hud.querySelector('[data-m=on]')?.addEventListener('click', () => all('Turn on', (x) => { x.on = true; }));
      hud.querySelector('[data-m=off]')?.addEventListener('click', () => all('Turn off', (x) => { x.on = false; }));
      hud.querySelectorAll('[data-mk]').forEach((b) => b.onclick = () => all(`Colour temperature ${b.dataset.mk} K`, (x) => { x.cct = +b.dataset.mk; }));
      hud.querySelector('[data-m=del]').onclick = () => this.deleteSelected();
      hud.querySelector('[data-m=clear]').onclick = () => v.select(null);
      return;
    }
    const o = sel?.kind === 'object' ? this.store.doc.objects.find((x) => x.id === sel.id) : null;
    if (!o) {
      const placing = v.tool === 'place';
      hud.className = 'hud-compact';
      hud.innerHTML = placing
        ? `<span>Placing <b>${esc((FIXTURES[v.placeType] || CATALOG[v.placeType])?.name)}</b> — point at the ${FIXTURES[v.placeType]?.mount === 'wall' ? 'wall' : FIXTURES[v.placeType]?.mount === 'ceiling' || FIXTURES[v.placeType]?.mount === 'pendant' ? 'ceiling' : 'floor'} and click</span><button class="btn small" data-hud="cancel">Cancel</button>`
        : `<div class="menu"><button class="btn small primary" data-hud="addlight">+ Add light ▾</button>${this._hudMenu ? `<div class="menu-pop up">${Object.entries(FIXTURES).filter(([, d]) => d.category === 'light').map(([k, d]) => `<button data-addtype="${k}">${esc(d.name)}</button>`).join('')}<hr>${Object.entries(FIXTURES).filter(([, d]) => d.category !== 'light').map(([k, d]) => `<button data-addtype="${k}">${esc(d.name)}</button>`).join('')}</div>` : ''}</div>
           <button class="btn small" data-hud="furniture">+ Add furniture</button>
           <span class="meta"><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> walk · drag to look · <b>click</b> a light, outlet or furniture to edit · <kbd>Tab</kbd> walk-only</span>`;
      hud.querySelector('[data-hud=cancel]')?.addEventListener('click', () => v.setTool('select'));
      hud.querySelector('[data-hud=addlight]')?.addEventListener('click', (e) => { e.stopPropagation(); this._hudMenu = !this._hudMenu; this._renderEditHUD(); });
      hud.querySelector('[data-hud=furniture]')?.addEventListener('click', () => { this.tab = 'library'; this.renderPanel(); });
      hud.querySelectorAll('[data-addtype]').forEach((b) => b.onclick = () => { this._hudMenu = false; v.setTool('place', b.dataset.addtype); });
      return;
    }
    const def = FIXTURES[o.type];
    const light = isLight(o);
    const swaps = def ? compatibleTypes(o.type) : [];
    const canRaise = !(def && def.mount === 'ceiling');
    hud.className = 'hud-full';
    hud.innerHTML = `
      <div class="hud-row">
        <b class="hud-name">${esc(o.name)}</b>
        ${swaps.length > 1 ? `<select class="compact" data-hud="type" title="Fixture type">${swaps.map((k) => `<option value="${k}" ${k === o.type ? 'selected' : ''}>${esc(FIXTURES[k].name)}</option>`).join('')}</select>` : `<span class="meta">${esc((def || CATALOG[o.type])?.name || '')}</span>`}
        <span class="spacer"></span>
        <button class="iconbtn" data-hud="close" title="Done (Esc)">✕</button>
      </div>
      <div class="hud-row">
        <span class="hud-group" title="Move relative to the way you're facing (arrow keys)">
          <button class="btn small" data-mv="left">◀ Left</button><button class="btn small" data-mv="right">Right ▶</button>
          ${def?.mount === 'wall' ? '' : '<button class="btn small" data-mv="fwd">▲ Away</button><button class="btn small" data-mv="back">▼ Toward</button>'}
        </span>
        ${canRaise ? '<span class="hud-group" title="PgUp / PgDn"><button class="btn small" data-mv="up">⤒ Raise</button><button class="btn small" data-mv="down">⤓ Lower</button></span>' : ''}
        ${def?.mount === 'wall' || def?.mount === 'ceiling' ? '' : '<button class="btn small" data-mv="rot">⟳ 15°</button>'}
        <button class="btn small" data-hud="dup">Duplicate</button>
        <button class="btn small danger" data-hud="del">Delete</button>
      </div>
      ${light ? `<div class="hud-row">
        <label class="toggle" title="On / off"><input type="checkbox" data-hud="on" ${o.on !== false ? 'checked' : ''}><span></span></label>
        <label class="hud-slider">Brightness <input type="range" class="slider" min="100" max="4000" step="50" value="${o.lumens || 800}" data-hud="lm"><span class="meta" data-v="lm">${o.lumens} lm</span></label>
        <label class="hud-slider">Colour <input type="range" class="slider cct" min="2200" max="6500" step="100" value="${o.cct || 3000}" data-hud="cct"><span class="meta" data-v="cct">${o.cct} K</span></label>
      </div>` : ''}
      <div class="hud-tip">Arrows nudge · PgUp/PgDn raise/lower · Del deletes · Esc done · full settings in the panel →</div>`;
    const commit = (label, fn) => this.store.commit(label, (d) => { const x = d.objects.find((q) => q.id === o.id); if (x) fn(x); });
    hud.querySelector('[data-hud=close]').onclick = () => v.select(null);
    hud.querySelectorAll('[data-mv]').forEach((b) => b.onclick = (e) => {
      const k = b.dataset.mv, big = e.shiftKey;
      if (k === 'up' || k === 'down') this.raiseSelected(k === 'up' ? 1 : -1, big);
      else if (k === 'rot') commit('Rotate', (x) => { x.rot = ((x.rot || 0) + 15 + 540) % 360 - 180; });
      else this.nudgeView(k, big);
    });
    hud.querySelector('[data-hud=dup]').onclick = () => this.duplicateSelected();
    hud.querySelector('[data-hud=del]').onclick = () => this.deleteSelected();
    hud.querySelector('[data-hud=type]')?.addEventListener('change', (e) => this.changeFixtureType(o.id, e.target.value));
    if (light) {
      hud.querySelector('[data-hud=on]').onchange = (e) => commit(e.target.checked ? 'Turn on light' : 'Turn off light', (x) => { x.on = e.target.checked; });
      const lm = hud.querySelector('[data-hud=lm]'), cct = hud.querySelector('[data-hud=cct]');
      lm.oninput = () => { hud.querySelector('[data-v=lm]').textContent = `${lm.value} lm`; v.previewFixture(o.id, { lumens: +lm.value }); };
      lm.onchange = () => commit('Change brightness', (x) => { x.lumens = +lm.value; });
      cct.oninput = () => { hud.querySelector('[data-v=cct]').textContent = `${cct.value} K`; };
      cct.onchange = () => commit('Change colour temperature', (x) => { x.cct = +cct.value; });
    }
  }

  /** move the selection left/right/away/toward relative to the camera (Walk/Orbit), or along its wall */
  nudgeView(dir, big = false) {
    const v = this.viewer, ids = v.selectedIds; if (!ids.length) return;
    const step = (v.snap.enabled ? v.snap.step : 0.25) * (big ? 4 : 1);
    const { right, fwd, camRight } = v.viewAxes();
    const vec = { left: [-right[0], -right[1]], right, fwd, back: [-fwd[0], -fwd[1]] }[dir];
    const R = this.store.resolved;
    this.store.commit(ids.length > 1 ? `Nudge ${ids.length} items` : 'Nudge', (dd) => {
      for (const id of ids) {
        const x = dd.objects.find((q) => q.id === id); if (!x) continue;
        if (FIXTURES[x.type]?.mount === 'wall') {
          if (dir !== 'left' && dir !== 'right') continue;
          const w = R.wallById[x.wall]; if (!w) continue;
          const sgn = Math.sign(camRight[0] * w.dir[0] + camRight[1] * w.dir[1]) || 1;
          x.at = r3(Math.max(0.3, Math.min(w.len - 0.3, x.at + (dir === 'right' ? 1 : -1) * sgn * step)));
        } else { x.x = r3(x.x + vec[0] * step); x.y = r3(x.y + vec[1] * step); }
      }
    });
  }

  raiseSelected(sgn, big = false) {
    const v = this.viewer, ids = v.selectedIds; if (!ids.length) return;
    const step = (v.snap.enabled ? Math.min(v.snap.step, 0.5) : 0.25) * (big ? 4 : 1) * sgn;
    const objs = ids.map((id) => this.store.doc.objects.find((x) => x.id === id)).filter(Boolean);
    if (objs.every((o) => FIXTURES[o.type]?.mount === 'ceiling')) { this.toast('Ceiling fixtures follow the ceiling. Switch the type to a pendant to hang it lower.'); return; }
    const ctx = v.fctx;
    this.store.commit(sgn > 0 ? 'Raise' : 'Lower', (d) => {
      for (const id of ids) {
        const x = d.objects.find((q) => q.id === id); if (!x) continue;
        const def = FIXTURES[x.type];
        if (def?.mount === 'ceiling') continue;
        if (def?.mount === 'wall') x.height = r3(Math.max(0.2, (x.height ?? def.defaults.height) + step));
        else if (def?.mount === 'pendant') {
          const maxB = ctx.ceilingAt(x.x, x.y, x.level || 'main') - ctx.levelZ(x.level || 'main') - x.h - 0.2;
          x.bottom = r3(Math.min(maxB, Math.max(3, (x.bottom ?? def.defaults.bottom) + step)));
        } else x.z = r3(Math.max(ctx.levelZ(x.level || 'main'), (x.z || 0) + step));
      }
    });
  }

  changeFixtureType(id, type) { this.changeFixtureTypes([id], type); }
  changeFixtureTypes(ids, type) {
    const def = FIXTURES[type];
    const objs = ids.map((id) => this.store.doc.objects.find((x) => x.id === id)).filter((o) => o && o.type !== type);
    if (!objs.length) return;
    this.store.commit(objs.length > 1 ? `Change ${objs.length} fixtures to ${def.name}` : `Change to ${def.name}`, (d) => {
      for (const o of objs) {
        const x = d.objects.find((q) => q.id === o.id); const oldDef = FIXTURES[o.type];
        const keepLm = x.lumens !== oldDef.defaults.lumens;
        for (const k of ['beam', 'tilt', 'aim', 'bottom', 'height', 'device', 'controls', 'metal', 'lampType', 'arms']) delete x[k];
        Object.assign(x, structuredClone(def.defaults), { type, w: def.size[0], d: def.size[1], h: def.size[2] });
        if (keepLm && o.lumens) x.lumens = o.lumens;
        if (o.cct && def.category === 'light') x.cct = o.cct;
        if (o.name === oldDef.name) x.name = def.name;
        if (oldDef.category === 'electrical' && o.controls && type === 'switch') x.controls = o.controls;
        if (oldDef.mount === 'wall' && def.mount === 'wall' && o.height != null && oldDef.category === def.category) x.height = o.height;
      }
    });
  }

  // ------------------------------------------------------------ actions
  deleteSelected() {
    const ids = this.viewer.selectedIds; if (!ids.length) return;
    const o = this.store.doc.objects.find((x) => x.id === ids[0]);
    this.store.commit(ids.length > 1 ? `Delete ${ids.length} items` : `Delete ${o?.name || 'object'}`, (d) => { d.objects = d.objects.filter((x) => !ids.includes(x.id)); });
    this.viewer.select(null);
  }

  duplicateSelected() {
    const ids = this.viewer.selectedIds; if (!ids.length) return;
    const step = Math.max(this.viewer.snap.enabled ? this.viewer.snap.step : 0.5, 1);
    const copies = ids.map((sid) => this.store.doc.objects.find((x) => x.id === sid)).filter(Boolean).map((o) => {
      const id = 'obj-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      return FIXTURES[o.type]?.mount === 'wall' ? { ...o, id, at: o.at + Math.max(step, 1) } : { ...o, id, x: o.x + step, y: o.y - step };
    });
    this.store.commit(copies.length > 1 ? `Duplicate ${copies.length} items` : `Duplicate ${copies[0].name}`, (d) => { d.objects.push(...copies); });
    this.viewer.selectMany(copies.map((c) => c.id));
  }

  nudge(dx, dy) {
    const ids = this.viewer.selectedIds; if (!ids.length) return;
    const s = this.viewer.snap.enabled ? this.viewer.snap.step : 1 / 12;
    this.store.commit('Nudge object', (d) => {
      for (const id of ids) {
        const o = d.objects.find((x) => x.id === id); if (!o) continue;
        if (FIXTURES[o.type]?.mount === 'wall') { o.at = Math.round((o.at + (dx || dy) * s) * 1000) / 1000; continue; }
        o.x = Math.round((o.x + dx * s) * 1000) / 1000; o.y = Math.round((o.y + dy * s) * 1000) / 1000;
      }
    });
  }

  addOpening(wallId, kind) {
    const R = this.store.resolved, w = R.wallById[wallId];
    const width = kind === 'door' ? 3.0 : 3.0;
    // find the widest free stretch on the wall (main level) and centre the new opening there
    const occ = w.openings.filter((o) => o.level !== 'lower').map((o) => [o.s0 - 0.5, o.s1 + 0.5]).sort((a, b) => a[0] - b[0]);
    let best = null, s = w.thickness + 0.5;
    for (const [a, b] of [...occ, [w.len - w.thickness - 0.5, Infinity]]) { if (a - s >= width && (!best || a - s > best[1] - best[0])) best = [s, a]; s = Math.max(s, b); }
    if (!best) { this.toast('No free stretch of wall wide enough for a new opening', { err: true }); return; }
    const base = (kind === 'door' ? 'D' : 'W') + '-' + wallId.replace(/^(ext|part)-/, '');
    let n = 1; while (this.store.doc.openings.some((o) => o.id === `${base}${n}`)) n++;
    const id = `${base}${n}`;
    const at = Math.round(((best[0] + best[1]) / 2) * 100) / 100;
    const err = this.store.commit(`Add ${kind} ${id}`, (d) => {
      d.openings.push(kind === 'door'
        ? { id, wall: wallId, type: 'door', style: w.kind === 'exterior' ? 'entry-half-lite' : 'interior', at, width, sill: 0, head: 6.83, confidence: 'speculative', source: 'Added in planner' }
        : { id, wall: wallId, type: 'window', style: 'casement', at, width, sill: 'winSill', head: 'winHead', confidence: 'speculative', source: 'Added in planner' });
    });
    if (err) this.toast(err.message, { err: true }); else this.viewer.select({ kind: 'opening', id });
  }

  toast(msg, { err = false, action, timeout = 3500 } = {}) {
    const t = document.createElement('div'); t.className = 'toast' + (err ? ' err' : '');
    t.innerHTML = `<span>${esc(msg)}</span>`;
    if (action) { const b = document.createElement('button'); b.textContent = action.label; b.onclick = () => { action.fn(); t.remove(); }; t.appendChild(b); }
    this.el.toasts.appendChild(t);
    setTimeout(() => t.remove(), action ? timeout * 2.5 : timeout);
  }
}

function wallDirName(w) {
  const [dx, dy] = w.dir;
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? 'west' : 'east';
  return dy > 0 ? 'south' : 'north';
}
const q = (s) => document.querySelector(s);
const num = (v) => { if (typeof v !== 'number') throw new Error('Enter a plain dimension'); return v; };
const pos = (v) => { const n = num(v); if (n <= 0) throw new Error('Must be greater than zero'); return n; };

installLightingUI(UI);

const r3 = (v) => Math.round(v * 1000) / 1000;

installFinishesUI(UI);
installDesignsUI(UI);
installFramingUI(UI);
