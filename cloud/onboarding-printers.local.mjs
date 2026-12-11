import { dinhDanh, LoiNhapKho } from '../poc/nhap-kho.mjs';
import { printConnectors } from './print-connector.mjs';

function deviceView(entry, row, serverTime = Date.now()) {
  const online = row?.last_seen_at && serverTime - row.last_seen_at.getTime() < 30_000;
  return { id: entry.id, printerId: entry.printerId, warehouseId: entry.warehouseId, kind: 'printer',
    model: 'Zebra ZT411R 203 dpi', status: online ? 'connector-online' : row ? 'waiting-for-connector' : 'available',
    lastSeenAt: row?.last_seen_at ?? null };
}

export function localOnboardingPrinters(registry, entries, staticTenants, staticConnectors, hardware) {
  const inventory = new Map();
  for (const entry of entries) {
    if (!/^[a-z][a-z0-9-]{1,31}$/.test(entry.tenantId) || entry.tenantId === 'htmart' || staticTenants.has(entry.tenantId) ||
        staticConnectors.hasId(entry.id) || staticConnectors.hasPrinter(entry.printerId)) {
      throw Error('Thiết bị cấp thử phải thuộc khách thử và có mã, serial riêng.');
    }
    inventory.set(entry.id, entry);
  }
  const credentials = printConnectors(entries, new Set(entries.map(entry => entry.tenantId)));

  function devicesFor(tenantId) {
    return entries.filter(entry => entry.tenantId === tenantId);
  }

  async function assignedDevices(tenantId) {
    return [...devicesFor(tenantId), ...(await hardware?.forTenant(tenantId) ?? [])];
  }

  return {
    hasId(id) { return inventory.has(id) || hardware?.hasId(id); },
    warehouses(tenantId) { return [...new Set(devicesFor(tenantId).map(entry => entry.warehouseId))]; },
    async list(tenantId) {
      const { rows } = await registry.query('SELECT id, last_seen_at FROM onboarding_printers WHERE customer_id=$1', [tenantId]);
      const linked = new Map(rows.map(row => [row.id, row]));
      return { devices: (await assignedDevices(tenantId)).map(entry => deviceView(entry, linked.get(entry.id))) };
    },
    async activate(tenantId, rawId) {
      const id = dinhDanh(rawId);
      const entry = inventory.get(id) ?? await hardware?.byId(id);
      if (!entry || entry.tenantId !== tenantId) throw new LoiNhapKho('DEVICE_NOT_FOUND', 404);
      await registry.query(`INSERT INTO onboarding_printers (id, customer_id)
        SELECT $1, id FROM onboarding_customers WHERE id=$2 AND access_expires_at>clock_timestamp()
        ON CONFLICT (id) DO NOTHING`, [id, tenantId]);
      const { rows: [row] } = await registry.query(
        `SELECT p.last_seen_at FROM onboarding_printers p JOIN onboarding_customers c ON c.id=p.customer_id
         WHERE p.id=$1 AND p.customer_id=$2 AND c.access_expires_at>clock_timestamp()`, [id, tenantId]);
      if (!row) throw new LoiNhapKho('LICENSE_EXPIRED', 403);
      return deviceView(entry, row);
    },
    async targets(tenantId) {
      const { rows } = await registry.query('SELECT id FROM onboarding_printers WHERE customer_id=$1', [tenantId]);
      const linked = new Set(rows.map(row => row.id));
      const active = (await assignedDevices(tenantId)).filter(entry => linked.has(entry.id));
      return printConnectors(active, new Set([tenantId])).targets(tenantId);
    },
    async recognize(header) {
      const id = /^Bearer print\.([A-Za-z0-9_-]{1,64})\./i.exec(header ?? '')?.[1];
      const entry = inventory.get(id) ?? await hardware?.byId(id);
      if (!entry) return;
      const grant = (inventory.has(id) ? credentials : printConnectors([entry], new Set([entry.tenantId]))).authorize(header);
      const enabled = await registry.query('SELECT 1 FROM onboarding_printers WHERE id=$1 AND customer_id=$2', [id, grant.tenantId]);
      if (!enabled.rowCount) throw new LoiNhapKho('PRINT_CONNECTOR_AUTH_REQUIRED', 401);
      return grant;
    },
    async online(grant) {
      await registry.query(`UPDATE onboarding_printers SET last_seen_at=clock_timestamp() WHERE id=$1 AND customer_id=$2
        AND (last_seen_at IS NULL OR last_seen_at<clock_timestamp()-interval '5 seconds')`, [grant.id, grant.tenantId]);
    },
  };
}
