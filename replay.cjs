'use strict';
// These are the browser modules as published. Run reads Brain and Market
// from globalThis, so load them in the same order as the page.
require('./brain.js');
const Market = require('./market.js');
const { Run } = require('./run.js');
const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');
const URL = 'https://theseus.fly/run-1.json';
const SHA256 = '3b33ab0b768f28da912825daad2414cdbd5f80742615b5e16a94ae21168aa843';

// The web host may append one line ending. Strip only that trailing LF or
// CRLF, then check every remaining byte before parsing the candles or graph.
function decode(bytes) {
  if (bytes.at(-1) === 10) bytes = bytes.subarray(0, bytes.at(-2) === 13 ? -2 : -1);
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (hash !== SHA256) throw Error('Run 01 SHA-256 mismatch. Received ' + hash);
  return JSON.parse(bytes.toString('utf8'));
}

async function load(file) {
  let stream;
  if (file) stream = createReadStream(file);
  else {
    const response = await fetch(URL, { redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw Error('Run 01 HTTP ' + response.status);
    stream = response.body;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > 65536) throw Error('Oversized Run 01 archive');
    chunks.push(chunk);
  }
  return decode(Buffer.concat(chunks));
}

// No archived result is used as input to the circuit, quoting or settlement.
function replay(data) {
  const run = new Run({ bars: data.bars, source: data.source }, data.graph);
  return run.seek(run.end);
}

function verify(run, expected) {
  if (run.rows.length !== expected.length) throw Error('Mismatch in strategy count');
  for (const [i, row] of run.rows.entries()) {
    const ref = expected[i];
    if (Object.keys(ref).length !== Object.keys(row).length) throw Error('Mismatch in result fields');
    for (const [key, value] of Object.entries(row)) {
      const target = ref[key];
      const numeric = typeof value === 'number' && !['time', 'trades'].includes(key);
      const ok = numeric ? Number.isFinite(target) && Math.abs(value - target) <= 1e-9 : value === target;
      if (!ok) throw Error('Mismatch in ' + row.id + '.' + key + ' (expected ' + target + ', got ' + value + ')');
    }
  }
}

// Hold the settled Fly book fixed. Change just its pending quote, then settle it
// against the next candle with the same fill, fee and slippage rules on both paths.
// Unlike the full-run Control, the muted branch starts with Fly's own inventory.
function probe(data, minute, customSignal) {
  if (!Number.isInteger(minute) || minute < 1 || minute > data.bars.length)
    throw Error('Choose a minute from 1 to ' + data.bars.length);
  if (customSignal !== undefined && (!Number.isFinite(customSignal) || Math.abs(customSignal) > 1))
    throw Error('Choose a signal between -1 and 1');
  const run = new Run({ bars: data.bars, source: data.source }, data.graph).seek(minute - 1);
  return probeAt(run, customSignal);
}

function probeAt(run, customSignal) {
  const minute = run.i + 1;
  const next = run.bars[minute];
  const inventory = run.rows[0].inventory, range = run.book.range;
  const branch = (label, signal) => {
    const quote = Market.adaptive(run.bar.price, inventory, range, signal);
    if (!next) return { label, quote, status: 'no next bar' };
    const books = run.book.books.map(book => ({ ...book, quote: { ...book.quote } }));
    books[0].quote = { time: run.bar.time, ...quote };
    const copy = Object.assign(new Market(), run.book, { books });
    // The second argument applies only to the new quote AFTER this settlement.
    const result = copy.step(next, 0);
    return { label, quote, status: result.rows[0].status, fill: result.fills.find(f => f.id === 'fly') };
  };
  const scenarios = [branch('Fly', run.snap.signal), branch('Muted', 0)];
  if (customSignal !== undefined) scenarios.push(branch('Custom', customSignal));
  return { minute, bar: run.bar, next, inventory, range, scenarios };
}

// Each counterfactual lasts one quote. A muted fill never feeds into the next test.
function sweep(data) {
  const run = new Run({ bars: data.bars, source: data.source }, data.graph);
  const changes = [];
  for (let i = 0; i < run.end; i++) {
    const { minute, scenarios: [fly, muted] } = probeAt(run.seek(i));
    const from = fly.fill?.side ?? 'none', to = muted.fill?.side ?? 'none';
    if (from !== to) changes.push({ minute, from, to });
  }
  return { tested: run.end, changes };
}

async function main(args) {
  const usage = 'node replay.cjs (--fetch | --file PATH) [--minute 1..359] [--signal -1..1]';
  if (!args.length || (args.length === 1 && args[0] === '--help')) {
    console.log(usage + '\nExample: node replay.cjs --fetch --minute 150 --signal 0.25' +
      '\n--fetch reads ' + URL + ' into memory. --file uses a local copy. Both check SHA-256.');
    return;
  }
  const mode = args.shift();
  const file = mode === '--file' ? args.shift() : undefined;
  if (mode !== '--fetch' && (mode !== '--file' || !file || file.startsWith('--'))) throw Error(usage);
  let minute = 150, signal;
  const seen = new Set();
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i], value = args[i + 1];
    if (seen.has(name) || !value || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) throw Error(usage);
    seen.add(name);
    if (name === '--minute') minute = Number(value);
    else if (name === '--signal') signal = Number(value);
    else throw Error(usage);
  }

  if (!Number.isInteger(minute) || minute < 1 || minute > 359 ||
      (signal !== undefined && Math.abs(signal) > 1)) throw Error(usage);
  const archive = await load(file);
  const run = replay(archive);
  verify(run, archive.rows);
  const example = probe(archive, minute, signal);
  const f = n => n.toFixed(6);
  const utc = ms => new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  console.log('THESEUS FLY   /   RUN 01   /   SIMULATION');
  console.log('PASS   ' + run.bars.length + ' Coinbase SOL/USD candles. All three final rows match.');
  console.log('Each strategy starts with ' + Market.rules.capital + ' SOL of value at the opening mark.');
  console.log('\nStrategy       Fills      Net P&L in SOL');
  for (const row of run.rows)
    console.log(row.id.padEnd(14), String(row.trades).padStart(5), f(row.pnl).padStart(16));
  console.log('Control uses a zero signal for the entire run. Its inventory evolves separately.');
  const { tested, changes } = sweep(archive);
  console.log('\nMute one quote at a time   /   ' + changes.length + ' of ' + tested + ' next-bar outcomes changed');
  for (const { minute, from, to } of changes)
    console.log('Minute ' + String(minute).padStart(3) + '   ' + from + ' -> ' + to);
  console.log('\nOne-quote test   /   minute ' + minute + '   /   ' + utc(example.bar.time));
  console.log('Fixed inputs   $' + example.bar.price + ' close, ' + f(example.inventory) +
    ' SOL inventory, ' + f(example.range) + ' bp range');
  if (example.next) console.log('Next candle    $' + example.next.low + ' low, $' + example.next.high + ' high');
  console.log('             Signal       Bid USD       Ask USD       Next bar');
  for (const { label, quote: q, status, fill } of example.scenarios) {
    const outcome = fill ? fill.side + ' ' + fill.size + ' SOL' : status;
    console.log(label.padEnd(8), f(q.signal).padStart(10), f(q.bid).padStart(13), f(q.ask).padStart(13), '     ' + outcome);
  }
  console.log('\nGraph credit: ' + archive.graph.credit + ' ' + archive.graph.licenseUrl);
}

module.exports = { replay, verify, probe, sweep, decode };
if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
