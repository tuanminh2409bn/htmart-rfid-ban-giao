import { notFound } from 'next/navigation';
import { CustomerManagementConsole } from '@/components/onboarding/CustomerManagementConsole';

export const dynamic = 'force-dynamic';

export default function AdminPage() {
  if (process.env.HTMART_ONBOARDING_LOCAL !== '1' && process.env.HTMART_ONBOARDING_PRODUCTION !== '1') notFound();
  return <CustomerManagementConsole />;
}
