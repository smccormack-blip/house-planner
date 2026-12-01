// Framing: generates the structural members of the house from the resolved model (walls at 16" o.c. with
// plates, king/jack studs, headers, sills and cripples; rim boards; floor I-joists; rafters and ridges), as
// plain data (for wall elevations, bore holes and wiring) and as instanced three.js meshes (cheap to draw).
// World: x east, y north, z up (ft). Wall-local: s along the wall from its start, z up, d across its depth
// (d = 0 is face A — the interior face of exterior walls — and d = thickness is face B).
import * as THREE from '@hp/vendor/three.module.js';
import { wallMatrix, toThree } from '@hp/src/build3d.js';

const IN = 1 / 12;
export const T = 1.5 * IN;   // thickness of 2x lumber
export const OC = 16 * IN;   // stud layout
export const RAFTER_OC = 24 * IN;

export const MEMBER_TYPES = {
  stud:     { label: 'Stud', color: 0xe8d29f },
  king:     { label: 'King stud', color: 0xd9b46a },
  jack:     { label: 'Jack (trimmer) stud', color: 0xc8553d },
  cripple:  { label: 'Cripple', color: 0xe3c98e },
  backer:   { label: 'Backer stud (wall intersection)', color: 0xb98a4a },
  header:   { label: 'Header', color: 0xd6c24a },
  sill:     { label: 'Rough sill', color: 0xcdb27a },
  plate:    { label: 'Plate', color: 0xcfa96b },
  ptplate:  { label: 'PT sill plate', color: 0x97a877 },
  rake:     { label: 'Rake plate', color: 0xcfa96b },
  block:    { label: 'Fire blocking', color: 0xcfa96b },
  rim:      { label: 'Rim board', color: 0xb8894e },
  joist:    { label: 'Floor I-joist', color: 0xd7bb83 },
  girder:   { label: 'Girder (built-up beam)', color: 0xc08a3e },
  column:   { label: 'Steel column', color: 0x6b2f2a },
  joistHdr: { label: 'Doubled joist / header at opening', color: 0xc9a25e },
  rafter:   { label: 'Truss top chord', color: 0xcaa772 },
  chord:    { label: 'Truss bottom chord (sloped ceiling)', color: 0xd4b47e },
  web:      { label: 'Truss web', color: 0xe0c896 },
  ridge:    { label: 'Ridge beam', color: 0xd6c24a },
};

/**
 * Build all framing for the resolved model R.
 * Returns { members, walls: Map(wallId → wallFraming), group (THREE.Group) }.
 * wallFraming = { wall, studs: [{ s, z0, z1, type }], plates: [{ s0, s1, z0, z1, type }], bands: [{ z0, z1 }] }
 */
export function buildFraming(R) {
  const members = [], walls = new Map();
  const exts = R.walls.filter((w) => w.kind === 'exterior');
  const framed = R.walls.filter((w) => w.kind === 'exterior' || w.kind === 'interior');
  for (const w of framed) walls.set(w.id, frameWall(w, R, framed, exts, members));
  frameFloors(R, members);
  frameRoof(R, members);
  for (const m of members) m._matrix = memberMatrix(m, R);
  return { members, walls, group: buildMeshes(members) };
}

// ------------------------------------------------------------------ walls
function frameWall(w, R, framed, exts, out) {
  const env = R.env, t = w.thickness, wf = { wall: w, studs: [], plates: [], bands: [], openings: w.openings };
  const add = (m) => { m.wall = w.id; out.push(m); if (['stud', 'king', 'jack', 'cripple', 'backer'].includes(m.type)) wf.studs.push(m); if (['plate', 'ptplate', 'rake', 'block', 'header', 'sill', 'rim'].includes(m.type)) wf.plates.push(m); return m; };
  const box = (type, s0, s1, z0, z1, d0 = 0, d1 = t, extra = {}) => add({ type, s0, s1, z0, z1, d0, d1, ...extra });
  const vert = (type, s, z0, z1, extra) => { if (z1 - z0 > 0.02) box(type, s - T / 2, s + T / 2, z0, z1, 0, t, { s, ...extra }); };

  // usable length: walls running along y butt into the through-running x walls at the building corners
  let sA = 0, sB = w.len;
  if (w.kind === 'exterior' && Math.abs(w.dir[1]) > 0.9) {
    const touches = (p) => exts.some((o) => o !== w && Math.abs(o.dir[0]) > 0.9 && Math.abs(p[1] - o.a[1]) < o.thickness);
    if (touches(w.a)) sA = env.tExt; if (touches(w.b)) sB = w.len - env.tExt;
  }
  // partition intersections → backer studs in this wall
  const backers = [];
  for (const o of framed) {
    if (o === w) continue;
    for (const p of [o.a, o.b]) {
      const rx = p[0] - w.a[0], ry = p[1] - w.a[1];
      const s = rx * w.dir[0] + ry * w.dir[1], off = rx * w.normal[0] + ry * w.normal[1];
      if (s > sA + 0.3 && s < sB - 0.3 && Math.abs(off) < t / 2 + o.thickness + 0.05 && Math.abs(o.dir[0] * w.dir[0] + o.dir[1] * w.dir[1]) < 0.2) backers.push({ s, half: o.thickness / 2, base: o.base });
    }
  }

  const bands = [];
  if (w.base < env.lowerZ + 0.5 && Math.max(...w.breaks.map((s) => w.topAt(s))) > 0) {
    bands.push({ z0: w.base, plateZ: -env.floorThk, top: () => -env.floorThk, pt: true, level: 'lower' });
    // floor band: rim board on the outside face (exterior walls) between the two stories
    box('rim', sA, sB, -env.floorThk, -0.0625, Math.max(0, t - 0.104), t, { level: 'main' });
    bands.push({ z0: 0, plateZ: Math.min(env.plateH, ...w.breaks.map((s) => w.topAt(s))), top: (s) => w.topAt(s), level: 'main' });
  } else {
    const tops = w.breaks.map((s) => w.topAt(s));
    bands.push({ z0: w.base, plateZ: Math.min(...tops), top: (s) => w.topAt(s), pt: w.base < env.lowerZ + 0.5, level: w.level || 'main' });
  }

  for (const B of bands) {
    wf.bands.push({ z0: B.z0, z1: B.plateZ, level: B.level });
    const gableAt = (s) => B.top(s) > B.plateZ + 0.05;
    // stud tops: under a double top plate, or under a single rake plate in the gable (balloon-framed gable)
    const studTop = (s) => (gableAt(s) ? B.top(s) - T / Math.cos(Math.atan(slopeAt(w, s))) : B.plateZ - 2 * T);
    const ops = w.openings.filter((o) => o.z0 < (B.level === 'lower' ? B.plateZ : 1e9) && o.z1 > B.z0 + 0.1 && (B.level !== 'main' || o.z0 > -0.5) && (B.level !== 'lower' || o.z1 <= B.plateZ + 0.1));
    const floorZ = B.z0 + T;
    // --- openings: jacks, kings, headers, sills, cripples
    const spans = []; // [s0,s1] occupied by king..king (common studs inside become cripples)
    for (const o of ops) {
      const isDoor = o.type === 'door' || o.type === 'opening' || (o.style || '').startsWith('slider') || o.z0 <= B.z0 + 0.3;
      const wide = o.s1 - o.s0 > 6.05, jacks = wide ? 2 : 1;
      const topL = polyTopAt(o, o.s0), topR = polyTopAt(o, o.s1), zTopMax = Math.max(...o.poly.map((p) => p[1]));
      const sloped = Math.abs(topL - topR) > 0.1;
      const exteriorBearing = w.kind === 'exterior';
      const roW = o.s1 - o.s0;
      const hd = !exteriorBearing ? T : roW <= 3.1 ? 7.25 * IN : roW <= 6.1 ? 9.25 * IN : 11.875 * IN;
      // header sits on the jacks; skip it where the opening runs up to the rake (the rake plate carries it)
      const minTop = Math.min(studTop(o.s0 - T * jacks), studTop(o.s1 + T * jacks));
      const headerZ0 = sloped ? null : zTopMax, headerZ1 = headerZ0 == null ? null : Math.min(headerZ0 + hd, minTop);
      const hasHeader = headerZ0 != null && headerZ1 - headerZ0 > 0.05;
      for (let j = 0; j < jacks; j++) {
        vert('jack', o.s0 - T / 2 - j * T, floorZ, hasHeader ? headerZ0 : topL, { opening: o.id });
        vert('jack', o.s1 + T / 2 + j * T, floorZ, hasHeader ? headerZ0 : topR, { opening: o.id });
      }
      const kL = o.s0 - T * jacks - T / 2, kR = o.s1 + T * jacks + T / 2;
      vert('king', kL, floorZ, studTop(kL), { opening: o.id }); vert('king', kR, floorZ, studTop(kR), { opening: o.id });
      spans.push([kL - T / 2, kR + T / 2, o]);
      if (hasHeader) {
        box('header', o.s0 - T * jacks, o.s1 + T * jacks, headerZ0, headerZ1, 0, t, { opening: o.id });
      }
      if (!isDoor) box('sill', o.s0, o.s1, o.z0 - T, o.z0, 0, t, { opening: o.id });
      // cripples on layout inside the rough opening
      for (const s of layout(sA, sB)) {
        if (s <= o.s0 + 0.02 || s >= o.s1 - 0.02) continue;
        if (!isDoor) vert('cripple', s, floorZ, o.z0 - T, { opening: o.id });
        const above0 = hasHeader ? headerZ1 : polyTopAtClamped(o, s);
        if (studTop(s) - above0 > 0.1) vert('cripple', s, above0, studTop(s), { opening: o.id });
      }
    }
    // --- common studs on 16" layout + end studs
    const occupied = (s) => spans.some(([a, b]) => s > a - T * 0.5 && s < b + T * 0.5);
    const ends = [sA + T / 2, sB - T / 2];
    for (const s of [...ends, ...layout(sA, sB)]) {
      if (occupied(s)) continue;
      if (Math.abs(s - ends[0]) < T * 0.9 && s !== ends[0]) continue;
      if (Math.abs(s - ends[1]) < T * 0.9 && s !== ends[1]) continue;
      vert('stud', s, floorZ, studTop(s));
    }
    // corner: extra stud so the interior corner has drywall backing (exterior butt walls)
    if (w.kind === 'exterior' && sA > 0) vert('backer', sA + T * 1.5, floorZ, studTop(sA + T * 1.5));
    if (w.kind === 'exterior' && sB < w.len) vert('backer', sB - T * 1.5, floorZ, studTop(sB - T * 1.5));
    for (const bk of backers) {
      if (B.level === 'lower' && bk.base >= -0.5) continue;
      if (B.level !== 'lower' && bk.base < -0.5) continue;
      for (const s of [bk.s - bk.half - T / 2, bk.s + bk.half + T / 2]) if (!occupied(s)) vert('backer', s, floorZ, studTop(s));
    }
    // --- plates: bottom (cut at door openings), double top, rake in the gable
    const doorCuts = ops.filter((o) => o.z0 <= B.z0 + 0.3).map((o) => [o.s0, o.s1]);
    for (const [a, b] of subtract([[sA, sB]], doorCuts)) box(B.pt ? 'ptplate' : 'plate', a, b, B.z0, B.z0 + T, 0, t);
    // top plates where the wall top is at the plate line; in the gable they continue as blocking except across
    // openings that pass through the plate line
    const throughOps = ops.filter((o) => o.z0 < B.plateZ - 2 * T && Math.max(...o.poly.map((p) => p[1])) > B.plateZ - 2 * T);
    const plateRuns = subtract([[sA, sB]], throughOps.map((o) => [o.s0 - T * 2, o.s1 + T * 2]));
    for (const [a, b] of plateRuns) {
      const anyGable = gableAt((a + b) / 2) || gableAt(a + 0.01) || gableAt(b - 0.01);
      box(anyGable ? 'block' : 'plate', a, b, B.plateZ - 2 * T, B.plateZ - T, 0, t);
      box(anyGable ? 'block' : 'plate', a, b, B.plateZ - T, B.plateZ, 0, t);
    }
    // rake plates along the sloped top
    const br = w.breaks;
    for (let i = 0; i < br.length - 1; i++) {
      const s0 = Math.max(sA, br[i]), s1 = Math.min(sB, br[i + 1]);
      if (s1 - s0 < 0.05) continue;
      const z0 = B.top(s0), z1 = B.top(s1);
      if (Math.max(z0, z1) <= B.plateZ + 0.05) continue;
      add({ type: 'rake', sloped: true, s0, s1, z0: z0 - T, z1: z1 - T, h: T, d0: 0, d1: t });
    }
  }
  return wf;
}

function slopeAt(w, s) {
  const e = 0.05; return Math.abs(w.topAt(Math.min(w.len, s + e)) - w.topAt(Math.max(0, s - e))) / (2 * e);
}
function layout(a, b) { const out = []; for (let k = Math.ceil((a + 0.01) / OC); k * OC < b - 0.01; k++) out.push(k * OC); return out; }
function subtract(runs, cuts) {
  let out = runs.map((r) => [...r]);
  for (const [c0, c1] of cuts) {
    const next = [];
    for (const [a, b] of out) { if (c1 <= a || c0 >= b) next.push([a, b]); else { if (c0 > a) next.push([a, c0]); if (c1 < b) next.push([c1, b]); } }
    out = next;
  }
  return out.filter(([a, b]) => b - a > 0.05);
}
/** top of an opening's polygon at wall position s (handles trapezoid / pentagon tops) */
function polyTopAt(o, s) {
  const P = o.poly; let best = -Infinity;
  for (let i = 0; i < P.length; i++) {
    const [s0, z0] = P[i], [s1, z1] = P[(i + 1) % P.length];
    const lo = Math.min(s0, s1) - 1e-6, hi = Math.max(s0, s1) + 1e-6;
    if (s < lo || s > hi) continue;
    const z = Math.abs(s1 - s0) < 1e-6 ? Math.max(z0, z1) : z0 + (z1 - z0) * (s - s0) / (s1 - s0);
    best = Math.max(best, z);
  }
  return best === -Infinity ? o.z1 : best;
}
function polyTopAtClamped(o, s) { return polyTopAt(o, Math.max(o.s0, Math.min(o.s1, s))); }

// ------------------------------------------------------------------ floors
function scanX(poly, y) { // x-intervals of a polygon on the horizontal line y
  const xs = [];
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % poly.length];
    if ((y0 <= y && y1 > y) || (y1 <= y && y0 > y)) xs.push(x0 + (y - y0) * (x1 - x0) / (y1 - y0));
  }
  xs.sort((a, b) => a - b); const out = []; for (let i = 0; i + 1 < xs.length; i += 2) out.push([xs[i], xs[i + 1]]); return out;
}
function scanY(poly, x) { return scanX(poly.map(([a, b]) => [b, a]), x); }

export function columnStations(bm) {
  if (bm.columnsAt?.length) return bm.columnsAt;
  const n = bm.columns || 3; return Array.from({ length: n }, (_, i) => bm.y0 + (bm.y1 - bm.y0) * (i + 1) / (n + 1));
}
function frameFloors(R, out) {
  const env = R.env, F = 0.19; // I-joist flange width (2 5/16")
  // main floor: I-joists spanning east–west (confirmed TJI 250 from site photos) on a north–south girder
  const main = R.floors.find((f) => f.id === 'floor-main');
  const bm = R.structure?.beam;
  if (bm) {
    const zt = -env.floorThk, zb = zt - bm.depth;
    out.push({ type: 'girder', world: true, x0: bm.x - bm.width / 2, x1: bm.x + bm.width / 2, y0: bm.y0, y1: bm.y1, z0: zb, z1: zt, level: 'lower', label: bm.name });
    const c = 3.5 / 12;
    for (const y of columnStations(bm)) { out.push({ type: 'column', world: true, x0: bm.x - c / 2, x1: bm.x + c / 2, y0: y - c / 2, y1: y + c / 2, z0: env.lowerZ, z1: zb, level: 'lower' }); }
  }
  if (main) {
    const z0 = -env.floorThk, z1 = -0.0625, ys = [];
    const [ylo, yhi] = [Math.min(...main.outline.map((p) => p[1])), Math.max(...main.outline.map((p) => p[1]))];
    for (let y = ylo + F / 2; y < yhi; y += OC) ys.push(y);
    ys.push(yhi - F / 2);
    for (const y of ys) {
      let runs = scanX(main.outline, y);
      for (const h of main.holes) runs = subtract(runs, scanX(h, y));
      for (const [a, b] of runs) out.push({ type: 'joist', world: true, x0: a, x1: b, y0: y - F / 2, y1: y + F / 2, z0, z1, level: 'main', span: 'x' });
    }
    // stair opening: doubled joists along the hole's x-running edges, headers along its y-running edges
    for (const h of main.holes) {
      for (let i = 0; i < h.length; i++) {
        const [xa, ya] = h[i], [xb, yb] = h[(i + 1) % h.length];
        if (Math.abs(ya - yb) < 1e-3) out.push({ type: 'joistHdr', world: true, x0: Math.min(xa, xb), x1: Math.max(xa, xb), y0: ya - (ya > (yhi + ylo) / 2 ? 0 : 0) - F, y1: ya + F, z0, z1, level: 'main' });
        else if (Math.abs(xa - xb) < 1e-3) out.push({ type: 'joistHdr', world: true, x0: xa - F, x1: xa + F, y0: Math.min(ya, yb), y1: Math.max(ya, yb), z0, z1, level: 'main' });
      }
    }
  }
  // loft floor: joists spanning north–south between the north partition and the north wall
  const loft = R.floors.find((f) => f.id === 'floor-loft');
  if (loft) {
    const z1 = (env.loftZ ?? loft.z) - 0.0625, z0 = (env.northCeilH ?? z1 - 1.2);
    const [xlo, xhi] = [Math.min(...loft.outline.map((p) => p[0])), Math.max(...loft.outline.map((p) => p[0]))];
    const xs = []; for (let x = xlo + F / 2; x < xhi; x += OC) xs.push(x); xs.push(xhi - F / 2);
    for (const x of xs) for (const [a, b] of scanY(loft.outline, x)) out.push({ type: 'joist', world: true, x0: x - F / 2, x1: x + F / 2, y0: a, y1: b, z0, z1, level: 'loft', span: 'y' });
    // rim along the open (south) edge of the loft
    const ys = loft.outline.map((p) => p[1]), yS = Math.min(...ys);
    out.push({ type: 'rim', world: true, x0: xlo, x1: xhi, y0: yS, y1: yS + 0.104, z0, z1, level: 'loft' });
  }
}

// ------------------------------------------------------------------ roof
function frameRoof(R, out) {
  const env = R.env, ov = env.overhang, main = R.roof.main, cross = R.roof.cross, step = 0.125;
  const depthV = env.roofThk - 0.06; // vertical depth of the rafter under the sheathing
  const zMain = (x) => main.eave + main.k * (main.half - Math.abs(x - main.ridgeAt));
  const zCross = (y) => cross.eave + cross.k * (cross.half - Math.abs(y - cross.ridgeAt));
  const pushRun = (pts, axis, c) => { // straight pieces of a sampled run (split at the ridge)
    if (pts.length < 2) return;
    let seg = [pts[0]];
    const flush = () => {
      if (seg.length < 2) { seg = []; return; }
      const [u0, z0] = seg[0], [u1, z1] = seg[seg.length - 1];
      // vault (scissor-type) truss: bottom chord follows the sloped ceiling, top chord carries the sheathing,
      // webs zig-zag between them every ~2 ft
      const P = (u, z) => (axis === 'x' ? [u, c, z] : [c, u, z]);
      const chordV = 3.5 / 12 / Math.cos(Math.atan(Math.abs(z1 - z0) / Math.max(1e-3, Math.abs(u1 - u0))));
      const topOff = depthV - chordV;
      out.push({ type: 'chord', world: true, line: [P(u0, z0), P(u1, z1)], w: T, depthV: chordV });
      out.push({ type: 'rafter', world: true, line: [P(u0, z0 + topOff), P(u1, z1 + topOff)], w: T, depthV: chordV });
      const len = Math.abs(u1 - u0), n = Math.max(1, Math.round(len / 2));
      for (let k = 0; k < n; k++) {
        const ua = u0 + (u1 - u0) * k / n, ub = u0 + (u1 - u0) * (k + 1) / n;
        const za = z0 + (z1 - z0) * k / n, zb = z0 + (z1 - z0) * (k + 1) / n;
        const [s0, s1] = k % 2 ? [[ua, za + topOff], [ub, zb + chordV]] : [[ua, za + chordV], [ub, zb + topOff]];
        const cw = Math.max(0.2, Math.abs(s1[0] - s0[0]) / Math.hypot(s1[0] - s0[0], s1[1] - s0[1]));
        out.push({ type: 'web', world: true, line: [P(s0[0], s0[1]), P(s1[0], s1[1])], w: T, depthV: (2.5 / 12) / cw });
      }
      seg = [];
    };
    for (let i = 1; i < pts.length; i++) {
      const pPrev = seg[seg.length - 1] || pts[i - 1];
      if (seg.length >= 2) {
        const s0 = Math.sign(seg[1][1] - seg[0][1]), s1 = Math.sign(pts[i][1] - pPrev[1]);
        if (s0 !== s1 && s1 !== 0) { flush(); seg = [pPrev]; }
      }
      if (!seg.length) seg = [pts[i - 1]];
      seg.push(pts[i]);
    }
    flush();
  };
  // main rafters every 24" along the ridge, only where the main plane is the roof surface
  for (let y = 0; y <= env.L + 1e-6; y += RAFTER_OC) {
    const yy = Math.min(env.L - T / 2, Math.max(T / 2, y));
    let run = [];
    for (let x = -ov; x <= env.W + ov + 1e-6; x += step) {
      const z = zMain(x);
      if (z >= R.roofZ(x, yy) - 1e-3) run.push([x, z]); else { pushRun(run, 'x', yy); run = []; }
    }
    pushRun(run, 'x', yy);
  }
  if (cross) {
    const y0 = cross.ridgeAt - cross.half - env.tExt - ov, y1 = cross.ridgeAt + cross.half + env.tExt + ov;
    for (let x = env.W + ov - T / 2; x >= cross.from; x -= RAFTER_OC) {
      let run = [];
      for (let y = y0; y <= y1 + 1e-6; y += step) {
        const z = zCross(y);
        if (z >= zMain(x) - 1e-3) run.push([y, z]); else { pushRun(run, 'y', x); run = []; }
      }
      pushRun(run, 'y', x);
    }
    // cross ridge from where it meets the main roof out past the gable
    const xMeet = main.ridgeAt + (main.ridge - cross.ridge) / main.k;
    void xMeet; // trusses meet at the peak — no ridge beam
  }
}

// ------------------------------------------------------------------ meshes
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
/** world matrix of a member as a unit box scaled to size */
export function memberMatrix(m, R) {
  if (m.world && m.line) {
    const [a, b] = m.line.map(([x, y, z]) => toThree(x, y, z));
    const dir = b.clone().sub(a), len = dir.length(); dir.normalize();
    // box: X along the member, Y = depth (perpendicular, in the vertical plane), Z = width
    const horiz = new THREE.Vector3(dir.x, 0, dir.z).normalize();
    const side = new THREE.Vector3().crossVectors(horiz, new THREE.Vector3(0, 1, 0)).normalize();
    const up = new THREE.Vector3().crossVectors(side, dir).normalize();
    const cosT = Math.max(0.2, Math.hypot(dir.x, dir.z));
    const depth = m.depthV * cosT;
    const basis = new THREE.Matrix4().makeBasis(dir, up, side);
    _q.setFromRotationMatrix(basis);
    _p.copy(a).add(b).multiplyScalar(0.5).addScaledVector(up, depth / 2);
    return _m.compose(_p, _q, _s.set(len, depth, m.w)).clone();
  }
  if (m.world) {
    const c = toThree((m.x0 + m.x1) / 2, (m.y0 + m.y1) / 2, (m.z0 + m.z1) / 2);
    return _m.compose(c, _q.identity(), _s.set(m.x1 - m.x0, m.z1 - m.z0, m.y1 - m.y0)).clone();
  }
  const w = R.wallById[m.wall], W = wallMatrix(w);
  if (m.sloped) {
    const len = Math.hypot(m.s1 - m.s0, m.z1 - m.z0), ang = Math.atan2(m.z1 - m.z0, m.s1 - m.s0);
    const local = new THREE.Matrix4().compose(new THREE.Vector3((m.s0 + m.s1) / 2, (m.z0 + m.z1) / 2 + m.h / 2, (m.d0 + m.d1) / 2),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), ang), new THREE.Vector3(len, m.h, m.d1 - m.d0));
    return W.clone().multiply(local);
  }
  const local = new THREE.Matrix4().compose(new THREE.Vector3((m.s0 + m.s1) / 2, (m.z0 + m.z1) / 2, (m.d0 + m.d1) / 2),
    _q.identity(), new THREE.Vector3(Math.max(0.01, m.s1 - m.s0), Math.max(0.01, m.z1 - m.z0), Math.max(0.01, m.d1 - m.d0)));
  return W.clone().multiply(local);
}

function buildMeshes(members) {
  const g = new THREE.Group(); g.name = 'framing';
  const byType = new Map();
  for (const m of members) { if (!byType.has(m.type)) byType.set(m.type, []); byType.get(m.type).push(m); }
  const geo = new THREE.BoxGeometry(1, 1, 1);
  for (const [type, list] of byType) {
    const mat = new THREE.MeshStandardMaterial({ color: MEMBER_TYPES[type]?.color ?? 0xd8c090, roughness: 0.85 });
    const im = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((m, i) => im.setMatrixAt(i, m._matrix));
    im.instanceMatrix.needsUpdate = true; im.computeBoundingSphere();
    im.castShadow = true; im.receiveShadow = true;
    im.userData = { kind: 'framing', type, members: list };
    g.add(im);
  }
  return g;
}
