import { LoginView } from '@/components/LoginView';

export const dynamic = 'force-dynamic';

export default function LoginPage() {
  const accountSetupAvailable = process.env.HTMART_ONBOARDING_LOCAL === '1' || process.env.HTMART_ONBOARDING_PRODUCTION === '1';
  return <LoginView redirectTo="/stock" accountSetupAvailable={accountSetupAvailable} />;
}
