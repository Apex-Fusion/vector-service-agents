// agents/provisioning-agent/test/subagents/world.ts: the world of the runs of the three subagents. It runs the REAL `withSubDelegation` of the kit over the ledger, the clock and the keys of the access tests
// of the kit, so the Delegate and the Undelegate are real transaction bytes, and the clock is moved by the test. The tokens come from the stub gateway of id-kit, with the two-link chain of a subagent under
// the agent. The developer portal and the cloud systems are one scripted fetch: no test opens a socket. The stub gateway learns of a sub-delegation as the ledger shows it, with the action and the resource of
// the ledger, so a token that asks for more than the ledger gives is refused as the real gateway refuses it.
import { createGatewayClient } from '@vsa/id-kit/client';
import type { GatewayResult, IssuedToken, TokenRequest } from '@vsa/id-kit/client';
import { createStubGateway, ed25519Key } from '@vsa/id-kit/testing';
import type { StubAgent, StubDelegation, StubGateway } from '@vsa/id-kit/testing';
import { createVerifier } from '@vsa/id-kit/verify';
import { createSerialQueue, tokenTarget } from '@vsa/usecase-kit/access';
import type { TokenDeps, TokenTarget } from '@vsa/usecase-kit/access';
import type { Environment, PortalCatalogue, ResourceClass } from '@vsa/usecase-kit/cloud';
import { readFaultSwitch } from '@vsa/usecase-kit/fault';
import type { DelegationId, JsonValue } from '@vsa/usecase-kit/protocol';
import { expect } from 'vitest';
import { SUBAGENT_NAMES, provision, readCatalogue } from '../../src/subagents/index.ts';
import type { DelegationKey, LeftEntry, LeftSink, Provisioned, Subagent, SubagentName, SubagentsDeps, UnderResult } from '../../src/subagents/index.ts';
import { AGENT_KEY, BASES, DAY, FakeClock, FakeDelegations, NOW, PARENT_ID, SCRIPT, WALLET, claimsOf, markSigner, parentDatum } from '../../../../packages/usecase-kit/test/access/support.ts';
import { TENANT, catalogueBody } from '../fixtures.ts';

export { BASES, NOW, PARENT_ID, claimsOf };

const hex = (text: string): string => Buffer.from(text, 'utf8').toString('hex');
const unhex = (text: string): string => Buffer.from(text, 'hex').toString('utf8');

export const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** The target of a route of the tenant of the tests. */
export function targetOf(route: Parameters<typeof tokenTarget>[2]): TokenTarget {
  const target = tokenTarget(BASES, TENANT, route);
  if (!target.ok) throw new Error('the target of the test was refused');
  return target.value;
}

export const SYSTEMS = ['cloud-dev-compute', 'cloud-dev-database', 'cloud-prod-compute', 'cloud-prod-database'] as const;
export type System = (typeof SYSTEMS)[number];

/** One record: an id added to the set in use, an entry put in the list or removed from it, or an id deleted from the set. */
export interface Step {
  readonly op: 'add' | 'put' | 'remove' | 'delete';
  readonly id: string;
}

/** The list of left sub-delegations in memory. A test can make its read fail. */
export class SinkSpy implements LeftSink {
  readonly entries = new Map<string, LeftEntry>();
  listFailure: (() => Error) | null = null;

  constructor(private readonly steps: Step[]) {}

  async put(entry: LeftEntry): Promise<void> {
    this.steps.push({ op: 'put', id: entry.left.id });
    this.entries.set(entry.left.id, entry);
  }

  async remove(id: DelegationId): Promise<void> {
    this.steps.push({ op: 'remove', id });
    this.entries.delete(id);
  }

  async list(): Promise<readonly LeftEntry[]> {
    if (this.listFailure !== null) throw this.listFailure();
    return [...this.entries.values()];
  }
}

/** A call to the portal or to a cloud system: what the caller sent, the DID of the subagent that holds the token (the `client_id` of the token), and the time. */
export interface Fetched {
  readonly url: string;
  readonly path: string;
  readonly method: string;
  readonly authorization: string | undefined;
  readonly dpop: string | undefined;
  readonly subagent: string | null;
  readonly body: string;
  readonly at: number;
}

/** The behaviour of the gateway and of the mock systems. A test changes a member before the run. */
export interface Script {
  /** An answer that stands in for the gateway, or `null` for the stub gateway. `attempt` counts the requests, from 1. */
  requestToken: (request: TokenRequest, attempt: number) => Promise<GatewayResult<IssuedToken>> | null;
  /** The answer of the portal or of the cloud system. `attempt` counts the calls, from 1. */
  fetch: (call: Fetched, attempt: number) => Promise<Response> | Response;
}

export interface World {
  readonly clock: FakeClock;
  readonly chain: FakeDelegations;
  readonly gateway: StubGateway;
  readonly agent: StubAgent;
  readonly root: StubDelegation;
  readonly agents: Readonly<Record<SubagentName, StubAgent>>;
  readonly sink: SinkSpy;
  /** The ids that a run still uses. */
  readonly live: Set<string>;
  readonly steps: Step[];
  readonly tokenRequests: TokenRequest[];
  /** The time of each token request, and each access token that the stub gateway issued with the time that it ends. */
  readonly tokenTimes: number[];
  readonly issued: { readonly accessToken: string; readonly expiresAt: number; readonly at: number }[];
  readonly fetched: Fetched[];
  readonly logs: string[];
  readonly script: Script;
  readonly key: DelegationKey;
  readonly deps: SubagentsDeps;
  catalogue(over?: { readonly signal?: AbortSignal; readonly deadline?: number }): Promise<UnderResult<PortalCatalogue>>;
  provision(plan: { readonly class: ResourceClass; readonly environment: Environment }, body: JsonValue, over?: { readonly signal?: AbortSignal; readonly deadline?: number }): Promise<UnderResult<Provisioned>>;
}

/** The answer of the mock systems of a clean tenant: the catalogue for the portal, and a new resource for a cloud system. */
export function mockSystems(call: Fetched): Response {
  if (call.method === 'GET' && call.path === `/t/${TENANT}/portal/catalogue`) return json(catalogueBody());
  const system = SYSTEMS.find((name) => call.path === `/t/${TENANT}/${name}/resources`);
  if (call.method === 'POST' && system !== undefined) return json({ resource_id: 'RES-run1-0001', request_id: 'req-1', system, status: 'provisioned', recorded_at: '2026-11-20T12:00:00.000Z' }, 201);
  return json({ error: 'not_found', message: 'no such route' }, 404);
}

/**
 * The world of a run: a ledger with the delegation of the hirer to the agent for the read of the portal and for the four cloud systems, a gateway with the three subagents under the agent, a clock, and the
 * mock systems of a clean tenant. `mode` is the value of the fault switch.
 */
export function world(mode = '', pauseMs = 120_000): World {
  const clock = new FakeClock(NOW);
  const gateway = createStubGateway({ now: () => clock.now() });
  const stubClient = createGatewayClient({ baseUrl: gateway.baseUrl, fetch: gateway.fetch, now: gateway.now });
  const agent = gateway.createAgent({ label: 'provisioning-agent' });
  const stubAgents = Object.fromEntries(SUBAGENT_NAMES.map((name) => [name, gateway.createAgent({ label: name, parent: agent })])) as Record<SubagentName, StubAgent>;
  const actions = ['portal.catalogue.read', 'cloud.provision'];
  const resources = [targetOf('portal.catalogue').resource, ...SYSTEMS.map((system) => targetOf(`${system}.resources`).resource)];
  const root = gateway.delegate({
    id: PARENT_ID, delegator: { principalKey: ed25519Key('hirer') }, delegate: agent, actions, resources, remaining: 1, notBefore: NOW - DAY, notAfter: NOW + 5 * DAY,
  });
  const chain = new FakeDelegations(clock, parentDatum({ delegate: agent.id, actions: actions.map(hex), resources: resources.map(hex) }), SCRIPT);
  const steps: Step[] = [];
  const sink = new SinkSpy(steps);
  const live = new Set<string>();
  const tokenRequests: TokenRequest[] = [];
  const tokenTimes: number[] = [];
  const issued: World['issued'] = [];
  const fetched: Fetched[] = [];
  const logs: string[] = [];
  const stubDelegations = new Map<string, StubDelegation>();
  const script: Script = { requestToken: () => null, fetch: (call) => mockSystems(call) };

  /** Makes the sub-delegation known to the stub gateway as the ledger shows it: its delegate, its actions and its resources. It is ended on the gateway when the ledger shows it no more. */
  async function syncGateway(request: TokenRequest): Promise<void> {
    const id = request.delegation?.identifier;
    if (id === undefined) return;
    const logged = chain.log.length;
    const shown = await chain.readDelegation(id);
    chain.log.length = logged;
    const known = stubDelegations.get(id);
    if (shown !== null && known === undefined) {
      const delegate = Object.values(stubAgents).find((candidate) => candidate.id === shown.delegation.delegate);
      if (delegate === undefined) return;
      stubDelegations.set(
        id,
        gateway.delegate({
          id, delegator: agent, delegate, parent: root, actions: shown.delegation.actions.map(unhex), resources: shown.delegation.resources.map(unhex), remaining: 0,
          notBefore: shown.delegation.notBefore, notAfter: shown.delegation.notAfter,
        }),
      );
    } else if (shown === null && known !== undefined) {
      gateway.endDelegation(known);
    }
  }

  const tokens: TokenDeps = {
    client: {
      requestToken: async (request) => {
        tokenRequests.push(request);
        tokenTimes.push(clock.now());
        const scripted = script.requestToken(request, tokenRequests.length);
        if (scripted !== null) return scripted;
        await syncGateway(request);
        const answer = await stubClient.requestToken(request);
        if (answer.ok) issued.push({ accessToken: answer.value.accessToken, expiresAt: answer.value.expiresAt, at: clock.now() });
        return answer;
      },
    },
  };

  const subagentOf = (name: SubagentName): Subagent => {
    const stub = stubAgents[name];
    return { did: stub.did, authenticationKey: stub.authentication.privateKey, delegationKey: stub.delegation.privateKey, signer: markSigner(stub.delegation.keyHash) };
  };
  const key: DelegationKey = { signer: markSigner(AGENT_KEY), walletAddress: WALLET, queue: createSerialQueue() };
  const deps: SubagentsDeps = {
    subagents: { 'catalog-reader': subagentOf('catalog-reader'), 'compute-provisioner': subagentOf('compute-provisioner'), 'database-provisioner': subagentOf('database-provisioner') },
    subDelegation: { chain, clock, delegationScript: SCRIPT, bases: BASES },
    tokens,
    calls: {
      fetch: async (input, init) => {
        const headers = new Headers(init?.headers);
        const authorization = headers.get('authorization') ?? undefined;
        let subagent: string | null = null;
        try {
          const claims = claimsOf(authorization?.split(' ')[1] ?? '');
          subagent = typeof claims.client_id === 'string' ? claims.client_id : null;
        } catch {
          subagent = null;
        }
        const url = String(input);
        const call: Fetched = {
          url, path: new URL(url).pathname, method: init?.method ?? 'GET', authorization, dpop: headers.get('dpop') ?? undefined, subagent, body: typeof init?.body === 'string' ? init.body : '', at: clock.now(),
        };
        fetched.push(call);
        return script.fetch(call, fetched.length);
      },
      clock,
      bases: BASES,
    },
    clock,
    leftSink: sink,
    inFlight: {
      add: (id) => {
        steps.push({ op: 'add', id });
        live.add(id);
      },
      delete: (id) => {
        steps.push({ op: 'delete', id });
        live.delete(id);
      },
    },
    fault: readFaultSwitch('provisioning-agent', mode),
    pauseMs,
    log: (line) => void logs.push(line),
  };
  const runOf = (over: { readonly signal?: AbortSignal; readonly deadline?: number } = {}) => ({ deadline: over.deadline ?? NOW + 1_800_000, ...(over.signal === undefined ? {} : { signal: over.signal }) });
  return {
    clock, chain, gateway, agent, root, agents: stubAgents, sink, live, steps, tokenRequests, tokenTimes, issued, fetched, logs, script, key, deps,
    catalogue: (over) => clock.run(readCatalogue(deps, { tenant: TENANT, delegation: PARENT_ID, key }, runOf(over))),
    provision: (plan, body, over) => clock.run(provision(deps, { tenant: TENANT, delegation: PARENT_ID, key, class: plan.class, environment: plan.environment, body }, runOf(over))),
  };
}

/**
 * A cloud system and a portal that check the token as the mock service does: with the verifier of id-kit, for the resource of the system that was called, with an act chain of at most two. A grant that does
 * not cover the call is 403 `not_covered`, and any other refusal of the token is 401 `token_invalid`. `ended` plays the read of the ledger of the mock service: a delegation that the hirer ended is 403
 * `delegation_ended`, whatever the token says. `rules` gets the rule of each refusal of the verifier.
 */
export function verifyingSystems(w: World, rules: string[], ended: () => boolean = () => false): Script['fetch'] {
  const verifier = createVerifier({ baseUrl: w.gateway.baseUrl, fetch: w.gateway.fetch, now: w.gateway.now, maxActDepth: 2 });
  return async (call) => {
    const route = call.path === `/t/${TENANT}/portal/catalogue` ? 'portal.catalogue' : (`${SYSTEMS.find((name) => call.path === `/t/${TENANT}/${name}/resources`) ?? 'cloud-dev-compute'}.resources` as const);
    const system = targetOf(route);
    const verified = await verifier.accessToken(
      { authorization: String(call.authorization), dpop: String(call.dpop), method: call.method, url: call.url },
      { audience: system.resource, require: { action: system.action, resource: system.resource } },
    );
    if (!verified.ok) {
      rules.push(verified.rule);
      const covered = verified.rule === 'delegation.action' || verified.rule === 'delegation.resource';
      return covered ? json({ error: 'not_covered', message: verified.rule }, 403) : json({ error: 'token_invalid', message: verified.rule }, 401);
    }
    if (ended()) return json({ error: 'delegation_ended', message: 'the ledger shows that the delegation was ended' }, 403);
    return mockSystems(call);
  };
}

// --- what a test reads -----------------------------------------------------------------------------------------------------------------------

/** The operations of the records of one id, in order. */
export const opsOf = (w: World, id: string): string[] => w.steps.filter((step) => step.id === id).map((step) => step.op);

/** The kinds of the transactions that the ledger took, in order. */
export const sentKinds = (w: World): string[] => w.chain.submitted.map((sent) => sent.kind);

/** Nothing was read from the chain, asked of the gateway, called or recorded: a run that stopped before its first step. */
export function expectUntouched(w: World): void {
  expect(w.chain.log).toStrictEqual([]);
  expect(w.chain.submitted).toStrictEqual([]);
  expect(w.tokenRequests).toStrictEqual([]);
  expect(w.fetched).toStrictEqual([]);
  expect(w.steps).toStrictEqual([]);
}

/** Every Delegate that was sent was ended by an Undelegate that the ledger shows, and the records of each id are: added, stored, removed, deleted. The list and the set are empty at the end. */
export async function expectRecordedAndEnded(w: World, count: number): Promise<void> {
  expect(sentKinds(w).filter((kind) => kind === 'delegate')).toHaveLength(count);
  expect(sentKinds(w).filter((kind) => kind === 'undelegate')).toHaveLength(count);
  const ids = w.chain.builtDelegates.map((built) => built.id);
  expect(ids).toHaveLength(count);
  for (const id of ids) {
    expect(await w.chain.readDelegation(id)).toBeNull();
    expect(opsOf(w, id)).toStrictEqual(['add', 'put', 'remove', 'delete']);
  }
  expect(w.sink.entries.size).toBe(0);
  expect(w.live.size).toBe(0);
}

/** The value of a run that must have given one. */
export function valueOf<T>(result: UnderResult<T>): T {
  if (!result.ok) throw new Error(`the run failed with the code ${result.code}, and the test expected a value`);
  return result.value;
}
