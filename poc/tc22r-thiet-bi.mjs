import { constants } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { isIPv4 } from 'node:net';
import { dirname, resolve } from 'node:path';
import { dinhDanh, LoiNhapKho } from './nhap-kho.mjs';

function docDanhSach(tep) {
  const records = JSON.parse(readFileSync(tep, 'utf8'));
  if (!Array.isArray(records)) throw new Error('Danh sách TC22R phải là mảng.');
  const devices = new Map();
  const ids = new Set();
  for (const { deviceId, fingerprint, warehouseId, receiptIds = [], printJobIds = [] } of records) {
    const id = dinhDanh(deviceId);
    if (ids.has(id) || typeof fingerprint !== 'string' ||
        !/^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/.test(fingerprint) ||
        devices.has(fingerprint) || !Array.isArray(receiptIds) || !Array.isArray(printJobIds) ||
        !(receiptIds.length || printJobIds.length)) {
      throw new Error('Danh tính, dấu vân tay hoặc phạm vi TC22R không hợp lệ.');
    }
    ids.add(id);
    devices.set(fingerprint, {
      actor: { id: 'device:' + id, canOperate: true, warehouseIds: [dinhDanh(warehouseId)] },
      scopes: new Set([...receiptIds.map(dinhDanh), ...printJobIds.map(id => 'print:' + dinhDanh(id))]),
    });
  }
  return devices;
}

export function moDiemTc22r(config) {
  const { host, port, key, cert, clientCa, registry } = JSON.parse(readFileSync(config, 'utf8'));
  if (typeof host !== 'string' || !isIPv4(host) || host === '0.0.0.0' ||
      !Number.isInteger(port) || port < 0 || port > 65535 ||
      ![key, cert, clientCa, registry].every(path => typeof path === 'string' && path.trim())) {
    throw new Error('Cấu hình HTTPS TC22R không hợp lệ.');
  }
  const file = path => resolve(dirname(config), path);
  const registryFile = file(registry);
  docDanhSach(registryFile);
  const server = createServer({
    key: readFileSync(file(key)), cert: readFileSync(file(cert)), ca: readFileSync(file(clientCa)),
    minVersion: 'TLSv1.2', requestCert: true, rejectUnauthorized: true,
    secureOptions: constants.SSL_OP_NO_TICKET, requestTimeout: 15_000,
  });
  return {
    server, host, port,
    xacThuc(socket, scope) {
      const peer = socket.getPeerX509Certificate();
      const now = Date.now();
      if (!socket.authorized || !peer || now < peer.validFromDate.getTime() || now >= peer.validToDate.getTime()) {
        throw new LoiNhapKho('DEVICE_AUTH_REQUIRED', 401);
      }
      let devices;
      try {
        devices = docDanhSach(registryFile);
      } catch {
        throw new LoiNhapKho('DEVICE_REGISTRY_UNAVAILABLE', 503);
      }
      const grant = devices.get(peer.fingerprint256);
      if (!grant) throw new LoiNhapKho('DEVICE_AUTH_REQUIRED', 401);
      if (scope !== undefined && !grant.scopes.has(scope)) {
        throw new LoiNhapKho('FORBIDDEN_DEVICE_SCOPE', 403);
      }
      return grant.actor;
    },
  };
}
