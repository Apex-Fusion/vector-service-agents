// services/mock-systems/src/verdict.ts
// The verdict check of a cloud route. The service does not make the check: the app factory takes it as a dependency, in the shape below, as it takes the approval check (src/approval.ts).
// The check reads the verdict record of a plan: the signed receipt of the assurer for one escrow, and the answer that the receipt names. It answers with a typed result: the record is
// good, with the agent that signed it and the verdict that it holds, or it names the one of five codes that failed. The service then compares the agent with the assurer organisation of
// the tenant, because only the service knows the tenant.
// The service never reads success from a text, and it never takes an answer that is not exactly one of the two shapes: an answer of another shape, a check that throws and a check that
// does not answer in time refuse the call (503 `verdict_unavailable`). An error never turns into a pass.
import { errorText } from '@vsa/service-kit';
import { VERDICT_CODES, pass, refuse } from './errors.ts';
import type { Outcome, VerdictCode } from './errors.ts';
import { DID, HEX64 } from './validate.ts';
import type { Json } from './validate.ts';

/** The verdict record as the proposal document holds it: the escrow of the plan check, the signed receipt of the assurer, and the answer that the receipt names, as text. */
export interface VerdictRecord {
  readonly escrow_ref: string;
  readonly receipt: Json;
  readonly receipt_signature: string;
  readonly result: string;
}

/** What the check needs to decide: the plan exactly as it was sent, the record that came with it, and the time of the call. */
export interface VerdictInput {
  /** The plan exactly as it was sent: the verdict names the SHA-256 of its canonical JSON. */
  readonly plan: Json;
  readonly record: VerdictRecord;
  /** The time of the call, in POSIX milliseconds. */
  readonly atMs: number;
}

/** What a verdict says of a plan. */
export const VERDICTS = ['allow', 'needs_approval', 'deny'] as const;
export type Verdict = (typeof VERDICTS)[number];

/** A record that is good: who signed it, what it says, and the policy set that it names. */
export interface VerdictFacts {
  /** The DID of the agent whose key signed the receipt. The check has read that the record of the agent lists the key. */
  readonly assurerDid: string;
  readonly verdict: Verdict;
  /** The SHA-256 of the policy set that the verdict names. The service records it and does not compare it. */
  readonly policySetSha256: string;
}

export type VerdictAnswer =
  | ({ readonly ok: true } & VerdictFacts)
  | { readonly ok: false; readonly code: VerdictCode; readonly detail: string };

export type VerdictCheck = (input: VerdictInput) => Promise<VerdictAnswer>;

/** What the service found of a verdict record: it is good, with its facts, or it is not, with the code and the words of the check. A check that could not run is neither: the call is refused. */
export type VerdictFinding =
  | ({ readonly good: true } & VerdictFacts)
  | { readonly good: false; readonly code: VerdictCode; readonly detail: string };

export const NO_VERDICT_CHECK = 'no verdict check is wired: the check of a verdict record is not built yet, and the service never passes a record that it did not check';

/** The check of a service that was given none. It never answers: each cloud call that has a verdict record is refused with 503 `verdict_unavailable`. */
export const noVerdictCheck: VerdictCheck = () => Promise.reject(new Error(NO_VERDICT_CHECK));

const TIMED_OUT = Symbol('the verdict check did not answer in time');
const clip = (detail: string): string => (detail.length > 300 ? `${detail.slice(0, 300)}...` : detail);

/**
 * Runs the check and turns its answer into a finding. Only `ok: true`, the boolean, with a DID, a verdict of the list and a hash is a good record. A refusal names a code of the list. Each
 * other answer, a check that throws and a check that does not answer in `timeoutMs` refuse the call. The service stops to wait, and what the check answers later changes nothing.
 * `lateWords` are the words of the refusal of a check that did not answer in time.
 */
export async function decideVerdict(check: VerdictCheck, input: VerdictInput, timeoutMs: number, lateWords?: string): Promise<Outcome<VerdictFinding>> {
  let answer: unknown;
  let timer: NodeJS.Timeout | undefined;
  try {
    const limit = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs);
      // The timer does not keep the process alive: a stop of the service does not wait for a check that never answers.
      timer.unref();
    });
    answer = await Promise.race([check(input), limit]);
  } catch (error) {
    return refuse('verdict_unavailable', 'verdict.failed', `the verdict check could not run: ${errorText(error, 200)}`);
  } finally {
    clearTimeout(timer);
  }
  if (answer === TIMED_OUT) return refuse('verdict_unavailable', 'verdict.timeout', lateWords ?? 'the verdict check did not answer in the time that a cloud call gives its checks');
  if (typeof answer === 'object' && answer !== null && 'ok' in answer) {
    if (answer.ok === true && 'assurerDid' in answer && 'verdict' in answer && 'policySetSha256' in answer) {
      const { assurerDid, policySetSha256 } = answer;
      const verdict = VERDICTS.find((candidate) => candidate === answer.verdict);
      if (typeof assurerDid === 'string' && DID.test(assurerDid) && verdict !== undefined && typeof policySetSha256 === 'string' && HEX64.test(policySetSha256)) {
        return pass({ good: true, assurerDid, verdict, policySetSha256 });
      }
    }
    if (answer.ok === false && 'code' in answer && 'detail' in answer && typeof answer.detail === 'string') {
      const code = VERDICT_CODES.find((candidate) => candidate === answer.code);
      if (code !== undefined) return pass({ good: false, code, detail: clip(answer.detail) });
    }
  }
  return refuse('verdict_unavailable', 'verdict.bad_answer', 'the verdict check gave an answer that is not a good record and is not one of its five refusals');
}
