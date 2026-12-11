import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { isIPv4 } from 'node:net';

const [host, tcIp, bench, keyFile, certFile, mode] = process.argv.slice(2);
if (!isIPv4(host) || !isIPv4(tcIp) || host === '0.0.0.0' || !keyFile || !certFile ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(bench ?? '') ||
    (mode !== undefined && mode !== 'inventory' && mode !== 'receipt')) {
  throw new Error('Cách dùng: node poc/tc22r-wifi-https.mjs <IP Mac> <IP TC22R> <bench> <key PEM> <cert PEM> [inventory|receipt]');
}

const inventory = mode === 'inventory';
const receipt = mode === 'receipt';
const tokenKey = receipt ? 'HTMART_TC22R_DEVICE_TOKEN' : 'HTMART_U10_DEVICE_TOKEN';
const token = receipt || inventory ? process.env[tokenKey] : undefined;
if ((receipt || inventory) && !/^[A-Za-z0-9_-]{43}$/.test(token ?? '')) {
  throw new Error(`Chế độ ${mode} cần phiên đăng nhập thử ${tokenKey}.`);
}
const path = receipt ? '/receipts/pn-' + bench + '/scans' :
  (inventory ? '/inventory-counts/kk-' : '/scan-sessions/tc-') + bench + '/observations';
const backendPort = receipt ? (process.env.HTMART_REFERENCE_PORT ?? '3030') : '3030';
const listenPort = process.env.HTMART_TC22R_HTTPS_PORT ?? '3443';
if (!/^\d{1,5}$/.test(backendPort) || Number(backendPort) < 1 || Number(backendPort) > 65535 ||
    !/^\d{1,5}$/.test(listenPort) || Number(listenPort) > 65535) {
  throw new Error('Cổng HTMART_REFERENCE_PORT hoặc HTMART_TC22R_HTTPS_PORT không hợp lệ.');
}
const maxBodyBytes = 16 * 1024;
let dropNextSuccess = true;
const server = createServer({
  key: readFileSync(keyFile), cert: readFileSync(certFile), minVersion: 'TLSv1.2', requestTimeout: 15_000,
}, async (req, res) => {
  const peer = { remoteAddress: req.socket.remoteAddress, tls: req.socket.getProtocol() };
  if (peer.remoteAddress !== tcIp) {
    req.resume();
    res.writeHead(403).end();
    return;
  }
  if (req.method === 'GET' && req.url === '/ready') {
    console.log(JSON.stringify({ at: new Date().toISOString(), ...peer, ready: true }));
    res.writeHead(204).end();
    return;
  }
  if (req.method !== 'POST' || req.url !== path) {
    req.resume();
    res.writeHead(404).end();
    return;
  }
  if (req.headers['content-type'] !== 'application/json') {
    req.resume();
    res.writeHead(415).end();
    return;
  }

  try {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size <= maxBodyBytes) chunks.push(chunk);
    }
    if (size > maxBodyBytes) {
      res.writeHead(413).end();
      return;
    }
    const body = Buffer.concat(chunks);
    const upstream = await fetch(`http://127.0.0.1:${Number(backendPort)}${path}`, {
      method: 'POST', headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body, signal: AbortSignal.timeout(3000),
    });
    const result = await upstream.text();
    const dropped = upstream.ok && dropNextSuccess;
    if (dropped) dropNextSuccess = false;
    console.log(JSON.stringify({ at: new Date().toISOString(), ...peer,
      ...(upstream.ok ? { requestId: JSON.parse(body).requestId } : {}),
      sha256: createHash('sha256').update(body).digest('hex'), status: upstream.status, dropped }));
    if (dropped) res.destroy();
    // Keep the handset outbox pending when the temporary upstream session must be renewed.
    else if (receipt && upstream.status === 401) {
      res.writeHead(503, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ code: 'BENCH_SESSION_UNAVAILABLE' }));
    } else res.writeHead(upstream.status, { 'Content-Type': 'application/json' }).end(result);
  } catch (error) {
    console.error(error.message);
    res.writeHead(502).end();
  }
});

server.listen(Number(listenPort), host, () => {
  console.error('Điểm thử HTTPS đang nghe tại ' + host + ':' + server.address().port);
});
