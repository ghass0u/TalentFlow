# TalentFlow — Brand assets & implementation notes

## Brand direction
TalentFlow is a modern B2B talent acquisition / ATS product. The identity should feel clear, capable, contemporary and calm — not playful or overly corporate.

## Logo concept
The symbol is an abstract, two-stroke monogram inspired by **T** and **F**, with forward-moving, fluid cuts. It represents the flow between talent, recruiters and hiring stages. Pair it with the `TalentFlow` wordmark for the primary lockup.

The supplied SVGs are editable vector assets. Use them as-is; do not redraw, stretch, skew, recolor arbitrarily, or add effects.

## Included assets
- `assets/talentflow-logo-horizontal.svg` — primary logo for light backgrounds.
- `assets/talentflow-logo-horizontal-white.svg` — reversed logo for dark backgrounds.
- `assets/talentflow-logo-stacked.svg` — centered / compact composition.
- `assets/talentflow-mark.svg` — symbol only, for favicon or compact placements.
- `assets/talentflow-mark-white.svg` — white symbol for dark surfaces.

## Color palette
| Token | Hex | Usage |
|---|---|---|
| Ink / Navy | `#111426` | Primary logo, headings, dark UI |
| Soft Lavender | `#9AA8FF` | Accent, selected states, subtle highlights |
| Off-white | `#F7F6F2` | Warm light surface and reversed logo |

Use the navy logo on light backgrounds and the white logo on dark navy backgrounds. Lavender is an accent, not the default logo color.

## Typography
Preferred UI / brand typeface: **Inter**. Manrope is an acceptable alternative. The SVG wordmark includes a font stack; for the closest match, load Inter in the application. Use medium weight for the wordmark and avoid overly tight tracking in surrounding UI typography.

## Usage rules
- Keep clear space around the logo at least equal to the height of the symbol's lower stroke.
- Do not place the navy logo on a low-contrast dark surface.
- Do not add gradients, shadows, outlines, bevels or animations to the logo.
- Do not use the full wordmark at tiny sizes; use the symbol alone where necessary.
- Keep the symbol's proportions intact.

## Suggested implementation
```tsx
<img src="/assets/talentflow-logo-horizontal.svg" alt="TalentFlow" />
```
For a dark header, use `talentflow-logo-horizontal-white.svg`. For a favicon or compact app tile, use `talentflow-mark.svg` (or its white variant on dark surfaces).

## Design intent for Codex / Claude Code
Treat these assets and tokens as the source of truth when implementing the TalentFlow interface. Build a restrained B2B SaaS UI around them: generous whitespace, clear hierarchy, subtle borders, accessible contrast, and lavender used sparingly for emphasis. Do not invent a different logo or modify the supplied SVG paths.
