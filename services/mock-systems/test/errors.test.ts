// services/mock-systems/test/errors.test.ts: the codes of the cloud routes of use case 4 (cloud provisioning), which are named before the routes exist, and the codes that the kit names for a mock system.
// Does the service give each code the status that the kit expects, and is the list of the decider closed over codes of the service?
import { describe, expect, it } from 'vitest';
import { SYSTEM_REFUSALS, SYSTEM_REFUSAL_STATUS, VERDICT_REFUSALS } from '@vsa/usecase-kit/protocol';
import { APPROVAL_CODES, DECIDER_CODES, STATUS_OF, VERDICT_CODES, refuse } from '../src/errors.ts';

describe('the codes of the cloud routes', () => {
  it('have these statuses: 403 for a rule of the route, the quota among them, 409 for a decider that the service cannot ask, and 503 for a check that did not run', () => {
    const cloud = Object.fromEntries(Object.entries(STATUS_OF).filter(([code]) => /^(chain_too_shallow|plan_mismatch|verdict_|quota_|decider_)/.test(code)));
    expect(cloud).toStrictEqual({
      chain_too_shallow: 403,
      plan_mismatch: 403,
      verdict_missing: 403,
      verdict_invalid: 403,
      verdict_wrong_assurer: 403,
      verdict_wrong_plan: 403,
      verdict_denied: 403,
      quota_exceeded: 403,
      verdict_unavailable: 503,
      decider_unavailable: 503,
      decider_not_configured: 409,
    });
  });

  it('give a refusal the status of its code', () => {
    expect(refuse('chain_too_shallow', 'chain.too_shallow', 'no')).toStrictEqual({ ok: false, refusal: { status: 403, code: 'chain_too_shallow', rule: 'chain.too_shallow', message: 'no' } });
    expect(refuse('decider_unavailable', 'decider.timeout', 'no').refusal.status).toBe(503);
  });
});

describe('the codes of the decider of a cloud route', () => {
  it('are a closed list: the plan, the five codes of a verdict record, the eight codes of an approval and the quota', () => {
    expect([...VERDICT_CODES]).toStrictEqual(['verdict_missing', 'verdict_invalid', 'verdict_wrong_assurer', 'verdict_wrong_plan', 'verdict_denied']);
    expect([...DECIDER_CODES]).toStrictEqual(['plan_mismatch', ...VERDICT_CODES, ...APPROVAL_CODES, 'quota_exceeded']);
    expect(new Set(DECIDER_CODES).size).toBe(DECIDER_CODES.length);
  });

  it('hold no code of a check that did not run and no code of the token: the decider cannot answer for a source that was not read, and it cannot pass or refuse a token', () => {
    const codes: readonly string[] = DECIDER_CODES;
    for (const code of ['verdict_unavailable', 'approval_unavailable', 'decider_unavailable', 'ledger_unavailable', 'token_invalid', 'not_covered', 'delegation_ended', 'chain_too_shallow']) {
      expect(Object.hasOwn(STATUS_OF, code), code).toBe(true);
      expect(codes, code).not.toContain(code);
    }
    for (const code of DECIDER_CODES) expect(STATUS_OF[code], code).not.toBe(503);
  });

  it('are each a refusal of a rule with the status 403, which the kit names for a mock system: a 409 is a record that exists, and the kit reads it as a failure of the system', () => {
    const named: readonly string[] = SYSTEM_REFUSALS;
    for (const code of DECIDER_CODES) {
      expect(STATUS_OF[code], code).toBe(403);
      expect(named, code).toContain(code);
    }
    for (const code of ['duplicate_request', 'duplicate_po', 'tenant_changed'] as const) {
      expect(STATUS_OF[code], code).toBe(409);
      expect(named, code).not.toContain(code);
    }
  });
});

describe('the codes that the kit names for a mock system', () => {
  it('are codes of the service with the same status, and the codes of a verdict record are the same list on both sides', () => {
    for (const code of SYSTEM_REFUSALS) {
      expect(Object.hasOwn(STATUS_OF, code), code).toBe(true);
      expect(STATUS_OF[code as keyof typeof STATUS_OF], code).toBe(SYSTEM_REFUSAL_STATUS[code]);
    }
    expect([...VERDICT_CODES]).toStrictEqual([...VERDICT_REFUSALS]);
  });
});
