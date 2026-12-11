import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { availableParallelism, cpus, release, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { taoMayChuNhapKho } from './nhap-kho-http.mjs';
import { dauNhatKyCoTaiKhoan, moNhatKy } from './nhat-ky-nhap-kho.mjs';
import { bamMatKhau, taoSoTaiKhoan } from './tai-khoan.mjs';

const repo = new URL('../', import.meta.url);
const web = new URL('web/', repo);
const users = 20;
const rounds = 3;
const skus = 10_000;
const itemsPerSku = 10;
const opening = skus * itemsPerSku;
const khoA = 'KHO-A';
const khoB = 'KHO-B';
const date = '2026-12-04';
const at = `${date}T02:00:00.000Z`;
const period = `fromDate=${date}&toDate=${date}`;
const skuFor = index => 'SKU-' + String(index + 1).padStart(5, '0');
const itemFor = number => ({ id: `CT-${number}`, barcode: String(number).padStart(12, '0'),
  epc: number.toString(16).toUpperCase().padStart(24, '0') });
const extraItem = (index, round) => itemFor(opening + index * rounds + round + 1);
const datum = value => Math.round(value * 10) / 10;

function taoDuLieu(tepNhatKy, referenceId) {
  // Seed the offline fixture in batches. The service replays and validates it before listening.
  const seed = moNhatKy(tepNhatKy, () => {});
  try {
    seed.ghi(dauNhatKyCoTaiKhoan, { referenceId });
    const batchSize = 100;
    for (let start = 0; start < skus; start += batchSize) {
      const rows = ['type,sku,barcode,itemId,epc,quantity,name,unit,group'];
      const id = `U15-DAU-KY-${start / batchSize + 1}`;
      for (let index = start; index < Math.min(start + batchSize, skus); index++) {
        const sku = skuFor(index);
        rows.push(`sku,${sku},${sku},,,,Mẫu ${sku},cái,U15`);
        for (let j = 1; j <= itemsPerSku; j++) {
          const item = itemFor(index * itemsPerSku + j);
          rows.push(`item,${sku},${item.barcode},${item.id},${item.epc},,,,`, `opening,${sku},,${item.id},,1,,,`);
        }
        if (index < users) {
          for (let round = 0; round < rounds; round++) {
            const item = extraItem(index, round);
            rows.push(`item,${sku},${item.barcode},${item.id},${item.epc},,,,`);
          }
        }
      }
      seed.ghi('/catalog-imports', { id, warehouseId: khoA, csv: rows.join('\n') });
      seed.ghi(`/catalog-imports/${id}/approve`, { requestId: id, actorId: 'u15-admin',
        at: '2026-12-03T09:00:00.000Z', lines: Array.from({ length: rows.length - 1 }, (_, i) => i + 2) });
    }
  } finally {
    seed.dong();
  }
}

function moWeb(backendUrl) {
  const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', '0'], {
    cwd: web, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, HTMART_API_ORIGIN: backendUrl, NEXT_TELEMETRY_DISABLED: '1' },
  });
  const ready = new Promise((resolve, reject) => {
    let startup = '';
    const timer = setTimeout(() => reject(new Error('Next.js chưa sẵn sàng sau 15 giây.')), 15_000);
    child.once('error', reject);
    child.once('close', code => reject(new Error(`Next.js dừng với mã ${code}. Kiểm tra npm run build.`)));
    child.stdout.setEncoding('utf8');
    function onOutput(chunk) {
      startup += chunk;
      const origin = /Local:\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(startup)?.[1];
      if (!origin || !startup.includes('Ready in')) return;
      child.stdout.off('data', onOutput);
      child.stdout.resume();
      clearTimeout(timer);
      resolve(origin + '/api/backend');
    }
    child.stdout.on('data', onOutput);
    child.once('close', () => clearTimeout(timer));
  });
  const closed = new Promise(resolve => child.once('close', resolve));
  return { ready, async close() { child.kill(); await closed; } };
}

function client(origin, token) {
  return async (path, body) => {
    const headers = token ? { Authorization: 'Bearer ' + token } : {};
    const method = body === undefined ? 'GET' : 'POST';
    if (method === 'POST') headers['Content-Type'] = 'application/json';
    const response = await fetch(origin + path, { method, headers, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
    return { status: response.status, result: await response.json() };
  };
}

function dungHttp({ status, result }, expected, path) {
  assert.equal(status, expected, `${path}: ${status} ${result.code ?? ''}`);
  return result;
}

function stats(samples) {
  const times = samples.map(sample => sample.ms).sort((a, b) => a - b);
  const percentile = fraction => datum(times[Math.ceil(times.length * fraction) - 1]);
  const within3s = samples.filter(sample => sample.ok && sample.ms <= 3000).length;
  return { count: times.length, passed: samples.filter(sample => sample.ok).length,
    within3s, percentWithin3s: datum(within3s / times.length * 100),
    p50ms: percentile(0.5), p95ms: percentile(0.95), p99ms: percentile(0.99), maxMs: datum(times.at(-1)) };
}

function moDo(samples) {
  let inFlight = 0;
  let peakInFlight = 0;
  return {
    get peak() { return peakInFlight; },
    async doThaoTac(request, kind, path, body, status, verify) {
      const start = performance.now();
      const sample = { kind };
      samples.push(sample);
      peakInFlight = Math.max(peakInFlight, ++inFlight);
      try {
        const reply = await request(path, body);
        sample.ms = performance.now() - start;
        const data = dungHttp(reply, status, path);
        verify(data);
        sample.ok = true;
      } catch (error) {
        sample.ms ??= performance.now() - start;
        throw error;
      } finally {
        inFlight--;
      }
    },
  };
}

function tongHopTon(sku, done) {
  return { sku, opening: itemsPerSku, inbound: done, outbound: done,
    transferIn: 0, transferOut: done, adjustment: 0, closing: itemsPerSku - done };
}

function caLamViec(index, request, meter) {
  const sku = skuFor(index);
  const stockA = `/warehouses/${khoA}/stock`;
  const reportA = `/warehouses/${khoA}/reports/`;
  const doIt = (...args) => meter.doThaoTac(request, ...args);
  const read = (kind, path, verify) => doIt(kind, path, undefined, 200, verify);

  async function phieu(type, round, item) {
    const id = `U15-${type}-${index + 1}-${round + 1}`;
    const path = '/receipts/' + id;
    const body = { id, type, warehouseId: khoA, ...(type === 'transfer' ? { destinationWarehouseId: khoB } : {}),
      lines: [{ sku, quantity: 1, itemIds: [item.id] }] };
    function kiemPhieu(result, status, scanned) {
      assert.deepEqual([result.id, result.type ?? 'inbound', result.warehouseId, result.destinationWarehouseId, result.status],
        [id, type, khoA, body.destinationWarehouseId, status]);
      assert.deepEqual(result.lines.map(line => [line.sku, line.expected, line.scanned, line.itemIds]),
        [[sku, 1, scanned, [item.id]]]);
    }
    await doIt('create:' + type, '/receipts', body, 201, result => kiemPhieu(result, 'draft', 0));
    await doIt('scan', path + '/scans', { requestId: 'scan-' + id, barcode: item.barcode }, 200,
      result => assert.deepEqual(result, { sku, expected: 1, scanned: 1 }));
    await doIt('submit', path + '/submit', {}, 200, result => kiemPhieu(result, 'pending', 1));
    await doIt('post:' + type, path + '/post', { requestId: 'post-' + id }, 200, result => kiemPhieu(result, 'posted', 1));
    return id;
  }

  return async () => {
    const postings = [];
    for (let round = 0; round < rounds; round++) {
      const sold = itemFor(index * itemsPerSku + 2 * round + 1);
      const moved = itemFor(index * itemsPerSku + 2 * round + 2);
      const inboundId = await phieu('inbound', round, extraItem(index, round));
      const outboundId = await phieu('outbound', round, sold);
      const transferId = await phieu('transfer', round, moved);
      postings.push(['inbound', inboundId, 1], ['outbound', outboundId, -1], ['transferOut', transferId, -1]);
      const total = itemsPerSku - (round + 1);
      await read('receipt', '/receipts/' + transferId, result => {
        assert.deepEqual([result.id, result.status, result.destinationWarehouseId], [transferId, 'posted', khoB]);
      });
      await read('stockPage', `${stockA}?limit=1&sku=${sku}&ref=${transferId}`, result => {
        assert.deepEqual(result.balances, [{ sku, quantity: total }]);
        assert.equal(result.totals.movements, 1);
        assert.deepEqual(result.movements.map(({ receiptId, quantity }) => [receiptId, quantity]), [[transferId, -1]]);
      });
      await read('byItem', `${reportA}stock-by-item?sku=${sku}`, result => {
        assert.deepEqual(result.rows.map(row => [row.sku, row.quantity, row.trackedQuantity]), [[sku, total, total]]);
        assert.ok(result.rows[0].items.some(item => item.epc === extraItem(index, round).epc));
        assert.ok(result.rows[0].items.every(item => item.epc !== sold.epc && item.epc !== moved.epc));
      });
      await read('movements', `${reportA}stock-movements?sku=${sku}&${period}`, result => {
        assert.deepEqual(result.rows, [tongHopTon(sku, round + 1)]);
      });
    }
    await read('transactions', `${reportA}stock-transactions?sku=${sku}&${period}`, result => {
      assert.deepEqual(result.rows.map(({ type, receiptId, quantity }) => [type, receiptId, quantity]), postings);
    });
    await read('warehouseReport', `${reportA}stock-movements?${period}`, result => {
      assert.equal(result.warehouseId, khoA);
      assert.equal(result.rows.length, skus);
      assert.deepEqual(result.rows.find(row => row.sku === sku), tongHopTon(sku, rounds));
      assert.deepEqual(result.rows.at(-1), tongHopTon(skuFor(skus - 1), 0));
    });
  };
}

async function kiemSo(request) {
  const stock = warehouse => `/warehouses/${warehouse}/stock?limit=1`;
  const a = dungHttp(await request(stock(khoA)), 200, stock(khoA));
  const b = dungHttp(await request(stock(khoB)), 200, stock(khoB));
  return { [khoA]: a.totals, [khoB]: b.totals };
}

async function dienTap(dir) {
  const tepNhatKy = join(dir, 'u15.sqlite');
  const referenceId = randomUUID();
  const setupStart = performance.now();
  taoDuLieu(tepNhatKy, referenceId);
  const accountSpecs = [
    ...Array.from({ length: users }, (_, i) => ({ id: `u15-${i + 1}`, role: 'manager', warehouseIds: [khoA, khoB] })),
    { id: 'u15-admin', role: 'admin', warehouseIds: [] },
    { id: 'u15-xem-b', role: 'viewer', warehouseIds: [khoB] },
  ];
  const accounts = await Promise.all(accountSpecs.map(async spec => {
    const password = randomBytes(24).toString('base64url');
    return { login: { id: spec.id, password }, record: { ...spec, passwordHash: await bamMatKhau(password) } };
  }));
  const open = () => taoMayChuNhapKho({ tepNhatKy, referenceId, gioMayChu: () => new Date(at),
    taiKhoan: taoSoTaiKhoan(accounts.map(user => user.record)) });
  const backend = open();
  let proxy;
  let restarted;
  try {
    backend.listen(0, '127.0.0.1');
    await once(backend, 'listening');
    const backendUrl = `http://127.0.0.1:${backend.address().port}`;
    proxy = moWeb(backendUrl);
    const origin = await proxy.ready;
    const startupMs = datum(performance.now() - setupStart);
    const login = async (user, destination = origin) => {
      const result = dungHttp(await client(destination)('/auth/login', user.login), 200, '/auth/login');
      assert.equal(result.account.id, user.login.id);
      return result.token;
    };
    const beforeLogin = performance.now();
    const tokens = await Promise.all(accounts.slice(0, users).map(user => login(user)));
    const loginMs = datum(performance.now() - beforeLogin);
    assert.equal(new Set(tokens).size, users);
    const ops = tokens.map(token => client(origin, token));
    const admin = client(origin, await login(accounts[users]));
    const viewer = client(origin, await login(accounts[users + 1]));
    const before = await kiemSo(admin);
    assert.deepEqual(before, {
      [khoA]: { skus, movements: opening, allMovements: opening, units: String(opening) },
      [khoB]: { skus: 0, movements: 0, allMovements: 0, units: '0' },
    });

    const samples = [];
    const meter = moDo(samples);
    const start = performance.now();
    const outcomes = await Promise.allSettled(ops.map((request, i) => caLamViec(i, request, meter)()));
    const wallMs = datum(performance.now() - start);
    const failures = outcomes.flatMap((result, i) => result.status === 'rejected' ? [{ user: i + 1, error: String(result.reason) }] : []);
    const workload = { ...stats(samples), peakInFlight: meter.peak, wallMs, failures,
      byKind: Object.fromEntries([...new Set(samples.map(sample => sample.kind))]
        .sort().map(kind => [kind, stats(samples.filter(sample => sample.kind === kind))])) };
    assert.equal(failures.length, 0, JSON.stringify(workload));
    assert.equal(workload.count, 1000);
    assert.equal(workload.passed, 1000);
    assert.equal(workload.peakInFlight, users);

    const accessChecks = [];
    for (const [request, path, body, expected, code] of [
      [client(origin, 'A'.repeat(43)), `/warehouses/${khoA}/stock`, undefined, 401, 'AUTH_REQUIRED'],
      [viewer, `/warehouses/${khoA}/stock`, undefined, 403, 'FORBIDDEN'],
      [viewer, '/receipts/U15-transfer-1-1', undefined, 403, 'FORBIDDEN'],
      [viewer, '/receipts/U15-transfer-1-1/post', { requestId: 'post-U15-transfer-1-1' }, 403, 'FORBIDDEN'],
    ]) {
      assert.equal(dungHttp(await request(path, body), expected, path).code, code);
      accessChecks.push({ method: body ? 'POST' : 'GET', path, status: expected, code });
    }
    const movementCount = users * rounds;
    const after = await kiemSo(admin);
    assert.deepEqual(after, {
      [khoA]: { skus, movements: opening + movementCount * 3, allMovements: opening + movementCount * 3,
        units: String(opening - movementCount) },
      [khoB]: { skus: users, movements: movementCount, allMovements: movementCount, units: String(movementCount) },
    });
    const inB = `/warehouses/${khoB}/reports/stock-by-item`;
    const bItems = dungHttp(await admin(inB), 200, inB);
    assert.deepEqual(bItems.rows.map(({ sku }) => sku), Array.from({ length: users }, (_, i) => skuFor(i)));
    for (const [i, { items, quantity, trackedQuantity }] of bItems.rows.entries()) {
      assert.deepEqual([quantity, trackedQuantity], [rounds, rounds]);
      const expected = Array.from({ length: rounds }, (_, round) => itemFor(i * itemsPerSku + 2 * round + 2).epc);
      assert.deepEqual(items.map(item => item.epc).sort(), expected.sort());
    }

    await proxy.close();
    await backend[Symbol.asyncDispose]();
    const beforeRestart = performance.now();
    restarted = open();
    restarted.listen(0, '127.0.0.1');
    await once(restarted, 'listening');
    const replayMs = datum(performance.now() - beforeRestart);
    const newOrigin = `http://127.0.0.1:${restarted.address().port}`;
    assert.equal((await client(newOrigin, tokens[0])('/auth/me')).status, 401);
    const restored = client(newOrigin, await login(accounts[users], newOrigin));
    assert.deepEqual(await kiemSo(restored), after);
    assert.deepEqual(dungHttp(await restored(inB), 200, inB), bItems);

    return { executedAt: new Date().toISOString(), fixtureTime: at,
      environment: { transport: 'HTTP loopback qua Next.js production → backend tham chiếu → SQLite',
        next: JSON.parse(await readFile(new URL('node_modules/next/package.json', web), 'utf8')).version,
        webBuildId: (await readFile(new URL('.next/BUILD_ID', web), 'utf8')).trim(), node: process.version,
        platform: `${process.platform} ${release()}`, cpu: cpus()[0].model, logicalCpus: availableParallelism(), ramBytes: totalmem(),
        print: 'simulated', pos: 'simulated' },
      fixture: { skus, items: opening + movementCount, openingItems: opening, openingMovements: opening, users },
      startupMs, login: { count: tokens.length, wallMs: loginMs }, workload, accessChecks, before, after,
      reconciliation: { receiptsPosted: movementCount * 3, itemsVerifiedInB: movementCount,
        replayMs, restoredBalancesAndItemsMatch: true },
      criteria: { minPercentWithin3s: 95, passed: workload.percentWithin3s >= 95 },
      sources: Object.fromEntries(await Promise.all(['poc/u15-dien-tap.mjs', 'poc/nhap-kho-http.mjs', 'poc/nhap-kho.mjs',
        'poc/tai-khoan.mjs', 'poc/nhat-ky-nhap-kho.mjs', 'web/package-lock.json', 'web/src/app/api/backend/[...path]/route.ts']
        .map(async path => [path, createHash('sha256').update(await readFile(new URL(path, repo))).digest('hex')]))),
    };
  } finally {
    await Promise.allSettled([proxy?.close(), backend[Symbol.asyncDispose](), restarted?.[Symbol.asyncDispose]()]);
  }
}

if (import.meta.main) {
  const dir = await mkdtemp(join(tmpdir(), 'htmart-u15-'));
  try {
    const result = await dienTap(dir);
    console.log(JSON.stringify(result, null, 2));
    if (!result.criteria.passed) process.exitCode = 1;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
