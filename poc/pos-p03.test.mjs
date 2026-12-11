import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { taoMayChuNhapKho } from './nhap-kho-http.mjs';
import { moSoPos } from './pos-p32.mjs';

const mau = JSON.parse(readFileSync(new URL('../tests/fixtures/partner-samples.json', import.meta.url), 'utf8'));

function phatLaiThanhToan({ binding, events, freshnessMs }, ca) {
  const { source, storeId, ...saleLine } = binding.saleLine;
  const saleLinks = ca.linked === false ? [] : [{ localItemId: binding.localItemId, ...saleLine }];
  const pos = moSoPos({ source, storeId, freshnessMs, saleLinks });
  try {
    const outcomes = ca.events.map((name) => {
      assert.ok(Object.hasOwn(events, name), `Thiếu sự kiện mẫu ${name}`);
      const { saleLineOverrides, ...fields } = events[name];
      try {
        return pos.nhan({ kind: 'payment', ...binding.saleLine, ...saleLineOverrides, ...fields });
      } catch (error) {
        if (error.status === 403 && error.message === 'POS_SCOPE_MISMATCH') return 'wrongScope';
        throw error;
      }
    });
    const { status, reason, version } = pos.traThanhToan(binding.localItemId, ca.at);
    return { outcomes, status, reason, version };
  } finally {
    pos.dong();
  }
}

for (const ca of mau.payment.cases) {
  test(`P03 POS mẫu: ${ca.name}`, () => {
    assert.deepEqual(phatLaiThanhToan(mau.payment, ca), ca.expected);
  });
}

test('P03 đối chiếu SKU, cá thể và phiếu nhập qua HTTP PoC với dòng bán mẫu', async (t) => {
  const server = taoMayChuNhapKho();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const base = `http://127.0.0.1:${server.address().port}`;
  async function api(path, body, status = 200) {
    const response = await fetch(base + path, body === undefined ? undefined : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  }

  const { catalog, catalogLink, sku, item, receipt, payment } = mau;
  const localSku = await api('/skus', sku, 201);
  const localItem = await api('/items', item, 201);
  assert.deepEqual(localSku, sku);
  assert.deepEqual(localItem, item);
  const { source, storeId, externalSkuId } = catalog;
  assert.deepEqual(catalogLink, { source, storeId, externalSkuId, sku: localSku.sku });
  assert.ok(localSku.barcodes.includes(catalog.barcode));
  assert.equal(localItem.sku, localSku.sku);
  assert.equal(payment.binding.localItemId, localItem.id);
  assert.equal(payment.binding.saleLine.source, source);
  assert.equal(payment.binding.saleLine.storeId, storeId);

  const receiptPath = `/receipts/${receipt.id}`;
  await api('/receipts', receipt, 201);
  await api(`${receiptPath}/scans`, { requestId: 'p03-quet', barcode: localItem.barcode });
  await api(`${receiptPath}/submit`, {});
  const posted = await api(`${receiptPath}/post`, { requestId: 'p03-chot' });
  assert.equal(posted.status, 'posted');
  assert.deepEqual(posted.lines[0].itemIds, [localItem.id]);

  const snapshot = phatLaiThanhToan(payment, { events: ['captured'], at: payment.events.captured.asOf });
  assert.equal(snapshot.status, 'paid');
  const warehousePath = `/warehouses/${receipt.warehouseId}`;
  assert.deepEqual(await api(`${warehousePath}/stock`), {
    balances: [{ sku: localSku.sku, quantity: 1 }],
    movements: [{ receiptId: receipt.id, sku: localSku.sku, quantity: 1 }],
  });
  assert.deepEqual(await api(receiptPath), posted);
});
