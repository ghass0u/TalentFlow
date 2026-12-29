/**
 * Extraction du texte des CV, page par page (prérequis du Copilot, reporté du Lot 1).
 * PDF via pdf.js (unpdf), DOCX via mammoth (sans pagination : une seule « page »).
 * Les documents sont des données non fiables : leur texte n'est jamais interprété
 * comme une instruction.
 */
export type ExtractionStatus = 'ok' | 'empty' | 'failed' | 'unsupported';
export interface ExtractionResult {
  status: ExtractionStatus;
  pages: string[];
}

const MAX_PAGES = 30;
const MAX_CHARS_PER_PAGE = 20_000;

function clean(text: string): string {
  return text
    .replace(/\u0000/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_CHARS_PER_PAGE);
}

export async function extractPages(buffer: Buffer, mimeType: string): Promise<ExtractionResult> {
  try {
    if (mimeType === 'application/pdf') {
      const { extractText, getDocumentProxy } = await import('unpdf');
      const pdf = await getDocumentProxy(new Uint8Array(buffer));
      const { text } = await extractText(pdf, { mergePages: false });
      const pages = (text as string[]).slice(0, MAX_PAGES).map(clean);
      return { status: pages.some((p) => p.length > 0) ? 'ok' : 'empty', pages };
    }
    if (mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      const mammoth = await import('mammoth');
      const { value } = await mammoth.extractRawText({ buffer });
      const page = clean(value);
      return { status: page ? 'ok' : 'empty', pages: [page] };
    }
    return { status: 'unsupported', pages: [] };
  } catch {
    // Fichier chiffré, corrompu ou non lisible : signalé, jamais interprété comme une absence de compétence.
    return { status: 'failed', pages: [] };
  }
}

/** Normalisation utilisée pour comparer une citation au texte source. */
export function normalizeForMatch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’‘`]/g, "'")
    .replace(/[“”«»]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}
