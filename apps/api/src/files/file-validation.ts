import { ACCEPTED_CV_MIME, MAX_CV_BYTES, type CvMimeType } from '@talentflow/shared';
import { AppError } from '../common/errors';

export interface UploadedFile {
  originalname: string;
  buffer: Buffer;
  size: number;
}

const rejected = (message: string) => new AppError(422, 'FILE_REJECTED', message, { file: [message] });

/**
 * Détermine le type RÉEL du fichier à partir de son contenu (signature), sans se
 * fier à l'extension ni au Content-Type envoyé par le client (PRD §5.3).
 */
export function detectCvType(buffer: Buffer): CvMimeType | null {
  if (buffer.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  const isZip = buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  if (isZip) {
    // Les noms d'entrées d'une archive ZIP sont stockés en clair dans ses en-têtes.
    const head = buffer.toString('latin1');
    if (head.includes('[Content_Types].xml') && head.includes('word/')) {
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    }
  }
  return null;
}

/** Nom de fichier affichable et sûr (sans chemin ni caractères de contrôle). */
export function sanitizeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'document';
  const cleaned = base.replace(/[\u0000-\u001f\u007f"<>|*?:]/g, '_').trim();
  return (cleaned || 'document').slice(0, 180);
}

export function validateCv(file: UploadedFile | undefined): { mimeType: CvMimeType; filename: string } {
  if (!file || file.size === 0) throw rejected('Veuillez joindre un CV.');
  if (file.size > MAX_CV_BYTES) throw rejected('Le fichier dépasse la taille maximale de 20 Mo.');
  const mimeType = detectCvType(file.buffer);
  if (!mimeType) {
    throw rejected(`Format non pris en charge. Formats acceptés : ${Object.values(ACCEPTED_CV_MIME).join(', ')}.`);
  }
  return { mimeType, filename: sanitizeFilename(file.originalname) };
}
