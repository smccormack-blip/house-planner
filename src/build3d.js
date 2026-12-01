// Builds three.js geometry from a resolved model. World: x east, y north, z up (ft).
// three.js: X = east, Y = up, Z = south (Z = -y). Finishes come from materials.js (data-driven).
import * as THREE from '@hp/vendor/three.module.js';
import { finishMaterial, boxUV, flipFaces, DEFAULT_ASSIGNMENTS } from '@hp/src/materials.js';

export const CONF_COLORS = { confirmed: 0xb9c0c8, inferred: 0x8fb3d9, speculative: 0xf0a65a, conflict: 0xe0574f };

export function toThree(x, y, z) { return new THREE.Vector3(x, z, -y); }

export function wallMatrix(w) {
  // local x = along wall (s), local y = up (z), local z = depth toward -normal (z=0 is face A, z=t is face B)
  const [dx, dy] = w.dir, [nx, ny] = w.normal;
  const o = [w.a[0] + nx * w.thickness / 2, w.a[1] + ny * w.thickness / 2];
  const m = new THREE.Matrix4();
  m.set(dx, 0, -nx, o[0], 0, 1, 0, 0, -dy, 0, ny, -o[1], 0, 0, 0, 1);
  return m;
}

function wallShape(w) {
  const sh = new THREE.Shape();
  sh.moveTo(0, w.base);
  sh.lineTo(w.len, w.base);
  for (const s of [...w.breaks].reverse()) sh.lineTo(s, w.topAt(s));
  sh.closePath();
  for (const o of w.openings) {
    const eps = 0.03;
    const poly = o.poly.map(([s, z]) => [Math.min(Math.max(s, eps), w.len - eps), Math.max(z, w.base + eps)]);
    sh.holes.push(new THREE.Path(poly.map(([s, z]) => new THREE.Vector2(s, z))));
  }
  return sh;
}

/** merge user assignments over defaults */
function pointInPolyXY([x, y], poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function resolveFinishes(doc) {
  const a = doc?.materials?.assignments || {};
  const f = structuredClone(DEFAULT_ASSIGNMENTS); f.ceilings = {};
  for (const [k, v] of Object.entries(a)) {
    if (k === 'floors') Object.assign(f.floors, v); else if (k === 'ceilings') f.ceilings = { ...v }; else f[k] = v;
  }
  return f;
}

/** keep only the triangles of one material group (ExtrudeGeometry: 0 = caps, 1 = sides) */
function keepGroup(geo, materialIndex) {
  if (geo.index) geo = geo.toNonIndexed();
  const out = new THREE.BufferGeometry();
  const keep = Array.isArray(materialIndex) ? materialIndex : [materialIndex];
  const ranges = geo.groups.filter((g) => keep.includes(g.materialIndex));
  for (const name of Object.keys(geo.attributes)) {
    const a = geo.attributes[name], n = a.itemSize, arr = [];
    for (const r of ranges) for (let i = r.start; i < r.start + r.count; i++) for (let k = 0; k < n; k++) arr.push(a.array[i * n + k]);
    out.setAttribute(name, new THREE.Float32BufferAttribute(arr, n));
  }
  return out;
}

export function buildScene(R, opts = {}) {
  const env = R.env;
  const doc = opts.doc;
  const F = resolveFinishes(doc);
  const root = new THREE.Group(); root.name = 'property';
  const groups = {};
  const G = (name) => { if (!groups[name]) { groups[name] = new THREE.Group(); groups[name].name = name; root.add(groups[name]); } return groups[name]; };
  const confMats = {};
  const confMat = (c) => confMats[c] || (confMats[c] = new THREE.MeshStandardMaterial({ color: CONF_COLORS[c] ?? CONF_COLORS.inferred, roughness: 0.85, transparent: c === 'speculative', opacity: c === 'speculative' ? 0.8 : 1, side: THREE.DoubleSide }));
  const M = {
    wall: finishMaterial(F.walls), exterior: finishMaterial(F.exterior), ceiling: (room) => finishMaterial(F.ceilings[room] || F.ceiling),
    ceilingBack: finishMaterial(F.ceilings.great || F.ceiling, { side: THREE.BackSide }), ceilingDouble: (room) => finishMaterial(F.ceilings[room] || F.ceiling, { side: THREE.DoubleSide }),
    trim: finishMaterial(F.trim), frame: finishMaterial(F.window), stair: finishMaterial(F.stair), roof: finishMaterial(F.roof), deck: finishMaterial(F.deck),
    floor: (room) => finishMaterial(F.floors[room] || F.floors.great), floorOverlay: (room) => finishMaterial(F.floors[room] || F.floors.great, { polygonOffset: true }),
    glass: new THREE.MeshPhysicalMaterial({ color: 0xffffff, metalness: 0, roughness: 0.03, transparent: true, opacity: 0.14, envMapIntensity: 1.4, side: THREE.DoubleSide, depthWrite: false }),
    door: finishMaterial(F.window), clad: finishMaterial(F.exttrim || DEFAULT_ASSIGNMENTS.exttrim),
  };
  const wallDoc = Object.fromEntries((doc?.walls || []).map((w) => [w.id, w]));
  const faceMat = (w, side) => {
    const ov = wallDoc[w.id]?.finish?.[side];
    if (ov) return finishMaterial(ov);
    if (w.kind === 'exterior' && side === 'B') return M.exterior;
    return M.wall;
  };
  const tag = (mesh, ud, cast = true, receive = true) => { mesh.castShadow = cast; mesh.receiveShadow = receive; mesh.userData = { ...ud, baseMat: mesh.material, confMat: ud.confidence ? confMat(ud.confidence) : undefined }; return mesh; };

  // ---- Walls ----
  const railPosts = new Set(); // shared corner posts between guard runs
  for (const w0 of R.walls) {
    let w = w0;
    if (w0.kind === 'guard' && (wallDoc[w0.id]?.style ?? 'cable-rail') === 'cable-rail') {
      // open railing above the walking surface; anything below it (e.g. the stair-side wall) stays solid
      const railBase = w0.level === 'loft' ? (R.env.loftZ ?? w0.base) : w0.level === 'lower' ? R.env.lowerZ : 0;
      const zb = Math.max(w0.base, railBase), zt = Math.max(...w0.breaks.map((s) => w0.topAt(s)));
      G('interiorWalls').add(buildCableRail(w0, zb, zt, tag, railPosts));
      if (w0.base >= railBase - 0.05) continue;
      w = { ...w0, breaks: [0, w0.len], topAt: () => railBase, openings: [] };
    }
    const wm = wallMatrix(w);
    const shape = wallShape(w);
    const ud = { kind: 'wall', id: w.id, name: w.name, confidence: w.confidence };
    const grp = G(w.kind === 'exterior' ? 'exteriorWalls' : 'interiorWalls');
    // core: only the extruded edges (reveals, tops, ends) are visible; the two big faces are separate meshes
    const core = keepGroup(new THREE.ExtrudeGeometry(shape, { depth: w.thickness, bevelEnabled: false, curveSegments: 1 }), 1);
    core.applyMatrix4(wm);
    grp.add(tag(new THREE.Mesh(core, M.frame), { ...ud, surface: 'window' }));
    for (const side of ['A', 'B']) {
      const g = new THREE.ShapeGeometry(shape);
      if (side === 'A') flipFaces(g); // face A looks toward +normal (local −z)
      g.applyMatrix4(wm.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, side === 'A' ? 0 : w.thickness)));
      const m = tag(new THREE.Mesh(g, faceMat(w, side)), { ...ud, side });
      grp.add(m);
    }
    // window / door detailing in wall-local space
    const det = new THREE.Group(); det.matrixAutoUpdate = false; det.matrix.copy(wm);
    const interiorSides = w.kind === 'exterior' ? ['A'] : w.kind === 'guard' ? [] : ['A', 'B'];
    for (const o of w.openings) buildOpeningDetail(det, w, o, interiorSides, M);
    if (w.kind !== 'guard') buildBaseboards(det, w, interiorSides, R, M);
    det.traverse((m) => { if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; m.userData = { kind: 'detail', wall: w.id, surface: m.material === M.frame ? 'window' : 'trim' }; } });
    G('trim').add(det);
    if (w.rail) { // stair knee wall: cable rail following the stair (same style as the loft / deck rails)
      const RMs = railMaterials(), pt = (s) => [w.a[0] + w.dir[0] * s, w.a[1] + w.dir[1] * s, w.topAt(s) - w.rail.above];
      G('interiorWalls').add(buildSlopedRail(pt(0.15), pt(w.len - 0.15), w.rail.h, RMs, tag, { kind: 'wall', id: w.id, name: w.name, confidence: w.confidence }));
    }
    for (const o of w.openings) if (o.style === 'barn') buildBarnDoor(det, w, o, M);

    // glazing & door leaves
    for (const o of w.openings) {
      if (o.type === 'opening') continue;
      if (o.type === 'door' && !(o.style || '').startsWith('slider') && w.kind !== 'exterior') continue;
      const shp = new THREE.Shape(o.poly.map(([s, z]) => new THREE.Vector2(s, z)));
      const isEntry = o.type === 'door' && !(o.style || '').startsWith('slider');
      if (isEntry && o.style === 'french') {
        // pair of full-lite hinged leaves (white), meeting at the centre
        const white = finishMaterial({ id: 'frame-white' });
        const mid = (o.s0 + o.s1) / 2;
        for (const [a, b] of [[o.s0, mid], [mid, o.s1]]) {
          const leaf = new THREE.Shape([[a, o.z0], [b, o.z0], [b, o.z1], [a, o.z1]].map(([s, z]) => new THREE.Vector2(s, z)));
          const lite = [[a + 0.33, o.z0 + 0.75], [b - 0.33, o.z0 + 0.75], [b - 0.33, o.z1 - 0.33], [a + 0.33, o.z1 - 0.33]];
          leaf.holes.push(new THREE.Path(lite.map(([s, z]) => new THREE.Vector2(s, z))));
          const slab = new THREE.ExtrudeGeometry(leaf, { depth: 0.15, bevelEnabled: false });
          slab.applyMatrix4(wm.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, w.thickness * 0.6)));
          G('glazing').add(tag(new THREE.Mesh(boxUV(slab), white), { kind: 'opening', id: o.id, confidence: o.confidence }));
          const lg = new THREE.ShapeGeometry(new THREE.Shape(lite.map(([s, z]) => new THREE.Vector2(s, z))));
          lg.applyMatrix4(wm.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, w.thickness * 0.6 + 0.075)));
          G('glazing').add(tag(new THREE.Mesh(lg, M.glass), { kind: 'opening', id: o.id }, false, false));
        }
        continue;
      }
      if (isEntry) {
        // door slab with an upper glass lite (half-lite entry door)
        const lite = [[o.s0 + 0.45, o.z0 + (o.z1 - o.z0) * 0.48], [o.s1 - 0.45, o.z0 + (o.z1 - o.z0) * 0.48], [o.s1 - 0.45, o.z1 - 0.45], [o.s0 + 0.45, o.z1 - 0.45]];
        shp.holes.push(new THREE.Path(lite.map(([s, z]) => new THREE.Vector2(s, z))));
        const slab = new THREE.ExtrudeGeometry(shp, { depth: 0.15, bevelEnabled: false });
        slab.applyMatrix4(wm.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, w.thickness * 0.6)));
        G('glazing').add(tag(new THREE.Mesh(boxUV(slab), w.kind === 'exterior' ? M.clad : M.door), { kind: 'opening', id: o.id, confidence: o.confidence }));
        const lg = new THREE.ShapeGeometry(new THREE.Shape(lite.map(([s, z]) => new THREE.Vector2(s, z))));
        lg.applyMatrix4(wm.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, w.thickness * 0.6 + 0.075)));
        G('glazing').add(tag(new THREE.Mesh(lg, M.glass), { kind: 'opening', id: o.id }, false, false));
        continue;
      }
      const g = new THREE.ShapeGeometry(shp);
      g.applyMatrix4(wm.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, w.thickness * 0.5)));
      G('glazing').add(tag(new THREE.Mesh(g, M.glass), { kind: 'opening', id: o.id, confidence: o.confidence }, false, false));
    }
  }

  // ---- Floors ----
  for (const f of R.floors) {
    const sh = new THREE.Shape(f.outline.map(([x, y]) => new THREE.Vector2(x, y)));
    for (const h of f.holes) sh.holes.push(new THREE.Path(h.map(([x, y]) => new THREE.Vector2(x, y))));
    const geo = new THREE.ExtrudeGeometry(sh, { depth: f.thickness, bevelEnabled: false });
    geo.applyMatrix4(new THREE.Matrix4().set(1, 0, 0, 0, 0, 0, 1, f.z - f.thickness, 0, -1, 0, 0, 0, 0, 0, 1));
    geo.computeVertexNormals();
    const room = f.level === 'lower' ? 'entry' : 'great';
    const grp = f.level === 'lower' ? 'lowerLevel' : 'mainFloor'; // the loft deck travels with the main floor
    // single-material meshes only (the path tracer mis-assigns multi-material meshes)
    G(grp).add(tag(new THREE.Mesh(keepGroup(geo, 0), M.floor(room)), { kind: 'floor', id: f.id, confidence: f.confidence }));
    G(grp).add(tag(new THREE.Mesh(keepGroup(geo, 1), M.trim), { kind: 'floor', id: f.id, confidence: f.confidence }));
    if (f.level === 'main') {
      // drywall ceiling for the level below (under the main-floor structure)
      const cg = new THREE.ShapeGeometry(sh); cg.rotateX(-Math.PI / 2); flipFaces(cg); cg.translate(0, f.z - f.thickness - 0.005, 0);
      G('ceilings').add(tag(new THREE.Mesh(cg, M.ceiling('entry')), { kind: 'ceiling', id: 'lower-ceiling', room: 'entry' }, false, true));
    }
  }
  // per-room floor finishes: a finish skin on each room's floor surface (great room uses the slab surface itself)
  for (const r of R.rooms) {
    if (r.id === 'great') continue;
    const c = r.polygon.reduce((a, p) => [a[0] + p[0] / r.polygon.length, a[1] + p[1] / r.polygon.length], [0, 0]);
    const under = R.floors.filter((f) => f.level === r.level && pointInPolyXY(c, f.outline));
    const z = under.length ? Math.max(...under.map((f) => f.z)) : r.level === 'lower' ? R.env.lowerZ : r.level === 'loft' ? R.env.loftZ : 0;
    const g = new THREE.ShapeGeometry(new THREE.Shape(r.polygon.map(([x, y]) => new THREE.Vector2(x, y)))); g.rotateX(-Math.PI / 2); g.translate(0, z + 0.004, 0);
    G(r.level === 'lower' ? 'lowerLevel' : 'mainFloor').add(tag(new THREE.Mesh(g, M.floorOverlay(r.id)), { kind: 'floor', id: 'finish-' + r.id, room: r.id }, false, true));
  }

  // ---- Stairs: oak treads, painted risers & stringers ----
  for (const st of R.stairs) {
    const add = (min, max, z0, z1) => {
      const g = boxUV(new THREE.BoxGeometry(max[0] - min[0], z1 - z0, max[1] - min[1]));
      const p = toThree((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (z0 + z1) / 2);
      for (const [idx, mat] of [[2, M.stair], [[0, 1, 3, 4, 5], M.trim]]) { // oak tread on top, painted risers/stringers
        const m = new THREE.Mesh(keepGroup(g, idx), mat); m.position.copy(p);
        G('stairs').add(tag(m, { kind: 'stair', id: st.id, confidence: st.confidence }));
      }
    };
    if (st.type === 'spiral') { buildSpiral(st, G, tag, M); continue; }
    for (const t of st.treads) add(t.min, t.max, t.base, t.z);
    for (const l of st.landings) add(l.min, l.max, env.lowerZ, l.z);
  }

  // ---- Flat ceilings (north rooms) ----
  for (const r of R.rooms.filter((r) => r.ceiling && r.ceiling.type === 'flat')) {
    const geo = new THREE.ShapeGeometry(new THREE.Shape(r.polygon.map(([x, y]) => new THREE.Vector2(x, y))));
    geo.rotateX(-Math.PI / 2); flipFaces(geo); geo.translate(0, r.ceiling.h, 0);
    G('ceilings').add(tag(new THREE.Mesh(geo, M.ceilingDouble(r.id)), { kind: 'ceiling', id: r.id, room: r.id, confidence: r.confidence }, true, true));
  }

  // ---- Roof (height field; underside = vaulted ceiling) ----
  G('roof').add(buildRoof(R, M));

  // ---- Site ----
  for (const s of R.site) {
    const geo = new THREE.ExtrudeGeometry(new THREE.Shape(s.polygon.map(([x, y]) => new THREE.Vector2(x, y))), { depth: 0.2, bevelEnabled: false });
    geo.applyMatrix4(new THREE.Matrix4().set(1, 0, 0, 0, 0, 0, 1, s.z - 0.2, 0, -1, 0, 0, 0, 0, 0, 1));
    G('site').add(tag(new THREE.Mesh(geo, M.deck), { kind: 'site', id: s.id, confidence: s.confidence }, true, true));
    if (s.z > R.env.lowerZ + 1) { // raised deck: beam + posts to grade, rim joist, guard with surface-mounted posts
      G('porches').add(buildDeckSupports(s, R, tag));
      if (s.guard !== false) G('porches').add(buildDeckGuard(s, R, tag));
      if (s.stair) G('porches').add(buildDeckStair(s, R, M, tag));
    }
  }

  // ---- First-floor girder + steel columns ----
  if (R.structure?.beam) {
    const bm = R.structure.beam, zt = -R.env.floorThk, zb = zt - bm.depth;
    const wood = finishMaterial({ id: 'wood-fir', color: '#d9b77e' }), steel = new THREE.MeshStandardMaterial({ color: 0x5b2a26, roughness: 0.5, metalness: 0.4 });
    const ud = { kind: 'structure', id: 'girder', name: bm.name, confidence: bm.confidence };
    const g = new THREE.Mesh(boxUV(new THREE.BoxGeometry(bm.width, bm.depth, bm.y1 - bm.y0)), wood);
    g.position.copy(toThree(bm.x, (bm.y0 + bm.y1) / 2, (zt + zb) / 2)); G('lowerLevel').add(tag(g, ud));
    const ys = bm.columnsAt?.length ? bm.columnsAt : Array.from({ length: bm.columns || 3 }, (_, k) => bm.y0 + (bm.y1 - bm.y0) * (k + 1) / ((bm.columns || 3) + 1));
    for (let i = 1; i <= ys.length; i++) {
      const y = ys[i - 1];
      const c = new THREE.Mesh(new THREE.CylinderGeometry(0.146, 0.146, zb - R.env.lowerZ, 16), steel);
      c.position.copy(toThree(bm.x, y, (zb + R.env.lowerZ) / 2)); G('lowerLevel').add(tag(c, { ...ud, id: 'column-' + i, name: 'Steel column' }));
    }
  }

  // ---- Covered porch / lean-to roofs ----
  for (const p of R.porches || []) G('porches').add(buildPorch(p, R, M, tag));

  // ---- Corner boards (exterior trim) ----
  {
    const W = R.env.W, L = R.env.L, z0 = R.env.lowerZ - 0.34, z1 = R.env.plateH, cb = 0.46;
    for (const [x, y] of [[0, 0], [W, 0], [W, L], [0, L]]) {
      const m = new THREE.Mesh(boxUV(new THREE.BoxGeometry(cb, z1 - z0, cb)), M.clad);
      m.position.copy(toThree(x + (x ? 1 : -1) * (cb / 2 - 0.16), y + (y ? 1 : -1) * (cb / 2 - 0.16), (z0 + z1) / 2));
      m.castShadow = m.receiveShadow = true; m.userData = { kind: 'detail', surface: 'exttrim' }; G('trim').add(m);
    }
  }
  return { root, groups };
}

// ------------------------------------------------------------------ openings: sash, mullions, casing, stool
function edgeBox(parent, a, b, width, depth, zc, offsetSign, material, extend = 0) {
  // a box lying along edge a→b in wall-local (s,z) plane, `width` across the edge, `depth` in local z, centred at depth zc
  const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
  if (len < 0.05) return;
  const nx = -dz / len, nz = dx / len; // left normal (toward polygon interior for CCW polys)
  const g = boxUV(new THREE.BoxGeometry(len + extend * 2, width, depth));
  const m = new THREE.Mesh(g, material);
  m.position.set((a[0] + b[0]) / 2 + nx * width / 2 * offsetSign, (a[1] + b[1]) / 2 + nz * width / 2 * offsetSign, zc);
  m.rotation.z = Math.atan2(dz, dx);
  parent.add(m);
}

// ------------------------------------------------------------------ cable-rail guard (per drawings A8–A11)
// Stained square wood posts, a weathered grey-brown rail board under a flat black cap, and black horizontal
// rods between the posts. Seven rods keep every gap under 4" (the guard opening limit) on a 36" rail.
const RAIL = { post: 0.29, capT: 0.125, capW: 0.46, board: 0.46, boardT: 0.125, rods: 7, rodR: 0.022, maxBay: 4.0 };
let railMats;
function railMaterials() {
  return railMats ||= {
    post: finishMaterial({ id: 'wood-fir', color: '#d08a4e' }),
    board: finishMaterial({ id: 'oak-light', color: '#8e877f' }),
    cap: new THREE.MeshStandardMaterial({ color: 0x2a2a2a, roughness: 0.55, metalness: 0.1 }),
    rod: new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.35, metalness: 0.7 }),
  };
}
function buildCableRail(w, zb, zt, tag, placed, opts = {}) {
  const M = railMaterials(), g = new THREE.Group(); g.matrixAutoUpdate = false; g.matrix.copy(wallMatrix(w));
  const zc = w.thickness / 2, L = w.len, ud = { kind: opts.kind || 'wall', id: w.id, name: w.name, confidence: w.confidence };
  // surfaceMount: posts sit outboard of the edge line (local -z = outside) and run down over the rim joist;
  // the rail board and rods sit on the inside faces of the posts, the cap spans both.
  const sm = opts.surfaceMount, zPost = sm ? zc - RAIL.post / 2 : zc, zRail = sm ? zc + RAIL.boardT / 2 : zc;
  const capW = sm ? RAIL.post + RAIL.boardT + 0.12 : RAIL.capW, zCap = sm ? zc + (RAIL.boardT - RAIL.post) / 2 : zc;
  const postFoot = sm ? zb - (sm.drop ?? 1.0) : zb;
  const box = (sx, sy, sz, x, y, mat, z = zRail) => { const m = new THREE.Mesh(boxUV(new THREE.BoxGeometry(sx, sy, sz)), mat); m.position.set(x, y, z); g.add(tag(m, ud)); return m; };
  // raked guard (top follows a sloped ceiling down to a wall): w.top.type === 'slope' gives the top line per s
  const raked = w.top?.type === 'slope', ztAt = (s) => (raked ? w.topAt(s) : zt);
  const capY = zt - RAIL.capT / 2, boardY = zt - RAIL.capT - RAIL.board / 2, postTop = zt - RAIL.capT;
  // posts at both ends + evenly spaced, bays no wider than maxBay
  const s0 = RAIL.post / 2, s1 = L - RAIL.post / 2, bays = Math.max(1, Math.ceil((s1 - s0) / RAIL.maxBay));
  for (let i = 0; i <= bays; i++) {
    const s = s0 + (s1 - s0) * i / bays;
    const key = [w.a[0] + w.dir[0] * s, w.a[1] + w.dir[1] * s, zb].map((v) => v.toFixed(1)).join();
    if (placed.has(key)) continue; placed.add(key);
    const pt = ztAt(s) - RAIL.capT;
    if (pt - postFoot > 0.05) box(RAIL.post, pt - postFoot, RAIL.post, s, (postFoot + pt) / 2, M.post, zPost);
  }
  if (raked) {
    // cap + board follow the slope; rods stay level and stop where they meet the board
    const z0 = ztAt(0), z1 = ztAt(L), ang = Math.atan2(z1 - z0, L), Lc = Math.hypot(L, z1 - z0), k = 1 / Math.cos(ang);
    const sl = (h, d, dy, mat, zz) => { const m = box(Lc + 0.06, h, d, L / 2, (z0 + z1) / 2 + dy * k, mat, zz); m.rotation.z = ang; };
    sl(RAIL.capT, capW, -RAIL.capT / 2, M.cap, zCap);
    sl(RAIL.board, RAIL.boardT, -RAIL.capT - RAIL.board / 2, M.board, zRail);
    const under = RAIL.capT + RAIL.board + 0.25, rodBot = zb + 0.3, rodTop = Math.max(z0, z1) - under;
    for (let i = 0; i < RAIL.rods; i++) {
      const h = rodBot + (rodTop - rodBot) * i / (RAIL.rods - 1);
      // s-range where the board's underside clears this rod
      const sAt = (zz) => (Math.abs(z1 - z0) < 1e-6 ? null : (zz - z0) / (z1 - z0) * L);
      let a = s0, b = s1; const sc = sAt(h + under);
      if (sc !== null) { if (z1 > z0) a = Math.max(a, sc); else b = Math.min(b, sc); }
      if (b - a < 0.15) continue;
      const geo = new THREE.CylinderGeometry(RAIL.rodR, RAIL.rodR, b - a, 8); geo.rotateZ(Math.PI / 2);
      const m = new THREE.Mesh(geo, M.rod); m.position.set((a + b) / 2, h, zRail); g.add(tag(m, ud, true, false));
    }
    g.updateMatrixWorld(true);
    return g;
  }
  box(L + 0.06, RAIL.capT, capW, L / 2, capY, M.cap, zCap);
  box(L, RAIL.board, RAIL.boardT, L / 2, boardY, M.board);
  const rodTop = boardY - RAIL.board / 2 - 0.25, rodBot = zb + 0.3;
  const rodGeo = new THREE.CylinderGeometry(RAIL.rodR, RAIL.rodR, s1 - s0, 8); rodGeo.rotateZ(Math.PI / 2);
  for (let i = 0; i < RAIL.rods; i++) {
    const m = new THREE.Mesh(rodGeo, M.rod); m.position.set((s0 + s1) / 2, rodBot + (rodTop - rodBot) * i / (RAIL.rods - 1), zRail);
    g.add(tag(m, ud, true, false));
  }
  g.updateMatrixWorld(true);
  return g;
}

// ------------------------------------------------------------------ porches & lean-tos
// A shed roof hung off one exterior wall: ledger at zWall on the wall, sloping away at `pitch`:12 onto a
// doubled beam on posts. Standing-seam top, pine T&G ceiling underneath, black fascia; optional deck floor.
let porchMats;
function porchMaterials() {
  return porchMats ||= {
    post: finishMaterial({ id: 'wood-fir', color: '#e6c48b' }),     // rough-sawn / PT pine posts + beams
    ceiling: finishMaterial({ id: 'pine-paneling' }, { side: THREE.DoubleSide }),
  };
}
function buildPorch(p, R, M, tag) {
  const PM = porchMaterials(), g = new THREE.Group(); g.name = p.id;
  const ud = { kind: 'porch', id: p.id, name: p.name, confidence: p.confidence };
  const side = p.wall || 'S';
  // local frame: X along the wall, Z outward from the wall, Y up (three units, origin on the wall line at zWall)
  let span, D, anchor, phi;
  if (side === 'S') { span = p.x1 - p.x0; D = p.y1 - p.y0; anchor = toThree((p.x0 + p.x1) / 2, p.y1, p.zWall); phi = 0; }
  else if (side === 'N') { span = p.x1 - p.x0; D = p.y1 - p.y0; anchor = toThree((p.x0 + p.x1) / 2, p.y0, p.zWall); phi = Math.PI; }
  else if (side === 'W') { span = p.y1 - p.y0; D = p.x1 - p.x0; anchor = toThree(p.x1, (p.y0 + p.y1) / 2, p.zWall); phi = -Math.PI / 2; }
  else { span = p.y1 - p.y0; D = p.x1 - p.x0; anchor = toThree(p.x0, (p.y0 + p.y1) / 2, p.zWall); phi = Math.PI / 2; }
  g.position.copy(anchor); g.rotation.set(0, phi, 0);
  const slope = (p.pitch ?? 3) / 12, theta = Math.atan(slope), oh = p.overhang ?? 0.75, endOH = p.endOverhang ?? 0.5;
  const thk = 0.45, beamH = 0.75, beamW = 0.29, post = p.postSize ?? 0.46, inset = 0.5;
  const run = D + oh, slopeLen = run / Math.cos(theta);
  // roof slab (top = roof finish, underside = pine ceiling, edges = black fascia)
  const tilt = new THREE.Group(); tilt.rotation.x = theta; g.add(tilt);
  const roofGeo = boxUV(new THREE.BoxGeometry(span + endOH * 2, thk, slopeLen));
  const roof = new THREE.Mesh(roofGeo, [M.clad, M.clad, M.roof, PM.ceiling, M.clad, M.clad]);
  roof.position.set(0, -thk / 2, slopeLen / 2); tilt.add(tag(roof, ud));
  // beam + posts
  const dBeam = D - inset, beamTop = -slope * dBeam - thk / Math.cos(theta), beamBot = beamTop - beamH;
  const box = (sx, sy, sz, x, y, z, mat) => { const m = new THREE.Mesh(boxUV(new THREE.BoxGeometry(sx, sy, sz)), mat); m.position.set(x, y, z); g.add(tag(m, ud)); return m; };
  box(span + endOH * 2 - 0.2, beamH, beamW, 0, (beamTop + beamBot) / 2, dBeam, PM.post);
  const footY = (p.floorZ ?? p.groundZ) - p.zWall, nPosts = Math.max(2, p.posts ?? Math.ceil(span / 8) + 1);
  for (let i = 0; i < nPosts; i++) {
    const x = -span / 2 + post / 2 + (span - post) * i / (nPosts - 1);
    box(post, beamBot - footY, post, x, (beamBot + footY) / 2, dBeam, PM.post);
  }
  // floor (porch deck) if any
  if (p.floorZ != null) {
    const fy = p.floorZ - p.zWall;
    const f = box(span, 0.25, D, 0, fy - 0.125, D / 2, M.deck); f.userData = { ...ud, kind: 'site' };
    box(span, Math.max(0.1, fy - (p.groundZ - p.zWall) - 0.25), 0.12, 0, (fy - 0.25 + p.groundZ - p.zWall) / 2, D - 0.06, PM.post); // rim board
  }
  g.traverse((m) => { if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; } });
  return g;
}
// beam + posts under a raised deck, along polygon edges that don't touch the house
function buildDeckSupports(s, R, tag) {
  const PM = porchMaterials(), g = new THREE.Group(), W = R.env.W, L = R.env.L, eps = 0.3;
  const onHouse = ([x, y]) => x > -eps && x < W + eps && y > -eps && y < L + eps;
  const zTop = s.z - 0.2, beamH = 0.75, zG = R.env.lowerZ - 0.34, post = 0.46;
  const P = s.polygon, ud = { kind: 'porch', id: s.id + '-supports', name: 'Deck posts', confidence: s.confidence };
  for (let i = 0; i < P.length; i++) {
    const a = P[i], b = P[(i + 1) % P.length];
    if (onHouse(a) || onHouse(b)) continue;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.ceil(len / 8);
    const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len, cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2;
    // inset the beam line half a post toward the polygon centre
    const nx = -uy, ny = ux, inward = 1; const bx = cx + nx * post / 2 * inward - ux * 0, by = cy + ny * post / 2 * inward;
    const beam = new THREE.Mesh(boxUV(new THREE.BoxGeometry(len, beamH, 0.29)), PM.post);
    beam.position.copy(toThree(bx, by, zTop - beamH / 2)); beam.rotation.y = Math.atan2(uy, ux); g.add(tag(beam, ud));
    for (let k = 0; k <= n; k++) {
      const t = Math.min(len - post / 2, Math.max(post / 2, len * k / n));
      const m = new THREE.Mesh(boxUV(new THREE.BoxGeometry(post, zTop - beamH - zG, post)), PM.post);
      m.position.copy(toThree(a[0] + ux * t + nx * post / 2, a[1] + uy * t + ny * post / 2, (zTop - beamH + zG) / 2)); g.add(tag(m, ud));
    }
  }
  g.traverse((m) => { if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; } });
  return g;
}

function buildDeckGuard(s, R, tag) {
  const PM = porchMaterials(), g = new THREE.Group(), W = R.env.W, L = R.env.L, eps = 0.3, rimH = 0.95, rimT = 0.125;
  const onHouse = ([x, y]) => x > -eps && x < W + eps && y > -eps && y < L + eps;
  const P = s.polygon, placed = new Set(), area = P.reduce((a, p, i) => { const q = P[(i + 1) % P.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0);
  for (let i = 0; i < P.length; i++) {
    const a = P[i], b = P[(i + 1) % P.length];
    if (onHouse(a) && onHouse(b)) continue; // edge against the house wall
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (len < 0.5) continue;
    const dir = [(b[0] - a[0]) / len, (b[1] - a[1]) / len], out = area > 0 ? [dir[1], -dir[0]] : [-dir[1], dir[0]];
    // leave a gap where the stair leaves the deck
    let pieces = [[0, len]];
    if (s.stair) {
      const st = s.stair, gx = [st.x0, st.y0], gy = [st.x0 + st.gapDir[0] * st.width, st.y0 + st.gapDir[1] * st.width];
      const proj = (p) => [(p[0] - a[0]) * dir[0] + (p[1] - a[1]) * dir[1], Math.abs((p[0] - a[0]) * -dir[1] + (p[1] - a[1]) * dir[0])];
      const [t0, o0] = proj(gx), [t1, o1] = proj(gy);
      if (o0 < 0.2 && o1 < 0.2) pieces = [[0, Math.min(t0, t1)], [Math.max(t0, t1), len]].filter(([u, v]) => v - u > 0.4);
    }
    for (const [u, v] of pieces) {
      const pa = [a[0] + dir[0] * u, a[1] + dir[1] * u], pb = [a[0] + dir[0] * v, a[1] + dir[1] * v];
      // pseudo-wall straddling the deck edge: face A (local z=0) on the outside
      const w = { id: s.id + '-guard-' + i + '-' + u.toFixed(1), name: 'Deck guard', confidence: s.confidence, a: pa, b: pb, dir, normal: out, len: v - u, thickness: 0 };
      g.add(buildCableRail(w, s.z, s.z + 3.0, tag, placed, { surfaceMount: { drop: rimH }, kind: 'porch' }));
    }
    // rim joist the posts bolt to
    const rim = new THREE.Mesh(boxUV(new THREE.BoxGeometry(len, rimH, rimT)), PM.post);
    rim.position.copy(toThree((a[0] + b[0]) / 2 - out[0] * rimT / 2, (a[1] + b[1]) / 2 - out[1] * rimT / 2, s.z - rimH / 2));
    rim.rotation.y = Math.atan2(dir[1], dir[0]); rim.castShadow = rim.receiveShadow = true; g.add(tag(rim, { kind: 'porch', id: s.id, name: 'Deck rim', confidence: s.confidence }));
  }
  return g;
}

// ------------------------------------------------------------------ deck stair (two flights + landing)
// Leaves the deck along `dir` (unit vector), lands, then turns 90° (left or right as you walk down) to grade.
function buildDeckStair(s, R, M, tag) {
  const st = s.stair, g = new THREE.Group(), PM = porchMaterials(), RM = railMaterials();
  const ud = { kind: 'porch', id: s.id + '-stair', name: 'Deck stair', confidence: st.confidence || 'speculative' };
  const zTop = s.z, zG = R.env.lowerZ - 0.34, rise = zTop - zG;
  const n = Math.ceil(rise / (7.75 / 12)), r = rise / n, tread = 10 / 12, W = st.width;
  const n1 = st.flight1 ?? Math.floor(n / 2), n2 = n - n1;
  const d1 = st.dir, left = st.turn !== 'right';
  const d2 = left ? [-d1[1], d1[0]] : [d1[1], -d1[0]];          // direction of the second flight (walking down)
  const across1 = [-d2[0], -d2[1]];                                // flight 1 width runs away from flight 2's side
  // flight 1 footprint starts at the deck edge: corner p0 is on the flight-2 side
  const p0 = [st.x0, st.y0];
  const P = (o, u, v) => [o[0] + d1[0] * u + across1[0] * v, o[1] + d1[1] * u + across1[1] * v];
  const box = (sx, sy, sz, x, y, z, mat, rotZ = 0) => { const m = new THREE.Mesh(boxUV(new THREE.BoxGeometry(sx, sy, sz)), mat); m.position.copy(toThree(x, y, z)); m.rotation.y = rotZ; m.castShadow = m.receiveShadow = true; g.add(tag(m, ud)); return m; };
  const ang = (d) => Math.atan2(d[1], d[0]);
  // flight 1: treads going away from the deck
  const run1 = (n1 - 1) * tread, zL = zTop - n1 * r;
  for (let i = 1; i < n1; i++) { const c = P(p0, (i - 0.5) * tread, W / 2); box(tread + 0.08, 0.1, W, c[0], c[1], zTop - i * r - 0.05, M.deck, ang(d1)); }
  // landing
  const Lc = P(p0, run1 + st.landing / 2, W / 2);
  box(st.landing, 0.25, W, Lc[0], Lc[1], zL - 0.125, M.deck, ang(d1));
  for (const [u, v] of [[run1 + 0.25, 0.25], [run1 + st.landing - 0.25, 0.25], [run1 + 0.25, W - 0.25], [run1 + st.landing - 0.25, W - 0.25]]) {
    const c = P(p0, u, v); box(0.46, zL - 0.25 - zG, 0.46, c[0], c[1], (zL - 0.25 + zG) / 2, PM.post, ang(d1));
  }
  // flight 2: leaves the landing's flight-2 side, heading d2
  const q0 = P(p0, run1, 0); // landing corner on the flight-2 side, nearest the deck
  const Q = (u, v) => [q0[0] + d2[0] * u + d1[0] * v, q0[1] + d2[1] * u + d1[1] * v];
  const run2 = (n2 - 1) * tread;
  for (let i = 1; i < n2; i++) { const c = Q((i - 0.5) * tread, st.landing / 2); box(tread + 0.08, 0.1, st.landing, c[0], c[1], zL - i * r - 0.05, M.deck, ang(d2)); }
  // stringers (3 per flight)
  const stringer = (a, b) => { // a/b: [x,y,z] nosing line points
    const A = toThree(...a), B = toThree(...b), dir = B.clone().sub(A), len = dir.length();
    const m = new THREE.Mesh(boxUV(new THREE.BoxGeometry(len, 0.77, 0.125)), PM.post);
    m.position.copy(A.clone().add(B).multiplyScalar(0.5)).add(new THREE.Vector3(0, -0.45, 0));
    m.quaternion.setFromRotationMatrix(new THREE.Matrix4().lookAt(new THREE.Vector3(), dir.clone().normalize(), new THREE.Vector3(0, 1, 0))).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2));
    m.castShadow = m.receiveShadow = true; g.add(tag(m, ud));
  };
  for (const v of [0.06, W / 2, W - 0.06]) { const a = P(p0, 0, v), b = P(p0, run1, v); stringer([...a, zTop], [...b, zL]); }
  for (const v of [0.06, st.landing / 2, st.landing - 0.06]) { const a = Q(0, v), b = Q(run2 + tread, v); stringer([...a, zL], [...b, zG + 0.1]); }
  // guards: sloped rails on both sides of each flight, level rails on the landing's open sides
  const H = 3.0;
  const sloped = (a, b) => g.add(buildSlopedRail(a, b, H, RM, tag, ud));
  sloped([...P(p0, 0, 0), zTop], [...P(p0, run1, 0), zL]);
  sloped([...P(p0, 0, W), zTop], [...P(p0, run1, W), zL]);
  sloped([...Q(0, st.landing), zL], [...Q(run2, st.landing), zG + r]);
  sloped([...Q(0, 0), zL], [...Q(run2, 0), zG + r]);
  // landing: far side (beyond flight 1) and the outer side
  const placed = new Set();
  const levelRail = (pa, pb) => {
    const len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]); if (len < 0.4) return;
    const dir = [(pb[0] - pa[0]) / len, (pb[1] - pa[1]) / len];
    g.add(buildCableRail({ id: ud.id + '-landing', name: 'Landing guard', confidence: ud.confidence, a: pa, b: pb, dir, normal: [-dir[1], dir[0]], len, thickness: 0 }, zL, zL + H, tag, placed, { kind: 'porch' }));
  };
  levelRail(P(p0, run1 + st.landing, 0), P(p0, run1 + st.landing, W));
  levelRail(P(p0, run1, W), P(p0, run1 + st.landing, W));
  g.userData.stairInfo = { risers: n, riser: r, tread, flight1: n1, flight2: n2 };
  return g;
}
// sliding barn door: slab hung on face B (or A), parked beside the opening on the `slide` side; black flat-bar track above
function buildBarnDoor(parent, w, o, M) {
  const RM = railMaterials(), face = o.face === 'A' ? -0.1 : w.thickness + 0.1, sgn = (o.slide ?? -1) < 0 ? -1 : 1;
  const dw = o.width + 0.25, dh = o.z1 - o.z0 + 0.12, park = sgn < 0 ? o.s0 + 0.08 - dw / 2 : o.s1 - 0.08 + dw / 2;
  const slab = new THREE.Mesh(boxUV(new THREE.BoxGeometry(dw, dh, 0.14)), M.door);
  slab.position.set(park, o.z0 + 0.04 + dh / 2, face); parent.add(slab);
  for (const k of [-1, 1]) { // plank grooves + Z brace read as a barn door
    const b = new THREE.Mesh(boxUV(new THREE.BoxGeometry(dw * 0.9, 0.25, 0.03)), M.trim); b.position.set(park, o.z0 + dh / 2 + k * dh * 0.36, face + Math.sign(face) * 0.08); parent.add(b);
  }
  const tl = o.width * 2 + 0.6, track = new THREE.Mesh(boxUV(new THREE.BoxGeometry(tl, 0.12, 0.03)), RM.rod);
  track.position.set(sgn < 0 ? o.s1 + 0.15 - tl / 2 : o.s0 - 0.15 + tl / 2, o.z0 + dh + 0.12, face + Math.sign(face) * 0.04); parent.add(track);
}
function buildSlopedRail(a, b, H, RM, tag, ud) {
  // a, b: [x,y,z] points on the nosing line; rail top H above it (measured vertically)
  const g = new THREE.Group(), A = toThree(...a), B = toThree(...b);
  const post = (p, top) => { const m = new THREE.Mesh(boxUV(new THREE.BoxGeometry(RAIL.post, top, RAIL.post)), RM.post); m.position.copy(p).add(new THREE.Vector3(0, top / 2 - 0.9, 0)); m.castShadow = true; g.add(tag(m, ud)); };
  post(A, H + 0.9 - RAIL.capT); post(B, H + 0.9 - RAIL.capT);
  const dir = B.clone().sub(A), len = dir.length(), q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(new THREE.Vector3(), dir.clone().normalize(), new THREE.Vector3(0, 1, 0))).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2));
  const piece = (h, w, dy, mat) => { const m = new THREE.Mesh(boxUV(new THREE.BoxGeometry(len, h, w)), mat); m.quaternion.copy(q); m.position.copy(A).add(B).multiplyScalar(0.5).add(new THREE.Vector3(0, dy, 0)); m.castShadow = true; g.add(tag(m, ud)); };
  piece(RAIL.capT, RAIL.capW, H - RAIL.capT / 2, RM.cap);
  piece(RAIL.board, RAIL.boardT, H - RAIL.capT - RAIL.board / 2, RM.board);
  const rodTop = H - RAIL.capT - RAIL.board - 0.25, rodBot = 0.3;
  for (let i = 0; i < RAIL.rods; i++) piece(RAIL.rodR * 2, RAIL.rodR * 2, rodBot + (rodTop - rodBot) * i / (RAIL.rods - 1), RM.rod);
  return g;
}

function buildOpeningDetail(parent, w, o, interiorSides, M) {
  const t = w.thickness, P = o.poly, n = P.length;
  const isSlider = (o.style || '').startsWith('slider');
  const isWin = o.type === 'window';
  // sash / frame at the glass plane (windows, sliders, exterior doors)
  if (isWin || isSlider || (o.type === 'door' && w.kind === 'exterior')) {
    const fw = isWin ? 0.17 : 0.2;
    for (let i = 0; i < n; i++) edgeBox(parent, P[i], P[(i + 1) % n], fw, 0.2, t * 0.5, +1, M.frame);
    // mullions between the units of an assembly (2W1H, 3W1H…); casement-pair / sliders imply two units
    const units = o.units || (o.style === 'casement-pair' || isSlider ? 2 : 1);
    for (let i = 1; i < units; i++) {
      const mw = isSlider ? 0.22 : 0.16;
      const g = boxUV(new THREE.BoxGeometry(mw, o.z1 - o.z0, 0.2)); const m = new THREE.Mesh(g, M.frame);
      m.position.set(o.s0 + (o.s1 - o.s0) * i / units, (o.z0 + o.z1) / 2, t * 0.5); parent.add(m);
    }
    if (o.style === 'double-hung') { // meeting rail
      const g = boxUV(new THREE.BoxGeometry(o.s1 - o.s0, 0.14, 0.22)); const m = new THREE.Mesh(g, M.frame);
      m.position.set(o.at, (o.z0 + o.z1) / 2, t * 0.5); parent.add(m);
    }
  }
  // exterior: clad (ebony) face on the frame + flat trim boards around the opening on the siding face
  if (w.kind === 'exterior') {
    if (isWin || isSlider || o.type === 'door') {
      const fw = isWin ? 0.17 : 0.2, zf = t * 0.5 + 0.106;
      for (let i = 0; i < n; i++) edgeBox(parent, P[i], P[(i + 1) % n], fw + 0.004, 0.012, zf, +1, M.clad);
      const units = o.units || (o.style === 'casement-pair' || isSlider ? 2 : 1);
      for (let i = 1; i < units; i++) {
        const g = boxUV(new THREE.BoxGeometry(isSlider ? 0.224 : 0.164, o.z1 - o.z0, 0.012)); const m = new THREE.Mesh(g, M.clad);
        m.position.set(o.s0 + (o.s1 - o.s0) * i / units, (o.z0 + o.z1) / 2, zf); parent.add(m);
      }
      if (o.style === 'double-hung') { const g = boxUV(new THREE.BoxGeometry(o.s1 - o.s0, 0.144, 0.012)); const m = new THREE.Mesh(g, M.clad); m.position.set(o.at, (o.z0 + o.z1) / 2, t * 0.5 + 0.116); parent.add(m); }
    }
    const extW = 0.3; // 3½" flat trim
    for (let i = 0; i < n; i++) edgeBox(parent, P[i], P[(i + 1) % n], extW, 0.07, t + 0.035, -1, M.clad, extW);
  }
  // interior casing (trim) around the opening on each interior face + window stool
  for (const side of interiorSides) {
    if (o.level === 'lower' && w.kind === 'exterior') { /* lower level: casing still */ }
    const zc = side === 'A' ? -0.03 : t + 0.03;
    const casW = 0.29;
    for (let i = 0; i < n; i++) {
      const a = P[i], b = P[(i + 1) % n];
      const isBottom = Math.abs(a[1] - b[1]) < 1e-3 && a[1] <= o.z0 + 1e-3;
      if (isBottom && (o.type !== 'window')) continue; // no casing across a door threshold
      if (isBottom) continue; // windows get a stool + apron instead
      edgeBox(parent, a, b, casW, 0.06, zc, -1, M.trim, casW);
    }
    if (isWin) {
      const stool = boxUV(new THREE.BoxGeometry(o.width + casW * 2 + 0.2, 0.08, 0.32));
      const sm = new THREE.Mesh(stool, M.trim); sm.position.set(o.at, o.z0 - 0.04, side === 'A' ? -0.12 : t + 0.12); parent.add(sm);
      const apron = boxUV(new THREE.BoxGeometry(o.width + casW * 2, 0.3, 0.05)); const am = new THREE.Mesh(apron, M.trim);
      am.position.set(o.at, o.z0 - 0.08 - 0.15, side === 'A' ? -0.025 : t + 0.025); parent.add(am);
    }
  }
}

// ------------------------------------------------------------------ spiral stair: wedge treads on a steel pole
function buildSpiral(st, G, tag, M) {
  const steel = new THREE.MeshStandardMaterial({ color: 0x2b2d30, roughness: 0.45, metalness: 0.6 });
  for (const t of st.treads) {
    const shape = new THREE.Shape(t.poly.map(([x, y]) => new THREE.Vector2(x, y)));
    const g = new THREE.ExtrudeGeometry(shape, { depth: t.thick, bevelEnabled: false });
    g.applyMatrix4(new THREE.Matrix4().set(1, 0, 0, 0, 0, 0, 1, t.z - t.thick, 0, -1, 0, 0, 0, 0, 0, 1));
    g.computeVertexNormals();
    for (const [idx, mat] of [[0, M.stair], [1, M.trim]]) G('stairs').add(tag(new THREE.Mesh(keepGroup(g, idx), mat), { kind: 'stair', id: st.id, confidence: st.confidence }));
  }
  const h = st.top - st.base + 3.0;
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(st.pole, st.pole, h, 20), steel);
  pole.position.copy(toThree(st.center[0], st.center[1], st.base + h / 2));
  G('stairs').add(tag(pole, { kind: 'stair', id: st.id, confidence: st.confidence }));
  // helical handrail along the outer edge
  const pts = [];
  for (const t of st.treads) {
    if (t.landing) continue;
    const m = t.poly[Math.floor(t.poly.length / 4)];
    pts.push(toThree(m[0], m[1], t.z + 3.0));
  }
  if (pts.length > 2) {
    const rail = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), pts.length * 6, 0.05, 8), steel);
    G('stairs').add(tag(rail, { kind: 'stair', id: st.id, confidence: st.confidence }, true, false));
  }
}

// ------------------------------------------------------------------ baseboards along interior faces at main-floor level
function buildBaseboards(parent, w, interiorSides, R, M) {
  if (!(w.base <= 0.01 && Math.max(...w.breaks.map((s) => w.topAt(s))) > 0.5)) return;
  const holes = R.floors.find((f) => f.level === 'main')?.holes || [];
  const doorGaps = w.openings.filter((o) => o.z0 <= 0.3 && o.z1 > 0.5 && (o.level || 'main') === 'main').map((o) => [o.s0 - 0.3, o.s1 + 0.3]);
  for (const side of interiorSides) {
    const sgn = side === 'A' ? 1 : -1;
    const runs = []; let cur = null;
    for (let s = 0.05; s <= w.len - 0.05; s += 0.25) {
      const p = R.wallPoint(w, s, sgn * (w.thickness / 2 + 0.4));
      const ok = !doorGaps.some(([a, b]) => s > a && s < b) && !holes.some((h) => pip(p, h)) && insideBuilding(p, R);
      if (ok && !cur) cur = [s, s]; else if (ok) cur[1] = s; else if (cur) { runs.push(cur); cur = null; }
    }
    if (cur) runs.push(cur);
    for (const [a, b] of runs) {
      const len = b - a + 0.25; if (len < 0.3) continue;
      const g = boxUV(new THREE.BoxGeometry(len, 0.36, 0.05)); const m = new THREE.Mesh(g, M.trim);
      m.position.set((a + b) / 2, 0.18, side === 'A' ? -0.025 : w.thickness + 0.025);
      parent.add(m);
    }
  }
}
function insideBuilding([x, y], R) { return x > R.env.tExt && x < R.env.W - R.env.tExt && y > R.env.tExt && y < R.env.L - R.env.tExt; }
function pip([x, y], P) {
  let inside = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    const [xi, yi] = P[i], [xj, yj] = P[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// ------------------------------------------------------------------ roof
function buildRoof(R, M) {
  const env = R.env, ov = env.overhang, step = 0.25;
  const x0 = -ov, x1 = env.W + ov, y0 = -ov, y1 = env.L + ov;
  const nx = Math.round((x1 - x0) / step), ny = Math.round((y1 - y0) / step);
  const make = (off, keepCell = null) => {
    const pos = [], uv = [], idx = [];
    const cross = R.roof.cross;
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
      const x = x0 + i * step, y = y0 + j * step;
      const z = R.roofZ(x, y) + off;
      pos.push(x, z, -y);
      // texture runs down the slope of whichever plane this point belongs to
      const zm = env.plateH + R.roof.main.k * (R.roof.main.half - Math.abs(x - R.roof.main.ridgeAt));
      const onCross = cross && z - off > zm + 1e-4;
      uv.push(onCross ? x : y, onCross ? y : x);
    }
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1;
      if (keepCell && !keepCell(x0 + (i + 0.5) * step, y0 + (j + 0.5) * step)) continue;
      idx.push(a, b, c, b, d, c);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals();
    return g;
  };
  const grp = new THREE.Group();
  const mu = new THREE.Mesh(make(0), M.ceilingBack); mu.receiveShadow = true; mu.castShadow = false;
  mu.userData = { kind: 'ceiling', id: 'vault', room: 'great', confidence: 'inferred', baseMat: M.ceilingBack };
  const mt = new THREE.Mesh(make(env.roofThk), M.roof); mt.castShadow = true; mt.receiveShadow = true;
  mt.userData = { kind: 'roof', id: 'roof', confidence: 'inferred', baseMat: M.roof };
  // black soffit under the overhangs (outside the wall line) + fascia/rake boards closing the roof edge
  const soffitMat = M.clad.clone(); soffitMat.side = THREE.BackSide;
  const outside = (x, y) => x < 0 || x > env.W || y < 0 || y > env.L;
  const so = new THREE.Mesh(make(-0.02, outside), soffitMat); so.receiveShadow = true;
  so.userData = { kind: 'roof', id: 'roof', confidence: 'inferred', baseMat: soffitMat };
  const fpos = [], fidx = [], drop = 0.15;
  const edge = (ax, ay, bx, by) => {
    const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / step)), base = fpos.length / 3;
    for (let k = 0; k <= n; k++) {
      const x = ax + (bx - ax) * k / n, y = ay + (by - ay) * k / n, z = R.roofZ(x, y);
      fpos.push(x, z + env.roofThk + 0.04, -y, x, z - drop, -y);
    }
    for (let k = 0; k < n; k++) { const a = base + k * 2; fidx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  };
  edge(x0, y0, x1, y0); edge(x1, y0, x1, y1); edge(x1, y1, x0, y1); edge(x0, y1, x0, y0);
  const fg = new THREE.BufferGeometry(); fg.setAttribute('position', new THREE.Float32BufferAttribute(fpos, 3)); fg.setIndex(fidx); fg.computeVertexNormals();
  const fasciaMat = M.clad.clone(); fasciaMat.side = THREE.DoubleSide;
  const fa = new THREE.Mesh(fg, fasciaMat); fa.castShadow = true; fa.receiveShadow = true;
  fa.userData = { kind: 'roof', id: 'roof', confidence: 'inferred', baseMat: fasciaMat };
  // fascia: close the roof edge
  mu.name = 'ceilingVault'; mt.name = 'roofTop'; so.name = 'roofSoffit'; fa.name = 'roofFascia';
  grp.add(mu, mt, so, fa);
  return grp;
}

// Kept for the Phase 1 blockout page
export function defaultMaterials() { return {}; }
