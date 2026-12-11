import test from 'node:test';
import assert from 'node:assert/strict';
import { docSuKienIoT } from './fx9600-iot-https.mjs';

const simple = {
  type: 'SIMPLE',
  timestamp: '2026-11-26T09:00:00.123Z',
  data: { idHex: '0000ab01', format: 'epc', antenna: 1, eventNum: 17 },
};

test('chuẩn hóa sự kiện FX9600, giữ số 0 đầu và cùng khóa khi đổi cách đóng gói', () => {
  const [event] = docSuKienIoT(simple, 'iot-one');
  const second = { ...simple, timestamp: '2026-11-26T09:00:00.234Z' };
  const [same, later] = docSuKienIoT([simple, second], 'iot-one');
  assert.deepEqual(event, same);
  assert.notEqual(later.requestId, event.requestId);
  assert.deepEqual(event.observations, [{ runId: 'iot-one', epc: '0000AB01', readCount: 1, antenna: 1 }]);
});

test('FX9600 giữ số lần đọc và từ chối gói hỏng hoặc sai anten', () => {
  const inventory = { ...simple, type: 'INVENTORY', data: { ...simple.data, reads: 12, peakRssi: -39 } };
  assert.deepEqual(docSuKienIoT(inventory, 'iot-one')[0].observations, [
    { runId: 'iot-one', epc: '0000AB01', readCount: 12, antenna: 1, rssi: -39 },
  ]);
  assert.throws(() => docSuKienIoT([simple, { ...simple, data: { ...simple.data, antenna: 2 } }], 'iot-one'));
  assert.throws(() => docSuKienIoT({ ...simple, timestamp: 'invalid' }, 'iot-one'));
  assert.throws(() => docSuKienIoT([], 'iot-one'));
});
