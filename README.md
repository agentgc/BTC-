# Wolf's BTC Predictor
Static GitHub Pages site plus an hourly GitHub Actions job. Covers the 5-minute, 15-minute and hourly Bitcoin Up or Down markets. Paper bets only. No keys, no wallet, no auto-trading.

- `index.html`, `style.css`, `wolf.svg`, `js/app.js`: the page
- `js/core.js`: model, buy rule, guardrails, statistics
- `rules.json`: the only place buy rules and rule tests live. Bump `version` whenever a rule changes so old and new results never mix.
- `learn/train.py`: hourly retrain and backtest for 5m and 15m
- `learn/hour.py`: the hourly market. Its own data, its own weights and its own proof
- `learn/livelog.py` and `learn/live.json`: the 24/7 record. Grades every settled window, plus its start call and end call, with weights saved before each call was due
- `original.json`: the pre-v3 weights, kept only as a yardstick inside the trainer

**The job owns** `weights.json`, `report.json` and everything `.json` in `learn/`. Never edit or overwrite those. Deleting `learn/live.json` erases the track record.
**Changing a buy rule:** add it to `variants` in `rules.json` and bump `version`. Once the test passes the bar, copy it into `live`, bump `version` again, and set `"adopted": {"id": "...", "n": 0, "roi": [0, 0, 0]}` with the numbers shown for that test, as decimals. Anything else turns bets off.
**Test:** `node --test tests/*.mjs`, `python3 tests/null_world.py`, `python3 tests/record_test.py`, `python3 tests/browser_test.py`
