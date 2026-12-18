# Tachyon DLMM

- **Dashboard** screens Meteora SOL pools on mainnet. Pick a pool or paste its address,
  preview the price range and deposit SOL. Check positions, claim fees, close a position
  or swap the proceeds back to SOL. Wallet tools can recover rent from empty accounts
  and optionally burn dust first.
- **Bot** runs the same screen and manages positions on a timer. It uses fixed rules
  and a local keypair. It needs no browser or language model.

**The bot trades real funds on mainnet. Start with `DRY_RUN=true` and a new wallet holding
only what you can afford to lose.** It checks every DLMM position owned by its signer,
including ones opened elsewhere. Run one instance per signer.

## Run locally

Use Node 22.18 or newer.

```sh
npm ci
npm test
npm run dev
```

Open http://localhost:5173 and save a Helius key under **Settings**. Choose **Screen pools**.
Connect a browser wallet that supports signing v0 transactions to make changes.
Use **Refresh positions** for the latest balances.

## Run the bot

From the same directory, copy the examples once.

```sh
cp .env.example .env
cp bot/config.example.json bot/config.json
```

In `.env`, set `KEYPAIR_PATH` to a Solana CLI keypair JSON file outside this project
and set `HELIUS_KEY`. Keep the keypair private. Leave `DRY_RUN=true` to log decisions
without sending transactions or alerts.

```sh
npm run bot
```

Edit `bot/config.json` and restart to change the rules. Missing settings use the example
values. Use `blockedMints` and `blockedDeployers` for addresses to skip. When the deployer
list is in use, tokens with an unknown creator are skipped too.

The bot writes progress to stdout and saves its position history and pause timer in
`bot/state.json`. Keep this file between runs. To enable live trading set `DRY_RUN=false`
and restart. Stop with Ctrl+C.

## Keys

[Helius](https://www.helius.dev/) serves chain data and sends transactions. The dashboard
keeps the key in local storage. **Reset** removes it. Pool and price requests go to
[Meteora](https://docs.meteora.ag/developer-guides/dlmm/api-reference/overview) and
[Jupiter](https://developers.jup.ag/). Position history lookups include the owner address.

To get alerts for deploys, closes, errors and pauses, set both `TELEGRAM_BOT_TOKEN` and
`TELEGRAM_CHAT_ID` in `.env`.

## How the bot decides

| Check | Default |
| --- | --- |
| Screen every 30 minutes | SOL pair, TVL $10,000 to $150,000, bin step 80 to 125 |
| Last 30 minutes | Volume at least $500, fees / active bin TVL at least 0.05% |
| Other token | Market cap $150,000 to $10 million, 500 or more holders, organic score at least 65 |
| Entry | Highest fee / active TVL in a new pool, up to 3 positions |
| Size | Keep 0.1 SOL, take 30% of the rest, floor 1 SOL, cap 50 SOL. Skip if short. |
| Range | Spot, active bin plus 69 below it. Also supports curve and bid-ask. |
| 1. Stop loss | PnL below -8% |
| 2. Take profit | PnL above 3% |
| 3. Out of range | At least 30 minutes since first seen outside |
| 4. Low fees | Older than 60 minutes and 24h fees / pool TVL below 7% |
| Claim | More than $5 in fees if no close rule matches |
| Pause entries | 3 losing closes in a row or 5 errors in 10 minutes. Resume after 60 minutes. |

Every 3 minutes the first matching close rule wins, even during a pause. A close removes
all liquidity, collects fees and closes the account. For SOL pairs the bot then asks Jupiter
to swap the other token received from the close. It leaves earlier balances alone.

## Costs and limits

- Each transaction costs SOL. New positions, bin arrays and token accounts can need rent.
  Each transaction is simulated for compute use. Set the price in micro-lamports per compute
  unit in `config.js` or the bot's `microLamportsPerCu`.
- The active TVL estimate uses token balances in the current bin and Meteora prices.
  The 5m screen uses the last complete five-minute interval. Some requests can hit rate limits.
- PnL estimates use Jupiter prices, deposits and claimed and pending fees. They exclude
  rent, network fees, rewards and swap costs. Missing prices or history can leave PnL
  unknown. Changes made elsewhere can make saved amounts stale.
- A close and a swap are separate transactions. Swap tolerance is 0.5%. A failed swap
  can leave tokens behind. Check balances and transaction history before retrying.
- Wallet tools support both token programs. Review the amounts before signing. Burning
  is permanent. Dust defaults to less than $0.05. Unpriced balances are skipped.

## Deploy

Run `npm run build` and publish only `dist/` on a static HTTPS host. Any key placed in
browser config is public. Keep `.env`, keypairs and bot files off the site.
