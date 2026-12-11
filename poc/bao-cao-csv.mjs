export function oCsv(value) {
  if (typeof value === 'number') return String(value);
  const raw = String(value ?? '');
  // Keep spreadsheet imports from interpreting untrusted text as a formula.
  const text = /^[=+\-@＝＋－＠]/u.test(raw.trimStart()) ? "'" + raw : raw;
  return /[",;\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

export function xuatCsvGiaoDichKho({ warehouseId, rows }) {
  const fields = [
    'sequence', 'postedAt', 'type', 'sku', 'quantity', 'catalogImportId', 'receiptId',
    'inventoryCountId', 'itemId', 'reversalRequestId', 'counterpartyWarehouseId',
  ];
  const header = ['warehouseId', ...fields].join(',');
  const records = rows.map(row => [warehouseId, ...fields.map(field => row[field])].map(oCsv).join(','));
  return [header, ...records].join('\r\n') + '\r\n';
}

export function xuatCsvTonTheoCaThe({ warehouseId, rows }) {
  const records = ['warehouseId,sku,rowType,quantity,itemId,barcode,epc,tagStatus'];
  for (const { sku, items, untrackedQuantity } of rows) {
    for (const { itemId, barcode, epc, tagStatus } of items) {
      records.push([warehouseId, sku, 'item', 1, itemId, barcode, epc, tagStatus].map(oCsv).join(','));
    }
    if (untrackedQuantity > 0) {
      records.push([warehouseId, sku, 'quantityOnly', untrackedQuantity, '', '', '', ''].map(oCsv).join(','));
    }
  }
  return records.join('\r\n') + '\r\n';
}
