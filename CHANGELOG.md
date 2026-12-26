# 3.0.0
**Honesty panel:** settled bets, win rate against break-even, results by edge band with ranges, Brier raw/learned/market, last retrain and late warning, estimated-strike warning and average miss, sample size on every row.

**Learning:** holdout is now truly forward in time for both timeframes. Page and trainer share one formula, checked by test. Learned weights are used only if they beat the raw model. Market price is the benchmark. History 14 to 30 days. Dropped inputs: previous result, hour of day, order flow (never testable). Browser-side learner removed.

**Edge:** now includes order book depth and 1c slippage as well as the fee, so expect fewer BUYs. 7+, 9+ and 40-85c are unchanged and now fixed in `rules.json`.

**Rule tests:** seven rules logged silently side by side, live and in backtest, including an always-buy-the-favorite control. Nothing is promoted automatically.

**Contests:** one bet open until paid, one-time bet tied to a single window and used up in the same save, balance floor, target, time limit, optional throttle (half stakes at 20% down, quarter at 40%), safe across tabs and reloads. Contests now use the normal buy rules. A one-time bet skips the edge test but nothing else.

**Page:** cards built once, no web fonts, loading and error states, wolf badge upper right only, less text, content security policy.

**Removed:** `?contest=1`, `?allin=down`, `?allin=cheap`, the loss-lock reset button (it now clears at midnight Central), the minimum-edge setting, the combined-exposure setting.

**Your old bets** stay in the browser, included in "Backup all", but are not counted because the rules differed.
