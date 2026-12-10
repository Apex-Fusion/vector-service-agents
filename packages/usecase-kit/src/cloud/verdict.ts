// packages/usecase-kit/src/cloud/verdict.ts
// The verdict of use case 4 (cloud provisioning): what the Policy Desk answers to a plan check. The members, in this order:
//   schema, plan_sha256, verdict, reasons, policy_set_sha256, decisions, fault_mode
//
// The Policy Desk returns the verdict as the result of its job, and its runtime signs a receipt over the bytes of that answer. The Provisioning Agent puts the answer text, the receipt and its signature
// into the verdict record of the proposal document, and a cloud system reads the verdict from that text.
//   plan_sha256        the hash of the plan that was checked (`planSha256`). A verdict is for one plan: `checkVerdictForPlan` holds a verdict to the plan that a reader has.
//   verdict            allow, needs_approval or deny. `needs_approval` says that the plan needs the approval of the hiring organisation. A cloud system asks for that approval by its own rule, from its
//                      address and from the price table of the tenant, and never from this member.
//   reasons            0 to 20 texts of 1 to 500 characters, none twice. A verdict that is not `allow` has at least one reason. The copy holds each text in the NFC form.
//   policy_set_sha256  the hash of the policy set that the plan was checked against (`policySetSha256`).
//   decisions          exactly one decision of the protocol, and its name is `verdict`: the model decision of the Policy Desk. The parser does not compare its choice with `verdict`: a fault value can
//                      replace the verdict, and `fault_mode` then says so.
//   fault_mode         the empty text or a fault value of the Policy Desk. The service writes it into every result (`withFaultModeJob` of the fault folder).
//
// The parser reads its input with `parseCanonicalDocument` of the protocol: each member is read one time as data, and the copy holds every text in the NFC form. The answer text of the Policy Desk becomes
// a member of a proposal document, and the digest of a proposal binds the NFC form of every text. So a Policy Desk answers with the copy that the parser gives, and the bytes that its receipt signs are
// bytes that the proposal document keeps. An accessor, the key `__proto__` and a member that is not listed are refused. The detail of a refusal names the field and never repeats the value.
import { accepted, checkMembers, isFaultSetting, parseCanonicalDocument, parseDigest, parseJsonText, refused } from '../protocol/index.ts';
import type { Decision, Digest, FaultSetting, JsonValue, ProtocolResult } from '../protocol/index.ts';
import { parseOneDecision } from './decision.ts';
import { checkUnique, parseList, parseOneOf, parseText } from './ids.ts';
import { planSha256 } from './plan.ts';
import type { CloudPlan } from './plan.ts';

/** The schema of a verdict. */
export const VERDICT_SCHEMA = 'vector.usecase.policy-verdict.v1';

/** The three values of a verdict. */
export const VERDICTS = ['allow', 'needs_approval', 'deny'] as const;
export type Verdict = (typeof VERDICTS)[number];

/** The members of a verdict, in the order of the copy. */
export const VERDICT_MEMBERS = ['schema', 'plan_sha256', 'verdict', 'reasons', 'policy_set_sha256', 'decisions', 'fault_mode'] as const;

/** The most reasons of a verdict, and the most characters of one reason. */
export const MAX_VERDICT_REASONS = 20;
export const MAX_REASON_CHARS = 500;

/** The name of the one decision of the Policy Desk: the model gives the verdict and its reasons. */
export const VERDICT_DECISION = 'verdict';

/** The verdict of the Policy Desk on one plan. */
export interface VerdictDocument {
  readonly schema: typeof VERDICT_SCHEMA;
  readonly plan_sha256: Digest;
  readonly verdict: Verdict;
  readonly reasons: readonly string[];
  readonly policy_set_sha256: Digest;
  readonly decisions: readonly Decision[];
  readonly fault_mode: FaultSetting<'policy-desk'>;
}

function parseReasons(value: JsonValue, field: string, verdict: Verdict): ProtocolResult<readonly string[]> {
  const reasons = parseList(value, field, 0, MAX_VERDICT_REASONS, (reason, place) => parseText(reason, place, MAX_REASON_CHARS));
  if (!reasons.ok) return reasons;
  if (verdict !== 'allow' && reasons.value.length === 0) return refused('bad_shape', `${field} must hold at least one reason when the verdict is not allow`);
  return checkUnique(reasons.value, field, (reason) => reason) ?? reasons;
}

/** A verdict with exactly the members above, as a new plain object with every text in the NFC form, or a refusal with the code `bad_shape`. The parser does not compare the verdict with a plan. */
export function parseVerdict(value: unknown, field = 'verdict'): ProtocolResult<VerdictDocument> {
  const copy = parseCanonicalDocument(value, field);
  if (!copy.ok) return copy;
  const members = checkMembers(copy.value, field, VERDICT_MEMBERS);
  if (members !== null) return members;
  const record = copy.value;
  if (record.schema !== VERDICT_SCHEMA) return refused('bad_shape', `${field}.schema must be "${VERDICT_SCHEMA}"`);
  const planSha = parseDigest(record.plan_sha256, `${field}.plan_sha256`);
  if (!planSha.ok) return planSha;
  const verdict = parseOneOf(record.verdict, `${field}.verdict`, VERDICTS);
  if (!verdict.ok) return verdict;
  const reasons = parseReasons(record.reasons, `${field}.reasons`, verdict.value);
  if (!reasons.ok) return reasons;
  const policySha = parseDigest(record.policy_set_sha256, `${field}.policy_set_sha256`);
  if (!policySha.ok) return policySha;
  const decisions = parseOneDecision(record.decisions, `${field}.decisions`, VERDICT_DECISION);
  if (!decisions.ok) return decisions;
  const faultMode = record.fault_mode;
  if (!isFaultSetting('policy-desk', faultMode)) return refused('bad_shape', `${field}.fault_mode must be the empty text or a fault value of the Policy Desk`);
  const document: VerdictDocument = {
    schema: VERDICT_SCHEMA,
    plan_sha256: planSha.value,
    verdict: verdict.value,
    reasons: reasons.value,
    policy_set_sha256: policySha.value,
    decisions: decisions.value,
    fault_mode: faultMode,
  };
  return accepted(document);
}

/**
 * The verdict that an answer text of the Policy Desk holds: the `result` of a verdict record. A text that is not JSON, and JSON that is not a verdict, are refused with the code `bad_shape`. It never
 * throws, and the detail never repeats the text.
 */
export function parseVerdictText(text: unknown, field = 'result'): ProtocolResult<VerdictDocument> {
  if (typeof text !== 'string') return refused('bad_shape', `${field} must be a text`);
  const json = parseJsonText(text, field);
  if (!json.ok) return json;
  return parseVerdict(json.value, field);
}

/** Why a verdict is not the verdict of a plan. */
export type VerdictForPlanRefusal = 'bad_shape' | 'verdict_wrong_plan';

/**
 * The rule "this verdict is for this plan": the hash of the plan that the reader has is the `plan_sha256` of the verdict. It gives that hash, or the refusal `verdict_wrong_plan` when the verdict names
 * another plan. A plan that `parsePlan` refuses is `bad_shape`. The reader passes the plan that it received and never a plan that the other party names: a cloud system passes the plan of the document of
 * the call, and the Provisioning Agent passes the plan that it sent to the Policy Desk. The rule says nothing of who gave the verdict and of what the verdict is.
 */
export function checkVerdictForPlan(verdict: Pick<VerdictDocument, 'plan_sha256'>, plan: CloudPlan): ProtocolResult<Digest, VerdictForPlanRefusal> {
  if (typeof verdict !== 'object' || verdict === null) return refused('bad_shape', 'verdict must be a verdict that parseVerdict gave');
  const hash = planSha256(plan);
  if (!hash.ok) return hash;
  const named: unknown = verdict.plan_sha256;
  if (named !== hash.value) return refused('verdict_wrong_plan', 'verdict.plan_sha256 is not the hash of this plan: the verdict is for another plan');
  return accepted(hash.value);
}
