import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import { Providers } from './providers';

export const metadata: Metadata = {
  title: { default: 'TalentFlow', template: '%s · TalentFlow' },
  description: 'Pilotez vos recrutements de façon lisible, collaborative et conforme.',
  // Symbole TF officiel : encre sur onglet clair, blanc cassé sur onglet sombre.
  icons: {
    icon: [
      { url: '/brand/talentflow-mark.svg', type: 'image/svg+xml', media: '(prefers-color-scheme: light)' },
      { url: '/brand/talentflow-mark-white.svg', type: 'image/svg+xml', media: '(prefers-color-scheme: dark)' },
    ],
  },
};

export const viewport: Viewport = { themeColor: '#111426' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="fr">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
