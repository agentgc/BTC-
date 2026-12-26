// THE ORIGINAL: the prediction model this site ran before v3 (commit b74da09), kept as a shadow.
// It calls every window and is graded, but nothing here is ever read by the buy decision.
// tests/original.test.mjs runs the real old page code beside this port and requires the same numbers.
// Its weights (original.json) are frozen at the last pre-v3 retrain. Do not edit or retrain them.
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const logit = p => Math.log(clamp(p, .02, .98) / (1 - clamp(p, .02, .98))), sigmoid = z => 1 / (1 + Math.exp(-clamp(z, -8, 8)));
function Phi(z) { const t = 1 / (1 + .2316419 * Math.abs(z)), d = .3989423 * Math.exp(-z * z / 2), p = d * t * (.3193815 + t * (-.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return z > 0 ? 1 - p : p; }
const near = (a, t, tol) => { let b = null; for (const x of a) if (Math.abs(x.t - t) <= tol && (!b || Math.abs(x.t - t) < Math.abs(b.t - t))) b = x; return b; };

export const validOriginal = d => !!d && d.frozen === true && d.nWin > 0 && Array.isArray(d.w) && d.w.length === 14 && d.w.every(Number.isFinite);

// Volatility: live ticks, topped up with 1-minute candles until enough ticks exist.
export function seeds(hist) {
  if (!hist.length) return null; const a = hist.slice(-61);
  const v = n => { const r = a.slice(-n - 1); let s = 0, w = 0; for (let i = 1; i < r.length; i++) { const k = .5 ** ((r.length - 1 - i) / (n / 4)); s += k * Math.log(r[i].c / r[i - 1].c) ** 2 / 60; w += k; } return Math.sqrt(s / w); };
  return { 15: v(15), 60: v(60) };
}
export function sigma(min, med, now, seed) {
  const a = med.filter(x => x.t > now - min * 6e4); let s = 0, w = 0;
  for (let i = 1; i < a.length; i++) { const dt = (a[i].t - a[i - 1].t) / 1000; if (dt > 3) continue; const k = .5 ** ((now - a[i].t) / (min * 15000)); s += k * Math.log(a[i].p / a[i - 1].p) ** 2 / dt; w += k; }
  const live = w ? Math.sqrt(s / w) : 0, f = Math.min(1, a.length / (min * 60)); return seed ? f * live + (1 - f) * seed[min] : a.length > 300 ? live : null;
}
export function chartAdj(hist, now, md, sg, left, tf) {
  const T = Math.floor(now / 60000) * 60, done = hist.filter(h => h.t < T); if (done.length < 65 || !md || !sg) return 0;
  const c15 = near(done, T - 900, 60)?.c, c5 = near(done, T - 300, 60)?.c; if (!c15 || !c5) return 0;
  const sm = sg * Math.sqrt(60), t15 = Math.log(md / c15) / (sm * Math.sqrt(15)), m5 = Math.log(md / c5) / (sm * Math.sqrt(5)), last = done.slice(-15);
  let g = 0, l = 0, num = 0, den = 0; for (let i = 1; i < last.length; i++) { const d = last[i].c - last[i - 1].c; g += Math.max(d, 0); l += Math.max(-d, 0); }
  const rsi = g + l ? 100 * g / (g + l) : 50; for (const h of done.slice(-60)) { num += (h.lo + h.hi + h.c) / 3 * h.v; den += h.v; } if (!den) return 0;
  const vw = Math.log(md / (num / den)) / (sm * Math.sqrt(60)), chart = (Math.tanh(t15) + Math.tanh((rsi - 50) / 25) + Math.tanh(vw) + Math.tanh(m5)) / 4;
  return clamp(.05 * clamp(1 - left / tf, 0, 1) * chart, -.035, .035);
}
// Formula only. learn/train.py has the same function and tests/original.test.mjs compares them.
export function core({ md, price, K, sg, left, official, mom, flow, cadj, avg }) {
  let fwd = md ?? price, sd;
  if (left > 60) sd = sg * Math.sqrt(left - 40); else { const w = (60 - left) / 60; fwd = w * (avg ?? price) + (1 - w) * price; sd = (left / 60) * sg * Math.sqrt(left / 3); }
  const tw = Phi(Math.log(fwd / K) / Math.max(sd, 1e-9)), c = clamp(mom + flow, -.02, .02);
  return clamp(.5 + (clamp(tw + c, 0, 1) - .5) * (official ? .85 : .75) + cadj, .02, .98);
}
export const feats = ({ raw, mkt, cadj, mom, flow, prev, tf, left, sg, hour, price, K }) => { const el = clamp(1 - left / tf, 0, 1), h = 2 * Math.PI * hour / 24;
  return [1, logit(raw), mkt == null ? 0 : (mkt - raw) * 4, cadj * 20, mom * 20, flow * 20, prev ? (prev === 'Up' ? .5 : -.5) : 0, tf === 900 ? .5 : -.5, el - .5, clamp(Math.log(sg / 2e-5), -1.5, 1.5), Math.sin(h), Math.cos(h), clamp(Math.log(price / K) / (sg * Math.sqrt(Math.max(left, 1))), -3, 3) / 3, logit(raw) * (el - .5)]; };
// Its learner could move the raw number by at most 8 points, at up to 70% weight.
export function blend(raw, f, O) { const lp = sigmoid(O.w.reduce((a, v, i) => a + v * f[i], 0)), a = Math.min(.7, O.nWin / (O.nWin + 60)); return clamp(raw + clamp(a * (lp - raw), -.08, .08), .02, .98); }

// i: {now, end, tf, K, official, md, med:[{t,p}], flow:[{t,q}], flowFresh, hist, mkt, prev}
export function originalCall(i, O) {
  if (!validOriginal(O)) return null; const { now, md, med, K, tf } = i, left = i.end - now / 1000;
  const r = med.filter(x => x.t > now - 60000), ref = r.length >= 20 ? r.reduce((s, x) => s + x.p, 0) / r.length : null, price = ref ?? md;
  const seed = seeds(i.hist), s15 = sigma(15, med, now, seed), s60 = sigma(60, med, now, seed), sg = s15 && s60 ? Math.max(s15, s60) : null; if (!price || !K || !sg || left <= 0) return null;
  const ret = n => { const p = near(med, now - n * 1000, 2500)?.p; return p && md ? Math.log(md / p) / (sg * Math.sqrt(n)) : 0; }, mom = clamp((ret(30) + ret(60)) / 4, -1, 1) * .01;
  const fl = i.flow.filter(a => a.t > now - 30000), tot = fl.reduce((a, b) => a + Math.abs(b.q), 0), flow = tot && i.flowFresh ? fl.reduce((a, b) => a + b.q, 0) / tot * .01 : 0;
  const seen = med.filter(a => a.t >= (i.end - 60) * 1000), avg = seen.length >= 5 ? seen.reduce((a, b) => a + b.p, 0) / seen.length : price, cadj = chartAdj(i.hist, now, md, sg, left, tf);
  const raw = core({ md, price, K, sg, left, official: i.official, mom, flow, cadj, avg });
  return { raw, p: blend(raw, feats({ raw, mkt: i.mkt, cadj, mom, flow, prev: i.prev, tf, left, sg, hour: new Date(now).getUTCHours(), price, K }), O) };
}
