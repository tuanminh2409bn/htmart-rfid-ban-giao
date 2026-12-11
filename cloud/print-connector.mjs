import { createHash, timingSafeEqual } from 'node:crypto';
import { dinhDanh, LoiNhapKho } from '../poc/nhap-kho.mjs';
import { mauSo12 } from '../poc/zt411-usb.mjs';

export function printConnectors(entries, tenantIds) {
  const grants = new Map();
  const serials = new Set();
  if (!Array.isArray(entries)) throw new Error('Cấu hình connector in phải là danh sách.');
  for (const { id, tenantId, warehouseId, printerId, tokenHash } of entries) {
    dinhDanh(id);
    dinhDanh(warehouseId);
    if (!tenantIds.has(tenantId) || !/^[A-Z0-9]{1,64}$/.test(printerId ?? '') ||
        !/^[a-f0-9]{64}$/.test(tokenHash ?? '') || grants.has(id) || serials.has(printerId)) {
      throw new Error('Cấu hình phạm vi connector in không hợp lệ.');
    }
    serials.add(printerId);
    grants.set(id, { id, tenantId, warehouseId, printerId, templateId: mauSo12, hash: Buffer.from(tokenHash, 'hex') });
  }
  return {
    hasId(id) { return grants.has(id); },
    hasPrinter(id) { return serials.has(id); },
    targets(tenantId) {
      return [...grants.values()].filter(row => row.tenantId === tenantId)
        .map(({ warehouseId, printerId, templateId }) => ({ warehouseId, printerId, templateId }));
    },
    authorize(header) {
      const match = /^Bearer print\.([A-Za-z0-9_-]{1,64})\.([A-Za-z0-9_-]{43})$/i.exec(header ?? '');
      const grant = match && grants.get(match[1]);
      if (!grant || !timingSafeEqual(grant.hash, createHash('sha256').update(match[2]).digest())) {
        throw new LoiNhapKho('PRINT_CONNECTOR_AUTH_REQUIRED', 401);
      }
      return grant;
    },
  };
}
