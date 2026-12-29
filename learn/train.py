#!/usr/bin/env python3
"""Hourly retrain + backtest. Plain Python, no packages, no secrets.

Writes weights.json (model) and report.json (what the honesty panel shows).
Every score is walk-forward: a window is only scored by weights fitted on
EARLIER windows of both timeframes, with a gap so none overlap.

The feature maths must match js/core.js exactly. tests/parity checks that.
  python3 learn/train.py                 full run (needs network)
  python3 learn/train.py --market-only   market section only, from the cache
  python3 learn/train.py --fixtures      print parity fixtures
"""
import json, math, os, random, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

DAYS = 30
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
P = lambda *a: os.path.join(ROOT, *a)
CACHE = P("learn", "poly_cache.json")
SNAPS = {300: (240, 180, 120, 60), 900: (720, 480, 240, 120, 60)}
FEATURES = ["bias", "logit(raw)", "(market-raw)*4", "chartAdj*20", "mom*20", "tf", "elapsed-.5",
            "logVol", "z/3", "logit(raw)*(elapsed-.5)"]
ANCHOR = ["gap", "gap*(elapsed-.5)", "gap*tf", "logit(market)"]
W0 = [0, 1, 0, 0, 0, 0, 0, 0, 0, 0]
RULES = json.load(open(P("rules.json")))
ORIG = json.load(open(P("original.json")))  # frozen pre-v3 weights: read here, never written
SYNTH = bool(os.environ.get("CANDLES_FILE"))
DEFAULT_RATE = 0.05  # documented BTC 5m/15m taker coefficient; site reads the live one per market

# ---------- shared maths (mirror of js/core.js) ----------
def clamp(x, a, b): return max(a, min(b, x))
def Phi(z): return 0.5 * math.erfc(-z / math.sqrt(2))
def logit(p, e=.02): p = clamp(p, e, 1 - e); return math.log(p / (1 - p))
def sigmoid(z): return 1 / (1 + math.exp(-clamp(z, -8, 8)))
def dot(w, f): return sum(a * b for a, b in zip(w, f))
def fee(p, r): return r * p * (1 - p)

def sigma(c):
    """per-second vol from the last 60 completed 1-minute closes, half-life 15"""
    s = w = 0.0; n = len(c) - 1
    for i in range(max(1, n - 60), n + 1):
        if c[i]["t"] - c[i - 1]["t"] != 60: continue
        k = 0.5 ** ((n - i) / 15)
        s += k * math.log(c[i]["c"] / c[i - 1]["c"]) ** 2 / 60; w += k
    return math.sqrt(s / w) if w and s > 0 else None

def settle_sd(sg, left):
    """sd of the 60s average that settles the market, seen from `left` seconds out"""
    return sg * math.sqrt(left - 40) if left > 60 else (left / 60) * sg * math.sqrt(left / 3)

def chart_adj(c, price, sg, elapsed, rsi_n=14):
    n = len(c) - 1
    if n < 65: return 0.0
    sm = sg * math.sqrt(60)
    t15 = math.log(price / c[n - 15]["c"]) / (sm * math.sqrt(15))
    m5 = math.log(price / c[n - 5]["c"]) / (sm * math.sqrt(5))
    g = l = 0.0
    for i in range(n - rsi_n + 1, n + 1):
        d = c[i]["c"] - c[i - 1]["c"]; g += max(d, 0); l += max(-d, 0)
    rsi = 100 * g / (g + l) if g + l else 50
    num = den = 0.0
    for h in c[n - 59:n + 1]: num += (h["lo"] + h["hi"] + h["c"]) / 3 * h["v"]; den += h["v"]
    if not den: return 0.0
    vw = math.log(price / (num / den)) / (sm * math.sqrt(60))
    ch = (math.tanh(t15) + math.tanh((rsi - 50) / 25) + math.tanh(vw) + math.tanh(m5)) / 4
    return clamp(.05 * elapsed * ch, -.035, .035)

def raw_model(c, price, K, left, tf, official=True, fwd=None):
    sg = sigma(c)
    if not sg: return None
    sd = settle_sd(sg, left); el = clamp(1 - left / tf, 0, 1); fwd = fwd or price
    z = math.log(fwd / K) / max(sd, 1e-9)
    mom = clamp(math.log(price / c[-2]["c"]) / (sg * math.sqrt(60)) / 2, -1, 1) * .01
    cadj = chart_adj(c, price, sg, el)
    raw = clamp(.5 + (clamp(Phi(z) + mom, 0, 1) - .5) * (.85 if official else .75) + cadj, .02, .98)
    return {"raw": raw, "sg": sg, "sd": sd, "el": el, "z": clamp(z, -3, 3), "mom": mom, "cadj": cadj}

def feats(r, mkt, tf):
    lr = logit(r["raw"])
    return [1, lr, (mkt - r["raw"]) * 4, r["cadj"] * 20, r["mom"] * 20, 0 if tf == 3600 else .5 if tf == 900 else -.5,
            r["el"] - .5, clamp(math.log(r["sg"] / 2e-5), -1.5, 1.5), r["z"] / 3, lr * (r["el"] - .5)]

def anchor_feats(r, mkt, tf):
    lm = logit(mkt, .002); g = logit(r["raw"]) - lm
    return [g, g * (r["el"] - .5), g * (0 if tf == 3600 else .5 if tf == 900 else -.5), lm]

def p_live(w, r, mkt, tf): return clamp(sigmoid(dot(w, feats(r, mkt, tf))), .02, .98)
def p_anchor(w, r, mkt, tf, trust=1): return clamp(sigmoid(logit(mkt, .002) + trust * dot(w, anchor_feats(r, mkt, tf))), .002, .998)

# ---------- the original pre-v3 model (commit b74da09), shadow only ----------
# original_core / original_feats / original_blend mirror js/original.js. Rebuilt from 1-minute candles, so three
# inputs differ from the live page: no order flow, 30s momentum taken from the 60s move, volatility from candles.
OW0 = [0, 1] + [0] * 12

def seed_sigma(c, n):
    r = [x["c"] for x in c[-n - 1:]]; s = w = 0.0
    for i in range(1, len(r)):
        k = .5 ** ((len(r) - 1 - i) / (n / 4)); s += k * math.log(r[i] / r[i - 1]) ** 2 / 60; w += k
    return math.sqrt(s / w)

def original_chart(c, md, sg, left, tf):
    """c ends with the candle that just completed"""
    T = c[-1]["t"] + 60; by = {x["t"]: x["c"] for x in c}; sm = sg * math.sqrt(60)
    t15 = math.log(md / by[T - 900]) / (sm * math.sqrt(15)); m5 = math.log(md / by[T - 300]) / (sm * math.sqrt(5))
    g = l = num = den = 0.0
    for a, b in zip(c[-15:], c[-14:]): d = b["c"] - a["c"]; g += max(d, 0); l += max(-d, 0)
    rsi = 100 * g / (g + l) if g + l else 50
    for h in c[-60:]: num += (h["lo"] + h["hi"] + h["c"]) / 3 * h["v"]; den += h["v"]
    if not den: return 0.0
    vw = math.log(md / (num / den)) / (sm * math.sqrt(60))
    ch = (math.tanh(t15) + math.tanh((rsi - 50) / 25) + math.tanh(vw) + math.tanh(m5)) / 4
    return clamp(.05 * clamp(1 - left / tf, 0, 1) * ch, -.035, .035)

def original_core(md, price, K, sg, left, official, mom, flow, cadj, avg):
    fwd = md
    if left > 60: sd = sg * math.sqrt(left - 40)
    else: w = (60 - left) / 60; fwd = w * avg + (1 - w) * price; sd = (left / 60) * sg * math.sqrt(left / 3)
    tw = Phi(math.log(fwd / K) / max(sd, 1e-9))
    return clamp(.5 + (clamp(tw + clamp(mom + flow, -.02, .02), 0, 1) - .5) * (.85 if official else .75) + cadj, .02, .98)

def original_feats(raw, mkt, cadj, mom, flow, prev, tf, left, sg, hour, price, K):
    el = clamp(1 - left / tf, 0, 1); h = 2 * math.pi * hour / 24
    return [1, logit(raw), (mkt - raw) * 4, cadj * 20, mom * 20, flow * 20, 0 if prev is None else (.5 if prev else -.5),
            .5 if tf == 900 else -.5, el - .5, clamp(math.log(sg / 2e-5), -1.5, 1.5), math.sin(h), math.cos(h),
            clamp(math.log(price / K) / (sg * math.sqrt(max(left, 1))), -3, 3) / 3, logit(raw) * (el - .5)]

def original_blend(raw, f, w, n_win):
    lp = sigmoid(dot(w, f)); return clamp(raw + clamp(min(.7, n_win / (n_win + 60)) * (lp - raw), -.08, .08), .02, .98)

def original_inputs(c, K, left, tf, mkt, prev):
    """(raw, features as the old PAGE built them, features as the old TRAINER built them). They differed; that is kept."""
    md = c[-1]["c"]; snap = c[-1]["t"] + 60; hour = snap // 3600 % 24
    sg = max(seed_sigma(c, 15), seed_sigma(c, 60)); old = sigma(c)
    if not sg or not old: return None
    avg = (c[-1]["lo"] + c[-1]["hi"] + md) / 3; step = math.log(md / c[-2]["c"]); el = clamp(1 - left / tf, 0, 1)
    mom = clamp(step / (sg * math.sqrt(60)) / 2, -1, 1) * .01; cadj = original_chart(c, md, sg, left, tf)
    raw = original_core(md, avg, K, sg, left, True, mom, 0, cadj, avg)
    page = original_feats(raw, mkt, cadj, mom, 0, prev, tf, left, sg, hour, avg, K)
    tm = clamp(step / (old * math.sqrt(60)) / 2, -1, 1) * .01; tc = chart_adj(c, md, old, el, 15)
    traw = clamp(.5 + (clamp(Phi(math.log(md / K) / (old * math.sqrt(left))) + tm, 0, 1) - .5) * .85 + tc, .02, .98)
    return raw, page, original_feats(traw, mkt, tc, tm, 0, prev, tf, left, old, hour, md, K)

# ---------- data ----------
def http_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "btc-5m15m-learner/3"})
    for a in range(3):
        try: return json.loads(urllib.request.urlopen(req, timeout=20).read())
        except Exception:
            if a == 2: raise
            time.sleep(1.5 * (a + 1))

def fetch_candles(start, end):
    if os.environ.get("CANDLES_FILE"):
        return {r["t"]: r for r in json.load(open(os.environ["CANDLES_FILE"]))}
    iso = lambda s: datetime.fromtimestamp(s, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    out, t = {}, start
    while t < end:
        e = min(t + 300 * 60, end)
        for r in http_json("https://api.exchange.coinbase.com/products/BTC-USD/candles"
                           f"?granularity=60&start={iso(t)}&end={iso(e)}"):
            out[r[0]] = {"t": r[0], "lo": r[1], "hi": r[2], "o": r[3], "c": r[4], "v": r[5]}
        t = e; time.sleep(0.12)
    return out

def fetch_window(tf, start):
    e = http_json(f"https://gamma-api.polymarket.com/events/slug/btc-updown-{tf//60}m-{start}")
    k = e["markets"][0]; meta = e.get("eventMetadata") or {}
    if not k.get("closed") or not meta.get("priceToBeat"): return None
    prices = [float(x) for x in json.loads(k["outcomePrices"])]; outs = json.loads(k["outcomes"])
    if 1.0 not in prices: return None  # not cleanly resolved yet
    trades, cur = [], None
    for _ in range(8):
        d = http_json(f"https://data-api.polymarket.com/v2/trades?condition={k['conditionId']}&limit=1000"
                      + (f"&cursor={cur}" if cur else ""))
        rows = d.get("data", [])
        trades += [(r["timestamp"], r["outcome_index"], r["price"]) for r in rows]
        cur = (d.get("pagination") or {}).get("next_cursor")
        if not rows or min(r["timestamp"] for r in rows) <= start or not cur: break
        time.sleep(0.05)
    trades.sort(); mkt, age, nxt = {}, {}, {}
    for left in SNAPS[tf]:
        at = start + tf - left; prior = [t for t in trades if t[0] <= at]
        if prior:
            ts, oi, pr = prior[-1]
            mkt[str(left)] = round(pr if oi == 0 else 1 - pr, 4); age[str(left)] = at - ts
        # price of the first trade 2-20s AFTER the snapshot: what you could really have paid
        after = next((t for t in trades if at + 2 <= t[0] <= at + 20), None)
        if after: nxt[str(left)] = round(after[2] if after[1] == 0 else 1 - after[2], 4)
    return {"tf": tf, "start": start, "K": meta["priceToBeat"], "final": meta.get("finalPrice"),
            "y": 1 if outs[prices.index(1.0)] == "Up" else 0, "mkt": mkt, "age": age, "nxt": nxt}

def update_cache():
    cache = json.load(open(CACHE)) if os.path.exists(CACHE) else {}
    now = int(time.time()); cap = int(os.environ.get("POLY_FETCH_CAP", "400")); miss = []
    for tf in SNAPS:
        s = (now - DAYS * 86400) // tf * tf
        while s + tf < now - 180:
            if "nxt" not in cache.get(f"btc-updown-{tf//60}m-{s}", {}): miss.append((s, tf))
            s += tf
    miss.sort(reverse=True)
    def job(it):
        try: return it, fetch_window(it[1], it[0])
        except Exception as ex: print("fetch failed", it, ex); return it, None
    got = 0
    with ThreadPoolExecutor(6) as ex:
        for (s, tf), w in ex.map(job, miss[:cap]):
            if w: cache[f"btc-updown-{tf//60}m-{s}"] = w; got += 1
    cache = {k: v for k, v in cache.items() if v["start"] >= now - DAYS * 86400 - 3600}
    json.dump(cache, open(CACHE, "w"), separators=(",", ":"))
    print(f"cache {len(cache)} windows, +{got}, {max(0, len(miss) - cap)} still missing")
    return cache

def build(C, cache):
    times = sorted(C); pos = {t: i for i, t in enumerate(times)}; L = [C[t] for t in times]; S = []
    for w in cache.values():
        for left in SNAPS[w["tf"]]:
            m = w["mkt"].get(str(left)); i = pos.get(w["start"] + w["tf"] - left - 60)
            if m is None or i is None or i < 66 or w.get("age", {}).get(str(left), 0) > 30: continue
            c = L[i - 66:i + 1]
            if c[-1]["t"] - c[0]["t"] != 66 * 60: continue  # gap in candles
            r = raw_model(c, c[-1]["c"], w["K"], left, w["tf"])
            prev = cache.get(f"btc-updown-{w['tf']//60}m-{w['start'] - w['tf']}", {}).get("y")
            o = r and original_inputs(c, w["K"], left, w["tf"], m, prev)
            if o: S.append({"start": w["start"], "tf": w["tf"], "left": left, "y": w["y"], "mkt": m, "r": r, "K": w["K"], "final": w.get("final"),
                            "nxt": m if SYNTH else w.get("nxt", {}).get(str(left)),
                            "f": feats(r, m, w["tf"]), "g": anchor_feats(r, m, w["tf"]),
                            "o": o})
    S.sort(key=lambda s: (s["start"], s["tf"], -s["left"]))  # real time order, both timeframes mixed
    return S

# ---------- fit ----------
def solve(A, b):
    n = len(b); M = [A[i][:] + [b[i]] for i in range(n)]
    for c in range(n):
        p = max(range(c, n), key=lambda r: abs(M[r][c])); M[c], M[p] = M[p], M[c]; d = M[c][c] or 1e-12
        for r in range(n):
            if r != c and M[r][c]:
                k = M[r][c] / d
                for j in range(c, n + 1): M[r][j] -= k * M[c][j]
    return [M[i][n] / (M[i][i] or 1e-12) for i in range(n)]

def fit(X, Y, prior, off=None, lam=30.0):
    n = len(prior); w = prior[:]
    for _ in range(25):
        A = [[0.0] * n for _ in range(n)]; b = [0.0] * n
        for i, (f, y) in enumerate(zip(X, Y)):
            z = dot(w, f); p = sigmoid(z + (off[i] if off else 0)); q = max(p * (1 - p), 1e-6)
            t = q * z + y - p
            for a in range(n):
                fa = f[a]; b[a] += fa * t; Aa = A[a]; qf = q * fa
                for c in range(a, n): Aa[c] += qf * f[c]
        for a in range(n):
            for c in range(a): A[a][c] = A[c][a]
            A[a][a] += lam; b[a] += lam * prior[a]
        new = solve(A, b); done = max(abs(u - v) for u, v in zip(new, w)) < 1e-6; w = new
        if done: break
    return w

def fit_both(S):
    Y = [s["y"] for s in S]
    return (fit([s["f"] for s in S], Y, W0[:]),
            fit([s["g"] for s in S], Y, [0.0] * len(ANCHOR), [logit(s["mkt"], .002) for s in S]))

def walk_forward(S, folds=5):
    t0, t1 = S[0]["start"], S[-1]["start"] + 1; step = (t1 - t0) / (folds + 1); out = []
    for k in range(1, folds + 1):
        a, b = t0 + step * k, t0 + step * (k + 1)
        tr = [s for s in S if s["start"] + s["tf"] <= a - 900]
        te = [s for s in S if a <= s["start"] < b]
        if len(tr) < 500 or not te: continue
        wl, wa = fit_both(tr)
        old = [s for s in tr if s["start"] >= a - 14 * 86400]  # the old trainer kept 14 days
        wo = fit([s["o"][2] for s in old], [s["y"] for s in old], OW0[:])
        for s in te:
            s["p"] = {"raw": s["r"]["raw"], "live": p_live(wl, s["r"], s["mkt"], s["tf"]),
                      "anchor": p_anchor(wa, s["r"], s["mkt"], s["tf"]), "favorite": s["mkt"],
                      "original": original_blend(s["o"][0], s["o"][1], wo, ORIG["nWin"]),       # old recipe, refit on the past
                      "frozen": original_blend(s["o"][0], s["o"][1], ORIG["w"], ORIG["nWin"])}  # only fair after the cutoff
            out.append(s)
    return out

# ---------- scoring; errors clustered by hour because nearby windows share the same move ----------
def cl_mean(rows):
    """rows: (start, value, weight) -> weighted mean with 95% range"""
    if not rows: return None
    sw = sum(r[2] for r in rows); mu = sum(r[1] for r in rows) / sw; c = {}
    for s, v, w in rows: c[s // 3600] = c.get(s // 3600, 0) + v - mu * w
    n = len(c); se = math.sqrt(sum(x * x for x in c.values()) * n / max(n - 1, 1)) / sw
    return [round(mu, 5), round(mu - 1.96 * se, 5), round(mu + 1.96 * se, 5)]

def nwin(S): return len({(s["start"], s["tf"]) for s in S})

def score(S, orig="original"):
    if not S: return {"n": 0, "windows": 0}
    e = lambda s, k: (s["p"][k] - s["y"]) ** 2
    o = {"n": len(S), "windows": nwin(S)}
    for k, m in (("raw", "raw"), ("original", orig), ("learned", "live"), ("anchor", "anchor"), ("market", "favorite")):
        o[k] = round(sum(e(s, m) for s in S) / len(S), 5)
        o["acc_" + k] = round(sum((s["p"][m] >= .5) == bool(s["y"]) for s in S) / len(S), 4)
    o["learnedMinusRaw"] = cl_mean([(s["start"], e(s, "live") - e(s, "raw"), 1) for s in S])
    o["learnedMinusMarket"] = cl_mean([(s["start"], e(s, "live") - e(s, "favorite"), 1) for s in S])
    o["learnedMinusOriginal"] = cl_mean([(s["start"], e(s, "live") - e(s, orig), 1) for s in S])
    o["originalMinusMarket"] = cl_mean([(s["start"], e(s, orig) - e(s, "favorite"), 1) for s in S])
    o["anchorMinusMarket"] = cl_mean([(s["start"], e(s, "anchor") - e(s, "favorite"), 1) for s in S])
    return o

def best_side(p_up, mkt, model, rule, nxt=None):
    """Better side inside the price band. The DECISION uses the price seen at the snapshot;
    the COST uses the next real trade, so a stale quote cannot create a fake edge."""
    best = None
    if nxt is None: return None
    for side, p, m, x in (("Up", p_up, mkt, nxt), ("Down", 1 - p_up, 1 - mkt, 1 - nxt)):
        if model == "favorite" and m < .5: continue
        fill = m + rule["slip"]
        if not (rule["lo"] <= m <= rule["hi"]) or fill >= 1: continue
        e = p - fill - fee(fill, DEFAULT_RATE)
        paid = min(max(m, x) + RULES["live"]["slip"], .99); cost = paid + fee(paid, DEFAULT_RATE)
        if best is None or e > best["edge"]: best = {"side": side, "edge": e, "cost": cost}
    return best

def bet_stats(B):
    if not B: return {"n": 0}
    r = cl_mean([(b["start"], b["win"] - b["cost"], b["cost"]) for b in B])
    return {"n": len(B), "win": round(sum(b["win"] for b in B) / len(B), 4),
            "need": round(sum(b["cost"] for b in B) / len(B), 4), "roi": r}

def bands(S):
    rule = {**RULES["live"]}; out = []; edges = [-1, 0, .03, .07, .09, .12, 1]; pick = {300: 120, 900: 240}
    B = []
    for s in S:  # one look per window so the counts are honest
        if s["left"] != pick[s["tf"]]: continue
        b = best_side(s["p"]["live"], s["mkt"], "live", rule, s["nxt"])
        if b: B.append({**b, "start": s["start"], "win": int((b["side"] == "Up") == bool(s["y"]))})
    for lo, hi in zip(edges, edges[1:]):
        out.append({"lo": lo, "hi": hi, **bet_stats([b for b in B if lo <= b["edge"] < hi])})
    return out

def run_variants(S):
    out = []
    for v in RULES["variants"]:
        rule = {**RULES["live"], **v}; seen, B = set(), []
        for s in S:  # first qualifying snapshot in each window, held to settlement
            k = (s["start"], s["tf"])
            if k in seen or s["left"] < rule["minLeft"]: continue
            b = best_side(s["p"][rule["model"]], s["mkt"], rule["model"], rule, s["nxt"])
            if b and b["edge"] >= rule["minEdge"]:
                seen.add(k); B.append({**b, "start": s["start"], "win": int((b["side"] == "Up") == bool(s["y"]))})
        out.append({"id": v["id"], "name": v["name"], **bet_stats(B)})
    return out

def market_section(cache):
    """No model at all: is Polymarket's own price already right?"""
    o = {"windows": {str(tf): sum(1 for w in cache.values() if w["tf"] == tf) for tf in SNAPS}, "brier": [], "bands": []}
    for tf in SNAPS:
        for left in SNAPS[tf]:
            a = [(w["mkt"][str(left)], w["y"]) for w in cache.values() if w["tf"] == tf and str(left) in w["mkt"]]
            if a: o["brier"].append({"tf": tf, "left": left, "n": len(a),
                "brier": round(sum((p - y) ** 2 for p, y in a) / len(a), 4),
                "acc": round(sum((p >= .5) == bool(y) for p, y in a) / len(a), 4)})
        for lo, hi in ((.05, .17), (.40, .85)):
            B, gross = [], []
            for w in cache.values():
                if w["tf"] != tf: continue
                for m in w["mkt"].values():
                    for q, y in ((m, w["y"]), (1 - m, 1 - w["y"])):
                        if lo <= q <= hi:
                            f = q + RULES["live"]["slip"]; B.append({"start": w["start"], "win": y, "cost": f + fee(f, DEFAULT_RATE)})
                            gross.append((w["start"], y - q, q))
            o["bands"].append({"tf": tf, "lo": lo, "hi": hi, **bet_stats(B), "gross": cl_mean(gross)})
    return o

def main():
    synthetic = SYNTH; stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    market_only = "--market-only" in sys.argv
    cache = json.load(open(CACHE)) if (market_only or synthetic) else update_cache()
    st = [w["start"] for w in cache.values()]
    rep = {"schema": 3, "updated": stamp, "synthetic": synthetic, "rules": RULES["version"],
           "from": min(st), "to": max(st), "market": market_section(cache), "model": None}
    dump = lambda name, d: json.dump(d, open(os.path.join(os.environ.get("OUT_DIR", ROOT), name), "w"), indent=1)
    if market_only: dump("report.json", rep); print("market-only report written"); return
    C = fetch_candles(min(st) - 7200, max(st) + 900); S = build(C, cache); H, hrep, hw = [], {"windows": 0, "why": "collecting"}, None
    if not SYNTH:  # the always-on record is written before anything retrains, with the weights published last time
        import hour, livelog
        try: old = json.load(open(P("weights.json")))
        except (OSError, ValueError): old = None
        try: H = hour.build(C, hour.update_cache())
        except Exception as ex: print("hourly market skipped this run:", repr(ex)); hrep["why"] = "its data did not load this run"
        log = livelog.load(); print("live record +", livelog.record(log, old, S + H), "start/end +", livelog.record_path(log, S + H)); livelog.save(log); rep["live"] = livelog.summary(log, int(time.time()))
        if H: hrep, hw = hour.learn(H)
        elif old and old.get("hour"): hw = old["hour"]  # keep the last good hourly weights
    rep["hour"] = hrep; trust = {"trust": livelog.trust(rep["live"]["all"])} if not SYNTH else {}
    if hw: hw["trust"] = livelog.trust(rep["live"]["byTf"]["3600"])
    print(len(S), "samples,", nwin(S), "windows")
    if nwin(S) < 1000: raise SystemExit("too few usable windows; keeping the old files")
    T = walk_forward(S); sc = score(T); vs = run_variants(T)
    live = next(v for v in vs if v["id"] == "live")
    gate = {"useLearned": sc["learnedMinusRaw"][2] < 0,
            "beatsMarket": sc["learnedMinusMarket"][2] < 0,
            "edgeProven": live["n"] >= RULES["promotion"]["minWindows"] and live["roi"][1] > 0}
    fwd = score([s for s in T if s["start"] >= ORIG["cutoff"]], "frozen")  # windows the frozen original never saw
    rep["model"] = {"score": sc, "forward": fwd, "byTf": {str(tf): score([s for s in T if s["tf"] == tf]) for tf in SNAPS},
                    "bands": bands(T), "variants": vs, "gate": gate}
    wl, wa = fit_both(S)
    # what the page shows as its call: whichever version has been more accurate on windows it had not seen
    call = "anchor" if sc["anchor"] <= sc["learned"] and (not fwd["n"] or fwd["anchor"] <= fwd["learned"]) else "live"
    dump("report.json", rep)
    dump("weights.json", {"schema": 3, "updated": stamp, "synthetic": synthetic, "windows": nwin(S), "samples": len(S),
                          "features": FEATURES, "w": [round(v, 5) for v in wl],
                          "anchorFeatures": ANCHOR, "anchor": [round(v, 5) for v in wa], "useLearned": gate["useLearned"], "call": call, **trust,
                          "trainedTo": {str(tf): max((s["start"] + tf for s in S if s["tf"] == tf), default=None) for tf in SNAPS}, **({"hour": hw} if hw else {})})
    print(json.dumps({"score": sc, "forward": fwd, "gate": gate, "live": live}))

def fixtures():
    rnd = random.Random(7); out = []
    for _ in range(60):
        p = 50000.; c = []
        for i in range(67):
            o = p; p *= math.exp(rnd.gauss(0, .0004)); c.append({"t": i * 60, "lo": min(o, p) * .9999, "hi": max(o, p) * 1.0001, "o": o, "c": p, "v": rnd.uniform(1, 9)})
        tf = rnd.choice((300, 900, 3600)); left = rnd.choice(SNAPS.get(tf, (2700, 1800, 900, 300, 120)) + (35, 20)); K = p * math.exp(rnd.gauss(0, .0008)); m = rnd.uniform(.03, .97); trust = rnd.choice((.5, 1)); off = rnd.random() < .7
        wl = [rnd.gauss(0, .5) for _ in FEATURES]; wa = [rnd.gauss(0, .3) for _ in ANCHOR]
        r = raw_model(c, p, K, left, tf, off)
        osg, mom, flow, cadj, avg = 3e-5, rnd.uniform(-.01, .01), rnd.uniform(-.01, .01), original_chart(c, p, 3e-5, left, tf), p * 1.0002
        hour, prev = rnd.randrange(24), rnd.choice((None, 0, 1)); oraw = original_core(p, p * .9999, K, osg, left, off, mom, flow, cadj, avg)
        of = original_feats(oraw, m, cadj, mom, flow, prev, tf, left, osg, hour, p * .9999, K)
        out.append({"o": {"sg": osg, "mom": mom, "flow": flow, "cadj": cadj, "avg": avg, "hour": hour, "prev": prev, "s15": seed_sigma(c, 15), "s60": seed_sigma(c, 60),
                    "raw": oraw, "p": original_blend(oraw, of, ORIG["w"], ORIG["nWin"])}, "c": c, "price": p, "K": K, "left": left, "tf": tf, "off": off, "mkt": m, "wl": wl, "wa": wa,
                    "raw": r["raw"], "live": p_live(wl, r, m, tf), "trust": trust, "anchor": p_anchor(wa, r, m, tf, trust)})
    print(json.dumps(out))

if __name__ == "__main__":
    fixtures() if "--fixtures" in sys.argv else main()
