import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { dinhDanh, LoiNhapKho } from './nhap-kho.mjs';

const derive = promisify(scrypt);
const cost = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const lifetimeMs = 8 * 60 * 60 * 1000;
const roles = new Set(['admin', 'manager', 'operator', 'viewer']);

export function passwordHopLe(password) {
  return typeof password === 'string' && password.length >= 12 && Buffer.byteLength(password) <= 256;
}

export async function bamMatKhau(password) {
  if (!passwordHopLe(password)) throw new Error('Mật khẩu thử phải có ít nhất 12 ký tự và tối đa 256 byte.');
  const salt = randomBytes(16);
  const hash = await derive(password, salt, 32, cost);
  return { algorithm: 'scrypt-v1', salt: salt.toString('hex'), hash: hash.toString('hex') };
}

export function quyenTheoVaiTro(role) {
  const isAdmin = role === 'admin';
  const canApprove = isAdmin || role === 'manager';
  const canOperate = canApprove || role === 'operator';
  return { isAdmin, canOperate, canApprove, canImportCatalog: canOperate,
    canReadCatalog: roles.has(role), canApproveCatalogImport: canApprove, canCorrectReceipts: canApprove, canAdjustInventory: canApprove };
}

export function quyenTaiKhoan(record) {
  const id = dinhDanh(record.id);
  if (!roles.has(record.role) || !Array.isArray(record.warehouseIds)) throw new Error('Tài khoản thử thiếu vai trò hoặc danh sách kho.');
  if (record.role !== 'admin' && !record.warehouseIds.length) throw new Error('Tài khoản theo kho cần ít nhất một kho.');
  const warehouseIds = Object.freeze([...new Set(record.warehouseIds.map(dinhDanh))]);
  return Object.freeze({ id, role: record.role, warehouseIds, ...quyenTheoVaiTro(record.role),
    ...(record.warehouseRoles ? { warehouseRoles: Object.freeze({ ...record.warehouseRoles }) } : {}) });
}

function docBanBam(passwordHash) {
  const { algorithm, salt, hash } = passwordHash ?? {};
  if (algorithm !== 'scrypt-v1' || !/^[a-f0-9]{32}$/.test(salt ?? '') || !/^[a-f0-9]{64}$/.test(hash ?? '')) {
    throw new Error('Cấu hình tài khoản yêu cầu mật khẩu đã băm bằng scrypt-v1.');
  }
  return { salt: Buffer.from(salt, 'hex'), hash: Buffer.from(hash, 'hex') };
}

function taiKhoanHopLe(record) {
  return { actor: quyenTaiKhoan(record), ...docBanBam(record.passwordHash) };
}

function khoaPhien(authorization) {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization ?? '')?.[1];
  if (token) return createHash('sha256').update(token).digest('hex');
}

export function taoSoTaiKhoan(records, now = Date.now, timTaiKhoan) {
  if (!Array.isArray(records) || !records.length) throw new Error('Cần danh sách tài khoản thử.');
  const accounts = new Map();
  for (const record of records) {
    const account = taiKhoanHopLe(record);
    if (accounts.has(account.actor.id)) throw new Error('Mã tài khoản thử trùng.');
    accounts.set(account.actor.id, account);
  }
  if (![...accounts.values()].some(({ actor }) => actor.isAdmin)) throw new Error('Cần một tài khoản quản trị thử.');
  const sessions = new Map();
  const sessionsByAccount = new Map();
  const dummy = { salt: randomBytes(16), hash: randomBytes(32) };
  let checking = 0;
  const waiting = [];
  const recentByAccount = new Map();
  const unknownAccount = Symbol('unknown');

  // Reserve a slot before hashing so concurrent failures cannot overrun the allowance.
  function reserve(key) {
    const time = now();
    const recent = (recentByAccount.get(key) ?? []).filter(ticket => time - ticket.at < 60_000);
    if (recent.length >= 12 || waiting.length >= 32) throw new LoiNhapKho('LOGIN_TRY_LATER', 429);
    const ticket = { at: time };
    recent.push(ticket);
    recentByAccount.set(key, recent);
    return ticket;
  }

  async function verifyPassword({ id, password }, passwordHash) {
    let account = accounts.get(id);
    if (!account && timTaiKhoan && typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id) && passwordHopLe(password)) {
      const record = await timTaiKhoan(id);
      if (record) account = taiKhoanHopLe(record);
    }
    const keyAccount = account ? id : unknownAccount;
    const ticket = reserve(keyAccount);
    if (typeof id !== 'string' || id.length > 64 || !passwordHopLe(password)) {
      throw new LoiNhapKho('INVALID_LOGIN', 401);
    }
    if (checking < 2) checking++;
    else await new Promise(resolve => waiting.push(resolve));
    try {
      const { salt, hash } = account && passwordHash ? docBanBam(passwordHash) : (account ?? dummy);
      const actual = await derive(password, salt, 32, cost);
      if (!timingSafeEqual(actual, hash) || !account) throw new LoiNhapKho('INVALID_LOGIN', 401);
      const recent = (recentByAccount.get(keyAccount) ?? []).filter(entry => entry !== ticket);
      if (recent.length) recentByAccount.set(keyAccount, recent);
      else recentByAccount.delete(keyAccount);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else checking--;
    }
    return account;
  }

  return {
    quyenCua(id) { return accounts.get(id)?.actor; },
    danhSachKho() {
      return [...new Set([...accounts.values()].flatMap(({ actor }) => actor.warehouseIds))];
    },

    async kiemTraMatKhau(body, passwordHash) {
      await verifyPassword(body, passwordHash);
    },

    async dangNhap(body, passwordHash) {
      const account = await verifyPassword(body, passwordHash);
      const { id } = account.actor;
      const token = randomBytes(32).toString('base64url');
      const key = khoaPhien('Bearer ' + token);
      const expiresAt = now() + lifetimeMs;
      sessions.delete(sessionsByAccount.get(id));
      sessionsByAccount.set(id, key);
      sessions.set(key, { actor: account.actor, expiresAt });
      const { role, warehouseIds } = account.actor;
      return { token, expiresAt: new Date(expiresAt).toISOString(), account: { id, role, warehouseIds } };
    },

    xacThuc(authorization) {
      const key = khoaPhien(authorization);
      const session = sessions.get(key);
      if (!session) return;
      if (session.expiresAt > now()) return session.actor;
      sessions.delete(key);
      sessionsByAccount.delete(session.actor.id);
    },

    dangXuat(authorization) {
      const key = khoaPhien(authorization);
      const session = sessions.get(key);
      if (!session || session.expiresAt <= now()) throw new LoiNhapKho('AUTH_REQUIRED', 401);
      sessions.delete(key);
      sessionsByAccount.delete(session.actor.id);
      return { status: 'logged-out' };
    },
  };
}
