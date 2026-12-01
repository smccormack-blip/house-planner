// Annotated overhead floor plan (SVG string) generated from a resolved model.
import { ftIn } from '@hp/src/model.js';

export const CONF_STYLE = {
  confirmed:   { stroke: '#1d2530', fill: '#2b3440', dash: '',      label: 'Confirmed (calibrated measurement / user-supplied)' },
  inferred:    { stroke: '#2f5d8a', fill: '#5d7fa3', dash: '',      label: 'Inferred (observed; sized from perspective / standard sizes)' },
  speculative: { stroke: '#b5651d', fill: 'none',    dash: '5 4',   label: 'Speculative (not observed / placeholder)' },
  conflict:    { stroke: '#b42318', fill: 'none',    dash: '2 3',   label: 'Conflict – needs tape measurement' },
};
const cs = (c) => CONF_STYLE[c] || CONF_STYLE.inferred;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const DESIGN_STYLE = { stroke: '#1d2530', fill: '#38414c', dash: '' };

/**
 * opts.design = true → clean "design sheet" (no reconstruction-confidence styling / Phase 1 notes);
 * opts.overlay(api) draws extra layers (fixtures, furniture) after room labels; opts.side(api, px, py) fills the side panel.
 */
export function generatePlanSVG(R, opts = {}) {
  const S = opts.scale || 22;               // px per ft
  const env = R.env;
  const W = env.W, L = env.L;
  const cs = (c) => (opts.design ? DESIGN_STYLE : CONF_STYLE[c] || CONF_STYLE.inferred);
  const padL = 175, padR = opts.padR || 470, padT = 140, padB = 160;
  const deckMaxX = Math.max(W, ...R.site.flatMap((s) => s.polygon.map((p) => p[0])));
  const width = padL + deckMaxX * S + padR;
  const height = padT + L * S + padB;
  const X = (x) => padL + x * S;
  const Y = (y) => padT + (L - y) * S;
  const P = (p) => `${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`;
  const out = [];
  const push = (s) => out.push(s);

  push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width.toFixed(0)} ${height.toFixed(0)}" width="${width.toFixed(0)}" height="${height.toFixed(0)}" font-family="Inter, Segoe UI, Helvetica, Arial, sans-serif">`);
  push(`<defs>
    <pattern id="hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="8" stroke="#9aa5b1" stroke-width="1"/></pattern>
    <pattern id="hatchSpec" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><line x1="0" y1="0" x2="0" y2="7" stroke="#d9a066" stroke-width="1"/></pattern>
    <marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#1d2530"/></marker>
    <marker id="tick" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="9" markerHeight="9" orient="auto"><path d="M2,8 L8,2" stroke="#1d2530" stroke-width="1.4"/></marker>
  </defs>`);
  push(`<rect width="100%" height="100%" fill="#fbfaf7"/>`);

  // ---- Site (deck) ----
  for (const s of R.site) {
    push(`<polygon points="${s.polygon.map(P).join(' ')}" fill="url(#hatchSpec)" fill-opacity="0.35" stroke="${cs(s.confidence).stroke}" stroke-dasharray="${cs(s.confidence).dash}" stroke-width="1.2"/>`);
    const c = centroid(s.polygon);
    push(text(X(c[0]) + 30, Y(c[1]) + 70, s.name, 12, '#7a4a16', 'middle', 600));
    if (!opts.design) push(text(X(c[0]) + 30, Y(c[1]) + 86, 'extent unknown', 11, '#7a4a16', 'middle'));
  }

  // ---- Rooms ----
  for (const r of R.rooms.filter((r) => r.level === 'main')) {
    const st = cs(r.confidence);
    push(`<polygon points="${r.polygon.map(P).join(' ')}" fill="${opts.design ? '#f3f4f2' : r.confidence === 'speculative' ? '#fdf3e7' : '#eef1f4'}" stroke="none"/>`);
  }
  // Floor openings (open to below)
  for (const f of R.floors.filter((f) => f.level === 'main')) {
    for (const h of f.holes) {
      push(`<polygon points="${h.map(P).join(' ')}" fill="url(#hatch)" stroke="#6b7785" stroke-width="1" stroke-dasharray="6 3"/>`);
    }
  }

  // ---- Stairs ----
  for (const st of R.stairs) {
    if (st.type === 'spiral') {
      // only the part of the spiral below the cut line, plus its outline and the pole
      for (const t of st.treads) {
        if (t.z > CUT + 0.6) continue;
        push(`<polygon points="${t.poly.map(P).join(' ')}" fill="#f7f4ee" stroke="#5b6672" stroke-width="0.9"/>`);
      }
      push(`<circle cx="${X(st.center[0]).toFixed(1)}" cy="${Y(st.center[1]).toFixed(1)}" r="${(st.radius * S).toFixed(1)}" fill="none" stroke="#5b6672" stroke-width="0.9" stroke-dasharray="5 3"/>`);
      push(`<circle cx="${X(st.center[0]).toFixed(1)}" cy="${Y(st.center[1]).toFixed(1)}" r="${Math.max(2, st.pole * S).toFixed(1)}" fill="#5b6672"/>`);
      push(text(X(st.center[0]), Y(st.center[1] - st.radius) + 13, `UP TO LOFT · ${st.risers} R`, 10, '#1d2530', 'middle', 600));
      continue;
    }
    for (const t of st.treads) {
      push(`<rect x="${X(t.min[0]).toFixed(1)}" y="${Y(t.max[1]).toFixed(1)}" width="${((t.max[0] - t.min[0]) * S).toFixed(1)}" height="${((t.max[1] - t.min[1]) * S).toFixed(1)}" fill="#f7f4ee" stroke="#5b6672" stroke-width="0.9"/>`);
    }
    for (const l of st.landings) {
      push(`<rect x="${X(l.min[0]).toFixed(1)}" y="${Y(l.max[1]).toFixed(1)}" width="${((l.max[0] - l.min[0]) * S).toFixed(1)}" height="${((l.max[1] - l.min[1]) * S).toFixed(1)}" fill="#f7f4ee" stroke="#5b6672" stroke-width="0.9"/>`);
    }
    // Walk line with arrow pointing UP the stair (bottom flight → landing → top flight)
    const pts = [];
    for (const fl of st.flights) {
      const mid = [fl.start[0] + fl.widthDir[0] * fl.width / 2, fl.start[1] + fl.widthDir[1] * fl.width / 2];
      pts.push(mid, [mid[0] + fl.dir[0] * fl.run, mid[1] + fl.dir[1] * fl.run]);
    }
    push(`<polyline points="${pts.map(P).join(' ')}" fill="none" stroke="#1d2530" stroke-width="1.2" marker-end="url(#arr)"/>`);
    const top = st.flights[st.flights.length - 1];
    push(text(X(top.start[0] + top.run * 0.5), Y(top.start[1] + top.width / 2) - 6, `UP ${st.treads.length + st.flights.length} R`, 10.5, '#1d2530', 'middle', 600));
  }

  // ---- Walls with openings ----
  const CUT = 4.5; // plan cut height above main floor
  for (const w of R.walls) {
    if (w.base > CUT) continue; // e.g. the loft guard, entirely above this plan's cut line
    const st = cs(w.confidence);
    const relevant = w.openings.filter((o) => o.level === 'main' && o.z0 < CUT && o.z1 > 0.01 && !(w.kind === 'guard'));
    const gaps = relevant.map((o) => [Math.max(0, o.s0), Math.min(w.len, o.s1)]).sort((a, b) => a[0] - b[0]);
    // solid segments
    let s = 0;
    const segs = [];
    for (const g of gaps) { if (g[0] > s) segs.push([s, g[0]]); s = Math.max(s, g[1]); }
    if (s < w.len) segs.push([s, w.len]);
    const isGuard = w.kind === 'guard';
    for (const [s0, s1] of segs) {
      const h = w.thickness / 2;
      const poly = [R.wallPoint(w, s0, -h), R.wallPoint(w, s1, -h), R.wallPoint(w, s1, h), R.wallPoint(w, s0, h)];
      const fill = isGuard ? '#ffffff' : (st.fill === 'none' ? 'url(#hatchSpec)' : st.fill);
      push(`<polygon points="${poly.map(P).join(' ')}" fill="${fill}" stroke="${st.stroke}" stroke-width="${isGuard ? 0.9 : 1.1}" stroke-dasharray="${st.dash}"/>`);
    }
    // opening symbols
    for (const o of relevant) {
      const os = cs(o.confidence);
      const h = w.thickness / 2;
      const a0 = R.wallPoint(w, o.s0, -h), a1 = R.wallPoint(w, o.s1, -h), b0 = R.wallPoint(w, o.s0, h), b1 = R.wallPoint(w, o.s1, h);
      const dash = os.dash ? ` stroke-dasharray="${os.dash}"` : '';
      if (o.type === 'window') {
        push(`<polygon points="${[a0, a1, b1, b0].map(P).join(' ')}" fill="#ffffff" stroke="${os.stroke}" stroke-width="1"${dash}/>`);
        const m0 = R.wallPoint(w, o.s0, 0), m1 = R.wallPoint(w, o.s1, 0);
        push(`<line x1="${X(m0[0])}" y1="${Y(m0[1])}" x2="${X(m1[0])}" y2="${Y(m1[1])}" stroke="${os.stroke}" stroke-width="1.6"${dash}/>`);
        if (o.style === 'casement-pair') {
          const c0 = R.wallPoint(w, o.at, -h), c1 = R.wallPoint(w, o.at, h);
          push(`<line x1="${X(c0[0])}" y1="${Y(c0[1])}" x2="${X(c1[0])}" y2="${Y(c1[1])}" stroke="${os.stroke}" stroke-width="1"/>`);
        }
      } else if (o.type === 'door' && o.style && o.style.startsWith('slider')) {
        const p1 = R.wallPoint(w, o.s0, -h * 0.35), p2 = R.wallPoint(w, o.at + 0.2, -h * 0.35);
        const q1 = R.wallPoint(w, o.at - 0.2, h * 0.35), q2 = R.wallPoint(w, o.s1, h * 0.35);
        push(`<polygon points="${[a0, a1, b1, b0].map(P).join(' ')}" fill="#ffffff" stroke="${os.stroke}" stroke-width="0.8"${dash}/>`);
        push(`<line x1="${X(p1[0])}" y1="${Y(p1[1])}" x2="${X(p2[0])}" y2="${Y(p2[1])}" stroke="${os.stroke}" stroke-width="2.2"/>`);
        push(`<line x1="${X(q1[0])}" y1="${Y(q1[1])}" x2="${X(q2[0])}" y2="${Y(q2[1])}" stroke="${os.stroke}" stroke-width="2.2"/>`);
      } else if (o.type === 'door' && o.style === 'barn') {
        // barn door: open gap, slab drawn parked on the wall face beside the opening
        push(`<polygon points="${[a0, a1, b1, b0].map(P).join(' ')}" fill="#ffffff" stroke="${os.stroke}" stroke-width="0.8"${dash}/>`);
        const off = (o.face === 'A' ? 1 : -1) * (h + 0.12), sg = (o.slide ?? -1) < 0 ? -1 : 1;
        const e0 = sg < 0 ? o.s0 + 0.1 : o.s1 - 0.1, e1 = e0 + sg * (o.width + 0.25);
        const p1 = R.wallPoint(w, e0, off), p2 = R.wallPoint(w, e1, off);
        push(`<line x1="${X(p1[0])}" y1="${Y(p1[1])}" x2="${X(p2[0])}" y2="${Y(p2[1])}" stroke="${os.stroke}" stroke-width="2.6"/>`);
      } else if (o.type === 'door') {
        // swing door: hinge at s0 on the interior side, leaf drawn perpendicular, arc to s1
        const side = w.kind === 'exterior' ? 1 : 1;
        const hinge = R.wallPoint(w, o.s0, side * h);
        const leafEnd = R.wallPoint(w, o.s0, side * (h + o.width));
        const close = R.wallPoint(w, o.s1, side * h);
        push(`<line x1="${X(hinge[0])}" y1="${Y(hinge[1])}" x2="${X(leafEnd[0])}" y2="${Y(leafEnd[1])}" stroke="${os.stroke}" stroke-width="1.4"${dash}/>`);
        push(`<path d="M${P(leafEnd)} A${o.width * S},${o.width * S} 0 0 ${arcSweep(w, side)} ${P(close)}" fill="none" stroke="${os.stroke}" stroke-width="0.8" stroke-dasharray="3 2"/>`);
      }
    }
    // overhead / below openings shown dashed (transoms, gable glass, lower-level openings)
    for (const o of w.openings.filter((o) => !relevant.includes(o) && w.kind === 'exterior')) {
      const off = (w.thickness / 2) + 0.35;
      const p0 = R.wallPoint(w, o.s0, off), p1 = R.wallPoint(w, o.s1, off);
      const below = o.level === 'lower';
      push(`<line x1="${X(p0[0])}" y1="${Y(p0[1])}" x2="${X(p1[0])}" y2="${Y(p1[1])}" stroke="${below ? '#7c8a99' : '#2f5d8a'}" stroke-width="1.1" stroke-dasharray="${below ? '2 3' : '8 3'}"/>`);
    }
  }

  // ---- Room labels ----
  for (const r of R.rooms) {
    const c = r.id === 'great' ? [env.W * 0.62, env.yPart * 0.55] : centroid(r.polygon);
    if (r.level === 'lower') {
      push(text(X(c[0]), Y(c[1]) - 4, 'OPEN TO BELOW', 11, '#4b5563', 'middle', 700));
      push(text(X(c[0]), Y(c[1]) + 10, 'entry / stair hall (lower lvl)', 10, '#4b5563', 'middle'));
      continue;
    }
    const color = r.confidence === 'speculative' && !opts.design ? '#8a4b10' : '#1d2530';
    const nm = r.name.split(' (')[0];
    push(text(X(c[0]), Y(c[1]) - 8, nm.toUpperCase(), r.id === 'great' ? 15 : 11, color, 'middle', 700));
    const ceil = r.ceiling?.type === 'vault' ? `vaulted ${ftIn(env.plateH)}–${ftIn(env.ridgeH)}` : r.ceiling?.h ? `clg ${ftIn(r.ceiling.h)}` : '';
    push(text(X(c[0]), Y(c[1]) + 7, `${Math.round(r.area)} sf · ${ceil}`, 10.5, color, 'middle'));
  }

  // ---- Design overlay (fixtures, furniture …) ----
  const api = { X, Y, S, P, push, text, esc, R, env };
  if (opts.overlay) opts.overlay(api);

  // ---- Window / opening tags ----
  // stack tags that share a position on the same wall: main-level first, then overhead, then lower level
  const rank = (o) => (o.level === 'lower' ? 2 : o.z0 >= CUT ? 1 : 0) * 100 + o.z0;
  const slot = new Map();
  const grouped = [...R.openings].filter((o) => R.wallById[o.wall].kind === 'exterior').sort((p, q) => rank(p) - rank(q));
  for (const o of grouped) {
    const key = o.wall + ':' + Math.round(o.at);
    const n = slot.get(key) || 0; slot.set(key, n + 1); o._tagSlot = n;
  }
  for (const o of grouped) {
    const w = R.wallById[o.wall];
    const vertical = Math.abs(w.dir[1]) > Math.abs(w.dir[0]);
    const off = (w.thickness / 2) + 0.85 + o._tagSlot * (vertical ? 2.0 : 1.0);
    // place tags on the outside of exterior walls
    const outward = outwardSign(w, env);
    const p = R.wallPoint(w, o.at, outward * off);
    const lbl = `${o.id}`;
    const col = cs(o.confidence).stroke;
    push(`<g><rect x="${X(p[0]) - 19}" y="${Y(p[1]) - 7.5}" width="38" height="15" rx="7.5" fill="#fff" stroke="${col}" stroke-width="0.9" ${o.confidence === 'speculative' ? 'stroke-dasharray="3 2"' : ''}/>${text(X(p[0]), Y(p[1]) + 3.6, lbl, 9.5, col, 'middle', 600)}</g>`);
  }

  // ---- Dimensions ----
  const dimH = (x0, x1, y, label, offPx, col = '#1d2530') => {
    const yy = Y(y) + offPx;
    push(`<line x1="${X(x0)}" y1="${yy}" x2="${X(x1)}" y2="${yy}" stroke="${col}" stroke-width="0.9" marker-start="url(#tick)" marker-end="url(#tick)"/>`);
    push(`<line x1="${X(x0)}" y1="${Y(y)}" x2="${X(x0)}" y2="${yy + Math.sign(offPx) * 4}" stroke="${col}" stroke-width="0.5"/>`);
    push(`<line x1="${X(x1)}" y1="${Y(y)}" x2="${X(x1)}" y2="${yy + Math.sign(offPx) * 4}" stroke="${col}" stroke-width="0.5"/>`);
    push(text((X(x0) + X(x1)) / 2, yy - 4, label, 10.5, col, 'middle', 600));
  };
  const dimV = (y0, y1, x, label, offPx, col = '#1d2530') => {
    const xx = X(x) + offPx;
    push(`<line x1="${xx}" y1="${Y(y0)}" x2="${xx}" y2="${Y(y1)}" stroke="${col}" stroke-width="0.9" marker-start="url(#tick)" marker-end="url(#tick)"/>`);
    push(`<line x1="${X(x)}" y1="${Y(y0)}" x2="${xx + Math.sign(offPx) * 4}" y2="${Y(y0)}" stroke="${col}" stroke-width="0.5"/>`);
    push(`<line x1="${X(x)}" y1="${Y(y1)}" x2="${xx + Math.sign(offPx) * 4}" y2="${Y(y1)}" stroke="${col}" stroke-width="0.5"/>`);
    const cx = xx - 5, cy = (Y(y0) + Y(y1)) / 2;
    push(`<text x="${cx}" y="${cy}" font-size="10.5" fill="${col}" font-weight="600" text-anchor="middle" transform="rotate(-90 ${cx} ${cy})">${esc(label)}</text>`);
  };
  // overall
  if (opts.design) { dimH(0, W, L, `${ftIn(W)} overall`, -95); dimV(0, L, 0, `${ftIn(L)} overall`, -135); }
  else {
    dimH(0, W, L, `${ftIn(W)} overall (user: 26'-0" · measured int. ≈ 25'-10")`, -95);
    dimV(0, L, 0, `${ftIn(L)} overall — CONFLICT: user 34'-0"; see note 1`, -135, '#b42318');
  }
  // great room depth + north block
  dimV(env.tExt, env.yPart - env.tInt / 2, 0, `great room ${ftIn(env.gD)}${opts.design ? '' : ' (inferred)'}`, -100);
  dimV(env.yPart + env.tInt / 2, L - env.tExt, 0, `${ftIn(L - env.tExt - env.yPart - env.tInt / 2)}${opts.design ? '' : ' (derived)'}`, -100, opts.design ? '#1d2530' : '#b5651d');
  // south wall window centres
  const sw = R.wallById['ext-S'];
  const sOpen = sw.openings.filter((o) => o.level === 'main' && o.z0 < CUT).sort((a, b) => a.at - b.at);
  let prev = 0;
  for (const o of sOpen) { dimH(prev, o.s0, 0, ftIn(o.s0 - prev), 100); dimH(o.s0, o.s1, 0, ftIn(o.width), 100, '#2f5d8a'); prev = o.s1; }
  dimH(prev, W, 0, ftIn(W - prev), 100);
  dimH(0, W, 0, `${ftIn(W)}`, 128);
  // east wall openings (along y)
  const ew = R.wallById['ext-E1'];
  const eOpen = ew.openings.filter((o) => o.z0 < CUT).sort((a, b) => a.at - b.at);
  prev = 0;
  for (const o of eOpen) { dimV(prev, o.s0, W, ftIn(o.s0 - prev), 152); dimV(o.s0, o.s1, W, ftIn(o.width), 152, '#2f5d8a'); prev = o.s1; }
  dimV(prev, env.yPart, W, ftIn(env.yPart - prev), 152);
  // stair well
  dimH(env.tExt, env.wellE, env.wellN, `well ${ftIn(env.wellE - env.tExt)}`, -14, '#4b5563');
  dimV(env.tExt, env.wellN, env.topFlightX1, `${ftIn(env.wellN - env.tExt)}`, 16, '#4b5563');

  // ---- Callouts ----
  const notes = opts.notes || [];
  notes.forEach((n, i) => {
    const cx = X(n.at[0]), cy = Y(n.at[1]);
    push(`<circle cx="${cx}" cy="${cy}" r="9" fill="${n.color || '#b42318'}"/>${text(cx, cy + 3.8, String(i + 1), 10.5, '#fff', 'middle', 700)}`);
  });

  // ---- Side panel: title, legend, notes ----
  const px = padL + deckMaxX * S + 50;
  let py = padT - 40;
  if (opts.side) { opts.side(api, px, py); return finish(); }
  push(text(px, py, opts.title || 'MAIN FLOOR — PRELIMINARY RECONSTRUCTION', 16, '#1d2530', 'start', 800)); py += 18;
  push(text(px, py, opts.subtitle || 'Phase 1 · for review · not for construction', 11, '#5b6672', 'start')); py += 26;
  push(text(px, py, 'LEGEND', 11, '#1d2530', 'start', 800)); py += 14;
  for (const k of ['confirmed', 'inferred', 'speculative', 'conflict']) {
    const st = CONF_STYLE[k];
    push(`<rect x="${px}" y="${py - 9}" width="26" height="11" fill="${st.fill === 'none' ? 'url(#hatchSpec)' : st.fill}" stroke="${st.stroke}" stroke-dasharray="${st.dash}"/>`);
    push(text(px + 34, py, st.label, 10.5, '#1d2530')); py += 17;
  }
  push(`<rect x="${px}" y="${py - 9}" width="26" height="11" fill="url(#hatch)" stroke="#6b7785" stroke-dasharray="6 3"/>`); push(text(px + 34, py, 'Floor opening (stair well, open to lower level)', 10.5, '#1d2530')); py += 17;
  push(`<line x1="${px}" y1="${py - 4}" x2="${px + 26}" y2="${py - 4}" stroke="#2f5d8a" stroke-dasharray="8 3" stroke-width="1.2"/>`); push(text(px + 34, py, 'Glazing above cut line (transoms / gable windows)', 10.5, '#1d2530')); py += 17;
  push(`<line x1="${px}" y1="${py - 4}" x2="${px + 26}" y2="${py - 4}" stroke="#7c8a99" stroke-dasharray="2 3" stroke-width="1.2"/>`); push(text(px + 34, py, 'Lower-level opening (below this floor)', 10.5, '#1d2530')); py += 26;

  push(text(px, py, 'NOTES', 11, '#1d2530', 'start', 800)); py += 16;
  notes.forEach((n, i) => {
    push(`<circle cx="${px + 8}" cy="${py - 4}" r="8" fill="${n.color || '#b42318'}"/>${text(px + 8, py - 0.5, String(i + 1), 9.5, '#fff', 'middle', 700)}`);
    const lines = wrap(n.text, 62);
    lines.forEach((ln, j) => push(text(px + 22, py + j * 13.5, ln, 10.5, '#1d2530')));
    py += lines.length * 13.5 + 7;
  });
  py += 8;
  push(text(px, py, 'OPENING SCHEDULE (W × sill–head)', 11, '#1d2530', 'start', 800)); py += 15;
  for (const o of R.openings) {
    const head = o.shape === 'rake' ? 'rake' : ftIn(o.z1);
    push(text(px, py, `${o.id.padEnd(6)} ${o.style || o.type}`, 10, cs(o.confidence).stroke, 'start', 600));
    push(text(px + 150, py, `${ftIn(o.width)} × ${ftIn(o.z0)}–${head}`, 10, '#1d2530'));
    push(text(px + 300, py, o.confidence, 10, cs(o.confidence).stroke));
    py += 13;
  }

  return finish();
  function finish() {
  // North arrow + scale bar
  const nx = padL - 150, ny = padT - 100;
  push(`<g><circle cx="${nx}" cy="${ny + 18}" r="20" fill="none" stroke="#1d2530"/><path d="M${nx},${ny - 6} L${nx + 8},${ny + 26} L${nx},${ny + 20} L${nx - 8},${ny + 26} z" fill="#1d2530"/>${text(nx, ny - 10, 'N', 12, '#1d2530', 'middle', 800)}</g>`);
  const sbx = padL, sby = height - 30;
  for (let i = 0; i < 4; i++) push(`<rect x="${sbx + i * 5 * S / 2}" y="${sby}" width="${5 * S / 2}" height="6" fill="${i % 2 ? '#fff' : '#1d2530'}" stroke="#1d2530" stroke-width="0.6"/>`);
  push(text(sbx, sby - 4, '0', 9.5, '#1d2530', 'middle')); push(text(sbx + 10 * S, sby - 4, "10'", 9.5, '#1d2530', 'middle'));
  push(text(sbx + 10 * S + 16, sby + 7, `Origin (0,0) = SW exterior corner · plan cut at ${CUT}' · units ft-in`, 10, '#5b6672'));

  push('</svg>');
  return out.join('\n');
  }
}

function arcSweep(w, side) { return side > 0 ? 1 : 0; }
function outwardSign(w, env) {
  // normal points to +left of travel; choose sign that points away from building centre
  const mid = [(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2];
  const c = [env.W / 2, env.L / 2];
  const d = (mid[0] - c[0]) * w.normal[0] + (mid[1] - c[1]) * w.normal[1];
  return d >= 0 ? 1 : -1;
}
function centroid(P) { const n = P.length; return [P.reduce((s, p) => s + p[0], 0) / n, P.reduce((s, p) => s + p[1], 0) / n]; }
function text(x, y, s, size, fill, anchor = 'start', weight = 400) {
  return `<text x="${(+x).toFixed(1)}" y="${(+y).toFixed(1)}" font-size="${size}" fill="${fill}" text-anchor="${anchor}" font-weight="${weight}">${esc(s)}</text>`;
}
function wrap(s, n) {
  const words = s.split(' '); const lines = []; let cur = '';
  for (const w of words) { if ((cur + ' ' + w).trim().length > n) { lines.push(cur.trim()); cur = w; } else cur += ' ' + w; }
  if (cur.trim()) lines.push(cur.trim());
  return lines;
}
