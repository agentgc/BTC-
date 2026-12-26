# Passed before delivery
- [x] 14 logic tests, including 5,000 random contests that never broke the floor
- [x] Python and JavaScript models match on 60 random cases
- [x] Backtest finds no edge in a fair simulated market (3 runs)
- [x] 21 Chrome checks with fake feeds: BUY stays visible, one bet, two tabs, reload, settlement, reset, estimated strike, outages, storage blocked, phone width

# For you to do after uploading (not verified)
- [ ] Open the old site first and Export CSV
- [ ] Upload everything, including `.github/workflows/learn.yml` and `test.yml`
- [ ] Actions > Wolf learning > Run workflow: finishes green and commits `weights.json` and `report.json`
- [ ] Site: all five chips turn green within about 15 seconds
- [ ] Price to beat, asks and countdown match the Polymarket page for both windows
- [ ] "Numbers" shows a fee rate of 0.05
- [ ] Track record shows "Last retrain" and holdout Brier for Raw, Learned and Market
- [ ] After about 15 hourly runs, "backtest" rows by edge band have full counts
- [ ] A paper bet settles with the same result as Polymarket
- [ ] iPhone Safari: smooth scrolling, contest form works
