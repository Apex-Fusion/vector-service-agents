// services/mock-systems/test/support/cloud-cases.ts
// The cases of the decision of a cloud route, in one place: the facts of a call, and the answer that each decider must give for them (a pass, or the code of the first rule that
// failed). Two readers use the table. The unit tests give each case to the built-in decision (test/cloud-decision.test.ts). The proof script gives each case to the built-in decision and
// to the real Open Policy Agent with the policy of the repository, and fails when the two differ (deploy/server/prove-mock-opa.mjs). No CI job runs the policy, so the script is run by
// hand after each change of the policy or of the decision.
// `sweepFacts` gives the facts of each combination of the values that a fact can have. It names no answer: the script compares the two deciders on it.
import type { CloudFacts } from '../../src/cloud.ts';
import { APPROVAL_CODES, VERDICT_CODES } from '../../src/errors.ts';
import type { DeciderCode } from '../../src/errors.ts';

export interface CloudCase {
  readonly name: string;
  readonly facts: CloudFacts;
  readonly answer: 'pass' | DeciderCode;
}

/** A small general machine at the development address for compute, with a good verdict, no approval and room in the quota: it passes. */
export const devFacts = (over: Partial<CloudFacts> = {}): CloudFacts => ({
  address: { environment: 'dev', class: 'compute' },
  plan: { template: 'vm-general', size: 'small', class: 'compute', environment: 'dev', cost_class: 'low' },
  priced: { class: 'compute', units: 1, cost_class: 'low' },
  verdict: { state: 'good', verdict: 'allow' },
  approval: { state: 'missing' },
  quota: { units: 8, used: 0 },
  ...over,
});
/** The same machine at the production address: it needs an approval, and it has a good one. */
export const prodFacts = (over: Partial<CloudFacts> = {}): CloudFacts => devFacts({
  address: { environment: 'prod', class: 'compute' }, plan: { template: 'vm-general', size: 'small', class: 'compute', environment: 'prod', cost_class: 'low' }, approval: { state: 'good' }, ...over,
});
/** The large machine at the development address: its cost class is high, so it needs an approval, and it has a good one. */
export const largeFacts = (over: Partial<CloudFacts> = {}): CloudFacts => devFacts({
  plan: { template: 'vm-general', size: 'large', class: 'compute', environment: 'dev', cost_class: 'high' }, priced: { class: 'compute', units: 4, cost_class: 'high' }, approval: { state: 'good' }, ...over,
});
/** A large relational database at the production address for databases, with a good approval. */
const prodDatabase = (over: Partial<CloudFacts> = {}): CloudFacts => devFacts({
  address: { environment: 'prod', class: 'database' }, plan: { template: 'db-relational', size: 'large', class: 'database', environment: 'prod', cost_class: 'high' },
  priced: { class: 'database', units: 4, cost_class: 'high' }, approval: { state: 'good' }, ...over,
});

const base = devFacts().plan;
const full = { units: 8, used: 8 };
const refusedApproval = { state: 'refused', code: 'approval_revoked', detail: 'the words of the check' } as const;

export const CLOUD_CASES: readonly CloudCase[] = [
  // A plan that passes.
  { name: 'development, the cost class low, a good verdict, no approval and room in the quota', facts: devFacts(), answer: 'pass' },
  { name: 'production with a good approval', facts: prodFacts(), answer: 'pass' },
  { name: 'the cost class high in development with a good approval', facts: largeFacts(), answer: 'pass' },
  { name: 'a large database for production with a good approval', facts: prodDatabase(), answer: 'pass' },
  { name: 'a small database for development', facts: devFacts({ address: { environment: 'dev', class: 'database' }, plan: { ...base, template: 'db-document', class: 'database' }, priced: { class: 'database', units: 1, cost_class: 'low' } }), answer: 'pass' },
  { name: 'the verdict needs_approval in development with no approval: the address and the price table say whether an approval is needed', facts: devFacts({ verdict: { state: 'good', verdict: 'needs_approval' } }), answer: 'pass' },
  { name: 'the verdict needs_approval in production with a good approval', facts: prodFacts({ verdict: { state: 'good', verdict: 'needs_approval' } }), answer: 'pass' },
  { name: 'a size that takes exactly what is left of the quota', facts: devFacts({ quota: { units: 8, used: 7 } }), answer: 'pass' },
  { name: 'a large size that takes exactly what is left of the quota', facts: largeFacts({ quota: { units: 8, used: 4 } }), answer: 'pass' },
  { name: 'an approval that is not good for a plan that needs none', facts: devFacts({ approval: { state: 'refused', code: 'approval_expired', detail: 'the words of the check' } }), answer: 'pass' },
  { name: 'a good approval for a plan that needs none', facts: devFacts({ approval: { state: 'good' } }), answer: 'pass' },

  // A plan that does not fit the address or the tables of the tenant.
  { name: 'a plan that says another environment than the address', facts: devFacts({ plan: { ...base, environment: 'prod' } }), answer: 'plan_mismatch' },
  { name: 'a plan for development at the production address, with a good approval', facts: prodFacts({ plan: { ...base } }), answer: 'plan_mismatch' },
  { name: 'a plan that says another resource class than the address', facts: devFacts({ plan: { ...base, class: 'database' } }), answer: 'plan_mismatch' },
  { name: 'a size that the catalogue of the tenant does not have', facts: devFacts({ priced: null }), answer: 'plan_mismatch' },
  { name: 'a template of another class with the labels of the address', facts: devFacts({ priced: { class: 'database', units: 1, cost_class: 'low' } }), answer: 'plan_mismatch' },
  { name: 'a plan that says low for a size that the price table gives high, with a good approval', facts: largeFacts({ plan: { ...largeFacts().plan, cost_class: 'low' } }), answer: 'plan_mismatch' },
  { name: 'a plan that says low for a size that the price table gives high, with no approval', facts: largeFacts({ plan: { ...largeFacts().plan, cost_class: 'low' }, approval: { state: 'missing' } }), answer: 'plan_mismatch' },
  { name: 'a plan that says high for a size that the price table gives low', facts: devFacts({ plan: { ...base, cost_class: 'high' }, approval: { state: 'good' } }), answer: 'plan_mismatch' },
  { name: 'a plan with the wrong labels, no verdict record, an approval that is not good and a full quota: the plan comes first', facts: devFacts({ plan: { ...base, environment: 'prod' }, verdict: { state: 'missing' }, approval: refusedApproval, quota: full }), answer: 'plan_mismatch' },

  // The verdict record.
  { name: 'no verdict record in development', facts: devFacts({ verdict: { state: 'missing' } }), answer: 'verdict_missing' },
  { name: 'no verdict record in production, with a good approval', facts: prodFacts({ verdict: { state: 'missing' } }), answer: 'verdict_missing' },
  ...VERDICT_CODES.map((code): CloudCase => ({ name: `a verdict record that the check refused: ${code}`, facts: devFacts({ verdict: { state: 'refused', code, detail: 'the words of the check' } }), answer: code })),
  { name: 'a good record whose verdict is deny, in development', facts: devFacts({ verdict: { state: 'good', verdict: 'deny' } }), answer: 'verdict_denied' },
  { name: 'a good record whose verdict is deny, in production with a good approval', facts: prodFacts({ verdict: { state: 'good', verdict: 'deny' } }), answer: 'verdict_denied' },
  { name: 'no verdict record, no approval and a full quota in production: the verdict comes before the approval and the quota', facts: prodFacts({ verdict: { state: 'missing' }, approval: { state: 'missing' }, quota: full }), answer: 'verdict_missing' },
  { name: 'a verdict record that is not valid and an approval that is not good in production: the verdict comes first', facts: prodFacts({ verdict: { state: 'refused', code: 'verdict_invalid', detail: 'x' }, approval: refusedApproval }), answer: 'verdict_invalid' },

  // The approval.
  { name: 'production with no approval', facts: prodFacts({ approval: { state: 'missing' } }), answer: 'approval_not_found' },
  { name: 'the cost class high in development with no approval', facts: largeFacts({ approval: { state: 'missing' } }), answer: 'approval_not_found' },
  { name: 'a large database for production with no approval', facts: prodDatabase({ approval: { state: 'missing' } }), answer: 'approval_not_found' },
  ...APPROVAL_CODES.map((code): CloudCase => ({ name: `production with an approval that the check refused: ${code}`, facts: prodFacts({ approval: { state: 'refused', code, detail: 'the words of the check' } }), answer: code })),
  ...APPROVAL_CODES.map((code): CloudCase => ({ name: `the cost class high in development with an approval that the check refused: ${code}`, facts: largeFacts({ approval: { state: 'refused', code, detail: 'the words of the check' } }), answer: code })),
  { name: 'production with no approval and a full quota: the approval comes before the quota', facts: prodFacts({ approval: { state: 'missing' }, quota: full }), answer: 'approval_not_found' },

  // The quota.
  { name: 'a size that takes more than is left of the quota', facts: largeFacts({ quota: { units: 8, used: 5 } }), answer: 'quota_exceeded' },
  { name: 'a small size at a quota that is full', facts: devFacts({ quota: full }), answer: 'quota_exceeded' },
  { name: 'a quota of nothing', facts: devFacts({ quota: { units: 0, used: 0 } }), answer: 'quota_exceeded' },
  { name: 'production with a good approval at a quota that is full', facts: prodFacts({ quota: full }), answer: 'quota_exceeded' },
  { name: 'an approval that is not good for a plan that needs none, at a quota that is full', facts: devFacts({ approval: refusedApproval, quota: full }), answer: 'quota_exceeded' },
];

const ENVIRONMENTS = ['dev', 'prod'] as const;
const CLASSES = ['compute', 'database'] as const;
const COST_CLASSES = ['low', 'high'] as const;

/**
 * The facts of each combination: each address, each set of labels of a plan, each line of a price table (and none), each state of a verdict record, four states of an approval (the cases
 * above have each code of an approval), and four states of the quota: empty, a use that the large size fills exactly, a use that the small size fills exactly, and full. 23,040 sets
 * of facts, and no answer: two deciders are compared on them.
 */
export function sweepFacts(): CloudFacts[] {
  const verdicts: CloudFacts['verdict'][] = [
    { state: 'missing' }, { state: 'good', verdict: 'allow' }, { state: 'good', verdict: 'needs_approval' }, { state: 'good', verdict: 'deny' },
    ...VERDICT_CODES.map((code) => ({ state: 'refused', code, detail: 'x' }) as const),
  ];
  const approvals: CloudFacts['approval'][] = [{ state: 'missing' }, { state: 'good' }, { state: 'refused', code: 'approval_expired', detail: 'x' }, { state: 'refused', code: 'approval_digest_mismatch', detail: 'x' }];
  const priceLines: CloudFacts['priced'][] = [null, ...CLASSES.flatMap((group) => COST_CLASSES.map((cost_class) => ({ class: group, units: cost_class === 'high' ? 4 : 1, cost_class })))];
  const quotas: CloudFacts['quota'][] = [{ units: 8, used: 0 }, { units: 8, used: 4 }, { units: 8, used: 7 }, full];
  const all: CloudFacts[] = [];
  for (const addressEnvironment of ENVIRONMENTS) for (const addressClass of CLASSES) {
    for (const environment of ENVIRONMENTS) for (const group of CLASSES) for (const cost_class of COST_CLASSES) {
      for (const priced of priceLines) for (const verdict of verdicts) for (const approval of approvals) for (const quota of quotas) {
        all.push({ address: { environment: addressEnvironment, class: addressClass }, plan: { template: 'vm-general', size: 'small', class: group, environment, cost_class }, priced, verdict, approval, quota });
      }
    }
  }
  return all;
}
