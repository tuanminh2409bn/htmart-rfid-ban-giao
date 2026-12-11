export function deploymentEnvironment(value = process.env.RFID_ENVIRONMENT, nodeEnvironment = process.env.NODE_ENV) {
  if (value === 'production' || (value === 'test' && nodeEnvironment === 'test')) return value;
  throw new Error('RFID_ENVIRONMENT phải là production. Chế độ test chỉ dành cho kiểm thử cục bộ.');
}

export function validateDeviceRegistry(environment, registry) {
  if (environment !== 'production' || registry?.database !== 'prod_devices' || registry.user !== 'rfid_prod_device_reader') {
    throw new Error('Tên DB và role đăng ký thiết bị phải thuộc đúng môi trường.');
  }
}

export function validateTenantDatabases(environment, tenants, { onboardingOnly = false } = {}) {
  if (!Array.isArray(tenants) || (tenants.length === 0 && !(environment === 'production' && onboardingOnly))) {
    throw new Error('Cần cấu hình ít nhất một khách hàng.');
  }
  const names = new Set(['prod_devices']);
  const pattern = environment === 'production' ? /^prod_[a-z0-9_]{1,54}$/ : /^test_[a-z0-9_]{1,54}$/;
  for (const { database, user } of tenants) {
    if (typeof database !== 'string' || !pattern.test(database) || user !== 'app_' + database || names.has(database)) {
      throw new Error('Tên DB và role của khách phải riêng và thuộc đúng môi trường.');
    }
    names.add(database);
  }
}
