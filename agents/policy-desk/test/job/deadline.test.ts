// agents/policy-desk/test/job/deadline.test.ts: the time and the caller. The runtime stops waiting for the job 30 seconds before `deliver_by`, and a caller can hang up. The question: does the job hire
// the model for a caller that is gone, or give a verdict that the runtime will not read?
import { describe, expect, it } from 'vitest';
import { RUNTIME_MARGIN_MS, runVerdict } from '../../src/job/index.ts';
import { makeRig, refusalOf } from './rig.ts';

describe('the time that is left', () => {
  it('ends the job deadline (422) with one millisecond less than the margin of the runtime, and gives the verdict with the margin itself', async () => {
    const late = makeRig({ deliverInMs: RUNTIME_MARGIN_MS - 1 });
    const refusal = await refusalOf(late.run());
    expect([refusal.code, refusal.status]).toEqual(['deadline', 422]);
    expect(refusal.message).toBe('The job has too little time left to give the verdict.');
    expect((await makeRig({ deliverInMs: RUNTIME_MARGIN_MS }).run()).verdict).toBe('allow');
    expect(RUNTIME_MARGIN_MS).toBe(30_000);
  });

  it('refuses a time that is not a number: a time that is not known is never enough time', async () => {
    const rig = makeRig();
    const refusal = await refusalOf(runVerdict(rig.deps, rig.request, { ...rig.context, deliverByMs: Number.NaN }, rig.gateway.now()));
    expect(refusal.code).toBe('deadline');
  });
});

describe('a caller that hangs up', () => {
  it('stops the job before the X.509-SVID with deadline (422): nothing is asked of the gateway, the store or the model, and the same job with a caller that waits gives a verdict', async () => {
    const rig = makeRig();
    const gone = new AbortController();
    gone.abort();
    const refusal = await refusalOf(rig.run({ signal: gone.signal }));
    expect([refusal.code, refusal.status]).toEqual(['deadline', 422]);
    expect(rig.events).toEqual(['take']);
    expect((await makeRig().run({ signal: new AbortController().signal })).verdict).toBe('allow');
  });

  it('stops the job before the model is hired when the caller hangs up while the policy store is read', async () => {
    const rig = makeRig();
    const caller = new AbortController();
    const transport = rig.deps.calls.transport;
    const deps = { ...rig.deps, calls: { ...rig.deps.calls, transport: async (request: Parameters<typeof transport>[0]) => { const reply = await transport(request); caller.abort(); return reply; } } };
    const refusal = await refusalOf(runVerdict(deps, rig.request, rig.context, rig.gateway.now(), caller.signal));
    expect(refusal.code).toBe('deadline');
    expect(rig.events).toEqual(['take', 'svid', 'store']);
    expect(rig.decideInputs).toEqual([]);
  });
});
