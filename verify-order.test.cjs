'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { verify, REQUEST } = require('./verify-order.cjs');

// Synthetic parser fixture, not a transaction receipt. The identifiers and
// order fields are the public constants checked by verify-order.cjs.
const program = 'MNFSTqtC93rEfYHB6hF82sKdZpUDFWkViLByLd1k1Ms';
const payer = '8e9rAiBKaYUfXvffZGuWbHGvek9yApEpK55M2zAPVqTv';
const market = '8QU9cvt6o1XdGywaF12svtdQYaaLXUo7ubJmmnBX5gyJ';
const system = '11111111111111111111111111111111';

function instruction(change) {
  const data = Buffer.alloc(29);
  data[0] = 6;
  data.writeUInt32LE(1, 6);
  data.writeBigUInt64LE(20000000n, 10);
  data.writeUInt32LE(60006, 18);
  data.writeInt8(-6, 22);
  data.writeUInt32LE(486145172, 24);
  data[28] = 2;
  if (change) change(data);
  let encoded = '';
  for (let n = BigInt('0x' + data.toString('hex')); n; n /= 58n)
    encoded = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'[Number(n % 58n)] + encoded;
  return encoded;
}

function fixture() {
  const result = Buffer.alloc(16);
  result.writeUInt32LE(1);
  result.writeBigUInt64LE(279827n, 4);
  result.writeUInt32LE(11760, 12);
  const accountKeys = [payer, market, program, system].map((pubkey, i) => ({
    pubkey, signer: i === 0, writable: i < 2
  }));
  const instructions = [{ programId: program, accounts: [payer, market, system], data: instruction() }];
  return {
    version: 'legacy', slot: 486145049,
    transaction: { signatures: [REQUEST.params[0]], message: { accountKeys, instructions } },
    meta: { err: null, logMessages: [
      'Program ' + program + ' invoke [1]',
      'Program return: ' + program + ' ' + result.toString('base64'),
      'Program ' + program + ' success'
    ] }
  };
}

test('one read-only finalized request and one post-only ASK', () => {
  assert.equal(REQUEST.method, 'getTransaction');
  assert.equal(REQUEST.params[1].commitment, 'finalized');
  const q = verify(fixture());
  assert.deepEqual([q.side, q.baseAtoms, q.priceE15, q.sequence, q.expiry],
    ['ASK', '20000000', '60006000000000000', '279827', 486145172]);
});

test('rejects changes to the batch layout, price, side, quantity, expiry and order type', () => {
  for (const byte of [0, 1, 2, 6, 10, 17, 18, 22, 23, 24, 28]) {
    const tx = fixture();
    tx.transaction.message.instructions[0].data = instruction(b => b[byte] ^= 1);
    assert.throws(() => verify(tx));
  }
});

test('rejects a failed transaction, wrong operator, or unrelated return', () => {
  for (const change of [
    tx => tx.slot++,
    tx => tx.transaction.signatures[0] = '1111',
    tx => tx.meta.err = { InstructionError: [2, 'InvalidArgument'] },
    tx => tx.transaction.message.accountKeys[0].signer = false,
    tx => tx.transaction.message.instructions[0].accounts[1] = payer,
    tx => tx.meta.logMessages.splice(1, 1),
    tx => tx.meta.logMessages.splice(1, 1, 'Program ' + system + ' invoke [2]',
      tx.meta.logMessages[1], 'Program ' + system + ' success'),
    tx => tx.meta.logMessages.push('Log truncated')
  ]) {
    const tx = fixture();
    change(tx);
    assert.throws(() => verify(tx));
  }
});
