import { dinhDanh, LoiNhapKho, maEpc, maVach } from './nhap-kho.mjs';

function danhSach(value, chuanHoa, errorCode) {
  if (!Array.isArray(value)) throw new LoiNhapKho(errorCode, 400);
  return Array.from(new Set(value.map(chuanHoa))).sort();
}

function tinhChenhLech(count) {
  const missing = [...count.expected].filter(id => !count.observed.has(id));
  const matched = [];
  const extra = [];
  const misplaced = [];
  for (const itemId of count.observed) {
    const kho = count.items.get(itemId).location?.warehouseId;
    if (kho === count.warehouseId) matched.push(itemId);
    else if (kho) misplaced.push({ itemId, warehouseId: kho });
    else extra.push(itemId);
  }
  return { missing, matched, extra, misplaced };
}

function anhKiemKe(count) {
  return {
    id: count.id, warehouseId: count.warehouseId, status: count.approval ? 'posted' : 'open',
    expectedCount: count.expected.size, observedCount: count.observed.size,
    ...tinhChenhLech(count),
    unknown: { barcodes: [...count.unknownBarcodes], epcs: [...count.unknownEpcs] },
    ...(count.approval ? { approval: structuredClone(count.approval) } : {}),
  };
}

export function taoSoKiemKe(so) {
  const counts = new Map();
  const approvals = new Map();

  function tim(id) {
    const count = counts.get(dinhDanh(id));
    if (!count) throw new LoiNhapKho('INVENTORY_COUNT_NOT_FOUND', 404);
    return count;
  }

  function doiTuongDieuChinh(count, ids) {
    const { missing, extra, misplaced } = tinhChenhLech(count);
    const canGiam = new Set(missing);
    const canTang = new Set([...extra, ...misplaced.map(row => row.itemId)]);
    return ids.map(id => {
      const item = count.items.get(id);
      if (!item?.verified || (!canGiam.has(id) && !canTang.has(id))) {
        throw new LoiNhapKho('INVALID_INVENTORY_ADJUSTMENT_ITEM', 422, { id });
      }
      return { item, toWarehouseId: canGiam.has(id) ? null : count.warehouseId };
    });
  }

  return {
    tao({ id, warehouseId }) {
      dinhDanh(id);
      dinhDanh(warehouseId);
      const saved = counts.get(id);
      if (saved) {
        if (saved.warehouseId !== warehouseId) throw new LoiNhapKho('IDEMPOTENCY_CONFLICT', 409);
        return anhKiemKe(saved);
      }
      const { stockRevision, items } = so.chupKiemKe(warehouseId);
      const itemsById = new Map(items.map(item => [item.id, item]));
      const expected = new Set(items.filter(item => item.location?.warehouseId === warehouseId).map(item => item.id));
      const verified = items.filter(item => item.verified);
      const count = {
        id, warehouseId, stockRevision, expected, items: itemsById,
        byBarcode: new Map(verified.map(item => [item.barcode, item.id])),
        byEpc: new Map(verified.map(item => [item.epc, item.id])),
        observed: new Set(), unknownBarcodes: new Set(), unknownEpcs: new Set(), batches: new Map(),
      };
      counts.set(id, count);
      return anhKiemKe(count);
    },

    xem(id) { return anhKiemKe(tim(id)); },

    lietKe(warehouseId, countId) {
      if (countId !== undefined) {
        const count = counts.get(dinhDanh(countId));
        return count?.warehouseId === warehouseId ? [anhKiemKe(count)] : [];
      }
      return [...counts.values()].filter(count => count.warehouseId === warehouseId).map(anhKiemKe);
    },

    kho(id) { return tim(id).warehouseId; },

    ghiNhan(id, { requestId, barcodes = [], epcs = [] }) {
      const count = tim(id);
      dinhDanh(requestId);
      const codes = danhSach(barcodes, maVach, 'INVALID_INVENTORY_BARCODES');
      const tags = danhSach(epcs, maEpc, 'INVALID_INVENTORY_EPCS');
      if (!codes.length && !tags.length) throw new LoiNhapKho('INVENTORY_OBSERVATIONS_REQUIRED', 400);
      const signature = JSON.stringify([codes, tags]);
      if (count.batches.has(requestId)) {
        if (count.batches.get(requestId) !== signature) throw new LoiNhapKho('IDEMPOTENCY_CONFLICT', 409);
        return anhKiemKe(count);
      }
      if (count.approval) throw new LoiNhapKho('INVALID_INVENTORY_COUNT_STATUS', 409);
      for (const [values, index, unknown] of [[codes, count.byBarcode, count.unknownBarcodes], [tags, count.byEpc, count.unknownEpcs]]) {
        for (const value of values) {
          const itemId = index.get(value);
          if (itemId) count.observed.add(itemId);
          else unknown.add(value);
        }
      }
      count.batches.set(requestId, signature);
      return anhKiemKe(count);
    },

    khoCanDieuChinh(id, adjustItemIds) {
      const count = tim(id);
      const ids = danhSach(adjustItemIds, dinhDanh, 'INVENTORY_ADJUSTMENT_ITEMS_REQUIRED');
      const targets = doiTuongDieuChinh(count, ids);
      const related = targets.map(({ item }) => item.location?.warehouseId).filter(Boolean);
      return new Set([count.warehouseId, ...related]);
    },

    chot(id, { requestId, reason, adjustItemIds, actorId, at }) {
      const count = tim(id);
      dinhDanh(requestId);
      dinhDanh(actorId);
      const ids = danhSach(adjustItemIds, dinhDanh, 'INVENTORY_ADJUSTMENT_ITEMS_REQUIRED');
      if (typeof reason !== 'string' || !reason.length || reason.length > 256 ||
          reason.trim() !== reason || /[\x00-\x1f\x7f]/.test(reason)) {
        throw new LoiNhapKho('INVALID_INVENTORY_APPROVAL_REASON', 400);
      }
      const signature = JSON.stringify([id, actorId, reason, ids]);
      if (approvals.has(requestId)) {
        if (approvals.get(requestId) !== signature) throw new LoiNhapKho('IDEMPOTENCY_CONFLICT', 409);
        return anhKiemKe(count);
      }
      if (count.approval) throw new LoiNhapKho('INVALID_INVENTORY_COUNT_STATUS', 409);

      const targets = doiTuongDieuChinh(count, ids);
      so.dieuChinhKiemKe({
        id, warehouseId: count.warehouseId, stockRevision: count.stockRevision, targets, at,
      });
      const adjustments = targets.map(({ item, toWarehouseId }) => ({
        itemId: item.id, fromWarehouseId: item.location?.warehouseId ?? null, toWarehouseId,
      }));
      count.approval = { requestId, reason, actorId, at, adjustments };
      approvals.set(requestId, signature);
      return anhKiemKe(count);
    },
  };
}
