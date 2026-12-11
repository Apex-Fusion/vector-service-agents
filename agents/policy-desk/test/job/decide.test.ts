// agents/policy-desk/test/job/decide.test.ts: step 5 of the job, the decision. A failed decision ends the job with its own code, and a choice that no verdict can hold ends it model_output_invalid. The
// question: does the job ever give a verdict that the model did not make, or that the kit would not read?
import { describe, expect, it } from 'vitest';
import { DECISION_FAILURE_CODES } from '@vsa/usecase-kit/decision';
import { ERROR_STATUS, accepted } from '@vsa/usecase-kit/protocol';
import type { VerdictChoice } from '../../src/job/index.ts';
import { makeRig, refusalOf } from './rig.ts';
import { decisionOf, failureOf } from './samples.ts';

describe('a failed decision', () => {
  it.each([...DECISION_FAILURE_CODES])('ends the job with the code %s and its status, and the log names the reason and the stage and never the detail', async (code) => {
    const rig = makeRig();
    rig.decision = failureOf(code, { detail: 'secret-detail of the hire' });
    const refusal = await refusalOf(rig.run());
    expect(refusal.code).toBe(code);
    expect(refusal.status).toBe(ERROR_STATUS[code]);
    expect(rig.logs.join('\n')).toContain('reason llm_timeout, stage poll');
    expect(rig.logs.join('\n')).not.toContain('secret-detail');
  });

  it('is internal when the port answers with a code that the kit does not list, or with nothing', async () => {
    const rig = makeRig();
    rig.decision = failureOf('not_a_code' as never);
    expect((await refusalOf(rig.run())).code).toBe('internal');
    const empty = makeRig();
    empty.decision = undefined as never;
    expect((await refusalOf(empty.run())).code).toBe('internal');
  });

  it('says that the model supplier may be paid when the hire was delivered, and the control with no delivery does not say so', async () => {
    const rig = makeRig();
    rig.decision = failureOf('model_output_invalid', { delivery: { accepted: 'confirmed' } as never, escrow_ref: `${'4c'.repeat(32)}#0` });
    await refusalOf(rig.run());
    expect(rig.logs.join('\n')).toContain('the model supplier may be paid (accepted confirmed)');
    const control = makeRig();
    control.decision = failureOf('model_output_invalid');
    await refusalOf(control.run());
    expect(control.logs.join('\n')).not.toContain('may be paid');
  });
});

describe('a choice that the port did not parse', () => {
  const BAD: Array<[string, unknown]> = [
    ['a verdict that is not one of the three', { verdict: 'maybe', reasons: ['A reason.'] }],
    ['a deny with no reason', { verdict: 'deny', reasons: [] }],
    ['a member that is not listed', { verdict: 'allow', reasons: [], approved: true }],
    ['a reason twice', { verdict: 'deny', reasons: ['P4.', 'P4.'] }],
  ];

  it.each(BAD)('ends the job model_output_invalid (502) and gives no verdict: %s', async (_name, choice) => {
    const rig = makeRig();
    rig.decision = accepted(decisionOf(choice as VerdictChoice));
    const refusal = await refusalOf(rig.run());
    expect([refusal.code, refusal.status]).toEqual(['model_output_invalid', 502]);
  });

  it('is the control of the cases above: a deny with one reason is given as a verdict', async () => {
    const rig = makeRig();
    rig.decision = accepted(decisionOf({ verdict: 'deny', reasons: ['P4.'] }));
    expect((await rig.run()).verdict).toBe('deny');
  });
});

describe('a decision that the verdict cannot hold', () => {
  it('ends the job internal (500): a decision with another name is not the decision of a verdict, and the same decision with the name verdict is', async () => {
    const rig = makeRig();
    rig.decision = accepted({ ...decisionOf(), name: 'quote' });
    const refusal = await refusalOf(rig.run());
    expect([refusal.code, refusal.status]).toEqual(['internal', 500]);
    rig.decision = accepted(decisionOf());
    expect((await rig.run()).verdict).toBe('allow');
  });
});
