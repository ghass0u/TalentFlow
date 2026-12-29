const dateFmt = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium' });
const dateTimeFmt = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
const relFmt = new Intl.RelativeTimeFormat('fr-FR', { numeric: 'auto' });
const moneyFmt = (currency: string) => new Intl.NumberFormat('fr-FR', { style: 'currency', currency, maximumFractionDigits: 0 });

export const formatDate = (iso: string | null | undefined) => (iso ? dateFmt.format(new Date(iso)) : '—');
export const formatDateTime = (iso: string) => dateTimeFmt.format(new Date(iso));

/** « il y a 3 jours », « aujourd'hui »… avec la date exacte disponible en infobulle. */
export function formatRelative(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const days = Math.floor(diff / 86_400_000);
  if (days < 1) {
    const hours = Math.floor(diff / 3_600_000);
    return hours < 1 ? 'à l’instant' : relFmt.format(-hours, 'hour');
  }
  if (days < 30) return relFmt.format(-days, 'day');
  if (days < 365) return relFmt.format(-Math.floor(days / 30), 'month');
  return relFmt.format(-Math.floor(days / 365), 'year');
}

export function formatSalary(min: number | null | undefined, max: number | null | undefined, currency: string | null | undefined, period: string | null | undefined) {
  if (min == null && max == null) return null;
  const fmt = moneyFmt(currency ?? 'EUR');
  const suffix = { yearly: ' / an', monthly: ' / mois', daily: ' / jour', hourly: ' / heure' }[period ?? 'yearly'] ?? '';
  if (min != null && max != null) return min === max ? `${fmt.format(min)}${suffix}` : `${fmt.format(min)} – ${fmt.format(max)}${suffix}`;
  return min != null ? `À partir de ${fmt.format(min)}${suffix}` : `Jusqu’à ${fmt.format(max!)}${suffix}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} Ko`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} Mo`;
}

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
