"""The 24/7 record must never grade a window with weights saved after the call was due. Also checks the hourly market maths."""
import json, os, subprocess, sys
sys.path.insert(0, "learn")
import train as T, hour as H, livelog as L
iso = lambda t: T.datetime.fromtimestamp(t, T.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
T0 = 1798434000; r = {"raw": .6, "cadj": 0, "mom": 0, "el": .5, "sg": 3e-5, "z": .2, "lr": .4, "lv": 0}
W = lambda t, b, hr=True: {"schema": 3, "updated": iso(t), "w": [b, 1] + [0] * 8, "anchor": [0] * 4, "useLearned": True, "call": "live", **({"hour": {"w": [b, 1] + [0] * 8, "anchor": [0] * 4, "useLearned": True, "call": "live"}} if hr else {})}
real = T.p_live; T.p_live = lambda w, r, m, tf: .5 + w[0]  # the bias tells us which weights were used
S = lambda tf, start, left=None: {"tf": tf, "start": start, "left": left or L.AT[tf], "y": 1, "mkt": .55, "r": r}
log = {"since": None, "rows": [], "days": {}, "models": []}
assert L.record(log, W(T0, .1), [S(300, T0 - 300), S(300, T0 - 180), S(300, T0 + 300), S(3600, T0 - 600), S(300, T0 + 600, 60)]) == 3  # call before the save: refused; other checkpoints: ignored
assert L.record(log, W(T0 + 3600, .2), [S(300, T0 + 300), S(300, T0 + 3300), S(300, T0 + 3600)]) == 2                    # no double counting
used = {(x[0], x[1]): x[3] for x in log["rows"]}; assert used[(300, T0 + 3300)] == .6 and used[(300, T0 + 3600)] == .7, used   # late windows get the weights that were live then
assert L.record({"since": None, "rows": [], "days": {}, "models": []}, W(T0, .1, False), [S(3600, T0 + 3600)]) == 0     # no hourly weights yet: no hourly grade
s = L.summary(log, T0 + 7200); assert s["all"]["n"] == 5 == sum(d["n"] for d in s["days"]) and s["all"]["acc"] == 1, s
# start against end: each call uses the weights saved before that call, both calls are needed, nothing is counted twice
E2 = lambda start, left: {**S(300, start, left), "K": 5.0, "final": 6.0}; X = [E2(T0 - 180, 240), E2(T0 - 180, 60), E2(T0 + 3420, 240), E2(T0 + 3420, 60), E2(T0 + 3900, 240)]
assert L.record_path(log, X) == 1 and L.record_path(log, X) == 0, log["path"]  # first: start call was due before any save. last: no end call
assert log["path"][0][3:7] == [.6, .55, .7, .55] and log["path"][0][7:] == [5.0, 6.0], log["path"]; q = L.summary(log, T0 + 7200)["path"]["byTf"]["300"]; assert q["n"] == 1 and q["flips"] == 0 and q["end"] == 1
assert L.trust({"n": 299, "gap": [-1, -1, -1]}) == .5 and L.trust({"n": 300, "gap": [0, -1, 1]}) == .5 and L.trust({"n": 300, "gap": [-1, -1, -.1]}) == 1 and L.trust({"n": 0}) == .5
T.p_live = real
# hourly market: address, trades, settlement
assert H.slug(1798387200) == "btc-updown-1h-1798387200"
m, a, n = H.snapshots([(100, 0, .6), (H.TF - 910, 1, .3), (H.TF - 895, 0, .72), (H.TF - 1, 0, .99)], 0)
assert m["900"] == .7 and a["900"] == 10 and n["900"] == .72 and m["2700"] == .6
E = {"eventMetadata": {"priceToBeat": 5.0}, "markets": [{"closed": True, "outcomePrices": '["0","1"]', "outcomes": '["Up","Down"]', "conditionId": "c", "feeSchedule": {"rate": .05}}]}
assert H.parse(E) == ("c", 0, 0, 5.0, .05); E["markets"][0]["closed"] = False; assert H.parse(E) is None
js = "import {polySlug} from './js/core.js';console.log(polySlug('btc-updown-60m-7'),polySlug('btc-updown-5m-7'))"  # same address on the page
assert subprocess.check_output(["node", "--input-type=module", "-e", js], text=True).split() == [H.slug(7), "btc-updown-5m-7"]
# the whole hourly path on made-up hours: candles + trades in, graded weights out
import random, math; rnd = random.Random(1); s0 = 1798000000 // 3600 * 3600; px = 50000.; C = {}
for t in range(s0 - 7200, s0 + 200 * 3600, 60): o = px; px *= math.exp(rnd.gauss(0, 2.5e-4)); C[t] = {"t": t, "o": o, "c": px, "hi": max(o, px), "lo": min(o, px), "v": 1.}
cache = {}
for i in range(199):
    s = s0 + i * 3600; K = C[s]["o"]; mk = {}
    for left in H.SNAPS: mk[str(left)] = min(.98, max(.02, T.Phi(math.log(C[s + 3540 - left]["c"] / K) / T.settle_sd(2.5e-4 / 60 ** .5, left))))
    cache[str(s)] = {"tf": 3600, "start": s, "K": K, "y": int(C[s + 3540]["c"] >= K), "mkt": mk, "age": {}, "nxt": {}, "rate": .05}
S = H.build(C, cache); assert len(S) > 900; rep, w = H.learn(S); assert rep["score"]["windows"] > 100 and len(w["w"]) == 10 and w["call"] in ("live", "anchor") and rep["beatsMarket"] is False, rep
print("OK: record is honest, hourly market maths agrees")
