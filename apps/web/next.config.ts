import type { NextConfig } from 'next';

const API_URL = process.env.API_URL ?? 'http://localhost:4000';

const nextConfig: NextConfig = {
  // Indicateur de dev à droite : à gauche, il masquait le bas de la barre latérale.
  devIndicators: { position: 'bottom-right' },
  experimental: {
    // Les CV peuvent atteindre 20 Mo (PRD US-03.1) : marge pour l'enveloppe multipart.
    proxyClientMaxBodySize: '25mb',
  },
  // Le front et l'API partagent la même origine via ce proxy : cookie de session
  // SameSite=Lax, aucune configuration CORS nécessaire.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API_URL}/:path*` }];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
        ],
      },
    ];
  },
};

export default nextConfig;
