import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { taoMayChuNhapKho } from './nhap-kho-http.mjs';

export async function moKiemKeThu(base, bench = randomUUID(), token) {
  const countId = 'kk-' + bench;
  const sku = 'LOT-01';
  const warehouseId = 'KHO-A';
  // The reference missing item has no physical tag on the bench.
  const missing = { id: 'THIEU-U10', barcode: 'THIEU-U10', epc: '000000000000000000000010', sku };
  const { pairs } = JSON.parse(await readFile(new URL('./tc22r-lot-01-pairs.json', import.meta.url), 'utf8'));
  const labels = ['DEVONE-L1-06', 'DEVONE-L1-07', 'DEVONE-L1-09'].map(id => {
    const pair = pairs.find(row => row.barcode === id);
    if (!pair) throw new Error('Thiếu tem mẫu ' + id);
    return { id, barcode: pair.barcode, epc: pair.epc, sku };
  });
  const [extra, label, misplaced] = labels;

  async function post(path, body) {
    const response = await fetch(base + path, {
      method: 'POST', headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(path + ' ' + await response.text());
    return response.json();
  }

  async function nhapMau(kho, items) {
    const id = 'mau-' + kho + '-' + bench;
    const path = '/receipts/' + id;
    await post('/receipts', {
      id, warehouseId: kho, lines: [{ sku, quantity: items.length, itemIds: items.map(item => item.id) }],
    });
    for (const { id, barcode } of items) await post(path + '/scans', { requestId: id, barcode });
    await post(path + '/submit', {});
    await post(path + '/post', { requestId: id });
  }

  await post('/skus', { sku, barcodes: [sku] });
  for (const item of [...labels, missing]) await post('/items', item);
  await nhapMau(warehouseId, [label, missing]);
  await nhapMau('KHO-B', [misplaced]);
  await post('/inventory-counts', { id: countId, warehouseId });
  return { bench, countId, warehouseId, label, missing, extra, misplaced };
}

if (import.meta.main) {
  const tepNhatKy = process.env.HTMART_POC_DB;
  if (!tepNhatKy) throw new Error('Cần HTMART_POC_DB trỏ tới SQLite riêng cho lần thử');
  const token = process.env.HTMART_POC_APPROVER_TOKEN;
  const server = taoMayChuNhapKho({
    tepNhatKy,
    xacThucNguoiDung: authorization => token && authorization === 'Bearer ' + token
      ? { id: 'duyet-u10-thu', canAdjustInventory: true, warehouseIds: ['KHO-A', 'KHO-B'] } : undefined,
  });
  server.listen(3037, '127.0.0.1');
  try {
    await once(server, 'listening');
    console.log(JSON.stringify(await moKiemKeThu('http://127.0.0.1:3037')));
  } catch (error) {
    server.close();
    throw error;
  }
}
