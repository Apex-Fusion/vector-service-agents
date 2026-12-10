// agents/provisioning-agent/test/model/verdict.test.ts: the model decision `accept_verdict` of the Provisioning Agent: the fixed text of its prompt, the input that the model gets, and the parser of its
// choice. The input holds the labels of the plan and the verdict with its reasons, and nothing else of the answer of the Policy Desk. Each refusal has an accepted twin.
import { describe, expect, test } from 'vitest';
import { MAX_REASON_CHARS, MAX_VERDICT_REASONS, parseVerdictText } from '@vsa/usecase-kit/cloud';
import { INPUT_CLOSE, INPUT_OPEN } from '@vsa/usecase-kit/decision';
import { parseJsonValue } from '@vsa/usecase-kit/protocol';
import { ACCEPT_VERDICT_DECISION, acceptVerdictInput } from '../../src/model/index.ts';
import { must, planOf, prodPlan, verdictText } from '../fixtures.ts';

describe('the decision accept_verdict: name and fixed text', () => {
  test('has the name that the agent records, and cannot be changed', () => {
    expect(ACCEPT_VERDICT_DECISION.name).toBe('accept_verdict');
    expect(Object.isFrozen(ACCEPT_VERDICT_DECISION)).toBe(true);
  });

  test('keeps the marks of the input block out of the fixed text, and names the members of the input and of the choice', () => {
    const { instruction } = ACCEPT_VERDICT_DECISION;
    expect(instruction).not.toContain(INPUT_OPEN);
    expect(instruction).not.toContain(INPUT_CLOSE);
    for (const name of ['plan', 'verdict', 'reasons', 'environment', 'cost_class', 'accept', 'choice']) expect(instruction, `the instruction names ${name}`).toContain(`"${name}"`);
    for (const word of ['"allow"', '"needs_approval"', '"deny"', '"prod"', '"high"']) expect(instruction).toContain(word);
  });
});

describe('acceptVerdictInput', () => {
  test('gives the five labels of the plan and the verdict with its reasons, as plain JSON data', () => {
    const plan = prodPlan();
    const verdict = must(parseVerdictText(verdictText(plan, 'needs_approval')));
    const input = acceptVerdictInput(plan, verdict);
    expect(input).toStrictEqual({
      plan: { template: 'vm-general', class: 'compute', size: 'small', environment: 'prod', cost_class: 'low' },
      verdict: { verdict: 'needs_approval', reasons: ['The rule P1 of the policy set applies to this plan.'] },
    });
    expect(parseJsonValue(input, 'input')).toStrictEqual({ ok: true, value: input });
  });

  test('holds no hash, no decision of the desk, no tenant and no identifier of the request', () => {
    const plan = planOf();
    const text = JSON.stringify(acceptVerdictInput(plan, must(parseVerdictText(verdictText(plan)))));
    expect(text).not.toMatch(/sha256|decisions|fault_mode|tenant|request_id|inference/);
  });
});

describe('the parser of the choice of accept_verdict', () => {
  test('takes an acceptance with no reason and a refusal with one, and gives the object that it was given', () => {
    const yes = { accept: true, reasons: [] };
    const no = { accept: false, reasons: ['The verdict is allow, and the plan is for production.'] };
    for (const given of [yes, no]) {
      const parsed = ACCEPT_VERDICT_DECISION.parse(given);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect(parsed.value).toBe(given);
    }
  });

  test.each([
    ['a choice that is not an object', true],
    ['a choice without the reasons', { accept: true }],
    ['a choice with a third member', { accept: true, reasons: [], verdict: 'allow' }],
    ['an accept that is a text', { accept: 'true', reasons: [] }],
    ['reasons that are a text', { accept: false, reasons: 'no' }],
    ['a refusal with no reason', { accept: false, reasons: [] }],
    ['a reason that is blank', { accept: false, reasons: ['  '] }],
    ['a reason with a line break', { accept: false, reasons: ['one\ntwo'] }],
    ['the same reason two times', { accept: false, reasons: ['one', 'one'] }],
    ['a reason that is too long', { accept: false, reasons: ['r'.repeat(MAX_REASON_CHARS + 1)] }],
    ['too many reasons', { accept: false, reasons: Array.from({ length: MAX_VERDICT_REASONS + 1 }, (_, index) => `reason ${index}`) }],
  ])('refuses %s with bad_shape, and takes the good choice: the twin', (_what, given) => {
    expect(ACCEPT_VERDICT_DECISION.parse(given as never)).toMatchObject({ ok: false, code: 'bad_shape' });
    expect(ACCEPT_VERDICT_DECISION.parse({ accept: false, reasons: ['one'] }).ok).toBe(true);
  });

  test('takes the longest reason and the most reasons: the twins of the limits', () => {
    expect(ACCEPT_VERDICT_DECISION.parse({ accept: false, reasons: ['r'.repeat(MAX_REASON_CHARS)] }).ok).toBe(true);
    expect(ACCEPT_VERDICT_DECISION.parse({ accept: false, reasons: Array.from({ length: MAX_VERDICT_REASONS }, (_, index) => `reason ${index}`) }).ok).toBe(true);
  });
});
