import test from 'node:test'; import assert from 'node:assert/strict'; import { execFileSync } from 'node:child_process'; import { readFileSync } from 'node:fs';
import * as C from '../js/core.js';
const R = JSON.parse(readFileSync(new URL('../rules.json', import.meta.url))), S = { bank: 100, risk: 5, maxStake: 5, dayLoss: 10 }, NOW = 1.8e12;
const bet = (o = {}) => ({ kind: 'rule', model: 'live', slug: 'btc-updown-5m-1', tf: 300, side: 'Up', ask: .6, fill: .61, cost: .62, edge: .08, stake: 5, ...o });
const contest = (o = {}) => { const L = C.emptyLedger(), c = C.newContest({ start: 50, floor: 20, maxStake: 40, ...o }, NOW); assert.ok(!c.no, c.no); L.contests = [c]; L.active = c.id; return L; };
const close = (L, out) => C.settleWindow(L, C.openBet(L).slug, out, null, NOW + 1);

test('Python and JavaScript models agree', () => {
  const F = JSON.parse(execFileSync('python3', ['learn/train.py', '--fixtures'], { cwd: new URL('..', import.meta.url), maxBuffer: 1e8 }));
  for (const f of F) { const r = C.rawModel(f.c, f.price, f.K, f.left, f.tf, f.off); for (const [a, b] of [[r.raw, f.raw], [C.pLive(f.wl, r, f.mkt, f.tf), f.live], [C.pAnchor(f.wa, r, f.mkt, f.tf, f.trust), f.anchor]]) assert.ok(Math.abs(a - b) < 2e-6, `${a} vs ${b}`); }
});
test('buy rules: 7 pts official, 9 estimated, 40-85c, costs included', () => {
  const q = a => ({ ask: a, bid: a - .01, asks: [[a, 1000]] });
  const i = (p, a, off = true) => ({ pUp: p, official: off, quotes: { Up: q(a), Down: q(1.01 - a) }, rate: .05, left: 150, tf: 300, feeds: 3, spread: 0, dollars: 5 });
  const cost = .61 + C.fee(.61, .05);
  assert.equal(C.decide(i(cost + .0701, .6), R.live).side, 'Up'); assert.equal(C.decide(i(cost + .069, .6), R.live).code, 'edge');
  assert.equal(C.decide(i(cost + .08, .6, false), R.live).code, 'edge'); assert.equal(C.decide(i(cost + .0901, .6, false), R.live).side, 'Up');
  assert.equal(C.decide(i(.98, .86), R.live).code, 'band'); assert.equal(C.decide(i(.98, .85), R.live).side, 'Up'); assert.ok(C.decide(i(.98, .39), R.live).no);
  assert.equal(C.decide({ ...i(.9, .6), feeds: 1 }, R.live).code, 'feeds'); assert.equal(C.decide({ ...i(.9, .6), left: 19 }, R.live).code, 'time');
});
test('fills walk the book', () => { assert.equal(C.walkAsk([[.5, 10]], 5), .5); assert.ok(C.walkAsk([[.5, 10], [.6, 100]], 10) > .54); assert.equal(C.walkAsk([[.5, 1]], 5), null); });
test('one open bet across windows, until paid out', () => {
  const L = C.emptyLedger(); assert.ok(C.placeBet(L, bet(), { S, now: NOW }).trade);
  assert.match(C.placeBet(L, bet({ slug: 'btc-updown-15m-9', tf: 900 }), { S, now: NOW + 9e6 }).no, /Bet open/); close(L, 'Up');
  assert.ok(C.placeBet(L, bet({ slug: 'btc-updown-5m-2' }), { S, now: NOW + 2 }).trade);
});
test('no second bet in the same window, either side', () => { const L = C.emptyLedger(); C.placeBet(L, bet(), { S, now: NOW }); close(L, 'Up'); assert.match(C.placeBet(L, bet({ side: 'Down' }), { S, now: NOW }).no, /Already/); });
test('one-time trigger fires once and expires with its window', () => {
  const L = contest(), slug = 'btc-updown-5m-1', end = NOW / 1000 + 200; const { shot } = C.armShot(L, { slug, side: 'Down', stake: 5, end }, NOW); assert.ok(shot);
  assert.ok(C.armShot(L, { slug, side: 'Up', stake: 5, end }, NOW).no);
  const f = () => C.fireShot(L, shot.id, bet({ slug, stake: 5 }), { S, now: NOW + 5 });
  assert.equal(f().trade.side, 'Down'); assert.match(f().no, /already used/); close(L, 'Up'); assert.match(f().no, /already used/);
  const L3 = JSON.parse(JSON.stringify(L)); assert.match(C.fireShot(L3, shot.id, bet({ slug, stake: 5 }), { S, now: NOW + 5 }).no, /already used/); // survives reload
  assert.ok(C.armShot(L, { slug, side: 'Up', stake: 5, end }, NOW).no);
  const L2 = contest(), a = C.armShot(L2, { slug, side: 'Up', stake: 5, end }, NOW).shot; assert.match(C.fireShot(L2, a.id, bet({ slug, stake: 5 }), { S, now: NOW + 201000 }).no, /expired/); assert.equal(L2.trades.length, 0);
});
test('floor can never be broken (5,000 random contests)', () => {
  let x = 7; const rnd = () => (x = x * 16807 % 2147483647) / 2147483647;
  for (let k = 0; k < 5000; k++) { const floor = Math.floor(rnd() * 45), L = contest({ floor, stake: rnd() < .5 ? 5 + rnd() * 40 : 0, throttle: rnd() < .5 }), c = C.contestOf(L);
    for (let i = 0; i < 25; i++) { const cost = .42 + rnd() * .44, e = { p: Math.min(.98, cost + .07 + rnd() * .1), cost }, auto = C.stakeFor(L, S, R, e, NOW), stake = rnd() < .3 ? rnd() * 80 : auto;
      const r = C.placeBet(L, bet({ slug: 'btc-updown-5m-' + i, cost, stake }), { S, now: NOW }); if (auto === stake && r.no) assert.ok(stake < 1 || C.contestState(L, c, NOW).status !== 'live', r.no);
      assert.ok(C.balances(L, c.id, c.start).cash >= floor - 1e-9); if (r.trade) close(L, rnd() < .4 ? 'Up' : 'Down'); assert.ok(C.balances(L, c.id, c.start).bal >= floor - 1e-9); } }
});
test('throttle halves at 20% down, quarters at 40%', () => { assert.deepEqual([.1, .2, .39, .4].map(d => C.throttleMult(R, d)), [1, .5, .5, .25]);
  const L = contest({ start: 100, floor: 0, stake: 20 }); L.trades.push({ id: 'seed', slug: 'seed', acct: L.active, stake: 20, cost: .5, pl: -20, closedAt: NOW }); assert.equal(C.stakeFor(L, S, R, { p: .7, cost: .6 }, NOW), 2); }); // quarter-Kelly hard cap, then throttle
test('contest stops at target and time', () => { const L = contest({ target: 52 }); C.placeBet(L, bet(), { S, now: NOW }); close(L, 'Up'); assert.match(C.placeBet(L, bet({ slug: 'z' }), { S, now: NOW }).no, /target/); assert.match(C.placeBet(contest(), bet(), { S, now: NOW + 25 * 36e5 }).no, /time up/); });
test('daily loss lock', () => { const L = C.emptyLedger(); for (const s of ['a', 'b']) { C.placeBet(L, bet({ slug: s }), { S, now: NOW }); close(L, 'Down'); } assert.match(C.placeBet(L, bet({ slug: 'c' }), { S, now: NOW }).no, /Daily/); assert.ok(C.placeBet(L, bet({ slug: 'c' }), { S, now: NOW + 864e5 }).trade); });
test('early exit still records what holding would have done', () => { const L = C.emptyLedger(), t = C.placeBet(L, bet(), { S, now: NOW }).trade; const e = C.exitCheck(t, .9, .05, 100, NOW + 4e4, R).exit; t.pl = e.pl; t.closedAt = NOW; C.settleWindow(L, t.slug, 'Down', null, NOW); assert.ok(t.pl > 0); assert.equal(t.holdPl, -5); });
test('bad weights are refused', () => { const w = { schema: 3, w: Array(10).fill(0), anchor: Array(4).fill(0) }; assert.ok(C.validWeights(w)); assert.ok(!C.validWeights({ ...w, synthetic: true })); assert.ok(!C.validWeights({ ...w, w: Array(14).fill(0) })); assert.ok(!C.validWeights(null)); });
test('damaged ledger is repaired, not fatal', () => { assert.deepEqual(C.fixLedger({ trades: null }), C.emptyLedger()); assert.deepEqual(C.fixLedger(null), C.emptyLedger()); });
test('shadow rows roll into totals', () => { const L = C.emptyLedger(); L.shadow = [{ v: 'live', ver: R.version, slug: 'w', side: 'Up', cost: .5 }]; L.obs.w = { raw: .6, learned: null, mkt: .5 }; C.settleWindow(L, 'w', 'Up', null, NOW); assert.equal(L.shadow.length, 0); assert.equal(C.variantStats(L, R)[0].roi[0], 1); assert.ok(Math.abs(C.obsBrier(L).raw - .16) < 1e-9); C.settleWindow(L, 'w', 'Up', null, NOW); assert.equal(C.obsBrier(L).n, 1); });

test('stake caps and implausible-edge freeze', () => {
  const L = C.emptyLedger();
  assert.equal(C.stakeCap(L), 5);
  assert.ok(C.placeBet(L, bet({ stake: 6 }), { S, now: NOW }).no);
  assert.ok(C.placeBet(L, bet({ stake: 5 }), { S, now: NOW }).trade);
  const L2 = C.emptyLedger(); L2.trades = Array.from({ length: 100 }, (_, i) => ({ id: 'x' + i, slug: 's' + i, acct: 'practice', stake: 1, cost: .5, pl: 0, closedAt: NOW }));
  assert.equal(C.stakeCap(L2), 10);
  assert.ok(C.placeBet(L2, bet({ stake: 11 }), { S, now: NOW }).no);
  const q = a => ({ ask: a, bid: a - .01, asks: [[a, 1000]] });
  const i = { pUp: .95, official: true, quotes: { Up: q(.6), Down: q(.41) }, rate: .05, left: 150, tf: 300, feeds: 3, spread: 0, dollars: 5 };
  assert.equal(C.decide(i, R.live).code, 'implausible');
  assert.ok(C.validWeights(JSON.parse(readFileSync(new URL('../weights.json', import.meta.url)))));
});

test('start and end calls: right moments, locked once, merged with the 24/7 record', () => {
  assert.deepEqual([241, 240, 233, 232, 60, 53, 52].map(l => C.markDue(300, l)), [-1, 0, 0, -1, 1, 1, -1]);
  const L = C.emptyLedger(), slug = 'btc-updown-5m-600', at = { p: .4, price: 50000, strike: 49990 };
  assert.ok(C.notePath(L, slug, 0, at)); assert.ok(!C.notePath(L, slug, 0, { ...at, p: .9 })); assert.equal(L.path[slug].start.p, .4); C.notePath(L, slug, 1, { ...at, p: .8 });
  C.settleWindow(L, slug, 'Up', 50010, NOW); assert.ok(!L.path[slug]); assert.equal(L.ends.length, 1);
  const M = C.mergeEnds([[300, 900, 0, .3, .3, .1, .1, 1, 2], [900, 900, 1, .5, .5, .5, .5, 1, 2]], [...L.ends, { slug: 'btc-updown-5m-900', out: 'Up' }], 300);
  assert.deepEqual(M.map(r => [r.start, r.y, r.a, r.b]), [[900, 0, .3, .1], [600, 1, .4, .8]]);
  assert.equal(C.pathStory(.4, .8), 'Flipped from Down to Up'); assert.equal(C.pathStory(.4, .1), 'Held Down, 30 points surer'); assert.equal(C.pathStory(.6, .55), 'Held Up, 5 points less sure');
});
test('trust pulls the shown call toward the market and leaves the buy rule alone', () => {
  const r = { raw: .7, el: .5, cadj: 0, mom: 0, sg: 2e-5, z: .5 }, W = { schema: 3, w: [0, 1, 0, 0, 0, 0, 0, 0, 0, 0], anchor: [.4, 0, 0, 0], call: 'anchor', useLearned: true };
  const full = C.predict(r, .5, 300, W), half = C.predict(r, .5, 300, { ...W, trust: .5 }); assert.ok(half.call > .5 && half.call < full.call); assert.equal(half.live, full.live); assert.equal(half.anchor, full.anchor);
});
