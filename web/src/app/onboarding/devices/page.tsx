import { notFound } from 'next/navigation';
import { CustomerDevicesPage } from '@/components/onboarding/CustomerDevicesPage';

export const dynamic = 'force-dynamic';

export default function DevicesPage() {
  if (process.env.HTMART_ONBOARDING_LOCAL !== '1' && process.env.HTMART_ONBOARDING_PRODUCTION !== '1') notFound();
  return <CustomerDevicesPage />;
}
