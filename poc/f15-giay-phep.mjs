import { KeyObject, verify } from 'node:crypto';

const dinhDang = 'HTMART-F15-DEMO-v1';
export const dinhDangQuanLy = 'HTMART-F15-v1';
const maHopLe = /^[A-Za-z0-9_-]{1,64}$/;
export const kichCoGiayPhepToiDa = 2048;

function laMa(value) {
  return typeof value === 'string' && maHopLe.test(value);
}

function laGiayUnix(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function chuanHoaNoiDung(claims) {
  if (!claims || typeof claims !== 'object' || Array.isArray(claims) || Object.keys(claims).length !== 6) {
    throw new Error('INVALID_CLAIMS');
  }
  const fields = ['licenseId', 'customerId', 'installationId', 'planId', 'notBefore', 'expiresAt'];
  const { licenseId, customerId, installationId, planId, notBefore, expiresAt } = claims;
  if (!fields.every(field => Object.hasOwn(claims, field)) ||
      ![licenseId, customerId, installationId, planId].every(laMa) ||
      !laGiayUnix(notBefore) ||
      (expiresAt !== null && (!laGiayUnix(expiresAt) || expiresAt <= notBefore))) {
    throw new Error('INVALID_CLAIMS');
  }
  return { licenseId, customerId, installationId, planId, notBefore, expiresAt };
}

export function maHoaNoiDungGiayPhep(claims, version = dinhDang) {
  const payload = Buffer.from(JSON.stringify(chuanHoaNoiDung(claims))).toString('base64url');
  return `${version}.${payload}`;
}

function docBase64Url(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) return;
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.toString('base64url') === value) return bytes;
}

const tuChoi = code => ({ status: 'rejected', code });

export function xacMinhGiayPhep(file, { installationId, publicKey, now = Math.floor(Date.now() / 1000),
  format = dinhDang } = {}) {
  if (!laMa(installationId)) return tuChoi('INVALID_INSTALLATION');
  if (!(publicKey instanceof KeyObject) || publicKey.type !== 'public' || publicKey.asymmetricKeyType !== 'ed25519') {
    return tuChoi('INVALID_TRUST_KEY');
  }
  if (!laGiayUnix(now)) return tuChoi('INVALID_CLOCK');
  if (typeof file !== 'string' || file.length > kichCoGiayPhepToiDa) return tuChoi('INVALID_FORMAT');
  const [version, payload, signature, ...extra] = file.split('.');
  if (version !== format || extra.length) return tuChoi('INVALID_FORMAT');
  const bytes = docBase64Url(payload);
  const signatureBytes = docBase64Url(signature);
  if (!bytes || signatureBytes?.length !== 64) return tuChoi('INVALID_FORMAT');

  const signed = `${version}.${payload}`;
  if (!verify(null, Buffer.from(signed), publicKey, signatureBytes)) return tuChoi('BAD_SIGNATURE');

  let license;
  try {
    license = chuanHoaNoiDung(JSON.parse(bytes.toString('utf8')));
    // Canonical bytes also reject alternate encodings and duplicate JSON fields.
    if (maHoaNoiDungGiayPhep(license, format) !== signed) return tuChoi('INVALID_CLAIMS');
  } catch {
    return tuChoi('INVALID_CLAIMS');
  }
  if (license.installationId !== installationId) return tuChoi('WRONG_INSTALLATION');
  if (now < license.notBefore) return tuChoi('NOT_YET_VALID');
  if (license.expiresAt !== null && now >= license.expiresAt) return tuChoi('EXPIRED');
  return { status: 'active', license };
}
