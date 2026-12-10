// agents/provisioning-agent/src/check/check.ts
// The plan check: the hire of the Policy Desk for one plan, paid from the vault of the delegation that the hirer gave. The steps, in this order:
//
//   1. A caller that hung up, and a deadline that leaves less than `PLAN_CHECK_RESERVE_MS`, stop the plan check before anything is read or paid.
//   2. The reader of the desk gives the one advert of the Policy Desk that the operator set (see desk.ts). No advert, and a source that cannot be read, end the plan check: nothing is paid.
//   3. The hire, through `hireCounterparty` of the kit, with the plan check message: the DID of this agent as the sender, the delegation, and the plan. The kit reads the advert on the chain again, holds its
//      agent and its capability to the desk, checks the three limits, and pays from the vault. The judge (judge.ts) decides on the delivery.
//   4. The end. A completed hire whose verdict the judge accepted is `accepted`, with the proposal document. Every other end is `failed` with its code.
//
// This version has no dispute path. A verdict that the judge does not accept ends the plan check as `failed`, and no challenge is filed: the escrow stays as the hire kit left it, and the janitor of the
// paying key takes back what the terms of the escrow give back.
import { checkLimits, hireCounterparty, INTERRUPTION_REASONS } from '@vsa/usecase-kit/buyer';
import type { CompletedStep, HireStep, NotAcceptedStep } from '@vsa/usecase-kit/buyer';
import { CLOUD_CAPABILITIES, parsePlan } from '@vsa/usecase-kit/cloud';
import type { CloudPlan } from '@vsa/usecase-kit/cloud';
import { PLANCHECK_SCHEMA, isKeyHash, parsePlanCheck } from '@vsa/usecase-kit/protocol';
import type { Decision, HandoffRecord, OutputRef, PlanCheckMessage, SubJob } from '@vsa/usecase-kit/protocol';
import { flatText } from '@vsa/service-kit/text';
import { sha256Utf8Hex } from '@vsa/vector-read';
import { readDesk } from './desk.ts';
import { NOT_ACCEPTED, judgeVerdict } from './judge.ts';
import type { Learned } from './judge.ts';
import { CODE, FAILED_STEP_REASONS, INTERRUPTION_CODES, PLAN_CHECK_RESERVE_MS, POLICY_DESK_REFUSALS } from './ports.ts';
import type { CheckDeps, PlanCheckInput, PlanCheckRecord, PlanCheckResult } from './ports.ts';

type Failed = Extract<PlanCheckResult, { kind: 'failed' }>;

/** A log that never throws: a line that cannot be written is lost, and the plan check goes on. */
function noteOf(log: CheckDeps['log']): (line: string) => void {
  return (line) => {
    try {
      log(line);
    } catch {
      // The line is lost.
    }
  };
}

function failed(code: string, more: { readonly record?: PlanCheckRecord | null; readonly decision?: Decision | null } = {}): Failed {
  return { kind: 'failed', code, record: more.record ?? null, decision: more.decision ?? null };
}

/** The record of the hire for the result, or null when no escrow was posted. */
function recordOf(handoff: HandoffRecord | null): PlanCheckRecord | null {
  if (handoff === null) return null;
  return {
    desk_did: handoff.counterparty_did, advert_ref: handoff.advert_ref, escrow_ref: handoff.escrow_ref, paid_from_vault: handoff.paid_from_vault, receipt: handoff.receipt,
    receipt_signature: handoff.receipt_signature, verification: handoff.verification, result: handoff.result, accepted: handoff.accepted,
  };
}

/** The decision of the model, when the judge got one. */
function decisionOf(learned: Learned | null): Decision | null {
  return learned !== null && (learned.said === 'accepted' || learned.said === NOT_ACCEPTED.declined) ? learned.decision : null;
}

/** The sub-job of a completed hire, or null when the receipt names no supplier key hash. */
function subJobOf(step: CompletedStep): SubJob | null {
  const supplier = step.delivery.receipt.supplier_pkh;
  if (!isKeyHash(supplier)) return null;
  return {
    capability_id: CLOUD_CAPABILITIES.check, advert_ref: step.handoff.advert_ref, escrow_ref: step.handoff.escrow_ref, supplier_pkh: supplier, receipt: step.delivery.receipt,
    receipt_signature: step.delivery.receipt_signature, verification: step.delivery.verification,
  };
}

/** One line of the log about the end of the hire. It holds codes and references of the chain. The reason of a vault is the one text of another party, and it is flattened and cut. */
function stepLine(step: HireStep): string {
  switch (step.kind) {
    case 'completed': return `check: the hire is completed, escrow ${step.handoff.escrow_ref}`;
    case 'refused_by_counterparty': return `check: the Policy Desk refused (${step.reason}, ${step.source}), escrow ${step.handoff.escrow_ref}`;
    case 'vault_refused': return `check: the vault refused the Pay (${step.refusal}), the delegation is ${step.delegation}: ${flatText(step.reason, 300)}`;
    case 'failed': return `check: the hire failed (${step.reason})${step.handoff === null ? '' : `, escrow ${step.handoff.escrow_ref}`}`;
    case 'not_accepted': return `check: the verdict was not accepted (${step.why}), escrow ${step.handoff.escrow_ref}`;
    case 'interrupted': return `check: the hire was interrupted (${step.cause_kind}), escrow ${step.escrow_ref}`;
    case 'pay_unconfirmed': return `check: the Pay was sent and not seen confirmed, escrow ${step.escrow_ref}, transaction ${step.tx_hash}, it may land ${step.may_land} until ${step.valid_to}`;
    default: return `check: the request was refused before the Pay (${step.code})`;
  }
}

/** The end of a completed hire. What the judge learned must be the acceptance of the very answer that the hire gives back: anything else is `inconsistent_outcome`. */
function accepted(note: (line: string) => void, step: CompletedStep, learned: Learned | null): PlanCheckResult {
  if (step.booking_failed !== null) {
    note(`check: the ledger did not book the fee of the Accept: accept transaction ${flatText(step.booking_failed.accept_tx_hash ?? 'unknown', 80)}, fee ${step.booking_failed.fee_lovelace} lovelace`);
  }
  const record = recordOf(step.handoff);
  const subJob = subJobOf(step);
  if (learned === null || learned.said !== 'accepted' || learned.text_sha256 !== sha256Utf8Hex(step.delivery.text) || record === null || subJob === null) {
    return failed(CODE.inconsistent, { record, decision: decisionOf(learned) });
  }
  if (learned.document.verdict_record.escrow_ref !== step.handoff.escrow_ref) return failed(CODE.inconsistent, { record, decision: learned.decision });
  return { kind: 'accepted', verdict: learned.verdict, document: learned.document, record, sub_job: subJob, decision: learned.decision };
}

/** The end of a hire whose delivery was not accepted. */
function notAccepted(step: NotAcceptedStep, learned: Learned | null): Failed {
  const end = (code: string): Failed => failed(code, { record: recordOf(step.handoff), decision: decisionOf(learned) });
  switch (step.why) {
    case 'not_recordable': return end(CODE.notRecordable);
    case 'decision_timeout': return end(CODE.decisionTimeout);
    case 'declined': {
      if (learned === null || learned.said !== step.declined) return end(CODE.inconsistent);
      switch (learned.said) {
        case NOT_ACCEPTED.invalid:
        case NOT_ACCEPTED.wrongPlan:
        case NOT_ACCEPTED.notRecordable:
          return end(learned.said);
        case NOT_ACCEPTED.failed: return end(CODE.decisionFailed);
        case NOT_ACCEPTED.declined: return end(CODE.verdictNotAccepted);
        default: return end(CODE.inconsistent);
      }
    }
    default: return end(CODE.inconsistent);
  }
}

/** The end of the hire, as the result of the plan check. */
function settle(note: (line: string) => void, step: HireStep, learned: Learned | null): PlanCheckResult {
  const end = (code: string, handoff: HandoffRecord | null = null): Failed => failed(code, { record: recordOf(handoff), decision: decisionOf(learned) });
  switch (step.kind) {
    case 'completed': return accepted(note, step, learned);
    case 'refused_by_counterparty': return end(POLICY_DESK_REFUSALS.has(step.reason) ? step.reason : CODE.inconsistent, step.handoff);
    case 'vault_refused': return end(CODE.vaultRefused);
    case 'failed': return end(FAILED_STEP_REASONS.has(step.reason) ? step.reason : CODE.inconsistent, step.handoff);
    case 'interrupted': {
      const reason = INTERRUPTION_REASONS[step.cause_kind];
      return end(INTERRUPTION_CODES.has(reason) ? reason : CODE.inconsistent, step.handoff);
    }
    case 'pay_unconfirmed': return end(CODE.payUnconfirmed, step.handoff);
    case 'refused': return end(step.code);
    case 'not_accepted': return notAccepted(step, learned);
    default: return end(CODE.inconsistent);
  }
}

/** The plan check message for `plan`, checked by the parser of the protocol. It throws for an input that makes no message: the caller gave a plan or a sender that is not one. */
function messageOf(input: PlanCheckInput): { readonly plan: CloudPlan; readonly message: PlanCheckMessage } {
  const plan = parsePlan(input.plan);
  if (!plan.ok) throw new TypeError(`the plan is not one: ${plan.detail}`);
  const message = parsePlanCheck({ schema: PLANCHECK_SCHEMA, sender_did: input.sender, delegation: input.delegation, plan: plan.value });
  if (!message.ok) throw new TypeError(`the plan check cannot be sent: ${message.detail}`);
  return { plan: plan.value, message: message.value };
}

async function steps(deps: CheckDeps, input: PlanCheckInput, signal: AbortSignal | undefined, note: (line: string) => void): Promise<PlanCheckResult> {
  const { plan, message } = messageOf(input);
  const limits = checkLimits(deps.limits);
  if (!limits.ok) throw new TypeError(`the limits of the hire are wrong, so nothing is paid: ${limits.detail}`);
  if (!Number.isFinite(input.deadline_ms)) throw new TypeError('the deadline must be a number of milliseconds');
  const hungUp = (): boolean => signal?.aborted === true;
  const hasTime = (): boolean => input.deadline_ms - deps.clock() >= PLAN_CHECK_RESERVE_MS;
  const skipped = (code: string): Failed => {
    note(`check: the Policy Desk is not paid (${code})`);
    return failed(code);
  };
  if (hungUp()) return skipped(CODE.aborted);
  if (!hasTime()) return skipped(CODE.deadline);
  const desk = await readDesk({ ...deps.adverts, clock: deps.clock }, deps.desk);
  if (!desk.ok) return skipped(desk.code);
  const advert: OutputRef = desk.value.advert_ref;
  if (hungUp()) return skipped(CODE.aborted);
  if (!hasTime()) return skipped(CODE.deadline);
  const judge = judgeVerdict({ acceptVerdict: (given) => deps.acceptVerdict(given), note }, plan);
  const step = await hireCounterparty({ key: deps.key, hire: { ...deps.hire, deadlineMs: input.deadline_ms }, reads: deps.reads }, {
    message, counterparty_did: deps.desk, capability_id: CLOUD_CAPABILITIES.check, advert_ref: advert, limits: limits.value, decide: judge.decide,
  });
  note(stepLine(step));
  return settle(note, step, judge.learned());
}

/**
 * Hires the Policy Desk for `input.plan` and gives the end of the plan check (see the head of this file). It throws a `TypeError` for an input that is not a plan check and for limits that are not limits:
 * nothing is read or paid then. An error of a step after that is the result `failed` with `internal`: what was paid for stays recorded by the hire kit, and the log has one line.
 */
export async function runPlanCheck(deps: CheckDeps, input: PlanCheckInput, signal?: AbortSignal): Promise<PlanCheckResult> {
  const note = noteOf(deps.log);
  try {
    return await steps(deps, input, signal, note);
  } catch (error) {
    if (error instanceof TypeError) throw error;
    note('check: the plan check stopped with an error');
    return failed(CODE.internal);
  }
}
