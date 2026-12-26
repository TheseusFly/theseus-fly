// THESEUS FLY   /   Manifest SOL/USDC   /   order #279827
// Node 18+   node verify-order.cjs
// Offline    node verify-order.cjs --stdin < transaction.json
// One read-only getTransaction call to Solana mainnet. No packages or wallet.
// Trust boundary: the RPC supplies finality and signer flags. An offline JSON
// file only demonstrates consistency of that file, not its authenticity.
(function (root) {
'use strict';
const RPC = 'https://api.mainnet-beta.solana.com';
const SIG = '4TAhdS2C25iZvuxQE5SxK7mCfq3YKdKGYgxFG9qkMvnTg4BFTw61pnzUemVZYW5J3Q6ju6YWkrupHrr8TzfF3hhh';
const PAYER = '8e9rAiBKaYUfXvffZGuWbHGvek9yApEpK55M2zAPVqTv';
const MARKET = '8QU9cvt6o1XdGywaF12svtdQYaaLXUo7ubJmmnBX5gyJ';
const PROGRAM = 'MNFSTqtC93rEfYHB6hF82sKdZpUDFWkViLByLd1k1Ms';
const SYSTEM = '11111111111111111111111111111111';
const SLOT = 486145049;
const REQUEST = { jsonrpc: '2.0', id: 1, method: 'getTransaction',
  params: [SIG, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 0 }] };

function check(ok, reason) { if (!ok) throw Error(reason); }
function base58(text) {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  check(typeof text === 'string' && text.length > 0 && text.length <= 100, 'Invalid base58 length');
  let value = 0n;
  for (const c of text) {
    const digit = alphabet.indexOf(c);
    check(digit !== -1, 'Invalid base58 character');
    value = value * 58n + BigInt(digit);
  }
  const bytes = [];
  for (; value; value >>= 8n) bytes.push(Number(value & 255n));
  for (const c of text) { if (c !== '1') break; bytes.push(0); }
  return Uint8Array.from(bytes.reverse());
}
function base64(text) {
  const raw = atob(text);
  check(btoa(raw) === text, 'Malformed base64 in Manifest logs');
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
const view = b => new DataView(b.buffer, b.byteOffset, b.byteLength);
const u32 = (b, i) => view(b).getUint32(i, true);
const u64 = (b, i) => view(b).getBigUint64(i, true);
const matches = (bytes, offset, expected) => expected.every((n, i) => bytes[offset + i] === n);

// BatchUpdate with no trader hint, no cancels and exactly one new order.
// Price units: (USDC atoms per SOL atom) x 10^18 = (USDC per SOL) x 10^15.
function batch(bytes) {
  check(bytes.length === 29 && bytes[0] === 6 && bytes[1] === 0 &&
    u32(bytes, 2) === 0 && u32(bytes, 6) === 1, 'Unexpected BatchUpdate layout');
  const exponent = view(bytes).getInt8(22);
  check(exponent >= -18 && exponent <= 0, 'Invalid price exponent');
  return {
    atoms: u64(bytes, 10),
    priceE15: BigInt(u32(bytes, 18)) * 10n ** BigInt(18 + exponent),
    bid: bytes[23], expiry: u32(bytes, 24), orderType: bytes[28]
  };
}

// https://docs.rs/manifest-dex/2.0.1/src/manifest/logs.rs.html
// PlaceOrderLog (v1 or v2). Compare the event against the instruction bytes.
function event(bytes, order) {
  const tag = Array.from(bytes.subarray(0, 8), n => n.toString(16).padStart(2, '0')).join('');
  const p = tag === '9d76f7d52f13a478' ? 72 : tag === 'bd619feb8805018d' ? 104 : 0;
  if (!p) return null;
  check(bytes.length === p + 48 && matches(bytes, 8, base58(MARKET)) &&
    matches(bytes, 40, base58(PAYER)) &&
    (p === 72 || matches(bytes, 72, base58(PAYER))), 'Event market or trader mismatch');
  check(u64(bytes, p + 8) === 0n && u64(bytes, p) === order.priceE15 &&
    u64(bytes, p + 16) === order.atoms && u32(bytes, p + 36) === order.expiry &&
    bytes[p + 40] === order.orderType && bytes[p + 41] === order.bid, 'Event conflicts with order');
  return { sequence: u64(bytes, p + 24), index: u32(bytes, p + 32) };
}

// Borsh Vec<(order sequence, resting order index)> returned by this one batch.
function returned(bytes) {
  check(bytes.length === 16 && u32(bytes, 0) === 1, 'Invalid Manifest return vector');
  return { sequence: u64(bytes, 4), index: u32(bytes, 12) };
}

function verify(tx) {
  check(tx?.version === 'legacy' && tx.slot === SLOT, 'Wrong transaction version or slot');
  check(tx.meta?.err === null && Array.isArray(tx.meta.logMessages), 'Failed transaction or missing logs');
  const signatures = tx.transaction?.signatures, message = tx.transaction?.message;
  check(Array.isArray(signatures) && signatures.length === 1 && signatures[0] === SIG, 'Signature mismatch');
  const keys = message?.accountKeys;
  check(Array.isArray(keys) && keys[0]?.pubkey === PAYER && keys[0].signer === true &&
    keys[0].writable === true && keys.slice(1).every(k => k.signer === false), 'Wrong operator or fee payer');
  check(keys.some(k => k.pubkey === MARKET && k.writable === true) &&
    keys.some(k => k.pubkey === PROGRAM && k.writable === false), 'Missing market or program account');
  check(Array.isArray(message.instructions), 'Missing instructions');
  const calls = message.instructions.filter(ix => ix.programId === PROGRAM);
  let cursor = 0, active, found;
  const stack = [];
  for (const line of tx.meta.logMessages) {
    check(typeof line === 'string' && !line.startsWith('Log truncated') &&
      !/^Program \S+ failed/.test(line), 'Incomplete or failed execution');
    const start = /^Program ([1-9A-HJ-NP-Za-km-z]+) invoke \[(\d+)\]$/.exec(line);
    const end = /^Program ([1-9A-HJ-NP-Za-km-z]+) success$/.exec(line);
    if (start) {
      check(Number(start[2]) === stack.length + 1, 'Broken invocation stack');
      stack.push(start[1]);
      if (stack.length === 1 && start[1] === PROGRAM) {
        // Seat, expansion and deposit calls also advance the instruction cursor.
        const ix = calls[cursor++];
        check(ix && (ix.stackHeight ?? 1) === 1, 'Missing top-level Manifest instruction');
        const data = base58(ix.data);
        if (data[0] === 6) {
          check(!found && Array.isArray(ix.accounts) && ix.accounts.length === 3 &&
            ix.accounts[0] === PAYER && ix.accounts[1] === MARKET && ix.accounts[2] === SYSTEM,
            'Unexpected batch or account list');
          active = { order: batch(data) };
        }
      }
    } else if (end) {
      check(stack.pop() === end[1], 'Mismatched invocation end');
      if (!stack.length && active) {
        const { order, emitted, result } = active;
        const proof = emitted || result;
        check(proof, 'No top-level placement event or return');
        if (emitted && result) check(emitted.sequence === result.sequence && emitted.index === result.index,
          'Event and return disagree');
        check(proof.index < 10485760 && proof.index % 80 === 0, 'No valid resting order index');
        found = { ...order, ...proof };
        active = undefined;
      }
    } else if (active && stack.length === 1 && stack[0] === PROGRAM) {
      if (line.startsWith('Program data: ')) {
        const item = event(base64(line.slice(14)), active.order);
        if (item) {
          check(!active.emitted, 'Duplicate order event');
          active.emitted = item;
        }
      } else if (line.startsWith('Program return: ')) {
        const prefix = 'Program return: ' + PROGRAM + ' ';
        check(!active.result && line.startsWith(prefix), 'Unexpected program return');
        active.result = returned(base64(line.slice(prefix.length)));
      }
    }
  }
  check(!stack.length && cursor === calls.length && found, 'Incomplete Manifest execution');
  check(found.sequence === 279827n && found.bid === 0 && found.orderType === 2 &&
    found.atoms === 20000000n && found.priceE15 === 60006000000000000n &&
    found.expiry === 486145172, 'Expected order #279827 does not match');
  return { slot: tx.slot, sequence: String(found.sequence), side: found.bid ? 'BID' : 'ASK',
    baseAtoms: String(found.atoms), priceE15: String(found.priceE15), expiry: found.expiry,
    index: found.index, operator: keys[0].pubkey, signature: signatures[0] };
}

async function load(offline) {
  let stream;
  if (offline) stream = process.stdin;
  else {
    const res = await fetch(RPC, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(REQUEST), redirect: 'error', signal: AbortSignal.timeout(15000) });
    check(res.ok, 'Solana RPC HTTP ' + res.status + '. Retry later or use --stdin.');
    stream = res.body;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    check(size <= 4 * 1024 * 1024, 'Oversized RPC response');
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, ''));
  if (offline && data?.transaction) return data;
  check(data?.jsonrpc === '2.0' && (offline || data.id === REQUEST.id) && !data.error &&
    data.result, 'No transaction returned. An archive-capable Solana RPC may be required.');
  return data.result;
}

async function main(args) {
  check(!args.length || (args.length === 1 && args[0] === '--stdin'), 'Usage: node verify-order.cjs [--stdin]');
  const offline = args.length === 1;
  const q = verify(await load(offline));
  console.log(offline ? 'PASS   Supplied JSON matches the recorded placement. Offline check only.' :
    'PASS   Solana mainnet RPC   /   finalized Manifest placement');
  console.log('Order #' + q.sequence + '   ' + q.side + '   ' + (Number(q.baseAtoms) / 1e9) +
    ' SOL at ' + (Number(q.priceE15) / 1e15) + ' USDC/SOL   post-only');
  console.log('Slot ' + q.slot + '   Last valid slot ' + q.expiry);
  console.log('Operator   ' + q.operator + '\nMarket     ' + MARKET);
  console.log('https://solscan.io/tx/' + q.signature);
  console.log('Placement only. This does not establish a fill, profit, current order status or neural origin.');
}
const api = Object.freeze({ verify, REQUEST });
if (typeof module !== 'undefined' && module.exports && typeof require === 'function') {
  module.exports = api;
  if (require.main === module) main(process.argv.slice(2)).catch(err => {
    console.error('UNVERIFIED   ' + err.message); process.exitCode = 1;
  });
} else root.TheseusOrder = api;
})(globalThis);
