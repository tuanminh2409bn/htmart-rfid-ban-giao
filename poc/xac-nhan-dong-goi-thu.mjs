import { createHash, randomUUID } from 'node:crypto';
import { dinhDanh, LoiNhapKho, maEpc } from './nhap-kho.mjs';

const readLifetimeMs = 10 * 60_000;
const maxOpenReads = 128;

function phienBanPhieu(receipt) {
  return createHash('sha256').update(JSON.stringify(receipt)).digest('hex');
}

export function taoSoDongGoiThu(so, ghiNhatKy, { persistReads = false } = {}) {
  const reads = new Map();
  const byReadId = new Map();
  const confirmations = new Map();
  const handovers = new Map();

  function dungKho(receiptId, warehouseId) {
    const receipt = so.xemPhieu(receiptId);
    if (receipt.warehouseId !== dinhDanh(warehouseId)) throw new LoiNhapKho('FORBIDDEN', 403);
    return receipt;
  }

  function conHieuLuc(receipt, confirmation) {
    return Boolean(confirmation &&
      phienBanPhieu(receipt) === confirmation.record.receiptRevision &&
      so.kiemDongGoi(receipt.id, { epcs: confirmation.epcs }).ready);
  }

  function apDung({ kind, record, epcs }) {
    if (kind === 'read') {
      const now = Date.parse(record.at);
      for (const [id, read] of reads) if (read.expires <= now) reads.delete(id);
      if (reads.size >= maxOpenReads) reads.delete(reads.keys().next().value);
      reads.set(record.id, { ...record, epcs });
    } else if (kind === 'confirm') {
      const confirmation = { record, epcs };
      byReadId.set(record.id, confirmation);
      confirmations.set(record.receiptId, confirmation);
      reads.delete(record.id);
    } else if (kind === 'handover') {
      handovers.set(record.receiptId, record);
    } else {
      throw new Error('Sự kiện đóng gói không hợp lệ.');
    }
  }

  function ghi(event) {
    ghiNhatKy(event);
    apDung(event);
    return event.record;
  }

  return {
    apDung,
    xem(receiptId) {
      const receipt = so.xemPhieu(receiptId);
      const confirmation = confirmations.get(receiptId);
      const handover = handovers.get(receiptId) ?? null;
      return {
        receiptId,
        warehouseId: receipt.warehouseId,
        status: handover ? 'handed-over' : !confirmation ? 'unchecked' :
          conHieuLuc(receipt, confirmation) ? 'confirmed' : 'stale',
        confirmation: confirmation?.record ?? null,
        handover,
      };
    },
    doiChieu(receiptId, { warehouseId, epcs }, actorId, at) {
      const receipt = dungKho(receiptId, warehouseId);
      if (!Array.isArray(epcs)) throw new LoiNhapKho('INVALID_PACKING_EPCS', 400);
      const unique = [...new Set(epcs.map(maEpc))];
      const result = so.kiemDongGoi(receiptId, { epcs: unique });
      if (!result.ready) return { ...result, readId: null };
      const readId = randomUUID();
      const event = { kind: 'read', epcs: unique, record: {
        id: readId, receiptId, warehouseId, actorId, at,
        receiptRevision: phienBanPhieu(receipt), expires: Date.parse(at) + readLifetimeMs,
      } };
      if (persistReads) ghi(event);
      else apDung(event);
      return { ...result, readId };
    },
    xacNhan(receiptId, { warehouseId, readId }, actorId, at) {
      const receipt = dungKho(receiptId, warehouseId);
      dinhDanh(readId);
      const existing = byReadId.get(readId)?.record;
      const read = existing ?? reads.get(readId);
      if (!read || read.receiptId !== receiptId || read.warehouseId !== warehouseId || read.actorId !== actorId) {
        throw new LoiNhapKho('PACKING_RECHECK_REQUIRED', 409);
      }
      if (existing) return existing;
      if (handovers.has(receiptId)) throw new LoiNhapKho('PACKING_ALREADY_HANDED_OVER', 409);
      if (read.expires <= Date.parse(at) || read.receiptRevision !== phienBanPhieu(receipt)) {
        throw new LoiNhapKho('PACKING_RECHECK_REQUIRED', 409);
      }
      const result = so.kiemDongGoi(receiptId, { epcs: read.epcs });
      if (!result.ready) throw new LoiNhapKho('PACKING_RECHECK_REQUIRED', 409);
      const matched = result.lines.reduce((sum, line) => sum + line.matched, 0);
      return ghi({ kind: 'confirm', epcs: read.epcs, record: {
        id: readId, receiptId, warehouseId, actorId, at, readAt: read.at,
        receiptRevision: read.receiptRevision, matched,
      } });
    },
    banGiao(receiptId, { warehouseId, confirmationId }, actorId, at) {
      const receipt = dungKho(receiptId, warehouseId);
      dinhDanh(confirmationId);
      const handed = handovers.get(receiptId);
      if (handed) {
        if (handed.confirmationId === confirmationId) return handed;
        throw new LoiNhapKho('PACKING_ALREADY_HANDED_OVER', 409);
      }
      const confirmation = confirmations.get(receiptId);
      if (confirmation?.record.id !== confirmationId || !conHieuLuc(receipt, confirmation)) {
        throw new LoiNhapKho('PACKING_RECHECK_REQUIRED', 409);
      }
      return ghi({ kind: 'handover', record: { receiptId, warehouseId, confirmationId, actorId, at } });
    },
  };
}
