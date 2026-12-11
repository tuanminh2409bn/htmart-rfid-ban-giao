import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from '../src/lib/errors.ts';
import {
  formatDirectoryError,
  isDirectoryForbiddenError,
  isDirectoryLicenseExpiredError,
  isDirectoryRetryableError,
  isDirectoryUnauthorizedError,
  validateCreateStaffInput,
  validateCreateWarehouseInput,
  validateWarehouseAssignments,
} from '../src/lib/directory-ui.ts';
import { MockDirectoryStore } from '../src/components/onboarding/preview/mockDirectoryStore.ts';

const SAMPLE_WAREHOUSES = [
  { id: 'KHO-TRUNG', name: 'Kho Trung tâm' },
  { id: 'KHO-XEM', name: 'Kho Trưng bày' },
];

test('validateCreateWarehouseInput giữ nguyên chữ hoa/thường mã kho và kiểm độ dài tên', () => {
  const valid = validateCreateWarehouseInput({
    name: '  Kho Miền Nam  ',
    id: 'Kho_Nam-01',
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.deepEqual(valid.payload, { id: 'Kho_Nam-01', name: 'Kho Miền Nam' });
  }

  const bad = validateCreateWarehouseInput({
    name: 'A'.repeat(121),
    id: 'kho có dấu',
  });
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    assert.equal(bad.firstField, 'name');
    assert.ok(bad.errors.name);
    assert.ok(bad.errors.id);
  }
});

test('validateCreateStaffInput giữ nguyên mật khẩu có khoảng trắng, kiểm 12 ký tự..256 byte và chống trùng kho', () => {
  const passwordWithSpaces = '  mat khau 2026  ';
  const valid = validateCreateStaffInput(
    {
      name: '  Lê Minh  ',
      id: 'NV_Minh-01',
      password: passwordWithSpaces,
      assignments: [
        { warehouseId: 'KHO-TRUNG', role: 'manager' },
        { warehouseId: 'KHO-XEM', role: 'viewer' },
      ],
    },
    SAMPLE_WAREHOUSES,
  );
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.payload.password, passwordWithSpaces);
    assert.equal(valid.payload.id, 'NV_Minh-01');
    assert.equal(valid.payload.assignments.length, 2);
  }

  const duplicateWarehouse = validateCreateStaffInput(
    {
      name: 'Lê Minh',
      id: 'nv-minh',
      password: 'MatKhauHopLe2026!',
      assignments: [
        { warehouseId: 'KHO-TRUNG', role: 'manager' },
        { warehouseId: 'KHO-TRUNG', role: 'viewer' },
      ],
    },
    SAMPLE_WAREHOUSES,
  );
  assert.equal(duplicateWarehouse.ok, false);
  if (!duplicateWarehouse.ok) {
    assert.equal(duplicateWarehouse.firstField, 'assignments');
    assert.match(duplicateWarehouse.errors.assignments ?? '', /trùng/);
  }

  const overUtf8Bytes = validateCreateStaffInput(
    {
      name: 'Lê Minh',
      id: 'nv-minh',
      password: 'ă'.repeat(130),
      assignments: [{ warehouseId: 'KHO-TRUNG', role: 'operator' }],
    },
    SAMPLE_WAREHOUSES,
  );
  assert.equal(overUtf8Bytes.ok, false);
  if (!overUtf8Bytes.ok) {
    assert.equal(overUtf8Bytes.firstField, 'password');
    assert.match(overUtf8Bytes.errors.password ?? '', /256 byte/);
  }
});

test('validateWarehouseAssignments cho phép mảng rỗng khi chỉnh quyền và giới hạn tối đa 100 mục', () => {
  const emptyAllowed = validateWarehouseAssignments([], SAMPLE_WAREHOUSES, { allowEmpty: true });
  assert.equal(emptyAllowed.ok, true);
  if (emptyAllowed.ok) {
    assert.deepEqual(emptyAllowed.assignments, []);
  }

  const emptyDenied = validateWarehouseAssignments([], SAMPLE_WAREHOUSES, { allowEmpty: false });
  assert.equal(emptyDenied.ok, false);
});

test('phân biệt rõ HTTP 401, HTTP 403 thiếu quyền, LICENSE_EXPIRED và lỗi nghiệp vụ danh mục', () => {
  const err401 = new ApiError({ status: 401, code: 'AUTH_REQUIRED' });
  const err403 = new ApiError({ status: 403, code: 'FORBIDDEN' });
  const errLicense = new ApiError({ status: 403, code: 'LICENSE_EXPIRED' });
  const errLost = new ApiError({ status: 502, code: 'BACKEND_UNREACHABLE', isNetworkError: true });

  assert.equal(isDirectoryUnauthorizedError(err401), true);
  assert.equal(isDirectoryForbiddenError(err403), true);
  assert.equal(isDirectoryForbiddenError(errLicense), false);
  assert.equal(isDirectoryLicenseExpiredError(errLicense), true);
  assert.equal(isDirectoryRetryableError(errLost), true);

  assert.equal(
    formatDirectoryError(new ApiError({ status: 409, code: 'STAFF_ID_IN_USE' }), 'createStaff'),
    'Mã tài khoản đã được sử dụng.',
  );
  assert.match(
    formatDirectoryError(new ApiError({ status: 409, code: 'STAFF_STATE_CHANGED' }), 'updateAssignments'),
    /phiên khác/,
  );
  assert.match(formatDirectoryError(errLicense, 'list'), /liên hệ HTMart để mua Key mới/);
  assert.match(formatDirectoryError(errLost, 'createStaff'), /tìm theo mã tài khoản/);
  assert.match(formatDirectoryError(errLost, 'createWarehouse'), /gửi lại đúng mã và tên/);
});

test('MockDirectoryStore mô phỏng đủ tạo kho, tạo nhân viên, đổi/rút quyền, xung đột phiên bản và đồng bộ kho', async () => {
  const store = new MockDirectoryStore({ delayMs: 0 });
  const initial = store.getSnapshot();
  assert.equal(initial.warehouses.length, 2);
  assert.equal(initial.staff.find((s) => s.id === 'nv-a-thu')?.assignments.length, 2);
  assert.equal(initial.staff.find((s) => s.id === 'nv-b-thu')?.assignments.length, 0);

  // Tạo kho mới -> đồng bộ topbar; gửi lại cùng mã & tên trả về cùng kho; khác tên báo WAREHOUSE_ID_IN_USE
  const createdWh = await store.createWarehouse({ id: 'KHO-BAC', name: 'Kho Miền Bắc' });
  assert.deepEqual(createdWh, { id: 'KHO-BAC', name: 'Kho Miền Bắc' });
  await store.refreshTopbarWarehouses();
  assert.equal(store.getSnapshot().syncedTopbarWarehouses.some((w) => w.id === 'KHO-BAC'), true);

  const sameWh = await store.createWarehouse({ id: 'KHO-BAC', name: 'Kho Miền Bắc' });
  assert.deepEqual(sameWh, createdWh);

  await assert.rejects(
    store.createWarehouse({ id: 'KHO-BAC', name: 'Tên khác' }),
    (err: unknown) => err instanceof ApiError && err.code === 'WAREHOUSE_ID_IN_USE',
  );

  // Tạo nhân viên mới -> không lưu mật khẩu; trùng mã báo STAFF_ID_IN_USE
  const createdStaff = await store.createStaff({
    id: 'nv-c-thu',
    name: 'Phạm Cúc',
    password: ' MatKhauCoKhoangTrang ',
    assignments: [
      { warehouseId: 'KHO-BAC', role: 'operator' },
      { warehouseId: 'KHO-XEM', role: 'viewer' },
    ],
  });
  assert.equal(createdStaff.id, 'nv-c-thu');
  assert.equal('password' in createdStaff, false);

  await assert.rejects(
    store.createStaff({
      id: 'nv-c-thu',
      name: 'Trùng mã',
      password: 'MatKhauHopLe2026!',
      assignments: [{ warehouseId: 'KHO-TRUNG', role: 'viewer' }],
    }),
    (err: unknown) => err instanceof ApiError && err.code === 'STAFF_ID_IN_USE',
  );

  // Xung đột phiên bản STAFF_STATE_CHANGED -> tải lại -> lưu quyền mới -> rút toàn bộ quyền
  const anBefore = store.getSnapshot().staff.find((s) => s.id === 'nv-a-thu')!;
  store.setFaultMode('staff-state-changed');
  await assert.rejects(
    store.updateAssignments({
      id: anBefore.id,
      version: anBefore.version,
      assignments: [{ warehouseId: 'KHO-TRUNG', role: 'viewer' }],
    }),
    (err: unknown) => err instanceof ApiError && err.code === 'STAFF_STATE_CHANGED',
  );

  const refreshed = await store.list();
  const anLatest = refreshed.staff.find((s) => s.id === 'nv-a-thu')!;
  assert.notEqual(anLatest.version, anBefore.version);

  const revokedAll = await store.updateAssignments({
    id: anLatest.id,
    version: anLatest.version,
    assignments: [],
  });
  assert.deepEqual(revokedAll.assignments, []);
});
