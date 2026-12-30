import { Inject, Injectable, Logger } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { APP_CONFIG, type AppConfig } from '../config/config';

/** Clé de développement : jamais utilisée en production (la configuration l'interdit). */
const DEV_KEY = createHash('sha256').update('talentflow-dev-only-integrations-key').digest();

function parseKey(raw: string): Buffer {
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error('INTEGRATIONS_KEY doit contenir 32 octets encodés en base64.');
  return key;
}

/**
 * Chiffrement des jetons OAuth (AES-256-GCM). Format : `v1.<iv>.<tag>.<données>`
 * en base64url. Une clé précédente reste acceptée en lecture pour la rotation.
 */
@Injectable()
export class TokenCipher {
  private readonly logger = new Logger('TokenCipher');
  private readonly key: Buffer;
  private readonly previous: Buffer | null;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    if (config.INTEGRATIONS_KEY) {
      this.key = parseKey(config.INTEGRATIONS_KEY);
    } else {
      this.key = DEV_KEY;
      if (config.NODE_ENV === 'development') this.logger.warn('INTEGRATIONS_KEY absente : clé de développement utilisée.');
    }
    this.previous = config.INTEGRATIONS_KEY_PREVIOUS ? parseKey(config.INTEGRATIONS_KEY_PREVIOUS) : null;
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
  }

  decrypt(payload: string): string {
    const [version, iv, tag, data] = payload.split('.');
    if (version !== 'v1' || !iv || !tag || !data) throw new Error('Jeton chiffré illisible');
    for (const key of [this.key, this.previous]) {
      if (!key) continue;
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
        decipher.setAuthTag(Buffer.from(tag, 'base64url'));
        return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
      } catch {
        // Clé suivante.
      }
    }
    throw new Error('Jeton chiffré illisible');
  }

  encryptJson(value: unknown): string {
    return this.encrypt(JSON.stringify(value));
  }

  decryptJson<T>(payload: string): T {
    return JSON.parse(this.decrypt(payload)) as T;
  }
}
