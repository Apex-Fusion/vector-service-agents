// The decision of a cloud route on the facts of a call (src/cloud.ts). It reads nothing, so each test gives it the facts. Each refusal has the facts that pass beside it, and the facts
// differ in one fact. The order of the checks has tests of its own: the first failure in the order is the answer.
// The last tests give the decision each case of the table of test/support/cloud-cases.ts: the proof script gives the same table to the real Open Policy Agent.
import { describe, expect, it } from 'vitest';
import { CLOUD_SYSTEMS, CLOUD_SYSTEM_NAMES, decideCloud, needsApproval } from '../src/cloud.ts';
import { APPROVAL_CODES, DECIDER_CODES, VERDICT_CODES } from '../src/errors.ts';
import type { Outcome } from '../src/errors.ts';
import { CLOUD_CASES, devFacts as facts, largeFacts as large, prodFacts as prod, sweepFacts } from './support/cloud-cases.ts';

const answer = (decided: Outcome<null>): unknown => (decided.ok ? 'pass' : [decided.refusal.status, decided.refusal.code, decided.refusal.rule]);

describe('the cloud systems', () => {
  it('are four: one for each environment and each resource class', () => {
    expect(CLOUD_SYSTEMS).toStrictEqual({
      'cloud-dev-compute': { environment: 'dev', class: 'compute' }, 'cloud-dev-database': { environment: 'dev', class: 'database' },
      'cloud-prod-compute': { environment: 'prod', class: 'compute' }, 'cloud-prod-database': { environment: 'prod', class: 'database' },
    });
    expect(CLOUD_SYSTEM_NAMES).toStrictEqual(['cloud-dev-compute', 'cloud-dev-database', 'cloud-prod-compute', 'cloud-prod-database']);
  });
  it('ask for an approval for production and for the cost class high, and for no other plan', () => {
    expect([needsApproval('dev', 'low'), needsApproval('dev', 'high'), needsApproval('prod', 'low'), needsApproval('prod', 'high')]).toStrictEqual([false, true, true, true]);
  });
});

describe('a plan that passes', () => {
  it('passes: development, the cost class low, a good verdict, no approval and room in the quota', () => {
    expect(answer(decideCloud(facts()))).toBe('pass');
  });
  it('passes for production and for the cost class high with a good approval', () => {
    expect([answer(decideCloud(prod())), answer(decideCloud(large()))]).toStrictEqual(['pass', 'pass']);
  });
  it('passes with the verdict needs_approval: the address and the price table say whether an approval is needed, and not the verdict', () => {
    expect(answer(decideCloud(facts({ verdict: { state: 'good', verdict: 'needs_approval' } })))).toBe('pass');
    expect(answer(decideCloud(prod({ verdict: { state: 'good', verdict: 'needs_approval' } })))).toBe('pass');
  });
  it('passes when the size takes exactly what is left of the quota', () => {
    expect(answer(decideCloud(facts({ quota: { units: 8, used: 7 } })))).toBe('pass');
    expect(answer(decideCloud(large({ quota: { units: 8, used: 4 } })))).toBe('pass');
  });
});

describe('a plan that does not fit the address or the tables of the tenant', () => {
  const base = facts().plan;
  it.each([
    ['says another environment than the address', facts({ plan: { ...base, environment: 'prod' } }), 'plan.environment'],
    ['says another resource class than the address', facts({ plan: { ...base, class: 'database' } }), 'plan.class'],
    ['names a size that the catalogue of the tenant does not have', facts({ priced: null }), 'plan.template'],
    ['names a template of another class and says the class of the address', facts({ priced: { class: 'database', units: 1, cost_class: 'low' } }), 'plan.template_class'],
    ['says low for a size that the price table gives high', large({ plan: { ...large().plan, cost_class: 'low' } }), 'plan.cost_class'],
    ['says high for a size that the price table gives low', facts({ plan: { ...base, cost_class: 'high' }, approval: { state: 'good' } }), 'plan.cost_class'],
  ])('is refused with 403 plan_mismatch when it %s', (_name, given, rule) => {
    expect(answer(decideCloud(given))).toStrictEqual([403, 'plan_mismatch', rule]);
  });
  it('is refused before its verdict, its approval and the quota are read: a plan with the wrong labels gets plan_mismatch and no other code', () => {
    const all = facts({ plan: { ...base, environment: 'prod' }, verdict: { state: 'missing' }, approval: { state: 'refused', code: 'approval_revoked', detail: 'x' }, quota: { units: 8, used: 8 } });
    expect(answer(decideCloud(all))).toStrictEqual([403, 'plan_mismatch', 'plan.environment']);
  });
  it('a plan that says low for a large size does not skip the approval: it is refused with a good approval and with none', () => {
    const lying = { ...large().plan, cost_class: 'low' as const };
    expect(answer(decideCloud(large({ plan: lying })))).toStrictEqual([403, 'plan_mismatch', 'plan.cost_class']);
    expect(answer(decideCloud(large({ plan: lying, approval: { state: 'missing' } })))).toStrictEqual([403, 'plan_mismatch', 'plan.cost_class']);
  });
});

describe('the verdict record', () => {
  it('is needed: a plan with none is refused with 403 verdict_missing, at each address', () => {
    expect(answer(decideCloud(facts({ verdict: { state: 'missing' } })))).toStrictEqual([403, 'verdict_missing', 'verdict.missing']);
    expect(answer(decideCloud(prod({ verdict: { state: 'missing' } })))).toStrictEqual([403, 'verdict_missing', 'verdict.missing']);
  });
  it.each(VERDICT_CODES)('refuses with the code of the check and its words: %s', (code) => {
    const decided = decideCloud(facts({ verdict: { state: 'refused', code, detail: 'the words of the check' } }));
    expect(answer(decided)).toStrictEqual([403, code, `verdict.${code}`]);
    if (!decided.ok) expect(decided.refusal.message).toBe('the words of the check');
  });
  it('refuses a good record whose verdict is deny with 403 verdict_denied, also with a good approval', () => {
    expect(answer(decideCloud(facts({ verdict: { state: 'good', verdict: 'deny' } })))).toStrictEqual([403, 'verdict_denied', 'verdict.denied']);
    expect(answer(decideCloud(prod({ verdict: { state: 'good', verdict: 'deny' } })))).toStrictEqual([403, 'verdict_denied', 'verdict.denied']);
  });
  it('comes before the approval and the quota', () => {
    const both = prod({ verdict: { state: 'missing' }, approval: { state: 'missing' }, quota: { units: 8, used: 8 } });
    expect(answer(decideCloud(both))).toStrictEqual([403, 'verdict_missing', 'verdict.missing']);
  });
});

describe('the approval', () => {
  it('is needed for production: a plan with none is refused with 403 approval_not_found', () => {
    expect(answer(decideCloud(prod({ approval: { state: 'missing' } })))).toStrictEqual([403, 'approval_not_found', 'approval.missing']);
  });
  it('is needed for the cost class high in development: a plan with none is refused with 403 approval_not_found', () => {
    expect(answer(decideCloud(large({ approval: { state: 'missing' } })))).toStrictEqual([403, 'approval_not_found', 'approval.missing']);
  });
  it.each(APPROVAL_CODES)('refuses a plan that needs one with the code of the approval check and its words: %s', (code) => {
    for (const given of [prod, large]) {
      const decided = decideCloud(given({ approval: { state: 'refused', code, detail: 'the words of the check' } }));
      expect(answer(decided)).toStrictEqual([403, code, `approval.${code}`]);
      if (!decided.ok) expect(decided.refusal.message).toBe('the words of the check');
    }
  });
  it('is not needed for development and the cost class low: an approval that is not good does not refuse such a plan', () => {
    expect(answer(decideCloud(facts({ approval: { state: 'refused', code: 'approval_expired', detail: 'x' } })))).toBe('pass');
    expect(answer(decideCloud(facts({ approval: { state: 'good' } })))).toBe('pass');
  });
  it('comes before the quota', () => {
    expect(answer(decideCloud(prod({ approval: { state: 'missing' }, quota: { units: 8, used: 8 } })))).toStrictEqual([403, 'approval_not_found', 'approval.missing']);
  });
});

describe('the quota', () => {
  it('refuses with 403 quota_exceeded a size that takes more than is left, and says the three numbers', () => {
    const decided = decideCloud(large({ quota: { units: 8, used: 5 } }));
    expect(answer(decided)).toStrictEqual([403, 'quota_exceeded', 'quota.exceeded']);
    if (!decided.ok) expect(decided.refusal.message).toBe('the quota of the tenant for the class compute is 8 units, 5 are in use, and this size takes 4');
  });
  it('refuses each size at a quota that is full, and a quota of nothing', () => {
    expect(answer(decideCloud(facts({ quota: { units: 8, used: 8 } })))).toStrictEqual([403, 'quota_exceeded', 'quota.exceeded']);
    expect(answer(decideCloud(facts({ quota: { units: 0, used: 0 } })))).toStrictEqual([403, 'quota_exceeded', 'quota.exceeded']);
  });
});

describe('each refusal of the decision', () => {
  it('names a code of the closed list of the decider', () => {
    const refusals = [
      facts({ priced: null }), facts({ verdict: { state: 'missing' } }), facts({ verdict: { state: 'good', verdict: 'deny' } }), prod({ approval: { state: 'missing' } }), facts({ quota: { units: 8, used: 8 } }),
      ...VERDICT_CODES.map((code) => facts({ verdict: { state: 'refused', code, detail: 'x' } })), ...APPROVAL_CODES.map((code) => prod({ approval: { state: 'refused', code, detail: 'x' } })),
    ].map((given) => decideCloud(given));
    const codes = refusals.map((decided) => (decided.ok ? 'pass' : decided.refusal.code));
    expect(codes).not.toContain('pass');
    for (const code of codes) expect(DECIDER_CODES as readonly string[], code).toContain(code);
    // Each code of the list is the answer for some facts.
    expect([...new Set(codes)].sort()).toStrictEqual([...DECIDER_CODES].sort());
  });
});

describe('the table of cases that the built-in decision and the policy of Open Policy Agent share', () => {
  it.each(CLOUD_CASES.map((given) => [given.name, given] as const))('%s', (_name, given) => {
    const decided = decideCloud(given.facts);
    expect(decided.ok ? 'pass' : decided.refusal.code).toBe(given.answer);
  });
  it('names each case once, and has a pass and each code of the decider as an answer', () => {
    expect(new Set(CLOUD_CASES.map((given) => given.name)).size).toBe(CLOUD_CASES.length);
    expect([...new Set(CLOUD_CASES.map((given) => given.answer))].sort()).toStrictEqual(['pass', ...DECIDER_CODES].sort());
  });
  it('comes with the facts of each combination, which the decision answers with a pass or a code of its list', () => {
    const all = sweepFacts();
    expect(all).toHaveLength(23_040);
    const answers = new Set(all.map((given) => { const decided = decideCloud(given); return decided.ok ? 'pass' : decided.refusal.code; }));
    for (const found of answers) expect(['pass', ...DECIDER_CODES], found).toContain(found);
    expect(answers.has('pass') && answers.has('plan_mismatch') && answers.has('quota_exceeded')).toBe(true);
  });
});
