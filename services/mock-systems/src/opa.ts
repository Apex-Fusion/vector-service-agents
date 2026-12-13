// services/mock-systems/src/opa.ts
// The second decider of a cloud route: Open Policy Agent (OPA), for a tenant whose decider is `opa`. The route gathers the facts of a call as it does for the built-in decision
// (src/routes.ts), and this file asks OPA to decide on them, with the policy of the folder `policy`. OPA is asked only for a call that passed its token and the need of its route, and
// only after each source was read: a source that cannot be read ends the call before (503). So the input holds facts only, and none says that a thing is not known. The input has no
// token, no proof and no certificate: OPA writes each input into its decision log.
//
// The call is `POST <address of OPA>/v1/data/cloud/decision?provenance=true` with the body `{ "input": <the facts> }`. The service obeys the answer, and it takes two shapes only:
//   { "allow": true }                       the call passes;
//   { "allow": false, "code": "<code>" }    the call is refused with a code of `DECIDER_CODES` (src/errors.ts).
// The answer must also name its decision (`decision_id`, which OPA gives while its decision log is on) and the revision of the one bundle that decided (`provenance.bundles`, which OPA
// gives for `provenance=true`): the line of the call in the log has both. Each other answer is 503 `decider_unavailable`, and it is never a pass and never a refusal of a rule: a call that
// fails, another status than 200, a body that is not JSON, an answer with no `result` (OPA answers so, with 200, when the path of the query has no decision), no decision id, no
// revision, another shape, an answer of more characters than a decision has (the read of the body stops at that limit), and no answer in the time limit. The service never asks the
// built-in decision in the place of OPA.
import { errorText } from '@vsa/service-kit';
import type { CloudFacts } from './cloud.ts';
import { DECIDER_CODES, pass, refuse } from './errors.ts';
import type { ApprovalCode, DeciderCode, Outcome, Refused, VerdictCode } from './errors.ts';
import { HEX64 } from './validate.ts';
import type { Verdict } from './verdict.ts';

/** How long the service waits for one answer of OPA at the most, in milliseconds. The wait is inside the time limit of a cloud call: a call that has less time left gives OPA what is left. */
export const OPA_TIMEOUT_MS = 5_000;

/** The path of the query: the rule `decision` of the package `cloud` (policy/cloud.rego). */
export const OPA_DECISION_PATH = '/v1/data/cloud/decision';

/**
 * The revision of the policy that this version of the service was written for: the SHA-256 of the file `policy/cloud.rego`, in lower case hex. The manifest of the bundle (`policy/.manifest`)
 * names the same value as its `revision`, and one test holds the three together. OPA gives the revision of its bundle with each answer, and the line of the call has it. A reader of the
 * evidence compares the revision of a line with this value: a policy file on a host that is not the file of the repository has another hash.
 */
export const CLOUD_POLICY_SHA256 = '39454f1e99ae7c4ef641bb504e10ed691569242223c54d108a578aa964714e65';

/** Where the service reaches OPA: the origin of the setting `MOCK_OPA_URL`, and the `fetch` of the service. */
export interface OpaClient {
  readonly url: string;
  readonly fetch: typeof fetch;
}

/** The input of the policy: the facts of a cloud call, and no word of a check. Each member is written out here, so that nothing else of the service reaches OPA and its decision log. */
export interface OpaInput {
  readonly address: { readonly environment: string; readonly class: string };
  readonly plan: { readonly template: string; readonly size: string; readonly class: string; readonly environment: string; readonly cost_class: string };
  readonly priced: { readonly class: string; readonly units: number; readonly cost_class: string } | null;
  readonly verdict: { readonly state: 'missing' } | { readonly state: 'good'; readonly verdict: Verdict } | { readonly state: 'refused'; readonly code: VerdictCode };
  readonly approval: { readonly state: 'missing' } | { readonly state: 'good' } | { readonly state: 'refused'; readonly code: ApprovalCode };
  readonly quota: { readonly units: number; readonly used: number };
}

export function opaInput(facts: CloudFacts): OpaInput {
  const { address, plan, priced, verdict, approval, quota } = facts;
  return {
    address: { environment: address.environment, class: address.class },
    plan: { template: plan.template, size: plan.size, class: plan.class, environment: plan.environment, cost_class: plan.cost_class },
    priced: priced === null ? null : { class: priced.class, units: priced.units, cost_class: priced.cost_class },
    verdict: verdict.state === 'missing' ? { state: 'missing' } : verdict.state === 'good' ? { state: 'good', verdict: verdict.verdict } : { state: 'refused', code: verdict.code },
    approval: approval.state === 'refused' ? { state: 'refused', code: approval.code } : { state: approval.state },
    quota: { units: quota.units, used: quota.used },
  };
}

/** What OPA decided, and the two facts of the evidence: the id of the decision in the decision log of OPA, and the revision of the bundle that decided. */
export interface OpaDecided {
  /** A pass, or the refusal of the policy with a code of `DECIDER_CODES` and the rule `policy.<code>`. */
  readonly decision: Outcome<null>;
  readonly decisionId: string;
  readonly revision: string;
}

/**
 * The most characters of an answer of OPA that the service reads as a decision. An answer of the policy has some hundred characters. The limit holds while the answer is read: the read
 * stops with the first part that takes the answer over it (`cappedText`), so a longer answer is never held whole.
 */
export const MAX_ANSWER_CHARS = 16_384;
/** A decision id as OPA writes it (a UUID), and no text that could break a log line. */
const DECISION_ID = /^[A-Za-z0-9._-]{1,128}$/;
const TIMED_OUT = Symbol('Open Policy Agent did not answer in time');

const unavailable = (rule: string, message: string): Refused => refuse('decider_unavailable', rule, message);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The revision of the one bundle of an answer, or null: an answer with no bundle, with more than one, or with a revision that is no SHA-256 does not say which policy decided. */
function revisionOf(provenance: unknown): string | null {
  if (!isRecord(provenance) || !isRecord(provenance.bundles)) return null;
  const bundles = Object.values(provenance.bundles);
  const bundle = bundles.length === 1 ? bundles[0] : null;
  return isRecord(bundle) && typeof bundle.revision === 'string' && HEX64.test(bundle.revision) ? bundle.revision : null;
}

/** An answer that is longer than a decision: its body was not read to its end. */
const TOO_LONG = Symbol('an answer of more characters than a decision has');

/**
 * The body of an answer as text, read part by part, or `TOO_LONG`. The read stops as soon as the text has more than `MAX_ANSWER_CHARS` characters: the rest of the body is not read, and
 * the stream is cancelled. The text is decoded as `Response.text()` decodes it (UTF-8, and a byte order mark at the start is not part of it). A body that cannot be read rejects, as
 * `Response.text()` does.
 */
async function cappedText(response: Response): Promise<string | typeof TOO_LONG> {
  if (response.body === null) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    text += decoder.decode(part.value, { stream: true });
    if (text.length > MAX_ANSWER_CHARS) {
      // The rest is not wanted. The cancel is not waited for: the caller aborts the call when it has its answer.
      void reader.cancel().catch(() => undefined);
      return TOO_LONG;
    }
  }
  text += decoder.decode();
  return text.length > MAX_ANSWER_CHARS ? TOO_LONG : text;
}

/** The words of a refusal of the policy, for the caller. The words of a check that the service holds for the same code say more than the code. */
function wordsOf(code: DeciderCode, facts: CloudFacts): string {
  if (facts.verdict.state === 'refused' && facts.verdict.code === code) return facts.verdict.detail;
  if (facts.approval.state === 'refused' && facts.approval.code === code) return facts.approval.detail;
  return `the policy of the cloud systems of this tenant refused the call: ${code}`;
}

/**
 * Asks OPA to decide on the facts, and turns its answer into a decision. Only `allow: true`, the boolean, passes. A refusal names a code of the closed list. Each other answer, a call that
 * fails and no answer in `timeoutMs` refuse the call with 503 `decider_unavailable`. The service stops to wait, and what OPA answers later changes nothing. `lateWords` are the words of
 * the refusal of an answer that did not come in time, for a caller whose limit is not the limit of this call alone.
 */
export async function decideWithOpa(client: OpaClient, facts: CloudFacts, timeoutMs: number = OPA_TIMEOUT_MS, lateWords?: string): Promise<Outcome<OpaDecided>> {
  let answer: { status: number; text: string | typeof TOO_LONG } | typeof TIMED_OUT;
  let timer: NodeJS.Timeout | undefined;
  const stop = new AbortController();
  try {
    const limit = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs);
      // The timer does not keep the process alive: a stop of the service does not wait for a decider that never answers.
      timer.unref();
    });
    const ask = async (): Promise<{ status: number; text: string | typeof TOO_LONG }> => {
      // A redirect is never followed: the address of the setting is the one place that decides.
      const response = await client.fetch(`${client.url}${OPA_DECISION_PATH}?provenance=true`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input: opaInput(facts) }), redirect: 'error', signal: stop.signal,
      });
      // The body is read with its limit, and never whole first: an answer that is no decision must not fill the memory of the service.
      return { status: response.status, text: await cappedText(response) };
    };
    answer = await Promise.race([ask(), limit]);
  } catch (error) {
    return unavailable('decider.failed', `Open Policy Agent could not be asked: ${errorText(error, 200)}`);
  } finally {
    clearTimeout(timer);
    // Ends a call that is still open when the wait is over.
    stop.abort();
  }
  if (answer === TIMED_OUT) return unavailable('decider.timeout', lateWords ?? `Open Policy Agent did not answer in ${timeoutMs} ms`);
  if (answer.status !== 200) return unavailable('decider.status', `Open Policy Agent answered with the status ${answer.status}, and a decision has the status 200`);
  let body: unknown;
  try {
    body = answer.text === TOO_LONG ? undefined : JSON.parse(answer.text);
  } catch {
    body = undefined;
  }
  if (!isRecord(body)) return unavailable('decider.bad_answer', 'Open Policy Agent gave an answer that is not a JSON object of a decision');
  if (!Object.hasOwn(body, 'result')) {
    return unavailable('decider.no_result', 'Open Policy Agent gave an answer with no result: its policy has no decision for this call, or it does not hold the policy of the cloud systems');
  }
  const decisionId = body.decision_id;
  if (typeof decisionId !== 'string' || !DECISION_ID.test(decisionId)) {
    return unavailable('decider.no_decision_id', 'Open Policy Agent gave an answer with no decision id: its decision log is not on, so the decision cannot be found again');
  }
  const revision = revisionOf(body.provenance);
  if (revision === null) {
    return unavailable('decider.no_revision', 'Open Policy Agent gave an answer that does not name the revision of one bundle as a SHA-256: it does not say which policy decided');
  }
  const { result } = body;
  if (isRecord(result)) {
    const members = Object.keys(result).length;
    if (result.allow === true && members === 1) return pass({ decision: pass(null), decisionId, revision });
    if (result.allow === false && members === 2) {
      const code = DECIDER_CODES.find((candidate) => candidate === result.code);
      if (code !== undefined) return pass({ decision: refuse(code, `policy.${code}`, wordsOf(code, facts)), decisionId, revision });
    }
  }
  return unavailable('decider.bad_answer', 'Open Policy Agent gave an answer that is not a pass and is not a refusal with a code of its list');
}
