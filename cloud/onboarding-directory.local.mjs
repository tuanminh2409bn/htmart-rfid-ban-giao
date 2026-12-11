import { dinhDanh, LoiNhapKho } from '../poc/nhap-kho.mjs';
import { bamMatKhau, passwordHopLe, quyenTaiKhoan } from '../poc/tai-khoan.mjs';

const staffColumns = 'id, name, assignments, version';
const warehouseRoles = new Set(['manager', 'operator', 'viewer']);
export const identityLock = 'SELECT pg_advisory_xact_lock(654023)';

function nameOf(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 120 || /[\x00-\x1f\x7f]/.test(value)) {
    throw new LoiNhapKho('INVALID_DIRECTORY_NAME', 400);
  }
  return value.trim();
}

function employeeRecord(row) {
  if (!row?.assignments.length) return;
  const assignments = row.assignments.map(({ warehouseId, role }) => [warehouseId, role]);
  return { id: row.id, role: 'viewer', warehouseIds: assignments.map(([id]) => id),
    warehouseRoles: Object.fromEntries(assignments), passwordHash: row.password_hash };
}

export function localOnboardingDirectory(pool, reservedLogin, assignedWarehouseIds) {
  async function warehouses(customerId, db = pool) {
    const { rows } = await db.query('SELECT id, name FROM onboarding_warehouses WHERE customer_id=$1 ORDER BY id', [customerId]);
    const byId = new Map(assignedWarehouseIds(customerId).map(id => [id, { id, name: id }]));
    for (const row of rows) byId.set(row.id, row);
    return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  async function checkedAssignments(db, customerId, entries, allowEmpty) {
    if (!Array.isArray(entries) || (!allowEmpty && !entries.length) || entries.length > 100) {
      throw new LoiNhapKho('INVALID_WAREHOUSE_ASSIGNMENTS', 400);
    }
    const available = new Set((await warehouses(customerId, db)).map(warehouse => warehouse.id));
    const seen = new Set();
    return entries.map(entry => {
      if (!entry || !available.has(entry.warehouseId) || !warehouseRoles.has(entry.role) || seen.has(entry.warehouseId)) {
        throw new LoiNhapKho('INVALID_WAREHOUSE_ASSIGNMENTS', 400);
      }
      seen.add(entry.warehouseId);
      return { warehouseId: entry.warehouseId, role: entry.role };
    });
  }

  async function write(customerId, fn, { reserveIdentity = false } = {}) {
    const db = await pool.connect();
    let discard = false;
    try {
      await db.query('BEGIN');
      if (reserveIdentity) await db.query(identityLock);
      const access = await db.query('SELECT 1 FROM onboarding_customers WHERE id=$1 AND access_expires_at>clock_timestamp() FOR UPDATE', [customerId]);
      if (!access.rowCount) throw new LoiNhapKho('LICENSE_EXPIRED', 403);
      const result = await fn(db);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      try { await db.query('ROLLBACK'); } catch { discard = true; }
      throw error;
    } finally {
      db.release(discard);
    }
  }

  return {
    warehouses,
    async list(customerId) {
      const { rows: staff } = await pool.query(`SELECT ${staffColumns} FROM onboarding_staff WHERE customer_id=$1 ORDER BY id`, [customerId]);
      return { warehouses: await warehouses(customerId), staff };
    },
    async createWarehouse(customerId, body) {
      const id = dinhDanh(body.id);
      const name = nameOf(body.name);
      return write(customerId, async db => {
        await db.query('INSERT INTO onboarding_warehouses (customer_id, id, name) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [customerId, id, name]);
        const { rows: [row] } = await db.query('SELECT id, name FROM onboarding_warehouses WHERE customer_id=$1 AND id=$2', [customerId, id]);
        if (row.name !== name) throw new LoiNhapKho('WAREHOUSE_ID_IN_USE', 409);
        return row;
      });
    },
    async createStaff(customerId, body) {
      const id = dinhDanh(body.id);
      const name = nameOf(body.name);
      if (!passwordHopLe(body.password)) throw new LoiNhapKho('INVALID_STAFF_PASSWORD', 400);
      if (reservedLogin(id)) throw new LoiNhapKho('STAFF_ID_IN_USE', 409);
      const passwordHash = await bamMatKhau(body.password);
      return write(customerId, async db => {
        const entries = await checkedAssignments(db, customerId, body.assignments, false);
        const { rows: [row] } = await db.query(`INSERT INTO onboarding_staff (id, customer_id, name, password_hash, assignments)
          SELECT $1, $2, $3, $4, $5 WHERE NOT EXISTS (SELECT 1 FROM onboarding_customers WHERE admin_id=$1)
          ON CONFLICT DO NOTHING RETURNING ${staffColumns}`, [id, customerId, name, passwordHash, JSON.stringify(entries)]);
        if (!row) throw new LoiNhapKho('STAFF_ID_IN_USE', 409);
        return row;
      }, { reserveIdentity: true });
    },
    async setAssignments(customerId, body) {
      const id = dinhDanh(body.id);
      if (!Number.isInteger(body.version) || body.version < 0 || body.version >= 2147483647) {
        throw new LoiNhapKho('INVALID_STAFF_VERSION', 400);
      }
      return write(customerId, async db => {
        const { rows: [previous] } = await db.query(`SELECT ${staffColumns} FROM onboarding_staff WHERE id=$1 AND customer_id=$2 FOR UPDATE`, [id, customerId]);
        if (!previous) throw new LoiNhapKho('STAFF_NOT_FOUND', 404);
        if (previous.version !== body.version) throw new LoiNhapKho('STAFF_STATE_CHANGED', 409);
        const entries = await checkedAssignments(db, customerId, body.assignments, true);
        const { rows: [row] } = await db.query(`UPDATE onboarding_staff SET assignments=$3, version=version+1
          WHERE id=$1 AND customer_id=$2 RETURNING ${staffColumns}`, [id, customerId, JSON.stringify(entries)]);
        return row;
      });
    },
    async owner(id) {
      const { rows: [row] } = await pool.query("SELECT customer_id FROM onboarding_staff WHERE id=$1 AND assignments<>'[]'::jsonb", [id]);
      return row?.customer_id;
    },
    async record(customerId, id) {
      const { rows: [row] } = await pool.query('SELECT id, assignments, password_hash FROM onboarding_staff WHERE customer_id=$1 AND id=$2', [customerId, id]);
      return employeeRecord(row);
    },
    async actor(customerId, id) {
      const { rows: [row] } = await pool.query('SELECT id, assignments FROM onboarding_staff WHERE customer_id=$1 AND id=$2', [customerId, id]);
      const record = employeeRecord(row);
      return record && quyenTaiKhoan(record);
    },
  };
}
