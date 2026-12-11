import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { xuatCsvGiaoDichKho, xuatCsvTonTheoCaThe } from './bao-cao-csv.mjs';
import { baoCaoChenhLechKiemKe, xuatCsvChenhLechKiemKe } from './bao-cao-kiem-ke.mjs';
import { taoSoCanhBaoTonKho } from './canh-bao-ton-kho.mjs';
import { docBaoCaoFx9600, LoiBaoCaoLlrp } from './fx9600-report.mjs';
import { taoSoKiemKe } from './kiem-ke.mjs';
import { xlsxMime, xuatXlsxLichSuQuet } from './lich-su-quet-xlsx.mjs';
import { taoSoNhapDanhMuc } from './nhap-danh-muc.mjs';
import { dinhDanh, LoiNhapKho, taoSoNhapKho } from './nhap-kho.mjs';
import { dauNhatKyCoTaiKhoan, moNhatKy } from './nhat-ky-nhap-kho.mjs';
import { locBangChungCanhBaoTem, taoSoCanhBaoTem, xuatCsvCanhBaoTem } from './p33-lich-su.mjs';
import { taoSoPhienQuet } from './phien-quet.mjs';
import { quyenTheoVaiTro, taoSoTaiKhoan } from './tai-khoan.mjs';
import { mayInMoPhong, taoWorkerInTem } from './worker-in-tem.mjs';
import { mayInUsb } from './zt411-usb.mjs';
import { taoSoDongGoiThu } from './xac-nhan-dong-goi-thu.mjs';

const maxBodyBytes = 16 * 1024;
const chotPhieuPath = /^\/receipts\/([^/]+)\/post$/;
const quetPhieuPath = /^\/receipts\/([A-Za-z0-9_-]{1,64})\/scans$/;
const dongGoiThuPath = /^\/internal\/packing-trial\/receipts\/([A-Za-z0-9_-]{1,64})(?:\/(check|confirm|handover))?$/;
const docLaiTemPath = /^\/print-jobs\/([A-Za-z0-9_-]{1,64})\/verify$/;
const xemKiemKePath = /^\/inventory-counts\/[A-Za-z0-9_-]{1,64}$/;
const quetKiemKePath = /^\/inventory-counts\/[A-Za-z0-9_-]{1,64}\/observations$/;
const taoKePath = /^\/v1\/warehouses\/([^/?]+)\/locations$/;
const datKePath = /^\/v1\/warehouses\/([^/?]+)\/item-locations$/;
const datSoLuongKePath = /^\/v1\/warehouses\/([^/?]+)\/quantity-locations$/;
const taoDiemPath = /^\/v1\/warehouses\/([^/?]+)\/control-points$/;
const ghiDocMoPhongPath = /^\/v1\/warehouses\/([^/?]+)\/control-points\/simulated-reads$/;
const xacNhanCanhBaoTemPath = /^\/v1\/warehouses\/([^/?]+)\/tag-alerts\/acknowledge$/;
const idempotentWrites = [
  taoKePath,
  datKePath,
  datSoLuongKePath,
  taoDiemPath,
  xacNhanCanhBaoTemPath,
  /^\/receipts\/[^/]+\/(scans|post|cancel|reverse)$/,
  /^\/inventory-counts\/[^/]+\/(observations|post)$/,
  /^\/catalog-imports\/[^/]+\/approve$/,
  /^\/warehouses\/[^/]+\/stock-alerts\/(rules|acknowledge)$/,
  /^\/scan-sessions\/[^/]+\/(observations|llrp-reports)$/,
  /^\/print-jobs\/[^/]+\/(verify|reject)$/,
];
const reportFilters = new Set(['sku', 'fromDate', 'toDate']);
const hourMs = 60 * 60 * 1000;

export function phamViThietBi(method, path, { collector = false, pairedHandheld = false } = {}) {
  if (method === 'GET' && path === '/ready') return { ready: true };
  if (pairedHandheld && ((method === 'GET' && xemKiemKePath.test(path)) ||
      (method === 'POST' && quetKiemKePath.test(path)))) return { inventory: true };
  if (method !== 'POST') return;
  const receiptId = quetPhieuPath.exec(path)?.[1];
  if (receiptId) return { grant: receiptId };
  const printJobId = docLaiTemPath.exec(path)?.[1];
  if (printJobId) return { grant: 'print:' + printJobId, readback: true };
  if (collector && /^\/scan-sessions\/[A-Za-z0-9_-]{1,64}\/(observations|llrp-reports)$/.test(path)) return { collector: true };
}

function docNgayVietNam(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) {
    throw new LoiNhapKho('INVALID_REPORT_FILTER', 400);
  }
  const utcMidnight = Date.parse(value + 'T00:00:00.000Z');
  if (!Number.isFinite(utcMidnight) || new Date(utcMidnight).toISOString().slice(0, 10) !== value) {
    throw new LoiNhapKho('INVALID_REPORT_FILTER', 400);
  }
  return utcMidnight - 7 * hourMs;
}

function kyBaoCao(fromDate, toDate) {
  if (fromDate === null && toDate === null) return;
  if (fromDate === null || toDate === null || fromDate > toDate) throw new LoiNhapKho('INVALID_REPORT_FILTER', 400);
  return { start: docNgayVietNam(fromDate), end: docNgayVietNam(toDate) + 24 * hourMs };
}

function docBoLocBaoCao(query) {
  const filters = new URLSearchParams(query);
  for (const key of filters.keys()) {
    if (!reportFilters.has(key) || filters.getAll(key).length > 1) {
      throw new LoiNhapKho('INVALID_REPORT_FILTER', 400);
    }
  }
  const sku = filters.get('sku') ?? undefined;
  return { sku, period: kyBaoCao(filters.get('fromDate'), filters.get('toDate')) };
}

function docMotBoLocBaoCao(query, key) {
  const filters = new URLSearchParams(query);
  const value = filters.get(key) ?? undefined;
  if (filters.size !== (value === undefined ? 0 : 1)) throw new LoiNhapKho('INVALID_REPORT_FILTER', 400);
  return value;
}

function boLocTrang(query, allowed) {
  const filters = new URLSearchParams(query);
  for (const [key, value] of filters) {
    if (!allowed.includes(key) || filters.getAll(key).length !== 1 || value.length > 128) {
      throw new LoiNhapKho('INVALID_REPORT_FILTER', 400);
    }
  }
  return filters;
}

function docTruyVanTraCuu(query) {
  const invalid = () => new LoiNhapKho('INVALID_LOOKUP_QUERY', 400);
  const filter = /^(sku|barcode|serial|epc)=([^&]+)$/.exec(query ?? '');
  if (!filter) throw invalid();
  const [, field, raw] = filter;
  try {
    return [field, decodeURIComponent(raw.replaceAll('+', ' '))];
  } catch (error) {
    if (error instanceof URIError) throw invalid();
    throw error;
  }
}

function soTrang(filters, key, fallback, max = Number.MAX_SAFE_INTEGER) {
  if (!filters.has(key)) return fallback;
  const raw = filters.get(key);
  const n = Number(raw);
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(n) || n > max) {
    throw new LoiNhapKho('INVALID_REPORT_FILTER', 400);
  }
  return n;
}

function docBoLocKe(query, stock) {
  const allowed = ['locationId', 'page', 'limit'];
  if (stock) allowed.push('unassigned', 'sku');
  const filters = boLocTrang(query, allowed);
  const locationId = filters.has('locationId') ? dinhDanh(filters.get('locationId')) : undefined;
  const unassigned = filters.has('unassigned');
  if (unassigned && (filters.get('unassigned') !== 'true' || locationId !== undefined)) {
    throw new LoiNhapKho('INVALID_REPORT_FILTER', 400);
  }
  return { locationId, unassigned, sku: filters.has('sku') ? dinhDanh(filters.get('sku')) : undefined,
    page: soTrang(filters, 'page', 1), limit: soTrang(filters, 'limit', 50, 100) };
}

function docBoLocCanhBaoTem(query, exportCsv) {
  const allowed = ['fromDate', 'toDate', 'status'];
  if (!exportCsv) allowed.push('page', 'limit');
  const filters = boLocTrang(query, allowed);
  const status = filters.get('status');
  if (status !== null && !['open', 'acknowledged'].includes(status)) throw new LoiNhapKho('INVALID_REPORT_FILTER', 400);
  return { status, period: kyBaoCao(filters.get('fromDate'), filters.get('toDate')),
    page: soTrang(filters, 'page', 1), limit: soTrang(filters, 'limit', 50, 100) };
}

function duocKho(actor, id) {
  return actor.isAdmin === true || (id !== undefined && actor.warehouseIds.includes(id));
}

function coQuyenTaiKho(actor, permission, warehouseId) {
  if (!actor.warehouseRoles) return actor[permission] === true;
  if (!Object.hasOwn(actor.warehouseRoles, warehouseId)) return false;
  return quyenTheoVaiTro(actor.warehouseRoles[warehouseId])[permission] === true;
}

function locKiemKe(result, actor) {
  const misplaced = result.misplaced.filter(row => duocKho(actor, row.warehouseId));
  const approval = result.approval;
  return {
    ...result, misplaced, observedCount: result.observedCount - (result.misplaced.length - misplaced.length),
    ...(approval ? { approval: {
      ...approval,
      adjustments: approval.adjustments.filter(row =>
        [row.fromWarehouseId, row.toWarehouseId].filter(Boolean).every(id => duocKho(actor, id))),
    } } : {}),
  };
}

function tomTatKiemKeThietBi(count) {
  const { id, warehouseId, status, expectedCount, observedCount, matched, missing, extra, unknown } = count;
  return {
    id, warehouseId, status, expectedCount, observedCount,
    matchedCount: matched.length, missingCount: missing.length, extraCount: extra.length,
    unknownBarcodeCount: unknown.barcodes.length, unknownEpcCount: unknown.epcs.length,
  };
}

function traJson(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

function traCsv(response, filename, csv) {
  response.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
  }).end(csv);
}

function traCsvNhapXuatTon(response, { warehouseId, rows }) {
  const fields = ['sku', 'opening', 'inbound', 'outbound', 'transferIn', 'transferOut', 'adjustment', 'closing'];
  // Warehouse and SKU identifiers contain only letters, digits, underscores and hyphens.
  const lines = [
    ['warehouseId', ...fields].join(','),
    ...rows.map(row => [warehouseId, ...fields.map(field => row[field])].join(',')),
  ];
  traCsv(response, `stock-movements-${warehouseId}.csv`, lines.join('\r\n') + '\r\n');
}

export async function docJson(request) {
  const contentType = request.headers['content-type']?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    request.resume();
    throw new LoiNhapKho('JSON_REQUIRED', 415);
  }
  let bytes = 0;
  const chunks = [];
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes <= maxBodyBytes) chunks.push(chunk);
  }
  if (bytes > maxBodyBytes) throw new LoiNhapKho('BODY_TOO_LARGE', 413);

  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new LoiNhapKho('INVALID_JSON', 400);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new LoiNhapKho('OBJECT_REQUIRED', 400);
  }
  return value;
}

export function taoDichVuNhapKho({
  tepNhatKy, referenceId, mayIn = mayInMoPhong(), taiKhoan, xacThucNguoiSuaPhieu, xacThucNguoiDung = xacThucNguoiSuaPhieu,
  gioMayChu = () => new Date(), thietBiTc22r, moSo = tepNhatKy ? replay => moNhatKy(tepNhatKy, replay, referenceId) : undefined,
  printTargets = [], p33Simulation = false, localPrintWarehouse, packingTrial = false,
} = {}) {
  if (taiKhoan && !moSo) throw new Error('Chế độ có tài khoản yêu cầu nhật ký SQLite.');
  if (thietBiTc22r && !taiKhoan) throw new Error('HTTPS TC22R yêu cầu bản cài có tài khoản và SQLite.');
  if (p33Simulation && !taiKhoan) throw new Error('Mô phỏng P33 yêu cầu bản cài có tài khoản và SQLite.');
  if (packingTrial && (!taiKhoan || !moSo)) throw new Error('Bàn đóng gói cần tài khoản và nhật ký.');
  const audit = [];
  const seenRequests = new Set();
  function ghiAudit(entry) {
    let requestKind;
    if (entry.requestId && idempotentWrites.some(pattern => pattern.test(entry.action))) {
      // Both scan-session input formats share the same persisted request namespace.
      const action = entry.action.replace(/^(\/scan-sessions\/[^/]+)\/llrp-reports$/, '$1/observations');
      const key = JSON.stringify([action, entry.requestId]);
      requestKind = seenRequests.has(key) ? 'retry' : 'first';
      seenRequests.add(key);
    }
    audit.push({ entry, requestKind });
  }

  function trangAudit(query) {
    const filters = boLocTrang(query, ['limit', 'before', 'requestId', 'receiptId', 'fromDate', 'toDate']);
    const limit = soTrang(filters, 'limit', 100, 100);
    const before = soTrang(filters, 'before', audit.length + 1);
    const receipt = filters.has('receiptId') ? dinhDanh(filters.get('receiptId')) : undefined;
    const requestId = filters.has('requestId') ? dinhDanh(filters.get('requestId')) : undefined;
    const from = filters.has('fromDate') ? docNgayVietNam(filters.get('fromDate')) : -Infinity;
    const end = filters.has('toDate') ? docNgayVietNam(filters.get('toDate')) + 24 * hourMs : Infinity;
    if (from >= end) throw new LoiNhapKho('INVALID_REPORT_FILTER', 400);
    const entries = [];
    for (let sequence = Math.min(audit.length, before - 1); sequence > 0; sequence--) {
      const { entry, requestKind } = audit[sequence - 1];
      if (requestId && entry.requestId !== requestId) continue;
      if (receipt && (entry.resourceId !== receipt || !/^(?:\/v1)?\/receipts(?:\/|$)/.test(entry.action))) continue;
      const time = Date.parse(entry.at);
      if (time < from || time >= end) continue;
      if (entries.length === limit) return { entries, nextBefore: entries.at(-1).sequence };
      entries.push({ ...entry, sequence, ...(requestKind ? { requestKind } : {}) });
    }
    return { entries, nextBefore: null };
  }
  let hasSecurityMarker = false;
  const canhBao = taoSoCanhBaoTonKho();
  const so = taoSoNhapKho({ sauKhiGhiTon: canhBao.ghiNhanTon });
  const canhBaoTem = taoSoCanhBaoTem(so.traTrangThaiTem);
  const nhapDanhMuc = taoSoNhapDanhMuc(so);
  const kiemKe = taoSoKiemKe(so);
  const phienQuet = taoSoPhienQuet(so.nhanEpcKhop, so.thongTinTemLucQuet);
  function khoCoTheXem(actor) {
    return actor.isAdmin
      ? [...new Set([...taiKhoan.danhSachKho(), ...so.danhSachKhoCoSo(), ...phienQuet.danhSachKhoCoPhien()])]
      : [...actor.warehouseIds];
  }
  let dungPhucVu = false;
  const buocDongGoi = '@packing-trial';
  const dongGoiThu = taoSoDongGoiThu(so, event => {
    try {
      nhatKy.ghi(buocDongGoi, event);
    } catch (error) {
      dungPhucVu = true;
      console.error(error);
      throw new LoiNhapKho('STORAGE_UNAVAILABLE', 503);
    }
  }, { persistReads: packingTrial && !tepNhatKy });
  let dangDong = false;
  let dangIn;
  const buocIn = '@print-worker';
  const worker = taoWorkerInTem(so, mayIn, body => {
    if (dungPhucVu) throw new LoiNhapKho('STORAGE_UNAVAILABLE', 503);
    try {
      nhatKy.ghi(buocIn, body);
    } catch (error) {
      dungPhucVu = true;
      throw error;
    }
  }, printTargets, localPrintWarehouse);
  const routes = [
    ...(taiKhoan ? [
      ['POST', taoKePath, 201, (body, id) => so.taoKe(id, body), undefined, ['canApprove', 'warehouse-location']],
      ['POST', datKePath, 200, (body, id) => so.datKe(id, body), undefined, ['canOperate', 'warehouse-location']],
      ['POST', datSoLuongKePath, 200, (body, id) => so.datSoLuongTheoKe(id, body), undefined, ['canOperate', 'warehouse-location']],
      ['POST', /^\/v1\/receipts$/, 201, body => so.taoPhieu(body, { readSourceLocation: true }), undefined, ['canOperate', 'receipt-body']],
      ['POST', taoDiemPath, 201, (body, id) => canhBaoTem.tao(id, body), 'p33-point', ['canApprove', 'p33-warehouse']],
      ['POST', ghiDocMoPhongPath, 200, (body, id, _, at) => canhBaoTem.nhan(id, body, at), 'p33-read', ['canApprove', 'p33-warehouse']],
      ['POST', xacNhanCanhBaoTemPath, 200, (body, id) => canhBaoTem.xacNhan(id, body), 'p33-ack', ['canOperate', 'p33-warehouse']],
    ] : []),
    ['GET', /^\/warehouses\/([^/]+)\/print-targets$/, 200, (_, id) => ({ printers: printTargets.filter(row => row.warehouseId === id) }),
      undefined, ['read', 'warehouse']],
    ['POST', /^\/print-jobs$/, 200, (body, _, phatLai) => {
      if (!moSo) throw new LoiNhapKho('PRINT_STORAGE_REQUIRED', 503);
      return worker.tao(body, phatLai);
    }, undefined, ['canOperate', 'print-new']],
    ['GET', /^\/print-jobs\/([^/]+)$/, 200, (_, id) => worker.tim(id), undefined, ['read', 'print-job']],
    ['POST', /^\/print-jobs\/([^/]+)\/verify$/, 200, (body, id) => worker.xacMinh(id, body), undefined, ['canOperate', 'print-job']],
    ['POST', /^\/print-jobs\/([^/]+)\/reject$/, 200, (body, id) => worker.tuChoi(id, body), undefined, ['canOperate', 'print-job']],
    ['POST', /^\/skus$/, 201, (body) => so.taoSku(body)],
    ['POST', /^\/items$/, 201, (body) => so.taoItem(body)],
    ['POST', /^\/catalog-imports$/, 201, body => {
      if (!moSo) throw new LoiNhapKho('CATALOG_IMPORT_STORAGE_REQUIRED', 503);
      return nhapDanhMuc.tao(body);
    }, 'catalog-preview', ['canOperate', 'warehouse-body']],
    ['GET', /^\/catalog-imports\/([^/]+)$/, 200, (_, id) => nhapDanhMuc.xem(id), 'catalog-read', ['read', 'catalog']],
    ['GET', /^\/catalog-imports\/([^/]+)\/export$/, 200, (_, id) => nhapDanhMuc.xuat(id), 'catalog-export', ['read', 'catalog']],
    ['POST', /^\/catalog-imports\/([^/]+)\/approve$/, 200, (body, id) => nhapDanhMuc.duyet(id, body), 'catalog-approve', ['canApprove', 'catalog']],
    ['GET', /^\/warehouses\/([^/]+)\/catalog-imports$/, 200,
      (_, id) => ({ imports: nhapDanhMuc.lietKe(id) }), 'catalog-list', ['read', 'warehouse']],
    ['POST', /^\/receipts$/, 201, (body, _, phatLai) => {
      // The old path replays records as warehouse-only receipts, including any historically ignored fields.
      if (!phatLai && Array.isArray(body.lines) && body.lines.some(line => line?.sourceLocationId !== undefined)) {
        throw new LoiNhapKho('UNEXPECTED_RECEIPT_LOCATION', 422);
      }
      return so.taoPhieu(body);
    }, undefined, ['canOperate', 'receipt-body']],
    ['GET', /^\/receipts\/([^/]+)$/, 200, (_, id) => so.xemPhieu(id), undefined, ['read', 'receipt']],
    ['GET', /^\/receipts\/([^/]+)\/scan-access$/, 200, (_, id) => {
      const { status, type, warehouseId, destinationWarehouseId } = so.xemPhieu(id);
      if (status !== 'draft') throw new LoiNhapKho('INVALID_RECEIPT_STATUS', 409);
      return { id, type, warehouseId, destinationWarehouseId };
    }, undefined, ['canOperate', 'receipt']],
    ['POST', /^\/receipts\/([^/]+)\/scans$/, 200, (body, id, replay) => so.quet(id, body, replay), undefined, ['canOperate', 'receipt']],
    ...(taiKhoan ? [
      ['POST', /^\/receipts\/([^/]+)\/packing-check$/, 200,
        (body, id) => so.kiemDongGoi(id, body), undefined, ['canOperate', 'receipt'], { readOnly: true }],
      ['POST', /^\/warehouses\/([^/]+)\/checkout-preview$/, 200,
        (body, id) => so.docGioHang(id, body), undefined, ['canOperate', 'warehouse'], { readOnly: true }],
    ] : []),
    ['POST', /^\/receipts\/([^/]+)\/scan-sessions$/, 200,
      (body, id) => so.ganPhien(id, phienQuet.epcChoPhieu(body.sessionId)), undefined, ['canOperate', 'attach-scan']],
    ['POST', /^\/receipts\/([^/]+)\/submit$/, 200, (_, id) => so.guiDuyet(id), undefined, ['canOperate', 'receipt']],
    ['POST', chotPhieuPath, 200, (body, id, _phatLai, at) => so.chot(id, body, at), undefined, ['canApprove', 'receipt']],
    ['POST', /^\/receipts\/([^/]+)\/cancel$/, 200, (body, id) => so.suaPhieu(id, body, 'cancelled'), 'receipt', ['canApprove', 'receipt']],
    ['POST', /^\/receipts\/([^/]+)\/reverse$/, 200, (body, id) => so.suaPhieu(id, body, 'reversed'), 'receipt', ['canApprove', 'receipt']],
    ['GET', /^\/warehouses\/([^/]+)\/stock$/, 200, (_, id) => so.xemTon(id), undefined, ['read', 'warehouse']],
    ...(taiKhoan ? [
      ['GET', /^\/warehouses\/([^/]+)\/stock-alerts$/, 200, (_, id) => canhBao.lietKe(id), undefined, ['read', 'warehouse']],
      ['POST', /^\/warehouses\/([^/]+)\/stock-alerts\/rules$/, 200,
        (body, id) => canhBao.datNguong(id, body, so.soDuSku(id, body.sku)), 'stock-alert-rule', ['canApprove', 'warehouse']],
      ['POST', /^\/warehouses\/([^/]+)\/stock-alerts\/acknowledge$/, 200,
        (body, id) => canhBao.xacNhan(id, body), 'stock-alert-ack', ['canOperate', 'warehouse']],
    ] : []),
    ['POST', /^\/inventory-counts$/, 201, body => kiemKe.tao(body), undefined, ['canOperate', 'inventory-new']],
    ['GET', /^\/inventory-counts\/([^/]+)$/, 200, (_, id) => kiemKe.xem(id), undefined, ['read', 'inventory']],
    ['POST', /^\/inventory-counts\/([^/]+)\/observations$/, 200, (body, id) => kiemKe.ghiNhan(id, body), undefined, ['canOperate', 'inventory']],
    ['POST', /^\/inventory-counts\/([^/]+)\/post$/, 200, (body, id) => kiemKe.chot(id, body), 'inventory', ['canApprove', 'inventory-post']],
    ['POST', /^\/scan-sessions$/, 201, (body) => phienQuet.taoPhien(body), undefined, ['canOperate', 'warehouse-body']],
    ['GET', /^\/scan-sessions\/([^/]+)$/, 200, (_, id) => phienQuet.xemPhien(id), undefined, ['read', 'scan']],
    ['POST', /^\/scan-sessions\/([^/]+)\/observations$/, 200, (body, id) => phienQuet.nhanBanGhi(id, body), undefined, ['canOperate', 'scan']],
    ['POST', /^\/scan-sessions\/([^/]+)\/llrp-reports$/, 200, (body, id) => phienQuet.nhanBanGhi(id, {
      deviceId: body.deviceId,
      runId: body.runId,
      requestId: body.requestId,
      observations: docBaoCaoFx9600(body.reportHex),
    }), undefined, ['canOperate', 'scan']],
  ];

  function timTuyen(method, url) {
    for (const [verb, path, status, action, access, policy, options] of routes) {
      if (verb !== method) continue;
      const match = path.exec(url);
      if (match) return { status, action, id: match[1], access, policy, readOnly: options?.readOnly };
    }
  }

  async function timNguoiDung(authorization) {
    if (!authorization) throw new LoiNhapKho('AUTH_REQUIRED', 401);
    const actor = taiKhoan ? taiKhoan.xacThuc(authorization) : await xacThucNguoiDung?.(authorization);
    if (!actor) throw new LoiNhapKho('AUTH_REQUIRED', 401);
    return actor;
  }

  function noiDungNhapDanhMuc({ id, access }, body, actor, at) {
    let warehouseId;
    if (access === 'catalog-preview') warehouseId = body.warehouseId;
    else if (access === 'catalog-list') warehouseId = dinhDanh(id);
    else warehouseId = nhapDanhMuc.kho(id);
    const canImport = coQuyenTaiKho(actor, 'canImportCatalog', warehouseId);
    const canApprove = coQuyenTaiKho(actor, 'canApproveCatalogImport', warehouseId);
    const allowed = access === 'catalog-preview' ? canImport : access === 'catalog-approve' ? canApprove
      : coQuyenTaiKho(actor, 'canReadCatalog', warehouseId) || canImport || canApprove;
    if (!allowed || !Array.isArray(actor.warehouseIds) || !duocKho(actor, warehouseId)) {
      throw new LoiNhapKho('FORBIDDEN_CATALOG_IMPORT', 403);
    }
    if (access === 'catalog-preview') return { id: body.id, warehouseId, csv: body.csv, formatVersion: body.formatVersion };
    if (access === 'catalog-approve') {
      return { requestId: body.requestId, lines: body.lines, actorId: actor.id, at };
    }
  }

  function noiDungCoQuyen({ id, access }, { requestId, reason, adjustItemIds }, actor, at) {
    const inventory = access === 'inventory';
    const error = inventory ? 'FORBIDDEN_INVENTORY_ADJUSTMENT' : 'FORBIDDEN_RECEIPT_CORRECTION';
    const capability = inventory ? 'canAdjustInventory' : 'canCorrectReceipts';
    if ((!actor.warehouseRoles && actor[capability] !== true) || !Array.isArray(actor.warehouseIds)) {
      throw new LoiNhapKho(error, 403);
    }
    let warehouses;
    if (inventory) {
      warehouses = [kiemKe.kho(id), ...kiemKe.khoCanDieuChinh(id, adjustItemIds)];
    } else {
      warehouses = so.khoPhieu(id);
    }
    for (const warehouseId of warehouses) {
      if (!duocKho(actor, warehouseId) || !coQuyenTaiKho(actor, capability, warehouseId)) throw new LoiNhapKho(error, 403);
    }
    return { requestId, reason, actorId: actor.id, at, ...(inventory ? { adjustItemIds } : {}) };
  }

  function kiemTraQuyen({ id, policy = ['isAdmin'] }, body, actor) {
    const [permission, scope] = policy;
    const denied = () => new LoiNhapKho('FORBIDDEN', 403);
    const scopedPermission = actor.warehouseRoles && scope && permission !== 'read' && permission !== 'isAdmin';
    if (permission !== 'read' && !scopedPermission && actor[permission] !== true) throw denied();
    let warehouses = [];
    switch (scope) {
      case 'print-new':
      case 'print-job': {
        const warehouseId = scope === 'print-new' ? body.warehouseId : worker.tim(id).warehouseId;
        if (warehouseId === undefined) {
          if (!actor.isAdmin) throw denied();
        } else {
          warehouses = [dinhDanh(warehouseId)];
          if (scope === 'print-new' && body.replacesJobId !== undefined) {
            const previousWarehouse = worker.tim(body.replacesJobId).warehouseId;
            if (!duocKho(actor, previousWarehouse)) throw denied();
            if (scopedPermission && !coQuyenTaiKho(actor, permission, previousWarehouse)) throw denied();
          }
        }
        break;
      }
      case 'warehouse': warehouses = [dinhDanh(id)]; break;
      case 'p33-warehouse':
      case 'warehouse-location': {
        const warehouseId = dinhDanh(id);
        if (actor.isAdmin && !khoCoTheXem(actor).includes(warehouseId)) throw new LoiNhapKho('WAREHOUSE_NOT_FOUND', 404);
        warehouses = [warehouseId];
        break;
      }
      case 'warehouse-body':
      case 'inventory-new': warehouses = [dinhDanh(body.warehouseId)]; break;
      case 'catalog': warehouses = [nhapDanhMuc.kho(id)]; break;
      case 'inventory': warehouses = [kiemKe.kho(id)]; break;
      case 'inventory-post':
        if (!duocKho(actor, kiemKe.kho(id))) throw denied();
        warehouses = [kiemKe.kho(id), ...kiemKe.khoCanDieuChinh(id, body.adjustItemIds)];
        break;
      case 'receipt-body':
        warehouses = [dinhDanh(body.warehouseId)];
        if (body.destinationWarehouseId !== undefined) warehouses.push(dinhDanh(body.destinationWarehouseId));
        if (Array.isArray(body.lines)) {
          for (const line of body.lines) {
            if (!Array.isArray(line?.itemIds)) continue;
            for (const itemId of line.itemIds) {
              const kho = so.khoCuaItem(itemId);
              if (kho && !duocKho(actor, kho)) throw denied();
            }
          }
        }
        break;
      case 'receipt': warehouses = so.khoPhieu(id); break;
      case 'attach-scan':
        warehouses = so.khoPhieu(id);
        if (!warehouses.every(kho => duocKho(actor, kho))) throw denied();
        const scannedAt = phienQuet.kho(body.sessionId);
        if (!duocKho(actor, scannedAt)) throw denied();
        if (scopedPermission && !coQuyenTaiKho(actor, permission, scannedAt)) throw denied();
        if (scannedAt !== warehouses[0]) throw new LoiNhapKho('SCAN_WAREHOUSE_MISMATCH', 409);
        break;
      case 'scan':
        warehouses = [phienQuet.kho(id), ...so.khoCuaPhien(id)];
        break;
    }
    if (!warehouses.every(kho => duocKho(actor, kho))) throw denied();
    if (scopedPermission && (!warehouses.length || !warehouses.every(kho => coQuyenTaiKho(actor, permission, kho)))) throw denied();
    return [...new Set(warehouses.filter(Boolean))];
  }

  function phatLai(path, body, at) {
    const route = timTuyen('POST', path);
    if (!route) throw new Error(`Không có tuyến POST cho ${path}`);
    route.action(body, route.id, true, at);
  }

  const nhatKy = moSo?.((path, body) => {
    if (path === buocIn) return worker.apDungBuoc(body);
    if (path === buocDongGoi) return dongGoiThu.apDung(body);
    if (path === dauNhatKyCoTaiKhoan) {
      if (!taiKhoan) throw new Error('Nhật ký có phân quyền cần cấu hình tài khoản.');
      hasSecurityMarker = true;
    } else if (path === '@authorized') {
      phatLai(body.path, body.body, body.audit.at);
      ghiAudit(body.audit);
    } else if (path === '@receipt-post') {
      phatLai(body.path, body.body, body.at);
    } else {
      phatLai(path, body);
    }
  });
  function danhThucWorker() {
    if (!nhatKy || dangIn || dungPhucVu || dangDong) return;
    dangIn = Promise.resolve()
      .then(() => worker.xuLyHangDoi(() => !dungPhucVu && !dangDong))
      .catch(error => {
        dungPhucVu = true;
        console.error(error);
      })
      .finally(() => { dangIn = undefined; });
  }
  async function phucVu(request, response, xacThucThietBi, deviceOptions) {
    try {
      const authorization = request.headers.authorization;
      let deviceScope;
      let deviceActor;
      if (xacThucThietBi) {
        response.setHeader('Cache-Control', 'no-store');
        deviceScope = phamViThietBi(request.method, request.url, deviceOptions);
        if (!deviceScope) {
          request.resume();
          return traJson(response, 404, { code: 'NOT_FOUND' });
        }
        deviceActor = xacThucThietBi(request.socket, deviceScope.grant);
        if (deviceScope.ready) {
          if (dungPhucVu) throw new LoiNhapKho('STORAGE_UNAVAILABLE', 503);
          return response.writeHead(204).end();
        }
      } else if (taiKhoan) {
        response.setHeader('Cache-Control', 'no-store');
        if (request.method === 'POST' && request.url === '/auth/login') {
          return traJson(response, 200, await taiKhoan.dangNhap(await docJson(request)));
        }
        if (request.method === 'POST' && request.url === '/auth/logout') {
          await docJson(request);
          return traJson(response, 200, taiKhoan.dangXuat(authorization));
        }
        const packing = packingTrial && dongGoiThuPath.exec(request.url);
        if (packing && request.method === (packing[2] ? 'POST' : 'GET')) {
          const [, id, action] = packing;
          const body = action ? await docJson(request) : undefined;
          const actor = await timNguoiDung(authorization);
          kiemTraQuyen({ id, policy: ['canOperate', 'receipt'] }, body, actor);
          if (dungPhucVu) throw new LoiNhapKho('STORAGE_UNAVAILABLE', 503);
          if (!action) return traJson(response, 200, dongGoiThu.xem(id));
          const at = gioMayChu().toISOString();
          const handle = { check: dongGoiThu.doiChieu, confirm: dongGoiThu.xacNhan, handover: dongGoiThu.banGiao };
          return traJson(response, 200, handle[action](id, body, actor.id, at));
        }
        const location = request.method === 'GET' &&
          /^\/v1\/warehouses\/([^/?]+)\/(locations|stock-by-location|quantity-by-location)(?:\?(.*))?$/.exec(request.url);
        if (location) {
          const [, id, resource, query] = location;
          const actor = await timNguoiDung(authorization);
          const [warehouseId] = kiemTraQuyen({ id, policy: ['read', 'warehouse-location'] }, undefined, actor);
          if (dungPhucVu) throw new LoiNhapKho('STORAGE_UNAVAILABLE', 503);
          const filters = docBoLocKe(query, resource !== 'locations');
          if (resource === 'quantity-by-location') return traJson(response, 200, so.xemSoLuongTheoKe(warehouseId, filters));
          return traJson(response, 200, resource === 'stock-by-location' ? so.xemTonTheoKe(warehouseId, filters) : so.lietKeKe(warehouseId, filters));
        }
        const lookup = request.method === 'GET' && /^\/v1\/warehouses\/([^/?]+)\/catalog\/lookup(?:\?(.*))?$/.exec(request.url);
        if (lookup) {
          const actor = await timNguoiDung(authorization);
          const warehouseId = dinhDanh(lookup[1]);
          if (!actor.canReadCatalog || !duocKho(actor, warehouseId)) throw new LoiNhapKho('FORBIDDEN', 403);
          if (dungPhucVu) throw new LoiNhapKho('STORAGE_UNAVAILABLE', 503);
          if (actor.isAdmin && !khoCoTheXem(actor).includes(warehouseId)) throw new LoiNhapKho('WAREHOUSE_NOT_FOUND', 404);
          const [field, value] = docTruyVanTraCuu(lookup[2]);
          const result = so.traDanhMuc(warehouseId, field, value);
          if (!result) throw new LoiNhapKho('CATALOG_LOOKUP_NOT_FOUND', 404);
          return traJson(response, 200, result);
        }
        const stockPage = request.method === 'GET' && /^\/warehouses\/([^/?]+)\/stock\?(.*)$/.exec(request.url);
        if (stockPage) {
          const actor = await timNguoiDung(authorization);
          const warehouseId = dinhDanh(stockPage[1]);
          if (!duocKho(actor, warehouseId)) throw new LoiNhapKho('FORBIDDEN', 403);
          if (dungPhucVu) throw new LoiNhapKho('STORAGE_UNAVAILABLE', 503);
          const filters = boLocTrang(stockPage[2], ['limit', 'balancePage', 'movementPage', 'sku', 'ref']);
          const limit = soTrang(filters, 'limit', 50, 100);
          return traJson(response, 200, so.trangTon(warehouseId, {
            limit, balancePage: soTrang(filters, 'balancePage', 1), movementPage: soTrang(filters, 'movementPage', 1),
            sku: (filters.get('sku') ?? '').trim().toLowerCase(), ref: (filters.get('ref') ?? '').trim().toLowerCase(),
          }));
        }
        const tagAlerts = request.method === 'GET' &&
          /^\/v1\/warehouses\/([^/?]+)\/reports\/tag-alerts(\/export)?(?:\?(.*))?$/.exec(request.url);
        if (tagAlerts) {
          const [, id, exportCsv, query] = tagAlerts;
          const actor = await timNguoiDung(authorization);
          const [warehouseId] = kiemTraQuyen({ id, policy: ['read', 'p33-warehouse'] }, undefined, actor);
          if (dungPhucVu) throw new LoiNhapKho('STORAGE_UNAVAILABLE', 503);
          const filters = docBoLocCanhBaoTem(query, Boolean(exportCsv));
          const visible = row => locBangChungCanhBaoTem(row, kho => duocKho(actor, kho));
          const rows = canhBaoTem.lietKe(warehouseId, filters);
          if (exportCsv) return traCsv(response, `tag-alerts-${warehouseId}.csv`, xuatCsvCanhBaoTem(rows.map(visible)));
          const { page, limit } = filters;
          const start = (page - 1) * limit;
          return traJson(response, 200, { warehouseId, page, limit, total: rows.length, rows: rows.slice(start, start + limit).map(visible) });
        }
        const history = request.method === 'GET' &&
          /^\/warehouses\/([^/?]+)\/reports\/scan-history(?:\/([^/?]+)(\/export)?)?(?:\?(.*))?$/.exec(request.url);
        if (history) {
          const [, warehouseId, sessionId, exportXlsx, query] = history;
          const actor = await timNguoiDung(authorization);
          if (!duocKho(actor, dinhDanh(warehouseId))) throw new LoiNhapKho('FORBIDDEN', 403);
          if (dungPhucVu) throw new LoiNhapKho('STORAGE_UNAVAILABLE', 503);
          if (query) throw new LoiNhapKho('INVALID_REPORT_FILTER', 400);
          const canReadSession = id => so.khoCuaPhien(id).every(kho => duocKho(actor, kho));
          if (sessionId === undefined) {
            return traJson(response, 200, { warehouseId, sessions: phienQuet.lietKeLichSu(warehouseId, canReadSession) });
          }
          if (phienQuet.kho(sessionId) !== warehouseId) throw new LoiNhapKho('SCAN_SESSION_NOT_FOUND', 404);
          if (!canReadSession(sessionId)) throw new LoiNhapKho('FORBIDDEN', 403);
          const result = phienQuet.xemLichSu(sessionId, kho => duocKho(actor, kho));
          if (!exportXlsx) return traJson(response, 200, result);
          const workbook = xuatXlsxLichSuQuet(result);
          return response.writeHead(200, {
            'Content-Type': xlsxMime,
            'Content-Disposition': `attachment; filename="scan-history-${warehouseId}-${sessionId}.xlsx"`,
          }).end(workbook);
        }
        const report = request.method === 'GET' &&
          /^\/warehouses\/([^/?]+)\/reports\/(stock-movements|stock-transactions|stock-by-item|inventory-discrepancies)(\/export)?(?:\?(.*))?$/.exec(request.url);
        if (report) {
          const [, warehouseId, name, exportCsv, query] = report;
          const actor = await timNguoiDung(authorization);
          if (!duocKho(actor, dinhDanh(warehouseId))) throw new LoiNhapKho('FORBIDDEN', 403);
          if (dungPhucVu) throw new LoiNhapKho('STORAGE_UNAVAILABLE', 503);
          if (name === 'stock-movements') {
            const { sku, period } = docBoLocBaoCao(query);
            const result = so.baoCaoNhapXuatTon(warehouseId, sku, period);
            return exportCsv ? traCsvNhapXuatTon(response, result) : traJson(response, 200, result);
          }
          if (name === 'stock-transactions') {
            const { sku, period } = docBoLocBaoCao(query);
            const result = so.baoCaoGiaoDichKho(warehouseId, sku, period, kho => duocKho(actor, kho));
            return exportCsv
              ? traCsv(response, `stock-transactions-${warehouseId}.csv`, xuatCsvGiaoDichKho(result))
              : traJson(response, 200, result);
          }
          if (name === 'stock-by-item') {
            const sku = docMotBoLocBaoCao(query, 'sku');
            const result = so.baoCaoTonTheoCaThe(warehouseId, sku);
            return exportCsv
              ? traCsv(response, `stock-by-item-${warehouseId}.csv`, xuatCsvTonTheoCaThe(result))
              : traJson(response, 200, result);
          }
          const countId = docMotBoLocBaoCao(query, 'countId');
          const counts = kiemKe.lietKe(warehouseId, countId).map(count => locKiemKe(count, actor));
          const result = baoCaoChenhLechKiemKe(warehouseId, counts);
          return exportCsv
            ? traCsv(response, `inventory-discrepancies-${warehouseId}.csv`, xuatCsvChenhLechKiemKe(result))
            : traJson(response, 200, result);
        }
        if (request.method === 'GET' && (['/auth/me', '/warehouses', '/audit-log'].includes(request.url) || request.url.startsWith('/audit-log?'))) {
          const actor = await timNguoiDung(authorization);
          if (dungPhucVu) throw new LoiNhapKho('STORAGE_UNAVAILABLE', 503);
          if (request.url.startsWith('/audit-log')) {
            if (!actor.isAdmin) throw new LoiNhapKho('FORBIDDEN', 403);
            return traJson(response, 200, request.url === '/audit-log'
              ? { entries: audit.slice(-100).map(row => row.entry) } : trangAudit(request.url.slice(11)));
          }
          const { id, role, warehouseIds, warehouseRoles, canImportCatalog, canApproveCatalogImport } = actor;
          if (request.url === '/auth/me') {
            return traJson(response, 200, {
              id, role, warehouseIds, capabilities: { canImportCatalog, canApproveCatalogImport },
              ...(warehouseRoles ? { warehouseRoles } : {}),
            });
          }
          return traJson(response, 200, { warehouses: khoCoTheXem(actor).sort().map(id => ({ id })) });
        }
      }
      const route = timTuyen(request.method, request.url);
      if (!route || (!p33Simulation && (route.access === 'p33-point' || route.access === 'p33-read'))) {
        request.resume();
        traJson(response, 404, { code: 'NOT_FOUND' });
        return;
      }
      const coNoiDung = request.method === 'POST';
      const ghi = coNoiDung && !route.readOnly;
      let body = coNoiDung ? await docJson(request) : undefined;
      const actor = deviceActor ?? (taiKhoan || route.access ? await timNguoiDung(authorization) : undefined);
      const warehouseIds = taiKhoan || deviceActor ? kiemTraQuyen(route, body, actor) : undefined;
      const at = ghi ? gioMayChu().toISOString() : undefined;
      if (deviceScope?.readback) {
        const { requestId, deviceId, decoder, barcode, epcs } = body;
        if (!Array.isArray(epcs) || epcs.length !== 1) throw new LoiNhapKho('READBACK_SINGLE_EPC_REQUIRED', 422);
        body = { requestId, deviceId, decoder, barcode, epcs };
      } else if (deviceScope?.inventory && ghi) {
        const { requestId, barcodes, epcs } = body;
        body = { requestId, barcodes, epcs };
      } else if (route.access === 'stock-alert-rule') {
        const { sku, threshold, requestId } = body;
        body = { sku, threshold, requestId, actorId: actor.id, at };
      } else if (route.access === 'stock-alert-ack') {
        const { alertId, requestId, note } = body;
        body = { alertId, requestId, note, actorId: actor.id, at };
      } else if (route.access === 'p33-point') {
        const { pointId, readerId, zoneId, requestId } = body;
        body = { pointId, readerId, zoneId, requestId };
      } else if (route.access === 'p33-read') {
        const { pointId, eventId, readerId, zoneId, epc, direction, at: readAt } = body;
        body = { pointId, eventId, readerId, zoneId, epc, direction, at: readAt };
      } else if (route.access === 'p33-ack') {
        const { pointId, alertId, requestId, note } = body;
        body = { pointId, alertId, requestId, note, actorId: actor.id, at };
      } else if (route.access?.startsWith('catalog-')) {
        body = noiDungNhapDanhMuc(route, body, actor, at);
      } else if (route.access) {
        body = noiDungCoQuyen(route, body, actor, at);
      }
      if (dungPhucVu) throw new LoiNhapKho('STORAGE_UNAVAILABLE', 503);

      let result;
      try {
        result = route.action(body, route.id, false, at);
        if (ghi && nhatKy && quetPhieuPath.test(request.url) && body.epc !== undefined) {
          // A previous revision can replay the same accepted scan through the item's barcode.
          body = { ...body, barcode: so.barcodeDaQuet(route.id, body.requestId) };
        }
        if (ghi && taiKhoan) {
          const ghiViTri = route.policy?.[1] === 'warehouse-location';
          const ghiP33 = route.policy?.[1] === 'p33-warehouse';
          const entry = {
            actorId: actor.id, at, warehouseIds, action: request.url,
            ...(actor.onBehalfOf ? { onBehalfOf: actor.onBehalfOf } : {}),
            ...(typeof body.requestId === 'string' ? { requestId: body.requestId } : {}),
            resourceId: ghiViTri ? result.itemId ?? result.locationId ?? result.sku
              : ghiP33 ? result.id ?? result.alertId ?? body.pointId
                : route.access === 'stock-alert-ack' ? result.id : route.id ?? result.id ?? result.sku,
            changes: ghiViTri || ghiP33 ? result : result.correction ?? result.approval ?? {
              status: result.status, scanned: result.scanned, acceptedRecords: result.acceptedRecords,
              ...(route.access === 'stock-alert-rule' ? { sku: result.sku, threshold: result.threshold } : {}),
              ...(result.lines ? { lines: result.lines.map(({ sku, expected, scanned, sourceLocationId }) => ({ sku, expected, scanned,
                ...(sourceLocationId !== undefined ? { sourceLocationId } : {}),
              })) } : {}),
            },
          };
          nhatKy.ghi('@authorized', { path: request.url, body, audit: entry });
          ghiAudit(entry);
        } else if (ghi && nhatKy && chotPhieuPath.test(request.url)) {
          nhatKy.ghi('@receipt-post', { path: request.url, body, at });
        } else if (ghi && nhatKy) {
          nhatKy.ghi(request.url, body);
        }
        if (ghi && request.url === '/print-jobs') danhThucWorker();
      } catch (error) {
        // After an unexpected write failure, only a fresh replay can safely serve state.
        if (ghi && nhatKy && !(error instanceof LoiNhapKho || error instanceof LoiBaoCaoLlrp)) {
          dungPhucVu = true;
          console.error(error);
          throw new LoiNhapKho('STORAGE_UNAVAILABLE', 503);
        }
        throw error;
      }
      if (route.access === 'catalog-export') {
        response.writeHead(route.status, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="catalog-' + route.id + '.csv"',
        }).end(result);
      } else {
        if (deviceScope?.inventory) result = tomTatKiemKeThietBi(locKiemKe(result, actor));
        else if (taiKhoan && route.policy?.[1].startsWith('inventory')) result = locKiemKe(result, actor);
        if (route.policy?.[1] === 'p33-warehouse') result = locBangChungCanhBaoTem(result, kho => duocKho(actor, kho));
        traJson(response, route.status, result);
      }
    } catch (error) {
      request.resume();
      if (error instanceof LoiNhapKho) {
        traJson(response, error.status, { code: error.message, details: error.details });
      } else if (error instanceof LoiBaoCaoLlrp) {
        traJson(response, 400, { code: 'INVALID_LLRP_REPORT', details: error.message });
      } else {
        console.error(error);
        traJson(response, 500, { code: 'INTERNAL_ERROR' });
      }
    }
  }
  if (nhatKy) {
    try {
      if (taiKhoan && !hasSecurityMarker) nhatKy.ghi(dauNhatKyCoTaiKhoan, {});
      worker.khoiPhuc();
    } catch (error) {
      nhatKy.dong();
      throw error;
    }
  }
  return {
    phucVu, danhThucWorker,
    printConnector(operation, connector, body) {
      if (!nhatKy || dungPhucVu) throw new LoiNhapKho('STORAGE_UNAVAILABLE', 503);
      return operation === 'claim' ? worker.nhanViec(connector, body, gioMayChu().toISOString()) : worker.nhanKetQua(connector, body);
    },
    choIn: () => dangIn,
    dong() {
      dangDong = true;
      if (dangIn) return dangIn.then(() => nhatKy?.dong());
      nhatKy?.dong();
    },
  };
}

export function taoMayChuNhapKho(options = {}) {
  const dichVu = taoDichVuNhapKho(options);
  const server = createServer({ requestTimeout: 15_000 }, (req, res) => dichVu.phucVu(req, res));
  server.once('listening', dichVu.danhThucWorker);
  server.once('close', () => dichVu.dong());
  options.thietBiTc22r?.server.on('request', (req, res) => dichVu.phucVu(req, res, options.thietBiTc22r.xacThuc));
  return server;
}

if (import.meta.main) {
  const serial = process.env.HTMART_ZT411R_SERIAL;
  const accounts = process.env.HTMART_POC_ACCOUNTS;
  const taiKhoan = accounts ? taoSoTaiKhoan(JSON.parse(readFileSync(accounts, 'utf8'))) : undefined;
  const server = taoMayChuNhapKho({
    tepNhatKy: process.env.HTMART_POC_DB, mayIn: serial ? mayInUsb(serial) : undefined, taiKhoan,
    p33Simulation: process.env.HTMART_P33_SIMULATION === '1',
    packingTrial: process.env.HTMART_PACKING_TRIAL === '1' && process.env.NODE_ENV !== 'production',
  });
  server.listen(3030, '127.0.0.1', () => {
    console.log('PoC nhập kho đang chạy tại http://127.0.0.1:3030');
  });
}
