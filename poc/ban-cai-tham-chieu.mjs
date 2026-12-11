import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { xacMinhQuanLy } from './f15-chinh-sach.mjs';
import { xacMinhTepGiayPhep } from './f15-kiem-giay-phep.mjs';
import { taoMayChuNhapKho } from './nhap-kho-http.mjs';
import { dauNhatKyCoTaiKhoan, ganSoCu, moNhatKy, saoLuuNhatKy } from './nhat-ky-nhap-kho.mjs';
import { taoSoTaiKhoan } from './tai-khoan.mjs';
import { moDiemTc22r } from './tc22r-thiet-bi.mjs';
import { mayInMoPhong } from './worker-in-tem.mjs';
import { mauDevone, mauSo12, mayInUsb } from './zt411-usb.mjs';

function mayInThamChieu() {
  const mode = process.env.HTMART_PRINTER_MODE || 'disabled';
  const serial = process.env.HTMART_ZT411R_SERIAL;
  const templateId = process.env.HTMART_LABEL_TEMPLATE || mauDevone;
  if (![mauDevone, mauSo12].includes(templateId)) throw new LoiBanCai('Mẫu máy in không hợp lệ.');
  if (mode === 'disabled' && !serial && !process.env.HTMART_LABEL_TEMPLATE) return null;
  if (mode === 'sim' && !serial) return mayInMoPhong(templateId);
  if (mode === 'usb' && serial && process.platform === 'darwin') {
    try {
      const printer = mayInUsb(serial, templateId);
      printer.kiemTraKetNoi();
      return printer;
    } catch { /* Report a configuration error without revealing serial or URI. */ }
  }
  throw new LoiBanCai('Cấu hình máy in không hợp lệ hoặc chưa tìm thấy đúng ZT411R USB.');
}

function maSo() {
  const id = process.env.HTMART_REFERENCE_ID;
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id ?? '')) {
    throw new LoiBanCai('Cần HTMART_REFERENCE_ID là UUID chữ thường của sổ.');
  }
  return id;
}

function chuanBiSo(command) {
  docTaiKhoan(duongDanCauHinh('HTMART_POC_ACCOUNTS'), 'HTMART_POC_ACCOUNTS');
  const tep = duongDanCauHinh('HTMART_POC_DB');
  if (process.env.HTMART_REFERENCE_ID) throw new LoiBanCai('Gỡ HTMART_REFERENCE_ID trước khi khởi tạo hoặc gắn sổ cũ.');
  const referenceId = randomUUID();
  if (command === 'bind-legacy') {
    try { ganSoCu(tep, referenceId); }
    catch { throw new LoiBanCai('Không thể gắn định danh. Cần sổ cũ có tài khoản, chưa gắn mã và đã dừng.'); }
  } else {
    const temp = mkdtempSync(join(dirname(tep), '.htmart-init-'));
    const draft = join(temp, 'new.sqlite');
    try {
      const journal = moNhatKy(draft, () => {});
      try { journal.ghi(dauNhatKyCoTaiKhoan, { referenceId }); }
      finally { journal.dong(); }
      linkSync(draft, tep);
    } catch {
      throw new LoiBanCai('Cần đường dẫn SQLite mới, ghi được và chưa tồn tại.');
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }
  return referenceId;
}

const host = '127.0.0.1';
const tenTepTaiKhoan = 'accounts.json';
const tenTepNhatKy = 'warehouse.sqlite';
class LoiBanCai extends Error {}

function duongDanCauHinh(key) {
  const value = process.env[key];
  if (!value?.trim() || value === ':memory:' || value.startsWith('file:')) {
    throw new LoiBanCai(`Cần ${key} trỏ đến một tệp lưu trên đĩa.`);
  }
  return resolve(value);
}

function docTaiKhoan(file, label) {
  try {
    if (!statSync(file).isFile()) throw new Error();
    const records = JSON.parse(readFileSync(file, 'utf8'));
    const taiKhoan = taoSoTaiKhoan(records);
    return { records, taiKhoan };
  } catch {
    throw new LoiBanCai(`Không đọc được ${label} hoặc cấu hình tài khoản không hợp lệ.`);
  }
}

function kiemGiayPhep(referenceId, tepNhatKy) {
  const customerId = process.env.HTMART_F15_CUSTOMER_ID;
  if (!customerId || !process.env.HTMART_F15_PUBLIC_KEY || !process.env.HTMART_F15_LICENSE) {
    throw new LoiBanCai('Cần HTMART_F15_CUSTOMER_ID, HTMART_F15_PUBLIC_KEY và HTMART_F15_LICENSE. [LICENSE_REQUIRED]');
  }
  const policy = process.env.HTMART_F15_POLICY;
  const state = process.env.HTMART_F15_POLICY_STATE;
  if (Boolean(policy) !== Boolean(state)) {
    throw new LoiBanCai('Cần khai báo cả HTMART_F15_POLICY và HTMART_F15_POLICY_STATE. [POLICY_REQUIRED]');
  }
  let result;
  try {
    const rootPath = duongDanCauHinh('HTMART_F15_PUBLIC_KEY');
    const licensePath = duongDanCauHinh('HTMART_F15_LICENSE');
    if (policy) {
      const statePath = duongDanCauHinh('HTMART_F15_POLICY_STATE');
      const policyPath = duongDanCauHinh('HTMART_F15_POLICY');
      if ([tepNhatKy, rootPath, licensePath, policyPath].includes(statePath)) throw new Error();
      result = xacMinhQuanLy({ installationId: referenceId, customerId, rootPath, licensePath, policyPath, statePath });
    } else {
      result = xacMinhTepGiayPhep(referenceId, rootPath, licensePath);
    }
  } catch {
    throw new LoiBanCai('Không đọc được cấu hình F15 hoặc không mở được trạng thái chính sách. [INPUT_ERROR]');
  }
  if (result.status === 'rejected') throw new LoiBanCai(`Giấy phép F15 bị từ chối. [${result.code}]`);
  if (result.license.customerId !== customerId) {
    throw new LoiBanCai('Giấy phép F15 thuộc khách hàng khác. [WRONG_CUSTOMER]');
  }
}

async function khoiDong() {
  const accounts = duongDanCauHinh('HTMART_POC_ACCOUNTS');
  const tepNhatKy = duongDanCauHinh('HTMART_POC_DB');
  const portText = process.env.HTMART_REFERENCE_PORT ?? '3030';
  if (!/^\d{1,5}$/.test(portText) || Number(portText) > 65535) {
    throw new LoiBanCai('HTMART_REFERENCE_PORT phải là cổng từ 0 đến 65535.');
  }
  const { taiKhoan } = docTaiKhoan(accounts, 'HTMART_POC_ACCOUNTS');
  const referenceId = maSo();
  kiemGiayPhep(referenceId, tepNhatKy);
  let thietBiTc22r;
  if (process.env.HTMART_TC22R_TLS_CONFIG) {
    try {
      thietBiTc22r = moDiemTc22r(duongDanCauHinh('HTMART_TC22R_TLS_CONFIG'));
    } catch {
      throw new LoiBanCai('Không mở được HTTPS TC22R từ HTMART_TC22R_TLS_CONFIG.');
    }
  }
  const mayIn = mayInThamChieu();
  const localPrintWarehouse = process.env.HTMART_PRINTER_WAREHOUSE_ID || undefined;
  if (localPrintWarehouse && (!mayIn || !taiKhoan.danhSachKho().includes(localPrintWarehouse))) {
    throw new LoiBanCai('HTMART_PRINTER_WAREHOUSE_ID cần máy in được bật và kho có trong cấu hình tài khoản.');
  }
  const printTargets = localPrintWarehouse ?
    [{ warehouseId: localPrintWarehouse, printerId: mayIn.id, templateId: mayIn.templateId }] : [];
  let server;
  try {
    server = taoMayChuNhapKho({ tepNhatKy, referenceId, mayIn, taiKhoan, thietBiTc22r, printTargets, localPrintWarehouse,
      p33Simulation: process.env.HTMART_P33_SIMULATION === '1',
      packingTrial: process.env.HTMART_PACKING_TRIAL === '1' && process.env.NODE_ENV !== 'production' });
  } catch {
    throw new LoiBanCai('Không mở được SQLite. Kiểm tra HTMART_POC_DB, HTMART_REFERENCE_ID và tình trạng sổ.');
  }
  const listening = once(server, 'listening');
  server.listen(Number(portText), host);
  try {
    await listening;
    if (thietBiTc22r) {
      const ready = once(thietBiTc22r.server, 'listening');
      thietBiTc22r.server.listen(thietBiTc22r.port, thietBiTc22r.host);
      await ready;
    }
  } catch (error) {
    server.close();
    if (error.code === 'EADDRINUSE') throw new LoiBanCai('Cổng backend hoặc HTTPS TC22R đang được sử dụng.');
    throw error;
  }
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      // Complete in-flight scans before the HTTP listener closes the shared journal.
      if (thietBiTc22r) thietBiTc22r.server.close(() => server.close());
      else server.close();
    });
  }
  console.log(`HTMart RFID bản tham chiếu đang chạy tại http://${host}:${server.address().port}`);
  if (thietBiTc22r) {
    console.log(`HTTPS TC22R đang nghe tại https://${thietBiTc22r.host}:${thietBiTc22r.server.address().port}`);
  }
}

function taoBanSao(tepTaiKhoan, nhatKy, thuMucDich, referenceId) {
  const { records } = docTaiKhoan(tepTaiKhoan, tenTepTaiKhoan);
  // The backup carries only fields consumed by the existing account store.
  const accounts = records.map(({ id, role, warehouseIds, passwordHash: { algorithm, salt, hash } }) => ({
    id, role, warehouseIds, passwordHash: { algorithm, salt, hash },
  }));
  const dir = resolve(thuMucDich);
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if (error.code === 'EEXIST') throw new LoiBanCai('Thư mục đích đã tồn tại. Hãy chọn một thư mục mới.');
    throw new LoiBanCai('Không tạo được thư mục đích. Kiểm tra thư mục cha và quyền ghi.');
  }
  const db = join(dir, tenTepNhatKy);
  const accountFile = join(dir, tenTepTaiKhoan);
  try {
    if (!statSync(nhatKy).isFile()) throw new Error('SQLite phải là tệp.');
    saoLuuNhatKy(nhatKy, db, referenceId);
    writeFileSync(accountFile, JSON.stringify(accounts, null, 2) + '\n', { flag: 'wx', mode: 0o600, flush: true });
  } catch (error) {
    for (const file of [accountFile, db]) rmSync(file, { force: true });
    rmdirSync(dir);
    if (error.errcode === 5 || error.errcode === 6) {
      throw new LoiBanCai('SQLite đang được sử dụng. Dừng backend nguồn rồi thử lại.');
    }
    throw new LoiBanCai('Không tạo được bản sao. Kiểm tra SQLite có tài khoản, tính toàn vẹn và quyền đọc/ghi.');
  }
}

if (import.meta.main) {
  process.umask(0o077);
  const [command, ...args] = process.argv.slice(2);
  try {
    if (['init', 'bind-legacy'].includes(command) && !args.length) {
      console.log(chuanBiSo(command));
    } else if (command === 'start' && args.length === 0) {
      await khoiDong();
    } else if (command === 'backup' && args.length === 1 && args[0].trim()) {
      taoBanSao(duongDanCauHinh('HTMART_POC_ACCOUNTS'), duongDanCauHinh('HTMART_POC_DB'), args[0], maSo());
      console.log('Đã sao lưu SQLite và cấu hình tài khoản.');
    } else if (command === 'restore' && args.length === 2 && args.every(arg => arg.trim())) {
      taoBanSao(join(args[0], tenTepTaiKhoan), join(args[0], tenTepNhatKy), args[1], process.env.HTMART_REFERENCE_ID ? maSo() : undefined);
      console.log('Đã phục hồi vào thư mục mới.');
    } else {
      throw new LoiBanCai('Dùng init, bind-legacy, start, backup <thư-mục-mới> hoặc restore <bản-sao> <thư-mục-mới>.');
    }
  } catch (error) {
    console.error(error instanceof LoiBanCai ? error.message : 'Lỗi vận hành bản cài tham chiếu.');
    process.exitCode = 1;
  }
}
