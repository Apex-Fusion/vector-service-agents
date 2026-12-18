// agents/policy-desk/test/checks/passed.test.ts: the record of the checks that passed. The hook puts one entry for each escrow, with the hash of the request that it checked, and the job takes it. An entry
// lives for 300 seconds, the store holds 64 entries, and `take` removes the entry. The question: can a job take a record that it must not take (twice, late, or for another escrow)?
import { describe, expect, it } from 'vitest';
import type { ChecksRecord } from '@vsa/usecase-kit/checks';
import { PASSED_CHECKS_LIMIT, PASSED_CHECKS_TTL_MS, PassedChecks } from '../../src/checks/index.ts';
import type { PassedEntry } from '../../src/checks/index.ts';

const T = 1_800_000_000_000;
const HASH = 'ab'.repeat(32);
const OTHER_HASH = 'cd'.repeat(32);
/** The reference of the n-th escrow of a test. */
const refOf = (n: number): string => `${n.toString(16).padStart(64, '0')}#0`;
const record: ChecksRecord = Object.freeze({ checks: Object.freeze({ sender_active: true as const, vault_paid: true as const }), facts: Object.freeze({ organisation: 'provider.example' }) });
const entryOf = (request_sha256: string = HASH): PassedEntry => ({ record, request_sha256 });

describe('the record of the checks that passed', () => {
  it('lives for 300 seconds and holds 64 entries', () => {
    expect(PASSED_CHECKS_TTL_MS).toBe(300_000);
    expect(PASSED_CHECKS_LIMIT).toBe(64);
  });

  it('gives back the record and the hash that were put, one time: a second take gives null', () => {
    const store = new PassedChecks();
    store.put(refOf(1), entryOf(), T);
    expect(store.take(refOf(1), T + 1)).toEqual({ record, request_sha256: HASH });
    expect(store.take(refOf(1), T + 1)).toBeNull();
  });

  it('keeps each escrow apart: the record of one escrow is not the record of another', () => {
    const store = new PassedChecks();
    store.put(refOf(1), entryOf(HASH), T);
    store.put(refOf(2), entryOf(OTHER_HASH), T);
    expect(store.take(refOf(3), T)).toBeNull();
    expect(store.take(refOf(2), T)?.request_sha256).toBe(OTHER_HASH);
    expect(store.take(refOf(1), T)?.request_sha256).toBe(HASH);
  });

  it('gives null for an entry that has ended, and the entry of the last millisecond of its life is given', () => {
    const late = new PassedChecks();
    late.put(refOf(1), entryOf(), T);
    expect(late.take(refOf(1), T + PASSED_CHECKS_TTL_MS)).toBeNull();
    const inTime = new PassedChecks();
    inTime.put(refOf(1), entryOf(), T);
    expect(inTime.take(refOf(1), T + PASSED_CHECKS_TTL_MS - 1)).not.toBeNull();
  });

  it('drops the oldest entry for the 65th, and keeps the 64 that came after it', () => {
    const store = new PassedChecks();
    for (let n = 1; n <= PASSED_CHECKS_LIMIT + 1; n += 1) store.put(refOf(n), entryOf(), T + n);
    expect(store.take(refOf(1), T + 100)).toBeNull();
    expect(store.take(refOf(2), T + 100)).not.toBeNull();
    expect(store.take(refOf(PASSED_CHECKS_LIMIT + 1), T + 100)).not.toBeNull();
  });

  it('refuses a time that is not a whole number of milliseconds, and an escrow reference of another form', () => {
    const store = new PassedChecks();
    expect(() => store.put(refOf(1), entryOf(), Number.NaN)).toThrow(TypeError);
    expect(() => store.put('not-a-reference', entryOf(), T)).toThrow(TypeError);
    store.put(refOf(1), entryOf(), T);
    expect(() => store.take(refOf(1), Number.NaN)).toThrow(TypeError);
  });
});
