import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { dinhDanh, LoiNhapKho } from '../poc/nhap-kho.mjs';

const hexHash = /^[a-f0-9]{64}$/;
const codeFormat = /^[A-Za-z0-9_-]{43}$/;

export function lockPrinterEnrollment(db, serial) {
  // Kit claims and on-site enrollment store the printer in different tables.
  return db.query("SELECT pg_advisory_xact_lock(hashtext('htmart-printer-enrollment'), hashtext($1))", [serial]);
}

export function productionHardware(registry, legacy, seed, printers, readers, connectors, additional = []) {
  if (!Array.isArray(additional)) throw Error('Cần danh sách thiết bị production hợp lệ.');
  if (!legacy && !additional.length) return;
  const ids = new Set([...printers, ...readers].map(entry => entry.id));
  const serials = new Set(printers.map(entry => entry.printerId));
  const hashes = new Set();
  const kitById = new Map();
  const kitsBySerial = new Map();
  const printDevices = new Map();
  const readDevices = new Map();
  for (const kit of [...(legacy ? [legacy] : []), ...additional]) {
    const { codeHash, readerId, printerId, printerSerial, tenantId, warehouseId } = kit;
    const deviceIds = readerId === undefined ? [printerId] : [printerId, readerId];
    for (const id of deviceIds) dinhDanh(id);
    if (kit === legacy) dinhDanh(readerId);
    else {
      if (!/^[a-z][a-z0-9-]{1,31}$/.test(tenantId ?? '')) throw Error('Cần mã khách được cấp thiết bị.');
      dinhDanh(warehouseId);
    }
    if (!hexHash.test(codeHash ?? '') || !/^[A-Z0-9]{1,64}$/.test(printerSerial ?? '') ||
        readerId === printerId || deviceIds.some(id => ids.has(id) || connectors.hasId(id)) ||
        serials.has(printerSerial) || connectors.hasPrinter(printerSerial) || hashes.has(codeHash)) {
      throw Error('Cấu hình bộ thiết bị production không hợp lệ hoặc trùng thiết bị.');
    }
    for (const id of deviceIds) ids.add(id);
    serials.add(printerSerial);
    hashes.add(codeHash);
    // A legacy kit uses its TC22R id as its existing assignment key.
    const id = readerId ?? printerId;
    const token = createHmac('sha256', seed).update('print-hardware:' + printerId).digest('base64url');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const kitEntry = { id, expected: Buffer.from(codeHash, 'hex'), printerSerial, printerId, token,
      scope: kit === legacy ? undefined : { tenantId, warehouseId } };
    kitById.set(id, kitEntry);
    kitsBySerial.set(printerSerial, kitEntry);
    printDevices.set(printerId, { kitId: id, fields: { id: printerId, printerId: printerSerial, tokenHash } });
    if (readerId) readDevices.set(readerId, { kitId: id, fields: { id: readerId, kind: 'tc22r', pairing: 'qr' } });
  }

  async function assignment(id, db = registry) {
    const { rows: [row] } = await db.query(
      'SELECT customer_id, warehouse_id FROM onboarding_hardware_kits WHERE id=$1', [id]);
    return row && { tenantId: row.customer_id, warehouseId: row.warehouse_id };
  }

  function scopedDevice(device, scope) {
    const expected = kitById.get(device.kitId).scope;
    return scope && (!expected || (scope.tenantId === expected.tenantId && scope.warehouseId === expected.warehouseId))
      ? { ...scope, ...device.fields } : undefined;
  }

  function directory(devices) {
    return {
      hasId: value => devices.has(value),
      async byId(value) {
        const device = devices.get(value);
        if (!device) return;
        const scope = await assignment(device.kitId);
        return scopedDevice(device, scope);
      },
      async forTenant(tenantId) {
        if (!devices.size) return [];
        const { rows } = await registry.query(
          'SELECT id, warehouse_id FROM onboarding_hardware_kits WHERE customer_id=$1', [tenantId]);
        const linked = new Map(rows.map(row => [row.id, row.warehouse_id]));
        return [...devices.values()].filter(device => linked.has(device.kitId))
          .map(device => scopedDevice(device, { tenantId, warehouseId: linked.get(device.kitId) })).filter(Boolean);
      },
    };
  }

  return {
    async printerReserved(db, serial, tenantId, warehouseId) {
      const kit = kitsBySerial.get(serial);
      if (!kit) return false;
      if (kit.scope && (kit.scope.tenantId !== tenantId || kit.scope.warehouseId !== warehouseId)) return true;
      return Boolean(await assignment(kit.id, db));
    },
    readers: directory(readDevices),
    printers: directory(printDevices),
    async claim(customerId, { code, warehouseId: rawWarehouse }, siteEnabled) {
      const received = typeof code === 'string' && codeFormat.test(code) ? createHash('sha256').update(code).digest() : undefined;
      const kit = received && [...kitById.values()].find(entry => timingSafeEqual(entry.expected, received));
      if (!kit) {
        throw new LoiNhapKho('INVALID_HARDWARE_KIT_CODE', 400);
      }
      const warehouseId = dinhDanh(rawWarehouse);
      if (kit.scope && (kit.scope.tenantId !== customerId || kit.scope.warehouseId !== warehouseId)) {
        throw new LoiNhapKho('FORBIDDEN', 403);
      }
      async function assignKit(db) {
        const placed = await db.query(`INSERT INTO onboarding_hardware_kits (id, customer_id, warehouse_id)
          SELECT $1, w.customer_id, w.id FROM onboarding_warehouses w JOIN onboarding_customers c ON c.id=w.customer_id
          WHERE w.customer_id=$2 AND w.id=$3 AND c.access_expires_at>clock_timestamp()
          ON CONFLICT (id) DO NOTHING`, [kit.id, customerId, warehouseId]);
        if (!placed.rowCount) {
          const scope = await assignment(kit.id, db);
          if (scope && (scope.tenantId !== customerId || scope.warehouseId !== warehouseId)) {
            throw new LoiNhapKho('HARDWARE_KIT_ALREADY_CLAIMED', 409);
          }
          if (!scope) throw new LoiNhapKho('DEVICE_WAREHOUSE_REQUIRED', 409);
        }
      }
      if (siteEnabled) {
        const db = await registry.connect();
        try {
          await db.query('BEGIN');
          await lockPrinterEnrollment(db, kit.printerSerial);
          const linked = await db.query("SELECT 1 FROM onboarding_site_devices WHERE kind='printer' AND hardware_id=$1", [kit.printerSerial]);
          if (linked.rowCount) throw new LoiNhapKho('SITE_DEVICE_ALREADY_REGISTERED', 409);
          await assignKit(db);
          await db.query('COMMIT');
        } catch (error) {
          await db.query('ROLLBACK');
          throw error;
        } finally { db.release(); }
      } else {
        await assignKit(registry);
      }
      return { connector: { warehouseId, printerId: kit.printerSerial, token: `print.${kit.printerId}.${kit.token}`,
        transport: { type: 'usb' } }, activateId: kit.scope && kit.printerId };
    },
  };
}
