import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as cho } from 'node:timers/promises';
import { docBaoCaoFx9600 } from './fx9600-report.mjs';

const loiHttpTamThoi = new Set([408, 500, 502, 503, 504]);

class LoiHttp extends Error {
  constructor(path, status, detail) {
    super(`${path} trả HTTP ${status}: ${detail}`);
    this.status = status;
  }
}

async function gui(base, path, body) {
  const options = body === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(base + path, { ...options, signal: AbortSignal.timeout(5000) });
      const content = await response.text();
      if (!response.ok) throw new LoiHttp(path, response.status, content);
      return JSON.parse(content);
    } catch (error) {
      const tamThoi = loiHttpTamThoi.has(error.status) || error instanceof TypeError ||
        error.name === 'TimeoutError' || error.name === 'AbortError';
      if (!tamThoi || attempt >= 3) throw error;
      await cho(250 * attempt);
    }
  }
}

async function guiBaoCao(base, path, envelope, reportHex) {
  try {
    await gui(base, path + '/llrp-reports', { ...envelope, reportHex });
  } catch (error) {
    if (!(error instanceof LoiHttp) || error.status !== 413) throw error;
    // Một gói có thể mang nhiều tham số bổ sung, còn danh sách quan sát vẫn vừa giới hạn HTTP.
    await gui(base, path + '/observations', { ...envelope, observations: docBaoCaoFx9600(reportHex) });
  }
}

export async function moPhienFx9600(runIds, base = 'http://127.0.0.1:3030') {
  const manifest = await readFile(new URL('./zt411-lot-01.tsv', import.meta.url), 'utf8');
  const expectedEpcs = manifest.trimEnd().split(/\r?\n/).slice(1).map((row) => row.split('\t')[1]);
  const deviceId = 'FX96008358E5';
  const id = createHash('sha256').update(JSON.stringify([deviceId, [...runIds].sort()])).digest('hex');
  await gui(base, '/scan-sessions', { id, deviceId, runIds, expectedEpcs });
  const path = `/scan-sessions/${id}`;
  return {
    id,
    xem: () => gui(base, path),
    async gui(runId, number, reportHex) {
      const requestId = `${runId}-${number}`;
      try {
        await guiBaoCao(base, path, { deviceId, runId, requestId }, reportHex);
      } catch (error) {
        throw new Error(`Không gửi được báo cáo ${requestId}: ${error.message}`, { cause: error });
      }
    },
  };
}

export async function phatLai([file, runId, ...args], base = 'http://127.0.0.1:3030') {
  if (args.length) throw new Error('Cách dùng: node poc/phat-lai-fx9600.mjs [file.json [ROSpecID]]');
  const source = file ?? new URL('./fx9600-lot-01-readback.json', import.meta.url);
  const data = JSON.parse(await readFile(source, 'utf8'));
  if (runId !== undefined && data.captures) throw new Error('ROSpecID chỉ dùng cho tệp của một lượt đọc.');
  const captures = data.captures ?? [{ ...data, ro_spec_id: runId ?? data.ro_spec_id }];
  const runs = captures.map((capture) => {
    const runId = String(capture.ro_spec_id);
    if (!/^[1-9][0-9]{0,9}$/.test(runId) || Number(runId) > 0xffffffff) {
      throw new Error('Cần ROSpecID của lượt đọc, từ tệp JSON hoặc đối số sau tên tệp.');
    }
    if (!Array.isArray(capture.raw_reports)) throw new Error(`Lượt ${runId} thiếu danh sách raw_reports.`);
    return { runId, reports: capture.raw_reports };
  });

  const session = await moPhienFx9600(runs.map((run) => run.runId), base);
  for (const { runId, reports } of runs) {
    for (const [index, reportHex] of reports.entries()) {
      await session.gui(runId, index + 1, reportHex);
    }
  }
  return session.xem();
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await phatLai(process.argv.slice(2)), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
