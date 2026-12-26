# Honest assessment (26 Dec 2026)
Based on the code in agentgc/BTC- at commit b74da09 and its 5,821 settled windows (4,366 five-minute, 1,455 fifteen-minute, 11 to 26 Dec).

## Is the edge real?
**There is no evidence that it is. Do not stake real money on it.**

| Test on real data | Result |
|---|---|
| Your learned model, on its own holdout | Brier 0.1172, accuracy 82.6% |
| Your raw model, same holdout | 0.1230, accuracy 82.7% |
| Polymarket's price alone, approximately the same windows | **0.1178** |
| Buying any side at 40-85c, 5m, after fee and 1c slippage | -3.8% per $ (95% range -4.9 to -2.8) |
| Same, 15m | -1.4% per $ (-3.0 to +0.3) |
| Buying 5-17c longshots, 5m | -20% per $ (-29 to -11) |
| Next 5m window repeats the last result | 49.2% (a coin flip) |

- The raw model is worse than the market price. The learned model roughly ties it, and it is fed the market price as an input.
- 82.6% accuracy is not skill. Most checks happen late, when the outcome is nearly decided. Market price accuracy is 92% with 60s left in a 5m window.
- When a model with no extra information disagrees with a fair price by 7+ points, the model is usually the one that is wrong. In a simulated fair market, 7+ point "edges" lost money in all three runs (small samples).
- Contests cannot settle this. Roughly 300 bets are needed to detect a true 7 point edge, and about 1,650 for 3 points.
- Not yet tested: the 7+ rule on real history. That needs Coinbase candles, which were unreachable from the build workspace. The first Actions runs do it.

## Broken (changed the results)
| # | Problem | How it was confirmed |
|---|---|---|
| 1 | The holdout was not "last 30% by time". All 5m rows came before all 15m rows, so about 98% of it was 15m, from the same days it trained on. 5m was almost never tested | Row counts |
| 2 | The learner trained on one formula and the page fed it another (settlement averaging was missing in training). In a worked example with 60s left, 80.6% became 87.8%: about 7 points of false confidence, the size of the whole buy threshold | Recalculated |
| 3 | The reported learned score was for a number the page never used (the page blended and capped it) | Code |
| 4 | Nothing compared the model with the market price, and new weights went live even if worse | Code |
| 5 | BUY showed for about 1 second, then its own paper bet flipped the card to DO NOT BUY | Reproduced |
| 6 | Two open tabs each placed the bet | Reproduced |
| 7 | `?allin=` fired again every window and ignored the loss limit and balance | Reproduced |
| 8 | Contest mode used a 0 point edge and a 20-88c band, not 7+/9+ and 40-85c, with no balance or floor | Code |
| 9 | Contest settings could be saved over normal settings | Reproduced |
| 10 | Reset ledger crashed the page until refresh | Reproduced |
| 11 | A bet waiting on settlement did not count as open | Code |
| 12 | Edge ignored slippage, and the trade Brier score skipped every early exit | Code |

## Cosmetic
Cards and charts rebuilt every second, blocking web font, wolf in several places, too much text, no error states.

## What was already right
Strikes and the 60-second average settlement. The previous window's final price matched the next strike in 5,815 of 5,815 cases. The fee formula is also right.

## Unverified
- **Live feeds.** All exchanges and Polymarket were blocked here. The page was tested in Chrome with fake feeds only.
- **The new Actions workflow** has not run on GitHub.
- **Fee 0.05** is Polymarket's documented rate for BTC 5m/15m, used in backtests. The live page reads each market's own rate.
- **Backtest prices** are trades, not order book quotes. Historic slippage of 1c is an assumption.
- **Last 60 seconds.** The rule allows buys down to 20s, but history is only checked down to 60s. The "No entries in last 90s" test covers this.
- **Exit rules** are carried over unchanged and were never validated. Each bet now also records what holding would have paid.
- **The feed is Polymarket's international order book.** The Polymarket US app may show other prices and fees.
- The settlement feed itself needs private credentials, so price now and projections use an average of three exchanges.
