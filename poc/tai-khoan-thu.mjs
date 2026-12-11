import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { taoMayChuNhapKho } from './nhap-kho-http.mjs';
import { bamMatKhau, taoSoTaiKhoan } from './tai-khoan.mjs';
import { moKiemKeThu } from './tc22r-kiem-ke-thu.mjs';

export async function taoTaiKhoanThu({ haiKho = false } = {}) {
  const profiles = [
    { id: 'admin-thu', role: 'admin', warehouseIds: [] },
    { id: 'duyet-a', role: 'manager', warehouseIds: ['KHO-A'] },
    { id: 'nv-a', role: 'operator', warehouseIds: ['KHO-A'] },
    { id: 'xem-b', role: 'viewer', warehouseIds: ['KHO-B'] },
  ];
  if (haiKho) profiles.push(
    { id: 'duyet-b', role: 'manager', warehouseIds: ['KHO-B'] },
    { id: 'nv-ab', role: 'operator', warehouseIds: ['KHO-A', 'KHO-B'] },
    { id: 'duyet-ab', role: 'manager', warehouseIds: ['KHO-A', 'KHO-B'] },
  );
  const nhanThongTin = profiles.map(profile => ({
    ...profile, password: randomBytes(24).toString('base64url'),
  }));
  const records = await Promise.all(nhanThongTin.map(async ({ password, ...profile }) => ({
    ...profile, passwordHash: await bamMatKhau(password),
  })));
  return { nhanThongTin, records };
}

function guiDuLieuThu(base, token) {
  return async (path, body) => {
    const response = await fetch(base + path, {
      method: 'POST', headers: {
        Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
      }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(path + ' ' + await response.text());
    return response.json();
  };
}

const csvHeader = 'type,sku,barcode,itemId,epc,quantity,name,unit,group';

export async function taoDuLieuKhoThu(base, token) {
  const post = guiDuLieuThu(base, token);
  const data = [
    ['KHO-A', 'A', [
      'sku,SKU-THU-U12,000012,,,,"Vật tư giả U12",chiếc,THU',
      'item,SKU-THU-U12,000101,CA-THE-A,00000000000000000000000A,,,,',
      'opening,SKU-THU-U12,,CA-THE-A,,1,,,',
    ]],
    ['KHO-B', 'B', [
      'item,SKU-THU-U12,000102,CA-THE-B,00000000000000000000000B,,,,',
      'opening,SKU-THU-U12,,CA-THE-B,,1,,,',
    ]],
  ];
  for (const [warehouseId, code, lines] of data) {
    const id = 'U12-MAU-' + code;
    await post('/catalog-imports', { id, warehouseId, csv: [csvHeader, ...lines].join('\n') });
    await post('/catalog-imports/' + id + '/approve', {
      requestId: 'duyet-mau-' + code, lines: lines.map((_, i) => i + 2),
    });
  }
}

async function taoDuLieuCanhBaoTon(base, token) {
  await taoDuLieuKhoThu(base, token);
  const post = guiDuLieuThu(base, token);
  const sku = 'SKU-THU-U12';
  const a = '/warehouses/KHO-A/stock-alerts';
  const b = '/warehouses/KHO-B/stock-alerts';

  async function ghiPhieu(id, fields, barcode) {
    const path = '/receipts/' + id;
    await post('/receipts', { id, warehouseId: 'KHO-A', ...fields });
    await post(path + '/scans', { requestId: id + '-scan', barcode });
    await post(path + '/submit', {});
    await post(path + '/post', { requestId: id + '-post' });
    return path;
  }

  await ghiPhieu('P31-MAU-NHAP', { lines: [{ sku, quantity: 1 }] }, '000012');
  await post(a + '/rules', { sku, threshold: 1, requestId: 'p31-nguong-a' });
  await post(b + '/rules', { sku, threshold: 2, requestId: 'p31-nguong-b' });
  const transfer = {
    type: 'transfer', destinationWarehouseId: 'KHO-B', lines: [{ sku, quantity: 1, itemIds: ['CA-THE-A'] }],
  };
  const first = await ghiPhieu('P31-MAU-CHUYEN-1', transfer, '000101');
  await post(a + '/acknowledge', { alertId: 'LOW-1', requestId: 'p31-xac-nhan-a', note: 'Đã yêu cầu bổ sung hàng' });
  await post(first + '/reverse', { requestId: 'p31-hoan-a', reason: 'Hoàn món mẫu về kho A' });
  await ghiPhieu('P31-MAU-CHUYEN-2', transfer, '000101');
}

export async function taoDuLieuBaoCaoF11(base, adminToken, managerToken, datThoiGian) {
  const admin = guiDuLieuThu(base, adminToken);
  const manager = guiDuLieuThu(base, managerToken);
  const items = Array.from({ length: 125 }, (_, i) => ({
    id: 'CT-' + (i + 1),
    barcode: String(i + 1).padStart(6, '0'),
    epc: (i + 1).toString(16).padStart(24, '0'),
  }));
  const csv = [
    csvHeader,
    'sku,00042,001000,,,,SKU U08,cai,THU',
    'sku,00043,001001,,,,SKU doi chieu,cai,THU',
    'opening,00043,,,,7,,,',
    ...items.map(({ id, barcode, epc }) => ['item', '00042', barcode, id, epc, '', '', '', ''].join(',')),
    ...items.slice(0, 100).map(({ id }) => ['opening', '00042', '', id, '', 1, '', '', ''].join(',')),
  ];
  const preview = await admin('/catalog-imports', {
    id: 'F11-DAU-KY', warehouseId: 'KHO-A', csv: csv.join('\n'),
  });
  if (preview.rows.some(row => row.error)) throw new Error('Dữ liệu mẫu F11 có dòng CSV lỗi.');
  datThoiGian?.('2026-11-26T16:59:59.999Z');
  await manager('/catalog-imports/F11-DAU-KY/approve', {
    requestId: 'f11-dau-ky', lines: preview.rows.map(row => row.line),
  });

  async function lapPhieu(id, list, type, destinationWarehouseId) {
    const path = '/receipts/' + id;
    await admin('/receipts', {
      id, type, warehouseId: 'KHO-A', destinationWarehouseId,
      lines: [{ sku: '00042', quantity: list.length, itemIds: list.map(({ id }) => id) }],
    });
    for (const { id, barcode } of list) await admin(path + '/scans', { requestId: id, barcode });
    await admin(path + '/submit', {});
    return path;
  }

  const inbound = await lapPhieu('F11-NHAP', items.slice(100), 'inbound');
  datThoiGian?.('2026-11-26T17:00:00.000Z');
  await manager(inbound + '/post', { requestId: 'f11-nhap' });
  const outbound = await lapPhieu('F11-XUAT', items.slice(0, 40), 'outbound');
  datThoiGian?.('2026-11-27T02:00:00.000Z');
  await manager(outbound + '/post', { requestId: 'f11-xuat' });
  const cancelled = await lapPhieu('F11-HUY', items.slice(40, 41), 'transfer', 'KHO-B');
  await admin(cancelled + '/cancel', { requestId: 'f11-huy', reason: 'Hủy phiếu thử' });
  const transfer = await lapPhieu('F11-CHUYEN', items.slice(40, 70), 'transfer', 'KHO-B');
  const post = { requestId: 'f11-chuyen' };
  datThoiGian?.('2026-11-27T06:00:00.000Z');
  await admin(transfer + '/post', post);

  if (datThoiGian) {
    await admin('/catalog-imports', {
      id: 'F11-NAP-TRONG-KY', warehouseId: 'KHO-A',
      csv: [csvHeader, 'sku,00044,001002,,,,SKU nap trong ky,cai,THU', 'opening,00044,,,,3,,,'].join('\n'),
    });
    datThoiGian('2026-11-27T16:59:59.999Z');
    await manager('/catalog-imports/F11-NAP-TRONG-KY/approve', { requestId: 'f11-nap-trong-ky', lines: [2, 3] });

    datThoiGian('2026-11-27T17:00:00.000Z');
    const reverse = { requestId: 'f11-dao', reason: 'Đảo điều chuyển thử sau kỳ' };
    await admin(transfer + '/reverse', reverse);
    await manager(inbound + '/post', { requestId: 'f11-nhap' });
    await manager('/inventory-counts', { id: 'F11-KIEM-KE', warehouseId: 'KHO-A' });
    datThoiGian('2026-11-28T16:59:59.999Z');
    await manager('/inventory-counts/F11-KIEM-KE/post', {
      requestId: 'f11-kkiem', reason: 'Thiếu một cá thể thử', adjustItemIds: [items[40].id],
    });
  }
  return { transfer, post, sampleItemId: items[40].id };
}

async function taoDuLieuBaoCaoKiemKe(base, token) {
  const inventory = await moKiemKeThu(base, 'F11-KIEM-KE', token);
  const { countId, label, missing, extra, misplaced } = inventory;
  const post = guiDuLieuThu(base, token);
  await post(`/inventory-counts/${countId}/observations`, {
    requestId: 'f11-kiem-ke-quet', barcodes: [label.barcode, '000099'],
    epcs: [label.epc, extra.epc, misplaced.epc, 'DEAD'],
  });
  await post(`/inventory-counts/${countId}/post`, {
    requestId: 'f11-kiem-ke-chot', reason: 'Đối chiếu dữ liệu thử F11',
    adjustItemIds: [missing.id, extra.id, misplaced.id],
  });

  const openCountId = 'F11-A-MO';
  const warehouseBCountId = 'F11-B-RONG';
  await post('/inventory-counts', { id: openCountId, warehouseId: 'KHO-A' });
  await post('/inventory-counts', { id: warehouseBCountId, warehouseId: 'KHO-B' });
  await post(`/inventory-counts/${warehouseBCountId}/post`, {
    requestId: 'f11-kiem-ke-kho-b', reason: 'Xác nhận kho thử không còn tồn', adjustItemIds: [],
  });
  return { ...inventory, openCountId, warehouseBCountId };
}

export async function taoDuLieuLichSuQuet(base, token) {
  const post = guiDuLieuThu(base, token);
  const epcs = Array.from({ length: 100 }, (_, i) => (i + 1).toString(16).toUpperCase().padStart(24, '0'));
  const itemId = i => `LS-${String(i + 1).padStart(3, '0')}`;
  const barcode = i => String(i + 1).padStart(6, '0');
  async function nhapMau(warehouseId, sku, name, indexes) {
    const id = `LS-MAU-${warehouseId}`;
    const lines = [`sku,${sku},SKU-${sku},,,,${name},cái,THU`, ...indexes.map(i =>
      `item,${sku},${barcode(i)},${itemId(i)},${epcs[i]},,,,`), ...indexes.map(i =>
      `opening,${sku},,${itemId(i)},,1,,,`)];
    const preview = await post('/catalog-imports', { id, warehouseId, csv: [csvHeader, ...lines].join('\n') });
    if (preview.rows.some(row => row.error)) throw new Error(`Dữ liệu lịch sử quét có dòng lỗi tại ${warehouseId}.`);
    await post(`/catalog-imports/${id}/approve`, { requestId: id, lines: preview.rows.map(row => row.line) });
  }
  await nhapMau('KHO-A', '00042', '=Mẫu A & <tem RFID>', Array.from({ length: 98 }, (_, i) => i));
  await nhapMau('KHO-B', '00043', 'Sản phẩm riêng kho B', [98]);

  const sessionId = 'F11-QUET-A-100';
  const emptySessionId = 'F11-QUET-A-RONG';
  const warehouseBSessionId = 'F11-QUET-B';
  const deviceId = 'DEMO-RFID';
  const notScanned = '000000000000000000000065';
  const runIds = ['doc-a-1', 'doc-a-2'];
  await post('/scan-sessions', {
    id: sessionId, warehouseId: 'KHO-A', deviceId, runIds, expectedEpcs: [...epcs.slice(0, 98), notScanned],
  });
  const batches = Array.from({ length: 10 }, (_, i) => {
    const runId = runIds[i % 2];
    return { deviceId, runId, requestId: `luot-doc-${i + 1}`, observations: [...epcs].reverse().map(epc => ({ runId, epc })) };
  });
  batches[0].observations.push({ runId: runIds[1], epc: notScanned });
  for (const batch of batches) await post(`/scan-sessions/${sessionId}/observations`, batch);
  await post('/scan-sessions', { id: emptySessionId, warehouseId: 'KHO-A', deviceId, runIds: ['doc-a-rong'], expectedEpcs: [epcs[0]] });
  await post('/scan-sessions', { id: warehouseBSessionId, warehouseId: 'KHO-B', deviceId, runIds: ['doc-b'], expectedEpcs: [epcs[98]] });
  await post(`/scan-sessions/${warehouseBSessionId}/observations`, {
    deviceId, runId: 'doc-b', requestId: 'luot-doc-b', observations: [{ runId: 'doc-b', epc: epcs[98] }],
  });
  return { sessionId, emptySessionId, warehouseBSessionId, epcs, notScanned, firstBatch: batches[0] };
}

if (import.meta.main) {
  const f11Period = process.argv.includes('--f11-theo-ky');
  const f11 = process.argv.includes('--f11');
  const f11Inventory = process.argv.includes('--f11-kiem-ke');
  const f11Scans = process.argv.includes('--f11-lich-su-quet');
  const p31 = process.argv.includes('--p31-canh-bao');
  const u10 = process.argv.includes('--u10');
  if ([f11, f11Period, f11Inventory, f11Scans, p31, u10].filter(Boolean).length > 1) {
    throw new Error('Chọn một bộ dữ liệu: --f11, --f11-theo-ky, --f11-kiem-ke, --f11-lich-su-quet, --p31-canh-bao hoặc --u10.');
  }
  const fixture = [[f11Scans, 'f11-lich-su-quet'], [f11Inventory, 'f11-kiem-ke'], [f11Period, 'f11-theo-ky'],
    [f11, 'f11-tai-nha'], [p31, 'p31-canh-bao'], [u10, 'u10-tai-nha']].find(([enabled]) => enabled)?.[1] ?? 'u12-tai-nha';
  const dir = await mkdtemp(join(tmpdir(), `htmart-${fixture}-`));
  const { nhanThongTin, records } = await taoTaiKhoanThu({ haiKho: u10 || f11Inventory || f11Scans || p31 || process.argv.includes('--hai-kho') });
  const taiKhoan = taoSoTaiKhoan(records);
  const accounts = join(dir, 'accounts.json');
  const credentials = join(dir, 'mat-khau-thu.json');
  const tepNhatKy = join(dir, 'kiem-thu.sqlite');
  let at = '2026-11-26T16:00:00.000Z';
  const gioMayChu = f11Period ? () => new Date(at) : undefined;
  const server = taoMayChuNhapKho({ tepNhatKy, taiKhoan, gioMayChu });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const { id, password } = nhanThongTin.find(row => row.role === 'admin');
    const { token } = await taiKhoan.dangNhap({ id, password });
    const base = 'http://127.0.0.1:' + server.address().port;
    let inventory;
    let scanHistory;
    if (f11 || f11Period) {
      const manager = nhanThongTin.find(row => row.role === 'manager');
      const { token: managerToken } = await taiKhoan.dangNhap(manager);
      await taoDuLieuBaoCaoF11(base, token, managerToken, f11Period ? value => { at = value; } : undefined);
    } else if (f11Inventory) {
      inventory = await taoDuLieuBaoCaoKiemKe(base, token);
    } else if (f11Scans) {
      const { sessionId, emptySessionId, warehouseBSessionId } = await taoDuLieuLichSuQuet(base, token);
      scanHistory = { sessionId, emptySessionId, warehouseBSessionId };
    } else if (p31) {
      await taoDuLieuCanhBaoTon(base, token);
    } else if (u10) {
      inventory = await moKiemKeThu(base, undefined, token);
    } else {
      await taoDuLieuKhoThu(base, token);
    }
    await writeFile(accounts, JSON.stringify(records, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await writeFile(credentials, JSON.stringify(nhanThongTin, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    console.log(JSON.stringify({ dir, accounts, credentials, tepNhatKy, inventory, scanHistory }, null, 2));
  } finally {
    await server[Symbol.asyncDispose]();
  }
}
