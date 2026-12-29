'use client';

import { DropdownMenu } from 'radix-ui';
import type { ReactNode } from 'react';

export interface MenuItem {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  hint?: string;
  danger?: boolean;
}

export interface MenuSection {
  label?: string;
  items: MenuItem[];
}

/** Menu d'actions accessible au clavier (alternative au glisser-déposer, PRD §3.3 B). */
export function ActionMenu({ trigger, sections, label }: { trigger: ReactNode; sections: MenuSection[]; label: string }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild aria-label={label}>
        {trigger}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          className="z-50 min-w-56 rounded-md border border-neutral-200 bg-surface p-1 shadow-md"
        >
          {sections.map((section, i) => (
            <DropdownMenu.Group key={i}>
              {i > 0 && <DropdownMenu.Separator className="my-1 h-px bg-neutral-200" />}
              {section.label && (
                <DropdownMenu.Label className="px-2 py-1 text-xs font-medium text-neutral-600">{section.label}</DropdownMenu.Label>
              )}
              {section.items.map((item) => (
                <DropdownMenu.Item
                  key={item.label}
                  disabled={item.disabled}
                  onSelect={item.onSelect}
                  className={`flex cursor-pointer select-none flex-col rounded-sm px-2 py-1.5 text-sm outline-none data-[disabled]:cursor-not-allowed data-[disabled]:text-neutral-500 data-[highlighted]:bg-brand-50 ${item.danger ? 'text-danger-700' : 'text-neutral-900'}`}
                >
                  {item.label}
                  {item.hint && <span className="text-xs text-neutral-600">{item.hint}</span>}
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Group>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
