import { spawn } from 'node:child_process';
import './server.mjs';

if (process.env.RFID_DEVICE_GATEWAY !== '1') {
  const web = spawn(process.execPath, ['server.js'], {
    cwd: new URL('../web/', import.meta.url), stdio: 'inherit', env: { ...process.env, HOSTNAME: '0.0.0.0' },
  });
  process.once('SIGTERM', () => web.kill('SIGTERM'));
  web.once('exit', code => process.exit(code ?? 0));
}
