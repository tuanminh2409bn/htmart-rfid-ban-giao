import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:https';
import { dinhDanh, LoiNhapKho } from '../poc/nhap-kho.mjs';
import { docJson, phamViThietBi } from '../poc/nhap-kho-http.mjs';

const models = new Map([['tc22r', 'Zebra TC22R'], ['fx9600', 'Zebra FX9600']]);
const isQr = entry => entry.pairing === 'qr';
const secret = /^[A-Za-z0-9_-]{43}$/;
const digest = value => createHash('sha256').update(value).digest('hex');

function summary(entry, row) {
  const online = row?.last_seen_at && Date.now() - row.last_seen_at.getTime() < 30_000;
  const linked = isQr(entry) ? row?.paired : Boolean(row);
  const awaitingPairing = isQr(entry) && row?.pending;
  return { id: entry.id, model: models.get(entry.kind), kind: entry.kind, warehouseId: entry.warehouseId,
    ...(isQr(entry) ? { pairing: 'qr' } : {}),
    status: online ? 'device-online' : linked ? 'waiting-for-device' : awaitingPairing ? 'awaiting-pairing' : 'available',
    lastSeenAt: row?.last_seen_at ?? null };
}

export function localOnboardingReaders(registry, entries, staticTenants, printers, directory, hardware) {
  const byCertificate = new Map();
  const byId = new Map();
  for (const entry of entries) {
    const { id, tenantId, warehouseId, kind, fingerprint } = entry;
    dinhDanh(id);
    dinhDanh(warehouseId);
    if (typeof tenantId !== 'string' || !/^[a-z][a-z0-9-]{1,31}$/.test(tenantId) || tenantId === 'htmart' ||
        staticTenants.has(tenantId) || !models.has(kind) || byId.has(id) || printers.hasId(id) ||
        (isQr(entry) ? kind !== 'tc22r' || fingerprint !== undefined :
          entry.pairing !== undefined || !/^[a-f0-9]{64}$/.test(fingerprint ?? '') || byCertificate.has(fingerprint))) {
      throw Error('Đăng ký đầu đọc thử cần khách, kho và cấu hình ghép máy hợp lệ.');
    }
    byId.set(id, entry);
    if (!isQr(entry)) byCertificate.set(fingerprint, entry);
  }

  function reader(id) {
    return byId.get(id) ?? hardware?.byId(id);
  }

  async function ownedReader(tenantId, id) {
    const entry = await reader(dinhDanh(id));
    if (entry?.tenantId !== tenantId) throw new LoiNhapKho('DEVICE_NOT_FOUND', 404);
    return entry;
  }

  async function identity(entry) {
    const warehouse = (await directory.warehouses(entry.tenantId)).find(item => item.id === entry.warehouseId);
    if (!warehouse) throw new LoiNhapKho('DEVICE_WAREHOUSE_REQUIRED', 409);
    return { deviceId: entry.id, customerId: entry.tenantId, warehouseId: warehouse.id, warehouseName: warehouse.name };
  }

  async function boundReader(row) {
    const entry = row && await reader(row.id);
    if (!entry || !isQr(entry) || entry.tenantId !== row.customer_id || entry.warehouseId !== row.warehouse_id) {
      throw new LoiNhapKho('DEVICE_AUTH_REQUIRED', 401);
    }
    return entry;
  }

  return {
    hasId(id) { return byId.has(id) || hardware?.hasId(id); },
    async list(tenantId) {
      const assigned = [...entries.filter(entry => entry.tenantId === tenantId), ...(await hardware?.forTenant(tenantId) ?? [])];
      const { rows } = await registry.query('SELECT id, last_seen_at FROM onboarding_readers WHERE customer_id=$1', [tenantId]);
      const linked = new Map(rows.map(row => [row.id, row]));
      if (assigned.some(isQr)) {
        const { rows: pairing } = await registry.query(`SELECT id, warehouse_id, last_seen_at,
          credential_hash IS NOT NULL AS paired, expires_at>clock_timestamp() AS pending
          FROM onboarding_reader_pairing WHERE customer_id=$1`, [tenantId]);
        for (const row of pairing) if (assigned.some(entry => entry.id === row.id && entry.warehouseId === row.warehouse_id)) {
          linked.set(row.id, row);
        }
      }
      return assigned.map(entry => summary(entry, linked.get(entry.id)));
    },
    async activate(tenantId, id) {
      const entry = await ownedReader(tenantId, id);
      if (isQr(entry)) throw new LoiNhapKho('DEVICE_PAIRING_REQUIRED', 409);
      await identity(entry);
      await registry.query(`INSERT INTO onboarding_readers (id, customer_id)
        SELECT $1, id FROM onboarding_customers WHERE id=$2 AND access_expires_at>clock_timestamp()
        ON CONFLICT (id) DO NOTHING`, [id, tenantId]);
      const { rows: [row] } = await registry.query(`SELECT r.last_seen_at FROM onboarding_readers r
        JOIN onboarding_customers c ON c.id=r.customer_id
        WHERE r.id=$1 AND r.customer_id=$2 AND c.access_expires_at>clock_timestamp()`, [id, tenantId]);
      if (!row) throw new LoiNhapKho('LICENSE_EXPIRED', 403);
      return summary(entry, row);
    },
    async issuePairing(tenantId, id) {
      const entry = await ownedReader(tenantId, id);
      if (!isQr(entry)) throw new LoiNhapKho('DEVICE_NOT_FOUND', 404);
      const details = await identity(entry);
      const code = randomBytes(32).toString('base64url');
      const { rows: [row] } = await registry.query(`INSERT INTO onboarding_reader_pairing (id, customer_id, warehouse_id, code_hash, expires_at)
        SELECT $1, id, $3, $4, clock_timestamp()+interval '5 minutes' FROM onboarding_customers
        WHERE id=$2 AND access_expires_at>clock_timestamp()
        ON CONFLICT (id) DO UPDATE SET code_hash=excluded.code_hash, expires_at=excluded.expires_at
        WHERE onboarding_reader_pairing.customer_id=excluded.customer_id
          AND onboarding_reader_pairing.warehouse_id=excluded.warehouse_id AND onboarding_reader_pairing.credential_hash IS NULL
        RETURNING expires_at`, [id, tenantId, entry.warehouseId, digest(code)]);
      if (!row) throw new LoiNhapKho('DEVICE_ALREADY_PAIRED', 409);
      return { ...details, code, expiresAt: row.expires_at };
    },
    async redeemPairing({ code, credential }) {
      if (typeof code !== 'string' || !secret.test(code) || typeof credential !== 'string' || !secret.test(credential) || code === credential) {
        throw new LoiNhapKho('INVALID_DEVICE_PAIRING', 401);
      }
      const { rows: [candidate] } = await registry.query(`SELECT id, customer_id, warehouse_id
        FROM onboarding_reader_pairing WHERE code_hash=$1`, [digest(code)]);
      if (!candidate) throw new LoiNhapKho('INVALID_DEVICE_PAIRING', 401);
      const entry = await boundReader(candidate);
      const details = await identity(entry);
      try {
        const redeemed = await registry.query(`UPDATE onboarding_reader_pairing p SET credential_hash=$2, last_seen_at=clock_timestamp()
          FROM onboarding_customers c WHERE p.code_hash=$1 AND p.expires_at>clock_timestamp()
          AND (p.credential_hash IS NULL OR p.credential_hash=$2)
          AND c.id=p.customer_id AND c.access_expires_at>clock_timestamp()`, [digest(code), digest(credential)]);
        if (redeemed.rowCount) return details;
      } catch (error) {
        if (error.code !== '23505') throw error;
      }
      throw new LoiNhapKho('INVALID_DEVICE_PAIRING', 401);
    },
    async revokePairing(tenantId, id) {
      if (!isQr(await ownedReader(tenantId, id))) throw new LoiNhapKho('DEVICE_NOT_FOUND', 404);
      await registry.query('DELETE FROM onboarding_reader_pairing WHERE id=$1 AND customer_id=$2', [id, tenantId]);
      return { status: 'available' };
    },
    async authenticatePaired(authorization) {
      const credential = /^Bearer reader\.([A-Za-z0-9_-]{43})$/i.exec(authorization ?? '')?.[1];
      if (!credential) throw new LoiNhapKho('DEVICE_AUTH_REQUIRED', 401);
      const { rows: [row] } = await registry.query(`SELECT id, customer_id, warehouse_id
        FROM onboarding_reader_pairing WHERE credential_hash=$1`, [digest(credential)]);
      return boundReader(row);
    },
    identity,
    async authenticate(socket, readinessProbe) {
      const cert = socket.authorized ? socket.getPeerCertificate() : undefined;
      const entry = byCertificate.get(cert?.fingerprint256?.replaceAll(':', '').toLowerCase());
      if (!entry) throw new LoiNhapKho('DEVICE_AUTH_REQUIRED', 401);
      const enabled = await registry.query('SELECT 1 FROM onboarding_readers WHERE id=$1 AND customer_id=$2', [entry.id, entry.tenantId]);
      if (!enabled.rowCount) {
        if (readinessProbe && entry.kind === 'tc22r') throw new LoiNhapKho('DEVICE_ACTIVATION_PENDING', 409);
        throw new LoiNhapKho('DEVICE_AUTH_REQUIRED', 401);
      }
      return entry;
    },
    async online(entry) {
      if (isQr(entry)) {
        await registry.query(`UPDATE onboarding_reader_pairing SET last_seen_at=clock_timestamp()
          WHERE id=$1 AND customer_id=$2 AND credential_hash IS NOT NULL
          AND (last_seen_at IS NULL OR last_seen_at<clock_timestamp()-interval '5 seconds')`, [entry.id, entry.tenantId]);
        return;
      }
      await registry.query(`UPDATE onboarding_readers SET last_seen_at=clock_timestamp()
        WHERE id=$1 AND customer_id=$2 AND (last_seen_at IS NULL OR last_seen_at<clock_timestamp()-interval '5 seconds')`,
      [entry.id, entry.tenantId]);
    },
  };
}

export async function readWarehouseDevice(readers, tenantById, entry, method, path, body, receiptWork) {
  const collector = entry.kind === 'fx9600';
  const pairedHandheld = entry.kind === 'tc22r' && isQr(entry);
  const scope = phamViThietBi(method, path, { collector, pairedHandheld });
  if (!scope || (!scope.ready && Boolean(scope.collector) !== collector)) throw new LoiNhapKho('FORBIDDEN_DEVICE_SCOPE', 403);
  const tenant = await tenantById(entry.tenantId);
  if (!tenant) throw new LoiNhapKho('DEVICE_AUTH_REQUIRED', 401);
  if (scope.ready) {
    await tenant.ready();
    await readers.online(entry);
    if (isQr(entry)) return { status: 200, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(await readers.identity(entry)) };
    return { status: 204 };
  }
  const input = method === 'POST' ? await body() : undefined;
  if (pairedHandheld && path === `/receipts/${scope.grant}/scans` && input.workCode !== undefined) {
    if (!receiptWork) throw new LoiNhapKho('RECEIPT_WORK_REQUIRED', 403);
    const accountId = await receiptWork.account(entry, scope.grant, input.workCode);
    const { requestId, barcode, epc } = input;
    const result = await tenant.request(method, path, { requestId, barcode, epc, deviceId: entry.id }, {
      delegation: { accountId, deviceId: entry.id },
    });
    if (result.status < 400) await readers.online(entry);
    return result;
  }
  // Print readback uses deviceId for the reader model. The actor identifies the registered unit.
  const payload = input && !scope.readback && !scope.inventory ? { ...input, deviceId: entry.id } : input;
  const result = await tenant.request(method, path, payload, {
    deviceActor: { id: `device:${entry.id}`, canOperate: true, warehouseIds: [entry.warehouseId] }, collector, pairedHandheld,
  });
  if (result.status < 400) await readers.online(entry);
  return result;
}

export function serveLocalReaders({ port, keyFile, certFile, caFile }, readers, tenantById) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Chọn cổng mTLS nội bộ cho đầu đọc thử.');
  const server = createServer({ key: readFileSync(keyFile), cert: readFileSync(certFile), ca: readFileSync(caFile),
    minVersion: 'TLSv1.2', requestCert: true, rejectUnauthorized: true, requestTimeout: 15000 }, async (req, res) => {
    const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
    try {
      const entry = await readers.authenticate(req.socket, req.method === 'GET' && req.url === '/ready');
      const result = await readWarehouseDevice(readers, tenantById, entry, req.method, req.url, () => docJson(req));
      return res.writeHead(result.status, { ...result.headers, 'Cache-Control': 'no-store' }).end(result.body);
    } catch (error) {
      req.resume();
      if (error instanceof LoiNhapKho) {
        if (error.message === 'DEVICE_ACTIVATION_PENDING') headers['X-HTMart-Enrollment'] = 'pending';
        if (error.message === 'LICENSE_EXPIRED') headers['X-HTMart-License'] = 'expired';
        return res.writeHead(error.status, headers).end(JSON.stringify({ code: error.message }));
      }
      console.error('Local readers API failure', error.code ?? error.name);
      return res.writeHead(503, headers).end(JSON.stringify({ code: 'STORAGE_UNAVAILABLE' }));
    }
  });
  server.listen(port, '127.0.0.1');
  return server;
}
