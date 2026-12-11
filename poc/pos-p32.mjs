import { closeSync, openSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { dinhDanh, LoiNhapKho, maVach } from './nhap-kho.mjs';
import { moNhatKy } from './nhat-ky-nhap-kho.mjs';

const scopeRecord = '@pos-p32-v1';
const eventRecord = '@pos-p32-event';
const commonFields = ['kind', 'source', 'storeId', 'eventId', 'version'];
const catalogFields = [...commonFields, 'externalSkuId', 'name', 'barcode'];
const paymentFields = [...commonFields, 'orderId', 'lineId', 'posItemId', 'asOf', 'rawStatus'];
const thoiDiemIso = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

function mocIso(value) {
  if (typeof value !== 'string' || !thoiDiemIso.test(value)) throw new LoiNhapKho('INVALID_POS_TIME', 400);
  const day = value.slice(0, 10);
  const midnight = new Date(`${day}T00:00:00Z`);
  const at = new Date(value);
  if (!Number.isFinite(+at) || !Number.isFinite(+midnight) || midnight.toISOString().slice(0, 10) !== day) {
    throw new LoiNhapKho('INVALID_POS_TIME', 400);
  }
  const iso = at.toISOString();
  if (!thoiDiemIso.test(iso)) throw new LoiNhapKho('INVALID_POS_TIME', 400);
  return iso;
}

function khoaMon({ orderId, lineId, posItemId }) {
  return JSON.stringify([dinhDanh(orderId), dinhDanh(lineId), dinhDanh(posItemId)]);
}

function khoaDoiTuong(event) {
  return event.kind === 'catalog' ? event.externalSkuId : khoaMon(event);
}

function chuanHoaSuKien(event, scope) {
  const fields = event?.kind === 'catalog' ? catalogFields : event?.kind === 'payment' ? paymentFields : null;
  if (!fields || Object.keys(event).length !== fields.length || !fields.every(field => Object.hasOwn(event, field))) {
    throw new LoiNhapKho('INVALID_POS_EVENT', 400);
  }
  const { kind, source, storeId, eventId, version } = event;
  if (source !== scope.source || storeId !== scope.storeId) throw new LoiNhapKho('POS_SCOPE_MISMATCH', 403);
  dinhDanh(eventId);
  if (!Number.isSafeInteger(version) || version < 1) throw new LoiNhapKho('INVALID_POS_VERSION', 400);
  const common = { kind, source, storeId, eventId, version };
  if (kind === 'catalog') {
    const { externalSkuId, name, barcode } = event;
    if (typeof name !== 'string' || !name || name.length > 256 || name.trim() !== name || /[\x00-\x1f\x7f]/.test(name)) {
      throw new LoiNhapKho('INVALID_POS_CATALOG_NAME', 400);
    }
    return { ...common, externalSkuId: dinhDanh(externalSkuId), name, barcode: maVach(barcode) };
  }
  const { orderId, lineId, posItemId, asOf, rawStatus } = event;
  return {
    ...common, orderId: dinhDanh(orderId), lineId: dinhDanh(lineId), posItemId: dinhDanh(posItemId),
    asOf: mocIso(asOf), rawStatus: dinhDanh(rawStatus),
  };
}

export function moSoPos({ source, storeId, tepNhatKy, freshnessMs = 300000, catalogLinks = [], saleLinks = [] }) {
  const scope = { source: dinhDanh(source), storeId: dinhDanh(storeId) };
  if (!Number.isSafeInteger(freshnessMs) || freshnessMs < 0) throw new LoiNhapKho('INVALID_POS_FRESHNESS', 400);
  const skus = new Map();
  for (const { externalSkuId, sku } of catalogLinks) {
    if (skus.has(dinhDanh(externalSkuId))) throw new LoiNhapKho('POS_LINK_CONFLICT', 409);
    skus.set(externalSkuId, dinhDanh(sku));
  }
  const items = new Map();
  const mappedSales = new Set();
  for (const link of saleLinks) {
    const id = dinhDanh(link.localItemId);
    const key = khoaMon(link);
    if (items.has(id) || mappedSales.has(key)) throw new LoiNhapKho('POS_LINK_CONFLICT', 409);
    items.set(id, key);
    mappedSales.add(key);
  }

  // Khóa catalog là mã ngoài. Khóa thanh toán là bộ ba mã đơn, dòng và món.
  const latest = new Map();
  const seen = new Map();
  const conflicts = new Map();
  function vuongXungDot(key) {
    return (conflicts.get(key) ?? 0) >= (latest.get(key)?.version ?? 1);
  }

  function apDung(event, luu) {
    const key = khoaDoiTuong(event);
    const original = seen.get(event.eventId);
    if (original) {
      if (isDeepStrictEqual(original, event)) return 'duplicate';
      const originalKey = khoaDoiTuong(original);
      const affected = new Map([[originalKey, original.version]]);
      affected.set(key, Math.max(affected.get(key) ?? 0, event.version));
      const newConflicts = [...affected].filter(([id, version]) => (conflicts.get(id) ?? 0) < version);
      if (newConflicts.length) {
        luu?.(event);
        for (const [id, version] of newConflicts) conflicts.set(id, version);
      }
      return 'conflict';
    }
    luu?.(event);
    seen.set(event.eventId, event);
    const currentVersion = latest.get(key)?.version ?? 0;
    if (event.version < currentVersion) return 'older';
    if (event.version === currentVersion) {
      conflicts.set(key, Math.max(conflicts.get(key) ?? 0, event.version));
      return 'conflict';
    }
    latest.set(key, event);
    return 'applied';
  }

  let journal;
  if (tepNhatKy) {
    let hasScope = false;
    try {
      closeSync(openSync(tepNhatKy, 'wx', 0o600));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    journal = moNhatKy(tepNhatKy, (path, body) => {
      if (!hasScope && path === scopeRecord && isDeepStrictEqual(body, scope)) {
        hasScope = true;
        return;
      }
      if (!hasScope || path !== eventRecord) throw new Error('Sai phạm vi hoặc loại nhật ký P32');
      apDung(chuanHoaSuKien(body, scope));
    });
    if (!hasScope) {
      try {
        journal.ghi(scopeRecord, scope);
      } catch (error) {
        journal.dong();
        throw error;
      }
    }
  }
  let closed = false;
  let writeFailed = false;
  function kiemTraSanSang() {
    if (closed || writeFailed) throw new LoiNhapKho('POS_STORAGE_UNAVAILABLE', 503);
  }
  function luu(event) {
    try {
      journal?.ghi(eventRecord, event);
    } catch (error) {
      writeFailed = true;
      throw error;
    }
  }

  return {
    nhan(event) {
      kiemTraSanSang();
      return apDung(chuanHoaSuKien(event, scope), luu);
    },
    traDanhMuc(externalSkuId) {
      kiemTraSanSang();
      const key = dinhDanh(externalSkuId);
      const sku = skus.get(key) ?? null;
      const event = latest.get(key);
      const snapshot = event ? { ...event } : null;
      if (!sku) return { sku, status: 'unlinked', snapshot };
      if (vuongXungDot(key)) return { sku, status: 'conflict', snapshot };
      return { sku, status: event ? 'current' : 'missing', snapshot };
    },
    traThanhToan(itemId, at = new Date().toISOString()) {
      kiemTraSanSang();
      const observedAt = Date.parse(mocIso(at));
      const key = items.get(dinhDanh(itemId));
      const event = latest.get(key);
      const result = (status, reason) => ({
        status, reason, version: event?.version ?? null,
        eventId: event?.eventId ?? null, asOf: event?.asOf ?? null,
      });
      if (!key) return result('unknown', 'unlinked');
      if (vuongXungDot(key)) return result('unknown', 'conflict');
      if (!event) return result('unknown', 'missing');
      const age = observedAt - Date.parse(event.asOf);
      if (age < 0) return result('unknown', 'future');
      if (age > freshnessMs) return result('unknown', 'stale');
      if (event.rawStatus === 'captured') return result('paid', 'captured');
      if (event.rawStatus === 'pending') return result('unpaid', 'pending');
      return result('unknown', event.rawStatus);
    },
    dong() {
      if (closed) return;
      closed = true;
      journal?.dong();
    },
  };
}
