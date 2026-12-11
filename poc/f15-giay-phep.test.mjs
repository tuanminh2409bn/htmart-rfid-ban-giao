import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { maHoaNoiDungGiayPhep, xacMinhGiayPhep } from './f15-giay-phep.mjs';

const pair = generateKeyPairSync('ed25519');
const claims = {
  licenseId: 'GP-01',
  customerId: 'KH-THU',
  installationId: 'RFID-THU-A',
  planId: 'KHO-THU',
  notBefore: 1796083200,
  expiresAt: 1796086800,
};
const trust = { installationId: claims.installationId, publicKey: pair.publicKey, now: claims.notBefore };
const ky = (noidung, privateKey = pair.privateKey) =>
  `${noidung}.${sign(null, Buffer.from(noidung), privateKey).toString('base64url')}`;
const giayPhep = ky(maHoaNoiDungGiayPhep(claims));

test('F15 chấp nhận từ đầu khoảng hiệu lực và từ chối đúng giây hết hạn', () => {
  assert.deepEqual(xacMinhGiayPhep(giayPhep, trust), { status: 'active', license: claims });
  assert.equal(xacMinhGiayPhep(giayPhep, { ...trust, now: claims.expiresAt - 1 }).status, 'active');
  assert.deepEqual(xacMinhGiayPhep(giayPhep, { ...trust, now: claims.expiresAt }), { status: 'rejected', code: 'EXPIRED' });
  assert.deepEqual(xacMinhGiayPhep(giayPhep, { ...trust, now: claims.notBefore - 1 }), {
    status: 'rejected', code: 'NOT_YET_VALID',
  });
});

test('F15 giấy phép vĩnh viễn vẫn cần đúng bản cài và mốc bắt đầu', () => {
  const perpetual = ky(maHoaNoiDungGiayPhep({ ...claims, expiresAt: null }));
  assert.equal(xacMinhGiayPhep(perpetual, { ...trust, now: claims.expiresAt + 100000 }).license.expiresAt, null);
  assert.deepEqual(xacMinhGiayPhep(perpetual, { ...trust, installationId: 'RFID-THU-B' }), {
    status: 'rejected', code: 'WRONG_INSTALLATION',
  });
  assert.equal(xacMinhGiayPhep(perpetual, { ...trust, now: claims.notBefore - 1 }).code, 'NOT_YET_VALID');
});

test('F15 từ chối nội dung sửa, khóa ký khác và định dạng giấy phép khác', () => {
  const altered = maHoaNoiDungGiayPhep({ ...claims, planId: 'KHO-KHAC' }) + '.' + giayPhep.split('.').at(-1);
  assert.deepEqual(xacMinhGiayPhep(altered, trust), { status: 'rejected', code: 'BAD_SIGNATURE' });
  const other = generateKeyPairSync('ed25519');
  assert.equal(xacMinhGiayPhep(ky(maHoaNoiDungGiayPhep(claims), other.privateKey), trust).code, 'BAD_SIGNATURE');
  assert.equal(xacMinhGiayPhep(giayPhep.replace(/^.*?\./, 'DINH-DANG-KHAC.'), trust).code, 'INVALID_FORMAT');
});

test('F15 chặn giấy phép hỏng, quá cỡ và JSON ký có trường lặp hoặc trường ngoài mẫu', () => {
  const [prefix, payload, signature] = giayPhep.split('.');
  assert.equal(xacMinhGiayPhep(`${prefix}.${payload}=.${signature}`, trust).code, 'INVALID_FORMAT');
  assert.equal(xacMinhGiayPhep(`${prefix}.${payload}.eA`, trust).code, 'INVALID_FORMAT');
  assert.equal(xacMinhGiayPhep(giayPhep + '.x', trust).code, 'INVALID_FORMAT');
  assert.equal(xacMinhGiayPhep('a'.repeat(5000), trust).code, 'INVALID_FORMAT');
  for (const json of [
    '{',
    JSON.stringify({ ...claims, admin: true }),
    JSON.stringify(claims).replace('"licenseId":"GP-01"', '"licenseId":"OTHER","licenseId":"GP-01"'),
  ]) {
    const signed = ky(`${prefix}.${Buffer.from(json).toString('base64url')}`);
    assert.deepEqual(xacMinhGiayPhep(signed, trust), { status: 'rejected', code: 'INVALID_CLAIMS' });
  }
});

test('F15 từ chối cấu hình khóa và thời gian không hợp lệ', () => {
  const wrongAlgorithm = generateKeyPairSync('ed448').publicKey;
  assert.equal(xacMinhGiayPhep(giayPhep, { ...trust, publicKey: wrongAlgorithm }).code, 'INVALID_TRUST_KEY');
  assert.equal(xacMinhGiayPhep(giayPhep, { ...trust, publicKey: pair.privateKey }).code, 'INVALID_TRUST_KEY');
  assert.equal(xacMinhGiayPhep(giayPhep, { ...trust, now: NaN }).code, 'INVALID_CLOCK');
  assert.equal(xacMinhGiayPhep(giayPhep, { ...trust, installationId: '' }).code, 'INVALID_INSTALLATION');
  assert.throws(() => maHoaNoiDungGiayPhep({ ...claims, expiresAt: claims.notBefore }), { message: 'INVALID_CLAIMS' });
  assert.throws(() => maHoaNoiDungGiayPhep({ ...claims, installationId: 123 }), { message: 'INVALID_CLAIMS' });
});

test('F15 diễn tập qua CLI với tiến trình xác minh riêng và các tệp kiểm tra công khai', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'htmart-f15-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const demo = fileURLToPath(new URL('./f15-dien-tap.mjs', import.meta.url));
  const verify = fileURLToPath(new URL('./f15-kiem-giay-phep.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [demo, root], { encoding: 'utf8', timeout: 7000 });
  assert.equal(run.error, undefined);
  assert.equal(run.status, 0, run.stderr);
  const { directory, scenarios } = JSON.parse(run.stdout);
  assert.deepEqual(scenarios.map(({ id, code }) => [id, code]), [
    ['hop-le', 'ACTIVE'], ['vinh-vien', 'ACTIVE'], ['sai-ban-cai', 'WRONG_INSTALLATION'],
    ['het-han', 'EXPIRED'], ['chua-hieu-luc', 'NOT_YET_VALID'], ['bi-sua', 'BAD_SIGNATURE'],
  ]);
  assert.ok(directory.startsWith(root + '/'));
  const files = readdirSync(directory);
  assert.deepEqual(files.sort(), [
    'ban-cai-a.json', 'ban-cai-b.json', 'bi-sua.license', 'chua-hieu-luc.license',
    'cong-khai.pem', 'het-han.license', 'hop-le.license', 'vinh-vien.license',
  ]);
  for (const file of files) assert.doesNotMatch(readFileSync(join(directory, file), 'utf8'), /PRIVATE KEY/);
  const check = (key = 'cong-khai.pem', license = 'hop-le.license') =>
    spawnSync(process.execPath, [verify, ...['ban-cai-a.json', key, license].map(file => join(directory, file))],
      { encoding: 'utf8', timeout: 3000 });
  const restart = check();
  assert.equal(restart.status, 0, restart.stderr);
  assert.equal(JSON.parse(restart.stdout).status, 'active');
  writeFileSync(join(directory, 'qua-co.license'), '0'.repeat(7000), { flag: 'wx' });
  const rejected = check('cong-khai.pem', 'qua-co.license');
  assert.equal(rejected.status, 1);
  assert.deepEqual(JSON.parse(rejected.stdout), { status: 'rejected', code: 'INVALID_FORMAT' });
});
