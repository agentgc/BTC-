# Honest assessment (26 Dec 2026, version 3.1.0)
**There is still no evidence of an edge. Do not stake real money on this.**

## What v3's first real backtest says (your report.json, 22:44 UTC)
| Test | Result |
|---|---|
| Learned model, Brier | 0.1297 over 4,797 windows |
| Polymarket's own price, same windows | **0.1292** (gap +0.0005, range -0.0003 to +0.0013: a tie) |
| Live 7+ rule | 111 bets, won 65.8%, needed 75.3%: **-12.7% per $ (range -23.7 to -1.7)** |
| The other six rule tests | all lose money too, -4% to -19% |

The range for the live rule is entirely below zero. On this data, your BUY signal has been a losing signal. That is still only 111 bets.

## Is the original better?
**Not known yet.** Its score needs Coinbase candles, which this workspace cannot reach. The first hourly run after upload fills it in. Two reasons not to expect a win:
- Its old "0.1172" score came from a test that was about 98% 15-minute windows from days it had trained on.
- In a simulated market with fair prices, it scored worse than both Learned and Market. That is a simulation, not your data.

If the original beats Learned but not Market, it still does not justify a bet.

## How exact is the shadow?
- **On the page:** the same maths. The real old page code was run beside the port on 120 random moments and matched to within a billionth.
- **Its inputs** come from v3's feeds: v3 uses Kraken's midpoint instead of last trade, a price counts as fresh for 2.5 seconds instead of 2, and estimated strikes use v3's method.
- **In the hourly job:** an approximation from 1-minute candles. It has no order flow, 30-second momentum is taken from the 60-second move, and volatility comes from candles. Windows with missing trades or candles are skipped.
- **"Backtest" row:** the old recipe refit only on earlier windows. The frozen weights cannot be scored fairly on days they trained on.
- **"Since v3" row:** the frozen original on windows after its last retrain. This is the cleanest test. It starts small and covers up to about 25 days.
- **Frozen vs learning:** the original no longer retrains, while Learned does every hour. If Learned pulls ahead over weeks, some of that is freshness.
- **On your device,** a call is missed if the page is closed or asleep at the checkpoint. The hourly job covers most of those windows.

## What the locks do not do
They stop mistakes, not you. Anyone who can edit the repo can edit the locks. Contest floors hold for paper bets only.

## Not verified
- 3.1.0 has not run on GitHub or against live feeds. Exchanges and Polymarket are blocked here, so Chrome tests used fake feeds.
- Backtest prices are trades, not order book quotes, and 1c slippage is an assumption.
- History is checked down to 60 seconds left. The rule allows buys down to 20.
- The exit rules have never been validated.
