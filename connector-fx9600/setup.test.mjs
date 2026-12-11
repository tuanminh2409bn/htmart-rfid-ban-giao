import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rootCertificates } from 'node:tls';
import test from 'node:test';
import { chonDauDoc, docCauHinh, lenhTuKhoiDongWindows } from './setup.mjs';
import { thamSoMangFx9600 } from '../poc/fx9600-llrp.mjs';

const origin = 'https://htmart-rfid.web.app/api/backend';

test('cấu hình cài đặt nhận PEM nằm cạnh JSON và giữ đúng mã khách, kho, TLS', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'fx9600 connector '));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'fx9600-kich-hoat.json');
  const certificate = join(directory, 'CA đầu đọc.pem');
  const config = { origin, tenantId: 'khach-kho', warehouseId: 'KHO-1',
    reader: { host: '169.254.88.229', port: 5085, servername: 'FX9600abcd12', caFile: 'CA đầu đọc.pem' } };
  const save = body => writeFile(file, '\uFEFF' + JSON.stringify(body));
  await save(config);
  await writeFile(certificate, rootCertificates[0]);
  const accepted = await docCauHinh(file);
  assert.deepEqual(accepted.config, { ...config, reader: { ...config.reader, transport: 'ethernet', caFile: certificate } });
  await save({ ...config, reader: { transport: 'usb', servername: config.reader.servername, caFile: config.reader.caFile } });
  const usb = (await docCauHinh(file)).config.reader;
  assert.deepEqual(usb, { transport: 'usb', host: '169.254.10.1', port: 5085, servername: config.reader.servername, caFile: certificate });
  await save({ ...config, reader: { transport: 'auto', macAddress: '00:15:70:CD:3B:0D', caFile: config.reader.caFile } });
  assert.deepEqual((await docCauHinh(file)).config.reader, { transport: 'auto', host: 'FX9600CD3B0D',
    port: 5085, servername: 'FX9600CD3B0D', caFile: certificate, macAddress: '001570cd3b0d' });
  await save({ ...config, reader: { ...config.reader, transport: 'usb' } });
  await assert.rejects(docCauHinh(file), /địa chỉ IP hoặc DNS/);
  await save(config);
  await writeFile(certificate, rootCertificates[0] + '\n-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY-----');
  await assert.rejects(docCauHinh(file), /chứng chỉ công khai/);
  await save({ ...config, origin: 'http://127.0.0.1:8080' });
  await assert.rejects(docCauHinh(file), /API Production/);
});

test('tự chọn dây FX9600 đã xác minh mà giữ nguyên MAC và chứng chỉ', async () => {
  const reader = { host: 'FX9600CD3B0D', transport: 'auto', port: 5085, macAddress: '001570cd3b0d' };
  const attempts = [];
  const { reader: chosen } = await chonDauDoc(reader, 'CA đã cấp', async (option, pem) => {
    attempts.push(option);
    assert.equal(option.macAddress, reader.macAddress);
    assert.equal(pem, 'CA đã cấp');
    if (option.transport === 'usb') throw Error('Chưa nối USB');
    return 0;
  });
  assert.equal(chosen.transport, 'ethernet');
  assert.deepEqual(attempts, [{ ...reader, transport: 'usb', host: '169.254.10.1' }, { ...reader, transport: 'ethernet' }]);
});

test('USB cần IP của giao diện mạng ảo và mở đúng kết nối đã chọn', () => {
  const usb = { transport: 'usb', port: 5085 };
  const ethernet = { host: '169.254.88.229', port: 5085 };
  const interfaces = { usb: [{ address: '169.254.10.102', internal: false }] };
  assert.throws(() => thamSoMangFx9600(usb, {}), /mạng USB/);
  assert.deepEqual(thamSoMangFx9600(usb, interfaces), { host: '169.254.10.1', port: 5085, localAddress: '169.254.10.102' });
  assert.deepEqual(thamSoMangFx9600(ethernet, interfaces), ethernet);
});

test('Windows tự mở từ đường dẫn đã cài có dấu cách mà không dựa vào thư mục ZIP', () => {
  const home = String.raw`%LOCALAPPDATA%\HTMart RFID\FX9600 Connector`;
  const command = lenhTuKhoiDongWindows();
  assert.equal(command, `"${home}\\program\\node.exe" "${home}\\program\\app\\connector-fx9600\\setup.mjs" start`);
  assert.ok(command.length <= 260);
});
