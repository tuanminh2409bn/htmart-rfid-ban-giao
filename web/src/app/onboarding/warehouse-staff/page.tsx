import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { WarehouseStaffConsole } from '@/components/onboarding/WarehouseStaffConsole';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Kho và nhân viên · HTMart RFID' };

export default function WarehouseStaffPage() {
  if (process.env.HTMART_ONBOARDING_LOCAL !== '1' && process.env.HTMART_ONBOARDING_PRODUCTION !== '1') notFound();
  return <WarehouseStaffConsole />;
}
