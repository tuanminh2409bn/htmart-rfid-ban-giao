import { createPublicKey } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { kichCoGiayPhepToiDa, xacMinhGiayPhep } from './f15-giay-phep.mjs';

export function docTepNho(file, maxBytes) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error('INVALID_INPUT_FILE');
    const buffer = Buffer.alloc(maxBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length > maxBytes) return null;
    return buffer.toString('utf8', 0, length);
  } finally {
    closeSync(fd);
  }
}

export function docKhoaCongKhai(publicKeyPath) {
  const pem = docTepNho(publicKeyPath, 2048);
  if (!pem || !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----\r?\n?$/.test(pem)) {
    return;
  }
  try {
    return createPublicKey(pem);
  } catch { return undefined; }
}

export function xacMinhTepGiayPhep(installationId, publicKeyPath, licensePath) {
  const publicKey = docKhoaCongKhai(publicKeyPath);
  if (!publicKey) return { status: 'rejected', code: 'INVALID_TRUST_KEY' };
  const file = docTepNho(licensePath, kichCoGiayPhepToiDa + 2);
  return xacMinhGiayPhep(file?.replace(/\r?\n$/, ''), { installationId, publicKey });
}

function xacMinhTep(configPath, publicKeyPath, licensePath) {
  const config = JSON.parse(docTepNho(configPath, 2048));
  if (!config || Object.keys(config).length !== 1 || !Object.hasOwn(config, 'installationId')) {
    return { status: 'rejected', code: 'INVALID_INSTALLATION' };
  }
  return xacMinhTepGiayPhep(config.installationId, publicKeyPath, licensePath);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length !== 3) {
    console.error('Cách dùng: node poc/f15-kiem-giay-phep.mjs <ban-cai.json> <cong-khai.pem> <giay-phep.license>');
    process.exitCode = 2;
  } else {
    try {
      const result = xacMinhTep(...args);
      console.log(JSON.stringify(result));
      if (result.status !== 'active') process.exitCode = 1;
    } catch {
      console.log(JSON.stringify({ status: 'rejected', code: 'INPUT_ERROR' }));
      process.exitCode = 2;
    }
  }
}
