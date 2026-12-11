// agents/provisioning-agent/test/check/judge.test.ts: the judge of the answer of the Policy Desk. Code checks first: the answer is a verdict, the verdict names the hash of the plan that was sent, and the
// delivery makes a record that the cloud system can check. Then the model decides, one time. Each check has a refusal and an accepted twin, and the model is never asked for a delivery that code refused.
import { describe, expect, test } from 'vitest';
import type { VerifiedDelivery } from '@vsa/usecase-kit/buyer';
import { parseCloudPlanDocument } from '@vsa/usecase-kit/cloud';
import type { CloudPlan, VerdictDocument } from '@vsa/usecase-kit/cloud';
import { sha256Utf8Hex } from '@vsa/vector-read';
import { NOT_ACCEPTED, judgeVerdict } from '../../src/check/index.ts';
import { ADVERT_REF, DESK_DID, ESCROW_REF, decisionOf, deliveryOf, planOf, prodPlan, shaOf, verdictText } from '../fixtures.ts';
import { no, yes } from './world.ts';

const PLAN = planOf();
const CHECKS = { escrow_ref_matches: true, response_hash_matches: true, supplier_key_matches: true, signature_valid: true, on_chain_hash_matches: true, prompt_hash_matches: true, model_matches: true, fields_match: true };

/** The delivery of the hire for a plan, as the kit gives it to the hook after the receipt verified. */
function delivery(text: string, receipt: Record<string, unknown> = {}, signature?: string): VerifiedDelivery {
  const base = deliveryOf(PLAN, 'allow', text);
  return {
    escrow_ref: ESCROW_REF, advert_ref: ADVERT_REF, text, result: { text }, receipt: { ...base.receipt, ...receipt }, receipt_signature: signature ?? base.receipt_signature, verification: CHECKS,
  } as unknown as VerifiedDelivery;
}

function judge(answer: (input: { plan: CloudPlan; verdict: VerdictDocument }) => unknown = yes) {
  const calls: Array<{ plan: CloudPlan; verdict: VerdictDocument }> = [];
  const notes: string[] = [];
  const made = judgeVerdict({ acceptVerdict: async (input) => { calls.push(input); return (await answer(input)) as ReturnType<typeof yes>; }, note: (line) => void notes.push(line) }, PLAN);
  return { ...made, calls, notes };
}

describe('judgeVerdict: the checks in code', () => {
  test('accepts a verdict for the plan when the model says yes, and learns the document of the proposal: the twin of every refusal', async () => {
    const j = judge();
    expect(j.learned()).toBeNull();
    const text = verdictText(PLAN);
    expect(await j.decide(delivery(text))).toStrictEqual({ accept: true });
    const learned = j.learned();
    expect(learned).toMatchObject({ said: 'accepted', text_sha256: sha256Utf8Hex(text), verdict: { verdict: 'allow', plan_sha256: shaOf(PLAN) } });
    if (learned?.said !== 'accepted') throw new Error('the judge did not accept');
    // The document is the plan with the record of this delivery, and the parser of the kit takes it.
    expect(learned.document.plan).toStrictEqual(PLAN);
    expect(learned.document.verdict_record).toMatchObject({ escrow_ref: ESCROW_REF, result: text, receipt: { agent_did: DESK_DID } });
    expect(parseCloudPlanDocument(JSON.parse(JSON.stringify(learned.document))).ok).toBe(true);
    expect(j.calls).toHaveLength(1);
    expect(j.calls[0]!.plan).toStrictEqual(PLAN);
  });

  test.each([
    ['a text that is not JSON', 'the plan is fine'],
    ['JSON that is not a verdict', JSON.stringify({ verdict: 'allow' })],
    ['a verdict with a member that the kit does not know', verdictText(PLAN, 'allow', { approved_by: 'nobody' })],
    ['a verdict with a word that is not a verdict', verdictText(PLAN, 'allow', { verdict: 'approve' })],
  ])('does not accept %s: verdict_invalid, and the model is not asked', async (_what, text) => {
    const j = judge();
    expect(await j.decide(delivery(text))).toStrictEqual({ accept: false, reason: NOT_ACCEPTED.invalid });
    expect(j.learned()).toStrictEqual({ said: 'verdict_invalid' });
    expect(j.calls).toStrictEqual([]);
  });

  test('does not accept a verdict that names the hash of another plan: verdict_wrong_plan, and the model is not asked', async () => {
    const j = judge();
    expect(await j.decide(delivery(verdictText(prodPlan())))).toStrictEqual({ accept: false, reason: NOT_ACCEPTED.wrongPlan });
    expect(j.learned()).toStrictEqual({ said: 'verdict_wrong_plan' });
    expect(j.calls).toStrictEqual([]);
  });

  test.each([
    ['a receipt with no supplier key hash', { supplier_pkh: undefined }, undefined],
    ['a receipt whose supplier key hash is not a key hash', { supplier_pkh: 'not-a-key-hash' }, undefined],
    ['a signature that the record of a verdict does not take', {}, 'two words'],
  ])('does not accept a delivery with %s: delivery_not_recordable, and the model is not asked', async (_what, receipt, signature) => {
    const j = judge();
    expect(await j.decide(delivery(verdictText(PLAN), receipt, signature))).toStrictEqual({ accept: false, reason: NOT_ACCEPTED.notRecordable });
    expect(j.learned()).toStrictEqual({ said: 'delivery_not_recordable' });
    expect(j.calls).toStrictEqual([]);
  });
});

describe('judgeVerdict: the decision of the model', () => {
  test('does not accept when the model says no, and keeps the decision and its reasons', async () => {
    const j = judge(() => no(['one reason']));
    expect(await j.decide(delivery(verdictText(PLAN)))).toStrictEqual({ accept: false, reason: NOT_ACCEPTED.declined });
    expect(j.learned()).toMatchObject({ said: 'declined_by_model', reasons: ['one reason'], decision: { name: 'accept_verdict', choice: { accept: false, reasons: ['one reason'] } } });
  });

  test('gives the model a verdict deny as it gives it any verdict: the job, and not the judge, ends for a deny', async () => {
    const j = judge();
    expect(await j.decide(delivery(verdictText(PLAN, 'deny')))).toStrictEqual({ accept: true });
    expect(j.calls[0]!.verdict.verdict).toBe('deny');
  });

  test.each([
    ['no answer', () => undefined, 'answer_missing'],
    ['a failure with a code', () => ({ ok: false, code: 'model_unavailable' }), 'model_unavailable'],
    ['a failure with a code that is not a code', () => ({ ok: false, code: 'Not A Code' }), 'invalid_code'],
    ['an answer with no word', () => ({ decision: {}, choice: {} }), 'answer_invalid'],
    ['a choice that is a list', () => ({ ok: true, decision: decisionOf('accept_verdict', { accept: true, reasons: [] }), choice: [true] }), 'answer_invalid'],
    ['an accept that is a text', () => ({ ok: true, decision: decisionOf('accept_verdict', { accept: 'yes', reasons: [] }), choice: { accept: 'yes', reasons: [] } }), 'choice_invalid'],
    ['a refusal with no reason', () => ({ ok: true, decision: decisionOf('accept_verdict', { accept: false, reasons: [] }), choice: { accept: false, reasons: [] } }), 'choice_invalid'],
    ['a choice that is not the choice of the recorded decision', () => ({ ...yes(), decision: decisionOf('accept_verdict', { accept: false, reasons: ['no'] }) }), 'choice_not_recorded'],
    ['a port that throws', () => { throw new Error('the model hire broke'); }, 'decision_threw'],
  ])('does not accept for %s: decision_failed, with the code of the cause', async (_what, answer, code) => {
    const j = judge(answer);
    expect(await j.decide(delivery(verdictText(PLAN)))).toStrictEqual({ accept: false, reason: NOT_ACCEPTED.failed });
    expect(j.learned()).toStrictEqual({ said: 'decision_failed', code });
    expect(j.notes.some((line) => line.includes('the model hire broke'))).toBe(false);
  });

  test('never throws: a log that throws inside the hook is decision_failed', async () => {
    let first = true;
    const made = judgeVerdict({ acceptVerdict: async () => yes(), note: () => { if (first) { first = false; throw new Error('the log is full'); } } }, PLAN);
    expect(await made.decide(delivery(verdictText(PLAN)))).toStrictEqual({ accept: false, reason: NOT_ACCEPTED.failed });
    expect(made.learned()).toStrictEqual({ said: 'decision_failed', code: 'decision_threw' });
  });
});
