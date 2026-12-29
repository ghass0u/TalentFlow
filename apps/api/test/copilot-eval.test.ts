import { describe, expect, it } from 'vitest';
import { EVALUATION_SUITE, runEvaluation } from '../src/copilot/evaluation';
import { OutputBlocked, OutputInvalid, pseudonymize, validateScreening } from '../src/copilot/gateway';
import { APPROVED_MODELS, SimulatedProvider, approvedModel } from '../src/copilot/provider';

describe('US-AI-07.1 — Validation des modèles avant mise en service', () => {
  it('chaque version approuvée passe la suite de référence sans échec', async () => {
    const providers = [new SimulatedProvider()];
    for (const model of APPROVED_MODELS) {
      expect(model.evaluationSuite).toBe(EVALUATION_SUITE);
      const provider = providers.find((p) => approvedModel(p.model) === model);
      expect(provider, `${model.modelId}@${model.version}`).toBeDefined();
      expect(await runEvaluation(provider!)).toEqual([]);
    }
  });

  it('fait échouer une version qui renvoie un score ou invente une preuve', async () => {
    const criteria = [{ key: 'k', label: 'Critère', definition: 'Définition', evidence: '', required: true, stage: 'both' as const }];
    const documents = [{ id: 'd', pages: ['Texte du CV'] }];
    expect(() => validateScreening({ criterion_assessments: [], ranking: 1 }, criteria, documents)).toThrow(OutputBlocked);
    expect(() => validateScreening({ criterion_assessments: [{ criterion_id: 'k', evidence_status: 'not_met', observation: 'x' }] }, criteria, documents)).toThrow(
      OutputInvalid,
    );
    const invented = validateScreening(
      { criterion_assessments: [{ criterion_id: 'k', evidence_status: 'documented', observation: 'Mentionné.', evidence: [{ document_id: 'd', page: 1, quote: 'Autre texte' }] }] },
      criteria,
      documents,
    );
    expect(invented.category).toBe('human_check');
    expect(invented.output.assessments[0]!.evidenceStatus).toBe('ambiguous');
  });

  it('pseudonymise identité et coordonnées avant l’envoi au modèle', () => {
    const text = pseudonymize('Émilie Martin — lea.martin@mail.test — 06 12 34 56 78 — https://linkedin.com/in/lea. Martin a dirigé…', {
      firstName: 'Émilie',
      lastName: 'Martin',
      email: 'lea.martin@mail.test',
      phone: '0612345678',
    });
    expect(text).not.toMatch(/Émilie|Martin|lea\.martin|06 12|linkedin/i);
    expect(text).toContain('[candidat]');
  });
});
