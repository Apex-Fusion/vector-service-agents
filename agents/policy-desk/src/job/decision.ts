// agents/policy-desk/src/job/decision.ts
// The model decision of the Policy Desk, `verdict` (use case 4, cloud provisioning). The model reads the plan of one cloud resource and the policy set of the hiring organisation, and it judges the plan
// against the rules: `allow`, `needs_approval` or `deny`, with its reasons. The Policy Desk gives the verdict of the model as it is: no code of the job compares the plan with a rule, and no code changes
// the verdict or a reason, except the fault (fault.ts).
//
// The decision has three parts: the fixed text of its prompt, the function that makes its input, and the parser of its choice. The fixed text is code. It holds no text of another party and no mark of the
// input block. The prompt rules of the decision folder of the kit already ask for one JSON object and nothing else, so the fixed text only says what the data holds and what shape `choice` has.
//
// What the model reads of another party is structured: the seven members of the plan, and the rules of the policy set, each with its id and its text. The text of a rule is the text of the hiring
// organisation, and it reaches the model only inside the data block. The sender, the delegation, the hash of the policy set and every other member of the message stay out.
//
// A parser checks the SHAPE of a choice and the limits that a verdict holds. It returns the value that it was given, or a refusal: it never clamps, fills in or changes a value. The limits are the limits
// of `parseVerdict` of the kit: one of the three verdicts, 0 to 20 reasons of 1 to 500 characters with no control character, none twice, and at least one reason when the verdict is not `allow`. So a choice
// that this parser takes can be the verdict and the reasons of a verdict document. A refusal of a parser is `model_output_invalid` in the decision folder of the kit.
import { MAX_REASON_CHARS, MAX_VERDICT_REASONS, VERDICTS, VERDICT_DECISION } from '@vsa/usecase-kit/cloud';
import type { CloudPlan, PolicySet, Verdict } from '@vsa/usecase-kit/cloud';
import type { ChoiceParser, DecisionSpec } from '@vsa/usecase-kit/decision';
import { accepted, checkMembers, isPlainObject, refused } from '@vsa/usecase-kit/protocol';
import type { JsonValue } from '@vsa/usecase-kit/protocol';

/** What the model chooses for `verdict`: the verdict, and its reasons. It is a type alias, so that it is JSON data. */
export type VerdictChoice = { verdict: Verdict; reasons: string[] };

const INSTRUCTION = [
  'You check the plan of one cloud resource against the policy set of the organisation that asked for it.',
  'The data has two members.',
  '"plan" is the plan.',
  'It has "tenant" (the organisation), "request_id", "template" (the name of the template of the catalogue), "class" (compute or database), "size", "environment" (dev for development, prod for production) and "cost_class" (low or high).',
  '"policy_set" is the list of the rules of the organisation.',
  'Each rule has "id" and "text".',
  'Judge the plan against every rule, and against nothing else.',
  'The verdict is "deny" when a rule does not allow the plan.',
  'The verdict is "needs_approval" when no rule denies the plan and a rule says that the plan needs an approval.',
  'The verdict is "allow" when no rule denies the plan and no rule asks for an approval.',
  'You do not have the catalogue or the price table: take the template, the size and the cost class of the plan as they are written.',
  `"choice" is an object with exactly two members: "verdict" (one of "allow", "needs_approval" and "deny") and "reasons" (a list of at most ${MAX_VERDICT_REASONS} short sentences, each of at most ${MAX_REASON_CHARS} characters, and no sentence twice).`,
  'Give one reason for each rule that decides the verdict, and name the id of that rule in it.',
  'A verdict that is not "allow" has at least one reason.',
].join(' ');

/** The control characters that a reason never holds: the ones that the mock systems refuse in a text. The tab, the line feed and the carriage return are not among them. */
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** True for a text that a verdict holds as a reason: 1 to 500 characters in the text and in its NFC form, and no control character. NFC can make a text longer, and the verdict keeps the NFC form. */
function isReason(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 1 || value.length > MAX_REASON_CHARS || CONTROL.test(value)) return false;
  return value.normalize('NFC').length <= MAX_REASON_CHARS;
}

const parseVerdictChoice: ChoiceParser<VerdictChoice> = (given) => {
  if (!isPlainObject(given)) return refused('bad_shape', 'choice must be a JSON object');
  const members = checkMembers(given, 'choice', ['verdict', 'reasons']);
  if (members !== null) return members;
  const { verdict, reasons } = given;
  if (!(VERDICTS as readonly unknown[]).includes(verdict)) return refused('bad_shape', `choice.verdict must be one of ${VERDICTS.join(', ')}`);
  if (!Array.isArray(reasons) || reasons.length > MAX_VERDICT_REASONS) return refused('bad_shape', `choice.reasons must be a list of at most ${MAX_VERDICT_REASONS} reasons`);
  // The verdict keeps each reason in the NFC form, so two reasons that are one text in that form are one reason twice.
  const forms = new Set<string>();
  for (let index = 0; index < reasons.length; index += 1) {
    const reason: unknown = reasons[index];
    if (!isReason(reason)) return refused('bad_shape', `choice.reasons[${index}] must be a text of 1 to ${MAX_REASON_CHARS} characters with no control character`);
    const form = reason.normalize('NFC');
    if (forms.has(form)) return refused('bad_shape', `choice.reasons[${index}] is in the list two times`);
    forms.add(form);
  }
  if (verdict !== 'allow' && reasons.length === 0) return refused('bad_shape', 'choice.reasons must hold at least one reason when the verdict is not allow');
  // The members are checked, and the value that the model gave goes back as it is.
  return accepted(given as VerdictChoice);
};

/** The decision `verdict`: the one model decision of the Policy Desk. Its name is the name that the verdict document of the kit asks of its one decision. */
export const VERDICT_SPEC: DecisionSpec<VerdictChoice> = Object.freeze({ name: VERDICT_DECISION, instruction: INSTRUCTION, parse: parseVerdictChoice });

/**
 * The input of `verdict`: the seven members of the plan, and the rules of the policy set in the order of the policy store, each with its id and its text. The result is a copy, so a change of the input
 * cannot change the plan or the policy set. The hash of the policy set stays out: the model judges the rules, and the job names the hash.
 */
export function verdictInput(plan: CloudPlan, policySet: PolicySet): JsonValue {
  return {
    plan: {
      tenant: plan.tenant, request_id: plan.request_id, template: plan.template, class: plan.class, size: plan.size, environment: plan.environment, cost_class: plan.cost_class,
    },
    policy_set: policySet.rules.map((rule) => ({ id: rule.id, text: rule.text })),
  };
}
