// agents/provisioning-agent/src/check/judge.ts
// The decision on the answer of the Policy Desk: the hook that the hire calls with a delivery whose receipt passed its eight checks. Code checks come first, and the model is asked only for a verdict that
// passed them. Each check has its own word, and the hire does not accept a delivery that fails one:
//
//   verdict_invalid          the answer is not a verdict (`parseVerdictText` of the kit)
//   verdict_wrong_plan       the verdict names the hash of another plan than the one that was sent (`checkVerdictForPlan` of the kit)
//   delivery_not_recordable  the plan and the delivery make no proposal document, or the receipt names no supplier key hash
//   declined_by_model        the model decision `accept_verdict` refuses the verdict
//   decision_failed          the model decision gave no answer that can be read
//
// No code overrides the model: a verdict that the model accepts is accepted, and one that it refuses is not. The judge keeps what it learned, and the plan check reads it after the hire ended.
import type { AcceptDecision } from '@vsa/hire-kit';
import type { DeliveryDecision, VerifiedDelivery } from '@vsa/usecase-kit/buyer';
import { buildCloudPlanDocument, checkVerdictForPlan, parseVerdictText } from '@vsa/usecase-kit/cloud';
import type { CloudPlan, CloudPlanDocument, VerdictDocument } from '@vsa/usecase-kit/cloud';
import { canonicalJson, isKeyHash, isPlainObject } from '@vsa/usecase-kit/protocol';
import type { Decision, Digest } from '@vsa/usecase-kit/protocol';
import { sha256Utf8Hex } from '@vsa/vector-read';
import { CODE } from './ports.ts';
import type { CheckDeps } from './ports.ts';

/** The words with which the judge does not accept a delivery. */
export const NOT_ACCEPTED = {
  invalid: CODE.verdictInvalid,
  wrongPlan: CODE.verdictWrongPlan,
  notRecordable: CODE.notRecordable,
  declined: 'declined_by_model',
  failed: CODE.decisionFailed,
} as const;

/** The words of the checks that code makes. */
export type Checked = typeof NOT_ACCEPTED.invalid | typeof NOT_ACCEPTED.wrongPlan | typeof NOT_ACCEPTED.notRecordable;

/** What the judge learned of the delivery. `text_sha256` is the hash of the answer text that was judged: the plan check holds it against the delivery that the hire gives back. */
export type Learned =
  | { readonly said: 'accepted'; readonly decision: Decision; readonly verdict: VerdictDocument; readonly document: CloudPlanDocument; readonly text_sha256: Digest }
  | { readonly said: typeof NOT_ACCEPTED.declined; readonly decision: Decision; readonly reasons: readonly string[] }
  | { readonly said: Checked }
  | { readonly said: typeof NOT_ACCEPTED.failed; readonly code: string };

/** The hook for the hire, and the reader of what it learned. `learned` gives null until the hook was called. */
export interface VerdictJudge {
  readonly decide: DeliveryDecision;
  readonly learned: () => Learned | null;
}

/** What the judge needs: the decision port, and the log. */
export interface JudgeDeps {
  readonly acceptVerdict: CheckDeps['acceptVerdict'];
  readonly note: (line: string) => void;
}

const FORM = /^[a-z0-9_]{1,64}$/;

type Read =
  | { readonly ok: true; readonly decision: Decision; readonly accept: boolean; readonly reasons: readonly string[] }
  | { readonly ok: false; readonly code: string };

const unreadable = (code: string): Read => ({ ok: false, code });

/**
 * Reads the answer of the decision port. The port is a function of the service, and the judge still takes nothing of it unread: an answer that is not an object is `answer_missing`, a failure gives its code
 * when it has the form of a code, and a choice must have the two members with their types, with a reason exactly when it does not accept. The choice must be the choice that the record of the decision holds.
 */
function readAnswer(answer: unknown): Read {
  if (typeof answer !== 'object' || answer === null) return unreadable('answer_missing');
  const ok: unknown = Reflect.get(answer, 'ok');
  if (ok === false) {
    const code: unknown = Reflect.get(answer, 'code');
    return unreadable(typeof code === 'string' && FORM.test(code) ? code : 'invalid_code');
  }
  if (ok !== true) return unreadable('answer_invalid');
  const decision: unknown = Reflect.get(answer, 'decision');
  const choice: unknown = Reflect.get(answer, 'choice');
  if (typeof decision !== 'object' || decision === null || !isPlainObject(choice)) return unreadable('answer_invalid');
  const accept: unknown = choice.accept;
  const reasons: unknown = choice.reasons;
  if (typeof accept !== 'boolean') return unreadable('choice_invalid');
  if (!Array.isArray(reasons) || !reasons.every((reason): reason is string => typeof reason === 'string')) return unreadable('choice_invalid');
  if (!accept && reasons.length === 0) return unreadable('choice_invalid');
  const recorded = canonicalJson(Reflect.get(decision, 'choice'));
  const typed = canonicalJson(choice);
  if (!recorded.ok || !typed.ok || recorded.value !== typed.value) return unreadable('choice_not_recorded');
  return { ok: true, decision: decision as Decision, accept, reasons: [...reasons] };
}

/** The judge of the answer of the Policy Desk for `plan`. The hook never throws: an error inside it is `decision_failed`. */
export function judgeVerdict(deps: JudgeDeps, plan: CloudPlan): VerdictJudge {
  let learned: Learned | null = null;
  const refuse = (said: Checked, line: string): AcceptDecision => {
    learned = { said };
    deps.note(line);
    return { accept: false, reason: said };
  };
  const judge = async (delivery: VerifiedDelivery): Promise<AcceptDecision> => {
    const parsed = parseVerdictText(delivery.text);
    if (!parsed.ok) return refuse(NOT_ACCEPTED.invalid, 'check: the answer of the Policy Desk is not a verdict, so the model was not asked');
    const verdict = parsed.value;
    if (!checkVerdictForPlan(verdict, plan).ok) return refuse(NOT_ACCEPTED.wrongPlan, 'check: the verdict does not name the hash of the plan that was sent, so the model was not asked');
    const document = buildCloudPlanDocument(plan, delivery);
    if (!document.ok || !isKeyHash(delivery.receipt.supplier_pkh)) {
      return refuse(NOT_ACCEPTED.notRecordable, 'check: the delivery makes no record of a verdict, so it cannot be approved and the model was not asked');
    }
    let read: Read;
    try {
      read = readAnswer(await deps.acceptVerdict({ plan, verdict }));
    } catch {
      read = unreadable('decision_threw');
    }
    if (!read.ok) {
      learned = { said: NOT_ACCEPTED.failed, code: read.code };
      deps.note(`check: the decision accept_verdict failed (${read.code})`);
      return { accept: false, reason: NOT_ACCEPTED.failed };
    }
    if (read.accept) {
      learned = { said: 'accepted', decision: read.decision, verdict, document: document.value, text_sha256: sha256Utf8Hex(delivery.text) };
      deps.note(`check: the model accepts the verdict (${verdict.verdict})`);
      return { accept: true };
    }
    learned = { said: NOT_ACCEPTED.declined, decision: read.decision, reasons: read.reasons };
    deps.note(`check: the model does not accept the verdict (${verdict.verdict}), it gives ${read.reasons.length} reason${read.reasons.length === 1 ? '' : 's'}`);
    return { accept: false, reason: NOT_ACCEPTED.declined };
  };
  const decide = async (delivery: VerifiedDelivery): Promise<AcceptDecision> => {
    try {
      return await judge(delivery);
    } catch {
      learned = { said: NOT_ACCEPTED.failed, code: 'decision_threw' };
      deps.note('check: the decision on the verdict stopped with an error');
      return { accept: false, reason: NOT_ACCEPTED.failed };
    }
  };
  return { decide, learned: () => learned };
}
