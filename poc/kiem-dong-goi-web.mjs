import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { docEpcPhieuDongGoi, docEpcTaiBan, LoiKiemDongGoi } from './kiem-dong-goi.mjs';
import { dinhDanh } from './nhap-kho.mjs';

const readPath = /^\/read\/([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9_-]{1,64})$/;

export function taoBanDongGoiThu({ origin, warehouseId, reader, tenantId }, read = docEpcTaiBan) {
  const backend = new URL(origin);
  const isCloud = backend.href === 'https://htmart-rfid.web.app/api/backend';
  const isLocal = backend.protocol === 'http:' && backend.hostname === '127.0.0.1' && backend.href === backend.origin + '/';
  if (!isLocal && !isCloud) throw new Error('Cần URL API production hoặc backend HTTP trên loopback.');
  if (isCloud && !/^[a-z][a-z0-9-]{1,31}$/.test(tenantId ?? '')) {
    throw new Error('Cấu hình bàn production cần mã khách hàng.');
  }
  dinhDanh(warehouseId);
  let busy = false;

  return createServer(async (req, res) => {
    const cloudBrowser = isCloud && req.headers.origin === backend.origin &&
      req.headers.host === '127.0.0.1:' + req.socket.localPort;
    if (cloudBrowser) {
      res.setHeader('Access-Control-Allow-Origin', backend.origin);
      res.setHeader('Vary', 'Origin');
    }
    function send(status, data) {
      if (res.destroyed) return;
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    }

    const match = readPath.exec(req.url);
    if (!match) return send(404, { code: 'NOT_FOUND' });
    const [, selectedWarehouse, receiptId] = match;
    if (isCloud ? !cloudBrowser : req.headers.origin || req.headers['sec-fetch-site']) {
      return send(403, { code: 'FORBIDDEN' });
    }
    if (cloudBrowser && req.method === 'OPTIONS' && req.headers['access-control-request-method'] === 'POST') {
      res.setHeader('Access-Control-Allow-Methods', 'POST');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization');
      return res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
    }
    if (req.method !== 'POST') return send(404, { code: 'NOT_FOUND' });
    const token = /^Bearer ([^\s,]+)$/i.exec(req.headers.authorization ?? '')?.[1];
    if (!token) return send(401, { code: 'AUTH_REQUIRED' });
    if (warehouseId !== selectedWarehouse || (isCloud && token.split('.')[0] !== tenantId)) {
      return send(403, { code: 'FORBIDDEN' });
    }
    if (busy) return send(409, { code: 'PACKING_READER_BUSY' });
    busy = true;
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(40_000)]);
    try {
      const epcs = await docEpcPhieuDongGoi({ origin, token, warehouseId, receiptId, signal }, () => read(reader, signal));
      send(200, { warehouseId, receiptId, epcs });
    } catch (error) {
      if (error instanceof LoiKiemDongGoi) {
        send(error.status, { code: error.code });
      } else if (!controller.signal.aborted) {
        send(502, { code: 'PACKING_READER_UNAVAILABLE' });
      }
    } finally {
      busy = false;
    }
  });
}

if (import.meta.main) {
  const [configFile, rawPort] = process.argv.slice(2);
  const port = Number(rawPort);
  if (!configFile || !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('Dùng node poc/kiem-dong-goi-web.mjs <cấu hình.json> <cổng loopback>.');
  }
  const config = JSON.parse(await readFile(configFile, 'utf8'));
  if (config.origin === 'https://htmart-rfid.web.app/api/backend' && port !== 3492) {
    throw new Error('Bàn đóng gói trên production dùng cổng loopback 3492.');
  }
  taoBanDongGoiThu(config).listen(port, '127.0.0.1', () => console.log(`Bộ nối FX9600 trên loopback cổng ${port}`));
}
