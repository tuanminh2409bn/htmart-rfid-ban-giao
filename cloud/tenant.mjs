import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import pg from 'pg';
import { taoSoTaiKhoan } from '../poc/tai-khoan.mjs';
import { taoDichVuNhapKho } from '../poc/nhap-kho-http.mjs';
import { mayInMoPhong } from '../poc/worker-in-tem.mjs';
import { LoiNhapKho } from '../poc/nhap-kho.mjs';
import { mauSo12 } from '../poc/zt411-usb.mjs';

const digest = token => createHash('sha256').update(token).digest('hex');

function capture() {
  return {
    status: 500, headers: {}, body: undefined,
    setHeader(name, value) { this.headers[name] = value; },
    writeHead(status, headers) { this.status = status; Object.assign(this.headers, headers); return this; },
    end(body) { this.body = body; },
  };
}

export class Tenant {
  constructor(config, host, port, printTargets = [], { simulatePrinting = false, requireAccess, directory, managedAdmin, packingTrial = false } = {}) {
    this.id = config.id;
    this.printTargets = printTargets;
    this.requireAccess = requireAccess;
    this.directory = directory;
    this.managedAdmin = managedAdmin;
    this.packingTrial = packingTrial;
    this.localPrinter = simulatePrinting ? mayInMoPhong(mauSo12) : null;
    this.accounts = taoSoTaiKhoan(config.accounts, Date.now, directory && (id => directory.record(this.id, id)));
    this.pool = new pg.Pool({ host, port, database: config.database, user: config.user, password: config.password,
      max: 1, connectionTimeoutMillis: 7000, idleTimeoutMillis: 60000 });
    this.pool.on('error', error => console.error('PostgreSQL idle connection', error.code));
  }

  async login(body) {
    if (this.managedAdmin && body.id === this.managedAdmin.id) {
      const snapshot = await this.managedAdmin.passwordHash();
      if (!snapshot) throw new LoiNhapKho('INVALID_LOGIN', 401);
      const result = await this.accounts.dangNhap(body, snapshot);
      return this.withAdminSessionLock(async db => {
        if ((await this.managedAdmin.passwordHash())?.hash !== snapshot.hash) throw new LoiNhapKho('INVALID_LOGIN', 401);
        return this.persistLogin(db, result);
      });
    }
    const result = await this.accounts.dangNhap(body);
    return this.persistLogin(this.pool, result);
  }

  async withAdminSessionLock(action) {
    const db = await this.pool.connect();
    try {
      // Hold a database-wide session lock across the registry and session writes.
      await db.query("SET lock_timeout = '5s'");
      await db.query('SELECT pg_advisory_lock(654024)');
      return await action(db);
    } finally {
      // Discard the connection to release the lock even after a failed write.
      db.release(true);
    }
  }

  async persistLogin(db, result) {
    await this.requireAccess?.();
    const token = this.id + '.' + result.token;
    await db.query(`INSERT INTO sessions(account_id, token_hash, expires_at) VALUES ($1,$2,$3)
      ON CONFLICT (account_id) DO UPDATE SET token_hash=EXCLUDED.token_hash, expires_at=EXCLUDED.expires_at`,
    [result.account.id, digest(token), result.expiresAt]);
    return { ...result, token };
  }

  async logout(token) {
    const removed = await this.pool.query('DELETE FROM sessions WHERE token_hash=$1 AND expires_at>now()', [digest(token)]);
    if (!removed.rowCount) throw new LoiNhapKho('AUTH_REQUIRED', 401);
    return { status: 'logged-out' };
  }

  openProjection(rows) {
    const state = { seq: '0', pending: [], actor: undefined };
    const accounts = { xacThuc: () => state.actor, danhSachKho: () => state.warehouses ?? this.accounts.danhSachKho() };
    state.service = taoDichVuNhapKho({ taiKhoan: accounts, mayIn: this.localPrinter, printTargets: this.printTargets,
      packingTrial: this.packingTrial, moSo(replay) {
      state.replay = replay;
      for (const row of rows) { replay(row.path, row.body); state.seq = row.seq; }
      return { ghi(path, body) { state.pending.push([path, JSON.stringify(body)]); }, dong() {} };
    } });
    return state;
  }

  async ready() {
    await this.requireAccess?.();
    await this.pool.query('SELECT 1 FROM journal LIMIT 1');
  }

  async request(method, url, body, { token, deviceActor, connector, printOperation, collector, pairedHandheld, delegation }) {
    // Each pool has one connection. The advisory lock also serializes writers in other revisions.
    const db = await this.pool.connect();
    let destroyConnection = false;
    try {
      await db.query('BEGIN');
      let actor = deviceActor;
      if (delegation) {
        const workPath = method === 'GET' ? /^\/receipts\/[A-Za-z0-9_-]{1,64}\/scan-access$/
          : method === 'POST' ? /^\/receipts\/[A-Za-z0-9_-]{1,64}\/scans$/ : undefined;
        if (!workPath?.test(url)) throw new LoiNhapKho('FORBIDDEN_DEVICE_SCOPE', 403);
        const { accountId, deviceId } = delegation;
        const account = this.accounts.quyenCua(accountId) ?? await this.directory?.actor(this.id, accountId);
        if (!account) throw new LoiNhapKho('RECEIPT_WORK_REQUIRED', 403);
        actor = { ...account, id: `device:${deviceId}`, onBehalfOf: accountId };
      } else if (!actor && !connector) {
        const session = await db.query('SELECT account_id FROM sessions WHERE token_hash=$1 AND expires_at>now() FOR SHARE',
          [digest(token)]);
        const id = session.rows[0]?.account_id;
        if (id) actor = this.accounts.quyenCua(id) ?? await this.directory?.actor(this.id, id);
        if (!actor) throw new LoiNhapKho('AUTH_REQUIRED', 401);
      }
      await db.query('SELECT pg_advisory_xact_lock(654022)');
      await this.requireAccess?.();
      const { rows } = await db.query('SELECT seq,path,body FROM journal WHERE seq>$1 ORDER BY seq',
        [this.state?.seq ?? '0']);
      if (!this.state) this.state = this.openProjection(rows);
      else for (const row of rows) {
        this.state.replay(row.path, row.body);
        this.state.seq = row.seq;
      }
      const state = this.state;
      let response;
      if (connector) {
        response = state.service.printConnector(printOperation, connector, body);
      } else {
        state.actor = actor;
        if (this.directory && actor.isAdmin) {
          state.warehouses = (await this.directory.warehouses(this.id)).map(warehouse => warehouse.id);
        }
        const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
        Object.assign(req, { method, url, headers: { authorization: token || delegation ? 'Bearer ' + (token ?? 'delegated') : undefined,
          'content-type': 'application/json' } });
        response = capture();
        await state.service.phucVu(req, response, deviceActor ? () => deviceActor : undefined, { collector, pairedHandheld });
        await state.service.choIn();
        if (response.status >= 500 || response.body === undefined) throw new LoiNhapKho('STORAGE_UNAVAILABLE', 503);
        if (response.status >= 400) {
          await db.query('ROLLBACK');
          this.state = undefined;
          return response;
        }
      }
      for (const [path, record] of state.pending) {
        const insert = await db.query('INSERT INTO journal(path,body) VALUES ($1,$2::jsonb) RETURNING seq', [path, record]);
        state.seq = insert.rows[0].seq;
      }
      if (state.pending.length) await this.requireAccess?.();
      await db.query('COMMIT');
      state.pending = [];
      state.actor = undefined;
      return response;
    } catch (error) {
      this.state = undefined;
      try { await db.query('ROLLBACK'); } catch { destroyConnection = true; }
      throw error;
    } finally {
      db.release(destroyConnection);
    }
  }
}
