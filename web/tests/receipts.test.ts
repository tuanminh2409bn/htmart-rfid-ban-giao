import assert from 'node:assert/strict';
import test from 'node:test';
import { htmartApi } from '../src/lib/api.ts';
import { ApiError, formatApiError } from '../src/lib/errors.ts';
import {
  canOperateReceipts,
  canPostReceipts,
  clearReceiptRetryField,
  describeReceiptType,
  explainOutboundReceiptMismatch,
  explainTransferReceiptMismatch,
  extractIncompleteOutboundLines,
  extractIncompleteReceiptLines,
  extractReceiptItemErrorDetail,
  isReceiptReadOnlyStatus,
  matchesOutboundReceipt,
  matchesTransferReceipt,
  matchReceiptWithCreateRequest,
  parseOutboundItemIds,
  readReceiptRetryState,
  summarizeReceiptProgress,
  validateCreateOutboundReceiptInput,
  validateCreateReceiptInput,
  validateCreateTransferReceiptInput,
  writeReceiptRetryState,
  type StorageLike,
} from '../src/lib/receipts.ts';
import type { ReceiptDetail } from '../src/lib/types.ts';

const receiptId = 'PN-THU-01';
const collection = '/api/backend/receipts';
const receiptPath = `${collection}/${receiptId}`;

test('F07 điều chuyển kiểm kho đích, gửi đúng cá thể và đối chiếu cả hai kho khi mất phản hồi', async (t) => {
  const input = {
    id: 'PDC-U12-01',
    warehouseId: 'KHO-A',
    destinationWarehouseId: ' KHO-B ',
    lines: [{ sku: 'SKU-THU-U12', itemIdsText: 'CA-THE-A\n000001' }],
  };
  assert.equal(validateCreateTransferReceiptInput({ ...input, destinationWarehouseId: 'KHO-A' }).ok, false);
  assert.equal(validateCreateTransferReceiptInput({ ...input, destinationWarehouseId: '' }).ok, false);
  assert.equal(validateCreateTransferReceiptInput({
    ...input, lines: [{ sku: 'SKU-THU-U12', itemIdsText: 'CA-THE-A\nCA-THE-A' }],
  }).ok, false);

  const valid = validateCreateTransferReceiptInput(input);
  assert.ok(valid.ok);
  const stored: ReceiptDetail = {
    id: input.id, warehouseId: 'KHO-A', destinationWarehouseId: 'KHO-B',
    type: 'transfer', status: 'draft',
    lines: [{ sku: 'SKU-THU-U12', itemIds: ['000001', 'CA-THE-A'], expected: 2, scanned: 0 }],
  };
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, collection);
    assert.equal(init.method, 'POST');
    assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer token-thu');
    assert.deepEqual(JSON.parse(String(init.body)), {
      id: input.id, warehouseId: 'KHO-A', destinationWarehouseId: 'KHO-B', type: 'transfer',
      lines: [{ sku: 'SKU-THU-U12', itemIds: ['CA-THE-A', '000001'], quantity: 2 }],
    });
    return Response.json(stored, { status: 201 });
  });
  assert.deepEqual(await htmartApi.createTransferReceipt('token-thu', valid.payload), stored);
  assert.equal(matchesTransferReceipt(stored, valid.payload), true);
  assert.equal(matchesTransferReceipt({ ...stored, destinationWarehouseId: 'KHO-C' }, valid.payload), false);
  assert.equal(matchesTransferReceipt({ ...stored, warehouseId: 'KHO-B' }, valid.payload), false);
  assert.equal(matchesTransferReceipt({ ...stored, type: 'outbound' }, valid.payload), false);
  assert.equal(matchesTransferReceipt({
    ...stored, lines: [{ ...stored.lines[0], itemIds: ['CA-THE-A', 'CA-THE-B'] }],
  }, valid.payload), false);
  assert.match(
    explainTransferReceiptMismatch({ ...stored, destinationWarehouseId: 'KHO-C' }, valid.payload),
    /kho đích KHO-C/,
  );

  // Persisted retry state retains both source & destination warehouses for transfer receipts
  const backing = new Map<string, string>();
  const storage: StorageLike = {
    getItem: (key) => backing.get(key) ?? null,
    setItem: (key, value) => { backing.set(key, value); },
    removeItem: (key) => { backing.delete(key); },
  };
  writeReceiptRetryState(storage, {
    version: 1,
    actorId: 'duyet-ab',
    receiptId: 'PDC-U12-01',
    warehouseId: 'KHO-A',
    destinationWarehouseId: 'KHO-B',
    pendingPost: { requestId: 'CHOT-U12' },
  });
  assert.deepEqual(readReceiptRetryState(storage, 'duyet-ab', 'PDC-U12-01'), {
    version: 1,
    actorId: 'duyet-ab',
    receiptId: 'PDC-U12-01',
    warehouseId: 'KHO-A',
    destinationWarehouseId: 'KHO-B',
    pendingPost: { requestId: 'CHOT-U12' },
  });
});

test('F07 lập phiếu xuất theo cá thể qua tuyến dùng chung, số lượng lấy từ danh sách mã cá thể', async (t) => {
  const request = {
    id: 'PX-THU-01', warehouseId: 'KHO-A', lines: [{ sku: '00042', itemIds: ['000001', '000002'] }],
  };
  const receipt = {
    id: request.id, warehouseId: request.warehouseId, type: 'outbound', status: 'draft',
    lines: [{ ...request.lines[0], expected: 2, scanned: 0 }],
  };
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    assert.equal(path, collection);
    assert.equal(options.method, 'POST');
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer nhan-vien');
    assert.deepEqual(JSON.parse(String(options.body)), {
      ...request, type: 'outbound', lines: [{ ...request.lines[0], quantity: 2 }],
    });
    return Response.json(receipt, { status: 201 });
  });

  assert.deepEqual(await htmartApi.createOutboundReceipt('nhan-vien', request), receipt);
});

test('F07 đối chiếu phiếu xuất sau mất phản hồi bằng SKU và đủ mã cá thể, giữ nguyên số 0 đầu', () => {
  const request = {
    id: 'PX-THU-01', warehouseId: 'KHO-A', lines: [
      { sku: '00042', itemIds: ['000001', '000002'] },
      { sku: 'X', itemIds: ['000009'] },
    ],
  };
  const receipt: ReceiptDetail = {
    id: request.id, warehouseId: request.warehouseId, type: 'outbound', status: 'pending', lines: [
      { sku: 'X', itemIds: ['000009'], expected: 1, scanned: 1, missingItems: [] },
      { sku: '00042', itemIds: ['000002', '000001'], expected: 2, scanned: 2 },
    ],
  };
  assert.equal(matchesOutboundReceipt(receipt, request), true);
  assert.equal(matchesOutboundReceipt({ ...receipt, type: undefined }, request), false);
  assert.equal(matchesOutboundReceipt({ ...receipt, warehouseId: 'KHO-B' }, request), false);
  assert.equal(matchesOutboundReceipt({ ...receipt, lines: [
    receipt.lines[0], { ...receipt.lines[1], itemIds: ['1', '000002'] },
  ] }, request), false);
  assert.equal(matchesOutboundReceipt({ ...receipt, lines: [
    receipt.lines[0], { ...receipt.lines[1], itemIds: ['000002', '000002'] },
  ] }, request), false);
});

test('F07 giữ thứ tự và khóa các lượt quét đang chờ khi một lượt trước đó đã được xác nhận', () => {
  const backing = new Map<string, string>();
  const storage: StorageLike = {
    getItem: (key) => backing.get(key) ?? null,
    setItem: (key, value) => { backing.set(key, value); },
    removeItem: (key) => { backing.delete(key); },
  };
  const queuedScans = [
    { requestId: 'QUET-2', barcode: '000012' },
    { requestId: 'QUET-3', barcode: '000012' },
  ];
  writeReceiptRetryState(storage, {
    version: 1,
    actorId: 'nv-a',
    receiptId,
    warehouseId: 'KHO-A',
    pendingScan: { requestId: 'QUET-1', barcode: '000012' },
    queuedScans,
  });

  assert.deepEqual(readReceiptRetryState(storage, 'nv-a', receiptId)?.queuedScans, queuedScans);
  assert.equal(readReceiptRetryState(storage, 'nv-a', 'PN-KHAC'), null);
  clearReceiptRetryField(storage, 'nv-a', receiptId, 'pendingScan');
  assert.deepEqual(readReceiptRetryState(storage, 'nv-a', receiptId), {
    version: 1, actorId: 'nv-a', receiptId, warehouseId: 'KHO-A', queuedScans,
  });
});

test('F07 gửi lệnh đúng tuyến, bảo toàn mã vạch và khóa của cùng lượt quét', async (t) => {
  const create = { id: receiptId, warehouseId: 'KHO-A', lines: [{ sku: 'SKU-THU-U12', quantity: 2 }] };
  const scan = { requestId: 'scan-01', barcode: '000012' };
  const post = { requestId: 'post-01' };
  const line = { sku: 'SKU-THU-U12', expected: 2, scanned: 1 };
  const draft = { id: receiptId, warehouseId: 'KHO-A', status: 'draft', lines: [{ ...line, scanned: 0 }] };
  const pending = { ...draft, status: 'pending', lines: [{ ...line, scanned: 2 }] };
  const posted = { ...pending, status: 'posted' };
  const controller = new AbortController();
  const calls: unknown[] = [];

  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    const headers = new Headers(options.headers);
    assert.equal(headers.get('accept'), 'application/json');
    assert.equal(options.cache, 'no-store');
    if (options.method === 'POST') assert.equal(headers.get('content-type'), 'application/json');
    calls.push([options.method, path, headers.get('authorization'), options.body && JSON.parse(String(options.body))]);
    if (path.endsWith('/scans')) return Response.json(line);
    if (path.endsWith('/submit')) return Response.json(pending);
    if (path.endsWith('/post')) return Response.json(posted);
    if (options.method === 'GET') assert.equal(options.signal, controller.signal);
    return Response.json(draft);
  });

  assert.deepEqual(await htmartApi.createInboundReceipt('nhan-vien', create), draft);
  assert.deepEqual(await htmartApi.getReceipt('quan-ly', receiptId, controller.signal), draft);
  assert.deepEqual(await htmartApi.scanReceiptBarcode('nhan-vien', receiptId, scan), line);
  assert.deepEqual(await htmartApi.scanReceiptBarcode('nhan-vien', receiptId, scan), line);
  assert.deepEqual(await htmartApi.submitReceipt('nhan-vien', receiptId), pending);
  assert.deepEqual(await htmartApi.postReceipt('quan-ly', receiptId, post), posted);
  assert.deepEqual(calls, [
    ['POST', collection, 'Bearer nhan-vien', create],
    ['GET', receiptPath, 'Bearer quan-ly', undefined],
    ['POST', receiptPath + '/scans', 'Bearer nhan-vien', scan],
    ['POST', receiptPath + '/scans', 'Bearer nhan-vien', scan],
    ['POST', receiptPath + '/submit', 'Bearer nhan-vien', {}],
    ['POST', receiptPath + '/post', 'Bearer quan-ly', post],
  ]);
});

test('F07 giữ dòng quét thiếu và phân biệt thiếu quyền với hết phiên', async (t) => {
  const incomplete = [{ sku: 'SKU-THU-U12', expected: 2, scanned: 1 }];
  let unauthorized = 0;
  const onUnauthorized = () => { unauthorized++; };

  t.mock.method(globalThis, 'fetch', async (path: string) => {
    if (path.endsWith('/submit')) {
      return Response.json({ code: 'RECEIPT_INCOMPLETE', details: incomplete }, { status: 422 });
    }
    if (path.endsWith('/post')) return Response.json({ code: 'FORBIDDEN' }, { status: 403 });
    return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401 });
  });

  await assert.rejects(htmartApi.submitReceipt('nhan-vien', receiptId, onUnauthorized), {
    status: 422, code: 'RECEIPT_INCOMPLETE', details: incomplete,
  });
  await assert.rejects(htmartApi.postReceipt('nhan-vien', receiptId, { requestId: 'post-01' }, onUnauthorized), {
    status: 403, code: 'FORBIDDEN',
  });
  assert.equal(unauthorized, 0);
  await assert.rejects(htmartApi.getReceipt('cu', receiptId, undefined, onUnauthorized), {
    status: 401, code: 'AUTH_REQUIRED',
  });
  assert.equal(unauthorized, 1);

  assert.match(formatApiError(new ApiError({ status: 404, code: 'RECEIPT_NOT_FOUND' }), 'receipt'), /phiếu kho/);
  assert.match(formatApiError(new ApiError({ status: 0, code: 'NETWORK_ERROR', isNetworkError: true }), 'receipt'), /chưa thể xác nhận/);
});

test('F07 kiểm tra hợp lệ đầu vào lập phiếu, đối chiếu tạo lại sau mất phản hồi và phát hiện xung đột', () => {
  const valid = validateCreateReceiptInput({
    id: 'PN_001-A',
    warehouseId: 'KHO-A',
    lines: [
      { sku: '00042', quantityText: '3' },
      { sku: 'SKU-THU-U12', quantityText: '2' },
    ],
  });
  assert.equal(valid.ok, true);
  if (!valid.ok) throw new Error('expected valid');
  assert.deepEqual(valid.payload, {
    id: 'PN_001-A',
    warehouseId: 'KHO-A',
    lines: [
      { sku: '00042', quantity: 3 },
      { sku: 'SKU-THU-U12', quantity: 2 },
    ],
  });

  // Duplicate SKU and invalid quantity rejected
  assert.equal(
    validateCreateReceiptInput({
      id: 'PN-02',
      warehouseId: 'KHO-A',
      lines: [
        { sku: '00042', quantityText: '1' },
        { sku: '00042', quantityText: '2' },
      ],
    }).ok,
    false,
  );
  assert.equal(
    validateCreateReceiptInput({
      id: 'PN-02',
      warehouseId: 'KHO-A',
      lines: [{ sku: '00042', quantityText: '0' }],
    }).ok,
    false,
  );

  // Matching receipt after lost create response
  const matchOk = matchReceiptWithCreateRequest(
    {
      id: 'PN_001-A',
      warehouseId: 'KHO-A',
      status: 'draft',
      lines: [
        { sku: 'SKU-THU-U12', expected: 2, scanned: 0 },
        { sku: '00042', expected: 3, scanned: 0 },
      ],
    },
    valid.payload,
  );
  assert.equal(matchOk.matches, true);

  // Conflict: different warehouse, different type, different quantity
  assert.equal(
    matchReceiptWithCreateRequest(
      {
        id: 'PN_001-A',
        warehouseId: 'KHO-B',
        status: 'draft',
        lines: [
          { sku: '00042', expected: 3, scanned: 0 },
          { sku: 'SKU-THU-U12', expected: 2, scanned: 0 },
        ],
      },
      valid.payload,
    ).matches,
    false,
  );
  assert.equal(
    matchReceiptWithCreateRequest(
      {
        id: 'PN_001-A',
        warehouseId: 'KHO-A',
        type: 'outbound',
        status: 'draft',
        lines: [
          { sku: '00042', expected: 3, scanned: 0 },
          { sku: 'SKU-THU-U12', expected: 2, scanned: 0 },
        ],
      },
      valid.payload,
    ).matches,
    false,
  );
  assert.equal(
    matchReceiptWithCreateRequest(
      {
        id: 'PN_001-A',
        warehouseId: 'KHO-A',
        status: 'draft',
        lines: [
          { sku: '00042', expected: 9, scanned: 0 },
          { sku: 'SKU-THU-U12', expected: 2, scanned: 0 },
        ],
      },
      valid.payload,
    ).matches,
    false,
  );
});

test('phiếu nhập có thể kết hợp dòng theo cá thể và theo số lượng', async (t) => {
  const input = {
    id: receiptId,
    warehouseId: 'KHO-A',
    lines: [
      { sku: 'AO-M', quantityText: '1', itemIdsText: ' AO-001\r\n\n000002\nAO-003 ' },
      { sku: '00042', quantityText: '2' },
    ],
  };
  const result = validateCreateReceiptInput(input);
  assert.ok(result.ok);
  const expected = {
    id: input.id, warehouseId: input.warehouseId,
    lines: [
      { sku: 'AO-M', itemIds: ['AO-001', '000002', 'AO-003'], quantity: 3 },
      { sku: '00042', quantity: 2 },
    ],
  };
  assert.deepEqual(result.payload, expected);
  const saved: ReceiptDetail = {
    id: input.id, warehouseId: input.warehouseId, status: 'draft',
    lines: [
      { sku: '00042', expected: 2, scanned: 0 },
      { sku: 'AO-M', expected: 3, scanned: 1, itemIds: ['AO-003', '000002', 'AO-001'] },
    ],
  };
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(url, collection);
    assert.deepEqual(JSON.parse(String(init?.body)), expected);
    return Response.json(saved, { status: 201 });
  });
  assert.deepEqual(await htmartApi.createInboundReceipt('nhan-vien', result.payload), saved);
  assert.equal(matchReceiptWithCreateRequest(saved, result.payload).matches, true);
  for (const itemIds of [undefined, ['AO-001', 'AO-002', 'AO-003'], ['AO-001', 'AO-001', 'AO-003']]) {
    assert.equal(matchReceiptWithCreateRequest({
      ...saved, lines: [saved.lines[0], { ...saved.lines[1], itemIds }],
    }, result.payload).matches, false);
  }
  for (const itemIdsText of ['', 'AO 01', 'AO-001\nAO-001']) {
    assert.equal(validateCreateReceiptInput({ ...input, lines: [{ ...input.lines[0], itemIdsText }] }).ok, false);
  }
  assert.equal(validateCreateReceiptInput({ ...input, lines: [input.lines[0], {
    ...input.lines[1], itemIdsText: '000002',
  }] }).ok, false);
});

test('F07 lưu và tách thông tin thử lại theo đúng tài khoản và mã phiếu qua tải lại trang', () => {
  const backing = new Map<string, string>();
  const storage: StorageLike = {
    getItem: (key) => backing.get(key) ?? null,
    setItem: (key, value) => { backing.set(key, value); },
    removeItem: (key) => { backing.delete(key); },
  };

  writeReceiptRetryState(storage, {
    version: 1,
    actorId: 'nv-a',
    receiptId: 'PN-01',
    warehouseId: 'KHO-A',
    pendingScan: { requestId: 'QUET-123', barcode: '000012' },
  });
  writeReceiptRetryState(storage, {
    version: 1,
    actorId: 'duyet-a',
    receiptId: 'PN-01',
    warehouseId: 'KHO-A',
    pendingPost: { requestId: 'CHOT-456' },
  });

  // Same account & receipt recovers exact retry lock; different account or receipt does not collide.
  assert.deepEqual(readReceiptRetryState(storage, 'nv-a', 'PN-01')?.pendingScan, {
    requestId: 'QUET-123',
    barcode: '000012',
  });
  assert.equal(readReceiptRetryState(storage, 'nv-a', 'PN-01')?.pendingPost, undefined);
  assert.deepEqual(readReceiptRetryState(storage, 'duyet-a', 'PN-01')?.pendingPost, {
    requestId: 'CHOT-456',
  });
  assert.equal(readReceiptRetryState(storage, 'duyet-a', 'PN-02'), null);

  clearReceiptRetryField(storage, 'nv-a', 'PN-01', 'pendingScan');
  assert.equal(readReceiptRetryState(storage, 'nv-a', 'PN-01'), null);
  assert.deepEqual(readReceiptRetryState(storage, 'duyet-a', 'PN-01')?.pendingPost, {
    requestId: 'CHOT-456',
  });

  // Role & status helpers + incomplete details extraction
  assert.equal(canOperateReceipts('operator'), true);
  assert.equal(canOperateReceipts('viewer'), false);
  assert.equal(canPostReceipts('operator'), false);
  assert.equal(canPostReceipts('manager'), true);
  assert.equal(canPostReceipts('admin'), true);
  assert.equal(isReceiptReadOnlyStatus('draft'), false);
  assert.equal(isReceiptReadOnlyStatus('pending'), false);
  assert.equal(isReceiptReadOnlyStatus('posted'), true);
  assert.equal(isReceiptReadOnlyStatus('cancelled'), true);
  assert.equal(isReceiptReadOnlyStatus('reversed'), true);

  const missing = extractIncompleteReceiptLines(
    new ApiError({
      status: 422,
      code: 'RECEIPT_INCOMPLETE',
      details: [{ sku: 'SKU-THU-U12', expected: 2, scanned: 1 }],
    }),
  );
  assert.deepEqual(missing, [{ sku: 'SKU-THU-U12', expected: 2, scanned: 1 }]);
  assert.deepEqual(summarizeReceiptProgress([{ sku: '00042', expected: 2, scanned: 1 }]), {
    totalExpected: 2,
    totalScanned: 1,
    totalMissing: 1,
    isComplete: false,
  });
});

test('F07 phiếu xuất: phân tích danh sách mã cá thể dán nhiều dòng, chặn trùng SKU/cá thể toàn phiếu và trích xuất xung đột 409', () => {
  assert.deepEqual(parseOutboundItemIds(' 000001 \r\n\n CA-THE-A \n 000002 '), [
    '000001',
    'CA-THE-A',
    '000002',
  ]);

  const valid = validateCreateOutboundReceiptInput({
    id: 'PX_001-A',
    warehouseId: 'KHO-A',
    lines: [
      { sku: '00042', itemIdsText: '000001\n000002\n' },
      { sku: 'SKU-THU-U12', itemIdsText: 'CA-THE-A' },
    ],
  });
  assert.equal(valid.ok, true);
  if (!valid.ok) throw new Error('expected valid outbound input');
  assert.deepEqual(valid.payload, {
    id: 'PX_001-A',
    warehouseId: 'KHO-A',
    lines: [
      { sku: '00042', itemIds: ['000001', '000002'] },
      { sku: 'SKU-THU-U12', itemIds: ['CA-THE-A'] },
    ],
  });

  // Duplicate SKU rejected
  assert.equal(
    validateCreateOutboundReceiptInput({
      id: 'PX-02',
      warehouseId: 'KHO-A',
      lines: [
        { sku: '00042', itemIdsText: '000001' },
        { sku: '00042', itemIdsText: '000002' },
      ],
    }).ok,
    false,
  );

  // Duplicate itemId within same line rejected
  const dupSameLine = validateCreateOutboundReceiptInput({
    id: 'PX-02',
    warehouseId: 'KHO-A',
    lines: [{ sku: '00042', itemIdsText: '000001\n000001' }],
  });
  assert.equal(dupSameLine.ok, false);

  // Duplicate itemId across different SKU lines rejected
  const dupCrossLine = validateCreateOutboundReceiptInput({
    id: 'PX-02',
    warehouseId: 'KHO-A',
    lines: [
      { sku: '00042', itemIdsText: '000001' },
      { sku: '00043', itemIdsText: '000002\n000001' },
    ],
  });
  assert.equal(dupCrossLine.ok, false);
  if (!dupCrossLine.ok) {
    assert.match(dupCrossLine.error, /000001/);
  }

  // Empty item list & invalid item ID rejected
  assert.equal(
    validateCreateOutboundReceiptInput({
      id: 'PX-02',
      warehouseId: 'KHO-A',
      lines: [{ sku: '00042', itemIdsText: '   \n  ' }],
    }).ok,
    false,
  );
  assert.equal(
    validateCreateOutboundReceiptInput({
      id: 'PX-02',
      warehouseId: 'KHO-A',
      lines: [{ sku: '00042', itemIdsText: 'MA CA THE LOI' }],
    }).ok,
    false,
  );

  // Conflict explanation and receipt type description
  assert.equal(describeReceiptType(undefined), 'phiếu nhập kho (inbound)');
  assert.equal(describeReceiptType('outbound'), 'phiếu xuất kho (outbound)');
  assert.equal(describeReceiptType('transfer'), 'phiếu điều chuyển (transfer)');
  assert.match(
    explainOutboundReceiptMismatch(
      {
        id: 'PX_001-A',
        warehouseId: 'KHO-A',
        status: 'draft',
        lines: [{ sku: '00042', expected: 2, scanned: 0 }],
      },
      valid.payload,
    ),
    /phiếu nhập kho/,
  );

  // 409 ITEM_NOT_AT_WAREHOUSE conflict detail & 422 RECEIPT_INCOMPLETE missingItems extraction
  const conflictErr = new ApiError({
    status: 409,
    code: 'ITEM_NOT_AT_WAREHOUSE',
    details: { id: 'CA-THE-A', warehouseId: 'KHO-A' },
  });
  assert.deepEqual(extractReceiptItemErrorDetail(conflictErr), {
    code: 'ITEM_NOT_AT_WAREHOUSE',
    id: 'CA-THE-A',
    warehouseId: 'KHO-A',
  });
  assert.match(formatApiError(conflictErr, 'receipt'), /không ở kho nguồn/);
  assert.match(
    formatApiError(new ApiError({ status: 422, code: 'ITEM_BARCODE_REQUIRED' }), 'receipt'),
    /từng cá thể/,
  );
  assert.match(
    formatApiError(new ApiError({ status: 422, code: 'ITEM_NOT_ON_RECEIPT' }), 'receipt'),
    /không phù hợp/,
  );

  const incompleteOutbound = extractIncompleteOutboundLines(
    new ApiError({
      status: 422,
      code: 'RECEIPT_INCOMPLETE',
      details: [
        {
          sku: 'SKU-THU-U12',
          expected: 1,
          scanned: 0,
          itemIds: ['CA-THE-A'],
          missingItems: [
            {
              id: 'CA-THE-A',
              sku: 'SKU-THU-U12',
              barcode: '000101',
              epc: '00000000000000000000000A',
            },
          ],
        },
      ],
    }),
  );
  assert.deepEqual(incompleteOutbound, [
    {
      sku: 'SKU-THU-U12',
      expected: 1,
      scanned: 0,
      itemIds: ['CA-THE-A'],
      missingItems: [
        {
          id: 'CA-THE-A',
          sku: 'SKU-THU-U12',
          barcode: '000101',
          epc: '00000000000000000000000A',
        },
      ],
    },
  ]);
});

test('phiếu số lượng dùng barcode SKU, đối chiếu đúng kiểu dòng và số lượng sau mất phản hồi', () => {
  const input = { id: 'PX', warehouseId: 'A', lines: [{ sku: 'M', itemIdsText: '', quantityText: '2' }] };
  const checked = validateCreateOutboundReceiptInput(input);
  assert.ok(checked.ok);
  assert.deepEqual(checked.payload.lines, [{ sku: 'M', quantity: 2 }]);
  const doc: ReceiptDetail = { id: 'PX', warehouseId: 'A', type: 'outbound', status: 'draft',
    lines: [{ sku: 'M', expected: 2, scanned: 0 }] };
  assert.ok(matchesOutboundReceipt(doc, checked.payload));
  assert.equal(matchesOutboundReceipt({ ...doc, lines: [{ ...doc.lines[0], itemIds: ['I1', 'I2'] }] }, checked.payload), false);
  for (const quantityText of ['0', '1.5', '-1', '9007199254740992']) {
    assert.equal(validateCreateOutboundReceiptInput({ ...input, lines: [{ ...input.lines[0], quantityText }] }).ok, false);
  }
  assert.equal(validateCreateOutboundReceiptInput({ ...input, lines: [{ ...input.lines[0], itemIdsText: 'I1' }] }).ok, false);
  const transfer = validateCreateTransferReceiptInput({ ...input, destinationWarehouseId: 'B' });
  assert.ok(transfer.ok);
  assert.ok(matchesTransferReceipt({ ...doc, type: 'transfer', destinationWarehouseId: 'B' }, transfer.payload));
});
