import { oCsv } from './bao-cao-csv.mjs';

export function baoCaoChenhLechKiemKe(warehouseId, counts) {
  const sessions = counts.map(count => {
    const approval = count.approval;
    const adjustments = new Map(approval?.adjustments.map(({ itemId, ...locations }) => [itemId, locations]));
    function discrepancy(type, itemId, otherWarehouseId) {
      const adjustment = adjustments.get(itemId);
      return {
        type, itemId,
        ...(otherWarehouseId ? { otherWarehouseId } : {}),
        ...(adjustment ? { adjustment } : {}),
      };
    }
    return {
      countId: count.id, status: count.status,
      ...(approval ? { postedAt: approval.at } : {}),
      expectedCount: count.expectedCount, observedCount: count.observedCount, matchedCount: count.matched.length,
      rows: [
        ...count.missing.map(itemId => discrepancy('missing', itemId)),
        ...count.extra.map(itemId => discrepancy('extra', itemId)),
        ...count.misplaced.map(({ itemId, warehouseId }) => discrepancy('misplaced', itemId, warehouseId)),
        ...count.unknown.barcodes.map(code => ({ type: 'unknownBarcode', code })),
        ...count.unknown.epcs.map(code => ({ type: 'unknownEpc', code })),
      ],
    };
  });
  return { warehouseId, sessions };
}

export function xuatCsvChenhLechKiemKe({ warehouseId, sessions }) {
  const header = [
    'warehouseId', 'countId', 'status', 'postedAt', 'expectedCount', 'observedCount', 'matchedCount',
    'type', 'itemId', 'code', 'otherWarehouseId', 'adjusted', 'fromWarehouseId', 'toWarehouseId',
  ];
  const records = sessions.flatMap(({ countId, status, postedAt, expectedCount, observedCount, matchedCount, rows }) => {
    const summary = [warehouseId, countId, status, postedAt, expectedCount, observedCount, matchedCount];
    if (!rows.length) return [[...summary, '', '', '', '', '', '', '']];
    return rows.map(({ type, itemId, code, otherWarehouseId, adjustment }) => [
      ...summary, type, itemId, code, otherWarehouseId, Boolean(adjustment),
      adjustment?.fromWarehouseId, adjustment?.toWarehouseId,
    ]);
  });
  return [header, ...records].map(record => record.map(oCsv).join(',')).join('\r\n') + '\r\n';
}
