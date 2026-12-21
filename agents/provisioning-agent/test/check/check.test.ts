// agents/provisioning-agent/test/check/check.test.ts: the plan check as a whole: the hire of the Policy Desk for one plan, paid from the vault of the delegation of the hirer, on the FakeChain. Each end of
// the hire gives its own code, and only a verdict for this plan that the model accepted is `accepted`. Each refusal has its twin: the first test is the twin of them all.
import { afterEach, describe, expect, test } from 'vitest';
import { CLOUD_CAPABILITIES, parseCloudPlanDocument } from '@vsa/usecase-kit/cloud';
import { COUNTERPARTY_REFUSALS, PLANCHECK_SCHEMA, parsePlanCheck } from '@vsa/usecase-kit/protocol';
import { PLAN_CHECK_CODES, PLAN_CHECK_RESERVE_MS } from '../../src/check/index.ts';
import { ADVERT_REF, AGENT_DID, DELEGATION, DESK_DID, planOf, prodPlan, shaOf, verdictText } from '../fixtures.ts';
import { LIMITS, T0, acceptedOf, cleanWorlds, failedOf, messageOf, no, row, world } from './world.ts';

afterEach(cleanWorlds);

describe('runPlanCheck: a verdict that is accepted', () => {
  test('pays the Policy Desk from the vault of the delegation, sends the plan check message, and gives the document, the record, the sub-job and the decision', async () => {
    const w = await world();
    const done = acceptedOf(await w.run());

    // The message: the DID of the agent as the sender, the delegation, and the plan. The parser of the protocol takes it.
    expect(w.desk.sends).toHaveLength(1);
    const message = messageOf(w.desk.sends[0]!.payload);
    expect(message).toStrictEqual({ schema: PLANCHECK_SCHEMA, sender_did: AGENT_DID, delegation: DELEGATION, plan: planOf() });
    expect(parsePlanCheck(message).ok).toBe(true);

    // One Pay from the vault, and the Accept was made.
    expect(w.paid()).toBe(1);
    expect(await w.chain.escrowState(done.record.escrow_ref)).toBe('spent');
    expect(w.listed).toStrictEqual([CLOUD_CAPABILITIES.check]);
    expect(w.read).toStrictEqual([ADVERT_REF]);

    expect(done.verdict).toMatchObject({ verdict: 'allow', plan_sha256: shaOf(planOf()) });
    expect(done.record).toMatchObject({ desk_did: DESK_DID, advert_ref: ADVERT_REF, paid_from_vault: true, accepted: 'confirmed', receipt_signature: expect.any(String) as string });
    expect(done.record.verification).toMatchObject({ signature_valid: true, on_chain_hash_matches: true, supplier_key_matches: true });
    expect(done.sub_job).toMatchObject({ capability_id: CLOUD_CAPABILITIES.check, advert_ref: ADVERT_REF, escrow_ref: done.record.escrow_ref, supplier_pkh: w.desk.key.pkh });
    expect(done.decision).toMatchObject({ name: 'accept_verdict', choice: { accept: true, reasons: [] } });

    // The document: the plan with the record of the verdict, which names the escrow that was paid.
    expect(done.document.plan).toStrictEqual(planOf());
    expect(done.document.verdict_record.escrow_ref).toBe(done.record.escrow_ref);
    expect(parseCloudPlanDocument(JSON.parse(JSON.stringify(done.document))).ok).toBe(true);
    expect(w.model.calls).toHaveLength(1);
  });

  test('accepts a verdict needs_approval and a verdict deny too: what a deny means is for the job to say', async () => {
    for (const word of ['needs_approval', 'deny'] as const) {
      const w = await world();
      w.desk.answer = () => verdictText(prodPlan(), word);
      const done = acceptedOf(await w.run(w.input({ plan: prodPlan() })));
      expect(done.verdict.verdict).toBe(word);
    }
  });
});

describe('runPlanCheck: ends before the Pay', () => {
  test('pays nothing for a caller that hung up, and for a deadline that leaves less than the time of a hire', async () => {
    const hungUp = await world();
    const abort = new AbortController();
    abort.abort();
    expect(await hungUp.run(hungUp.input(), hungUp.deps, abort.signal)).toStrictEqual({ kind: 'failed', code: 'aborted', record: null, decision: null });
    expect(hungUp.listed).toStrictEqual([]);

    const late = await world();
    expect(await late.run(late.input({ deadline_ms: T0 + PLAN_CHECK_RESERVE_MS - 1 }))).toStrictEqual({ kind: 'failed', code: 'deadline', record: null, decision: null });
    expect(late.listed).toStrictEqual([]);
    expect(late.paid()).toBe(0);

    // The twin: the time of a hire is enough.
    const inTime = await world();
    expect((await inTime.run(inTime.input({ deadline_ms: T0 + PLAN_CHECK_RESERVE_MS }))).kind).toBe('accepted');
  });

  test('pays nothing when the desk is not listed, and when a source of the reading cannot be read', async () => {
    const unlisted = await world();
    unlisted.listing.rows = () => [];
    expect(await unlisted.run()).toStrictEqual({ kind: 'failed', code: 'policy_desk_not_listed', record: null, decision: null });
    expect(unlisted.paid()).toBe(0);
    expect(unlisted.desk.sends).toStrictEqual([]);

    const unread = await world();
    unread.listing.rows = () => { throw new Error('the indexer is down'); };
    expect(await unread.run()).toStrictEqual({ kind: 'failed', code: 'policy_desk_unavailable', record: null, decision: null });
    expect(unread.paid()).toBe(0);
  });

  test('pays nothing for an advert that the chain shows with another agent than the desk, although the indexer lists it for the desk', async () => {
    const w = await world();
    w.listing.rows = () => [row()];
    w.listing.advert = () => ({ spent: false, agentId: 'f0'.repeat(32), advert: { status: 'Active', capability_id: CLOUD_CAPABILITIES.check } });
    expect(failedOf(await w.run()).code).toBe('policy_desk_not_listed');
    expect(w.paid()).toBe(0);
  });

  test('pays nothing for an advert above a limit of the hire: the price, the bond of the supplier and the bond of the buyer', async () => {
    for (const limits of [{ ...LIMITS, maxPriceLovelace: 199_999n }, { ...LIMITS, maxSupplierBondLovelace: 999_999n }, { ...LIMITS, maxBuyerBondLovelace: 999_999n }]) {
      const w = await world();
      const result = failedOf(await w.run(w.input(), { ...w.deps, limits }));
      expect(result.record).toBeNull();
      expect(w.paid()).toBe(0);
      expect(w.desk.sends).toStrictEqual([]);
    }
    // The twin: the advert at each limit is paid.
    const at = await world();
    expect((await at.run(at.input(), { ...at.deps, limits: { maxPriceLovelace: 200_000n, maxSupplierBondLovelace: 1_000_000n, maxBuyerBondLovelace: 1_000_000n } })).kind).toBe('accepted');
  });

  test('pays nothing when the delegation has no Live vault, and when the vault refuses the Pay', async () => {
    const none = await world();
    const result = failedOf(await none.run(none.input({ delegation: 'bb'.repeat(32) })));
    expect(result).toMatchObject({ code: 'no_live_vault', record: null });
    expect(none.paid()).toBe(0);

    const small = await world({ limit: { perTx: 1_000n, total: 1_000n, periodMs: 86_400_000 } });
    expect(failedOf(await small.run())).toMatchObject({ code: 'vault_refused', record: null, decision: null });
    expect(small.desk.sends).toStrictEqual([]);
  });

  test('throws a TypeError, and reads and pays nothing, for a plan that is not a plan, for a sender that is not a DID and for limits that are not limits', async () => {
    const w = await world();
    await expect(w.run(w.input({ plan: { ...planOf(), size: '' } as never }))).rejects.toBeInstanceOf(TypeError);
    await expect(w.run(w.input({ sender: 'nobody' as never }))).rejects.toBeInstanceOf(TypeError);
    await expect(w.run(w.input(), { ...w.deps, limits: { ...LIMITS, maxPriceLovelace: -1n } })).rejects.toBeInstanceOf(TypeError);
    await expect(w.run(w.input({ deadline_ms: Number.NaN }))).rejects.toBeInstanceOf(TypeError);
    expect(w.listed).toStrictEqual([]);
    expect(w.paid()).toBe(0);
  });
});

describe('runPlanCheck: ends after the Pay', () => {
  for (const code of COUNTERPARTY_REFUSALS['policy-desk']) {
    test(`passes on the refusal ${code} of the Policy Desk: the record names the escrow, and the escrow stays Open`, async () => {
      const w = await world();
      w.desk.refuse = { status: 403, code };
      const result = failedOf(await w.run());
      expect(result).toMatchObject({ code, decision: null, record: { desk_did: DESK_DID, advert_ref: ADVERT_REF, paid_from_vault: true, accepted: null, receipt: null, result: null } });
      expect(await w.chain.escrowState(result.record!.escrow_ref)).toBe('Open');
      expect(w.model.calls).toStrictEqual([]);
    });
  }

  test('does not pass on a refusal with a code that the protocol does not list for a Policy Desk', async () => {
    const w = await world();
    w.desk.refuse = { status: 403, code: 'because_i_said_so' };
    expect(failedOf(await w.run()).code).toBe('counterparty_refused');
  });

  test('fails for a job of the desk that failed, and for a receipt that another key signed: the model is not asked, and no Accept is made', async () => {
    const broken = await world();
    broken.desk.failJob = true;
    const failed = failedOf(await broken.run());
    expect(failed.code).toBe('failed');
    expect(failed.record).not.toBeNull();
    expect(broken.model.calls).toStrictEqual([]);

    const forged = await world();
    forged.desk.forge = true;
    const refused = failedOf(await forged.run());
    expect(refused.code).toBe('receipt_failed');
    expect(forged.model.calls).toStrictEqual([]);
    expect(await forged.chain.escrowState(refused.record!.escrow_ref)).toBe('Submitted');
  });

  test.each([
    ['an answer that is not a verdict', () => 'no verdict here', 'verdict_invalid'],
    ['a verdict for another plan', () => verdictText(prodPlan()), 'verdict_wrong_plan'],
  ])('fails for %s: the escrow stays Submitted, the model is not asked, and the record holds the delivery', async (_what, answer, code) => {
    const w = await world();
    w.desk.answer = answer;
    const result = failedOf(await w.run());
    expect(result).toMatchObject({ code, decision: null, record: { accepted: 'no' } });
    expect(result.record!.receipt).not.toBeNull();
    expect(await w.chain.escrowState(result.record!.escrow_ref)).toBe('Submitted');
    expect(w.model.calls).toStrictEqual([]);
  });

  test('fails with verdict_not_accepted when the model says no: the decision is on record, no Accept is made, and no challenge exists in this version', async () => {
    const w = await world();
    w.model.answer = () => no(['one reason']);
    const result = failedOf(await w.run());
    expect(result).toMatchObject({ code: 'verdict_not_accepted', decision: { name: 'accept_verdict', choice: { accept: false, reasons: ['one reason'] } }, record: { accepted: 'no' } });
    expect(await w.chain.escrowState(result.record!.escrow_ref)).toBe('Submitted');
  });

  test('fails with decision_failed when the decision gives no choice: no decision is on record, and no Accept is made', async () => {
    const w = await world();
    w.model.answer = () => ({ ok: false, code: 'model_unavailable' });
    const result = failedOf(await w.run());
    expect(result).toMatchObject({ code: 'decision_failed', decision: null });
    expect(await w.chain.escrowState(result.record!.escrow_ref)).toBe('Submitted');
    expect(w.log.some((line) => line.includes('model_unavailable'))).toBe(true);
  });

  test('gives only codes of its list, and writes log lines that hold no word of the answer of the desk', async () => {
    const codes: string[] = [];
    for (const change of [
      (w: Awaited<ReturnType<typeof world>>) => { w.desk.refuse = { status: 403, code: 'sender_not_active' }; },
      (w: Awaited<ReturnType<typeof world>>) => { w.desk.answer = () => 'zq9-marker-of-the-test'; },
      (w: Awaited<ReturnType<typeof world>>) => { w.listing.rows = () => []; },
      (w: Awaited<ReturnType<typeof world>>) => { w.desk.failJob = true; },
    ]) {
      const w = await world();
      change(w);
      codes.push(failedOf(await w.run()).code);
      for (const line of w.log) expect(line).not.toContain('zq9-marker-of-the-test');
    }
    for (const code of codes) expect(PLAN_CHECK_CODES).toContain(code);
  });
});
