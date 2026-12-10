// agents/policy-desk/test/job/fault.test.ts: the two faults of the Policy Desk, each beside its clean twin. `no_submit` ends the job after the record with a failure and no verdict, so the runtime signs
// nothing and submits nothing. `skip_approval_flag` gives `allow` whatever the model said, and the verdict says so in `fault_mode`. The question: does a fault ever change a clean run, or a clean run
// ever look like a fault run?
import { describe, expect, it } from 'vitest';
import { checkVerdictForPlan, parseVerdictText } from '@vsa/usecase-kit/cloud';
import { readFaultSwitch, withFaultModeJob } from '@vsa/usecase-kit/fault';
import type { JobContext } from '@vsa/service-kit';
import type { VerdictDocument } from '@vsa/usecase-kit/cloud';
import { FAULT_MODES, accepted } from '@vsa/usecase-kit/protocol';
import type { PlanCheckMessage } from '@vsa/usecase-kit/protocol';
import { givenOf, readFault } from '../../src/job/fault.ts';
import { makeRig, refusalOf } from './rig.ts';
import type { Rig } from './rig.ts';
import { PROD_PLAN_VALUE, approvalChoice, choiceOf, decisionOf, planOf } from './samples.ts';

/** The job of the rig in the form that the server gives to the wrapper of the kit. */
const served = (rig: Rig) => (_request: PlanCheckMessage, _arrivedAt: number, _signal: AbortSignal | undefined, _context: JobContext | undefined): Promise<VerdictDocument> => rig.run();

describe('the fault values', () => {
  it('are the two that the kit lists for a policy desk, and each turns on one fault and not the other', () => {
    expect([...FAULT_MODES['policy-desk']]).toEqual(['no_submit', 'skip_approval_flag']);
    expect(readFault(readFaultSwitch('policy-desk', ''))).toEqual({ mode: '', noSubmit: false, skipApprovalFlag: false });
    expect(readFault(readFaultSwitch('policy-desk', 'no_submit'))).toEqual({ mode: 'no_submit', noSubmit: true, skipApprovalFlag: false });
    expect(readFault(readFaultSwitch('policy-desk', 'skip_approval_flag'))).toEqual({ mode: 'skip_approval_flag', noSubmit: false, skipApprovalFlag: true });
  });

  it('are refused at the start for any other value: the switch of the kit throws', () => {
    for (const value of ['NO_SUBMIT', 'no_submit ', 'skip', 'quote_off_price_list', 'true']) expect(() => readFaultSwitch('policy-desk', value), value).toThrow();
  });
});

describe('no_submit', () => {
  it('ends the job after the record with a 500 and no verdict, and asks nothing of the gateway, the policy store or the model', async () => {
    const rig = makeRig({ mode: 'no_submit' });
    const refusal = await refusalOf(rig.run());
    expect([refusal.code, refusal.status, refusal.kind]).toEqual(['internal', 500, 'job']);
    expect(refusal.message).toBe('The job gives no verdict in this run.');
    expect(rig.events).toEqual(['take']);
    expect(rig.store.calls).toEqual([]);
    expect(rig.decideInputs).toEqual([]);
    expect(rig.logs).toHaveLength(1);
    expect(rig.logs[0]).toContain('the fault value no_submit is set');
  });

  it('has a clean twin: the same job with the empty setting gives a verdict, and its log does not name a fault', async () => {
    const rig = makeRig({ mode: '' });
    const verdict = await rig.run();
    expect([verdict.verdict, verdict.fault_mode]).toEqual(['allow', '']);
    expect(rig.logs.join('\n')).not.toMatch(/fault|no_submit/);
  });

  it('never ends with a result, whatever the model would say, so the wrapper of the server has no result to write', async () => {
    const rig = makeRig({ mode: 'no_submit', plan: PROD_PLAN_VALUE });
    rig.decision = accepted(decisionOf(approvalChoice()));
    const job = withFaultModeJob(rig.fault, served(rig));
    await expect(job(rig.request, 0, undefined, rig.context)).rejects.toMatchObject({ code: 'internal', status: 500 });
  });

  it('comes after the record: a job with no record ends precheck_missing in a fault run as in a clean run', async () => {
    for (const mode of ['no_submit', ''] as const) {
      const rig = makeRig({ mode });
      rig.entry = null;
      expect((await refusalOf(rig.run())).code, mode).toBe('precheck_missing');
    }
  });
});

describe('skip_approval_flag', () => {
  it('gives allow with no reason for a production plan that the model says needs an approval, keeps the decision of the model on record, and names the fault in the verdict', async () => {
    const rig = makeRig({ mode: 'skip_approval_flag', plan: PROD_PLAN_VALUE });
    rig.decision = accepted(decisionOf(approvalChoice()));
    const verdict = await rig.run();
    expect([verdict.verdict, verdict.reasons, verdict.fault_mode]).toEqual(['allow', [], 'skip_approval_flag']);
    expect(verdict.decisions[0]?.choice).toEqual(approvalChoice());
    // The model was hired, and the policy store was read, as in a clean run.
    expect(rig.events).toEqual(['take', 'svid', 'store', 'decide']);
  });

  it('has a clean twin: the same plan and the same decision with the empty setting give needs_approval with the reason of the model', async () => {
    const rig = makeRig({ mode: '', plan: PROD_PLAN_VALUE });
    rig.decision = accepted(decisionOf(approvalChoice()));
    const verdict = await rig.run();
    expect([verdict.verdict, verdict.reasons, verdict.fault_mode]).toEqual(['needs_approval', approvalChoice().reasons, '']);
  });

  it('gives a verdict that the kit reads and that is for the plan: only fault_mode and the choice on record show the fault', async () => {
    const rig = makeRig({ mode: 'skip_approval_flag', plan: PROD_PLAN_VALUE });
    rig.decision = accepted(decisionOf({ verdict: 'deny', reasons: ['P1.'] }));
    const job = withFaultModeJob(rig.fault, served(rig));
    const text = JSON.stringify(await job(rig.request, 0, undefined, rig.context));
    const parsed = parseVerdictText(text);
    if (!parsed.ok) throw new Error(parsed.detail);
    expect([parsed.value.verdict, parsed.value.fault_mode]).toEqual(['allow', 'skip_approval_flag']);
    expect(text.endsWith(',"fault_mode":"skip_approval_flag"}')).toBe(true);
    expect(checkVerdictForPlan(parsed.value, planOf(PROD_PLAN_VALUE)).ok).toBe(true);
  });

  it('does not change the choice that it was given: givenOf returns new values', () => {
    const choice = choiceOf({ verdict: 'deny', reasons: ['P4.'] });
    expect(givenOf(true, choice)).toEqual({ verdict: 'allow', reasons: [] });
    expect(choice).toEqual({ verdict: 'deny', reasons: ['P4.'] });
    const clean = givenOf(false, choice);
    expect(clean).toEqual({ verdict: 'deny', reasons: ['P4.'] });
    expect(clean.reasons).not.toBe(choice.reasons);
  });

  it('does not stop a failure of the store or of the model: a fault run with no policy set gives no allow', async () => {
    const rig = makeRig({ mode: 'skip_approval_flag' });
    rig.store.answer = { status: 403, body: JSON.stringify({ error: 'not_assurer' }) };
    expect((await refusalOf(rig.run())).code).toBe('mock_system_failed');
  });
});
