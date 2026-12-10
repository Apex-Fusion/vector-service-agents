// agents/provisioning-agent/src/subagents/under.ts
// One job of ONE subagent under ONE sub-delegation: the part that the read of the catalogue and the call of a specialist share. The agent never calls the developer portal or a cloud system with a token of
// its own. Each call has its own subagent, its own sub-delegation and its own token.
//
// The steps, in this order. A failure of a step is a typed result with a code, and no step reads success from a text.
//   1. A caller that hung up stops the run before it starts, and so does a deadline that leaves less than the least time of the run. Nothing is read from the chain and nothing is sent.
//   2. The sub-delegation, through `withSubDelegation` of the kit: one action on one resource, one hop below the delegation of the hirer, no value, made by the delegation key of this agent and the delegation
//      key of the subagent. The sub-delegation is ENDED in every case: after an answer, after a refusal, after a failure, after a throw and after a timeout. The records of the sub-delegation are the ones
//      that `bookkeeping.ts` says.
//   3. The job of the subagent, which the caller gives: it gets the handle of the sub-delegation, asks for its token and makes its one call.
//
// A run that gives its value also says how its sub-delegation ended (`end`). An end that is `not_ended` means that the sub-delegation may be alive: its entry is in the list of left sub-delegations, and the
// janitor ends it.
//
// Time. A run starts only when the deadline leaves it the least budget: the least wait for the confirmations, the job under the sub-delegation, and the end step. The wait for the confirmations is trimmed so
// that the end step is inside the deadline. The sub-delegation stays valid for that wait, the job and `VALIDITY_SLACK_MS` more, and it ends by itself then.
import { DEFAULT_CONFIRMATION_WAIT_MS, DEFAULT_END_TIMEOUT_MS, DEFAULT_POLL_MS, askWhileTooYoung, withSubDelegation } from '@vsa/usecase-kit/access';
import type { RouteToken, RouteTokenResult, SubDelegationEnd, SubDelegationHandle, TokenTarget } from '@vsa/usecase-kit/access';
import type { DelegationId } from '@vsa/usecase-kit/protocol';
import { beforeSendOf, leave, note, updateList } from './bookkeeping.ts';
import type { Book } from './bookkeeping.ts';
import type { DelegationKey, Subagent, SubagentName, SubagentRun } from './ports.ts';

/** The longest wait for the 3 confirmations of the sub-delegation. A trimmed wait is never shorter than the least wait below. */
export const CONFIRMATION_WAIT_MS = DEFAULT_CONFIRMATION_WAIT_MS;
/** The least wait that makes sense for 3 confirmations: they take about 12 seconds, so a shorter wait would end before the gateway can issue a token. */
export const MIN_CONFIRMATION_WAIT_MS = 30_000;
/** The longest time that the subagent keeps asking while the gateway says that the delegation is too young: the gateway reads the ledger by itself, and it may see the 3 confirmations later than this agent. */
export const TOKEN_PATIENCE_MS = 120_000;
/** The longest time of the end step of the sub-delegation: the default of the access folder. */
export const END_TIMEOUT_MS = DEFAULT_END_TIMEOUT_MS;
/** The time that the sub-delegation stays valid after its job: it ends by itself then, when its end step failed and the janitor did not end it. */
export const VALIDITY_SLACK_MS = 300_000;

/** The least time that a run with a job of `jobTimeoutMs` needs from its start to the end of its end step. */
export const leastRunMs = (jobTimeoutMs: number): number => MIN_CONFIRMATION_WAIT_MS + jobTimeoutMs + END_TIMEOUT_MS;

/**
 * How the sub-delegation of a run ended. `ended`: the ledger no longer shows it. `not_made`: nothing of the run is on the ledger and nothing can land. `not_ended`: it may be alive, and its entry is in the
 * list of left sub-delegations for the janitor.
 */
export type EndState = SubDelegationEnd['state'];

/** What the job under the sub-delegation gives: its value, or the code of the failure. */
export type JobResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string };

/** What one run gives: the value of the job with the end of its sub-delegation, or the code of the failure. */
export type UnderResult<T> = { readonly ok: true; readonly value: T; readonly end: EndState } | { readonly ok: false; readonly code: string };

/** What a run asks for: the delegation that the hirer gave to this agent, and the delegation key of this agent that the delegation names as its delegate. The key makes and ends the sub-delegation. */
export interface UnderRequest {
  readonly delegation: DelegationId;
  readonly key: DelegationKey;
}

/**
 * What a run is made of. `name` is the name of the subagent, which the log shows. `target` is the route that the sub-delegation covers: its action and its resource. `jobTimeoutMs` is the longest time of the
 * job, and `timeoutCode` is the code for a job that ran out of it. `job` is the job of the subagent.
 */
export interface UnderSpec<T> {
  readonly name: SubagentName;
  readonly subagent: Subagent;
  readonly target: TokenTarget;
  readonly jobTimeoutMs: number;
  readonly timeoutCode: string;
  job(handle: SubDelegationHandle): Promise<JobResult<T>>;
}

/** A code with the form of a code: lower-case letters, digits and `_`, 64 characters at most. Any other text, such as the words of a system, becomes `internal`. */
const CODE_FORM = /^[a-z0-9_]{1,64}$/;

/** The result of a failed run. It writes one line to the log, which names the subagent and holds the code and nothing else, and it gives the code. A code that has not the form of a code is `internal`. */
export function failedRun(book: Book, code: unknown): { readonly ok: false; readonly code: string } {
  const checked = typeof code === 'string' && CODE_FORM.test(code) ? code : 'internal';
  note(book, `the run failed with ${checked}`);
  return { ok: false, code: checked };
}

/** The caller hung up before a step of the job started. */
class HungUp extends Error {}

/**
 * The token of the subagent of a job. The gateway may need some time to see the 3 confirmations, so a request that gets `delegation_too_young` is asked again for the patience of the job. A job whose caller
 * hung up makes no further request, and it gives `aborted`. A job that ran past its time makes no further step: the sub-delegation is ended by then. The code of a failure is `token_` and the code of the
 * access folder.
 */
export async function tokenOf(book: Book, run: SubagentRun, handle: SubDelegationHandle, ask: () => Promise<RouteTokenResult>): Promise<JobResult<RouteToken>> {
  let token: RouteTokenResult;
  try {
    token = await askWhileTooYoung(
      book.deps.clock,
      () => {
        if (run.signal?.aborted === true) throw new HungUp();
        return ask();
      },
      { waitMs: TOKEN_PATIENCE_MS, pollMs: DEFAULT_POLL_MS },
    );
  } catch (error) {
    if (error instanceof HungUp) return { ok: false, code: 'aborted' };
    throw error;
  }
  if (token.ok !== true) return { ok: false, code: `token_${token.code}` };
  if (handle.signal.aborted) throw new Error('the time of the job ended');
  if (run.signal?.aborted === true) return { ok: false, code: 'aborted' };
  return { ok: true, value: token.value };
}

/** The run, with the codes as the job and the sub-delegation give them. `runUnder` checks the form of the code. */
async function under<T>(book: Book, request: UnderRequest, run: SubagentRun, spec: UnderSpec<T>): Promise<UnderResult<T>> {
  const { deps } = book;
  if (run.signal?.aborted === true) return { ok: false, code: 'aborted' };
  const left = Math.floor(run.deadline - deps.clock.now());
  if (!(left >= leastRunMs(spec.jobTimeoutMs))) return { ok: false, code: 'deadline' };
  const confirmationWaitMs = Math.min(CONFIRMATION_WAIT_MS, left - spec.jobTimeoutMs - END_TIMEOUT_MS);
  const { key } = request;
  const sent: { id: DelegationId | null } = { id: null };
  try {
    const result = await withSubDelegation(
      { ...deps.subDelegation, walletQueue: key.queue, beforeSend: beforeSendOf(book, key.signer.keyHash, sent) },
      {
        target: spec.target,
        parent: request.delegation,
        agent: { signer: key.signer, walletAddress: key.walletAddress },
        subagent: { did: spec.subagent.did, signer: spec.subagent.signer },
        validForMs: confirmationWaitMs + spec.jobTimeoutMs + VALIDITY_SLACK_MS,
      },
      { jobTimeoutMs: spec.jobTimeoutMs, confirmationWaitMs, endTimeoutMs: END_TIMEOUT_MS },
      (handle) => spec.job(handle),
    );
    await updateList(book, sent.id, key.signer.keyHash, result.end);
    note(book, `the sub-delegation ${sent.id ?? 'that was not made'} ended as ${result.end.state}`);
    if (result.kind === 'returned') return result.value.ok ? { ok: true, value: result.value.value, end: result.end.state } : result.value;
    if (result.kind === 'timed_out') return { ok: false, code: spec.timeoutCode };
    if (result.kind === 'threw') return { ok: false, code: 'internal' };
    return { ok: false, code: `sub_delegation_${result.failure.code}` };
  } finally {
    leave(book, sent.id);
  }
}

/**
 * Runs one job of one subagent under a sub-delegation of its own, and ends the sub-delegation. The result is the value of the job with the end of its sub-delegation, or the code of the failure: `aborted` for
 * a caller that hung up before the run started, `deadline` for a run that has not the least time, `sub_delegation_` and the code of the access folder for a sub-delegation that was not ready, the code of the
 * job, the timeout code of the spec for a job that ran out of time, and `internal` for a job that threw. A failed run writes one line to the log. A throw of the code of the sub-delegation itself is not
 * hidden: the id leaves the set of the sub-delegations in use, and the entry stays for the janitor.
 */
export async function runUnder<T>(book: Book, request: UnderRequest, run: SubagentRun, spec: UnderSpec<T>): Promise<UnderResult<T>> {
  const result = await under(book, request, run, spec);
  return result.ok ? result : failedRun(book, result.code);
}
