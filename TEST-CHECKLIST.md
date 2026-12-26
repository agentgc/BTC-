# Passed before delivery
- [x] 21 logic tests, including 5,000 random contests that never broke the floor
- [x] Original matches the real old page code on 120 random moments
- [x] Original's training rows match the real old trainer on 1,628 rows
- [x] Page and hourly job use the same original formula
- [x] Backtest finds no model edge in a fair simulated market
- [x] 30 Chrome checks with fake feeds, including: an original that wants a BUY places no bet, a broken original file does not stop the page, an edited buy rule turns bets off

# For you after uploading (not verified)
- [ ] On the site first: Backup all
- [ ] Upload everything in the zip over the repo, including the hidden `.github` folder. Leave `weights.json`, `report.json` and `learn/poly_cache.json` as they are
- [ ] Actions > Tests is green
- [ ] Actions > Wolf learning > Run workflow is green
- [ ] Track record: the Backtest row shows an Original score
- [ ] "Since v3" shows a window count that grows each hour
- [ ] Numbers on a card shows "Original pre-v3 (shadow)" with a percentage
- [ ] Keep the page open past 2:00 left in a 5m window: "Original on this device" goes up by one, and is graded after the window settles
- [ ] Your old paper bets and any contest are still there
- [ ] Price to beat, asks and countdown match Polymarket
