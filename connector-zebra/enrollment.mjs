import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { danhSachZt411Usb } from '../poc/zt411-usb.mjs';
import { enrollmentOrigin, hoanTatGhep, hoiTaiBan, xacNhanTaiBan } from '../poc/site-device-setup.mjs';
import { timMayInZebra } from './discovery.mjs';
import { nhanDangZebraTcp, zebraPrinter } from './printer.mjs';

const exec = promisify(execFile);

async function mayInWindowsUsb() {
  const script = "Get-PnpDevice -PresentOnly | Where-Object InstanceId -like 'USB\\VID_0A5F*' | Select-Object -ExpandProperty InstanceId";
  const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 8000 });
  return stdout.split(/\r?\n/).flatMap(line => {
    const match = /^USB\\VID_0A5F&PID_[0-9a-f]+\\([a-z0-9]{1,64})$/i.exec(line.trim());
    return match ? [match[1].toUpperCase()] : [];
  });
}

async function verify(serial, transport) {
  const status = await zebraPrinter(serial, transport).docTrangThai();
  if (status.rfidStatus !== 'RFID OK') throw Error('Máy in chưa báo RFID OK. Kiểm tra chức năng mã hóa tem RFID.');
  return { serial, transport };
}

async function detect() {
  let usb = [];
  try { usb = process.platform === 'darwin' ? danhSachZt411Usb().map(item => item.serial) : await mayInWindowsUsb(); }
  catch { /* Continue with the Network path when USB enumeration is unavailable. */ }
  const present = await Promise.allSettled([...new Set(usb)].map(serial => verify(serial, { type: 'usb' })));
  const matches = present.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) throw Error('Có nhiều máy ZT411R dùng USB. Chỉ cắm máy cần ghép rồi chạy lại.');
  const network = await Promise.allSettled((await timMayInZebra()).map(async host =>
    verify(await nhanDangZebraTcp(host), { type: 'tcp', host, port: 9100 })));
  const printers = network.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
  if (printers.length === 1) return printers[0];
  const host = await hoiTaiBan('Nhập địa chỉ IP của ZT411R cần ghép qua Ethernet.');
  return verify(await nhanDangZebraTcp(host), { type: 'tcp', host, port: 9100 });
}

export async function ghepZebraTaiBan(home, setup) {
  const { serial, transport } = await detect();
  await xacNhanTaiBan(`Đối chiếu serial ${serial} với nhãn của máy ZT411R RFID 203 dpi. Kho nhận: ${setup.warehouseId}.`);
  const assigned = await hoanTatGhep(home, setup, { hardwareId: serial, model: 'ZT411R', dpi: 203 });
  if (assigned.printerId !== serial) throw Error('Serial được cấp không khớp với máy in đã xác minh.');
  return { url: enrollmentOrigin, token: assigned.token, warehouseId: assigned.warehouseId, printerId: serial, transport };
}
