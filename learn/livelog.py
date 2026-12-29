"""The always-on record. Runs every hour on GitHub, whether or not anyone has the page open.

Each settled window is scored with the newest weights that were already saved in this repo BEFORE that call was due,
so the model could not have seen the answer. One call per window, at the same moment the page makes its own:
2:00 left (5m), 4:00 left (15m), 15:00 left (hourly). Every update is a public git commit.
Prices are rebuilt from 1-minute candles and the last Polymarket trade at that moment, not a screen recording.
"""
import json, os
from datetime import datetime, timezone
import train as T

FILE, AT, KEEP = T.P("learn", "live.json"), {300: 120, 900: 240, 3600: 900}, 45 * 86400
MARKS, PATH_KEEP = {300: (240, 60), 900: (720, 60), 3600: (2700, 120)}, 14 * 86400  # the start call and the end call, seconds left. Same as js/core.js
day = lambda s: datetime.fromtimestamp(s, timezone.utc).strftime("%Y-%m-%d")

stamp = lambda W: int(datetime.fromisoformat(W["updated"].replace("Z", "+00:00")).timestamp())
KEYS = ("updated", "w", "anchor", "call", "useLearned", "trust", "hour")

def remember(L, W):
    """keep the last two days of published weights, so a late or skipped run still grades with what was live at the time"""
    if not W or W.get("synthetic") or W.get("schema") != 3: return
    M = L.setdefault("models", [])
    if all(m["updated"] != W["updated"] for m in M): M.append({k: W[k] for k in KEYS if k in W}); M.sort(key=lambda m: m["updated"]); del M[:-48]

def model_at(L, tf, t):
    """the newest weights that were already saved at time t"""
    return next((m for m in reversed(L.get("models", [])) if stamp(m) <= t and (tf != 3600 or m.get("hour"))), None)

def predict(W, s):
    w = W["hour"] if s["tf"] == 3600 else W
    p = {"live": T.p_live(w["w"], s["r"], s["mkt"], s["tf"]), "anchor": T.p_anchor(w["anchor"], s["r"], s["mkt"], s["tf"], w.get("trust", 1))}
    return p["live" if w.get("call") != "anchor" else "anchor"] if w.get("useLearned") or w.get("call") == "anchor" else s["r"]["raw"]

def trust(t):
    """How far the shown call may move from the market's price. Half way, until 300+ graded calls show that moving helps."""
    return 1 if t["n"] >= 300 and t["gap"][2] < 0 else .5

def load():
    if not os.path.exists(FILE): return {"since": None, "rows": [], "days": {}, "models": []}
    return json.load(open(FILE))  # a damaged record stops the run instead of quietly starting over

def record(L, W, samples):
    """rows: [tf, start, result 0/1, our P(Up), market P(Up)]"""
    remember(L, W); have = {(r[0], r[1]) for r in L["rows"]}; new = 0
    for s in samples:
        if s["left"] != AT[s["tf"]] or (s["tf"], s["start"]) in have: continue
        M = model_at(L, s["tf"], s["start"] + s["tf"] - s["left"])
        if not M: continue
        p, m, y = round(predict(M, s), 4), round(s["mkt"], 4), s["y"]; L["rows"].append([s["tf"], s["start"], y, p, m]); have.add((s["tf"], s["start"])); new += 1
        d = L["days"].setdefault(day(s["start"]), {}).setdefault(str(s["tf"]), [0, 0, 0, 0, 0])  # n, our Brier sum, market Brier sum, our hits, market hits
        for i, v in enumerate((1, (p - y) ** 2, (m - y) ** 2, int((p >= .5) == bool(y)), int((m >= .5) == bool(y)))): d[i] = round(d[i] + v, 6)
    if L["rows"]:
        L["rows"].sort(key=lambda r: (r[1], r[0])); L["since"] = L["since"] or L["rows"][0][1]; last = L["rows"][-1][1]; L["rows"] = [r for r in L["rows"] if r[1] >= last - KEEP]
    return new

def record_path(L, samples):
    """Start call against end call. rows: [tf, start, result, start P(Up), market then, end P(Up), market then, price to beat, final price]
    Each call uses the weights that were already saved at that moment."""
    P = L.setdefault("path", []); have = {(r[0], r[1]) for r in P}; at = {(s["tf"], s["start"], s["left"]): s for s in samples}; new = 0
    for (tf, start, left), a in at.items():
        if left != MARKS[tf][0] or (tf, start) in have: continue
        b = at.get((tf, start, MARKS[tf][1])); Ma, Mb = (model_at(L, tf, start + tf - k) for k in MARKS[tf])
        if not b or not Ma or not Mb: continue
        P.append([tf, start, a["y"], round(predict(Ma, a), 4), round(a["mkt"], 4), round(predict(Mb, b), 4), round(b["mkt"], 4), *(None if a.get(k) is None else round(a[k], 2) for k in ("K", "final"))]); new += 1
    if P: P.sort(key=lambda r: (r[1], r[0])); L["path"] = [r for r in P if r[1] >= P[-1][1] - PATH_KEEP]
    return new

def path_tot(R):
    n = len(R)
    if not n: return {"n": 0}
    hit = lambda r, i: (r[i] >= .5) == bool(r[2]); flips = [r for r in R if (r[3] >= .5) != (r[5] >= .5)]
    return {"n": n, "start": round(sum(hit(r, 3) for r in R) / n, 4), "end": round(sum(hit(r, 5) for r in R) / n, 4),
            "startMkt": round(sum(hit(r, 4) for r in R) / n, 4), "endMkt": round(sum(hit(r, 6) for r in R) / n, 4),
            "flips": len(flips), "flipsRight": sum(hit(r, 5) for r in flips)}

def tot(rows):
    n = len(rows)
    if not n: return {"n": 0}
    b = lambda i: sum((r[i] - r[2]) ** 2 for r in rows) / n; h = lambda i: sum((r[i] >= .5) == bool(r[2]) for r in rows) / n
    return {"n": n, "ours": round(b(3), 5), "market": round(b(4), 5), "acc": round(h(3), 4), "acc_market": round(h(4), 4),
            "gap": T.cl_mean([(r[1], (r[3] - r[2]) ** 2 - (r[4] - r[2]) ** 2, 1) for r in rows])}

def summary(L, now):
    R = L["rows"]; bins = []
    for lo in (.5, .6, .7, .8, .9):
        b = [r for r in R if lo <= max(r[3], 1 - r[3]) < lo + .1 + (lo == .9)]
        if b: bins.append({"lo": lo, "n": len(b), "said": round(sum(max(r[3], 1 - r[3]) for r in b) / len(b), 3), "hit": round(sum((r[3] >= .5) == bool(r[2]) for r in b) / len(b), 3)})
    days = [{"d": d, "n": sum(v[0] for v in x.values()), "acc": round(sum(v[3] for v in x.values()) / sum(v[0] for v in x.values()), 4), "acc_market": round(sum(v[4] for v in x.values()) / sum(v[0] for v in x.values()), 4)} for d, x in sorted(L["days"].items())[-30:]]
    recent = [r for r in R if r[1] >= now - 86400]
    return {"since": L["since"], "all": tot(R), "byTf": {str(tf): tot([r for r in R if r[0] == tf]) for tf in AT}, "last24": {str(tf): sum(r[0] == tf for r in recent) for tf in AT},
            "possible24": {str(tf): 86400 // tf for tf in AT}, "calibration": bins, "days": days, "latest": R[-12:][::-1],
            "path": {"byTf": {str(tf): path_tot([r for r in L.get("path", []) if r[0] == tf]) for tf in AT}, "latest": [r for tf in AT for r in [x for x in L.get("path", []) if x[0] == tf][-12:][::-1]]}}

def save(L): json.dump(L, open(FILE, "w"), separators=(",", ":"))
