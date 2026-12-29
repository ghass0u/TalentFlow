import { describe, expect, it } from 'vitest';
import { can } from './permissions';
import { signupSchema } from './schemas';

describe('can', () => {
  it("réserve l'invitation aux Admins", () => {
    expect(can('admin', 'members.invite')).toBe(true);
    expect(can('recruiter', 'members.invite')).toBe(false);
    expect(can('interviewer', 'members.invite')).toBe(false);
  });
});

describe('signupSchema', () => {
  it("normalise l'email et le slug", () => {
    const r = signupSchema.parse({
      name: ' Alice ',
      email: '  Alice@Example.COM ',
      password: 'correct-horse-battery',
      organizationName: 'Acme',
      slug: 'Acme-RH',
    });
    expect(r.email).toBe('alice@example.com');
    expect(r.slug).toBe('acme-rh');
    expect(r.name).toBe('Alice');
  });

  it('refuse un slug invalide', () => {
    expect(signupSchema.safeParse({ name: 'a', email: 'a@b.co', password: 'x'.repeat(12), organizationName: 'Ac', slug: '-bad' }).success).toBe(false);
  });
});
