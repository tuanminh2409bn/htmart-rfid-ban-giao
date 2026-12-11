import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { apiKetNoiIn, chayConnectorIn } from '../poc/ket-noi-in-kho.mjs';
import { kiemTraVatTu } from '../poc/zt411-usb.mjs';
import { zebraPrinter } from './printer.mjs';

export function docCauHinh(file, { checkOnly = false } = {}) {
  const { url, token, warehouseId, printerId, transport } =
    JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (typeof warehouseId !== 'string' || !warehouseId.trim()) throw new Error('Cần mã kho đã đăng ký.');
  if (!transport || !['usb', 'tcp'].includes(transport.type)) throw new Error('Chọn USB hoặc địa chỉ IP của Zebra.');
  if (!checkOnly) apiKetNoiIn(url, token);
  return { url, token, warehouseId, printerId, transport, journal: join(dirname(file), 'print-journal.sqlite') };
}

export async function kiemTraMayIn(printer) {
  return kiemTraVatTu(await printer.docTrangThai());
}

if (import.meta.main) {
  const [mode, file] = process.argv.slice(2);
  try {
    if (!['run', 'check'].includes(mode) || !file) throw new Error('Dùng run hoặc check với tệp cấu hình.');
    process.umask(0o077);
    const config = docCauHinh(file, { checkOnly: mode === 'check' });
    const printer = zebraPrinter(config.printerId, config.transport);
    if (mode === 'check') {
      console.log(JSON.stringify({ printer: printer.id, status: await kiemTraMayIn(printer) }, null, 2));
    } else {
      const logFile = join(dirname(file), 'connector.log');
      const log = data => appendFileSync(logFile, `${new Date().toISOString()} ${JSON.stringify(data)}\n`, { mode: 0o600 });
      log({ event: 'started', warehouse: config.warehouseId, printer: printer.id, transport: config.transport.type });
      try {
        await chayConnectorIn(config, printer, { baoKetQua: log, baoLoi: error => log({ error: error.message }) });
      } catch (error) {
        log({ event: 'stopped', error: error.message });
        throw error;
      }
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
