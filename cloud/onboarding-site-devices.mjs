import { createHash, randomBytes } from 'node:crypto';
import { dinhDanh, LoiNhapKho } from '../poc/nhap-kho.mjs';
import { lockPrinterEnrollment } from './onboarding-hardware.mjs';

const secret = /^[A-Za-z0-9_-]{43}$/;
const digest = value => createHash('sha256').update(value).digest('hex');
const createId = kind => `SITE-${kind.toUpperCase()}-${randomBytes(12).toString('hex')}`;
const scope = row => ({ id: row.id, tenantId: row.customer_id, warehouseId: row.warehouse_id });

function verifyDescriptor(kind, body) {
  const { hardwareId, fingerprint, model, dpi } = body;
  if (typeof hardwareId !== 'string' || typeof model !== 'string') throw new LoiNhapKho('INVALID_SITE_DEVICE', 400);
  if (kind === 'printer' && /^[A-Z0-9]{1,64}$/.test(hardwareId) &&
      /^ZT411R?(?:-203dpi)?$/i.test(model) && dpi === 203) return { hardwareId, fingerprint: null };
  if (kind === 'fx9600' && model === 'FX9600' && /^[a-f0-9]{12}$/.test(hardwareId) &&
      hardwareId !== '000000000000' && !(parseInt(hardwareId.slice(0, 2), 16) & 1) &&
      typeof fingerprint === 'string' && /^[a-f0-9]{64}$/.test(fingerprint)) return { hardwareId, fingerprint };
  throw new LoiNhapKho('INVALID_SITE_DEVICE', 400);
}

export function siteDeviceEnrollment(registry, printerReserved) {
  function directory(kind, format) {
    return {
      hasId(id) { return typeof id === 'string' && id.startsWith(`SITE-${kind.toUpperCase()}-`); },
      async byId(id) {
        if (!this.hasId(id)) return;
        const { rows: [row] } = await registry.query('SELECT * FROM onboarding_site_devices WHERE id=$1 AND kind=$2', [id, kind]);
        return row && format(row);
      },
      async forTenant(tenantId) {
        const { rows } = await registry.query('SELECT * FROM onboarding_site_devices WHERE customer_id=$1 AND kind=$2 ORDER BY id', [tenantId, kind]);
        return rows.map(format);
      },
    };
  }

  return {
    printers: directory('printer', row => ({ ...scope(row), printerId: row.hardware_id, tokenHash: row.credential_hash })),
    handhelds: directory('tc22r', row => ({ ...scope(row), kind: 'tc22r', pairing: 'qr' })),
    fixed: directory('fx9600', row => ({ ...scope(row), kind: 'fx9600', model: 'Zebra FX9600',
      status: 'registered', lastSeenAt: null, hardwareId: row.hardware_id })),

    async issue(customerId, { kind, warehouseId: rawWarehouse }) {
      if (!['printer', 'tc22r', 'fx9600'].includes(kind)) throw new LoiNhapKho('INVALID_SITE_DEVICE', 400);
      // Handheld work derives its warehouse from the receipt. Keep a default for older clients and inventory.
      const warehouseId = kind === 'tc22r' && rawWarehouse === undefined ? null : dinhDanh(rawWarehouse);
      const allowed = `SELECT w.customer_id, w.id FROM onboarding_warehouses w JOIN onboarding_customers c ON c.id=w.customer_id
        WHERE w.customer_id=$1 AND ($2::text IS NULL OR w.id=$2) AND c.access_expires_at>clock_timestamp()
        ORDER BY w.id LIMIT 1`;
      if (kind === 'tc22r') {
        const id = createId(kind);
        const result = await registry.query(`INSERT INTO onboarding_site_devices (customer_id, warehouse_id, id, kind)
          SELECT permitted.*, $3, 'tc22r' FROM (${allowed}) permitted`, [customerId, warehouseId, id]);
        if (!result.rowCount) throw new LoiNhapKho('DEVICE_WAREHOUSE_REQUIRED', 409);
        return { kind, id };
      }
      const code = randomBytes(32).toString('base64url');
      const { rows: [created] } = await registry.query(`WITH expired AS (
          DELETE FROM onboarding_site_device_codes WHERE expires_at<=clock_timestamp()
        ) INSERT INTO onboarding_site_device_codes (customer_id, warehouse_id, code_hash, kind, expires_at)
          SELECT permitted.*, $3, $4, clock_timestamp()+interval '5 minutes' FROM (${allowed}) permitted
          RETURNING expires_at`, [customerId, warehouseId, digest(code), kind]);
      if (!created) throw new LoiNhapKho('DEVICE_WAREHOUSE_REQUIRED', 409);
      return { kind, code, warehouseId, expiresAt: created.expires_at };
    },

    async redeem(body) {
      const { code, credential } = body;
      if (typeof code !== 'string' || !secret.test(code) || typeof credential !== 'string' || !secret.test(credential) || code === credential) {
        throw new LoiNhapKho('INVALID_DEVICE_PAIRING', 401);
      }
      const db = await registry.connect();
      try {
        await db.query('BEGIN');
        const { rows: [claim] } = await db.query(`SELECT p.* FROM onboarding_site_device_codes p JOIN onboarding_customers c ON c.id=p.customer_id
          WHERE p.code_hash=$1 AND p.expires_at>clock_timestamp() AND c.access_expires_at>clock_timestamp() FOR UPDATE OF p`, [digest(code)]);
        if (!claim) throw new LoiNhapKho('INVALID_DEVICE_PAIRING', 401);
        const { hardwareId, fingerprint } = verifyDescriptor(claim.kind, body);
        const receipt = digest(JSON.stringify([credential, hardwareId, fingerprint]));
        let deviceId = claim.device_id;
        if (deviceId) {
          if (claim.receipt_hash !== receipt) throw new LoiNhapKho('INVALID_DEVICE_PAIRING', 401);
        } else {
          if (claim.kind === 'printer') {
            await lockPrinterEnrollment(db, hardwareId);
            if (await printerReserved(db, hardwareId, claim.customer_id, claim.warehouse_id)) {
              throw new LoiNhapKho('SITE_DEVICE_ALREADY_REGISTERED', 409);
            }
          }
          deviceId = createId(claim.kind);
          const result = await db.query(`INSERT INTO onboarding_site_devices
            (id, customer_id, warehouse_id, kind, hardware_id, fingerprint, credential_hash) VALUES ($1,$2,$3,$4,$5,$6,$7)
            ON CONFLICT (kind, hardware_id) DO NOTHING`, [deviceId, claim.customer_id, claim.warehouse_id, claim.kind,
            hardwareId, fingerprint, claim.kind === 'printer' ? digest(credential) : null]);
          if (!result.rowCount) {
            const { rows: [known] } = await db.query(`SELECT id, fingerprint, credential_hash FROM onboarding_site_devices
              WHERE kind=$1 AND hardware_id=$2 AND customer_id=$3 AND warehouse_id=$4`,
            [claim.kind, hardwareId, claim.customer_id, claim.warehouse_id]);
            if (!known || (claim.kind === 'printer' ? known.credential_hash !== digest(credential) : known.fingerprint !== fingerprint)) {
              throw new LoiNhapKho('SITE_DEVICE_ALREADY_REGISTERED', 409);
            }
            deviceId = known.id;
          } else if (claim.kind === 'printer') {
            await db.query('INSERT INTO onboarding_printers (id, customer_id) VALUES ($1,$2)', [deviceId, claim.customer_id]);
          }
          await db.query('UPDATE onboarding_site_device_codes SET device_id=$2, receipt_hash=$3 WHERE code_hash=$1',
            [claim.code_hash, deviceId, receipt]);
        }
        await db.query('COMMIT');
        const details = { kind: claim.kind, deviceId, customerId: claim.customer_id, warehouseId: claim.warehouse_id };
        return claim.kind === 'printer' ? { ...details, printerId: hardwareId, token: `print.${deviceId}.${credential}` } : details;
      } catch (error) {
        await db.query('ROLLBACK');
        throw error;
      } finally { db.release(); }
    },
  };
}

export function combineDeviceDirectories(legacy, site) {
  if (!site) return legacy;
  return {
    hasId: id => legacy?.hasId(id) || site.hasId(id),
    async byId(id) { return await legacy?.byId(id) ?? site.byId(id); },
    async forTenant(tenantId) {
      const [first, second] = await Promise.all([legacy?.forTenant(tenantId), site.forTenant(tenantId)]);
      return [...first ?? [], ...second];
    },
  };
}
