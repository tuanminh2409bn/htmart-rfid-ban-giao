import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { taoDiemKiemSoat } from './canh-bao-diem-kiem-soat.mjs';
import { taoSoNhapKho } from './nhap-kho.mjs';
import { moSoPos } from './pos-p32.mjs';

const mauPos = new URL('../tests/fixtures/pos-p32-mau.json', import.meta.url);
const mauP33 = new URL('../tests/fixtures/p33-mau.json', import.meta.url);

function chayKichBan({ point, sku, items, pendingTag, receiptId, steps }, posFixture) {
  const kho = taoSoNhapKho();
  const { warehouseId, readerId, zoneId } = point;
  kho.taoSku(sku);
  for (const item of items) kho.taoItem(item);
  kho.giuChoTem(pendingTag);
  kho.taoPhieu({
    id: receiptId, warehouseId, lines: [{ sku: sku.sku, quantity: items.length, itemIds: items.map(item => item.id) }],
  });
  for (const { id, barcode } of items) kho.quet(receiptId, { requestId: id, barcode });
  kho.guiDuyet(receiptId);
  kho.chot(receiptId, { requestId: 'CHOT-P33-MAU' });
  const before = kho.xemTon(warehouseId);

  const { source, storeId, freshnessMs, catalogLinks, saleLinks, events } = posFixture;
  const pos = moSoPos({ source, storeId, freshnessMs, catalogLinks, saleLinks });
  try {
    const inbox = new Map(events.map(event => [event.eventId, event]));
    const gate = taoDiemKiemSoat({ ...point, traTem: kho.traTrangThaiTem, traThanhToan: pos.traThanhToan });
    const decisions = [];
    const decisionsByEvent = new Map();
    const posReceipts = [];
    for (const [index, step] of steps.entries()) {
      try {
        if (step.posEventId) {
          const event = inbox.get(step.posEventId);
          if (!event) throw new Error('Thiếu sự kiện POS mẫu');
          posReceipts.push({ eventId: event.eventId, outcome: pos.nhan(event) });
        } else if (step.read) {
          const decision = gate.nhan({ readerId, zoneId, direction: 'exit', ...step.read });
          decisions.push(decision);
          decisionsByEvent.set(decision.eventId, decision);
        } else if (step.acknowledge) {
          const { readEventId, ...command } = step.acknowledge;
          gate.xacNhan({ ...command, alertId: decisionsByEvent.get(readEventId)?.alertId });
        } else {
          throw new Error('Cần một lượt đọc, sự kiện POS hoặc xác nhận xử lý');
        }
      } catch (error) {
        throw new Error(`Bước số ${index + 1}: ${error.message}`, { cause: error });
      }
    }
    const stock = kho.xemTon(warehouseId);
    if (!isDeepStrictEqual(stock, before)) throw new Error('Sổ kho thay đổi ngoài phiếu nhập mẫu');
    return { point, posReceipts, decisions, alerts: gate.lietKe(), stock };
  } finally {
    pos.dong();
  }
}

try {
  const [scenario, ...extra] = process.argv.slice(2);
  if (extra.length) throw new Error('Cách dùng: node poc/p33-thu.mjs [kịch-bản-giả.json]');
  const input = JSON.parse(readFileSync(scenario ?? mauP33, 'utf8'));
  const posFixture = JSON.parse(readFileSync(mauPos, 'utf8'));
  process.stdout.write(JSON.stringify(chayKichBan(input, posFixture), null, 2) + '\n');
} catch (error) {
  process.stderr.write(`P33: ${error.message}\n`);
  process.exitCode = 1;
}
