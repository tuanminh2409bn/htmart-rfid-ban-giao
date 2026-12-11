import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { deviceGateway } from './device.mjs';
import { deploymentEnvironment, validateDeviceRegistry, validateTenantDatabases } from './environment.mjs';
import { localOnboarding, productionOnboarding } from './onboarding.local.mjs';
import { readWarehouseDevice, serveLocalReaders } from './onboarding-readers.local.mjs';
import { printConnectors } from './print-connector.mjs';
import { Tenant } from './tenant.mjs';
import { docJson } from '../poc/nhap-kho-http.mjs';
import { LoiNhapKho } from '../poc/nhap-kho.mjs';

const environment = deploymentEnvironment();
if (environment === 'test' && (process.env.PGHOST !== '127.0.0.1' || process.env.RFID_DEVICE_GATEWAY === '1')) {
  throw new Error('Kiểm thử cục bộ yêu cầu PostgreSQL trên loopback và tắt cổng thiết bị cloud.');
}
const config = JSON.parse(readFileSync(process.env.RFID_CONFIG_FILE, 'utf8'));
validateTenantDatabases(environment, config.tenants, {
  onboardingOnly: Boolean(process.env.RFID_ONBOARDING_PRODUCTION_FILE) && process.env.RFID_DEVICE_GATEWAY !== '1',
});
const deviceConfig = process.env.RFID_DEVICE_GATEWAY === '1'
  ? JSON.parse(readFileSync(process.env.RFID_DEVICE_CONFIG_FILE, 'utf8')) : null;
if (deviceConfig) validateDeviceRegistry(environment, deviceConfig.registry);
const authorizeDevice = deviceConfig ? deviceGateway(deviceConfig, process.env.PGHOST, process.env.PGPORT,
  { allowWarehouseScopes: environment === 'production' }) : null;
const packingEnabled = environment === 'production' && !authorizeDevice && process.env.HTMART_PACKING_CLOUD === '1';
const packingCustomer = process.env.HTMART_PACKING_CUSTOMER;
const packingTrial = tenantId => packingEnabled && (!packingCustomer || packingCustomer === tenantId);
const tenants = new Map();
const byLogin = new Map();
const directoryRoutes = new Map([
  ['/customer-warehouses', 'createWarehouse'], ['/customer-staff', 'createStaff'],
  ['/customer-staff/assignments', 'setAssignments'],
]);
const pairingRoutes = new Map([
  ['/customer-devices/pairing', 'issuePairing'], ['/customer-devices/revoke', 'revokePairing'],
]);
const connectors = printConnectors(JSON.parse(process.env.RFID_PRINT_CONNECTORS ?? '[]'),
  new Set(config.tenants.map(entry => entry.id)));
for (const entry of config.tenants) {
  if (!/^[a-z][a-z0-9-]{1,31}$/.test(entry.id) || tenants.has(entry.id)) throw Error('Mã khách hàng không hợp lệ.');
  const tenant = new Tenant(entry, process.env.PGHOST, process.env.PGPORT, connectors.targets(entry.id),
    { simulatePrinting: environment === 'test', packingTrial: packingTrial(entry.id) });
  tenants.set(entry.id, tenant);
  for (const { id } of entry.accounts) {
    if (byLogin.has(id)) throw Error('Trùng mã tài khoản tại cổng đăng nhập.');
    byLogin.set(id, tenant);
  }
}
const localFile = process.env.RFID_ONBOARDING_LOCAL_FILE;
const productionFile = process.env.RFID_ONBOARDING_PRODUCTION_FILE;
if (localFile && productionFile) throw Error('Chỉ chọn một cấu hình cấp khách.');
const onboardingFile = localFile || productionFile;
const configureOnboarding = productionFile ? productionOnboarding : localOnboarding;
const onboarding = onboardingFile ? configureOnboarding(
  JSON.parse(readFileSync(onboardingFile, 'utf8')), {
    environment, host: process.env.PGHOST, port: Number(process.env.PGPORT ?? '5432'), deviceGateway: authorizeDevice,
    tenants, logins: byLogin, configuredDatabases: config.tenants.map(entry => entry.database), connectors, packingTrial,
  }) : undefined;

const server = createServer({ requestTimeout: 15000 }, async (req, res) => {
  const json = (status, result) => res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    .end(JSON.stringify(result));
  try {
    if (authorizeDevice) {
      const { tenantId, ready, actor } = await authorizeDevice(req);
      const tenant = tenants.get(tenantId);
      if (!tenant) throw new LoiNhapKho('DEVICE_AUTH_REQUIRED', 401);
      if (ready) {
        await tenant.ready();
        return res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
      }
      const result = await tenant.request(req.method, req.url, await docJson(req), { deviceActor: actor });
      return res.writeHead(result.status, { ...result.headers, 'Cache-Control': 'no-store' }).end(result.body);
    }
    if (!['POST', 'GET'].includes(req.method)) return json(405, { code: 'METHOD_NOT_ALLOWED' });
    if (onboarding && req.url.startsWith('/paired-reader/')) {
      if (req.method === 'POST' && req.url === '/paired-reader/redeem') {
        return json(200, await onboarding.readers.redeemPairing(await docJson(req)));
      }
      const entry = await onboarding.readers.authenticatePaired(req.headers.authorization);
      if (req.method === 'POST' && req.url === '/paired-reader/receipt-work') {
        if (!onboarding.receiptWork) throw new LoiNhapKho('NOT_FOUND', 404);
        const { code } = await docJson(req);
        const work = await onboarding.receiptWork.redeem(entry, code);
        const tenant = await onboarding.tenantById(entry.tenantId);
        if (!tenant) throw new LoiNhapKho('DEVICE_AUTH_REQUIRED', 401);
        const result = await tenant.request('GET', `/receipts/${work.receiptId}/scan-access`, undefined, {
          delegation: { accountId: work.accountId, deviceId: entry.id },
        });
        if (result.status !== 200) return json(result.status, JSON.parse(result.body));
        await onboarding.readers.online(entry);
        return json(200, { ...JSON.parse(result.body), expiresAt: work.expiresAt });
      }
      const result = await readWarehouseDevice(onboarding.readers, onboarding.tenantById, entry,
        req.method, req.url.slice('/paired-reader'.length), () => docJson(req), onboarding.receiptWork);
      return res.writeHead(result.status, { ...result.headers, 'Cache-Control': 'no-store' }).end(result.body);
    }
    const printOperation = req.method === 'POST' && /^\/print-connector\/(claim|result)$/.exec(req.url)?.[1];
    if (printOperation) {
      const localConnector = await onboarding?.printers.recognize(req.headers.authorization);
      const connector = localConnector ?? connectors.authorize(req.headers.authorization);
      const tenant = localConnector ? await onboarding.tenantById(connector.tenantId) : tenants.get(connector.tenantId);
      if (!tenant) throw new LoiNhapKho('PRINT_CONNECTOR_AUTH_REQUIRED', 401);
      const result = await tenant.request(req.method, req.url, await docJson(req),
        { connector, printOperation });
      if (localConnector) await onboarding.printers.online(localConnector);
      return json(200, result);
    }
    const body = req.method === 'POST' ? await docJson(req) : undefined;
    if (req.method === 'POST' && req.url === '/device-enrollment/redeem' && onboarding?.redeemSiteDevice) {
      return json(200, await onboarding.redeemSiteDevice(body));
    }
    if (onboarding && req.url.startsWith('/onboarding/')) {
      return json(200, await onboarding.request(req.method, req.url, body, req.headers.authorization));
    }
    if (req.method === 'POST' && req.url === '/auth/login') {
      const tenant = byLogin.get(body.id) ?? await onboarding?.tenantByLogin(body.id);
      if (!tenant) throw new LoiNhapKho('INVALID_LOGIN', 401);
      return json(200, await tenant.login(body));
    }
    const match = /^Bearer (([a-z][a-z0-9-]{1,31})\.[A-Za-z0-9_-]{43})$/i.exec(req.headers.authorization ?? '');
    const existing = match && tenants.get(match[2]);
    const localTenant = !existing && match ? await onboarding?.tenantById(match[2]) : undefined;
    const tenant = existing ?? localTenant;
    if (!tenant) throw new LoiNhapKho('AUTH_REQUIRED', 401);
    const workReceipt = req.method === 'POST' && /^\/receipts\/([A-Za-z0-9_-]{1,64})\/receipt-work$/.exec(req.url)?.[1];
    if (workReceipt && localTenant && onboarding.receiptWork) {
      const access = await tenant.request('GET', `/receipts/${workReceipt}/scan-access`, undefined, { token: match[1] });
      if (access.status !== 200) return json(access.status, JSON.parse(access.body));
      const profile = await tenant.request('GET', '/auth/me', undefined, { token: match[1] });
      if (profile.status !== 200) return json(profile.status, JSON.parse(profile.body));
      return json(200, await onboarding.receiptWork.issue(tenant.id, JSON.parse(profile.body).id, workReceipt));
    }
    if (req.method === 'POST' && req.url === '/auth/logout') return json(200, await tenant.logout(match[1]));
    const listDevices = req.method === 'GET' && req.url === '/customer-devices';
    const activateDevice = req.method === 'POST' && req.url === '/customer-devices/activate';
    const claimKit = req.method === 'POST' && req.url === '/customer-devices/claim-kit';
    const enrollDevice = req.method === 'POST' && req.url === '/customer-devices/enrollment';
    const pairingAction = req.method === 'POST' && pairingRoutes.get(req.url);
    const listDirectory = req.method === 'GET' && req.url === '/customer-directory';
    const directoryWrite = req.method === 'POST' && directoryRoutes.get(req.url);
    if (localTenant && (listDevices || activateDevice || claimKit || enrollDevice || pairingAction || listDirectory || directoryWrite)) {
      const profile = await tenant.request('GET', '/auth/me', undefined, { token: match[1] });
      if (profile.status !== 200) return json(profile.status, JSON.parse(profile.body));
      if (JSON.parse(profile.body).role !== 'admin') throw new LoiNhapKho('FORBIDDEN', 403);
      if (listDirectory) return json(200, await onboarding.directory.list(tenant.id));
      if (directoryWrite) return json(200, await onboarding.directory[directoryWrite](tenant.id, body));
      if (claimKit) return json(200, await onboarding.claimHardwareKit(tenant.id, body));
      if (enrollDevice) return json(200, await onboarding.issueSiteDevice(tenant.id, body));
      if (pairingAction) return json(200, await onboarding.readers[pairingAction](tenant.id, body.deviceId));
      return json(200, listDevices ? await onboarding.listDevices(tenant.id) : await onboarding.activateDevice(tenant.id, body.deviceId));
    }
    const result = await tenant.request(req.method, req.url, body, { token: match[1] });
    if (localTenant && req.method === 'GET' && req.url === '/auth/me' && result.status === 200) {
      const profile = JSON.parse(result.body);
      if (profile.role === 'admin') return json(200, { ...profile,
        capabilities: { ...profile.capabilities, canActivateDevices: true, canManageDirectory: true } });
    }
    res.writeHead(result.status, { ...result.headers, 'Cache-Control': 'no-store' }).end(result.body);
  } catch (error) {
    req.resume();
    if (req.url.startsWith('/paired-reader/') && error instanceof LoiNhapKho && error.message === 'LICENSE_EXPIRED') {
      res.setHeader('X-HTMart-License', 'expired');
    }
    if (error instanceof LoiNhapKho) return json(error.status, { code: error.message });
    console.error('Cloud API failure', error.code ?? error.name);
    json(503, { code: 'STORAGE_UNAVAILABLE' });
  }
});
if (authorizeDevice) server.listen(Number(process.env.PORT ?? 8080), '0.0.0.0');
else server.listen(Number(process.env.RFID_API_PORT ?? 3030), '127.0.0.1');
if (onboarding?.readerTls) serveLocalReaders(onboarding.readerTls, onboarding.readers, onboarding.tenantById);
