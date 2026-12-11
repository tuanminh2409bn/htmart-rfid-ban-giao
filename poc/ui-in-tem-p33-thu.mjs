import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { taoMayChuNhapKho } from './nhap-kho-http.mjs';
import { taoDuLieuKhoThu, taoTaiKhoanThu } from './tai-khoan-thu.mjs';
import { taoSoTaiKhoan } from './tai-khoan.mjs';
import { mayInMoPhong } from './worker-in-tem.mjs';
import { mauSo12 } from './zt411-usb.mjs';

const host = '127.0.0.1';
const khoA = 'KHO-A';
const khoB = 'KHO-B';

async function seedAlerts(base, token) {
  async function post(warehouseId, path, body) {
    const response = await fetch(`${base}/v1/warehouses/${warehouseId}/${path}`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`Tạo cảnh báo mẫu thất bại tại ${path} (HTTP ${response.status}).`);
    return response.json();
  }
  for (const warehouseId of [khoA, khoB]) {
    const point = { pointId: 'CUA-' + warehouseId, readerId: 'DOC-THU', zoneId: 'VUNG-THU' };
    await post(warehouseId, 'control-points', { ...point, requestId: 'tao-' + warehouseId });
    for (const [index, epc] of ['0000000000000000000000AA', '0000000000000000000000BB'].entries()) {
      const { alertId } = await post(warehouseId, 'control-points/simulated-reads',
        { ...point, epc, eventId: 'doc-' + index, at: new Date().toISOString(), direction: 'unknown' });
      if (index === 1) {
        await post(warehouseId, 'tag-alerts/acknowledge', { pointId: point.pointId, alertId,
          requestId: 'xac-nhan-' + warehouseId, note: 'Đã kiểm tem tại cửa thử' });
      }
    }
  }
}

if (import.meta.main) {
  process.umask(0o077);
  const dir = await mkdtemp(join(tmpdir(), 'htmart-ui-in-tem-p33-'));
  let server;
  try {
    const { records, nhanThongTin } = await taoTaiKhoanThu({ haiKho: true });
    const taiKhoan = taoSoTaiKhoan(records);
    const mayIn = mayInMoPhong(mauSo12);
    server = taoMayChuNhapKho({ taiKhoan, tepNhatKy: join(dir, 'ui.sqlite'), mayIn, p33Simulation: true,
      localPrintWarehouse: khoA, printTargets: [{ warehouseId: khoA, printerId: mayIn.id, templateId: mauSo12 }] });
    const ready = once(server, 'listening');
    server.listen(0, host);
    await ready;
    const base = `http://${host}:${server.address().port}`;
    const { token } = await taiKhoan.dangNhap(nhanThongTin.find(({ id }) => id === 'admin-thu'));
    await taoDuLieuKhoThu(base, token);
    await seedAlerts(base, token);
    const credentials = join(dir, 'mat-khau-thu.json');
    await writeFile(credentials, JSON.stringify(nhanThongTin, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    const closed = once(server, 'close');
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
    console.log(JSON.stringify({ HTMART_API_ORIGIN: base, credentials,
      print: { warehouseId: khoA, printerId: mayIn.id, templateId: mauSo12, sku: 'SKU-THU-U12' }, pos: 'simulation' }, null, 2));
    await closed;
  } finally {
    if (server?.listening) await server[Symbol.asyncDispose]();
    await rm(dir, { recursive: true, force: true });
  }
}
