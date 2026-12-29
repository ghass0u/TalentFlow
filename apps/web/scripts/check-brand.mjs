// Vérifie que les logos servis et le composant <Logo> restent fidèles au pack
// de marque officiel (docs/brand/assets). Lancé par `pnpm test`.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const official = join(root, '../../docs/brand/assets');
const served = join(root, 'public/brand');
const component = readFileSync(join(root, 'src/components/layout/logo.tsx'), 'utf8');
const errors = [];

for (const file of readdirSync(official).filter((f) => f.endsWith('.svg'))) {
  const source = readFileSync(join(official, file), 'utf8');
  let copy;
  try {
    copy = readFileSync(join(served, file), 'utf8');
  } catch {
    errors.push(`${file} absent de public/brand`);
    continue;
  }
  if (copy !== source) errors.push(`public/brand/${file} diffère du fichier officiel`);

  const viewBox = source.match(/viewBox="([^"]+)"/)[1];
  if (!component.includes(`viewBox="${viewBox}"`)) errors.push(`${file} : viewBox ${viewBox} absent du composant`);
  for (const [, d] of source.matchAll(/<path d="([^"]+)"/g)) {
    if (!component.includes(`'${d}'`)) errors.push(`${file} : tracé modifié ou absent du composant`);
  }
  for (const [, fill] of source.matchAll(/fill="(#[0-9A-Fa-f]{6})"/g)) {
    if (!component.toUpperCase().includes(`'${fill.toUpperCase()}'`)) errors.push(`${file} : couleur ${fill} absente du composant`);
  }
  const transform = source.match(/transform="([^"]+)"/);
  if (transform && !component.includes(`transform="${transform[1]}"`)) errors.push(`${file} : transform ${transform[1]} absent`);
  const text = source.match(/<text ([^>]+)>([^<]+)<\/text>/);
  if (text) {
    const attrs = Object.fromEntries([...text[1].matchAll(/([\w-]+)="([^"]+)"/g)].map((m) => [m[1], m[2]]));
    const jsx = { x: 'x', y: 'y', 'text-anchor': 'textAnchor', 'font-size': 'fontSize', 'font-weight': 'fontWeight', 'letter-spacing': 'letterSpacing' };
    for (const [attr, prop] of Object.entries(jsx)) {
      if (attrs[attr] && !component.includes(`${prop}="${attrs[attr]}"`)) errors.push(`${file} : ${attr}="${attrs[attr]}" absent du composant`);
    }
    if (!component.includes(`'${attrs['font-family']}'`)) errors.push(`${file} : pile de polices du logotype modifiée`);
    if (!component.includes(`>\n          ${text[2]}\n`) && !component.includes(`>${text[2]}<`)) errors.push(`${file} : texte « ${text[2]} » absent`);
  }
}

if (errors.length) {
  console.error('Écarts avec le pack de marque :\n- ' + errors.join('\n- '));
  process.exit(1);
}
console.log('Logos conformes au pack de marque.');
