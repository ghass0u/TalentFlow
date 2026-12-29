import { describe, expect, it } from 'vitest';
import { protectedTermIn, renderTemplate, scorecardCriterionSchema, utcToZonedParts, zonedTimeToUtc } from './collaboration';

describe('zonedTimeToUtc', () => {
  it('convertit une heure de Paris en hiver et en été', () => {
    expect(zonedTimeToUtc('2027-01-12', '14:30', 'Europe/Paris')!.toISOString()).toBe('2027-01-12T13:30:00.000Z');
    expect(zonedTimeToUtc('2027-07-12', '14:30', 'Europe/Paris')!.toISOString()).toBe('2027-07-12T12:30:00.000Z');
  });

  it('refuse une heure qui n’existe pas au passage à l’heure d’été', () => {
    // 28 mars 2027 : 02:00 → 03:00 à Paris.
    expect(zonedTimeToUtc('2027-03-28', '02:30', 'Europe/Paris')).toBeNull();
    expect(zonedTimeToUtc('2027-03-28', '03:00', 'Europe/Paris')!.toISOString()).toBe('2027-03-28T01:00:00.000Z');
  });

  it('retient la première occurrence d’une heure ambiguë (retour à l’heure d’hiver)', () => {
    // 31 octobre 2027 : 03:00 → 02:00 à Paris, 02:30 existe deux fois.
    expect(zonedTimeToUtc('2027-10-31', '02:30', 'Europe/Paris')!.toISOString()).toBe('2027-10-31T00:30:00.000Z');
  });

  it('fonctionne pour d’autres fuseaux et fait l’aller-retour', () => {
    const d = zonedTimeToUtc('2027-02-01', '09:00', 'America/New_York')!;
    expect(d.toISOString()).toBe('2027-02-01T14:00:00.000Z');
    expect(utcToZonedParts(d.toISOString(), 'America/New_York')).toEqual({ date: '2027-02-01', time: '09:00' });
  });
});

describe('renderTemplate', () => {
  it('résout les variables connues et signale les manquantes et les inconnues', () => {
    const r = renderTemplate('Bonjour {{ candidat.prenom }}, {{offre.titre}} le {{entretien.date}} {{salaire}}', {
      'candidat.prenom': 'Léa',
      'offre.titre': 'Designer',
    });
    expect(r.text).toBe('Bonjour Léa, Designer le {{entretien.date}} {{salaire}}');
    expect(r.missing).toEqual(['entretien.date']);
    expect(r.unknown).toEqual(['salaire']);
  });
});

describe('critères de scorecard', () => {
  it('refuse les critères qui portent sur la personne', () => {
    expect(protectedTermIn('Personnalité')).toBe('personnalit');
    expect(protectedTermIn('Culture fit')).toBe('culture fit');
    const bad = scorecardCriterionSchema.safeParse({ label: 'Situation familiale', definition: 'Disponibilité', required: true });
    expect(bad.success).toBe(false);
  });

  it('accepte des compétences liées au poste', () => {
    for (const label of ['Maîtrise du langage SQL', 'Orientation client', 'Politique tarifaire', 'Communication liée au poste']) {
      expect(protectedTermIn(label)).toBeNull();
    }
  });
});
