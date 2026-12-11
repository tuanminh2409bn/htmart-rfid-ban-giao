import { execFileSync, spawn } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { access, appendFile, chmod, copyFile, cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { danhSachLuot, dinhDanhMacFx9600, fx9600UsbHost, ketNoiFx9600, thamSoMangFx9600, trangThaiDauDoc } from '../poc/fx9600-llrp.mjs';
import { taoBanDongGoiThu } from '../poc/kiem-dong-goi-web.mjs';
import { docTepGhep } from '../poc/site-device-setup.mjs';
import { ghepFx9600TaiBan } from './enrollment.mjs';

const windows = process.platform === 'win32';
const home = homedir();
const app = fileURLToPath(new URL('../', import.meta.url));
const label = 'vn.devone.htmart.fx9600-connector';
const web = 'https://htmart-rfid.web.app';
const origin = `${web}/api/backend`;
const port = 3492;
const directoryName = 'FX9600 Connector';
const installDir = windows
  ? join(process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'HTMart RFID', directoryName)
  : join(home, 'Library', 'Application Support', 'HTMart RFID', directoryName);
const packageFile = join(dirname(app), 'fx9600-kich-hoat.json');
const defaultConfig = join(installDir, 'connector.json');
const pidFile = join(installDir, 'connector.pid');
const logFile = join(installDir, 'connector.log');
const program = join(installDir, 'program');
const node = join(program, windows ? 'node.exe' : 'node');
const entry = join(program, 'app', 'connector-fx9600', 'setup.mjs');
const tenantPattern = /^[a-z][a-z0-9-]{1,31}$/;
const warehousePattern = /^[A-Za-z0-9_-]{1,64}$/;
const dnsName = /^(?=.{1,253}$)[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*(?:\.[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)*$/;

async function exists(file) {
  try { await access(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

export async function docCauHinh(file) {
  const contents = await readFile(file, 'utf8');
  let config;
  try { config = JSON.parse(contents.replace(/^\uFEFF/, '')); }
  catch { throw Error('Tệp cấu hình JSON không hợp lệ.'); }
  const { reader } = config ?? {};
  if (config?.origin !== origin || typeof config.tenantId !== 'string' || !tenantPattern.test(config.tenantId) ||
      typeof config.warehouseId !== 'string' || !warehousePattern.test(config.warehouseId)) {
    throw Error('Cần URL API Production, mã khách hàng và mã kho hợp lệ.');
  }
  const transport = reader?.transport ?? 'ethernet';
  const macAddress = reader?.macAddress === undefined ? undefined : dinhDanhMacFx9600(reader.macAddress);
  const servername = reader?.servername ?? (macAddress && `FX9600${macAddress.slice(6).toUpperCase()}`);
  const host = reader?.host ?? (transport === 'usb' ? fx9600UsbHost : servername);
  const port = reader?.port ?? 5085;
  if (!reader || !['usb', 'ethernet', 'auto'].includes(transport) || (transport === 'auto' && !macAddress) ||
      typeof host !== 'string' || !(isIP(host) || dnsName.test(host)) ||
      (transport === 'usb' && host !== fx9600UsbHost) ||
      typeof servername !== 'string' || !dnsName.test(servername) || isIP(servername) ||
      (reader.fingerprint !== undefined && (typeof reader.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(reader.fingerprint))) ||
      !Number.isInteger(port) || port < 1 || port > 65535 ||
      typeof reader.caFile !== 'string' || !reader.caFile.trim()) {
    throw Error('Cần địa chỉ IP hoặc DNS, cổng LLRP TLS, tên trên chứng chỉ và tệp PEM của FX9600.');
  }
  const caFile = resolve(dirname(file), reader.caFile);
  const pem = await readFile(caFile, 'utf8');
  const certificates = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;
  const blocks = pem.match(certificates);
  if (!blocks?.length || pem.replace(certificates, '').trim()) throw Error('Tệp PEM phải chỉ chứa chứng chỉ công khai.');
  for (const block of blocks) new X509Certificate(block);
  return { config: { origin, tenantId: config.tenantId, warehouseId: config.warehouseId,
    reader: { transport, host, port, servername, caFile, ...(macAddress && { macAddress }),
      ...(reader.fingerprint && { fingerprint: reader.fingerprint }) } }, pem };
}

function cli(command, args) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 15000 });
}

export function lenhTuKhoiDongWindows(folder = String.raw`%LOCALAPPDATA%\HTMart RFID\FX9600 Connector`) {
  return `"${folder}\\program\\node.exe" "${folder}\\program\\app\\connector-fx9600\\setup.mjs" start`;
}

function startWindows() {
  const child = spawn(process.execPath, [entry, 'run'], { detached: true, stdio: 'ignore', windowsHide: true });
  return once(child, 'spawn').then(() => child.unref());
}

async function registerStartup() {
  if (windows) {
    cli('reg.exe', ['add', String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, '/v', 'HTMartFX9600Connector',
      '/t', 'REG_EXPAND_SZ', '/d', lenhTuKhoiDongWindows(), '/f']);
    if (!await running()) cli(node, [entry, 'start']);
    return;
  }
  const agents = join(home, 'Library', 'LaunchAgents');
  const plist = join(agents, `${label}.plist`);
  await mkdir(agents, { recursive: true, mode: 0o700 });
  const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const strings = values => values.map(value => `<string>${escape(value)}</string>`).join('');
  if (!await exists(plist)) await writeFile(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${strings([node, entry, 'run'])}</array>
<key>KeepAlive</key><true/>
<key>StandardErrorPath</key>${strings([logFile])}
</dict></plist>
`, { flag: 'wx', mode: 0o600 });
  cli('/usr/bin/plutil', ['-lint', plist]);
  const domain = `gui/${process.getuid()}`;
  try { cli('/bin/launchctl', ['print', `${domain}/${label}`]); }
  catch { cli('/bin/launchctl', ['bootstrap', domain, plist]); }
}

async function responds() {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/read/KHO/PHIEU`, { method: 'OPTIONS',
      headers: { Origin: web, 'Access-Control-Request-Method': 'POST' }, signal: AbortSignal.timeout(800) });
    await response.body?.cancel();
    return response.status === 204 && response.headers.get('access-control-allow-origin') === web;
  } catch { return false; }
}

async function running() {
  try {
    const pid = Number(await readFile(pidFile, 'utf8'));
    if (!Number.isSafeInteger(pid) || pid < 1) return false;
    process.kill(pid, 0);
    return await responds();
  } catch { return false; }
}

async function installProgram() {
  if (basename(app) !== 'app') throw Error('Hãy chạy bộ cài từ thư mục đã giải nén.');
  const source = fileURLToPath(import.meta.url);
  if (await exists(entry) && (await readFile(entry, 'utf8')) === (await readFile(source, 'utf8'))) return false;
  const stage = await mkdtemp(join(installDir, '.install-'));
  try {
    const next = join(stage, 'app');
    await cp(app, next, { recursive: true });
    if (await exists(node)) {
      const current = join(program, 'app');
      const backup = join(stage, 'previous');
      if (await exists(current)) await rename(current, backup);
      try { await rename(next, current); }
      catch (error) {
        if (await exists(backup)) await rename(backup, current);
        throw error;
      }
      return true;
    }
    await copyFile(join(dirname(process.execPath), 'LICENSE'), join(stage, 'NODE-LICENSE.txt'));
    const runtime = join(stage, windows ? 'node.exe' : 'node');
    await copyFile(process.execPath, runtime);
    if (!windows) await chmod(runtime, 0o755);
    try { await rename(stage, program); }
    catch (error) {
      if (!await exists(entry)) throw error;
    }
    return true;
  } finally { await rm(stage, { recursive: true, force: true }); }
}

async function kiemDauDoc(reader, pem) {
  const connection = await ketNoiFx9600({ ...thamSoMangFx9600(reader), servername: reader.servername, fingerprint: reader.fingerprint, ca: pem });
  try {
    const { connected } = await trangThaiDauDoc(connection, reader.macAddress);
    if (!connected) throw Error('FX9600 báo chưa có anten tại RF 1.');
    return (await danhSachLuot(connection)).length;
  } finally { connection.socket.destroy(); }
}

export async function chonDauDoc(reader, pem, probe = kiemDauDoc) {
  if (reader.transport !== 'auto') return { reader, reads: await probe(reader, pem) };
  const candidates = [{ ...reader, transport: 'usb', host: fx9600UsbHost }, { ...reader, transport: 'ethernet' }];
  const errors = [];
  for (const candidate of candidates) {
    try { return { reader: candidate, reads: await probe(candidate, pem) }; }
    catch (error) { errors.push(error.message); }
  }
  throw Error(`FX9600 chưa sẵn sàng qua USB (${errors[0]}) hoặc Ethernet (${errors[1]}).`);
}

async function install(explicit) {
  const installed = await exists(defaultConfig);
  const file = explicit ?? (installed ? defaultConfig : packageFile);
  const active = await running();
  if (!active && await responds()) throw Error('Cổng 3492 đang dùng bởi bộ nối đã mở thủ công. Dừng bộ nối đó rồi cài lại.');
  const site = !installed && !explicit ? await docTepGhep(dirname(packageFile), 'fx9600') : undefined;
  if (!site && !await exists(file)) {
    throw Error('Trên web kho, mở Thiết bị, chọn kho và FX9600, rồi tải ghep-thiet-bi.json. Đặt tệp trong thư mục đã giải nén cạnh nút cài và chạy lại.');
  }
  const { config, pem } = site ? await ghepFx9600TaiBan(installDir, site) : await docCauHinh(file);
  if (installed && explicit) {
    const previous = await docCauHinh(defaultConfig);
    if (config.tenantId !== previous.config.tenantId || config.warehouseId !== previous.config.warehouseId) {
      throw Error('Cấu hình thay đầu đọc phải thuộc cùng khách và kho đã cài.');
    }
    if (!config.reader.macAddress && (previous.config.reader.macAddress ||
        config.reader.servername !== previous.config.reader.servername || pem !== previous.pem)) {
      throw Error('Cấu hình thay đầu đọc cần MAC và chứng chỉ của FX9600 mới.');
    }
  }
  if (!site && (!installed || explicit)) config.reader = (await chonDauDoc(config.reader, pem)).reader;

  await mkdir(installDir, { recursive: true, mode: 0o700 });
  const upgraded = await installProgram();
  if (!installed || explicit) {
    const fingerprint = createHash('sha256').update(pem).digest('hex');
    config.reader.caFile = `fx9600-${fingerprint}.pem`;
    await writeFile(join(installDir, config.reader.caFile), pem, { mode: 0o600 });
    const stage = await mkdtemp(join(installDir, '.config-'));
    try {
      const next = join(stage, 'connector.json');
      await writeFile(next, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
      await rename(next, defaultConfig);
    } finally { await rm(stage, { recursive: true, force: true }); }
  }
  await registerStartup();
  if (active && (upgraded || explicit)) {
    console.log('Đã lưu bộ nối và cấu hình. Đăng xuất rồi đăng nhập lại máy để bộ nối tự mở bản mới.');
    return;
  }
  for (let attempt = 0; attempt < 30; attempt++) {
    if (await running()) {
    console.log(`Đã cài và mở bộ nối FX9600 qua ${config.reader.transport === 'usb' ? 'USB' : 'Ethernet'} cho kho ${config.warehouseId}. Bộ nối tự chạy khi đăng nhập máy.`);
      return;
    }
    await wait(250);
  }
  throw Error(`Bộ nối chưa mở được cổng ${port}. Kiểm tra nhật ký ${logFile} rồi cài lại.`);
}

async function run() {
  try {
    const { config } = await docCauHinh(defaultConfig);
    const server = taoBanDongGoiThu(config);
    const listening = once(server, 'listening');
    server.listen(port, '127.0.0.1');
    await listening;
    await writeFile(pidFile, `${process.pid}\n`, { mode: 0o600 });
    await appendFile(logFile, `${new Date().toISOString()} Đang nghe trên 127.0.0.1:${port}\n`);
  } catch (error) {
    await appendFile(logFile, `${new Date().toISOString()} Không mở được bộ nối: ${error.code ?? error.message}\n`);
    process.exit(1);
  }
}

async function check(explicit) {
  const file = explicit ?? (await exists(defaultConfig) ? defaultConfig : packageFile);
  const { config, pem } = await docCauHinh(file);
  const { reader, reads } = await chonDauDoc(config.reader, pem);
  console.log(`FX9600 xác thực LLRP TLS qua ${reader.transport === 'usb' ? 'USB' : 'Ethernet'}. Anten RF 1 đã kết nối. Tác vụ đọc hiện có: ${reads}.`);
  console.log(await running() ? 'Bộ nối đã cài đang chạy.' : 'Bộ nối tự khởi động chưa chạy.');
}

if (import.meta.main) {
  try {
    if (!windows && process.platform !== 'darwin') throw Error('Dùng bộ cài trên Windows hoặc macOS.');
    process.umask(0o077);
    const [mode, file] = process.argv.slice(2);
    if (mode === 'install') await install(file);
    else if (mode === 'check') await check(file);
    else if (mode === 'run') await run();
    else if (mode === 'start' && windows) {
      if (!await running()) await startWindows();
    } else throw Error('Dùng install để cài bộ nối hoặc check để kiểm đầu đọc.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
