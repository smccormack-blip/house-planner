// Wiring planner: circuits + panel schedule, electrical boxes in the framing, auto-routed cable runs with
// bore holes, box fill (NEC 314.16) and code checks (NEC 2023 210.8 / 210.11 / 210.12 / 210.52, IRC R314).
// Pure data in, data out — the viewer draws the result and the Framing tab lists it.
import { FIXTURES, LM_PER_WATT } from '@hp/src/lighting.js';
import { T, OC, RAFTER_OC } from '@hp/src/framing.js';

const IN = 1 / 12;
export const CIRCUIT_COLORS = ['#e4572e', '#2e86de', '#20a35a', '#f0a202', '#8e44ad', '#16a2b8', '#d63384', '#6c8a00', '#b5651d', '#5c6bc0', '#00897b', '#c0392b', '#7f8c8d', '#ff7f50', '#3d9970', '#9b59b6'];
export const PROTECT = { none: 'Standard', AFCI: 'AFCI', GFCI: 'GFCI', DF: 'Dual-function (AFCI+GFCI)' };
const BOX = { w: 2.25 * IN, h: 3.75 * IN, d: 3 * IN }; // single-gang new-work box (outer)

export const isElectrical = (o) => !!FIXTURES[o?.type] && (FIXTURES[o.type].category === 'electrical' || FIXTURES[o.type].category === 'light') && !['floorLamp', 'tableLamp'].includes(o.type);
export const isReceptacle = (o) => ['outlet', 'outletGFCI', 'outletUSB', 'outlet240'].includes(o?.type);

export function cableFor(c) {
  if (c.amps >= 50) return { name: '6/3 NM-B', awg: 6 };
  if (c.amps >= 40) return { name: '8/3 NM-B', awg: 8 };
  if (c.amps >= 30) return { name: c.poles === 2 && c.neutral !== false ? '10/3 NM-B' : '10/2 NM-B', awg: 10 };
  if (c.amps >= 20) return { name: '12/2 NM-B', awg: 12 };
  return { name: '14/2 NM-B', awg: 14 };
}
const conductorVol = (awg) => ({ 14: 2.0, 12: 2.25, 10: 2.5, 8: 3.0, 6: 5.0 })[awg] ?? 2.25;

// ------------------------------------------------------------------ device positions
/** where each electrical device (and the panel) sits: wall boxes carry wall/s/z; ceiling boxes x/y/z */
export function locateDevices(doc, R, fctx) {
  const out = [];
  for (const o of doc.objects || []) {
    if (!isElectrical(o)) continue;
    const def = FIXTURES[o.type], level = o.level || 'main', lz = fctx.levelZ(level);
    if (def.mount === 'wall' && R.wallById[o.wall]) {
      const w = R.wallById[o.wall], side = o.side || 1, at = Math.max(0, Math.min(w.len, o.at));
      const z = lz + (o.height ?? def.defaults.height ?? 4);
      const [x, y] = R.wallPoint(w, at, side * (w.thickness / 2));
      out.push({ id: o.id, o, kind: 'wall', wall: w.id, s: at, z, side, level, x, y, box: o.type === 'outlet240' ? { w: 4 * IN, h: 4 * IN, d: 2.125 * IN, cap: 30.3 } : { ...BOX, cap: 18 } });
    } else if (def.mount === 'ceiling' || def.mount === 'pendant') {
      const z = fctx.ceilingAt(o.x, o.y, level);
      out.push({ id: o.id, o, kind: 'ceiling', x: o.x, y: o.y, z, level, box: { w: 4 * IN, h: 1.5 * IN, d: 4 * IN, cap: 15.5 } });
    } else if (o.type === 'strip') {
      out.push({ id: o.id, o, kind: 'ceiling', x: o.x, y: o.y, z: lz + 4.5, level, box: { w: 4 * IN, h: 2 * IN, d: 4 * IN } });
    }
  }
  return out;
}
export function locatePanel(doc, R) {
  const p = doc.electrical?.panel; if (!p) return null;
  const w = R.wallById[p.wall]; if (!w) return null;
  const lz = p.level === 'lower' ? R.env.lowerZ : 0, side = p.side || 1;
  const [x, y] = R.wallPoint(w, p.at, side * (w.thickness / 2));
  return { id: 'panel', kind: 'wall', panel: true, wall: w.id, s: p.at, z: lz + (p.height ?? 4.5), side, level: p.level || 'lower', x, y, box: { w: 14.25 * IN, h: 30 * IN, d: 3.75 * IN } };
}

// ------------------------------------------------------------------ default circuits
const roomOf = (R, x, y, level) => R.rooms.find((r) => (r.level || 'main') === level && pip([x, y], r.polygon)) || null;
function pip(p, poly) { let inside = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > p[1]) !== (yj > p[1]) && p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi) inside = !inside; } return inside; }
function deviceRoom(R, d) {
  if (d.kind === 'wall') { const w = R.wallById[d.wall]; const [x, y] = R.wallPoint(w, d.s, d.side * (w.thickness / 2 + 0.3)); return roomOf(R, x, y, d.level); }
  return roomOf(R, d.x, d.y, d.level);
}

/** A first-pass circuit plan from the devices in the model. Every circuit is editable afterwards. */
export function proposeElectrical(doc, R, fctx) {
  const devs = locateDevices(doc, R, fctx);
  const C = []; let n = 1;
  const circuit = (name, amps, protect, poles = 1, extra = {}) => { const c = { id: 'c' + (C.length + 1), breaker: n, name, amps, poles, protect, color: CIRCUIT_COLORS[C.length % CIRCUIT_COLORS.length], ...extra }; n += poles; C.push(c); return c; };
  const kA = circuit('Kitchen countertop A (small appliance)', 20, 'DF'), kB = circuit('Kitchen countertop B (small appliance)', 20, 'DF');
  const rng = circuit('Range', 50, 'none', 2), frg = circuit('Refrigerator', 20, 'AFCI');
  const liv = circuit('Living / dining receptacles', 20, 'AFCI'), lgt = circuit('Great room + kitchen lighting', 15, 'AFCI');
  const bath = circuit('Bathroom (receptacle + lights)', 20, 'GFCI');
  const b1 = circuit('Bedroom 1', 15, 'AFCI'), b2 = circuit('Bedroom 2', 15, 'AFCI');
  const hall = circuit('Hall, stair & smoke/CO alarms', 15, 'AFCI');
  const first = circuit('First floor receptacles & lights', 20, 'DF');
  const outdoor = circuit('Outdoor receptacles (deck, porch, lean-to)', 20, 'GFCI');
  const outLights = circuit('Outdoor lighting', 15, 'none');
  const ms = circuit('Mini-split heat pump', 20, 'none', 2, { neutral: false, note: 'Size per the condenser nameplate (MCA / max breaker)' });
  circuit('Washer', 20, 'DF', 1, { note: 'Dedicated 20 A laundry circuit — receptacle not placed yet' });
  circuit('Dryer (NEMA 14-30R)', 30, 'GFCI', 2, { note: '10/3, 30 A double-pole — receptacle not placed yet' });
  circuit('Heat-pump water heater (Rheem)', 30, 'none', 2, { neutral: false, note: 'Check the unit nameplate for MCA / breaker size' });
  let kToggle = 0;
  const assign = {};
  for (const d of devs) {
    const r = deviceRoom(R, d)?.id, t = d.o.type;
    let c;
    if (t === 'minisplit' || t === 'condenser') c = ms;
    else if (d.kind === 'wall' && d.side === -1 && R.wallById[d.wall]?.kind === 'exterior') c = isReceptacle(d.o) ? outdoor : outLights;
    else if (t === 'outlet240') c = rng;
    else if (d.o.id === 'el-frg' || /fridge|refrig/i.test(d.o.name || '')) c = frg;
    else if (r === 'great' && t === 'outletGFCI') c = (kToggle++ % 2 ? kB : kA);
    else if (r === 'bath') c = bath;
    else if (r === 'roomW') c = b1;
    else if (r === 'roomE') c = b2;
    else if (r === 'vest' || t === 'smoke') c = hall;
    else if (d.level === 'lower' || r === 'entry') c = first;
    else if (isReceptacle(d.o)) c = liv;
    else c = lgt;
    if (d.o.controls && /stair/.test(d.o.controls)) c = hall;
    if (d.o.group && /stair/.test(d.o.group)) c = hall;
    assign[d.o.id] = c.id;
  }
  // subpanel: first-floor east wall near the NE corner (owner photos 12/01/26)
  const ext = R.wallById['ext-E2'] || R.walls.find((w) => w.kind === 'exterior');
  return {
    assign,
    electrical: {
      note: 'First-pass plan generated from the placed devices. Subpanel on the first-floor east wall near the NE corner, per site photos — adjust the exact spot if needed.',
      panel: { name: 'Subpanel — Siemens 100 A', amps: 100, spaces: 24, level: 'lower', wall: ext.id, at: Math.min(ext.len - 1.5, 6.3), side: 1, height: 4.5, placeholder: false },
      circuits: C,
      settings: { receptacleRun: 1.6, switchRun: 5.0, slack: 0.67 }, // receptacle runs ~19" up, as roughed in
    },
  };
}

// ------------------------------------------------------------------ boxes on studs
/** for a wall device, the nearest stud and where the box would sit with its side tight to that stud */
export function studSnap(d, framing) {
  const wf = framing?.walls.get(d.wall); if (!wf) return null;
  const studs = wf.studs.filter((m) => m.z0 <= d.z && m.z1 >= d.z);
  if (!studs.length) return null;
  const bw = d.box.w;
  let best = null;
  for (const st of studs) {
    for (const dirn of [-1, 1]) {
      const s = st.s + dirn * (T / 2 + bw / 2);
      if (studs.some((o) => o !== st && Math.abs(o.s - s) < T / 2 + bw / 2 - 1e-3)) continue; // would collide with the neighbour
      if (wf.openings.some((op) => s > op.s0 - bw / 2 && s < op.s1 + bw / 2 && d.z > op.z0 - 0.3 && d.z < op.z1 + 0.3)) continue;
      const cand = { s, stud: st, side: dirn, delta: s - d.s };
      if (!best || Math.abs(cand.delta) < Math.abs(best.delta)) best = cand;
    }
  }
  return best;
}

// ------------------------------------------------------------------ routing
function wallXY(R, wallId, s) { const w = R.wallById[wallId]; return R.wallPoint(w, s, 0); }
function bandOf(framing, d) {
  const wf = framing.walls.get(d.wall); if (!wf) return null;
  return wf.bands.find((b) => d.z >= b.z0 - 0.1 && d.z <= b.z1 + 0.1) || wf.bands[wf.bands.length - 1];
}
/** studs crossed by a horizontal run in a wall between s0 and s1 at height z */
function studBores(framing, wallId, s0, s1, z) {
  const wf = framing.walls.get(wallId); if (!wf) return [];
  const [a, b] = [Math.min(s0, s1), Math.max(s0, s1)];
  return wf.studs.filter((m) => m.s > a + 1e-3 && m.s < b - 1e-3 && m.z0 < z && m.z1 > z).map((m) => ({ kind: 'stud', wall: wallId, s: m.s, z, member: m.type }));
}
function blockedByOpening(framing, wallId, s0, s1, z) {
  const wf = framing.walls.get(wallId); if (!wf) return false;
  const [a, b] = [Math.min(s0, s1), Math.max(s0, s1)];
  return wf.openings.some((o) => o.s1 > a && o.s0 < b && z > o.z0 - 3 * T && z < o.z1 + 0.9);
}

/** route one cable segment between two located boxes; returns { pts: [[x,y,z]…], length, bores } */
function routePair(A, B, ctx) {
  const { R, framing, fctx, S } = ctx;
  const pts = [], bores = [];
  const push = (x, y, z) => { pts.push([x, y, z]); };
  // 1) same wall, same story: horizontal run drilled through the studs
  if (A.kind === 'wall' && B.kind === 'wall' && A.wall === B.wall && bandOf(framing, A) === bandOf(framing, B)) {
    const band = bandOf(framing, A), floor = band.z0;
    const recept = Math.max(A.z, B.z) - floor < 3.2;
    let zr = floor + (recept ? S.receptacleRun : S.switchRun);
    if (zr < Math.max(A.z, B.z) + 0.25) zr = Math.max(A.z, B.z) + 0.6;
    if (blockedByOpening(framing, A.wall, A.s, B.s, zr)) zr = floor + 1.0; // under the windows
    if (!blockedByOpening(framing, A.wall, A.s, B.s, zr) && zr < band.z1 - 0.3) {
      const [ax, ay] = wallXY(R, A.wall, A.s), [bx, by] = wallXY(R, B.wall, B.s);
      push(ax, ay, A.z); push(ax, ay, zr); push(bx, by, zr); push(bx, by, B.z);
      bores.push(...studBores(framing, A.wall, A.s, B.s, zr));
      return finish(pts, bores);
    }
  }
  // 2) through a service space: the main-floor joist bays (below main, above lower) or the ceiling/attic
  const plenumFor = (d) => {
    if (d.level === 'lower') return 'floor';
    if (d.kind === 'ceiling') return 'ceiling';
    if (d.panel) return 'floor';
    return d.z - 0 < 3.2 ? 'floor' : 'ceiling';
  };
  let plenum = plenumFor(A) === plenumFor(B) ? plenumFor(A) : (A.kind === 'ceiling' || B.kind === 'ceiling') ? 'ceiling' : 'floor';
  if (plenum === 'ceiling' && (A.level === 'lower' || B.level === 'lower')) plenum = 'floor';
  const zFloor = -R.env.floorThk / 2;
  const plenumZ = (x, y) => (plenum === 'floor' ? zFloor : fctx.ceilingAt(x, y, 'main') + 0.35);
  const leg = (d, toPlenum) => { // vertical leg in the wall from the box to the plenum, boring the plates it passes
    if (d.kind !== 'wall') { const z = plenumZ(d.x, d.y); return toPlenum ? [[d.x, d.y, d.z], [d.x, d.y, z]] : [[d.x, d.y, z], [d.x, d.y, d.z]]; }
    const [x, y] = wallXY(R, d.wall, d.s), band = bandOf(framing, d);
    let zt;
    if (plenum === 'floor') {
      if (d.z < 0 && band.z1 <= 0) { zt = zFloor; bores.push({ kind: 'plate', wall: d.wall, s: d.s, z: band.z1 - T, plates: 2 }); } // lower-level wall: up through its top plates
      else { zt = zFloor; bores.push({ kind: 'plate', wall: d.wall, s: d.s, z: band.z0 + T / 2, plates: 1 }); } // main-level wall: down through the bottom plate + subfloor
    } else {
      zt = plenumZ(x, y); bores.push({ kind: 'plate', wall: d.wall, s: d.s, z: band.z1 - T, plates: 2 });
    }
    return toPlenum ? [[x, y, d.z], [x, y, zt]] : [[x, y, zt], [x, y, d.z]];
  };
  const a = leg(A, true), b = leg(B, false);
  const [x0, y0] = a[a.length - 1], [x1, y1] = b[0];
  pts.push(...a);
  // Manhattan in plan: run parallel to the joists/rafters (x), then across them (y), drilling each one crossed
  const steps = 12;
  const along = [[x0, y0], [x1, y0], [x1, y1]];
  for (let i = 1; i < along.length; i++) {
    const [ax, ay] = along[i - 1], [bx, by] = along[i];
    for (let k = 1; k <= steps; k++) { const t = k / steps, x = ax + (bx - ax) * t, y = ay + (by - ay) * t; push(x, y, plenumZ(x, y)); }
  }
  const crossings = Math.floor(Math.abs(y1 - y0) / (plenum === 'floor' ? OC : RAFTER_OC));
  if (crossings > 0) bores.push({ kind: plenum === 'floor' ? 'joist' : 'rafter', count: crossings, x: x1, y0, y1 });
  pts.push(...b.slice(1));
  return finish(pts, bores);
}
function finish(pts, bores) {
  let len = 0; for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]);
  return { pts, length: len, bores };
}

/** order a circuit's boxes: home run from the panel to the nearest, then nearest-neighbour; switches before their lights */
function chainOrder(panel, nodes) {
  const left = [...nodes], order = [];
  let cur = panel;
  const dist = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.z - b.z) * 1.5 + (a.level !== b.level ? 6 : 0);
  while (left.length) {
    let bi = 0, bd = Infinity;
    left.forEach((n, i) => { const dd = dist(cur, n); if (dd < bd) { bd = dd; bi = i; } });
    cur = left.splice(bi, 1)[0]; order.push(cur);
  }
  return order;
}

// ------------------------------------------------------------------ everything
export function computeWiring(doc, R, framing, fctx) {
  const E = doc.electrical || { circuits: [], panel: null, settings: {} };
  const S = { receptacleRun: 1.6, switchRun: 5.0, slack: 0.67, ...(E.settings || {}) };
  const devices = locateDevices(doc, R, fctx);
  const panel = locatePanel(doc, R);
  const byCircuit = new Map(E.circuits.map((c) => [c.id, []]));
  const unassigned = [];
  for (const d of devices) { const c = d.o.circuit; if (c && byCircuit.has(c)) byCircuit.get(c).push(d); else unassigned.push(d); }
  for (const d of devices) if (d.kind === 'wall') d.snap = studSnap(d, framing);
  const ctx = { R, framing, fctx, S };
  const runs = [], circuits = [];
  for (const c of E.circuits) {
    const nodes = byCircuit.get(c.id) || [];
    const cable = cableFor(c);
    const order = panel ? chainOrder(panel, nodes) : nodes;
    const segs = [];
    let prev = panel;
    for (const n of order) { if (prev) { const r = routePair(prev, n, ctx); r.from = prev.id; r.to = n.id; r.circuit = c.id; segs.push(r); } prev = n; }
    // switch legs: a switch on this circuit feeds the lights it controls (if they're on this circuit they're
    // already chained; otherwise draw the switch leg to the nearest controlled light)
    for (const n of nodes.filter((x) => x.o.type === 'switch' && x.o.controls)) {
      const lights = devices.filter((x) => x.o.group === n.o.controls && x.o.circuit !== c.id);
      if (!lights.length) continue;
      const tgt = lights.reduce((m, x) => (Math.hypot(x.x - n.x, x.y - n.y) < Math.hypot(m.x - n.x, m.y - n.y) ? x : m));
      const r = routePair(n, tgt, ctx); r.from = n.id; r.to = tgt.id; r.circuit = c.id; r.switchLeg = true; segs.push(r);
    }
    const length = nodes.length ? segs.reduce((a, r) => a + r.length, 0) + S.slack * (nodes.length * 2) + (panel ? 1.5 : 0) : 0;
    const bores = segs.flatMap((r) => r.bores);
    const load = nodes.reduce((a, d) => a + deviceVA(d.o, c), 0) || circuitDefaultVA(c);
    circuits.push({ ...c, cable, nodes, segs, length, bores, load,
      studBores: bores.filter((b) => b.kind === 'stud').length, plateBores: bores.filter((b) => b.kind === 'plate').reduce((a, b) => a + (b.plates || 1), 0),
      joistBores: bores.filter((b) => b.kind === 'joist' || b.kind === 'rafter').reduce((a, b) => a + b.count, 0) });
    runs.push(...segs);
  }
  // box fill per device box (NEC 314.16(B)): each cable's insulated conductors + 1 for all grounds + 2 per device yoke
  const ends = new Map();
  for (const r of runs) for (const id of [r.from, r.to]) ends.set(id, (ends.get(id) || 0) + 1);
  const cById = new Map(E.circuits.map((c) => [c.id, c]));
  for (const d of devices) {
    const c = cById.get(d.o.circuit), cable = c ? cableFor(c) : { awg: 14 }, cables = ends.get(d.id) || 0;
    const wires = c?.poles === 2 && c.neutral !== false ? 3 : 2;
    const count = cables * wires + (cables ? 1 : 0) + (d.kind === 'wall' ? 2 : 0);
    const vol = count * conductorVol(cable.awg);
    const cap = d.box.cap ?? 18, sizes = d.kind === 'wall' ? (cap > 25 ? [30.3, 42] : [18, 20.3, 22.5, 30.3]) : [15.5, 21, 30.3];
    d.fill = { cables, count, vol, cap, ok: vol <= cap + 1e-6, need: sizes.find((x) => x >= vol - 1e-6) ?? sizes[sizes.length - 1] };
  }
  const totals = {};
  for (const c of circuits) totals[c.cable.name] = (totals[c.cable.name] || 0) + c.length;
  const checks = codeChecks(doc, R, devices, circuits, E, fctx);
  return { devices, panel, circuits, runs, unassigned, totals, checks, settings: S };
}

function deviceVA(o, c) {
  if (o.type === 'outlet240') return 8000;
  if (o.type === 'condenser') return 2400;
  if (o.type === 'minisplit') return 0;
  if (isReceptacle(o)) return 180;
  if (o.type === 'switch' || o.type === 'smoke') return o.type === 'smoke' ? 5 : 0;
  const lm = (o.lumens || FIXTURES[o.type]?.defaults.lumens || 0) * (o.lamps || 1);
  return Math.round(lm / LM_PER_WATT);
}
function circuitDefaultVA(c) {
  if (/dryer/i.test(c.name)) return 5000;
  if (/water heater/i.test(c.name)) return 4500;
  if (/washer|laundry/i.test(c.name)) return 1500;
  return 0;
}

// ------------------------------------------------------------------ code checks
function ftIn(v) { const tot = Math.round(Math.abs(v) * 12); return `${Math.floor(tot / 12)}'-${tot % 12}"`; }

function codeChecks(doc, R, devices, circuits, E, fctx) {
  const out = [];
  const add = (level, rule, msg, ref = {}) => out.push({ level, rule, msg, ...ref });
  const cOf = (d) => circuits.find((c) => c.id === d.o.circuit);
  const roomName = (id) => R.rooms.find((r) => r.id === id)?.name || id;
  const devRoom = new Map(devices.map((d) => [d.id, deviceRoom(R, d)?.id]));
  // --- 210.52(A) wall-space receptacle spacing (6 ft rule), per habitable room
  const habitable = R.rooms.filter((r) => ['great', 'roomW', 'roomE', 'entry', 'family'].includes(r.id));
  const counters = (doc.objects || []).filter((o) => ['baseCabinets', 'vanity', 'fridge', 'range'].includes(o.type));
  for (const room of habitable) {
    const P = room.polygon, samples = [];
    const step = 0.5;
    for (let i = 0; i < P.length; i++) {
      const [x0, y0] = P[i], [x1, y1] = P[(i + 1) % P.length], len = Math.hypot(x1 - x0, y1 - y0);
      for (let t = 0; t < len; t += step) samples.push({ x: x0 + (x1 - x0) * t / len, y: y0 + (y1 - y0) * t / len, edge: i });
    }
    const level = room.level || 'main', lz = fctx.levelZ(level);
    // breaks: doorways (doors, open passages) touching the room edge; excluded: behind counters / appliances
    const doors = [];
    for (const w of R.walls) for (const o of w.openings) {
      if (!(o.type === 'door' || o.type === 'opening' || (o.style || '').startsWith('slider'))) continue;
      if (o.z0 > lz + 1 || o.z1 < lz + 3) continue;
      const a = R.wallPoint(w, o.s0, 0), b = R.wallPoint(w, o.s1, 0);
      doors.push({ a, b, t: w.thickness, slider: (o.style || '').startsWith('slider') });
    }
    // stair-well / open-to-below edges are not wall space either
    const nearSeg = (p, a, b, tol) => { const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1; const t = Math.max(0, Math.min(1, ((p.x - a[0]) * dx + (p.y - a[1]) * dy) / L2)); return Math.hypot(p.x - a[0] - dx * t, p.y - a[1] - dy * t) < tol; };
    const wallNear = (p) => R.walls.some((w) => (w.kind === 'exterior' || w.kind === 'interior') && (w.level === undefined || w.level === level || w.kind === 'exterior') && nearSeg(p, w.a, w.b, w.thickness / 2 + 0.35));
    // wall above an open-to-below area (stairwell) has no floor in front of it — not wall space
    const holes = R.floors.filter((f) => (f.level || 'main') === level).flatMap((f) => f.holes || []);
    const cx = P.reduce((a, p) => a + p[0], 0) / P.length, cy = P.reduce((a, p) => a + p[1], 0) / P.length;
    const overHole = (sm) => { const dx = cx - sm.x, dy = cy - sm.y, l = Math.hypot(dx, dy) || 1; const q = [sm.x + dx / l * 0.8, sm.y + dy / l * 0.8]; return holes.some((h) => pip(q, h)); };
    for (const sm of samples) {
      sm.brk = doors.some((dd) => !dd.slider && nearSeg(sm, dd.a, dd.b, dd.t / 2 + 0.35)) || !wallNear(sm) || overHole(sm);
      sm.excl = counters.some((o) => (o.level || 'main') === level && inRect(sm, o, 0.6));
    }
    const recs = devices.filter((d) => isReceptacle(d.o) && d.kind === 'wall' && devRoom.get(d.id) === room.id && d.z - lz < 3.0);
    const recIdx = recs.map((d) => { let bi = 0, bd = Infinity; samples.forEach((s, i) => { const dd = Math.hypot(s.x - d.x, s.y - d.y); if (dd < bd) { bd = dd; bi = i; } }); return bi; });
    const n = samples.length, okIdx = (i) => !samples[i].brk && !samples[i].excl;
    const gaps = [];
    for (let i = 0; i < n; i++) {
      if (!okIdx(i)) continue;
      // walk both ways along continuous wall space looking for a receptacle within 6 ft
      let found = false;
      for (const dir of [-1, 1]) {
        let dist = 0, j = i;
        while (dist <= 6 + 1e-6) {
          if (recIdx.includes(j)) { found = true; break; }
          const k = (j + dir + n) % n; if (samples[k].brk || k === i) break;
          dist += step; j = k;
        }
        if (found) break;
      }
      if (!found) gaps.push(i);
    }
    if (gaps.length) {
      // merge consecutive gap samples into ranges
      const ranges = []; let cur = [gaps[0]];
      for (let k = 1; k < gaps.length; k++) { if (gaps[k] === cur[cur.length - 1] + 1) cur.push(gaps[k]); else { ranges.push(cur); cur = [gaps[k]]; } }
      ranges.push(cur);
      for (const r of ranges) {
        const a = samples[r[0]], b = samples[r[r.length - 1]];
        add('fail', 'NEC 210.52(A)', `${roomName(room.id)}: ${ftIn(r.length * step)} of wall space is more than 6 ft from a receptacle (around ${ftIn(a.x)}, ${ftIn(a.y)} → ${ftIn(b.x)}, ${ftIn(b.y)} from the SW corner).`, { room: room.id, at: [(a.x + b.x) / 2, (a.y + b.y) / 2] });
      }
    } else add('pass', 'NEC 210.52(A)', `${roomName(room.id)}: every point of wall space is within 6 ft of a receptacle.`, { room: room.id });
  }
  // hallway ≥ 10 ft needs a receptacle
  const hall = R.rooms.find((r) => r.id === 'vest');
  if (hall) {
    const xs = hall.polygon.map((p) => p[0]), ys = hall.polygon.map((p) => p[1]), longest = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const has = devices.some((d) => isReceptacle(d.o) && devRoom.get(d.id) === 'vest');
    add(longest >= 10 && !has ? 'fail' : 'pass', 'NEC 210.52(H)', longest >= 10 ? (has ? 'Hall has a receptacle.' : `Hall is ${ftIn(longest)} long — needs at least one receptacle.`) : `Hall is under 10 ft — no receptacle required.`, { room: 'vest' });
  }
  // --- 210.52(C) countertops: no point along the counter more than 24" from a receptacle
  for (const o of (doc.objects || []).filter((x) => x.type === 'baseCabinets')) {
    const ang = (o.rot || 0) * Math.PI / 180, ux = Math.cos(ang), uy = Math.sin(ang), half = o.w / 2;
    const recs = devices.filter((d) => isReceptacle(d.o) && d.o.type !== 'outlet240' && Math.abs(((d.x - o.x) * -uy + (d.y - o.y) * ux)) < o.d / 2 + 0.8 && Math.abs((d.x - o.x) * ux + (d.y - o.y) * uy) < half + 0.5 && d.z > 2.8);
    const pos = recs.map((d) => (d.x - o.x) * ux + (d.y - o.y) * uy).sort((a, b) => a - b);
    // breaks in the counter (range, sink) are ignored here; flag any stretch > 24" from a receptacle
    let worst = 0, at = null;
    for (let t = -half; t <= half; t += 0.25) { const dd = pos.length ? Math.min(...pos.map((p) => Math.abs(p - t))) : Infinity; if (dd > worst) { worst = dd; at = t; } }
    if (worst > 2 + 1e-3) add('fail', 'NEC 210.52(C)', `${o.name || 'Counter'}: a point on the counter is ${worst === Infinity ? 'not served by any receptacle' : ftIn(worst) + ' from the nearest receptacle'} (max 24").`, { object: o.id, at: [o.x + ux * at, o.y + uy * at] });
    else add('pass', 'NEC 210.52(C)', `${o.name || 'Counter'}: counter receptacles are within 24" of every point.`, { object: o.id });
  }
  // --- 210.52(D) bathroom: receptacle within 3 ft of each basin
  for (const v of (doc.objects || []).filter((x) => x.type === 'vanity')) {
    const near = devices.some((d) => isReceptacle(d.o) && Math.hypot(d.x - v.x, d.y - v.y) <= 3 + v.w / 2);
    add(near ? 'pass' : 'fail', 'NEC 210.52(D)', near ? 'Bathroom: receptacle within 3 ft of the basin.' : 'Bathroom: needs a receptacle within 3 ft of the basin.', { object: v.id });
  }
  // --- 210.8(A) GFCI: kitchens, bathrooms, laundry, outdoors (2023: all kitchen receptacles incl. 250 V)
  for (const d of devices.filter((x) => isReceptacle(x.o))) {
    const r = devRoom.get(d.id), c = cOf(d);
    const kitchen = (doc.objects || []).some((o) => ['baseCabinets', 'island', 'range', 'fridge'].includes(o.type) && (o.level || 'main') === d.level && inRect(d, o, 6));
    const need = r === 'bath' || (r === 'great' && kitchen) || (d.kind === 'wall' && d.side === -1 && R.wallById[d.wall]?.kind === 'exterior');
    if (!need) continue;
    const ok = d.o.type === 'outletGFCI' || ['GFCI', 'DF'].includes(c?.protect);
    if (!ok) add(d.o.type === 'outlet240' ? 'warn' : 'fail', 'NEC 210.8(A)', `${d.o.name || d.o.type} needs GFCI protection${d.o.type === 'outlet240' ? ' (2023 NEC includes 250 V kitchen receptacles — confirm the code edition your inspector enforces)' : ''}.`, { object: d.id });
  }
  // --- 210.12 AFCI on 120 V 15/20 A circuits feeding habitable areas (bathrooms excepted)
  for (const c of circuits) {
    if (c.poles === 2 || c.amps > 20) continue;
    const rooms = new Set(c.nodes.map((d) => devRoom.get(d.id)));
    const needs = [...rooms].some((r) => r && r !== 'bath') || /washer|laundry|hall|bedroom|living|kitchen|first floor/i.test(c.name);
    if (needs && !['AFCI', 'DF'].includes(c.protect)) add('fail', 'NEC 210.12', `Circuit ${c.breaker} “${c.name}” serves habitable rooms — needs AFCI (or dual-function) protection.`, { circuit: c.id });
  }
  // --- 210.11(C) required branch circuits
  const sa = circuits.filter((c) => /countertop|small appliance/i.test(c.name) && c.amps >= 20);
  add(sa.length >= 2 ? 'pass' : 'fail', 'NEC 210.11(C)(1)', sa.length >= 2 ? 'Kitchen has two 20 A small-appliance circuits.' : 'Kitchen needs at least two 20 A small-appliance circuits.');
  const bathRec = circuits.some((c) => c.amps >= 20 && c.nodes.some((d) => devRoom.get(d.id) === 'bath' && isReceptacle(d.o)));
  add(bathRec ? 'pass' : 'fail', 'NEC 210.11(C)(3)', bathRec ? 'Bathroom receptacle is on a 20 A circuit.' : 'Bathroom receptacle(s) need a 20 A circuit.');
  const lau = circuits.some((c) => /washer|laundry/i.test(c.name) && c.amps >= 20);
  add(lau ? 'pass' : 'fail', 'NEC 210.11(C)(2)', lau ? 'Laundry has a 20 A circuit.' : 'Laundry needs a dedicated 20 A circuit.');
  for (const c of circuits.filter((x) => /countertop|small appliance/i.test(x.name))) {
    const bad = c.nodes.filter((d) => !isReceptacle(d.o));
    if (bad.length) add('fail', 'NEC 210.52(B)(2)', `Small-appliance circuit “${c.name}” must serve receptacles only — it also feeds ${bad.length} other device(s).`, { circuit: c.id });
  }
  // --- 210.52(E) outdoor receptacles: front + back accessible from grade, and each deck/porch
  const outdoor = devices.filter((d) => isReceptacle(d.o) && d.kind === 'wall' && R.wallById[d.wall]?.kind === 'exterior' && d.side === -1);
  if (outdoor.length < 2) add('fail', 'NEC 210.52(E)', `Outdoor receptacles: need one at the front and one at the back, accessible from grade, plus one at the deck (GFCI, in-use cover). ${outdoor.length ? 'Only 1 placed.' : 'None placed yet.'}`);
  // --- smoke / CO alarms (IRC R314/R315, Vermont: hardwired, interconnected, photoelectric)
  const smokes = devices.filter((d) => d.o.type === 'smoke');
  const sleeping = R.rooms.filter((r) => /bed/i.test(r.name));
  for (const r of sleeping) if (!smokes.some((d) => devRoom.get(d.id) === r.id)) add('fail', 'IRC R314.3 / VT', `${r.name}: needs a hardwired, interconnected photoelectric smoke alarm.`, { room: r.id });
  if (hall && !smokes.some((d) => devRoom.get(d.id) === 'vest')) add('fail', 'IRC R314.3 / R315', 'Hall outside the bedrooms: needs a smoke alarm and a CO alarm (combination unit is fine).', { room: 'vest' });
  for (const lv of ['lower', 'main']) { // an open loft is part of the story below it
    if (!smokes.some((d) => d.level === lv)) add('fail', 'IRC R314.3', `${lv === 'lower' ? 'First floor' : 'Second floor'}: each story needs a smoke alarm.`, { story: lv });
  }
  // --- box fill
  for (const d of devices.filter((x) => x.fill && !x.fill.ok)) add('warn', 'NEC 314.16', `${d.o.name || d.o.type}: ${d.fill.count} conductor equivalents need ${d.fill.vol.toFixed(1)} in³ — use a ${d.fill.need} in³ box.`, { object: d.id });
  // --- panel
  if (!E.panel) add('warn', 'Panel', 'Set the subpanel location so home runs can be measured.');
  else if (E.panel.placeholder) add('info', 'Panel', 'Subpanel location is a placeholder — set where it actually is (Framing → Circuits).');
  const spaces = circuits.reduce((a, c) => a + c.poles, 0);
  if (E.panel && spaces > (E.panel.spaces || 24)) add('fail', 'Panel', `Circuits need ${spaces} spaces; the panel has ${E.panel.spaces || 24}.`);
  const unassigned = devices.filter((d) => !d.o.circuit);
  if (unassigned.length) add('warn', 'Circuits', `${unassigned.length} device(s) aren't on a circuit yet.`);
  add('info', 'Note', 'Checks follow the 2023 NEC and IRC as a planning aid. Vermont enforcement and local amendments vary — confirm with your electrical inspector.');
  return out;
}
function inRect(p, o, pad) {
  const ang = -(o.rot || 0) * Math.PI / 180, dx = p.x - o.x, dy = p.y - o.y;
  const lx = dx * Math.cos(ang) - dy * Math.sin(ang), ly = dx * Math.sin(ang) + dy * Math.cos(ang);
  return Math.abs(lx) <= o.w / 2 + pad && Math.abs(ly) <= o.d / 2 + pad;
}
