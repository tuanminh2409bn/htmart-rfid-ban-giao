import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';

export const enrollmentOrigin = 'https://htmart-rfid.web.app/api/backend';
const secret = /^[A-Za-z0-9_-]{43}$/;

export async function docTepGhep(directory, kind) {
  let contents;
  try { contents = await readFile(join(directory, 'ghep-thiet-bi.json'), 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  const setup = JSON.parse(contents.replace(/^\uFEFF/, ''));
  if (setup.kind !== kind || typeof setup.code !== 'string' || !secret.test(setup.code) ||
      !(Date.parse(setup.expiresAt) > Date.now()) || !/^[A-Za-z0-9_-]{1,64}$/.test(setup.warehouseId ?? '')) {
    throw Error('Tệp ghép sai loại thiết bị hoặc đã hết hạn. Tạo mã mới trên web kho.');
  }
  return setup;
}

export async function hoiTaiBan(message) {
  if (!process.stdin.isTTY) throw Error('Mở bộ cài trong cửa sổ Terminal để xác nhận thiết bị đã kết nối.');
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await terminal.question(message + ' ')).trim(); }
  finally { terminal.close(); }
}

export async function xacNhanTaiBan(message) {
  if ((await hoiTaiBan(message + ' Gõ OK để ghép, hoặc nhấn Enter để dừng.')).toUpperCase() !== 'OK') {
    throw Error('Chưa xác nhận thiết bị tại bàn.');
  }
}

export async function hoanTatGhep(directory, setup, descriptor, request = fetch) {
  if (!/^[A-Za-z0-9]{1,64}$/.test(descriptor.hardwareId)) throw Error('Thiếu định danh phần cứng hợp lệ.');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, `.receipt-${descriptor.hardwareId.toLowerCase()}`);
  try { await writeFile(path, randomBytes(32).toString('base64url'), { mode: 0o600, flag: 'wx' }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const credential = await readFile(path, 'utf8');
  if (!secret.test(credential)) throw Error('Tệp thông tin ghép cục bộ không hợp lệ.');
  const response = await request(enrollmentOrigin + '/device-enrollment/redeem', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(12_000),
    body: JSON.stringify({ ...descriptor, code: setup.code, credential }) });
  const result = await response.json();
  if (!response.ok) {
    if (result.code === 'SITE_DEVICE_ALREADY_REGISTERED') throw Error('Thiết bị đã được đăng ký. Đối chiếu thiết bị và kho trong web quản trị.');
    if (result.code === 'INVALID_DEVICE_PAIRING') throw Error('Mã ghép đã dùng hoặc hết hạn. Tạo mã mới trên web kho.');
    throw Error(`Web kho chưa xác nhận ghép thiết bị (HTTP ${response.status}).`);
  }
  if (result.kind !== setup.kind || result.warehouseId !== setup.warehouseId) throw Error('Kết quả ghép không khớp thiết bị và kho đã chọn.');
  return result;
}
