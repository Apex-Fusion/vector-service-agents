// agents/provisioning-agent/src/check/ports.ts
// What the plan check needs from the outside, and what it gives. The plan check is the hire of the Policy Desk for one plan: the Pay comes from the vault of the delegation that the hirer gave, and the answer
// is the verdict. The service joins the ports to the real chain, indexer and model, and a test gives its own. This folder does not import the model, subagents, propose, execute or serve folders of the agent.
import { ACCEPT_WINDOW_MS, DELIVER_BY_BUFFER_MS } from '@vsa/buyer-core';
import type { AgentDeps, HireFailure, PayingKey } from '@vsa/hire-kit';
import { COUNTERPARTY_REFUSED, EARLIER_PAY_MAY_LAND, INCONSISTENT_OUTCOME, INTERRUPTION_REASONS, PAY_UNCONFIRMED } from '@vsa/usecase-kit/buyer';
import type { HireLimits, LedgerReads, RefusedCode } from '@vsa/usecase-kit/buyer';
import type { CloudPlan, CloudPlanDocument, VerdictDocument } from '@vsa/usecase-kit/cloud';
import { COUNTERPARTY_REFUSALS, ERROR_STATUS } from '@vsa/usecase-kit/protocol';
import type { Decision, DelegationId, Did, JsonObject, OutputRef, ReceiptVerification, SubJob } from '@vsa/usecase-kit/protocol';
import { DESK_FAILURES } from './desk.ts';
import type { DeskDeps } from './desk.ts';

/** The longest time of work that the advert of a Policy Desk is taken to allow, in milliseconds. A desk whose advert allows more can answer after the reserve below, and its hire then ends as `deadline`. */
export const DESK_WORK_MS = 480_000;

/**
 * The time that the plan check can take, from the Pay to the end. A Policy Desk may answer as late as `deliver_by`: its advert allows `DESK_WORK_MS` of work, and `deliver_by` adds a buffer of
 * `DELIVER_BY_BUFFER_MS` (180,000 ms), so the answer comes 660,000 ms after the Pay at the latest. After the answer the hire ends at most `ACCEPT_WINDOW_MS` (600,000 ms) later: the decision on the verdict
 * and the Accept are inside that window, and this version files no challenge for a verdict that it does not accept. The plan check starts only when the deadline of the job leaves this time.
 */
export const PLAN_CHECK_RESERVE_MS = DESK_WORK_MS + DELIVER_BY_BUFFER_MS + ACCEPT_WINDOW_MS;

/** What the plan check asks for: the plan, the DID of this agent as the sender, the delegation of the hirer, and the deadline of the job as a time of the clock in milliseconds. */
export interface PlanCheckInput {
  readonly plan: CloudPlan;
  readonly sender: Did;
  readonly delegation: DelegationId;
  readonly deadline_ms: number;
}

/** The choice of the decision `accept_verdict`: accept the verdict, or refuse it with at least one reason. */
export interface AcceptVerdictChoice {
  readonly accept: boolean;
  readonly reasons: readonly string[];
}

/** The answer of the port of the decision: the record of the decision with the choice that it holds, or the code of the failure. */
export type AcceptVerdictAnswer =
  | { readonly ok: true; readonly decision: Decision; readonly choice: AcceptVerdictChoice }
  | { readonly ok: false; readonly code: string };

/**
 * Everything that the plan check reads or does outside its own code.
 * - `key` is the paying key of the delegation key that the delegation names. Its chain pays from the vault of the delegation, and it signs the Pay and the Accept.
 * - `hire` holds the deps of the hire kit, without the deadline: the plan check sets it from its input.
 * - `reads` are the reads of the ledger that the hire needs, and `limits` are the three limits of the hire from the settings of the operator.
 * - `desk` is the DID of the Policy Desk that the operator set, and `adverts` are the two sources of the reader of its advert.
 * - `acceptVerdict` is the model decision `accept_verdict`. It gets the plan and the verdict.
 * - `clock` gives the time in milliseconds, and `log` gets one line for each step. A line has codes and references of the chain, and no word of the desk.
 */
export interface CheckDeps {
  readonly key: PayingKey;
  readonly hire: Omit<AgentDeps, 'deadlineMs'>;
  readonly reads: LedgerReads;
  readonly limits: HireLimits;
  readonly desk: Did;
  readonly adverts: Pick<DeskDeps, 'listAdverts' | 'readAdvert'>;
  acceptVerdict(input: { readonly plan: CloudPlan; readonly verdict: VerdictDocument }): Promise<AcceptVerdictAnswer>;
  readonly clock: () => number;
  readonly log: (line: string) => void;
}

/** The record of the hire of the Policy Desk, for the result of `propose`. `receipt`, `receipt_signature`, `verification` and `result` are null until the desk delivered. */
export interface PlanCheckRecord {
  readonly desk_did: Did;
  readonly advert_ref: OutputRef;
  readonly escrow_ref: OutputRef;
  readonly paid_from_vault: boolean;
  readonly receipt: JsonObject | null;
  readonly receipt_signature: string | null;
  readonly verification: ReceiptVerification | null;
  readonly result: JsonObject | null;
  readonly accepted: 'confirmed' | 'pending' | 'no' | null;
}

/**
 * What the plan check gives.
 * - `accepted`: the desk gave a verdict for this plan, the model accepted it, and the Accept was made. `document` is the proposal document: the plan with the record of the verdict. A verdict `deny` is an
 *   accepted verdict too: the job `propose` ends for it, and this folder does not.
 * - `failed`: every other end, with its code. `record` is null when no escrow was posted, `decision` is the decision `accept_verdict` when the model gave one, and `sub_job` is null: a hire that was not
 *   accepted is no sub-job of the result.
 */
export type PlanCheckResult =
  | {
    readonly kind: 'accepted';
    readonly verdict: VerdictDocument;
    readonly document: CloudPlanDocument;
    readonly record: PlanCheckRecord;
    readonly sub_job: SubJob;
    readonly decision: Decision;
  }
  | { readonly kind: 'failed'; readonly code: string; readonly record: PlanCheckRecord | null; readonly decision: Decision | null };

/** The codes that the plan check gives itself. */
export const CODE = {
  aborted: 'aborted',
  deadline: 'deadline',
  vaultRefused: 'vault_refused',
  payUnconfirmed: PAY_UNCONFIRMED,
  notRecordable: 'delivery_not_recordable',
  decisionTimeout: 'decision_timeout',
  inconsistent: INCONSISTENT_OUTCOME,
  internal: 'internal',
  verdictInvalid: 'verdict_invalid',
  verdictWrongPlan: 'verdict_wrong_plan',
  verdictNotAccepted: 'verdict_not_accepted',
  decisionFailed: 'decision_failed',
} as const;

/** The codes of an answer of the decision port that cannot be read. */
const ANSWER_CODES = ['answer_missing', 'answer_invalid', 'choice_invalid', 'choice_not_recorded', 'decision_threw', 'invalid_code'] as const;

/** The codes of a request that the buyer folder of the kit refuses before the Pay. The type refuses a list that lacks one. */
const REFUSED_CODES = ['delegation_not_mine', 'request_too_large', 'bad_shape', 'internal'] as const satisfies readonly RefusedCode[];
const REFUSED_CODES_ARE_LISTED: [Exclude<RefusedCode, (typeof REFUSED_CODES)[number]>] extends [never] ? true : never = true;

/** The failures of the hire kit. The type refuses a list that lacks one. */
const HIRE_KIT_FAILURES = ['post_failed', 'busy', 'refused', 'send_lost', 'failed', 'timeout', 'bad_result', 'receipt_failed', 'receipt_unavailable', 'accept_failed'] as const satisfies readonly HireFailure[];
const HIRE_KIT_FAILURES_ARE_LISTED: [Exclude<HireFailure, (typeof HIRE_KIT_FAILURES)[number]>] extends [never] ? true : never = true;

/** The failures of the hire flow of the buyer folder of the kit. */
const HIRE_FLOW_FAILURES = [
  'ledger_unavailable', 'advert_not_counterparty', 'advert_unavailable', 'no_live_vault', 'several_live_vaults', EARLIER_PAY_MAY_LAND, 'deadline', 'store_write_failed', 'hire_error', COUNTERPARTY_REFUSED,
  INCONSISTENT_OUTCOME,
] as const;

/** The reasons of a failed step of the hire that the plan check passes on. Any other reason is `inconsistent_outcome`. */
export const FAILED_STEP_REASONS: ReadonlySet<string> = new Set<string>([...HIRE_KIT_FAILURES, ...HIRE_FLOW_FAILURES, ...Object.keys(ERROR_STATUS)]);

/** The refusals of a Policy Desk that the plan check passes on. */
export const POLICY_DESK_REFUSALS: ReadonlySet<string> = new Set<string>(COUNTERPARTY_REFUSALS['policy-desk']);

/** The reasons of an interrupted hire. */
export const INTERRUPTION_CODES: ReadonlySet<string> = new Set<string>(Object.values(INTERRUPTION_REASONS));

/** Every code that `runPlanCheck` gives for a failed plan check, and no other code. */
export const PLAN_CHECK_CODES: readonly string[] = Object.freeze([
  ...new Set<string>([...Object.values(CODE), ...DESK_FAILURES, ...ANSWER_CODES, ...REFUSED_CODES, ...POLICY_DESK_REFUSALS, ...INTERRUPTION_CODES, ...FAILED_STEP_REASONS]),
]);

void [REFUSED_CODES_ARE_LISTED, HIRE_KIT_FAILURES_ARE_LISTED];
