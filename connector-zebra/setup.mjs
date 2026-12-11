import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { docCauHinh, kiemTraMayIn } from './connector.mjs';
import { timMayInZebra } from './discovery.mjs';
import { docTepGhep } from '../poc/site-device-setup.mjs';
import { ghepZebraTaiBan } from './enrollment.mjs';
import { zebraPrinter } from './printer.mjs';

const windows = process.platform === 'win32';
const label = 'vn.devone.htmart.zebra-connector';
const settingsName = 'connector.json';
const home = homedir();
const appRoot = fileURLToPath(new URL('../', import.meta.url));
const packageFolder = dirname(appRoot);
const installed = windows
  ? join(process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'HTMart RFID', 'Zebra Connector')
  : join(home, 'Library', 'Application Support', 'HTMart RFID', 'Zebra Connector');
const configPath = join(installed, settingsName);
const statusPath = join(installed, 'connector.log');
const windowsStartup = String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`;
const macProduction = join(home, 'Library', 'Application Support', 'HTMart RFID', 'Production');
const macActivation = windows ? undefined : join(macProduction, 'KHO-HTMART-Zebra-USB.json');
const productionLabel = 'vn.devone.htmart.production-print';

export function chonTepKichHoat({ folder, installedConfig, macConfig, explicit }) {
  if (existsSync(installedConfig)) {
    if (explicit) throw new Error(`Đã có cấu hình tại ${installedConfig}. Giữ cấu hình và nhật ký khi khởi động lại.`);
    return installedConfig;
  }
  if (explicit) return resolve(explicit);
  return [join(folder, 'connector-kich-hoat.json'), join(folder, 'KHO-HTMART-Zebra-USB.json'), macConfig]
    .find(file => file && existsSync(file));
}

export function chonKetNoi(args) {
  const [option, host, rawPort = '9100'] = args;
  if (option === '--usb' && args.length === 1) return { type: 'usb' };
  if (option === '--ethernet' && isIP(host ?? '') && /^\d{1,5}$/.test(rawPort) &&
      Number(rawPort) >= 1 && Number(rawPort) <= 65535 && args.length <= 3) {
    return { type: 'tcp', host, port: Number(rawPort) };
  }
  throw Error('Dùng --usb hoặc --ethernet <địa chỉ IP máy in> [cổng TCP].');
}

function cli(name, args) {
  try {
    return execFileSync(name, args, {
      encoding: 'utf8', windowsHide: true, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    throw new Error(error.stderr?.trim() || error.message, { cause: error });
  }
}

function activateWindows(launcher) {
  cli('reg.exe', ['add', windowsStartup,
    '/v', 'HTMartZebraConnector', '/t', 'REG_SZ', '/d', `"${launcher}" --launch "${installed}"`, '/f']);
  cli(launcher, ['--launch', installed]);
}

function activateMac(node, entry) {
  const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const agents = join(home, 'Library', 'LaunchAgents');
  const path = join(agents, `${label}.plist`);
  mkdirSync(agents, { recursive: true, mode: 0o700 });
  if (!existsSync(path)) writeFileSync(path, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "https://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>${[node, entry, 'run', configPath].map(value => `<string>${escape(value)}</string>`).join('')}</array>
  <key>KeepAlive</key><true/>
  <key>StandardErrorPath</key><string>${escape(join(installed, 'launcher.log'))}</string>
</dict></plist>
`, { flag: 'wx', mode: 0o600 });
  cli('/usr/bin/plutil', ['-lint', path]);
  if (!macAgentLoaded(label)) cli('/bin/launchctl', ['bootstrap', `gui/${process.getuid()}`, path]);
}

function macAgentLoaded(agent) {
  try {
    cli('/bin/launchctl', ['print', `gui/${process.getuid()}/${agent}`]);
    return true;
  } catch {
    return false;
  }
}

function startupRegistered() {
  if (!windows) return existsSync(join(home, 'Library', 'LaunchAgents', `${label}.plist`));
  try { cli('reg.exe', ['query', windowsStartup, '/v', 'HTMartZebraConnector']); return true; }
  catch { return false; }
}

function macProductionUses({ warehouseId, printerId }) {
  const previousFile = join(macProduction, settingsName);
  if (windows || !existsSync(previousFile)) return false;
  const previous = JSON.parse(readFileSync(previousFile, 'utf8'));
  return previous.warehouseId === warehouseId && previous.printerId === printerId;
}

function installFiles() {
  const app = join(installed, 'app');
  const node = join(installed, basename(process.execPath));
  if (existsSync(node) && existsSync(join(app, 'connector-zebra', 'connector.mjs'))) return;
  if (basename(appRoot) !== 'app') throw new Error('Hãy chạy bộ cài từ thư mục đã giải nén.');
  mkdirSync(installed, { recursive: true, mode: 0o700 });
  cpSync(appRoot, app, { recursive: true, filter: path => windows || !path.endsWith('HTMart.ZebraUsb.exe') });
  copyFileSync(join(dirname(process.execPath), 'LICENSE'), join(installed, 'NODE-LICENSE.txt'));
  copyFileSync(process.execPath, node);
}

function activate() {
  const app = join(installed, 'app', 'connector-zebra');
  if (windows) activateWindows(join(app, 'bin', 'HTMart.ZebraUsb.exe'));
  else activateMac(join(installed, 'node'), join(app, 'connector.mjs'));
  console.log(`Đã cài đặt connector tại ${installed}. Nhật ký được ghi vào ${statusPath}.`);
}

export async function kiemKetNoiMayIn(printerId, preferred, { auto = false, discover = timMayInZebra,
  probe = transport => kiemTraMayIn(zebraPrinter(printerId, transport)) } = {}) {
  try { return { status: await probe(preferred), transport: preferred }; }
  catch (originalError) {
    if (!auto || preferred.type !== 'usb') throw originalError;
    for (const host of await discover(printerId)) {
      const transport = { type: 'tcp', host, port: 9100 };
      try { return { status: await probe(transport), transport }; }
      catch { /* The network reply is a hint. The printer must pass a fresh status check. */ }
    }
    throw Error(`Chưa xác minh được ZT411R ${printerId} qua USB hoặc Ethernet. ${originalError.message}`, { cause: originalError });
  }
}

async function install(explicit, selection) {
  const file = chonTepKichHoat({ folder: packageFolder, installedConfig: configPath, macConfig: macActivation, explicit });
  const site = !file && !selection ? await docTepGhep(packageFolder, 'printer') : undefined;
  if (!file && selection) throw Error('Đặt tệp kích hoạt máy in cạnh bộ cài rồi chọn kết nối.');
  installFiles();
  if (site) {
    const config = await ghepZebraTaiBan(installed, site);
    writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    activate();
    return;
  }
  if (!file) {
    console.log('Đã cài connector. Để bật in, dùng thư mục cài riêng của kho hoặc đặt tệp connector-kich-hoat.json cạnh nút cài rồi bấm lại.');
    return;
  }
  const { warehouseId, printerId, transport } = docCauHinh(file);
  if (macProductionUses({ warehouseId, printerId })) {
    if (selection) throw Error('Máy đang có cấu hình in do bộ nối production trước đó quản lý.');
    if (macAgentLoaded(productionLabel)) {
      console.log(`Đã cài. Máy Mac này đang in cho ${warehouseId} bằng connector đang hoạt động.`);
    } else {
      console.log(`Đã cài. Cấu hình ${warehouseId} thuộc connector cũ trên Mac này. Cần đối chiếu nhật ký cũ trước khi chuyển luồng in.`);
    }
    return;
  }
  let verified;
  try {
    verified = await kiemKetNoiMayIn(printerId, selection ?? transport, { auto: file !== configPath && !selection });
    console.log(`Đã đọc Zebra ${printerId} qua ${verified.transport.type === 'usb' ? 'USB' : 'Ethernet'}. Bộ đếm hợp lệ ${verified.status.valid}, VOID ${verified.status.void}.`);
  } catch (error) {
    throw new Error(`Cần kiểm tra Zebra rồi thử lại. ${error.message}`, { cause: error });
  }
  if (file !== configPath || selection) {
    const stored = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const stage = mkdtempSync(join(installed, '.transport-'));
    try {
      const next = join(stage, settingsName);
      writeFileSync(next, JSON.stringify({ ...stored, transport: verified.transport }, null, 2) + '\n', { mode: 0o600 });
      renameSync(next, configPath);
    } finally { rmSync(stage, { recursive: true, force: true }); }
    if (file === configPath && startupRegistered()) {
      console.log('Đã lưu kết nối. Đăng xuất rồi đăng nhập lại máy để bộ nối tự mở với cấu hình vừa chọn.');
      return;
    }
  }
  activate();
}

if (import.meta.main) {
  try {
    const [mode, ...args] = process.argv.slice(2);
    const selection = args[0]?.startsWith('--') ? chonKetNoi(args) : undefined;
    const explicit = selection ? undefined : args[0];
    if (!windows && process.platform !== 'darwin') throw new Error('Dùng bộ cài trên Windows hoặc macOS.');
    process.umask(0o077);
    if (mode === 'install') {
      await install(explicit, selection);
    } else if (mode === 'check') {
      const file = explicit ?? chonTepKichHoat({ folder: packageFolder, installedConfig: configPath, macConfig: macActivation })
        ?? join(packageFolder, 'config-mau.json');
      const config = docCauHinh(file, { checkOnly: true });
      const transport = selection ?? config.transport;
      const checked = await kiemKetNoiMayIn(config.printerId, transport, { auto: !selection && file !== configPath });
      console.log(JSON.stringify({ printer: config.printerId, transport: checked.transport.type, status: checked.status }, null, 2));
      if (existsSync(statusPath)) console.log(readFileSync(statusPath, 'utf8').trim().split('\n').slice(-8).join('\n'));
    } else {
      throw new Error('Dùng install để cài connector hoặc check để kiểm máy in.');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
