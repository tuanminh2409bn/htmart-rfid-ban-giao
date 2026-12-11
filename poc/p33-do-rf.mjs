import { readFileSync } from 'node:fs';
import { docSuKienIoT } from './fx9600-iot-https.mjs';

const cases = new Set(['exit', 'entry', 'exit-return', 'outside', 'static']);

function thoiDiem(value) {
  const stamp = Date.parse(value);
  if (typeof value !== 'string' || !Number.isFinite(stamp)) throw new Error('Mốc thời gian RF không hợp lệ.');
  return stamp;
}

export function doiChieuLuotRf(trials, batches, tags) {
  const seenIds = new Set();
  const windows = trials.map(({ id, movement, barcode, from, until, turnedAt }) => {
    if (typeof id !== 'string' || !id || seenIds.has(id) || !cases.has(movement) || !tags.has(barcode)) {
      throw new Error('Lượt RF cần mã riêng, ca di chuyển và barcode trong lô L1.');
    }
    seenIds.add(id);
    const start = thoiDiem(from);
    const end = thoiDiem(until);
    if (end <= start) throw new Error(`Khoảng đo RF không hợp lệ ở lượt ${id}.`);
    const turn = turnedAt === undefined ? null : thoiDiem(turnedAt);
    if (turn !== null && (movement !== 'exit-return' || turn <= start || turn >= end)) {
      throw new Error(`Mốc quay lại phải nằm trong lượt đi ra rồi quay lại (${id}).`);
    }
    return { id, movement, barcode, start, end, from, until, turn, turnedAt, epc: tags.get(barcode), found: [] };
  }).sort((a, b) => a.start - b.start);
  if (windows.some(({ start }, i) => i > 0 && windows[i - 1].end > start)) {
    throw new Error('Các khoảng đo RF phải tách nhau.');
  }

  const seenReports = new Set();
  let repeatedReports = 0;
  let outsideWindows = 0;
  for (const { at, payload } of batches) {
    const received = thoiDiem(at);
    const window = windows.find(({ start, end }) => received >= start && received < end);
    const events = Array.isArray(payload) ? payload : [payload];
    const reports = docSuKienIoT(events, 'P33-RF');
    for (const [i, { requestId, observations: [observation] }] of reports.entries()) {
      if (seenReports.has(requestId)) {
        repeatedReports++;
        continue;
      }
      seenReports.add(requestId);
      if (!window) {
        outsideWindows++;
        continue;
      }
      window.found.push({
        ...observation, receivedAt: at, readerAt: events[i].timestamp,
      });
    }
  }

  const results = windows.map(({ id, movement, barcode, epc, from, until, turn, turnedAt, found }) => {
    const reads = found.filter(report => report.epc === epc);
    const otherEpcs = new Set(found.filter(report => report.epc !== epc).map(report => report.epc));
    const byTime = reads.toSorted((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt));
    const beforeTurn = turn === null ? null : reads.filter(report => Date.parse(report.receivedAt) < turn).length;
    return {
      id, movement, barcode, epc, from, until,
      outcome: movement === 'outside'
        ? (reads.length ? 'readOutside' : 'notObservedOutside')
        : (reads.length ? 'read' : 'missed'),
      direction: 'unknown',
      observations: reads.length,
      readCount: reads.reduce((count, report) => count + report.readCount, 0),
      antennas: [...new Set(reads.map(report => report.antenna).filter(value => value !== undefined))].sort(),
      rssi: reads.map(report => report.rssi).filter(value => value !== undefined).reduce(
        (range, value) => range ? [Math.min(range[0], value), Math.max(range[1], value)] : [value, value], null,
      ),
      firstRead: byTime[0] ?? null,
      lastRead: byTime.at(-1) ?? null,
      otherEpcs: [...otherEpcs].sort(),
      ...(turn === null ? {} : { turnedAt, beforeTurn, afterTurn: reads.length - beforeTurn }),
    };
  });
  const totals = { read: 0, missed: 0, readOutside: 0, notObservedOutside: 0 };
  for (const { outcome } of results) totals[outcome]++;
  return { trials: results, totals, repeatedReports, outsideWindows };
}

if (import.meta.main) {
  try {
    const [planPath, capturePath, ...extra] = process.argv.slice(2);
    if (!planPath || !capturePath || extra.length) {
      throw new Error('Cách dùng: node poc/p33-do-rf.mjs <lượt-đo.json> <gói-thu.jsonl>');
    }
    const tags = new Map(readFileSync(new URL('./zt411-lot-01.tsv', import.meta.url), 'utf8')
      .trimEnd().split(/\r?\n/).slice(1).map(row => row.split('\t')));
    const trials = JSON.parse(readFileSync(planPath, 'utf8'));
    const batches = readFileSync(capturePath, 'utf8').split(/\r?\n/).filter(row => row.trim())
      .map(row => JSON.parse(row));
    if (!Array.isArray(trials) || !trials.length || !batches.length) {
      throw new Error('Cần ít nhất một lượt đo và gói dữ liệu để xác nhận đầu thu hoạt động.');
    }
    console.log(JSON.stringify(doiChieuLuotRf(trials, batches, tags), null, 2));
  } catch (error) {
    console.error(`P33 RF: ${error.message}`);
    process.exitCode = 1;
  }
}
