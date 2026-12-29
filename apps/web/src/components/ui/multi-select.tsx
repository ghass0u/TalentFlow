'use client';

import { clsx } from 'clsx';
import { Popover } from 'radix-ui';
import { useId } from 'react';

export interface Option {
  value: string;
  label: string;
}

/** Filtre à sélection multiple (OR au sein de la famille, PRD §3.3 D). */
export function MultiSelect({
  label,
  options,
  selected,
  onChange,
}: {
  label: string;
  options: Option[];
  selected: string[];
  onChange: (values: string[]) => void;
}) {
  const id = useId();
  const count = selected.length;
  return (
    <Popover.Root>
      <Popover.Trigger
        className={clsx(
          'inline-flex h-9 items-center gap-2 rounded-md border px-3 text-sm',
          count ? 'border-brand-600 bg-brand-50 text-brand-900' : 'border-neutral-300 bg-surface text-neutral-900 hover:bg-neutral-100',
        )}
      >
        {label}
        {count > 0 && <span className="tabular rounded-full bg-primary px-1.5 text-xs text-on-primary">{count}</span>}
        <span aria-hidden className="text-xs">▾</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={4} className="z-50 max-h-80 w-64 overflow-y-auto rounded-md border border-neutral-200 bg-surface p-2 shadow-md">
          <fieldset>
            <legend className="px-1 pb-1 text-xs font-medium text-neutral-600">{label}</legend>
            {options.length === 0 && <p className="px-1 py-2 text-sm text-neutral-600">Aucune option</p>}
            {options.map((o) => {
              const checked = selected.includes(o.value);
              return (
                <label key={o.value} htmlFor={`${id}-${o.value}`} className="flex cursor-pointer items-center gap-2 rounded-sm px-1 py-1.5 text-sm hover:bg-neutral-100">
                  <input
                    id={`${id}-${o.value}`}
                    type="checkbox"
                    className="size-4 accent-brand-700"
                    checked={checked}
                    onChange={() => onChange(checked ? selected.filter((v) => v !== o.value) : [...selected, o.value])}
                  />
                  {o.label}
                </label>
              );
            })}
          </fieldset>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Filtres actifs sous forme de chips supprimables + réinitialisation. */
export function ActiveFilters({ chips, onReset }: { chips: { key: string; label: string; onRemove: () => void }[]; onReset: () => void }) {
  if (chips.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2" aria-label="Filtres actifs">
      {chips.map((c) => (
        <button
          key={c.key}
          type="button"
          onClick={c.onRemove}
          className="inline-flex h-7 items-center gap-1 rounded-full bg-neutral-100 px-3 text-xs font-medium text-neutral-900 hover:bg-neutral-200"
          aria-label={`Retirer le filtre ${c.label}`}
        >
          {c.label} <span aria-hidden>✕</span>
        </button>
      ))}
      <button type="button" onClick={onReset} className="text-xs font-medium text-brand-700 underline-offset-2 hover:underline">
        Réinitialiser
      </button>
    </div>
  );
}
