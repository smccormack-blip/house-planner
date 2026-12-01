// Physically based finish library with procedurally generated textures (no downloads; runs offline).
// Every texture is authored in real-world feet: geometry UVs are in feet, texture.repeat = 1 / tileSize.
import * as THREE from '@hp/vendor/three.module.js';

// ------------------------------------------------------------------ noise
function hash(x, y, seed) { let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0; h = (h ^ (h >>> 13)) * 1274126177; h ^= h >>> 16; return (h >>> 0) / 4294967295; }
function vnoise(x, y, px, py, seed) { // periodic value noise
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const w = (a) => ((a % px) + px) % px, h = (b) => ((b % py) + py) % py;
  const s = (t) => t * t * (3 - 2 * t);
  const a = hash(w(xi), h(yi), seed), b = hash(w(xi + 1), h(yi), seed), c = hash(w(xi), h(yi + 1), seed), d = hash(w(xi + 1), h(yi + 1), seed);
  const u = s(xf), v = s(yf);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y, px, py, oct = 4, seed = 1) { let v = 0, amp = 0.5, f = 1, norm = 0; for (let i = 0; i < oct; i++) { v += amp * vnoise(x * f, y * f, px * f, py * f, seed + i * 17); norm += amp; amp *= 0.5; f *= 2; } return v / norm; }
const rnd = (s) => { let t = s; return () => { t = (t * 16807) % 2147483647; return (t - 1) / 2147483646; }; };
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));

// A generated surface: albedo (RGB 0..1), height (0..1), rough (0..1) sampled per pixel
function surface(W, H, fn) {
  const albedo = new Float32Array(W * H * 3), height = new Float32Array(W * H), rough = new Float32Array(W * H);
  const out = { a: [0, 0, 0], h: 0.5, r: 0.5 };
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    out.a = [0.5, 0.5, 0.5]; out.h = 0.5; out.r = 0.5;
    fn(i / W, j / H, i, j, out);
    const k = j * W + i;
    albedo[k * 3] = out.a[0]; albedo[k * 3 + 1] = out.a[1]; albedo[k * 3 + 2] = out.a[2];
    height[k] = out.h; rough[k] = out.r;
  }
  return { W, H, albedo, height, rough };
}

function toTextures(s, tileFt, { normalStrength = 2, srgb = true } = {}) {
  const { W, H } = s;
  const mk = (fill) => { const c = document.createElement('canvas'); c.width = W; c.height = H; const ctx = c.getContext('2d'); const img = ctx.createImageData(W, H); fill(img.data); ctx.putImageData(img, 0, 0); return c; };
  const albedo = mk((d) => { for (let k = 0; k < W * H; k++) { d[k * 4] = clamp(s.albedo[k * 3]) * 255; d[k * 4 + 1] = clamp(s.albedo[k * 3 + 1]) * 255; d[k * 4 + 2] = clamp(s.albedo[k * 3 + 2]) * 255; d[k * 4 + 3] = 255; } });
  const rough = mk((d) => { for (let k = 0; k < W * H; k++) { const v = clamp(s.rough[k]) * 255; d[k * 4] = v; d[k * 4 + 1] = v; d[k * 4 + 2] = v; d[k * 4 + 3] = 255; } });
  const normal = mk((d) => {
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const hgt = (x, y) => s.height[((y + H) % H) * W + ((x + W) % W)];
      const dx = (hgt(i + 1, j) - hgt(i - 1, j)) * normalStrength, dy = (hgt(i, j + 1) - hgt(i, j - 1)) * normalStrength;
      let nx = -dx, ny = dy, nz = 1; const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
      const k = (j * W + i) * 4; d[k] = (nx * 0.5 + 0.5) * 255; d[k + 1] = (ny * 0.5 + 0.5) * 255; d[k + 2] = (nz * 0.5 + 0.5) * 255; d[k + 3] = 255;
    }
  });
  const tex = (c, isColor) => { const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1 / tileFt[0], 1 / tileFt[1]); t.anisotropy = 8; if (isColor && srgb) t.colorSpace = THREE.SRGBColorSpace; return t; };
  return { map: tex(albedo, true), roughnessMap: tex(rough, false), normalMap: tex(normal, false), swatch: albedo };
}

const hex = (h) => { const c = new THREE.Color(h); return [c.r, c.g, c.b]; };
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];

// ------------------------------------------------------------------ generators
function woodPlanks({ base, dark, plankIn = 5, tileFt = 8, rows = 10, contrast = 1, knots = 0.3, seed = 3, W = 1024 }) {
  const plankFt = plankIn / 12, tileV = rows * plankFt;
  const H = Math.round(W * tileV / tileFt);
  const R = rnd(seed * 7919);
  // per-row butt joints (wrap around the tile) and per-plank tint
  const rowsData = [];
  for (let r = 0; r < rows; r++) {
    const cuts = []; let x = R() * tileFt;
    const start = x; cuts.push(x % tileFt);
    while (x < start + tileFt - 2.2) { x += 2 + R() * 4.5; if (x < start + tileFt - 1.5) cuts.push(x % tileFt); }
    cuts.sort((a, b) => a - b);
    rowsData.push({ cuts, tints: cuts.map(() => (R() - 0.5) * 0.22 * contrast), seeds: cuts.map(() => Math.floor(R() * 1000)) });
  }
  const B = hex(base), D = hex(dark);
  return { tile: [tileFt, tileV], s: surface(W, H, (u, v, i, j, o) => {
    const xf = u * tileFt, yf = v * tileV;
    const r = Math.min(rows - 1, Math.floor(yf / plankFt)), row = rowsData[r];
    let pi = row.cuts.length - 1; for (let k = 0; k < row.cuts.length; k++) if (xf >= row.cuts[k]) pi = k;
    const tint = row.tints[pi], ps = row.seeds[pi];
    const vy = (yf - r * plankFt) / plankFt; // 0..1 across plank
    // grain: long stretched noise + ring-like streaks
    const g1 = fbm(xf * 0.9, vy * 6 + ps, tileFt * 0.9, 1e6, 4, ps);
    const streak = 0.5 + 0.5 * Math.sin((vy * 18 + g1 * 6 + ps) * 1.2);
    let grain = 0.55 * g1 + 0.45 * streak * streak;
    // knots
    if (knots > 0) { const kx = ((ps * 13.37) % tileFt), ky = 0.35 + ((ps * 7.1) % 0.3); const dk = Math.hypot((xf - kx) * 3, (vy - ky) * 1.3); if (dk < 0.25 && (ps % 5) < knots * 5) grain = grain * 0.5 + (1 - dk / 0.25) * 0.9; }
    let col = mix(B, D, clamp(grain * 0.75 * contrast + 0.1));
    col = mul(col, 1 + tint);
    // seams
    const seamY = Math.min(vy, 1 - vy) * plankFt * 12; // inches from long edge
    let dx = Infinity; for (const c of row.cuts) { const d = Math.abs(((xf - c + tileFt / 2) % tileFt + tileFt) % tileFt - tileFt / 2); dx = Math.min(dx, d); }
    const seam = Math.min(seamY, dx * 12);
    const sv = clamp(seam / 0.06);
    col = mul(col, 0.55 + 0.45 * sv);
    o.a = col; o.h = 0.35 + 0.15 * sv + grain * 0.06; o.r = 0.42 + grain * 0.18 + (1 - sv) * 0.3;
  }) };
}

function grainTex({ base, dark, tileFt = 3, seed = 5, W = 512 }) {
  const B = hex(base), D = hex(dark);
  return { tile: [tileFt, tileFt], s: surface(W, W, (u, v, i, j, o) => {
    const g = fbm(u * 3, v * 40, 3, 40, 4, seed); const st = 0.5 + 0.5 * Math.sin((v * 60 + g * 8) * 1.0);
    const k = 0.55 * g + 0.45 * st * st;
    o.a = mix(B, D, clamp(k * 0.8)); o.h = 0.5 + k * 0.05; o.r = 0.45 + k * 0.15;
  }) };
}

function boards({ base, dark, boardIn = 6, gapIn = 0.12, vertical = false, tileFt = 8, lap = false, batten = false, grain = 0.6, seed = 9, W = 1024 }) {
  const bFt = boardIn / 12; const rows = Math.max(2, Math.round(tileFt / bFt)); const tile = rows * bFt;
  const B = hex(base), D = hex(dark || base);
  const R = rnd(seed); const tints = Array.from({ length: rows }, () => (R() - 0.5) * 0.12);
  return { tile: [tile, tile], s: surface(W, W, (u, v, i, j, o) => {
    const along = vertical ? v : u, across = vertical ? u : v;
    const af = across * tile, r = Math.min(rows - 1, Math.floor(af / bFt)), t = (af - r * bFt) / bFt;
    const g = grain > 0 ? fbm(along * tile * 0.8, t * 5 + r * 3.1, tile * 0.8, 1e6, 3, seed + r) : 0.5;
    let col = mul(mix(B, D, clamp((g - 0.3) * grain)), 1 + tints[r]);
    let h = 0.5, rough = 0.6 + g * 0.1;
    const edgeIn = Math.min(t, 1 - t) * boardIn;
    if (lap) { h = 0.2 + 0.8 * t; if (t < 0.06) { col = mul(col, 0.55); } } // clapboard: wedge profile with shadow line
    else { const gv = clamp(edgeIn / Math.max(0.05, gapIn)); h = 0.3 + 0.2 * gv; col = mul(col, 0.6 + 0.4 * gv); rough += (1 - gv) * 0.2; }
    if (batten) { const bt = Math.abs(t - 0) * boardIn; if (bt < 1.25 || (1 - t) * boardIn < 1.25) { h = 0.85; col = mul(col, 1.03); } }
    o.a = col; o.h = h; o.r = rough;
  }) };
}

function tiles({ base, grout, tileIn = [12, 12], groutIn = 0.12, pattern = 'grid', varAmt = 0.05, gloss = 0.25, seed = 11, W = 1024, countX = 4, countY = 4 }) {
  const tw = tileIn[0] / 12, th = tileIn[1] / 12;
  // hex: flat-top grid, side s, periodic every 3s horizontally and √3·s vertically
  const hs = tw / Math.sqrt(3);
  const tile = pattern === 'hex' ? [3 * hs * Math.max(1, Math.round(countX / 2)), Math.sqrt(3) * hs * countY] : [tw * countX, th * countY];
  const Hpx = Math.round(W * tile[1] / tile[0]);
  const B = hex(base), G = hex(grout);
  return { tile, s: surface(W, Hpx, (u, v, i, j, o) => {
    const x = u * tile[0], y = v * tile[1];
    let edge, id;
    if (pattern === 'hex') {
      // flat-top hex grid with spacing tw (across flats)
      const s = tw / Math.sqrt(3); const q = (2 / 3 * x) / s, r = (-1 / 3 * x + Math.sqrt(3) / 3 * y) / s;
      let rx = Math.round(q), rz = Math.round(r), ry = Math.round(-q - r);
      const dx = Math.abs(rx - q), dz = Math.abs(rz - r), dy = Math.abs(ry + q + r);
      if (dx > dy && dx > dz) rx = -ry - rz; else if (dz > dy) rz = -rx - ry;
      const cx = s * 1.5 * rx, cy = s * Math.sqrt(3) * (rz + rx / 2);
      const px = Math.abs(x - cx), py = Math.abs(y - cy);
      const dHex = Math.max(py, px * Math.sqrt(3) / 2 + py / 2); // distance to centre in "flat" units
      edge = (tw / 2 - dHex) * 12; id = rx * 31 + rz * 17;
    } else {
      const off = pattern === 'running' ? (Math.floor(y / th) % 2) * tw / 2 : 0;
      const xx = x + off, cxi = Math.floor(xx / tw), cyi = Math.floor(y / th);
      const fx = xx - cxi * tw, fy = y - cyi * th;
      edge = Math.min(fx, tw - fx, fy, th - fy) * 12; id = cxi * 31 + cyi * 17;
    }
    const g = clamp(edge / groutIn);
    const tvar = (hash(id, 7, seed) - 0.5) * varAmt * 2;
    const n = fbm(u * 40, v * 40, 40, 40, 3, seed) - 0.5;
    const tileCol = mul(B, 1 + tvar + n * 0.04);
    o.a = mix(G, tileCol, g); o.h = 0.2 + 0.6 * clamp(edge / (groutIn * 2.5)); o.r = g > 0.5 ? gloss + n * 0.05 : 0.9;
  }) };
}

function stone({ base, vein, veins = 1, speckle = 0, tileFt = 6, rough = 0.3, blotch = 0.1, seed = 13, W = 1024 }) {
  const B = hex(base), V = hex(vein);
  return { tile: [tileFt, tileFt], s: surface(W, W, (u, v, i, j, o) => {
    const n = fbm(u * 3, v * 3, 3, 3, 5, seed);
    let col = mul(B, 1 + (n - 0.5) * blotch);
    if (veins > 0) { const w = fbm(u * 4 + n * 2, v * 4, 4, 4, 5, seed + 3); const vv = Math.pow(1 - Math.abs(Math.sin((u * 5 + v * 2 + w * 4) * Math.PI)), 18) * veins; col = mix(col, V, clamp(vv)); }
    if (speckle > 0) { const sp = hash(i, j, seed); if (sp > 1 - speckle) col = mix(col, V, 0.6); else if (sp < speckle * 0.5) col = mul(col, 1.06); }
    o.a = col; o.h = 0.5 + (n - 0.5) * 0.02; o.r = rough + (n - 0.5) * 0.06;
  }) };
}

function noiseSurface({ base, amp = 0.04, scale = 30, tileFt = 2, rough = 0.85, hAmp = 0.5, seed = 17, W = 512, tint2 }) {
  const B = hex(base), T = tint2 ? hex(tint2) : null;
  return { tile: [tileFt, tileFt], s: surface(W, W, (u, v, i, j, o) => {
    const n = fbm(u * scale, v * scale, scale, scale, 4, seed), m = fbm(u * 4, v * 4, 4, 4, 3, seed + 5);
    o.a = T ? mix(B, T, clamp(m * 1.2 - 0.2)) : mul(B, 1 + (n - 0.5) * amp * 2);
    o.h = 0.5 + (n - 0.5) * hAmp; o.r = rough + (n - 0.5) * 0.08;
  }) };
}

function seams({ base, spacingIn = 16, tileFt = 8, rib = 0.6, rough = 0.45, seed = 19, W = 512 }) {
  const B = hex(base), sp = spacingIn / 12, n = Math.round(tileFt / sp), tile = n * sp;
  return { tile: [tile, tile], s: surface(W, W, (u, v, i, j, o) => {
    const x = (u * tile) % sp, d = Math.min(x, sp - x) * 12; // inches from rib
    const ribH = clamp(1 - d / rib);
    o.a = mul(B, 1 + ribH * 0.12 + (fbm(u * 8, v * 8, 8, 8, 2, seed) - 0.5) * 0.04); o.h = 0.4 + 0.6 * ribH; o.r = rough;
  }) };
}

function shingles({ base, dark, rowIn = 5, tabIn = 12, tileFt = 6, seed = 23, W = 1024, cedar = false }) {
  const B = hex(base), D = hex(dark), rf = rowIn / 12, tf = tabIn / 12;
  const rows = Math.round(tileFt / rf), tile = rows * rf;
  return { tile: [tile, tile], s: surface(W, W, (u, v, i, j, o) => {
    const y = v * tile, r = Math.floor(y / rf), fy = (y - r * rf) / rf;
    const off = (r % 2) * tf / 2 + (cedar ? hash(r, 3, seed) * tf : 0);
    const x = u * tile + off, w = cedar ? tf * (0.6 + hash(Math.floor(x / tf), r, seed) * 0.8) : tf;
    const c = Math.floor(x / w), fx = (x - c * w) / w;
    const id = c * 13 + r * 7;
    const g = fbm(u * (cedar ? 6 : 60), v * (cedar ? 60 : 60), cedar ? 6 : 60, 60, 3, seed);
    let col = mul(mix(B, D, (hash(id, 1, seed)) * 0.6 + g * 0.3), 1);
    const edge = Math.min(fx, 1 - fx) * w * 12;
    if (edge < 0.15) col = mul(col, 0.5);
    if (fy < 0.12) col = mul(col, 0.6 + fy * 3);
    o.a = col; o.h = 0.3 + 0.7 * fy; o.r = cedar ? 0.8 : 0.9;
  }) };
}

function cabinetDoors({ base, doorFt = [1.5, 2.6], frameIn = 2.6, shaker = true, grain = 0, dark, seed = 29, W = 512 }) {
  const B = hex(base), D = hex(dark || base);
  const H = Math.round(W * doorFt[1] / doorFt[0]);
  return { tile: doorFt, s: surface(W, H, (u, v, i, j, o) => {
    const x = u * doorFt[0] * 12, y = v * doorFt[1] * 12, wIn = doorFt[0] * 12, hIn = doorFt[1] * 12;
    const e = Math.min(x, wIn - x, y, hIn - y); // inches from door edge
    let h = 0.6, col = B;
    if (grain > 0) col = mix(B, D, clamp(fbm(u * 2, v * 30, 2, 30, 3, seed) * grain));
    if (e < 0.09) { h = 0.1; col = mul(col, 0.45); } // reveal between doors
    else if (shaker && e > frameIn) { h = 0.45; if (e < frameIn + 0.2) { h = 0.5; col = mul(col, 0.88); } }
    o.a = col; o.h = h; o.r = grain > 0 ? 0.5 : 0.42;
  }) };
}

// ------------------------------------------------------------------ library
// slot: floor | wall | ceiling | counter | cabinet | trim | window | exterior | roof | deck | ground
// tint: colour multiplies a near-white albedo (paint / stained products)
export const LIBRARY = {
  // floors
  'oak-light':     { name: 'White oak, light', slots: ['floor', 'stair'], gen: () => woodPlanks({ base: '#d9bf99', dark: '#b8956a', plankIn: 5, contrast: 0.9 }), normal: 1.2 },
  'oak-natural':   { name: 'Oak, natural', slots: ['floor', 'stair'], gen: () => woodPlanks({ base: '#c79a66', dark: '#9c6f42', plankIn: 5, seed: 4 }), normal: 1.2 },
  'maple':         { name: 'Maple, pale', slots: ['floor', 'stair'], gen: () => woodPlanks({ base: '#e6d2b2', dark: '#cfb48b', plankIn: 3.25, rows: 14, contrast: 0.6, knots: 0, seed: 6 }), normal: 1 },
  'walnut':        { name: 'Walnut', slots: ['floor', 'stair'], gen: () => woodPlanks({ base: '#7a573c', dark: '#4b3122', plankIn: 5, seed: 8 }), normal: 1.2 },
  'pine-wide':     { name: 'Wide-plank pine', slots: ['floor', 'stair'], gen: () => woodPlanks({ base: '#dcb27a', dark: '#b07c46', plankIn: 10, rows: 6, knots: 0.8, seed: 12 }), normal: 1.4 },
  'hex-tile-white':{ name: 'Hex mosaic, white', slots: ['floor', 'wall'], gen: () => tiles({ base: '#f1f0ec', grout: '#b9b6ae', tileIn: [2, 2], groutIn: 0.08, pattern: 'hex', countX: 12, countY: 14 }), normal: 2 },
  'porcelain-grey':{ name: 'Porcelain 24", warm grey', slots: ['floor'], gen: () => tiles({ base: '#a9a49b', grout: '#8d887f', tileIn: [24, 24], groutIn: 0.1, countX: 2, countY: 2, varAmt: 0.03, gloss: 0.35 }), normal: 1.5 },
  'slate':         { name: 'Slate tile', slots: ['floor'], gen: () => tiles({ base: '#4e5357', grout: '#3a3d40', tileIn: [16, 16], groutIn: 0.18, countX: 3, countY: 3, varAmt: 0.12, gloss: 0.55 }), normal: 2 },
  'concrete':      { name: 'Polished concrete', slots: ['floor', 'counter'], gen: () => noiseSurface({ base: '#a7a39c', tint2: '#8f8b84', amp: 0.06, scale: 18, tileFt: 6, rough: 0.35, hAmp: 0.05 }), normal: 0.6 },
  'carpet-oat':    { name: 'Carpet, oatmeal', slots: ['floor'], gen: () => noiseSurface({ base: '#cdbfa8', amp: 0.08, scale: 160, tileFt: 2, rough: 0.98, hAmp: 1 }), normal: 1.5 },
  // walls
  'paint':         { name: 'Painted drywall (eggshell)', slots: ['wall', 'ceiling'], tint: '#f0ede6', gen: () => noiseSurface({ base: '#ffffff', amp: 0.01, scale: 90, tileFt: 2, rough: 0.82, hAmp: 0.35 }), normal: 0.35 },
  'limewash':      { name: 'Limewash plaster', slots: ['wall', 'ceiling'], tint: '#e9e2d6', gen: () => noiseSurface({ base: '#ffffff', tint2: '#f2efea', amp: 0.04, scale: 10, tileFt: 6, rough: 0.92, hAmp: 0.08 }), normal: 0.25 },
  'shiplap':       { name: 'Shiplap, painted', slots: ['wall', 'ceiling'], tint: '#f1efe9', gen: () => boards({ base: '#ffffff', boardIn: 7.25, gapIn: 0.15, grain: 0 }), normal: 2 },
  'pine-paneling': { name: 'Knotty pine T&G', slots: ['wall', 'ceiling'], gen: () => boards({ base: '#d9a96f', dark: '#a8713c', boardIn: 5.5, gapIn: 0.1, vertical: false, grain: 0.9 }), normal: 1.5 },
  'cedar-tg':      { name: 'Cedar T&G', slots: ['ceiling', 'wall'], gen: () => boards({ base: '#b9825a', dark: '#7d4e2e', boardIn: 5.5, gapIn: 0.1, grain: 1, seed: 31 }), normal: 1.5 },
  'whitewash-tg':  { name: 'Whitewashed pine T&G', slots: ['ceiling', 'wall'], gen: () => boards({ base: '#ece5d8', dark: '#cdbb9e', boardIn: 5.5, gapIn: 0.1, grain: 0.7, seed: 33 }), normal: 1.5 },
  'subway-white':  { name: 'Subway tile 3×6, white', slots: ['wall'], gen: () => tiles({ base: '#f3f2ee', grout: '#d6d3cc', tileIn: [6, 3], groutIn: 0.08, pattern: 'running', countX: 4, countY: 8, gloss: 0.12 }), normal: 2 },
  // counters
  'quartz-white':  { name: 'Quartz, white', slots: ['counter'], gen: () => stone({ base: '#efede8', vein: '#c9c5bd', veins: 0, speckle: 0.03, rough: 0.18, blotch: 0.03 }), normal: 0.2 },
  'marble-carrara':{ name: 'Marble, Carrara', slots: ['counter', 'wall'], gen: () => stone({ base: '#eceae6', vein: '#8e9196', veins: 0.85, rough: 0.12, blotch: 0.06 }), normal: 0.2 },
  'soapstone':     { name: 'Soapstone', slots: ['counter'], gen: () => stone({ base: '#41464a', vein: '#7d8488', veins: 0.5, rough: 0.5, blotch: 0.12, seed: 41 }), normal: 0.2 },
  'butcher-block': { name: 'Butcher block, maple', slots: ['counter'], gen: () => woodPlanks({ base: '#dcbb8c', dark: '#b88d5a', plankIn: 1.75, rows: 20, tileFt: 6, knots: 0, contrast: 0.7, seed: 43 }), normal: 0.6 },
  // cabinets
  'shaker':        { name: 'Shaker, painted', slots: ['cabinet'], tint: '#e8e4db', gen: () => cabinetDoors({ base: '#ffffff' }), normal: 2.5 },
  'slab':          { name: 'Slab, painted', slots: ['cabinet'], tint: '#ece9e2', gen: () => cabinetDoors({ base: '#ffffff', shaker: false }), normal: 2.5 },
  'oak-slab':      { name: 'Rift oak slab', slots: ['cabinet'], gen: () => cabinetDoors({ base: '#c9a578', dark: '#a27a4c', shaker: false, grain: 0.8 }), normal: 2 },
  'walnut-slab':   { name: 'Walnut slab', slots: ['cabinet'], gen: () => cabinetDoors({ base: '#7a573c', dark: '#4d3324', shaker: false, grain: 0.9 }), normal: 2 },
  // trim / windows
  'trim-paint':    { name: 'Painted trim (satin)', slots: ['trim'], tint: '#f3f1eb', gen: null, rough: 0.4 },
  'trim-oak':      { name: 'Oak trim', slots: ['trim'], gen: () => grainTex({ base: '#cfa979', dark: '#a7804f' }), normal: 0.5 },
  'wood-fir':      { name: 'Wood (Douglas fir), clear finish', slots: ['window', 'trim'], gen: () => grainTex({ base: '#cfa173', dark: '#a87c4e', seed: 7 }), normal: 0.5 },
  'frame-black':   { name: 'Black (painted)', slots: ['window', 'trim', 'exttrim'], tint: '#2a2c2f', gen: null, rough: 0.45 },
  'frame-white':   { name: 'White (painted)', slots: ['window', 'trim', 'exttrim'], tint: '#f1f0ec', gen: null, rough: 0.4 },
  // exterior
  'board-batten':  { name: 'Board & batten', slots: ['exterior'], tint: '#3c4148', gen: () => boards({ base: '#ffffff', dark: '#e8e8e8', boardIn: 12, gapIn: 0.05, vertical: true, batten: true, grain: 0.15 }), normal: 3 },
  'lap-smartside': { name: 'Lap siding (LP SmartSide)', slots: ['exterior'], tint: '#7b3b3a', gen: () => boards({ base: '#ffffff', boardIn: 7, lap: true, grain: 0.35 }), normal: 4 },
  'clapboard':     { name: 'Clapboard', slots: ['exterior'], tint: '#e9e6df', gen: () => boards({ base: '#ffffff', boardIn: 5, lap: true, grain: 0.1 }), normal: 4 },
  'cedar-shingle': { name: 'Cedar shingles', slots: ['exterior', 'roof'], gen: () => shingles({ base: '#a8794f', dark: '#6f4b2e', rowIn: 5, tabIn: 7, cedar: true }), normal: 3 },
  'vertical-cedar':{ name: 'Vertical cedar', slots: ['exterior'], gen: () => boards({ base: '#b07a4f', dark: '#7a4f2f', boardIn: 6, gapIn: 0.25, vertical: true, grain: 0.9 }), normal: 2 },
  // roof
  'standing-seam': { name: 'Standing-seam metal', slots: ['roof'], tint: '#2d3136', gen: () => seams({ base: '#ffffff' }), normal: 4, metal: 0.55, rough: 0.4 },
  'asphalt':       { name: 'Architectural shingles', slots: ['roof'], tint: '#47484a', gen: () => shingles({ base: '#ffffff', dark: '#b8b8b8', rowIn: 5.6, tabIn: 13 }), normal: 2.5 },
  // deck / ground
  'deck-wood':     { name: 'Deck boards', slots: ['deck'], gen: () => boards({ base: '#9c7656', dark: '#6e5038', boardIn: 5.5, gapIn: 0.25, grain: 0.8, seed: 51 }), normal: 2.5 },
  'deck-composite':{ name: 'Composite decking, grey', slots: ['deck'], gen: () => boards({ base: '#8b8781', dark: '#6f6b65', boardIn: 5.5, gapIn: 0.25, grain: 0.5, seed: 53 }), normal: 2.5 },
  'grass':         { name: 'Grass', slots: ['ground'], gen: () => noiseSurface({ base: '#6f7d4f', tint2: '#8b8d5a', amp: 0.15, scale: 80, tileFt: 10, rough: 1, hAmp: 1, W: 512 }), normal: 1 },
  // furniture helpers (not user slots)
  'fabric':        { name: 'Upholstery weave', slots: [], tint: '#ffffff', gen: () => noiseSurface({ base: '#ffffff', amp: 0.03, scale: 220, tileFt: 1, rough: 0.95, hAmp: 1, W: 256 }), normal: 1.2 },
  'wood-furniture':{ name: 'Furniture wood', slots: [], tint: '#ffffff', gen: () => grainTex({ base: '#ffffff', dark: '#c9c1b6', tileFt: 2.5, seed: 61 }), normal: 0.3 },
};

export const SLOT_LABELS = { floor: 'Floor', wall: 'Walls', ceiling: 'Ceiling', counter: 'Countertops', cabinet: 'Cabinetry', trim: 'Trim & doors', window: 'Window & door frames', exttrim: 'Exterior trim & window cladding', exterior: 'Exterior cladding', roof: 'Roof', deck: 'Deck', stair: 'Stair treads', ground: 'Ground' };
export const optionsFor = (slot) => Object.entries(LIBRARY).filter(([, m]) => m.slots.includes(slot)).map(([id, m]) => ({ id, ...m }));

// ------------------------------------------------------------------ material cache
const texCache = new Map();
function texturesFor(id) {
  const def = LIBRARY[id];
  if (!def?.gen) return null;
  if (!texCache.has(id)) { const { tile, s } = def.gen(); texCache.set(id, toTextures(s, tile)); }
  return texCache.get(id);
}
export function swatchURL(id, tint) {
  const def = LIBRARY[id]; if (!def) return '';
  const key = 'sw:' + id + (tint || '');
  if (texCache.has(key)) return texCache.get(key);
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
  const t = texturesFor(id);
  if (t) { g.drawImage(t.swatch, 0, 0, Math.min(t.swatch.width, 256), Math.min(t.swatch.height, 256), 0, 0, 64, 64); }
  else { g.fillStyle = '#fff'; g.fillRect(0, 0, 64, 64); }
  const col = tint || def.tint;
  if (col && t) { g.globalCompositeOperation = 'multiply'; g.fillStyle = col; g.fillRect(0, 0, 64, 64); }
  else if (col) { g.fillStyle = col; g.fillRect(0, 0, 64, 64); }
  const url = c.toDataURL(); texCache.set(key, url); return url;
}

const matCache = new Map();
/** value: { id, color? } (or a plain id string) → shared THREE material */
export function finishMaterial(value, extra = {}) {
  const v = typeof value === 'string' ? { id: value } : (value || { id: 'paint' });
  const def = LIBRARY[v.id] || LIBRARY.paint;
  const color = v.color || def.tint || '#ffffff';
  const key = `${v.id}|${color}|${JSON.stringify(extra)}`;
  if (matCache.has(key)) return matCache.get(key);
  const t = texturesFor(v.id);
  const m = new THREE.MeshStandardMaterial({
    color: new THREE.Color(color),
    roughness: def.rough ?? 1, metalness: def.metal ?? 0,
    ...(t ? { map: t.map, roughnessMap: t.roughnessMap, normalMap: t.normalMap, normalScale: new THREE.Vector2(def.normal ?? 1, def.normal ?? 1) } : {}),
    side: extra.side ?? THREE.FrontSide,
  });
  if (extra.polygonOffset) { m.polygonOffset = true; m.polygonOffsetFactor = -1; m.polygonOffsetUnits = -1; }
  m.userData.finish = v.id;
  matCache.set(key, m);
  return m;
}

// ------------------------------------------------------------------ geometry helpers
/** box-project UVs in local units (ft) so world-scaled textures tile correctly on any box/extrusion */
export function boxUV(geo) {
  const p = geo.attributes.position, n = geo.attributes.normal; if (!p || !n) return geo;
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i));
    let u, v;
    if (ay >= ax && ay >= az) { u = p.getX(i); v = p.getZ(i); }
    else if (ax >= az) { u = p.getZ(i); v = p.getY(i); }
    else { u = p.getX(i); v = p.getY(i); }
    uv[i * 2] = u; uv[i * 2 + 1] = v;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

export function flipFaces(geo) {
  const idx = geo.index;
  if (idx) { for (let i = 0; i < idx.count; i += 3) { const a = idx.getX(i + 1); idx.setX(i + 1, idx.getX(i + 2)); idx.setX(i + 2, a); } idx.needsUpdate = true; }
  const n = geo.attributes.normal; if (n) { for (let i = 0; i < n.count; i++) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i)); n.needsUpdate = true; }
  return geo;
}

export const DEFAULT_ASSIGNMENTS = {
  floors: { great: { id: 'oak-light' }, vest: { id: 'oak-light' }, bath: { id: 'hex-tile-white' }, roomW: { id: 'oak-light' }, roomE: { id: 'oak-light' }, entry: { id: 'slate' }, mud: { id: 'slate' }, family: { id: 'oak-light' }, utility: { id: 'concrete' }, loft: { id: 'oak-light' } },
  walls: { id: 'paint', color: '#efece5' },
  exterior: { id: 'lap-smartside', color: '#7b3b3a' }, // as built: red LP SmartSide lap siding
  exttrim: { id: 'frame-black', color: '#1d1e20' },      // black trim + Marvin "Ebony" clad window exteriors
  ceiling: { id: 'paint', color: '#f7f6f2' },
  trim: { id: 'trim-paint', color: '#f3f1eb' },
  window: { id: 'wood-fir', color: '#d9b98c' },          // Marvin pine interior, wheat stain
  counter: { id: 'quartz-white' },
  cabinet: { id: 'shaker', color: '#e8e4db' },
  island: { id: 'shaker', color: '#55606a' },
  stair: { id: 'oak-light' },
  roof: { id: 'standing-seam', color: '#1f2022' },
  deck: { id: 'deck-wood' },
};

// One-click coordinated palettes (applied as ordinary, undoable assignments)
export const SCHEMES = {
  'as-built': { name: 'As built', note: 'Red lap siding, black trim and windows, black metal roof', a: DEFAULT_ASSIGNMENTS },
  'light-airy': { name: 'Light & airy', note: 'White oak, warm white walls, quartz, charcoal siding', a: { ...DEFAULT_ASSIGNMENTS, exterior: { id: 'board-batten', color: '#3c4148' }, roof: { id: 'standing-seam', color: '#2d3136' } } },
  'vt-cabin': { name: 'Vermont cabin', note: 'Wide pine floors, knotty-pine vault, soapstone, cedar siding', a: {
    floors: { great: { id: 'pine-wide' }, vest: { id: 'pine-wide' }, bath: { id: 'slate' }, roomW: { id: 'pine-wide' }, roomE: { id: 'pine-wide' }, entry: { id: 'slate' } },
    walls: { id: 'limewash', color: '#ebe4d7' }, ceiling: { id: 'pine-paneling' }, trim: { id: 'trim-oak' }, window: { id: 'wood-fir' },
    counter: { id: 'soapstone' }, cabinet: { id: 'shaker', color: '#c9c1ad' }, island: { id: 'shaker', color: '#5f6b55' }, stair: { id: 'pine-wide' },
    exterior: { id: 'vertical-cedar' }, roof: { id: 'standing-seam', color: '#3a4636' }, deck: { id: 'deck-wood' } } },
  'modern-warm': { name: 'Modern warm', note: 'Walnut, black frames, marble, whitewashed ceiling', a: {
    floors: { great: { id: 'walnut' }, vest: { id: 'walnut' }, bath: { id: 'porcelain-grey' }, roomW: { id: 'walnut' }, roomE: { id: 'walnut' }, entry: { id: 'porcelain-grey' } },
    walls: { id: 'paint', color: '#f2efe9' }, ceiling: { id: 'whitewash-tg' }, trim: { id: 'trim-paint', color: '#f2efe9' }, window: { id: 'frame-black' },
    counter: { id: 'marble-carrara' }, cabinet: { id: 'walnut-slab' }, island: { id: 'slab', color: '#ece9e2' }, stair: { id: 'walnut' },
    exterior: { id: 'board-batten', color: '#1f2326' }, roof: { id: 'standing-seam', color: '#1f2326' }, deck: { id: 'deck-composite' } } },
  'scandi': { name: 'Scandinavian', note: 'Pale maple, white everything, butcher block', a: {
    floors: { great: { id: 'maple' }, vest: { id: 'maple' }, bath: { id: 'hex-tile-white' }, roomW: { id: 'maple' }, roomE: { id: 'maple' }, entry: { id: 'concrete' } },
    walls: { id: 'paint', color: '#f6f5f2' }, ceiling: { id: 'paint', color: '#fbfaf8' }, trim: { id: 'trim-paint', color: '#f6f5f2' }, window: { id: 'frame-white' },
    counter: { id: 'butcher-block' }, cabinet: { id: 'slab', color: '#f3f2ef' }, island: { id: 'oak-slab' }, stair: { id: 'maple' },
    exterior: { id: 'clapboard', color: '#e8e6e0' }, roof: { id: 'standing-seam', color: '#3b3e42' }, deck: { id: 'deck-composite' } } },
};
