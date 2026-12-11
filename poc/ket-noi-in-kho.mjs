import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';
import { mayInUsb, mauSo12 } from './zt411-usb.mjs';

export function apiKetNoiIn(url, token, send = fetch) {
  const base = new URL(url);
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
    throw new Error('Cần địa chỉ HTTPS của API kho.');
  }
  if (!/^print\.[A-Za-z0-9_-]{1,64}\.[A-Za-z0-9_-]{43}$/.test(token ?? '')) {
    throw new Error('Thiếu thông tin xác thực connector in.');
  }
  const origin = base.href.replace(/\/$/, '');
  return async (operation, body) => {
    const response = await send(`${origin}/print-connector/${operation}`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12_000),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`API in ${operation}: HTTP ${response.status}`);
    return response.json();
  };
}

export function moKetNoiIn({ api, warehouseId, printer, journal, scope }) {
  // SQLite releases the process lock after a crash. A separate file lets the journal commit before USB.
  const lock = new DatabaseSync(`${journal}.lock`, { timeout: 0 });
  let db;
  try {
    lock.exec('BEGIN EXCLUSIVE');
    db = new DatabaseSync(journal);
    db.exec(`PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS connector_scope (value TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS pending_print (slot INTEGER PRIMARY KEY CHECK (slot = 1), value TEXT NOT NULL);`);
    db.prepare('INSERT INTO connector_scope (value) SELECT ? WHERE NOT EXISTS (SELECT 1 FROM connector_scope)').run(scope);
    if (db.prepare('SELECT value FROM connector_scope').get().value !== scope) throw new Error('Nhật ký thuộc connector khác.');
  } catch (error) {
    db?.close();
    lock.close();
    throw error;
  }
  const read = db.prepare('SELECT value FROM pending_print WHERE slot = 1');
  const put = db.prepare('INSERT OR REPLACE INTO pending_print VALUES (1, ?)');
  const clear = db.prepare('DELETE FROM pending_print WHERE slot = 1');
  const store = value => put.run(JSON.stringify(value));

  async function baoKetQua(state) {
    const { jobId, dispatchId, outcome } = await api('result', state.result);
    if (jobId !== state.result.jobId || dispatchId !== state.dispatchId || outcome !== state.result.outcome) {
      throw new Error('ACK kết quả in không khớp nhật ký.');
    }
    clear.run();
    return state.result;
  }

  async function xuLy() {
    const previous = read.get();
    const state = previous ? JSON.parse(previous.value) : { dispatchId: randomUUID() };
    if (state.result) return baoKetQua(state);
    if (!previous) store(state);
    const { job, send } = await api('claim', { dispatchId: state.dispatchId });
    if (job === null && send === false && !state.intent) {
      clear.run();
      return null;
    }
    if (!job || typeof send !== 'boolean' || job.warehouseId !== warehouseId ||
        job.printerId !== printer.id || job.templateId !== printer.templateId ||
        (state.jobId !== undefined && state.jobId !== job.id) || (send && state.intent)) {
      throw new Error('Phạm vi hoặc xác nhận nhận việc không khớp nhật ký connector.');
    }
    state.jobId = job.id;
    const result = { jobId: job.id, dispatchId: state.dispatchId, outcome: state.intent ? 'unknown' : 'not_sent' };
    if (send) {
      try {
        const confirmation = await printer.inTem(job, intent => {
          // Commit the ZPL and baseline before the adapter sends the label.
          store({ ...state, intent });
          state.intent = intent;
        });
        if (!state.intent) throw new Error('Máy in chưa lưu lệnh gửi.');
        result.outcome = 'printed';
        result.after = confirmation.after;
      } catch (error) {
        result.outcome = state.intent ? 'unknown' : 'not_sent';
        if (error.printerAfter) {
          result.after = error.printerAfter;
          if (error.printerAfter.void > state.intent?.before.void) result.outcome = 'voided';
        }
      }
    }
    if (state.intent) result.before = state.intent.before;
    state.result = result;
    store(state);
    return baoKetQua(state);
  }

  return { xuLy, dong() { db.close(); lock.close(); } };
}

export async function chayKetNoiIn({
  xuLy, daDung = () => false, motLan = false, doi = wait,
  baoKetQua = result => console.log(JSON.stringify(result)),
  baoLoi = error => console.error(error.message),
}) {
  let lanRong = 0;
  while (!daDung()) {
    try {
      const result = await xuLy();
      if (result === null) lanRong++;
      else {
        lanRong = 0;
        baoKetQua(result);
      }
    } catch (error) {
      if (motLan) throw error;
      // Recover a pending dispatch or report at the normal polling interval.
      lanRong = 0;
      baoLoi(error);
    }
    if (motLan || daDung()) break;
    await doi(lanRong >= 3 ? 5000 : 2000);
  }
}

export async function chayConnectorIn({ url, token, warehouseId, printerId, journal }, printer, options = {}) {
  const api = apiKetNoiIn(url, token);
  if (!warehouseId || !journal) throw new Error('Cần mã kho và đường dẫn nhật ký connector.');
  const scope = JSON.stringify([url, token.split('.')[1], warehouseId, printerId]);
  const connector = moKetNoiIn({ api, warehouseId, printer, journal, scope });
  let stopped = false;
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { stopped = true; });
  try {
    await chayKetNoiIn({ ...options, xuLy: connector.xuLy, daDung: () => stopped });
  } finally {
    connector.dong();
  }
}

if (import.meta.main) {
  const [file, mode] = process.argv.slice(2);
  if (!file || (mode && mode !== '--once')) throw new Error('Cách dùng: node poc/ket-noi-in-kho.mjs config.json [--once]');
  process.umask(0o077);
  const config = JSON.parse(readFileSync(file, 'utf8'));
  await chayConnectorIn(config, mayInUsb(config.printerId, mauSo12), { motLan: mode === '--once' });
}
