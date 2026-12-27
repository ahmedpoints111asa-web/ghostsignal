/* GhostSignal protocol unit tests — run: npm test (no dependencies). */
'use strict';
const assert = require('assert');
const { CONFIG, crc8, utf8Length, encodePacket, decodePacket,
        bytesToBits, bitsToBytes, bridgeMessageId } = require('../app.js');

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('  ✓', name); };

check('CRC-8 known vector: crc8("123456789") === 0xF4', () => {
  assert.strictEqual(crc8([...Buffer.from('123456789')]), 0xf4);
});
check('packet layout [id][ttl][len][payload][crc]', () => {
  const p = encodePacket('HELP', { id: 42, ttl: 1 });
  assert.deepStrictEqual([...p.subarray(0, 3)], [42, 1, 4]);
  assert.strictEqual(p.length, 8);
  assert.strictEqual(p[7], crc8(p.subarray(0, 7)));
});
check('English round-trip through bits', () => {
  const back = decodePacket(bitsToBytes(bytesToBits(encodePacket('MEET GATE', { id: 9, ttl: 3 }))));
  assert.deepStrictEqual([back.id, back.ttl, back.text], [9, 3, 'MEET GATE']);
});
check('Arabic round-trip (UTF-8)', () => {
  const msg = 'محتاج مساعدة عاجلة';
  assert.strictEqual(decodePacket(encodePacket(msg, { id: 5, ttl: 1 })).text, msg);
});
check('exactly 48 bytes accepted, 49 rejected', () => {
  assert.strictEqual(decodePacket(encodePacket('x'.repeat(48))).text.length, 48);
  assert.throws(() => encodePacket('x'.repeat(49)), /PAYLOAD_TOO_LONG/);
  assert.strictEqual(utf8Length('ع'.repeat(24)), 48);          // Arabic char = 2 bytes
  assert.throws(() => encodePacket('ع'.repeat(25)), /PAYLOAD_TOO_LONG/);
});
check('empty message rejected', () => assert.throws(() => encodePacket(''), /EMPTY/));
check('corrupted payload fails CRC', () => {
  const p = encodePacket('HELP', { id: 1, ttl: 1 }); p[3] ^= 0xff;
  assert.throws(() => decodePacket(p), /CRC_MISMATCH/);
});
check('truncated / lying length rejected', () => {
  assert.throws(() => decodePacket(Uint8Array.from([1, 1, 40, 65, 0])), /BAD_LENGTH/);
});
check('bridge ID stable per packet, distinct per payload', () => {
  const a = bridgeMessageId(decodePacket(encodePacket('HELP', { id: 7, ttl: 1 })));
  const b = bridgeMessageId(decodePacket(encodePacket('HELP', { id: 7, ttl: 0 })));
  const c = bridgeMessageId(decodePacket(encodePacket('SAFE', { id: 7, ttl: 1 })));
  assert.strictEqual(a, b);        // same packet re-heard → server dedupes
  assert.notStrictEqual(a, c);     // same 1-byte ID, different text → kept
});
check('config matches spec', () => {
  assert.deepStrictEqual(
    [CONFIG.FREQ_ZERO, CONFIG.FREQ_PREAMBLE, CONFIG.FREQ_ONE, CONFIG.PREAMBLE_MS,
     CONFIG.BIT_MS_NORMAL, CONFIG.BIT_MS_SLOW, CONFIG.MAX_PAYLOAD_BYTES],
    [1200, 1600, 2000, 360, 120, 180, 48]);
});
console.log(`\nAll ${passed} protocol tests passed.`);
