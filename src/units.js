// Length parsing / formatting (feet are the model unit).
import { evalExpr, ftIn } from '@hp/src/model.js';

export { ftIn };

// Accepts: 6'  6'-2"  6' 2"  6'2  74"  74in  6.5  6.5ft  1.2m  30cm, or a parameter expression ("winHead + 1").
// Returns { value: number, store: number|string } or throws.
export function parseLength(input, env = {}) {
  const s = String(input).trim();
  if (!s) throw new Error('Empty value');
  let m;
  if ((m = s.match(/^(-?\d+(?:\.\d+)?)\s*(?:'|ft)\s*-?\s*(\d+(?:\.\d+)?)?\s*(?:"|in)?$/i))) {
    const v = (m[1].startsWith('-') ? -1 : 1) * (Math.abs(parseFloat(m[1])) + (m[2] ? parseFloat(m[2]) / 12 : 0));
    return { value: v, store: round(v) };
  }
  if ((m = s.match(/^(-?\d+(?:\.\d+)?)\s*(?:"|in)$/i))) { const v = parseFloat(m[1]) / 12; return { value: v, store: round(v) }; }
  if ((m = s.match(/^(-?\d+(?:\.\d+)?)\s*m$/i))) { const v = parseFloat(m[1]) * 3.28084; return { value: v, store: round(v) }; }
  if ((m = s.match(/^(-?\d+(?:\.\d+)?)\s*cm$/i))) { const v = parseFloat(m[1]) * 0.0328084; return { value: v, store: round(v) }; }
  if (/^-?\d+(?:\.\d+)?$/.test(s)) { const v = parseFloat(s); return { value: v, store: v }; }
  const v = evalExpr(s, env); // throws on unknown names
  if (!Number.isFinite(v)) throw new Error('Not a number');
  return { value: v, store: s };
}

export function parseAngle(input) {
  const v = parseFloat(String(input).replace('°', ''));
  if (!Number.isFinite(v)) throw new Error('Not an angle');
  return v;
}

const round = (v) => Math.round(v * 10000) / 10000;

export function fmtArea(sf) { return `${Math.round(sf).toLocaleString()} sf`; }
