import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { doiChieuLuotRf } from './p33-do-rf.mjs';

const tags = new Map([['L1-01', '0000AB01'], ['L1-02', '0000AB02']]);
const clock = second => `2026-12-01T05:00:${String(second).padStart(2, '0')}.000Z`;
const trial = (id, movement, barcode, from, until) => ({ id, movement, barcode, from: clock(from), until: clock(until) });
const event = (epc, eventNum, timestamp, data) => ({
  type: 'INVENTORY', timestamp, data: { idHex: epc, eventNum, antenna: 1, ...data },
});

test('P33 RF đối chiếu EPC theo mốc Mac và giữ chiều quan sát là unknown', () => {
  const inside = event('0000ab01', 1, clock(24), { reads: 3, peakRssi: -41 });
  const later = event('0000ab01', 2, clock(26), { reads: 2, peakRssi: -47 });
  const foreign = event('0000cc01', 3, clock(26));
  const outside = event('0000ab02', 4, clock(28), { peakRssi: -66 });
  const trials = [
    trial('RA', 'exit', 'L1-01', 1, 4), trial('VAO', 'entry', 'L1-01', 7, 9),
    trial('QUAY-LAI', 'exit-return', 'L1-01', 10, 11), trial('NGOAI', 'outside', 'L1-02', 12, 16),
  ];
  const output = doiChieuLuotRf(trials, [
    { at: clock(2), payload: inside },
    { at: clock(3), payload: [later, foreign] },
    { at: clock(12), payload: [inside, outside] },
    { at: clock(16), payload: event('0000ab02', 5, clock(31)) },
  ], tags);
  assert.deepEqual(output.totals, { read: 1, missed: 2, readOutside: 1, notObservedOutside: 0 });
  assert.equal(output.repeatedReports, 1);
  assert.equal(output.outsideWindows, 1);
  assert.deepEqual(output.trials.map(row => row.direction), Array(4).fill('unknown'));
  const [row] = output.trials;
  assert.equal(row.readCount, 5);
  assert.deepEqual(row.rssi, [-47, -41]);
  assert.deepEqual(row.antennas, [1]);
  assert.equal(row.firstRead.readerAt, clock(24));
  assert.equal(row.firstRead.receivedAt, clock(2));
  assert.equal(row.lastRead.readerAt, clock(26));
  assert.deepEqual(row.otherEpcs, ['0000CC01']);
});

test('P33 RF chặn lượt chồng thời gian, barcode lạ và gói sai anten', () => {
  const one = trial('RA', 'exit', 'L1-01', 1, 4);
  assert.throws(() => doiChieuLuotRf([one, trial('VAO', 'entry', 'L1-02', 3, 5)], [], tags), /tách nhau/);
  assert.throws(() => doiChieuLuotRf([trial('RA', 'exit', 'L1-99', 1, 4)], [], tags), /barcode/);
  assert.throws(() => doiChieuLuotRf([one], [
    { at: clock(2), payload: event('0000ab01', 1, clock(2), { antenna: 2 }) },
  ], tags), /anten/);
});

test('P33 RF tách trước và sau mốc quay lại theo giờ Mac, không gán hướng', () => {
  const one = { ...trial('QUAY-LAI', 'exit-return', 'L1-01', 1, 10), turnedAt: clock(5) };
  const batches = [
    { at: clock(4), payload: event('0000ab01', 1, clock(6)) },
    { at: clock(5), payload: event('0000ab01', 2, clock(9)) },
  ];
  const [row] = doiChieuLuotRf([one], batches, tags).trials;
  assert.equal(row.beforeTurn, 1);
  assert.equal(row.afterTurn, 1);
  assert.equal(row.direction, 'unknown');
  assert.throws(() => doiChieuLuotRf([{ ...one, turnedAt: clock(10) }], batches, tags), /Mốc quay lại/);
});

test('P33 RF đọc lại gói FX9600 thật đã lưu mà không gán hướng', () => {
  const { batches } = JSON.parse(readFileSync(new URL('./fx9600-iot-https-lot-01.json', import.meta.url), 'utf8'));
  const captured = batches.at(-1);
  const output = doiChieuLuotRf([{
    id: 'TINH-THAM-CHIEU', movement: 'static', barcode: 'DEVONE-L1-01',
    from: captured.at, until: new Date(Date.parse(captured.at) + 1000).toISOString(),
  }], [captured], new Map([['DEVONE-L1-01', '4445564F4E452D4C312D3031']]));
  assert.equal(output.trials[0].outcome, 'read');
  assert.equal(output.trials[0].otherEpcs.length, 9);
  assert.deepEqual(output.trials[0].antennas, [1]);
  assert.equal(output.trials[0].direction, 'unknown');
});
