import test from 'node:test';
import assert from 'node:assert/strict';
import { doiChieu } from './doi-chieu-epc.mjs';

test('1.000 lượt đọc đảo thứ tự, 100 EPC duy nhất', () => {
  const mau = Array.from({ length: 100 }, (_, i) => i.toString(16).padStart(24, '0'));
  const luotDoc = Array.from({ length: 10 }, () => [...mau].reverse()).flat();
  const kq = doiChieu(mau, luotDoc);
  assert.equal(kq.soLuotDoc, 1000);
  assert.equal(kq.soEpcKhop, 100);
  assert.equal(kq.soLuotLap, 900);
  assert.deepEqual(kq.thieu, []);
  assert.deepEqual(kq.ngoaiMau, []);
});

test('đủ số lượng nhưng sai thẻ, giữ số 0 đầu', () => {
  const kq = doiChieu(['00ab', '0ABC'], ['00AB', 'ABC', 'abc']);
  assert.deepEqual(kq.thieu, ['0ABC']);
  assert.deepEqual(kq.ngoaiMau, ['ABC']);
  assert.equal(kq.soEpcKhop, 1);
  assert.equal(kq.soLuotLap, 1);
});

test('bộ mẫu phải có EPC hợp lệ, duy nhất; chưa đọc được thẻ thì báo thiếu', () => {
  assert.throws(() => doiChieu([], []));
  assert.throws(() => doiChieu(['ab', 'AB'], []));
  assert.throws(() => doiChieu(['AB'], ['??']));
  assert.deepEqual(doiChieu(['AB'], []).thieu, ['AB']);
});
