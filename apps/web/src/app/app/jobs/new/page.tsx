'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import type { JobDto } from '@talentflow/shared';
import { PageHeader } from '@/components/layout/app-shell';
import { JobForm } from '@/components/recruiting/job-form';
import { api } from '@/lib/api';
import { keys } from '@/lib/recruiting';

export default function NewJobPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  return (
    <>
      <PageHeader title="Nouvelle offre" description="L’offre est créée en brouillon. Vous la publierez quand elle sera prête." />
      <JobForm
        submitLabel="Créer le brouillon"
        onCancel={() => router.push('/app/jobs')}
        onSubmit={async (values) => {
          const job = await api<JobDto>('POST', '/v1/jobs', values);
          await queryClient.invalidateQueries({ queryKey: keys.jobs });
          router.push(`/app/jobs/${job.id}?tab=details`);
        }}
      />
    </>
  );
}
