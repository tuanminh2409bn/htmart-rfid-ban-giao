import { oCsv } from './bao-cao-csv.mjs';
import { taoDiemKiemSoat } from './canh-bao-diem-kiem-soat.mjs';
import { dinhDanh, LoiNhapKho } from './nhap-kho.mjs';

const nguonMoPhong = 'simulation';

export function taoSoCanhBaoTem(traTem) {
  const pointsByWarehouse = new Map();
  const configurations = new Map();
  const acknowledgements = new Map();

  function tim(warehouseId, pointId) {
    const gate = pointsByWarehouse.get(warehouseId)?.get(dinhDanh(pointId));
    if (!gate) throw new LoiNhapKho('CONTROL_POINT_NOT_FOUND', 404);
    return gate;
  }

  return {
    tao(warehouseId, { pointId, readerId, zoneId, requestId }) {
      dinhDanh(warehouseId);
      dinhDanh(pointId);
      dinhDanh(readerId);
      dinhDanh(zoneId);
      const key = JSON.stringify([warehouseId, dinhDanh(requestId)]);
      const signature = JSON.stringify([pointId, readerId, zoneId]);
      const saved = configurations.get(key);
      if (saved) {
        if (saved.signature !== signature) throw new LoiNhapKho('IDEMPOTENCY_CONFLICT', 409);
        return saved.point;
      }
      const points = pointsByWarehouse.get(warehouseId) ?? new Map();
      if (points.has(pointId)) throw new LoiNhapKho('CONTROL_POINT_IN_USE', 409);
      const point = { pointId, readerId, zoneId, warehouseId, source: nguonMoPhong };
      points.set(pointId, taoDiemKiemSoat({ ...point, traTem, chiKiemTem: true }));
      pointsByWarehouse.set(warehouseId, points);
      configurations.set(key, { signature, point });
      return point;
    },

    nhan(warehouseId, { pointId, ...event }, receivedAt) {
      const gate = tim(warehouseId, pointId);
      if (typeof event.at !== 'string' || Date.parse(event.at) > Date.parse(receivedAt)) {
        throw new LoiNhapKho('INVALID_CONTROL_POINT_TIME', 400);
      }
      return { ...gate.nhan(event), source: nguonMoPhong };
    },

    xacNhan(warehouseId, body) {
      const gate = tim(warehouseId, body.pointId);
      const key = JSON.stringify([warehouseId, dinhDanh(body.requestId)]);
      const pointId = acknowledgements.get(key);
      if (pointId !== undefined && pointId !== body.pointId) throw new LoiNhapKho('IDEMPOTENCY_CONFLICT', 409);
      const result = gate.xacNhan(body);
      acknowledgements.set(key, body.pointId);
      return { ...result, source: nguonMoPhong };
    },

    lietKe(warehouseId, { status, period }) {
      const rows = [];
      for (const gate of pointsByWarehouse.get(warehouseId)?.values() ?? []) {
        const alerts = gate.lietKe(alert => {
          if (status && alert.status !== status) return false;
          if (!period) return true;
          const opened = Date.parse(alert.evidence.at);
          return opened >= period.start && opened < period.end;
        });
        for (const alert of alerts) rows.push({ ...alert, source: nguonMoPhong });
      }
      // Equal timestamps retain journal order within each point.
      return rows.sort((a, b) => b.evidence.at.localeCompare(a.evidence.at));
    },
  };
}

export function locBangChungCanhBaoTem(result, duocKho) {
  const evidence = result.evidence;
  if (!evidence || duocKho(evidence.itemWarehouseId)) return result;
  return { ...result, evidence: { ...evidence, itemId: null, sku: null, itemWarehouseId: null } };
}

export function xuatCsvCanhBaoTem(rows) {
  const header = ['warehouseId', 'pointId', 'alertId', 'source', 'status', 'reason', 'eventId', 'readerId', 'zoneId',
    'direction', 'epc', 'itemId', 'sku', 'tagStatus', 'itemWarehouseId', 'openedAt', 'acknowledgedAt', 'actorId', 'note'];
  const records = rows.map(({ id, source, status, reason, evidence, history }) => {
    const handled = history.find(entry => entry.type === 'acknowledged');
    const { warehouseId, pointId, eventId, readerId, zoneId, direction, epc, itemId, sku, tagStatus, itemWarehouseId, at } = evidence;
    return [warehouseId, pointId, id, source, status, reason, eventId, readerId, zoneId, direction, epc, itemId, sku,
      tagStatus, itemWarehouseId, at, handled?.at, handled?.actorId, handled?.note].map(oCsv).join(',');
  });
  return [header.join(','), ...records].join('\r\n') + '\r\n';
}
