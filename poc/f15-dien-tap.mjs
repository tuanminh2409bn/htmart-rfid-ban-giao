import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { maHoaNoiDungGiayPhep } from './f15-giay-phep.mjs';

function dienTap(parent, installationId = 'RFID-THU-A') {
  const directory = mkdtempSync(join(resolve(parent), 'htmart-f15-'));
  function ghi(name, data) {
    writeFileSync(join(directory, name), data, { flag: 'wx', mode: 0o600 });
  }

  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const now = Math.floor(Date.now() / 1000);
  const hopLe = {
    licenseId: 'F15-THU-01', customerId: 'KH-THU', installationId,
    planId: 'KHO-THU', notBefore: now - 60, expiresAt: now + 3600,
  };
  function ky(claims) {
    const signed = maHoaNoiDungGiayPhep(claims);
    const signature = sign(null, Buffer.from(signed), privateKey).toString('base64url');
    return `${signed}.${signature}`;
  }

  ghi('cong-khai.pem', publicKey.export({ type: 'spki', format: 'pem' }));
  ghi('ban-cai-a.json', JSON.stringify({ installationId }) + '\n');
  ghi('ban-cai-b.json', JSON.stringify({ installationId: 'RFID-THU-B' }) + '\n');
  const issued = ky(hopLe);
  ghi('hop-le.license', issued + '\n');
  ghi('vinh-vien.license', ky({ ...hopLe, licenseId: 'F15-THU-02', expiresAt: null }) + '\n');
  ghi('het-han.license', ky({ ...hopLe, licenseId: 'F15-THU-03', expiresAt: now - 1 }) + '\n');
  ghi('chua-hieu-luc.license', ky({ ...hopLe, licenseId: 'F15-THU-04', notBefore: now + 600 }) + '\n');
  const payloadDaSua = maHoaNoiDungGiayPhep({ ...hopLe, planId: 'KHO-DA-SUA' });
  ghi('bi-sua.license', `${payloadDaSua}.${issued.split('.').at(-1)}\n`);

  const checks = [
    ['hop-le', 'a', 'hop-le', 'ACTIVE'],
    ['vinh-vien', 'a', 'vinh-vien', 'ACTIVE'],
    ['sai-ban-cai', 'b', 'hop-le', 'WRONG_INSTALLATION'],
    ['het-han', 'a', 'het-han', 'EXPIRED'],
    ['chua-hieu-luc', 'a', 'chua-hieu-luc', 'NOT_YET_VALID'],
    ['bi-sua', 'a', 'bi-sua', 'BAD_SIGNATURE'],
  ];
  const verifier = fileURLToPath(new URL('./f15-kiem-giay-phep.mjs', import.meta.url));
  const scenarios = checks.map(([id, installation, license, expected]) => {
    const result = spawnSync(process.execPath, [
      verifier, join(directory, `ban-cai-${installation}.json`), join(directory, 'cong-khai.pem'),
      join(directory, `${license}.license`),
    ], { encoding: 'utf8', timeout: 5000 });
    if (result.error || ![0, 1].includes(result.status)) throw new Error(`Trình xác minh lỗi ở ca ${id}.`);
    const verified = JSON.parse(result.stdout);
    const shouldAccept = expected === 'ACTIVE';
    const code = verified.status === 'active' ? 'ACTIVE' : verified.code;
    if (code !== expected || result.status !== (shouldAccept ? 0 : 1) ||
        verified.status !== (shouldAccept ? 'active' : 'rejected')) {
      throw new Error(`Kết quả ca ${id} khác kỳ vọng.`);
    }
    return { id, code, exitCode: result.status };
  });
  return { directory, scenarios };
}

if (import.meta.main) {
  try {
    const [parent, installationId, ...extra] = process.argv.slice(2);
    if (extra.length || (installationId !== undefined && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(installationId))) {
      throw new Error('Cách dùng: node poc/f15-dien-tap.mjs [thư-mục-cha [UUID-bản-cài]]');
    }
    console.log(JSON.stringify(dienTap(parent ?? tmpdir(), installationId), null, 2));
  } catch (error) {
    console.error(`F15: ${error.message}`);
    process.exitCode = 1;
  }
}
