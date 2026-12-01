// Lighting & electrical: fixture catalog (data), fixture resolution (data → positions/emitters),
// three.js fixture builder, photometric illuminance grid (foot-candles), and sun position.
import * as THREE from '@hp/vendor/three.module.js';
import { RectAreaLightUniformsLib } from '@hp/vendor/addons/lights/RectAreaLightUniformsLib.js';

RectAreaLightUniformsLib.init();

// Renderer calibration: three treats light intensity as candela and our world unit is the foot, so
// cd / ft² = foot-candles. LIGHT_SCALE maps foot-candles to on-screen irradiance under ACES tone mapping.
export const LIGHT_SCALE = 0.16;
export const LM_PER_WATT = 90; // typical LED efficacy for wattage estimates

// ------------------------------------------------------------------ catalog
// mount: ceiling | pendant | wall | floor | surface
export const FIXTURES = {
  recessed4:   { name: 'Recessed 4" downlight', cat: 'Ceiling', category: 'light', mount: 'ceiling', size: [0.42, 0.42, 0.1], dist: 'spot', defaults: { lumens: 650, cct: 3000, beam: 40, tilt: 0, aim: 0 } },
  recessed6:   { name: 'Recessed 6" downlight', cat: 'Ceiling', category: 'light', mount: 'ceiling', size: [0.58, 0.58, 0.1], dist: 'spot', defaults: { lumens: 1000, cct: 3000, beam: 55, tilt: 0, aim: 0 } },
  gimbal:      { name: 'Adjustable gimbal (sloped ceiling)', cat: 'Ceiling', category: 'light', mount: 'ceiling', size: [0.5, 0.5, 0.1], dist: 'spot', defaults: { lumens: 900, cct: 3000, beam: 36, tilt: 20, aim: 180 } },
  flush:       { name: 'Flush ceiling light', cat: 'Ceiling', category: 'light', mount: 'ceiling', size: [1.25, 1.25, 0.35], dist: 'down', defaults: { lumens: 1400, cct: 3000 } },
  pendant:     { name: 'Pendant (dome)', cat: 'Pendant', category: 'light', mount: 'pendant', size: [1.1, 1.1, 0.8], dist: 'omni', defaults: { lumens: 700, cct: 2700, bottom: 6.0 } },
  pendantGlobe:{ name: 'Pendant (globe)', cat: 'Pendant', category: 'light', mount: 'pendant', size: [1.0, 1.0, 1.0], dist: 'omni', defaults: { lumens: 800, cct: 2700, bottom: 6.5 } },
  pendantLinear:{ name: 'Linear pendant', cat: 'Pendant', category: 'light', mount: 'pendant', size: [4.0, 0.45, 0.25], dist: 'down', defaults: { lumens: 2400, cct: 2700, bottom: 5.5 } },
  chandCandle: { name: 'Chandelier — classic candle (6-arm)', cat: 'Chandelier', category: 'light', mount: 'pendant', chandelier: true, size: [2.6, 2.6, 1.9], dist: 'omni', defaults: { lumens: 1800, cct: 2700, bottom: 6.25, metal: 'black', lamps: 6, lampType: 'B11 candelabra LED, 300 lm' } },
  chandSputnik:{ name: 'Chandelier — sputnik (12-arm)', cat: 'Chandelier', category: 'light', mount: 'pendant', chandelier: true, size: [3.0, 3.0, 2.6], dist: 'omni', defaults: { lumens: 2400, cct: 2700, bottom: 6.5, metal: 'brass', lamps: 12, lampType: 'G16.5 globe LED, 200 lm' } },
  chandWagon:  { name: 'Chandelier — rustic wagon wheel', cat: 'Chandelier', category: 'light', mount: 'pendant', chandelier: true, size: [3.2, 3.2, 1.6], dist: 'omni', defaults: { lumens: 2000, cct: 2400, bottom: 6.5, metal: 'wood', lamps: 8, lampType: 'ST19 Edison filament LED, 250 lm' } },
  chandDrum:   { name: 'Chandelier — fabric drum', cat: 'Chandelier', category: 'light', mount: 'pendant', chandelier: true, size: [2.4, 2.4, 1.1], dist: 'omni', defaults: { lumens: 2200, cct: 2700, bottom: 6.25, metal: 'nickel', lamps: 4, lampType: 'A19 LED, 550 lm' } },
  chandOrb:    { name: 'Chandelier — orb cage', cat: 'Chandelier', category: 'light', mount: 'pendant', chandelier: true, size: [2.3, 2.3, 2.3], dist: 'omni', defaults: { lumens: 1500, cct: 2700, bottom: 6.5, metal: 'bronze', lamps: 5, lampType: 'B11 candelabra LED, 300 lm' } },
  sconce:      { name: 'Wall sconce (up/down)', cat: 'Wall', category: 'light', mount: 'wall', size: [0.45, 0.4, 0.9], dist: 'updown', defaults: { lumens: 450, cct: 2700, height: 5.75 } },
  vanityBar:   { name: 'Vanity light bar', cat: 'Wall', category: 'light', mount: 'wall', size: [2.5, 0.35, 0.4], dist: 'omni', defaults: { lumens: 1600, cct: 3000, height: 6.75 } },
  floorLamp:   { name: 'Floor lamp', cat: 'Lamp', category: 'light', mount: 'floor', size: [1.4, 1.4, 5.3], dist: 'omni', defaults: { lumens: 1100, cct: 2700 } },
  tableLamp:   { name: 'Table lamp', cat: 'Lamp', category: 'light', mount: 'surface', size: [1.15, 1.15, 2.0], dist: 'omni', defaults: { lumens: 600, cct: 2700 } },
  strip:       { name: 'Under-cabinet LED strip', cat: 'Task', category: 'light', mount: 'surface', size: [6, 0.1, 0.05], dist: 'strip', defaults: { lumens: 900, cct: 3000 } },
  outlet:      { name: 'Duplex outlet', cat: 'Outlets & switches', category: 'electrical', mount: 'wall', size: [0.23, 0.04, 0.375], defaults: { height: 1.33, device: 'Duplex 15A' } },
  outletGFCI:  { name: 'GFCI outlet (counter / wet)', cat: 'Outlets & switches', category: 'electrical', mount: 'wall', size: [0.23, 0.04, 0.375], defaults: { height: 3.5, device: 'GFCI 20A' } },
  outletUSB:   { name: 'USB-C combo outlet', cat: 'Outlets & switches', category: 'electrical', mount: 'wall', size: [0.23, 0.04, 0.375], defaults: { height: 1.33, device: 'Duplex + USB-C' } },
  outlet240:   { name: '240 V outlet (range/dryer)', cat: 'Outlets & switches', category: 'electrical', mount: 'wall', size: [0.37, 0.04, 0.37], defaults: { height: 0.5, device: '240V 50A' } },
  switch:      { name: 'Light switch / dimmer', cat: 'Outlets & switches', category: 'electrical', mount: 'wall', size: [0.23, 0.04, 0.375], defaults: { height: 4.0, device: 'Dimmer', controls: null } },
  minisplit:   { name: 'Mini-split head (ductless)', cat: 'Outlets & switches', category: 'electrical', mount: 'wall', size: [2.6, 0.7, 0.95], defaults: { height: 7.0, device: 'Ductless mini-split head' } },
  condenser:   { name: 'Mini-split condenser (outdoor)', cat: 'Outlets & switches', category: 'electrical', mount: 'wall', size: [2.6, 1.0, 2.0], defaults: { height: 1.4, device: 'Outdoor unit on stand' } },
  smoke:       { name: 'Smoke / CO alarm (hardwired, interconnected)', cat: 'Outlets & switches', category: 'electrical', mount: 'ceiling', size: [0.46, 0.46, 0.15], defaults: { device: 'Photoelectric smoke + CO combo' } },
};
export const FIXTURE_CATS = ['Ceiling', 'Pendant', 'Chandelier', 'Wall', 'Lamp', 'Task', 'Outlets & switches'];
export const isFixture = (o) => !!FIXTURES[o?.type];
export const isLight = (o) => FIXTURES[o?.type]?.category === 'light';

export function newFixture(type, place, id) {
  const def = FIXTURES[type];
  return { id, type, name: def.name, category: def.category, level: place.level || 'main', group: place.group ?? null,
    on: true, dim: 1, lamps: 1, ...structuredClone(def.defaults),
    x: r3(place.x), y: r3(place.y), z: r3(place.z ?? 0), rot: place.rot || 0,
    w: def.size[0], d: def.size[1], h: def.size[2],
    ...(def.mount === 'wall' ? { wall: place.wall, at: r3(place.at), side: place.side } : {}) };
}
const r3 = (v) => Math.round((v ?? 0) * 1000) / 1000;

/** default bulb description per fixture type (used by the schedule; o.lampType overrides) */
const LAMP_TYPES = { recessed4: 'Integrated LED', recessed6: 'Integrated LED', gimbal: 'Integrated LED', flush: 'Integrated LED', pendant: 'A19 LED', pendantGlobe: 'A19 LED', pendantLinear: 'Integrated LED', sconce: 'Integrated LED (up/down)', vanityBar: 'Integrated LED', floorLamp: 'A19 LED', tableLamp: 'A19 LED', strip: 'LED tape, 24 V' };
export function lampTypeOf(o) { return o.lampType || FIXTURES[o.type]?.defaults.lampType || LAMP_TYPES[o.type] || 'LED'; }

// ------------------------------------------------------------------ colour
export function kelvinToRGB(k) {
  const t = Math.max(1000, Math.min(12000, k)) / 100;
  let r, g, b;
  if (t <= 66) { r = 255; g = 99.4708025861 * Math.log(t) - 161.1195681661; b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307; }
  else { r = 329.698727446 * Math.pow(t - 60, -0.1332047592); g = 288.1221695283 * Math.pow(t - 60, -0.0755148492); b = 255; }
  const c = (v) => Math.max(0, Math.min(255, v)) / 255;
  // partial chromatic adaptation: the eye white-balances toward the dominant light, so warm LEDs read
  // warm-white rather than orange. Blend 40% toward white (relative ordering 2200K…6500K is preserved).
  const col = new THREE.Color(c(r), c(g), c(b)).lerp(new THREE.Color(1, 1, 1), 0.4);
  return col.convertSRGBToLinear();
}

// ------------------------------------------------------------------ resolution
/** ctx: { R, levelZ(level), ceilingAt(x, y, level), groupOf(id) } */
export function effectiveLumens(o, ctx) {
  if (!isLight(o)) return 0;
  const g = o.group ? ctx.groupOf(o.group) : null;
  const on = o.on !== false && (!g || g.on !== false);
  return on ? (o.lumens || 0) * (o.dim ?? 1) * (g ? g.dim ?? 1 : 1) : 0;
}

export function resolveFixture(o, ctx) {
  const def = FIXTURES[o.type];
  const lz = ctx.levelZ(o.level || 'main');
  let x = o.x, y = o.y, z, rot = o.rot || 0, normal = null, ceilingZ = null;
  if (def.mount === 'wall') {
    const w = ctx.R.wallById[o.wall];
    if (w) {
      const side = o.side || 1;
      const at = Math.max(0, Math.min(w.len, o.at));
      [x, y] = ctx.R.wallPoint(w, at, side * (w.thickness / 2));
      normal = [w.normal[0] * side, w.normal[1] * side];
      rot = THREE.MathUtils.radToDeg(Math.atan2(normal[0], -normal[1]));
    }
    z = lz + (o.height ?? def.defaults.height ?? 5);
  } else if (def.mount === 'ceiling' || def.mount === 'pendant') {
    ceilingZ = ctx.ceilingAt(x, y, o.level || 'main');
    z = def.mount === 'pendant' ? lz + (o.bottom ?? def.defaults.bottom ?? 6) : ceilingZ;
  } else {
    z = o.z ?? lz;
  }
  // emitters (for the photometric grid); positions in model coords
  const emitters = [];
  if (def.category === 'light') {
    const lm = o.lumens || 0;
    if (def.dist === 'spot') {
      const t = THREE.MathUtils.degToRad(o.tilt || 0), a = THREE.MathUtils.degToRad(o.aim || 0);
      emitters.push({ p: [x, y, z - 0.08], dir: [Math.sin(t) * Math.sin(a), Math.sin(t) * Math.cos(a), -Math.cos(t)], kind: 'spot', half: THREE.MathUtils.degToRad((o.beam || 40) / 2), lm });
    } else if (def.dist === 'down') {
      const zz = def.mount === 'pendant' ? z + 0.15 : z - 0.2;
      const n = def.mount === 'pendant' && o.w > 2 ? 3 : 1;
      const dir = [Math.cos(THREE.MathUtils.degToRad(rot)), Math.sin(THREE.MathUtils.degToRad(rot))];
      for (let i = 0; i < n; i++) { const off = n > 1 ? (i - 1) * o.w / 3 : 0; emitters.push({ p: [x + dir[0] * off, y + dir[1] * off, zz], kind: 'lambert', lm: lm / n }); }
    } else if (def.dist === 'strip') {
      const dir = [Math.cos(THREE.MathUtils.degToRad(rot)), Math.sin(THREE.MathUtils.degToRad(rot))];
      for (let i = 0; i < 3; i++) { const off = (i - 1) * o.w / 3; emitters.push({ p: [x + dir[0] * off, y + dir[1] * off, z], kind: 'lambert', lm: lm / 3 }); }
    } else {
      const k = def.dist === 'updown' ? 0.55 : 0.85;
      const lampZ = def.mount === 'floor' ? z + (o.h || 5.3) - 0.9 : def.mount === 'surface' ? z + (o.h || 2) - 0.55 : def.mount === 'pendant' ? z + 0.3 : z;
      const off = def.mount === 'wall' && normal ? 0.35 : 0;
      emitters.push({ p: [x + (normal ? normal[0] * off : 0), y + (normal ? normal[1] * off : 0), lampZ], kind: 'omni', lm: lm * k });
    }
  }
  return { x, y, z, rot, normal, ceilingZ, emitters };
}

// ------------------------------------------------------------------ three.js builder
const M = new Map();
function mat(key, make) { if (!M.has(key)) M.set(key, make()); return M.get(key); }
const white = () => mat('white', () => new THREE.MeshStandardMaterial({ color: 0xf4f3f0, roughness: 0.5 }));
const black = () => mat('black', () => new THREE.MeshStandardMaterial({ color: 0x24262a, roughness: 0.45, metalness: 0.3 }));
const brass = () => mat('brass', () => new THREE.MeshStandardMaterial({ color: 0xb08d57, roughness: 0.35, metalness: 0.8 }));

/** Build a fixture node. Returns THREE.Group with userData.setOutput(lumensEffective) for live dimming. */
export function buildFixture(o, ctx, opts = {}) {
  const def = FIXTURES[o.type];
  const res = resolveFixture(o, ctx);
  const g = new THREE.Group();
  g.position.set(res.x, res.z, -res.y);
  g.rotation.y = THREE.MathUtils.degToRad(res.rot);
  const color = kelvinToRGB(o.cct || 3000);
  const glow = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: color, emissiveIntensity: 0, roughness: 0.4 });
  const add = (mesh, castShadow = false) => { mesh.castShadow = castShadow; mesh.receiveShadow = false; g.add(mesh); return mesh; };
  const lights = [];
  const L = (light, cdPerLm) => { light.userData.cdPerLm = cdPerLm; if (!opts.ghost) { lights.push(light); g.add(light); } return light; };

  if (o.type === 'minisplit' || o.type === 'condenser') { // wall unit / outdoor unit as simple boxes
    const body = add(new THREE.Mesh(new THREE.BoxGeometry(o.w, o.h, o.d), mat(o.type, () => new THREE.MeshStandardMaterial({ color: o.type === 'condenser' ? 0xe9eaec : 0xf6f6f3, roughness: 0.45 }))), true);
    body.position.set(0, 0, o.d / 2);
    const grille = add(new THREE.Mesh(new THREE.BoxGeometry(o.type === 'condenser' ? o.h * 0.8 : o.w * 0.9, o.type === 'condenser' ? o.h * 0.8 : 0.06, 0.02), mat('grille', () => new THREE.MeshStandardMaterial({ color: 0x55595f, roughness: 0.6 }))));
    if (o.type === 'condenser') grille.position.set(-o.w * 0.18, 0, o.d + 0.011); else { grille.position.set(0, -o.h / 2 + 0.08, o.d - 0.12); grille.rotation.x = -0.6; }
  } else if (o.type === 'smoke') { // round ceiling alarm
    const d = add(new THREE.Mesh(new THREE.CylinderGeometry(o.w / 2, o.w / 2 * 0.92, o.h, 28), mat('alarm', () => new THREE.MeshStandardMaterial({ color: 0xf4f3ef, roughness: 0.5 }))));
    d.position.y = -o.h / 2;
    const led = add(new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.01, 8), mat('led', () => new THREE.MeshBasicMaterial({ color: 0x31c46b })))); led.position.set(0.12, -o.h - 0.004, 0);
  } else if (def.category === 'electrical') {
    const plate = add(new THREE.Mesh(new THREE.BoxGeometry(o.w, o.h, 0.03), mat('plate', () => new THREE.MeshStandardMaterial({ color: 0xf7f6f2, roughness: 0.4 }))));
    plate.position.set(0, 0, 0.015);
    const det = mat('slot', () => new THREE.MeshStandardMaterial({ color: 0x6b6f75, roughness: 0.6 }));
    if (o.type === 'switch') { const t = add(new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.12, 0.03), det)); t.position.set(0, 0, 0.04); }
    else if (o.type === 'outlet240') { const t = add(new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.02, 20), det)); t.rotation.x = Math.PI / 2; t.position.set(0, 0, 0.035); }
    else for (const yy of [0.08, -0.08]) { const t = add(new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.09, 0.012), det)); t.position.set(0, yy, 0.035); }
  } else if (def.mount === 'ceiling') {
    // orient a trim ring to the (possibly sloped) ceiling plane
    const n = ctx.ceilingNormal ? ctx.ceilingNormal(res.x, res.y, o.level || 'main') : [0, 0, 1];
    const holder = new THREE.Group();
    holder.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(n[0], n[2], -n[1]));
    g.add(holder);
    if (o.type === 'flush') {
      const dome = new THREE.Mesh(new THREE.SphereGeometry(o.w / 2, 28, 12, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), glow);
      dome.scale.y = o.h / (o.w / 2); holder.add(dome);
    } else {
      const ring = new THREE.Mesh(new THREE.CylinderGeometry(o.w / 2, o.w / 2, 0.04, 28), white()); ring.position.y = -0.02; holder.add(ring);
      const lens = new THREE.Mesh(new THREE.CylinderGeometry(o.w * 0.36, o.w * 0.36, 0.02, 24), glow); lens.position.y = -0.045; holder.add(lens);
    }
    g.rotation.y = 0;
    if (def.dist === 'spot') {
      const e = res.emitters[0];
      const half = Math.min(THREE.MathUtils.degToRad(80), e.half * 1.3);
      const s = new THREE.SpotLight(color, 0, 0, half, 0.55, 2);
      s.position.set(0, -0.1, 0);
      s.target.position.set(e.dir[0] * 10, -0.1 + e.dir[2] * 10, -e.dir[1] * 10);
      if (!opts.ghost) g.add(s.target);
      L(s, (0.9 / (2 * Math.PI * (1 - Math.cos(half)))) * LIGHT_SCALE);
    } else {
      const p = new THREE.PointLight(color, 0, 0, 2); p.position.set(0, -0.35, 0);
      L(p, (0.85 / (2 * Math.PI)) * LIGHT_SCALE);
    }
  } else if (def.chandelier) {
    buildChandelier(o, g, add, glow, color, L, res);
  } else if (def.mount === 'pendant') {
    const cordLen = Math.max(0.1, (res.ceilingZ ?? res.z + 2) - (res.z + o.h));
    const cord = add(new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, cordLen, 6), black()));
    cord.position.y = o.h + cordLen / 2;
    if (o.type === 'pendantLinear') {
      const bar = add(new THREE.Mesh(new THREE.BoxGeometry(o.w, o.h, o.d), black()), true); bar.position.y = o.h / 2;
      const diff = add(new THREE.Mesh(new THREE.BoxGeometry(o.w * 0.97, 0.02, o.d * 0.8), glow)); diff.position.y = 0.0;
      for (const sx of [-1, 1]) { const c2 = add(new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, cordLen, 6), black())); c2.position.set(sx * o.w * 0.4, o.h + cordLen / 2, 0); }
      cord.visible = false;
      const n = 3;
      for (let i = 0; i < n; i++) { const p = new THREE.PointLight(color, 0, 0, 2); p.position.set((i - 1) * o.w / 3, -0.1, 0); L(p, (0.85 / (4 * Math.PI)) / n * LIGHT_SCALE * 1.6); }
    } else if (o.type === 'pendantGlobe') {
      const globe = add(new THREE.Mesh(new THREE.SphereGeometry(o.w / 2, 28, 20), glow)); globe.position.y = o.h / 2;
      const p = new THREE.PointLight(color, 0, 0, 2); p.position.set(0, o.h / 2, 0); L(p, (0.85 / (4 * Math.PI)) * LIGHT_SCALE);
    } else {
      const shade = add(new THREE.Mesh(new THREE.SphereGeometry(o.w / 2, 28, 14, 0, Math.PI * 2, 0, Math.PI / 2), mat('shadeDark', () => new THREE.MeshStandardMaterial({ color: 0x2e3135, roughness: 0.5, metalness: 0.4, side: THREE.DoubleSide }))), true);
      shade.scale.y = o.h / (o.w / 2); shade.position.y = 0;
      const bulb = add(new THREE.Mesh(new THREE.SphereGeometry(0.13, 16, 12), glow)); bulb.position.y = 0.12;
      const p = new THREE.PointLight(color, 0, 0, 2); p.position.set(0, 0.05, 0); L(p, (0.85 / (4 * Math.PI)) * LIGHT_SCALE);
    }
  } else if (def.mount === 'wall') {
    // local: back of fixture at z=0 (wall face), front toward +z (three), i.e. model -y local (front)
    const back = add(new THREE.Mesh(new THREE.BoxGeometry(o.type === 'vanityBar' ? o.w : 0.22, o.type === 'vanityBar' ? 0.2 : 0.4, 0.04), brass())); back.position.z = 0.02;
    if (o.type === 'vanityBar') {
      for (let i = 0; i < 3; i++) { const b = add(new THREE.Mesh(new THREE.SphereGeometry(0.17, 16, 12), glow)); b.position.set((i - 1) * o.w / 3, -0.05, 0.25); }
      const p = new THREE.PointLight(color, 0, 0, 2); p.position.set(0, 0, 0.4); L(p, (0.85 / (4 * Math.PI)) * LIGHT_SCALE);
    } else {
      const shade = add(new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, o.h, 24, 1, true), glow)); shade.position.set(0, 0, 0.26);
      const p = new THREE.PointLight(color, 0, 0, 2); p.position.set(0, 0, 0.35); L(p, (0.55 / (4 * Math.PI)) * LIGHT_SCALE);
    }
  } else if (o.type === 'floorLamp') {
    add(new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.5, 0.08, 24), black()), true).position.y = 0.04;
    add(new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, o.h - 0.6, 8), black()), true).position.y = (o.h - 0.6) / 2;
    const shade = add(new THREE.Mesh(new THREE.CylinderGeometry(o.w * 0.33, o.w / 2, 1.0, 28, 1, true), glow), true); shade.position.y = o.h - 0.5;
    const p = new THREE.PointLight(color, 0, 0, 2); p.position.y = o.h - 0.75; L(p, (0.85 / (4 * Math.PI)) * LIGHT_SCALE);
  } else if (o.type === 'tableLamp') {
    add(new THREE.Mesh(new THREE.SphereGeometry(0.33, 20, 14), mat('ceramic', () => new THREE.MeshStandardMaterial({ color: 0xd9d3c7, roughness: 0.35 }))), true).position.y = 0.45;
    const shade = add(new THREE.Mesh(new THREE.CylinderGeometry(o.w * 0.35, o.w / 2, 0.8, 24, 1, true), glow), true); shade.position.y = o.h - 0.4;
    const p = new THREE.PointLight(color, 0, 0, 2); p.position.y = o.h - 0.55; L(p, (0.85 / (4 * Math.PI)) * LIGHT_SCALE);
  } else if (o.type === 'strip') {
    const bar = add(new THREE.Mesh(new THREE.BoxGeometry(o.w, 0.04, 0.08), glow)); bar.position.y = -0.02;
    const area = new THREE.RectAreaLight(color, 0, o.w, 0.12);
    area.position.set(0, -0.05, 0);
    area.rotation.set(-Math.PI / 2, 0, 0); // RectAreaLight emits along local -Z → rotate to face down
    L(area, (1 / (o.w * 0.12 * Math.PI)) * LIGHT_SCALE);
  }

  g.userData = { kind: 'object', id: o.id, fixture: true, lights, glow };
  g.traverse((m) => { if (m.isMesh) m.userData = { kind: 'object', id: o.id }; });
  g.userData.setOutput = (lm) => {
    for (const l of lights) l.intensity = lm * l.userData.cdPerLm;
    glow.emissiveIntensity = lm > 0 ? 0.35 + 1.4 * Math.min(1, lm / Math.max(1, o.lumens || 1)) : 0;
    glow.color.set(lm > 0 ? 0xffffff : 0xe8e6e1);
  };
  g.userData.setOutput(opts.preview ? (o.lumens || 0) : effectiveLumens(o, ctx));
  return g;
}

// ------------------------------------------------------------------ chandeliers
const METALS = {
  black: () => black(),
  brass: () => brass(),
  bronze: () => mat('bronze', () => new THREE.MeshStandardMaterial({ color: 0x5a4632, roughness: 0.5, metalness: 0.7 })),
  nickel: () => mat('nickel', () => new THREE.MeshStandardMaterial({ color: 0xb9bcbf, roughness: 0.28, metalness: 0.9 })),
};
export const CHANDELIER_METALS = { black: 'Matte black', brass: 'Aged brass', bronze: 'Oil-rubbed bronze', nickel: 'Brushed nickel' };

/** Chandelier geometry. Local origin = bottom of fixture; +y up. One point light at the bulb cluster. */
function buildChandelier(o, g, add, glow, color, L, res) {
  const metal = (METALS[o.metal] || METALS[FIXTURES[o.type].defaults.metal] || METALS.black)();
  const cordLen = Math.max(0.1, (res.ceilingZ ?? res.z + 2) - (res.z + o.h));
  const R = o.w / 2, H = o.h;
  const cyl = (r, h, m, seg = 10) => new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, seg), m);
  const rod = (a, b, r, m) => { // cylinder between two points
    const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), d = B.clone().sub(A);
    const mesh = add(cyl(r, d.length(), m, 6)); mesh.position.copy(A).addScaledVector(d, 0.5);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()); return mesh;
  };
  const canopy = add(new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.26, 0.08, 20), metal)); canopy.position.y = H + cordLen - 0.04;
  const flame = () => new THREE.SphereGeometry(0.07, 12, 10).scale(1, 1.7, 1);
  let lightY = H * 0.5;

  if (o.type === 'chandCandle') {
    // classic: central column, curved arms, candle sleeves with flame-tip bulbs
    rod([0, H * 0.15, 0], [0, H, 0], 0.035, metal);
    add(rod([0, H, 0], [0, H + cordLen, 0], 0.012, metal));
    const hub = add(new THREE.Mesh(new THREE.SphereGeometry(0.13, 16, 12), metal)); hub.position.y = H * 0.3;
    const n = o.arms || 6, armY = H * 0.55;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, cx = Math.cos(a) * R * 0.88, cz = Math.sin(a) * R * 0.88;
      const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, H * 0.3, 0), new THREE.Vector3(cx * 0.6, H * 0.02, cz * 0.6), new THREE.Vector3(cx, armY - 0.25, cz));
      add(new THREE.Mesh(new THREE.TubeGeometry(curve, 14, 0.022, 6), metal));
      const cup = add(new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.06, 0.06, 14), metal)); cup.position.set(cx, armY - 0.25, cz);
      const sleeve = add(new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.32, 12), mat('candle', () => new THREE.MeshStandardMaterial({ color: 0xf2ede2, roughness: 0.6 })))); sleeve.position.set(cx, armY - 0.06, cz);
      const b = add(new THREE.Mesh(flame(), glow)); b.position.set(cx, armY + 0.17, cz);
    }
    lightY = armY + 0.15;
  } else if (o.type === 'chandSputnik') {
    add(rod([0, H * 0.5, 0], [0, H + cordLen, 0], 0.014, metal));
    const hub = add(new THREE.Mesh(new THREE.SphereGeometry(0.16, 18, 14), metal)); hub.position.y = H * 0.5;
    const n = o.arms || 12;
    // even-ish directions on a sphere (golden spiral), biased horizontal
    for (let i = 0; i < n; i++) {
      const y = 0.75 * (1 - (2 * (i + 0.5)) / n), r = Math.sqrt(1 - y * y), phi = i * 2.39996;
      const dir = new THREE.Vector3(Math.cos(phi) * r, y, Math.sin(phi) * r);
      const tip = dir.clone().multiplyScalar(R * 0.9).add(new THREE.Vector3(0, H * 0.5, 0));
      rod([0, H * 0.5, 0], tip.toArray(), 0.014, metal);
      const sock = add(cyl(0.035, 0.1, metal)); sock.position.copy(tip); sock.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      const b = add(new THREE.Mesh(new THREE.SphereGeometry(0.09, 14, 10), glow)); b.position.copy(dir.clone().multiplyScalar(R * 0.9 + 0.1).add(new THREE.Vector3(0, H * 0.5, 0)));
    }
    lightY = H * 0.5;
  } else if (o.type === 'chandWagon') {
    // rustic ring: wooden (or iron) wheel on three chains, Edison bulbs hanging below
    const wood = mat('chandWood', () => new THREE.MeshStandardMaterial({ color: 0x6e4a2c, roughness: 0.75 }));
    const ringM = o.metal === 'wood' || !o.metal ? wood : metal;
    const ring = add(new THREE.Mesh(new THREE.TorusGeometry(R * 0.92, 0.08, 10, 48), ringM), true); ring.rotation.x = Math.PI / 2; ring.position.y = H * 0.75;
    const hubW = add(new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.12, 16), ringM)); hubW.position.y = H * 0.75;
    for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; rod([0, H * 0.75, 0], [Math.cos(a) * R * 0.9, H * 0.75, Math.sin(a) * R * 0.9], 0.03, ringM); }
    for (let i = 0; i < 3; i++) { const a = (i / 3) * Math.PI * 2 + 0.3; rod([Math.cos(a) * R * 0.9, H * 0.75, Math.sin(a) * R * 0.9], [0, H + cordLen, 0], 0.012, metal); }
    const n = o.arms || 8;
    for (let i = 0; i < n; i++) {
      const a = ((i + 0.5) / n) * Math.PI * 2, x = Math.cos(a) * R * 0.92, z = Math.sin(a) * R * 0.92;
      rod([x, H * 0.75 - 0.05, z], [x, 0.42, z], 0.008, black());
      const sock = add(cyl(0.035, 0.1, metal)); sock.position.set(x, 0.37, z);
      const b = add(new THREE.Mesh(new THREE.SphereGeometry(0.1, 14, 10).scale(1, 1.35, 1), glow)); b.position.set(x, 0.2, z);
    }
    lightY = 0.25;
  } else if (o.type === 'chandDrum') {
    // fabric drum with a diffuser; light glows through the shade
    add(rod([0, H, 0], [0, H + cordLen, 0], 0.012, metal));
    const shade = add(new THREE.Mesh(new THREE.CylinderGeometry(R, R, H * 0.85, 40, 1, true), glow)); shade.position.y = H * 0.5;
    const diff = add(new THREE.Mesh(new THREE.CircleGeometry(R * 0.98, 40), glow)); diff.rotation.x = Math.PI / 2; diff.position.y = H * 0.1;
    for (const yy of [H * 0.075, H * 0.925]) { const band = add(new THREE.Mesh(new THREE.TorusGeometry(R, 0.015, 6, 48), metal)); band.rotation.x = Math.PI / 2; band.position.y = yy; }
    for (let i = 0; i < 4; i++) { const a = (i / 4) * Math.PI * 2; rod([0, H, 0], [Math.cos(a) * R, H * 0.92, Math.sin(a) * R], 0.01, metal); }
    lightY = H * 0.45;
  } else if (o.type === 'chandOrb') {
    // armillary / orb cage with candle bulbs inside
    add(rod([0, H, 0], [0, H + cordLen, 0], 0.012, metal));
    const c = H / 2;
    for (let i = 0; i < 3; i++) { const t = add(new THREE.Mesh(new THREE.TorusGeometry(R * 0.95, 0.018, 6, 56), metal)); t.position.y = c; t.rotation.y = (i / 3) * Math.PI; }
    const eq = add(new THREE.Mesh(new THREE.TorusGeometry(R * 0.95, 0.02, 6, 56), metal)); eq.rotation.x = Math.PI / 2; eq.position.y = c;
    const plate = add(new THREE.Mesh(new THREE.CylinderGeometry(R * 0.42, R * 0.42, 0.04, 24), metal)); plate.position.y = c - 0.2;
    const n = o.arms || 5;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, x = Math.cos(a) * R * 0.32, z = Math.sin(a) * R * 0.32;
      const sleeve = add(new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.26, 12), mat('candle', () => new THREE.MeshStandardMaterial({ color: 0xf2ede2, roughness: 0.6 })))); sleeve.position.set(x, c - 0.05, z);
      const b = add(new THREE.Mesh(flame(), glow)); b.position.set(x, c + 0.15, z);
    }
    lightY = c + 0.12;
  }
  const p = new THREE.PointLight(color, 0, 0, 2); p.position.set(0, lightY, 0); L(p, (0.85 / (4 * Math.PI)) * LIGHT_SCALE);
}

// ------------------------------------------------------------------ photometric grid
/**
 * Horizontal illuminance (foot-candles) on a work plane, from all lights on a level.
 * Direct component: inverse-square with beam distributions and 2D wall occlusion.
 * Indirect component: per-room lumen-method inter-reflection term (ρ ≈ 0.45).
 */
export function computeIlluminance(R, objects, ctx, { level = 'main', plane = 2.5, step = 0.5 } = {}) {
  const lz = ctx.levelZ(level), pz = lz + plane;
  const rooms = R.rooms.filter((r) => r.level === level);
  const nx = Math.ceil(R.env.W / step), ny = Math.ceil(R.env.L / step);
  const val = new Float32Array(nx * ny).fill(NaN);
  const roomIdx = new Int16Array(nx * ny).fill(-1);
  const holes = level === 'main' ? (R.floors.find((f) => f.level === 'main')?.holes || []) : [];
  // walls as 2D segments with door/opening gaps
  const segs = [];
  for (const w of R.walls) {
    if (w.kind === 'guard') continue;
    if (w.level === 'main' && level !== 'main') continue;
    const gaps = w.openings.filter((o) => (o.type === 'door' || o.type === 'opening') && (o.level || 'main') === level && !(o.style || '').startsWith('slider')).map((o) => [o.s0, o.s1]);
    segs.push({ w, gaps });
  }
  const emitters = [];
  for (const o of objects) {
    if (!isLight(o) || (o.level || 'main') !== level) continue;
    const eff = effectiveLumens(o, ctx); if (eff <= 0) continue;
    const res = resolveFixture(o, ctx);
    for (const e of res.emitters) emitters.push({ ...e, lm: e.lm * eff / Math.max(1, o.lumens) });
  }
  // inter-reflection per room
  const rho = 0.45;
  const roomIR = rooms.map((r) => {
    const per = r.polygon.reduce((s, p, i) => s + Math.hypot(p[0] - r.polygon[(i + 1) % r.polygon.length][0], p[1] - r.polygon[(i + 1) % r.polygon.length][1]), 0);
    const hgt = r.ceiling?.type === 'vault' ? (R.env.plateH + R.env.ridgeH) / 2 : (r.ceiling?.h ?? 8);
    const surf = 2 * r.area + per * hgt;
    const lm = emitters.filter((e) => pip([e.p[0], e.p[1]], r.polygon)).reduce((s, e) => s + e.lm, 0);
    return (lm * rho) / ((1 - rho) * surf);
  });
  const blocked = (a, b) => {
    for (const { w, gaps } of segs) {
      const t = segInter(a, b, w.a, w.b); if (t === null) continue;
      const s = t * w.len;
      if (!gaps.some(([s0, s1]) => s > s0 && s < s1)) return true;
    }
    return false;
  };
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = (i + 0.5) * step, y = (j + 0.5) * step;
    const ri = rooms.findIndex((r) => pip([x, y], r.polygon));
    if (ri < 0) continue;
    if (holes.some((h) => pip([x, y], h))) continue;
    let E = roomIR[ri];
    for (const e of emitters) {
      const dx = x - e.p[0], dy = y - e.p[1], dz = pz - e.p[2];
      if (dz >= -0.05) continue; // light must be above the plane
      const d2 = dx * dx + dy * dy + dz * dz, d = Math.sqrt(d2);
      const cosInc = -dz / d;
      let I;
      if (e.kind === 'spot') {
        const cosT = (dx * e.dir[0] + dy * e.dir[1] + dz * e.dir[2]) / d;
        const th = Math.acos(Math.max(-1, Math.min(1, cosT)));
        const field = e.half * 1.3;
        if (th > field) continue;
        const I0 = (e.lm * 0.9) / (2 * Math.PI * (1 - Math.cos(field)));
        const f = th <= e.half ? 1 : 1 - smooth((th - e.half) / (field - e.half));
        I = I0 * f;
      } else if (e.kind === 'lambert') {
        I = (e.lm / Math.PI) * cosInc;
      } else {
        I = e.lm / (4 * Math.PI);
      }
      if (blocked([e.p[0], e.p[1]], [x, y])) continue;
      E += (I * cosInc) / d2;
    }
    val[j * nx + i] = E;
    roomIdx[j * nx + i] = ri;
  }
  // stats
  const stats = rooms.map((r, ri) => {
    let n = 0, sum = 0, mn = Infinity, mx = 0;
    for (let k = 0; k < val.length; k++) if (roomIdx[k] === ri) { n++; sum += val[k]; mn = Math.min(mn, val[k]); mx = Math.max(mx, val[k]); }
    return { id: r.id, name: r.name.split(' (')[0], avg: n ? sum / n : 0, min: n ? mn : 0, max: mx };
  });
  const zoneStats = (ctx.zones || []).filter((z) => (z.level || 'main') === level).map((z) => {
    let n = 0, sum = 0, mn = Infinity, mx = 0;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const v = val[j * nx + i]; if (Number.isNaN(v)) continue;
      if (!pip([(i + 0.5) * step, (j + 0.5) * step], z.polygon)) continue;
      n++; sum += v; mn = Math.min(mn, v); mx = Math.max(mx, v);
    }
    return { id: z.id, name: z.name, avg: n ? sum / n : 0, min: n ? mn : 0, max: mx, target: z.target };
  });
  return { nx, ny, step, val, plane, level, z: pz, stats, zoneStats };
}

// colour ramp for foot-candles (log-ish)
export const FC_STOPS = [[0, [20, 24, 60]], [2, [40, 60, 160]], [5, [40, 120, 220]], [10, [40, 190, 190]], [20, [70, 200, 90]], [30, [230, 220, 60]], [50, [245, 150, 40]], [80, [230, 60, 50]], [150, [255, 255, 255]]];
export function fcColor(v) {
  for (let i = 1; i < FC_STOPS.length; i++) {
    const [a, ca] = FC_STOPS[i - 1], [b, cb] = FC_STOPS[i];
    if (v <= b) { const t = Math.max(0, (v - a) / (b - a)); return ca.map((c, k) => Math.round(c + (cb[k] - c) * t)); }
  }
  return FC_STOPS.at(-1)[1];
}

// ------------------------------------------------------------------ sun position (after SunCalc, V. Agafonkin, BSD)
const rad = Math.PI / 180;
export function sunPosition(date, lat, lng) {
  const d = date.valueOf() / 86400000 - 0.5 + 2440588 - 2451545;
  const e = rad * 23.4397;
  const M = rad * (357.5291 + 0.98560028 * d);
  const C = rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  const Lsun = M + C + rad * 102.9372 + Math.PI;
  const dec = Math.asin(Math.sin(e) * Math.sin(Lsun));
  const ra = Math.atan2(Math.sin(Lsun) * Math.cos(e), Math.cos(Lsun));
  const lw = rad * -lng, phi = rad * lat;
  const H = rad * (280.16 + 360.9856235 * d) - lw - ra;
  const azimuth = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi)); // from south, +west
  const altitude = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  return { azimuth, altitude };
}
/** unit vector toward the sun in model coords (x east, y north, z up); northOffset = degrees model-north is rotated east of true north */
export function sunVector(date, lat, lng, northOffset = 0) {
  const { azimuth, altitude } = sunPosition(date, lat, lng);
  const az = azimuth - northOffset * rad;
  return { v: [-Math.sin(az) * Math.cos(altitude), -Math.cos(az) * Math.cos(altitude), Math.sin(altitude)], altitude, azimuth };
}
export function compass(azFromSouthWest) {
  const bearing = ((azFromSouthWest / rad) + 180 + 360) % 360; // convert to compass bearing (N=0, E=90)
  return ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'][Math.round(bearing / 22.5) % 16];
}

// ------------------------------------------------------------------ geometry helpers
function smooth(t) { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); }
export function pip([x, y], P) {
  let inside = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    const [xi, yi] = P[i], [xj, yj] = P[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
// returns parameter t along segment c→d where a→b crosses it (strictly), else null
function segInter(a, b, c, d) {
  const r = [b[0] - a[0], b[1] - a[1]], s = [d[0] - c[0], d[1] - c[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-9) return null;
  const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
  if (t > 1e-4 && t < 1 - 1e-4 && u > 0 && u < 1) return u;
  return null;
}

/** area-weighted inter-reflected ("bounce") illuminance in fc for a level, via the lumen method (ρ≈0.45) */
export function bounceFc(R, objects, ctx, level = 'main') {
  const rooms = R.rooms.filter((r) => r.level === level);
  let num = 0, den = 0;
  for (const r of rooms) {
    let lm = 0;
    for (const o of objects) {
      if (!isLight(o) || (o.level || 'main') !== level) continue;
      const res = resolveFixture(o, ctx);
      if (pip([res.x, res.y], r.polygon)) lm += effectiveLumens(o, ctx) * 0.85;
    }
    const per = r.polygon.reduce((s, p, i) => s + Math.hypot(p[0] - r.polygon[(i + 1) % r.polygon.length][0], p[1] - r.polygon[(i + 1) % r.polygon.length][1]), 0);
    const hgt = r.ceiling?.type === 'vault' ? (R.env.plateH + R.env.ridgeH) / 2 : (r.ceiling?.h ?? 8);
    const surf = 2 * r.area + per * hgt;
    num += (lm * 0.45) / (0.55 * surf) * r.area; den += r.area;
  }
  return den ? num / den : 0;
}
