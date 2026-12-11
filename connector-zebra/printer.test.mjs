import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import test from 'node:test';
import { nhanDangZebraTcp, zebraPrinter } from './printer.mjs';
import { mauSo12 } from '../poc/zt411-usb.mjs';

const serial = '99J260602708';
const brake = '\x02ERRORS: 0 00000000 00000000\r\nWARNINGS: 0 00000000 00000000\r\n\x03' +
  '\x02030,0,0,177,0,0,0,0,0,0,0,0\x03\x02000\x03\x02000\x03';
const order = { barcode: '000000190001', expectedEpc: '010203040506070809101112', templateId: mauSo12 };

async function zebraFixture(t, { device = serial, dpi = '203', countLabels = true, disconnectAfterPrint = false } = {}) {
  const sockets = new Set();
  const writes = [];
  let labels = 26;
  let saved = false;
  const service = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    let input = '';
    socket.on('data', chunk => {
      input += chunk.toString('ascii');
      if (input.includes('getvar "head.resolution.in_dpi"\r\n')) {
        socket.write(`"${device}"`);
        socket.write(`"ZT411R""${dpi}"`);
      } else if (input.includes('~HS\r\n')) {
        if (disconnectAfterPrint && writes.length) socket.destroy();
        else socket.write(brake);
      } else if (input.includes('getvar "rfid.error.response"\r\n')) {
        socket.write([labels, 5, 'B12', 19, 21, 'thermal trans', 2, 20, '0', '']
          .map(value => JSON.stringify(String(value))).join(''));
      } else if (input.includes('^XZ\r\n')) {
        assert.equal(saved, true, 'ghi nhật ký trước khi gửi ZPL');
        writes.push(input);
        if (countLabels) labels++;
      } else return;
      input = '';
    });
  });
  await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    return new Promise(resolve => service.close(resolve));
  });
  const port = service.address().port;
  const printer = zebraPrinter(serial, { type: 'tcp', host: '127.0.0.1', port });
  return { printer, port, writes, prepare(intent) {
    assert.equal(intent.before.valid, 26);
    assert.equal(intent.epc, order.expectedEpc);
    saved = true;
  } };
}

test('Zebra LAN dùng trả lời SGD liền nhau, gửi ^PQ1 một lượt và xác nhận bộ đếm', async t => {
  const { printer, writes, prepare } = await zebraFixture(t);
  assert.equal((await printer.docTrangThai()).valid, 26);
  assert.equal(writes.length, 0);
  const result = await printer.inTem(order, prepare);
  assert.equal(result.after.valid, 27);
  assert.equal(result.after.void, 5);
  assert.equal(writes.length, 1);
  assert.match(writes[0], /\^PQ1\r\n\^XZ/);
  assert.match(writes[0], /\^FD000000190001\^FS/);
});

test('nhận dạng máy in qua Ethernet khi chưa biết serial, chỉ chấp nhận đúng model và dpi', async t => {
  const other = await zebraFixture(t, { device: 'NEWZT41103' });
  assert.equal(await nhanDangZebraTcp('127.0.0.1', other.port), 'NEWZT41103');
  assert.deepEqual(other.writes, []);
  const wrongDpi = await zebraFixture(t, { dpi: '300' });
  await assert.rejects(nhanDangZebraTcp('127.0.0.1', wrongDpi.port), /ZT411R RFID 203 dpi/);
  assert.deepEqual(wrongDpi.writes, []);
});

test('Zebra LAN từ chối sai serial và sai dpi trước khi chuẩn bị gửi', async t => {
  for (const config of [{ device: 'OTHER' }, { dpi: '300' }]) {
    const { printer, writes } = await zebraFixture(t, config);
    await assert.rejects(printer.inTem(order, () => assert.fail('không chuẩn bị lệnh in')), /serial hoặc model/);
    assert.equal(writes.length, 0);
  }
});

test('Zebra LAN không xác nhận khi bộ đếm không tăng hoặc mất kết nối sau khi gửi', async t => {
  for (const config of [{ countLabels: false }, { disconnectAfterPrint: true }]) {
    const { printer, writes, prepare } = await zebraFixture(t, config);
    await assert.rejects(printer.inTem(order, prepare), /chưa xác nhận một tem|đóng kết nối/);
    assert.equal(writes.length, 1);
  }
});
