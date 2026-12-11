import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from '../src/lib/errors.ts';
import {
  formatOnboardingDateTimeVi,
  isOnboardingForbiddenError,
  isOnboardingRetryableError,
  isOnboardingUnauthorizedError,
  ONBOARDING_STATUS_META,
  parseOnboardingExpiry,
  validateActivationInput,
  validateCreateCustomerInput,
} from '../src/lib/onboarding-ui.ts';
import { MockOnboardingStore } from '../src/components/onboarding/preview/mockOnboardingStore.ts';

test('validateCreateCustomerInput kiểm đúng giới hạn tên, mã khách và mã quản trị viên', () => {
  const valid = validateCreateCustomerInput({
    name: '  Khách giả A  ',
    id: 'gia-lap-a',
    adminId: 'Quan_Tri-A1',
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.deepEqual(valid.payload, {
      name: 'Khách giả A',
      id: 'gia-lap-a',
      adminId: 'Quan_Tri-A1',
    });
  }

  const badId = validateCreateCustomerInput({
    name: 'Khách thử',
    id: '1-sai-dau',
    adminId: 'quan-tri-a',
  });
  assert.equal(badId.ok, false);
  if (!badId.ok) {
    assert.equal(badId.firstField, 'id');
    assert.match(badId.errors.id ?? '', /2–32 ký tự/);
  }

  const badNameAndAdmin = validateCreateCustomerInput({
    name: 'A'.repeat(121),
    id: 'khach-ok',
    adminId: 'có dấu',
  });
  assert.equal(badNameAndAdmin.ok, false);
  if (!badNameAndAdmin.ok) {
    assert.equal(badNameAndAdmin.firstField, 'name');
    assert.ok(badNameAndAdmin.errors.name);
    assert.ok(badNameAndAdmin.errors.adminId);
  }
});

test('validateActivationInput kiểm mật khẩu 12 ký tự..256 byte, đối chiếu nhập lại và chỉ gửi 4 trường', () => {
  const valid = validateActivationInput({
    customerId: 'gia-lap-a',
    adminId: 'quan-tri-a',
    key: '  HTMK_sample_key_12345  ',
    password: 'MatKhauMoiRatManh!2026',
    confirmPassword: 'MatKhauMoiRatManh!2026',
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.deepEqual(Object.keys(valid.payload).sort(), ['adminId', 'customerId', 'key', 'password']);
    assert.equal(valid.payload.key, 'HTMK_sample_key_12345');
  }

  const shortAndMismatch = validateActivationInput({
    customerId: 'gia-lap-a',
    adminId: 'quan-tri-a',
    key: 'key-hop-le',
    password: 'ngan',
    confirmPassword: 'khac',
  });
  assert.equal(shortAndMismatch.ok, false);
  if (!shortAndMismatch.ok) {
    assert.equal(shortAndMismatch.firstField, 'password');
    assert.match(shortAndMismatch.errors.password ?? '', /tối thiểu 12 ký tự/);
    assert.match(shortAndMismatch.errors.confirmPassword ?? '', /chưa khớp/);
  }

  // Tiếng Việt 3 byte/ký tự: 100 ký tự 'ă' vượt quá 256 byte dù <= 256 ký tự
  const utf8TooLong = 'ă'.repeat(130);
  const overBytes = validateActivationInput({
    customerId: 'gia-lap-a',
    adminId: 'quan-tri-a',
    key: 'key-hop-le',
    password: utf8TooLong,
    confirmPassword: utf8TooLong,
  });
  assert.equal(overBytes.ok, false);
  if (!overBytes.ok) {
    assert.equal(overBytes.firstField, 'password');
    assert.match(overBytes.errors.password ?? '', /256 byte/);
  }
});

test('phân loại lỗi 401, 403, mất phản hồi và nhãn trạng thái onboarding', () => {
  assert.equal(ONBOARDING_STATUS_META.preparing.label, 'Đang chuẩn bị');
  assert.equal(ONBOARDING_STATUS_META['awaiting-key'].label, 'Chờ cấp Key');
  assert.equal(ONBOARDING_STATUS_META['awaiting-activation'].label, 'Chờ kích hoạt');
  assert.equal(ONBOARDING_STATUS_META['key-expired'].label, 'Key đã hết hạn');
  assert.equal(ONBOARDING_STATUS_META.active.label, 'Đã kích hoạt');

  assert.equal(isOnboardingUnauthorizedError(new ApiError({ status: 401, code: 'AUTH_REQUIRED' })), true);
  assert.equal(isOnboardingForbiddenError(new ApiError({ status: 403, code: 'FORBIDDEN' })), true);
  assert.equal(
    isOnboardingRetryableError(new ApiError({ status: 502, code: 'BACKEND_UNREACHABLE', isNetworkError: true })),
    true,
  );
  assert.equal(formatOnboardingDateTimeVi(null), '—');
  assert.match(formatOnboardingDateTimeVi('2026-12-07T03:30:00.000Z'), /07\/12\/2026/);
});

test('chọn hạn theo giờ Việt Nam và từ chối ngày lịch không tồn tại', () => {
  assert.equal(parseOnboardingExpiry('2027-02-01T00:30'), '2027-01-31T17:30:00.000Z');
  assert.equal(parseOnboardingExpiry('2027-02-30T12:00'), null);
  assert.equal(parseOnboardingExpiry(''), null);
});

test('MockOnboardingStore mô phỏng đủ vòng đời Khách giả A, Khách giả B và các kịch bản lỗi', async () => {
  const expiresAt = new Date(Date.now() + 3600_000).toISOString();
  const store = new MockOnboardingStore({ delayMs: 0, startSignedIn: true });

  // 1. Tạo Khách giả A từ danh sách rỗng -> bị gián đoạn -> thử lại đúng hồ sơ -> cấp Key -> kích hoạt
  store.applyPreset('empty', { preserveSession: true });
  assert.equal(store.getSnapshot().customers.length, 0);

  store.setManagementFault('create-interrupted');
  await assert.rejects(
    store.createCustomer({ id: 'gia-lap-a', name: 'Khách giả A', adminId: 'quan-tri-a' }),
    (err: unknown) => err instanceof ApiError && err.isRetryable,
  );
  assert.equal(store.getSnapshot().customers[0]?.status, 'preparing');

  const readyA = await store.createCustomer({
    id: 'gia-lap-a',
    name: 'Khách giả A',
    adminId: 'quan-tri-a',
  });
  assert.equal(readyA.status, 'awaiting-key');

  // Trùng mã khách với thông tin khác trả CUSTOMER_CONFLICT
  await assert.rejects(
    store.createCustomer({ id: 'gia-lap-a', name: 'Tên khác', adminId: 'quan-tri-khac' }),
    (err: unknown) => err instanceof ApiError && err.code === 'CUSTOMER_CONFLICT',
  );

  const issuedA = await store.issueKey({ customerId: 'gia-lap-a', keyVersion: readyA.keyVersion, expiresAt });
  assert.equal(issuedA.status, 'awaiting-activation');
  assert.ok(issuedA.key.length > 0);

  // Kích hoạt sai Key trả ACTIVATION_KEY_INVALID
  await assert.rejects(
    store.activate({
      customerId: 'gia-lap-a',
      adminId: 'quan-tri-a',
      key: 'key-khong-dung',
      password: 'MatKhauHopLe1234',
    }),
    (err: unknown) => err instanceof ApiError && err.code === 'ACTIVATION_KEY_INVALID',
  );

  // Kích hoạt đúng Key thành công và tiêu hủy Key dùng một lần
  const activated = await store.activate({
    customerId: 'gia-lap-a',
    adminId: 'quan-tri-a',
    key: issuedA.key,
    password: 'MatKhauHopLe1234',
  });
  assert.deepEqual(activated, { status: 'active' });
  assert.equal(store.getSnapshot().customers[0]?.status, 'active');
  assert.equal(store.getSnapshot().customers[0]?.accessExpiresAt, expiresAt);

  // Dùng lại Key cũ không còn hợp lệ
  await assert.rejects(
    store.activate({
      customerId: 'gia-lap-a',
      adminId: 'quan-tri-a',
      key: issuedA.key,
      password: 'MatKhauHopLe1234',
    }),
    (err: unknown) => err instanceof ApiError && err.code === 'ACTIVATION_KEY_INVALID',
  );

  // 2. Khách giả B: Key hết hạn -> KEY_STATE_CHANGED -> tải lại -> cấp lại Key -> thu hồi Key -> trở về Chờ cấp Key
  store.applyPreset('default', { preserveSession: true });
  const initialB = store.getSnapshot().customers.find((c) => c.id === 'gia-lap-b')!;
  assert.equal(initialB.status, 'key-expired');

  store.setManagementFault('key-state-changed');
  await assert.rejects(
    store.issueKey({ customerId: 'gia-lap-b', keyVersion: initialB.keyVersion, expiresAt }),
    (err: unknown) => err instanceof ApiError && err.code === 'KEY_STATE_CHANGED',
  );

  const reloaded = await store.listCustomers();
  const freshB = reloaded.find((c) => c.id === 'gia-lap-b')!;
  assert.notEqual(freshB.keyVersion, initialB.keyVersion);

  const reissuedB = await store.issueKey({ customerId: 'gia-lap-b', keyVersion: freshB.keyVersion, expiresAt });
  assert.equal(reissuedB.status, 'awaiting-activation');

  const revokedB = await store.revokeKey({ customerId: 'gia-lap-b', keyVersion: reissuedB.keyVersion });
  assert.equal(revokedB.status, 'awaiting-key');
  assert.equal(revokedB.keyExpiresAt, null);

  // 3. Mất phản hồi khi cấp Key -> máy chủ đã chuyển awaiting-activation nhưng client nhận lỗi retryable
  store.setManagementFault('issue-lost-response');
  await assert.rejects(
    store.issueKey({ customerId: 'gia-lap-b', keyVersion: revokedB.keyVersion, expiresAt }),
    (err: unknown) => err instanceof ApiError && err.isRetryable,
  );
  const afterLost = (await store.listCustomers()).find((c) => c.id === 'gia-lap-b')!;
  assert.equal(afterLost.status, 'awaiting-activation');
});
