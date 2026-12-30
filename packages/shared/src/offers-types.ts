import type { EmploymentType, SalaryPeriod } from './recruiting';
import type { JobCloseReason, OfferDeclineReason, OfferSendChannel, OfferStatus } from './offers';

export interface OfferTermsDto {
  salaryAmount: number;
  currency: string;
  salaryPeriod: SalaryPeriod;
  variableAmount: number | null;
  contractType: EmploymentType;
  startDate: string;
  validUntil: string;
  location: string | null;
  benefits: string | null;
  note: string | null;
}

export interface OfferVersionDto {
  number: number;
  terms: OfferTermsDto;
  createdAt: string;
  createdBy: string | null;
  /** Ce qui a changé par rapport à la version précédente (libellés de champs). */
  changes: string[];
  documentName: string;
}

export interface OfferEventDto {
  id: string;
  type: string;
  label: string;
  actorName: string | null;
  comment: string | null;
  version: number;
  at: string;
}

export interface OfferDto {
  id: string;
  applicationId: string;
  jobId: string;
  jobTitle: string;
  candidateName: string;
  status: OfferStatus;
  version: number;
  current: OfferVersionDto;
  versions: OfferVersionDto[];
  approverIds: string[];
  approvedBy: string | null;
  approvedAt: string | null;
  sentAt: string | null;
  sentChannel: OfferSendChannel | null;
  sentVersion: number | null;
  decidedAt: string | null;
  declineReason: OfferDeclineReason | null;
  withdrawReason: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  events: OfferEventDto[];
  /** Actions possibles pour l'utilisateur courant (l'API vérifie à nouveau). */
  can: { edit: boolean; submit: boolean; approve: boolean; send: boolean; record: boolean; withdraw: boolean };
}

export interface ApplicationOffersDto {
  canCreate: boolean;
  /** Raison pour laquelle aucune offre ne peut être créée (étape, offre en cours…). */
  blocker: string | null;
  offers: OfferDto[];
}

export interface ClosureApplicationDto {
  applicationId: string;
  candidateName: string;
  stageName: string;
  stageCategory: string;
  daysInStage: number;
  openOffer: { id: string; status: OfferStatus } | null;
  hasEmail: boolean;
  restricted: boolean;
}

export interface JobClosureDto {
  jobId: string;
  version: number;
  status: string;
  openings: number;
  hired: number;
  active: ClosureApplicationDto[];
  /** Offres en cours qui empêchent la clôture tant qu'elles ne sont pas retirées ou conclues. */
  blockingOffers: number;
  defaultTemplateId: string | null;
  templates: { id: string; name: string }[];
}

export interface JobClosureResultDto {
  rejected: number;
  kept: number;
  emailsQueued: number;
  skippedEmails: { applicationId: string; reason: string }[];
  reasonCode: JobCloseReason;
}
