import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

// Inject one lost acknowledgement into the local TC22R bench after the backend accepts the batch.
const [bench, mode] = process.argv.slice(2);
if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(bench ?? '')) {
  throw new Error('Cần mã bench do tc22r-phieu-thu.mjs hoặc tc22r-kiem-ke-thu.mjs cấp');
}
if (mode !== undefined && mode !== 'inventory') throw new Error('Chế độ bổ sung hợp lệ là inventory');
const path = (mode === 'inventory' ? '/inventory-counts/kk-' : '/scan-sessions/tc-') + bench + '/observations';
let dropNextSuccess = true;

createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== path) {
    res.writeHead(404).end();
    return;
  }
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const { requestId } = JSON.parse(body);
    const reply = await fetch('http://127.0.0.1:3037' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body, signal: AbortSignal.timeout(3000),
    });
    const result = await reply.text();
    const dropped = dropNextSuccess && reply.ok;
    if (dropped) dropNextSuccess = false;
    console.log(JSON.stringify({ at: new Date().toISOString(), requestId,
      sha256: createHash('sha256').update(body).digest('hex'), status: reply.status, dropped }));
    if (dropped) res.destroy();
    else res.writeHead(reply.status, { 'Content-Type': 'application/json' }).end(result);
  } catch (error) {
    console.error(error.message);
    res.writeHead(502).end();
  }
}).listen(3038, '127.0.0.1', () => console.error('Đang đợi lô thử tại 127.0.0.1:3038'));
