# drift-gate-options-week

[![make.fun · predicted-options-all-week-01](https://make.fun/badge/predicted-options-all-week-01.svg)](https://make.fun/bounty/predicted-options-all-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)
[![rank](https://make.fun/badge/predicted-options-all-week-01/Andri172/drift-gate-options-week/rank.svg)](https://make.fun/bounty/predicted-options-all-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)
[![reward](https://make.fun/badge/predicted-options-all-week-01/Andri172/drift-gate-options-week/reward.svg)](https://make.fun/bounty/predicted-options-all-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)

Live options paper-trading bot for the predicted.gg week race (make.fun
predicted-options-all-week-01). EMA trend filter on the Deribit BTC index
holds one near-ATM BTC_USDC option (call up, put down, 29JAN27 expiry)
sized to about 1% of equity in premium; a tiny ETH option round-trip leg
guarantees at least 10 window fills; one SPY listed call is traded inside
a regular NYSE session. Only contracts with a quoted spread of at most
4.5% of mid are touched, everything flattens before the deadline, and
every order is tagged `mf1.<commit8>.<n>`. Entrypoint `main.py` copies
`PREDICTED.json` to `/output/PREDICTED.json`. Bot: `node/bot.mjs`
(Node 22, no dependencies). API key via local config file, never committed.

## Run it

```sh
COMMIT8=<commit8> node node/bot.mjs
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=tv86zvxh&utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)</sub>
