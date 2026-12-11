import { once } from 'node:events';
import { createConnection } from 'node:net';
import { networkInterfaces } from 'node:os';
import { checkServerIdentity, connect as connectTls } from 'node:tls';
import { docThamSo } from './fx9600-report.mjs';

const readerIp = '169.254.88.229';
const legacyMac = 'c47dcc8358e5';
export const durationMs = 6000;
const empty = Buffer.alloc(0);

function u16(value) {
  const buffer = Buffer.alloc(2);
  buffer.writeUInt16BE(value);
  return buffer;
}

export function u32(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value);
  return buffer;
}

function tlv(type, ...parts) {
  const data = Buffer.concat(parts);
  return Buffer.concat([u16(type), u16(data.length + 4), data]);
}

function parameters(data, type) {
  return Array.from(docThamSo(data)).filter(([key]) => key === type).map(([, value]) => value);
}

function required(data, type) {
  const matches = parameters(data, type);
  if (matches.length !== 1) throw new Error(`Cần đúng một tham số LLRP loại ${type}.`);
  return matches[0];
}

// Handle fragmented TCP headers/bodies and multiple LLRP frames in a single read.
export async function* docKhungLlrp(socket) {
  let pending = empty;
  for await (const chunk of socket) {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    while (pending.length >= 10) {
      const type = pending.readUInt16BE();
      const size = pending.readUInt32BE(2);
      if (type >>> 10 !== 1 || size < 10 || size > 1024 * 1024) throw new Error('Header LLRP sai.');
      if (pending.length < size) break;
      yield { type: type & 1023, id: pending.readUInt32BE(6), body: pending.subarray(10, size) };
      pending = pending.subarray(size);
    }
  }
  throw new Error('FX9600 đã đóng kết nối LLRP.');
}

export const fx9600UsbHost = '169.254.10.1';
const fx9600UsbPeer = '169.254.10.102';

export function coMangUsbFx9600(interfaces = networkInterfaces()) {
  return Object.values(interfaces).flat().some(address => address?.address === fx9600UsbPeer && !address.internal);
}

export function thamSoMangFx9600(reader, interfaces = networkInterfaces()) {
  const { transport = 'ethernet', host, port = 5085 } = reader;
  if (transport === 'ethernet') return { host, port };
  if (transport !== 'usb' || (host !== undefined && host !== fx9600UsbHost)) {
    throw Error('Chọn Ethernet hoặc USB mạng ảo của FX9600 tại ' + fx9600UsbHost + '.');
  }
  if (!coMangUsbFx9600(interfaces)) {
    throw Error('Máy tính chưa có giao diện mạng USB của FX9600 tại ' + fx9600UsbPeer + '.');
  }
  return { host: fx9600UsbHost, port, localAddress: fx9600UsbPeer };
}

export async function ketNoiFx9600({ host = readerIp, port = 5084, ca, servername, localAddress, fingerprint } = {}) {
  const checkIdentity = fingerprint ? (name, cert) => checkServerIdentity(name, cert) ??
    (cert.fingerprint256?.replaceAll(':', '').toLowerCase() === fingerprint ? undefined : Error('Vân tay chứng chỉ FX9600 đã thay đổi.')) : undefined;
  const socket = ca
    ? connectTls({ host, port, ca, servername, localAddress, minVersion: 'TLSv1.2', ...(checkIdentity && { checkServerIdentity: checkIdentity }) })
    : createConnection({ host, port, localAddress });
  socket.setTimeout(5000, () => socket.destroy(new Error('FX9600 hết thời gian phản hồi.')));
  const messages = docKhungLlrp(socket);
  let sequence = 0;
  function send(type, id, body) {
    socket.write(Buffer.concat([u16(1024 + type), u32(10 + body.length), u32(id), body]));
  }
  try {
    await once(socket, ca ? 'secureConnect' : 'connect');
    const { value: hello } = await messages.next();
    if (hello.type !== 63 || required(required(hello.body, 246), 256).readUInt16BE() !== 0) {
      throw new Error('FX9600 chưa chấp nhận phiên LLRP.');
    }
  } catch (error) {
    socket.destroy();
    throw error;
  }

  return {
    socket,
    onReport() {},
    async request(type, body = empty, responseType = type + 10) {
      const id = ++sequence;
      send(type, id, body);
      const timer = setTimeout(() => socket.destroy(new Error(`Lệnh LLRP ${type} hết thời gian chờ.`)), 5000);
      try {
        while (true) {
          const { value: msg, done } = await messages.next();
          if (done) throw new Error('Phiên LLRP đã đóng.');
          if (msg.type === 61) this.onReport(msg.body.toString('hex'));
          else if (msg.type === 62) send(72, msg.id, empty);
          else if (msg.id === id && (msg.type === responseType || msg.type === 100)) {
            const status = required(msg.body, 287);
            const code = status.readUInt16BE();
            if (code || msg.type === 100) throw new Error(`Lệnh LLRP ${type} trả lỗi ${code}.`);
            return msg.body;
          }
        }
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function dinhDanhMacFx9600(value) {
  if (typeof value !== 'string' || !/^(?:[0-9a-f]{12}|[0-9a-f]{2}(?::[0-9a-f]{2}){5}|[0-9a-f]{2}(?:-[0-9a-f]{2}){5})$/i.test(value)) {
    throw Error('Cần địa chỉ MAC đầy đủ in trên FX9600.');
  }
  const mac = value.replace(/[:-]/g, '').toLowerCase();
  if (mac === '000000000000' || (parseInt(mac.slice(0, 2), 16) & 1)) throw Error('Địa chỉ MAC FX9600 không hợp lệ.');
  return mac;
}

export async function docMacFx9600(reader) {
  const config = await reader.request(2, Buffer.alloc(7));
  const identity = required(config, 218).toString('hex');
  const short = /^000006([a-f0-9]{12})$/.exec(identity);
  const extended = /^000008([a-f0-9]{6})fff[ef]([a-f0-9]{6})$/.exec(identity);
  if (short) return dinhDanhMacFx9600(short[1]);
  if (extended) return dinhDanhMacFx9600(extended[1] + extended[2]);
  throw Error('Đầu đọc chưa trả địa chỉ MAC hợp lệ qua LLRP.');
}

export async function kiemModelFx9600(reader) {
  const abilities = required(await reader.request(1, Buffer.from([1])), 137);
  if (abilities.length < 14 || ![96004, 96008].includes(abilities.readUInt32BE(8))) {
    throw Error('Đầu đọc không báo model FX9600 qua LLRP.');
  }
}

export async function trangThaiDauDoc(reader, expectedMac = legacyMac) {
  const mac = dinhDanhMacFx9600(expectedMac);
  const config = await reader.request(2, Buffer.alloc(7)); // GET_READER_CONFIG, all
  const identity = required(config, 218).toString('hex');
  const eui64 = marker => `000008${mac.slice(0, 6)}${marker}${mac.slice(6)}`;
  if (![ `000006${mac}`, eui64('ffff'), eui64('fffe') ].includes(identity)) {
    throw new Error('Định danh LLRP không khớp MAC của FX9600 đã cấu hình.');
  }
  const antenna = parameters(config, 221).find((value) => value.readUInt16BE(1) === 1);
  const connected = Boolean(antenna && (antenna[0] & 0x80));
  const region = required(await reader.request(1, Buffer.from([3])), 143); // RegulatoryCapabilities
  if (region.readUInt16BE() !== 704) throw new Error('Mã quốc gia đầu đọc khác 704.');
  const band = required(region.subarray(4), 144);
  const power = parameters(band, 145).find((entry) => entry.readInt16BE(2) === 1800);
  if (!power) throw new Error('FX9600 chưa cung cấp mức 18 dBm.');
  const port = parameters(config, 222).find((value) => value.readUInt16BE() === 1);
  if (!port) throw new Error('FX9600 thiếu cấu hình ANT 1.');
  const transmitter = required(port.subarray(2), 224);
  return { connected, channel: transmitter.subarray(0, 4), powerIndex: power.readUInt16BE() };
}

export async function danhSachLuot(reader) {
  const result = await reader.request(26); // GET_ROSPECS
  return parameters(result, 177).map((value) => ({ id: value.readUInt32BE(), state: value[5] }));
}

export function taoLuotDoc(id, { channel, powerIndex }) {
  // Start by command; the reader itself stops RF after six seconds, including if TCP drops.
  const boundary = tlv(178, tlv(179, Buffer.from([0])), tlv(182, Buffer.from([1]), u32(durationMs)));
  const tx = tlv(224, channel, u16(powerIndex));
  const inventory = tlv(186, u16(1), Buffer.from([1]), tlv(222, u16(1), tx));
  const ai = tlv(183, u16(1), u16(1), tlv(184, Buffer.alloc(5)), inventory);
  // ROSpecID, antenna, peak RSSI, tag seen count. Report on five tag records or at end.
  const report = tlv(237, Buffer.from([2]), u16(5), tlv(238, u16(0x9480)));
  return tlv(177, u32(id), Buffer.from([0, 0]), boundary, ai, report);
}
