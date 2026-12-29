import { Injectable } from '@nestjs/common';

export type ScanResult = 'clean' | 'infected';

/**
 * Analyse antivirus. En local, sans ClamAV, l'implémentation de développement
 * détecte la signature de test standard EICAR : le parcours « fichier infecté »
 * reste testable. Brancher clamd derrière cette interface en production.
 */
@Injectable()
export class FileScanner {
  private static readonly EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

  async scan(buffer: Buffer): Promise<ScanResult> {
    return buffer.includes(FileScanner.EICAR) ? 'infected' : 'clean';
  }
}
