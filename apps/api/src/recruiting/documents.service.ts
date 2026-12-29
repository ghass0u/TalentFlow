import { Injectable, Logger } from '@nestjs/common';
import type { ReadStream } from 'node:fs';
import { and, eq } from 'drizzle-orm';
import type { DocumentDto } from '@talentflow/shared';
import { AuditService } from '../audit/audit.service';
import { OutboxService } from '../outbox/outbox.service';
import type { AuthContext } from '../auth/session.service';
import { AppError, Errors } from '../common/errors';
import { newId } from '../common/ids';
import { DbService, type Tx } from '../db/db.service';
import { candidateDocuments } from '../db/schema';
import { validateCv, type UploadedFile } from '../files/file-validation';
import { FileScanner } from '../files/scanner.service';
import { FileStorage } from '../files/storage.service';
import { RecruitingAccess } from './access';

export const toDocumentDto = (d: typeof candidateDocuments.$inferSelect): DocumentDto => ({
  id: d.id,
  filename: d.filename,
  mimeType: d.mimeType,
  size: d.size,
  scanStatus: d.scanStatus,
  createdAt: d.createdAt.toISOString(),
});

export interface PreparedFile {
  buffer: Buffer;
  filename: string;
  mimeType: string;
  size: number;
}

/** Documents candidats (CV) : validation du type réel, taille, analyse, stockage hors base. */
@Injectable()
export class DocumentsService {
  private readonly logger = new Logger(DocumentsService.name);

  constructor(
    private readonly db: DbService,
    private readonly access: RecruitingAccess,
    private readonly storage: FileStorage,
    private readonly scanner: FileScanner,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  /**
   * Valide et analyse le fichier AVANT toute écriture en base. Un fichier
   * infecté est refusé et n'est jamais stocké.
   */
  async prepare(file: UploadedFile | undefined): Promise<PreparedFile> {
    const { mimeType, filename } = validateCv(file);
    if ((await this.scanner.scan(file!.buffer)) === 'infected') {
      throw new AppError(422, 'FILE_REJECTED', 'Ce fichier a été bloqué par l’analyse antivirus.', {
        file: ['Fichier bloqué par l’analyse antivirus'],
      });
    }
    return { buffer: file!.buffer, filename, mimeType, size: file!.size };
  }

  /** Enregistre un fichier préparé, dans la transaction appelante. */
  async attach(
    tx: Tx,
    params: { tenantId: string; candidateId: string; applicationId?: string | null; uploadedBy: string | null; file: PreparedFile },
  ): Promise<DocumentDto> {
    const { key, checksum } = await this.storage.put(params.tenantId, params.file.buffer);
    try {
      const [doc] = await tx
        .insert(candidateDocuments)
        .values({
          id: newId(),
          tenantId: params.tenantId,
          candidateId: params.candidateId,
          applicationId: params.applicationId ?? null,
          storageKey: key,
          filename: params.file.filename,
          mimeType: params.file.mimeType,
          size: params.file.size,
          checksum,
          scanStatus: 'clean',
          uploadedBy: params.uploadedBy,
        })
        .returning();
      await this.audit.record(tx, {
        tenantId: params.tenantId,
        actorId: params.uploadedBy,
        action: 'document.uploaded',
        resourceType: 'candidate_document',
        resourceId: doc!.id,
        metadata: { candidateId: params.candidateId, mimeType: params.file.mimeType, size: params.file.size },
      });
      // Extraction du texte (Copilot) hors de la requête : sans effet sur le dépôt si elle échoue.
      await this.outbox.enqueue(tx, params.tenantId, { type: 'document.extract', payload: { documentId: doc!.id } });
      return toDocumentDto(doc!);
    } catch (err) {
      await this.storage.remove(key).catch((e) => this.logger.warn(`Nettoyage du fichier impossible : ${String(e)}`));
      throw err;
    }
  }

  async upload(auth: AuthContext, candidateId: string, file: UploadedFile | undefined): Promise<DocumentDto> {
    const prepared = await this.prepare(file);
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await this.access.getCandidate(tx, auth, candidateId);
      return this.attach(tx, { tenantId: auth.tenantId, candidateId, uploadedBy: auth.userId, file: prepared });
    });
  }

  async open(
    auth: AuthContext,
    candidateId: string,
    documentId: string,
    requestId: string | null,
  ): Promise<{ stream: ReadStream; filename: string; mimeType: string; size: number }> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      await this.access.getCandidate(tx, auth, candidateId);
      const [doc] = await tx
        .select()
        .from(candidateDocuments)
        .where(and(eq(candidateDocuments.id, documentId), eq(candidateDocuments.candidateId, candidateId)));
      if (!doc || doc.scanStatus !== 'clean') throw Errors.notFound();
      await this.audit.record(tx, {
        tenantId: auth.tenantId,
        actorId: auth.userId,
        action: 'document.downloaded',
        resourceType: 'candidate_document',
        resourceId: doc.id,
        requestId,
      });
      return { stream: this.storage.read(doc.storageKey), filename: doc.filename, mimeType: doc.mimeType, size: doc.size };
    });
  }
}
