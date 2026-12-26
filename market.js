// THESEUS • deterministic paper spot experiment. No network or order API.
// Price units: USD per SOL. Equity, P&L and costs: SOL at the opening mark.
(function (root) {
  'use strict';

  const RULES = Object.freeze({
    version: 'spot-paper-1',
    capital: 100, openingPosition: 50, minPosition: 10, maxPosition: 90,
    maxOrder: 0.2, participation: 0.01, feeBps: 5, slippageBps: 2,
    penetrationBps: 2, interval: 60000,
    rangeWeight: 0.2, minHalfBps: 8, maxHalfBps: 80
  });
  const MICRO = 1e6;
  const BPS = 10000;
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const priceOk = p => Number.isFinite(p) && p >= 0.0001 && p <= 800000;

  // Only the quote formula of aeyakovenko/percolator-match is reproduced.
  // The matcher would consume an oracle. Here the reference is the bar close.
  // Integer products remain below MAX_SAFE_INTEGER in the accepted range.
  function percolator(price) {
    if (!priceOk(price)) throw new RangeError('Outside SOL/USD price range');
    const ref = Math.round(price * MICRO);
    return {
      bid: Math.floor(ref * 9950 / BPS) / MICRO,
      ask: Math.ceil(ref * 10050 / BPS) / MICRO,
      halfBps: 50, skewBps: 0, signal: 0,
      reason: 'Fixed ±50 bp from reference'
    };
  }

  // Both adaptive books use the same pricing function. The control input is
  // exactly zero, including when the neural signal is strongly directional.
  function adaptive(price, inventory, range, signal) {
    const halfBps = clamp(6 + range * 0.25, RULES.minHalfBps, RULES.maxHalfBps);
    const position = (inventory - RULES.openingPosition) / 40;
    const skewBps = halfBps * (0.50 * signal - 0.35 * position);
    const bid = Math.floor(price * MICRO * (1 + (skewBps - halfBps) / BPS)) / MICRO;
    const ask = Math.ceil(price * MICRO * (1 + (skewBps + halfBps) / BPS)) / MICRO;
    const direction = Math.abs(skewBps) < 0.05 ? 'Balanced' :
      (skewBps > 0 ? 'Bid tilt' : 'Ask tilt');
    return {
      bid, ask, halfBps, skewBps, signal,
      reason: direction + ' · ' + halfBps.toFixed(1) + ' bp half-spread'
    };
  }

  function freshBook(id) {
    return {
      id, cash: 0, inventory: RULES.openingPosition, trades: 0, fees: 0,
      slippage: 0, peak: RULES.capital, drawdown: 0, quote: null
    };
  }

  // Model orders resting for one bar. Never infer the path of a candle from
  // its extremes: a cross of both sides voids the bar. A simple touch does
  // not guarantee a fill. Slippage is charged separately from limit price.
  function settle(book, bar, start, fills) {
    const q = book.quote;
    if (!q) return 'opening';
    if (bar.time - q.time !== RULES.interval) return 'gap';
    if (!bar.volume) return 'no-volume';
    const buy = bar.low < q.bid * (1 - RULES.penetrationBps / BPS);
    const sell = bar.high > q.ask * (1 + RULES.penetrationBps / BPS);
    if (buy && sell) return 'ambiguous';
    if (!buy && !sell) return 'resting';

    const price = buy ? q.bid : q.ask;
    const capacity = buy ? Math.min(
      RULES.maxPosition - book.inventory,
      book.cash / (price * (1 + (RULES.feeBps + RULES.slippageBps) / BPS))
    ) : book.inventory - RULES.minPosition;
    const size = Math.floor(1e9 * Math.min(
      RULES.maxOrder, RULES.participation * bar.volume, capacity
    )) / 1e9;
    if (size <= 0) return 'limited';
    const notional = size * price;
    const fee = notional * RULES.feeBps / BPS;
    const slip = notional * RULES.slippageBps / BPS;
    book.cash = Math.max(0, book.cash + (buy ? -notional : notional) - fee - slip);
    book.inventory += buy ? size : -size;
    book.fees += fee / start;
    book.slippage += slip / start;
    book.trades++;
    const side = buy ? 'buy' : 'sell';
    fills.push({
      id: book.id, time: bar.time, side, price, size, fee: fee / start,
      slippage: slip / start, quotedAt: q.time, signal: q.signal, reason: q.reason
    });
    return side;
  }

  class Market {
    static rules = RULES;
    static percolator = percolator;
    // Expose the exact pricing function used by step() for fixed-inventory tests.
    static adaptive = adaptive;
    constructor() {
      this.books = ['fly', 'percolator', 'control'].map(freshBook);
      this.start = null;
      this.time = null;
      this.close = null;
      this.range = 0;
    }

    step(bar, signal = 0) {
      if (!bar || !Number.isSafeInteger(bar.time) || bar.time < 0 ||
          (this.time !== null && bar.time <= this.time))
        throw new RangeError('Bars must use increasing Unix milliseconds');
      const {time, high, low, price, volume} = bar;
      if (![high, low, price].every(priceOk) || high < price || price < low ||
          !Number.isFinite(volume) || volume < 0)
        throw new RangeError('Invalid SOL/USD bar or SOL volume');
      if (!Number.isFinite(signal) || signal < -1 || signal > 1)
        throw new RangeError('Signal must be in [-1, 1]');
      if (this.start === null) {
        this.start = price;
        for (const book of this.books) book.cash = (RULES.capital - book.inventory) * price;
      }

      const fills = [];
      const prev = this.close ?? price;
      const trueRange = (Math.max(high, prev) - Math.min(low, prev)) / prev * BPS;
      this.range = this.close === null ? trueRange :
        this.range + RULES.rangeWeight * (trueRange - this.range);
      this.close = price;
      this.time = time;
      const holdPnl = RULES.openingPosition * (price - this.start) / this.start;
      const rows = this.books.map(book => {
        // Settle previous orders before allowing this bar to affect new quotes.
        const status = settle(book, bar, this.start, fills);
        const equity = (book.cash + book.inventory * price) / this.start;
        const pnl = equity - RULES.capital;
        book.peak = Math.max(book.peak, equity);
        book.drawdown = Math.max(book.drawdown, 100 * (book.peak - equity) / book.peak);
        book.quote = {
          time, ...(book.id === 'percolator' ? percolator(price) :
            adaptive(price, book.inventory, this.range, book.id === 'fly' ? signal : 0))
        };
        return {
          id: book.id, ...book.quote, status, pnl, equity, holdPnl, excess: pnl - holdPnl,
          drawdown: book.drawdown, inventory: book.inventory, cash: book.cash,
          trades: book.trades, fees: book.fees, slippage: book.slippage
        };
      });
      return {rows, fills};
    }
  }

  root.Market = Market;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Market;
    module.exports.Market = Market;
  }
})(globalThis);
