'use client';

import Link from 'next/link';
import { PageHeader } from '@/components/layout/app-shell';
import { buttonStyles } from '@/components/ui/button';
import { Card, EmptyState } from '@/components/ui/feedback';
import { hasPermission, useMe } from '@/lib/session';

export default function OverviewPage() {
  const { data: me } = useMe();
  const firstName = me?.user.name.split(' ')[0];

  return (
    <>
      <PageHeader title={`Bonjour ${firstName ?? ''}`.trim()} description={`Vue d’ensemble de ${me?.tenant.name ?? 'votre espace'}`} />
      <div className="grid max-w-5xl gap-6 md:grid-cols-2">
        <Card>
          <h2 className="text-heading-sm font-semibold">Recrutements actifs</h2>
          <div className="mt-4">
            <EmptyState
              title="Aucune offre pour le moment"
              description="La création et la publication d’offres arrivent avec le Lot 1."
            />
          </div>
        </Card>
        <Card>
          <h2 className="text-heading-sm font-semibold">Votre équipe</h2>
          <div className="mt-4">
            <EmptyState
              title="Invitez votre équipe recrutement"
              description="Recruteurs, Hiring Managers et Interviewers accèdent uniquement à ce dont ils ont besoin."
              action={
                hasPermission(me, 'members.invite') ? (
                  <Link href="/app/settings/members" className={buttonStyles()}>
                    Inviter un membre
                  </Link>
                ) : undefined
              }
            />
          </div>
        </Card>
      </div>
    </>
  );
}
