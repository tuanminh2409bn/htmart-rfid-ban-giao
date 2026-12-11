import { dinhDanh, LoiNhapKho, maEpc, maVach } from './nhap-kho.mjs';

const columns = ['type', 'sku', 'barcode', 'itemId', 'epc', 'quantity', 'name', 'unit', 'group'];
const rowTypes = new Map([
  ['sku', ['barcode', 'name', 'unit', 'group']],
  ['barcode', ['barcode']],
  ['item', ['barcode', 'itemId', 'epc']],
  ['opening', ['itemId', 'quantity']],
]);
const updateRowTypes = new Map([
  ['sku-update', ['name', 'unit', 'group']],
  ['barcode', rowTypes.get('barcode')],
]);

function docCsv(csv) {
  if (typeof csv !== 'string') throw new LoiNhapKho('CSV_REQUIRED', 400);
  const input = csv.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const records = [];
  let cells = [];
  let cell = '';
  let line = 1;
  let start = 1;
  let mode = 'unquoted';
  const invalid = () => new LoiNhapKho('INVALID_CSV', 400, { line: start });
  for (let i = 0; i < input.length; i++) {
    const current = input[i];
    if (mode === 'quoted') {
      if (current === '"' && input[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (current === '"') {
        mode = 'closed';
      } else {
        cell += current;
        if (current === '\n') line++;
      }
      continue;
    }
    if (current === ',' || current === '\n') {
      cells.push(cell);
      cell = '';
      mode = 'unquoted';
      if (current === '\n') {
        records.push({ line: start, cells });
        cells = [];
        start = ++line;
      }
    } else if (current === '"' && !cell && mode === 'unquoted') {
      mode = 'quoted';
    } else {
      if (mode === 'closed' || current === '"') throw invalid();
      cell += current;
    }
  }
  if (mode === 'quoted') throw invalid();
  if (cells.length || cell || mode === 'closed') records.push({ line: start, cells: [...cells, cell] });

  const header = records.shift();
  if (!header || header.cells.length !== columns.length || !columns.every((name, i) => name === header.cells[i])) {
    throw new LoiNhapKho('INVALID_CSV_HEADER', 400, { columns });
  }
  const rows = records.filter(({ cells }) => cells.length !== 1 || cells[0] !== '');
  if (!rows.length) throw new LoiNhapKho('CSV_ROWS_REQUIRED', 400);
  return rows.map(({ line, cells }) => cells.length === columns.length
    ? { line, values: Object.fromEntries(columns.map((name, i) => [name, cells[i]])) }
    : { line, error: { code: 'CSV_COLUMN_COUNT', details: { expected: columns.length, actual: cells.length } } });
}

function thongTin(value, field) {
  if ((!value && field !== 'group') || value.length > 128 || value.trim() !== value || /[\x00-\x1f\x7f]/.test(value)) {
    throw new LoiNhapKho('INVALID_CATALOG_FIELD', 400, { field });
  }
  return value;
}

function phanTich(rows, state, formatVersion) {
  const accepted = new Map();
  const errors = new Map();
  const skus = new Map();
  const skuUpdates = new Map();
  const barcodes = new Map();
  const items = new Map();
  const epcs = new Map();
  const countedItems = new Map();
  const openingKinds = new Map();
  function kiemTraTrung(staged, key, exists, code) {
    const first = staged.get(key);
    if (exists || first) throw new LoiNhapKho(code, 409, first ? { firstLine: first.line } : undefined);
  }
  function kiemTraDong({ values, line, previous }, fields) {
    const { type } = values;
    for (const field of columns.slice(2)) {
      if (values[field] && !fields.includes(field)) throw new LoiNhapKho('UNEXPECTED_CATALOG_FIELD', 400, { field });
    }
    const sku = dinhDanh(values.sku);
    if (type === 'sku-update') {
      const before = state.thongTinSku(sku);
      if (!before) throw new LoiNhapKho('UNKNOWN_SKU', 422);
      if (previous && previous.revision !== before.revision) {
        throw new LoiNhapKho('CATALOG_SKU_CHANGED', 409, { expectedRevision: previous.revision, currentRevision: before.revision });
      }
      kiemTraTrung(skuUpdates, sku, false, 'SKU_UPDATE_ALREADY_LISTED');
      const after = { revision: before.revision + 1 };
      for (const field of fields) after[field] = thongTin(values[field], field);
      skuUpdates.set(sku, { line });
      return { type, sku, before, after };
    }
    if (type === 'sku') {
      kiemTraTrung(skus, sku, state.coSku(sku), 'SKU_IN_USE');
    } else if (!skus.has(sku) && !state.coSku(sku)) {
      throw new LoiNhapKho('UNKNOWN_SKU', 422);
    }

    if (type !== 'opening') {
      const barcode = maVach(values.barcode);
      kiemTraTrung(barcodes, barcode, state.coBarcode(barcode), 'BARCODE_IN_USE');
      const entry = { type, sku, barcode };
      if (type === 'sku') {
        for (const field of ['name', 'unit', 'group']) entry[field] = thongTin(values[field], field);
        skus.set(sku, { line });
      }
      if (type === 'item') {
        const itemId = dinhDanh(values.itemId);
        const epc = maEpc(values.epc);
        kiemTraTrung(items, itemId, state.timItem(itemId), 'ITEM_IN_USE');
        kiemTraTrung(epcs, epc, state.coEpc(epc), 'EPC_IN_USE');
        items.set(itemId, { sku, line, daXacMinh: true });
        epcs.set(epc, { line });
        Object.assign(entry, { itemId, epc });
      }
      barcodes.set(barcode, { line });
      return entry;
    }

    const itemId = values.itemId ? dinhDanh(values.itemId) : undefined;
    const quantity = Number(values.quantity);
    if (!/^[0-9]+$/.test(values.quantity) || !Number.isSafeInteger(quantity) || quantity < 1 ||
        (itemId && quantity !== 1)) {
      throw new LoiNhapKho('INVALID_OPENING_QUANTITY', 400);
    }
    if (state.skuDaGhiSo.has(sku)) throw new LoiNhapKho('OPENING_WOULD_CHANGE_EXISTING_STOCK', 409);
    const prior = openingKinds.get(sku);
    if (prior && (!itemId || !prior.byItem)) {
      throw new LoiNhapKho('OPENING_SKU_ALREADY_LISTED', 409, { firstLine: prior.line });
    }
    if (itemId) {
      const item = items.get(itemId) ?? state.timItem(itemId);
      if (!item || item.sku !== sku) throw new LoiNhapKho('OPENING_ITEM_MISMATCH', 422);
      if (!item.daXacMinh || item.daCoLichSu) throw new LoiNhapKho('OPENING_ITEM_IN_USE', 409);
      kiemTraTrung(countedItems, itemId, false, 'OPENING_ITEM_ALREADY_LISTED');
      countedItems.set(itemId, { line });
    }
    if (!prior) openingKinds.set(sku, { byItem: Boolean(itemId), line });
    return { type, sku, quantity, itemId };
  }

  // Dependencies are checked before their consumers, while the preview keeps CSV row order.
  const types = formatVersion === 2 ? updateRowTypes : rowTypes;
  for (const [type, fields] of types) {
    for (const row of rows) {
      if (row.values?.type !== type) continue;
      try {
        accepted.set(row.line, { line: row.line, ...kiemTraDong(row, fields) });
      } catch (error) {
        if (!(error instanceof LoiNhapKho)) throw error;
        errors.set(row.line, { code: error.message, details: error.details });
      }
    }
  }
  return {
    rows: rows.map(row => {
      const change = accepted.get(row.line);
      if (change?.type === 'sku-update') return { ...row, previous: change.before };
      if (row.error || change) return row;
      return { ...row, error: errors.get(row.line) ?? { code: 'INVALID_CATALOG_ROW_TYPE' } };
    }),
    plan: [...accepted.values()],
  };
}

function xuatCsv(rows) {
  const quote = value => /[",\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
  return [columns, ...rows.map(row => columns.map(name => row.values[name]))]
    .map(record => record.map(quote).join(',')).join('\r\n') + '\r\n';
}

export function taoSoNhapDanhMuc(so) {
  const imports = new Map();
  const updateRequests = new Map();
  function tim(id) {
    const entry = imports.get(dinhDanh(id));
    if (!entry) throw new LoiNhapKho('CATALOG_IMPORT_NOT_FOUND', 404);
    return entry;
  }
  function xem({ id, warehouseId, rows, approval, formatVersion }) {
    return { id, warehouseId, status: approval ? 'approved' : 'preview', rows,
      ...(formatVersion === 2 ? { formatVersion } : {}), ...(approval ? { approval } : {}) };
  }

  return {
    tao({ id, warehouseId, csv, formatVersion = 1 }) {
      dinhDanh(id);
      dinhDanh(warehouseId);
      if (formatVersion !== 1 && formatVersion !== 2) throw new LoiNhapKho('INVALID_CATALOG_FORMAT_VERSION', 400);
      const saved = imports.get(id);
      if (saved) {
        if (saved.warehouseId !== warehouseId || saved.csv !== csv || saved.formatVersion !== formatVersion) {
          throw new LoiNhapKho('IDEMPOTENCY_CONFLICT', 409);
        }
        return xem(saved);
      }
      const { rows } = phanTich(docCsv(csv), so.trangThaiNhapDanhMuc(warehouseId), formatVersion);
      const entry = { id, warehouseId, csv, rows, formatVersion };
      imports.set(id, entry);
      return xem(entry);
    },
    kho(id) { return tim(id).warehouseId; },
    xem(id) { return xem(tim(id)); },
    lietKe(warehouseId) {
      dinhDanh(warehouseId);
      const matches = [...imports.values()].filter(entry => entry.warehouseId === warehouseId);
      return matches.reverse().map(({ id, rows, approval }) => ({
        id,
        status: approval ? 'approved' : 'preview',
        rowCount: rows.length,
        errorCount: rows.filter(row => row.error).length,
        approvedCount: approval?.lines.length ?? 0,
      }));
    },
    duyet(id, { requestId, lines, actorId, at }) {
      const entry = tim(id);
      dinhDanh(requestId);
      dinhDanh(actorId);
      if (!Array.isArray(lines) || !lines.length || !lines.every(Number.isSafeInteger)) {
        throw new LoiNhapKho('INVALID_IMPORT_SELECTION', 422);
      }
      const chosen = new Set(lines);
      const normalized = [...chosen].sort((a, b) => a - b);
      const isUpdate = entry.formatVersion === 2;
      const previousBatch = isUpdate ? updateRequests.get(requestId) : undefined;
      if (previousBatch && previousBatch !== id) throw new LoiNhapKho('IDEMPOTENCY_CONFLICT', 409);
      if (entry.approval) {
        if (entry.approval.requestId !== requestId) throw new LoiNhapKho('CATALOG_IMPORT_ALREADY_APPROVED', 409);
        if (entry.approval.actorId !== actorId || JSON.stringify(entry.approval.lines) !== JSON.stringify(normalized)) {
          throw new LoiNhapKho('IDEMPOTENCY_CONFLICT', 409);
        }
        return xem(entry);
      }
      const selected = entry.rows.filter(row => chosen.has(row.line));
      if (selected.length !== chosen.size || selected.some(row => row.error)) {
        throw new LoiNhapKho('INVALID_IMPORT_SELECTION', 422);
      }
      const { rows, plan } = phanTich(selected, so.trangThaiNhapDanhMuc(entry.warehouseId), entry.formatVersion);
      const errors = rows.filter(row => row.error).map(({ line, error }) => ({ line, ...error }));
      if (errors.length) throw new LoiNhapKho('CATALOG_IMPORT_CONFLICT', 409, { errors });

      so.ghiNhapDanhMuc(id, entry.warehouseId, plan, at);
      entry.approval = { requestId, actorId, at, lines: normalized, ...(isUpdate ? { catalogChanges: plan } : {}) };
      if (isUpdate) updateRequests.set(requestId, id);
      return xem(entry);
    },
    xuat(id) {
      const entry = tim(id);
      if (!entry.approval) throw new LoiNhapKho('CATALOG_IMPORT_NOT_APPROVED', 409);
      const lines = new Set(entry.approval.lines);
      return xuatCsv(entry.rows.filter(row => lines.has(row.line)));
    },
  };
}
