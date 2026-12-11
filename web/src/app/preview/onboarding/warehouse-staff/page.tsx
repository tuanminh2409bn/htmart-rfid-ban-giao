import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { WarehouseStaffPreview } from '@/components/onboarding/preview/WarehouseStaffPreview';
import { isLocalOnboardingPreviewEnabled } from '@/components/onboarding/preview/previewGate';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Kho và nhân viên · HTMart RFID (Xem trước cục bộ)',
};

export default function WarehouseStaffPreviewPage() {
  if (!isLocalOnboardingPreviewEnabled()) {
    notFound();
  }
  return <WarehouseStaffPreview />;
}
