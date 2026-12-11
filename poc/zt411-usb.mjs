import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';

const usbBackend = '/usr/libexec/cups/backend/usb';
const sgdKeys = [
  'odometer.rfid.valid_resettable', 'odometer.rfid.void_resettable', 'rfid.position.program',
  'rfid.reader_1.power.read', 'rfid.reader_1.power.write', 'ezpl.print_method',
  'media.speed', 'print.tone', 'zpl.relative_darkness', 'rfid.error.response',
];

export function danhSachZt411Usb() {
  const discovery = execFileSync(usbBackend, { encoding: 'utf8', timeout: 5000 });
  return discovery.split('\n').flatMap(line => {
    const uri = line.match(/^direct (usb:\/\/\S*ZT411R-203dpi\S*) /)?.[1];
    const serial = uri && new URL(uri).searchParams.get('serial');
    return /^[A-Z0-9]{1,64}$/.test(serial ?? '') ? [{ uri, serial }] : [];
  });
}

function diaChiMayIn(serial) {
  if (!/^[A-Z0-9]+$/.test(serial ?? '')) throw new Error('Cần số serial của ZT411R.');
  const results = danhSachZt411Usb().filter(item => item.serial === serial);
  if (results.length !== 1) throw new Error('Không tìm thấy đúng một ZT411R-203dpi có serial yêu cầu qua USB.');
  return results[0].uri;
}

async function traoDoi(uri, payload, readResponse = false) {
  const child = spawn(usbBackend, ['1', userInfo().username, 'HTMart ZT411R PoC', '1', 'usb-unidir=false'], {
    stdio: ['pipe', 'ignore', 'pipe', 'pipe'], env: { ...process.env, DEVICE_URI: uri },
    signal: AbortSignal.timeout(15000),
  });
  let reply = '';
  let diagnostic = '';
  let streamError;
  child.stdin.on('error', error => { streamError = error; });
  child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-4000); });
  child.stdio[3].on('data', chunk => { reply += chunk.toString(); });
  const close = once(child, 'close');
  async function send() {
    if (readResponse) {
      // CUPS keeps the printer's input and response channels open until stdin ends.
      await wait(350);
      reply = '';
      child.stdin.write(payload);
      await wait(800);
      child.stdin.end();
    } else child.stdin.end(payload);
  }
  const [[code]] = await Promise.all([close, send()]).catch(error => {
    throw new Error(`USB không hoàn tất: ${error.message}\n${diagnostic.trim()}`, { cause: error });
  });
  if (streamError || code !== 0) throw new Error(`USB báo lỗi (${code ?? streamError?.code}).\n${diagnostic.trim()}`);
  return reply;
}

export async function kiemTraZebra(exchange) {
  const status = await exchange('~HQES\r\n~HS\r\n', 'status');
  const errors = status.match(/ERRORS:\s*(\d) ([\dA-F]{8}) ([\dA-F]{8})/i);
  const warnings = status.match(/WARNINGS:\s*(\d) ([\dA-F]{8}) ([\dA-F]{8})/i);
  const host = status.match(/\x02(\d{3}(?:,\d+){11})\x03/)?.[1].split(',').map(Number);
  if (!errors || !warnings || !host) throw new Error('ZT411R chưa trả đủ ~HQES và ~HS.');

  const reply = await exchange(sgdKeys.map(key => `! U1 getvar "${key}"\r\n`).join(''), String(sgdKeys.length));
  const values = [...reply.matchAll(/"([^"]*)"/g)].map(match => match[1]);
  if (values.length !== sgdKeys.length || values.slice(0, 2).some(value => !/^\d+$/.test(value))) {
    throw new Error('ZT411R chưa trả đủ bộ đếm và cấu hình RFID.');
  }
  const [valid, voidCount, position, readPower, writePower, method, speed, darkness, relativeDarkness, rfidStatus] = values;
  return {
    errors: errors.slice(1).join(' '), warnings: warnings.slice(1).join(' '),
    lengthDots: host[3], queued: host[4], bufferFull: host[5] !== 0, partialFormat: host[7] !== 0,
    valid: Number(valid), void: Number(voidCount),
    position, readPower: Number(readPower), writePower: Number(writePower),
    method, speed: Number(speed), darkness: Number(darkness), relativeDarkness, rfidStatus,
  };
}

export const mauDevone = 'ZT411R-203-B12-v1';
export const mauSo12 = 'ZT411R-203-B12-N12-v1';

export function taoTem(barcode, darkness, expectedEpc, templateId = mauDevone) {
  const pattern = templateId === mauSo12 ? /^[0-9]{12}$/ : /^DEVONE-[A-Z0-9-]{5}$/;
  if (![mauDevone, mauSo12].includes(templateId) || typeof barcode !== 'string' ||
      barcode.length !== 12 || !pattern.test(barcode)) throw new Error('Mã vạch không khớp mẫu tem.');
  if (templateId === mauSo12 && !expectedEpc) throw new Error('Cần cấp riêng EPC 96 bit cho tem số.');
  const epc = expectedEpc ?? Buffer.from(barcode, 'ascii').toString('hex').toUpperCase();
  if (typeof epc !== 'string' || epc.length !== 24 || /[^0-9A-F]/.test(epc)) throw new Error('Cần EPC hex 96 bit.');
  const zpl = [
    '^XA', `^MD${24 - darkness}`, '^RS8,B12,,1,N', `^RFW,H,,,A^FD${epc}^FS`,
    `^FO131,45^A0N,26,16^FD${barcode}^FS`, `^FO131,82^BY2^BCN,75,N,N,N,N^FD${barcode}^FS`,
    '^PQ1', '^XZ', '',
  ].join('\r\n');
  return { barcode, epc, zpl };
}

function sanSang(status) {
  const clear = '0 00000000 00000000';
  return status.errors === clear && status.warnings === clear && status.queued === 0 &&
    status.bufferFull === false && status.partialFormat === false && ['', 'RFID OK'].includes(status.rfidStatus);
}

export function mayInXacNhanMotTem(before, after) {
  return sanSang(after) && after.valid === before.valid + 1 && after.void === before.void;
}

export async function inMotTem(transport, { barcode, expectedEpc, templateId }, truocKhiGui) {
  const before = await transport.trangThai();
  kiemTraVatTu(before);
  const label = taoTem(barcode, before.darkness, expectedEpc, templateId);
  const intent = { ...label, before };
  await truocKhiGui(intent);
  await transport.gui(label.zpl);
  const after = await transport.trangThai();
  try {
    if (!after.queued && !after.partialFormat && after.relativeDarkness !== before.relativeDarkness) {
      await transport.khoiPhucDoDam(before.relativeDarkness);
    }
    if (!mayInXacNhanMotTem(before, after)) {
      throw new Error(`Bộ đếm hoặc trạng thái chưa xác nhận một tem. ${JSON.stringify(after)}`);
    }
  } catch (error) {
    error.printerAfter = after;
    throw error;
  }
  return { after, relativeDarknessRestored: before.relativeDarkness };
}

export function kiemTraVatTu(before) {
  if (!sanSang(before) || before.lengthDots !== 177 || before.position !== 'B12' ||
      before.readPower !== 19 || before.writePower !== 21 || before.method !== 'thermal trans' ||
      before.speed !== 2 || ![20, 24].includes(before.darkness) || !/^-?\d{1,3}$/.test(before.relativeDarkness)) {
    throw new Error(`Cấu hình hoặc trạng thái máy in khác bài thử. ${JSON.stringify(before)}`);
  }
  return before;
}

export function inTemZebra(exchange, job, truocKhiGui) {
  return inMotTem({
    trangThai: () => kiemTraZebra(exchange),
    gui: zpl => exchange(zpl, '0'),
    async khoiPhucDoDam(value) {
      const reply = await exchange(
        `! U1 setvar "zpl.relative_darkness" "${value}"\r\n! U1 getvar "zpl.relative_darkness"\r\n`, '1');
      if (reply.trim() !== JSON.stringify(value)) throw new Error('Chưa xác nhận khôi phục độ đậm tương đối.');
    },
  }, job, truocKhiGui);
}

const ketNoiUsb = uri => (payload, expected) => traoDoi(uri, payload, expected !== '0');

export function mayInUsb(serial, templateId = mauDevone) {
  if (typeof serial !== 'string' || !/^[A-Z0-9]+$/.test(serial)) throw new Error('Cần số serial của ZT411R.');
  return {
    id: serial, templateId,
    kiemTraKetNoi() { diaChiMayIn(serial); },
    docTrangThai() { return kiemTraZebra(ketNoiUsb(diaChiMayIn(serial))); },
    inTem(job, truocKhiGui) {
      return inTemZebra(ketNoiUsb(diaChiMayIn(serial)), job, truocKhiGui);
    },
  };
}

async function inVoiNhatKy(serial, barcode, journal) {
  let log;
  try {
    const result = await mayInUsb(serial).inTem({ barcode }, intent => {
      const entry = { serial, ...intent, status: 'can-doi-chieu' };
      writeFileSync(journal, JSON.stringify(entry) + '\n', { flag: 'wx', mode: 0o600, flush: true });
      log = entry;
    });
    const done = { ...log, ...result, status: 'cho-doc-lai' };
    appendFileSync(journal, JSON.stringify(done) + '\n', { flush: true });
    return done;
  } catch (error) {
    if (!log) throw error;
    throw new Error(`Cần kiểm tra đầu ra và nhật ký ${journal} trước khi xử lý tiếp. ${error.message}`);
  }
}

if (import.meta.main) {
  try {
    const [operation, serial, barcode, journal] = process.argv.slice(2);
    if (operation !== 'status' && (operation !== 'print' || !barcode || !journal)) {
      throw new Error('Cách dùng: node poc/zt411-usb.mjs status <serial> hoặc print <serial> <barcode> <journal.jsonl>');
    }
    console.log(JSON.stringify(operation === 'status'
      ? await mayInUsb(serial).docTrangThai() : await inVoiNhatKy(serial, barcode, journal)));
  } catch (error) {
    console.error(error.code === 'EEXIST' ? `Tác vụ đã có nhật ký tại ${error.path}.` : error.message);
    process.exitCode = 1;
  }
}
