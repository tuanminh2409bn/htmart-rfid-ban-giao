import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer, request as requestHttp } from 'node:http';
import { createServer as createHttpsServer, request as requestHttps } from 'node:https';
import { arch, platform, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';

const run = promisify(execFile);
const host = '127.0.0.1';
const stockA = '/warehouses/KHO-A/stock';
const stockB = '/warehouses/KHO-B/stock';
const sourceArchive = 'htmart-rfid-u17-source.tgz';
const runtimeArchive = 'htmart-rfid-u17-darwin-arm64.tgz';
const childEnv = { PATH: process.env.PATH, TMPDIR: tmpdir(), NEXT_TELEMETRY_DISABLED: '1' };
const apiPrefix = '/api/backend';

async function listen(server) {
  const ready = once(server, 'listening');
  server.listen(0, host);
  await ready;
  return server.address().port;
}

async function startNode(entry, args, env, readyPattern) {
  const child = spawn(process.execPath, [entry, ...args], {
    env: { ...childEnv, ...env }, stdio: ['ignore', 'pipe', 'ignore'],
  });
  const stopped = new Promise(resolve => child.once('close', resolve));
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    const force = setTimeout(() => child.kill('SIGKILL'), 5000);
    try { await stopped; } finally { clearTimeout(force); }
  };
  try {
    const origin = await new Promise((resolve, reject) => {
      let output = '';
      const timeout = setTimeout(() => reject(new Error('Hết thời gian chờ dịch vụ cục bộ.')), 12000);
      child.once('error', reject);
      child.once('close', code => {
        clearTimeout(timeout);
        reject(new Error(`Dịch vụ dừng trước khi sẵn sàng (mã ${code}).`));
      });
      child.stdout.setEncoding('utf8').on('data', chunk => {
        output = (output + chunk).slice(-4096);
        const address = readyPattern.exec(output)?.[1];
        if (address) {
          clearTimeout(timeout);
          resolve(address);
        }
      });
    });
    return { origin, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

function request(origin, route, { token, body, tls } = {}) {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const url = new URL(route, origin);
  const headers = {};
  if (token) headers.authorization = 'Bearer ' + token;
  if (payload !== undefined) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = Buffer.byteLength(payload);
  }
  return new Promise((resolve, reject) => {
    const makeRequest = url.protocol === 'https:' ? requestHttps : requestHttp;
    const req = makeRequest(url, {
      ...tls, method: payload === undefined ? 'GET' : 'POST', headers, agent: false,
      signal: AbortSignal.timeout(8000),
    }, async res => {
      try {
        const network = { version: res.socket.getProtocol?.(), authorized: res.socket.authorized };
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        const data = Buffer.concat(chunks).toString('utf8');
        const type = res.headers['content-type'] ?? '';
        resolve({ status: res.statusCode, headers: res.headers, ...network,
          body: type.startsWith('application/json') ? JSON.parse(data) : undefined,
          csv: type.startsWith('text/csv') ? data : undefined });
      } catch (error) { reject(error); }
    });
    req.on('error', reject);
    req.end(payload);
  });
}

async function moHttpsWeb(dir, webOrigin) {
  await writeFile(join(dir, 'tls.cnf'),
    '[req]\ndistinguished_name=dn\nx509_extensions=server\nprompt=no\n[dn]\nCN=127.0.0.1\n' +
    '[server]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\n' +
    'extendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1\n', { mode: 0o600 });
  await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '1',
    '-config', 'tls.cnf', '-keyout', 'tls.key', '-out', 'tls.pem'], { cwd: dir, timeout: 8000 });
  const [cert, key] = await Promise.all(['tls.pem', 'tls.key'].map(file => readFile(join(dir, file))));
  const server = createHttpsServer({ cert, key, minVersion: 'TLSv1.2' }, (input, output) => {
    const upstream = requestHttp(webOrigin, {
      path: input.url, method: input.method, headers: { ...input.headers, host: new URL(webOrigin).host }, agent: false,
      signal: AbortSignal.timeout(8000),
    }, reply => {
      output.writeHead(reply.statusCode, reply.headers);
      reply.pipe(output);
    });
    upstream.on('error', () => {
      if (output.headersSent) output.destroy();
      else output.writeHead(502).end();
    });
    input.pipe(upstream);
  });
  const port = await listen(server);
  return { server, origin: 'https://' + host + ':' + port, tls: { ca: cert } };
}

async function loadArchives(dir, archives) {
  const manifest = (await readFile(join(archives, 'SHA256SUMS'), 'utf8')).split('\n');
  const hashes = {};
  for (const [name, target] of [[sourceArchive, 'source'], [runtimeArchive, 'runtime']]) {
    const suffix = '  ' + name;
    const hash = manifest.find(line => line.endsWith(suffix))?.slice(0, -suffix.length);
    const file = join(archives, name);
    if (!hash || hash !== createHash('sha256').update(await readFile(file)).digest('hex')) {
      throw new Error('SHA-256 không khớp cho gói U17 ' + name);
    }
    hashes[name] = hash;
    await mkdir(join(dir, target));
    await run('tar', ['-xf', file, '-C', join(dir, target)], { timeout: 15000 });
  }
  return hashes;
}

async function dienTap(dir, archives) {
  const hashes = await loadArchives(dir, archives);
  const source = join(dir, 'source/poc');
  const runtime = join(dir, 'runtime/htmart-rfid');
  const importModule = (base, name) => import(pathToFileURL(join(base, name)).href);
  const { taoTaiKhoanThu, taoDuLieuKhoThu } = await importModule(source, 'tai-khoan-thu.mjs');
  const { taoSoTaiKhoan, bamMatKhau } = await importModule(join(runtime, 'poc'), 'tai-khoan.mjs');
  const { taoMayChuNhapKho } = await importModule(join(runtime, 'poc'), 'nhap-kho-http.mjs');
  const { records, nhanThongTin } = await taoTaiKhoanThu({ haiKho: true });
  const support = { id: 'ho-tro-u18', role: 'viewer', warehouseIds: ['KHO-B'] };
  const supportPassword = randomBytes(24).toString('base64url');
  const accounts = [...records, { ...support, passwordHash: await bamMatKhau(supportPassword) }];
  const credentials = new Map([...nhanThongTin.map(({ id, password }) => [id, password]), [support.id, supportPassword]]);
  const accountFile = join(dir, 'accounts.json');
  const writeAccounts = async list => {
    const pending = accountFile + '.new';
    await writeFile(pending, JSON.stringify(list), { flag: 'wx', mode: 0o600 });
    await rename(pending, accountFile);
  };
  await writeAccounts(accounts);
  const config = {
    HTMART_POC_ACCOUNTS: accountFile, HTMART_POC_DB: join(dir, 'u18.sqlite'),
    HTMART_REFERENCE_PORT: '0', HTMART_P33_SIMULATION: '1',
  };
  const cli = join(runtime, 'poc/ban-cai-tham-chieu.mjs');
  const { stdout } = await run(process.execPath, [cli, 'init'], { env: { ...childEnv, ...config }, timeout: 8000 });
  config.HTMART_REFERENCE_ID = stdout.trim();
  const { stdout: licenseOutput } = await run(process.execPath, [join(source, 'f15-dien-tap.mjs'), dir, config.HTMART_REFERENCE_ID],
    { env: childEnv, timeout: 8000 });
  const licenseDir = JSON.parse(licenseOutput).directory;
  Object.assign(config, { HTMART_F15_CUSTOMER_ID: 'KH-THU',
    HTMART_F15_PUBLIC_KEY: join(licenseDir, 'cong-khai.pem'), HTMART_F15_LICENSE: join(licenseDir, 'hop-le.license') });
  const results = [];
  const check = (group, id, expected, actual) => {
    results.push({ group, id, expected, actual, passed: isDeepStrictEqual(expected, actual) });
  };
  const code = result => [result.status, result.body?.code ?? null];
  const login = (call, id, extra = {}) => call('/auth/login', { body: { id, password: credentials.get(id), ...extra } });
  const endpoint = (origin, tls) => (route, options) => request(origin, apiPrefix + route, { tls, ...options });
  const startBackend = () => startNode(cli, ['start'], config, /(http:\/\/127\.0\.0\.1:\d+)/);
  const closeServer = server => server?.[Symbol.asyncDispose]();
  let backend, web, gateway, expiryServer;
  try {
    backend = await startBackend();
    const portHint = createHttpServer();
    const webPort = await listen(portHint);
    await closeServer(portHint);
    web = await startNode(join(runtime, 'web/server.js'), [],
      { HOSTNAME: host, PORT: String(webPort), HTMART_API_ORIGIN: backend.origin },
      /Local:\s+(http:\/\/127\.0\.0\.1:\d+)/);
    gateway = await moHttpsWeb(dir, web.origin);
    const call = endpoint(gateway.origin, gateway.tls);
    const admin = await login(call, 'admin-thu');
    if (admin.status !== 200 || !admin.body?.token) throw new Error('Không đăng nhập được bằng quản trị thử.');
    await taoDuLieuKhoThu(backend.origin, admin.body.token);
    const page = await request(gateway.origin, '/login', { tls: gateway.tls });
    check('https', 'web-with-trusted-certificate', [200, true, 'TLSv1.3'], [page.status, page.authorized, page.version]);
    const unknownCert = await request(gateway.origin, '/login', { tls: { ca: [] } })
      .then(() => 'ACCEPTED', error => error.code);
    check('https', 'web-without-trusted-certificate', 'DEPTH_ZERO_SELF_SIGNED_CERT', unknownCert);

    const bytes = await readFile(accountFile, 'utf8');
    check('password', 'stored-scrypt-hashes', true,
      accounts.every(({ passwordHash }) => passwordHash.algorithm === 'scrypt-v1' &&
        /^[a-f0-9]{32}$/.test(passwordHash.salt) && /^[a-f0-9]{64}$/.test(passwordHash.hash)));
    check('password', 'stored-without-plaintext', false, [...credentials.values()].some(password => bytes.includes(password)));
    const wrong = await login(call, 'nv-a', { password: randomBytes(24).toString('base64url') });
    const unknown = await login(call, 'khong-co-u18', { password: randomBytes(24).toString('base64url') });
    check('password', 'generic-login-error', { replies: [[401, 'INVALID_LOGIN'], [401, 'INVALID_LOGIN']], sameBody: true },
      { replies: [code(wrong), code(unknown)], sameBody: isDeepStrictEqual(wrong.body, unknown.body) });
    const denied = [];
    const wrongPassword = randomBytes(24).toString('base64url');
    for (let attempt = 0; attempt < 12; attempt++) denied.push(code(await login(call, 'duyet-b', { password: wrongPassword })));
    check('password', 'login-throttled-per-account',
      { rejected: 12, next: [429, 'LOGIN_TRY_LATER'], otherAccountStatus: 200 },
      { rejected: denied.filter(reply => isDeepStrictEqual(reply, [401, 'INVALID_LOGIN'])).length,
        next: code(await login(call, 'duyet-b')), otherAccountStatus: (await login(call, 'duyet-a')).status });

    const previous = await login(call, 'nv-a');
    const current = await login(call, 'nv-a');
    check('session', 'login-response-metadata',
      { status: 200, cache: 'no-store', fields: ['account', 'expiresAt', 'token'] },
      { status: current.status, cache: current.headers['cache-control'], fields: Object.keys(current.body ?? {}).sort() });
    check('session', 'relogin-replaces-old-session', [[401, 'AUTH_REQUIRED'], [200, null]],
      [code(await call('/auth/me', { token: previous.body?.token })), code(await call('/auth/me', { token: current.body?.token }))]);
    check('session', 'logout-revokes-session', [[200, null], [401, 'AUTH_REQUIRED']],
      [code(await call('/auth/logout', { token: current.body?.token, body: {} })),
        code(await call('/auth/me', { token: current.body?.token }))]);

    let now = Date.now();
    const auth = taoSoTaiKhoan(accounts, () => now);
    expiryServer = taoMayChuNhapKho({ tepNhatKy: join(dir, 'expiry.sqlite'), taiKhoan: auth, mayIn: null });
    const expiryOrigin = 'http://' + host + ':' + await listen(expiryServer);
    const expiryCall = (route, options) => request(expiryOrigin, route, options);
    const expiryLogin = await login(expiryCall, 'nv-a');
    const expiresAt = Date.parse(expiryLogin.body?.expiresAt);
    const lifetimeMs = expiresAt - now;
    now = expiresAt - 1;
    const justBefore = await expiryCall('/auth/me', { token: expiryLogin.body?.token });
    now = expiresAt;
    const atExpiry = await expiryCall('/auth/me', { token: expiryLogin.body?.token });
    check('session', 'expiry-at-server-deadline',
      { lifetimeMs: 8 * 3600000, justBefore: [200, null], atExpiry: [401, 'AUTH_REQUIRED'] },
      { lifetimeMs, justBefore: code(justBefore), atExpiry: code(atExpiry) });

    const viewer = await login(call, 'xem-b', { role: 'admin', warehouseIds: ['KHO-A', 'KHO-B'] });
    const viewerAuth = { token: viewer.body?.token };
    const guest = await call(stockA);
    check('api', 'anonymous-stock-denied', { code: [401, 'AUTH_REQUIRED'], cache: 'no-store' },
      { code: code(guest), cache: guest.headers['cache-control'] });
    check('api', 'server-owned-warehouse-and-role',
      { account: { id: 'xem-b', role: 'viewer', warehouseIds: ['KHO-B'] }, stockB: [200, null], stockA: [403, 'FORBIDDEN'] },
      { account: viewer.body?.account, stockB: code(await call(stockB, viewerAuth)), stockA: code(await call(stockA, viewerAuth)) });
    const itemExport = warehouse => `/warehouses/${warehouse}/reports/stock-by-item/export`;
    const sameWarehouseCsv = await call(itemExport('KHO-B'), viewerAuth);
    check('api', 'csv-keeps-warehouse-scope',
      { allowed: 200, contentType: 'text/csv', containsOwnItem: true, containsOtherItem: false, denied: [403, 'FORBIDDEN'] },
      { allowed: sameWarehouseCsv.status, contentType: sameWarehouseCsv.headers['content-type']?.split(';')[0],
        containsOwnItem: sameWarehouseCsv.csv?.includes('CA-THE-B'), containsOtherItem: sameWarehouseCsv.csv?.includes('CA-THE-A'),
        denied: code(await call(itemExport('KHO-A'), viewerAuth)) });

    const supportLogin = await login(call, support.id);
    const supportAuth = { token: supportLogin.body?.token };
    check('support', 'scoped-read-only-access',
      { login: 200, account: support, ownWarehouse: [200, null], otherWarehouse: [403, 'FORBIDDEN'],
        audit: [403, 'FORBIDDEN'], write: [403, 'FORBIDDEN'] },
      { login: supportLogin.status, account: supportLogin.body?.account, ownWarehouse: code(await call(stockB, supportAuth)),
        otherWarehouse: code(await call(stockA, supportAuth)), audit: code(await call('/audit-log', supportAuth)),
        write: code(await call('/receipts', { ...supportAuth,
          body: { id: 'PN-U18-TU-CHOI', warehouseId: 'KHO-B', lines: [{ sku: 'SKU-THU-U12', quantity: 1 }] } })) });
    config.HTMART_REFERENCE_PORT = new URL(backend.origin).port;
    await backend.stop();
    await writeAccounts(records);
    backend = await startBackend();
    check('support', 'removed-account-after-backend-restart',
      { oldSession: [401, 'AUTH_REQUIRED'], relogin: [401, 'INVALID_LOGIN'], ordinaryAccountLogin: 200 },
      { oldSession: code(await call(stockB, supportAuth)), relogin: code(await login(call, support.id)),
        ordinaryAccountLogin: (await login(call, 'xem-b')).status });
  } finally {
    await Promise.allSettled([closeServer(expiryServer), closeServer(gateway?.server), web?.stop(), backend?.stop()]);
  }
  return { executedAt: new Date().toISOString(), environment: { platform: platform(), arch: arch(), node: process.version,
    next: JSON.parse(await readFile(join(runtime, 'web/node_modules/next/package.json'), 'utf8')).version,
    bind: host, store: 'SQLite fixture', pos: 'simulation', supportRevocation: 'local configuration and backend restart' },
    hashes, passed: results.every(result => result.passed), results };
}

if (import.meta.main) {
  const archives = resolve(process.argv[2] ?? 'poc/u17-tu-dien-tap-20261204');
  const dir = await mkdtemp(join(tmpdir(), 'htmart-u18-'));
  try {
    const result = await dienTap(dir, archives);
    console.log(JSON.stringify(result, null, 2));
    if (!result.passed) process.exitCode = 1;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
