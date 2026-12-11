import { createHash, createPublicKey, verify } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { dinhDangQuanLy, kichCoGiayPhepToiDa, xacMinhGiayPhep } from './f15-giay-phep.mjs';
import { docKhoaCongKhai, docTepNho } from './f15-kiem-giay-phep.mjs';

const prefix = 'HTMART-F15-POLICY-v1';
export const soKhoaToiDa = 64;
export const soThuHoiToiDa = 100_000;
const maxPolicy = 8 * 1024 * 1024;
const rejected = code => ({ status: 'rejected', code });
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const dauVetKhoaF15 = key => sha256(key.export({ type: 'spki', format: 'der' }));

export function maHoaChinhSach({ sequence, keys, revoked }) {
  return prefix + '.' + Buffer.from(JSON.stringify({ sequence, keys, revoked })).toString('base64url');
}

function docChinhSach(file, root) {
  const [format, payload, signature, ...extra] = (file ?? '').split('.');
  if (format !== prefix || extra.length || !payload || !signature) throw new Error();
  const sig = Buffer.from(signature, 'base64url');
  if (sig.length !== 64 || sig.toString('base64url') !== signature ||
      !verify(null, Buffer.from(format + '.' + payload), root, sig)) throw new Error();
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  if (!Number.isSafeInteger(data.sequence) || data.sequence < 1 ||
      !Array.isArray(data.keys) || !data.keys.length || data.keys.length > soKhoaToiDa ||
      !Array.isArray(data.revoked) || data.revoked.length > soThuHoiToiDa ||
      data.revoked.some(id => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) ||
      new Set(data.revoked).size !== data.revoked.length ||
      maHoaChinhSach(data) !== format + '.' + payload) throw new Error();
  const keys = data.keys.map(value => {
    if (typeof value !== 'string' || value.length > 120) throw new Error();
    const der = Buffer.from(value, 'base64url');
    const key = createPublicKey({ key: der, type: 'spki', format: 'der' });
    if (key.asymmetricKeyType !== 'ed25519' || key.export({ type: 'spki', format: 'der' }).toString('base64url') !== value) {
      throw new Error();
    }
    return key;
  });
  return { sequence: data.sequence, keys, revoked: new Set(data.revoked), fingerprint: sha256(file) };
}

function ghiPhienBan(file, root, installationId, policy) {
  const db = new DatabaseSync(file, { timeout: 2000 });
  try {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS accepted_policy (
        slot INTEGER PRIMARY KEY CHECK (slot = 1), installation TEXT NOT NULL,
        root TEXT NOT NULL, sequence INTEGER NOT NULL, fingerprint TEXT NOT NULL
      ) STRICT;`);
    const last = db.prepare('SELECT installation, root, sequence, fingerprint FROM accepted_policy WHERE slot = 1').get();
    if (last && (last.installation !== installationId || last.root !== root ||
        last.sequence > policy.sequence || (last.sequence === policy.sequence && last.fingerprint !== policy.fingerprint))) {
      return false;
    }
    db.prepare('INSERT OR REPLACE INTO accepted_policy VALUES (1, ?, ?, ?, ?)')
      .run(installationId, root, policy.sequence, policy.fingerprint);
    db.exec('COMMIT');
    return true;
  } finally { db.close(); }
}

export function xacMinhQuanLy({ installationId, customerId, rootPath, licensePath, policyPath, statePath }) {
  const root = docKhoaCongKhai(rootPath);
  if (root?.asymmetricKeyType !== 'ed25519') return rejected('INVALID_TRUST_KEY');
  let policy;
  try {
    policy = docChinhSach(docTepNho(policyPath, maxPolicy)?.replace(/\r?\n$/, ''), root);
  } catch { return rejected('INVALID_POLICY'); }
  if (!ghiPhienBan(statePath, dauVetKhoaF15(root), installationId, policy)) return rejected('POLICY_ROLLBACK');
  const license = docTepNho(licensePath, kichCoGiayPhepToiDa + 2)?.replace(/\r?\n$/, '');
  for (const publicKey of policy.keys) {
    const result = xacMinhGiayPhep(license, { installationId, publicKey, format: dinhDangQuanLy });
    if (result.code === 'BAD_SIGNATURE') continue;
    if (result.status === 'rejected') return result;
    if (result.license.customerId !== customerId) return rejected('WRONG_CUSTOMER');
    if (policy.revoked.has(result.license.licenseId)) return rejected('REVOKED');
    return result;
  }
  return rejected('BAD_SIGNATURE');
}
