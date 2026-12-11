import { readFileSync } from 'node:fs';
import { request } from 'node:https';
import { dinhDanh } from './nhap-kho.mjs';
import { moDiemThuIoT } from './fx9600-iot-https.mjs';

export function dichMtlsFx9600({ origin, sessionId, ca, cert, key }) {
  const base = new URL(origin);
  if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
    throw Error('Địa chỉ gateway FX9600 phải là HTTPS.');
  }
  const url = new URL(`/scan-sessions/${dinhDanh(sessionId)}/observations`, base);
  return {
    sessionId,
    send(envelope) {
      return new Promise((resolve, reject) => {
        const body = JSON.stringify(envelope);
        const req = request(url, { method: 'POST', ca, cert, key, signal: AbortSignal.timeout(5000),
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, res => {
          res.resume();
          res.once('error', reject);
          res.once('end', () => {
            if (res.statusCode === 200) resolve();
            else reject(Error('Gateway FX9600 trả HTTP ' + res.statusCode));
          });
        });
        req.once('error', reject);
        req.end(body);
      });
    },
  };
}

if (import.meta.main) {
  const file = process.argv[2];
  if (!file) throw Error('Dùng node poc/fx9600-cau-noi-thu.mjs <cấu hình thử.json>');
  const { inbound, gateway, sessionId, runId } = JSON.parse(readFileSync(file, 'utf8'));
  const destination = dichMtlsFx9600({ origin: gateway.origin, sessionId, ca: readFileSync(gateway.caFile),
    cert: readFileSync(gateway.certFile), key: readFileSync(gateway.keyFile) });
  const { server, path } = await moDiemThuIoT({ host: inbound.host, readerIp: inbound.readerIp,
    port: inbound.port, key: readFileSync(inbound.keyFile), cert: readFileSync(inbound.certFile), runId, destination });
  server.once('listening', () => console.log('Đang chờ FX9600 gửi lượt đọc tại ' + path));
}
