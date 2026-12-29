import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { createReadStream, type ReadStream } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { newId } from '../common/ids';

/**
 * Stockage des fichiers hors base (PRD §1.6) : la base ne garde que les
 * métadonnées. Implémentation locale sur disque, interchangeable avec un
 * stockage objet S3 en région UE.
 */
@Injectable()
export class FileStorage {
  private readonly root: string;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.root = isAbsolute(config.STORAGE_DIR) ? config.STORAGE_DIR : resolve(process.cwd(), config.STORAGE_DIR);
  }

  async put(tenantId: string, buffer: Buffer): Promise<{ key: string; checksum: string }> {
    const key = `${tenantId}/${newId()}`;
    const path = this.pathFor(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, buffer, { mode: 0o600 });
    return { key, checksum: createHash('sha256').update(buffer).digest('hex') };
  }

  read(key: string): ReadStream {
    return createReadStream(this.pathFor(key));
  }

  async readBuffer(key: string): Promise<Buffer> {
    return readFile(this.pathFor(key));
  }

  async remove(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }

  private pathFor(key: string): string {
    const path = resolve(join(this.root, key));
    if (!path.startsWith(this.root + sep)) throw new Error('Clé de stockage invalide');
    return path;
  }
}
