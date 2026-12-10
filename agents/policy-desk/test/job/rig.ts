// agents/policy-desk/test/job/rig.ts
// The rig of the tests of the job. It joins the stub gateway of id-kit (the X.509-SVID of the Policy Desk), a fake policy store behind the transport port (it answers the one route of the Policy Desk, and
// it records each call with the certificate and the key that the call presented), a scripted decision, and the record of the checks that passed. No test of the job uses the network. A test builds a rig,
// changes one thing, and expects one result. The same rig with no change is the accepted twin.
import { expect } from 'vitest';
import { createGatewayClient } from '@vsa/id-kit/client';
import { createStubGateway } from '@vsa/id-kit/testing';
import type { StubAgent, StubGateway } from '@vsa/id-kit/testing';
import type { JobContext } from '@vsa/service-kit';
import type { Clock, MtlsReply, MtlsRequest, MtlsTransport } from '@vsa/usecase-kit/access';
import type { VerdictDocument } from '@vsa/usecase-kit/cloud';
import type { DecideResult } from '@vsa/usecase-kit/decision';
import { readFaultSwitch } from '@vsa/usecase-kit/fault';
import type { FaultSwitch } from '@vsa/usecase-kit/fault';
import { accepted } from '@vsa/usecase-kit/protocol';
import type { Document, FaultSetting, JsonValue, PlanCheckMessage } from '@vsa/usecase-kit/protocol';
import { VerdictRefusal, runVerdict } from '../../src/job/index.ts';
import type { TakenChecks, VerdictChoice, VerdictDeps } from '../../src/job/index.ts';
import { ADVERT_MODEL, ADVERT_REF, BASES, BUYER_PKH, ESCROW_REF, PLAN_VALUE, decisionOf, messageOf, policySetOf, recordFor } from './samples.ts';

/** One call that reached the policy store, with the client certificate and the key that it presented. */
export interface StoreCall {
  readonly method: string;
  readonly url: string;
  readonly body: string | null;
  readonly cert: string;
  readonly key: string;
}

/** What the policy store answers: a status with a body, or a failure of the network. */
export type Reply = { readonly status: number; readonly body: string } | { readonly throws: Error };
export const json = (status: number, value: unknown): Reply => ({ status, body: JSON.stringify(value) });

const POLICY_SET_PATH = /^\/t\/([a-z0-9-]+)\/policy\/set$/;

/**
 * The policy store behind the transport port. It answers the one route of the Policy Desk as the mock service does: the policy set of a tenant. `answer` replaces the answer. A call that is not that
 * route throws.
 */
export class Store {
  readonly calls: StoreCall[] = [];
  answer: Reply | null = null;
  readonly #events: string[];

  constructor(events: string[]) {
    this.#events = events;
  }

  readonly transport: MtlsTransport = async (request: MtlsRequest): Promise<MtlsReply> => {
    this.calls.push({ method: request.method, url: request.url, body: request.body, cert: request.cert, key: request.key });
    const path = new URL(request.url).pathname;
    if (request.method !== 'GET' || !POLICY_SET_PATH.test(path)) throw new Error(`the policy store has no route ${request.method} ${path}`);
    this.#events.push('store');
    const reply = this.answer ?? json(200, policySetOf());
    if ('throws' in reply) throw reply.throws;
    return reply;
  };
}

/** A clock for the calls that never ends a wait by itself: a test of the job has no time limit to prove. A wait ends when its signal aborts. */
function clockOf(gateway: StubGateway): Clock {
  return {
    now: () => gateway.now(),
    sleep: (_ms, signal) =>
      new Promise<void>((resolve) => {
        if (signal?.aborted === true) {
          resolve();
          return;
        }
        signal?.addEventListener('abort', () => resolve(), { once: true });
      }),
  };
}

/** The `fetch` of the calls to the policy store. A call with a client certificate goes through the transport, so a call of the job to `fetch` is a defect. */
const noFetch: typeof fetch = async () => {
  throw new Error('the job called fetch: a call with an X.509-SVID goes through the transport');
};

export interface RigOptions {
  /** The setting of the fault switch. The default is the empty text. */
  readonly mode?: FaultSetting<'policy-desk'>;
  /** The plan of the request. The default is the plan of the samples. */
  readonly plan?: Document;
  /** The time from now to the `deliver_by` of the escrow, in milliseconds. The default is 300,000. */
  readonly deliverInMs?: number;
}

export interface Rig {
  readonly gateway: StubGateway;
  readonly agent: StubAgent;
  readonly store: Store;
  /** The order in which the job reached each port: `take`, `svid`, `store` and `decide`. */
  readonly events: string[];
  readonly logs: string[];
  /** The escrow reference of each call of `takeChecks`. */
  readonly takes: string[];
  /** The input of each call of `decide`. */
  readonly decideInputs: JsonValue[];
  readonly fault: FaultSwitch<'policy-desk'>;
  readonly request: PlanCheckMessage;
  readonly context: JobContext;
  readonly deps: VerdictDeps;
  /** What `takeChecks` gives. A test changes it. */
  entry: TakenChecks | null;
  /** What `decide` answers. A test changes it. */
  decision: DecideResult<VerdictChoice>;
  run(over?: { readonly request?: PlanCheckMessage; readonly signal?: AbortSignal }): Promise<VerdictDocument>;
}

/** A rig in which the job passes every step: the record is there, the gateway issues the SVID, the policy store gives the policy set, and the model allows the plan. */
export function makeRig(options: RigOptions = {}): Rig {
  const events: string[] = [];
  const logs: string[] = [];
  const takes: string[] = [];
  const decideInputs: JsonValue[] = [];
  const gateway = createStubGateway();
  const agent = gateway.createAgent({ label: 'policy-desk' });
  const viaGateway: typeof fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (new URL(url).pathname === '/spiffe/x509-svid') events.push('svid');
    return gateway.fetch(input, init);
  };
  const client = createGatewayClient({ baseUrl: gateway.baseUrl, fetch: viaGateway, now: gateway.now });
  const store = new Store(events);
  const fault = readFaultSwitch('policy-desk', options.mode ?? '');
  const request = messageOf(options.plan ?? PLAN_VALUE);
  const context: JobContext = {
    escrowRef: ESCROW_REF, advertRef: ADVERT_REF, advertModel: ADVERT_MODEL, buyerPkh: BUYER_PKH, paymentLovelace: 4_000_000n, deliverByMs: gateway.now() + (options.deliverInMs ?? 300_000),
  };
  const rig: Rig = {
    gateway, agent, store, events, logs, takes, decideInputs, fault, request, context,
    entry: recordFor(request),
    decision: accepted(decisionOf()),
    deps: {
      agent: { did: agent.did, authenticationKey: agent.authentication.privateKey },
      svid: { client },
      calls: { fetch: noFetch, clock: clockOf(gateway), bases: BASES, transport: store.transport },
      takeChecks: (escrowRef) => {
        events.push('take');
        takes.push(escrowRef);
        return rig.entry;
      },
      decide: async (input) => {
        events.push('decide');
        decideInputs.push(input);
        return rig.decision;
      },
      fault,
      clock: () => gateway.now(),
      log: (line) => { logs.push(line); },
    },
    run: (over = {}) => runVerdict(rig.deps, over.request ?? request, context, gateway.now(), over.signal),
  };
  return rig;
}

/** The refusal that a job ends with. A job that gives a result, and a job that throws anything else, fail the test. */
export async function refusalOf(work: Promise<unknown>): Promise<VerdictRefusal> {
  let result: unknown;
  try {
    result = await work;
  } catch (error) {
    if (error instanceof VerdictRefusal) return error;
    throw error;
  }
  throw new Error(`the job gave a result and did not refuse: ${JSON.stringify(result).slice(0, 80)}`);
}

/** The lines of the body of a PEM key: the part that a log must never repeat. */
const keyLines = (pem: string): string[] => pem.split('\n').filter((line) => line.length >= 16 && !line.startsWith('-----'));

/** No text holds a private key or a certificate: not the service key, and not the key of the SVID that the call presented. */
export function expectNoSecrets(rig: Rig, texts: readonly string[]): void {
  const keys = [rig.agent.authentication.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(), ...rig.store.calls.map((call) => call.key)];
  for (const text of texts) {
    expect(text).not.toContain('PRIVATE KEY');
    expect(text).not.toContain('BEGIN CERTIFICATE');
    for (const key of keys) for (const line of keyLines(key)) expect(text).not.toContain(line);
  }
}
