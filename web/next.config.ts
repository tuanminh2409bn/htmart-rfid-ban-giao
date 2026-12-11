import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  ...(process.env.HTMART_STANDALONE === '1' ? { output: 'standalone' as const } : {}),
  reactStrictMode: true,
  poweredByHeader: false,
};

export default nextConfig;
