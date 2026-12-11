// The log line of a call to a cloud system of use case 4 (cloud provisioning). Does each line of a cloud route say which decider the tenant has, and which verdict record and which approval the
// call named, as soon as the service read them and also on a refusal? And does a line of each other route keep exactly the members that it has today? The public file of use case 1 holds raw
// log lines, so a new member on a line of a route of today would change that file. Each test of a refusal has the accepted call beside it.
// The line of a tenant whose decider is Open Policy Agent has two members more. Its tests are in test/opa.test.ts.
import { describe, expect, it } from 'vitest';
import { DECIDERS, DEFAULT_DECIDER } from '../src/cloud.ts';
import { ROUTES } from '../src/routes.ts';
import { CLOUD_APPROVAL, WITH_ASSURER, assurerAgent, callWithToken, cloudBody, delegateTo, purchaseOrder, resourcesOf, scenario, tokenFor, verdictRecord } from './support/scenario.ts';
import type { HarnessOptions } from './support/harness.ts';
import type { Delegate, Scenario } from './support/scenario.ts';
import { MTLS_HOST, OPERATOR_TOKEN } from './support/world.ts';

const TENANT = 'run1';
const SYSTEMS = ['cloud-dev-compute', 'cloud-dev-database', 'cloud-prod-compute', 'cloud-prod-database'] as const;
type System = (typeof SYSTEMS)[number];
const DEV = 'cloud-dev-compute';
const PROD = 'cloud-prod-compute';
/** The members of a line of a route of today, in their order. */
const MEMBERS = ['at', 'tenant', 'route', 'method', 'path', 'host', 'credential', 'sub', 'act', 'delegation', 'decision', 'status', 'code', 'rule', 'token_status'];
const CLOUD_MEMBERS = ['decider', 'verdict_ref', 'approval'];
const REF = verdictRecord().escrow_ref;
const NAMED = CLOUD_APPROVAL.attestation;
/** A large machine, with the cost class that the price table of the tenant gives it. Two of them fill the quota of the class. */
const LARGE = { size: 'large', cost_class: 'high' };

type Line = Record<string, unknown>;
const last = (s: Scenario): Line => {
  const line = s.harness.logged().at(-1);
  if (line === undefined) throw new Error('the service wrote no line');
  return line;
};
/** The three members of a cloud line, or `null` for a line that has none of them. */
const cloudOf = (line: Line): unknown => (CLOUD_MEMBERS.some((name) => Object.hasOwn(line, name)) ? [line.decider, line.verdict_ref, line.approval] : null);
const answered = (reply: { status: number; json: Record<string, unknown> | null; text: string }, status: number, code: string | null) => {
  expect([reply.status, reply.json?.error ?? null], reply.text).toEqual([status, code]);
};

/** A tenant with an assurer, the agent with a delegation for the four cloud systems, the compute specialist below it, and an agent of the assurer whose verdict is `allow`. */
async function setup(options: HarnessOptions = {}) {
  const s = await scenario(TENANT, { organisations: WITH_ASSURER }, options);
  const agent = delegateTo(s, 'provisioning', SYSTEMS.map((system) => ['cloud.provision', system]));
  const compute = delegateTo(s, 'compute-provisioner', [['cloud.provision', DEV], ['cloud.provision', PROD]], { parent: agent.agent, parentDelegation: agent.delegation });
  s.harness.verdict = { ok: true, assurerDid: assurerAgent(s).did, verdict: 'allow', policySetSha256: '9e'.repeat(32) };
  const send = (who: Delegate, system: System, body: unknown) => callWithToken(s, who, system, 'POST', `/${system}/resources`, body);
  const prod = (over: Record<string, unknown> = {}, approval: typeof CLOUD_APPROVAL | null = CLOUD_APPROVAL, record: Record<string, unknown> | null = verdictRecord()) =>
    cloudBody(TENANT, { environment: 'prod', ...over }, approval, record);
  return { s, agent, compute, send, prod };
}

describe('the table of routes', () => {
  it('gives the cloud members to the line of each cloud route, and to the line of no other route', () => {
    expect(ROUTES.filter((route) => route.line === 'cloud').map((route) => route.id)).toEqual(SYSTEMS.map((system) => `POST /${system}/resources`));
    for (const route of ROUTES) if (route.line !== 'cloud') expect(route.line, route.id).toBeUndefined();
  });
  it('knows two deciders, the built-in one and Open Policy Agent, and a tenant that names none has the built-in one', () => {
    expect([...DECIDERS]).toEqual(['builtin', 'opa']);
    expect(DEFAULT_DECIDER).toBe('builtin');
  });
});

describe('the line of a cloud call that was allowed', () => {
  it('has the members of each line and three more, in this order: the decider, the verdict record and the approval that the call named', async () => {
    const { s, compute, send, prod } = await setup();
    answered(await send(compute, DEV, cloudBody(TENANT)), 201, null);
    expect(Object.keys(last(s))).toEqual([...MEMBERS, ...CLOUD_MEMBERS]);
    expect(cloudOf(last(s))).toEqual(['builtin', REF, null]);
    answered(await send(compute, PROD, prod({ request_id: 'req-2' })), 201, null);
    expect(cloudOf(last(s))).toEqual(['builtin', REF, NAMED]);
  });
  it('names the verdict record of this call: another record gives another reference', async () => {
    const { s, compute, send } = await setup();
    const other = `${'d4'.repeat(32)}#7`;
    answered(await send(compute, DEV, cloudBody(TENANT, {}, null, { ...verdictRecord(), escrow_ref: other })), 201, null);
    expect(cloudOf(last(s))).toEqual(['builtin', other, null]);
  });
  it('names the approval that came for a plan that needs none, also when the check refused it: the line says what the call named, and the resource says what was good', async () => {
    const { s, compute, send } = await setup();
    s.harness.answer = { ok: false, code: 'approval_expired', detail: 'x' };
    answered(await send(compute, DEV, cloudBody(TENANT, {}, CLOUD_APPROVAL)), 201, null);
    expect(cloudOf(last(s))).toEqual(['builtin', REF, NAMED]);
    expect((await resourcesOf(s)).map((resource) => resource.approval)).toEqual([null]);
    s.harness.answer = { ok: true };
    answered(await send(compute, DEV, cloudBody(TENANT, { request_id: 'req-2' }, CLOUD_APPROVAL)), 201, null);
    expect(cloudOf(last(s))).toEqual(['builtin', REF, NAMED]);
    expect((await resourcesOf(s)).map((resource) => resource.approval)).toEqual([null, CLOUD_APPROVAL]);
  });
});

describe('the line of a cloud call that was refused before its body was read', () => {
  it('has the decider and names no reference: no token, the token of the agent itself, the other host, and a tenant with no assurer', async () => {
    const { s, agent, compute, send } = await setup();
    const body = cloudBody(TENANT, {}, CLOUD_APPROVAL);
    answered(await s.harness.call({ method: 'POST', path: `/t/${TENANT}/${DEV}/resources`, body }), 401, 'token_invalid');
    expect(Object.keys(last(s))).toEqual([...MEMBERS, ...CLOUD_MEMBERS]);
    expect(cloudOf(last(s))).toEqual(['builtin', null, null]);
    answered(await send(agent, DEV, body), 403, 'chain_too_shallow');
    expect(cloudOf(last(s))).toEqual(['builtin', null, null]);
    const credential = await tokenFor(s, compute, DEV);
    const headers = await s.world.presented(credential, 'POST', `${s.harness.resource(TENANT, DEV)}/resources`);
    answered(await s.harness.call({ method: 'POST', path: `/t/${TENANT}/${DEV}/resources`, host: MTLS_HOST, headers, body }), 421, 'wrong_host');
    expect(cloudOf(last(s))).toEqual(['builtin', null, null]);

    expect((await s.harness.seed('run2')).status).toBe(201);
    const elsewhere = delegateTo(s, 'elsewhere', [['cloud.provision', DEV]], { tenant: 'run2' });
    const specialist = delegateTo(s, 'elsewhere-compute', [['cloud.provision', DEV]], { tenant: 'run2', parent: elsewhere.agent, parentDelegation: elsewhere.delegation });
    answered(await callWithToken(s, specialist, DEV, 'POST', `/${DEV}/resources`, cloudBody('run2', {}, CLOUD_APPROVAL), 'run2'), 404, 'not_found');
    expect(last(s).rule).toBe('tenant.no_assurer');
    expect(cloudOf(last(s))).toEqual(['builtin', null, null]);

    // The same body from the specialist of the tenant is taken, and its line names both references.
    answered(await send(compute, DEV, body), 201, null);
    expect(cloudOf(last(s))).toEqual(['builtin', REF, NAMED]);
  });
  it('names no reference of a body that is not a cloud request: a reference is in the line only when the whole body was read', async () => {
    const { s, compute, send } = await setup();
    const body = cloudBody(TENANT, {}, CLOUD_APPROVAL);
    answered(await send(compute, DEV, { ...body, salt: 'short' }), 400, 'bad_request');
    expect(cloudOf(last(s))).toEqual(['builtin', null, null]);
    answered(await send(compute, DEV, { ...body, approval: { ...CLOUD_APPROVAL, attestation: '<script>' } }), 400, 'bad_request');
    expect(cloudOf(last(s))).toEqual(['builtin', null, null]);
    expect(JSON.stringify(s.harness.logged())).not.toContain('<script>');
    // A document with no canonical form is no cloud request either: its line names no reference, as it has no digest.
    answered(await send(compute, DEV, cloudBody(TENANT, {}, CLOUD_APPROVAL, { ...verdictRecord(), receipt: { 7: 'x' } })), 400, 'bad_request');
    expect(last(s).rule).toBe('body.canonical');
    expect(cloudOf(last(s))).toEqual(['builtin', null, null]);
    answered(await send(compute, DEV, body), 201, null);
    expect(cloudOf(last(s))).toEqual(['builtin', REF, NAMED]);
  });
});

describe('the line of a cloud call that was refused after its body was read', () => {
  it('names what the call named, for each refusal: the verdict, the approval, the quota, a second call, and a check that did not run', async () => {
    const { s, compute, send, prod } = await setup();
    const good = s.harness.verdict;

    answered(await send(compute, PROD, prod({}, CLOUD_APPROVAL, null)), 403, 'verdict_missing');
    expect(cloudOf(last(s))).toEqual(['builtin', null, NAMED]);
    s.harness.verdict = { ok: false, code: 'verdict_wrong_plan', detail: 'x' };
    answered(await send(compute, PROD, prod()), 403, 'verdict_wrong_plan');
    expect(cloudOf(last(s))).toEqual(['builtin', REF, NAMED]);
    s.harness.verdict = 'throw';
    answered(await send(compute, PROD, prod({}, null)), 503, 'verdict_unavailable');
    expect(cloudOf(last(s))).toEqual(['builtin', REF, null]);
    s.harness.verdict = good;

    answered(await send(compute, PROD, prod({}, null)), 403, 'approval_not_found');
    expect(cloudOf(last(s))).toEqual(['builtin', REF, null]);
    s.harness.answer = { ok: false, code: 'approval_revoked', detail: 'x' };
    answered(await send(compute, PROD, prod()), 403, 'approval_revoked');
    expect(cloudOf(last(s))).toEqual(['builtin', REF, NAMED]);
    s.harness.answer = 'throw';
    answered(await send(compute, PROD, prod()), 503, 'approval_unavailable');
    expect(cloudOf(last(s))).toEqual(['builtin', REF, NAMED]);
    s.harness.answer = { ok: true };

    answered(await send(compute, PROD, prod({ size: 'huge' })), 403, 'plan_mismatch');
    expect(cloudOf(last(s))).toEqual(['builtin', REF, NAMED]);
    expect(await resourcesOf(s)).toEqual([]);

    // The accepted call, then the same request id again, then a quota that is full.
    answered(await send(compute, PROD, prod({ ...LARGE })), 201, null);
    expect(cloudOf(last(s))).toEqual(['builtin', REF, NAMED]);
    answered(await send(compute, PROD, prod({ ...LARGE })), 409, 'duplicate_request');
    expect(cloudOf(last(s))).toEqual(['builtin', REF, NAMED]);
    answered(await send(compute, PROD, prod({ ...LARGE, request_id: 'req-2' })), 201, null);
    answered(await send(compute, PROD, prod({ ...LARGE, request_id: 'req-3' })), 403, 'quota_exceeded');
    expect(cloudOf(last(s))).toEqual(['builtin', REF, NAMED]);
  });
  it('has the members for a call whose tenant was made again while it was checked, on stdout, and the new tenant has no line of it', async () => {
    const { s, compute, send, prod } = await setup();
    const hold = s.harness.holdApproval();
    const held = send(compute, PROD, prod());
    await hold.asked;
    expect((await s.harness.seed(TENANT, { organisations: WITH_ASSURER })).status).toBe(200);
    hold.release();
    answered(await held, 409, 'tenant_changed');
    const line = s.harness.logged().find((entry) => entry.code === 'tenant_changed');
    expect(line === undefined ? null : cloudOf(line)).toEqual(['builtin', REF, NAMED]);
    expect(((await s.harness.call({ path: `/t/${TENANT}/log` })).json as { lines: unknown[] }).lines).toEqual([]);
  });
});

describe('the two logs of a tenant', () => {
  it('show the three members in the public log and in the log of the operator, and the digest stays with the operator', async () => {
    const { s, agent, compute, send, prod } = await setup();
    answered(await send(compute, PROD, prod()), 201, null);
    answered(await send(agent, PROD, prod({ request_id: 'req-2' })), 403, 'chain_too_shallow');
    const expected = [['builtin', REF, NAMED], ['builtin', null, null]];
    const publicLog = (await s.harness.call({ path: `/t/${TENANT}/log` })).json as { lines: Line[] }; // the shape of the answer of GET /log
    expect(publicLog.lines.map(cloudOf)).toEqual(expected);
    expect(publicLog.lines.map((line) => Object.keys(line))).toEqual([[...MEMBERS, ...CLOUD_MEMBERS], [...MEMBERS, ...CLOUD_MEMBERS]]);
    const operator = (await s.harness.call({ path: `/admin/tenants/${TENANT}/log`, headers: { authorization: `Bearer ${OPERATOR_TOKEN}` } })).json as { lines: Line[] };
    expect(operator.lines.map(cloudOf)).toEqual(expected);
    expect(operator.lines.map((line) => Object.hasOwn(line, 'proposal_digest'))).toEqual([true, false]);
  });
});

describe('the line of a call that is no cloud call of a tenant', () => {
  it('keeps exactly the members of today: a write and a read with a token, a read with a certificate, the state, the log, a route that does not exist, and the operator', async () => {
    const { s } = await setup();
    const writer = delegateTo(s, 'reorder', [['po.write', 'po']]);
    answered(await callWithToken(s, writer, 'po', 'POST', '/po', purchaseOrder(TENANT, 'run1-1')), 201, null);
    expect(Object.keys(last(s))).toEqual(MEMBERS);
    const reader = delegateTo(s, 'reader', [['portal.catalogue.read', 'portal']]);
    answered(await callWithToken(s, reader, 'portal', 'GET', '/portal/catalogue'), 200, null);
    expect(Object.keys(last(s))).toEqual(MEMBERS);
    answered(await s.harness.call({ path: `/t/${TENANT}/policy/set`, host: MTLS_HOST, headers: { 'client-cert': await s.world.clientCert(assurerAgent(s, 'second-desk')) } }), 200, null);
    expect(Object.keys(last(s))).toEqual(MEMBERS);
    for (const path of [`/t/${TENANT}/state`, `/t/${TENANT}/log`, `/t/${TENANT}/cloud-dev-compute`, `/t/${TENANT}/cloud-test-compute/resources`]) {
      await s.harness.call({ path });
      expect(Object.keys(last(s)), path).toEqual(MEMBERS);
    }
    await s.harness.call({ path: `/admin/tenants/${TENANT}/log`, headers: { authorization: `Bearer ${OPERATOR_TOKEN}` } });
    expect(Object.keys(last(s))).toEqual(MEMBERS);
    const lines = ((await s.harness.call({ path: `/t/${TENANT}/log` })).json as { lines: Line[] }).lines;
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(Object.keys(line), String(line.route)).toEqual(MEMBERS);
  });
  it('has no cloud member for a cloud address with the wrong method, and for a cloud address of a tenant that does not exist: the decider is a fact of a tenant', async () => {
    const { s, compute, send } = await setup();
    answered(await s.harness.call({ path: `/t/${TENANT}/${DEV}/resources` }), 405, 'method_not_allowed');
    expect(cloudOf(last(s))).toBeNull();
    answered(await s.harness.call({ method: 'POST', path: `/t/nobody/${DEV}/resources`, body: cloudBody('nobody') }), 404, 'tenant_not_found');
    expect(Object.keys(last(s))).toEqual(MEMBERS);
    answered(await send(compute, DEV, cloudBody(TENANT)), 201, null);
    expect(cloudOf(last(s))).toEqual(['builtin', REF, null]);
  });
});
