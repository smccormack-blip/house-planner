// Object catalog: parametric placeable items. Data (type, size, colour) lives in the document;
// these builders only turn that data into meshes.
// Local frame (model units, ft): width along local x, depth along local y, height up. FRONT faces local -y.
import * as THREE from '@hp/vendor/three.module.js';
import { finishMaterial, boxUV, DEFAULT_ASSIGNMENTS, LIBRARY } from '@hp/src/materials.js';
import { mergeGeometries } from '@hp/vendor/addons/utils/BufferGeometryUtils.js';

const wood = (c) => finishMaterial({ id: 'wood-furniture', color: c });
const fabric = (c) => finishMaterial({ id: 'fabric', color: c });
const F = (ctx, slot) => (ctx?.F?.[slot]) || DEFAULT_ASSIGNMENTS[slot];
const counterMat = (o, ctx) => finishMaterial(o.counter ? { id: o.counter } : F(ctx, 'counter'));

const matCache = new Map();
export function mat(color, opts = {}) {
  const key = color + JSON.stringify(opts);
  if (!matCache.has(key)) matCache.set(key, new THREE.MeshStandardMaterial({ color, roughness: opts.rough ?? 0.75, metalness: opts.metal ?? 0, ...(opts.extra || {}) }));
  return matCache.get(key);
}

// Box in local model coords: x0..x1 (width), y0..y1 (depth), z0..z1 (height) → three mesh (Y up, Z = -y)
function box(g, x0, x1, y0, y1, z0, z1, material) {
  const m = new THREE.Mesh(boxUV(new THREE.BoxGeometry(x1 - x0, z1 - z0, y1 - y0)), material);
  m.position.set((x0 + x1) / 2, (z0 + z1) / 2, -(y0 + y1) / 2);
  m.castShadow = true; m.receiveShadow = true;
  g.add(m);
  return m;
}
function cyl(g, x, y, z0, z1, r0, r1, material, seg = 20) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r1, r0, z1 - z0, seg), material);
  m.position.set(x, (z0 + z1) / 2, -y);
  m.castShadow = true; m.receiveShadow = true;
  g.add(m);
  return m;
}
function rod(g, a, b, r, material) { // cylinder between two local points [x, y, z] (model coords)
  const A = new THREE.Vector3(a[0], a[2], -a[1]), B = new THREE.Vector3(b[0], b[2], -b[1]), dv = B.clone().sub(A);
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, dv.length(), 10), material);
  m.position.copy(A).addScaledVector(dv, 0.5); m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dv.normalize());
  m.castShadow = true; m.receiveShadow = true; g.add(m); return m;
}
const legs = (g, w, d, h, t, material, inset = 0.12) => {
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) box(g, sx * (w / 2 - inset) - t / 2, sx * (w / 2 - inset) + t / 2, sy * (d / 2 - inset) - t / 2, sy * (d / 2 - inset) + t / 2, 0, h, material);
};

// ---------------------------------------------------------------- cabinetry (real door / drawer geometry)
const HARDWARE = { black: ['#1d1e20', 0.45, 0.6], brass: ['#b08d57', 0.3, 0.9], nickel: ['#b9bcbf', 0.28, 0.95], none: null };
/** door/body material + style for a cabinet object: o.finish > o.color (tints the room style) > Finishes tab */
function cabMats(o, ctx, slot = 'cabinet') {
  let id, color;
  if (o.finish) { id = o.finish; color = o.color; }
  else { const base = F(ctx, slot); id = base.id; color = base.color; if (o.color) { id = LIBRARY[id]?.tint ? id : 'shaker'; color = o.color; } }
  const woodTone = { 'oak-slab': '#caa678', 'walnut-slab': '#7a573c' }[id];
  const m = woodTone ? finishMaterial({ id: 'wood-furniture', color: color || woodTone }) : mat(color || LIBRARY[id]?.tint || '#e8e4db', { rough: 0.38 });
  return { style: id === 'shaker' ? 'shaker' : 'slab', door: m, body: m };
}
const hwMat = (o) => { const h = HARDWARE[o.hardware || 'black']; return h ? mat(h[0], { rough: h[1], metal: h[2] }) : null; };

/**
 * One door or drawer front on the face plane y = yF, projecting toward side s (−1 = local front / −y, +1 = back).
 * style 'shaker' adds a raised 5-piece frame; pull: 'v' | 'h' | null, pullAt: [x, z] of the pull centre.
 */
function front(g, { x0, x1, z0, z1, yF, s, m, style, hw, pull, pullAt }) {
  const t = 0.06, Y = (a, b) => (s < 0 ? [yF - b, yF - a] : [yF + a, yF + b]);
  box(g, x0, x1, ...Y(0, t), z0, z1, m);
  const w = x1 - x0, h = z1 - z0, fw = Math.min(0.21, w * 0.2, h * 0.28);
  if (style === 'shaker' && w > 0.45 && h > 0.4) {
    const [a, b] = Y(t, t + 0.025);
    box(g, x0, x0 + fw, a, b, z0, z1, m); box(g, x1 - fw, x1, a, b, z0, z1, m);
    box(g, x0 + fw, x1 - fw, a, b, z0, z0 + fw, m); box(g, x0 + fw, x1 - fw, a, b, z1 - fw, z1, m);
  }
  if (hw && pull) {
    const [px, pz] = pullAt, d0 = style === 'shaker' ? t + 0.025 : t;
    const len = pull === 'v' ? Math.min(0.5, h * 0.4) : Math.min(0.55, w * 0.45);
    const [ba, bb] = Y(d0 + 0.07, d0 + 0.1);
    if (pull === 'v') { box(g, px - 0.017, px + 0.017, ba, bb, pz - len / 2, pz + len / 2, hw); for (const e of [-1, 1]) box(g, px - 0.012, px + 0.012, ...Y(d0, d0 + 0.07), pz + e * (len / 2 - 0.03) - 0.012, pz + e * (len / 2 - 0.03) + 0.012, hw); }
    else { box(g, px - len / 2, px + len / 2, ba, bb, pz - 0.017, pz + 0.017, hw); for (const e of [-1, 1]) box(g, px + e * (len / 2 - 0.03) - 0.012, px + e * (len / 2 - 0.03) + 0.012, ...Y(d0, d0 + 0.07), pz - 0.012, pz + 0.012, hw); }
  }
}

/** row of cabinet units across x0..x1 on face yF (side s), between z0..z1 */
function frontsRow(g, { x0, x1, z0, z1, yF, s, mats, hw, kind }) {
  const W = x1 - x0, gap = 0.012;
  const n = Math.max(1, Math.round(W / (kind === 'upper' ? 2.5 : 2.0)));
  const uw = W / n;
  for (let i = 0; i < n; i++) {
    const a = x0 + i * uw + gap, b = x0 + (i + 1) * uw - gap;
    const pairs = uw > 1.7 ? 2 : 1;
    const doors = (za, zb, pullZ) => {
      for (let k = 0; k < pairs; k++) {
        const da = a + (k * (b - a)) / pairs + (k ? gap / 2 : 0), db = a + ((k + 1) * (b - a)) / pairs - (k < pairs - 1 ? gap / 2 : 0);
        const px = pairs === 2 ? (k === 0 ? db - 0.15 : da + 0.15) : (i % 2 ? da + 0.15 : db - 0.15);
        front(g, { x0: da, x1: db, z0: za, z1: zb, yF, s, m: mats.door, style: mats.style, hw, pull: 'v', pullAt: [px, pullZ(za, zb)] });
      }
    };
    if (kind === 'upper') { doors(z0 + gap, z1 - gap, (za) => za + 0.35); continue; }
    if (kind === 'panel') { front(g, { x0: a, x1: b, z0: z0 + gap, z1: z1 - gap, yF, s, m: mats.door, style: mats.style }); continue; }
    if (n >= 3 && i === 0) { // drawer stack
      const hs = [0.55, 0.85]; let z = z1;
      for (let k = 0; k < 3; k++) {
        const zb = z - gap, za = k < 2 ? z - hs[k] + gap : z0 + gap; z = za - gap;
        front(g, { x0: a, x1: b, z0: za, z1: zb, yF, s, m: mats.door, style: mats.style, hw, pull: 'h', pullAt: [(a + b) / 2, k === 0 ? (za + zb) / 2 : zb - 0.25] });
      }
      continue;
    }
    const dz = z1 - 0.55; // top drawer band
    front(g, { x0: a, x1: b, z0: dz + gap, z1: z1 - gap, yF, s, m: mats.door, style: mats.style, hw, pull: 'h', pullAt: [(a + b) / 2, (dz + z1) / 2] });
    doors(z0 + gap, dz - gap, (za, zb) => zb - 0.35);
  }
}

/** base run: toe kick, carcass, fronts, countertop. opts.counter=false for no top. */
function baseRun(g, o, ctx, mats, { counter = true, overhang = 0.083 } = {}) {
  const { w, d, h } = o, kick = 0.33, top = h - 0.125, yF = -d / 2 + overhang + 0.02;
  box(g, -w / 2 + 0.02, w / 2 - 0.02, yF + 0.25, d / 2, 0, kick, mat(DARK));
  box(g, -w / 2, w / 2, yF + 0.06 + 0.03, d / 2, kick, top, mats.body);
  frontsRow(g, { x0: -w / 2, x1: w / 2, z0: kick, z1: top, yF: yF + 0.06 + 0.03, s: -1, mats, hw: hwMat(o), kind: 'base' });
  if (counter) box(g, -w / 2, w / 2, -d / 2, d / 2, top, h, counterMat(o, ctx));
}

/** merge meshes sharing a material into one (keeps draw calls low for detailed cabinetry) */
function mergeByMaterial(g) {
  const by = new Map();
  for (const m of [...g.children]) if (m.isMesh && !m.children.length) { m.updateMatrix(); (by.get(m.material) || by.set(m.material, []).get(m.material)).push(m); }
  for (const [material, list] of by) {
    if (list.length < 2) continue;
    const geos = list.map((m) => { let geo = m.geometry.clone().applyMatrix4(m.matrix); if (geo.index) geo = geo.toNonIndexed(); for (const k of Object.keys(geo.attributes)) if (!['position', 'normal', 'uv'].includes(k)) geo.deleteAttribute(k); return geo; });
    const merged = mergeGeometries(geos, false);
    if (!merged) continue;
    list.forEach((m) => { g.remove(m); m.geometry.dispose(); });
    const mm = new THREE.Mesh(merged, material); mm.castShadow = true; mm.receiveShadow = true; g.add(mm);
  }
}

const WOOD = '#9b7653', DARK = '#3f3a36', FABRIC = '#b9b3a8', WHITE = '#f2f1ed', METAL = '#a7abaf', STONE = '#e7e4de';

function seating(g, o, { arms = true } = {}) {
  const { w, d, h } = o; const c = fabric(o.color || FABRIC);
  const seatH = Math.min(1.5, h * 0.5), armW = arms ? 0.45 : 0, backT = 0.55;
  box(g, -w / 2, w / 2, -d / 2, d / 2, 0.25, seatH - 0.35, c);                           // base
  box(g, -w / 2 + armW, w / 2 - armW, -d / 2, d / 2 - backT, seatH - 0.35, seatH, c);    // cushions
  box(g, -w / 2, w / 2, d / 2 - backT, d / 2, seatH - 0.35, h, c);                        // back
  if (arms) for (const s of [-1, 1]) box(g, s * (w / 2 - armW / 2) - armW / 2, s * (w / 2 - armW / 2) + armW / 2, -d / 2, d / 2, seatH - 0.35, seatH + 0.65, c);
  legs(g, w, d, 0.25, 0.15, mat(DARK));
}

export const CATALOG = {
  // ---- Living ----
  sofa:        { name: 'Sofa', cat: 'Living', size: [7, 3.1, 2.8], build: (g, o, ctx) => seating(g, o) },
  sectional:   { name: 'Sectional (L)', cat: 'Living', size: [9, 7, 2.8], build: (g, o, ctx) => {
      const c = fabric(o.color || FABRIC); const { w, d, h } = o; const dd = 3.1;
      box(g, -w / 2, w / 2, d / 2 - dd, d / 2, 0.25, 1.15, c); box(g, -w / 2, w / 2, d / 2 - 0.55, d / 2, 1.15, h, c);
      box(g, -w / 2, -w / 2 + dd, -d / 2, d / 2 - dd, 0.25, 1.15, c); box(g, -w / 2, -w / 2 + 0.55, -d / 2, d / 2, 1.15, h, c);
      box(g, -w / 2 + 0.55, w / 2, d / 2 - dd, d / 2 - 0.55, 1.15, 1.5, c); box(g, -w / 2 + 0.55, -w / 2 + dd, -d / 2, d / 2 - dd, 1.15, 1.5, c);
    } },
  armchair:    { name: 'Armchair', cat: 'Living', size: [3, 3, 2.8], build: (g, o, ctx) => seating(g, o) },
  coffeeTable: { name: 'Coffee table', cat: 'Living', size: [4, 2, 1.4], build: (g, o, ctx) => {
      box(g, -o.w / 2, o.w / 2, -o.d / 2, o.d / 2, o.h - 0.12, o.h, wood(o.color || WOOD)); legs(g, o.w, o.d, o.h - 0.12, 0.15, mat(DARK)); } },
  sideTable:   { name: 'Side table', cat: 'Living', size: [1.6, 1.6, 1.9], build: (g, o, ctx) => {
      cyl(g, 0, 0, o.h - 0.1, o.h, o.w / 2, o.w / 2, wood(o.color || WOOD)); cyl(g, 0, 0, 0, o.h - 0.1, 0.12, 0.12, mat(DARK)); } },
  tvConsole:   { name: 'Media console', cat: 'Living', size: [6, 1.5, 2], build: (g, o, ctx) => {
      box(g, -o.w / 2, o.w / 2, -o.d / 2, o.d / 2, 0.35, o.h, wood(o.color || WOOD)); legs(g, o.w, o.d, 0.35, 0.12, mat(DARK)); } },
  bookshelf:   { name: 'Bookshelf', cat: 'Living', size: [3, 1.1, 6.5], build: (g, o, ctx) => {
      const c = wood(o.color || WOOD); const t = 0.07;
      box(g, -o.w / 2, -o.w / 2 + t, -o.d / 2, o.d / 2, 0, o.h, c); box(g, o.w / 2 - t, o.w / 2, -o.d / 2, o.d / 2, 0, o.h, c);
      box(g, -o.w / 2, o.w / 2, o.d / 2 - t, o.d / 2, 0, o.h, c);
      for (let i = 0; i <= 5; i++) { const z = (o.h - t) * i / 5; box(g, -o.w / 2, o.w / 2, -o.d / 2, o.d / 2, z, z + t, c); } } },
  rug:         { name: 'Area rug', cat: 'Living', size: [8, 10, 0.04], build: (g, o, ctx) => box(g, -o.w / 2, o.w / 2, -o.d / 2, o.d / 2, 0, Math.max(o.h, 0.02), fabric(o.color || '#c9bfae')) },
  plant:       { name: 'Floor plant', cat: 'Living', size: [1.6, 1.6, 4.5], build: (g, o, ctx) => {
      cyl(g, 0, 0, 0, 1.2, o.w * 0.28, o.w * 0.32, mat('#d8d2c8')); const s = new THREE.Mesh(new THREE.SphereGeometry(o.w / 2, 18, 14), mat(o.color || '#5f7a52', { rough: 0.9 }));
      s.scale.set(1, (o.h - 1.2) / o.w, 1); s.position.set(0, 1.2 + (o.h - 1.2) / 2, 0); s.castShadow = true; g.add(s); } },

  // ---- Dining ----
  diningTable: { name: 'Dining table', cat: 'Dining', size: [6, 3.25, 2.5], build: (g, o, ctx) => {
      box(g, -o.w / 2, o.w / 2, -o.d / 2, o.d / 2, o.h - 0.13, o.h, wood(o.color || WOOD)); legs(g, o.w, o.d, o.h - 0.13, 0.25, wood(o.color || WOOD), 0.3); } },
  roundTable:  { name: 'Round table', cat: 'Dining', size: [4, 4, 2.5], build: (g, o, ctx) => {
      cyl(g, 0, 0, o.h - 0.13, o.h, o.w / 2, o.w / 2, wood(o.color || WOOD), 40); cyl(g, 0, 0, 0, o.h - 0.13, 0.5, 0.22, mat(DARK)); } },
  chair:       { name: 'Dining chair', cat: 'Dining', size: [1.6, 1.75, 2.8], build: (g, o, ctx) => {
      const c = wood(o.color || WOOD);
      box(g, -o.w / 2, o.w / 2, -o.d / 2, o.d / 2, 1.45, 1.55, c); legs(g, o.w, o.d, 1.45, 0.11, c, 0.08);
      box(g, -o.w / 2, o.w / 2, o.d / 2 - 0.1, o.d / 2, 1.55, o.h, c); } },
  barStool:    { name: 'Counter stool', cat: 'Dining', size: [1.4, 1.4, 2.5], build: (g, o, ctx) => {
      // 24"-26" counter stool: dished wood seat, four splayed steel legs, footrest ring
      const seat = wood(o.color || WOOD), steel = mat(o.frame || '#26282b', { rough: 0.45, metal: 0.6 });
      const r = Math.min(o.w, o.d) / 2 * 0.9, H = o.h;
      cyl(g, 0, 0, H - 0.11, H, r, r * 0.97, seat, 36);
      cyl(g, 0, 0, H - 0.16, H - 0.11, r * 0.55, r * 0.55, steel, 24);
      for (let i = 0; i < 4; i++) {
        const a = Math.PI / 4 + (i * Math.PI) / 2, top = [Math.cos(a) * r * 0.5, Math.sin(a) * r * 0.5, H - 0.14], bot = [Math.cos(a) * r * 0.95, Math.sin(a) * r * 0.95, 0];
        rod(g, top, bot, 0.035, steel);
      }
      const ring = new THREE.Mesh(new THREE.TorusGeometry(r * 0.83, 0.025, 8, 40), steel); ring.rotation.x = Math.PI / 2; ring.position.y = 0.95; ring.castShadow = true; g.add(ring);
      for (let i = 0; i < 4; i++) cyl(g, Math.cos(Math.PI / 4 + i * Math.PI / 2) * r * 0.95, Math.sin(Math.PI / 4 + i * Math.PI / 2) * r * 0.95, 0, 0.03, 0.05, 0.05, mat('#151515', { rough: 0.9 }), 10);
    } },

  // ---- Kitchen ----
  baseCabinets: { name: 'Base cabinets + counter', cat: 'Kitchen', size: [8, 2.08, 3], build: (g, o, ctx) => {
      baseRun(g, o, ctx, cabMats(o, ctx)); mergeByMaterial(g); } },
  upperCabinets: { name: 'Upper cabinets', cat: 'Kitchen', size: [8, 1.1, 2.5], elev: 4.5, build: (g, o, ctx) => {
      const m = cabMats(o, ctx), yF = -o.d / 2 + 0.07;
      box(g, -o.w / 2, o.w / 2, yF, o.d / 2, 0.06, o.h, m.body);
      box(g, -o.w / 2, o.w / 2, -o.d / 2 + 0.02, o.d / 2, 0, 0.06, m.body); // light rail
      frontsRow(g, { x0: -o.w / 2, x1: o.w / 2, z0: 0.06, z1: o.h, yF, s: -1, mats: m, hw: hwMat(o), kind: 'upper' });
      mergeByMaterial(g); } },
  island:      { name: 'Kitchen island', cat: 'Kitchen', size: [6, 3, 3], build: (g, o, ctx) => {
      // work side (drawers & doors) faces back (+y); seating overhang (default 12") on the front (−y), where the stools go
      const m = cabMats(o, ctx, 'island'), over = o.overhang ?? (o.d >= 2.8 ? 1.0 : 0.083), hw = hwMat(o);
      const top = o.h - 0.125, kick = 0.33, yBack = o.d / 2 - 0.083 - 0.09, yFront = -o.d / 2 + over;
      box(g, -o.w / 2 + 0.083 + 0.02, o.w / 2 - 0.083 - 0.02, yFront + 0.05, yBack - 0.25, 0, kick, mat(DARK));
      box(g, -o.w / 2 + 0.083, o.w / 2 - 0.083, yFront, yBack, kick, top, m.body);
      box(g, -o.w / 2 + 0.083, o.w / 2 - 0.083, yFront, yFront + 0.06, 0, top, m.body); // seating-side back panel to floor
      for (const sx of [-1, 1]) box(g, sx > 0 ? o.w / 2 - 0.083 - 0.06 : -o.w / 2 + 0.083, sx > 0 ? o.w / 2 - 0.083 : -o.w / 2 + 0.083 + 0.06, yFront, yBack, 0, top, m.body); // end panels
      frontsRow(g, { x0: -o.w / 2 + 0.083 + 0.06, x1: o.w / 2 - 0.083 - 0.06, z0: kick, z1: top, yF: yBack, s: 1, mats: m, hw, kind: 'base' });
      frontsRow(g, { x0: -o.w / 2 + 0.083, x1: o.w / 2 - 0.083, z0: 0.02, z1: top, yF: yFront, s: -1, mats: m, kind: 'panel' });
      box(g, -o.w / 2, o.w / 2, -o.d / 2, o.d / 2, top, o.h, counterMat(o, ctx));
      mergeByMaterial(g); } },
  fridge:      { name: 'Refrigerator', cat: 'Kitchen', size: [3, 2.5, 6], build: (g, o, ctx) => {
      const ss = mat(o.color || '#c9ccce', { rough: 0.32, metal: 0.75 }), dk = mat('#2b2d30', { rough: 0.4, metal: 0.6 });
      const fz = o.h * 0.3; // freezer drawer height
      box(g, -o.w / 2, o.w / 2, -o.d / 2 + 0.12, o.d / 2, 0, o.h, ss);
      box(g, -o.w / 2 + 0.02, -0.01, -o.d / 2, -o.d / 2 + 0.12, fz + 0.02, o.h - 0.02, ss); box(g, 0.01, o.w / 2 - 0.02, -o.d / 2, -o.d / 2 + 0.12, fz + 0.02, o.h - 0.02, ss);
      box(g, -o.w / 2 + 0.02, o.w / 2 - 0.02, -o.d / 2, -o.d / 2 + 0.12, 0.02, fz - 0.02, ss);
      for (const sx of [-0.12, 0.12]) box(g, sx - 0.025, sx + 0.025, -o.d / 2 - 0.12, -o.d / 2 - 0.05, fz + 0.6, o.h - 0.6, dk);
      box(g, -o.w / 2 + 0.4, o.w / 2 - 0.4, -o.d / 2 - 0.12, -o.d / 2 - 0.05, fz - 0.25, fz - 0.18, dk); } },
  range:       { name: 'Range', cat: 'Kitchen', size: [2.5, 2.1, 3], build: (g, o, ctx) => {
      const ss = mat(o.color || '#c9ccce', { rough: 0.32, metal: 0.75 }), dk = mat('#1f2124', { rough: 0.15, metal: 0.2 }), cast = mat('#2a2a2a', { rough: 0.6, metal: 0.5 });
      box(g, -o.w / 2, o.w / 2, -o.d / 2, o.d / 2, 0, o.h - 0.05, ss);
      box(g, -o.w / 2 + 0.2, o.w / 2 - 0.2, -o.d / 2 - 0.01, -o.d / 2 + 0.02, 0.55, 2.15, dk); // oven window
      box(g, -o.w / 2 + 0.3, o.w / 2 - 0.3, -o.d / 2 - 0.15, -o.d / 2 - 0.08, 2.35, 2.42, ss); // handle
      box(g, -o.w / 2, o.w / 2, -o.d / 2 + 0.2, o.d / 2, o.h - 0.05, o.h, dk);
      for (const sx of [-0.6, 0.6]) for (const sy of [-0.25, 0.45]) cyl(g, sx * o.w / 2.5, sy, o.h, o.h + 0.03, 0.28, 0.28, cast, 16); // burner grates
      for (let i = -2; i <= 2; i++) cyl(g, i * 0.35, -o.d / 2 + 0.1, 2.7, 2.78, 0.07, 0.07, ss, 12); } },

  // ---- Bedroom ----
  bedQueen:    { name: 'Queen bed', cat: 'Bedroom', size: [5.25, 7, 2], build: (g, o, ctx) => bed(g, o) },
  bedKing:     { name: 'King bed', cat: 'Bedroom', size: [6.6, 7, 2], build: (g, o, ctx) => bed(g, o) },
  bedFull:     { name: 'Full bed', cat: 'Bedroom', size: [4.6, 6.6, 2], build: (g, o, ctx) => bed(g, o) },
  bedTwin:     { name: 'Twin bed', cat: 'Bedroom', size: [3.4, 6.6, 2], build: (g, o, ctx) => bed(g, o) },
  nightstand:  { name: 'Nightstand', cat: 'Bedroom', size: [1.8, 1.4, 2.1], build: (g, o, ctx) => box(g, -o.w / 2, o.w / 2, -o.d / 2, o.d / 2, 0, o.h, wood(o.color || WOOD)) },
  dresser:     { name: 'Dresser', cat: 'Bedroom', size: [5, 1.6, 2.8], build: (g, o, ctx) => { box(g, -o.w / 2, o.w / 2, -o.d / 2, o.d / 2, 0.3, o.h, wood(o.color || WOOD)); legs(g, o.w, o.d, 0.3, 0.12, mat(DARK)); } },
  desk:        { name: 'Desk', cat: 'Bedroom', size: [4.5, 2.2, 2.5], build: (g, o, ctx) => { box(g, -o.w / 2, o.w / 2, -o.d / 2, o.d / 2, o.h - 0.1, o.h, wood(o.color || WOOD)); legs(g, o.w, o.d, o.h - 0.1, 0.12, mat(DARK), 0.06); } },

  // ---- Bath ----
  showerUnit:  { name: 'Shower (one-piece)', cat: 'Bath', size: [5, 2.8, 6.3], build: (g, o, ctx) => {
      const c = mat(o.color || WHITE, { rough: 0.25 });
      box(g, -o.w / 2, o.w / 2, -o.d / 2, o.d / 2, 0, 0.5, c); box(g, -o.w / 2, o.w / 2, o.d / 2 - 0.15, o.d / 2, 0, o.h, c);
      for (const s of [-1, 1]) box(g, s * o.w / 2 - (s > 0 ? 0.15 : 0), s * o.w / 2 + (s < 0 ? 0.15 : 0), -o.d / 2, o.d / 2, 0, o.h, c); } },
  toilet:      { name: 'Toilet', cat: 'Bath', size: [1.6, 2.4, 2.6], build: (g, o, ctx) => {
      const c = mat(o.color || WHITE, { rough: 0.25 });
      box(g, -o.w / 2, o.w / 2, o.d / 2 - 0.65, o.d / 2, 1.3, o.h, c); cyl(g, 0, -0.15, 0, 1.3, 0.55, 0.7, c); } },
  vanity:      { name: 'Vanity', cat: 'Bath', size: [3, 1.8, 2.8], build: (g, o, ctx) => {
      const w = wood(o.color || WOOD), m = o.finish ? cabMats(o, ctx) : { style: 'slab', door: w, body: w };
      baseRun(g, o, ctx, m);
      const basin = mat('#f4f3f0', { rough: 0.2 }); cyl(g, 0, 0.05, o.h - 0.13, o.h + 0.005, 0.62, 0.62, basin, 32);
      cyl(g, 0, o.d / 2 - 0.3, o.h, o.h + 0.55, 0.05, 0.05, mat('#b9bcbf', { rough: 0.25, metal: 0.95 }), 12);
      mergeByMaterial(g); } },

  // ---- Generic ----
  box:         { name: 'Generic box', cat: 'Generic', size: [2, 2, 2], build: (g, o, ctx) => box(g, -o.w / 2, o.w / 2, -o.d / 2, o.d / 2, 0, o.h, mat(o.color || '#b8c2cc')) },
  person:      { name: 'Scale figure (5\'-9")', cat: 'Generic', size: [1.5, 0.9, 5.75], build: (g, o, ctx) => {
      const c = mat(o.color || '#8796a5', { rough: 0.9 });
      cyl(g, 0, 0, 0, o.h * 0.83, 0.32, 0.55, c, 16); const head = new THREE.Mesh(new THREE.SphereGeometry(0.38, 16, 12), c); head.position.set(0, o.h - 0.38, 0); head.castShadow = true; g.add(head); } },
};

function bed(g, o) {
  const frame = wood(o.color || WOOD), linen = mat(o.linen || '#eeebe4', { rough: 1 });
  box(g, -o.w / 2, o.w / 2, -o.d / 2, o.d / 2 - 0.2, 0, 1.1, frame);
  box(g, -o.w / 2 + 0.1, o.w / 2 - 0.1, -o.d / 2 + 0.1, o.d / 2 - 0.25, 1.1, o.h, linen);
  box(g, -o.w / 2, o.w / 2, o.d / 2 - 0.2, o.d / 2, 0, 3.8, frame); // headboard at back (+y)
  for (const s of [-1, 1]) box(g, s * o.w / 4 - o.w / 5, s * o.w / 4 + o.w / 5, o.d / 2 - 1.6, o.d / 2 - 0.4, o.h, o.h + 0.4, linen);
}

export const CATEGORIES = ['Living', 'Dining', 'Kitchen', 'Bedroom', 'Bath', 'Generic'];

/** Build a placed object's Object3D from its document entry. */
export function buildObject(o, ctx) {
  const def = CATALOG[o.type] || CATALOG.box;
  const g = new THREE.Group();
  const inner = new THREE.Group();
  def.build(inner, o, ctx);
  g.add(inner);
  g.position.set(o.x, o.z || 0, -o.y);
  g.rotation.y = THREE.MathUtils.degToRad(o.rot || 0);
  g.userData = { kind: 'object', id: o.id };
  inner.traverse((m) => { if (m.isMesh) m.userData = { kind: 'object', id: o.id }; });
  return g;
}

export function newObject(type, at, id) {
  const def = CATALOG[type];
  return { id, type, name: def.name, x: round(at[0]), y: round(at[1]), z: def.elev || 0, rot: 0, w: def.size[0], d: def.size[1], h: def.size[2] };
}
const round = (v) => Math.round(v * 1000) / 1000;
