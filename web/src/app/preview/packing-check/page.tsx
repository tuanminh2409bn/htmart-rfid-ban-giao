import React, { Suspense } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PackingCheckPreview } from '@/components/packing/preview/PackingCheckPreview';
import { isPackingPreviewEnabled, packingBridgePort, packingTrialOrigin } from '@/components/packing/preview/packingPreviewGate';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Kiểm đơn đóng gói · HTMart RFID (Xem trước)',
};

export default function PackingCheckPreviewPage() {
  if (!isPackingPreviewEnabled()) {
    notFound();
  }
  return (
    <Suspense
      fallback={
        <div className="loading-box" style={{ minHeight: '100vh' }}>
          <span className="spinner" aria-hidden="true" />
          <span>Đang tải màn Kiểm đơn đóng gói…</span>
        </div>
      }
    >
      <PackingCheckPreview useFx9600={packingBridgePort() !== null} packingTrial={packingTrialOrigin() !== null} />
    </Suspense>
  );
}
