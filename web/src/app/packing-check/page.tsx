import { Suspense } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PackingCheckPreview } from '@/components/packing/preview/PackingCheckPreview';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Kiểm đơn đóng gói · HTMart RFID' };

export default function PackingCheckPage() {
  if (process.env.HTMART_PACKING_CLOUD !== '1') notFound();
  return (
    <Suspense fallback={<p className="loading-box" role="status">Đang tải màn Kiểm đơn đóng gói…</p>}>
      <PackingCheckPreview cloud />
    </Suspense>
  );
}
