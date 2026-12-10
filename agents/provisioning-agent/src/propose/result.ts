// agents/provisioning-agent/src/propose/result.ts
// The result of `propose`: the result of the kit, and one member of this use case. `plan_check` is the record of the hire of the Policy Desk, or null when no escrow was posted. The person who approves
// a proposal reads the verdict in the document (`document.verdict_record`), and this member shows the hire that paid for it: the desk, its advert, the escrow, and the eight checks of the receipt.
import { failedProposalResult, proposedResult } from '@vsa/usecase-kit/buyer';
import type { ProposalPieces } from '@vsa/usecase-kit/buyer';
import type { Decision, FailedProposalResult, ProposedResult, SubJob } from '@vsa/usecase-kit/protocol';
import type { PlanCheckRecord } from './ports.ts';

/** The member that the Provisioning Agent adds to a proposal result. */
export interface ProvisioningMembers {
  readonly plan_check: PlanCheckRecord | null;
}

export type ProvisioningProposal = ProposedResult & ProvisioningMembers;
export type ProvisioningFailed = FailedProposalResult & ProvisioningMembers;
export type ProvisioningResult = ProvisioningProposal | ProvisioningFailed;

/** What the job holds for its result while it runs: the decisions in their order, the sub-jobs that were paid and accepted, and the record of the plan check. */
export interface Held {
  readonly decisions: readonly Decision[];
  readonly sub_jobs: readonly SubJob[];
  readonly plan_check: PlanCheckRecord | null;
}

const CODE_FORM = /^[a-z0-9_]{1,64}$/;

/** A reason with the form of a code, or `internal` for anything else. */
export function reasonOf(code: unknown): string {
  return typeof code === 'string' && CODE_FORM.test(code) ? code : 'internal';
}

/** The pieces for the kit. The service stamps `fault_mode`: the job writes the empty text. */
function piecesOf(held: Held): ProposalPieces {
  return { use_case: 'cloud-provisioning', decisions: held.decisions, sub_jobs: held.sub_jobs, fault_mode: '' };
}

/** A failed result with what the job held when it stopped. */
export function failedProvisioning(held: Held, reason: unknown): ProvisioningFailed {
  return { ...failedProposalResult(piecesOf(held), reasonOf(reason)), plan_check: held.plan_check };
}

/** The proposal for the document, with a new salt and its digest. A document that makes no proposal gives a failed result with `bad_document`. */
export function proposedProvisioning(document: unknown, held: Held): ProvisioningResult {
  return { ...proposedResult(document, piecesOf(held)), plan_check: held.plan_check };
}
