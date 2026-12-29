import * as C from './core.js?v=4.2.0';
const $ = (s, r = document) => r.querySelector(s), K = 'ledger3';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const usd = (x, d = 2) => x == null ? '–' : (x < 0 ? '-$' : '$') + Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = (x, d = 1) => x == null ? '–' : (x * 100).toFixed(d) + '%', cents = x => x == null ? '–' : +(x * 100).toFixed(1) + '¢', pts = x => (x >= 0 ? '+' : '') + (x * 100).toFixed(1);
const ct = t => new Date(t).toLocaleTimeString('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' });
const table = (rows, head) => `<table>${head ? '<tr>' + head.map(h => `<th>${h}</th>`).join('') + '</tr>' : ''}${rows.map(r => '<tr>' + r.map(c => `<td>${c}</td>`).join('') + '</tr>').join('')}</table>`;
const D = (el, s) => { if (el.textContent !== s) el.textContent = s; };
const setHtml = (el, h) => { // touch the page only when something changed, and keep open sections open
  if (!el || el._h === h) return; const open = [...el.querySelectorAll('details')].map(d => d.open), y = $('.scroll', el)?.scrollTop; el._h = h; el.innerHTML = h;
  el.querySelectorAll('details').forEach((d, i) => { d.open = !!open[i]; }); if (y) { const s = $('.scroll', el); if (s) s.scrollTop = y; } };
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
const S = { bank: 100, risk: 2, maxStake: 5, dayLoss: 10, ...read('settings3', {}) };

/* ---------- rules, shared learning, report ---------- */
let R = null, W = null, REP = null, gate = { no: 'Loading rules…' }; const files = { rules: 'loading', weights: 'loading', report: 'loading' };
async function loadShared() {
  const q = '?t=' + Math.floor(Date.now() / 6e5);
  await Promise.all([['rules', d => { R = d; gate = C.ruleGate(d); }], ['weights', d => W = d], ['report', d => REP = d]].map(async ([n, set]) => { try { set(await getJson(n + '.json' + q)); files[n] = 'ok'; } catch { files[n] = 'failed'; } })); renderPanels();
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
const TFS = [300, 900, 3600], NAME = { 300: '5 minute', 900: '15 minute', 3600: '1 hour' }, AT = { 300: 120, 900: 240, 3600: 900 };
async function market(tf) {
  const start = Math.floor(now() / 1000 / tf) * tf; let m = M[tf];
  if (!m || m.start !== start) { m?.sock?.close(); m = M[tf] = { tf, start, end: start + tf, slug: slugOf(tf, start), book: {}, next: 0, fails: 0, estNext: 0 }; }
  if (m.busy) return; const t = now(), needM = (!m.ids || (!m.ptb && !m.prev)) && t >= m.next, needE = !m.ptb && !m.prev && !m.est && t >= m.estNext;
  if (!needM && !needE) return; m.busy = true;
  if (needM) try {
    const e = await getJson(api + C.polySlug(m.slug)), k = e.markets[0], ids = JSON.parse(k.clobTokenIds), o = JSON.parse(k.outcomes);
    m.ptb = +e.eventMetadata?.priceToBeat || null; m.rate = Number.isFinite(k.feeSchedule?.rate) ? k.feeSchedule.rate : null; m.minSize = k.orderMinSize || 5; m.rules = k.description;
    if (!m.ids) { m.ids = { Up: ids[o.indexOf('Up')], Down: ids[o.indexOf('Down')] }; stream(m); }
    m.fails = 0; m.err = null; m.next = now() + 5000;
    if (!m.ptb) try { m.prev = +(await getJson(api + C.polySlug(slugOf(tf, start - tf)))).eventMetadata?.finalPrice || null; } catch { /* retried */ }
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
  if (!md || !strike || !x.candlesOk || left <= 0) return x;
  let fwd = md; if (left < 60) { const s = med.filter(a => a.t >= (m.end - 60) * 1000), w = (60 - left) / 60; if (s.length < (60 - left) * .6) { x.gap = true; return x; } fwd = w * s.reduce((a, b) => a + b.p, 0) / s.length + (1 - w) * md; }
  const r = C.rawModel(done, md, strike, left, m.tf, official, fwd); if (!r) return x;
  x.r = r; x.p = C.predict(r, x.mkt, m.tf, W); x.done = done; x.lo = r.fwd * Math.exp(-r.sd); x.hi = r.fwd * Math.exp(r.sd); return x;
}
const inputs = (m, x, model, dollars) => ({ pUp: x.p?.[model] ?? null, official: x.official, quotes: x.quotes, rate: m.rate, left: x.left, tf: m.tf, feeds: x.feeds, spread: x.spread, dollars });

/* ---------- betting and logging ---------- */
// One graded call per window, at the same moment the hourly job uses: 2:00 left (5m), 4:00 left (15m), 15:00 left (1h).
async function logCall(m, x) {
  const at = AT[m.tf]; if (x.left > at || x.left <= at - 4 || L.obs[m.slug] || !x.p) return;
  await tx(l => { l.obs[m.slug] ??= { call: x.p.call, raw: x.p.raw, learned: x.p.learned, mkt: x.mkt }; });
}
async function logPath(m, x) {
  const i = C.markDue(m.tf, x.left); if (i < 0 || !x.p || x.mkt == null || L.path[m.slug]?.[i ? 'end' : 'start']) return;
  await tx(l => C.notePath(l, m.slug, i, { p: x.p.call, price: x.md, strike: x.official ? x.strike : null }));
}
async function act(m, x) {
  await logCall(m, x); await logPath(m, x);
  if (!R || !x.p) return x.d = { no: files.rules === 'failed' ? 'Rules file failed to load.' : m.err || (x.gap ? 'Page was asleep. Skipping this finish.' : !x.feeds ? 'Connecting to prices…' : !x.candlesOk ? 'Loading price history…' : !x.strike ? 'Waiting for the price to beat…' : 'Waiting for data…') };
  if (m.tf === 3600) return x.d = { no: 'New market. Calls are graded, but no paper bets until it has its own proof.', watch: 1 };
  // shadow variants and the calibration sample: no money, one row per window
  const rows = R.variants.filter(v => v.id !== 'original' && !L.shadow.some(s => s.v === v.id && s.slug === m.slug)).map(v => { const rule = C.ruleFor(R, v), d = C.decide({ ...inputs(m, x, rule.model, 5) }, rule); return d.no ? null : { v: v.id, ver: R.version, slug: m.slug, side: d.side, cost: +C.gradeCost(d, rule, R, m.rate).toFixed(5), edge: +d.edge.toFixed(4) }; }).filter(Boolean);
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
  try { const due = new Set([...L.trades.filter(t => !t.out), ...L.shadow].map(t => t.slug).concat(Object.keys(L.obs), Object.keys(L.path)));
    for (const slug of due) { const [, , tf, s] = slug.split('-'); if (now() / 1000 < +s + parseInt(tf) * 60 + 10 || (tries[slug]?.at || 0) > now()) continue;
      try { const e = await getJson(api + C.polySlug(slug)), k = e.markets[0], p = JSON.parse(k.outcomePrices).map(Number); if (!k.closed || !p.includes(1)) throw 0; const out = JSON.parse(k.outcomes)[p.indexOf(1)];
        await tx(l => C.settleWindow(l, slug, out, +e.eventMetadata?.finalPrice || null, now())); delete tries[slug]; renderPanels();
      } catch { const n = (tries[slug]?.n || 0) + 1; tries[slug] = { n, at: now() + Math.min(5000 * 2 ** n, 3e5) }; } } } finally { settling = false; }
}
let sound = false, ac; function beep(t) { if (!sound) return; const o = ac.createOscillator(); o.connect(ac.destination); o.start(); o.stop(ac.currentTime + .25); try { new Notification(`${t.side} ${t.tf / 60}m`, { body: `${cents(t.ask)}, stake ${usd(t.stake)}` }); } catch { /* optional */ } }

/* ---------- cards: built once, then patched ---------- */
const cards = {}, seen = new WeakMap(), io = window.IntersectionObserver ? new IntersectionObserver(es => es.forEach(e => seen.set(e.target, e.isIntersecting)), { rootMargin: '600px' }) : null;
for (const tf of TFS) { const el = $('#c' + tf); el.classList.add('wait'); el.innerHTML = `<div class="head"><h2>${NAME[tf]}</h2><span class="clock">–:––</span></div>
<div class="call" aria-live="off"><b class="dir">–</b><span class="chance"></span></div><div class="gauge" aria-hidden="true"><i></i><u></u></div><p class="versus">Loading…</p>
<div class="path"><div><small>Start call</small><b class="b0">–</b><small class="s0"></small></div><i aria-hidden="true">→</i><div><small>End call</small><b class="b1">–</b><small class="s1"></small></div></div><p class="story"></p>
<canvas role="img" aria-label="BTC price, the price to beat, and where the model expects it to finish"></canvas><dl class="px"><div><dt>To beat</dt><dd class="beat">–</dd></div><div><dt>Now</dt><dd class="now">–</dd></div><div><dt>Expected</dt><dd class="proj">–</dd></div></dl>
<div class="bet"><b class="verdict">No bet</b><p class="why">Loading market…</p></div><details><summary>Numbers</summary><div class="edges"></div><div class="nums"></div><a class="b" target="_blank" rel="noopener">Open this market</a></details>`;
  cards[tf] = Object.fromEntries(['clock', 'dir', 'chance', 'versus', 'verdict', 'why', 'beat', 'now', 'proj', 'edges', 'nums', 'bet', 'call', 'story'].map(k => [k, $('.' + k, el)])); cards[tf].cv = $('canvas', el); for (const i of [0, 1]) cards[tf]['p' + i] = { b: $('.b' + i, el), s: $('.s' + i, el) }; cards[tf].a = $('a', el); cards[tf].g = $('.gauge i', el); cards[tf].u = $('.gauge u', el); cards[tf].el = el; cards[tf].tab = $(`#tabs [data-tf="${tf}"]`); io?.observe(cards[tf].cv); }
function pick(tf) { for (const t of TFS) { cards[t].el.classList.toggle('on', t === tf); cards[t].tab.setAttribute('aria-selected', t === tf); } try { sessionStorage.setItem('tf', tf); } catch { /* optional */ } }
$('#tabs').addEventListener('click', e => { const b = e.target.closest('[data-tf]'); if (b) { pick(+b.dataset.tf); loop(); } });
pick(+(() => { try { return sessionStorage.getItem('tf'); } catch { return 0; } })() || 300);
const lean = p => `${p >= .5 ? 'Up' : 'Down'} ${pct(Math.max(p, 1 - p), 0)}`, mmss = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
function renderPath(c, m, x) { // this window: the call at the start, the call at the end
  const w = L.path[m.slug] || {}, [a, b] = C.MARKS[m.tf], put = (el, s, at, miss) => { D(el.b, s ? lean(s.p) : x.left > at ? 'Not yet' : miss); D(el.s, s ? `BTC ${usd(s.price, 0)}` : x.left > at ? `locks at ${mmss(at)} left` : 'opened too late'); el.b.dataset.d = s ? (s.p >= .5 ? 'up' : 'dn') : ''; };
  put(c.p0, w.start, a, 'Missed'); put(c.p1, w.end, b, 'Missed'); const p = w.end?.p ?? x.p?.call;
  D(c.story, w.start && p != null ? C.pathStory(w.start.p, p) + (w.end ? '.' : ' so far.') : 'Each call locks once.');
}
function render(m, x) {
  const c = cards[m.tf], l = Math.max(0, Math.floor(x.left)), p = x.p?.call, t = L.trades.find(t => t.slug === m.slug && C.isOpen(t));
  const up = p >= .5, close = p != null && Math.abs(p - .5) < .03, time = `${Math.floor(l / 60)}:${String(l % 60).padStart(2, '0')}`;
  D(c.clock, time); D(c.dir, p == null ? '–' : close ? 'Toss-up' : up ? 'Up' : 'Down'); D(c.chance, p == null ? '' : pct(Math.max(p, 1 - p), 0)); c.call.dataset.d = p == null || close ? '' : up ? 'up' : 'dn';
  c.el.classList.toggle('wait', p == null); const g = (p ?? .5) * 100 + '%', u = x.mkt == null ? '' : x.mkt * 100 + '%'; if (c.g.style.width !== g) c.g.style.width = g; if (c.u.style.left !== u) { c.u.style.left = u; c.u.hidden = !u; }
  D(c.versus, p == null ? (x.d?.no || 'Loading…') : x.mkt == null ? 'Waiting for the market price' : `Market says ${x.mkt >= .5 ? 'Up' : 'Down'} ${pct(Math.max(x.mkt, 1 - x.mkt), 0)}`);
  D(c.tab.lastElementChild, p == null ? '–' : close ? 'Toss-up' : `${up ? 'Up' : 'Down'} ${pct(Math.max(p, 1 - p), 0)}`); c.tab.dataset.d = c.call.dataset.d;
  D(c.beat, x.strike ? usd(x.strike, 0) + (x.official ? '' : ' est.') : '–'); D(c.proj, x.r ? usd(x.r.fwd, 0) : '–'); const href = 'https://polymarket.com/event/' + C.polySlug(m.slug); if (c.a.href !== href) c.a.href = href;
  const buy = !t && x.d?.side && !x.block, side = t?.side || (buy && x.d.side); c.bet.dataset.d = side === 'Up' ? 'up' : side ? 'dn' : ''; D(c.verdict, t ? `Paper bet open: ${t.side}` : buy ? `Paper buy: ${side}` : x.d?.watch ? 'Watching only' : 'No bet');
  D(c.why, t ? `${usd(t.stake)} at ${cents(t.fill)} incl. slippage.${t.max ? ` Do not chase above ${cents(t.max)}.` : ''} Wins ${usd(t.shares - t.stake)} or loses ${usd(t.stake)}.` : x.block || x.d?.no || '');
  renderPath(c, m, x); aim(m, x); if (!c.nums.parentElement.open) return;
  const need = R ? R.live.minEdge + (x.official ? 0 : R.live.estExtra) : null;
  setHtml(c.edges, R && m.tf !== 3600 ? table(['Up', 'Down'].map(s => { const q = C.sideQuote(s, x.p?.live, x.quotes[s], m.rate, R.live, 5); return [s, cents(q?.ask), q?.fill ? cents(q.cost) : '–', q?.fill ? `<span class="${q.edge >= need ? 'good' : ''}">${pts(q.edge)}</span>` : '–', '+' + (need * 100).toFixed(0)]; }), ['Side', 'Price', 'With fees', 'Edge', 'Need']) : '');
  setHtml(c.nums, table([['Distance to beat', x.md && x.strike ? usd(x.md - x.strike) : '–'], ['Likely finish (68%)', x.r ? `${usd(x.lo, 0)} to ${usd(x.hi, 0)}` : '–'], ['Market', pct(x.mkt)], ['Price maths alone', pct(x.p?.raw)], ['Learned model', pct(x.p?.learned)], ['Learned, starting from the market', pct(x.p?.anchor)], ['Fee rate', m.rate ?? '–']]) + `<small>${x.official || !x.strike ? '' : 'The price to beat is an estimate until Polymarket posts it. Estimated windows need 2 more points of edge. '}${esc(m.rules)}</small>`);
}
/* ---------- chart: eased between price ticks, redrawn only while it is on screen ---------- */
const still = matchMedia('(prefers-reduced-motion: reduce)'), LEAD = { 300: 300, 900: 600, 3600: 1800 }, STEP = { 300: 2, 900: 5, 3600: 20 }, G = {};
// Fixed time slots keep old points still: only the newest end of the line moves.
function trace(m) {
  const from = m.start - LEAD[m.tf], step = STEP[m.tf], slots = new Map(), mins = new Set();
  for (const q of med) { const t = q.t / 1000; if (t < from) continue; mins.add(Math.round(t / 60)); const k = Math.floor(t / step), s = slots.get(k); if (s) { s[1] += q.p; s[2]++; } else slots.set(k, [k * step + step / 2, q.p, 1]); }
  const P = [...slots.values()].map(s => [s[0], s[1] / s[2]]); for (const c of candles) { const t = c.t + 60; if (t >= from && t <= now() / 1000 && !mins.has(t / 60)) P.push([t, c.c]); }
  return P.sort((a, b) => a[0] - b[0]);
}
function aim(m, x) { // once a second: where the chart should be heading
  const s = G[m.tf] ??= { v: {} }, P = trace(m); if (s.start !== m.start) { s.start = m.start; s.at = null; } s.m = m; s.P = P; s.r = !!x.r;
  const a = L.path[m.slug]?.start; s.mark = a ? [m.end - C.MARKS[m.tf][0], a.price, a.p >= .5] : null;
  const ys = P.map(q => q[1]).concat([x.md, x.strike, x.lo, x.hi].filter(Boolean)); if (!ys.length) return;
  let lo = Math.min(...ys), hi = Math.max(...ys); const pad = (hi - lo) * .14 || 10;
  s.to = { lo: lo - pad, hi: hi + pad, strike: x.strike, clo: x.lo, chi: x.hi, fwd: x.r?.fwd, from: m.start - LEAD[m.tf], end: m.end };
}
function curve(g, Q) { g.moveTo(Q[0][0], Q[0][1]); for (let i = 1; i < Q.length - 1; i++) g.quadraticCurveTo(Q[i][0], Q[i][1], (Q[i][0] + Q[i + 1][0]) / 2, (Q[i][1] + Q[i + 1][1]) / 2); g.lineTo(...Q.at(-1)); }
function draw(tf, dt) {
  const s = G[tf], cv = cards[tf].cv, w = cv.clientWidth, h = cv.clientHeight; if (!w || !h) return; const dpr = Math.min(devicePixelRatio || 1, 2), W_ = Math.round(w * dpr), H_ = Math.round(h * dpr);
  if (cv.width !== W_ || cv.height !== H_) { cv.width = W_; cv.height = H_; } const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h); g.font = '12px system-ui,sans-serif';
  const p = median(fresh()), t = now() / 1000; if (!s?.to || !s.P.length || (!p && !s.v.px)) { g.fillStyle = '#a4b6c9'; g.fillText(candlesAt ? 'Waiting for prices…' : 'Loading chart…', 12, h / 2); return; }
  const v = s.v, go = (k, to, ms) => { v[k] = to == null ? null : v[k] == null || still.matches || dt > 1000 ? to : v[k] + (to - v[k]) * (1 - Math.exp(-dt / ms)); };
  go('px', p ?? v.px, 220); for (const k of ['lo', 'hi', 'strike', 'from', 'end']) go(k, s.to[k], 320); for (const k of ['clo', 'chi', 'fwd']) go(k, s.to[k], 500);
  D(cards[tf].now, usd(v.px, 0));
  const X = q => 2 + (q - v.from) / (v.end - v.from) * (w - 12), Y = q => 8 + (v.hi - q) / (v.hi - v.lo) * (h - 28), nx = Math.min(X(t), w - 10), ny = Y(v.px), up = v.strike ? v.px >= v.strike : true, col = v.strike ? (up ? '79,211,154' : '255,138,143') : '164,182,201', base = h - 20;
  const Q = s.P.filter(q => q[0] < t - STEP[tf]).map(q => [X(q[0]), Y(q[1])]).filter(q => q[0] < nx - 1); Q.push([nx, ny]);
  g.strokeStyle = 'rgba(164,182,201,.28)'; g.lineWidth = 1; g.beginPath(); g.moveTo(X(s.m.start), 0); g.lineTo(X(s.m.start), base); g.stroke();
  g.fillStyle = '#a4b6c9'; g.textAlign = 'left'; g.fillText(ct(s.m.start * 1000), Math.max(2, X(s.m.start) - 2), h - 4); g.textAlign = 'right'; g.fillText(ct(s.m.end * 1000), w - 2, h - 4); g.textAlign = 'left';
  if (s.r && v.clo != null) { const f = g.createLinearGradient(nx, 0, w, 0); f.addColorStop(0, 'rgba(164,182,201,.04)'); f.addColorStop(1, 'rgba(164,182,201,.24)'); g.fillStyle = f; g.beginPath(); g.moveTo(nx, ny); g.lineTo(X(v.end), Y(v.chi)); g.lineTo(X(v.end), Y(v.clo)); g.fill(); }
  if (Q.length > 1) { const f = g.createLinearGradient(0, 0, 0, base); f.addColorStop(0, `rgba(${col},.26)`); f.addColorStop(1, `rgba(${col},0)`); g.fillStyle = f; g.beginPath(); curve(g, Q); g.lineTo(nx, base); g.lineTo(Q[0][0], base); g.fill();
    g.strokeStyle = `rgb(${col})`; g.lineWidth = 2.25; g.lineJoin = g.lineCap = 'round'; g.beginPath(); curve(g, Q); g.stroke(); }
  if (v.strike) { const y = Y(v.strike); g.strokeStyle = g.fillStyle = '#f0bf55'; g.lineWidth = 1.25; g.setLineDash([5, 5]); g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); g.setLineDash([]); g.fillText('to beat', 4, y > 22 ? y - 6 : y + 15); }
  if (s.mark) { const mx = X(s.mark[0]), my = Y(s.mark[1]); g.fillStyle = '#13243a'; g.strokeStyle = '#edf3f9'; g.lineWidth = 2; g.beginPath(); g.arc(mx, my, 4.5, 0, 7); g.fill(); g.stroke(); g.fillStyle = '#edf3f9'; g.fillText('start', mx - 12, my > 26 ? my - 10 : my + 19); }
  if (s.r && v.fwd != null) { g.fillStyle = '#edf3f9'; g.beginPath(); g.arc(X(v.end), Y(v.fwd), 3, 0, 7); g.fill(); }
  g.fillStyle = `rgba(${col},.25)`; g.beginPath(); g.arc(nx, ny, 9, 0, 7); g.fill(); g.fillStyle = `rgb(${col})`; g.beginPath(); g.arc(nx, ny, 4.5, 0, 7); g.fill();
}
let lastFrame = 0;
function frame(ts) { // on a phone only the open tab is drawn
  if (!still.matches || ts - lastFrame > 900) { const dt = ts - lastFrame; lastFrame = ts; for (const tf of TFS) if (seen.get(cards[tf].cv) !== false && cards[tf].cv.clientWidth) draw(tf, dt); }
  requestAnimationFrame(frame);
}

/* ---------- panels ---------- */
const roi = s => !s?.n ? '–' : `<span class="${s.roi[1] > 0 ? 'good' : s.roi[2] < 0 ? 'bad' : ''}">${pts(s.roi[0])}%</span><br><small>${pts(s.roi[1])} to ${pts(s.roi[2])}</small>`;
const statRow = (name, s) => [name, (s?.n || 0).toLocaleString(), pct(s?.win), pct(s?.need), roi(s)], statHead = ['', 'Bets', 'Won', 'Needed', 'Return, 95% range'];
const ago = iso => { const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 6e4)); return m < 90 ? m + ' min ago' : m < 2880 ? Math.round(m / 60) + ' hours ago' : Math.round(m / 1440) + ' days ago'; };
const model = () => REP && !REP.synthetic && REP.schema === 3 ? REP.model : null;
const B = x => x == null ? '–' : x.toFixed(4), MIN = 300;
const tile = (k, v, s, c = '') => `<div class="tile"><small>${k}</small><b class="${c}">${v}</b><small>${s}</small></div>`;
// The one-line answer. "Better" needs the whole 95% range on one side of zero and 300+ windows.
const against = s => !s?.n ? 'No windows graded yet.' : s.n < MIN ? `Too early to judge: ${s.n} of ${MIN} windows.` : s.gap[2] < 0 ? 'More accurate than the market so far.' : s.gap[1] > 0 ? 'Less accurate than the market so far.' : 'Tied with the market so far.';
function renderPanels() {
  if (!R) { setHtml($('#record'), `<p class="load">${files.rules === 'failed' ? 'The record failed to load. Refresh to retry.' : 'Loading…'}</p>`); return; }
  const V = REP?.live, all = V?.all, h = REP?.updated ? (Date.now() - Date.parse(REP.updated)) / 36e5 : null, late = h == null || h > 3, m = model(), live = m?.variants?.[0], n24 = V ? TFS.reduce((a, t) => a + V.last24[t], 0) : 0, of24 = 288 + 96 + 24;
  $('#status').className = late ? 'late' : 'on'; $('#status').textContent = files.report === 'loading' ? 'Loading the record…' : h == null ? 'Record not loaded' : late ? `Recorder is late. Last report ${ago(REP.updated)}` : `Recording 24/7. Last report ${ago(REP.updated)}`;
  setHtml($('#record'), !V ? `<p class="load">${files.report === 'failed' ? 'The record failed to load. Refresh to retry.' : 'The always-on record starts with the next hourly run on GitHub.'}</p>` : `<p class="answer">${against(all)}</p>
    <div class="tiles">${tile('Right calls', all.n ? pct(all.acc) : '–', all.n ? `market ${pct(all.acc_market)}` : 'none graded yet')}${tile('Windows graded', (all.n || 0).toLocaleString(), V.since ? 'since ' + new Date(V.since * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'starting now')}${tile('Last 24 hours', n24, `of ${of24} possible`)}</div>
    ${days(V.days)}` + table(TFS.map(t => { const x = V.byTf[t]; return [NAME[t].replace('minute', 'min'), (x.n || 0).toLocaleString(), pct(x.acc), pct(x.acc_market), x.n >= MIN ? `<span class="${x.gap[2] < 0 ? 'good' : x.gap[1] > 0 ? 'bad' : ''}">${x.gap[2] < 0 ? 'better' : x.gap[1] > 0 ? 'worse' : 'tied'}</span>` : `<small>${x.n || 0} of ${MIN}</small>`]; }), ['Market', 'Graded', 'We were right', 'Market was right', 'Verdict'])
    + (V.calibration.length ? `<details><summary>When it says 70%, is it right 70% of the time?</summary>${table(V.calibration.map(b => [`${pct(b.lo, 0)} to ${pct(b.lo + .1, 0)}`, b.n.toLocaleString(), pct(b.said), pct(b.hit)]), ['It said', 'Calls', 'Average claim', 'Actually right'])}</details>` : '')
    + (V.latest.length ? `<details><summary>Latest graded calls</summary>${table(V.latest.map(([tf, s, y, p, k]) => [`${ct(s * 1000)} <small>${tf / 60}m</small>`, pct(p, 0), pct(k, 0), `<span class="${(p >= .5) === !!y ? 'good' : 'bad'}">${y ? 'Up' : 'Down'}</span>`]), ['Window, Central', 'We said Up', 'Market said Up', 'Result'])}</details>` : '')
    + `<p><small>How it stays fair: a job on GitHub runs every hour with nobody watching. It grades each window using settings saved before that call was due, one call per window, and every update is a public commit. Prices are rebuilt from one-minute candles and the last Polymarket trade at that moment.</small></p>`);
  const vs = m?.variants?.filter(v => v.id !== 'original') || [], hr = REP?.hour;
  setHtml($('#money'), !m ? '<p class="load">Waiting for the first clean backtest.</p>' : `<p class="answer">${m.gate.edgeProven && m.gate.beatsMarket ? 'The backtest shows a profit. The live record still has to confirm it.' : 'No proven edge. Do not bet real money on this.'}</p>
    <div class="tiles">${tile('Paper buy rule', live?.n ? pts(live.roi[0]) + '%' : '–', live?.n ? `return per $ in the backtest, likely ${pts(live.roi[1])} to ${pts(live.roi[2])}` : 'no bets')}${tile('Backtested bets', (live?.n || 0).toLocaleString(), 'over the last 30 days')}${tile('Hourly market', hr?.score ? hr.windows.toLocaleString() : (hr?.windows || 0), hr?.score ? (hr.beatsMarket ? 'windows, ahead of the market' : 'windows studied, no edge shown') : 'windows so far, still collecting')}</div>
    <details><summary>Every rule tested, including the losers</summary>${table(vs.map(v => statRow(esc(v.name), v)), statHead)}<small>Several rules were tried, so one looking good can be luck. A rule needs ${R.promotion.minWindows}+ windows and a clear profit after allowing for that before it can be used. Costs include Polymarket's fee and 1¢ of slippage.</small></details>
    <details><summary>Backtest accuracy</summary>${table([['5m and 15m', m.score], ['5 minute', m.byTf[300]], ['15 minute', m.byTf[900]], ['1 hour', hr?.score]].map(([n, q]) => [n, (q?.windows || 0).toLocaleString(), B(q?.learned), B(q?.anchor), B(q?.market)]), ['', 'Windows', 'Learned', 'From market', 'Market'])}<small>Brier score: lower is better. Each window was scored only by a model trained on earlier ones.</small></details>
    ${REP.market ? `<details><summary>Is the market already right?</summary>${table(REP.market.bands.map(x => statRow(`${x.tf / 60}m, any side at ${Math.round(x.lo * 100)}–${Math.round(x.hi * 100)}¢`, x)), statHead)}<small>Buying blindly, after costs. Losing about the size of the costs means the price was fair.</small></details>` : ''}`);
  const T = L.trades.filter(t => t.out && t.kind === 'rule'), ts = C.betStats(T.map(t => ({ win: +(t.side === t.out), cost: t.cost })));
  const S_ = Object.values(L.seen).reduce((a, x) => ({ n: a.n + x.n, h: a.h + x.h }), { n: 0, h: 0 });
  setHtml($('#device'), `<p><small>On this device: ${ts.n} settled paper bets${ts.n ? `, won ${pct(ts.win)}, needed ${pct(ts.need)}` : ''}. ${S_.n} calls watched${S_.n ? `, ${pct(S_.h / S_.n)} right` : ''}. The 24/7 record above is the one to trust.</small></p>`);
  renderEnds(); renderContest(); renderLedger();
}
let endTf = 300;
function renderEnds() {
  const P = REP?.live?.path, x = P?.byTf?.[endTf], rows = C.mergeEnds(P?.latest, L.ends, endTf).slice(0, 12), chip = p => p == null ? '<b>–</b>' : `<b data-d="${p >= .5 ? 'up' : 'dn'}">${lean(p)}</b>`;
  const [a, b] = C.MARKS[endTf].map(mmss), few = x?.n && x.n < MIN ? ` Only ${x.n} windows so far, so these will move.` : '';
  setHtml($('#ends'), `<p class="answer">${x?.n ? `Right ${pct(x.start, 0)} of the time at the start, ${pct(x.end, 0)} by the end.` : 'The 24/7 start and end record begins with the next hourly run.'}</p>`
    + (x?.n ? `<div class="tiles">${tile('Start call right', pct(x.start), `market ${pct(x.startMkt)}`)}${tile('End call right', pct(x.end), `market ${pct(x.endMkt)}`)}${tile('Changed sides', pct(x.flips / x.n, 0), x.flips ? `new side right ${x.flipsRight} of ${x.flips}` : 'none yet')}</div>` : '')
    + (rows.length ? `<ol class="ends">${rows.map(r => `<li><span class="when">${ct(r.start * 1000)}</span><span class="move">${chip(r.a)}<i aria-label="then">→</i>${chip(r.b)}</span><span class="res">${r.b == null && r.a == null ? '' : `<em class="${(r.b ?? r.a) >= .5 === !!r.y ? 'good' : 'bad'}">${(r.b ?? r.a) >= .5 === !!r.y ? 'Right' : 'Wrong'}</em>`}</span><small>${r.y ? 'Up' : 'Down'} won${r.K && r.F ? `, ${usd(r.K, 0)} → ${usd(r.F, 0)}` : ''}</small></li>`).join('')}</ol>` : '')
    + `<p><small>Start is ${a} left, end is ${b} left. The end call is right more often because most of the window is already over, and by then the price costs more too.${few}</small></p>`);
}
$('#endtabs').addEventListener('click', e => { const b = e.target.closest('[data-e]'); if (!b) return; endTf = +b.dataset.e; for (const x of $('#endtabs').children) x.setAttribute('aria-pressed', x === b); renderEnds(); });
function days(D) { // our daily hit rate as bars, the market's as a tick on each
  if (!D?.length) return ''; const lo = .5, y = v => Math.max(3, Math.min(100, (v - lo) / .5 * 100)) + '%', show = D.slice(-14);
  return `<figure><div class="days">${show.map(d => `<div title="${esc(d.d)}: right ${pct(d.acc)}, market ${pct(d.acc_market)}, ${d.n} windows"><span><i data-h="${y(d.acc)}"></i><u data-b="${y(d.acc_market)}"></u></span><small>${new Date(d.d + 'T12:00Z').toLocaleDateString('en-US', { month: 'numeric', day: 'numeric' })}</small></div>`).join('')}</div><figcaption>Right calls by day, from 50% at the bottom to 100% at the top. The gold line is the market.</figcaption></figure>`;
}
let formKey = null;
function renderContest() {
  const el = $('#contest'), c = C.contestOf(L);
  if (!c) { if (formKey === 'new') return; formKey = 'new'; el._h = null; setHtml(el, [['start', 'Start $', 50], ['floor', 'Floor $', 20], ['target', 'Target $ (0 = none)', 0], ['stake', 'Stake $ (0 = auto)', 0], ['maxStake', 'Max stake $', 10], ['hours', 'Hours', 24]].map(([k, n, v]) => `<label>${n}<input type="number" min="0" inputmode="decimal" data-c="${k}" value="${v}"></label>`).join('') + '<label>Drawdown throttle<input type="checkbox" data-c="throttle" checked></label><br><button data-act="start">Start contest</button><p id="cmsg" class="bad"></p>'); return; }
  const st = C.contestState(L, c, now()), key = c.id + st.status + (C.openBet(L)?.id || ''); const armed = c.shots.find(s => !s.firedAt && !s.cancelled && s.end * 1000 > now()), mult = c.throttle && R ? C.throttleMult(R, st.drawdown) : 1;
  if (formKey !== key) { formKey = key; el._h = null; setHtml(el, `<div class="cs"></div>${st.status === 'live' ? `<p><b>One-time bet</b> <small>fires once, in the current window only</small></p><label>Window<select data-o="tf"><option value="300">5m</option><option value="900">15m</option></select></label><label>Side<select data-o="side"><option>Up</option><option>Down</option></select></label><label>Stake $<input type="number" min="1" inputmode="decimal" data-o="stake" value="5"></label><br><button data-act="arm">Arm one-time bet</button><button data-act="disarm">Cancel armed</button>` : ''}<button data-act="end">End contest</button><p id="cmsg" class="bad"></p>`); }
  setHtml($('.cs', el), table([['Status', st.status], ['Balance', usd(st.bal)], ['Floor', usd(c.floor)], ['Most you can stake now', usd(Math.min(st.room, c.maxStake * mult, C.stakeCap(L)))], ['Drawdown', pct(st.drawdown, 0) + (mult < 1 ? ` <span class="gold">stakes x${mult}</span>` : '')], ['Bets', st.n], ['One-time bet', armed ? `armed: ${armed.side} ${usd(armed.stake)}` : 'none armed'], ['Ends', new Date(c.endAt).toLocaleString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' CT']]));
}
function renderLedger() { const b = C.balances(L, 'practice', S.bank), T = [...L.trades].reverse().slice(0, 60);
  setHtml($('#ledger'), `<p>Practice balance <b>${usd(b.bal)}</b></p>` + (T.length ? '<div class="scroll">' + table(T.map(t => [`${ct(t.at)} ${t.tf / 60}m`, t.side + (t.kind === 'one-time' ? ' (one-time)' : ''), cents(t.fill), pts(t.edge) + (t.official ? '' : ' est'), usd(t.stake), C.isOpen(t) ? 'open' : t.exit ? t.exit.why : t.side === t.out ? 'Won' : 'Lost', C.isOpen(t) ? '' : `<span class="${t.pl > 0 ? 'good' : 'bad'}">${usd(t.pl)}</span>`]), ['Time CT', 'Side', 'Fill', 'Edge', 'Stake', 'Result', 'P/L']) + '</div>' : '<p class="load">No paper bets yet.</p>')); }
const size = () => document.querySelectorAll('[data-h],[data-b]').forEach(e => { if (e.dataset.h) e.style.height = e.dataset.h; if (e.dataset.b) e.style.bottom = e.dataset.b; });
function renderFeeds() {
  size();
  const chip = (n, c, t) => `<span class="chip ${c}">${n} ${t}</span>`, f = Object.entries(F).map(([n, f]) => !f.p ? chip(n, '', 'connecting') : now() - f.t < 2500 ? chip(n, 'ok', 'live ' + usd(f.p, 0)) : chip(n, 'warn', 'quiet ' + usd(f.p, 0)));
  const old = candles.length && now() / 1000 - candles.at(-1).t > 200, bk = Object.values(M).some(m => quote(m, 'Up')), er = Object.values(M).some(m => m.err);
  f.push(chip('History', !candles.length ? '' : old ? 'err' : 'ok', !candles.length ? 'loading' : old ? 'stale' : 'live'), chip('Polymarket', er ? 'err' : bk ? 'ok' : '', er ? 'error' : bk ? 'live' : 'loading')); if (files.weights === 'failed' || files.report === 'failed') f.push(chip('Learning', 'err', 'failed')); setHtml($('#feeds'), f.join(''));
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
    for (const tf of TFS) { market(tf); const m = M[tf], x = view(m); await act(m, x); if (!document.hidden) render(m, x); }
    await exits(); if (!document.hidden) { renderFeeds(); renderContest(); }
  } catch (e) { console.error(e); const a = $('#alert'); a.hidden = false; a.textContent = 'Something broke: ' + e.message + '. Refresh the page.'; } finally { running = false; }
}
renderPanels(); renderFeeds(); await Promise.all([loadShared(), loadCandles()]); loop(); requestAnimationFrame(frame);
setInterval(loop, 1000); setInterval(pollBooks, 1300); setInterval(loadCandles, 20000); setInterval(settle, 5000); setInterval(loadShared, 6e5);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { reload(); renderPanels(); loadCandles(); } });

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
