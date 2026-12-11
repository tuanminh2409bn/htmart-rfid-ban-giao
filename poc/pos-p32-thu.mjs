import { readFileSync } from 'node:fs';
import { moSoPos } from './pos-p32.mjs';

const [tepNhatKy, tepKichBan, ...extra] = process.argv.slice(2);
if (!tepNhatKy || extra.length) {
  process.stderr.write('Cách dùng: node poc/pos-p32-thu.mjs <sqlite-riêng> [kịch-bản-giả.json]\n');
  process.exitCode = 1;
} else {
  const file = tepKichBan ?? new URL('../tests/fixtures/pos-p32-mau.json', import.meta.url);
  try {
    const { source, storeId, freshnessMs, catalogLinks, saleLinks, events, at, selectedItems } =
      JSON.parse(readFileSync(file, 'utf8'));
    if (![catalogLinks, saleLinks, events, selectedItems].every(Array.isArray) || typeof at !== 'string') {
      throw new Error('Kịch bản P32 thiếu danh sách hoặc thời điểm tra cứu');
    }
    const pos = moSoPos({ source, storeId, freshnessMs, catalogLinks, saleLinks, tepNhatKy });
    try {
      const outcomes = events.map((event, index) => {
        try {
          const outcome = pos.nhan(event);
          return { eventId: event.eventId, outcome };
        } catch (error) {
          throw new Error(`Sự kiện số ${index + 1}: ${error.message}`, { cause: error });
        }
      });
      const catalog = catalogLinks.map(({ externalSkuId }) => ({ externalSkuId, ...pos.traDanhMuc(externalSkuId) }));
      const payments = selectedItems.map(itemId => ({ itemId, ...pos.traThanhToan(itemId, at) }));
      process.stdout.write(JSON.stringify({ source, storeId, at, outcomes, catalog, payments }, null, 2) + '\n');
    } finally {
      pos.dong();
    }
  } catch (error) {
    process.stderr.write(`P32: ${error.message}\n`);
    process.exitCode = 1;
  }
}
