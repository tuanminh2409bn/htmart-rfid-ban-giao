import type { Metadata } from 'next';
import localFont from 'next/font/local';
import { SessionProvider } from '@/context/SessionContext';
import './globals.css';

const beVietnamPro = localFont({
  src: [
    { path: '../fonts/BeVietnamPro-Regular.ttf', weight: '400', style: 'normal' },
    { path: '../fonts/BeVietnamPro-Medium.ttf', weight: '500', style: 'normal' },
    { path: '../fonts/BeVietnamPro-SemiBold.ttf', weight: '600', style: 'normal' },
    { path: '../fonts/BeVietnamPro-Bold.ttf', weight: '700', style: 'normal' },
  ],
  variable: '--font-be-vietnam-pro',
  display: 'swap',
  preload: true,
  fallback: ['system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
});

export const metadata: Metadata = {
  title: 'HTMart RFID · Vận hành kho',
  description:
    'Nhập hàng, xuất hàng, in tem và kiểm kê kho cùng HTMart RFID.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="vi" className={beVietnamPro.variable}>
      <body className={beVietnamPro.className}>
        <SessionProvider>{children}</SessionProvider>
      </body>
    </html>
  );
}
