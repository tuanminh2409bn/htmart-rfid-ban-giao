import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { dinhDanh, LoiNhapKho, maEpc, maVach } from './nhap-kho.mjs';
import { inMotTem, mauDevone, mauSo12, mayInXacNhanMotTem, taoTem } from './zt411-usb.mjs';

const replacementFields = ['replacesJobId', 'reason', 'oldLabelDisposition'];
const jobFields = ['id', 'itemId', 'sku', 'barcode', 'expectedEpc', 'templateId', 'printerId', 'warehouseId', ...replacementFields];

function boDemHopLe(status) {
  return status && typeof status === 'object' && !Array.isArray(status) &&
    [status.valid, status.void].every(value => Number.isSafeInteger(value) && value >= 0);
}

function kiemTraLyDo(reason, code) {
  if (typeof reason !== 'string' || !reason.length || reason.length > 256 ||
      reason.trim() !== reason || /[\x00-\x1f\x7f]/.test(reason)) {
    throw new LoiNhapKho(code, 400);
  }
}

export function mayInMoPhong(templateId = mauDevone) {
  const sample = JSON.parse(readFileSync(new URL('./zt411-test3-20261127.json', import.meta.url)));
  const status = { ...sample.printerBefore, bufferFull: false, partialFormat: false };
  return {
    id: 'ZT411R-SIM', templateId,
    inTem(job, truocKhiGui) {
      return inMotTem({
        trangThai: () => ({ ...status }),
        gui() {
          status.valid += 1;
          status.rfidStatus = sample.printerAfter.rfidStatus;
          status.relativeDarkness = sample.printerAfter.relativeDarkness;
        },
        khoiPhucDoDam(value) { status.relativeDarkness = value; },
      }, job, truocKhiGui);
    },
  };
}

export function taoWorkerInTem(so, mayIn, ghiBuoc, printTargets = [], localPrintWarehouse) {
  const jobs = new Map();
  const readbackRequests = new Map();
  const dispatches = new Map();
  const activeDispatches = new Map();

  function tim(id) {
    const job = jobs.get(dinhDanh(id));
    if (!job) throw new LoiNhapKho('PRINT_JOB_NOT_FOUND', 404);
    return job;
  }

  function ghiNhanThayTem(job) {
    const previous = tim(job.replacesJobId);
    if (previous.itemId !== job.itemId || previous.sku !== job.sku) {
      throw new LoiNhapKho('REPRINT_ITEM_MISMATCH', 409);
    }
    if (previous.replacedByJobId) throw new LoiNhapKho('PRINT_JOB_ALREADY_REPLACED', 409);
    if (previous.warehouseId !== job.warehouseId) throw new LoiNhapKho('PRINT_WAREHOUSE_MISMATCH', 409);
    if (!['not_sent', 'voided', 'needs_check', 'rejected', 'assigned'].includes(previous.status)) {
      throw new LoiNhapKho('INVALID_PRINT_JOB_STATUS', 409);
    }
    kiemTraLyDo(job.reason, 'INVALID_REPRINT_REASON');
    if (previous.status === 'not_sent') {
      if (job.oldLabelDisposition !== 'not_printed') throw new LoiNhapKho('OLD_LABEL_NOT_CONFIRMED', 409);
    } else if (job.oldLabelDisposition !== 'quarantined') {
      throw new LoiNhapKho('OLD_LABEL_NOT_QUARANTINED', 409);
    }
    so.giuChoTemThay(job.itemId, { barcode: job.barcode, epc: job.expectedEpc });
    previous.replacedByJobId = job.id;
  }

  function tao(body, phatLai) {
    const id = dinhDanh(body.id);
    const saved = jobs.get(id);
    if (Object.keys(body).some(key => !jobFields.includes(key))) throw new LoiNhapKho('INVALID_PRINT_JOB', 400);
    const job = { ...body, expectedEpc: maEpc(body.expectedEpc) };
    if (Object.hasOwn(body, 'warehouseId')) dinhDanh(job.warehouseId);
    if (saved) {
      if (jobFields.some(key => saved[key] !== job[key])) throw new LoiNhapKho('IDEMPOTENCY_CONFLICT', 409);
      return saved;
    }
    const target = job.warehouseId === localPrintWarehouse ? mayIn : printTargets.find(row =>
      row.warehouseId === job.warehouseId && row.printerId === job.printerId);
    if (!phatLai && !target) {
      if (job.warehouseId !== undefined) throw new LoiNhapKho('PRINTER_MISMATCH', 422);
      throw new LoiNhapKho('PRINT_DISABLED', 503);
    }
    if (![mauDevone, mauSo12].includes(job.templateId) || (!phatLai && job.templateId !== (target.templateId ?? mauDevone))) {
      throw new LoiNhapKho('UNKNOWN_LABEL_TEMPLATE', 422);
    }
    if (!phatLai && job.printerId !== (target.printerId ?? target.id)) throw new LoiNhapKho('PRINTER_MISMATCH', 422);
    try {
      taoTem(job.barcode, 20, job.expectedEpc, job.templateId);
    } catch {
      throw new LoiNhapKho('INVALID_LABEL_DATA', 422);
    }
    if (replacementFields.some(key => Object.hasOwn(body, key))) {
      const currentWarehouse = so.khoCuaItem(job.itemId);
      if (!phatLai && job.warehouseId && currentWarehouse && currentWarehouse !== job.warehouseId) {
        throw new LoiNhapKho('PRINT_WAREHOUSE_MISMATCH', 409);
      }
      ghiNhanThayTem(job);
    } else {
      so.giuChoTem({ id: job.itemId, sku: job.sku, barcode: job.barcode, epc: job.expectedEpc });
    }
    job.status = 'queued';
    jobs.set(id, job);
    return job;
  }

  function xacMinh(id, { requestId, deviceId, decoder, barcode, epcs }) {
    const job = tim(id);
    dinhDanh(requestId);
    if (deviceId !== 'TC22R' || decoder !== 'CODE128') throw new LoiNhapKho('INVALID_READBACK_SOURCE', 422);
    const readback = { requestId, deviceId, decoder, barcode: maVach(barcode) };
    if (!Array.isArray(epcs)) throw new LoiNhapKho('READBACK_EPCS_REQUIRED', 400);
    readback.epcs = [...new Set(epcs.map(maEpc))].sort();
    const key = `${id}:${requestId}`;
    const signature = JSON.stringify(readback);
    if (readbackRequests.has(key)) {
      if (readbackRequests.get(key) !== signature) throw new LoiNhapKho('IDEMPOTENCY_CONFLICT', 409);
      return job;
    }
    if (job.replacedByJobId || !['awaiting_readback', 'needs_check'].includes(job.status)) {
      throw new LoiNhapKho('INVALID_PRINT_JOB_STATUS', 409);
    }
    const matched = readback.barcode === job.barcode && readback.epcs.length === 1 && readback.epcs[0] === job.expectedEpc;
    if (matched) so.xacNhanTem(job.itemId);
    readbackRequests.set(key, signature);
    job.readback = readback;
    job.status = matched ? 'assigned' : 'needs_check';
    return job;
  }

  function tuChoi(id, { requestId, reason }) {
    const job = tim(id);
    dinhDanh(requestId);
    if (job.rejection?.requestId === requestId) {
      if (job.rejection.reason !== reason) throw new LoiNhapKho('IDEMPOTENCY_CONFLICT', 409);
      return job;
    }
    kiemTraLyDo(reason, 'INVALID_REJECTION_REASON');
    if (job.replacedByJobId || !['awaiting_readback', 'needs_check'].includes(job.status)) {
      throw new LoiNhapKho('INVALID_PRINT_JOB_STATUS', 409);
    }
    job.rejection = { requestId, reason };
    job.status = 'rejected';
    return job;
  }

  // These events are replayed from SQLite without calling the printer.
  function apDungBuoc({ id, status, intent, confirmation, error, printerAfter, dispatch, result }) {
    const job = tim(id);
    job.status = status;
    if (intent) job.intent = intent;
    if (confirmation) job.confirmation = confirmation;
    if (error) job.printError = error;
    if (printerAfter) job.printerAfter = printerAfter;
    if (dispatch) {
      job.dispatch = dispatch;
      dispatches.set(dispatch.id, job);
      activeDispatches.set(job.printerId, job);
    }
    if (result) {
      job.connectorResult = result;
      activeDispatches.delete(job.printerId);
    }
  }

  function luu(buoc) {
    ghiBuoc(buoc);
    apDungBuoc(buoc);
  }

  function khoiPhuc() {
    for (const job of jobs.values()) {
      if (job.status === 'sending') luu({ id: job.id, status: 'needs_check', error: 'INTERRUPTED_DURING_PRINT' });
    }
  }

  function dungDich(job, connector) {
    return job.warehouseId === connector.warehouseId && job.printerId === connector.printerId &&
      job.templateId === connector.templateId;
  }

  function nhanViec(connector, { dispatchId }, at) {
    dinhDanh(dispatchId);
    const previous = dispatches.get(dispatchId);
    if (previous && (!dungDich(previous, connector) || previous.dispatch.connectorId !== connector.id)) {
      throw new LoiNhapKho('FORBIDDEN_PRINT_CONNECTOR_SCOPE', 403);
    }
    if (!previous && activeDispatches.has(connector.printerId)) return { job: null, send: false };
    const job = previous ?? [...jobs.values()].find(row => row.status === 'queued' && dungDich(row, connector));
    if (!job) return { job: null, send: false };
    if (!previous) luu({ id: job.id, status: 'dispatching', dispatch: { id: dispatchId, connectorId: connector.id, at } });
    const { id, warehouseId, printerId, templateId, barcode, expectedEpc } = job;
    return { job: { id, warehouseId, printerId, templateId, barcode, expectedEpc }, send: !previous };
  }

  function nhanKetQua(connector, body) {
    const job = tim(body.jobId);
    const dispatchId = dinhDanh(body.dispatchId);
    if (!dungDich(job, connector) || job.dispatch?.connectorId !== connector.id || job.dispatch.id !== dispatchId) {
      throw new LoiNhapKho('FORBIDDEN_PRINT_CONNECTOR_SCOPE', 403);
    }
    const { outcome, before, after } = body;
    if (!['printed', 'voided', 'unknown', 'not_sent'].includes(outcome) ||
        (before && !boDemHopLe(before)) || (after && !boDemHopLe(after)) ||
        (outcome === 'printed' && (!before || !after || !mayInXacNhanMotTem(before, after))) ||
        (outcome === 'voided' && (!before || !after || after.void <= before.void))) {
      throw new LoiNhapKho('INVALID_PRINT_CONNECTOR_RESULT', 422);
    }
    const result = { outcome, ...(before ? { before } : {}), ...(after ? { after } : {}) };
    if (job.connectorResult) {
      // PostgreSQL jsonb can reorder nested keys on replay.
      if (!isDeepStrictEqual(job.connectorResult, result)) throw new LoiNhapKho('IDEMPOTENCY_CONFLICT', 409);
      return { jobId: job.id, dispatchId, outcome };
    }
    const status = { printed: 'awaiting_readback', voided: 'voided', unknown: 'needs_check', not_sent: 'not_sent' }[outcome];
    luu({ id: job.id, status, result });
    return { jobId: job.id, dispatchId, outcome };
  }

  async function xuLyHangDoi(conChay) {
    for (const job of jobs.values()) {
      if (!conChay()) return;
      if (job.status !== 'queued' || job.warehouseId !== localPrintWarehouse || !mayIn || job.printerId !== mayIn.id ||
          job.templateId !== (mayIn.templateId ?? mauDevone)) continue;
      const id = job.id;
      let confirmation;
      try {
        confirmation = await mayIn.inTem(job, intent => {
          // Commit the exact ZPL and counter baseline before releasing the USB write.
          luu({ id, status: 'sending', intent });
        });
      } catch (error) {
        const printerAfter = error.printerAfter;
        let status = job.status === 'sending' ? 'needs_check' : 'not_sent';
        if (printerAfter?.void > job.intent?.before.void) status = 'voided';
        luu({ id, status, error: error.message, printerAfter });
        continue;
      }
      luu({ id, status: 'awaiting_readback', confirmation });
    }
  }

  return { tao, tim, xacMinh, tuChoi, apDungBuoc, khoiPhuc, xuLyHangDoi, nhanViec, nhanKetQua };
}
