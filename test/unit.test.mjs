import test from 'node:test';
import assert from 'node:assert/strict';
import { detect, detectCell, gridHeadings, luhn } from '../src/core/detect.js';
import { findAll, keyOf, redactText, BAR } from '../src/core/match.js';
import { buildLayer, rectsInLayer, suggestInLayer } from '../src/core/lines.js';

// Every value here is invented. The ID number is a well-known sample, the cards are public test numbers.
const only = (text, options) => detect(text, options).map((f) => `${f.type}:${f.value}`);

const FINDS = [
  ['ID 8001015009087 on file', 'id:8001015009087'],
  ['ID no: 800101 5009 08 7', 'id:800101 5009 08 7'],
  ['Passport number: A01234567', 'id:A01234567'],
  ['SSN 219-09-9999', 'id:219-09-9999'],
  ['NI AB 12 34 56 C', 'id:AB 12 34 56 C'],
  ['Card 4111 1111 1111 1111 exp', 'bank:4111 1111 1111 1111'],
  ['Amex 378282246310005', 'bank:378282246310005'],
  ['Account number: 62000000001', 'bank:62000000001'],
  ['Acc no. 1234 567 890', 'bank:1234 567 890'],
  ['Account No\n62000000001\nBranch', 'bank:62000000001'],
  ['Account number (cheque): 000123456', 'bank:000123456'],
  ['IBAN GB82 WEST 1234 5698 7654 32', 'bank:GB82 WEST 1234 5698 7654 32'],
  ['Tax ref no: 0123456789', 'tax:0123456789'],
  ['Write to thandi.m@example.co.za.', 'email:thandi.m@example.co.za'],
  ['Cell 082 555 0100', 'phone:082 555 0100'],
  ['+27 (0)82 555 0100', 'phone:+27 (0)82 555 0100'],
  ['(021) 555-0100', 'phone:(021) 555-0100'],
  ['+44 20 7946 0958', 'phone:+44 20 7946 0958'],
  ['Call (212) 555-0100', 'phone:(212) 555-0100'],
  ['DOB: 1 January 1980', 'birth:1 January 1980'],
  ['Date of birth 1980-01-01', 'birth:1980-01-01'],
  ['Lives at 12 Long Street, Cape Town, 8001', 'address:12 Long Street, Cape Town, 8001'],
  ['Kerkstraat 14, Stellenbosch', 'address:Kerkstraat 14, Stellenbosch'],
  ['P.O. Box 123, Strand', 'address:P.O. Box 123, Strand'],
  ['Password: hunter22!', 'secret:hunter22!'],
  ['key AKIAIOSFODNN7EXAMPLE', 'secret:AKIAIOSFODNN7EXAMPLE'],
  ['Surname: Mokoena', 'name:Mokoena'],
  ['Surname\nMOKOENA\nNames\nTHANDI GRACE\n', 'name:MOKOENA'],
];
for (const [text, expected] of FINDS) test(`finds ${expected}`, () => assert.ok(only(text).includes(expected), `${text} -> ${only(text)}`));

const IGNORES = [
  'Invoice 2026-0012 dated 2026-12-25 for R1,250.00',
  'Pay into the account by 2026-12-25',
  'Order 4111111111111112 is ready',
  'Reference 8013325009087',
  'We sold 1200 units in 2025 and 1500 in 2026',
  'The account manager will phone you',
  'Version 1.2.3.4567',
];
for (const text of IGNORES) test(`ignores: ${text}`, () => assert.deepEqual(only(text), []));

test('pictures skip the checksum', () => {
  assert.deepEqual(only('8001015009088'), []);
  assert.deepEqual(only('8001015009088', { loose: true }), ['id:8001015009088']);
});
test('luhn', () => { assert.ok(luhn('8001015009087')); assert.ok(!luhn('8001015009086')); });

test('table headings give numbers meaning', () => {
  const rows = [['Employee', 'Account number', 'Qty'], ['Thandi Mokoena', '62000000001', '12345678']];
  assert.equal(detectCell(rows[1][1], gridHeadings(rows, 1, 1))[0].type, 'bank');
  assert.equal(detectCell(rows[1][0], gridHeadings(rows, 1, 0))[0].type, 'name');
  assert.deepEqual(detectCell(rows[1][2], ['Qty']), []);
});

test('a hidden value is hidden in every spelling', () => {
  const phone = { type: 'phone', value: '082 555 0100' };
  assert.equal(redactText('082-555-0100, +27 82 555 0100, 0825550100', [phone]), `${BAR}, ${BAR}, ${BAR}`);
  const id = { type: 'id', value: '8001015009087' };
  assert.equal(redactText('800101 5009 087 and 98001015009087', [id]), `${BAR} and 98001015009087`);
  assert.equal(keyOf(phone), keyOf({ type: 'phone', value: '+27825550100' }));
});
test('words match whole, in any case, with special characters', () => {
  const ann = { type: 'custom', value: 'Ann' };
  assert.equal(redactText('ANN met Annabel (Ann).', [ann]), `${BAR} met Annabel (${BAR}).`);
  for (const value of ['a-b/c', 'x[1]-y', 'C:\\Users\\me', 'R1,250.00 (net)', '$^.*+?{}|', 'Zoë-Anne']) {
    assert.equal(redactText(`see ${value} here`, [{ type: 'custom', value }]), `see ${BAR} here`, value);
  }
  assert.equal(findAll('nothing', [{ type: 'custom', value: ' ' }]).length, 0);
});

const typed = (s, x, y, size = 10) => [...s].map((ch, i) => ({
  s: ch, u: x + i * 5, v: y, len: 5, size, angle: 0, box: [x + i * 5, y - 8, x + i * 5 + 5, y + 2],
}));
test('page text: rows, columns and rectangles', () => {
  const layer = buildLayer([
    ...typed('62000000001', 200, 40), ...typed('Account number', 200, 20), ...typed('Bank', 10, 20), ...typed('Demo', 10, 40),
  ]);
  assert.equal(layer.text, 'Bank   Account number\nDemo   62000000001\n');
  const found = suggestInLayer(layer);
  assert.ok(found.some((f) => f.type === 'bank' && f.value === '62000000001'));
  assert.deepEqual(rectsInLayer(layer, [{ type: 'bank', value: '62000000001' }])[0].box, [200, 32, 255, 42]);
});

test('table headings are not mistaken for names', () => {
  const rows = [['Name', 'ID number', 'Cell'], ['Customer 7', '9001015009086', '825550123']];
  const all = rows.flatMap((row, r) => row.flatMap((cell, c) => detectCell(cell, gridHeadings(rows, r, c))));
  assert.deepEqual(all.filter((f) => f.type === 'name').map((f) => f.value), ['Customer 7']);
  assert.deepEqual(all.filter((f) => f.type === 'phone').map((f) => f.value), ['825550123']);
});

test('names after a title are found', () => {
  assert.deepEqual(detect('Dear Mrs T Mokoena\nTel').map((f) => f.value), ['T Mokoena']);
  assert.deepEqual(detect('Mr. Jordan van Wyk').map((f) => f.type), ['name']);
  assert.deepEqual(detect('MR JORDAN EXAMPLE\nTel').map((f) => f.value), ['JORDAN EXAMPLE']);
  assert.deepEqual(detect('Made in MS Word, MS Excel or MS WORD'), []);
});
