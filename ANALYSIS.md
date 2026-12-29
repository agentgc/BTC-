# Honest assessment (28 Dec 2026)
**There is no proven edge. Do not stake real money on this.** The page shows the current numbers; these are from the 09:15 UTC report on 28 December.

| Test | Result |
|---|---|
| Learned model against Polymarket's price, 9,518 windows | A tie. Brier gap +0.00026, range -0.00025 to +0.00077 |
| Paper buy rule, 1,077 backtested bets | -0.04% per $, range -3.7% to +3.7% |
| Same rule, 10+ points of edge only, 496 bets | +2.8%, range -2.9% to +8.6% |

## Limits
- Backtest and record prices are the last trade at that moment, not order book quotes. 1 cent of slippage is an assumption.
- Several rules were tested, so one looking good can be luck.
- The hourly market is new. It gets graded calls but no paper bets until it has its own proof.
- GitHub can start a job late or skip one. The next run grades what was missed, with the weights that were live at the time.
- The exit rules have never been validated.

## Tried for 4.2.0 and rejected
Seven ways to beat the market's price, each scored only on later windows (39,912 checkpoints, 5m and 15m): recalibrating it, its recent direction, the 5m and 15m markets checked against each other, Bitcoin's recent moves, all of these together, a tree model, and that tree model averaged with the market. None was more accurate than the market. The tree models were clearly worse.
