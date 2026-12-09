// The decision on the answer of the verdict check of a cloud route. Only `ok: true`, the boolean, with the agent that signed, a verdict of the list and the hash of a policy set is a good
// record. Each of the five refusals of the check is a finding with its code: the decision of the cloud route (src/cloud.ts) turns it into the refusal of the call. An answer of another
// shape, a code that the check does not have, a check that throws and a check that does not answer in its time limit refuse the call (503): an error never turns into a good record.
import { describe, expect, it } from 'vitest';
import { VERDICT_CODES } from '../src/errors.ts';
import { NO_VERDICT_CHECK, VERDICTS, decideVerdict, noVerdictCheck } from '../src/verdict.ts';
import type { VerdictAnswer, VerdictCheck, VerdictInput } from '../src/verdict.ts';

const DESK = `did:vector:${'a7'.repeat(32)}`;
const POLICY = '9e'.repeat(32);
const INPUT: VerdictInput = {
  plan: { tenant: 'run1', request_id: 'req-1' }, record: { escrow_ref: `${'c3'.repeat(32)}#0`, receipt: { job: 'x' }, receipt_signature: 'c2ln', result: '{"verdict":"allow"}' }, atMs: 1_000,
};
const GOOD = { ok: true, assurerDid: DESK, verdict: 'allow', policySetSha256: POLICY } as const;
const giving = (answer: unknown): VerdictCheck => async () => answer as VerdictAnswer;
const LIMIT = 5_000;

describe('decideVerdict', () => {
  it('finds a good record for ok: true with its three facts, and gives the check the input that it was given', async () => {
    const seen: VerdictInput[] = [];
    const decided = await decideVerdict(async (input) => { seen.push(input); return GOOD; }, INPUT, LIMIT);
    expect(decided).toStrictEqual({ ok: true, value: { good: true, assurerDid: DESK, verdict: 'allow', policySetSha256: POLICY } });
    expect(seen).toEqual([INPUT]);
  });
  it.each(VERDICTS)('takes the verdict %s of a good record: the check says what the record holds, and the route decides on it', async (verdict) => {
    const decided = await decideVerdict(giving({ ...GOOD, verdict }), INPUT, LIMIT);
    expect(decided).toMatchObject({ ok: true, value: { good: true, verdict } });
  });
  it('keeps only the three facts of a good record: a member that the service does not know is not kept', async () => {
    const decided = await decideVerdict(giving({ ...GOOD, note: 'more', good: false }), INPUT, LIMIT);
    expect(decided).toStrictEqual({ ok: true, value: { good: true, assurerDid: DESK, verdict: 'allow', policySetSha256: POLICY } });
  });
  it.each(VERDICT_CODES)('finds a record that is not good for %s, with the words of the check', async (code) => {
    const decided = await decideVerdict(giving({ ok: false, code, detail: 'the words of the check' }), INPUT, LIMIT);
    expect(decided).toStrictEqual({ ok: true, value: { good: false, code, detail: 'the words of the check' } });
  });
  it('cuts a very long detail', async () => {
    const decided = await decideVerdict(giving({ ok: false, code: 'verdict_invalid', detail: 'x'.repeat(1000) }), INPUT, LIMIT);
    if (!decided.ok || decided.value.good) throw new Error('not a finding of a record that is not good');
    expect(decided.value.detail).toHaveLength(303);
  });
  it.each([
    ['ok as a text', { ...GOOD, ok: 'true' }],
    ['ok as the number 1', { ...GOOD, ok: 1 }],
    ['no ok', { assurerDid: DESK, verdict: 'allow', policySetSha256: POLICY }],
    ['undefined', undefined],
    ['null', null],
    ['a text', 'ok'],
    ['true', true],
    ['a pass with no agent', { ok: true, verdict: 'allow', policySetSha256: POLICY }],
    ['a pass with an agent that is no DID', { ...GOOD, assurerDid: 'did:vector:abc' }],
    ['a pass with a DID in capital letters', { ...GOOD, assurerDid: DESK.toUpperCase() }],
    ['a pass with no verdict', { ok: true, assurerDid: DESK, policySetSha256: POLICY }],
    ['a pass with a verdict that is not of the list', { ...GOOD, verdict: 'approve' }],
    ['a pass with a verdict that is a name of the prototype', { ...GOOD, verdict: 'constructor' }],
    ['a pass with a verdict that is no text', { ...GOOD, verdict: ['allow'] }],
    ['a pass with no policy set', { ok: true, assurerDid: DESK, verdict: 'allow' }],
    ['a pass with a policy set that is no hash', { ...GOOD, policySetSha256: 'abc' }],
    ['a refusal with no detail', { ok: false, code: 'verdict_invalid' }],
    ['a refusal with a detail that is no text', { ok: false, code: 'verdict_invalid', detail: 5 }],
    ['a refusal with no code', { ok: false, detail: 'x' }],
    ['a code that the check does not have', { ok: false, code: 'verdict_great', detail: 'x' }],
    ['the code of an approval', { ok: false, code: 'approval_expired', detail: 'x' }],
    ['the code of the check that could not run', { ok: false, code: 'verdict_unavailable', detail: 'x' }],
    ['ok: false with the facts of a pass', { ...GOOD, ok: false }],
  ])('refuses the call with 503 for an answer of another shape: %s', async (_name, answer) => {
    const decided = await decideVerdict(giving(answer), INPUT, LIMIT);
    expect(decided.ok).toBe(false);
    if (!decided.ok) expect([decided.refusal.status, decided.refusal.code, decided.refusal.rule]).toEqual([503, 'verdict_unavailable', 'verdict.bad_answer']);
  });
  it('refuses the call with 503 for a check that throws, and says why', async () => {
    const decided = await decideVerdict(async () => { throw new Error('the ledger is down'); }, INPUT, LIMIT);
    expect(decided.ok).toBe(false);
    if (!decided.ok) {
      expect([decided.refusal.status, decided.refusal.code, decided.refusal.rule]).toEqual([503, 'verdict_unavailable', 'verdict.failed']);
      expect(decided.refusal.message).toContain('the ledger is down');
    }
  });
  it('refuses the call with 503 and the rule verdict.timeout for a check that does not answer in the limit; a check that answers inside the limit is used', async () => {
    const decided = await decideVerdict(() => new Promise<VerdictAnswer>(() => undefined), INPUT, 20);
    expect(decided.ok).toBe(false);
    if (!decided.ok) expect([decided.refusal.status, decided.refusal.code, decided.refusal.rule]).toEqual([503, 'verdict_unavailable', 'verdict.timeout']);
    expect((await decideVerdict(giving(GOOD), INPUT, 20)).ok).toBe(true);
  });
  it('a good record that comes after the limit changes nothing: the decision is the refusal that was made', async () => {
    let answerLate: (answer: VerdictAnswer) => void = () => undefined;
    const decided = await decideVerdict(() => new Promise<VerdictAnswer>((resolve) => { answerLate = resolve; }), INPUT, 20);
    answerLate(GOOD);
    await new Promise((resolve) => setImmediate(resolve));
    expect(decided).toMatchObject({ ok: false, refusal: { status: 503, rule: 'verdict.timeout' } });
  });
  it('a failure that comes after the limit raises no error: nobody waits for the check any more', async () => {
    const unhandled: unknown[] = [];
    const watch = (reason: unknown): void => { unhandled.push(reason); };
    process.on('unhandledRejection', watch);
    try {
      let failLate: (error: Error) => void = () => undefined;
      const decided = await decideVerdict(() => new Promise<VerdictAnswer>((_resolve, reject) => { failLate = reject; }), INPUT, 20);
      failLate(new Error('late failure'));
      // One turn of the event loop: Node reports an unhandled rejection after it.
      await new Promise((resolve) => setImmediate(resolve));
      expect(decided).toMatchObject({ ok: false, refusal: { rule: 'verdict.timeout' } });
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', watch);
    }
  });
});

describe('the check of a service that was given none', () => {
  it('never answers with a record: each call of it ends with 503 verdict_unavailable, and the words say that no check is wired', async () => {
    const decided = await decideVerdict(noVerdictCheck, INPUT, LIMIT);
    expect(decided.ok).toBe(false);
    if (!decided.ok) {
      expect([decided.refusal.status, decided.refusal.code, decided.refusal.rule]).toEqual([503, 'verdict_unavailable', 'verdict.failed']);
      expect(decided.refusal.message).toContain(NO_VERDICT_CHECK.slice(0, 40));
    }
  });
});
