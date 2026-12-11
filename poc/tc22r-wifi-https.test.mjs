import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const cli = fileURLToPath(new URL('./tc22r-wifi-https.mjs', import.meta.url));
const bench = '00000000-0000-0000-0000-000000000001';
const scanPath = '/receipts/pn-' + bench + '/scans';
const token = 'a'.repeat(43);

test('TC22R qua HTTPS chỉ gửi lượt quét của phiếu đã cấu hình và thử lại cùng nội dung sau mất phản hồi', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'htmart-tc22r-https-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = join(dir, 'key.pem');
  const cert = join(dir, 'cert.pem');
  await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-keyout', key, '-out', cert, '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1']);
  const received = [];
  let upstreamStatus = 401;
  const upstream = createServer(async (req, res) => {
    const body = await new Response(req).text();
    received.push({ path: req.url, auth: req.headers.authorization, body });
    res.writeHead(upstreamStatus, { 'Content-Type': 'application/json' }).end('{}');
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => upstream[Symbol.asyncDispose]());
  const env = { ...process.env, HTMART_TC22R_HTTPS_PORT: '0',
    HTMART_REFERENCE_PORT: String(upstream.address().port), HTMART_TC22R_DEVICE_TOKEN: '' };
  const args = [cli, '127.0.0.1', '127.0.0.1', bench, key, cert, 'receipt'];
  await assert.rejects(run(process.execPath, args, { env }), { code: 1, stderr: /HTMART_TC22R_DEVICE_TOKEN/ });
  const child = spawn(process.execPath, args, {
    env: { ...env, HTMART_TC22R_DEVICE_TOKEN: token }, stdio: ['ignore', 'ignore', 'pipe'],
  });
  const closed = once(child, 'close');
  t.after(async () => { child.kill(); await closed; });
  const lines = createInterface({ input: child.stderr });
  const port = await Promise.race([
    once(lines, 'line').then(([line]) => Number(line.match(/:(\d+)$/)?.[1])),
    closed.then(([code]) => { throw new Error('Bộ chuyển tiếp thoát sớm: ' + code); }),
  ]);
  assert.ok(port > 0);
  const ca = await readFile(cert);
  const body = JSON.stringify({ requestId: 'scan-001', barcode: 'DEVONE-L1-07' });
  const gui = (path, data) => new Promise((resolve, reject) => {
    const client = request({ host: '127.0.0.1', port, ca, path, method: data ? 'POST' : 'GET',
      headers: data ? { 'Content-Type': 'application/json' } : undefined, timeout: 3000 }, res => {
      res.resume();
      resolve(res.statusCode);
    });
    client.on('error', reject);
    client.on('timeout', () => client.destroy(new Error('HTTPS test timeout')));
    client.end(data);
  });
  assert.equal(await gui('/ready'), 204);
  assert.equal(await gui(scanPath.replace('/scans', '/post'), body), 404);
  assert.equal(await gui('/receipts/pn-khac/scans', body), 404);
  assert.equal(received.length, 0);
  assert.equal(await gui(scanPath, body), 503);
  upstreamStatus = 200;
  await assert.rejects(gui(scanPath, body), { code: 'ECONNRESET' });
  assert.equal(await gui(scanPath, body), 200);
  assert.deepEqual(received, Array.from({ length: 3 }, () => ({ path: scanPath, auth: 'Bearer ' + token, body })));
});
