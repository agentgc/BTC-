#!/usr/bin/env python3
"""Shared 24/7 learning for Wolf's BTC Prediction.

Runs on GitHub Actions (plain Python, no AI/LLM calls, no tokens).
Rebuilds the last N days of 5m/15m windows from Coinbase 1-minute candles,
reconstructs the site model's features at several points in each window,
fits a ridge-regularized logistic regression against the settled outcome,
and writes weights.json for the website to blend into Wolf's %.

Feature vector (must match featVec in index.html):
 [1, logit(rawP), (market-rawP)*4, chartAdj*20, mom*20, flow*20,
  prevResult(+/-0.5), tfFlag(+/-0.5), elapsed-0.5]
Market/flow are not reconstructable from candles, so they are 0 here and
their weights stay at the prior (0); the browser-local learner can still
learn those from live snapshots.
"""
import json, math, os, time, urllib.request
from datetime import datetime, timezone

DAYS = 14
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "weights.json")
CACHE = os.path.join(ROOT, "learn", "poly_cache.json")
SNAPS = {300: (240, 180, 120, 60), 900: (720, 480, 240, 120, 60)}
W0 = [0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]

def clamp(x, a, b): return max(a, min(b, x))
def Phi(z): return 0.5 * (1 + math.erf(z / math.sqrt(2)))
def logit(p): p = clamp(p, .02, .98); return math.log(p / (1 - p))
def sigmoid(z): return 1 / (1 + math.exp(-clamp(z, -8, 8)))

def fetch_candles(days):
    end = int(time.time()) // 60 * 60
    start = end - days * 86400 - 7200
    candles = {}
    t = start
    while t < end:
        chunk_end = min(t + 300 * 60, end)
        iso = lambda s: datetime.fromtimestamp(s, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        url = ("https://api.exchange.coinbase.com/products/BTC-USD/candles"
               f"?granularity=60&start={iso(t)}&end={iso(chunk_end)}")
        req = urllib.request.Request(url, headers={"User-Agent": "wolf-btc-learner/1.0"})
        for attempt in range(3):
            try:
                rows = json.loads(urllib.request.urlopen(req, timeout=20).read())
                break
            except Exception:
                if attempt == 2: raise
                time.sleep(2 * (attempt + 1))
        for r in rows:  # [t, lo, hi, open, close, vol]
            candles[r[0]] = {"t": r[0], "lo": r[1], "hi": r[2], "o": r[3], "c": r[4], "v": r[5]}
        t = chunk_end
        time.sleep(0.12)
    return candles

def sigma_per_sec(times, C, idx):
    # weighted vol from prior 60 one-minute log returns (mirrors site seed)
    s = w = 0.0
    for i in range(max(1, idx - 60), idx + 1):
        if times[i] - times[i - 1] != 60: continue
        k = 0.5 ** ((idx - i) / 15)
        s += k * math.log(C[times[i]]["c"] / C[times[i - 1]]["c"]) ** 2 / 60
        w += k
    return math.sqrt(s / w) if w else None

def chart_adj(times, C, idx, price, sg, elapsed):
    if idx < 65: return 0.0
    sm = sg * math.sqrt(60)
    c15, c5 = C[times[idx - 15]]["c"], C[times[idx - 5]]["c"]
    trend15 = math.log(price / c15) / (sm * math.sqrt(15))
    mom5 = math.log(price / c5) / (sm * math.sqrt(5))
    g = l = 0.0
    for i in range(idx - 14, idx + 1):
        d = C[times[i]]["c"] - C[times[i - 1]]["c"]
        g += max(d, 0); l += max(-d, 0)
    rsi = 100 * g / (g + l) if g + l else 50
    num = den = 0.0
    for i in range(idx - 59, idx + 1):
        h = C[times[i]]; num += ((h["lo"] + h["hi"] + h["c"]) / 3) * h["v"]; den += h["v"]
    if not den: return 0.0
    vwap_dist = math.log(price / (num / den)) / (sm * math.sqrt(60))
    chart = (math.tanh(trend15) + math.tanh((rsi - 50) / 25) +
             math.tanh(vwap_dist) + math.tanh(mom5)) / 4
    return clamp(.05 * elapsed * chart, -.035, .035)


def http_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "wolf-btc-learner/1.0"})
    for attempt in range(3):
        try: return json.loads(urllib.request.urlopen(req, timeout=20).read())
        except Exception:
            if attempt == 2: raise
            time.sleep(1.5 * (attempt + 1))

def fetch_poly_window(tf, start):
    slug = f"btc-updown-{tf//60}m-{start}"
    e = http_json(f"https://gamma-api.polymarket.com/events/slug/{slug}")
    k = e["markets"][0]; meta = e.get("eventMetadata") or {}
    if not k.get("closed") or not meta.get("priceToBeat"): return None
    prices = json.loads(k["outcomePrices"]); outcomes = json.loads(k["outcomes"])
    y = 1 if outcomes[prices.index(max(prices))] == "Up" else 0
    # market price of Up at each snapshot from actual trades (last trade at/before)
    trades, cursor = [], None
    for _ in range(8):
        url = f"https://data-api.polymarket.com/v2/trades?condition={k['conditionId']}&limit=1000"
        if cursor: url += f"&cursor={cursor}"
        d = http_json(url); rows = d.get("data", [])
        trades += [(r["timestamp"], r["outcome_index"], r["price"]) for r in rows]
        cursor = (d.get("pagination") or {}).get("next_cursor")
        if not rows or min(r["timestamp"] for r in rows) <= start or not cursor: break
        time.sleep(0.05)
    trades.sort()
    mkt = {}
    for left in SNAPS[tf]:
        snap_t = start + tf - left
        prior = [t for t in trades if t[0] <= snap_t]
        if prior:
            _ts, oi, pr = prior[-1]
            mkt[str(left)] = round(pr if oi == 0 else 1 - pr, 4)
    return {"tf": tf, "start": start, "K": meta["priceToBeat"],
            "final": meta.get("finalPrice"), "y": y, "mkt": mkt}

def update_poly_cache():
    cache = {}
    if os.path.exists(CACHE):
        try: cache = json.load(open(CACHE))
        except Exception: cache = {}
    now = int(time.time()); cap = int(os.environ.get("POLY_FETCH_CAP", "400"))
    missing = []
    for tf in (300, 900):
        start = (now - DAYS * 86400) // tf * tf
        while start + tf < now - 180:
            slug = f"btc-updown-{tf//60}m-{start}"
            if slug not in cache: missing.append((start, tf, slug))
            start += tf
    missing.sort(reverse=True)  # newest first: most relevant, backfill over time
    fetched = 0
    from concurrent.futures import ThreadPoolExecutor
    def job(item):
        start, tf, slug = item
        try: return slug, fetch_poly_window(tf, start)
        except Exception as ex: print("poly fetch failed", slug, ex); return slug, None
    with ThreadPoolExecutor(max_workers=6) as ex:
        for slug, w in ex.map(job, missing[:cap]):
            if w: cache[slug] = w; fetched += 1
    cutoff = now - DAYS * 86400 - 3600
    cache = {k: v for k, v in cache.items() if v["start"] >= cutoff}
    with open(CACHE, "w") as fh: json.dump(cache, fh)
    print(f"poly cache: {len(cache)} windows ({fetched} fetched this run, {max(0,len(missing)-cap)} still missing)")
    return cache

def build_samples(C, poly=None):
    times = sorted(C)
    pos = {t: i for i, t in enumerate(times)}
    samples, n_win = [], 0
    now = int(time.time())
    for tf, snaps in SNAPS.items():
        prev_y = None
        start = (now - DAYS * 86400) // tf * tf
        while start + tf < now - 120:
            prev_c, last_c = C.get(start - 60), C.get(start + tf - 60)
            pw = (poly or {}).get(f"btc-updown-{tf//60}m-{start}")
            if prev_c and last_c:
                K = pw["K"] if pw else (prev_c["lo"] + prev_c["hi"] + prev_c["c"]) / 3
                final = (last_c["lo"] + last_c["hi"] + last_c["c"]) / 3
                y = pw["y"] if pw else (1 if final >= K else 0)
                made = False
                for left in snaps:
                    snap_t = start + tf - left
                    idx = pos.get(snap_t - 60)  # last completed minute
                    if idx is None or idx < 65: continue
                    price = C[times[idx]]["c"]
                    sg = sigma_per_sec(times, C, idx)
                    if not sg: continue
                    base = Phi(math.log(price / K) / (sg * math.sqrt(left)))
                    elapsed = clamp(1 - left / tf, 0, 1)
                    cadj = chart_adj(times, C, idx, price, sg, elapsed)
                    ret1 = math.log(price / C[times[idx - 1]]["c"]) / (sg * math.sqrt(60)) if idx >= 1 else 0
                    mom = clamp(ret1 / 2, -1, 1) * .01
                    raw = clamp(.5 + (clamp(base + mom, 0, 1) - .5) * .85 + cadj, .02, .98)
                    mkt = pw['mkt'].get(str(left)) if pw else None
                    f = [1, logit(raw), ((mkt - raw) * 4 if mkt is not None else 0), cadj * 20, mom * 20, 0,
                         (0.5 if prev_y else -0.5) if prev_y is not None else 0,
                         0.5 if tf == 900 else -0.5, elapsed - .5,
                         clamp(math.log(sg/2e-5),-1.5,1.5),
                         math.sin(2*math.pi*((snap_t//3600)%24)/24),
                         math.cos(2*math.pi*((snap_t//3600)%24)/24),
                         clamp(math.log(price/K)/(sg*math.sqrt(left)),-3,3)/3,
                         logit(raw)*(elapsed-.5)]
                    samples.append((f, y, raw)); made = True
                if made: n_win += 1
                prev_y = y
            start += tf
    return samples, n_win

def solve(A, b):
    n = len(b)
    M = [row[:] + [b[i]] for i, row in enumerate(A)]
    for col in range(n):
        piv = max(range(col, n), key=lambda r: abs(M[r][col]))
        M[col], M[piv] = M[piv], M[col]
        d = M[col][col] or 1e-12
        for r in range(n):
            if r != col and M[r][col]:
                factor = M[r][col] / d
                for c in range(col, n + 1): M[r][c] -= factor * M[col][c]
    return [M[i][n] / (M[i][i] or 1e-12) for i in range(n)]

def train(samples):
    # IRLS logistic regression, ridge toward prior W0
    w = W0[:]; lam = 30.0  # strong prior; thousands of samples overcome it where real
    for _ in range(30):
        A = [[0.0] * len(W0) for _ in range(len(W0))]; b = [0.0] * len(W0)
        for f, y, _raw in samples:
            p = sigmoid(sum(wi * fi for wi, fi in zip(w, f)))
            q = max(p * (1 - p), 1e-6)
            z = sum(wi * fi for wi, fi in zip(w, f)) + (y - p) / q
            for i in range(len(W0)):
                b[i] += q * f[i] * z
                for j in range(len(W0)): A[i][j] += q * f[i] * f[j]
        for i in range(len(W0)):
            A[i][i] += lam; b[i] += lam * W0[i]
        w_new = solve(A, b)
        if max(abs(a - b_) for a, b_ in zip(w_new, w)) < 1e-7:
            w = w_new; break
        w = w_new
    return w

def main():
    C = fetch_candles(DAYS)
    poly = update_poly_cache()
    samples, n_win = build_samples(C, poly)
    if len(samples) < 500:
        print(f"too few samples: {len(samples)}"); return
    # honest split: fit first 70% by time order, score last 30%
    cut = int(len(samples) * .7)
    w_hold = train(samples[:cut])
    def brier(ws, data):
        return sum((sigmoid(sum(a * b for a, b in zip(ws, f))) - y) ** 2
                   for f, y, _ in data) / len(data)
    b_raw = sum((raw - y) ** 2 for _f, y, raw in samples[cut:]) / (len(samples) - cut)
    b_learn = brier(w_hold, samples[cut:])
    hold = samples[cut:]
    acc_raw = sum(1 for _f, y, raw in hold if (raw >= .5) == (y == 1)) / len(hold)
    acc_learn = sum(1 for f, y, _r in hold if (sigmoid(sum(a * b for a, b in zip(w_hold, f))) >= .5) == (y == 1)) / len(hold)
    w = train(samples)
    out = {
        "updated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "days": DAYS, "nWin": n_win, "n": len(samples), "polyWin": len(poly),
        "w": [round(v, 5) for v in w],
        "holdoutBrierRaw": round(b_raw, 5),
        "holdoutBrierLearned": round(b_learn, 5),
        "accRaw": round(acc_raw, 4), "accLearned": round(acc_learn, 4),
        "features": ["bias","logit(rawP)","market-rawP","chartAdj","mom","flow","prevResult","tf","elapsed","logVol","hourSin","hourCos","zDist","logitXelapsed"],
    }
    old = None
    if os.path.exists(OUT):
        try: old = json.load(open(OUT))
        except Exception: pass
    if old and "accLearned" in old and max(abs(a - b) for a, b in zip(old.get("w", []), out["w"])) < 0.001:
        print("weights unchanged, skipping write"); return
    with open(OUT, "w") as fh: json.dump(out, fh, indent=1)
    print(json.dumps(out))

if __name__ == "__main__":
    main()
