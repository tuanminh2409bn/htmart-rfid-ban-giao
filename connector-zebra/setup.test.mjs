import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chonKetNoi, chonTepKichHoat, kiemKetNoiMayIn } from './setup.mjs';
import { serialTrongPhanHoiZebra } from './discovery.mjs';

test('chọn USB hoặc địa chỉ và cổng Ethernet của Zebra', () => {
  assert.deepEqual(chonKetNoi(['--usb']), { type: 'usb' });
  assert.deepEqual(chonKetNoi(['--ethernet', '192.168.12.40']), { type: 'tcp', host: '192.168.12.40', port: 9100 });
  assert.deepEqual(chonKetNoi(['--ethernet', '192.168.12.40', '9101']), { type: 'tcp', host: '192.168.12.40', port: 9101 });
  assert.throws(() => chonKetNoi(['--ethernet', 'http://192.168.12.40']), /địa chỉ IP/);
  assert.throws(() => chonKetNoi(['--ethernet', '192.168.12.40', '65536']), /cổng TCP/);
});

test('tìm Zebra LAN theo đúng serial và xác minh lại qua TCP trước khi lưu', async () => {
  const serial = '99J260602709';
  assert.equal(serialTrongPhanHoiZebra(Buffer.from(':,.\u0003ZT411R\u0000' + serial + '\u0000'), serial), true);
  assert.equal(serialTrongPhanHoiZebra(Buffer.from(':,.\u0003ZT411R\u0000' + serial + '1\u0000'), serial), false);
  assert.equal(serialTrongPhanHoiZebra(Buffer.from('abc\u0000' + serial), serial), false);
  const attempts = [];
  const preferred = { type: 'usb' };
  const valid = { type: 'tcp', host: '192.168.254.254', port: 9100 };
  const probe = async transport => {
    attempts.push(transport);
    if (transport.host !== valid.host) throw Error('Sai serial hoặc cổng chưa sẵn sàng');
    return { valid: 27, void: 5 };
  };
  const discover = async registered => {
    assert.equal(registered, serial);
    return ['192.168.254.252', valid.host];
  };
  assert.deepEqual(await kiemKetNoiMayIn(serial, preferred, { auto: true, probe, discover }), {
    transport: valid, status: { valid: 27, void: 5 },
  });
  assert.deepEqual(attempts, [preferred, { type: 'tcp', host: '192.168.254.252', port: 9100 }, valid]);
  await assert.rejects(kiemKetNoiMayIn(serial, preferred, { probe, discover: () => assert.fail('Đổi kết nối trái lựa chọn') }), /Sai serial/);
});

function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'htmart-setup-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const installedConfig = join(folder, 'installed.json');
  const macConfig = join(folder, 'local-private.json');
  const write = name => {
    const file = join(folder, name);
    writeFileSync(file, '{}');
    return file;
  };
  return { folder, installedConfig, macConfig, write };
}

test('bấm cài trên máy mới khi chưa có quyền in thì không dùng cấu hình mẫu', t => {
  const { folder, installedConfig, write } = fixture(t);
  write('config-mau.json');
  assert.equal(chonTepKichHoat({ folder, installedConfig }), undefined);
});

test('bấm cài với tệp kích hoạt cạnh bộ cài thì tự chọn tệp mà không hỏi đường dẫn', t => {
  const { folder, installedConfig, write } = fixture(t);
  const activation = write('KHO-HTMART-Zebra-USB.json');
  assert.equal(chonTepKichHoat({ folder, installedConfig }), activation);
});

test('Mac tự dùng tệp đã cấp riêng và ưu tiên cấu hình đang cài khi bấm lại', t => {
  const { folder, installedConfig, macConfig, write } = fixture(t);
  write('local-private.json');
  assert.equal(chonTepKichHoat({ folder, installedConfig, macConfig }), macConfig);
  write('connector-kich-hoat.json');
  write('installed.json');
  assert.equal(chonTepKichHoat({ folder, installedConfig, macConfig }), installedConfig);
  assert.throws(() => chonTepKichHoat({ folder, installedConfig, macConfig, explicit: 'other.json' }), /Đã có cấu hình/);
});
