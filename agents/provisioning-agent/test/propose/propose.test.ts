// agents/provisioning-agent/test/propose/propose.test.ts: the job `propose` on ports of the test. A clean run gives the proposal: the plan with the signed verdict, a salt and the digest, the two decisions
// and the one sub-job. The model chooses the template, the size, the environment and the specialist, and no code overrides it: a choice that names no template of the catalogue fails the job. The class and
// the cost class of the plan come from the catalogue. Each failure has its twin: the first test.
import { describe, expect, test } from 'vitest';
import { parseCloudPlanDocument } from '@vsa/usecase-kit/cloud';
import { parseProposal, proposalDigest } from '@vsa/usecase-kit/protocol';
import { PLAN_CHECK_KEEP_MS, PROPOSE_DEADLINE_MS, ProposeRefusal, ROUTE_RESERVE_MS, TENANT_RULE } from '../../src/propose/index.ts';
import { AGENT_DID, CATALOGUE, DELEGATION, TENANT, decisionOf, documentOf, must, planOf, prodPlan } from '../fixtures.ts';
import { CHOICE, KEY, NOW, checked, never, recordOf, request, routed, world } from './support.ts';

describe('runPropose: a clean run', () => {
  test('gives the proposal: the document of the kit with the plan and the verdict record, a salt and its digest, the decisions route and accept_verdict, and the plan check as the one sub-job', async () => {
    const w = world();
    const result = await w.run();
    expect(result.outcome).toBe('proposed');
    if (result.outcome !== 'proposed') return;

    const plan = planOf();
    expect(result).toMatchObject({ schema: 'vector.usecase.proposal.v1', use_case: 'cloud-provisioning', outcome: 'proposed', exit_state: null, reason: null, fault_mode: '' });
    expect(result.document).toStrictEqual(JSON.parse(JSON.stringify(documentOf(plan))));
    expect(must(parseCloudPlanDocument(result.document)).plan).toStrictEqual(plan);
    expect(result.salt).toMatch(/^[0-9a-f]{64}$/);
    expect(result.proposal_digest).toBe(must(proposalDigest(result.salt, result.document)));
    expect(parseProposal({ document: result.document, salt: result.salt, proposal_digest: result.proposal_digest }).ok).toBe(true);
    expect(result.decisions.map((decision) => decision.name)).toStrictEqual(['route', 'accept_verdict']);
    expect(result.decisions[0]!.choice).toStrictEqual({ ...CHOICE });
    expect(result.sub_jobs).toHaveLength(1);
    expect(result.sub_jobs[0]).toMatchObject({ capability_id: 'platform.policy.check.v1' });
    expect(result.plan_check).toStrictEqual(recordOf(plan));
  });

  test('asks its ports in this order, each one time, with the delegation key of the delegate of the delegation', async () => {
    const w = world();
    await w.run();
    expect(w.asked.order).toStrictEqual(['authority', 'delegation_key', 'catalogue', 'route', 'plan_check']);
    expect(w.asked.keys).toStrictEqual([KEY, KEY]);
    expect(w.asked.catalogue).toStrictEqual([{ tenant: TENANT, delegation: DELEGATION, deadline_ms: NOW + PROPOSE_DEADLINE_MS - ROUTE_RESERVE_MS - PLAN_CHECK_KEEP_MS }]);
    expect(w.asked.route).toStrictEqual([{ text: 'A small relational database for the test team.', catalogue: CATALOGUE }]);
    expect(w.asked.planCheck).toStrictEqual([{ plan: planOf(), sender: AGENT_DID, delegation: DELEGATION, deadline_ms: NOW + PROPOSE_DEADLINE_MS }]);
  });

  test('takes the class and the cost class of the plan from the catalogue: a large virtual machine is of the class compute and the cost class high', async () => {
    const w = world();
    w.route = () => routed({ specialist: 'compute-provisioner', template: 'vm-general', size: 'large', environment: 'prod' });
    const result = await w.run();
    expect(result.outcome).toBe('proposed');
    expect(w.asked.planCheck[0]!.plan).toStrictEqual({ tenant: TENANT, request_id: 'req-1', template: 'vm-general', class: 'compute', size: 'large', environment: 'prod', cost_class: 'high' });
  });

  test('gives a new salt for each proposal, so two proposals of one document have two digests', async () => {
    const first = await world().run();
    const second = await world().run();
    if (first.outcome !== 'proposed' || second.outcome !== 'proposed') throw new Error('a run of the test did not propose');
    expect(first.salt).not.toBe(second.salt);
    expect(first.proposal_digest).not.toBe(second.proposal_digest);
  });

  test('returns a verdict needs_approval as a proposal: the approval is for the hirer to give', async () => {
    const w = world();
    w.route = () => routed({ specialist: 'compute-provisioner', template: 'vm-general', size: 'small', environment: 'prod' });
    w.planCheck = (input) => checked(input.plan, 'needs_approval');
    const result = await w.run();
    expect(result.outcome).toBe('proposed');
  });
});

describe('runPropose: the choice of the model is not corrected', () => {
  test.each([
    ['a template that the catalogue does not hold', { ...CHOICE, template: 'db-graph' }, 'route_not_in_catalogue'],
    ['a size that the template does not have', { ...CHOICE, size: 'medium' }, 'route_not_in_catalogue'],
    ['a template in another case', { ...CHOICE, template: 'DB-relational' }, 'route_not_in_catalogue'],
    ['the specialist of the other class', { ...CHOICE, specialist: 'compute-provisioner' }, 'route_specialist_mismatch'],
    ['a specialist that is no specialist', { ...CHOICE, specialist: 'catalog-reader' }, 'route_specialist_mismatch'],
    ['an environment that is none', { ...CHOICE, environment: 'staging' }, 'route_invalid'],
    ['a template that is a number', { ...CHOICE, template: 7 }, 'route_invalid'],
  ])('fails for %s, with the decision on record, and hires no Policy Desk', async (_what, choice, code) => {
    const w = world();
    w.route = () => routed(choice);
    const result = await w.run();
    expect(result).toMatchObject({ outcome: 'failed', reason: code, exit_state: 'Failed', plan_check: null, sub_jobs: [], use_case: 'cloud-provisioning' });
    expect(result.decisions.map((decision) => decision.name)).toStrictEqual(['route']);
    expect(result.decisions[0]!.choice).toStrictEqual(choice);
    expect(w.asked.planCheck).toStrictEqual([]);
    expect(result).toMatchObject({ document: null, salt: null, proposal_digest: null });
  });

  test('fails with decision_mismatch when the port types another choice than the record of the decision holds, and with the code of the port when the decision failed', async () => {
    const mismatch = world();
    mismatch.route = () => ({ ok: true, decision: decisionOf('route', { ...CHOICE }), choice: { ...CHOICE, size: 'large' } });
    expect(await mismatch.run()).toMatchObject({ outcome: 'failed', reason: 'decision_mismatch' });
    expect(mismatch.asked.planCheck).toStrictEqual([]);

    const failed = world();
    failed.route = () => ({ ok: false, code: 'model_unavailable' });
    const result = await failed.run();
    expect(result).toMatchObject({ outcome: 'failed', reason: 'model_unavailable', decisions: [] });
  });

  test('fails with internal for an answer of the decision that is none, and for a decision with no record', async () => {
    for (const answer of [undefined, 'route', { ok: true, decision: { name: 'route' }, choice: { ...CHOICE } }]) {
      const w = world();
      w.route = () => answer;
      expect(await w.run()).toMatchObject({ outcome: 'failed', reason: 'internal' });
    }
  });
});

describe('runPropose: the authority', () => {
  test('refuses a delegation that names another agent with delegation_not_mine, before anything is read through a subagent', async () => {
    const w = world();
    w.reading = { delegate: 'f0'.repeat(32), chain_whole: true };
    const refusal = await w.run().then(() => null, (error: unknown) => error);
    expect(refusal).toBeInstanceOf(ProposeRefusal);
    expect(refusal).toMatchObject({ code: 'delegation_not_mine', status: 400 });
    expect(w.asked.order).toStrictEqual(['authority']);
  });

  test('fails with ledger_unavailable when the ledger cannot be read, and with delegation_not_found when the ledger shows no delegate key', async () => {
    const unread = world();
    unread.reading = new Error('the ledger is down');
    expect(await unread.run()).toMatchObject({ outcome: 'failed', reason: 'ledger_unavailable' });
    expect(unread.asked.catalogue).toStrictEqual([]);

    const keyUnread = world();
    keyUnread.delegateKey = new Error('the ledger is down');
    expect(await keyUnread.run()).toMatchObject({ outcome: 'failed', reason: 'ledger_unavailable' });

    const gone = world();
    gone.delegateKey = null;
    expect(await gone.run()).toMatchObject({ outcome: 'failed', reason: 'delegation_not_found' });
    expect(gone.asked.catalogue).toStrictEqual([]);
  });

  test('fails with delegation_key_unknown when the delegate key of the delegation is no key of this service', async () => {
    const w = world();
    w.delegateKey = 'd0'.repeat(28);
    expect(await w.run()).toMatchObject({ outcome: 'failed', reason: 'delegation_key_unknown' });
    expect(w.asked.catalogue).toStrictEqual([]);
  });

  test.each([
    ['a request with no text', request({ request: { request_id: 'req-1' } as never })],
    ['a request with a member that the kit does not know', request({ request: { request_id: 'req-1', text: 'A database.', size: 'large' } as never })],
    ['a request identifier with a space', request({ request: { request_id: 'req 1', text: 'A database.' } })],
  ])('refuses %s with bad_shape, and asks no port', async (_what, given) => {
    const w = world();
    const refusal = await w.run(given).then(() => null, (error: unknown) => error);
    expect(refusal).toMatchObject({ name: 'ProposeRefusal', code: 'bad_shape', status: 400 });
    expect(w.asked.order).toStrictEqual([]);
  });

  test('refuses a tenant that makes no plan with bad_shape and the rule of the tenant', async () => {
    const w = world();
    const refusal = await w.run(request({ tenant: 'Run_1' })).then(() => null, (error: unknown) => error);
    expect(refusal).toMatchObject({ code: 'bad_shape', message: TENANT_RULE });
    expect(w.asked.order).toStrictEqual([]);
  });
});

describe('runPropose: the catalogue', () => {
  test('fails with the code of the read, and asks no model', async () => {
    for (const code of ['not_covered', 'mock_system_failed', 'catalogue_read_timeout', 'sub_delegation_parent_not_live']) {
      const w = world();
      w.catalogue = () => ({ ok: false, code });
      expect(await w.run()).toMatchObject({ outcome: 'failed', reason: code, decisions: [], sub_jobs: [], plan_check: null });
      expect(w.asked.route).toStrictEqual([]);
    }
  });

  test('reads the answer of the port again with the parser of the kit: a catalogue with an unknown member is catalogue_invalid', async () => {
    const w = world();
    w.catalogue = () => ({ ok: true, value: { ...structuredClone(CATALOGUE), prices: [] } });
    expect(await w.run()).toMatchObject({ outcome: 'failed', reason: 'catalogue_invalid' });
    expect(w.asked.route).toStrictEqual([]);
  });

  test('gives internal for a port that throws, and for a code that is not a code', async () => {
    const threw = world();
    threw.catalogue = () => { throw new Error('the port broke'); };
    expect(await threw.run()).toMatchObject({ outcome: 'failed', reason: 'internal' });

    const odd = world();
    odd.catalogue = () => ({ ok: false, code: 'Not A Code' });
    expect(await odd.run()).toMatchObject({ outcome: 'failed', reason: 'internal' });
    expect(odd.log.join('\n')).not.toContain('Not A Code');
  });
});

describe('runPropose: the plan check', () => {
  test.each(['verdict_not_accepted', 'sender_not_active', 'vault_refused', 'policy_desk_not_listed', 'verdict_invalid'])('fails with the code %s of the plan check, and keeps its record and its decision', async (code) => {
    const w = world();
    const record = { ...recordOf(planOf()), accepted: 'no' as const };
    w.planCheck = () => ({ kind: 'failed', code, record, decision: decisionOf('accept_verdict', { accept: false, reasons: ['one reason'] }) });
    const result = await w.run();
    expect(result).toMatchObject({ outcome: 'failed', reason: code, exit_state: 'Failed', sub_jobs: [] });
    expect(result.plan_check).toStrictEqual(record);
    expect(result.decisions.map((decision) => decision.name)).toStrictEqual(['route', 'accept_verdict']);
    expect(result).toMatchObject({ document: null, salt: null, proposal_digest: null });
  });

  test('ends with verdict_denied for a verdict deny: the result is failed, with the record of the plan check, both decisions and the sub-job, and no proposal', async () => {
    const w = world();
    w.planCheck = (input) => checked(input.plan, 'deny');
    const result = await w.run();
    expect(result).toMatchObject({ outcome: 'failed', reason: 'verdict_denied', exit_state: 'Failed' });
    expect(result.plan_check).toStrictEqual(recordOf(planOf(), 'deny'));
    expect(result.decisions).toHaveLength(2);
    expect(result.sub_jobs).toHaveLength(1);
    expect(result).toMatchObject({ document: null, salt: null, proposal_digest: null });
  });

  test('ends with verdict_wrong_plan when the document holds a verdict for another plan, and with bad_document when the document holds another plan', async () => {
    const otherVerdict = world();
    otherVerdict.planCheck = (input) => {
      const document = documentOf(prodPlan());
      return { ...checked(input.plan), document: { ...document, plan: input.plan } };
    };
    expect(await otherVerdict.run()).toMatchObject({ outcome: 'failed', reason: 'verdict_wrong_plan' });

    const otherPlan = world();
    otherPlan.planCheck = (input) => ({ ...checked(input.plan), document: documentOf(prodPlan()) });
    expect(await otherPlan.run()).toMatchObject({ outcome: 'failed', reason: 'bad_document' });

    const noDocument = world();
    noDocument.planCheck = (input) => ({ ...checked(input.plan), document: { schema: 'none' } });
    expect(await noDocument.run()).toMatchObject({ outcome: 'failed', reason: 'bad_document' });
  });

  test('gives internal for a plan check that throws, and for an answer that is none', async () => {
    const threw = world();
    threw.planCheck = () => { throw new TypeError('the plan is not one'); };
    expect(await threw.run()).toMatchObject({ outcome: 'failed', reason: 'internal' });
    expect(threw.log.join('\n')).not.toContain('the plan is not one');

    const none = world();
    none.planCheck = () => null;
    expect(await none.run()).toMatchObject({ outcome: 'failed', reason: 'internal' });
  });
});

describe('runPropose: the time', () => {
  test('starts nothing for a caller that hung up', async () => {
    const w = world();
    const abort = new AbortController();
    abort.abort();
    expect(await w.run(request(), abort.signal)).toMatchObject({ outcome: 'failed', reason: 'aborted' });
    expect(w.asked.order).toStrictEqual([]);
  });

  test('does not read the catalogue without the time for the decision and for the plan check, and does not hire the desk without the time of the plan check', async () => {
    const lateRead = world();
    lateRead.deps.reads.delegation = async () => {
      await lateRead.clock.sleep(PROPOSE_DEADLINE_MS - ROUTE_RESERVE_MS - PLAN_CHECK_KEEP_MS);
      return lateRead.reading as never;
    };
    expect(await lateRead.run()).toMatchObject({ outcome: 'failed', reason: 'deadline' });
    expect(lateRead.asked.catalogue).toStrictEqual([]);

    const lateCheck = world();
    lateCheck.route = async () => {
      await lateCheck.clock.sleep(PROPOSE_DEADLINE_MS - PLAN_CHECK_KEEP_MS + 1);
      return routed();
    };
    const result = await lateCheck.run();
    expect(result).toMatchObject({ outcome: 'failed', reason: 'deadline' });
    expect(result.decisions.map((decision) => decision.name)).toStrictEqual(['route']);
    expect(lateCheck.asked.planCheck).toStrictEqual([]);

    // The twin: a decision that leaves exactly the time of the plan check is followed by the hire.
    const inTime = world();
    inTime.route = async () => {
      await inTime.clock.sleep(PROPOSE_DEADLINE_MS - PLAN_CHECK_KEEP_MS);
      return routed();
    };
    expect((await inTime.run()).outcome).toBe('proposed');
  });

  test('ends with deadline at the deadline of the job when a port does not answer', async () => {
    for (const port of ['catalogue', 'route', 'planCheck'] as const) {
      const w = world();
      w[port] = never;
      const result = await w.run();
      expect(result, `the port ${port}`).toMatchObject({ outcome: 'failed', reason: 'deadline' });
      expect(w.clock.now()).toBe(NOW + PROPOSE_DEADLINE_MS);
    }
  });

  test('writes log lines that name the step and the code, and no word of the request', async () => {
    const w = world();
    w.route = () => routed({ ...CHOICE, template: 'db-graph' });
    await w.run();
    expect(w.log).toContain('propose stopped at route: route_not_in_catalogue');
    for (const line of w.log) expect(line).not.toContain('test team');
  });
});
