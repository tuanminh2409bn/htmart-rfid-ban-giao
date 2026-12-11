import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { isIPv4 } from 'node:net';
import { dinhDanh, maEpc } from './nhap-kho.mjs';
import { moPhienFx9600 } from './phat-lai-fx9600.mjs';

const deviceId = 'FX96008358E5';
const maxBytes = 64 * 1024;

export function docSuKienIoT(payload, runId) {
  const events = Array.isArray(payload) ? payload : [payload];
  if (events.length === 0) throw new Error('Gói IoT Connector không có sự kiện.');
  return events.map(event => {
    const { type, timestamp, data } = event ?? {};
    if (!['SIMPLE', 'INVENTORY'].includes(type) || typeof timestamp !== 'string' ||
        !Number.isFinite(Date.parse(timestamp)) || !data || typeof data !== 'object' || Array.isArray(data) ||
        (data.format !== undefined && data.format !== 'epc')) {
      throw new Error('Sự kiện IoT Connector sai định dạng.');
    }
    const epc = maEpc(data.idHex);
    const readCount = data.reads === undefined ? 1 : data.reads;
    if (!Number.isInteger(readCount) || readCount < 1 || readCount > 65_535 ||
        (data.antenna !== undefined && data.antenna !== 1) ||
        (data.peakRssi !== undefined && (!Number.isFinite(data.peakRssi) || data.peakRssi < -128 || data.peakRssi > 127))) {
      throw new Error('Số đọc, anten hoặc RSSI nằm ngoài cấu hình thử.');
    }
    const observation = { runId, epc, readCount };
    if (data.antenna !== undefined) observation.antenna = data.antenna;
    if (data.peakRssi !== undefined) observation.rssi = Math.round(data.peakRssi);
    const requestId = createHash('sha256')
      .update(JSON.stringify([type, timestamp, data.eventNum ?? null, observation])).digest('hex');
    return { deviceId, requestId, runId, observations: [observation] };
  });
}

export async function moDiemThuIoT({ host, readerIp, port = 3444, runId, key, cert, capture,
  base = 'http://127.0.0.1:3030', destination }) {
  if (!isIPv4(host) || host === '0.0.0.0' || !isIPv4(readerIp)) throw new Error('Cần IPv4 riêng của Mac và đầu đọc.');
  dinhDanh(runId);
  const sessionId = destination ? dinhDanh(destination.sessionId) : (await moPhienFx9600([runId], base)).id;
  const path = '/fx9600/' + runId;
  const server = createServer({ key, cert, minVersion: 'TLSv1.2', requestTimeout: 15_000 }, async (req, res) => {
    if (req.socket.remoteAddress !== readerIp || req.method !== 'POST' || req.url !== path) {
      req.resume();
      res.writeHead(404).end();
      return;
    }
    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes <= maxBytes) chunks.push(chunk);
      }
      if (bytes > maxBytes) { res.writeHead(413).end(); return; }
      const content = Buffer.concat(chunks).toString('utf8');
      let payload;
      let batch;
      try {
        payload = JSON.parse(content);
        batch = docSuKienIoT(payload, runId);
      } catch (error) {
        if (capture) appendFileSync(capture + '.invalid', JSON.stringify({ error: error.message, content }) + '\n');
        res.writeHead(400).end();
        return;
      }
      for (const envelope of batch) {
        if (destination) await destination.send(envelope);
        else {
          const response = await fetch(base + '/scan-sessions/' + sessionId + '/observations', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(envelope), signal: AbortSignal.timeout(4000),
          });
          await response.text();
          if (!response.ok) throw new Error('Backend trả HTTP ' + response.status);
        }
      }
      if (capture) appendFileSync(capture, JSON.stringify({
        at: new Date().toISOString(), remoteAddress: req.socket.remoteAddress,
        tls: req.socket.getProtocol(), payload, requestIds: batch.map(item => item.requestId),
      }) + '\n');
      res.writeHead(200).end();
    } catch (error) {
      console.error(error.message);
      if (!res.destroyed) res.writeHead(503).end();
    }
  });
  server.listen(port, host);
  return { server, path, sessionId };
}

if (import.meta.main) {
  const [host, readerIp, runId, keyPath, certPath, capture] = process.argv.slice(2);
  if (!capture) throw new Error('Cách dùng: node poc/fx9600-iot-https.mjs <IP Mac> <IP FX9600> <runId> <key PEM> <cert PEM> <tệp JSONL>');
  const { server, path, sessionId } = await moDiemThuIoT({
    host, readerIp, runId, key: readFileSync(keyPath), cert: readFileSync(certPath), capture,
  });
  server.once('listening', () => console.log(JSON.stringify({
    url: 'https://' + host + ':3444' + path, sessionId,
  })));
}
