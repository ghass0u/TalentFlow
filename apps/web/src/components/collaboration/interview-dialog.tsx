'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  INTERVIEW_KIND_LABELS,
  INTERVIEW_KINDS,
  scheduleInterviewSchema,
  utcToZonedParts,
  zonedTimeToUtc,
  type InterviewConflictDto,
  type InterviewDto,
  type InterviewKind,
} from '@talentflow/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Alert } from '@/components/ui/feedback';
import { SelectField, TextAreaField, TextField } from '@/components/ui/field';
import { api, ApiError } from '@/lib/api';
import { collabKeys, formatInterviewSlot, timezoneOptions } from '@/lib/collaboration';
import { useDebounced } from '@/lib/hooks';
import { useBusy } from '@/lib/integrations';
import { keys, useActiveMembers } from '@/lib/recruiting';
import { useMe } from '@/lib/session';

const DURATIONS = [15, 30, 45, 60, 90, 120, 180].map((m) => ({ value: String(m), label: m < 60 ? `${m} min` : `${m / 60} h${m % 60 ? ` ${m % 60}` : ''}` }));

function tomorrow(tz: string) {
  return utcToZonedParts(new Date(Date.now() + 86_400_000).toISOString(), tz).date;
}

/**
 * Planifier ou déplacer un entretien (US-07.1). Le fuseau est explicite, les
 * chevauchements des participants sont signalés sans bloquer.
 */
export function InterviewDialog({
  open,
  onClose,
  applicationId,
  candidateName,
  interview,
  suggestedParticipantIds = [],
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  applicationId: string;
  candidateName: string;
  interview?: InterviewDto;
  suggestedParticipantIds?: string[];
  onSaved?: (interview: InterviewDto) => void;
}) {
  const { data: me } = useMe();
  const members = useActiveMembers(me);
  const queryClient = useQueryClient();
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const initialTz = interview?.timezone ?? browserTz;
  const initialParts = interview ? utcToZonedParts(interview.startAt, interview.timezone) : { date: tomorrow(initialTz), time: '10:00' };

  const [kind, setKind] = useState<InterviewKind>(interview?.kind ?? 'video');
  const [date, setDate] = useState(initialParts.date);
  const [time, setTime] = useState(initialParts.time);
  const [duration, setDuration] = useState(
    String(interview ? Math.round((new Date(interview.endAt).getTime() - new Date(interview.startAt).getTime()) / 60_000) : 45),
  );
  const [timezone, setTimezone] = useState(initialTz);
  const [location, setLocation] = useState(interview?.location ?? '');
  const [meetingUrl, setMeetingUrl] = useState(interview?.meetingUrl ?? '');
  const [instructions, setInstructions] = useState(interview?.instructions ?? '');
  const [participants, setParticipants] = useState<string[]>(
    interview?.participants.map((p) => p.id) ?? [...new Set([...(suggestedParticipantIds ?? []), ...(me ? [me.user.id] : [])])],
  );
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [formError, setFormError] = useState<string | null>(null);

  const payload = {
    kind,
    date,
    time,
    durationMinutes: Number(duration),
    timezone,
    location: location || null,
    meetingUrl: meetingUrl || null,
    instructions: instructions || null,
    participantIds: participants,
  };

  // Chaîne stable : un objet recréé à chaque rendu relancerait le debounce en boucle.
  const slotKey = useDebounced(JSON.stringify({ date, time, duration, timezone, participants: participants.join(',') }), 400);
  const slot = JSON.parse(slotKey) as { date: string; time: string; duration: string; timezone: string; participants: string };
  const conflicts = useQuery({
    queryKey: ['interview-conflicts', slotKey, interview?.id],
    queryFn: () =>
      api<InterviewConflictDto[]>('POST', '/v1/interviews/conflicts', {
        date: slot.date,
        time: slot.time,
        durationMinutes: Number(slot.duration),
        timezone: slot.timezone,
        participantIds: slot.participants.split(',').filter(Boolean),
        ...(interview ? { excludeInterviewId: interview.id } : {}),
      }),
    enabled: open && Boolean(slot.date && slot.time && slot.participants),
    retry: false,
  });

  // Disponibilités issues des agendas connectés (journée choisie, sans détail des événements).
  const dayStart = slot.date ? zonedTimeToUtc(slot.date, '00:00', slot.timezone) : null;
  const busy = useBusy(
    open ? slot.participants.split(',').filter(Boolean) : [],
    dayStart?.toISOString() ?? null,
    dayStart ? new Date(dayStart.getTime() + 86_400_000).toISOString() : null,
  );
  const slotStart = slot.date && slot.time ? zonedTimeToUtc(slot.date, slot.time, slot.timezone) : null;
  const slotEnd = slotStart ? new Date(slotStart.getTime() + Number(slot.duration) * 60_000) : null;
  const overlaps = (b: { start: string; end: string }) =>
    slotStart && slotEnd ? new Date(b.start) < slotEnd && new Date(b.end) > slotStart : false;
  const connectedBusy = (busy.data ?? []).filter((b) => b.connected);

  const save = useMutation({
    mutationFn: () =>
      interview
        ? api<InterviewDto>('PATCH', `/v1/interviews/${interview.id}`, { ...payload, version: interview.version })
        : api<InterviewDto>('POST', `/v1/applications/${applicationId}/interviews`, payload),
    onSuccess: (saved) => {
      queryClient.setQueryData(collabKeys.interview(saved.id), saved);
      void queryClient.invalidateQueries({ queryKey: collabKeys.application(applicationId) });
      void queryClient.invalidateQueries({ queryKey: collabKeys.interviews });
      void queryClient.invalidateQueries({ queryKey: keys.candidates });
      onSaved?.(saved);
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        setErrors(err.fields);
        setFormError(err.code === 'VERSION_CONFLICT' ? 'L’entretien a été modifié entre-temps. Fermez et rouvrez cette fenêtre pour repartir de la dernière version.' : err.message);
      } else setFormError('Enregistrement impossible.');
    },
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = scheduleInterviewSchema.safeParse(payload);
    if (!parsed.success) {
      const fieldErrors: Record<string, string[]> = {};
      for (const issue of parsed.error.issues) (fieldErrors[String(issue.path[0])] ??= []).push(issue.message);
      setErrors(fieldErrors);
      setFormError('Certains champs sont à corriger.');
      return;
    }
    setErrors({});
    setFormError(null);
    save.mutate();
  };

  const toggle = (id: string) => setParticipants((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      wide
      title={interview ? 'Modifier l’entretien' : 'Planifier un entretien'}
      description={`Avec ${candidateName}. Les participants reçoivent une invitation calendrier par email.`}
    >
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        {formError && <Alert>{formError}</Alert>}
        <div className="grid gap-4 md:grid-cols-2">
          <SelectField
            label="Type"
            name="kind"
            value={kind}
            onChange={(e) => setKind(e.target.value as InterviewKind)}
            options={INTERVIEW_KINDS.map((k) => ({ value: k, label: INTERVIEW_KIND_LABELS[k] }))}
            errors={errors.kind}
          />
          <SelectField label="Durée" name="durationMinutes" value={duration} onChange={(e) => setDuration(e.target.value)} options={DURATIONS} errors={errors.durationMinutes} />
          <TextField label="Date" name="date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required errors={errors.date} />
          <TextField label="Heure de début" name="time" type="time" value={time} onChange={(e) => setTime(e.target.value)} required errors={errors.time} />
          <SelectField
            label="Fuseau horaire"
            name="timezone"
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
            options={timezoneOptions(timezone)}
            hint={timezone !== browserTz ? `Différent de votre fuseau (${browserTz}).` : undefined}
            errors={errors.timezone}
          />
          <TextField
            label="Lien visio"
            name="meetingUrl"
            type="url"
            placeholder="https://"
            value={meetingUrl}
            onChange={(e) => setMeetingUrl(e.target.value)}
            errors={errors.meetingUrl}
          />
        </div>
        <TextField
          label="Lieu"
          name="location"
          value={location}
          onChange={(e) => setLocation(e.target.value)}
          hint="Adresse, salle ou numéro à appeler. Facultatif pour une visio."
          errors={errors.location}
        />
        <fieldset aria-describedby={errors.participantIds ? 'participants-error' : undefined}>
          <legend className="mb-2 text-sm font-medium text-neutral-900">Participants</legend>
          <div className="grid max-h-44 gap-1 overflow-y-auto rounded-md border border-neutral-200 p-2 md:grid-cols-2">
            {(members.data ?? []).map((m) => (
              <label key={m.userId} className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-neutral-100">
                <input type="checkbox" className="size-4 accent-brand-700" checked={participants.includes(m.userId)} onChange={() => toggle(m.userId)} />
                <span>
                  {m.name}
                  {m.userId === me?.user.id && <span className="text-neutral-600"> (vous)</span>}
                </span>
              </label>
            ))}
          </div>
          {errors.participantIds && (
            <p id="participants-error" className="mt-1 text-sm text-danger-700">
              {errors.participantIds[0]}
            </p>
          )}
        </fieldset>
        {(conflicts.data ?? []).length > 0 && (
          <Alert tone="warning" title="Chevauchement d’agenda">
            <ul className="mt-1 list-disc pl-5">
              {conflicts.data!.map((c) => (
                <li key={`${c.userId}-${c.interviewId}`}>
                  {c.name} a déjà un entretien {formatInterviewSlot(c.startAt, c.endAt, timezone)}.
                </li>
              ))}
            </ul>
            <p className="mt-1">Vous pouvez tout de même enregistrer.</p>
          </Alert>
        )}
        {connectedBusy.length > 0 && (
          <section aria-labelledby="availability-title" className="rounded-md border border-neutral-200 p-3 text-sm">
            <h3 id="availability-title" className="font-medium text-neutral-950">
              Disponibilités (agendas connectés)
            </h3>
            <ul className="mt-2 flex flex-col gap-1">
              {connectedBusy.map((b) => {
                const clash = b.busy.some(overlaps);
                return (
                  <li key={b.userId}>
                    <span className={clash ? 'font-medium text-warning-800' : 'text-neutral-900'}>
                      {b.name} : {clash ? 'occupé·e sur ce créneau' : 'libre sur ce créneau'}
                    </span>
                    {b.busy.length > 0 && (
                      <span className="text-neutral-600">
                        {' '}
                        · occupé·e {b.busy.map((x) => formatInterviewSlot(x.start, x.end, timezone)).join(', ')}
                      </span>
                    )}
                    {b.error && <span className="text-neutral-600"> · {b.error}</span>}
                  </li>
                );
              })}
            </ul>
            <p className="mt-1 text-xs text-neutral-600">Seules les plages occupées sont partagées, jamais le contenu des événements.</p>
          </section>
        )}
        <TextAreaField
          label="Consignes pour les participants"
          name="instructions"
          rows={3}
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          hint="Points à approfondir, déroulé. Visible des participants, pas du candidat."
          className="min-h-20"
          errors={errors.instructions}
        />
        <div className="flex justify-end gap-3">
          <Button type="button" variant="secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" loading={save.isPending}>
            {interview ? 'Enregistrer et prévenir' : 'Planifier'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
