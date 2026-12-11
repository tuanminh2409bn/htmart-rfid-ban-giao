'use client';

import { onboardingApi } from '@/lib/api';
import { AccountActivationView } from './AccountActivationView';
import { ChangePasswordView } from './ChangePasswordView';

export function ActivationConsole({ renewal, changePassword }: { renewal: boolean; changePassword: boolean }) {
  if (changePassword) return <ChangePasswordView />;
  return <AccountActivationView onActivate={onboardingApi.activate} initialRenewal={renewal} changePasswordHref="/onboarding/activate?change=1" />;
}
