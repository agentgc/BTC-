# BTC 5M / 15M Predictor
Static GitHub Pages site plus an hourly GitHub Actions retrain. Paper bets only. No keys, no wallet, no auto-trading.

- `index.html`, `style.css`, `wolf.svg`, `js/app.js`: the page
- `js/core.js`: model, buy rule, guardrails, statistics
- `rules.json`: the only place buy rules and rule tests live. Bump `version` whenever a rule changes so old and new results never mix.
- `learn/train.py`: retrain and backtest. Writes `weights.json` and `report.json`

**Install:** replace the repo's files with these, including the hidden `.github` folder. Then Actions > "Wolf learning" > Run workflow.
**Test:** `node --test tests/*.mjs`, `python3 tests/null_world.py`, `python3 tests/browser_test.py`

See ANALYSIS.md, CHANGELOG.md, TEST-CHECKLIST.md.
