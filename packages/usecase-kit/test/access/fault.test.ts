// packages/usecase-kit/test/access/fault.test.ts: the token of the fault `route_wrong_class`, against the stub gateway of id-kit. The gateway issues a token whose audience is one cloud system and
// whose grant covers another, and a cloud system that checks the token with the verifier of id-kit refuses the call: the grant does not cover its resource. Without the fault value nothing is sent.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createVerifier } from '@vsa/id-kit/verify';
import { readFaultSwitch } from '../../src/fault/index.ts';
import type { FaultSwitch } from '../../src/fault/index.ts';
import { RouteToken, callWithToken, requestSubagentToken, requestWrongClassToken, tokenTarget } from '../../src/access/index.ts';
import type { CallDeps, TokenTarget, WrongClassTokenRequest } from '../../src/access/index.ts';
import { BASES, FakeClock, claimsOf, erpTarget, expectTarget, gatewayWorld, startStub, viaStub, type StubServer } from './support.ts';

let stub: StubServer;
beforeAll(async () => {
  stub = await startStub();
});
afterAll(async () => {
  await stub.close();
});

const ON = readFaultSwitch('provisioning-agent', 'route_wrong_class');
const PLAN = { tenant: 'run1', request_id: 'req-1' };

/**
 * The world: the hirer delegated both cloud systems of the dev environment to the agent, and the agent delegated the compute system to its compute specialist. The plan is a database plan, so the
 * call goes to the database system.
 */
function world() {
  const w = gatewayWorld();
  const compute = expectTarget(tokenTarget(BASES, 'run1', 'cloud-dev-compute.resources'));
  const database = expectTarget(tokenTarget(BASES, 'run1', 'cloud-dev-database.resources'));
  const specialist = w.gateway.createAgent({ label: 'compute-provisioner', parent: w.agent });
  const root = w.gateway.delegate({ delegator: { principalKey: w.hirer }, delegate: w.agent, actions: ['cloud.provision'], resources: [compute.resource, database.resource], remaining: 1 });
  const child = w.gateway.delegate({ delegator: w.agent, delegate: specialist, parent: root, actions: ['cloud.provision'], resources: [compute.resource], remaining: 0 });
  const request = (over: Partial<WrongClassTokenRequest> = {}): WrongClassTokenRequest => ({
    fault: ON, audience: database, covered: compute,
    subagent: { did: specialist.did, authenticationKey: specialist.authentication.privateKey, delegationKey: specialist.delegation.privateKey }, subDelegation: child.id, ...over,
  });
  const tokenRequests = () => w.gateway.requests.filter((r) => r.path === '/token');
  const clock = new FakeClock(w.gateway.now());
  const deps: CallDeps = { fetch: viaStub(stub), clock, bases: BASES };
  const verifier = createVerifier({ baseUrl: w.gateway.baseUrl, fetch: w.gateway.fetch, now: w.gateway.now, maxActDepth: 2 });
  /** A cloud system: it checks the token for its own resource, as the mock service does. A grant that does not cover the call is 403 `not_covered`, and any other refusal of the token is 401. */
  const serve = (system: TokenTarget, rules: string[]): void => {
    stub.reply(async (call) => {
      const verified = await verifier.accessToken(
        { authorization: String(call.headers.authorization), dpop: String(call.headers.dpop), method: call.method, url: `${BASES.publicBase}${call.path}` },
        { audience: system.resource, require: { action: system.action, resource: system.resource } },
      );
      if (verified.ok) return { status: 201, body: JSON.stringify({ resource_id: 'res-1' }) };
      rules.push(verified.rule);
      const covered = verified.rule === 'delegation.action' || verified.rule === 'delegation.resource';
      return covered ? { status: 403, body: JSON.stringify({ error: 'not_covered', message: verified.rule }) } : { status: 401, body: JSON.stringify({ error: 'token_invalid', message: verified.rule }) };
    });
  };
  return { ...w, compute, database, specialist, root, child, request, tokenRequests, deps, serve };
}

const issuedTo = async (w: ReturnType<typeof world>, over: Partial<WrongClassTokenRequest> = {}): Promise<RouteToken> => {
  const result = await requestWrongClassToken({ client: w.client }, w.request(over));
  if (!result.ok) throw new Error(`no token: ${result.code}: ${result.detail}`);
  return result.value;
};

describe('the token of the fault route_wrong_class', () => {
  it('is issued by the gateway: the audience is the cloud system of the plan, and the grant is the cloud system of the specialist', async () => {
    const w = world();
    const seen: string[] = [];
    const client = { requestToken: async (request: Parameters<typeof w.client.requestToken>[0]) => { const answer = await w.client.requestToken(request); if (answer.ok) seen.push(answer.value.accessToken); return answer; } };
    const result = await requestWrongClassToken({ client }, w.request());
    expect(result.ok).toBe(true);
    expect(w.tokenRequests()).toHaveLength(1);
    const claims = claimsOf(seen[0]!);
    expect(claims.aud).toBe('https://mock.example/t/run1/cloud-dev-database');
    expect(claims.authorization_details).toMatchObject([{ identifier: w.child.id, actions: ['cloud.provision'], locations: ['https://mock.example/t/run1/cloud-dev-compute'] }]);
    expect(claims.act).toStrictEqual({ sub: w.specialist.did, act: { sub: w.agent.did } });
  });

  it('is a token of the route that the call goes to, for the subagent, and shows no token and no key', async () => {
    const w = world();
    const token = await issuedTo(w);
    expect(token).toBeInstanceOf(RouteToken);
    expect(JSON.parse(JSON.stringify(token))).toStrictEqual({ route: 'cloud-dev-database.resources', action: 'cloud.provision', resource: w.database.resource, holder: 'subagent', expiresAt: token.expiresAt });
    expect(String(token)).toBe('RouteToken(cloud-dev-database.resources, subagent)');
  });

  it('is refused by the cloud system of the plan with 403 not_covered, by the rule of the resource of the delegation', async () => {
    const w = world();
    const rules: string[] = [];
    stub.requests.length = 0;
    w.serve(w.database, rules);
    const result = await callWithToken(w.deps, await issuedTo(w), w.database, { document: { plan: PLAN } });
    expect(result).toMatchObject({ ok: false, code: 'refused_by_system', reason: 'not_covered', status: 403 });
    expect(rules).toStrictEqual(['delegation.resource']);
    expect(stub.requests).toHaveLength(1);
    expect(stub.requests[0]!.path).toBe('/t/run1/cloud-dev-database/resources');

    // The accepted twin: the usual token of the same specialist, for the cloud system of its own class, is taken by that system.
    const usual = await requestSubagentToken({ client: w.client }, { target: w.compute, subagent: w.request().subagent, subDelegation: w.child.id });
    if (!usual.ok) throw new Error(usual.detail);
    w.serve(w.compute, rules);
    expect(await callWithToken(w.deps, usual.value, w.compute, { document: { plan: PLAN } })).toMatchObject({ ok: true, status: 201 });
    expect(rules).toHaveLength(1);
  });

  it('is a token that the usual request cannot give: the gateway refuses a grant for the cloud system of the plan under the sub-delegation of the other class', async () => {
    const w = world();
    const usual = await requestSubagentToken({ client: w.client }, { target: w.database, subagent: w.request().subagent, subDelegation: w.child.id });
    expect(usual).toMatchObject({ ok: false, code: 'gateway_refused', gatewayError: 'invalid_authorization_details' });
  });
});

describe('without the fault value', () => {
  const HAND_MADE = Object.freeze({ kind: 'provisioning-agent', mode: 'route_wrong_class' });
  const cases: Array<[string, unknown]> = [
    ['the switch of a clean run', readFaultSwitch('provisioning-agent', '')],
    ['the switch of another fault of the kind', readFaultSwitch('provisioning-agent', 'swap_plan_after_approval')],
    ['the switch of another kind', readFaultSwitch('policy-desk', 'skip_approval_flag')],
    ['an object with the right members that readFaultSwitch did not make', HAND_MADE],
    ['a copy of the real switch', { ...ON }],
    ['the text of the value', 'route_wrong_class'],
    ['no switch', undefined],
  ];

  it.each(cases)('sends nothing and refuses for %s', async (_what, fault) => {
    const w = world();
    const result = await requestWrongClassToken({ client: w.client }, w.request({ fault: fault as FaultSwitch }));
    expect(result).toMatchObject({ ok: false, code: 'bad_request', status: 0 });
    expect(w.tokenRequests()).toHaveLength(0);
    // The accepted twin: the same request with the fault switch gets a token.
    expect((await requestWrongClassToken({ client: w.client }, w.request())).ok).toBe(true);
    expect(w.tokenRequests()).toHaveLength(1);
  });
});

describe('the targets of the fault', () => {
  it('must be two cloud systems: a route that is no cloud route, and one system for both, send nothing', async () => {
    const w = world();
    const erp = erpTarget(BASES, 'run1');
    for (const over of [{ audience: erp }, { covered: erp }, { audience: w.compute }, { covered: w.database }, { audience: { ...w.database, action: 'erp.stock.read' } }, { audience: { ...w.database, callers: 'agent' as const } }]) {
      expect(await requestWrongClassToken({ client: w.client }, w.request(over))).toMatchObject({ ok: false, code: 'bad_request' });
    }
    expect(w.tokenRequests()).toHaveLength(0);
  });

  it('gives the refusal of the gateway when the sub-delegation does not cover the system that the request names as covered', async () => {
    const w = world();
    const prod = expectTarget(tokenTarget(BASES, 'run1', 'cloud-prod-compute.resources'));
    const result = await requestWrongClassToken({ client: w.client }, w.request({ covered: prod }));
    expect(result).toMatchObject({ ok: false, code: 'gateway_refused', gatewayError: 'invalid_authorization_details' });
    expect(w.tokenRequests()).toHaveLength(1);
  });

  it('gives bad_request for a DID or a delegation of the wrong form, and sends nothing', async () => {
    const w = world();
    expect(await requestWrongClassToken({ client: w.client }, w.request({ subDelegation: 'dd' }))).toMatchObject({ ok: false, code: 'bad_request' });
    expect(await requestWrongClassToken({ client: w.client }, w.request({ subagent: { ...w.request().subagent, did: 'did:web:example.org' } }))).toMatchObject({ ok: false, code: 'bad_request' });
    expect(w.tokenRequests()).toHaveLength(0);
  });
});
