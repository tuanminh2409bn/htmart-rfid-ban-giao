import assert from 'node:assert/strict';
import test from 'node:test';
import { phanHoiFx9600 } from './discovery.mjs';
import { chonFx9600TaiBan } from './enrollment.mjs';

const id = 27881;
function encodedName(name) {
  const labels = name.split('.').flatMap(label => [Buffer.from([Buffer.byteLength(label)]), Buffer.from(label)]);
  return Buffer.concat([...labels, Buffer.from([0])]);
}

function ptr(service, name) {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(id);
  header.writeUInt16BE(0x8400, 2);
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(1, 6);
  const instance = Buffer.concat([Buffer.from([name.length]), Buffer.from(name), Buffer.from([0xc0, 12])]);
  const answer = Buffer.from([0xc0, 12, 0, 12, 0, 1, 0, 0, 0, 10, 0, instance.length]);
  return Buffer.concat([header, encodedName(service), Buffer.from([0, 12, 0, 1]), answer, instance]);
}

test('nhận phản hồi Bonjour của FX9600 và bỏ quảng bá HTTP của thiết bị khác', () => {
  const services = ['_llrp._tcp.local', '_http._tcp.local'];
  for (const service of services) {
    assert.ok(phanHoiFx9600(ptr(service, 'FX96003BA63A'), id, service));
    assert.ok(!phanHoiFx9600(ptr(service, 'FX96003BA63A'), id + 1, service));
  }
  assert.ok(!phanHoiFx9600(ptr(services[1], 'Máy in kho'), id, services[1]));
  assert.ok(!phanHoiFx9600(ptr(services[0], 'FX75003BA63A'), id, services[0]));
});

test('bỏ gói Bonjour bị cắt hoặc tên DNS trỏ vòng', () => {
  const service = '_llrp._tcp.local';
  const packet = ptr(service, 'FX96003BA63A');
  for (let size = 0; size < packet.length; size++) {
    assert.ok(!phanHoiFx9600(packet.subarray(0, size), id, service));
  }
  packet.writeUInt16BE(0xc000 | (packet.length - 2), packet.length - 2);
  assert.ok(!phanHoiFx9600(packet, id, service));
});

const ethernet = host => ({ transport: 'ethernet', host, port: 5085 });

test('tự chọn FX9600 hợp lệ duy nhất trên Ethernet khi USB không sẵn sàng', async () => {
  const result = await chonFx9600TaiBan({
    usbReady: () => false,
    tim: async () => ['192.168.1.60', '192.168.1.61'],
    thu: async reader => {
      assert.equal(reader.transport, 'ethernet');
      if (reader.host !== '192.168.1.61') throw Error('Không phải FX9600 sẵn sàng');
      return { reader: { ...reader, macAddress: '0023683ba63a' } };
    },
    hoi: () => assert.fail('Một máy thì chuyển thẳng đến bước xác nhận'),
    bao: () => {},
  });
  assert.deepEqual(result.reader, { ...ethernet('192.168.1.61'), macAddress: '0023683ba63a' });
});

test('giữ đường cài USB đang hoạt động', async () => {
  const result = await chonFx9600TaiBan({
    usbReady: () => true,
    tim: () => assert.fail('USB sẵn sàng thì không cần dò mạng'),
    thu: async reader => ({ reader }),
    hoi: () => assert.fail('Chỉ có một đầu đọc USB'),
    bao: () => {},
  });
  assert.deepEqual(result.reader, { transport: 'usb', host: '169.254.10.1', port: 5085 });
});

test('báo đúng lỗi LLRP qua USB và thử lại sau khi đầu đọc sẵn sàng', async () => {
  const messages = [];
  let usbAttempts = 0;
  const result = await chonFx9600TaiBan({
    usbReady: () => true,
    tim: async () => [],
    thu: async reader => {
      if (++usbAttempts === 1) throw Object.assign(Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
      return { reader };
    },
    hoi: async () => {
      assert.match(messages.join('\n'), /USB Client.*169\.254\.10\.1:5085.*từ chối/);
      assert.match(messages.join('\n'), /LLRP.*Server.*Secure Mode/);
      return '';
    },
    bao: message => messages.push(message),
  });
  assert.equal(result.reader.transport, 'usb');
  assert.equal(usbAttempts, 2);
});

test('khi có nhiều máy, chọn theo số hoặc hủy trước khi ghép', async () => {
  const options = {
    usbReady: () => true,
    tim: async () => ['192.168.1.62', '192.168.1.61'],
    thu: async reader => {
      if (reader.transport === 'usb') throw Error('Chưa nối USB');
      return { reader: { ...reader, macAddress: reader.host.endsWith('61') ? '0023683ba63a' : '0023683ba63b' } };
    },
    bao: () => {},
  };
  const result = await chonFx9600TaiBan({ ...options, hoi: async message => {
    assert.match(message, /1\. FX9600.*A6:3A/);
    assert.match(message, /2\. FX9600.*A6:3B/);
    return '2';
  } });
  assert.equal(result.reader.host, '192.168.1.62');
  await assert.rejects(chonFx9600TaiBan({ ...options, hoi: async () => 'q' }), /Đã dừng/);
});

test('cho tìm lại sau khi cắm dây mà không cần nhập IP', async () => {
  let attempts = 0;
  const result = await chonFx9600TaiBan({
    usbReady: () => true,
    tim: async () => ++attempts === 1 ? [] : ['192.168.1.61'],
    thu: async reader => {
      if (reader.transport === 'usb') throw Error('Chưa nối USB');
      return { reader: { ...reader, macAddress: '0023683ba63a' } };
    },
    hoi: async message => { assert.match(message, /Enter để tìm lại/); return ''; },
    bao: () => {},
  });
  assert.equal(result.reader.host, '192.168.1.61');
  assert.equal(attempts, 2);
});
