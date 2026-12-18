// services/mock-systems/src/wiring.ts
// The one place where the real checks of the use-case kit are wired into the service: the approval check (`approvalCheckOf` of `@vsa/usecase-kit/checks`) and the verdict check of a cloud call
// (`workRecordCheckOf` of the same folder, with the parser of a verdict and the rule of the plan of `@vsa/usecase-kit/cloud`). The checks work on the types of the kit, and the service has
// its own types for the same input and the same answer (src/approval.ts, src/verdict.ts). This file makes the ports of each check from what the service has (the ledger, the identity
// gateway and the clock), maps the input of the service to the input of the kit, and maps the result of the kit to the answer of the service.
//
// Nothing here decides. An answer is a pass only when the kit says `ok: true`. A refusal keeps its code and its sentence. A source that cannot be read is an exception of the kit
// (CheckUnavailableError), and it stays an exception: `decideApproval` turns each exception into 503 `approval_unavailable`, and `decideVerdict` into 503 `verdict_unavailable`. This file
// catches nothing.
//
// The verdict check, in this order, and the first refusal is the answer. The left column is the rule of the kit, which the words of a refusal begin with:
//   record_present   the record is there                                                              verdict_missing
//   record_form      the record has its four members, and the receipt has the form of a receipt       verdict_invalid
//   signature        the signature of the receipt verifies with the key that the receipt names        verdict_invalid
//   key_listed       the record of the agent that the receipt names lists that key for transactions   verdict_invalid
//   agent_active     that agent is Active now                                                         verdict_wrong_assurer
//   result_hash      the SHA-256 of the answer text is the `response_hash` of the receipt             verdict_invalid
//   on_ledger        the escrow holds the hash of this signed receipt, and the receipt is its own     verdict_invalid
//   verdict_form     the answer text is a verdict document of the kit                                 verdict_invalid
//   verdict_plan     the verdict names the hash of the plan that was sent                             verdict_wrong_plan
// Two rules also answer before `signature`. The receipt holds the hash of its key and not the key, so the kit reads the record of the agent at the identity gateway first, and the key
// that verifies the signature comes from that record. An agent with no record, and an agent whose record ended (the gateway answers `not_found` or `deactivated`), is refused there by
// `agent_active` (verdict_wrong_assurer). A record whose DID document does not hold the key that the receipt names is refused there by `key_listed` (verdict_invalid). After `signature`,
// `key_listed` asks that the record lists the key for transactions, and `agent_active` that the agent is Active now. So a refusal by one of the two does not say that the signature
// was good.
// The first seven are the check of a work record of the kit (`checkWorkRecord`), with its codes. The last two read the answer text that the check passed: `parseVerdictText` and
// `checkVerdictForPlan`. A record that passes all nine is good, and the answer names the agent of the receipt, the verdict and the hash of the policy set. The route then compares the
// organisation of that agent with the assurer of the tenant, and its decider refuses a verdict of `deny` (`verdict_denied`): neither is decided here.
import type { LedgerEnv } from '@vsa/buyer-core';
import type { GatewayClient } from '@vsa/id-kit';
import { WORK_RECORD_READ_BUDGET_MS, WORK_RECORD_RULES, approvalCheckOf, ledgerPortOf, workRecordCheckOf } from '@vsa/usecase-kit/checks';
import type { WorkRecordResult } from '@vsa/usecase-kit/checks';
import { checkVerdictForPlan, parsePlan, parseVerdictText } from '@vsa/usecase-kit/cloud';
import type { ApprovalInput as ProtocolInput, ApprovalResult, Document } from '@vsa/usecase-kit/protocol';
import type { ApprovalAnswer, ApprovalCheck, ApprovalInput } from './approval.ts';
import type { VerdictCode } from './errors.ts';
import type { VerdictAnswer, VerdictCheck } from './verdict.ts';

/**
 * The budget of one ledger read of the approval check, in milliseconds. The check makes two reads, one after the other: the attestation, and then the delegation chain of the caller. Each read
 * opens a budget of its own (`withinBudget` of buyer-core), so the check can run for twice this time. The service waits APPROVAL_TIMEOUT_MS (30 s) for the check. A read of 12 s gives 24 s at
 * the most, which is inside the wait. So a ledger that answers too slowly ends the check by itself before the wait ends. The call is then 503 `approval_unavailable` with the rule `approval.failed`,
 * and not with the rule `approval.timeout` of the wait. The 20 s of LEDGER_BUDGET_MS (src/ledger.ts) are for the one read of the check of a token: two reads of 20 s would be 40 s, which is more
 * than the wait.
 */
export const APPROVAL_READ_BUDGET_MS = 12_000;

/** What the real check needs: the ledger that the service reads, the client of the identity gateway, and the clock. */
export interface ApprovalSources {
  /** The node, the indexer and the deployment. The check reads through a copy of it with its own budget (APPROVAL_READ_BUDGET_MS). */
  readonly ledger: LedgerEnv;
  /** The client of the identity gateway of the service. */
  readonly gateway: Pick<GatewayClient, 'resolve'>;
  /** The clock of the service, in POSIX milliseconds. */
  readonly now: () => number;
}

/** The input of the protocol for the input of the service: the same facts under the names of the protocol. */
function protocolInputOf(input: ApprovalInput): ProtocolInput {
  return {
    approval: { attestation: input.attestation, issuer_did: input.issuerDid },
    sender_did: input.sender,
    delegation: input.delegation,
    // The kit walks the document and refuses a value that JSON cannot hold (a TypeError, so 503). The service read the body as JSON.
    document: input.document as Document,
    salt: input.salt,
    now_ms: input.atMs,
  };
}

/**
 * The answer of the service for the result of the protocol: a pass keeps nothing but the pass, and a refusal keeps its code and its sentence. A result whose `ok` is neither `true` nor `false` is not
 * an answer of the check: it throws, and the route answers 503.
 */
function answerOf(result: ApprovalResult): ApprovalAnswer {
  // `ok` is read one time: the answer is decided on the value that was read.
  const ok: unknown = result.ok;
  if (ok === true) return { ok: true };
  if (ok !== false) throw new TypeError('the approval check gave a result that is neither a pass nor a refusal');
  const refusal = result as Extract<ApprovalResult, { ok: false }>;
  return { ok: false, code: refusal.code, detail: refusal.detail };
}

export function wireApprovalCheck(sources: ApprovalSources): ApprovalCheck {
  const check = approvalCheckOf({
    clock: sources.now,
    gateway: sources.gateway,
    ledger: ledgerPortOf({ ...sources.ledger, budgetMs: APPROVAL_READ_BUDGET_MS }),
  });
  return async (input) => answerOf(await check(protocolInputOf(input)));
}

/**
 * The budget of the one ledger read of the verdict check, in milliseconds: the budget that the kit names for the read of a work record. The read finds the escrow of the record at the
 * indexer of the ledger and at the node, and it asks the marketplace indexer for an escrow that was settled. The times of one cloud call, with this budget:
 *   the check of the token                 20 s   one ledger read, before the handler (LEDGER_BUDGET_MS, src/ledger.ts)
 *   the verdict check                       8 s   one ledger read (this budget)
 *   the approval check                     24 s   two ledger reads of 12 s, one after the other (APPROVAL_READ_BUDGET_MS)
 *   Open Policy Agent, for an `opa` tenant  5 s   one answer (OPA_TIMEOUT_MS, src/opa.ts)
 * The last three are 37 s, and that is the one limit of the handler (CLOUD_CHECKS_TIMEOUT_MS, src/app.ts): each check ends by its own budget before the limit ends it. With the check of
 * the token a cloud call takes 57 s at the most, inside the 60 s that an agent waits for one call to a mock system (DEFAULT_CALL_TIMEOUT_MS of the kit). The two reads of the gateway of
 * the handler (the agent of the receipt, by the check and by the route) are not in the sum: they wait inside the same limit, and the limit ends them.
 */
export const VERDICT_READ_BUDGET_MS = WORK_RECORD_READ_BUDGET_MS;

/** What the real verdict check needs: the ledger that the service reads, the client of the identity gateway, and the clock. */
export interface VerdictSources {
  /** The node, the indexer, the marketplace indexer and the deployment. The check reads through a copy of it with its own budget (VERDICT_READ_BUDGET_MS). */
  readonly ledger: LedgerEnv;
  /** The client of the identity gateway of the service. */
  readonly gateway: Pick<GatewayClient, 'resolve'>;
  /** The clock of the service, in POSIX milliseconds. */
  readonly now: () => number;
  /**
   * Called with the source and the cause of a read that failed. The answer of the call does not show the cause, because the message of a failed read can name a host: the service writes
   * it to its own log, where the operator reads why a record could not be checked.
   */
  readonly onFault?: (source: string, cause: unknown) => void;
}

/** The codes that the check of a work record may answer, by the name of each: a code of another name is not an answer of the check. */
const RECORD_CODES: Readonly<Record<string, VerdictCode>> = { verdict_missing: 'verdict_missing', verdict_invalid: 'verdict_invalid', verdict_wrong_assurer: 'verdict_wrong_assurer' };

const refusal = (code: VerdictCode, rule: string, detail: string): VerdictAnswer => ({ ok: false, code, detail: `${rule}: ${detail}` });

/**
 * The refusal of the service for a refusal of the check of a work record: the code of the kit, and the words of the kit after the name of its rule. A result whose `ok` is neither `true`
 * nor `false`, a code that the check does not have and a rule that it does not have are no answer of the check: each throws, and the route answers 503.
 */
function recordRefusalOf(result: WorkRecordResult): VerdictAnswer {
  const refused = result as Extract<WorkRecordResult, { ok: false }>;
  const code = Object.hasOwn(RECORD_CODES, refused.code) ? RECORD_CODES[refused.code] : undefined;
  const rule = WORK_RECORD_RULES.find((candidate) => candidate === refused.rule);
  if (code === undefined || rule === undefined || typeof refused.detail !== 'string') throw new TypeError('the check of a work record gave a refusal with a code or a rule that it does not have');
  return refusal(code, rule, refused.detail);
}

export function wireVerdictCheck(sources: VerdictSources): VerdictCheck {
  const check = workRecordCheckOf({
    clock: sources.now,
    gateway: sources.gateway,
    ledger: ledgerPortOf({ ...sources.ledger, budgetMs: VERDICT_READ_BUDGET_MS }),
    ...(sources.onFault === undefined ? {} : { onFault: sources.onFault }),
  });
  return async (input) => {
    const record = await check(input.record);
    // `ok` is read one time: the answer is decided on the value that was read.
    const ok: unknown = record.ok;
    if (ok === false) return recordRefusalOf(record);
    if (ok !== true) throw new TypeError('the check of a work record gave a result that is neither a pass nor a refusal');
    const passed = record as Extract<WorkRecordResult, { ok: true }>;
    // The record is good: its answer text is the text that the agent of the receipt signed for, and the escrow holds the receipt. Now the text is read.
    const verdict = parseVerdictText(passed.result, 'verdict_record.result');
    if (!verdict.ok) return refusal('verdict_invalid', 'verdict_form', verdict.detail);
    // The plan is the plan of the document of the call, as it was sent. The reader of the service took it (src/documents.ts), and that reader takes what the parser of the kit takes. A plan
    // that the kit refuses is a fault of the service and no refusal of the record: it throws, and the route answers 503.
    const plan = parsePlan(input.plan, 'plan');
    if (!plan.ok) throw new TypeError(`the plan of the call is not a plan of the use-case kit: ${plan.detail}`);
    const forPlan = checkVerdictForPlan(verdict.value, plan.value);
    if (!forPlan.ok) {
      if (forPlan.code !== 'verdict_wrong_plan') throw new TypeError(`the rule of the plan of a verdict could not be checked: ${forPlan.detail}`);
      return refusal('verdict_wrong_plan', 'verdict_plan', forPlan.detail);
    }
    return { ok: true, assurerDid: passed.agent_did, verdict: verdict.value.verdict, policySetSha256: verdict.value.policy_set_sha256 };
  };
}
