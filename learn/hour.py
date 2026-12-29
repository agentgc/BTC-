"""The hourly market. Same rules as 5m and 15m since Polymarket moved it from Binance to Chainlink's 60-second average
in November 2026, but traders behave differently over an hour, so it gets its own data, weights and proof.
Nothing here can break the 5m/15m job: train.py runs it inside a try.
"""
import json, os, time
from concurrent.futures import ThreadPoolExecutor
import train as T

TF, SNAPS, DAYS = 3600, (2700, 1800, 900, 300, 120), 29
CACHE = T.P("learn", "hour_cache.json")
slug = lambda start: f"btc-updown-1h-{start}"

def parse(e):
    """A cleanly settled event -> (condition id, y, which outcome is Up, price to beat, fee rate), or None"""
    k = e["markets"][0]; K = (e.get("eventMetadata") or {}).get("priceToBeat")
    if not k.get("closed") or not K: return None
    prices = [float(x) for x in json.loads(k["outcomePrices"])]; outs = json.loads(k["outcomes"])
    if 1.0 not in prices or sorted(outs) != ["Down", "Up"]: return None
    rate = (k.get("feeSchedule") or {}).get("rate")
    return k["conditionId"], int(outs[prices.index(1.0)] == "Up"), outs.index("Up"), K, rate if isinstance(rate, (int, float)) else None

def snapshots(trades, start, up=0):
    """trades: (time, outcome index, price) -> last trade at each checkpoint, its age, and the next real trade 2-20s later"""
    trades = sorted(trades); mkt, age, nxt = {}, {}, {}
    p = lambda t: round(t[2] if t[1] == up else 1 - t[2], 4)
    for left in SNAPS:
        at = start + TF - left; prior = [t for t in trades if t[0] <= at]
        if prior: mkt[str(left)] = p(prior[-1]); age[str(left)] = at - prior[-1][0]
        after = next((t for t in trades if at + 2 <= t[0] <= at + 20), None)
        if after: nxt[str(left)] = p(after)
    return mkt, age, nxt

def fetch_window(start):
    got = parse(T.http_json("https://gamma-api.polymarket.com/events/slug/" + slug(start)))
    if not got: return None
    cond, y, up, K, rate = got; trades, cur = [], None
    for _ in range(30):  # an hour of trades
        d = T.http_json(f"https://data-api.polymarket.com/v2/trades?condition={cond}&limit=1000" + (f"&cursor={cur}" if cur else ""))
        rows = d.get("data", []); trades += [(r["timestamp"], r["outcome_index"], r["price"]) for r in rows]
        cur = (d.get("pagination") or {}).get("next_cursor")
        if not rows or min(r["timestamp"] for r in rows) <= start or not cur: break
        time.sleep(.05)
    mkt, age, nxt = snapshots(trades, start, up)
    return {"tf": TF, "start": start, "K": K, "y": y, "mkt": mkt, "age": age, "nxt": nxt, **({"rate": rate} if rate is not None else {})}

def update_cache():
    cache = json.load(open(CACHE)) if os.path.exists(CACHE) else {}
    now = int(time.time()); cap = int(os.environ.get("HOUR_FETCH_CAP", "240"))
    miss = [s for s in range(now // TF * TF - TF, now - DAYS * 86400, -TF) if s + TF < now - 300 and str(s) not in cache]
    def job(s):
        try: return s, fetch_window(s)
        except Exception as ex: print("hour fetch failed", s, slug(s), ex); return s, None
    got = 0
    with ThreadPoolExecutor(6) as ex:
        for s, w in ex.map(job, miss[:cap]):
            if w: cache[str(s)] = w; got += 1
    cache = {k: v for k, v in cache.items() if v["start"] >= now - DAYS * 86400 - TF}
    if cache: json.dump(cache, open(CACHE, "w"), separators=(",", ":"))
    print(f"hourly cache {len(cache)} windows, +{got}, {max(0, len(miss) - cap)} still missing")
    return cache

def build(C, cache):
    S = []
    for w in cache.values():
        for left in SNAPS:
            m, end = w["mkt"].get(str(left)), w["start"] + TF - left
            if m is None or w["age"].get(str(left), 0) > 120: continue
            c = [C.get(end - 60 * i) for i in range(67, 0, -1)]
            if any(x is None for x in c): continue
            r = T.raw_model(c, c[-1]["c"], w["K"], left, TF)
            if r: S.append({"start": w["start"], "tf": TF, "left": left, "y": w["y"], "mkt": m, "r": r, "K": w["K"], "final": (cache.get(str(w["start"] + TF)) or {}).get("K"), "nxt": w["nxt"].get(str(left)), "rate": w.get("rate"),
                            "f": T.feats(r, m, TF), "g": T.anchor_feats(r, m, TF)})
    return sorted(S, key=lambda s: (s["start"], -s["left"]))

def walk_forward(S, folds=5, least=250):
    t0, t1 = S[0]["start"], S[-1]["start"] + 1; step = (t1 - t0) / (folds + 1); out = []
    for k in range(1, folds + 1):
        a, b = t0 + step * k, t0 + step * (k + 1); tr = [s for s in S if s["start"] + TF <= a]; te = [s for s in S if a <= s["start"] < b]
        if len(tr) < least or not te: continue
        wl, wa = T.fit_both(tr)
        for s in te:
            s["p"] = {"raw": s["r"]["raw"], "live": T.p_live(wl, s["r"], s["mkt"], TF), "anchor": T.p_anchor(wa, s["r"], s["mkt"], TF), "favorite": s["mkt"]}; out.append(s)
    return out

def score(S):
    if not S: return {"n": 0, "windows": 0}
    e = lambda s, k: (s["p"][k] - s["y"]) ** 2; o = {"n": len(S), "windows": len({s["start"] for s in S})}
    for k, m in (("raw", "raw"), ("learned", "live"), ("anchor", "anchor"), ("market", "favorite")):
        o[k] = round(sum(e(s, m) for s in S) / len(S), 5); o["acc_" + k] = round(sum((s["p"][m] >= .5) == bool(s["y"]) for s in S) / len(S), 4)
    for k, m in (("learnedMinusMarket", "live"), ("anchorMinusMarket", "anchor"), ("learnedMinusRaw", "live")):
        base = "raw" if k.endswith("Raw") else "favorite"; o[k] = T.cl_mean([(s["start"], e(s, m) - e(s, base), 1) for s in S])
    return o

def learn(S):
    """(report section, weights) from settled hours"""
    n = len({s["start"] for s in S}); rep = {"windows": n, "from": S[0]["start"] if S else None, "to": S[-1]["start"] if S else None, "score": None}
    if n < 60: return {**rep, "why": "collecting"}, None
    W = walk_forward(S); rep["score"] = sc = score(W); wl, wa = T.fit_both(S)
    use = bool(sc["windows"] >= 100 and sc["learnedMinusRaw"] and sc["learnedMinusRaw"][2] < 0)
    call = "anchor" if sc["windows"] < 100 or sc["anchor"] <= sc["learned"] else "live"  # market-led until it earns otherwise
    rep["beatsMarket"] = bool(sc["windows"] >= 300 and sc[("learned" if call == "live" else "anchor") + "MinusMarket"][2] < 0)
    return rep, {"w": [round(v, 5) for v in wl], "anchor": [round(v, 5) for v in wa], "windows": n, "useLearned": use, "call": call, "trainedTo": S[-1]["start"] + TF}
