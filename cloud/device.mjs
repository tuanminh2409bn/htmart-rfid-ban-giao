import { createHash, timingSafeEqual } from 'node:crypto';
import pg from 'pg';
import { dinhDanh, LoiNhapKho } from '../poc/nhap-kho.mjs';
import { phamViThietBi } from '../poc/nhap-kho-http.mjs';

const hash = value => createHash('sha256').update(value).digest();

export function deviceAllowsScope(grants, scope, allowWarehouseScopes) {
  if (!scope.grant || grants.includes(scope.grant)) return true;
  // The tenant is chosen from the certificate. The API checks the resource's warehouse before writing.
  const warehouseGrant = scope.readback ? 'warehouse:labels:verify' : 'warehouse:receipts:scan';
  return allowWarehouseScopes && grants.includes(warehouseGrant);
}

export function deviceGateway(config, host, port, { allowWarehouseScopes = false } = {}) {
  if (!config || !/^[A-Za-z0-9_-]{43}$/.test(config.proxyKey ?? '')) {
    throw new Error('Thiếu khóa định danh proxy TC22R.');
  }
  const proxyHash = hash(config.proxyKey);
  const { database, user, password } = config.registry;
  const pool = new pg.Pool({ host, port, database, user, password, max: 2, connectionTimeoutMillis: 5000 });
  pool.on('error', error => console.error('Cloud device registry connection', error.code));

  return async function authorize(req) {
    const scope = phamViThietBi(req.method, req.url);
    if (!scope) throw new LoiNhapKho('NOT_FOUND', 404);
    const key = req.headers['x-htmart-device-proxy'];
    const fingerprint = req.headers['x-htmart-client-fingerprint'];
    const trustedProxy = typeof key === 'string' && timingSafeEqual(hash(key), proxyHash);
    if (!trustedProxy) throw new LoiNhapKho('DEVICE_AUTH_REQUIRED', 401);
    const verified = req.headers['x-htmart-client-verified'] === 'true';
    if (!verified || typeof fingerprint !== 'string' ||
        !/^(?:[A-Za-z0-9+/]{43}|[A-Za-z0-9_-]{43})=?$/.test(fingerprint)) {
      console.warn('Cloud device TLS metadata unavailable', { verified, fingerprintLength: fingerprint?.length ?? 0 });
      throw new LoiNhapKho('DEVICE_AUTH_REQUIRED', 401);
    }
    const hex = Buffer.from(fingerprint, 'base64').toString('hex');
    const { rows: [grant] } = await pool.query(`
      SELECT tenant_id, device_id, warehouse_id, receipt_ids
      FROM device_grants WHERE fingerprint=$1 AND revoked_at IS NULL AND expires_at > now()
    `, [hex]);
    if (!grant) throw new LoiNhapKho('DEVICE_AUTH_REQUIRED', 401);
    // Receipt IDs are unprefixed. A print grant is stored as print:<jobId> in the same allowlist.
    if (!deviceAllowsScope(grant.receipt_ids, scope, allowWarehouseScopes)) {
      throw new LoiNhapKho('FORBIDDEN_DEVICE_SCOPE', 403);
    }
    const actor = {
      id: 'device:' + dinhDanh(grant.device_id), canOperate: true, warehouseIds: [dinhDanh(grant.warehouse_id)],
    };
    return { tenantId: grant.tenant_id, ready: scope.ready === true, actor };
  };
}
