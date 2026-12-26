# BTC 5M / 15M Predictor
Static GitHub Pages site plus an hourly GitHub Actions retrain. Paper bets only. No keys, no wallet, no auto-trading.

- `index.html`, `style.css`, `wolf.svg`, `js/app.js`: the page
- `js/core.js`: model, buy rule, guardrails, statistics
- `rules.json`: the only place buy rules and rule tests live. Bump `version` whenever a rule changes so old and new results never mix.
- `js/original.js`, `original.json`: the pre-v3 model, shadow only, weights frozen. Do not edit.
- `learn/train.py`: retrain and backtest. Writes `weights.json` and `report.json`

**Install:** upload these files over the repo, including the hidden `.github` folder. Leave `weights.json`, `report.json` and `learn/poly_cache.json` alone: the hourly job owns them. Then Actions > "Wolf learning" > Run workflow.
**Changing a buy rule:** add it to `variants` in `rules.json` and bump `version`. Once the site marks it "ready to review", copy it into `live`, bump `version` again, and set `"adopted": {"id": "...", "n": 0, "roi": [0, 0, 0]}` with the live numbers shown for that test, as decimals (return, low, high). Anything else turns bets off.
**Test:** `node --test tests/*.mjs`, `python3 tests/null_world.py`, `python3 tests/old_trainer_parity.py`, `python3 tests/browser_test.py`

See ANALYSIS.md, CHANGELOG.md, TEST-CHECKLIST.md.
