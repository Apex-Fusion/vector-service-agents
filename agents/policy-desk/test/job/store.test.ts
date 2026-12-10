// agents/policy-desk/test/job/store.test.ts: steps 3 and 4 of the job, the X.509-SVID and the policy store. A refusal or a failure of the gateway or of the store ends the job with a 502 code, and never
// with a verdict. The question: does the job ever hire the model, or give a verdict, without the policy set of the store?
import { describe, expect, it } from 'vitest';
import { expectNoSecrets, json, makeRig, refusalOf } from './rig.ts';
import type { Reply } from './rig.ts';
import { RULES, policySetOf } from './samples.ts';

describe('the X.509-SVID', () => {
  it('is required: a gateway that issues none ends the job svid_failed (502) before the policy store and the model, and the same job with a gateway that issues one gives a verdict', async () => {
    const rig = makeRig();
    rig.gateway.setStatus(rig.agent, 'suspended');
    const refusal = await refusalOf(rig.run());
    expect([refusal.code, refusal.status]).toEqual(['svid_failed', 502]);
    expect(rig.events).not.toContain('store');
    expect(rig.events).not.toContain('decide');
    expect(rig.store.calls).toEqual([]);
    expectNoSecrets(rig, [...rig.logs, refusal.message]);
    expect((await makeRig().run()).verdict).toBe('allow');
  });
});

describe('the policy store', () => {
  const CASES: Array<[string, Reply, RegExp]> = [
    ['a refusal of the certificate (401)', json(401, { error: 'svid_invalid', message: 'the certificate is not valid: secret-detail' }), /refused by the policy store \(status 401, reason svid_invalid\)/],
    ['a refusal of the caller (403)', json(403, { error: 'not_assurer', message: 'secret-detail' }), /refused by the policy store \(status 403, reason not_assurer\)/],
    ['a tenant with no policy store (404)', json(404, { error: 'not_found', message: 'secret-detail' }), /failed \(status 404, code not_found\)/],
    ['a store that cannot read the gateway (503)', json(503, { error: 'gateway_unavailable', message: 'secret-detail' }), /failed \(status 503, code gateway_unavailable\)/],
    ['an answer that is not JSON', { status: 200, body: '<html>secret-detail</html>' }, /failed/],
    ['a network failure', { throws: new Error('connect ECONNREFUSED secret-detail') }, /failed/],
    ['an answer that is no policy set', json(200, { rules: [], sha256: 'ab'.repeat(32) }), /is not a policy set/],
    ['a policy set whose hash is not the hash of its rules', json(200, { rules: RULES, sha256: 'ab'.repeat(32) }), /is not a policy set/],
    ['a policy set with a member that is not listed', json(200, { ...policySetOf(), verdict: 'allow' }), /is not a policy set/],
  ];

  it.each(CASES)('ends the job mock_system_failed (502) and never with a verdict for %s: the model is not hired', async (_name, reply, line) => {
    const rig = makeRig();
    rig.store.answer = reply;
    const refusal = await refusalOf(rig.run());
    expect([refusal.code, refusal.status]).toEqual(['mock_system_failed', 502]);
    expect(refusal.message).toBe('The policy store did not give a policy set.');
    expect(rig.events).toEqual(['take', 'svid', 'store']);
    expect(rig.logs.join('\n')).toMatch(line);
    expect(rig.logs.join('\n')).not.toContain('secret-detail');
    expectNoSecrets(rig, [...rig.logs, refusal.message]);
  });

  it('is the control of the cases above: the store that gives the policy set of the tenant leads to a verdict that names that set', async () => {
    const rig = makeRig();
    rig.store.answer = json(200, policySetOf());
    const verdict = await rig.run();
    expect(verdict.policy_set_sha256).toBe(policySetOf().sha256);
    expect(rig.events).toEqual(['take', 'svid', 'store', 'decide']);
  });

  it('is never reached with the plain fetch of the calls: the one call goes through the transport that presents the certificate', async () => {
    const rig = makeRig();
    await rig.run();
    expect(rig.store.calls.map((call) => new URL(call.url).host)).toEqual(['mock-mtls.example']);
  });
});
