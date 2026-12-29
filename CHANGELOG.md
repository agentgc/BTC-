# 4.2.0: start vs end, smoother chart
- **Start call vs end call:** each window locks a call near the start (4:00, 12:00 or 45:00 left) and near the end (1:00, 1:00 or 2:00 left), then shows both beside the result. The hourly job keeps the same record 24/7, using only weights saved before each call.
- **Shown odds stay closer to the market:** half as far from it as before, because straying further scored worse on the live record. Goes back to full only if 300+ graded calls show it helps. The paper buy rule is unchanged.
- **Chart:** moves continuously instead of once a second, keeps a steady time scale, and marks the start call.
- **Fixed:** open sections no longer snap shut when the page updates.

# 4.1.0: hourly market fixed
- Polymarket renamed the hourly market and moved it from Binance to Chainlink's 60-second average in November 2026. The page and the job now use the same source and maths for all three markets.
- Empty gauges no longer look like a Down call while prices load.

# 4.0.0: always on, plus the hourly market
- **24/7 record:** an hourly GitHub job grades one call per window in all three markets, with no page open, using only weights saved before that call was due. Kept in `learn/live.json`.
- **Hourly market:** own data, weights and proof. Graded only, no paper bets yet.
- **The call shown** is now whichever model version has been more accurate on unseen windows. The buy rule is unchanged (`rules.json` 3.1.0).
- **Cleaner page:** one market at a time on phones, one plain answer on accuracy and one on money. The pre-v3 model is off the page.
- **Fixed:** the Tests job was failing because of a missing file, and the contest panel could show a bigger stake than the cap allows.

# 3.1.0: the original runs in shadow
**Original model:** the pre-v3 model (commit b74da09) is back as `js/original.js`, with its weights frozen in `original.json` at the last pre-v3 retrain (26 Dec 2026, 20:47 UTC). It makes one graded call per window, at 2:00 left (5m) and 4:00 left (15m), the same second as Learned and Market. It never places a bet.

**Graded in two places:** on your device while the page is open, and in the hourly Action for settled windows even when it is closed.

**Honesty panel:** Original vs Learned vs Market with Brier, accuracy and window counts, plus the gap between each pair with 95% ranges. Gaps say "too few" under 300 windows. The raw v3 model moved into the details section.

**Locks:**
- A bet that does not come from the live model is refused by the ledger itself.
- If the buy rule in `rules.json` is edited without a matching shadow test that passed (300+ windows, range above zero), the page places no bets and says why.
- "Ready to review" is stricter: it now allows for 8 rules being tested at once.

**Rule tests:** added "Original pre-v3 model and rule". **Fixed:** "Old edge math" was charged less slippage than the other tests, which flattered it. All tests now pay the same cost. Live rule-test counts restart because the version changed. Your paper bets and contests carry over.

**Unchanged:** 7+, 9+, 40-85c, exits, contests, the learned model and its training.

# 3.0.0
**Honesty panel:** settled bets, win rate against break-even, results by edge band with ranges, Brier raw/learned/market, last retrain and late warning, estimated-strike warning and average miss, sample size on every row.

**Learning:** holdout is now truly forward in time for both timeframes. Page and trainer share one formula, checked by test. Learned weights are used only if they beat the raw model. Market price is the benchmark. History 14 to 30 days. Dropped inputs: previous result, hour of day, order flow (never testable). Browser-side learner removed.

**Edge:** now includes order book depth and 1c slippage as well as the fee, so expect fewer BUYs. 7+, 9+ and 40-85c are unchanged and now fixed in `rules.json`.

**Rule tests:** seven rules logged silently side by side, live and in backtest, including an always-buy-the-favorite control. Nothing is promoted automatically.

**Contests:** one bet open until paid, one-time bet tied to a single window and used up in the same save, balance floor, target, time limit, optional throttle (half stakes at 20% down, quarter at 40%), safe across tabs and reloads. Contests now use the normal buy rules. A one-time bet skips the edge test but nothing else.

**Page:** cards built once, no web fonts, loading and error states, wolf badge upper right only, less text, content security policy.

**Removed:** `?contest=1`, `?allin=down`, `?allin=cheap`, the loss-lock reset button (it now clears at midnight Central), the minimum-edge setting, the combined-exposure setting.

**Your old bets** stay in the browser, included in "Backup all", but are not counted because the rules differed.
