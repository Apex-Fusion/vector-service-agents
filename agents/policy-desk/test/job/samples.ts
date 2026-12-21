// agents/policy-desk/test/job/samples.ts
// The values that the tests of the job share: the two origins of the mock service, a plan and the message that carries it, the policy set of the policy store, the choice and the decision of a model, the
// record of the checks that passed, and a failed decision. Every value has the form that the protocol names. No value is a key: a text of one repeated byte is a reference or a hash of a test.
import type { MockBases } from '@vsa/usecase-kit/access';
import { SHARED_CHECK_NAMES } from '@vsa/usecase-kit/checks';
import { parsePlan, policySetSha256 } from '@vsa/usecase-kit/cloud';
import type { CloudPlan, PolicyRule, PolicySet } from '@vsa/usecase-kit/cloud';
import type { DecisionFailure } from '@vsa/usecase-kit/decision';
import { PLANCHECK_SCHEMA, canonicalSha256, parsePlanCheck } from '@vsa/usecase-kit/protocol';
import type { Decision, Digest, Document, JsonValue, PlanCheckMessage, SubJob } from '@vsa/usecase-kit/protocol';
import type { TakenChecks, VerdictChoice } from '../../src/job/index.ts';

/** The two origins of the mock service, for a test with no server. */
export const BASES: MockBases = { publicBase: 'https://mock.example', mtlsBase: 'https://mock-mtls.example' };
export const SENDER_DID = `did:vector:${'a1'.repeat(32)}`;
export const ADVERT_REF = `${'d4'.repeat(32)}#1`;
export const ADVERT_MODEL = 'policy-desk-v1';
export const ESCROW_REF = `${'e7'.repeat(32)}#0`;
export const BUYER_PKH = '0b'.repeat(28);
export const DELEGATION = '5e'.repeat(32);

/** A plan that needs no approval by the rules below: a small development database. */
export const PLAN_VALUE: Document = { tenant: 'run1', request_id: 'run1-req-a', template: 'pg-standard', class: 'database', size: 'small', environment: 'dev', cost_class: 'low' };
/** A plan of the production environment: rule P1 asks for an approval. */
export const PROD_PLAN_VALUE: Document = { tenant: 'run1', request_id: 'run1-req-b', template: 'vm-standard', class: 'compute', size: 'medium', environment: 'prod', cost_class: 'low' };

/** A plan as the kit reads it. */
export function planOf(value: Document = PLAN_VALUE): CloudPlan {
  const parsed = parsePlan(value);
  if (!parsed.ok) throw new Error(parsed.detail);
  return parsed.value;
}

/** The rules of the policy set of the tenant, as the policy store of the mock service holds them by default. */
export const RULES: readonly PolicyRule[] = [
  { id: 'P1', text: 'A plan for the production environment needs the approval of the hiring organisation.' },
  { id: 'P2', text: 'A plan of the cost class high needs the approval of the hiring organisation.' },
  { id: 'P3', text: 'A plan names a template of the catalogue, a size of that template, and the cost class that the price table gives to that size.' },
  { id: 'P4', text: 'A database of the size large is not allowed in the development environment.' },
];

/** The canonical SHA-256 of any JSON value as the kit makes it. */
export function hashOf(value: unknown): Digest {
  const hash = canonicalSha256(value);
  if (!hash.ok) throw new Error(hash.detail);
  return hash.value;
}

/** The answer of the policy store for a list of rules: the rules and the hash that names them. */
export function policySetOf(rules: readonly PolicyRule[] = RULES): PolicySet {
  const hash = policySetSha256(rules);
  if (!hash.ok) throw new Error(hash.detail);
  return { rules, sha256: hash.value };
}

/** The choice of a model for the plan of the samples: no rule denies it and none asks for an approval. `over` replaces members. A new object at each call. */
export const choiceOf = (over: Partial<VerdictChoice> = {}): VerdictChoice => ({ verdict: 'allow', reasons: ['No rule denies the plan, and neither P1 nor P2 asks for an approval.'], ...over });

/** The choice of a model for the production plan: rule P1 asks for an approval. */
export const approvalChoice = (): VerdictChoice => ({ verdict: 'needs_approval', reasons: ['P1: the plan is for the production environment.'] });

const SUB_JOB: SubJob = {
  capability_id: 'llm.text.generate.v1',
  advert_ref: `${'b3'.repeat(32)}#0`,
  escrow_ref: `${'4c'.repeat(32)}#0`,
  supplier_pkh: '7d'.repeat(28),
  receipt: {
    escrow_ref: `${'4c'.repeat(32)}#0`, supplier_pkh: '7d'.repeat(28), prompt_hash: '33'.repeat(32), response_hash: '44'.repeat(32), model: 'deepseek/deepseek-v4-flash', prompt_tokens: 612,
    completion_tokens: 84, wallclock_ms: 2710,
  },
  receipt_signature: '8e'.repeat(64),
  verification: {
    escrow_ref_matches: true, response_hash_matches: true, supplier_key_matches: true, signature_valid: true, on_chain_hash_matches: true, prompt_hash_matches: true, model_matches: true,
    fields_match: true,
  },
};

/** The decision `verdict` as a decision of the kit gives it: the choice as the model gave it, and the hire that bought it. */
export function decisionOf(choice: VerdictChoice = choiceOf()): Decision<VerdictChoice> {
  return {
    name: 'verdict',
    choice,
    reasoning: 'The plan is a small database of the cost class low for the development environment, so rules P1, P2 and P4 do not apply.',
    inference: { path: 'marketplace', sub_job: SUB_JOB, accepted: 'confirmed' },
  };
}

/** The 6 checks of the hook, each true, in the order that they run. */
export const CHECKS: Readonly<Record<string, true>> = Object.fromEntries(SHARED_CHECK_NAMES['policy-desk'].map((name) => [name, true as const]));
/** What the checks of the hook learn: the organisation of the sender. */
export const FACTS: Readonly<Record<string, JsonValue>> = { organisation: 'provider.example', organisation_verified: true };

/** The message that the sender sends, as the server of the Policy Desk parses it from its JSON text: `over` replaces members of the wire message. */
export function messageOf(plan: Document = PLAN_VALUE, over: Readonly<Record<string, JsonValue>> = {}): PlanCheckMessage {
  const parsed = parsePlanCheck({ schema: PLANCHECK_SCHEMA, sender_did: SENDER_DID, delegation: DELEGATION, plan, ...over });
  if (!parsed.ok) throw new Error(parsed.detail);
  return parsed.value;
}

/** The record that the hook keeps for `request`: the 6 checks, the facts and the hash of the request. `over` replaces a member. */
export function recordFor(
  request: PlanCheckMessage,
  over: { checks?: Readonly<Record<string, true>>; facts?: Readonly<Record<string, JsonValue>>; request_sha256?: string } = {},
): TakenChecks {
  return { record: { checks: over.checks ?? CHECKS, facts: over.facts ?? FACTS }, request_sha256: over.request_sha256 ?? hashOf(request) };
}

/** A failed decision, as `decide` of the kit gives it. */
export function failureOf(code: DecisionFailure['code'], over: Partial<DecisionFailure> = {}): DecisionFailure {
  return { ok: false, code, reason: 'llm_timeout', detail: 'the model hire for the decision verdict ended with llm_timeout at poll', delivery: null, escrow_ref: null, stage: 'poll', ...over };
}
