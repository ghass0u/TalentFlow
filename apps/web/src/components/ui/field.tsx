import { clsx } from 'clsx';
import { useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';

interface FieldShellProps {
  id: string;
  label: string;
  hint?: ReactNode;
  errors?: string[];
  children: ReactNode;
}

/** Libellé persistant, aide et erreur associées au champ (aria-describedby). */
function FieldShell({ id, label, hint, errors, children }: FieldShellProps) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-neutral-900">
        {label}
      </label>
      {children}
      {hint && !errors?.length && (
        <p id={`${id}-hint`} className="text-sm text-neutral-600">
          {hint}
        </p>
      )}
      {errors?.length ? (
        <p id={`${id}-error`} className="text-sm text-danger-700">
          {errors.join(' · ')}
        </p>
      ) : null}
    </div>
  );
}

const controlClass = (invalid: boolean) =>
  clsx(
    'h-10 w-full rounded-md border bg-surface px-3 text-md text-neutral-950',
    'placeholder:text-neutral-600',
    invalid ? 'border-danger-700' : 'border-neutral-300 hover:border-neutral-500',
  );

interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  name: string;
  hint?: ReactNode;
  errors?: string[];
}

export function TextField({ label, hint, errors, className, ...props }: TextFieldProps) {
  const id = useId();
  const invalid = Boolean(errors?.length);
  return (
    <FieldShell id={id} label={label} hint={hint} errors={errors}>
      <input
        id={id}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${id}-error` : hint ? `${id}-hint` : undefined}
        className={clsx(controlClass(invalid), className)}
        {...props}
      />
    </FieldShell>
  );
}

interface SelectFieldProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label: string;
  name: string;
  hint?: ReactNode;
  errors?: string[];
  options: { value: string; label: string }[];
}

export function SelectField({ label, hint, errors, options, className, ...props }: SelectFieldProps) {
  const id = useId();
  const invalid = Boolean(errors?.length);
  return (
    <FieldShell id={id} label={label} hint={hint} errors={errors}>
      <select
        id={id}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${id}-error` : hint ? `${id}-hint` : undefined}
        className={clsx(controlClass(invalid), className)}
        {...props}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </FieldShell>
  );
}
