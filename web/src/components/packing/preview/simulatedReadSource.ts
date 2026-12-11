import {
  PackingReadError,
  type PackingReadBatch,
  type PackingReadRequest,
  type PackingReadSource,
} from '../../../lib/packing-check.ts';

/**
 * Dữ liệu mẫu EPC trong phạm vi xem trước (không chứa token hay thông tin thiết bị thật).
 * Khớp ca kiểm phiếu PX-CA-THE · kho KHO-TRUNG · SKU-A · cá thể CT-IN-QR-A.
 */
export const PACKING_PREVIEW_SAMPLE = {
  warehouseId: 'KHO-TRUNG',
  receiptId: 'PX-CA-THE',
  sku: 'SKU-A',
  itemId: 'CT-IN-QR-A',
  validEpc: '000000000000000000000ABC',
  unexpectedEpc: '234567890123456789012345',
} as const;

export type SimulatedPackingReadScenario =
  | 'exact-duplicate'
  | 'missing'
  | 'unexpected'
  | 'missing-and-unexpected'
  | 'slow-switch'
  | 'reader-disconnected'
  | 'reader-error'
  | 'custom';

export interface SimulatedScenarioOption {
  id: SimulatedPackingReadScenario;
  label: string;
  description: string;
}

export const SIMULATED_PACKING_SCENARIOS: SimulatedScenarioOption[] = [
  {
    id: 'exact-duplicate',
    label: 'Đủ và trùng tem (2× EPC hợp lệ)',
    description:
      'Gửi 2 lần đọc cùng EPC 000000000000000000000ABC; API gom còn 1 EPC duy nhất, khớp 1/1 và trả ready: true.',
  },
  {
    id: 'missing',
    label: 'Thiếu tem (0 EPC)',
    description: 'Lượt đọc hoàn tất với danh sách EPC rỗng; API báo thiếu cá thể CT-IN-QR-A và khóa xác nhận.',
  },
  {
    id: 'unexpected',
    label: 'Có EPC ngoài phiếu (+ 1 tem lạ)',
    description:
      'Gửi EPC hợp lệ cùng 234567890123456789012345; API báo khớp 1/1 nhưng có 1 EPC ngoài phiếu và khóa xác nhận.',
  },
  {
    id: 'missing-and-unexpected',
    label: 'Thiếu tem và có EPC ngoài phiếu',
    description: 'Chỉ đọc thấy 234567890123456789012345; thiếu CT-IN-QR-A và dư 1 EPC ngoài phiếu.',
  },
  {
    id: 'slow-switch',
    label: 'Đọc chậm 2,5 giây (kiểm đổi phiếu khi đang đọc)',
    description:
      'Giữ lượt đọc trong 2,5 giây để thử đổi kho hoặc mở phiếu khác giữa chừng và kiểm hủy / bỏ phản hồi cũ.',
  },
  {
    id: 'reader-disconnected',
    label: 'Chưa nối đầu đọc',
    description: 'Mô phỏng trạng thái bàn đọc FX9600 chưa kết nối trước khi gửi đối chiếu.',
  },
  {
    id: 'reader-error',
    label: 'Đọc lỗi từ bàn đọc',
    description: 'Mô phỏng lỗi đọc giữa lượt để kiểm hiển thị lỗi, thử lại và nhãn Kết quả lượt trước.',
  },
  {
    id: 'custom',
    label: 'Nhập danh sách EPC mô phỏng…',
    description: 'Nhập mỗi mã EPC một dòng để thử với phiếu nhiều cá thể trong môi trường phát triển.',
  },
];

export function parseCustomEpcsText(rawText: string): string[] {
  return rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export interface CreateSimulatedReadSourceOptions {
  getScenario: () => SimulatedPackingReadScenario;
  getCustomEpcs?: () => string[];
  delayMs?: number;
  slowDelayMs?: number;
}

/**
 * Tạo nguồn đọc EPC mô phỏng cho màn xem trước.
 * Báo rõ đầu đọc thật (FX9600) chưa kết nối và gắn nhãn Mô phỏng lượt đọc cho mọi lượt đọc.
 */
export function createSimulatedPackingReadSource(
  options: CreateSimulatedReadSourceOptions,
): PackingReadSource {
  const baseDelayMs = options.delayMs ?? 180;
  const slowDelayMs = options.slowDelayMs ?? 2500;

  return {
    id: 'packing-preview-simulator',
    mode: 'simulation',
    label: 'Mô phỏng lượt đọc',
    hardwareConnected: false,
    hardwareStatusText: 'Đầu đọc thật (FX9600): Chưa kết nối',
    async readEpcs(request: PackingReadRequest): Promise<PackingReadBatch> {
      const scenario = options.getScenario();

      if (scenario === 'reader-disconnected') {
        await sleepWithAbort(Math.min(baseDelayMs, 120), request.signal);
        throw new PackingReadError(
          'READER_DISCONNECTED',
          'Đầu đọc RFID thật (FX9600) chưa được kết nối với màn hình này.',
          'Kiểm tra kết nối bàn đọc hoặc chọn một kịch bản trong “Mô phỏng lượt đọc” để tiếp tục xem trước.',
        );
      }

      if (scenario === 'reader-error') {
        await sleepWithAbort(baseDelayMs, request.signal);
        throw new PackingReadError(
          'READ_FAILED',
          'Đầu đọc mô phỏng báo lỗi trong quá trình thu thập tem trên bàn đóng gói.',
          'Kiểm tra lại vị trí hàng trên bàn rồi bấm “Đọc lại tem RFID” để thử lại.',
        );
      }

      if (scenario === 'slow-switch') {
        await sleepWithAbort(slowDelayMs, request.signal);
        return {
          epcs: [PACKING_PREVIEW_SAMPLE.validEpc],
          source: 'simulation',
          completed: true,
          sourceLabel: 'Mô phỏng lượt đọc (chậm)',
        };
      }

      await sleepWithAbort(baseDelayMs, request.signal);

      switch (scenario) {
        case 'exact-duplicate':
          return {
            epcs: [PACKING_PREVIEW_SAMPLE.validEpc, PACKING_PREVIEW_SAMPLE.validEpc],
            source: 'simulation',
            completed: true,
            sourceLabel: 'Mô phỏng lượt đọc · Đủ và trùng tem',
          };
        case 'missing':
          return {
            epcs: [],
            source: 'simulation',
            completed: true,
            sourceLabel: 'Mô phỏng lượt đọc · Thiếu tem',
          };
        case 'unexpected':
          return {
            epcs: [PACKING_PREVIEW_SAMPLE.validEpc, PACKING_PREVIEW_SAMPLE.unexpectedEpc],
            source: 'simulation',
            completed: true,
            sourceLabel: 'Mô phỏng lượt đọc · Có EPC ngoài phiếu',
          };
        case 'missing-and-unexpected':
          return {
            epcs: [PACKING_PREVIEW_SAMPLE.unexpectedEpc],
            source: 'simulation',
            completed: true,
            sourceLabel: 'Mô phỏng lượt đọc · Thiếu và có EPC ngoài phiếu',
          };
        case 'custom':
          return {
            epcs: options.getCustomEpcs ? options.getCustomEpcs() : [],
            source: 'simulation',
            completed: true,
            sourceLabel: 'Mô phỏng lượt đọc · EPC tùy chọn',
          };
      }
    },
  };
}
