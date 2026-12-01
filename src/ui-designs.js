// Phase 5 UI: named designs (save / open / duplicate / rename / delete), JSON import & export, saved images
// (renders + screenshots), plan & schedule exports, and the single-file shareable app. Installed onto UI.
import { listDesigns, getDesign, putDesign, deleteDesign, listImages, getImage, putImage, deleteImage, thumbnail, dataURLtoBlob, uid } from '@hp/src/storage.js';
import { buildSchedule, scheduleCSV, electricalPlanSVG, svgToPng, reportHTML, download, safeName } from '@hp/src/exports.js';
import { buildStandaloneHTML } from '@hp/src/standalone.js';
import { resolveModel } from '@hp/src/model.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const CUR_KEY = 'hp.currentDesign';
const FILE_FORMAT = 'hillside-planner-design';
const when = (t) => { const d = new Date(t), now = new Date(); return d.toDateString() === now.toDateString() ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' }); };
const stamp = () => new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '');

export function installDesignsUI(UI) {
  // ---------------------------------------------------------------- current design state
  UI.prototype._initDesigns = async function () {
    let cur = null; try { cur = JSON.parse(localStorage.getItem(CUR_KEY) || 'null'); } catch { /* ignore */ }
    this.design = { id: null, name: 'Untitled design', dirty: false };
    this._suppressDirty = 0;
    this.store.subscribe(() => { if (this._suppressDirty) return; if (!this.design.dirty) { this.design.dirty = true; this._renderDesignBadge(); } });
    // seed designs bundled into a shared app file (once per file build)
    const emb = window.__HP_EMBED;
    if (emb?.designs?.length) {
      const seedKey = 'hp.seeded.' + emb.builtAt;
      if (!localStorage.getItem(seedKey)) {
        for (const d of emb.designs) await putDesign({ ...d, id: uid('d'), updated: Date.now(), created: Date.now() }).catch(() => {});
        localStorage.setItem(seedKey, '1');
      }
    }
    if (cur?.id) {
      const d = await getDesign(cur.id).catch(() => null);
      if (d) { this.design = { id: d.id, name: d.name, dirty: JSON.stringify(d.doc) !== JSON.stringify(this.store.doc) }; }
    }
    this._renderDesignBadge();
    this._designsReady = true;
    if (this.tab === 'designs') this.renderPanel();
  };

  UI.prototype._setCurrent = function (d, dirty = false) {
    this.design = { id: d?.id || null, name: d?.name || 'Untitled design', dirty };
    try { localStorage.setItem(CUR_KEY, JSON.stringify({ id: this.design.id })); } catch { /* ignore */ }
    this._renderDesignBadge();
  };

  /** small "design name · saved/unsaved" badge in the top bar brand area */
  UI.prototype._renderDesignBadge = function () {
    const el = this.el.top.querySelector('[data-design]'); if (!el) return;
    const d = this.design || {};
    el.innerHTML = `<span class="dn">${esc(d.name || 'Untitled design')}</span><span class="${d.dirty ? 'unsaved' : 'saved'}">${d.dirty ? '● unsaved' : d.id ? '✓ saved' : ''}</span>`;
    el.title = 'Designs: save, open, export and share (Ctrl+S saves)';
    el.onclick = () => { this.tab = 'designs'; this.renderPanel(); };
  };

  UI.prototype._thumbNow = async function () {
    try { const { url } = await this.viewer.capture(); return await thumbnail(url, 320); } catch { return null; }
  };

  UI.prototype.quickSave = async function () {
    try { return await this._quickSave(); } catch (e) { console.error(e); this.toast('This browser would not let the planner save here — use “Export design (.json)” to keep a copy.', { err: true, timeout: 6000 }); }
  };
  UI.prototype._quickSave = async function () {
    if (!this.design?.id) return this.saveAsNew(this.design?.name && this.design.name !== 'Untitled design' ? this.design.name : `Design ${new Date().toLocaleDateString()}`);
    const prev = await getDesign(this.design.id);
    const rec = { ...(prev || {}), id: this.design.id, name: this.design.name, created: prev?.created || Date.now(), updated: Date.now(), doc: structuredClone(this.store.doc), thumb: (await this._thumbNow()) || prev?.thumb };
    await putDesign(rec);
    this._setCurrent(rec, false);
    this.toast(`Saved “${rec.name}”`);
    if (this.tab === 'designs') this.renderPanel();
  };

  UI.prototype.saveAsNew = async function (name) {
    try { return await this._saveAsNew(name); } catch (e) { console.error(e); this.toast('This browser would not let the planner save here — use “Export design (.json)” to keep a copy.', { err: true, timeout: 6000 }); return null; }
  };
  UI.prototype._saveAsNew = async function (name) {
    const rec = { id: uid('d'), name: name || 'New design', created: Date.now(), updated: Date.now(), doc: structuredClone(this.store.doc), thumb: await this._thumbNow() };
    await putDesign(rec);
    this._setCurrent(rec, false);
    this.toast(`Saved as “${rec.name}”`);
    if (this.tab === 'designs') this.renderPanel();
    return rec;
  };

  UI.prototype.openDesign = async function (id) {
    if (this.design?.dirty && !(await this.confirmDialog(`“${this.design.name}” has unsaved changes. Open another design anyway?`, 'Discard changes & open', { extra: { label: 'Save first', fn: () => this.quickSave() } }))) return;
    const d = await getDesign(id); if (!d) return;
    this._suppressDirty++;
    try { this.store.replace(structuredClone(d.doc), `Open design “${d.name}”`); } finally { this._suppressDirty--; }
    this.viewer.select(null);
    this._setCurrent(d, false);
    this.toast(`Opened “${d.name}”`);
  };

  // ---------------------------------------------------------------- files
  UI.prototype.exportDesignFile = function () {
    const name = this.design?.name || 'design';
    const file = { format: FILE_FORMAT, version: 1, name, exported: new Date().toISOString(), doc: this.store.doc };
    download(`${safeName(name)}.homeplan.json`, JSON.stringify(file, null, 1), 'application/json');
    this.toast('Design file downloaded — send it to anyone with the planner, or keep it as a backup.');
  };

  UI.prototype.importDesignFile = async function (file) {
    let f;
    try { f = JSON.parse(await file.text()); } catch { this.toast('That file is not a valid design file (JSON could not be read).', { err: true }); return; }
    const doc = f?.doc || f;
    if (!doc?.params || !doc?.walls) { this.toast('That JSON file is not a house design.', { err: true }); return; }
    try { resolveModel(doc); } catch (e) { this.toast('The design file has an error: ' + e.message, { err: true }); return; }
    doc.objects ||= [];
    if (this.design?.dirty && !(await this.confirmDialog(`Import “${f.name || file.name}”? Your current design has unsaved changes.`, 'Import anyway', { extra: { label: 'Save current first', fn: () => this.quickSave() } }))) return;
    this._suppressDirty++;
    try { this.store.replace(doc, `Import ${f.name || file.name}`); } finally { this._suppressDirty--; }
    this.viewer.select(null);
    const rec = await this.saveAsNew((f.name || file.name.replace(/\.(homeplan\.)?json$/i, '')) + ' (imported)');
    this.tab = 'designs'; this.renderPanel();
    return rec;
  };

  UI.prototype._pickFile = function (accept, fn) {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = accept;
    inp.onchange = () => { if (inp.files[0]) fn(inp.files[0]); };
    inp.click();
  };

  // ---------------------------------------------------------------- images
  /** capture the current view (or finished render) into the Images gallery; optionally download it */
  UI.prototype.saveImage = async function ({ download: dl = true, kind = 'screenshot', quiet = false } = {}) {
    const { url, w, h } = await this.viewer.capture();
    const blob = await dataURLtoBlob(url);
    const name = `${safeName(this.design?.name)}-${kind}-${stamp()}.png`;
    const rec = { id: uid('img'), name, kind, created: Date.now(), design: this.design?.name || '', blob, w, h, thumb: await thumbnail(url, 360) };
    await putImage(rec).catch(() => {});
    if (dl) download(name, blob);
    if (!quiet || dl) this.toast(dl ? `Image downloaded (${w}×${h}) and kept in Designs → Images` : 'Saved to Designs → Images');
    else this.toast('Render finished — saved to Designs → Images', { action: { label: 'Download', fn: () => download(name, blob) } });
    if (this.tab === 'designs') this.renderPanel();
    return rec;
  };

  // ---------------------------------------------------------------- documents
  UI.prototype._schedule = function () { return buildSchedule(this.store.doc, this.store.resolved, this.viewer.fctx); };
  UI.prototype._planSVG = function (S = this._schedule()) {
    return electricalPlanSVG(this.store.resolved, this.store.doc, S, this.viewer.fctx, { subtitle: `Design: ${this.design?.name || ''} · ${new Date().toLocaleDateString()} · main floor (lower-level items marked LL)`, ...(this._planOpts || {}) });
  };
  UI.prototype.exportPlan = async function (fmt) {
    const svg = this._planSVG(), base = `${safeName(this.design?.name)}-plan`;
    if (fmt === 'svg') download(base + '.svg', svg, 'image/svg+xml');
    else download(base + '.png', await svgToPng(svg, 2));
    this.toast(`Floor plan downloaded (${fmt.toUpperCase()})`);
  };
  UI.prototype.exportScheduleCSV = function () {
    download(`${safeName(this.design?.name)}-fixture-schedule.csv`, scheduleCSV(this._schedule()), 'text/csv');
    this.toast('Fixture schedule downloaded (opens in Excel, Numbers or Google Sheets)');
  };
  UI.prototype.openReport = async function ({ withImages = true } = {}) {
    const S = this._schedule();
    const imgs = withImages ? (await listImages().catch(() => [])).filter((i) => i.design === (this.design?.name || '')).slice(0, 4) : [];
    const urls = await Promise.all(imgs.map((i) => new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(i.blob); })));
    const html = reportHTML({ doc: this.store.doc, S, planSVG: this._planSVG(S), designName: this.design?.name || 'Untitled design', images: urls });
    const blob = new Blob([html], { type: 'text/html' });
    const win = window.open(URL.createObjectURL(blob), '_blank');
    if (!win) download(`${safeName(this.design?.name)}-lighting-report.html`, blob);
    this.toast(win ? 'Report opened in a new tab — use its Print button to save a PDF' : 'Report downloaded — open it and print to PDF');
  };

  // ---------------------------------------------------------------- share
  UI.prototype.buildShareFile = async function ({ includeDesigns = true } = {}) {
    this.toast('Building the shareable app file…', { timeout: 2000 });
    const emb = window.__HP_EMBED;
    const css = emb ? [...document.querySelectorAll('style')].map((s) => s.textContent).join('\n') : await (await fetch('./styles.css')).text();
    const designs = includeDesigns ? (await listDesigns()).map(({ name, doc, thumb, created }) => ({ name, doc, thumb, created })) : [];
    const html = await buildStandaloneHTML({
      readText: async (p) => { const r = await fetch('./' + p); if (!r.ok) throw new Error(`Missing ${p}`); return r.text(); },
      modules: emb?.data?.modules,
      css, reference: structuredClone(this.store.doc), designs,
      title: `${this.store.doc.meta?.name || 'House'} — Planner`,
    });
    const name = `${safeName(this.store.doc.meta?.name || 'House')}-Planner.html`;
    download(name, html, 'text/html');
    this.toast(`Downloaded ${name} (${(html.length / 1048576).toFixed(1)} MB) — send it to your friend; they just double-click it.`, { timeout: 7000 });
  };

  // ---------------------------------------------------------------- confirm dialog
  UI.prototype.confirmDialog = function (msg, okLabel = 'OK', { extra } = {}) {
    return new Promise((resolve) => {
      const wrap = document.createElement('div'); wrap.className = 'modal-wrap';
      wrap.innerHTML = `<div class="modal"><p>${esc(msg)}</p><div class="btnrow">${extra ? `<button class="btn" data-x>${esc(extra.label)}</button>` : ''}<button class="btn" data-c>Cancel</button><button class="btn danger" data-ok>${esc(okLabel)}</button></div></div>`;
      const done = (v) => { wrap.remove(); resolve(v); };
      wrap.querySelector('[data-ok]').onclick = () => done(true);
      wrap.querySelector('[data-c]').onclick = () => done(false);
      const x = wrap.querySelector('[data-x]'); if (x) x.onclick = async () => { wrap.remove(); await extra.fn(); resolve(true); };
      wrap.onclick = (e) => { if (e.target === wrap) done(false); };
      document.body.appendChild(wrap);
    });
  };

  // ---------------------------------------------------------------- the Designs tab
  UI.prototype._designs = async function (pane) {
    const d = this.design || {};
    const standalone = !!window.__HP_EMBED;
    pane.innerHTML = `<h3>Designs &amp; sharing</h3><div class="sub">Save versions of the house, export documents, and share the planner. Everything is stored in this browser on this computer.</div>
      <h4>Current design</h4>
      <div class="cur-design">
        <input type="text" value="${esc(d.name)}" data-name title="Rename the current design">
        <span class="${d.dirty ? 'unsaved' : 'saved'}">${d.dirty ? '● unsaved changes' : d.id ? '✓ saved' : 'not saved yet'}</span>
      </div>
      <div class="btnrow" style="margin-top:6px"><button class="btn primary" data-save title="Ctrl+S">Save</button><button class="btn" data-saveas>Save as new copy</button></div>

      <h4>Saved designs</h4>
      <div class="design-list" data-list><p class="hint">Loading…</p></div>

      <h4>Design files</h4>
      <div class="btnrow" style="margin-top:0"><button class="btn" data-export>⤓ Export design (.json)</button><button class="btn" data-import>⤒ Import design…</button></div>
      <p class="hint">A design file holds the whole house: dimensions, furniture, lights and finishes. You can also drag a <b>.json</b> design file onto the window.</p>

      <h4>Images</h4>
      <div class="btnrow" style="margin-top:0"><button class="btn" data-shot>📷 Screenshot this view</button><button class="btn" data-render>◉ Photoreal render…</button></div>
      <div class="img-grid" data-imgs></div>

      <h4>Plans &amp; schedules</h4>
      <div class="btnrow" style="margin-top:0"><button class="btn" data-report>📄 Lighting &amp; electrical report (print / PDF)</button></div>
      <div class="btnrow"><button class="btn small" data-plan="png">Floor plan · PNG</button><button class="btn small" data-plan="svg">Floor plan · SVG</button><button class="btn small" data-csv>Fixture schedule · CSV</button></div>
      <label class="menu-check" style="padding-left:0"><input type="checkbox" data-pf ${this._planOpts?.showFurniture === false ? '' : 'checked'}> Show furniture on the plan</label>
      <label class="menu-check" style="padding-left:0"><input type="checkbox" data-pw ${this._planOpts?.showWiring === false ? '' : 'checked'}> Show switch legs on the plan</label>
      <div class="plan-preview" data-preview title="Click to open the full report"></div>
      <div data-schedsum></div>

      <h4>Share with a friend</h4>
      <p class="hint" style="margin-top:0">Downloads the <b>whole planner as one file</b> (about 2.5 MB) with this design inside. Your friend double-clicks it — it opens in their web browser, no install, no internet, nothing technical. Send it by email, a shared drive, or a USB stick. Their changes stay on their computer; they can export a design file and send it back for you to import.</p>
      <label class="menu-check" style="padding-left:0"><input type="checkbox" data-incl checked> Include all my saved designs</label>
      <div class="btnrow"><button class="btn primary" data-share>⤓ Download shareable app file</button></div>
      ${standalone ? '<p class="hint">You are using a shared copy of the planner. Saved designs live in this browser.</p>' : ''}`;
    const q = (s) => pane.querySelector(s);
    const nm = q('[data-name]');
    nm.onchange = async () => {
      const name = nm.value.trim() || 'Untitled design';
      this.design.name = name;
      if (this.design.id) { const rec = await getDesign(this.design.id); if (rec) { rec.name = name; await putDesign(rec); } }
      this._renderDesignBadge(); this.renderPanel();
    };
    q('[data-save]').onclick = () => { this.design.name = nm.value.trim() || this.design.name; this.quickSave(); };
    q('[data-saveas]').onclick = () => this.saveAsNew(`${nm.value.trim() || 'Design'} (copy)`);
    q('[data-export]').onclick = () => this.exportDesignFile();
    q('[data-import]').onclick = () => this._pickFile('.json,application/json', (f) => this.importDesignFile(f));
    q('[data-shot]').onclick = () => this.saveImage({ download: true, kind: 'screenshot' });
    q('[data-render]').onclick = () => { if (!this.viewer.photo.active) this.viewer.startPhoto(); };
    q('[data-report]').onclick = () => this.openReport();
    pane.querySelectorAll('[data-plan]').forEach((b) => b.onclick = () => this.exportPlan(b.dataset.plan));
    q('[data-csv]').onclick = () => this.exportScheduleCSV();
    q('[data-pf]').onchange = (e) => { (this._planOpts ||= {}).showFurniture = e.target.checked; this.renderPanel(); };
    q('[data-pw]').onchange = (e) => { (this._planOpts ||= {}).showWiring = e.target.checked; this.renderPanel(); };
    q('[data-share]').onclick = () => this.buildShareFile({ includeDesigns: q('[data-incl]').checked }).catch((e) => this.toast('Could not build the file: ' + e.message, { err: true }));

    // plan preview + schedule summary
    const S = this._schedule();
    const prev = q('[data-preview]');
    prev.innerHTML = this._planSVG(S);
    prev.onclick = () => this.openReport();
    q('[data-schedsum]').innerHTML = `<div class="stat-grid" style="margin-top:8px">
      <div class="stat"><b>${S.totals.fixtures}</b><span>Light fixtures · ${S.types.length} types</span></div>
      <div class="stat"><b>${S.totals.lamps}</b><span>Bulbs / lamps</span></div>
      <div class="stat"><b>${S.totals.lumens.toLocaleString()} lm</b><span>≈ ${S.totals.watts} W of LED</span></div>
      <div class="stat"><b>${S.totals.devices}</b><span>Outlets &amp; switches</span></div></div>
      <div class="list sched-types">${S.types.map((t) => `<div class="row" style="cursor:default"><span class="tagc">${t.tag}</span><span class="grow">${esc(t.description)}<br><span class="meta">${esc(t.lamp)} · ${t.lumens} lm · ${t.cct} K</span></span><span class="meta">× ${t.qty}</span></div>`).join('')}</div>`;

    // async lists
    const [designs, images] = await Promise.all([listDesigns().catch(() => []), listImages().catch(() => [])]);
    if (!pane.isConnected) return;
    const list = q('[data-list]');
    list.innerHTML = designs.length ? designs.map((x) => `<div class="design-card ${x.id === d.id ? 'current' : ''}" data-id="${x.id}">
        ${x.thumb ? `<img src="${x.thumb}" alt="">` : '<div class="noimg"></div>'}
        <div class="dc-txt"><b>${esc(x.name)}</b><span>${x.id === d.id ? 'open now · ' : ''}saved ${when(x.updated)} · ${(x.doc.objects || []).filter((o) => o.category === 'light').length} lights</span>
          <div class="dc-acts">${x.id === d.id ? '' : '<button class="btn small primary" data-open>Open</button>'}<button class="btn small" data-dup>Duplicate</button><button class="btn small" data-exp>Export</button><button class="btn small danger" data-del>Delete</button></div></div>
      </div>`).join('') : '<p class="hint">No saved designs yet. Press <b>Save</b> to keep this version; change things and use <b>Save as new copy</b> to compare options side by side.</p>';
    list.querySelectorAll('[data-id]').forEach((card) => {
      const id = card.dataset.id, rec = designs.find((x) => x.id === id);
      card.querySelector('[data-open]')?.addEventListener('click', () => this.openDesign(id));
      card.querySelector('[data-dup]').onclick = async () => { await putDesign({ ...rec, id: uid('d'), name: rec.name + ' (copy)', created: Date.now(), updated: Date.now() }); this.renderPanel(); };
      card.querySelector('[data-exp]').onclick = () => download(`${safeName(rec.name)}.homeplan.json`, JSON.stringify({ format: FILE_FORMAT, version: 1, name: rec.name, exported: new Date().toISOString(), doc: rec.doc }, null, 1), 'application/json');
      card.querySelector('[data-del]').onclick = async () => {
        if (!(await this.confirmDialog(`Delete the saved design “${rec.name}”? This cannot be undone (export it first if you might want it later).`, 'Delete'))) return;
        await deleteDesign(id); if (id === this.design.id) this._setCurrent({ name: this.design.name }, true); this.renderPanel();
      };
    });
    const ig = q('[data-imgs]');
    ig.innerHTML = images.length ? images.map((im) => `<figure data-img="${im.id}"><img src="${im.thumb}" alt="" title="Open full size"><figcaption><span>${im.kind === 'render' ? '◉ Render' : '📷 Screenshot'} · ${when(im.created)}</span><span class="ia"><button class="x" data-dl title="Download">⤓</button><button class="x" data-rm title="Delete">×</button></span></figcaption></figure>`).join('')
      : '<p class="hint">Screenshots and finished photoreal renders are kept here automatically.</p>';
    ig.querySelectorAll('[data-img]').forEach((f) => {
      const id = f.dataset.img;
      f.querySelector('img').onclick = async () => { const im = await getImage(id); if (im) window.open(URL.createObjectURL(im.blob), '_blank'); };
      f.querySelector('[data-dl]').onclick = async () => { const im = await getImage(id); if (im) download(im.name, im.blob); };
      f.querySelector('[data-rm]').onclick = async () => { await deleteImage(id); this.renderPanel(); };
    });
  };

  // drag & drop a design file anywhere on the window
  UI.prototype._installDrop = function () {
    addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.items || [])].some((i) => i.kind === 'file')) e.preventDefault(); });
    addEventListener('drop', (e) => {
      const f = [...(e.dataTransfer?.files || [])].find((x) => /\.json$/i.test(x.name));
      if (!f) return; e.preventDefault(); this.importDesignFile(f);
    });
  };
}
