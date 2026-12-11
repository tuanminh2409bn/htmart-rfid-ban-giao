import { isDeepStrictEqual } from 'node:util';
import { dinhDanh, LoiNhapKho, maEpc } from './nhap-kho.mjs';

function mocDoc(at) {
  if (typeof at !== 'string' || at.length !== 24) throw new LoiNhapKho('INVALID_CONTROL_POINT_TIME', 400);
  const stamp = Date.parse(at);
  if (!Number.isFinite(stamp) || new Date(stamp).toISOString() !== at) {
    throw new LoiNhapKho('INVALID_CONTROL_POINT_TIME', 400);
  }
  return stamp;
}

function lyDoTem(tag, warehouseId) {
  if (!tag) return 'unknownTag';
  if (tag.status === 'pendingVerification') return 'tagPendingVerification';
  if (tag.status === 'replaced') return 'tagReplaced';
  if (tag.status !== 'active') return 'tagNotActive';
  if (tag.warehouseId !== warehouseId) return 'tagWrongWarehouse';
}

export function taoDiemKiemSoat({ pointId, readerId, zoneId, warehouseId, repeatWindowMs = 5000, traTem, traThanhToan, chiKiemTem = false }) {
  dinhDanh(pointId);
  dinhDanh(readerId);
  dinhDanh(zoneId);
  dinhDanh(warehouseId);
  if (typeof traTem !== 'function' || (!chiKiemTem && typeof traThanhToan !== 'function')) {
    throw new LoiNhapKho('INVALID_CONTROL_POINT_LOOKUP', 400);
  }
  if (!Number.isSafeInteger(repeatWindowMs) || repeatWindowMs < 1) {
    throw new LoiNhapKho('INVALID_CONTROL_POINT_WINDOW', 400);
  }

  const reads = new Map();
  const lastByEpc = new Map();
  const alerts = new Map();
  const acknowledgements = new Map();

  function anhPos(itemId, at) {
    try {
      return traThanhToan(itemId, at);
    } catch (error) {
      if (!(error instanceof LoiNhapKho) || error.message !== 'POS_STORAGE_UNAVAILABLE') throw error;
      return { status: 'unknown', reason: 'unavailable', eventId: null, version: null, asOf: null };
    }
  }

  function trongVung(event, state) {
    const tag = traTem(event.epc);
    const tagReason = lyDoTem(tag, warehouseId);
    if (chiKiemTem && !tagReason && event.direction === 'exit') {
      state.recent = undefined;
      return { decision: 'ignored', reason: 'tagValid', alertId: null };
    }
    if (!tagReason && event.direction !== 'exit') {
      if (event.direction === 'entry' || state.recent?.key !== 'exit') state.recent = undefined;
      return {
        decision: 'ignored', reason: event.direction === 'entry' ? 'entry' : 'directionUnknown', alertId: null,
      };
    }

    const key = tagReason ?? 'exit';
    const previous = state.recent;
    if (previous?.key === key && state.stamp - previous.stamp < repeatWindowMs) {
      return { decision: 'ignored', reason: 'repeat', alertId: previous.alertId };
    }

    const pos = tagReason ? null : anhPos(tag.itemId, event.at);
    const evidence = {
      ...event, pointId, warehouseId, itemId: tag?.itemId ?? null, sku: tag?.sku ?? null, pos,
      ...(tagReason ? { tagStatus: tag?.status ?? null, itemWarehouseId: tag?.warehouseId ?? null } : {}),
    };
    let decision = 'alert';
    let reason = tagReason;
    if (!reason) {
      switch (pos.status) {
        case 'paid': decision = 'clear'; reason = 'paid'; break;
        case 'unpaid': reason = 'unpaid'; break;
        default: decision = 'review'; reason = 'paymentUnknown'; break;
      }
    }
    const alertId = decision === 'clear' ? null : `P33-${alerts.size + 1}`;
    if (alertId) {
      alerts.set(alertId, {
        id: alertId, kind: tagReason ? 'tag' : 'payment', decision, reason, evidence,
        status: 'open', history: [{ type: 'opened', at: event.at }],
      });
    }
    state.recent = { key, stamp: state.stamp, alertId };
    return { decision, reason, alertId, evidence };
  }

  return {
    nhan(body) {
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new LoiNhapKho('INVALID_CONTROL_POINT_EVENT', 400);
      }
      const { eventId, readerId: from, zoneId: zone, epc, direction, at } = body;
      if (dinhDanh(from) !== readerId) throw new LoiNhapKho('CONTROL_POINT_WRONG_READER', 403);
      if (!['entry', 'exit', 'unknown'].includes(direction)) {
        throw new LoiNhapKho('INVALID_CONTROL_POINT_DIRECTION', 400);
      }
      const stamp = mocDoc(at);
      const event = { eventId: dinhDanh(eventId), readerId: from, zoneId: dinhDanh(zone), epc: maEpc(epc), direction, at };
      const saved = reads.get(eventId);
      if (saved) {
        if (!isDeepStrictEqual(saved.event, event)) throw new LoiNhapKho('IDEMPOTENCY_CONFLICT', 409);
        return structuredClone(saved.result);
      }
      let outcome;
      if (zone !== zoneId) {
        outcome = { decision: 'ignored', reason: 'outsideZone', alertId: null };
      } else {
        const previous = lastByEpc.get(event.epc);
        if (previous && stamp <= previous.stamp) {
          outcome = { decision: 'ignored', reason: 'outOfOrder', alertId: null };
        } else {
          const state = { stamp, recent: previous?.recent };
          outcome = trongVung(event, state);
          lastByEpc.set(event.epc, state);
        }
      }
      const result = { eventId, ...outcome };
      reads.set(eventId, { event, result });
      return structuredClone(result);
    },

    xacNhan({ alertId, requestId, actorId, note, at }) {
      const alert = alerts.get(dinhDanh(alertId));
      if (!alert) throw new LoiNhapKho('CONTROL_POINT_ALERT_NOT_FOUND', 404);
      dinhDanh(requestId);
      dinhDanh(actorId);
      if (typeof note !== 'string' || !note.length || note.length > 256 || note.trim() !== note ||
          /[\x00-\x1f\x7f]/.test(note)) {
        throw new LoiNhapKho('INVALID_CONTROL_POINT_NOTE', 400);
      }
      const signature = JSON.stringify([alertId, actorId, note]);
      const saved = acknowledgements.get(requestId);
      if (saved) {
        if (saved !== signature) throw new LoiNhapKho('IDEMPOTENCY_CONFLICT', 409);
        return structuredClone(alert);
      }
      if (mocDoc(at) < Date.parse(alert.evidence.at)) throw new LoiNhapKho('INVALID_CONTROL_POINT_TIME', 400);
      if (alert.status !== 'open') throw new LoiNhapKho('CONTROL_POINT_ALERT_NOT_OPEN', 409);
      alert.status = 'acknowledged';
      alert.history.push({ type: 'acknowledged', at, actorId, note });
      acknowledgements.set(requestId, signature);
      return structuredClone(alert);
    },

    lietKe(match = () => true) {
      const rows = [];
      for (const alert of alerts.values()) if (match(alert)) rows.push(structuredClone(alert));
      return rows;
    },
  };
}
