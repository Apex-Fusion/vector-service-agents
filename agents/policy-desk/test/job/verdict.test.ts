// agents/policy-desk/test/job/verdict.test.ts: the job of the Policy Desk on its happy path. The job takes the record of the hook, gets its X.509-SVID, reads the policy set from the policy store with
// the certificate, asks the model one time, and gives the verdict document. The question: is the answer a verdict that the kit reads, for this plan and this policy set, with the choice of the model as
// it was made? Does a secret reach a log or the answer?
import { describe, expect, it } from 'vitest';
import { VERDICT_SCHEMA, checkVerdictForPlan, parsePolicySet, parseVerdict, parseVerdictText, planSha256, policySetSha256 } from '@vsa/usecase-kit/cloud';
import { accepted } from '@vsa/usecase-kit/protocol';
import { VERDICT_SPEC } from '../../src/job/index.ts';
import { expectNoSecrets, json, makeRig } from './rig.ts';
import { BASES, PLAN_VALUE, PROD_PLAN_VALUE, RULES, approvalChoice, choiceOf, decisionOf, planOf, policySetOf } from './samples.ts';

const valueOf = <T>(result: { ok: true; value: T } | { ok: false; detail: string }): T => {
  if (!result.ok) throw new Error(result.detail);
  return result.value;
};

describe('the job of a plan that the model allows', () => {
  it('gives the verdict document of the kit: the hashes of the plan and of the policy set, the verdict and the reasons of the model, the one decision, and the empty fault setting', async () => {
    const rig = makeRig();
    const verdict = await rig.run();
    expect(verdict).toEqual({
      schema: VERDICT_SCHEMA,
      plan_sha256: valueOf(planSha256(planOf())),
      verdict: 'allow',
      reasons: choiceOf().reasons,
      policy_set_sha256: valueOf(policySetSha256(RULES)),
      decisions: [decisionOf()],
      fault_mode: '',
    });
    expect(Object.keys(verdict)).toEqual(['schema', 'plan_sha256', 'verdict', 'reasons', 'policy_set_sha256', 'decisions', 'fault_mode']);
  });

  it('gives bytes that the parsers of the kit read as the same verdict, and the verdict is for the plan that was sent and for no other plan', async () => {
    const rig = makeRig();
    const verdict = await rig.run();
    const text = JSON.stringify(verdict);
    expect(valueOf(parseVerdict(verdict))).toEqual(verdict);
    expect(valueOf(parseVerdictText(text))).toEqual(verdict);
    expect(JSON.stringify(valueOf(parseVerdictText(text)))).toBe(text);
    expect(checkVerdictForPlan(verdict, planOf())).toEqual({ ok: true, value: verdict.plan_sha256 });
    const other = checkVerdictForPlan(verdict, planOf(PROD_PLAN_VALUE));
    expect(other.ok ? 'ok' : other.code).toBe('verdict_wrong_plan');
  });

  it('reaches its ports in the order of the page, one time each: the record, the X.509-SVID, the policy store, the decision', async () => {
    const rig = makeRig();
    await rig.run();
    expect(rig.events).toEqual(['take', 'svid', 'store', 'decide']);
    expect(rig.takes).toEqual([rig.context.escrowRef]);
  });

  it('reads the policy set of the tenant of the plan on the client-certificate host, with the certificate and the key of the X.509-SVID', async () => {
    const rig = makeRig();
    await rig.run();
    expect(rig.store.calls).toHaveLength(1);
    const call = rig.store.calls[0]!;
    expect([call.method, call.url, call.body]).toEqual(['GET', `${BASES.mtlsBase}/t/run1/policy/set`, null]);
    expect(call.cert).toContain('BEGIN CERTIFICATE');
    expect(call.key).toContain('PRIVATE KEY');
  });

  it('gives the model the plan and the rules of the policy set, and nothing of the sender, the delegation or the hash of the set', async () => {
    const rig = makeRig();
    await rig.run();
    expect(rig.decideInputs).toEqual([{ plan: PLAN_VALUE, policy_set: RULES.map((rule) => ({ id: rule.id, text: rule.text })) }]);
    const sent = JSON.stringify(rig.decideInputs);
    expect(sent).not.toContain(rig.request.sender_did);
    expect(sent).not.toContain(rig.request.delegation);
    expect(sent).not.toContain(policySetOf().sha256);
  });

  it('names the policy set that the store gave: another set of rules gives another hash in the verdict', async () => {
    const rules = [{ id: 'R1', text: 'Every plan needs the approval of the hiring organisation.' }];
    const rig = makeRig();
    rig.store.answer = json(200, policySetOf(rules));
    const verdict = await rig.run();
    expect(verdict.policy_set_sha256).toBe(policySetOf(rules).sha256);
    expect(verdict.policy_set_sha256).not.toBe(policySetOf().sha256);
    expect(valueOf(parsePolicySet(policySetOf(rules))).sha256).toBe(verdict.policy_set_sha256);
  });

  it('writes one line to the log, with the escrow and the verdict, and no key, no certificate and no text of the plan or of a rule reaches the log or the answer', async () => {
    const rig = makeRig();
    const verdict = await rig.run();
    expect(rig.logs).toHaveLength(1);
    expect(rig.logs[0]).toMatch(/^policy desk: gave the verdict allow with 1 reasons \(escrow [0-9a-f]{64}#0, \d+ ms\)$/);
    expectNoSecrets(rig, [...rig.logs, JSON.stringify(verdict)]);
    expect(rig.logs.join('\n')).not.toMatch(/run1-req-a|pg-standard|production environment/);
  });
});

describe('the verdict of the model', () => {
  it.each([
    ['needs_approval', PROD_PLAN_VALUE, approvalChoice()],
    ['deny', { ...PLAN_VALUE, size: 'large' }, { verdict: 'deny' as const, reasons: ['P4: a database of the size large is not allowed in the development environment.'] }],
    ['allow', PLAN_VALUE, { verdict: 'allow' as const, reasons: [] }],
  ])('is given as it was made: %s with its reasons, and no code changes it', async (name, plan, choice) => {
    const rig = makeRig({ plan });
    rig.decision = accepted(decisionOf(choice));
    const verdict = await rig.run();
    expect(verdict.verdict).toBe(name);
    expect(verdict.reasons).toEqual(choice.reasons);
    expect(verdict.decisions[0]?.choice).toEqual(choice);
    expect(verdict.plan_sha256).toBe(valueOf(planSha256(planOf(plan))));
  });

  it('is not judged by the code: an allow of the model for a production plan is given as allow, because no code overrides the model', async () => {
    const rig = makeRig({ plan: PROD_PLAN_VALUE });
    const verdict = await rig.run();
    expect([verdict.verdict, verdict.fault_mode]).toEqual(['allow', '']);
  });

  it('is kept in the NFC form: a reason that the model wrote in another form is the same text in the verdict and in its bytes', async () => {
    const decomposed = 'P1: the plan is for the production environment, cafe\u0301.';
    const rig = makeRig({ plan: PROD_PLAN_VALUE });
    rig.decision = accepted(decisionOf({ verdict: 'needs_approval', reasons: [decomposed] }));
    const verdict = await rig.run();
    expect(verdict.reasons).toEqual([decomposed.normalize('NFC')]);
    expect(valueOf(parseVerdictText(JSON.stringify(verdict)))).toEqual(verdict);
  });

  it('comes from the decision named verdict, whose parser the job holds', () => {
    expect(VERDICT_SPEC.parse(choiceOf())).toEqual({ ok: true, value: choiceOf() });
  });
});
