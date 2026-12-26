'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { decode, replay, verify, probe, sweep } = require('./replay.cjs');

// Invented four-cell graph and seven candles. No archived graph or prices.
const input = {
  source: 'Synthetic',
  graph: {
    nodes: ['A', 'B', 'C', 'D'].map(name => ({ name, group: 'test' })),
    edges: [[0, 2, 0.8], [1, 3, 0.8]]
  },
  bars: [
    [100, 100, 100], [101, 101, 100.95], [101, 101.15, 100.85],
    [100, 101, 99.9], [100, 100.1, 99.8], [99, 99.1, 98.8], [101, 101.2, 100.9]
  ].map(([price, high, low], i) => ({ time: i * 60000, price, high, low, volume: 100 }))
};

test('all books settle deterministically without consulting expected results', () => {
  const run = replay(input);
  assert.deepEqual(run.rows.map(r => [r.id, r.trades, r.pnl.toFixed(8)]), [
    ['fly', 5, '0.49638510'], ['percolator', 4, '0.49944001'], ['control', 5, '0.49870099']
  ]);
  const expected = structuredClone(run.rows);
  verify(run, expected);
  expected[0].pnl += 0.1;
  assert.throws(() => verify(run, expected), /Mismatch in fly.pnl/);
  assert.deepEqual(replay({ ...input, rows: expected }).rows, run.rows);
  run.seek(0).seek(run.end);
  assert.deepEqual(run.rows, replay(input).rows);
});

test('the same inventory can produce three different next-bar outcomes', () => {
  const { inventory, scenarios } = probe(input, 2, -1);
  assert.equal(inventory, 49.8);
  assert.deepEqual(scenarios.map(s => s.status), ['buy', 'ambiguous', 'sell']);
  const [fly, muted, custom] = scenarios;
  assert.ok(fly.quote.bid > muted.quote.bid && muted.quote.bid > custom.quote.bid);
  assert.equal(fly.quote.halfBps, muted.quote.halfBps);
  assert.equal(muted.quote.halfBps, custom.quote.halfBps);
  assert.equal(muted.fill, undefined);
});

test('each Fly branch matches the continuous book, zero signal matches Muted', () => {
  const run = replay(input);
  for (let minute = 1; minute < input.bars.length; minute++) {
    const { bar, scenarios: [fly, muted, zero] } = probe(input, minute, 0);
    const fill = run.fills.find(f => f.id === 'fly' && f.quotedAt === bar.time);
    assert.deepEqual(fly.fill, fill);
    assert.deepEqual(zero.quote, muted.quote);
    assert.deepEqual(zero.fill, muted.fill);
  }
  assert.equal(probe(input, 7).scenarios[0].status, 'no next bar');
});

test('a sweep matches independent one-quote tests and skips the final candle', () => {
  const expected = [];
  for (let minute = 1; minute < input.bars.length; minute++) {
    const [from, to] = probe(input, minute).scenarios.map(s => s.fill?.side ?? 'none');
    if (from !== to) expected.push({ minute, from, to });
  }
  assert.ok(expected.some(x => x.minute === 2 && x.from === 'buy' && x.to === 'none'));
  assert.deepEqual(sweep(input), { tested: 6, changes: expected });
  assert.deepEqual(sweep({ ...input, bars: input.bars.slice(0, 1) }), { tested: 0, changes: [] });
});

test('a later candle cannot change a historical quote', () => {
  const changed = structuredClone(input);
  changed.bars[2].low = 90;
  changed.bars[2].high = 105;
  const fly = data => probe(data, 2).scenarios[0];
  assert.deepEqual(fly(changed).quote, fly(input).quote);
  assert.equal(fly(changed).status, 'ambiguous');
});

test('rejects unpinned archives and invalid probes', () => {
  assert.throws(() => decode(Buffer.from(JSON.stringify(input))), /SHA-256 mismatch/);
  for (const n of [0, 1.5, 8]) assert.throws(() => probe(input, n), /minute/);
  for (const s of [NaN, -2, Infinity]) assert.throws(() => probe(input, 1, s), /signal/);
});
