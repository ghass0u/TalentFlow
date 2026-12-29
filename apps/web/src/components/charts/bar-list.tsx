'use client';

import { useId, useState, type ReactNode } from 'react';

export interface BarDatum {
  key: string;
  label: string;
  /** null : pas de barre (échantillon insuffisant), la ligne reste affichée avec son explication. */
  value: number | null;
  /** Valeur affichée à l'extrémité de la barre (un seul nombre). */
  display: string;
  /** Lignes du tooltip et de la vue tableau (détail, échantillon…). */
  details?: { label: string; value: string }[];
}

/**
 * Barres horizontales à série unique (dataviz : barres ≤ 24 px, extrémité
 * arrondie de 4 px, base carrée, valeur à l'extrémité, une couleur de donnée,
 * textes en encres de texte). Tooltip au survol et au focus clavier ; vue
 * tableau équivalente pour l'accessibilité.
 */
export function BarList({ data, caption, valueHeader, rowHeader = 'Étape', emptyHint }: { data: BarDatum[]; caption: string; valueHeader: string; rowHeader?: string; emptyHint?: ReactNode }) {
  const [table, setTable] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const tipId = useId();
  const max = Math.max(0, ...data.map((d) => d.value ?? 0));
  const detailHeaders = data.find((d) => d.details?.length)?.details?.map((d) => d.label) ?? [];

  return (
    <div>
      <div className="mb-3 flex justify-end">
        <button type="button" className="text-sm font-medium text-brand-700 hover:text-brand-800 hover:underline" onClick={() => setTable((t) => !t)} aria-pressed={table}>
          {table ? 'Afficher le graphique' : 'Afficher le tableau'}
        </button>
      </div>
      {table ? (
        <table className="w-full text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr className="border-b border-neutral-200 text-left text-neutral-600">
              <th scope="col" className="py-2 pr-4 font-medium">
                {rowHeader}
              </th>
              <th scope="col" className="py-2 pr-4 text-right font-medium">
                {valueHeader}
              </th>
              {detailHeaders.map((h) => (
                <th key={h} scope="col" className="py-2 pr-4 text-right font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.key} className="border-b border-neutral-100 last:border-0">
                <th scope="row" className="py-2 pr-4 text-left font-normal text-neutral-900">
                  {d.label}
                </th>
                <td className="py-2 pr-4 text-right tabular-nums text-neutral-900">{d.display}</td>
                {detailHeaders.map((h) => (
                  <td key={h} className="py-2 pr-4 text-right tabular-nums text-neutral-700">
                    {d.details?.find((x) => x.label === h)?.value ?? '—'}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <ul className="flex flex-col gap-1" aria-label={caption}>
          {data.map((d) => {
            const pct = d.value !== null && max > 0 ? (d.value / max) * 100 : 0;
            const isActive = active === d.key;
            return (
              <li key={d.key} className="relative">
                <div
                  tabIndex={0}
                  role="group"
                  aria-label={`${d.label} : ${d.display}${d.details?.length ? `, ${d.details.map((x) => `${x.label} ${x.value}`).join(', ')}` : ''}`}
                  aria-describedby={isActive ? tipId : undefined}
                  onMouseEnter={() => setActive(d.key)}
                  onMouseLeave={() => setActive(null)}
                  onFocus={() => setActive(d.key)}
                  onBlur={() => setActive(null)}
                  className="grid grid-cols-[minmax(7rem,11rem)_1fr] items-center gap-3 rounded-sm py-1.5"
                >
                  <span className="truncate text-sm text-neutral-900">{d.label}</span>
                  <span className="flex min-w-0 items-center gap-2 border-l border-chart-grid">
                    {d.value !== null && d.value > 0 && (
                      <span aria-hidden className="h-5 max-h-6 rounded-r-sm bg-chart-1" style={{ width: `calc(${pct}% * 0.85)`, minWidth: 4 }} />
                    )}
                    <span className={d.value === null ? 'text-sm text-neutral-600' : 'text-sm font-medium tabular-nums text-neutral-950'}>{d.display}</span>
                  </span>
                </div>
                {isActive && d.details?.length ? (
                  <div
                    id={tipId}
                    role="tooltip"
                    className="pointer-events-none absolute left-44 top-full z-10 mt-1 rounded-md border border-neutral-200 bg-surface px-3 py-2 text-xs shadow-md"
                  >
                    <p className="font-semibold text-neutral-950">{d.label}</p>
                    {d.details.map((x) => (
                      <p key={x.label} className="text-neutral-700">
                        {x.label} : <span className="tabular-nums text-neutral-950">{x.value}</span>
                      </p>
                    ))}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {emptyHint}
    </div>
  );
}
