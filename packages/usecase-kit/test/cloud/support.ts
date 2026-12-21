// packages/usecase-kit/test/cloud/support.ts
// What the tests of the cloud folder share: a sample of each document, a way to change a copy of a sample at a path, a text that no form of the folder takes, and a check for a refusal. Every sample is
// synthetic. The catalogue and the policy set are the ones that a tenant of the mock service holds when its seed names none.
import { expect } from 'vitest';
import type { ProtocolResult } from '@vsa/usecase-kit/protocol';

export type Json = Record<string, unknown>;
export type Step = string | number;

/** A text that no identifier, digest or closed list takes: it has a space, a slash, a hash sign and a line break. A refusal must never repeat the value that failed. */
export const MARKER = 'zq9 marker/value#7f3\n';

export const AGENT_DID = `did:vector:${'ec'.repeat(32)}`;
export const DELEGATION = 'ab'.repeat(32);
export const ESCROW_REF = `${'e5'.repeat(32)}#0`;
export const ADVERT_REF = `${'ad'.repeat(32)}#1`;
export const POLICY_SET_SHA256 = '5f'.repeat(32);

/** A plan for a small relational database in the development environment. */
export const plan = (): Json => ({ tenant: 'run1', request_id: 'req-1', template: 'db-relational', class: 'database', size: 'small', environment: 'dev', cost_class: 'low' });

/** The answer of the developer portal for the default seed of a tenant with no resource. */
export function catalogue(): Json {
  const sizes = (small: number, large: number): Json[] => [{ size: 'small', units: 1, monthly_cost: small, cost_class: 'low' }, { size: 'large', units: 4, monthly_cost: large, cost_class: 'high' }];
  return {
    templates: [
      { template: 'vm-general', class: 'compute', description: 'Virtual machine for general work (synthetic)', sizes: sizes(40, 320) },
      { template: 'vm-memory', class: 'compute', description: 'Virtual machine with more memory (synthetic)', sizes: sizes(60, 480) },
      { template: 'db-relational', class: 'database', description: 'Relational database (synthetic)', sizes: sizes(50, 400) },
      { template: 'db-document', class: 'database', description: 'Document database (synthetic)', sizes: sizes(45, 360) },
    ],
    quotas: [{ class: 'compute', units: 8, used: 0 }, { class: 'database', units: 8, used: 0 }],
  };
}

/** The rules of the default seed of a tenant. */
export const rules = (): Json[] => [
  { id: 'P1', text: 'A plan for the production environment needs the approval of the hiring organisation.' },
  { id: 'P2', text: 'A plan of the cost class high needs the approval of the hiring organisation.' },
  { id: 'P3', text: 'A plan names a template of the catalogue, a size of that template, and the cost class that the price table gives to that size.' },
  { id: 'P4', text: 'A database of the size large is not allowed in the development environment.' },
];

/** The receipt of a job, with the nine fields that an agent of the marketplace signs. The values are synthetic: no test of this folder verifies a signature. */
export const receipt = (over: Json = {}): Json => ({
  prompt_hash: '11'.repeat(32), response_hash: '22'.repeat(32), model: 'policy-desk-v1', prompt_tokens: 120, completion_tokens: 40, wallclock_ms: 900, supplier_pkh: '3c'.repeat(28),
  escrow_ref: ESCROW_REF, agent_did: AGENT_DID, ...over,
});

/**
 * The one decision of a verdict: the model decision of the Policy Desk, with the hire that bought it. The sub-job is a hire of a chat supplier, so its capability is the chat capability of the marketplace,
 * and its receipt is signed by the supplier that the sub-job names: the two `supplier_pkh` values are one key hash. The reasoning is the one of the verdict `allow` of the sample.
 */
export const decision = (over: Json = {}): Json => ({
  name: 'verdict',
  choice: { verdict: 'allow', reasons: ['The plan is for the development environment and of the cost class low.'] },
  reasoning: 'No rule of the set asks for an approval of this plan.',
  inference: {
    path: 'marketplace',
    sub_job: {
      capability_id: 'llm.text.generate.v1', advert_ref: ADVERT_REF, escrow_ref: `${'f6'.repeat(32)}#0`, supplier_pkh: '4d'.repeat(28),
      receipt: receipt({ model: 'model-a', escrow_ref: `${'f6'.repeat(32)}#0`, supplier_pkh: '4d'.repeat(28) }), receipt_signature: 'ab'.repeat(64),
      verification: {
        escrow_ref_matches: true, response_hash_matches: true, supplier_key_matches: true, signature_valid: true, on_chain_hash_matches: true, prompt_hash_matches: true, model_matches: true,
        fields_match: true,
      },
    },
    accepted: 'confirmed',
  },
  ...over,
});

/** A verdict `allow` for the plan with the hash `planSha`. */
export const verdict = (planSha: string, over: Json = {}): Json => ({
  schema: 'vector.usecase.policy-verdict.v1', plan_sha256: planSha, verdict: 'allow', reasons: ['The plan is for the development environment and of the cost class low.'],
  policy_set_sha256: POLICY_SET_SHA256, decisions: [decision()], fault_mode: '', ...over,
});

/** The value at `path` of `record`. A path that does not exist is an error of the test. */
export function valueAt(record: unknown, path: readonly Step[]): unknown {
  let at: unknown = record;
  for (const step of path) {
    if (typeof at !== 'object' || at === null) throw new Error(`the sample has no value at ${path.join('.')}`);
    at = Reflect.get(at, step);
  }
  return at;
}

/**
 * A deep copy of `record` with the value at `path` set to `value`. The value `undefined` removes the member instead. The path must exist, up to its last step: the copy of a path that does not
 * exist is an error of the test.
 */
export function change<T extends Json | Json[]>(record: T, path: readonly Step[], value: unknown): T {
  const copy = JSON.parse(JSON.stringify(record)) as T;
  const holder = valueAt(copy, path.slice(0, -1));
  if (typeof holder !== 'object' || holder === null) throw new Error(`the sample has no member at ${path.join('.')}`);
  const last = path[path.length - 1]!;
  if (value === undefined) Reflect.deleteProperty(holder, last);
  else Reflect.set(holder, last, value);
  return copy;
}

/** The value of a result that passed. A refusal is an error of the test, with its detail. */
export function must<T>(result: ProtocolResult<T, string>): T {
  if (!result.ok) throw new Error(`refused: ${result.detail}`);
  return result.value;
}

/** Checks that `result` is a refusal with the code `bad_shape` whose detail names `field`, and that the detail does not repeat the marker. */
export function expectRefused(result: ProtocolResult<unknown, string>, field: string): void {
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.code).toBe('bad_shape');
  expect(result.detail).toContain(field);
  expect(result.detail).not.toContain(MARKER);
}

/** The Kelvin sign: NFC turns it into the letter K, so a form that is checked as it is written refuses it. */
export const KELVIN = 'K';
/** A text that is not in the NFC form: the letter e and a combining acute accent. NFC writes it as one character. */
export const NFD = 'café';
export const NFC = 'café';
