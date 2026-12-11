import { ApiError } from '@/lib/errors';
import { PackingReadError, type PackingReadSource } from '@/lib/packing-check';

export function createFx9600ReadSource(token: string, onUnauthorized: () => void, cloud = false): PackingReadSource {
  const base = cloud ? 'http://127.0.0.1:3492' : '/preview/packing-check';
  return {
    id: 'fx9600-local',
    mode: 'hardware',
    label: 'FX9600 · ANT 1',
    hardwareConnected: false,
    hardwareStatusText: 'Kiểm tra kết nối FX9600 khi bắt đầu đọc',
    async readEpcs({ warehouseId, receiptId, signal }) {
      let response: Response;
      try {
        response = await fetch(`${base}/read/${encodeURIComponent(warehouseId)}/${encodeURIComponent(receiptId)}`, {
          method: 'POST', headers: { Authorization: `Bearer ${token}` }, signal, credentials: 'omit', redirect: 'error',
        });
      } catch {
        signal.throwIfAborted();
        throw new PackingReadError(
          'READ_FAILED', 'Chưa kết nối được bộ nối FX9600.',
          'Mở bộ nối trên máy tại bàn. Nếu trình duyệt hỏi, cho phép trang truy cập ứng dụng trên thiết bị này rồi đọc lại.',
        );
      }
      const data = await response.json();
      signal.throwIfAborted();
      if (!response.ok) {
        if (response.status === 401) onUnauthorized();
        if (data.code === 'PACKING_READER_UNAVAILABLE') {
          throw new PackingReadError(
            'READ_FAILED', 'FX9600 không hoàn tất lượt đọc.',
            'Kiểm tra bàn đọc, anten RF 1 và kết nối LLRP TLS rồi đọc lại.',
          );
        }
        if (data.code === 'PACKING_READER_BUSY') {
          throw new PackingReadError(
            'READ_FAILED', 'Bàn đọc FX9600 đang xử lý lượt trước.',
            'Chờ lượt đang chạy kết thúc rồi đọc lại.',
          );
        }
        throw new ApiError({ status: response.status, code: data.code });
      }
      if (data.warehouseId !== warehouseId || data.receiptId !== receiptId || !Array.isArray(data.epcs) ||
          !data.epcs.every((epc: unknown) => typeof epc === 'string')) {
        throw new PackingReadError(
          'READ_FAILED', 'Bàn đọc trả kết quả sai phiếu hoặc kho.', 'Mở lại phiếu và thực hiện lượt đọc mới.',
        );
      }
      return { epcs: data.epcs, source: 'fx9600', completed: true, sourceLabel: 'FX9600 · ANT 1' };
    },
  };
}
