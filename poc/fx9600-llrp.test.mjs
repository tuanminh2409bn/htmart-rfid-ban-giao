import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import { docKhungLlrp, docMacFx9600, kiemModelFx9600, taoLuotDoc, trangThaiDauDoc } from './fx9600-llrp.mjs';
import { docThamSo } from './fx9600-report.mjs';

test('ghép header và thân LLRP bị chia giữa các lần nhận TCP, tách hai gói liền nhau', async () => {
  const bytes = Buffer.from('043d0000000c0000000100f0043e0000000a00000002', 'hex');
  const stream = Readable.from([bytes.subarray(0, 5), bytes.subarray(5, 11), bytes.subarray(11)]);
  const frames = docKhungLlrp(stream);
  assert.deepEqual((await frames.next()).value, { type: 61, id: 1, body: Buffer.from('00f0', 'hex') });
  assert.deepEqual((await frames.next()).value, { type: 62, id: 2, body: Buffer.alloc(0) });
  const partial = docKhungLlrp(Readable.from([bytes.subarray(0, 11)]));
  await assert.rejects(partial.next(), /đóng kết nối/);
  const invalid = docKhungLlrp(Readable.from([Buffer.from('043d0000000300000000', 'hex')]));
  await assert.rejects(invalid.next(), /Header LLRP/);
});

test('lượt PoC chỉ dùng ANT 1, khởi động bằng lệnh và tự ngừng RF sau 6 giây', () => {
  const spec = taoLuotDoc(123, { channel: Buffer.from('00010001', 'hex'), powerIndex: 80 });
  const [[type, body]] = docThamSo(spec);
  assert.equal(type, 177);
  assert.equal(body.readUInt32BE(), 123);
  assert.equal(body[5], 0);
  const fields = new Map(docThamSo(body.subarray(6)));
  const boundary = new Map(docThamSo(fields.get(178)));
  assert.equal(boundary.get(179).readUInt8(), 0);
  assert.equal(boundary.get(182).readUInt8(), 1);
  assert.equal(boundary.get(182).readUInt32BE(1), 6000);
  const ai = fields.get(183);
  assert.equal(ai.subarray(0, 4).toString('hex'), '00010001');
  const inventory = new Map(docThamSo(ai.subarray(4))).get(186);
  const antenna = new Map(docThamSo(inventory.subarray(3))).get(222);
  assert.equal(antenna.readUInt16BE(), 1);
  assert.equal(new Map(docThamSo(antenna.subarray(2))).get(224).readUInt16BE(4), 80);
});

test('xác minh được FX9600 khác đã đăng ký và từ chối đầu đọc sai', async () => {
  const tlv = (type, data) => {
    const header = Buffer.alloc(4);
    header.writeUInt16BE(type);
    header.writeUInt16BE(data.length + 4, 2);
    return Buffer.concat([header, data]);
  };
  function reader(identity) {
    const config = Buffer.concat([
      tlv(218, Buffer.from(identity, 'hex')),
      tlv(221, Buffer.from('800001', 'hex')),
      tlv(222, Buffer.concat([Buffer.from('0001', 'hex'), tlv(224, Buffer.from('00010001', 'hex'))])),
    ]);
    const region = tlv(143, Buffer.concat([Buffer.from('02c00000', 'hex'), tlv(144, tlv(145, Buffer.from('00010708', 'hex')))]));
    return { request: async type => type === 2 ? config : region };
  }
  const other = '00:15:70:CD:3B:0D';
  for (const identity of ['000006001570cd3b0d', '000008001570ffffcd3b0d', '000008001570fffecd3b0d']) {
    assert.equal((await trangThaiDauDoc(reader(identity), other)).connected, true);
    assert.equal(await docMacFx9600(reader(identity)), '001570cd3b0d');
  }
  await assert.rejects(trangThaiDauDoc(reader('000006001570cd3b0e'), other), /định danh/i);
  await assert.rejects(trangThaiDauDoc(reader('000008001570fffdcd3b0d'), other), /định danh/i);
  assert.equal((await trangThaiDauDoc(reader('000006c47dcc8358e5'))).connected, true);
});

test('nhận dạng model FX9600 trước bước xác nhận ghép tại bàn', async () => {
  const node = Buffer.alloc(18);
  node.writeUInt16BE(137);
  node.writeUInt16BE(node.length, 2);
  const reader = { request: async (type, data) => {
    assert.equal(type, 1);
    assert.equal(data[0], 1);
    return node;
  } };
  node.writeUInt32BE(96004, 12);
  await kiemModelFx9600(reader);
  node.writeUInt32BE(75004, 12);
  await assert.rejects(kiemModelFx9600(reader), /model FX9600/);
});
