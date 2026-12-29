// Pure logic: no DOM, no network, no clock. Maths mirrors learn/train.py (checked by tests/core.test.mjs).
export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
export const logit = (p, e = .02) => { p = clamp(p, e, 1 - e); return Math.log(p / (1 - p)); };
export const sigmoid = z => 1 / (1 + Math.exp(-clamp(z, -8, 8)));
export const fee = (p, r) => r * p * (1 - p);
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
export function Phi(z) {
  const x = Math.abs(z) / Math.SQRT2, t = 1 / (1 + .5 * x);
  const e = t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (.37409196 + t * (.09678418 + t * (-.18628806 + t * (.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-.82215223 + t * .17087277)))))))));
  return z > 0 ? 1 - e / 2 : e / 2;
}

/* ---------- model ---------- */
export function sigma(c) {
  let s = 0, w = 0; const n = c.length - 1;
  for (let i = Math.max(1, n - 60); i <= n; i++) {
    if (c[i].t - c[i - 1].t !== 60) continue;
    const k = .5 ** ((n - i) / 15); s += k * Math.log(c[i].c / c[i - 1].c) ** 2 / 60; w += k;
  }
  return w && s > 0 ? Math.sqrt(s / w) : null;
}
export const settleSd = (sg, left) => left > 60 ? sg * Math.sqrt(left - 40) : (left / 60) * sg * Math.sqrt(left / 3);
export function chartAdj(c, price, sg, el) {
  const n = c.length - 1; if (n < 65) return 0;
  const sm = sg * Math.sqrt(60), t15 = Math.log(price / c[n - 15].c) / (sm * Math.sqrt(15)), m5 = Math.log(price / c[n - 5].c) / (sm * Math.sqrt(5));
  let g = 0, l = 0, num = 0, den = 0;
  for (let i = n - 13; i <= n; i++) { const d = c[i].c - c[i - 1].c; g += Math.max(d, 0); l += Math.max(-d, 0); }
  const rsi = g + l ? 100 * g / (g + l) : 50;
  for (const h of c.slice(n - 59)) { num += (h.lo + h.hi + h.c) / 3 * h.v; den += h.v; }
  if (!den) return 0;
  const vw = Math.log(price / (num / den)) / (sm * Math.sqrt(60));
  return clamp(.05 * el * (Math.tanh(t15) + Math.tanh((rsi - 50) / 25) + Math.tanh(vw) + Math.tanh(m5)) / 4, -.035, .035);
}
// c = completed 1-minute candles, oldest first. fwd = expected settlement price (differs from price only in the last 60s).
export function rawModel(c, price, K, left, tf, official = true, fwd = null) {
  const sg = sigma(c); if (!sg || c.length < 66 || left <= 0) return null;
  const sd = settleSd(sg, left), el = clamp(1 - left / tf, 0, 1); fwd = fwd || price;
  const z = Math.log(fwd / K) / Math.max(sd, 1e-9);
  const mom = clamp(Math.log(price / c[c.length - 2].c) / (sg * Math.sqrt(60)) / 2, -1, 1) * .01, cadj = chartAdj(c, price, sg, el);
  const raw = clamp(.5 + (clamp(Phi(z) + mom, 0, 1) - .5) * (official ? .85 : .75) + cadj, .02, .98);
  return { raw, sg, sd, el, z: clamp(z, -3, 3), mom, cadj, fwd };
}
export const feats = (r, mkt, tf) => { const lr = logit(r.raw); return [1, lr, (mkt - r.raw) * 4, r.cadj * 20, r.mom * 20, tf === 3600 ? 0 : tf === 900 ? .5 : -.5, r.el - .5, clamp(Math.log(r.sg / 2e-5), -1.5, 1.5), r.z / 3, lr * (r.el - .5)]; };
export const anchorFeats = (r, mkt, tf) => { const lm = logit(mkt, .002), g = logit(r.raw) - lm; return [g, g * (r.el - .5), g * (tf === 3600 ? 0 : tf === 900 ? .5 : -.5), lm]; };
export const pLive = (w, r, mkt, tf) => clamp(sigmoid(dot(w, feats(r, mkt, tf))), .02, .98);
// trust: how far the shown call may move from the market. The hourly job sets it (learn/livelog.py).
export const pAnchor = (w, r, mkt, tf, trust = 1) => clamp(sigmoid(logit(mkt, .002) + trust * dot(w, anchorFeats(r, mkt, tf))), .002, .998);
export function validWeights(d) {
  const ok = (a, n) => Array.isArray(a) && a.length === n && a.every(Number.isFinite);
  return !!d && d.schema === 3 && !d.synthetic && ok(d.w, 10) && ok(d.anchor, 4);
}
// P(Up) from each model. Learned weights are used only if they beat the raw model on the clean holdout.
// call = what the page shows. It is whichever version has been more accurate on windows it had not seen (set by the hourly job).
// live = what the paper buy rule was tested with. The two are kept apart on purpose.
export const weightsFor = (W, tf) => tf !== 3600 ? W : W?.hour ? { schema: 3, ...W.hour } : null;
export function predict(r, mkt, tf, all) {
  const W = weightsFor(all, tf), have = validWeights(W) && mkt != null, learned = have ? pLive(W.w, r, mkt, tf) : null, anchor = have ? pAnchor(W.anchor, r, mkt, tf) : null, live = have && W.useLearned ? learned : r.raw;
  return { raw: r.raw, learned, anchor, favorite: mkt, live, call: have ? (W.call === 'anchor' ? pAnchor(W.anchor, r, mkt, tf, W.trust ?? 1) : live) : tf === 3600 && mkt != null ? mkt : r.raw };
}
// Ledger names count minutes (btc-updown-60m-<start>). Polymarket calls that market 1h.
export const polySlug = slug => slug.replace('-60m-', '-1h-');

/* ---------- mechanical locks on the buy rule ---------- */
// The live rule in rules.json must equal this one, or be a shadow test that passed. Otherwise the page places no bets.
export const APPROVED = Object.freeze({ model: 'live', minEdge: .07, estExtra: .02, lo: .4, hi: .85, slip: .01, maxSpread: .0301, minLeft: 20, minElapsed: 15, minFeeds: 2, maxFeedSpread: .002 });
export const PROOF = Object.freeze({ minWindows: 300, z: 2.73 }); // 2.73: 95% confidence spread over 8 rule tests
export function ruleGate(R) {
  const no = why => ({ no: 'Bets off: ' + why }), same = (a, b) => Object.keys(APPROVED).every(k => a[k] === b[k]);
  if (!R?.live) return no('no rules loaded.'); if (R.live.model === 'original') return no('the original model is shadow only.');
  if (same(R.live, APPROVED)) return {}; const a = R.adopted, v = a && R.variants.find(v => v.id === a.id);
  if (!v || !same({ ...APPROVED, ...v }, R.live)) return no('the buy rule was changed without a matching rule test.');
  if (!(a.n >= PROOF.minWindows) || !(a.roi?.[1] > 0)) return no('the new buy rule has not passed its shadow test.');
  return {};
}

/* ---------- decision ---------- */
// Average price to spend `dollars` walking up the asks [[price,size],...]; null if the book is too thin.
export function walkAsk(asks, dollars) {
  let left = dollars, sh = 0;
  for (const [p, s] of [...asks].sort((a, b) => a[0] - b[0])) { const d = Math.min(left, p * s); sh += d / p; left -= d; if (left <= 1e-9) return dollars / sh; }
  return null;
}
export const ruleFor = (R, v = {}) => ({ ...R.live, ...v });
// Every rule test is charged the same real cost, whatever cost its own decision assumed.
export const gradeCost = (d, rule, R, rate) => { const f = Math.min(d.fill - rule.slip + R.live.slip, .999); return f + fee(f, rate); };
// Edge = model probability - (fill price incl. depth + slippage) - fee
export function sideQuote(side, pUp, q, rate, rule, dollars) {
  if (!q || pUp == null || rate == null) return null;
  const w = walkAsk(q.asks, dollars); if (w == null) return { side, ask: q.ask, bid: q.bid, thin: true, edge: -1 };
  const fill = Math.min(w + rule.slip, .999), cost = fill + fee(fill, rate), p = side === 'Up' ? pUp : 1 - pUp;
  return { side, p, ask: q.ask, bid: q.bid, fill, cost, edge: p - cost };
}
export function decide(i, rule) { // i: {pUp, official, quotes, rate, left, tf, feeds, spread, dollars}
  const no = (code, why) => ({ no: why, code });
  if (i.feeds < rule.minFeeds) return no('feeds', `Only ${i.feeds} price feed${i.feeds === 1 ? '' : 's'} live. Need ${rule.minFeeds}.`);
  if (i.spread != null && i.spread > rule.maxFeedSpread) return no('feeds', 'Exchange prices disagree.');
  if (i.pUp == null) return no('model', 'Waiting for data.');
  if (i.rate == null) return no('fee', 'Live fee rate missing.');
  if (i.tf - i.left < rule.minElapsed) return no('time', 'Window just opened.');
  if (i.left < rule.minLeft) return no('time', 'Too close to the end.');
  const fav = rule.model === 'favorite';
  const all = ['Up', 'Down'].map(s => sideQuote(s, i.pUp, i.quotes[s], i.rate, rule, i.dollars)).filter(s => s && (!fav || s.p >= .5)).sort((a, b) => b.edge - a.edge);
  if (!all.length) return no('book', 'Order book missing or stale.');
  const s = all.find(a => a.ask >= rule.lo && a.ask <= rule.hi);
  const c = x => +(x * 100).toFixed(1) + '¢', pts = x => (x * 100).toFixed(1);
  if (!s) return no('band', `Contract prices are outside ${c(rule.lo)}–${c(rule.hi)} (cents per share, not the BTC price).`);
  if (s.thin) return no('book', 'Not enough shares for sale at this size.');
  if (s.ask - s.bid > rule.maxSpread) return no('spread', `Spread is ${c(s.ask - s.bid)}. Max 3¢.`);
  if (s.edge > .18) return no('implausible', `Edge ${pts(s.edge)} points looks too good to be true, so it is treated as an error.`);
  const need = rule.minEdge + (i.official || rule.minEdge < 0 ? 0 : rule.estExtra);
  if (s.edge < need - 1e-9) return no('edge', `Best edge ${pts(s.edge)} pts on ${s.side}. Need ${pts(need)}.`);
  let max = s.ask; for (let a = s.ask; a < .99; a += .01) if (s.p - a - rule.slip - fee(a + rule.slip, i.rate) >= need) max = a;
  return { ...s, need, max: Math.round(max * 100) / 100 };
}

/* ---------- ledger + guardrails ---------- */
export const emptyLedger = () => ({ v: 3, trades: [], shadow: [], obs: {}, windows: [], strikes: [], contests: [], active: null, agg: {}, brier: {}, duel: {}, seen: {}, calls: [], path: {}, ends: [] });
export function fixLedger(L) { // tolerate missing or damaged fields
  const e = emptyLedger(); if (!L || typeof L !== 'object') return e;
  for (const k of ['trades', 'shadow', 'windows', 'strikes', 'contests', 'calls', 'ends']) e[k] = Array.isArray(L[k]) ? L[k] : [];
  for (const k of ['agg', 'brier', 'duel', 'seen', 'path']) if (L[k] && typeof L[k] === 'object') e[k] = L[k];
  e.obs = L.obs && typeof L.obs === 'object' && !Array.isArray(L.obs) ? L.obs : {}; e.active = e.contests.some(c => c.id === L.active) ? L.active : null; return e;
}
export const isOpen = t => t.pl == null; // stays open until paid out, not just until the clock ends
export const openBet = L => L.trades.find(isOpen) || null;
export const contestOf = L => L.contests.find(c => c.id === L.active) || null;
const acctOf = L => L.active || 'practice';
export function balances(L, acct, start) {
  let bal = start, peak = start, cash = start, low = start;
  const ts = L.trades.filter(t => t.acct === acct);
  for (const t of ts.filter(t => !isOpen(t)).sort((a, b) => a.closedAt - b.closedAt)) { bal += t.pl; peak = Math.max(peak, bal); low = Math.min(low, bal); }
  cash = bal - ts.filter(isOpen).reduce((a, t) => a + t.stake, 0);
  return { bal, cash, peak, low, drawdown: peak > 0 ? (peak - bal) / peak : 0, n: ts.length };
}
export function contestState(L, c, now) {
  const b = balances(L, c.id, c.start), room = b.cash - c.floor;
  const status = c.endedAt ? 'ended' : now >= c.endAt ? 'time up' : c.target && b.bal >= c.target ? 'target hit' : !openBet(L) && room < 1 ? 'floor reached' : 'live';
  return { ...b, room: Math.max(0, room), status };
}
export function newContest({ start, floor, target = 0, stake = 0, maxStake, hours = 24, throttle = true }, now) {
  const n = [start, floor, target, stake, maxStake, hours].map(Number);
  if (n.some(x => !Number.isFinite(x) || x < 0)) return { no: 'Numbers only.' };
  if (!(n[0] > 0) || n[1] >= n[0]) return { no: 'Floor must be below the starting balance.' };
  if (n[2] && n[2] <= n[0]) return { no: 'Target must be above the starting balance.' };
  if (!(n[4] >= 1) || !(n[5] > 0)) return { no: 'Set a max stake of $1 or more and a length.' };
  return Object.freeze({ id: 'c' + now, start: n[0], floor: n[1], target: n[2], stake: n[3], maxStake: n[4], throttle: !!throttle, at: now, endAt: now + n[5] * 36e5, shots: [], endedAt: null });
}
export const throttleMult = (R, dd) => R.throttle.filter(t => dd >= t.drawdown - 1e-9).reduce((m, t) => Math.min(m, t.mult), 1);
export const settledCount = (L) => L.trades.filter(t => t.pl != null).length;
export const stakeCap = (L) => settledCount(L) < 100 ? 5 : 10; // unproven until 100 settled paper trades; never over $10
export function stakeFor(L, S, R, e, now) {
  const c = contestOf(L), k = Math.max(0, (e.p - e.cost) / (1 - e.cost)) / 4; // quarter Kelly is a hard cap in every mode
  if (!c) return Math.floor(Math.min(S.bank * k, S.bank * S.risk / 100, S.maxStake, stakeCap(L)));
  const st = contestState(L, c, now); let s = Math.min(c.stake || st.bal * k, st.bal * k, st.bal * .10);
  s = Math.min(s, c.maxStake, stakeCap(L)); if (c.throttle) s *= throttleMult(R, st.drawdown);
  return Math.floor(Math.min(s, st.room));
}
const ctDay = t => new Date(t).toLocaleDateString('en-US', { timeZone: 'America/Chicago' });
export const lossToday = (L, now) => -L.trades.filter(t => t.acct === 'practice' && !isOpen(t) && ctDay(t.closedAt) === ctDay(now)).reduce((a, t) => a + t.pl, 0);

// THE ONLY way a bet enters the ledger. Call it on freshly loaded state while holding the storage lock.
export function placeBet(L, bet, { S, now }) {
  const no = why => ({ no: why });
  if (bet.model !== 'live') return no('Shadow models cannot place bets.');
  const o = openBet(L); if (o) return no(`Bet open: ${o.side} in the ${o.tf / 60}m window.`);
  if (!(bet.stake >= 1) || !(bet.cost > 0 && bet.cost < 1)) return no('Stake is under $1 after limits.');
  if (bet.stake > stakeCap(L) + 1e-9) return no(`Stake over the $${stakeCap(L)} cap (${settledCount(L)} settled paper trades).`);
  const id = `${bet.kind}:${bet.slug}:${acctOf(L)}` + (bet.shot ? ':' + bet.shot : '');
  if (L.trades.some(t => t.id === id)) return no('Already bet this window.');
  const c = contestOf(L);
  if (c) {
    const st = contestState(L, c, now); if (st.status !== 'live') return no('Contest: ' + st.status + '.');
    if (bet.stake > st.room + 1e-9) return no(`Stake would break the $${c.floor} floor.`);
    if (bet.stake > c.maxStake + 1e-9) return no('Over the contest max stake.');
  } else {
    if (lossToday(L, now) >= S.bank * S.dayLoss / 100) return no('Daily loss limit. Back tomorrow (Central).');
    if (balances(L, 'practice', S.bank).cash < bet.stake) return no('Practice bankroll is spent.');
  }
  const t = { ...bet, id, acct: acctOf(L), at: now, shares: bet.stake / bet.cost, pl: null, out: null };
  L.trades.push(t); return { trade: t };
}
// One-time trigger: tied to ONE window, burned in the same save as the bet it creates.
export function armShot(L, { slug, side, stake, end }, now) {
  const c = contestOf(L); if (!c) return { no: 'Start a contest first.' };
  if (contestState(L, c, now).status !== 'live') return { no: 'Contest is over.' };
  if (!['Up', 'Down'].includes(side) || !(stake >= 1) || stake > stakeCap(L)) return { no: `Pick a side and a stake of $1 to $${stakeCap(L)}.` };
  if (c.shots.some(s => !s.firedAt && !s.cancelled && s.end * 1000 > now)) return { no: 'One is already armed.' };
  if (c.shots.some(s => s.slug === slug && s.firedAt)) return { no: 'Already fired in that window.' };
  const s = { id: 's' + now, slug, side, stake: +stake, end, firedAt: null, cancelled: false };
  L.contests = L.contests.map(x => x.id === c.id ? { ...x, shots: [...x.shots, s] } : x); return { shot: s };
}
export const armedShot = (L, slug, now) => contestOf(L)?.shots.find(s => s.slug === slug && !s.firedAt && !s.cancelled && s.end * 1000 > now) || null;
export function fireShot(L, shotId, bet, ctx) {
  const c = contestOf(L), s = c?.shots.find(x => x.id === shotId);
  if (!s || s.firedAt || s.cancelled || s.slug !== bet.slug || s.end * 1000 <= ctx.now) return { no: 'Trigger already used or expired.' };
  const r = placeBet(L, { ...bet, side: s.side, kind: 'one-time', shot: shotId }, ctx); if (r.no) return r;
  L.contests = L.contests.map(x => x.id === c.id ? { ...x, shots: x.shots.map(y => y.id === shotId ? { ...y, firedAt: ctx.now } : y) } : x); return r;
}
export function exitCheck(t, bid, rate, left, now, R) { // cash-out / stop rules carried over from the previous version
  const x = R.exits, px = Math.max(bid - R.live.slip, 0), pl = t.shares * (px - fee(px, rate)) - t.stake, peak = Math.max(t.peak || 0, bid);
  if (t.kind !== 'rule') return { peak };
  const take = left > 15 && (bid >= x.takeBid || (pl >= x.profit && bid >= x.profitBid) || (pl >= x.profit && bid <= peak - x.peakDrop));
  const stop = bid <= t.ask * x.stopFrac && left > 60 && now - t.at > 30000;
  return take || stop ? { peak, exit: { price: px, why: take ? 'Cashed out' : 'Stopped out', at: now, pl } } : { peak };
}
export function settleWindow(L, slug, out, final, now) {
  for (const t of L.trades) if (t.slug === slug && !t.out) {
    t.out = out; t.holdPl = t.side === out ? t.shares - t.stake : -t.stake; if (t.pl == null) { t.pl = t.holdPl; t.closedAt = now; }
  }
  // finished shadow rows are rolled into running totals so storage never fills up
  L.shadow = L.shadow.filter(s => {
    if (s.slug !== slug) return true;
    const a = L.agg[s.v + '@' + s.ver] ??= { n: 0, win: 0, cost: 0, r: 0, r2: 0 }, w = +(s.side === out), r = w / s.cost - 1;
    a.n++; a.win += w; a.cost += s.cost; a.r += r; a.r2 += r * r; return false;
  });
  const o = L.obs[slug];
  if (o?.call != null) { // the calls this device made while the page was open, by market
    const y = +(out === 'Up'), tf = parseInt(slug.split('-')[2]) * 60, a = L.seen[tf] ??= { n: 0, b: 0, h: 0, m: 0, mn: 0 };
    a.n++; a.b += (o.call - y) ** 2; a.h += +((o.call >= .5) === !!y); if (o.mkt != null) { a.mn++; a.m += (o.mkt - y) ** 2; }
    L.calls = [{ slug, call: o.call, mkt: o.mkt, out, at: now }, ...L.calls].slice(0, 100);
  }
  if (o && slug.includes('-60m-')) delete L.obs[slug];
  else if (o) {
    const b = L.brier, y = +(out === 'Up'), add = (k, p) => { b[k] = (b[k] || 0) + (p - y) ** 2; };
    if (o.raw != null && o.mkt != null) { b.n = (b.n || 0) + 1; add('raw', o.raw); add('market', o.mkt); }
    if (o.raw != null && o.learned != null) { b.nLearned = (b.nLearned || 0) + 1; add('learned', o.learned); add('rawSame', o.raw); }
    gradeDuel(L, slug, o, y, out, now); delete L.obs[slug];
  }
  if (L.path[slug]) { L.ends = [{ slug, ...L.path[slug], out, final }, ...L.ends.filter(e => e.slug !== slug)].slice(0, 60); delete L.path[slug]; }
  if (!L.windows.some(w => w.slug === slug)) L.windows = [{ slug, out, final }, ...L.windows].slice(0, 20);
}
// Original vs learned vs market: same window, same second. The original's own total also counts windows where another was missing.
const PAIRS = [['learned', 'orig'], ['orig', 'mkt'], ['learned', 'mkt']];
function gradeDuel(L, slug, o, y, out, now) {
  const D = L.duel, tf = parseInt(slug.split('-')[2]) * 60, sq = p => (p - y) ** 2, hit = p => +((p >= .5) === !!y);
  if (o.orig != null) { const a = D.all ??= { n: 0, b: 0, h: 0 }; a.n++; a.b += sq(o.orig); a.h += hit(o.orig); }
  if ([o.orig, o.learned, o.mkt].some(p => p == null)) return;
  const g = D[tf] ??= { n: 0 }, add = (k, v) => { g[k] = (g[k] || 0) + v; }; g.n++;
  for (const k of ['orig', 'learned', 'mkt']) { add('b_' + k, sq(o[k])); add('h_' + k, hit(o[k])); }
  for (const [a, b] of PAIRS) { const d = sq(o[a]) - sq(o[b]); add(`d_${a}_${b}`, d); add(`q_${a}_${b}`, d * d); }
}
export function duelStats(L, tfs = [300, 900]) { // same shape as the scores in report.json
  const g = {}; for (const t of tfs) for (const [k, v] of Object.entries(L.duel[t] || {})) g[k] = (g[k] || 0) + v;
  const n = g.n || 0; if (!n) return { windows: 0 };
  const gap = (a, b) => { const m = g[`d_${a}_${b}`] / n, h = n > 1 ? 1.96 * Math.sqrt(Math.max(0, g[`q_${a}_${b}`] - n * m * m) / (n - 1) / n) : 1; return [m, m - h, m + h]; };
  return { windows: n, original: g.b_orig / n, acc_original: g.h_orig / n, learned: g.b_learned / n, acc_learned: g.h_learned / n, market: g.b_mkt / n, acc_market: g.h_mkt / n, learnedMinusOriginal: gap('learned', 'orig'), originalMinusMarket: gap('orig', 'mkt'), learnedMinusMarket: gap('learned', 'mkt') };
}
export const originalTotals = L => { const a = L.duel.all || { n: 0 }, wait = Object.values(L.obs).filter(o => o.orig != null).length; return { made: a.n + wait, graded: a.n, brier: a.n ? a.b / a.n : null, acc: a.n ? a.h / a.n : null }; };
export function prune(L, now) { // drop unbet observations that never resolved; bets are never dropped
  const old = slug => +slug.split('-')[3] * 1000 < now - 1728e5;
  L.shadow = L.shadow.filter(s => !old(s.slug)); for (const k of Object.keys(L.obs)) if (old(k)) delete L.obs[k]; for (const k of Object.keys(L.path)) if (old(k)) delete L.path[k];
  L.strikes = L.strikes.slice(-500); return L;
}

/* ---------- start call against end call ---------- */
export const MARKS = Object.freeze({ 300: [240, 60], 900: [720, 60], 3600: [2700, 120] }); // seconds left. Same moments as learn/livelog.py
export const markDue = (tf, left) => MARKS[tf].findIndex(at => left <= at && left > at - 8); // 0 start, 1 end, -1 neither
export function notePath(L, slug, i, { p, price, strike }) { // first write wins, so a call can never be revised later
  const x = L.path[slug] ??= {}, k = i ? 'end' : 'start'; if (x[k] || p == null) return false;
  x[k] = { p: +p.toFixed(4), price: +price.toFixed(2) }; if (strike) x.strike = strike; return true;
}
export function pathStory(a, b) { // plain words for what happened between two chances of Up
  const up = p => p >= .5, side = p => up(p) ? 'Up' : 'Down', d = Math.round((up(a) ? b - a : a - b) * 100);
  return up(a) !== up(b) ? `Flipped from ${side(a)} to ${side(b)}` : Math.abs(d) < 3 ? `Held ${side(a)}` : `Held ${side(a)}, ${Math.abs(d)} points ${d > 0 ? 'surer' : 'less sure'}`;
}
// The 24/7 record plus anything this device saw that the job has not graded yet, newest first.
export function mergeEnds(shared, device, tf) {
  const S = (shared || []).filter(r => r[0] === tf).map(r => ({ start: r[1], y: r[2], a: r[3], b: r[5], K: r[7], F: r[8] })), have = new Set(S.map(r => r.start));
  const D = (device || []).map(e => ({ e, k: e.slug.split('-') })).filter(({ k }) => parseInt(k[2]) * 60 === tf && !have.has(+k[3])).map(({ e, k }) => ({ start: +k[3], y: +(e.out === 'Up'), a: e.start?.p ?? null, b: e.end?.p ?? null, K: e.strike ?? null, F: e.final ?? null }));
  return [...S, ...D].sort((x, y) => y.start - x.start);
}

/* ---------- honest statistics ---------- */
export const BANDS = [[-1, 0], [0, .03], [.03, .07], [.07, .09], [.09, .12], [.12, 1]];
export function wilson(k, n) { if (!n) return null; const z = 1.96, p = k / n, d = 1 + z * z / n, m = (p + z * z / (2 * n)) / d, h = z / d * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [m - h, m + h]; }
export function aggStats(a) { // ROI is per dollar staked, held to settlement
  if (!a?.n) return { n: 0 }; const n = a.n, mu = a.r / n, sd = n > 1 ? Math.sqrt(Math.max(0, a.r2 - n * mu * mu) / (n - 1)) : 0, h = 1.96 * sd / Math.sqrt(n);
  return { n, win: a.win / n, need: a.cost / n, winCi: wilson(a.win, n), roi: n > 1 ? [mu, mu - h, mu + h] : [mu, -1, 1] };
}
export const betStats = rows => aggStats(rows.reduce((a, { win, cost }) => { const r = win / cost - 1; return { n: a.n + 1, win: a.win + win, cost: a.cost + cost, r: a.r + r, r2: a.r2 + r * r }; }, { n: 0, win: 0, cost: 0, r: 0, r2: 0 }));
export function tradeBands(L) {
  const T = L.trades.filter(t => t.out && t.kind === 'rule');
  return BANDS.filter(b => b[0] >= .07).map(([lo, hi]) => ({ lo, hi, ...betStats(T.filter(t => t.edge >= lo && t.edge < hi).map(t => ({ win: +(t.side === t.out), cost: t.cost }))) }));
}
export function obsBrier(L) { const b = L.brier, d = (k, n) => b[n] ? b[k] / b[n] : null; return { n: b.n || 0, raw: d('raw', 'n'), market: d('market', 'n'), nLearned: b.nLearned || 0, learned: d('learned', 'nLearned'), rawSame: d('rawSame', 'nLearned') }; }
export const variantStats = (L, R) => R.variants.map(v => ({ id: v.id, name: v.name, ...aggStats(L.agg[v.id + '@' + R.version]) }));
export const promotable = (s, live) => s.id !== 'live' && s.id !== 'original' && s.n >= PROOF.minWindows && s.roi[0] - (s.roi[0] - s.roi[1]) * PROOF.z / 1.96 > 0 && live?.n > 0 && s.roi[0] > live.roi[0];
