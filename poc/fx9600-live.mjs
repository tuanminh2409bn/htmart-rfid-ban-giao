import { randomInt } from 'node:crypto';
import { open } from 'node:fs/promises';
import { setTimeout as cho } from 'node:timers/promises';
import { danhSachLuot, durationMs, ketNoiFx9600, taoLuotDoc, trangThaiDauDoc, u32 } from './fx9600-llrp.mjs';
import { moPhienFx9600 } from './phat-lai-fx9600.mjs';

export async function donLuot(reader, id, capture) {
  const before = await danhSachLuot(reader);
  capture.state_before_cleanup = before.find((spec) => spec.id === id)?.state ?? null;
  if (capture.state_before_cleanup !== null) await reader.request(21, u32(id)); // DELETE this ROSpec only
  const after = await danhSachLuot(reader);
  capture.remaining_rospecs = after.map((spec) => spec.id);
  if (capture.remaining_rospecs.includes(id)) throw new Error(`ROSpec ${id} vẫn còn trên đầu đọc.`);
}

export async function quet(reader, settings, capture, disconnect, signal) {
  const id = capture.ro_spec_id;
  const key = u32(id);
  signal.throwIfAborted();
  await reader.request(20, taoLuotDoc(id, settings)); // ADD, initially disabled
  if ((await danhSachLuot(reader)).some(spec => spec.id !== id)) throw new Error('Đầu đọc đang có ROSpec khác.');
  await reader.request(24, key); // ENABLE, start trigger is Null
  signal.throwIfAborted();
  await reader.request(22, key); // START
  const start = performance.now();
  while (performance.now() - start < durationMs + 3000) {
    await cho(250);
    signal.throwIfAborted();
    const specs = await danhSachLuot(reader);
    const spec = specs.find((item) => item.id === id);
    if (!spec) throw new Error(`ROSpec ${id} biến mất trong lượt đọc.`);
    if (spec.state === 1) return; // Inactive after reader-side duration trigger
    if (spec.state !== 2) throw new Error(`Trạng thái ROSpec ngoài dự kiến: ${spec.state}.`);
    if (disconnect && performance.now() - start >= 2000) {
      capture.disconnected_after_ms = Math.round(performance.now() - start);
      reader.socket.destroy();
      return;
    }
  }
  throw new Error(`ROSpec ${id} chưa kết thúc đúng hạn.`);
}

async function chay(file, disconnect) {
  let reader = await ketNoiFx9600();
  const stop = new AbortController();
  const interrupt = () => stop.abort(new Error('Đã ngắt lượt theo yêu cầu.'));
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    const settings = await trangThaiDauDoc(reader);
    if (!settings.connected) throw new Error('FX9600 báo ANT 1 chưa có anten.');
    if ((await danhSachLuot(reader)).length) throw new Error('Đầu đọc đang có ROSpec khác.');
    const id = randomInt(1, 0x100000000);
    const runId = String(id);
    const session = await moPhienFx9600([runId]);
    const output = await open(file, 'wx');
    const capture = {
      reader: 'FX96008358E5', captured_at: new Date().toISOString(), antenna: 1,
      power_dbm: 18, duration_ms: durationMs, ro_spec_id: id, raw_reports: [], status: 'interrupted',
    };
    let delivery = Promise.resolve();
    let deliveryError;
    reader.onReport = (reportHex) => {
      const number = capture.raw_reports.push(reportHex);
      delivery = delivery.then(async () => {
        if (!deliveryError) await session.gui(runId, number, reportHex);
      }).catch((error) => { deliveryError = error; });
    };
    try {
      try {
        await quet(reader, settings, capture, disconnect, stop.signal);
        if (capture.disconnected_after_ms === undefined) capture.status = 'completed';
      } finally {
        // A lost reply to ADD can still leave this specific ID on the reader.
        if (!reader.socket.destroyed) {
          try {
            await donLuot(reader, id, capture);
          } catch (error) {
            if (!reader.socket.destroyed) throw error;
          }
        }
        if (reader.socket.destroyed) {
          await cho(750);
          reader = await ketNoiFx9600();
          await trangThaiDauDoc(reader);
          await donLuot(reader, id, capture);
          capture.cleanup_reconnected = true;
        }
      }
    } finally {
      try {
        await output.writeFile(JSON.stringify(capture, null, 2) + '\n');
      } finally {
        await output.close();
      }
      await delivery;
    }
    if (deliveryError) throw deliveryError;
    const result = await session.xem();
    console.log(JSON.stringify({
      file, status: capture.status, runId, reports: capture.raw_reports.length,
      remainingRospecs: capture.remaining_rospecs, result,
    }, null, 2));
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    reader.socket.destroy();
  }
}

if (import.meta.main) {
  try {
    const [file, option, ...other] = process.argv.slice(2);
    if (!file || (option !== undefined && option !== '--ngat-ket-noi') || other.length) {
      throw new Error('Cách dùng: node poc/fx9600-live.mjs tep-moi.json [--ngat-ket-noi]');
    }
    await chay(file, option === '--ngat-ket-noi');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
