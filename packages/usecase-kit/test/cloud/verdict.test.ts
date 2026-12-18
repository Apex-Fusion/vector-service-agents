// packages/usecase-kit/test/cloud/verdict.test.ts: the verdict that the Policy Desk returns for a plan check, and the rule that holds a verdict to a plan. The Provisioning Agent reads the verdict from
// the delivery of its hire, and a cloud system reads it from the verdict record of the proposal document. Each refusal has an accepted twin.
import { describe, expect, expectTypeOf, it } from 'vitest';
import { FAULT_MODES } from '@vsa/usecase-kit/protocol';
import {
  MAX_REASON_CHARS, MAX_VERDICT_REASONS, VERDICTS, VERDICT_DECISION, VERDICT_MEMBERS, VERDICT_SCHEMA, checkVerdictForPlan, parsePlan, parseVerdict, parseVerdictText, planSha256,
} from '@vsa/usecase-kit/cloud';
import type { CloudPlan, Verdict, VerdictDocument } from '@vsa/usecase-kit/cloud';
import type { Json } from './support.ts';
import { MARKER, NFC, NFD, change, decision, expectRefused, must, plan, verdict } from './support.ts';

const PLAN: CloudPlan = must(parsePlan(plan()));
const PLAN_SHA256 = must(planSha256(PLAN));
const sample = (over: Json = {}): Json => verdict(PLAN_SHA256, over);

describe('the names of a verdict', () => {
  it('are the schema, the three values, the members in their order, the limits of the reasons and the name of the decision', () => {
    expect(VERDICT_SCHEMA).toBe('vector.usecase.policy-verdict.v1');
    expect([...VERDICTS]).toStrictEqual(['allow', 'needs_approval', 'deny']);
    expect([...VERDICT_MEMBERS]).toStrictEqual(['schema', 'plan_sha256', 'verdict', 'reasons', 'policy_set_sha256', 'decisions', 'fault_mode']);
    expect([MAX_VERDICT_REASONS, MAX_REASON_CHARS, VERDICT_DECISION]).toStrictEqual([20, 500, 'verdict']);
    expectTypeOf<Verdict>().toEqualTypeOf<'allow' | 'needs_approval' | 'deny'>();
    expectTypeOf<keyof VerdictDocument>().toEqualTypeOf<(typeof VERDICT_MEMBERS)[number]>();
  });
});

describe('parseVerdict', () => {
  it('takes the sample, and the copy holds the same members in the order of the list', () => {
    const result = parseVerdict(sample());
    expect(result).toStrictEqual({ ok: true, value: sample() });
    expect(Object.keys(must(result))).toStrictEqual([...VERDICT_MEMBERS]);
  });

  it('takes each of the three values, and a verdict that is not allow needs a reason', () => {
    for (const value of VERDICTS) expect(parseVerdict(sample({ verdict: value })).ok, value).toBe(true);
    expect(parseVerdict(sample({ verdict: 'allow', reasons: [] })).ok).toBe(true);
    expectRefused(parseVerdict(sample({ verdict: 'needs_approval', reasons: [] })), 'verdict.reasons must hold at least one reason');
    expectRefused(parseVerdict(sample({ verdict: 'deny', reasons: [] })), 'verdict.reasons must hold at least one reason');
    expect(parseVerdict(sample({ verdict: 'deny', reasons: ['Rule P4: a large database is not allowed in the development environment.'] })).ok).toBe(true);
  });

  it.each([
    ['schema', ['vector.usecase.quote.v1', 'vector.usecase.policy-verdict.v2', '', null]],
    ['plan_sha256', ['', 'AB'.repeat(32), 'ab'.repeat(31), MARKER, 7, null]],
    ['verdict', ['', 'Allow', 'approve', 'needs-approval', MARKER, true, null]],
    ['reasons', ['a reason', {}, null, [7], [''], ['a'.repeat(501)], ['a\u0001'], Array.from({ length: 21 }, (_, index) => `Reason ${index}.`), ['One reason.', 'One reason.']]],
    ['policy_set_sha256', ['', 'ab'.repeat(33), MARKER, null]],
    ['decisions', [[], [decision(), decision()], [decision({ name: 'quote' })], [decision({ reasoning: ' ' })], {}, null]],
    ['fault_mode', ['quote_off_price_list', 'route_wrong_class', 'none', MARKER, null, undefined]],
  ] as const)('refuses a %s of another form, names the member and never the value, and takes the sample', (name, bad) => {
    for (const value of bad) expectRefused(parseVerdict({ ...sample(), [name]: value }), `verdict.${name}`);
    expect(parseVerdict(sample()).ok).toBe(true);
  });

  it('takes 20 reasons of 500 characters', () => {
    expect(parseVerdict(sample({ reasons: Array.from({ length: 20 }, (_, index) => `${index}`.padEnd(500, 'a')) })).ok).toBe(true);
  });

  it.each(VERDICT_MEMBERS)('refuses a verdict with no member %s', (name) => {
    expect(parseVerdict(change(sample(), [name], undefined))).toStrictEqual({ ok: false, code: 'bad_shape', detail: `verdict has no member "${name}"` });
  });

  it('refuses a member that is not listed: a verdict names no assurer and no outcome of its own', () => {
    expectRefused(parseVerdict({ ...sample(), assurer_did: 'did:vector:x' }), 'verdict has the member "assurer_did"');
    expectRefused(parseVerdict({ ...sample(), outcome: 'done' }), 'verdict has the member "outcome"');
  });

  it('takes each fault value of the Policy Desk as fault_mode, and the empty text', () => {
    for (const value of ['', ...FAULT_MODES['policy-desk']]) expect(must(parseVerdict(sample({ fault_mode: value }))).fault_mode, value).toBe(value);
  });

  it('does not compare the choice of the decision with the verdict: a fault value can replace the verdict, and fault_mode says so', () => {
    const replaced = sample({ verdict: 'allow', decisions: [decision({ choice: { verdict: 'needs_approval', reasons: ['Rule P1.'] } })], fault_mode: 'skip_approval_flag' });
    expect(must(parseVerdict(replaced))).toMatchObject({ verdict: 'allow', fault_mode: 'skip_approval_flag' });
  });

  it('holds the decision to the form of a decision of the protocol: a sub-job with a member that is missing, and a check that is not a boolean, are refused', () => {
    expectRefused(parseVerdict(sample({ decisions: [change(decision(), ['inference', 'sub_job', 'receipt_signature'], undefined)] })), 'verdict.decisions[0].inference.sub_job has no member "receipt_signature"');
    expectRefused(parseVerdict(sample({ decisions: [change(decision(), ['inference', 'sub_job', 'verification', 'signature_valid'], 'yes')] })), 'verdict.decisions[0].inference.sub_job.verification.signature_valid');
    expectRefused(parseVerdict(sample({ decisions: [change(decision(), ['inference', 'path'], 'direct')] })), 'verdict.decisions[0].inference.path');
    expectRefused(parseVerdict(sample({ decisions: [change(decision(), ['inference', 'accepted'], 'no')] })), 'verdict.decisions[0].inference.accepted');
    expect(parseVerdict(sample({ decisions: [change(decision(), ['inference', 'accepted'], 'pending')] })).ok).toBe(true);
  });

  it('gives a copy with every text in the NFC form, so that the answer text of a Policy Desk stays as it is inside a proposal document', () => {
    const copy = must(parseVerdict(sample({ reasons: [NFD], decisions: [decision({ reasoning: NFD })] })));
    expect(copy.reasons).toStrictEqual([NFC]);
    expect(copy.decisions[0]!.reasoning).toBe(NFC);
    const text = JSON.stringify(copy);
    expect(text.normalize('NFC')).toBe(text);
    expect(parseVerdict(copy)).toStrictEqual({ ok: true, value: copy });
  });

  it.each([null, undefined, [], 'text', 7])('refuses %s as the verdict', (value) => {
    expect(parseVerdict(value)).toStrictEqual({ ok: false, code: 'bad_shape', detail: 'verdict must be a JSON object' });
  });
});

describe('parseVerdictText', () => {
  it('reads the verdict from the answer text of the Policy Desk', () => {
    expect(parseVerdictText(JSON.stringify(sample()))).toStrictEqual({ ok: true, value: sample() });
  });

  it('refuses a text that is not JSON, JSON that is not a verdict, and a value that is not a text, and never throws or repeats the text', () => {
    for (const value of [`{"schema": ${MARKER}`, MARKER, '', '[]', '"allow"', JSON.stringify({ ...sample(), verdict: 'maybe' }), 7, null, undefined, sample()]) {
      expect(() => parseVerdictText(value)).not.toThrow();
      expectRefused(parseVerdictText(value), 'result');
    }
    expect(parseVerdictText(JSON.stringify(sample())).ok).toBe(true);
  });
});

describe('checkVerdictForPlan', () => {
  const read = (): VerdictDocument => must(parseVerdict(sample()));

  it('passes for the plan whose hash the verdict names, and gives that hash', () => {
    expect(checkVerdictForPlan(read(), PLAN)).toStrictEqual({ ok: true, value: PLAN_SHA256 });
  });

  it.each(['tenant', 'request_id', 'template', 'class', 'size', 'environment', 'cost_class'] as const)('refuses a plan that differs in %s: the verdict is for another plan', (name) => {
    const other: Record<string, string> = { tenant: 'run2', request_id: 'req-2', template: 'db-document', class: 'compute', size: 'large', environment: 'prod', cost_class: 'high' };
    const changed = must(parsePlan(change(plan(), [name], other[name])));
    expect(checkVerdictForPlan(read(), changed)).toMatchObject({ ok: false, code: 'verdict_wrong_plan' });
    expect(checkVerdictForPlan(read(), PLAN).ok).toBe(true);
  });

  it('refuses a verdict that names the hash of another plan, also when the reader has the right plan', () => {
    const forOther = must(parseVerdict(sample({ plan_sha256: must(planSha256(must(parsePlan(change(plan(), ['size'], 'large'))))) })));
    expect(checkVerdictForPlan(forOther, PLAN)).toMatchObject({ ok: false, code: 'verdict_wrong_plan' });
  });

  it('is bad_shape for a plan that the parser refuses, and never a pass', () => {
    expect(checkVerdictForPlan(read(), { ...PLAN, units: 4 } as CloudPlan)).toMatchObject({ ok: false, code: 'bad_shape' });
    expect(checkVerdictForPlan(read(), null as unknown as CloudPlan)).toMatchObject({ ok: false, code: 'bad_shape' });
    expect(checkVerdictForPlan(null as unknown as VerdictDocument, PLAN)).toMatchObject({ ok: false, code: 'bad_shape' });
  });
});
