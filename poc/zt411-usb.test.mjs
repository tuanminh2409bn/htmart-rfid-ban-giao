import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mayInXacNhanMotTem } from './zt411-usb.mjs';

test('ZT411R xác nhận một tem dù RFID không có thông báo, dựa trên bộ đếm và trạng thái máy', () => {
  const before = { valid: 12, void: 0 };
  const after = {
    valid: 13, void: 0, rfidStatus: '', queued: 0, bufferFull: false, partialFormat: false,
    errors: '0 00000000 00000000', warnings: '0 00000000 00000000',
  };
  assert.equal(mayInXacNhanMotTem(before, after), true);
  assert.equal(mayInXacNhanMotTem(before, { ...after, valid: 12 }), false);
  assert.equal(mayInXacNhanMotTem(before, { ...after, valid: 14 }), false);
  assert.equal(mayInXacNhanMotTem(before, { ...after, void: 1 }), false);
  assert.equal(mayInXacNhanMotTem(before, { ...after, rfidStatus: 'NO TAG FOUND' }), false);
  assert.equal(mayInXacNhanMotTem(before, { ...after, queued: 1 }), false);
  assert.equal(mayInXacNhanMotTem(before, { ...after, partialFormat: true }), false);
  assert.equal(mayInXacNhanMotTem(before, { ...after, errors: '1 00000000 00000002' }), false);
});
