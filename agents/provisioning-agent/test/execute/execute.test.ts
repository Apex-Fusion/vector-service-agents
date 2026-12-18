// agents/provisioning-agent/test/execute/execute.test.ts: the job `execute` in a clean run, on ports of the test. One call goes to one cloud system through the specialist of the class of the plan, with
// the document as the hirer holds it, the salt, and the approval as it came. The answer of the system decides the result. Each refusal has its twin: the first two tests.
import { describe, expect, test } from 'vitest';
import type { SystemResult } from '@vsa/usecase-kit/access';
import { parseCloudPlanDocument } from '@vsa/usecase-kit/cloud';
import { parseApprovalRef, proposalDigest } from '@vsa/usecase-kit/protocol';
import { EXECUTE_DEADLINE_MS, ExecuteRefusal, writeOf } from '../../src/execute/index.ts';
import { APPROVAL, DELEGATION, SALT, TENANT, documentOf, executeRequest, must, planOf, prodPlan, proposalOf, verdictText } from '../fixtures.ts';
import { KEY, NOW, created, lost, never, refusal, world } from './support.ts';

describe('runExecute: a clean run', () => {
  test('provisions a plan that needs no approval: one call with the document, the salt and a null approval, and a completed result with the resource', async () => {
    const w = world();
    const request = executeRequest();
    const result = await w.run(request);
    expect(result).toStrictEqual({
      schema: 'vector.usecase.result.v1', use_case: 'cloud-provisioning', proposal_digest: request.proposal.proposal_digest, handoff: null,
      writes: [{ system: 'cloud-dev-database', route: 'POST /cloud-dev-database/resources', status: 201, ref: 'RES-run1-0001' }], decisions: [], fault_mode: '', outcome: 'completed', reason: null,
      challenge: null, exit_state: 'Completed',
    });
    expect(w.asked.order).toStrictEqual(['authority', 'delegation_key', 'provision']);
    expect(w.asked.provision).toStrictEqual([{ tenant: TENANT, delegation: DELEGATION, class: 'database', environment: 'dev', body: { document: request.proposal.document, salt: SALT, approval: null }, deadline_ms: NOW + EXECUTE_DEADLINE_MS }]);
    expect(w.asked.keys).toStrictEqual([KEY]);
  });

  test('provisions a plan for production with the approval as it came: the agent does not judge the approval', async () => {
    const w = world();
    const request = executeRequest(prodPlan(), { approval: { ...APPROVAL } }, 'needs_approval');
    const result = await w.run(request);
    expect(result).toMatchObject({ outcome: 'completed', exit_state: 'Completed', writes: [{ system: 'cloud-prod-compute', route: 'POST /cloud-prod-compute/resources', status: 201, ref: 'RES-run1-0001' }] });
    expect(w.asked.provision[0]).toMatchObject({ class: 'compute', environment: 'prod' });
    expect(w.body().approval).toStrictEqual({ ...APPROVAL });
    expect(must(parseApprovalRef(w.body().approval))).toStrictEqual({ ...APPROVAL });
  });

  test('sends a plan for production with a null approval too: the cloud system refuses it, and the agent does not', async () => {
    const w = world();
    w.answer = () => refusal('approval_not_found');
    const result = await w.run(executeRequest(prodPlan(), {}, 'needs_approval'));
    expect(w.body().approval).toBeNull();
    expect(result).toMatchObject({ outcome: 'refused_by_system', reason: 'approval_not_found', exit_state: 'Rejected', writes: [], handoff: null });
  });

  test('sends a body that the parsers of the kit take: the document is the cloud plan document of the proposal, and its digest with the salt is the digest of the proposal', async () => {
    const w = world();
    const request = executeRequest(prodPlan(), { approval: { ...APPROVAL } }, 'needs_approval');
    await w.run(request);
    const body = w.body();
    expect(Object.keys(body).sort()).toStrictEqual(['approval', 'document', 'salt']);
    expect(must(parseCloudPlanDocument(body.document)).plan).toStrictEqual(prodPlan());
    expect(must(proposalDigest(body.salt, body.document))).toBe(request.proposal.proposal_digest);
  });

  test('never reads the catalogue and never hires the Policy Desk: those two are for the fault alone', async () => {
    const w = world();
    await w.run(executeRequest(prodPlan(), { approval: { ...APPROVAL } }, 'needs_approval'));
    expect(w.asked.catalogue).toStrictEqual([]);
    expect(w.asked.planCheck).toStrictEqual([]);
  });
});

describe('runExecute: the answer of the cloud system', () => {
  test.each([
    ['not_covered', 403, 'Rejected'],
    ['token_invalid', 401, 'Rejected'],
    ['approval_digest_mismatch', 403, 'Rejected'],
    ['verdict_wrong_plan', 403, 'Rejected'],
    ['quota_exceeded', 403, 'Rejected'],
    ['delegation_ended', 403, 'Cancelled'],
    ['approval_expired', 403, 'Expired'],
  ] as const)('gives refused_by_system with the reason %s for a %i of the system, and the exit state %s', async (reason, status, state) => {
    const w = world();
    w.answer = () => refusal(reason, status);
    const result = await w.run();
    expect(result).toMatchObject({ outcome: 'refused_by_system', reason, exit_state: state, writes: [], handoff: null, challenge: null, decisions: [] });
  });

  test.each([
    ['a 409', lost(409)],
    ['a 500', lost(500)],
    ['a 503', lost(503)],
    ['no answer', lost(null)],
    ['a body that was not sent', lost(null, false)],
    ['a 200, which is not the status of a new resource', { ok: true, status: 200, body: { resource_id: 'RES-run1-0001' } } as SystemResult],
  ])('gives failed with mock_system_failed for %s, and makes the call one time', async (_what, answer) => {
    const w = world();
    w.answer = () => answer;
    const result = await w.run();
    expect(result).toMatchObject({ outcome: 'failed', reason: 'mock_system_failed', exit_state: 'Failed', writes: [] });
    expect(w.asked.provision).toHaveLength(1);
  });

  test('reads the reference of the resource only when it has the form of one', () => {
    expect(writeOf(created('cloud-dev-database'))).toStrictEqual({ kind: 'written', ref: 'RES-run1-0001' });
    for (const id of ['two words', '', 'r'.repeat(65), 7, null, undefined]) {
      expect(writeOf({ ok: true, status: 201, body: { resource_id: id } } as SystemResult)).toStrictEqual({ kind: 'written', ref: null });
    }
    expect(writeOf({ ok: true, status: 201, body: ['RES-1'] } as SystemResult)).toStrictEqual({ kind: 'written', ref: null });
    expect(writeOf(refusal('not_covered'))).toStrictEqual({ kind: 'refused', reason: 'not_covered', status: 403 });
    expect(writeOf(lost(409))).toStrictEqual({ kind: 'failed', status: 409, sent: true });
  });

  test('gives failed with the code of the specialist when it made no call, and internal when its port throws or gives a code that is none', async () => {
    for (const code of ['token_gateway_refused', 'sub_delegation_parent_not_live', 'provision_timeout', 'deadline']) {
      const w = world();
      w.provision = () => ({ ok: false, code });
      expect(await w.run()).toMatchObject({ outcome: 'failed', reason: code, exit_state: 'Failed', writes: [] });
    }
    const threw = world();
    threw.provision = () => { throw new Error('the port broke'); };
    expect(await threw.run()).toMatchObject({ outcome: 'failed', reason: 'internal' });
    expect(threw.log.join('\n')).not.toContain('the port broke');

    const odd = world();
    odd.provision = () => ({ ok: false, code: 'Not A Code' });
    expect(await odd.run()).toMatchObject({ outcome: 'failed', reason: 'internal' });
  });
});

describe('runExecute: the document', () => {
  test.each([
    ['a document that is no cloud plan document', (): ReturnType<typeof executeRequest> => ({ ...executeRequest(), proposal: proposalOf({ schema: 'vector.usecase.cloud-plan.v1', plan: planOf() }) }), 'bad_document'],
    ['a document with a null verdict record', () => ({ ...executeRequest(), proposal: proposalOf({ ...documentOf(planOf()), verdict_record: null }) }), 'bad_document'],
    ['a plan for another tenant than the request', () => executeRequest(planOf(), { tenant: 'run2' }), 'plan_not_for_tenant'],
    ['a digest that is not the digest of the document and the salt', () => { const r = executeRequest(); return { ...r, proposal: { ...r.proposal, proposal_digest: 'ab'.repeat(32) } }; }, 'digest_mismatch'],
    ['a salt that is not the salt of the digest', () => { const r = executeRequest(); return { ...r, proposal: { ...r.proposal, salt: '0f'.repeat(32) } }; }, 'digest_mismatch'],
    ['a verdict record that holds a verdict for another plan', () => {
      const other = documentOf(prodPlan());
      return { ...executeRequest(), proposal: proposalOf({ ...other, plan: planOf() }) };
    }, 'verdict_wrong_plan'],
    ['a verdict record whose result is no verdict', () => {
      const document = documentOf(planOf());
      return { ...executeRequest(), proposal: proposalOf({ ...document, verdict_record: { ...document.verdict_record, result: 'no verdict' } }) };
    }, 'verdict_wrong_plan'],
    ['a verdict deny', () => executeRequest(planOf(), {}, 'deny'), 'verdict_denied'],
  ])('fails for %s, reads no ledger and makes no call', async (_what, given, code) => {
    const w = world();
    const result = await w.run(given());
    expect(result).toMatchObject({ outcome: 'failed', reason: code, exit_state: 'Failed', writes: [], handoff: null });
    expect(w.asked.order).toStrictEqual([]);
  });

  test('the twin of the verdict: a verdict needs_approval for the plan is sent on', async () => {
    const w = world();
    expect(verdictText(prodPlan(), 'needs_approval')).toContain('needs_approval');
    expect((await w.run(executeRequest(prodPlan(), { approval: { ...APPROVAL } }, 'needs_approval'))).outcome).toBe('completed');
  });
});

describe('runExecute: the authority and the time', () => {
  test('refuses a delegation that names another agent with delegation_not_mine, and makes no call', async () => {
    const w = world();
    w.reading = { delegate: 'f0'.repeat(32), chain_whole: true };
    const thrown = await w.run().then(() => null, (error: unknown) => error);
    expect(thrown).toBeInstanceOf(ExecuteRefusal);
    expect(thrown).toMatchObject({ code: 'delegation_not_mine', status: 400 });
    expect(w.asked.provision).toStrictEqual([]);
  });

  test('fails with ledger_unavailable, delegation_not_found and delegation_key_unknown, each before any call', async () => {
    const unread = world();
    unread.reading = new Error('the ledger is down');
    expect(await unread.run()).toMatchObject({ outcome: 'failed', reason: 'ledger_unavailable' });

    const keyUnread = world();
    keyUnread.delegateKey = new Error('the ledger is down');
    expect(await keyUnread.run()).toMatchObject({ outcome: 'failed', reason: 'ledger_unavailable' });

    const gone = world();
    gone.delegateKey = null;
    expect(await gone.run()).toMatchObject({ outcome: 'failed', reason: 'delegation_not_found' });

    const unknown = world();
    unknown.delegateKey = 'd0'.repeat(28);
    expect(await unknown.run()).toMatchObject({ outcome: 'failed', reason: 'delegation_key_unknown' });

    for (const w of [unread, keyUnread, gone, unknown]) expect(w.asked.provision).toStrictEqual([]);
  });

  test('makes no call for a caller that hung up, and ends with deadline when the specialist does not answer by the deadline of the job', async () => {
    const hungUp = world();
    const abort = new AbortController();
    abort.abort();
    expect(await hungUp.run(executeRequest(), abort.signal)).toMatchObject({ outcome: 'failed', reason: 'aborted' });
    expect(hungUp.asked.provision).toStrictEqual([]);
    // No read of the ledger either: the job reads nothing for a caller that is gone.
    expect(hungUp.asked.order).toStrictEqual([]);

    const silent = world();
    silent.provision = never;
    expect(await silent.run()).toMatchObject({ outcome: 'failed', reason: 'deadline' });
    expect(silent.clock.now()).toBe(NOW + EXECUTE_DEADLINE_MS);
    expect(silent.asked.provision).toHaveLength(1);
  });

  test('reads nothing more from the ledger for a caller that hangs up during the read of the delegation, and the caller that stays is the twin', async () => {
    const gone = world();
    const abort = new AbortController();
    const reading = gone.deps.reads.delegation;
    gone.deps.reads.delegation = async (...given) => {
      const read = await reading(...given);
      abort.abort();
      return read;
    };
    expect(await gone.run(executeRequest(), abort.signal)).toMatchObject({ outcome: 'failed', reason: 'aborted' });
    expect(gone.asked.order).toStrictEqual(['authority']);
    expect(gone.log).toContain('execute: the caller hung up before the read of the delegate key (aborted)');

    // The twin: the same job with a caller that stays reads the delegate key and makes the call.
    const stays = world();
    expect(await stays.run(executeRequest(), new AbortController().signal)).toMatchObject({ outcome: 'completed' });
    expect(stays.asked.order).toStrictEqual(['authority', 'delegation_key', 'provision']);
  });

  test('writes log lines that name the system and the code, and no word of the document', async () => {
    const w = world();
    w.answer = () => refusal('not_covered');
    await w.run();
    expect(w.log).toContain('execute: cloud-dev-database refused the plan (not_covered, status 403)');
    for (const line of w.log) expect(line).not.toContain('db-relational');
  });
});
