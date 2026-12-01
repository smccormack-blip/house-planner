// Phase 5 documents: electrical fixture schedule (data, CSV, printable HTML) and the annotated
// lighting / electrical / furniture plan sheet (SVG → PNG / print). Pure functions of the document.
import { FIXTURES, isLight, LM_PER_WATT, lampTypeOf, pip, resolveFixture } from '@hp/src/lighting.js';
import { CATALOG } from '@hp/src/catalog.js';
import { generatePlanSVG } from '@hp/src/plan.js';
import { ftIn } from '@hp/src/model.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

const MOUNT_DESC = { ceiling: 'Ceiling, recessed/surface', pendant: 'Pendant / suspended', wall: 'Wall', floor: 'Floor (plug-in)', surface: 'Surface / furniture' };
const DEVICE_SYM = { outlet: 'Duplex receptacle', outletGFCI: 'GFCI receptacle', outletUSB: 'Receptacle + USB-C', outlet240: '240 V receptacle', switch: 'Switch / dimmer' };

/** room containing a fixture (wall items are nudged off the wall into the room they face) */
export function roomOfFixture(o, R) {
  const lvl = o.level || 'main';
  let x = o.x, y = o.y;
  if (FIXTURES[o.type]?.mount === 'wall') { const w = R.wallById[o.wall]; if (w) [x, y] = R.wallPoint(w, Math.min(w.len, o.at || 0), (o.side || 1) * (w.thickness / 2 + 0.3)); }
  return R.rooms.find((r) => r.level === lvl && pip([x, y], r.polygon)) || null;
}

/**
 * Build the fixture schedule.
 * ctx: viewer.fctx-like ({ R, levelZ, ceilingAt, groupOf, … }) for positions; falls back gracefully without it.
 */
export function buildSchedule(doc, R, ctx) {
  const objs = (doc.objects || []).filter((o) => FIXTURES[o.type]);
  const groups = Object.fromEntries((doc.lighting?.groups || []).map((g) => [g.id, g]));
  const lights = objs.filter(isLight), devices = objs.filter((o) => !isLight(o));
  const roomName = (o) => roomOfFixture(o, R)?.name.split(' (')[0] || (o.level === 'lower' ? 'Lower level' : '—');

  // fixture TYPES: one letter per distinct (type, lumens, cct, lamp) combination — like a real schedule
  const typeKey = (o) => [o.type, o.cct, lampTypeOf(o), o.metal || '', o.beam || ''].join('|');
  const typeRows = [];
  const byKey = new Map();
  const order = Object.keys(FIXTURES);
  const sorted = [...lights].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type) || ((a.cct || 0) - (b.cct || 0)));
  for (const o of sorted) {
    const k = typeKey(o);
    if (!byKey.has(k)) {
      const def = FIXTURES[o.type];
      const row = { tag: LETTERS[byKey.size] || 'T' + byKey.size, type: o.type, description: def.name, mount: MOUNT_DESC[def.mount] || def.mount,
        lamp: lampTypeOf(o), lampsPer: o.lamps || def.defaults.lamps || 1, lmMin: Infinity, lmMax: 0, cct: o.cct || 3000, wattsTotal: 0,
        beam: def.dist === 'spot' ? `${o.beam || def.defaults.beam}° beam` : '', finish: o.metal ? o.metal : '', qty: 0, lampsTotal: 0, members: [] };
      byKey.set(k, row); typeRows.push(row);
    }
    const row = byKey.get(k); row.qty++; row.lampsTotal += o.lamps || FIXTURES[o.type].defaults.lamps || 1; row.members.push(o);
    row.lmMin = Math.min(row.lmMin, o.lumens || 0); row.lmMax = Math.max(row.lmMax, o.lumens || 0);
    row.wattsTotal += Math.max(1, Math.round((o.lumens || 0) / LM_PER_WATT));
  }
  for (const r of typeRows) {
    r.lumens = r.lmMin === r.lmMax ? String(r.lmMax) : `${r.lmMin}–${r.lmMax}`;
    r.watts = r.lmMin === r.lmMax ? String(Math.max(1, Math.round(r.lmMax / LM_PER_WATT))) : `${Math.max(1, Math.round(r.lmMin / LM_PER_WATT))}–${Math.max(1, Math.round(r.lmMax / LM_PER_WATT))}`;
  }

  // individual fixtures, numbered within their type in plan reading order (north→south, west→east)
  const fixtures = [];
  for (const t of typeRows) {
    const pos = (o) => { try { const r = resolveFixture(o, ctx); return [r.x, r.y]; } catch { return [o.x || 0, o.y || 0]; } };
    t.members.sort((a, b) => { const pa = pos(a), pb = pos(b); return (pb[1] - pa[1]) || (pa[0] - pb[0]); });
    t.members.forEach((o, i) => {
      const def = FIXTURES[o.type];
      const [x, y] = pos(o);
      const lz = ctx?.levelZ ? ctx.levelZ(o.level || 'main') : 0;
      let height = '';
      if (def.mount === 'wall') height = `${ftIn(o.height ?? def.defaults.height)} AFF (centre)`;
      else if (def.mount === 'pendant') height = `bottom ${ftIn(o.bottom ?? def.defaults.bottom)} AFF`;
      else if (def.mount === 'ceiling') height = ctx?.ceilingAt ? `ceiling ${ftIn(ctx.ceilingAt(o.x, o.y, o.level || 'main') - lz)}` : 'ceiling';
      else height = def.mount === 'floor' ? 'floor' : `${ftIn((o.z || 0) - lz)} (surface)`;
      const g = o.group ? groups[o.group] : null;
      const sw = devices.filter((d) => d.type === 'switch' && d.controls && d.controls === o.group);
      fixtures.push({ tag: `${t.tag}${i + 1}`, typeTag: t.tag, id: o.id, name: o.name, room: roomName(o), level: o.level || 'main', x, y,
        height, group: g?.name || '', switchedBy: sw.length ? sw.map((s) => roomName(s)).join(', ') : '', dimmer: Math.round((o.dim ?? 1) * 100), on: o.on !== false && (!g || g.on !== false), cct: o.cct, lumens: o.lumens });
    });
  }

  // devices (outlets & switches), numbered by kind
  const devCount = {};
  const devRows = [...devices].sort((a, b) => a.type.localeCompare(b.type)).map((o) => {
    const def = FIXTURES[o.type];
    const prefix = o.type === 'switch' ? 'S' : o.type === 'outlet240' ? 'R240-' : o.type === 'outletGFCI' ? 'GF' : 'R';
    devCount[prefix] = (devCount[prefix] || 0) + 1;
    const [x, y] = (() => { try { const r = resolveFixture(o, ctx); return [r.x, r.y]; } catch { return [o.x || 0, o.y || 0]; } })();
    return { tag: prefix + devCount[prefix], id: o.id, kind: DEVICE_SYM[o.type] || def.name, device: o.device || def.defaults.device || '', room: roomName(o), level: o.level || 'main', x, y,
      height: `${ftIn(o.height ?? def.defaults.height)} AFF`, controls: o.type === 'switch' && o.controls ? (groups[o.controls]?.name || o.controls) : '' };
  });
  const devSummary = {};
  for (const d of devRows) devSummary[d.kind] = (devSummary[d.kind] || 0) + 1;

  const totals = {
    fixtures: lights.length,
    lamps: typeRows.reduce((s, t) => s + t.lampsTotal, 0),
    lumens: lights.reduce((s, o) => s + (o.lumens || 0), 0),
    watts: typeRows.reduce((s, t) => s + t.wattsTotal, 0),
    devices: devRows.length,
    dimmable: lights.length,
  };
  // per room
  const rooms = {};
  for (const f of fixtures) { const r = (rooms[f.room] ||= { fixtures: 0, lumens: 0, watts: 0 }); r.fixtures++; r.lumens += f.lumens || 0; r.watts += Math.max(1, Math.round((f.lumens || 0) / LM_PER_WATT)); }
  return { types: typeRows.map(({ members, ...t }) => t), fixtures, devices: devRows, devSummary, totals, rooms, groups: Object.values(groups) };
}

// ------------------------------------------------------------------ CSV
const csvCell = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export function scheduleCSV(S) {
  const rows = [];
  rows.push(['FIXTURE TYPES']);
  rows.push(['Type', 'Description', 'Mounting', 'Lamp / bulb', 'Bulbs per fixture', 'Lumens per fixture', 'CCT (K)', 'Approx. watts (LED)', 'Beam', 'Finish', 'Quantity', 'Total bulbs']);
  for (const t of S.types) rows.push([t.tag, t.description, t.mount, t.lamp, t.lampsPer, t.lumens, t.cct, t.watts, t.beam, t.finish, t.qty, t.lampsTotal]);
  rows.push([]);
  rows.push(['FIXTURE LOCATIONS (x from west exterior face, y from south exterior face)']);
  rows.push(['Tag', 'Type', 'Name', 'Room', 'Level', 'X (ft)', 'Y (ft)', 'X', 'Y', 'Mounting height', 'Group / circuit', 'Switched from', 'Dimmer %', 'On']);
  for (const f of S.fixtures) rows.push([f.tag, f.typeTag, f.name, f.room, f.level, f.x.toFixed(2), f.y.toFixed(2), ftIn(f.x), ftIn(f.y), f.height, f.group, f.switchedBy, f.dimmer, f.on ? 'yes' : 'no']);
  rows.push([]);
  rows.push(['DEVICES (outlets & switches)']);
  rows.push(['Tag', 'Kind', 'Device', 'Room', 'Level', 'X (ft)', 'Y (ft)', 'Height', 'Controls']);
  for (const d of S.devices) rows.push([d.tag, d.kind, d.device, d.room, d.level, d.x.toFixed(2), d.y.toFixed(2), d.height, d.controls]);
  rows.push([]);
  rows.push(['TOTALS']);
  rows.push(['Light fixtures', S.totals.fixtures]); rows.push(['Bulbs / lamps', S.totals.lamps]); rows.push(['Lumens (full output)', S.totals.lumens]); rows.push(['Approx. LED watts', S.totals.watts]); rows.push(['Outlets & switches', S.totals.devices]);
  return '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
}

// ------------------------------------------------------------------ plan sheet (SVG)
const AMBER = '#c97c10', INK = '#1d2530', DEV = '#1f3550';

export function electricalPlanSVG(R, doc, S, ctx, { title = 'LIGHTING, ELECTRICAL & FURNITURE PLAN', subtitle = '', showFurniture = true, showWiring = true, showTags = true } = {}) {
  const fxByTag = Object.fromEntries(S.fixtures.map((f) => [f.id, f]));
  const devById = Object.fromEntries(S.devices.map((d) => [d.id, d]));
  const objs = doc.objects || [];
  return generatePlanSVG(R, {
    design: true, padR: 560,
    overlay: ({ X, Y, S: sc, push, text }) => {
      // furniture outlines (main level)
      if (showFurniture) {
        for (const o of objs) {
          if (FIXTURES[o.type] || (o.level || 'main') !== 'main' || o.type === 'person') continue;
          const a = ((o.rot || 0) * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
          const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => { const lx = (u * o.w) / 2, ly = (v * o.d) / 2; return [o.x + lx * c - ly * s, o.y + lx * s + ly * c]; });
          push(`<polygon points="${pts.map((p) => `${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(' ')}" fill="#ffffff" fill-opacity="0.55" stroke="#9aa3ad" stroke-width="0.8"/>`);
          if (o.w * o.d > 6) push(text(X(o.x), Y(o.y) + 3, (CATALOG[o.type]?.name || o.name || '').replace(/\s*\(.*\)/, ''), 8.5, '#8a939c', 'middle'));
        }
      }
      const P = (x, y) => [X(x), Y(y)];
      // switch legs
      if (showWiring) {
        for (const sw of objs.filter((o) => o.type === 'switch' && o.controls)) {
          const sd = devById[sw.id]; if (!sd) continue;
          let cur = P(sd.x, sd.y);
          const left = S.fixtures.filter((f) => objs.find((o) => o.id === f.id)?.group === sw.controls).map((f) => P(f.x, f.y));
          while (left.length) {
            let bi = 0; left.forEach((p, i) => { if (Math.hypot(p[0] - cur[0], p[1] - cur[1]) < Math.hypot(left[bi][0] - cur[0], left[bi][1] - cur[1])) bi = i; });
            const n = left.splice(bi, 1)[0];
            const mx = (cur[0] + n[0]) / 2 - (n[1] - cur[1]) * 0.18, my = (cur[1] + n[1]) / 2 + (n[0] - cur[0]) * 0.18;
            push(`<path d="M${cur[0].toFixed(1)},${cur[1].toFixed(1)} Q${mx.toFixed(1)},${my.toFixed(1)} ${n[0].toFixed(1)},${n[1].toFixed(1)}" fill="none" stroke="${DEV}" stroke-width="0.8" stroke-dasharray="4 3" opacity="0.7"/>`);
            cur = n;
          }
        }
      }
      // fixtures
      for (const o of objs.filter(isLight)) {
        const f = fxByTag[o.id]; if (!f) continue;
        const def = FIXTURES[o.type];
        const [x, y] = P(f.x, f.y);
        const lower = (o.level || 'main') === 'lower';
        const col = lower ? '#8a6a3a' : AMBER, dash = lower ? ' stroke-dasharray="2 2"' : '';
        const r = def.chandelier ? Math.max(9, (o.w * sc) / 2.6) : 7;
        if (o.type === 'strip' || o.type === 'pendantLinear' || o.type === 'vanityBar') {
          const a = (((o.rot || 0) + (def.mount === 'wall' ? 0 : 0)) * Math.PI) / 180, len = (o.w * sc) / 2;
          let dx = Math.cos(a) * len, dy = -Math.sin(a) * len;
          if (def.mount === 'wall') { const w = R.wallById[o.wall]; if (w) { dx = w.dir[0] * len; dy = -w.dir[1] * len; } }
          push(`<line x1="${(x - dx).toFixed(1)}" y1="${(y - dy).toFixed(1)}" x2="${(x + dx).toFixed(1)}" y2="${(y + dy).toFixed(1)}" stroke="${col}" stroke-width="5" stroke-linecap="round" opacity="0.85"${dash}/>`);
        } else if (def.mount === 'wall') {
          const w = R.wallById[o.wall]; const nx = w ? w.normal[0] * (o.side || 1) : 0, ny = w ? w.normal[1] * (o.side || 1) : 1;
          const ang = Math.atan2(-ny, nx) * 180 / Math.PI;
          push(`<g transform="translate(${x.toFixed(1)},${y.toFixed(1)}) rotate(${ang.toFixed(1)})"><path d="M0,-7 A7,7 0 0 1 0,7 Z" fill="${col}"${dash}/></g>`);
        } else if (def.chandelier) {
          push(`<circle cx="${x}" cy="${y}" r="${r}" fill="#fff" stroke="${col}" stroke-width="1.6"${dash}/><circle cx="${x}" cy="${y}" r="2.6" fill="${col}"/>`);
          for (let i = 0; i < 6; i++) { const a = (i * Math.PI) / 3; push(`<line x1="${(x + Math.cos(a) * 3.5).toFixed(1)}" y1="${(y + Math.sin(a) * 3.5).toFixed(1)}" x2="${(x + Math.cos(a) * r).toFixed(1)}" y2="${(y + Math.sin(a) * r).toFixed(1)}" stroke="${col}" stroke-width="1"/>`); }
        } else if (def.mount === 'pendant') {
          push(`<circle cx="${x}" cy="${y}" r="7.5" fill="#fff" stroke="${col}" stroke-width="1.6"${dash}/><circle cx="${x}" cy="${y}" r="4" fill="${col}"/>`);
        } else if (o.type === 'flush') {
          push(`<circle cx="${x}" cy="${y}" r="7.5" fill="#fff" stroke="${col}" stroke-width="1.6"${dash}/><path d="M${x - 5},${y - 5} L${x + 5},${y + 5} M${x + 5},${y - 5} L${x - 5},${y + 5}" stroke="${col}" stroke-width="1.3"/>`);
        } else if (def.mount === 'ceiling') {
          push(`<circle cx="${x}" cy="${y}" r="6.5" fill="#fff" stroke="${col}" stroke-width="1.6"${dash}/><circle cx="${x}" cy="${y}" r="2.4" fill="${col}"/>${o.type === 'gimbal' ? `<line x1="${x}" y1="${y}" x2="${x}" y2="${y - 9}" stroke="${col}" stroke-width="1.3"/>` : ''}`);
        } else {
          push(`<circle cx="${x}" cy="${y}" r="6" fill="#fff" stroke="${col}" stroke-width="1.4"${dash}/><circle cx="${x}" cy="${y}" r="2.2" fill="${col}"/>`);
        }
        if (showTags) push(text(x + (def.chandelier ? r + 2 : 8), y - 6, f.tag + (lower ? ' (LL)' : ''), 8.5, lower ? '#6b5330' : '#7a4a06', 'start', 700));
      }
      // devices
      for (const o of objs.filter((q) => FIXTURES[q.type] && !isLight(q))) {
        const d = devById[o.id]; if (!d) continue;
        const [x, y] = P(d.x, d.y);
        const lower = (o.level || 'main') === 'lower';
        const col = lower ? '#6d7a88' : DEV;
        if (o.type === 'switch') push(text(x, y + 4, o.device && /dim/i.test(o.device) ? 'Sᴰ' : 'S', 12, col, 'middle', 800));
        else {
          push(`<circle cx="${x}" cy="${y}" r="5" fill="#fff" stroke="${col}" stroke-width="1.3"/>`);
          if (o.type === 'outletGFCI') push(text(x, y + 2.8, 'G', 7, col, 'middle', 800));
          else if (o.type === 'outlet240') push(text(x, y + 2.6, '240', 5.5, col, 'middle', 800));
          else push(`<path d="M${x - 2},${y - 3} L${x - 2},${y + 3} M${x + 2},${y - 3} L${x + 2},${y + 3}" stroke="${col}" stroke-width="1"/>`);
        }
      }
    },
    side: ({ push, text }, px, py) => {
      push(text(px, py, title, 16, INK, 'start', 800)); py += 18;
      push(text(px, py, subtitle || `${doc.meta?.name || 'Design'} · ${new Date().toLocaleDateString()}`, 11, '#5b6672')); py += 26;
      // legend
      push(text(px, py, 'SYMBOLS', 11, INK, 'start', 800)); py += 16;
      const sym = (draw, label) => { push(draw(px + 10, py - 4)); push(text(px + 28, py, label, 10.5, INK)); py += 17; };
      sym((x, y) => `<circle cx="${x}" cy="${y}" r="6.5" fill="#fff" stroke="${AMBER}" stroke-width="1.6"/><circle cx="${x}" cy="${y}" r="2.4" fill="${AMBER}"/>`, 'Recessed downlight / gimbal (tick = aim)');
      sym((x, y) => `<circle cx="${x}" cy="${y}" r="7.5" fill="#fff" stroke="${AMBER}" stroke-width="1.6"/><circle cx="${x}" cy="${y}" r="4" fill="${AMBER}"/>`, 'Pendant');
      sym((x, y) => `<circle cx="${x}" cy="${y}" r="8" fill="#fff" stroke="${AMBER}" stroke-width="1.6"/>${[0, 1, 2, 3, 4, 5].map((i) => `<line x1="${x}" y1="${y}" x2="${(x + Math.cos(i * Math.PI / 3) * 8).toFixed(1)}" y2="${(y + Math.sin(i * Math.PI / 3) * 8).toFixed(1)}" stroke="${AMBER}"/>`).join('')}`, 'Chandelier (drawn to diameter)');
      sym((x, y) => `<circle cx="${x}" cy="${y}" r="7.5" fill="#fff" stroke="${AMBER}" stroke-width="1.6"/><path d="M${x - 5},${y - 5} L${x + 5},${y + 5} M${x + 5},${y - 5} L${x - 5},${y + 5}" stroke="${AMBER}" stroke-width="1.3"/>`, 'Flush ceiling fixture');
      sym((x, y) => `<path d="M${x - 3},${y - 7} A7,7 0 0 1 ${x - 3},${y + 7} Z" fill="${AMBER}"/>`, 'Wall sconce (flat side on wall)');
      sym((x, y) => `<line x1="${x - 9}" y1="${y}" x2="${x + 9}" y2="${y}" stroke="${AMBER}" stroke-width="5" stroke-linecap="round"/>`, 'Linear fixture / under-cabinet LED / vanity bar');
      sym((x, y) => `<circle cx="${x}" cy="${y}" r="6" fill="#fff" stroke="${AMBER}" stroke-width="1.4"/><circle cx="${x}" cy="${y}" r="2.2" fill="${AMBER}"/>`, 'Floor / table lamp');
      sym((x, y) => `<circle cx="${x}" cy="${y}" r="5" fill="#fff" stroke="${DEV}" stroke-width="1.3"/><path d="M${x - 2},${y - 3} L${x - 2},${y + 3} M${x + 2},${y - 3} L${x + 2},${y + 3}" stroke="${DEV}"/>`, 'Duplex receptacle (G = GFCI, 240 = 240 V)');
      sym((x, y) => text(x, y + 4, 'S', 12, DEV, 'middle', 800), 'Switch (Sᴰ = dimmer); dashed line = switch leg');
      sym((x, y) => `<circle cx="${x}" cy="${y}" r="6" fill="#fff" stroke="#8a6a3a" stroke-width="1.4" stroke-dasharray="2 2"/>`, 'Lower level item, shown through the stair well (LL)');
      py += 10;
      // type schedule
      push(text(px, py, 'LIGHT FIXTURE SCHEDULE', 11, INK, 'start', 800)); py += 15;
      const cols = [0, 30, 230, 330, 380, 420];
      ['TYPE', 'DESCRIPTION', 'LAMP', 'LM', 'K', 'QTY'].forEach((h, i) => push(text(px + cols[i], py, h, 9, '#5b6672', 'start', 700)));
      py += 4; push(`<line x1="${px}" y1="${py}" x2="${px + 450}" y2="${py}" stroke="#c9ced4"/>`); py += 12;
      for (const t of S.types) {
        const desc = t.description.replace('Chandelier — ', 'Chandelier, ');
        push(`<circle cx="${px + 9}" cy="${py - 3.5}" r="8" fill="#fff" stroke="${AMBER}"/>`); push(text(px + 9, py, t.tag, 9.5, '#7a4a06', 'middle', 800));
        push(text(px + cols[1], py, desc.length > 34 ? desc.slice(0, 33) + '…' : desc, 9.5, INK));
        push(text(px + cols[2], py, t.lamp.length > 17 ? t.lamp.slice(0, 16) + '…' : t.lamp, 9.5, INK));
        push(text(px + cols[3], py, String(t.lumens), 9.5, INK)); push(text(px + cols[4], py, String(t.cct), 9.5, INK)); push(text(px + cols[5], py, String(t.qty), 9.5, INK, 'start', 700));
        py += 16;
      }
      py += 6;
      push(text(px, py, `${S.totals.fixtures} fixtures · ${S.totals.lamps} bulbs · ${S.totals.lumens.toLocaleString()} lm · ≈ ${S.totals.watts} W LED`, 10.5, INK, 'start', 700)); py += 22;
      push(text(px, py, 'OUTLETS & SWITCHES', 11, INK, 'start', 800)); py += 15;
      for (const [k, n] of Object.entries(S.devSummary)) { push(text(px, py, `${k}`, 10, INK)); push(text(px + 230, py, `× ${n}`, 10, INK, 'start', 700)); py += 14; }
      py += 12;
      push(text(px, py, 'Tags (A1, B3 …) match the fixture schedule export, which lists each fixture\'s exact', 9.5, '#5b6672')); py += 13;
      push(text(px, py, 'position (x from west face, y from south face), mounting height, group and switch.', 9.5, '#5b6672')); py += 13;
      push(text(px, py, 'Planning document — verify against site conditions and code before installation.', 9.5, '#5b6672'));
    },
  });
}

/** render an SVG string to a PNG blob at a given pixel scale */
export async function svgToPng(svg, scale = 2) {
  const img = new Image();
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('Could not rasterise the plan')); img.src = url; });
    const c = document.createElement('canvas'); c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((r) => c.toBlob(r, 'image/png'));
  } finally { URL.revokeObjectURL(url); }
}

// ------------------------------------------------------------------ printable report (HTML)
export function reportHTML({ doc, S, planSVG, designName, images = [] }) {
  const t = S.totals;
  const css = `body{font:13px/1.45 "Segoe UI",Inter,Helvetica,Arial,sans-serif;color:#1d2530;margin:28px;}h1{font-size:22px;margin:0 0 2px}h2{font-size:15px;margin:26px 0 8px;border-bottom:1px solid #d6dbe0;padding-bottom:4px}
    .sub{color:#5b6672;margin-bottom:14px}table{border-collapse:collapse;width:100%;font-size:12px}th,td{border-bottom:1px solid #e3e7eb;padding:4px 6px;text-align:left;vertical-align:top}th{background:#f4f6f8;font-weight:600}
    td.n{text-align:right;font-variant-numeric:tabular-nums}.tag{display:inline-block;min-width:22px;text-align:center;border:1px solid #c97c10;color:#7a4a06;border-radius:10px;font-weight:700;font-size:11px}
    .stats{display:flex;gap:10px;flex-wrap:wrap}.stat{border:1px solid #e3e7eb;border-radius:8px;padding:8px 12px}.stat b{display:block;font-size:17px}.plan svg{width:100%;height:auto;border:1px solid #e3e7eb}
    .imgs{display:grid;grid-template-columns:1fr 1fr;gap:10px}.imgs img{width:100%;border-radius:6px}.note{color:#5b6672;font-size:11.5px}
    @media print{body{margin:10mm}.plan{page-break-after:always}h2{page-break-after:avoid}tr{page-break-inside:avoid}.noprint{display:none}}`;
  const rows = (arr, cols) => arr.map((r) => `<tr>${cols.map(([k, cls]) => `<td class="${cls || ''}">${typeof k === 'function' ? k(r) : esc(r[k])}</td>`).join('')}</tr>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(designName)} — lighting & electrical schedule</title><style>${css}</style></head><body>
  <div class="noprint" style="margin-bottom:14px"><button onclick="print()" style="font:inherit;padding:6px 14px">Print / Save as PDF</button></div>
  <h1>${esc(doc.meta?.name || 'House')} — lighting &amp; electrical</h1>
  <div class="sub">Design: <b>${esc(designName)}</b> · generated ${new Date().toLocaleString()} · planning document, not for construction</div>
  <div class="stats"><div class="stat"><b>${t.fixtures}</b>light fixtures</div><div class="stat"><b>${t.lamps}</b>bulbs / lamps</div><div class="stat"><b>${t.lumens.toLocaleString()} lm</b>at full output</div><div class="stat"><b>≈ ${t.watts} W</b>LED load</div><div class="stat"><b>${t.devices}</b>outlets &amp; switches</div></div>
  <h2>Plan</h2><div class="plan">${planSVG}</div>
  <h2>Fixture types</h2>
  <table><tr><th>Type</th><th>Description</th><th>Mounting</th><th>Lamp / bulb</th><th>Bulbs each</th><th>Lumens each</th><th>CCT</th><th>≈ W each</th><th>Notes</th><th>Qty</th><th>Total bulbs</th></tr>
  ${rows(S.types, [[(r) => `<span class="tag">${r.tag}</span>`], ['description'], ['mount'], ['lamp'], ['lampsPer', 'n'], ['lumens', 'n'], [(r) => `${r.cct} K`], ['watts', 'n'], [(r) => esc([r.beam, r.finish].filter(Boolean).join(', '))], ['qty', 'n'], ['lampsTotal', 'n']])}</table>
  <h2>Fixture locations</h2>
  <p class="note">X is measured from the west exterior face, Y from the south exterior face (origin = south-west outside corner). AFF = above finished floor.</p>
  <table><tr><th>Tag</th><th>Name</th><th>Room</th><th>Level</th><th>X</th><th>Y</th><th>Mounting height</th><th>Group / circuit</th><th>Switched from</th><th>Dimmer</th></tr>
  ${rows(S.fixtures, [[(r) => `<span class="tag">${r.tag}</span>`], ['name'], ['room'], ['level'], [(r) => ftIn(r.x), 'n'], [(r) => ftIn(r.y), 'n'], ['height'], ['group'], ['switchedBy'], [(r) => r.dimmer + '%', 'n']])}</table>
  <h2>By room</h2>
  <table><tr><th>Room</th><th>Fixtures</th><th>Lumens</th><th>≈ Watts</th></tr>${Object.entries(S.rooms).map(([k, r]) => `<tr><td>${esc(k)}</td><td class="n">${r.fixtures}</td><td class="n">${r.lumens.toLocaleString()}</td><td class="n">${r.watts}</td></tr>`).join('')}</table>
  <h2>Outlets &amp; switches</h2>
  <table><tr><th>Tag</th><th>Kind</th><th>Device</th><th>Room</th><th>Level</th><th>X</th><th>Y</th><th>Height</th><th>Controls</th></tr>
  ${rows(S.devices, [['tag'], ['kind'], ['device'], ['room'], ['level'], [(r) => ftIn(r.x), 'n'], [(r) => ftIn(r.y), 'n'], ['height'], ['controls']])}</table>
  ${images.length ? `<h2>Views</h2><div class="imgs">${images.map((u) => `<img src="${u}">`).join('')}</div>` : ''}
  </body></html>`;
}

export function download(name, data, type = 'application/octet-stream') {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
export const safeName = (s) => String(s || 'design').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'design';
