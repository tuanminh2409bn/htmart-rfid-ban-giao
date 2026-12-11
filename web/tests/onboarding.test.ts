import assert from 'node:assert/strict';
import test from 'node:test';
import { onboardingApi } from '../src/lib/api.ts';
import { ApiError } from '../src/lib/errors.ts';
import { formatOnboardingError, onboardingStatusLabels } from '../src/lib/onboarding.ts';

test('mất phản hồi khi cấp Key giữ phiên bản yêu cầu và hướng dẫn xem lại', async t => {
  const payload = { customerId: 'gia-lap-a', keyVersion: 2, expiresAt: '2099-01-01T00:00:00.000Z' };
  const request = t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, options?: RequestInit) => {
    assert.equal(url, '/api/backend/onboarding/keys/issue');
    assert.equal(options?.method, 'POST');
    assert.equal(options?.cache, 'no-store');
    assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer phien-quan-tri-thu');
    assert.deepEqual(JSON.parse(String(options?.body)), payload);
    return Response.json({ code: 'BACKEND_UNREACHABLE' }, { status: 502 });
  });
  await assert.rejects(onboardingApi.issueKey('phien-quan-tri-thu', payload), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.code, 'BACKEND_UNREACHABLE');
    assert.match(formatOnboardingError(error, 'issue'), /Tải lại hồ sơ.*Xem Key/);
    return true;
  });
  assert.equal(request.mock.callCount(), 1);
});

test('xem Key gửi mã khách qua POST riêng với phiên quản trị và tắt cache', async t => {
  const request = t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, options?: RequestInit) => {
    assert.equal(url, '/api/backend/onboarding/keys/view');
    assert.equal(options?.method, 'POST');
    assert.equal(options?.cache, 'no-store');
    assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer phien-quan-tri-thu');
    assert.deepEqual(JSON.parse(String(options?.body)), { customerId: 'gia-lap-a' });
    return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401 });
  });
  const expired = t.mock.fn();
  await assert.rejects(onboardingApi.viewKey('phien-quan-tri-thu', 'gia-lap-a', { onUnauthorized: expired }), ApiError);
  assert.equal(request.mock.callCount(), 1);
  assert.equal(expired.mock.callCount(), 1);
});

test('kích hoạt gửi Key và mật khẩu qua nội dung POST; lỗi Key có hướng xử lý riêng', async t => {
  const payload = { customerId: 'gia-lap-a', adminId: 'quan-tri-a', key: 'key-gia', password: 'mat-khau-mau' };
  const request = t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, options?: RequestInit) => {
    assert.equal(url, '/api/backend/onboarding/activate');
    assert.equal(options?.method, 'POST');
    assert.equal(new Headers(options?.headers).has('Authorization'), false);
    assert.deepEqual(JSON.parse(String(options?.body)), payload);
    return Response.json({ code: 'ACTIVATION_KEY_INVALID' }, { status: 401 });
  });
  await assert.rejects(onboardingApi.activate(payload), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.code, 'ACTIVATION_KEY_INVALID');
    assert.match(formatOnboardingError(error, 'activate'), /liên hệ HTMart để cấp lại Key/);
    return true;
  });
  assert.equal(request.mock.callCount(), 1);
});

test('thông báo cấp khách phân biệt Key cũ, quyền và kết quả kích hoạt chưa rõ', () => {
  assert.equal(onboardingStatusLabels['key-expired'], 'Key đã hết hạn');
  assert.match(formatOnboardingError(new ApiError({ status: 409, code: 'KEY_STATE_CHANGED' }), 'revoke'), /Tải lại hồ sơ/i);
  assert.match(formatOnboardingError(new ApiError({ status: 403, code: 'FORBIDDEN' }), 'list'), /không có quyền/);
  assert.match(formatOnboardingError(new ApiError({ status: 503, code: 'STORAGE_UNAVAILABLE' }), 'activate'), /thử đăng nhập bằng mật khẩu vừa đặt/);
});
