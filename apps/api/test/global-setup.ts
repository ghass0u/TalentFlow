// @ts-expect-error script JS sans déclarations de types
import { resetDatabase } from '../scripts/reset.mjs';

/** Recrée la base de test une fois par exécution de la suite. */
export default async function setup() {
  await resetDatabase('postgres://talentflow_owner:talentflow_owner@localhost:5432/talentflow_test');
}
