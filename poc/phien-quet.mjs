import { doiChieuTapEpc } from './doi-chieu-epc.mjs';
import { dinhDanh, LoiNhapKho, maEpc } from './nhap-kho.mjs';

function soNguyen(value, min, max, code) {
  if (!Number.isInteger(value) || value < min || value > max) throw new LoiNhapKho(code, 400);
  return value;
}

function chuanHoaBanGhi(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new LoiNhapKho('INVALID_OBSERVATION', 400);
  }
  const { runId, epc, readCount = 1, antenna, rssi } = value;
  const record = {
    runId: dinhDanh(runId),
    epc: maEpc(epc),
    readCount: soNguyen(readCount, 1, 65535, 'INVALID_READ_COUNT'),
  };
  if (antenna !== undefined) record.antenna = soNguyen(antenna, 1, 65535, 'INVALID_ANTENNA');
  if (rssi !== undefined) record.rssi = soNguyen(rssi, -128, 127, 'INVALID_RSSI');
  return record;
}

function anhPhien(session) {
  const observed = new Set();
  let totalReads = 0;
  let otherRunRecords = 0;
  const runs = Array.from(session.runs, ([runId, run]) => {
    for (const epc of run.observed) observed.add(epc);
    totalReads += run.totalReads;
    otherRunRecords += run.otherRunRecords;
    return {
      runId,
      otherRunRecords: run.otherRunRecords,
      comparison: doiChieuTapEpc(session.expected, run.observed, run.totalReads),
    };
  });
  return {
    id: session.id,
    deviceId: session.deviceId,
    ...(session.warehouseId ? { warehouseId: session.warehouseId } : {}),
    comparison: doiChieuTapEpc(session.expected, observed, totalReads),
    otherRunRecords,
    runs,
  };
}

function tomTatLichSu(session) {
  return {
    sessionId: session.id, warehouseId: session.warehouseId, deviceId: session.deviceId,
    totalReads: [...session.runs.values()].reduce((sum, run) => sum + run.totalReads, 0),
    epcCount: session.epcs.size,
  };
}

export function taoSoPhienQuet(khiKhopEpc, timThongTinTem) {
  const sessions = new Map();
  const assignedRuns = new Set();

  function timPhien(id) {
    const session = sessions.get(dinhDanh(id));
    if (!session) throw new LoiNhapKho('SCAN_SESSION_NOT_FOUND', 404);
    return session;
  }

  return {
    taoPhien({ id, deviceId, runIds, expectedEpcs, warehouseId }) {
      dinhDanh(id);
      dinhDanh(deviceId);
      if (warehouseId !== undefined) dinhDanh(warehouseId);
      if (!Array.isArray(runIds) || !runIds.length) throw new LoiNhapKho('SCAN_RUNS_REQUIRED', 400);
      if (!Array.isArray(expectedEpcs) || !expectedEpcs.length) throw new LoiNhapKho('EXPECTED_EPCS_REQUIRED', 400);
      const runIdsSet = new Set(runIds.map(dinhDanh));
      const expected = new Set(expectedEpcs.map(maEpc));
      if (runIdsSet.size !== runIds.length) throw new LoiNhapKho('DUPLICATE_SCAN_RUN', 400);
      if (expected.size !== expectedEpcs.length) throw new LoiNhapKho('DUPLICATE_EXPECTED_EPC', 400);
      const saved = sessions.get(id);
      if (saved) {
        const sameRuns = runIdsSet.size === saved.runs.size && runIds.every((runId) => saved.runs.has(runId));
        const sameExpected = expected.size === saved.expected.size && expected.isSubsetOf(saved.expected);
        if (deviceId !== saved.deviceId || warehouseId !== saved.warehouseId || !sameRuns || !sameExpected) {
          throw new LoiNhapKho('SCAN_SESSION_IN_USE', 409);
        }
        return anhPhien(saved);
      }
      const keys = runIds.map((runId) => `${deviceId}:${runId}`);
      if (keys.some((key) => assignedRuns.has(key))) throw new LoiNhapKho('SCAN_RUN_IN_USE', 409);

      const runs = new Map(runIds.map((runId) => [runId, { observed: new Set(), totalReads: 0, otherRunRecords: 0 }]));
      const session = { id, deviceId, warehouseId, expected, runs, batches: new Map(), epcs: new Map() };
      sessions.set(id, session);
      for (const key of keys) assignedRuns.add(key);
      return anhPhien(session);
    },

    xemPhien(id) {
      return anhPhien(timPhien(id));
    },

    kho(id) { return timPhien(id).warehouseId; },

    danhSachKhoCoPhien() {
      return [...new Set([...sessions.values()].map(session => session.warehouseId).filter(Boolean))];
    },

    lietKeLichSu(warehouseId, duocPhien) {
      return [...sessions.values()].filter(session => session.warehouseId === warehouseId && duocPhien(session.id))
        .map(tomTatLichSu);
    },

    xemLichSu(id, duocKho) {
      const session = timPhien(id);
      const rows = [...session.epcs.keys()].sort().map(epc => {
        const { readCount, item } = session.epcs.get(epc);
        const visible = item && duocKho(item.warehouseId) ? item : undefined;
        return {
          epc, itemId: visible?.itemId ?? null, sku: visible?.sku ?? null, productName: visible?.productName ?? null,
          status: session.expected.has(epc) ? 'matched' : 'unexpected', readCount,
        };
      });
      return { ...tomTatLichSu(session), rows };
    },

    epcChoPhieu(id) {
      const session = timPhien(id);
      const expected = [...session.expected];
      const runs = [...session.runs.values()];
      const matched = expected.filter((epc) => runs.some((run) => run.observed.has(epc)));
      return { sessionId: session.id, expected, matched };
    },

    nhanBanGhi(id, { deviceId, runId, requestId, observations }) {
      const session = timPhien(id);
      if (dinhDanh(deviceId) !== session.deviceId) throw new LoiNhapKho('SCAN_DEVICE_MISMATCH', 409);
      const run = session.runs.get(dinhDanh(runId));
      if (!run) throw new LoiNhapKho('SCAN_RUN_MISMATCH', 409);
      dinhDanh(requestId);
      if (!Array.isArray(observations)) throw new LoiNhapKho('OBSERVATIONS_REQUIRED', 400);
      const records = observations.map(chuanHoaBanGhi);
      const signature = JSON.stringify([runId, records]);
      const saved = session.batches.get(requestId);
      if (saved) {
        if (saved.signature !== signature) throw new LoiNhapKho('IDEMPOTENCY_CONFLICT', 409);
        return saved.result;
      }

      const accepted = records.filter((record) => record.runId === runId);
      for (const record of accepted) {
        if (!run.observed.has(record.epc) && session.expected.has(record.epc)) khiKhopEpc?.(id, record.epc);
        run.observed.add(record.epc);
        run.totalReads += record.readCount;
        let tag = session.epcs.get(record.epc);
        if (!tag) {
          // Replaying the journal rebuilds the association at the first accepted observation.
          tag = { readCount: 0, item: timThongTinTem?.(record.epc) };
          session.epcs.set(record.epc, tag);
        }
        tag.readCount += record.readCount;
      }
      const otherRunRecords = records.length - accepted.length;
      run.otherRunRecords += otherRunRecords;
      const result = { runId, acceptedRecords: accepted.length, otherRunRecords };
      session.batches.set(requestId, { signature, result });
      return result;
    },
  };
}
