// Parametric property model: expression evaluation + resolution to absolute geometry.
// Pure data in / data out — no rendering code here (shared by the 3D view and the plan generator).

// ---------- Safe arithmetic expression evaluator ----------
// Supports numbers, identifiers (params/derived), + - * /, unary -, parentheses, min(), max(), abs().
const FUNCS = { min: Math.min, max: Math.max, abs: Math.abs };

function tokenize(src) {
  const re = /\s*(?:(\d+\.?\d*|\.\d+)|([A-Za-z_][A-Za-z0-9_]*)|(.))/y;
  const out = [];
  let m;
  re.lastIndex = 0;
  while (re.lastIndex < src.length && (m = re.exec(src))) {
    if (m[1] !== undefined) out.push({ t: 'num', v: parseFloat(m[1]) });
    else if (m[2] !== undefined) out.push({ t: 'id', v: m[2] });
    else if (m[3] !== undefined && m[3].trim()) out.push({ t: 'op', v: m[3] });
  }
  return out;
}

export function evalExpr(expr, env) {
  if (typeof expr === 'number') return expr;
  if (expr === null || expr === undefined) return undefined;
  const toks = tokenize(String(expr));
  let i = 0;
  const peek = () => toks[i];
  const take = (v) => {
    const t = toks[i];
    if (v && (!t || t.v !== v)) throw new Error(`Expected '${v}' in "${expr}"`);
    i++;
    return t;
  };
  function primary() {
    const t = peek();
    if (!t) throw new Error(`Unexpected end of "${expr}"`);
    if (t.t === 'num') { i++; return t.v; }
    if (t.t === 'op' && t.v === '(') { take('('); const v = sum(); take(')'); return v; }
    if (t.t === 'op' && t.v === '-') { take('-'); return -primary(); }
    if (t.t === 'op' && t.v === '+') { take('+'); return primary(); }
    if (t.t === 'id') {
      i++;
      if (FUNCS[t.v] && peek() && peek().v === '(') {
        take('(');
        const args = [sum()];
        while (peek() && peek().v === ',') { take(','); args.push(sum()); }
        take(')');
        return FUNCS[t.v](...args);
      }
      if (!(t.v in env)) throw new Error(`Unknown name "${t.v}" in "${expr}"`);
      return env[t.v];
    }
    throw new Error(`Unexpected '${t.v}' in "${expr}"`);
  }
  function product() {
    let v = primary();
    while (peek() && (peek().v === '*' || peek().v === '/')) {
      const op = take().v;
      const r = primary();
      v = op === '*' ? v * r : v / r;
    }
    return v;
  }
  function sum() {
    let v = product();
    while (peek() && (peek().v === '+' || peek().v === '-')) {
      const op = take().v;
      const r = product();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  }
  const v = sum();
  if (i !== toks.length) throw new Error(`Trailing input in "${expr}"`);
  return v;
}

// ---------- Environment ----------
export function buildEnv(model) {
  const env = {};
  for (const [k, p] of Object.entries(model.params)) env[k] = typeof p === 'object' ? p.value : p;
  for (const [k, e] of Object.entries(model.derived || {})) env[k] = evalExpr(e, env);
  return env;
}

const pt = (p, env) => [evalExpr(p[0], env), evalExpr(p[1], env)];

// ---------- Resolution ----------
export function resolveModel(model) {
  const env = buildEnv(model);
  const E = (x) => evalExpr(x, env);

  // Roof / ceiling height field (interior underside of roof, z relative to main floor)
  const rm = model.roof.main, rc = model.roof.cross;
  const main = { ridgeAt: E(rm.ridgeAt), eave: E(rm.eave), ridge: E(rm.ridge), half: E(rm.halfSpan) };
  main.k = (main.ridge - main.eave) / main.half;
  const cross = rc && { ridgeAt: E(rc.ridgeAt), from: E(rc.from), to: E(rc.to), eave: E(rc.eave), ridge: E(rc.ridge), half: E(rc.halfSpan) };
  if (cross) cross.k = (cross.ridge - cross.eave) / cross.half;
  const ov = env.overhang, tExt = env.tExt;
  function roofZ(x, y) {
    let z = main.eave + main.k * (main.half - Math.abs(x - main.ridgeAt));
    if (cross && x >= cross.from - 1e-6 && Math.abs(y - cross.ridgeAt) <= cross.half + tExt + ov) {
      const zc = cross.eave + cross.k * (cross.half - Math.abs(y - cross.ridgeAt));
      if (zc > z) z = zc;
    }
    return z;
  }

  // Walls
  const walls = model.walls.map((w) => {
    const a = pt(w.start, env), b = pt(w.end, env);
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    const dir = [dx / len, dy / len];
    const normal = [-dir[1], dir[0]];
    const alongX = Math.abs(dir[0]) > Math.abs(dir[1]);
    const t = w.top;
    const top = { type: t.type };
    if (t.type === 'flat') top.h = E(t.h);
    else if (t.type === 'slope') { top.h0 = E(t.h0); top.h1 = E(t.h1); } // straight top from start to end (stair knee walls)
    else {
      Object.assign(top, { eave: E(t.eave), peak: E(t.peak), peakAt: E(t.peakAt), from: E(t.spanFrom), to: E(t.spanTo) });
      top.half = Math.max(top.peakAt - top.from, top.to - top.peakAt);
    }
    const coordAt = (s) => (alongX ? a[0] + dir[0] * s : a[1] + dir[1] * s);
    const sAtCoord = (c) => (alongX ? (c - a[0]) / dir[0] : (c - a[1]) / dir[1]);
    const topAt = (s) => {
      if (top.type === 'flat') return top.h;
      if (top.type === 'slope') return top.h0 + (top.h1 - top.h0) * Math.min(1, Math.max(0, s / len));
      const c = coordAt(s);
      return Math.max(top.eave, top.peak - (top.peak - top.eave) * Math.abs(c - top.peakAt) / top.half);
    };
    // Break-points along the wall where the top profile changes slope
    const breaks = [0, len];
    if (top.type === 'gable') {
      for (const c of [top.peakAt, top.peakAt - top.half, top.peakAt + top.half]) {
        const s = sAtCoord(c);
        if (s > 1e-6 && s < len - 1e-6) breaks.push(s);
      }
    }
    breaks.sort((p, q) => p - q);
    return {
      id: w.id, name: w.name, kind: w.kind, level: w.level, confidence: w.confidence, source: w.source,
      a, b, len, dir, normal, thickness: E(w.thickness), base: E(w.base), top, topAt, breaks, openings: [],
      // sloped stair rail on top of a knee wall: nosing line sits `above` below the wall top, rail top `h` above the nosing
      rail: w.rail ? { h: E(w.rail.h ?? 3), above: E(w.rail.above ?? 0.25) } : null,
    };
  });
  const wallById = Object.fromEntries(walls.map((w) => [w.id, w]));

  // Openings, expressed in wall-local (s, z) coordinates
  const openings = model.openings.map((o) => {
    const w = wallById[o.wall];
    if (!w) throw new Error(`Opening ${o.id}: unknown wall ${o.wall}`);
    const at = E(o.at), width = E(o.width);
    const s0 = at - width / 2, s1 = at + width / 2;
    const z0 = E(o.sill);
    let poly; // polygon in (s, z)
    let z1;
    if (o.shape === 'pentagon') {
      z1 = E(o.head);
      const zs = E(o.shoulder);
      poly = [[s0, z0], [s1, z0], [s1, zs], [at, z1], [s0, zs]];
    } else if (o.shape === 'rake') {
      const gap = E(o.rakeGap ?? 0.9);
      const t0 = w.topAt(s0) - gap, t1 = w.topAt(s1) - gap;
      poly = [[s0, z0], [s1, z0], [s1, t1], [s0, t0]];
      z1 = Math.max(t0, t1);
    } else {
      z1 = E(o.head);
      poly = [[s0, z0], [s1, z0], [s1, z1], [s0, z1]];
    }
    const res = { id: o.id, wall: o.wall, type: o.type, style: o.style, shape: o.shape || 'rect', level: o.level || 'main',
      confidence: o.confidence, source: o.source, units: o.units, mark: o.mark, at, width, s0, s1, z0, z1, poly };
    w.openings.push(res);
    return res;
  });

  // World position of a wall-local point
  const wallPoint = (w, s, off = 0) => [w.a[0] + w.dir[0] * s + w.normal[0] * off, w.a[1] + w.dir[1] * s + w.normal[1] * off];

  const floors = model.floors.map((f) => ({
    id: f.id, level: f.level, z: E(f.z), thickness: E(f.thickness), confidence: f.confidence,
    outline: f.outline.map((p) => pt(p, env)), holes: (f.holes || []).map((h) => h.map((p) => pt(p, env))),
  }));

  const stairs = model.stairs.map((st) => {
    if (st.type === 'spiral') return resolveSpiral(st, E);
    const treads = [];
    for (const fl of st.flights) {
      const s = pt(fl.start, env), width = E(fl.width), base = E(fl.baseZ);
      const n = fl.risers;
      for (let i = 0; i < n - 1; i++) {
        // tread i sits at height base + (i+1)*riser and spans run [i*tread, (i+1)*tread]
        const r0 = i * env.tread, r1 = (i + 1) * env.tread;
        const p0 = [s[0] + fl.dir[0] * r0, s[1] + fl.dir[1] * r0];
        const p1 = [s[0] + fl.dir[0] * r1 + fl.widthDir[0] * width, s[1] + fl.dir[1] * r1 + fl.widthDir[1] * width];
        treads.push({ flight: fl.id, index: i, min: [Math.min(p0[0], p1[0]), Math.min(p0[1], p1[1])], max: [Math.max(p0[0], p1[0]), Math.max(p0[1], p1[1])], z: base + (i + 1) * env.riser, base });
      }
    }
    const landings = (st.landings || []).map((l) => {
      const p0 = pt(l.rect[0], env), p1 = pt(l.rect[1], env);
      return { min: [Math.min(p0[0], p1[0]), Math.min(p0[1], p1[1])], max: [Math.max(p0[0], p1[0]), Math.max(p0[1], p1[1])], z: E(l.z) };
    });
    const flights = st.flights.map((fl) => ({ id: fl.id, start: pt(fl.start, env), dir: fl.dir, widthDir: fl.widthDir, width: E(fl.width), risers: fl.risers, run: (fl.risers - 1) * env.tread }));
    return { id: st.id, name: st.name, confidence: st.confidence, source: st.source, treads, landings, flights };
  });

  const polyArea = (P) => Math.abs(P.reduce((s, p, i) => { const q = P[(i + 1) % P.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
  const rooms = model.rooms.map((r) => {
    const polygon = r.polygon.map((p) => pt(p, env));
    return { id: r.id, name: r.name, level: r.level, confidence: r.confidence, note: r.note, polygon, area: polyArea(polygon),
      ceiling: r.ceiling ? { type: r.ceiling.type, h: r.ceiling.h !== undefined ? E(r.ceiling.h) : undefined } : undefined };
  });

  const site = (model.site || []).map((s) => ({ ...s, polygon: s.polygon.map((p) => pt(p, env)), z: E(s.z),
    stair: s.stair && { ...s.stair, x0: E(s.stair.x0), y0: E(s.stair.y0), width: E(s.stair.width ?? 3.5), landing: E(s.stair.landing ?? s.stair.width ?? 3.5) } }));
  // covered porches / lean-tos: a shed roof hung off one exterior wall, carried on a beam and posts
  const st = model.structure, structure = st && {
    beam: st.beam && { ...st.beam, x: E(st.beam.x), y0: E(st.beam.y0), y1: E(st.beam.y1),
      // explicit column stations (y) when measured; otherwise `columns` evenly spaced along the girder
      columnsAt: st.beam.columnsAt ? st.beam.columnsAt.map(E) : null },
    joists: st.joists,
  };
  const porches = (model.porches || []).map((p) => ({ ...p, x0: E(p.x0), x1: E(p.x1), y0: E(p.y0), y1: E(p.y1), zWall: E(p.zWall),
    floorZ: p.floorZ == null ? null : E(p.floorZ), groundZ: E(p.groundZ ?? 'lowerZ - 0.34') }));

  return { env, params: model.params, meta: model.meta, walls, wallById, openings, floors, stairs, rooms, site, porches, structure, roofZ, roof: { main, cross }, wallPoint };
}

/**
 * Spiral stair: wedge treads around a centre pole, rising counter-clockwise (seen from above) and ending in a
 * quarter-ish landing that faces `topAngle` (degrees, 0 = east, 90 = north). Each tread carries a `poly`
 * (plan outline) plus a bounding box so code written for straight stairs keeps working.
 */
function resolveSpiral(st, E) {
  const c = [E(st.center[0]), E(st.center[1])], r = E(st.radius), rPole = E(st.pole ?? 0.15);
  const base = E(st.baseZ), top = E(st.topZ), n = st.risers, riser = (top - base) / n;
  const sweep = st.sweep ?? 400, land = st.landingSweep ?? 80, topA = st.topAngle ?? 90;
  const d = (sweep - land) / (n - 1);
  const a0 = topA - land / 2 - (n - 1) * d;
  const wedge = (A0, A1) => {
    const pts = [], steps = Math.max(3, Math.ceil((A1 - A0) / 8));
    for (let k = 0; k <= steps; k++) { const a = (A0 + (A1 - A0) * k / steps) * Math.PI / 180; pts.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]); }
    for (let k = steps; k >= 0; k--) { const a = (A0 + (A1 - A0) * k / steps) * Math.PI / 180; pts.push([c[0] + rPole * Math.cos(a), c[1] + rPole * Math.sin(a)]); }
    return pts;
  };
  const bbox = (P) => ({ min: [Math.min(...P.map((p) => p[0])), Math.min(...P.map((p) => p[1]))], max: [Math.max(...P.map((p) => p[0])), Math.max(...P.map((p) => p[1]))] });
  const treads = [];
  for (let i = 0; i < n - 1; i++) {
    const poly = wedge(a0 + i * d, a0 + (i + 1) * d);
    treads.push({ flight: 'spiral', index: i, poly, ...bbox(poly), z: base + (i + 1) * riser, base, thick: 0.15 });
  }
  const lpoly = wedge(topA - land / 2, topA + land / 2);
  treads.push({ flight: 'spiral', index: n - 1, poly: lpoly, ...bbox(lpoly), z: top, base, thick: 0.15, landing: true });
  return { id: st.id, name: st.name, type: 'spiral', confidence: st.confidence, source: st.source, center: c, radius: r, pole: rPole,
    base, top, riser, risers: n, treads, landings: [], flights: [] };
}

// ---------- Formatting helpers ----------
export function ftIn(v, { inchesOnly = false } = {}) {
  const neg = v < 0; v = Math.abs(v);
  let ft = Math.floor(v + 1e-9);
  let inch = Math.round((v - ft) * 12 * 2) / 2; // nearest 1/2"
  if (inch >= 12) { ft += 1; inch -= 12; }
  const s = inchesOnly ? `${Math.round(v * 12)}"` : `${ft}'-${Number.isInteger(inch) ? inch : inch.toFixed(1)}"`;
  return (neg ? '-' : '') + s;
}
