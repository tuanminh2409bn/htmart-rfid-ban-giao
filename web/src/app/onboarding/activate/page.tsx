import { notFound } from 'next/navigation';
import { ActivationConsole } from '@/components/onboarding/ActivationConsole';

export const dynamic = 'force-dynamic';

export default async function ActivationPage({ searchParams }: { searchParams: Promise<{ renew?: string; change?: string }> }) {
  if (process.env.HTMART_ONBOARDING_LOCAL !== '1' && process.env.HTMART_ONBOARDING_PRODUCTION !== '1') notFound();
  const { change, renew } = await searchParams;
  return <ActivationConsole renewal={renew === '1'} changePassword={change === '1'} />;
}
