'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useParams, useRouter } from 'next/navigation';
import type { JobDto } from '@talentflow/shared';
import { PageHeader } from '@/components/layout/app-shell';
import { JobForm } from '@/components/recruiting/job-form';
import { Alert, Skeleton } from '@/components/ui/feedback';
import { api } from '@/lib/api';
import { keys, useJob } from '@/lib/recruiting';

export default function EditJobPage() {
  const { jobId } = useParams<{ jobId: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const job = useJob(jobId);

  if (job.isPending) return <Skeleton className="h-96 max-w-[720px]" />;
  if (job.error) return <Alert title="Offre introuvable">{job.error.message}</Alert>;

  return (
    <>
      <PageHeader title="Modifier l’offre" description={job.data.title} />
      <JobForm
        job={job.data}
        submitLabel="Enregistrer"
        onCancel={() => router.push(`/app/jobs/${jobId}?tab=details`)}
        onSubmit={async (values) => {
          const updated = await api<JobDto>('PATCH', `/v1/jobs/${jobId}`, { ...values, version: job.data.version });
          queryClient.setQueryData(keys.job(jobId), updated);
          await queryClient.invalidateQueries({ queryKey: keys.jobs });
          router.push(`/app/jobs/${jobId}?tab=details`);
        }}
      />
    </>
  );
}
