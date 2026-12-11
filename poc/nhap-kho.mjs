import { chuanHoaEpc } from './doi-chieu-epc.mjs';

export class LoiNhapKho extends Error {
  constructor(code, status, details) {
    super(code);
    this.status = status;
    this.details = details;
  }
}

export function maEpc(value) {
  try {
    return chuanHoaEpc(value);
  } catch {
    throw new LoiNhapKho('INVALID_EPC', 400);
  }
}

export function dinhDanh(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) {
    throw new LoiNhapKho('INVALID_ID', 400);
  }
  return value;
}

export function maVach(value) {
  if (typeof value !== 'string' || !value.length || value.length > 128 || value.trim() !== value || /[\x00-\x1f\x7f]/.test(value)) {
    throw new LoiNhapKho('INVALID_BARCODE', 400);
  }
  return value;
}

function anhDong(receipt, line) {
  const { items, ...summary } = line;
  if (items) {
    summary.itemIds = items.map((item) => item.id);
    summary.missingItems = items.filter((item) => !receipt.seenItems.has(item.id)).map((item) => ({ ...item }));
  }
  return summary;
}

function anhPhieu(receipt) {
  return {
    id: receipt.id,
    warehouseId: receipt.warehouseId,
    ...(receipt.type !== 'inbound' ? { type: receipt.type } : {}),
    ...(receipt.destinationWarehouseId ? { destinationWarehouseId: receipt.destinationWarehouseId } : {}),
    status: receipt.status,
    lines: Array.from(receipt.lines.values(), (line) => anhDong(receipt, line)),
    ...(receipt.sessionIds.size ? { scanSessionIds: [...receipt.sessionIds] } : {}),
    ...(receipt.correction ? { correction: { ...receipt.correction } } : {}),
  };
}

function ghiNhanItem(receipt, item) {
  if (!receipt.seenItems.has(item.id)) {
    receipt.seenItems.add(item.id);
    receipt.lines.get(item.sku).scanned += 1;
  }
}

function anhThongTinSku({ name, unit, group }) {
  return { name: name ?? null, unit: unit ?? null, group: group ?? null };
}

function phanTrang(entries, { page, limit }) {
  const start = (page - 1) * limit;
  return { entries: entries.slice(start, start + limit), page, limit, total: entries.length };
}

function soLuongTaiKe(total, shelves, locationId) {
  if (locationId !== null) return shelves?.get(locationId) ?? 0;
  // Unassigned stock is the remainder of the warehouse's quantity-managed balance.
  let remaining = total;
  for (const quantity of shelves?.values() ?? []) remaining -= quantity;
  return remaining;
}

function datSoLuongKe(shelves, locationId, quantity) {
  if (quantity === 0) shelves.delete(locationId);
  else shelves.set(locationId, quantity);
}

function loiThieuTonKe(warehouseId, sku, locationId) {
  return new LoiNhapKho('INSUFFICIENT_LOCATION_STOCK', 409, { warehouseId, sku, locationId });
}

export function taoSoNhapKho({ sauKhiGhiTon } = {}) {
  const skus = new Map();
  const skuTheoMaVach = new Map();
  const itemTheoId = new Map();
  const itemTheoMaVach = new Map();
  const itemTheoEpc = new Map();
  const temChoXacMinh = new Map();
  const phieuTheoPhien = new Map();
  const viTriItem = new Map();
  const keTheoKho = new Map();
  // A warehouse posting creates a new stock location. Reversal restores the original location and its shelf.
  const keTheoViTri = new WeakMap();
  const lenhViTri = new Map();
  const receipts = new Map();
  const stockByWarehouse = new Map();
  const posts = new Map();
  const corrections = new Map();

  function timPhieu(id) {
    const receipt = receipts.get(dinhDanh(id));
    if (!receipt) throw new LoiNhapKho('RECEIPT_NOT_FOUND', 404);
    return receipt;
  }

  function itemTheoEpcHieuLuc(epc) {
    const item = itemTheoEpc.get(epc);
    if (item && item.epc === epc && !temChoXacMinh.has(item.id)) return item;
  }

  function anhMaTem(itemId) {
    const { barcode, epc } = itemTheoId.get(itemId);
    const pending = temChoXacMinh.has(itemId);
    return { itemId, barcode: pending ? null : barcode, epc: pending ? null : epc,
      tagStatus: pending ? 'pendingVerification' : 'active' };
  }

  function timKe(warehouseId, locationId) {
    const ke = keTheoKho.get(warehouseId)?.get(locationId);
    if (!ke) throw new LoiNhapKho('LOCATION_NOT_FOUND', 404);
    return ke;
  }

  function ghiViTriMotLan(requestId, fields, apply) {
    dinhDanh(requestId);
    const signature = JSON.stringify(fields);
    const saved = lenhViTri.get(requestId);
    if (saved) {
      if (saved.signature !== signature) throw new LoiNhapKho('IDEMPOTENCY_CONFLICT', 409);
      return saved.result;
    }
    const result = apply();
    lenhViTri.set(requestId, { signature, result });
    return result;
  }

  function kiemTraTemPhieu(receipt) {
    const ids = [...receipt.itemIds].filter(id => temChoXacMinh.has(id));
    if (ids.length) throw new LoiNhapKho('UNVERIFIED_RECEIPT_ITEMS', 422, { ids });
  }

  // Keep historical codes reserved, even after a replacement becomes active.
  function giuMaTem(item, { barcode, epc }) {
    if (skuTheoMaVach.has(barcode) || itemTheoMaVach.has(barcode)) throw new LoiNhapKho('BARCODE_IN_USE', 409);
    if (itemTheoEpc.has(epc)) throw new LoiNhapKho('EPC_IN_USE', 409);
    itemTheoMaVach.set(barcode, item);
    itemTheoEpc.set(epc, item);
  }

  function duKienGhiSo(warehouseId, movements) {
    const stock = stockByWarehouse.get(warehouseId) ?? { balances: new Map(), untracked: new Map(), untrackedAt: new Map(), movements: [] };
    const pending = new Map();
    const untracked = new Map();
    const untrackedAt = new Map();
    for (const movement of movements) {
      const { sku, quantity } = movement;
      const balance = (pending.get(sku) ?? stock.balances.get(sku) ?? 0) + quantity;
      if (!Number.isSafeInteger(balance)) throw new LoiNhapKho('BALANCE_OVERFLOW', 422);
      if (balance < 0) throw new LoiNhapKho('INSUFFICIENT_STOCK', 409, { sku, warehouseId });
      const bulk = movement.receiptId
        ? !receipts.get(movement.receiptId).lines.get(sku).items
        : !movement.itemId;
      if (bulk) {
        const total = untracked.get(sku) ?? stock.untracked.get(sku) ?? 0;
        const available = total + quantity;
        if (available < 0) throw new LoiNhapKho('INSUFFICIENT_UNTRACKED_STOCK', 409, { sku, warehouseId });
        const locationId = movement.locationId ?? null;
        const shelves = untrackedAt.get(sku) ?? stock.untrackedAt.get(sku);
        if (quantity < 0 && soLuongTaiKe(total, shelves, locationId) < -quantity) {
          throw loiThieuTonKe(warehouseId, sku, locationId);
        }
        if (locationId !== null) {
          const updated = untrackedAt.get(sku) ?? new Map(shelves);
          datSoLuongKe(updated, locationId, (updated.get(locationId) ?? 0) + quantity);
          untrackedAt.set(sku, updated);
        }
        untracked.set(sku, available);
      }
      pending.set(sku, balance);
    }
    return { warehouseId, stock, movements, finalBalances: pending, untracked, untrackedAt };
  }

  function duKienButToan(receipt, reversalRequestId) {
    const direction = receipt.type === 'inbound' ? 1 : -1;
    const sign = reversalRequestId ? -1 : 1;
    const movements = (factor, source) => Array.from(receipt.lines.values(), ({ sku, scanned, sourceLocationId }) => ({
      receiptId: receipt.id, sku, quantity: scanned * factor,
      ...(source && sourceLocationId ? { locationId: sourceLocationId } : {}),
      ...(reversalRequestId ? { reversalRequestId } : {}),
    }));
    const postings = [duKienGhiSo(receipt.warehouseId, movements(direction * sign, true))];
    if (receipt.type === 'transfer') {
      postings.push(duKienGhiSo(receipt.destinationWarehouseId, movements(sign, false)));
    }
    return postings;
  }

  function ghiButToan(postings, at) {
    const postedAt = Date.parse(at);
    for (const { warehouseId, stock, movements, finalBalances, untracked, untrackedAt } of postings) {
      for (const movement of movements) {
        stock.movements.push({ ...movement, postedAt });
      }
      for (const [sku, balance] of finalBalances) stock.balances.set(sku, balance);
      for (const [sku, quantity] of untracked) stock.untracked.set(sku, quantity);
      for (const [sku, shelves] of untrackedAt) {
        if (shelves.size) stock.untrackedAt.set(sku, shelves);
        else stock.untrackedAt.delete(sku);
      }
      stockByWarehouse.set(warehouseId, stock);
    }
    if (sauKhiGhiTon) {
      for (const { warehouseId, finalBalances } of postings) sauKhiGhiTon(warehouseId, finalBalances, at);
    }
  }

  function nhomBienDong(warehouseId, movement) {
    if (movement.catalogImportId) return 'opening';
    if (movement.inventoryCountId) return 'adjustment';
    const receipt = receipts.get(movement.receiptId);
    if (receipt.type === 'transfer') {
      return receipt.warehouseId === warehouseId ? 'transferOut' : 'transferIn';
    }
    return receipt.type;
  }

  function daoButToan(receipt, requestId, at) {
    for (const itemId of receipt.seenItems) {
      if (viTriItem.get(itemId)?.receiptId !== receipt.id) {
        throw new LoiNhapKho('ITEM_MOVED_SINCE_POST', 409, { id: itemId });
      }
    }
    ghiButToan(duKienButToan(receipt, requestId), at);
    for (const [itemId, location] of receipt.previousLocations) {
      if (location) viTriItem.set(itemId, location);
      else viTriItem.delete(itemId);
    }
  }

  function phienBanTon(warehouseId) {
    return stockByWarehouse.get(warehouseId)?.movements.length ?? 0;
  }

  function taoItem({ id, sku, barcode, epc }) {
    dinhDanh(id);
    if (!skus.has(dinhDanh(sku))) throw new LoiNhapKho('UNKNOWN_SKU', 422);
    const item = { id, sku, barcode: maVach(barcode), epc: maEpc(epc) };
    if (itemTheoId.has(id)) throw new LoiNhapKho('ITEM_IN_USE', 409);
    giuMaTem(item, item);
    itemTheoId.set(id, item);
    return { ...item };
  }

  function taoSku({ sku, barcodes }, metadata = {}) {
    dinhDanh(sku);
    if (!Array.isArray(barcodes) || !barcodes.length) throw new LoiNhapKho('BARCODES_REQUIRED', 400);
    const codes = barcodes.map(maVach);
    if (new Set(codes).size !== codes.length) throw new LoiNhapKho('DUPLICATE_BARCODES', 400);
    if (skus.has(sku)) throw new LoiNhapKho('SKU_IN_USE', 409);
    if (codes.some(code => skuTheoMaVach.has(code) || itemTheoMaVach.has(code))) {
      throw new LoiNhapKho('BARCODE_IN_USE', 409);
    }
    const entry = { sku, barcodes: codes, ...metadata, revision: 0 };
    skus.set(sku, entry);
    for (const code of codes) skuTheoMaVach.set(code, sku);
    return { sku, barcodes: [...codes], ...metadata };
  }

  return {
    taoSku,
    taoItem,

    taoKe(warehouseId, { requestId, locationId, name }) {
      dinhDanh(warehouseId);
      dinhDanh(locationId);
      if (typeof name !== 'string' || !name || name.length > 128 || name !== name.trim() || /[\x00-\x1f\x7f]/.test(name)) {
        throw new LoiNhapKho('INVALID_LOCATION_NAME', 400);
      }
      return ghiViTriMotLan(requestId, ['create', warehouseId, locationId, name], () => {
        const locations = keTheoKho.get(warehouseId) ?? new Map();
        if (locations.has(locationId)) throw new LoiNhapKho('LOCATION_IN_USE', 409);
        const ke = { locationId, name, warehouseId };
        locations.set(locationId, ke);
        keTheoKho.set(warehouseId, locations);
        return ke;
      });
    },

    lietKeKe(warehouseId, { locationId, ...paging }) {
      const keys = locationId === undefined ? [...(keTheoKho.get(warehouseId)?.keys() ?? [])]
        : [timKe(warehouseId, locationId).locationId];
      const { entries: ids, ...page } = phanTrang(keys.sort(), paging);
      return { warehouseId, locations: ids.map(id => timKe(warehouseId, id)), ...page };
    },

    datKe(warehouseId, { requestId, itemId, fromLocationId, toLocationId }) {
      dinhDanh(warehouseId);
      dinhDanh(itemId);
      if (fromLocationId !== null) dinhDanh(fromLocationId);
      dinhDanh(toLocationId);
      return ghiViTriMotLan(requestId, ['move', warehouseId, itemId, fromLocationId, toLocationId], () => {
        const stockLocation = viTriItem.get(itemId);
        if (stockLocation?.warehouseId !== warehouseId) throw new LoiNhapKho('ITEM_NOT_IN_WAREHOUSE', 404);
        if (temChoXacMinh.has(itemId)) throw new LoiNhapKho('TAG_NOT_VERIFIED', 422);
        timKe(warehouseId, toLocationId);
        const currentLocationId = keTheoViTri.get(stockLocation) ?? null;
        if (currentLocationId !== fromLocationId) throw new LoiNhapKho('ITEM_LOCATION_CHANGED', 409, { currentLocationId });
        if (fromLocationId === toLocationId) throw new LoiNhapKho('SAME_LOCATION', 422);
        keTheoViTri.set(stockLocation, toLocationId);
        return { requestId, warehouseId, itemId, fromLocationId, toLocationId };
      });
    },

    datSoLuongTheoKe(warehouseId, { requestId, sku, quantity, fromLocationId, toLocationId }) {
      dinhDanh(warehouseId);
      dinhDanh(sku);
      if (!Number.isSafeInteger(quantity) || quantity < 1) throw new LoiNhapKho('INVALID_QUANTITY', 400);
      if (fromLocationId !== null) dinhDanh(fromLocationId);
      if (toLocationId !== null) dinhDanh(toLocationId);
      return ghiViTriMotLan(requestId, ['quantity', warehouseId, sku, quantity, fromLocationId, toLocationId], () => {
        if (!skus.has(sku)) throw new LoiNhapKho('UNKNOWN_SKU', 422);
        if (fromLocationId === toLocationId) throw new LoiNhapKho('SAME_LOCATION', 422);
        if (fromLocationId !== null) timKe(warehouseId, fromLocationId);
        if (toLocationId !== null) timKe(warehouseId, toLocationId);
        const stock = stockByWarehouse.get(warehouseId);
        const shelves = stock?.untrackedAt.get(sku);
        const available = soLuongTaiKe(stock?.untracked.get(sku) ?? 0, shelves, fromLocationId);
        if (available < quantity) throw loiThieuTonKe(warehouseId, sku, fromLocationId);
        const updated = shelves ?? new Map();
        if (fromLocationId !== null) datSoLuongKe(updated, fromLocationId, available - quantity);
        if (toLocationId !== null) datSoLuongKe(updated, toLocationId, (updated.get(toLocationId) ?? 0) + quantity);
        if (updated.size) stock.untrackedAt.set(sku, updated);
        else stock.untrackedAt.delete(sku);
        return { requestId, warehouseId, sku, quantity, fromLocationId, toLocationId };
      });
    },

    xemTonTheoKe(warehouseId, { locationId, unassigned, sku, ...paging }) {
      if (locationId !== undefined) timKe(warehouseId, locationId);
      const matches = [];
      for (const [itemId, stockLocation] of viTriItem) {
        if (stockLocation.warehouseId !== warehouseId || (sku && itemTheoId.get(itemId).sku !== sku)) continue;
        const ke = keTheoViTri.get(stockLocation);
        if ((locationId !== undefined && locationId !== ke) || (unassigned && ke !== undefined)) continue;
        matches.push(itemId);
      }
      const { entries: ids, ...page } = phanTrang(matches.sort(), paging);
      const items = ids.map(itemId => {
        const ke = keTheoViTri.get(viTriItem.get(itemId));
        return { ...anhMaTem(itemId), sku: itemTheoId.get(itemId).sku, locationId: ke ?? null,
          locationName: ke === undefined ? 'Chưa gán vị trí' : timKe(warehouseId, ke).name };
      });
      return { warehouseId, items, ...page };
    },

    xemSoLuongTheoKe(warehouseId, { locationId, unassigned, sku, ...paging }) {
      if (locationId !== undefined) timKe(warehouseId, locationId);
      const stock = stockByWarehouse.get(warehouseId);
      const codes = sku === undefined ? [...(stock?.untracked.keys() ?? [])].sort() : [sku];
      const matches = [];
      for (const code of codes) {
        const total = stock?.untracked.get(code) ?? 0;
        if (!total) continue;
        const shelves = stock.untrackedAt.get(code);
        const locations = locationId !== undefined ? [locationId] : [null];
        if (locationId === undefined && !unassigned && shelves) {
          for (const ke of [...shelves.keys()].sort()) locations.push(ke);
        }
        for (const ke of locations) {
          const quantity = soLuongTaiKe(total, shelves, ke);
          if (quantity > 0) matches.push({ sku: code, locationId: ke, quantity });
        }
      }
      const { entries, ...page } = phanTrang(matches, paging);
      return { warehouseId, rows: entries.map(row => ({ ...row,
        locationName: row.locationId === null ? 'Chưa gán vị trí' : timKe(warehouseId, row.locationId).name,
      })), ...page };
    },

    traDanhMuc(warehouseId, field, value) {
      let sku;
      let item;
      switch (field) {
        case 'sku':
          sku = dinhDanh(value);
          break;
        case 'barcode':
        case 'serial': {
          const barcode = maVach(value);
          if (field === 'barcode') sku = skuTheoMaVach.get(barcode);
          item = itemTheoMaVach.get(barcode);
          if (item && (item.barcode !== barcode || temChoXacMinh.has(item.id))) return;
          break;
        }
        case 'epc':
          item = itemTheoEpcHieuLuc(maEpc(value));
          break;
      }
      // An item lookup reveals the current association only within the selected warehouse.
      if (item && viTriItem.get(item.id)?.warehouseId !== warehouseId) return;
      const entry = skus.get(item?.sku ?? sku);
      if (!entry) return;
      const product = { sku: entry.sku, barcodes: [...entry.barcodes], ...anhThongTinSku(entry) };
      if (!item) return { kind: 'sku', product };
      return { kind: 'item', product, item: { itemId: item.id, barcode: item.barcode, epc: item.epc, warehouseId } };
    },

    trangThaiNhapDanhMuc(warehouseId) {
      return {
        coSku: sku => skus.has(sku),
        thongTinSku: sku => {
          const entry = skus.get(sku);
          if (entry) return { revision: entry.revision, ...anhThongTinSku(entry) };
        },
        coBarcode: barcode => skuTheoMaVach.has(barcode) || itemTheoMaVach.has(barcode),
        coEpc: epc => itemTheoEpc.has(epc),
        timItem: id => {
          const item = itemTheoId.get(id);
          if (item) return { sku: item.sku, daXacMinh: !temChoXacMinh.has(id), daCoLichSu: viTriItem.has(id) };
        },
        skuDaGhiSo: new Set(stockByWarehouse.get(warehouseId)?.movements.map(row => row.sku)),
      };
    },

    ghiNhapDanhMuc(id, warehouseId, rows, at) {
      const opening = rows.filter(row => row.type === 'opening');
      const movements = opening.map(({ sku, quantity, itemId }) => ({
        catalogImportId: id, sku, quantity, ...(itemId ? { itemId } : {}),
      }));
      // Prepare the entire ledger update before registering any selected catalog row.
      const posting = duKienGhiSo(warehouseId, movements);
      for (const row of rows) {
        if (row.type === 'sku') {
          const { sku, barcode, name, unit, group } = row;
          taoSku({ sku, barcodes: [barcode] }, { name, unit, group });
        }
        if (row.type === 'sku-update') Object.assign(skus.get(row.sku), row.after);
        if (row.type === 'barcode') {
          skuTheoMaVach.set(row.barcode, row.sku);
          skus.get(row.sku).barcodes.push(row.barcode);
        }
        if (row.type === 'item') taoItem({ ...row, id: row.itemId });
      }
      if (movements.length) ghiButToan([posting], at);
      for (const { itemId } of opening) {
        if (itemId) viTriItem.set(itemId, { warehouseId, catalogImportId: id });
      }
    },

    chupKiemKe(warehouseId) {
      return {
        stockRevision: phienBanTon(warehouseId),
        items: Array.from(itemTheoId.values(), item => ({
          ...item, location: viTriItem.get(item.id), verified: !temChoXacMinh.has(item.id),
        })),
      };
    },

    dieuChinhKiemKe({ id, warehouseId, stockRevision, targets, at }) {
      if (phienBanTon(warehouseId) !== stockRevision) throw new LoiNhapKho('INVENTORY_SNAPSHOT_STALE', 409);
      const movementsByWarehouse = new Map();
      function themDong(kho, item, quantity) {
        if (!kho) return;
        if (!movementsByWarehouse.has(kho)) movementsByWarehouse.set(kho, []);
        movementsByWarehouse.get(kho).push({ inventoryCountId: id, itemId: item.id, sku: item.sku, quantity });
      }
      for (const { item, toWarehouseId } of targets) {
        const current = itemTheoId.get(item.id);
        if (viTriItem.get(item.id) !== item.location || temChoXacMinh.has(item.id) ||
            current.barcode !== item.barcode || current.epc !== item.epc) {
          throw new LoiNhapKho('INVENTORY_SNAPSHOT_STALE', 409, { id: item.id });
        }
        themDong(item.location?.warehouseId, item, -1);
        themDong(toWarehouseId, item, 1);
      }
      ghiButToan(Array.from(movementsByWarehouse, ([kho, movements]) => duKienGhiSo(kho, movements)), at);
      for (const { item, toWarehouseId } of targets) {
        viTriItem.set(item.id, { warehouseId: toWarehouseId, inventoryCountId: id });
      }
    },

    giuChoTem(body) {
      const { id, barcode, epc } = taoItem(body);
      temChoXacMinh.set(id, { barcode, epc });
    },

    giuChoTemThay(id, tem) {
      giuMaTem(itemTheoId.get(id), tem);
      temChoXacMinh.set(id, tem);
    },

    xacNhanTem(id) {
      const tem = temChoXacMinh.get(id);
      if (!tem) throw new Error('Không có cá thể chờ xác minh tem.');
      Object.assign(itemTheoId.get(id), tem);
      temChoXacMinh.delete(id);
    },

    taoPhieu({ id, warehouseId, lines, type = 'inbound', destinationWarehouseId }, { readSourceLocation = false } = {}) {
      dinhDanh(id);
      dinhDanh(warehouseId);
      if (!['inbound', 'outbound', 'transfer'].includes(type)) throw new LoiNhapKho('INVALID_RECEIPT_TYPE', 400);
      if (type === 'transfer') {
        dinhDanh(destinationWarehouseId);
        if (destinationWarehouseId === warehouseId) throw new LoiNhapKho('SAME_WAREHOUSE', 422);
      } else if (destinationWarehouseId !== undefined) {
        throw new LoiNhapKho('UNEXPECTED_DESTINATION_WAREHOUSE', 400);
      }
      if (!Array.isArray(lines) || !lines.length) throw new LoiNhapKho('LINES_REQUIRED', 400);
      if (receipts.has(id)) throw new LoiNhapKho('RECEIPT_IN_USE', 409);

      const receipt = {
        id, warehouseId, type, destinationWarehouseId, status: 'draft', lines: new Map(), scans: new Map(),
        itemIds: new Set(), seenItems: new Set(), sessionIds: new Set(),
      };
      for (const line of lines) {
        if (!line || !Number.isSafeInteger(line.quantity) || line.quantity < 1) {
          throw new LoiNhapKho('INVALID_QUANTITY', 400);
        }
        const sku = dinhDanh(line.sku);
        if (!skus.has(sku)) throw new LoiNhapKho('UNKNOWN_SKU', 422);
        if (receipt.lines.has(sku)) throw new LoiNhapKho('DUPLICATE_SKU_ON_RECEIPT', 400);
        const row = { sku, expected: line.quantity, scanned: 0 };
        const sourceLocationId = readSourceLocation ? line.sourceLocationId : undefined;
        if (sourceLocationId !== undefined) {
          if (type === 'inbound' || line.itemIds !== undefined) throw new LoiNhapKho('UNEXPECTED_RECEIPT_LOCATION', 422);
          if (sourceLocationId !== null) timKe(warehouseId, dinhDanh(sourceLocationId));
          row.sourceLocationId = sourceLocationId;
        }
        if (type !== 'inbound' && line.itemIds === undefined) {
          const stock = stockByWarehouse.get(warehouseId);
          const total = stock?.untracked.get(sku) ?? 0;
          if (line.quantity > total) throw new LoiNhapKho('INSUFFICIENT_UNTRACKED_STOCK', 409, { sku, warehouseId });
          const locationId = sourceLocationId ?? null;
          if (line.quantity > soLuongTaiKe(total, stock?.untrackedAt.get(sku), locationId)) {
            throw loiThieuTonKe(warehouseId, sku, locationId);
          }
        }
        if (line.itemIds !== undefined) {
          if (!Array.isArray(line.itemIds) || line.itemIds.length !== line.quantity) {
            throw new LoiNhapKho('ITEM_QUANTITY_MISMATCH', 400);
          }
          row.items = line.itemIds.map((id) => {
            const item = itemTheoId.get(dinhDanh(id));
            if (!item || temChoXacMinh.has(item.id)) throw new LoiNhapKho('UNKNOWN_ITEM', 422, { id });
            if (item.sku !== sku) throw new LoiNhapKho('ITEM_SKU_MISMATCH', 422, { id, sku });
            if (receipt.itemIds.has(item.id)) throw new LoiNhapKho('DUPLICATE_RECEIPT_ITEM', 400);
            receipt.itemIds.add(item.id);
            return item;
          });
        }
        receipt.lines.set(sku, row);
      }
      receipts.set(id, receipt);
      return anhPhieu(receipt);
    },

    xemPhieu(id) {
      return anhPhieu(timPhieu(id));
    },

    kiemDongGoi(id, { epcs }) {
      const receipt = timPhieu(id);
      if (receipt.type !== 'outbound' || !['draft', 'pending'].includes(receipt.status)) {
        throw new LoiNhapKho('PACKING_OUTBOUND_REQUIRED', 409);
      }
      const expectedLines = [...receipt.lines.values()];
      if (expectedLines.some(line => !line.items)) throw new LoiNhapKho('PACKING_TRACKED_ITEMS_REQUIRED', 422);
      if (!Array.isArray(epcs)) throw new LoiNhapKho('INVALID_PACKING_EPCS', 400);

      const tags = new Set(epcs.map(maEpc));
      const matched = new Set();
      const unexpectedEpcs = [];
      for (const epc of tags) {
        const item = itemTheoEpcHieuLuc(epc);
        if (item && receipt.itemIds.has(item.id) && viTriItem.get(item.id)?.warehouseId === receipt.warehouseId) {
          matched.add(item.id);
        } else {
          unexpectedEpcs.push(epc);
        }
      }
      const lines = expectedLines.map(({ sku, expected, items }) => {
        const missingItemIds = items.filter(item => !matched.has(item.id)).map(item => item.id);
        return { sku, expected, matched: expected - missingItemIds.length, missingItemIds };
      });
      return {
        receiptId: receipt.id, warehouseId: receipt.warehouseId, readCount: tags.size, lines, unexpectedEpcs,
        ready: unexpectedEpcs.length === 0 && lines.every(line => line.missingItemIds.length === 0),
      };
    },

    docGioHang(warehouseId, { epcs }) {
      if (!Array.isArray(epcs)) throw new LoiNhapKho('INVALID_CHECKOUT_EPCS', 400);
      const tags = new Set(epcs.map(maEpc));
      const bySku = new Map();
      const unavailableEpcs = [];
      for (const epc of tags) {
        const item = itemTheoEpcHieuLuc(epc);
        if (!item || viTriItem.get(item.id)?.warehouseId !== warehouseId) {
          unavailableEpcs.push(epc);
          continue;
        }
        if (!bySku.has(item.sku)) bySku.set(item.sku, []);
        bySku.get(item.sku).push(item.id);
      }
      const lines = Array.from(bySku, ([sku, itemIds]) => ({ sku, quantity: itemIds.length, itemIds }));
      return {
        warehouseId, readCount: tags.size, lines, unavailableEpcs,
        readyForPricing: lines.length > 0 && unavailableEpcs.length === 0,
      };
    },

    khoPhieu(id) {
      const { warehouseId, destinationWarehouseId } = timPhieu(id);
      return destinationWarehouseId ? [warehouseId, destinationWarehouseId] : [warehouseId];
    },

    khoCuaPhien(sessionId) {
      const receipt = phieuTheoPhien.get(sessionId);
      return receipt?.destinationWarehouseId ? [receipt.warehouseId, receipt.destinationWarehouseId] : [];
    },

    khoCuaItem(id) { return viTriItem.get(id)?.warehouseId; },

    traTrangThaiTem(epc) {
      const code = maEpc(epc);
      const item = itemTheoEpc.get(code);
      if (!item) return undefined;
      const pending = temChoXacMinh.get(item.id);
      let status = 'replaced';
      if (pending && (pending.epc === code || item.epc === code)) status = 'pendingVerification';
      else if (item.epc === code) status = 'active';
      return { itemId: item.id, sku: item.sku, status, warehouseId: viTriItem.get(item.id)?.warehouseId ?? null };
    },

    thongTinTemLucQuet(epc) {
      const item = itemTheoEpcHieuLuc(epc);
      if (item) return {
        itemId: item.id, sku: item.sku, productName: skus.get(item.sku).name ?? null,
        warehouseId: viTriItem.get(item.id)?.warehouseId ?? null,
      };
    },

    ganPhien(id, { sessionId, expected, matched }) {
      const receipt = timPhieu(id);
      const owner = phieuTheoPhien.get(sessionId);
      if (owner === receipt) return anhPhieu(receipt);
      if (owner) throw new LoiNhapKho('SCAN_SESSION_ASSIGNED', 409);
      if (receipt.status !== 'draft') throw new LoiNhapKho('INVALID_RECEIPT_STATUS', 409);
      if (!expected.every(epc => receipt.itemIds.has(itemTheoEpcHieuLuc(epc)?.id))) {
        throw new LoiNhapKho('SCAN_MANIFEST_MISMATCH', 422);
      }
      phieuTheoPhien.set(sessionId, receipt);
      receipt.sessionIds.add(sessionId);
      for (const epc of matched) ghiNhanItem(receipt, itemTheoEpcHieuLuc(epc));
      return anhPhieu(receipt);
    },

    nhanEpcKhop(sessionId, epc) {
      const receipt = phieuTheoPhien.get(sessionId);
      const item = itemTheoEpcHieuLuc(epc);
      if (receipt?.status === 'draft' && receipt.itemIds.has(item?.id)) ghiNhanItem(receipt, item);
    },

    quet(id, { requestId, barcode, epc }, replay = false) {
      const receipt = timPhieu(id);
      dinhDanh(requestId);
      if (!replay && barcode !== undefined && epc !== undefined) throw new LoiNhapKho('AMBIGUOUS_RECEIPT_SCAN', 400);
      const rfid = epc !== undefined;
      const code = rfid ? maEpc(epc) : maVach(barcode);
      const saved = receipt.scans.get(requestId);
      if (saved) {
        if (saved.rfid !== rfid || saved.code !== code) throw new LoiNhapKho('IDEMPOTENCY_CONFLICT', 409);
        return saved.result;
      }
      if (receipt.status !== 'draft') throw new LoiNhapKho('INVALID_RECEIPT_STATUS', 409);
      const item = rfid ? itemTheoEpc.get(code) : itemTheoMaVach.get(code);
      if (rfid && !item) throw new LoiNhapKho('UNKNOWN_EPC', 422);
      if (item) {
        const pending = temChoXacMinh.get(item.id);
        const field = rfid ? 'epc' : 'barcode';
        if (pending?.[field] === code) throw new LoiNhapKho('TAG_NOT_VERIFIED', 422);
        if (pending || item[field] !== code) throw new LoiNhapKho('TAG_RETIRED', 422);
      }
      const sku = item?.sku ?? skuTheoMaVach.get(barcode);
      if (!sku) throw new LoiNhapKho('UNKNOWN_BARCODE', 422);
      const line = receipt.lines.get(sku);
      if (!line) throw new LoiNhapKho('SKU_NOT_ON_RECEIPT', 422);
      if (item) {
        if (!receipt.itemIds.has(item.id)) throw new LoiNhapKho('ITEM_NOT_ON_RECEIPT', 422);
        ghiNhanItem(receipt, item);
      } else {
        if (line.items) throw new LoiNhapKho('ITEM_BARCODE_REQUIRED', 422);
        if (line.scanned >= line.expected) throw new LoiNhapKho('QUANTITY_EXCEEDED', 422);
        line.scanned += 1;
      }
      const result = { sku, expected: line.expected, scanned: line.scanned };
      receipt.scans.set(requestId, { rfid, code, barcode: item?.barcode ?? barcode, result });
      return result;
    },

    barcodeDaQuet(id, requestId) {
      return timPhieu(id).scans.get(requestId)?.barcode;
    },

    guiDuyet(id) {
      const receipt = timPhieu(id);
      if (receipt.status === 'pending') return anhPhieu(receipt);
      if (receipt.status !== 'draft') throw new LoiNhapKho('INVALID_RECEIPT_STATUS', 409);
      kiemTraTemPhieu(receipt);
      const incomplete = Array.from(receipt.lines.values()).filter((line) => line.scanned < line.expected);
      if (incomplete.length) {
        throw new LoiNhapKho('RECEIPT_INCOMPLETE', 422, incomplete.map((line) => anhDong(receipt, line)));
      }
      receipt.status = 'pending';
      return anhPhieu(receipt);
    },

    chot(id, { requestId }, at) {
      const receipt = timPhieu(id);
      dinhDanh(requestId);
      const postedId = posts.get(requestId);
      if (postedId) {
        if (postedId !== id) throw new LoiNhapKho('IDEMPOTENCY_CONFLICT', 409);
        return anhPhieu(receipt);
      }
      if (receipt.status !== 'pending') throw new LoiNhapKho('INVALID_RECEIPT_STATUS', 409);
      kiemTraTemPhieu(receipt);

      const isInbound = receipt.type === 'inbound';
      const previousLocations = new Map();
      for (const itemId of receipt.seenItems) {
        const location = viTriItem.get(itemId);
        if (isInbound && location?.warehouseId) {
          const { warehouseId, ...source } = location;
          throw new LoiNhapKho('ITEM_ALREADY_RECEIVED', 409, { id: itemId, ...source });
        }
        if (!isInbound && location?.warehouseId !== receipt.warehouseId) {
          throw new LoiNhapKho('ITEM_NOT_AT_WAREHOUSE', 409, { id: itemId, warehouseId: receipt.warehouseId });
        }
        previousLocations.set(itemId, location);
      }
      ghiButToan(duKienButToan(receipt), at);
      const warehouseId = receipt.type === 'outbound' ? null : receipt.destinationWarehouseId ?? receipt.warehouseId;
      for (const itemId of receipt.seenItems) {
        viTriItem.set(itemId, { warehouseId, receiptId: id });
      }
      receipt.previousLocations = previousLocations;
      posts.set(requestId, id);
      receipt.status = 'posted';
      return anhPhieu(receipt);
    },

    suaPhieu(id, { requestId, reason, actorId, at }, status) {
      const receipt = timPhieu(id);
      dinhDanh(requestId);
      dinhDanh(actorId);
      if (typeof reason !== 'string' || !reason.length || reason.length > 256 ||
          reason.trim() !== reason || /[\x00-\x1f\x7f]/.test(reason)) {
        throw new LoiNhapKho('INVALID_CORRECTION_REASON', 400);
      }
      const correctedId = corrections.get(requestId);
      if (correctedId) {
        if (correctedId !== id || receipt.status !== status ||
            receipt.correction.actorId !== actorId || receipt.correction.reason !== reason) {
          throw new LoiNhapKho('IDEMPOTENCY_CONFLICT', 409);
        }
        return anhPhieu(receipt);
      }
      const allowed = status === 'reversed' ? ['posted'] : ['draft', 'pending'];
      if (!allowed.includes(receipt.status)) throw new LoiNhapKho('INVALID_RECEIPT_STATUS', 409);
      if (status === 'reversed') daoButToan(receipt, requestId, at);
      receipt.status = status;
      receipt.correction = { requestId, reason, actorId, at };
      corrections.set(requestId, id);
      return anhPhieu(receipt);
    },

    soDuSku(warehouseId, sku) {
      if (!skus.has(dinhDanh(sku))) throw new LoiNhapKho('UNKNOWN_SKU', 422);
      return stockByWarehouse.get(warehouseId)?.balances.get(sku) ?? 0;
    },

    xemTon(warehouseId) {
      const stock = stockByWarehouse.get(dinhDanh(warehouseId));
      if (!stock) return { balances: [], movements: [] };
      return {
        balances: Array.from(stock.balances, ([sku, quantity]) => ({ sku, quantity })),
        movements: stock.movements.map(({ postedAt, ...movement }) => movement),
      };
    },

    trangTon(warehouseId, { limit, balancePage, movementPage, sku, ref }) {
      const stock = stockByWarehouse.get(dinhDanh(warehouseId));
      let units = 0n;
      const totals = { skus: 0, movements: 0, allMovements: stock?.movements.length ?? 0 };
      const balances = [], movements = [];
      const balanceStart = (balancePage - 1) * limit;
      const movementStart = (movementPage - 1) * limit;
      for (const [code, quantity] of stock?.balances ?? []) {
        if (sku && !code.toLowerCase().includes(sku)) continue;
        if (totals.skus >= balanceStart && balances.length < limit) balances.push({ sku: code, quantity });
        totals.skus++;
        units += BigInt(quantity);
      }
      const filtered = Boolean(sku || ref);
      if (!filtered) totals.movements = totals.allMovements;
      const rows = stock?.movements ?? [];
      const start = filtered ? 0 : movementStart;
      const end = filtered ? rows.length : Math.min(rows.length, start + limit);
      for (let i = start; i < end; i++) {
        const row = rows[i];
        if (sku && !row.sku.toLowerCase().includes(sku)) continue;
        const reference = row.catalogImportId ?? row.receiptId ?? row.inventoryCountId ?? '';
        if (ref && !reference.toLowerCase().includes(ref)) continue;
        if (filtered) {
          totals.movements++;
          if (totals.movements <= movementStart) continue;
        }
        if (movements.length < limit) {
          const { postedAt, ...movement } = row;
          movements.push({ ...movement, entryNo: i + 1 });
        }
      }
      return { balances, movements, totals: { ...totals, units: units.toString() } };
    },

    baoCaoTonTheoCaThe(warehouseId, locSku) {
      const balances = stockByWarehouse.get(dinhDanh(warehouseId))?.balances;
      if (locSku !== undefined) dinhDanh(locSku);
      const itemsBySku = new Map();
      for (const [itemId, location] of viTriItem) {
        if (location.warehouseId !== warehouseId) continue;
        const { sku } = itemTheoId.get(itemId);
        if (locSku !== undefined && sku !== locSku) continue;
        if (!itemsBySku.has(sku)) itemsBySku.set(sku, []);
        itemsBySku.get(sku).push(anhMaTem(itemId));
      }

      const skus = locSku === undefined
        ? [...new Set([...(balances?.keys() ?? []), ...itemsBySku.keys()])].sort()
        : [locSku];
      const rows = [];
      for (const sku of skus) {
        const quantity = balances?.get(sku) ?? 0;
        const items = itemsBySku.get(sku) ?? [];
        const trackedQuantity = items.length;
        if (trackedQuantity > quantity) throw new LoiNhapKho('REPORT_ITEM_STOCK_MISMATCH', 422, { sku });
        if (!quantity) continue;
        items.sort((a, b) => (a.itemId < b.itemId ? -1 : 1));
        rows.push({ sku, quantity, trackedQuantity, untrackedQuantity: quantity - trackedQuantity, items });
      }
      return { warehouseId, rows };
    },

    baoCaoGiaoDichKho(warehouseId, locSku, period, docDuocKho) {
      const stock = stockByWarehouse.get(dinhDanh(warehouseId));
      if (locSku !== undefined) dinhDanh(locSku);
      const rows = [];
      for (const [index, { postedAt, ...movement }] of (stock?.movements ?? []).entries()) {
        const { sku, receiptId } = movement;
        if (locSku !== undefined && sku !== locSku) continue;
        const hasPostingTime = Number.isFinite(postedAt);
        if (period) {
          if (!hasPostingTime) throw new LoiNhapKho('REPORT_POSTING_TIME_UNKNOWN', 422, { sku });
          if (postedAt < period.start || postedAt >= period.end) continue;
        }

        const type = nhomBienDong(warehouseId, movement);
        const row = { ...movement, sequence: index + 1, type, postedAt: hasPostingTime ? new Date(postedAt).toISOString() : null };
        if (type === 'transferIn' || type === 'transferOut') {
          const receipt = receipts.get(receiptId);
          const counterpart = type === 'transferOut' ? receipt.destinationWarehouseId : receipt.warehouseId;
          if (docDuocKho(counterpart)) row.counterpartyWarehouseId = counterpart;
        }
        rows.push(row);
      }
      return { warehouseId, rows };
    },

    baoCaoNhapXuatTon(warehouseId, locSku, period) {
      const stock = stockByWarehouse.get(dinhDanh(warehouseId));
      if (locSku !== undefined) dinhDanh(locSku);
      const totalsBySku = new Map();
      for (const movement of stock?.movements ?? []) {
        const { sku, quantity, postedAt } = movement;
        if (locSku !== undefined && locSku !== sku) continue;
        if (period) {
          if (!Number.isFinite(postedAt)) throw new LoiNhapKho('REPORT_POSTING_TIME_UNKNOWN', 422, { sku });
          if (postedAt >= period.end) continue;
        }
        if (!totalsBySku.has(sku)) {
          totalsBySku.set(sku, { opening: 0n, inbound: 0n, outbound: 0n, transferIn: 0n, transferOut: 0n, adjustment: 0n, closing: 0n });
        }
        const totals = totalsBySku.get(sku);
        const delta = BigInt(quantity);
        totals.closing += delta;
        if (period && postedAt < period.start) {
          totals.opening += delta;
          continue;
        }
        const group = nhomBienDong(warehouseId, movement);
        // Opening stock imported during the period is a positive stock adjustment.
        const field = period && group === 'opening' ? 'adjustment' : group;
        const direction = field === 'outbound' || field === 'transferOut' ? -1n : 1n;
        totals[field] += delta * direction;
      }
      const rows = [...totalsBySku.keys()].sort().map(sku => {
        const row = { sku };
        for (const [field, exact] of Object.entries(totalsBySku.get(sku))) {
          const quantity = Number(exact);
          if (!Number.isSafeInteger(quantity)) {
            throw new LoiNhapKho('REPORT_QUANTITY_OVERFLOW', 422, { sku, field });
          }
          row[field] = quantity;
        }
        return row;
      });
      return { warehouseId, rows };
    },

    danhSachKhoCoSo() { return [...stockByWarehouse.keys()]; },
  };
}
