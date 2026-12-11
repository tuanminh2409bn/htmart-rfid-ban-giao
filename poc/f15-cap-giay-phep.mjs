import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, generateKeyPairSync,
  randomBytes, randomUUID, scryptSync, sign } from 'node:crypto';
import { linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { maHoaChinhSach, soKhoaToiDa, soThuHoiToiDa } from './f15-chinh-sach.mjs';
import { dinhDangQuanLy, maHoaNoiDungGiayPhep } from './f15-giay-phep.mjs';
import { docTepNho } from './f15-kiem-giay-phep.mjs';

const vaultFormat = 'HTMART-F15-VAULT-v1';
const maxVault = 64 * 1024 * 1024;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const actorPattern = /^[A-Za-z0-9_-]{1,64}$/;
const parameters = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };

function khoaMoi() {
  return generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
}

function ky(payload, privateKey) {
  return payload + '.' + sign(null, Buffer.from(payload), createPrivateKey(privateKey)).toString('base64url');
}

function dongKho(data, passphrase) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', scryptSync(passphrase, salt, 32, parameters), iv);
  cipher.setAAD(Buffer.from(vaultFormat));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()]);
  return JSON.stringify({ format: vaultFormat, salt: salt.toString('hex'), iv: iv.toString('hex'),
    tag: cipher.getAuthTag().toString('hex'), data: ciphertext.toString('base64') }) + '\n';
}

function moKho(file, passphrase) {
  try {
    const raw = docTepNho(file, maxVault);
    const envelope = JSON.parse(raw);
    if (envelope.format !== vaultFormat || !/^[0-9a-f]{32}$/.test(envelope.salt) ||
        !/^[0-9a-f]{24}$/.test(envelope.iv) || !/^[0-9a-f]{32}$/.test(envelope.tag)) throw new Error();
    const key = scryptSync(passphrase, Buffer.from(envelope.salt, 'hex'), 32, parameters);
    const cipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'hex'));
    cipher.setAAD(Buffer.from(vaultFormat));
    cipher.setAuthTag(Buffer.from(envelope.tag, 'hex'));
    const plain = Buffer.concat([cipher.update(Buffer.from(envelope.data, 'base64')), cipher.final()]);
    return { raw, vault: JSON.parse(plain.toString('utf8')) };
  } catch {
    throw new Error('Không mở được kho F15. Kiểm tra đúng tệp, quyền đọc và câu mật khẩu.');
  }
}

function luu(file, raw, create) {
  if (Buffer.byteLength(raw) > maxVault) throw new Error('Kho F15 đạt giới hạn kích thước.');
  const temp = mkdtempSync(join(dirname(file), '.f15-'));
  const draft = join(temp, 'vault');
  try {
    writeFileSync(draft, raw, { flag: 'wx', mode: 0o600, flush: true });
    if (create) linkSync(draft, file);
    else renameSync(draft, file);
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

function giaoDich(file, update) {
  const lock = file + '.lock';
  try { mkdirSync(lock, { mode: 0o700 }); }
  catch { throw new Error('Kho F15 đang được xử lý hoặc không có quyền ghi.'); }
  try { return update(); }
  finally { rmdirSync(lock); }
}

function mocThoiGian(text) {
  if (text === 'never') return null;
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(text ?? '')) throw new Error('Cần thời hạn UTC YYYY-MM-DDTHH:MM:SSZ hoặc never.');
  const value = Date.parse(text);
  if (!Number.isFinite(value) || new Date(value).toISOString().replace('.000Z', 'Z') !== text) {
    throw new Error('Thời hạn UTC không hợp lệ.');
  }
  return value / 1000;
}

const usage = 'Lệnh F15: init <actor>, issue <actor> <khách> <UUID> <gói> <UTC|never>, ' +
  'renew <actor> <mã-cũ> <UTC|never>, replace <actor> <mã-cũ> <UUID> <gói> <UTC|never>, revoke <actor> <mã>, ' +
  'rotate <actor>, root, policy, license <mã>, history, backup <tệp-mới>, restore <tệp-sao-lưu>.';
const counts = { init: 1, issue: 5, renew: 3, replace: 5, revoke: 2, rotate: 1,
  root: 0, policy: 0, license: 1, history: 0, backup: 1, restore: 1 };

function thaoTac(file, action, args, passphrase) {
  if (!Object.hasOwn(counts, action) || counts[action] !== args.length) throw new Error(usage);
  if (action === 'restore') {
    const { raw } = moKho(resolve(args[0]), passphrase);
    luu(file, raw, true);
    return { restored: true };
  }
  if (action === 'backup') {
    const { raw } = moKho(file, passphrase);
    luu(resolve(args[0]), raw, true);
    return { backedUp: true };
  }
  if (['root', 'policy', 'license', 'history'].includes(action)) {
    const { vault } = moKho(file, passphrase);
    if (action === 'root') return createPublicKey(vault.root).export({ type: 'spki', format: 'pem' });
    if (action === 'policy') return ky(maHoaChinhSach(vault.policy), vault.root);
    if (action === 'history') return vault.events;
    const signed = vault.licenses[args[0]]?.signed;
    if (!Object.hasOwn(vault.licenses, args[0]) || typeof signed !== 'string') throw new Error('Không tìm thấy mã giấy phép.');
    return signed;
  }
  const [actor, first, second, third, fourth] = args;
  if (!actorPattern.test(actor ?? '')) throw new Error('Cần mã người thao tác.');
  return giaoDich(file, () => {
    const at = new Date().toISOString();
    if (action === 'init') {
      const root = khoaMoi();
      const active = khoaMoi();
      const key = createPublicKey(active).export({ type: 'spki', format: 'der' }).toString('base64url');
      const vault = { root, active, policy: { sequence: 1, keys: [key], revoked: [] },
        licenses: {}, events: [{ action, actor, at }] };
      luu(file, dongKho(vault, passphrase), true);
      return { initialized: true };
    }
    const { vault } = moKho(file, passphrase);
    const policy = vault.policy;
    const event = { action, actor, at };
    function revoke(id) {
      if (policy.revoked.includes(id) || policy.revoked.length >= soThuHoiToiDa) {
        throw new Error('Giấy phép đã thu hồi hoặc danh sách thu hồi đã đầy.');
      }
      policy.revoked.push(id);
      policy.sequence++;
      event.previousLicenseId = id;
    }
    if (action === 'rotate') {
      if (policy.keys.length >= soKhoaToiDa) throw new Error('Đã đạt giới hạn số khóa phát hành.');
      vault.active = khoaMoi();
      policy.keys.unshift(createPublicKey(vault.active).export({ type: 'spki', format: 'der' }).toString('base64url'));
      policy.sequence++;
      event.sequence = policy.sequence;
    } else {
      const previous = action === 'issue' ? null : (Object.hasOwn(vault.licenses, first) ? vault.licenses[first] : null);
      if (action !== 'issue' && !previous) throw new Error('Không tìm thấy mã giấy phép cần cập nhật.');
      if (action === 'revoke') revoke(first);
      else {
        const customerId = previous ? previous.claims.customerId : first;
        const installationId = action === 'renew' ? previous.claims.installationId : second;
        const planId = action === 'renew' ? previous.claims.planId : third;
        const expiresAt = mocThoiGian(action === 'renew' ? second : fourth);
        if (!uuid.test(installationId ?? '')) throw new Error('Cần UUID chữ thường của bản cài.');
        if (action === 'renew' && (previous.claims.expiresAt === null ||
            (expiresAt !== null && expiresAt <= previous.claims.expiresAt))) {
          throw new Error('Gia hạn cần thời hạn mới dài hơn giấy phép cũ.');
        }
        const claims = { licenseId: randomUUID(), customerId, installationId, planId,
          notBefore: Math.floor(Date.now() / 1000), expiresAt };
        const signed = ky(maHoaNoiDungGiayPhep(claims, dinhDangQuanLy), vault.active);
        if (previous) revoke(first);
        const revoked = new Set(policy.revoked);
        if (Object.values(vault.licenses).some(({ claims: old }) => old.installationId === installationId &&
            !revoked.has(old.licenseId))) throw new Error('Bản cài đã được cấp giấy phép. Dùng renew hoặc replace.');
        vault.licenses[claims.licenseId] = { claims, signed };
        Object.assign(event, claims);
      }
    }
    vault.events.push(event);
    luu(file, dongKho(vault, passphrase), false);
    return event;
  });
}

if (import.meta.main) {
  process.umask(0o077);
  try {
    const [file, action, ...args] = process.argv.slice(2);
    if (!file) throw new Error('Cách dùng: node poc/f15-cap-giay-phep.mjs <kho-mã-hóa> <lệnh>. ' + usage);
    const input = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      size += chunk.length;
      if (size > 1026) throw new Error('Câu mật khẩu vượt giới hạn.');
      input.push(chunk);
    }
    const passphrase = Buffer.concat(input).toString('utf8').replace(/\r?\n$/, '');
    if (passphrase.length < 16 || /[\r\n]/.test(passphrase)) throw new Error('Nhập một câu mật khẩu ít nhất 16 ký tự qua stdin.');
    const result = thaoTac(resolve(file), action, args, passphrase);
    console.log(typeof result === 'string' ? result.trimEnd() : JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.code ? 'Thao tác F15 không thành công. Kiểm tra tệp đích mới và quyền truy cập.' : error.message);
    process.exitCode = 1;
  }
}
