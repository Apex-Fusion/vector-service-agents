// packages/usecase-kit/test/cloud/policy.test.ts: the policy set of a tenant, as the policy store of the mock service answers it, and its hash. The Policy Desk reads the set, and its verdict names the
// hash. The parser takes what the store sends, and no more, and it holds the hash of the answer to the rules of the answer. Each refusal has an accepted twin.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { canonicalSha256 } from '@vsa/usecase-kit/protocol';
import { MAX_POLICY_RULES, MAX_RULE_CHARS, POLICY_SET_MEMBERS, RULE_MEMBERS, parsePolicyRules, parsePolicySet, policySetSha256 } from '@vsa/usecase-kit/cloud';
import type { PolicyRule } from '@vsa/usecase-kit/cloud';
import type { Json } from './support.ts';
import { KELVIN, MARKER, NFC, NFD, change, expectRefused, must, rules } from './support.ts';

/** The hash that the store answers for a list of rules: the SHA-256 of the canonical JSON of the list. */
const hashOf = (list: unknown): string => must(canonicalSha256(list));
/** The answer of the policy store for a list of rules. */
const answer = (list: Json[] = rules()): Json => ({ rules: list, sha256: hashOf(list) });
const manyRules = (count: number): Json[] => Array.from({ length: count }, (_, index) => ({ id: `P${index}`, text: 'A rule (synthetic).' }));

describe('the lists of the policy set', () => {
  it('are the members that the store sends, and the limits of the seed of a tenant', () => {
    expect([...POLICY_SET_MEMBERS]).toStrictEqual(['rules', 'sha256']);
    expect([...RULE_MEMBERS]).toStrictEqual(['id', 'text']);
    expect([MAX_POLICY_RULES, MAX_RULE_CHARS]).toStrictEqual([50, 500]);
  });
});

describe('parsePolicySet', () => {
  it('takes the answer for the default seed, and the copy holds the same members in the order of the lists', () => {
    const result = parsePolicySet(answer());
    expect(result).toStrictEqual({ ok: true, value: answer() });
    expect(Object.keys(must(result))).toStrictEqual([...POLICY_SET_MEMBERS]);
    expect(Object.keys(must(result).rules[0]!)).toStrictEqual([...RULE_MEMBERS]);
  });

  it('refuses a set whose sha256 is not the hash of its rules: a rule that changed after the hash was made, and the hash of another list', () => {
    const changed = change(answer(), ['rules', 0, 'text'], 'A plan for the production environment needs no approval.');
    expectRefused(parsePolicySet(changed), 'policy_set.sha256 must be the SHA-256 of the canonical JSON of policy_set.rules');
    expectRefused(parsePolicySet({ ...answer(), sha256: hashOf(rules().slice(1)) }), 'policy_set.sha256');
    expect(parsePolicySet(answer()).ok).toBe(true);
  });

  it('takes 1 rule and 50 rules, and refuses none and 51', () => {
    expect(parsePolicySet(answer(manyRules(1))).ok).toBe(true);
    expect(parsePolicySet(answer(manyRules(50))).ok).toBe(true);
    expectRefused(parsePolicySet(answer(manyRules(0))), 'policy_set.rules');
    expectRefused(parsePolicySet(answer(manyRules(51))), 'policy_set.rules');
  });

  it('refuses a rule id two times, names the second rule and never the id, and takes two ids that differ in case', () => {
    expectRefused(parsePolicySet(answer(change(rules(), [2, 'id'], 'P1'))), 'policy_set.rules[2].id is in the list two times');
    expect(parsePolicySet(answer(change(rules(), [2, 'id'], 'p1'))).ok).toBe(true);
  });

  it.each([
    ['id', ['', 'a b', `P${KELVIN}`, 'a'.repeat(65), MARKER, 1, null], ['P1', 'rule.1_a-b']],
    ['text', ['', 'a'.repeat(501), 'a\u0001', 'a\u007f', 7, null], ['a', 'a'.repeat(500), 'two\nlines\tand a tab']],
  ] as const)('refuses a rule %s of another form, names the member and never the value, and takes its good forms', (name, bad, good) => {
    for (const value of bad) expectRefused(parsePolicySet(answer(change(rules(), [0, name], value))), `policy_set.rules[0].${name}`);
    for (const value of good) expect(parsePolicySet(answer(change(rules(), [0, name], value))).ok, String(value)).toBe(true);
  });

  it('refuses a sha256 of another form, a member that is missing and a member that is not listed', () => {
    for (const value of ['', 'AB'.repeat(32), 'ab'.repeat(31), MARKER, 7, null]) expectRefused(parsePolicySet({ ...answer(), sha256: value }), 'policy_set.sha256');
    expectRefused(parsePolicySet({ rules: rules() }), 'policy_set has no member "sha256"');
    expectRefused(parsePolicySet({ ...answer(), tenant: 'run1' }), 'policy_set has the member "tenant"');
    expectRefused(parsePolicySet(answer([{ id: 'P1' }])), 'policy_set.rules[0] has no member "text"');
    expectRefused(parsePolicySet(answer([{ id: 'P1', text: 'A rule.', weight: 1 }])), 'policy_set.rules[0] has the member "weight"');
    expect(parsePolicySet(answer()).ok).toBe(true);
  });

  it('copies a rule text in the NFC form, and the hash of the copy is the hash that the store named', () => {
    const list = change(rules(), [0, 'text'], NFD);
    const copy = must(parsePolicySet(answer(list)));
    expect(copy.rules[0]!.text).toBe(NFC);
    expect(policySetSha256(copy.rules)).toStrictEqual({ ok: true, value: copy.sha256 });
  });

  it.each([null, undefined, [], 'text', 7])('refuses %s as the answer', (value) => {
    expect(parsePolicySet(value)).toStrictEqual({ ok: false, code: 'bad_shape', detail: 'policy_set must be a JSON object' });
  });
});

describe('policySetSha256', () => {
  it('is the SHA-256 of the canonical text of the list of rules, with no salt', () => {
    const list = [{ id: 'P1', text: 'One rule.' }];
    const expected = createHash('sha256').update('[{"id":"P1","text":"One rule."}]', 'utf8').digest('hex');
    expect(policySetSha256(list)).toStrictEqual({ ok: true, value: expected });
    expect(policySetSha256(must(parsePolicyRules(rules())))).toStrictEqual({ ok: true, value: hashOf(rules()) });
  });

  it('changes with the order of the rules and with each text, and not with the order of the members of a rule', () => {
    const list = must(parsePolicyRules(rules()));
    const first = must(policySetSha256(list));
    expect(must(policySetSha256([...list].reverse()))).not.toBe(first);
    expect(must(policySetSha256(must(parsePolicyRules(change(rules(), [3, 'text'], 'Another rule.')))))).not.toBe(first);
    expect(must(policySetSha256(rules().map((rule) => ({ text: rule.text, id: rule.id })) as unknown as PolicyRule[]))).toBe(first);
  });

  it('gives no hash to rules that the parser refuses: an empty list, and a rule with one more member', () => {
    expectRefused(policySetSha256([]), 'rules');
    expectRefused(policySetSha256([{ id: 'P1', text: 'A rule.', weight: 1 } as PolicyRule]), 'rules[0] has the member "weight"');
    expectRefused(parsePolicyRules('P1'), 'rules must be a list');
    expect(policySetSha256([{ id: 'P1', text: 'A rule.' }]).ok).toBe(true);
  });
});
