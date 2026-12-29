import Link from 'next/link';
import { Logo } from '@/components/layout/logo';
import { buttonStyles } from '@/components/ui/button';

export default function NotFound() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 px-4 text-center">
      <Logo variant="stacked" height={110} />
      <div>
        <h1 className="text-heading-md font-semibold text-neutral-950">Page introuvable</h1>
        <p className="mt-2 text-md text-neutral-700">Cette page n’existe pas ou n’est plus disponible.</p>
      </div>
      <Link href="/app" className={buttonStyles('primary')}>
        Revenir à l’accueil
      </Link>
    </main>
  );
}
