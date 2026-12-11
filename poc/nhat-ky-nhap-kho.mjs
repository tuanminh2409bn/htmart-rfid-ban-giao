import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const dauNhatKyCoTaiKhoan = '@secured-mode';

function moSoHienCo(tep) {
  return new DatabaseSync(pathToFileURL(resolve(tep)).href + '?mode=rw', { timeout: 250 });
}

function docDau(db) {
  const rows = db.prepare('SELECT body FROM nhat_ky_nhap_kho WHERE path = ? LIMIT 2').all(dauNhatKyCoTaiKhoan);
  if (rows.length !== 1) throw new Error('Nhật ký thiếu dấu cấu hình tài khoản duy nhất.');
  return JSON.parse(rows[0].body);
}

function kiemTraDinhDanh(db, referenceId) {
  const marker = docDau(db);
  if (referenceId && marker.referenceId !== referenceId) throw new Error('Sai định danh sổ.');
}

export function ganSoCu(tep, referenceId) {
  const db = moSoHienCo(tep);
  try {
    db.exec('BEGIN EXCLUSIVE');
    const marker = docDau(db);
    if (!marker || typeof marker !== 'object' || Array.isArray(marker) || Object.keys(marker).length) {
      throw new Error('Sổ đã có định danh hoặc dấu sổ không hợp lệ.');
    }
    db.prepare('UPDATE nhat_ky_nhap_kho SET body = ? WHERE path = ?')
      .run(JSON.stringify({ referenceId }), dauNhatKyCoTaiKhoan);
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}

export function saoLuuNhatKy(nguon, dich, referenceId) {
  const db = new DatabaseSync(nguon, { readOnly: true, timeout: 250 });
  try {
    const check = db.prepare('PRAGMA quick_check').all();
    if (check.length !== 1 || check[0].quick_check !== 'ok') {
      throw new Error('SQLite không toàn vẹn.');
    }
    kiemTraDinhDanh(db, referenceId);
    db.exec('PRAGMA synchronous = FULL;');
    db.prepare('VACUUM INTO ?').run(dich);
  } finally {
    db.close();
  }
}

export function moNhatKy(tep, phatLai, referenceId) {
  const db = referenceId ? moSoHienCo(tep) : new DatabaseSync(resolve(tep));
  try {
    if (referenceId) kiemTraDinhDanh(db, referenceId);
    // One server owns the journal while it serves the reconstructed state.
    db.exec(`
      PRAGMA locking_mode = EXCLUSIVE;
      PRAGMA journal_mode = DELETE;
      PRAGMA synchronous = EXTRA;
      BEGIN EXCLUSIVE;
    `);
    if (referenceId) kiemTraDinhDanh(db, referenceId);
    else db.exec(`
      CREATE TABLE IF NOT EXISTS nhat_ky_nhap_kho (
        seq INTEGER PRIMARY KEY,
        path TEXT NOT NULL,
        body TEXT NOT NULL
      ) STRICT;
    `);
    db.exec('COMMIT');
    for (const { seq, path, body } of db.prepare(
      'SELECT seq, path, body FROM nhat_ky_nhap_kho ORDER BY seq',
    ).iterate()) {
      try {
        phatLai(path, JSON.parse(body));
      } catch (error) {
        throw new Error(`Không khôi phục được bản ghi nhập kho số ${seq}`, { cause: error });
      }
    }
    const insert = db.prepare('INSERT INTO nhat_ky_nhap_kho (path, body) VALUES (?, ?)');
    return {
      ghi(path, body) { insert.run(path, JSON.stringify(body)); },
      dong() { db.close(); },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
