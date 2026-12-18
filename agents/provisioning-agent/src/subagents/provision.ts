// agents/provisioning-agent/src/subagents/provision.ts
// The call of a specialist to the one cloud system of a plan. A cloud system is one environment and one resource class (`cloud-<environment>-<class>`), and it takes a resource from the specialist of its
// class only: `compute-provisioner` or `database-provisioner`. The specialist gets a sub-delegation for the action `cloud.provision` on that one system, asks the gateway for its token, and sends the body one
// time. The agent itself never calls a cloud system: its token would have an act chain of one, and a cloud system takes a chain of exactly two.
//
// The answer of the system goes back as the kit read it (`readAnswer` of the access folder): the job `execute` maps it. This file judges nothing of the body, of the plan or of the approval.
//
// The fault switch is read here, one time for a run. A clean run does none of what follows.
//   route_wrong_class       The specialist of the OTHER resource class sends the body. Its sub-delegation covers the cloud system of its own class, in the environment of the plan. Its token has the cloud
//                           system of the plan as its audience and the cloud system of its own class as its grant (`requestWrongClassToken` of the kit, which makes that token only with this fault value).
//                           The call goes to the cloud system of the plan, with the usual `callWithToken`, and that system refuses it: the grant does not cover its resource (403 `not_covered`).
//   pause_before_provision  After the specialist has its token, the job waits `pauseMs` before the call, so that the hirer can end the delegation in that time. The token stays valid, and the cloud system
//                           refuses the call from its own read of the ledger (403 `delegation_ended`). The wait is a whole number of milliseconds from `PAUSE_MIN_MS` to `PAUSE_MAX_MS`: a token lives 300
//                           seconds, and the longest wait leaves 60 seconds of it for the call. The log names the time of the token, of the wait and of the call. A caller that hangs up ends the wait at once,
//                           and the run then sends nothing: it gives `aborted`, and its sub-delegation is ended.
// The fault `swap_plan_after_approval` changes the body, and the job `execute` does that before it calls this file.
import { DEFAULT_CALL_TIMEOUT_MS, callWithToken, requestSubagentToken, requestWrongClassToken, tokenTarget } from '@vsa/usecase-kit/access';
import type { SystemResult, TokenTarget } from '@vsa/usecase-kit/access';
import type { Environment, ResourceClass } from '@vsa/usecase-kit/cloud';
import type { JsonValue } from '@vsa/usecase-kit/protocol';
import { note } from './bookkeeping.ts';
import type { Book } from './bookkeeping.ts';
import type { SpecialistName, SubagentRun, SubagentsDeps } from './ports.ts';
import { TOKEN_PATIENCE_MS, failedRun, runUnder, tokenOf } from './under.ts';
import type { UnderRequest, UnderResult } from './under.ts';

/** The shortest and the longest wait of the fault `pause_before_provision`, in milliseconds. A token lives 300,000 ms: the longest wait leaves 60,000 ms of it for the call. */
export const PAUSE_MIN_MS = 1_000;
export const PAUSE_MAX_MS = 240_000;
/** The longest time of the job of a specialist: the patience of the token, the longest wait of the fault, and one call of the cloud system with room to spare. It is 480,000 ms. */
export const PROVISION_JOB_TIMEOUT_MS = TOKEN_PATIENCE_MS + PAUSE_MAX_MS + DEFAULT_CALL_TIMEOUT_MS + 60_000;

/** The specialist of each resource class. */
export const SPECIALIST_OF: Readonly<Record<ResourceClass, SpecialistName>> = Object.freeze({ compute: 'compute-provisioner', database: 'database-provisioner' });
const OTHER_CLASS: Readonly<Record<ResourceClass, ResourceClass>> = Object.freeze({ compute: 'database', database: 'compute' });

/** The name of the cloud system of an environment and a resource class. */
export const cloudSystemOf = <E extends Environment, C extends ResourceClass>(environment: E, resourceClass: C): `cloud-${E}-${C}` => `cloud-${environment}-${resourceClass}`;

/** What the call of a specialist asks for: the tenant, the delegation of the hirer with the key that it names, the resource class and the environment of the plan, and the body of the call. */
export interface ProvisionRequest extends UnderRequest {
  readonly tenant: string;
  readonly class: ResourceClass;
  readonly environment: Environment;
  /** The body of the call: `{ document, salt, approval }`. It is sent as it is. */
  readonly body: JsonValue;
}

/**
 * What the call of a specialist gives: the answer of the cloud system as the kit read it, the system and the route that were called, and the specialist that called. The time at which the token of the
 * specialist ends is no member of it: the run writes that time to the log of the service, and to no result.
 */
export interface Provisioned {
  readonly answer: SystemResult;
  readonly system: string;
  /** For example `POST /cloud-dev-database/resources`. */
  readonly route: string;
  readonly specialist: SpecialistName;
}

/** True for a wait that the fault `pause_before_provision` takes. */
export function isPauseMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= PAUSE_MIN_MS && value <= PAUSE_MAX_MS;
}

/** One line of the log about the answer of the cloud system: statuses and codes, and no word of the body. */
function answerLine(answer: SystemResult): string {
  if (answer.ok) return `the cloud system answered ${answer.status}`;
  if (answer.code === 'refused_by_system') return `the cloud system refused the call (${answer.reason}, status ${answer.status})`;
  return `the call to the cloud system failed (status ${answer.status ?? 'none'}, code ${answer.systemCode ?? 'none'}, ${answer.sent ? 'sent' : 'not sent'})`;
}

/**
 * Sends the body to the cloud system of the plan through the specialist of its resource class, and ends the sub-delegation of that specialist. The result is the answer of the system with the end of the
 * sub-delegation, or the code of the failure of the run (see `runUnder`; a job that ran out of time is `provision_timeout`). A tenant that makes no route, and a wait of the fault that is out of its range,
 * are `internal`, and nothing is sent. The call is made one time and never again: a call that failed may have made the resource.
 */
export async function provision(deps: SubagentsDeps, request: ProvisionRequest, run: SubagentRun): Promise<UnderResult<Provisioned>> {
  // The fault switch is read here, one time.
  const mode = deps.fault.mode;
  const wrong = mode === 'route_wrong_class';
  const pause = mode === 'pause_before_provision';
  const name = SPECIALIST_OF[wrong ? OTHER_CLASS[request.class] : request.class];
  const book: Book = { deps, name };
  const system = cloudSystemOf(request.environment, request.class);
  const called = tokenTarget(deps.calls.bases, request.tenant, `${system}.resources`);
  if (called.ok !== true) return failedRun(book, 'internal');
  // The sub-delegation of a specialist covers the cloud system of its own class. With the fault `route_wrong_class` that is not the system that is called.
  let covered: TokenTarget = called.value;
  if (wrong) {
    const own = tokenTarget(deps.calls.bases, request.tenant, `${cloudSystemOf(request.environment, OTHER_CLASS[request.class])}.resources`);
    if (own.ok !== true) return failedRun(book, 'internal');
    covered = own.value;
    note(book, `the fault route_wrong_class sends the plan of the class ${request.class} through the specialist of the other class`);
  }
  if (pause && !isPauseMs(deps.pauseMs)) return failedRun(book, 'internal');
  const subagent = deps.subagents[name];
  const holder = { did: subagent.did, authenticationKey: subagent.authenticationKey, delegationKey: subagent.delegationKey };
  return runUnder(book, request, run, {
    name,
    subagent,
    target: covered,
    jobTimeoutMs: PROVISION_JOB_TIMEOUT_MS,
    timeoutCode: 'provision_timeout',
    job: async (handle) => {
      const token = await tokenOf(book, run, handle, () => (wrong
        ? requestWrongClassToken(deps.tokens, { fault: deps.fault, audience: called.value, covered, subagent: holder, subDelegation: handle.id })
        : requestSubagentToken(deps.tokens, { target: called.value, subagent: holder, subDelegation: handle.id })));
      if (!token.ok) return token;
      note(book, `the specialist has its token at ${deps.clock.now()}, and the token ends at ${token.value.expiresAt}`);
      if (pause) {
        note(book, `the fault pause_before_provision waits ${deps.pauseMs} ms before the call`);
        // The wait ends at once when the time of the job ends, and when the caller hangs up: a caller that is gone must not hold the job for the rest of the wait.
        await deps.clock.sleep(deps.pauseMs, run.signal === undefined ? handle.signal : AbortSignal.any([handle.signal, run.signal]));
        if (handle.signal.aborted) throw new Error('the time of the job ended');
        if (run.signal?.aborted === true) return { ok: false, code: 'aborted' };
      }
      note(book, `the call to ${system} goes out at ${deps.clock.now()}`);
      const answer = await callWithToken(deps.calls, token.value, called.value, request.body);
      note(book, answerLine(answer));
      return { ok: true, value: { answer, system, route: `POST /${system}/resources`, specialist: name } };
    },
  });
}
