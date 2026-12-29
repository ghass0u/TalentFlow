/**
 * Logos officiels TalentFlow (docs/brand/BRAND-GUIDELINES.md).
 *
 * Le balisage reprend à l'identique les fichiers de apps/web/public/brand/
 * (viewBox, tracés, couleurs et attributs du logotype) : `pnpm --filter
 * @talentflow/web test` vérifie qu'ils ne divergent pas. Le SVG est intégré
 * dans la page plutôt que chargé par <img> : le logotype peut ainsi utiliser
 * l'Inter de l'application. Ne pas redessiner, déformer, recolorer, ni ajouter
 * d'effet ou de variante.
 *
 * Variantes prévues par le guide :
 * - horizontal, sur fond clair (encre) ou sombre (blanc cassé) : logo principal ;
 * - stacked, sur fond clair uniquement (le pack ne fournit pas de version blanche) ;
 * - mark, sur fond clair ou sombre : favicon et emplacements compacts.
 */

export const LOGO_INK = '#111426';
export const LOGO_WHITE = '#F7F6F2';

/** Tracés du symbole TF, communs à toutes les variantes. */
export const MARK_PATHS = [
  'M18 45C29 20 44 8 68 8h70c-7 15-19 24-37 24H72c-12 0-19 5-26 16L32 61H8z',
  'M43 76c10-23 25-35 48-35h47c-7 15-19 24-37 24H96c-11 0-18 5-24 15L56 92H32z',
] as const;

const WORDMARK_FONT = 'Inter, Manrope, Arial, sans-serif';

/** Hauteur minimale du logo complet : en dessous, le guide impose le symbole seul. */
export const MIN_WORDMARK_HEIGHT = 24;

type Tone = 'light' | 'dark';
type LogoProps =
  | { variant?: 'horizontal'; tone?: Tone; height?: number; className?: string; decorative?: boolean }
  | { variant: 'stacked'; tone?: 'light'; height?: number; className?: string; decorative?: boolean }
  | { variant: 'mark'; tone?: Tone; height?: number; className?: string; decorative?: boolean };

function Mark({ fill }: { fill: string }) {
  return (
    <g fill={fill}>
      {MARK_PATHS.map((d) => (
        <path key={d} d={d} />
      ))}
    </g>
  );
}

/**
 * `tone` désigne le fond sur lequel le logo est posé : `light` donne le logo
 * encre, `dark` le logo blanc cassé. `decorative` masque le logo aux lecteurs
 * d'écran quand le nom est déjà écrit à côté.
 */
export function Logo(props: LogoProps) {
  const { variant = 'horizontal', tone = 'light', className, decorative = false } = props;
  const fill = tone === 'dark' ? LOGO_WHITE : LOGO_INK;
  const a11y = decorative ? ({ 'aria-hidden': true } as const) : ({ role: 'img', 'aria-label': 'TalentFlow' } as const);

  if (variant === 'mark') {
    const height = props.height ?? 28;
    return (
      <svg data-tf-logo xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 120" height={height} width={(height * 160) / 120} className={className} {...a11y}>
        <Mark fill={fill} />
      </svg>
    );
  }

  if (variant === 'stacked') {
    const height = Math.max(props.height ?? 96, MIN_WORDMARK_HEIGHT * 2);
    return (
      <svg data-tf-logo xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 220" height={height} width={(height * 360) / 220} className={className} {...a11y}>
        <g fill={LOGO_INK} transform="translate(100 22)">
          {MARK_PATHS.map((d) => (
            <path key={d} d={d} />
          ))}
        </g>
        <text x="180" y="183" textAnchor="middle" fill={LOGO_INK} fontFamily={WORDMARK_FONT} fontSize="48" fontWeight="500" letterSpacing="-2">
          TalentFlow
        </text>
      </svg>
    );
  }

  const height = Math.max(props.height ?? 32, MIN_WORDMARK_HEIGHT);
  return (
    <svg data-tf-logo xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 120" height={height} width={(height * 640) / 120} className={className} {...a11y}>
      <Mark fill={fill} />
      <text x="174" y="82" fill={fill} fontFamily={WORDMARK_FONT} fontSize="68" fontWeight="500" letterSpacing="-3">
        TalentFlow
      </text>
    </svg>
  );
}
