// packages/usecase-kit/test/cloud/plan.test.ts: the plan of use case 4 (cloud provisioning). The Provisioning Agent sends it as the `plan` object of a plan check, the verdict names its hash, and a cloud
// system reads it from the proposal document. The parser takes what a cloud system of the mock service takes, and no more. Each refusal has an accepted twin.
import { createHash } from 'node:crypto';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { PLANCHECK_SCHEMA, canonicalSha256, parsePlanCheck } from '@vsa/usecase-kit/protocol';
import { parseSku } from '@vsa/usecase-kit/bids';
import { COST_CLASSES, ENVIRONMENTS, PLAN_MEMBERS, RESOURCE_CLASSES, parsePlan, planSha256 } from '@vsa/usecase-kit/cloud';
import type { CloudPlan, CostClass, Environment, ResourceClass } from '@vsa/usecase-kit/cloud';
import { AGENT_DID, DELEGATION, KELVIN, MARKER, change, expectRefused, must, plan } from './support.ts';

/** The SHA-256 of the canonical text of the sample plan: the `plan_sha256` of a verdict for it. */
const PLAN_SHA256 = createHash('sha256')
  .update('{"class":"database","cost_class":"low","environment":"dev","request_id":"req-1","size":"small","template":"db-relational","tenant":"run1"}', 'utf8')
  .digest('hex');

describe('the lists of a plan', () => {
  it('are the members and the values that a cloud system takes, in this order', () => {
    expect([...PLAN_MEMBERS]).toStrictEqual(['tenant', 'request_id', 'template', 'class', 'size', 'environment', 'cost_class']);
    expect([...RESOURCE_CLASSES]).toStrictEqual(['compute', 'database']);
    expect([...ENVIRONMENTS]).toStrictEqual(['dev', 'prod']);
    expect([...COST_CLASSES]).toStrictEqual(['low', 'high']);
  });

  it('give the types of the three labels', () => {
    expectTypeOf<ResourceClass>().toEqualTypeOf<'compute' | 'database'>();
    expectTypeOf<Environment>().toEqualTypeOf<'dev' | 'prod'>();
    expectTypeOf<CostClass>().toEqualTypeOf<'low' | 'high'>();
    expectTypeOf<keyof CloudPlan>().toEqualTypeOf<(typeof PLAN_MEMBERS)[number]>();
  });
});

describe('parsePlan', () => {
  it('takes the sample, and the copy holds the same members in the order of the list', () => {
    const result = parsePlan(plan());
    expect(result).toStrictEqual({ ok: true, value: plan() });
    expect(Object.keys(must(result))).toStrictEqual([...PLAN_MEMBERS]);
  });

  it('gives a new plain object, takes the members in any order, and changes nothing of the input', () => {
    const input = Object.fromEntries(Object.entries(plan()).reverse());
    const before = JSON.stringify(input);
    const copy = must(parsePlan(input));
    expect(copy).not.toBe(input);
    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
    expect(Object.keys(copy)).toStrictEqual([...PLAN_MEMBERS]);
    expect(JSON.stringify(input)).toBe(before);
  });

  it('takes each value of the three closed lists', () => {
    for (const name of RESOURCE_CLASSES) expect(parsePlan(change(plan(), ['class'], name)).ok, name).toBe(true);
    for (const name of ENVIRONMENTS) expect(parsePlan(change(plan(), ['environment'], name)).ok, name).toBe(true);
    for (const name of COST_CLASSES) expect(parsePlan(change(plan(), ['cost_class'], name)).ok, name).toBe(true);
  });

  it.each(PLAN_MEMBERS)('refuses a plan with no member %s, and takes the plan with it', (name) => {
    expect(parsePlan(change(plan(), [name], undefined))).toStrictEqual({ ok: false, code: 'bad_shape', detail: `plan has no member "${name}"` });
    expect(parsePlan(plan()).ok).toBe(true);
  });

  it('refuses a member that is not listed, the key __proto__ and an accessor, and takes the plan without them', () => {
    expectRefused(parsePlan({ ...plan(), units: 4 }), 'plan has the member "units"');
    expectRefused(parsePlan(JSON.parse(`{"__proto__":{},${JSON.stringify(plan()).slice(1)}`)), 'plan');
    const accessor = plan();
    Object.defineProperty(accessor, 'size', { get: () => 'small', enumerable: true });
    expectRefused(parsePlan(accessor), 'plan.size');
    expect(parsePlan(plan()).ok).toBe(true);
  });

  it.each([
    ['tenant', ['', 'Run1', 'run_1', '-run', 'a'.repeat(49), 'run 1', MARKER, 1, null], ['run1', 'a', 'a'.repeat(48), '0-a']],
    ['request_id', ['', 'a'.repeat(65), '-1', 'a b', 'a/b', `a${KELVIN}`, MARKER, 7, null], ['req-1', 'A.b_c-d', 'a'.repeat(64)]],
    ['template', ['', 'a'.repeat(65), '.vm', 'vm general', MARKER, {}, null], ['vm-general', 'db.relational_2']],
    ['size', ['', 'a'.repeat(65), '_small', 'small\n', MARKER, [], null], ['small', 'XL']],
    ['class', ['', 'Compute', 'storage', 'compute ', MARKER, 0, null], ['compute', 'database']],
    ['environment', ['', 'production', 'DEV', 'staging', MARKER, true, null], ['dev', 'prod']],
    ['cost_class', ['', 'medium', 'High', MARKER, 1, null], ['low', 'high']],
  ] as const)('refuses a %s of another form, names the member and never the value, and takes its good forms', (name, bad, good) => {
    for (const value of bad) expectRefused(parsePlan({ ...plan(), [name]: value }), `plan.${name}`);
    for (const value of good) expect(parsePlan({ ...plan(), [name]: value }).ok, String(value)).toBe(true);
  });

  it('holds an identifier to the form that the other folders hold: the form of a SKU of the bids folder', () => {
    for (const value of ['', 'a', 'a'.repeat(64), 'a'.repeat(65), '-a', '.a', '_a', 'a.b_c-d', 'a b', `a${KELVIN}`, 'café', '9', 7, null]) {
      expect(parsePlan({ ...plan(), request_id: value }).ok, String(value)).toBe(parseSku(value, 'sku').ok);
    }
  });

  it.each([null, undefined, [], 'text', 7])('refuses %s as the plan, and names the field that the caller gave', (value) => {
    expect(parsePlan(value, 'request.plan')).toStrictEqual({ ok: false, code: 'bad_shape', detail: 'request.plan must be a JSON object' });
  });

  it('does not throw on hostile input', () => {
    const hostile = JSON.parse(`${'['.repeat(100_000)}${']'.repeat(100_000)}`);
    const throwing = new Proxy({}, { ownKeys: () => { throw new Error(MARKER); } });
    for (const input of [{ ...plan(), size: hostile }, throwing]) {
      expect(() => parsePlan(input)).not.toThrow();
      expectRefused(parsePlan(input), 'plan');
    }
  });

  it('reads the plan object of a plan check: the message carries the plan as it is', () => {
    const message = must(parsePlanCheck({ schema: PLANCHECK_SCHEMA, sender_did: AGENT_DID, delegation: DELEGATION, plan: plan() }));
    expect(parsePlan(message.plan, 'request.plan')).toStrictEqual({ ok: true, value: plan() });
  });
});

describe('planSha256', () => {
  const sample = (): CloudPlan => must(parsePlan(plan()));

  it('is the SHA-256 of the canonical text of the plan, with no salt', () => {
    expect(planSha256(sample())).toStrictEqual({ ok: true, value: PLAN_SHA256 });
    expect(planSha256(sample())).toStrictEqual(canonicalSha256(plan()));
  });

  it('does not depend on the order of the members, and changes with each member', () => {
    const reversed = Object.fromEntries(Object.entries(plan()).reverse()) as unknown as CloudPlan;
    expect(planSha256(reversed)).toStrictEqual({ ok: true, value: PLAN_SHA256 });
    const changes: Array<[string, string]> = [['tenant', 'run2'], ['request_id', 'req-2'], ['template', 'db-document'], ['class', 'compute'], ['size', 'large'], ['environment', 'prod'], ['cost_class', 'high']];
    const hashes = changes.map(([name, value]) => must(planSha256(change(plan(), [name], value) as unknown as CloudPlan)));
    expect(new Set([PLAN_SHA256, ...hashes]).size).toBe(8);
  });

  it('gives no hash to a plan that the parser refuses: a plan with one more member has no hash', () => {
    expectRefused(planSha256({ ...sample(), units: 4 } as CloudPlan), 'plan has the member "units"');
    expect(planSha256(sample()).ok).toBe(true);
  });
});
