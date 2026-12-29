import { clsx } from 'clsx';
import type { ReactNode } from 'react';

type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'brand';

const tones: Record<Tone, string> = {
  neutral: 'bg-neutral-100 text-neutral-700',
  info: 'bg-info-100 text-info-700',
  success: 'bg-success-100 text-success-700',
  warning: 'bg-warning-100 text-warning-800',
  danger: 'bg-danger-100 text-danger-700',
  brand: 'bg-brand-100 text-brand-900',
};

/** Badge de statut : toujours un libellé texte, la couleur n'est qu'un renfort (PRD §3.3 C). */
export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={clsx('inline-flex h-6 items-center rounded-full px-2 text-xs font-medium', tones[tone])}>
      {children}
    </span>
  );
}

/** Message de formulaire ou de page ; annoncé aux lecteurs d'écran. */
export function Alert({ tone = 'danger', title, children }: { tone?: Tone; title?: string; children?: ReactNode }) {
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} className={clsx('rounded-md px-4 py-3 text-sm', tones[tone])}>
      {title && <p className="font-semibold">{title}</p>}
      {children && <div className={title ? 'mt-1' : undefined}>{children}</div>}
    </div>
  );
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    // Padding par défaut, sauf si l'appelant en fixe un (ex. « p-0 » pour une liste pleine largeur).
    <section className={clsx('rounded-lg border border-neutral-200 bg-surface shadow-sm', !/(^|\s)p-\d/.test(className ?? '') && 'p-6', className)}>
      {children}
    </section>
  );
}

/** Skeleton de la forme finale (PRD §3.4 : pas de spinner plein écran). */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={clsx('animate-pulse rounded-md bg-neutral-200', className)} />;
}

/** Empty state : titre, explication et action principale. */
export function EmptyState({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-neutral-300 px-6 py-10 text-center">
      <p className="text-lg font-semibold text-neutral-900">{title}</p>
      <p className="max-w-md text-sm text-neutral-700">{description}</p>
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
