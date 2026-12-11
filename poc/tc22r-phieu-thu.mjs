import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { taoMayChuNhapKho } from './nhap-kho-http.mjs';

export async function moPhieuThu(base, bench = randomUUID(), runIds = ['single', 'lot']) {
  const receipt = 'pn-' + bench;
  const session = 'tc-' + bench;
  async function post(path, data) {
    const response = await fetch(base + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data), signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(path + ' ' + await response.text());
    await response.json();
  }
  const rows = (await readFile(new URL('./zt411-lot-01.tsv', import.meta.url), 'utf8'))
    .trimEnd().split(/\r?\n/).slice(1).map(row => row.split('\t'));
  const sku = 'LOT-01';
  await post('/skus', { sku, barcodes: [sku] });
  for (const [barcode, epc] of rows) await post('/items', { id: barcode, sku, barcode, epc });
  await post('/receipts', { id: receipt, warehouseId: 'KHO-A',
    lines: [{ sku, quantity: rows.length, itemIds: rows.map(([barcode]) => barcode) }] });
  await post('/scan-sessions', { id: session, deviceId: 'TC22R', runIds,
    expectedEpcs: rows.map(([, epc]) => epc) });
  await post('/receipts/' + receipt + '/scan-sessions', { sessionId: session });
  return { bench, receipt, session, base };
}

if (import.meta.main) {
  const server = taoMayChuNhapKho();
  server.listen(3037, '127.0.0.1');
  await once(server, 'listening');
  try {
    console.log(JSON.stringify(await moPhieuThu('http://127.0.0.1:3037')));
  } catch (error) {
    server.close();
    throw error;
  }
}
