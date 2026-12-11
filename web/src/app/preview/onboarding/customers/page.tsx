import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { CustomerManagementPreview } from '@/components/onboarding/preview/OnboardingPreviewWrappers';
import { isLocalOnboardingPreviewEnabled } from '@/components/onboarding/preview/previewGate';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Quản lý khách hàng · HTMart RFID (Xem trước cục bộ)',
};

export default function OnboardingCustomersPreviewPage() {
  if (!isLocalOnboardingPreviewEnabled()) {
    notFound();
  }
  return <CustomerManagementPreview />;
}
