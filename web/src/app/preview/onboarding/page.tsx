import { notFound, redirect } from 'next/navigation';
import { isLocalOnboardingPreviewEnabled } from '@/components/onboarding/preview/previewGate';

export const dynamic = 'force-dynamic';

export default function OnboardingPreviewIndexPage() {
  if (!isLocalOnboardingPreviewEnabled()) {
    notFound();
  }
  redirect('/preview/onboarding/customers');
}
