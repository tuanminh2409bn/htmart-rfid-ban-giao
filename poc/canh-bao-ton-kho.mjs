import { dinhDanh, LoiNhapKho } from './nhap-kho.mjs';

export function taoSoCanhBaoTonKho() {
  const khoTon = new Map();

  function anhCanhBao(alert) {
    return { ...alert, history: alert.history.map(event => ({ ...event })) };
  }

  function kiemTraYeuCau(kho, requestId, fields) {
    dinhDanh(requestId);
    const signature = JSON.stringify(fields);
    const saved = kho?.requests.get(requestId);
    if (saved && saved.signature !== signature) throw new LoiNhapKho('IDEMPOTENCY_CONFLICT', 409);
    return { signature, saved };
  }

  function doiChieu(kho, rule, at, actorId) {
    const { sku, quantity, threshold } = rule;
    const active = kho.activeBySku.get(sku);
    const event = { at, quantity, threshold, ...(actorId ? { actorId } : {}) };
    if (active) {
      const changedThreshold = active.threshold !== threshold;
      Object.assign(active, { quantity, threshold });
      if (quantity > threshold) {
        active.status = 'recovered';
        active.history.push({ type: 'recovered', ...event });
        kho.activeBySku.delete(sku);
      } else if (changedThreshold) {
        active.history.push({ type: 'thresholdChanged', ...event });
      }
    } else if (quantity <= threshold) {
      const id = `LOW-${kho.alerts.size + 1}`;
      const alert = { id, sku, quantity, threshold, status: 'open', history: [{ type: 'opened', ...event }] };
      kho.alerts.set(id, alert);
      kho.activeBySku.set(sku, alert);
    }
  }

  return {
    ghiNhanTon(warehouseId, finalBalances, at) {
      const kho = khoTon.get(warehouseId);
      if (!kho) return;
      for (const [sku, quantity] of finalBalances) {
        const rule = kho.rules.get(sku);
        if (!rule) continue;
        rule.quantity = quantity;
        doiChieu(kho, rule, at);
      }
    },

    datNguong(warehouseId, { sku, threshold, requestId, actorId, at }, quantity) {
      if (!Number.isSafeInteger(threshold) || threshold < 0) throw new LoiNhapKho('INVALID_STOCK_THRESHOLD', 400);
      let kho = khoTon.get(warehouseId);
      const { signature, saved } = kiemTraYeuCau(kho, requestId, ['rule', sku, threshold, actorId]);
      if (saved) return saved.result;
      if (!kho) {
        kho = { rules: new Map(), alerts: new Map(), activeBySku: new Map(), requests: new Map() };
        khoTon.set(warehouseId, kho);
      }
      const rule = { sku, threshold, quantity };
      kho.rules.set(sku, rule);
      doiChieu(kho, rule, at, actorId);
      const result = { warehouseId, sku, threshold };
      kho.requests.set(requestId, { signature, result });
      return result;
    },

    xacNhan(warehouseId, { alertId, requestId, note, actorId, at }) {
      const kho = khoTon.get(warehouseId);
      const alert = kho?.alerts.get(dinhDanh(alertId));
      if (!alert) throw new LoiNhapKho('STOCK_ALERT_NOT_FOUND', 404);
      if (typeof note !== 'string' || !note.length || note.length > 256 || note.trim() !== note || /[\x00-\x1f\x7f]/.test(note)) {
        throw new LoiNhapKho('INVALID_STOCK_ALERT_NOTE', 400);
      }
      const { signature, saved } = kiemTraYeuCau(kho, requestId, ['acknowledge', alertId, note, actorId]);
      if (saved) return anhCanhBao(alert);
      if (alert.status !== 'open') throw new LoiNhapKho('STOCK_ALERT_NOT_OPEN', 409);
      alert.status = 'acknowledged';
      alert.history.push({ type: 'acknowledged', at, actorId, note, quantity: alert.quantity, threshold: alert.threshold });
      kho.requests.set(requestId, { signature });
      return anhCanhBao(alert);
    },

    lietKe(warehouseId) {
      const kho = khoTon.get(warehouseId);
      return {
        warehouseId,
        rules: Array.from(kho?.rules.values() ?? [], rule => ({ ...rule })),
        alerts: Array.from(kho?.alerts.values() ?? [], anhCanhBao).reverse(),
      };
    },
  };
}
