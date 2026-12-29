import type { ReactNode } from 'react';

/** Page carrière publique : sobre, lisible, sans compte (PRD EP-03). */
export default function CareersLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-surface">
      <main id="main" className="mx-auto w-full max-w-3xl px-6 py-12">
        {children}
      </main>
      <footer className="border-t border-neutral-200 py-6 text-center text-xs text-neutral-600">Recrutement propulsé par TalentFlow</footer>
    </div>
  );
}
