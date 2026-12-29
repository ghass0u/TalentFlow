import type { ReactNode } from 'react';
import { Logo } from '@/components/layout/logo';

/** Page carrière publique : sobre, lisible, sans compte (PRD EP-03). */
export default function CareersLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-surface">
      <main id="main" className="mx-auto w-full max-w-3xl px-6 py-12">
        {children}
      </main>
      <footer className="flex items-center justify-center gap-2 border-t border-neutral-200 py-6 text-xs text-neutral-600">
        {/* Petite taille : le guide impose le symbole seul, sans logotype. */}
        <Logo variant="mark" height={16} decorative />
        Recrutement propulsé par TalentFlow
      </footer>
    </div>
  );
}
