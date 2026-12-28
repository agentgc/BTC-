import * as C from './core.js';
import { originalCall } from './original.js'; // shadow only
const $ = (s, r = document) => r.querySelector(s), K = 'ledger3';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const usd = (x, d = 2) => x == null ? '–' : (x < 0 ? '-$' : '$') + Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = (x, d = 1) => x == null ? '–' : (x * 100).toFixed(d) + '%', cents = x => x == null ? '–' : +(x * 100).toFixed(1) + '¢', pts = x => (x >= 0 ? '+' : '') + (x * 100).toFixed(1);
const ct = t => new Date(t).toLocaleTimeString('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' });
const table = (rows, head) => `<table>${head ? '<tr>' + head.map(h => `<th>${h}</th>`).join('') + '</tr>' : ''}${rows.map(r => '<tr>' + r.map(c => `<td>${c}</td>`).join('') + '</tr>').join('')}</table>`;
const setHtml = (el, h) => { if (el && el._h !== h) { el._h = h; el.innerHTML = h; } }; // touch the page only when something changed
let skew = 0; const skews = [], now = () => Date.now() + skew;
const getJson = async (u, ms = 8000) => { const r = await fetch(u, { signal: AbortSignal.timeout(ms) }); if (!r.ok) throw Error('HTTP ' + r.status); return r.json(); };

/* ---------- storage: every change happens under a cross-tab lock on freshly loaded data ---------- */
let L, storageOk = true;
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const reload = () => L = C.fixLedger(read(K, null));
async function tx(fn) {
  const run = () => { const F = C.fixLedger(read(K, null)), r = fn(F); if (r === false || r?.no) return r;
    try { localStorage.setItem(K, JSON.stringify(F)); storageOk = true; L = F; return r; } catch { storageOk = false; return { no: 'This browser is not saving data, so bets are off.' }; } };
  return navigator.locks ? navigator.locks.request('btc-ledger', run) : run();
}
reload(); addEventListener('storage', e => { if (e.key === K || e.key === null) { reload(); renderPanels(); } });
const legacy = read('ledger', null)?.trades?.length || 0; // old-version bets stay untouched under their old key
const S = { bank: 100, risk: 2, maxStake: 5, dayLoss: 10, ...read('settings3', {}) };

/* ---------- rules, shared learning, report ---------- */
let R = null, W = null, REP = null, O = null, gate = { no: 'Loading rules…' }; const files = { rules: 'loading', weights: 'loading', report: 'loading', original: 'loading' };
async function loadShared() {
  const q = '?t=' + Math.floor(Date.now() / 6e5);
  await Promise.all([['original', d => O = d], ['rules', d => { R = d; gate = C.ruleGate(d); }], ['weights', d => W = d], ['report', d => REP = d]].map(async ([n, set]) => { try { set(await getJson(n + '.json' + q)); files[n] = 'ok'; } catch { files[n] = 'failed'; } })); renderPanels();
}

/* ---------- prices ---------- */
const F = { Coinbase: {}, Kraken: {}, Bitstamp: {} }, med = [], flow = []; let candles = [], candlesAt = 0;
function socket(url, sub, onMsg, ping) {
  let w, wait = 1000, last = 0, dead = false, timer;
  const open = () => { if (dead) return; try { w = new WebSocket(url); } catch { return again(); }
    w.onopen = () => { last = Date.now(); w.send(JSON.stringify(sub)); };
    w.onmessage = e => { last = Date.now(); wait = 1000; let d; try { d = JSON.parse(e.data); } catch { return; } onMsg(d); };
    w.onclose = again; };
  const again = () => { if (!dead) { clearTimeout(timer); timer = setTimeout(open, wait + Math.random() * 500); wait = Math.min(wait * 2, 30000); } };
  const iv = setInterval(() => { if (w?.readyState !== 1) return; if (Date.now() - last > 30000) w.close(); else if (ping) w.send(ping); }, 10000);
  open(); return { close() { dead = true; clearInterval(iv); clearTimeout(timer); w?.close(); } };
}
const tick = (n, p) => { p = +p; if (p > 0) { F[n].p = p; F[n].t = now(); } };
socket('wss://ws-feed.exchange.coinbase.com', { type: 'subscribe', product_ids: ['BTC-USD'], channels: ['ticker'] }, d => { if (d.type !== 'ticker') return; tick('Coinbase', d.price);
  if (d.time) { skews.push(Date.parse(d.time) - Date.now()); if (skews.length > 30) skews.shift(); const m = [...skews].sort((a, b) => a - b)[skews.length >> 1]; skew = Math.abs(m) > 1500 ? m : 0; } });
socket('wss://ws.kraken.com/v2', { method: 'subscribe', params: { channel: 'ticker', symbol: ['BTC/USD'], event_trigger: 'bbo' } }, d => { const x = d.channel === 'ticker' && d.data?.[0]; if (x) tick('Kraken', x.bid && x.ask ? (x.bid + x.ask) / 2 : x.last); });
socket('wss://ws.bitstamp.net', { event: 'bts:subscribe', data: { channel: 'live_trades_btcusd' } }, d => { if (d.event === 'trade') { tick('Bitstamp', d.data?.price); const q = +d.data?.amount * (+d.data?.type ? -1 : 1); if (Number.isFinite(q)) flow.push({ t: now(), q }); } });
const fresh = () => Object.values(F).filter(f => f.p && now() - f.t < 2500).map(f => f.p).sort((a, b) => a - b);
const median = v => v.length ? (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2 : null;
async function loadCandles() { try { const c = await getJson('https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60'); if (!Array.isArray(c)) throw 0; candles = c.map(r => ({ t: r[0], lo: r[1], hi: r[2], o: r[3], c: r[4], v: r[5] })).sort((a, b) => a.t - b.t); candlesAt = now(); } catch { /* stale state shows on the chip */ } }

/* ---------- markets ---------- */
const M = {}, api = 'https://gamma-api.polymarket.com/events/slug/';
const slugOf = (tf, s) => `btc-updown-${tf / 60}m-${s}`;
async function market(tf) {
  const start = Math.floor(now() / 1000 / tf) * tf; let m = M[tf];
  if (!m || m.start !== start) { m?.sock?.close(); m = M[tf] = { tf, start, end: start + tf, slug: slugOf(tf, start), book: {}, next: 0, fails: 0, estNext: 0 }; }
  if (m.busy) return; const t = now(), needM = (!m.ids || (!m.ptb && !m.prev)) && t >= m.next, needE = !m.ptb && !m.prev && !m.est && t >= m.estNext;
  if (!needM && !needE) return; m.busy = true;
  if (needM) try {
    const e = await getJson(api + m.slug), k = e.markets[0], ids = JSON.parse(k.clobTokenIds), o = JSON.parse(k.outcomes);
    m.ptb = +e.eventMetadata?.priceToBeat || null; m.rate = Number.isFinite(k.feeSchedule?.rate) ? k.feeSchedule.rate : null; m.minSize = k.orderMinSize || 5; m.rules = k.description;
    if (!m.ids) { m.ids = { Up: ids[o.indexOf('Up')], Down: ids[o.indexOf('Down')] }; stream(m); }
    m.fails = 0; m.err = null; m.next = now() + 5000;
    if (!m.ptb) try { m.prev = +(await getJson(api + slugOf(tf, start - tf))).eventMetadata?.finalPrice || null; } catch { /* retried */ }
  } catch (e) { m.fails++; m.err = 'Polymarket lookup failed. Retrying.'; m.next = now() + Math.min(2000 * 2 ** m.fails, 20000); }
  if (needE && !m.ptb && !m.prev) { m.estNext = now() + 10000; // settlement uses a 60s average, so estimate the strike the same way
    const a = med.filter(x => x.t > start * 1000 - 60000 && x.t <= start * 1000), h = candles.find(c => c.t === start - 60);
    m.est = a.length >= 40 ? a.reduce((s, x) => s + x.p, 0) / a.length : h ? (h.lo + h.hi + h.c) / 3 : null; }
  m.busy = false;
}
const book = (m, id, b, a) => { const f = x => new Map((x || []).map(l => [+l.price, +l.size])); m.book[id] = { b: f(b), a: f(a), t: now() }; };
function stream(m) { m.sock = socket('wss://ws-subscriptions-clob.polymarket.com/ws/market', { assets_ids: Object.values(m.ids), type: 'market' }, d => { for (const x of [].concat(d)) {
  if (x.event_type === 'book') book(m, x.asset_id, x.bids, x.asks);
  for (const c of x.price_changes || []) { const b = m.book[c.asset_id]; if (!b) continue; const s = c.side === 'BUY' ? b.b : b.a; +c.size ? s.set(+c.price, +c.size) : s.delete(+c.price); b.t = now(); } } }, 'PING'); }
function pollBooks() { if (document.hidden) return; for (const m of Object.values(M)) for (const id of Object.values(m.ids || {})) if (!m.book[id] || now() - m.book[id].t > 1200) getJson('https://clob.polymarket.com/book?token_id=' + id, 3000).then(d => d.bids && book(m, id, d.bids, d.asks)).catch(() => {}); }
function quote(m, side) { const b = m.book[m.ids?.[side]]; if (!b || now() - b.t > 3000 || !b.a.size || !b.b.size) return null; const asks = [...b.a]; return { ask: Math.min(...asks.map(a => a[0])), bid: Math.max(...b.b.keys()), asks }; }

/* ---------- one view of a window ---------- */
function view(m) {
  const v = fresh(), md = median(v), left = m.end - now() / 1000, strike = m.ptb || m.prev || m.est || null, official = !!(m.ptb || m.prev);
  const x = { left, md, strike, official, feeds: v.length, spread: v.length > 1 ? (v.at(-1) - v[0]) / md : null, quotes: { Up: quote(m, 'Up'), Down: quote(m, 'Down') } };
  x.mkt = x.quotes.Up ? (x.quotes.Up.ask + x.quotes.Up.bid) / 2 : null;
  const done = candles.filter(c => c.t + 60 <= now() / 1000); x.candlesOk = done.length >= 66 && now() / 1000 - done.at(-1).t < 200;
  // x.o is the shadow original. It never enters x.p, which is all the buy decision reads. An error in it cannot stop the page.
  if (md && strike && left > 0) try { x.o = originalCall({ now: now(), end: m.end, tf: m.tf, K: strike, official, md, med, flow, flowFresh: now() - F.Bitstamp.t < 2000, hist: candles, mkt: x.mkt, prev: L.windows.find(w => w.slug.startsWith(`btc-updown-${m.tf / 60}m-`))?.out }, O); } catch (e) { x.o = null; console.warn('shadow original', e); }
  if (!md || !strike || !x.candlesOk || left <= 0) return x;
  let fwd = md; if (left < 60) { const s = med.filter(a => a.t >= (m.end - 60) * 1000), w = (60 - left) / 60; if (s.length < (60 - left) * .6) { x.gap = true; return x; } fwd = w * s.reduce((a, b) => a + b.p, 0) / s.length + (1 - w) * md; }
  const r = C.rawModel(done, md, strike, left, m.tf, official, fwd); if (!r) return x;
  x.r = r; x.p = C.predict(r, x.mkt, m.tf, W); x.lo = r.fwd * Math.exp(-r.sd); x.hi = r.fwd * Math.exp(r.sd); return x;
}
const inputs = (m, x, model, dollars) => ({ pUp: x.p?.[model] ?? null, official: x.official, quotes: x.quotes, rate: m.rate, left: x.left, tf: m.tf, feeds: x.feeds, spread: x.spread, dollars });

/* ---------- betting and logging ---------- */
// One graded call per window, all models at the same second: 2:00 left (5m), 4:00 left (15m).
async function logCall(m, x) {
  const at = m.tf === 300 ? 120 : 240; if (x.left > at || x.left <= at - 4 || L.obs[m.slug] || !(x.p || x.o)) return;
  await tx(l => { l.obs[m.slug] ??= { orig: x.o?.p ?? null, raw: x.p?.raw ?? null, learned: x.p?.learned ?? null, mkt: x.mkt }; });
}
async function act(m, x) {
  await logCall(m, x);
  if (!R || !x.p) return x.d = { no: files.rules === 'failed' ? 'Rules file failed to load.' : m.err || (x.gap ? 'Page was asleep. Skipping this finish.' : !x.feeds ? 'Connecting to prices…' : !x.candlesOk ? 'Loading price history…' : !x.strike ? 'Waiting for the price to beat…' : 'Waiting for data…') };
  // shadow variants and the calibration sample: no money, one row per window
  const rows = R.variants.filter(v => !L.shadow.some(s => s.v === v.id && s.slug === m.slug)).map(v => { const rule = C.ruleFor(R, v), d = C.decide({ ...inputs(m, x, rule.model, 5), ...(rule.model === 'original' && { pUp: x.o?.p ?? null }) }, rule); return d.no ? null : { v: v.id, ver: R.version, slug: m.slug, side: d.side, cost: +C.gradeCost(d, rule, R, m.rate).toFixed(5), edge: +d.edge.toFixed(4) }; }).filter(Boolean);
  const sd = m.est && (m.ptb || m.prev) && !m.estLogged ? { slug: m.slug, d: m.est - (m.ptb || m.prev) } : null;
  if (rows.length || sd) { if (sd) m.estLogged = 1; await tx(l => { for (const r of rows) if (!l.shadow.some(s => s.v === r.v && s.slug === r.slug)) l.shadow.push(r); if (sd && !l.strikes.some(s => s.slug === sd.slug)) l.strikes.push(sd); C.prune(l, now()); }); }
  if (gate.no) return x.d = gate;
  const base = { model: 'live', slug: m.slug, tf: m.tf, end: m.end, official: x.official, strike: x.strike, left: Math.round(x.left), raw: x.p.raw, mkt: x.mkt, ver: R.version };
  const shot = C.armedShot(L, m.slug, now());
  if (shot) { // one-time trigger: skips the edge test, never the guardrails or the price band
    const q = C.sideQuote(shot.side, x.p.live, x.quotes[shot.side], m.rate, R.live, shot.stake);
    if (q && !q.thin && q.ask >= R.live.lo && q.ask <= R.live.hi && q.ask - q.bid <= R.live.maxSpread && x.left > R.live.minLeft && x.feeds >= R.live.minFeeds) {
      const r = await tx(l => C.fireShot(l, shot.id, { ...base, side: shot.side, ask: q.ask, fill: q.fill, cost: q.cost, edge: q.edge, p: q.p, stake: shot.stake }, { S, now: now() })); if (r.trade) { beep(r.trade); renderPanels(); } } }
  const cap = C.contestOf(L)?.maxStake || S.maxStake, d = x.d = C.decide(inputs(m, x, 'live', cap), R.live);
  if (d.no) return;
  if (d.stake === undefined) { const r = await tx(l => { const stake = C.stakeFor(l, S, R, d, now()); return C.placeBet(l, { ...base, kind: 'rule', side: d.side, ask: d.ask, fill: d.fill, cost: d.cost, edge: d.edge, p: d.p, need: d.need, max: d.max, stake }, { S, now: now() }); });
    if (r.trade) { beep(r.trade); renderPanels(); } else x.block = r.no; }
}
async function exits() {
  const t = C.openBet(L), m = t && M[t.tf]; if (!t || m?.slug !== t.slug || m.rate == null || !R) return; const q = quote(m, t.side); if (!q) return;
  const e = C.exitCheck(t, q.bid, m.rate, t.end - now() / 1000, now(), R); if (!e.exit && e.peak < (t.peak || 0) + .02) return;
  await tx(l => { const y = l.trades.find(z => z.id === t.id); if (!y || !C.isOpen(y)) return false; y.peak = e.peak; if (e.exit) { y.exit = e.exit; y.pl = e.exit.pl; y.closedAt = now(); } }); if (e.exit) renderPanels();
}
let settling = false; const tries = {};
async function settle() {
  if (settling) return; settling = true;
  try { const due = new Set([...L.trades.filter(t => !t.out), ...L.shadow].map(t => t.slug).concat(Object.keys(L.obs)));
    for (const slug of due) { const [, , tf, s] = slug.split('-'); if (now() / 1000 < +s + parseInt(tf) * 60 + 10 || (tries[slug]?.at || 0) > now()) continue;
      try { const e = await getJson(api + slug), k = e.markets[0], p = JSON.parse(k.outcomePrices).map(Number); if (!k.closed || !p.includes(1)) throw 0; const out = JSON.parse(k.outcomes)[p.indexOf(1)];
        await tx(l => C.settleWindow(l, slug, out, +e.eventMetadata?.finalPrice || null, now())); delete tries[slug]; renderPanels();
      } catch { const n = (tries[slug]?.n || 0) + 1; tries[slug] = { n, at: now() + Math.min(5000 * 2 ** n, 3e5) }; } } } finally { settling = false; }
}
let sound = false, ac; function beep(t) { if (!sound) return; const o = ac.createOscillator(); o.connect(ac.destination); o.start(); o.stop(ac.currentTime + .25); try { new Notification(`${t.side} ${t.tf / 60}m`, { body: `${cents(t.ask)}, stake ${usd(t.stake)}` }); } catch { /* optional */ } }

/* ---------- cards: built once, then patched ---------- */
const cards = {}, seen = new WeakMap(), io = window.IntersectionObserver ? new IntersectionObserver(es => es.forEach(e => seen.set(e.target, e.isIntersecting)), { rootMargin: '600px' }) : null;
for (const tf of [300, 900]) { const el = $('#c' + tf); el.innerHTML = `<div class="row"><h2>${tf / 60} minute</h2><span class="clock">–:––</span></div><div class="row"><span class="call">Loading…</span><span class="chip strike">strike</span></div><div class="verdict">DO NOT BUY</div><p class="why">Loading market…</p><div class="proj">–</div><small class="range"></small><canvas role="img" aria-label="BTC price, price to beat and projected end"></canvas><div class="edges"></div><a class="b" target="_blank" rel="noopener">View market</a><details><summary>Numbers</summary><div class="nums"></div></details>`;
  cards[tf] = Object.fromEntries(['clock', 'call', 'strike', 'verdict', 'why', 'proj', 'range', 'edges', 'nums'].map(k => [k, $('.' + k, el)])); cards[tf].cv = $('canvas', el); cards[tf].a = $('a', el); io?.observe(cards[tf].cv); }
function render(m, x) {
  const c = cards[m.tf], l = Math.max(0, Math.floor(x.left)), p = x.p?.live, t = L.trades.find(t => t.slug === m.slug && C.isOpen(t)), D = (el, s) => { if (el.textContent !== s) el.textContent = s; };
  D(c.clock, `${Math.floor(l / 60)}:${String(l % 60).padStart(2, '0')}`); D(c.call, p == null ? 'No call yet' : `Call: ${p >= .5 ? 'UP' : 'DOWN'} ${pct(Math.max(p, 1 - p), 0)}${Math.abs(p - .5) < .03 ? ' (toss-up)' : ''}`); if (c.a.href !== 'https://polymarket.com/event/' + m.slug) c.a.href = 'https://polymarket.com/event/' + m.slug;
  c.strike.className = 'chip strike ' + (!x.strike ? '' : x.official ? 'ok' : 'warn'); D(c.strike, !x.strike ? 'strike loading' : x.official ? 'official strike' : 'ESTIMATED strike: 9+ pts');
  const buy = !t && x.d?.side && !x.block, side = t?.side || (buy && x.d.side); c.verdict.className = 'verdict ' + (side === 'Up' ? 'up' : side ? 'dn' : ''); D(c.verdict, t ? `BET OPEN: ${t.side.toUpperCase()}` : buy ? `BUY ${side.toUpperCase()}` : 'DO NOT BUY');
  D(c.why, t ? `Paper ${usd(t.stake)} at ${cents(t.fill)} incl. slippage.${t.max ? ` Do not chase above ${cents(t.max)}.` : ''} Wins ${usd(t.shares - t.stake)} or loses ${usd(t.stake)}.${t.shares < m.minSize ? ` Under the ${m.minSize}-share minimum for a real order.` : ''}` : x.block || x.d?.no || '');
  D(c.proj, x.r ? `Projected end ${usd(x.r.fwd)}` : 'Projected end –'); D(c.range, x.r ? `68% range ${usd(x.lo, 0)} to ${usd(x.hi, 0)}` : '');
  const need = R ? R.live.minEdge + (x.official ? 0 : R.live.estExtra) : null;
  setHtml(c.edges, R ? table(['Up', 'Down'].map(s => { const q = C.sideQuote(s, p, x.quotes[s], m.rate, R.live, 5); return [s, cents(q?.ask), q?.fill ? cents(q.cost) : '–', q?.fill ? `<span class="${q.edge >= need ? 'good' : ''}">${pts(q.edge)}</span>` : '–', '+' + (need * 100).toFixed(0)]; }), ['Side', 'Ask', 'All-in cost', 'Edge', 'Need']) : '');
  if (c.nums.parentElement.open) setHtml(c.nums, table([['Price to beat', usd(x.strike)], ['BTC now', usd(x.md)], ['Distance', x.md && x.strike ? usd(x.md - x.strike) : '–'], ['Market P(Up)', pct(x.mkt)], ['Raw model', pct(x.p?.raw)], ['Learned model', x.p?.learned == null ? 'not loaded' : pct(x.p.learned) + (W.useLearned ? '' : ' (off)')], ['Original pre-v3 (shadow)', pct(x.o?.p)], ['Market-anchored (shadow)', pct(x.p?.anchor)], ['Fee rate', m.rate ?? '–']]) + `<small>${esc(m.rules)}</small>`);
  draw(c.cv, m, x);
}
function draw(cv, m, x) {
  if (io && seen.get(cv) === false) return; const dpr = Math.min(devicePixelRatio || 1, 2), w = cv.clientWidth, h = 120; if (!w) return;
  if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = h * dpr; } const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h); g.font = '12px system-ui,sans-serif';
  const from = now() / 1000 - (m.tf === 300 ? 900 : 2700), P = candles.filter(c => c.t + 60 >= from).map(c => [c.t + 60, c.c]).filter(q => q[0] <= now() / 1000); if (x.md) P.push([now() / 1000, x.md]);
  if (P.length < 2) { g.fillStyle = '#a9bcd0'; g.fillText(candlesAt ? 'Waiting for prices…' : 'Loading chart…', 12, 62); return; }
  const ys = P.map(q => q[1]).concat([x.strike, x.lo, x.hi].filter(Boolean)); let lo = Math.min(...ys), hi = Math.max(...ys); const pad = (hi - lo) * .12 || 10; lo -= pad; hi += pad;
  const X = t => 6 + (t - P[0][0]) / (m.end - P[0][0]) * (w - 14), Y = v => 6 + (hi - v) / (hi - lo) * (h - 12), nowX = X(now() / 1000);
  if (x.r) { g.fillStyle = 'rgba(94,224,160,.16)'; g.beginPath(); g.moveTo(nowX, Y(x.md)); g.lineTo(X(m.end), Y(x.hi)); g.lineTo(X(m.end), Y(x.lo)); g.fill(); }
  g.strokeStyle = 'rgba(169,188,208,.3)'; g.setLineDash([2, 3]); g.beginPath(); g.moveTo(X(m.start), 0); g.lineTo(X(m.start), h); g.stroke();
  if (x.strike) { g.strokeStyle = g.fillStyle = '#e0b04a'; g.setLineDash([6, 4]); g.beginPath(); g.moveTo(0, Y(x.strike)); g.lineTo(w, Y(x.strike)); g.stroke(); const y = Y(x.strike); g.fillText('to beat', 6, y > 20 ? y - 5 : y + 14); }
  g.setLineDash([]); g.strokeStyle = '#4dc3ff'; g.lineWidth = 2; g.beginPath(); P.forEach((q, i) => g[i ? 'lineTo' : 'moveTo'](X(q[0]), Y(q[1]))); g.stroke(); g.lineWidth = 1;
  if (x.r) { g.fillStyle = '#5ee0a0'; g.beginPath(); g.arc(X(m.end), Y(x.r.fwd), 4, 0, 7); g.fill(); }
}

/* ---------- panels ---------- */
const roi = s => !s.n ? '–' : `<span class="${s.roi[1] > 0 ? 'good' : s.roi[2] < 0 ? 'bad' : ''}">${pts(s.roi[0])}%</span><br><small>${pts(s.roi[1])} to ${pts(s.roi[2])}</small>`;
const statRow = (name, s) => [name, (s.n || 0).toLocaleString(), pct(s.win), pct(s.need), roi(s)], statHead = ['', 'Bets', 'Win', 'Needed', 'Return (95% range)'];
const bandName = b => b.lo < 0 ? 'Under 0' : b.hi >= 1 ? '12+' : `${Math.round(b.lo * 100)} to ${Math.round(b.hi * 100)}`;
const ago = iso => { const m = Math.round((Date.now() - Date.parse(iso)) / 6e4); return m < 90 ? m + ' min ago' : m < 2880 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' days ago'; };
const model = () => REP && !REP.synthetic && REP.schema === 3 ? REP.model : null;
function verdict() { const m = model(); if (files.report === 'loading') return 'Paper only. Loading track record…'; if (!m) return 'Paper only. No edge proven. Waiting for the first clean retrain.';
  if (!m.gate.beatsMarket) return "Paper only. No edge proven: the model does not beat Polymarket's own price."; if (!m.gate.edgeProven) return 'Paper only. No edge proven after costs.'; return 'Paper only. Passes the backtest. Live results still have to confirm it.'; }
function renderPanels() {
  if (!R) { setHtml($('#honest'), `<p class="load">${files.rules === 'failed' ? 'Rules failed to load. Refresh to retry.' : 'Loading…'}</p>`); return; }
  $('#verdict').textContent = verdict(); const m = model(), sc = m?.score, T = L.trades.filter(t => t.out && t.kind === 'rule'), ts = C.betStats(T.map(t => ({ win: +(t.side === t.out), cost: t.cost }))), est = T.filter(t => !t.official).length, b = C.obsBrier(L), og = C.originalTotals(L), vs = C.variantStats(L, R), live = vs[0], P = R.promotion.minWindows, miss = L.strikes.map(s => Math.abs(s.d));
  const stamp = W?.schema === 3 && W.updated, stale = stamp && Date.now() - Date.parse(stamp) > 3 * 36e5, B = x => x == null ? '–' : x.toFixed(4), tile = (k, v, s, c = '') => `<div class="tile"><small>${k}</small><b class="${c}">${v}</b><small>${s}</small></div>`;
  setHtml($('#honest'), `<div class="tiles">${tile('Settled bets here', ts.n, ts.n < P ? `too few: need ${P}+` : `${est} on estimated strikes`, ts.n < P ? 'gold' : '')}${tile('Win rate here', pct(ts.win), ts.n ? `needed ${pct(ts.need)} to break even` : 'no bets settled')}${tile('Last retrain', stamp ? ago(stamp) : 'pending', files.weights === 'failed' ? 'file failed to load' : !stamp ? 'waiting for the hourly job' : stale ? 'late: check Actions' : `${(W.windows || 0).toLocaleString()} windows, learning ${W.useLearned ? 'on' : 'off'}`, stale || !stamp ? 'gold' : '')}${tile('Estimated strikes', miss.length ? usd(miss.reduce((a, x) => a + x, 0) / miss.length) : '–', miss.length ? `average miss, ${miss.length} windows` : 'average miss, none yet')}</div>`
    + duel(m, B) + `<p><small>Original on this device: ${og.made} calls, ${og.graded} graded${og.graded ? `, ${pct(og.acc)} right, Brier ${B(og.brier)}` : ''}. Shadow only, never a BUY.</small></p>`
    + `<details><summary>By window length, raw v3 model, recent calls</summary>` + table([...(m ? [300, 900].map(t => duelRow(`${t / 60}m <small>backtest</small>`, m.byTf[t], B)) : []), ...[300, 900].map(t => duelRow(`${t / 60}m <small>this device</small>`, C.duelStats(L, [t]), B))], duelHead) + table([['Raw v3, backtest', sc ? sc.windows.toLocaleString() : 0, B(sc?.raw)], ['Raw v3, this device', b.n, B(b.raw)]], ['', 'Windows', 'Brier'])
      + (L.calls.length ? table(L.calls.slice(0, 20).map(c => { const [, , tf, s] = c.slug.split('-'); return [`${ct(+s * 1000)} ${tf}`, pct(c.orig, 0), pct(c.learned, 0), pct(c.mkt, 0), `<span class="${(c.orig >= .5) === (c.out === 'Up') ? 'good' : 'bad'}">${esc(c.out)}</span>`]; }), ['P(Up), window CT', 'Original', 'Learned', 'Market', 'Result']) : '') + '</details>'
    + `<p><b>Results by edge</b> <small>edge points claimed at entry, held to settlement</small></p>` + table([...C.tradeBands(L).map(x => statRow(bandName(x) + ' <small>live</small>', x)), ...(m?.bands || []).map(x => statRow(bandName(x) + ' <small>backtest</small>', x))], statHead)
    + `<details><summary>Rule tests (no bets placed)</summary>` + table(vs.flatMap((v, i) => [statRow(esc(v.name) + ' <small>live</small>' + (C.promotable(v, live) ? ' <span class="good">ready to review</span>' : ''), v), ...(m ? [statRow('<small>backtest</small>', m.variants[i] || {})] : [])]), statHead) + `<small>A test needs ${P}+ windows, a return clearly above zero after allowing for ${vs.length} tests, and a better return than the live rule. A changed buy rule without that turns bets off.</small></details>`
    + (REP?.market ? `<details><summary>Is Polymarket already right? (${(REP.market.windows[300] + REP.market.windows[900]).toLocaleString()} windows)</summary>` + table(REP.market.bands.map(x => statRow(`${x.tf / 60}m, any side ${Math.round(x.lo * 100)}–${Math.round(x.hi * 100)}¢`, x)), statHead) + '<small>Buying blindly at market price, after fee and 1¢ slippage. About zero before costs means the price is fair.</small></details>' : ''));
  renderContest(); renderLedger();
}
const duelHead = ['', 'Windows', 'Original', 'Learned', 'Market'];
const duelRow = (n, s, B) => { const c = k => s?.windows && s[k] != null ? `${B(s[k])}<br><small>${pct(s['acc_' + k])}</small>` : '–'; return [n, (s?.windows || 0).toLocaleString(), c('original'), c('learned'), c('market')]; };
function duel(m, B) {
  const src = [['Backtest', m?.score], ['Since v3', m?.forward], ['This device', C.duelStats(L)]], gap = (s, k) => !s?.windows || !s[k] ? '–' : s.windows < C.PROOF.minWindows ? '<small>too few</small>' : `<span class="${s[k][2] < 0 ? 'good' : s[k][1] > 0 ? 'bad' : ''}">${s[k][0].toFixed(4)}</span><br><small>${s[k][1].toFixed(4)} to ${s[k][2].toFixed(4)}</small>`;
  return `<p><b>Original vs Learned vs Market</b> <small>Brier score, lower is better. Direction accuracy underneath.</small></p>` + table(src.map(([n, s]) => duelRow(n, s, B)), duelHead)
    + `<p><b>Gap in Brier</b> <small>below zero: the first one is better. 95% range.</small></p>` + table([['Learned − Original', 'learnedMinusOriginal'], ['Original − Market', 'originalMinusMarket'], ['Learned − Market', 'learnedMinusMarket']].map(([n, k]) => [n, ...src.map(([, s]) => gap(s, k))]), ['', ...src.map(s => s[0])])
    + `<small>${m && !m.score.original ? 'Original scores appear after the next hourly retrain. ' : ''}Backtest: the old recipe, refit only on earlier windows. Since v3: the frozen original on windows it never saw. Both use several checks per window, so compare across a row, not down a column.</small>`;
}
let formKey = null;
function renderContest() {
  const el = $('#contest'), c = C.contestOf(L);
  if (!c) { if (formKey === 'new') return; formKey = 'new'; el._h = null; setHtml(el, [['start', 'Start $', 50], ['floor', 'Floor $', 20], ['target', 'Target $ (0 = none)', 0], ['stake', 'Stake $ (0 = auto)', 0], ['maxStake', 'Max stake $', 10], ['hours', 'Hours', 24]].map(([k, n, v]) => `<label>${n}<input type="number" min="0" inputmode="decimal" data-c="${k}" value="${v}"></label>`).join('') + '<label>Drawdown throttle<input type="checkbox" data-c="throttle" checked></label><br><button data-act="start">Start contest</button><p id="cmsg" class="bad"></p>'); return; }
  const st = C.contestState(L, c, now()), key = c.id + st.status + (C.openBet(L)?.id || ''); const armed = c.shots.find(s => !s.firedAt && !s.cancelled && s.end * 1000 > now()), mult = c.throttle && R ? C.throttleMult(R, st.drawdown) : 1;
  if (formKey !== key) { formKey = key; el._h = null; setHtml(el, `<div class="cs"></div>${st.status === 'live' ? `<p><b>One-time bet</b> <small>fires once, in the current window only</small></p><label>Window<select data-o="tf"><option value="300">5m</option><option value="900">15m</option></select></label><label>Side<select data-o="side"><option>Up</option><option>Down</option></select></label><label>Stake $<input type="number" min="1" inputmode="decimal" data-o="stake" value="5"></label><br><button data-act="arm">Arm one-time bet</button><button data-act="disarm">Cancel armed</button>` : ''}<button data-act="end">End contest</button><p id="cmsg" class="bad"></p>`); }
  setHtml($('.cs', el), table([['Status', st.status], ['Balance', usd(st.bal)], ['Floor', usd(c.floor)], ['Most you can stake now', usd(Math.min(st.room, c.maxStake * mult))], ['Drawdown', pct(st.drawdown, 0) + (mult < 1 ? ` <span class="gold">stakes x${mult}</span>` : '')], ['Bets', st.n], ['One-time bet', armed ? `armed: ${armed.side} ${usd(armed.stake)}` : 'none armed'], ['Ends', new Date(c.endAt).toLocaleString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' CT']]));
}
function renderLedger() { const b = C.balances(L, 'practice', S.bank), T = [...L.trades].reverse().slice(0, 60);
  setHtml($('#ledger'), `<p>Practice balance ${usd(b.bal)}${legacy ? ` <small>· ${legacy} bets from the old version are kept in the backup, not counted</small>` : ''}</p>` + (T.length ? '<div class="scroll">' + table(T.map(t => [`${ct(t.at)} ${t.tf / 60}m`, t.side + (t.kind === 'one-time' ? ' (one-time)' : ''), cents(t.fill), pts(t.edge) + (t.official ? '' : ' est'), usd(t.stake), C.isOpen(t) ? 'open' : t.exit ? t.exit.why : t.side === t.out ? 'Won' : 'Lost', C.isOpen(t) ? '' : `<span class="${t.pl > 0 ? 'good' : 'bad'}">${usd(t.pl)}</span>`]), ['Time CT', 'Side', 'Fill', 'Edge', 'Stake', 'Result', 'P/L']) + '</div>' : '<p class="load">No paper bets yet.</p>')); }
function renderFeeds() {
  const chip = (n, c, t) => `<span class="chip ${c}">${n} ${t}</span>`, f = Object.entries(F).map(([n, f]) => !f.p ? chip(n, '', 'connecting') : now() - f.t < 2500 ? chip(n, 'ok', 'live') : chip(n, 'warn', 'quiet'));
  const old = candles.length && now() / 1000 - candles.at(-1).t > 200, bk = Object.values(M).some(m => quote(m, 'Up')), er = Object.values(M).some(m => m.err);
  f.push(chip('History', !candles.length ? '' : old ? 'err' : 'ok', !candles.length ? 'loading' : old ? 'stale' : 'live'), chip('Polymarket', er ? 'err' : bk ? 'ok' : '', er ? 'error' : bk ? 'live' : 'loading')); if (files.weights === 'failed' || files.report === 'failed' || files.original === 'failed') f.push(chip('Learning', 'err', 'failed')); setHtml($('#feeds'), f.join(''));
  const a = $('#alert'), msg = !storageOk ? 'This browser is not saving data (private mode or full storage). Bets are off.' : skew ? `Your device clock is off by ${Math.round(Math.abs(skew) / 1000)}s. Corrected here; fix it in settings.` : performance.now() > 20000 && !fresh().length ? 'No live prices. A network, VPN or ad blocker may be blocking the exchanges.' : ''; a.hidden = !msg; if (a.textContent !== msg) a.textContent = msg;
}

/* ---------- controls ---------- */
setHtml($('#set'), [['bank', 'Bankroll $'], ['risk', 'Max risk %'], ['maxStake', 'Max stake $'], ['dayLoss', 'Daily loss limit %']].map(([k, n]) => `<label>${n}<input type="number" min="0" inputmode="decimal" data-k="${k}" value="${esc(S[k])}"></label>`).join(''));
$('#set').onchange = e => { const v = +e.target.value; if (!(v > 0)) { e.target.value = S[e.target.dataset.k]; return; } S[e.target.dataset.k] = v; try { localStorage.setItem('settings3', JSON.stringify(S)); } catch { storageOk = false; } renderLedger(); };
const save = (name, text, type) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };
const say = r => { const p = $('#cmsg'); if (p) p.textContent = r?.no || ''; };
const ACT = {
  async start() { const f = Object.fromEntries([...document.querySelectorAll('[data-c]')].map(i => [i.dataset.c, i.type === 'checkbox' ? i.checked : i.value === '' ? NaN : +i.value])); const r = await tx(l => { if (C.contestOf(l)) return { no: 'A contest is already running.' }; if (C.openBet(l)) return { no: 'Wait for the open bet to settle.' }; const c = C.newContest(f, now()); if (c.no) return c; l.contests.push(c); l.active = c.id; return c; }); renderPanels(); say(r); },
  async end() { if (!confirm('End this contest? Its bets stay in the ledger.')) return; const r = await tx(l => { if (C.openBet(l)) return { no: 'Wait for the open bet to settle.' }; l.contests = l.contests.map(c => c.id === l.active ? { ...c, endedAt: now() } : c); l.active = null; return {}; }); renderPanels(); say(r); },
  async arm() { const g = k => $(`[data-o=${k}]`).value, m = M[g('tf')]; if (!m) return say({ no: 'Market still loading.' }); const r = await tx(l => C.armShot(l, { slug: m.slug, side: g('side'), stake: +g('stake'), end: m.end }, now())); renderPanels(); say(r); },
  async disarm() { await tx(l => { l.contests = l.contests.map(c => ({ ...c, shots: c.shots.map(s => s.firedAt ? s : { ...s, cancelled: true }) })); }); renderPanels(); },
  csv() { const k = ['at', 'acct', 'kind', 'ver', 'slug', 'side', 'ask', 'fill', 'cost', 'p', 'raw', 'mkt', 'edge', 'official', 'strike', 'left', 'stake', 'shares', 'out', 'pl', 'holdPl']; save('btc-paper-bets.csv', [k.concat('exit').join(), ...L.trades.map(t => k.map(n => n === 'at' ? new Date(t.at).toISOString() : t[n] ?? '').concat(t.exit?.why || '').join())].join('\n'), 'text/csv'); },
  backup() { save('btc-backup.json', JSON.stringify({ ledger3: L, oldLedger: read('ledger', null), settings: S }, null, 1), 'application/json'); },
  async wipe() { if (!confirm('Erase all paper bets and contests on this device? Back up first to keep the record.')) return; const r = await tx(l => { if (C.contestOf(l)) return { no: 'End the contest first.' }; Object.assign(l, C.emptyLedger()); return {}; }); if (r.no) alert(r.no); renderPanels(); },
  sound(e) { sound = !sound; ac ??= new AudioContext(); if (sound && window.Notification) Notification.requestPermission(); e.textContent = 'Sound: ' + (sound ? 'on' : 'off'); }
};
document.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b) ACT[b.dataset.act](b); });

/* ---------- main loop ---------- */
let running = false;
async function loop() {
  if (running) return; running = true;
  try { const p = median(fresh()); if (p) med.push({ t: now(), p }); while (med.length > 3700) med.shift(); while (flow.length && flow[0].t < now() - 60000) flow.shift();
    for (const tf of [300, 900]) { market(tf); const m = M[tf], x = view(m); await act(m, x); if (!document.hidden) render(m, x); }
    await exits(); if (!document.hidden) { renderFeeds(); renderContest(); }
  } catch (e) { console.error(e); const a = $('#alert'); a.hidden = false; a.textContent = 'Something broke: ' + e.message + '. Refresh the page.'; } finally { running = false; }
}
renderPanels(); renderFeeds(); await Promise.all([loadShared(), loadCandles()]); loop();
setInterval(loop, 1000); setInterval(pollBooks, 1300); setInterval(loadCandles, 20000); setInterval(settle, 5000); setInterval(loadShared, 6e5);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { reload(); renderPanels(); loadCandles(); } });

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
