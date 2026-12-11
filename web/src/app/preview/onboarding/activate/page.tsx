import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { AccountActivationPreview } from '@/components/onboarding/preview/OnboardingPreviewWrappers';
import { isLocalOnboardingPreviewEnabled } from '@/components/onboarding/preview/previewGate';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Kích hoạt tài khoản · HTMart RFID (Xem trước cục bộ)',
};

export default function OnboardingActivatePreviewPage() {
  if (!isLocalOnboardingPreviewEnabled()) {
    notFound();
  }
  return <AccountActivationPreview />;
}
