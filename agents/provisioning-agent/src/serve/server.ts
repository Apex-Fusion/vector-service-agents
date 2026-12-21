// agents/provisioning-agent/src/serve/server.ts
// The service behind the template runtime, on the HTTP surface of packages/service-kit (`createJobServer`): GET /healthz, GET /agent.json, POST / (the job, with the token of the runtime), POST /precheck (the
// reservation of the job slot, with no check of its own) and one open route, POST /cosign/delegate. The runtime holds the supplier key, claims the escrow of a hirer, and posts the job to this service as the
// body of POST /. A member hires the Provisioning Agent, so no counterparty check applies to it: the server has no pre-check hook, and a call to /precheck is a go whenever the job slot is free. The request is
// parsed by `parseRequest` of the kit with the one field of `propose` (the request for a resource), and the tenant must have the form that the schema of the manifest publishes. The runtime claims the escrow
// when /precheck says go, so a request that the job would refuse for its tenant after the Claim is refused by the intake, on POST / and on POST /precheck. The job is `runPropose` or `runExecute` by its
// operation. Every result gets the member `fault_mode` from the one switch of the process: the empty text in a clean run, and the fault value when the operator set one.
//
// A job whose caller hangs up is stopped (`abortOnClose`). `propose` reads the signal before each step, and the plan check reads it before it pays, so a caller that is gone gets no Pay after the hang-up, and
// what the job paid for before stays in the result. `execute` reads it before the call of the specialist, and a call that was sent runs to its end. The deadline of a job is `PROPOSE_DEADLINE_MS` after its
// arrival for `propose`, and `EXECUTE_DEADLINE_MS` for `execute`.
//
// The line of a job names counts and codes and nothing else: no request, no catalogue, no plan, no verdict and no key.
import type { Server } from 'node:http';
import { createJobServer } from '@vsa/service-kit';
import type { JobSlot, OpenRoute, Refusal } from '@vsa/service-kit';
import { checkWirePayload } from '@vsa/usecase-kit/buyer';
import type { CosignRoute } from '@vsa/usecase-kit/cosign';
import { withFaultModeJob } from '@vsa/usecase-kit/fault';
import type { FaultSwitch, WithFaultMode } from '@vsa/usecase-kit/fault';
import { parseProvisioningFields } from '@vsa/usecase-kit/cloud';
import type { ProvisioningFields } from '@vsa/usecase-kit/cloud';
import { ERROR_STATUS, checkRequestSize, parseJsonText, parseRequest } from '@vsa/usecase-kit/protocol';
import type { ExecuteResult, UseCaseRequest } from '@vsa/usecase-kit/protocol';
import { ExecuteRefusal, runExecute } from '../execute/index.ts';
import type { ExecuteDeps } from '../execute/index.ts';
import { ProposeRefusal, TENANT_RULE, runPropose } from '../propose/index.ts';
import type { ProposeDeps, ProvisioningResult } from '../propose/index.ts';
import { REQUEST_SCHEMA } from './manifest.ts';

/** The log of the process: one line each on stdout, with the name of the service. */
export const defaultLog = (line: string): void => { console.log(`[provisioning-agent] ${line}`); };

/** A request that the intake refuses: the text is too large, or it is not a request of the agent. The status is the status of the code in `ERROR_STATUS`. The message names the member and never repeats a value. */
export class RequestRefusal extends Error {
  readonly code: 'bad_shape' | 'request_too_large';
  readonly status: number;

  constructor(code: 'bad_shape' | 'request_too_large', message: string) {
    super(message);
    this.name = 'RequestRefusal';
    this.code = code;
    this.status = ERROR_STATUS[code];
  }
}

/** The request of a job: `propose` with its one field, or `execute`. */
export type JobRequest = UseCaseRequest<ProvisioningFields>;
/** The result of a job as the service answers it: the result of the job, with the member `fault_mode` of the one switch. */
export type JobAnswer = WithFaultMode<ProvisioningResult | ExecuteResult, 'provisioning-agent'>;

/**
 * The form of a tenant that the schema of the manifest publishes: 1 to 48 lower-case letters, digits and hyphens, the first a letter or a digit. The protocol takes more (up to 64 characters, with upper-case letters,
 * `_` and `.`), and the job refuses a tenant that is not in this form, but only after the runtime has claimed the escrow. So the intake holds both operations to the published form, and the pattern is read from the
 * manifest, so that the two cannot differ.
 */
const TENANT_FORM = new RegExp(REQUEST_SCHEMA.oneOf[0].properties.tenant.pattern);

/** The request JSON of a job as a request of the agent. It throws `RequestRefusal` for a text that is too large, that is not JSON, or that breaks a rule of the intake, the tenant form of the schema among them. */
export function parseJob(requestJson: string, wirePayload?: string): JobRequest {
  const size = wirePayload === undefined ? checkWirePayload(requestJson) : checkRequestSize(wirePayload);
  if (!size.ok) throw new RequestRefusal(size.code === 'request_too_large' ? 'request_too_large' : 'bad_shape', size.detail);
  const json = parseJsonText(requestJson, 'request');
  if (!json.ok) throw new RequestRefusal('bad_shape', json.detail);
  const request = parseRequest(json.value, parseProvisioningFields);
  if (!request.ok) throw new RequestRefusal('bad_shape', request.detail);
  if (!TENANT_FORM.test(request.value.tenant)) throw new RequestRefusal('bad_shape', TENANT_RULE);
  return request.value;
}

/**
 * A request refused by the intake, or by one of the two jobs before it did anything, as the shared server answers it; null for any other error, which is a 500. A refusal of 500 or more is a fault of the service:
 * the buyer gets the fixed text of the kit, and the whole message is in the log.
 */
export function refusalOf(error: unknown): Refusal | null {
  if (error instanceof RequestRefusal) return { code: error.code, status: error.status, message: error.message, kind: 'request' };
  if (error instanceof ProposeRefusal || error instanceof ExecuteRefusal) {
    return { code: error.code, status: error.status, message: error.message, kind: error.status >= 500 ? 'job' : 'request' };
  }
  return null;
}

/** The parts of the server. `K` is the type of a delegation key of the deps of the two jobs: the wiring gives its own, and a test gives another. */
export interface ServerOptions<K> {
  /** The bytes that GET /agent.json answers: the rendered manifest, made once. */
  readonly manifestText: string;
  /** The token the runtime sends as the authorization header of every call (SERVICE_AUTH_HEADER), which POST / and POST /precheck require. A server is never made without one. */
  readonly authHeader: string;
  /** The fault switch of the process, made once at the start. Every result is stamped with it. */
  readonly fault: FaultSwitch<'provisioning-agent'>;
  /** The co-sign route, made by the start. The server mounts its handler as the open route POST /cosign/delegate. */
  readonly cosign: CosignRoute;
  /** The deps of a job that arrived at `arrivedAt`: each job gets its own, so the decision of a job holds the deadline of that job. */
  readonly proposeDeps: (arrivedAt: number) => ProposeDeps<K>;
  readonly executeDeps: (arrivedAt: number) => ExecuteDeps<K>;
  readonly clock: () => number;
  /** Where a line of the log goes; the default prints it with the name of the service. */
  readonly log?: (line: string) => void;
  /** How often a job that is running is sent an interim line: HEARTBEAT_MS by default, and no more than that. */
  readonly heartbeatMs?: number;
  /** The slot jobs run in; a service that wants to stop drains it. A new one by default. */
  readonly slot?: JobSlot;
}

/** A code that may stand in a log line: lower-case letters, digits and `_`, 64 characters at most. */
const CODE = /^[a-z0-9_]{1,64}$/;

/**
 * The line of a job that answered: its operation, its time, and the codes and the counts of its result, never a word of the request or of what the job read. A proposal adds whether it holds the record of a
 * plan check, and an execute adds the number of its writes.
 */
function jobLine(op: string, ms: number, result: ProvisioningResult | ExecuteResult): string {
  const reason = result.reason !== null && CODE.test(result.reason) ? result.reason : result.reason === null ? 'none' : 'not a code';
  const line = `${op} done in ${ms} ms: outcome ${result.outcome}, reason ${reason}, exit ${result.exit_state ?? 'none'}, decisions ${result.decisions.length}`;
  return 'plan_check' in result ? `${line}, plan check ${result.plan_check === null ? 'none' : 'recorded'}` : `${line}, writes ${result.writes.length}`;
}

export function createServer<K>(options: ServerOptions<K>): Server {
  const log = options.log ?? defaultLog;
  const dispatch = async (request: JobRequest, arrivedAt: number, signal?: AbortSignal): Promise<ProvisioningResult | ExecuteResult> => {
    const result = request.op === 'propose'
      ? await runPropose(options.proposeDeps(arrivedAt), request, arrivedAt, signal)
      : await runExecute(options.executeDeps(arrivedAt), request, arrivedAt, signal);
    log(jobLine(request.op, options.clock() - arrivedAt, result));
    return result;
  };
  const openRoutes: readonly OpenRoute[] = [{ path: options.cosign.path, methods: ['POST'], handle: options.cosign.handle }];
  return createJobServer<JobRequest, JobAnswer>({
    manifestText: options.manifestText, authHeader: options.authHeader, parse: parseJob, abortOnClose: true,
    run: withFaultModeJob(options.fault, dispatch),
    // The line of a job is written by dispatch, with the codes of its result; the default line would be a second one.
    done: () => undefined,
    refusalOf, clock: options.clock, log, openRoutes,
    ...(options.heartbeatMs === undefined ? {} : { heartbeatMs: options.heartbeatMs }), ...(options.slot === undefined ? {} : { slot: options.slot }),
  });
}
