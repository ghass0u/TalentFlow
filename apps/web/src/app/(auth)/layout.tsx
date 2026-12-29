import type { ReactNode } from 'react';
import { Logo } from '@/components/layout/logo';

/**
 * Pages d'accès : panneau de marque sur fond encre (logo blanc) sur grand
 * écran ; logo encre au-dessus du formulaire sur petit écran.
 */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen">
      <aside className="surface-inverse hidden w-[42%] max-w-xl flex-col justify-between bg-inverse p-12 lg:flex">
        <Logo tone="dark" height={36} />
        <div>
          <p className="text-heading-lg font-semibold text-inverse-text">Des recrutements lisibles, collaboratifs et conformes.</p>
          <p className="mt-3 max-w-md text-md text-inverse-muted">
            Offres, candidatures, entretiens et évaluations réunis dans un même espace, pour toute l’équipe.
          </p>
        </div>
        <p className="text-xs text-inverse-muted">© TalentFlow</p>
      </aside>
      <main className="flex flex-1 flex-col items-center justify-center gap-8 px-4 py-12">
        <Logo height={32} className="lg:hidden" />
        <div className="w-full max-w-[480px] rounded-lg border border-neutral-200 bg-surface p-8 shadow-sm">{children}</div>
      </main>
    </div>
  );
}
