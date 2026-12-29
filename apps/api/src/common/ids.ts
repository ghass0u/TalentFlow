import { uuidv7 } from 'uuidv7';

/** Identifiants non séquentiels et triables dans le temps (PRD §5.1). */
export const newId = (): string => uuidv7();
