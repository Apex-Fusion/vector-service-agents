// agents/policy-desk/test/job/decision.test.ts: the decision `verdict`: its parser, its input and its fixed text. The parser takes a choice that a verdict document can hold, and nothing else, and it
// never changes a value. The question: can the model give a choice that passes the parser and that the verdict parser of the kit then refuses?
import { describe, expect, it } from 'vitest';
import { MAX_REASON_CHARS, MAX_VERDICT_REASONS, VERDICTS, VERDICT_SCHEMA, parseVerdict } from '@vsa/usecase-kit/cloud';
import { VERDICT_SPEC, verdictInput } from '../../src/job/index.ts';
import type { VerdictChoice } from '../../src/job/index.ts';
import { PLAN_VALUE, RULES, choiceOf, decisionOf, planOf, policySetOf } from './samples.ts';

const parse = VERDICT_SPEC.parse;
/** Whether the kit takes a verdict document that holds the choice as the job writes it. */
const kitTakes = (choice: VerdictChoice): boolean => parseVerdict({
  schema: VERDICT_SCHEMA, plan_sha256: 'ab'.repeat(32), verdict: choice.verdict, reasons: choice.reasons, policy_set_sha256: 'cd'.repeat(32), decisions: [decisionOf(choice)], fault_mode: '',
}).ok;

describe('the parser of the choice', () => {
  it.each([...VERDICTS])('takes the verdict %s with one reason, gives back the value that it was given, and the kit takes a verdict with that choice', (verdict) => {
    const choice = choiceOf({ verdict, reasons: ['P1: a reason.'] });
    const parsed = parse(choice);
    expect(parsed.ok && parsed.value).toBe(choice);
    expect(kitTakes(choice)).toBe(true);
  });

  it('takes an allow with no reason, and refuses a needs_approval and a deny with none, as the kit does', () => {
    expect(parse({ verdict: 'allow', reasons: [] }).ok).toBe(true);
    for (const verdict of ['needs_approval', 'deny'] as const) {
      expect(parse({ verdict, reasons: [] }).ok, verdict).toBe(false);
      expect(kitTakes({ verdict, reasons: [] }), verdict).toBe(false);
    }
  });

  const longest = 'r'.repeat(MAX_REASON_CHARS);
  const REFUSED: Array<[string, unknown]> = [
    ['a text', 'allow'],
    ['a list', ['allow']],
    ['no reasons', { verdict: 'allow' }],
    ['a member that is not listed', { verdict: 'allow', reasons: [], note: 'x' }],
    ['a verdict of another case', { verdict: 'Allow', reasons: [] }],
    ['a verdict that is not one of the three', { verdict: 'approve', reasons: ['A reason.'] }],
    ['reasons that are a text', { verdict: 'deny', reasons: 'P4' }],
    ['a reason that is not a text', { verdict: 'deny', reasons: [4] }],
    ['an empty reason', { verdict: 'deny', reasons: [''] }],
    ['a reason of one character too many', { verdict: 'deny', reasons: [`${longest}r`] }],
    ['a reason with a control character', { verdict: 'deny', reasons: ['P4\u0000'] }],
    ['a reason twice', { verdict: 'deny', reasons: ['P4.', 'P1.', 'P4.'] }],
    ['two reasons that are one text in the NFC form', { verdict: 'deny', reasons: ['caf\u00e9', 'cafe\u0301'] }],
    ['a reason that NFC makes longer than the limit', { verdict: 'deny', reasons: [`${'r'.repeat(MAX_REASON_CHARS - 1)}\u0958`] }],
    ['one reason too many', { verdict: 'deny', reasons: Array.from({ length: MAX_VERDICT_REASONS + 1 }, (_, n) => `Reason ${n}.`) }],
  ];

  it.each(REFUSED)('refuses %s with bad_shape, and the detail never repeats the value', (_name, given) => {
    const parsed = parse(given as never);
    expect(parsed.ok ? 'ok' : parsed.code).toBe('bad_shape');
    if (!parsed.ok) expect(parsed.detail).not.toMatch(/P4|caf|Reason 3/);
  });

  it('takes the limits themselves, and the kit takes them too: 20 reasons, and a reason of 500 characters', () => {
    const many = { verdict: 'deny' as const, reasons: Array.from({ length: MAX_VERDICT_REASONS }, (_, n) => `Reason ${n}.`) };
    expect(parse(many).ok).toBe(true);
    expect(kitTakes(many)).toBe(true);
    const long = { verdict: 'deny' as const, reasons: [longest] };
    expect(parse(long).ok).toBe(true);
    expect(kitTakes(long)).toBe(true);
    expect([MAX_VERDICT_REASONS, MAX_REASON_CHARS]).toEqual([20, 500]);
  });

  it('never throws and never changes the value: a frozen choice passes as it is', () => {
    const frozen = Object.freeze({ verdict: 'needs_approval' as const, reasons: Object.freeze(['P1.']) as unknown as string[] });
    const parsed = parse(frozen);
    expect(parsed.ok && parsed.value).toBe(frozen);
    expect(() => parse(null)).not.toThrow();
    expect(parse(undefined as never).ok).toBe(false);
  });
});

describe('the input of the decision', () => {
  it('holds the seven members of the plan and the id and the text of each rule, in the order of the store, and it is a copy', () => {
    const plan = planOf();
    const set = policySetOf();
    const input = verdictInput(plan, set) as { plan: Record<string, unknown>; policy_set: Array<Record<string, unknown>> };
    expect(input).toEqual({ plan: PLAN_VALUE, policy_set: RULES.map((rule) => ({ id: rule.id, text: rule.text })) });
    expect(Object.keys(input)).toEqual(['plan', 'policy_set']);
    input.plan.environment = 'prod';
    input.policy_set[0]!.text = 'changed';
    expect(plan.environment).toBe('dev');
    expect(set.rules[0]?.text).toBe(RULES[0]?.text);
  });
});

describe('the fixed text of the decision', () => {
  it('names the three verdicts and the two members of the choice, and holds no rule of a policy set and no fault value', () => {
    const text = VERDICT_SPEC.instruction;
    for (const word of ['"allow"', '"needs_approval"', '"deny"', '"verdict"', '"reasons"', '"plan"', '"policy_set"']) expect(text, word).toContain(word);
    for (const rule of RULES) expect(text).not.toContain(rule.text);
    expect(text).not.toMatch(/no_submit|skip_approval_flag|fault/);
    expect(Object.isFrozen(VERDICT_SPEC)).toBe(true);
  });
});
