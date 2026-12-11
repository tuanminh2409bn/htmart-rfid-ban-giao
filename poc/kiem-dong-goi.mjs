import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { danhSachLuot, ketNoiFx9600, thamSoMangFx9600, trangThaiDauDoc } from './fx9600-llrp.mjs';
import { donLuot, quet } from './fx9600-live.mjs';
import { docBaoCaoFx9600 } from './fx9600-report.mjs';
import { dinhDanh, maEpc } from './nhap-kho.mjs';

export function docLoEpcDongGoi(capture) {
  if (capture?.status !== 'completed') throw new Error('Lượt đọc chưa hoàn tất.');
  const { antenna, ro_spec_id: specId, raw_reports: reports, remaining_rospecs: remaining } = capture;
  if (antenna !== 1 || !Number.isInteger(specId) || specId < 1 || specId > 0xffffffff || !Array.isArray(reports)) {
    throw new Error('Lượt đọc FX9600 sai cấu hình ANT 1 hoặc thiếu mã ROSpec.');
  }
  if (!Array.isArray(remaining) || remaining.includes(specId)) throw new Error('FX9600 chưa xác nhận đã dọn ROSpec.');
  const epcs = new Set();
  for (const report of reports) {
    for (const observation of docBaoCaoFx9600(report)) {
      if (observation.runId !== String(specId)) continue;
      if (observation.antenna !== antenna) throw new Error('Báo cáo của lượt đọc thiếu hoặc sai cổng anten.');
      epcs.add(maEpc(observation.epc));
    }
  }
  return [...epcs];
}

export async function docEpcTaiBan(config, signal) {
  const { servername, caFile, fingerprint } = config;
  const network = thamSoMangFx9600(config);
  const { host, port } = network;
  if (!host || !servername || !caFile || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Khai báo host, port, servername và caFile cho LLRP qua TLS.');
  }
  const options = { ...network, servername, fingerprint, ca: await readFile(caFile) };
  signal.throwIfAborted();
  let reader = await ketNoiFx9600(options);
  try {
    const settings = await trangThaiDauDoc(reader, config.macAddress);
    if (!settings.connected) throw new Error('FX9600 báo ANT 1 chưa có anten.');
    if ((await danhSachLuot(reader)).length) throw new Error('Đầu đọc đang có ROSpec khác.');
    signal.throwIfAborted();
    const id = randomInt(1, 0x100000000);
    const capture = { antenna: 1, ro_spec_id: id, raw_reports: [] };
    let reportBytes = 0;
    reader.onReport = hex => {
      reportBytes += hex.length / 2;
      if (reportBytes <= 1024 * 1024) capture.raw_reports.push(hex);
    };
    try {
      await quet(reader, settings, capture, false, signal);
      capture.status = 'completed';
    } finally {
      if (reader.socket.destroyed) {
        reader = await ketNoiFx9600(options);
        await trangThaiDauDoc(reader, config.macAddress);
      }
      await donLuot(reader, id, capture);
    }
    if (reportBytes > 1024 * 1024) throw new Error('Lượt đọc vượt giới hạn báo cáo của bàn.');
    return docLoEpcDongGoi(capture);
  } finally {
    reader.socket.destroy();
  }
}

export class LoiKiemDongGoi extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function chuanBiKiemDongGoi({ origin, token, warehouseId, receiptId, signal }) {
  dinhDanh(warehouseId);
  dinhDanh(receiptId);
  const base = new URL(origin);
  const local = base.protocol === 'http:' && base.hostname === '127.0.0.1';
  if ((base.protocol !== 'https:' && !local) ||
      base.username || base.password || base.search || base.hash ||
      !['/', '/api/backend', '/api/backend/'].includes(base.pathname)) {
    throw new Error('Backend phải là HTTPS hoặc HTTP loopback để chạy thử.');
  }
  if (typeof token !== 'string' || !token || /\s/.test(token)) throw new Error('Cần phiên của nhân viên kho.');
  const path = `${base.href.replace(/\/$/, '')}/receipts/${receiptId}`;

  async function request(url, body) {
    const response = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
    });
    const result = await response.json();
    if (!response.ok) {
      const code = result.code ?? 'PACKING_CHECK_FAILED';
      throw new LoiKiemDongGoi(response.status, code, `Backend trả HTTP ${response.status} (${code}).`);
    }
    if (result.warehouseId !== warehouseId || (result.id ?? result.receiptId) !== receiptId) {
      throw new Error('Phản hồi không khớp kho và phiếu đã chọn.');
    }
    return result;
  }

  const receipt = await request(path);
  const checkPath = path + '/packing-check';
  await request(checkPath, { epcs: [] }); // Verify permission and a tracked outbound receipt before enabling RF.
  const recheckReceipt = async () => {
    if (JSON.stringify(await request(path)) !== JSON.stringify(receipt)) {
      throw new LoiKiemDongGoi(409, 'PACKING_RECEIPT_CHANGED', 'Phiếu đã thay đổi. Mở lại phiếu rồi kiểm bằng lượt đọc mới.');
    }
  };
  return { recheckReceipt, check: epcs => request(checkPath, { epcs }) };
}

async function docLoChoPhieu({ recheckReceipt }, read) {
  const epcs = await read();
  if (Buffer.byteLength(JSON.stringify({ epcs })) > 16 * 1024) throw new Error('Lô EPC vượt kích thước API kiểm đơn.');
  await recheckReceipt();
  return epcs;
}

export async function docEpcPhieuDongGoi(params, read) {
  return docLoChoPhieu(await chuanBiKiemDongGoi(params), read);
}

export async function kiemDongGoiTaiBan(params, read) {
  const context = await chuanBiKiemDongGoi(params);
  const epcs = await docLoChoPhieu(context, read);
  const report = await context.check(epcs);
  const { recheckReceipt } = context;
  await recheckReceipt();
  return report;
}

if (import.meta.main) {
  const [configFile, receiptId, ...args] = process.argv.slice(2);
  const replay = args.length === 2 && args[0] === '--phat-lai';
  try {
    if (!configFile || !receiptId || (args.length && !replay)) {
      throw new Error('Dùng node poc/kiem-dong-goi.mjs <cấu hình.json> <mã phiếu> [--phat-lai <lượt.json>].');
    }
    const { origin, warehouseId, reader } = JSON.parse(await readFile(configFile, 'utf8'));
    const stop = new AbortController();
    const interrupt = () => stop.abort(new Error('Đã ngắt lượt theo yêu cầu.'));
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', interrupt);
    try {
      const read = replay
        ? async () => docLoEpcDongGoi(JSON.parse(await readFile(args[1], 'utf8')))
        : () => docEpcTaiBan(reader, stop.signal);
      const result = await kiemDongGoiTaiBan({
        origin, warehouseId, receiptId, token: process.env.HTMART_PACKING_TOKEN, signal: stop.signal,
      }, read);
      console.log(JSON.stringify({ source: replay ? 'replay' : 'fx9600', result }, null, 2));
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
