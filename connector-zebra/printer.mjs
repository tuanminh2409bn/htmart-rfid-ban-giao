import { execFile } from 'node:child_process';
import { Socket, isIP } from 'node:net';
import { fileURLToPath } from 'node:url';
import { inTemZebra, kiemTraZebra, mayInUsb, mauSo12 } from '../poc/zt411-usb.mjs';

const timeout = 8000;
const identify = ['device.unique_id', 'device.product_name', 'head.resolution.in_dpi']
  .map(key => `! U1 getvar "${key}"\r\n`).join('');

function complete(reply, expected) {
  if (expected === 'status') {
    return /ERRORS:/.test(reply) && /WARNINGS:/.test(reply) &&
      (reply.match(/\x03/g)?.length ?? 0) >= 4;
  }
  return (reply.match(/"[^"]*"/g)?.length ?? 0) >= Number(expected);
}

function withSocket(socket, subscribe) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('Zebra không phản hồi trong 8 giây.')), timeout);
    function broken() { finish(new Error('Zebra đóng kết nối trước khi trao đổi xong.')); }
    function finish(error, value) {
      clearTimeout(timer);
      socket.removeListener('error', finish);
      socket.removeListener('close', broken);
      socket.removeAllListeners('data');
      if (error) reject(error);
      else resolve(value);
    }
    socket.once('error', finish);
    socket.once('close', broken);
    subscribe(finish);
  });
}

function exchangeTcp(socket, payload, expected) {
  if (expected === '0') {
    return withSocket(socket, finish => socket.end(payload, 'ascii', finish));
  }
  return withSocket(socket, finish => {
    let reply = '';
    socket.on('data', chunk => {
      reply += chunk.toString('ascii');
      if (reply.length > 16384) {
        finish(new Error('Dữ liệu phản hồi từ Zebra vượt giới hạn.'));
      } else if (complete(reply, expected)) {
        finish(null, reply);
      }
    });
    socket.write(payload, 'ascii');
  });
}

function tcp(serial, host, port) {
  if (!isIP(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Nhập địa chỉ IP của Zebra trên mạng kho và số cổng hợp lệ.');
  }
  return async (payload, expected) => {
    const socket = new Socket();
    // An error between exchanges is handled by the next exchange or by final cleanup.
    socket.on('error', () => {});
    try {
      await withSocket(socket, finish => socket.connect(port, host, () => finish()));
      const { serial: actual, model, dpi } = await docDinhDanh(socket);
      if (actual !== serial || !/^ZT411(?:R)?(?:-203dpi)?$/i.test(model ?? '') || dpi !== '203') {
        throw new Error('Máy ở địa chỉ IP này không khớp serial hoặc model ZT411R 203 dpi.');
      }
      return await exchangeTcp(socket, payload, expected);
    } finally {
      socket.destroy();
    }
  };
}

async function docDinhDanh(socket) {
  const identity = await exchangeTcp(socket, identify, '3');
  const [serial, model, dpi] = [...identity.matchAll(/"([^"]*)"/g)].map(match => match[1]);
  return { serial, model, dpi };
}

export async function nhanDangZebraTcp(host, port = 9100) {
  if (!isIP(host) || !Number.isInteger(port) || port < 1 || port > 65535) throw Error('Cần địa chỉ Ethernet hợp lệ của máy in.');
  const socket = new Socket();
  socket.on('error', () => {});
  try {
    await withSocket(socket, finish => socket.connect(port, host, finish));
    const { serial, model, dpi } = await docDinhDanh(socket);
    if (!/^[A-Z0-9]{1,64}$/.test(serial ?? '') || !/^ZT411(?:R)?(?:-203dpi)?$/i.test(model ?? '') || dpi !== '203') {
      throw Error('Thiết bị không phải máy in ZT411R RFID 203 dpi được hỗ trợ.');
    }
    return serial;
  } finally { socket.destroy(); }
}

function windowsUsb(serial) {
  const helper = fileURLToPath(new URL('./bin/HTMart.ZebraUsb.exe', import.meta.url));
  return (payload, expected) => new Promise((resolve, reject) => {
    const child = execFile(helper, [serial, expected], { timeout, windowsHide: true, maxBuffer: 65536 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr.trim() || 'Windows không trao đổi được với Zebra qua USB.', { cause: error }));
          return;
        }
        resolve(Buffer.from(stdout.trim(), 'base64').toString('ascii'));
      });
    child.stdin.on('error', () => {});
    child.stdin.end(Buffer.from(payload, 'ascii').toString('base64') + '\n');
  });
}

export function zebraPrinter(serial, transport = { type: 'usb' }) {
  if (typeof serial !== 'string' || !/^[A-Z0-9]{1,64}$/.test(serial)) {
    throw new Error('Nhập đúng serial máy in Zebra.');
  }
  if (transport?.type === 'usb' && process.platform === 'darwin') return mayInUsb(serial, mauSo12);
  let exchange;
  if (transport?.type === 'tcp') exchange = tcp(serial, transport.host, transport.port ?? 9100);
  else if (transport?.type === 'usb' && process.platform === 'win32') exchange = windowsUsb(serial);
  else throw new Error('Chọn USB trên Windows/macOS hoặc kết nối mạng TCP tới Zebra.');
  return {
    id: serial,
    templateId: mauSo12,
    docTrangThai: () => kiemTraZebra(exchange),
    inTem: (job, prepare) => inTemZebra(exchange, job, prepare),
  };
}
