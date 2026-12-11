import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import { Tenant } from './tenant.mjs';
import { deploymentEnvironment, validateDeviceRegistry, validateTenantDatabases } from './environment.mjs';
import { deviceAllowsScope } from './device.mjs';
import { phamViThietBi } from '../poc/nhap-kho-http.mjs';
import { bamMatKhau } from '../poc/tai-khoan.mjs';
import { mauSo12 } from '../poc/zt411-usb.mjs';

test('cloud chạy thật chỉ xếp tác vụ cho đúng máy của kho; kiểm thử cục bộ giữ đích mô phỏng', async () => {
  const account = { id: 'admin-thu', role: 'admin', warehouseIds: ['KHO-A'],
    passwordHash: await bamMatKhau('mat-khau-fixture') };
  const config = { id: 'khach-thu', database: 'prod_khach_thu', user: 'app_prod_khach_thu', accounts: [account] };
  const target = { warehouseId: 'KHO-A', printerId: '99J260602708', templateId: mauSo12 };
  const job = { id: 'IN-THU', itemId: 'ITEM-THU', sku: 'SKU-THU', barcode: '000000051206',
    expectedEpc: '000000000000000000051206', templateId: mauSo12 };

  async function fixture(simulatePrinting) {
    const tenant = new Tenant(config, '127.0.0.1', 0, [target], { simulatePrinting });
    await tenant.pool.end();
    const state = tenant.openProjection([]);
    state.actor = tenant.accounts.quyenCua(account.id);
    async function call(path, body) {
      const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
        method: body === undefined ? 'GET' : 'POST', url: path,
        headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' },
      });
      const response = { setHeader() {}, writeHead(status) { this.status = status; return this; },
        end(raw) { this.body = JSON.parse(raw); } };
      await state.service.phucVu(req, response);
      await state.service.choIn();
      return response;
    }
    assert.equal((await call('/skus', { sku: job.sku, barcodes: [job.sku] })).status, 201);
    return call;
  }

  const production = await fixture(false);
  assert.equal((await production('/print-jobs', { ...job, printerId: 'ZT411R-SIM' })).status, 503);
  assert.equal((await production('/print-jobs', { ...job, ...target, warehouseId: 'KHO-B' })).status, 422);
  assert.equal((await production('/print-jobs', { ...job, ...target })).body.status, 'queued');

  const local = await fixture(true);
  await local('/print-jobs', { ...job, printerId: 'ZT411R-SIM' });
  assert.equal((await local('/print-jobs/' + job.id)).body.status, 'awaiting_readback');
});

test('cloud chỉ nhận production và PostgreSQL thử được cách ly khỏi production', () => {
  assert.throws(() => deploymentEnvironment(''), /RFID_ENVIRONMENT/);
  assert.equal(deploymentEnvironment('production'), 'production');
  assert.throws(() => deploymentEnvironment('staging', 'production'), /RFID_ENVIRONMENT/);
  assert.throws(() => deploymentEnvironment('test', 'production'), /RFID_ENVIRONMENT/);
  assert.equal(deploymentEnvironment('test', 'test'), 'test');
  const production = { database: 'prod_htmart', user: 'app_prod_htmart' };
  const local = { database: 'test_a', user: 'app_test_a' };
  assert.doesNotThrow(() => validateTenantDatabases('production', [production]));
  assert.doesNotThrow(() => validateTenantDatabases('test', [local]));
  assert.throws(() => validateTenantDatabases('production', [production, local]), /đúng môi trường/);
  assert.throws(() => validateTenantDatabases('test', [production]), /đúng môi trường/);
  assert.throws(() => validateTenantDatabases('production', [production, production]), /phải riêng/);
  assert.throws(() => validateTenantDatabases('production', [{ database: 'prod_devices', user: 'app_prod_devices' }]), /phải riêng/);
  assert.doesNotThrow(() => validateDeviceRegistry('production', { database: 'prod_devices', user: 'rfid_prod_device_reader' }));
  assert.throws(() => validateDeviceRegistry('production', { database: 'test_devices', user: 'rfid_test_device_reader' }), /đúng môi trường/);
  assert.throws(() => validateDeviceRegistry('test', { database: 'prod_devices', user: 'rfid_prod_device_reader' }), /đúng môi trường/);
});

test('quyền trạm chỉ mở từng loại lượt quét và đối chiếu mã tác vụ', () => {
  const receipt = phamViThietBi('POST', '/receipts/PN-01/scans');
  const readback = phamViThietBi('POST', '/print-jobs/IN-01/verify');
  assert.equal(deviceAllowsScope(['warehouse:receipts:scan'], receipt, true), true);
  assert.equal(deviceAllowsScope(['warehouse:receipts:scan'], readback, true), false);
  assert.equal(deviceAllowsScope(['warehouse:labels:verify'], receipt, true), false);
  assert.equal(deviceAllowsScope(['warehouse:labels:verify'], readback, true), true);
  assert.equal(deviceAllowsScope(['warehouse:labels:verify'], readback, false), false);
  assert.equal(deviceAllowsScope(['print:IN-01'], readback, false), true);
  assert.equal(deviceAllowsScope([], phamViThietBi('GET', '/ready'), true), true);
  assert.equal(phamViThietBi('POST', '/print-jobs/IN-01/reject'), undefined);
  assert.equal(phamViThietBi('POST', '/receipts/PN-01/post'), undefined);
  const count = '/inventory-counts/KK-01';
  assert.equal(phamViThietBi('GET', count), undefined);
  assert.equal(phamViThietBi('POST', count + '/observations', { collector: true }), undefined);
  assert.deepEqual(phamViThietBi('GET', count, { pairedHandheld: true }), { inventory: true });
  assert.deepEqual(phamViThietBi('POST', count + '/observations', { pairedHandheld: true }), { inventory: true });
  assert.equal(phamViThietBi('POST', count + '/post', { pairedHandheld: true }), undefined);
});
