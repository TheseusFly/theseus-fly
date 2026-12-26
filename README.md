# Theseus Fly

[Experiment](https://theseus.fly/) · [Order receipt](https://theseus.fly/verify.html) · [Maker](https://theseus.fly/maker.html#pnl) · [MIT License](LICENSE)

**What happens to a quote when you mute the fly?** Run a 20-cell circuit on recorded SOL/USD candles. Hold price, recent range and inventory fixed. Change the neural signal for one quote and compare both prices.

## Try it

Use Node.js 18 or newer. No packages, API key or wallet required. Clone the repo or download its ZIP, then open a terminal in the project directory.

```sh
node --test replay.test.cjs verify-order.test.cjs
node replay.cjs --fetch --minute 150
```

The tests run offline. The second command reads [Run 01](https://theseus.fly/run-1.json) into memory, checks its SHA-256 digest against [replay.cjs](replay.cjs), then replays 359 Coinbase candles.

### Replay offline

Save [run-1.json](https://theseus.fly/run-1.json) next to `replay.cjs` once. You can also download it from the terminal.

```sh
curl -fsSLo run-1.json https://theseus.fly/run-1.json
```

In Windows PowerShell use `curl.exe`. Once the file is saved, disconnect and run

```sh
node replay.cjs --file run-1.json --minute 150 --signal 0.25
```

The replay mutes the signal for one quote at a time, starting each comparison with the same inventory, price and range. It reports every minute where the modeled outcome changes between buy, sell and no fill. **9 of 358** comparisons changed in Run 01. Only minute 150 switched sides. The last candle has no successor.

### Minute 150

The close was 60.57 USD, inventory was 51.6 SOL and the next candle ranged from 60.48 to 60.64 USD. Changing only the signal gives three different pairs of target prices.

| Signal | Bid (USD) | Ask (USD) | Modeled fill on next candle |
| --- | ---: | ---: | --- |
| Fly −0.625470 | 60.470606 | 60.620439 | Sell 0.2 SOL |
| Muted 0 | 60.494035 | 60.643868 | Buy 0.2 SOL |
| Custom +0.25 | 60.503399 | 60.653232 | Buy 0.2 SOL |

Try another minute from 1 to 359 and any signal from −1 to +1. The full-run control uses zero throughout, so its inventory can drift away from the fly's.

## Follow the calculation

[brain.js](brain.js) runs 12 leaky integrate-and-fire ticks per candle. The circuit uses measured connections between 20 fruit fly neurons. Market inputs, dynamics and readout weights are modeled. Each elapsed day shifts another 1% of the response weight to learned predictions over 100 days. [run.js](run.js) advances the experiment clock.

[market.js](market.js) uses the signal `s`, recent range `R` in basis points, normalized inventory `q` and reference price `P`.

```text
q    = (inventory − 50) / 40
b    = clamp(6 + R / 4, 8, 80)
k    = b × (0.50 × s − 0.35 × q)
bid  = P × (1 + (k − b) / 10000)
ask  = P × (1 + (k + b) / 10000)
```

The range determines the half-spread `b`. The signal and inventory shift the center by `k` basis points. The bid rounds down and the ask rounds up to the nearest microdollar. The replay uses modeled fees, slippage and fills. Its results describe this archive only.

## Check a Solana order

```sh
node verify-order.cjs
```

This separate read-only check fetches [the finalized transaction](https://solscan.io/tx/4TAhdS2C25iZvuxQE5SxK7mCfq3YKdKGYgxFG9qkMvnTg4BFTw61pnzUemVZYW5J3Q6ju6YWkrupHrr8TzfF3hhh) for Manifest SOL/USDC ask **#279827**. The expected placement is **0.02 SOL at 60.006 USDC per SOL** in slot **486145049**.

If public RPC history is unavailable, save [the receipt](https://theseus.fly/order-receipt.php) as `transaction.json` and pass it to the decoder via standard input.

```sh
node verify-order.cjs --stdin < transaction.json
```

The receipt establishes the order parameters reported by the RPC. It cannot establish a fill, profit or which model produced the price. An offline check only validates the supplied JSON. This repository contains the public model and decoder. It has no trading keys, signing service or live execution process.

## Data and attribution

The [neuPrint tutorial](https://connectome-neuprint.github.io/neuprint-python/docs/notebooks/QueryTutorial.html#connection-matrix) supplies the Delta → PEN submatrix, adapted from the hemibrain dataset by Janelia FlyEM and Google, [Scheffer et al. (2020)](https://doi.org/10.7554/eLife.57443), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The input archive is hosted separately and includes the attribution. The fixed-spread baseline implements the quote formula from [percolator-match](https://github.com/aeyakovenko/percolator-match). The code license covers the project source only. Data and third-party materials retain their own terms.
