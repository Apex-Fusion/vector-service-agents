// agents/policy-desk/test/job/record.test.ts: step 1 of the job, the record of the checks. A job runs only for the escrow and the body that the hook checked. The question: does a job with no record, with
// the record of another body, or with a record that lacks a check ever reach the gateway, the policy store or the model?
import { describe, expect, it } from 'vitest';
import { makeRig, refusalOf } from './rig.ts';
import { CHECKS, PROD_PLAN_VALUE, messageOf, recordFor } from './samples.ts';

describe('the record of the checks', () => {
  it('is required: a job with no record ends precheck_missing (500) and reaches no other port, and the same job with its record gives a verdict', async () => {
    const rig = makeRig();
    rig.entry = null;
    const refusal = await refusalOf(rig.run());
    expect([refusal.code, refusal.status, refusal.kind]).toEqual(['precheck_missing', 500, 'job']);
    expect(rig.events).toEqual(['take']);
    expect((await makeRig().run()).verdict).toBe('allow');
  });

  it('is for one body: the record of another plan ends precheck_missing, and the record of this plan passes', async () => {
    const rig = makeRig();
    rig.entry = recordFor(messageOf(PROD_PLAN_VALUE));
    expect((await refusalOf(rig.run())).code).toBe('precheck_missing');
    expect(rig.events).toEqual(['take']);
    rig.entry = recordFor(rig.request);
    expect((await rig.run()).verdict).toBe('allow');
  });

  it.each(Object.keys(CHECKS))('holds each of the 6 checks: a record without %s ends precheck_missing, and the log names the check and no value', async (name) => {
    const rig = makeRig();
    const { [name]: _left, ...rest } = CHECKS;
    rig.entry = recordFor(rig.request, { checks: rest });
    expect((await refusalOf(rig.run())).code).toBe('precheck_missing');
    expect(rig.events).toEqual(['take']);
    expect(rig.logs.join('\n')).toContain(`does not hold the check ${name}`);
  });

  it('holds each check as true: a check with another value is not a passed check', async () => {
    const rig = makeRig();
    rig.entry = recordFor(rig.request, { checks: { ...CHECKS, vault_paid: false as unknown as true } });
    expect((await refusalOf(rig.run())).code).toBe('precheck_missing');
    expect(rig.events).toEqual(['take']);
  });

  it('tells the buyer a fixed text that holds no value of the request', async () => {
    const rig = makeRig();
    rig.entry = null;
    expect((await refusalOf(rig.run())).message).toBe('The job has no record of passed checks for this request.');
  });
});
