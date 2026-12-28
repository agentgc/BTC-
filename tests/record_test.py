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
T.p_live = real
# hourly market: names, settlement spread, trades
assert H.slug(1793696400) == "bitcoin-up-or-down-november-3-2026-4am-et", H.slug(1793696400)
assert H.slug(1793509200) is None and H.slug(1793512800) is None and H.slug(1793516400)                                  # Nov 1 2026: 1am happens twice, 2am is fine
assert abs(T.settle_sd(1e-5, 900, 3600) - 3e-4) < 1e-12
m, a, n = H.snapshots([(100, 0, .6), (H.TF - 910, 1, .3), (H.TF - 895, 0, .72), (H.TF - 1, 0, .99)], 0)
assert m["900"] == .7 and a["900"] == 10 and n["900"] == .72 and m["2700"] == .6
E = {"markets": [{"closed": True, "outcomePrices": '["0","1"]', "outcomes": '["Up","Down"]', "conditionId": "c", "feeSchedule": {"rate": .05}}]}
assert H.parse(E, 0) == ("c", 0, 0, .05); E["markets"][0]["closed"] = False; assert H.parse(E, 0) is None
# the page must build the same Polymarket address as the job
ts = list(range(1793500000 // 3600 * 3600, 1793500000 + 86400 * 400, 86400 * 9 + 3600)); names = [H.slug(t) for t in ts]
js = "import {polySlug} from './js/core.js';console.log(JSON.stringify(" + json.dumps(ts) + ".map(t=>polySlug('btc-updown-60m-'+t))))"
assert all(a in (None, b) for a, b in zip(names, json.loads(subprocess.check_output(["node", "--input-type=module", "-e", js]))))
print("OK: record is honest, hourly market maths agrees")
