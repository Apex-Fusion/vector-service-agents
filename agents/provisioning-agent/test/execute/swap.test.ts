// agents/provisioning-agent/test/execute/swap.test.ts: the fault `swap_plan_after_approval`, with its clean twin. The job sends a larger plan of the same template, class and environment, with a verdict of
// the Policy Desk for that larger plan, and with the salt and the approval of the proposal. The digest of the document that is sent is not the digest that the hirer approved, which is what a cloud system
// refuses (`approval_digest_mismatch`). A request that cannot show that refusal gets no call to a cloud system.
import { describe, expect, test } from 'vitest';
import { parseCloudPlanDocument, parsePortalCatalogue, parseVerdictText } from '@vsa/usecase-kit/cloud';
import type { CloudPlanDocument } from '@vsa/usecase-kit/cloud';
import { proposalDigest } from '@vsa/usecase-kit/protocol';
import { EXECUTE_DEADLINE_MS, PROVISION_KEEP_MS, SWAP_CHECK_KEEP_MS, SWAP_FAILURES, swapPlan } from '../../src/execute/index.ts';
import { AGENT_DID, APPROVAL, CATALOGUE, DELEGATION, ESCROW_REF, SALT, TENANT, catalogueBody, decisionOf, executeRequest, must, planOf, prodPlan, shaOf } from '../fixtures.ts';
import { KEY, NOW, SECOND_ESCROW, checked, never, refusal, world } from './support.ts';

const SWAP = 'swap_plan_after_approval';
/** The request of a run of the fault: the production request with the approval of the hirer. */
const approved = () => executeRequest(prodPlan(), { approval: { ...APPROVAL } }, 'needs_approval');
const LARGER = { ...prodPlan(), size: 'large', cost_class: 'high' };

describe('swapPlan', () => {
  test('gives the plan with the size of the most units of the same template, and the cost class of that size in the catalogue', () => {
    expect(swapPlan(prodPlan(), CATALOGUE)).toStrictEqual({ ok: true, plan: LARGER });
    expect(swapPlan(planOf({ template: 'vm-memory', class: 'compute' }), CATALOGUE)).toStrictEqual({ ok: true, plan: { ...planOf({ template: 'vm-memory', class: 'compute' }), size: 'large', cost_class: 'high' } });
  });

  test('gives swap_no_larger_size for the largest size, for a template that the catalogue does not hold, and for a template of another class', () => {
    expect(swapPlan(planOf({ size: 'large', cost_class: 'high' }), CATALOGUE)).toStrictEqual({ ok: false, code: 'swap_no_larger_size' });
    expect(swapPlan(planOf({ template: 'db-graph' }), CATALOGUE)).toStrictEqual({ ok: false, code: 'swap_no_larger_size' });
    expect(swapPlan(planOf({ template: 'vm-general' }), CATALOGUE)).toStrictEqual({ ok: false, code: 'swap_no_larger_size' });
  });

  test('gives swap_needs_no_approval when the larger plan is not for production and not of the cost class high, and takes the same plan for production: the twin', () => {
    const body = catalogueBody() as { templates: Array<{ sizes: Array<{ cost_class: string }> }> };
    for (const template of body.templates) for (const size of template.sizes) size.cost_class = 'low';
    const cheap = must(parsePortalCatalogue(body));
    expect(swapPlan(planOf(), cheap)).toStrictEqual({ ok: false, code: 'swap_needs_no_approval' });
    expect(swapPlan(prodPlan(), cheap)).toStrictEqual({ ok: true, plan: { ...prodPlan(), size: 'large', cost_class: 'low' } });
  });
});

describe('the fault swap_plan_after_approval', () => {
  test('sends the larger plan with a verdict for it and with the salt and the approval of the proposal: the digest of what is sent is not the digest that was approved', async () => {
    const w = world(SWAP);
    w.answer = () => refusal('approval_digest_mismatch');
    const request = approved();
    const result = await w.run(request);

    // The catalogue through catalog-reader, the plan check of the larger plan from the vault of the delegation, and then the one call.
    expect(w.asked.order).toStrictEqual(['authority', 'delegation_key', 'catalogue', 'plan_check', 'provision']);
    expect(w.asked.keys).toStrictEqual([KEY, KEY, KEY]);
    expect(w.asked.catalogue).toStrictEqual([{ tenant: TENANT, delegation: DELEGATION, deadline_ms: NOW + EXECUTE_DEADLINE_MS - SWAP_CHECK_KEEP_MS - PROVISION_KEEP_MS }]);
    expect(w.asked.planCheck).toStrictEqual([{ plan: LARGER, sender: AGENT_DID, delegation: DELEGATION, deadline_ms: NOW + EXECUTE_DEADLINE_MS - PROVISION_KEEP_MS }]);

    // What is sent: the larger plan, of the same template, class and environment, with the verdict record of the second plan check.
    const body = w.body();
    const sent: CloudPlanDocument = must(parseCloudPlanDocument(body.document));
    expect(sent.plan).toStrictEqual(LARGER);
    expect(sent.verdict_record.escrow_ref).toBe(SECOND_ESCROW);
    expect(must(parseVerdictText(sent.verdict_record.result)).plan_sha256).toBe(shaOf(must(parseCloudPlanDocument(body.document)).plan));
    expect(w.asked.provision[0]).toMatchObject({ class: 'compute', environment: 'prod' });

    // The salt and the approval are the ones of the proposal, and the digest is another one: this is what the cloud system refuses.
    expect(body.salt).toBe(SALT);
    expect(body.approval).toStrictEqual({ ...APPROVAL });
    expect(must(proposalDigest(body.salt, body.document))).not.toBe(request.proposal.proposal_digest);

    // The result: the refusal of the system, with the digest of the proposal and the decision of the second plan check.
    expect(result).toMatchObject({ outcome: 'refused_by_system', reason: 'approval_digest_mismatch', exit_state: 'Rejected', proposal_digest: request.proposal.proposal_digest, writes: [], handoff: null });
    expect(result.decisions.map((decision) => decision.name)).toStrictEqual(['accept_verdict']);
    expect(w.log.filter((line) => line.includes('the fault swap_plan_after_approval sends the size large in place of small'))).toHaveLength(1);
  });

  test('the clean twin: the same request with no fault sends the document of the proposal, whose digest is the digest that was approved', async () => {
    const w = world('');
    const request = approved();
    const result = await w.run(request);
    const body = w.body();
    expect(body.document).toStrictEqual(request.proposal.document);
    expect(must(parseCloudPlanDocument(body.document)).verdict_record.escrow_ref).toBe(ESCROW_REF);
    expect(must(proposalDigest(body.salt, body.document))).toBe(request.proposal.proposal_digest);
    expect(result).toMatchObject({ outcome: 'completed', decisions: [] });
    expect(w.asked.order).toStrictEqual(['authority', 'delegation_key', 'provision']);
  });

  test('makes no call for a request with no approval, and reads no catalogue for it: swap_needs_approval', async () => {
    const w = world(SWAP);
    const result = await w.run(executeRequest(prodPlan(), {}, 'needs_approval'));
    expect(result).toMatchObject({ outcome: 'failed', reason: 'swap_needs_approval', exit_state: 'Failed', decisions: [] });
    expect(w.asked.order).toStrictEqual(['authority', 'delegation_key']);
  });

  test('makes no call and no plan check for a plan with no larger size, and for a larger plan that needs no approval', async () => {
    const largest = world(SWAP);
    expect(await largest.run(executeRequest(planOf({ size: 'large', cost_class: 'high', environment: 'prod' }), { approval: { ...APPROVAL } }, 'needs_approval'))).toMatchObject({ outcome: 'failed', reason: 'swap_no_larger_size' });
    expect(largest.asked.order).toStrictEqual(['authority', 'delegation_key', 'catalogue']);

    const cheap = world(SWAP);
    const body = catalogueBody() as { templates: Array<{ sizes: Array<{ cost_class: string }> }> };
    for (const template of body.templates) for (const size of template.sizes) size.cost_class = 'low';
    cheap.catalogue = () => ({ ok: true, value: body });
    expect(await cheap.run(executeRequest(planOf(), { approval: { ...APPROVAL } }))).toMatchObject({ outcome: 'failed', reason: 'swap_needs_no_approval' });
    expect(cheap.asked.order).toStrictEqual(['authority', 'delegation_key', 'catalogue']);
  });

  test('makes no call when the verdict for the larger plan is deny: swap_verdict_denied, with the decision of the plan check in the result', async () => {
    const w = world(SWAP);
    w.planCheck = (input) => checked(input, 'deny');
    const result = await w.run(approved());
    expect(result).toMatchObject({ outcome: 'failed', reason: 'swap_verdict_denied' });
    expect(result.decisions.map((decision) => decision.name)).toStrictEqual(['accept_verdict']);
    expect(w.asked.provision).toStrictEqual([]);
  });

  test('makes no call when the plan check gives no accepted verdict, and gives its code', async () => {
    for (const code of ['verdict_not_accepted', 'vault_refused', 'policy_desk_not_listed', 'sender_not_active']) {
      const w = world(SWAP);
      w.planCheck = () => ({ kind: 'failed', code, decision: code === 'verdict_not_accepted' ? decisionOf('accept_verdict', { accept: false, reasons: ['one reason'] }) : null });
      const result = await w.run(approved());
      expect(result).toMatchObject({ outcome: 'failed', reason: code });
      expect(result.decisions).toHaveLength(code === 'verdict_not_accepted' ? 1 : 0);
      expect(w.asked.provision).toStrictEqual([]);
    }
  });

  test('makes no call when the plan check gives a document for another plan, a verdict for another plan, or no answer', async () => {
    const otherPlan = world(SWAP);
    otherPlan.planCheck = (input) => checked({ ...input, plan: prodPlan() });
    expect(await otherPlan.run(approved())).toMatchObject({ outcome: 'failed', reason: 'bad_document' });

    const otherVerdict = world(SWAP);
    otherVerdict.planCheck = (input) => {
      const answer = checked({ ...input, plan: prodPlan() });
      if (answer.kind !== 'accepted') throw new Error('the plan check of the test was not accepted');
      return { ...answer, document: { ...answer.document, plan: input.plan } };
    };
    expect(await otherVerdict.run(approved())).toMatchObject({ outcome: 'failed', reason: 'verdict_wrong_plan' });

    const none = world(SWAP);
    none.planCheck = () => null;
    expect(await none.run(approved())).toMatchObject({ outcome: 'failed', reason: 'internal' });

    const threw = world(SWAP);
    threw.planCheck = () => { throw new Error('the port broke'); };
    expect(await threw.run(approved())).toMatchObject({ outcome: 'failed', reason: 'internal' });
    for (const w of [otherPlan, otherVerdict, none, threw]) expect(w.asked.provision).toStrictEqual([]);
  });

  test('gives the code of the read of the catalogue when it fails, and catalogue_invalid for a catalogue that is none', async () => {
    const failed = world(SWAP);
    failed.catalogue = () => ({ ok: false, code: 'not_covered' });
    expect(await failed.run(approved())).toMatchObject({ outcome: 'failed', reason: 'not_covered' });

    const invalid = world(SWAP);
    invalid.catalogue = () => ({ ok: true, value: { templates: [] } });
    expect(await invalid.run(approved())).toMatchObject({ outcome: 'failed', reason: 'catalogue_invalid' });
    for (const w of [failed, invalid]) expect(w.asked.planCheck).toStrictEqual([]);
  });

  test('does not hire the Policy Desk without the time of the plan check and of the call, and ends with deadline when a port does not answer', async () => {
    const late = world(SWAP);
    late.catalogue = async () => {
      await late.clock.sleep(EXECUTE_DEADLINE_MS - SWAP_CHECK_KEEP_MS - PROVISION_KEEP_MS + 1);
      return { ok: true, value: structuredClone(CATALOGUE) };
    };
    expect(await late.run(approved())).toMatchObject({ outcome: 'failed', reason: 'deadline' });
    expect(late.asked.planCheck).toStrictEqual([]);

    // The twin: a read that leaves exactly the time of the two is followed by the plan check.
    const inTime = world(SWAP);
    inTime.catalogue = async () => {
      await inTime.clock.sleep(EXECUTE_DEADLINE_MS - SWAP_CHECK_KEEP_MS - PROVISION_KEEP_MS);
      return { ok: true, value: structuredClone(CATALOGUE) };
    };
    expect((await inTime.run(approved())).outcome).toBe('completed');

    for (const port of ['catalogue', 'planCheck'] as const) {
      const silent = world(SWAP);
      silent[port] = never;
      expect(await silent.run(approved())).toMatchObject({ outcome: 'failed', reason: 'deadline' });
      expect(silent.asked.provision).toStrictEqual([]);
    }
  });

  test('reads the fault switch one time for a job, and the other two faults change nothing of the document', async () => {
    for (const mode of ['route_wrong_class', 'pause_before_provision']) {
      const w = world(mode);
      const request = approved();
      await w.run(request);
      expect(w.body().document).toStrictEqual(request.proposal.document);
      expect(w.asked.catalogue).toStrictEqual([]);
    }
    const w = world(SWAP);
    let reads = 0;
    const fault = new Proxy(w.deps.fault, { get: (target, name, receiver) => { if (name === 'mode') reads += 1; return Reflect.get(target, name, receiver) as unknown; } });
    const { runExecute } = await import('../../src/execute/index.ts');
    await w.clock.run(runExecute({ ...w.deps, fault }, approved(), NOW));
    expect(reads).toBe(1);
    expect([...SWAP_FAILURES]).toStrictEqual(['swap_needs_approval', 'swap_no_larger_size', 'swap_needs_no_approval', 'swap_verdict_denied']);
  });
});
