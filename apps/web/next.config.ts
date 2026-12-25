import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-XSS-Protection', value: '1; mode=block' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

const nextConfig: NextConfig = {
  outputFileTracingRoot: new URL('../..', import.meta.url).pathname,

  // Enable React strict mode for better development warnings
  reactStrictMode: true,

  // Disable the X-Powered-By header
  poweredByHeader: false,

  // Transpile monorepo packages
  transpilePackages: ['@cueq/contracts'],

  async headers() {
    return [{ source: '/(.*)', headers: securityHeaders }];
  },

  // Proxy /api to the NestJS backend. Next.js fixes the target at build time.
  async rewrites() {
    return [
      {
        source: '/api/:path*',
        destination: `${process.env.CUEQ_API_ORIGIN || 'http://localhost:3001'}/:path*`,
      },
    ];
  },
};

export default withNextIntl(nextConfig);
