import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { taoTaiKhoanThu } from './tai-khoan-thu.mjs';

const issuer = fileURLToPath(new URL('./f15-cap-giay-phep.mjs', import.meta.url));
const client = fileURLToPath(new URL('./ban-cai-tham-chieu.mjs', import.meta.url));
const env = { PATH: process.env.PATH, HTMART_REFERENCE_PORT: '0', HTMART_PRINTER_MODE: 'disabled' };
const passphrase = 'tuyet-doi-chi-dung-dien-tap-f15';

function command(script, args, options = {}) {
  const res = spawnSync(process.execPath, [script, ...args], { env, encoding: 'utf8', timeout: 5000, ...options });
  assert.equal(res.error, undefined);
  return res;
}

function success(result) {
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trimEnd();
}

async function start(config) {
  const child = spawn(process.execPath, [client, 'start'], { env: { ...env, ...config }, stdio: ['ignore', 'pipe', 'pipe'] });
  const exit = once(child, 'close');
  try {
    const address = await Promise.race([
      once(child.stdout, 'data').then(([text]) => /http:\/\/127\.0\.0\.1:\d+/.exec(text.toString())?.[0]),
      exit.then(() => undefined),
    ]);
    assert.ok(address, 'Bản cài phải báo cổng khi giấy phép hợp lệ.');
    const response = await fetch(address + '/auth/me', { signal: AbortSignal.timeout(3000) });
    assert.equal(response.status, 401);
    await response.body.cancel();
  } finally {
    child.kill('SIGTERM');
    await exit;
  }
}

test('F15 cấp phép qua CLI, gia hạn, chuyển máy, thu hồi, quay vòng khóa và khôi phục độc lập', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'htmart-f15-issuer-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const vault = join(dir, 'internal');
  const backup = join(dir, 'encrypted-backup');
  const transferredVault = join(dir, 'separate-operator-host');
  const actor = 'htmart-thu';
  let store = vault;
  const run = (...args) => command(issuer, [store, ...args], { input: passphrase + '\n' });
  const issueResult = (...args) => JSON.parse(success(run(...args)));
  issueResult('init', actor);
  assert.equal((await stat(vault)).mode & 0o777, 0o600);
  assert.doesNotMatch(await readFile(vault, 'utf8'), /PRIVATE KEY|htmart-thu|KH-MAU/);
  assert.equal(command(issuer, [store, 'history'], { input: 'cau-mat-khau-thu-khong-dung' }).status, 1);
  assert.equal(run('init', actor).status, 1);

  const accounts = join(dir, 'accounts.json');
  const { records } = await taoTaiKhoanThu();
  await writeFile(accounts, JSON.stringify(records));
  const rootPath = join(dir, 'root.pem');
  const policyPath = join(dir, 'policy.f15');
  await writeFile(rootPath, success(run('root')) + '\n');
  const publish = async () => writeFile(policyPath, success(run('policy')) + '\n');
  function init(id) {
    const config = { HTMART_POC_ACCOUNTS: accounts, HTMART_POC_DB: join(dir, id + '.sqlite') };
    return { ...config, HTMART_REFERENCE_ID: success(command(client, ['init'], { env: { ...env, ...config } })),
      HTMART_F15_CUSTOMER_ID: 'KH-MAU', HTMART_F15_PUBLIC_KEY: rootPath,
      HTMART_F15_POLICY: policyPath, HTMART_F15_POLICY_STATE: join(dir, id + '-policy.sqlite'),
      HTMART_F15_LICENSE: join(dir, id + '.license') };
  }
  const a = init('A');
  const b = init('B');
  const c = init('C');
  const today = Math.floor(Date.now() / 1000) * 1000;
  const sedate = day => new Date(today + day * 86_400_000)
    .toISOString().replace('.000Z', 'Z');
  const first = issueResult('issue', actor, 'KH-MAU', a.HTMART_REFERENCE_ID, 'KHO-A', sedate(7));
  const old = success(run('license', first.licenseId));
  const writeLicense = (config, signed) => writeFile(config.HTMART_F15_LICENSE, signed + '\r\n');
  await publish();
  const policy1 = await readFile(policyPath);
  await writeLicense(a, old);
  const rejects = (config, code) => {
    const res = command(client, ['start'], { env: { ...env, ...config } });
    assert.equal(res.status, 1);
    assert.equal(res.stdout, '');
    assert.match(res.stderr, new RegExp('\\[' + code + '\\]'));
  };
  await start(a);
  rejects({ ...a, HTMART_F15_CUSTOMER_ID: 'KH-KHAC' }, 'WRONG_CUSTOMER');
  rejects({ ...a, HTMART_F15_POLICY: '', HTMART_F15_POLICY_STATE: '' }, 'INVALID_FORMAT');
  await writeLicense(b, old);
  rejects(b, 'WRONG_INSTALLATION');
  await writeLicense(a, old.slice(0, -4) + 'AAAA');
  rejects(a, 'BAD_SIGNATURE');
  await writeLicense(a, old);
  const duplicate = run('issue', actor, 'KH-MAU', a.HTMART_REFERENCE_ID, 'KHO-A', 'never');
  assert.equal(duplicate.status, 1);
  assert.equal(run('renew', actor, first.licenseId, sedate(5)).status, 1);

  const renewed = issueResult('renew', actor, first.licenseId, sedate(14));
  assert.equal(renewed.expiresAt - first.expiresAt, 604800);
  await publish();
  rejects(a, 'REVOKED');
  await writeFile(policyPath, policy1);
  rejects(a, 'POLICY_ROLLBACK');
  await publish();
  await writeLicense(a, success(run('license', renewed.licenseId)));
  await start(a);

  issueResult('rotate', actor);
  await publish();
  await start(a);
  const moved = issueResult('replace', actor, renewed.licenseId, b.HTMART_REFERENCE_ID, 'KHO-B', 'never');
  await publish();
  rejects(a, 'REVOKED');
  await writeLicense(b, success(run('license', moved.licenseId)));
  await start(b);
  assert.equal(moved.planId, 'KHO-B');
  assert.equal(moved.expiresAt, null);

  issueResult('backup', backup);
  assert.doesNotMatch(await readFile(backup, 'utf8'), /PRIVATE KEY|KH-MAU/);
  store = transferredVault;
  issueResult('restore', backup);
  assert.equal(success(run('root')) + '\n', await readFile(rootPath, 'utf8'));
  assert.deepEqual(issueResult('history').map(event => event.action), ['init', 'issue', 'renew', 'rotate', 'replace']);
  await publish();
  await start(b);
  const newClient = issueResult('issue', actor, 'KH-MAU', c.HTMART_REFERENCE_ID, 'KHO-C', 'never');
  await writeLicense(c, success(run('license', newClient.licenseId)));
  await start(c);
  issueResult('revoke', actor, moved.licenseId);
  await publish();
  rejects(b, 'REVOKED');
  await start(c);
  const damaged = await readFile(policyPath, 'utf8');
  await writeFile(policyPath, damaged.replace(/.{6}\n$/, 'AAAAAA\n'));
  rejects(c, 'INVALID_POLICY');
});
