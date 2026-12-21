// The second decider of the cloud systems: Open Policy Agent, for a tenant that names `opa` (src/opa.ts, and the cloud handler of src/routes.ts). These tests give the service a stand-in
// on 127.0.0.1 that answers as the test says (test/support/opa.ts), so they test the adapter and not the policy: what the service sends, which answers it obeys, and that each other
// answer is 503 `decider_unavailable` and never the built-in decision. The policy of the repository is run by the real program, by hand (deploy/server/prove-mock-opa.mjs).
// Each refusal has the call that is accepted beside it, and no resource is made for a refusal.
import { describe, expect, it } from 'vitest';
import { CLOUD_CHECKS_TIMEOUT_MS } from '../src/app.ts';
import { DECIDER_CODES, STATUS_OF } from '../src/errors.ts';
import { MAX_ANSWER_CHARS, OPA_DECISION_PATH, OPA_TIMEOUT_MS, decideWithOpa, opaInput } from '../src/opa.ts';
import { devFacts, prodFacts } from './support/cloud-cases.ts';
import { FAKE_REVISION, FakeOpa } from './support/opa.ts';
import type { FakeAnswer } from './support/opa.ts';
import { CLOUD_APPROVAL, WITH_ASSURER, assurerAgent, callWithToken, cloudBody, delegateTo, purchaseOrder, resourcesOf, scenario, verdictRecord } from './support/scenario.ts';
import type { HarnessOptions } from './support/harness.ts';
import type { Delegate, Scenario } from './support/scenario.ts';
import { OPERATOR_TOKEN } from './support/world.ts';

const TENANT = 'run1';
const SYSTEMS = ['cloud-dev-compute', 'cloud-dev-database', 'cloud-prod-compute', 'cloud-prod-database'] as const;
type System = (typeof SYSTEMS)[number];
const DEV = 'cloud-dev-compute';
const PROD = 'cloud-prod-compute';
/** The members of a line of each route, in their order, and the members that a cloud line of an `opa` tenant has after them. */
const MEMBERS = ['at', 'tenant', 'route', 'method', 'path', 'host', 'credential', 'sub', 'act', 'delegation', 'decision', 'status', 'code', 'rule', 'token_status'];
const BUILTIN_MEMBERS = ['decider', 'verdict_ref', 'approval'];
const OPA_MEMBERS = [...BUILTIN_MEMBERS, 'decision_id', 'policy_revision'];
const REF = verdictRecord().escrow_ref;
const LARGE = { size: 'large', cost_class: 'high' };
const PASS: FakeAnswer = { result: { allow: true } };
const refusing = (code: string): FakeAnswer => ({ result: { allow: false, code } });

type Line = Record<string, unknown>;
type Answered = { status: number; json: Record<string, unknown> | null; text: string };
const answered = (reply: Answered, status: number, code: string | null) => {
  expect([reply.status, reply.json?.error ?? null], reply.text).toEqual([status, code]);
};
const last = (s: Scenario): Line => {
  const line = s.harness.logged().at(-1);
  if (line === undefined) throw new Error('the service wrote no line');
  return line;
};
const clientOf = (fake: FakeOpa) => ({ url: fake.url, fetch: globalThis.fetch });
const wait = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * A service that has the address of the stand-in, and a tenant with an assurer whose decider is `opa` (or the decider of `extra`): the agent with a delegation for the four cloud systems,
 * the compute specialist below it, and an agent of the assurer whose verdict is `allow`. The stand-in passes each call until the test says another answer.
 */
async function setup(options: HarnessOptions = {}, extra: Record<string, unknown> = { decider: 'opa' }) {
  const fake = await FakeOpa.start();
  const s = await scenario(TENANT, { organisations: WITH_ASSURER, ...extra }, { opa: clientOf(fake), ...options });
  const agent = delegateTo(s, 'provisioning', SYSTEMS.map((system) => ['cloud.provision', system]));
  const compute = delegateTo(s, 'compute-provisioner', [['cloud.provision', DEV], ['cloud.provision', PROD]], { parent: agent.agent, parentDelegation: agent.delegation });
  const good = { ok: true, assurerDid: assurerAgent(s).did, verdict: 'allow', policySetSha256: '9e'.repeat(32) } as const;
  s.harness.verdict = good;
  const send = (who: Delegate, system: System, body: unknown) => callWithToken(s, who, system, 'POST', `/${system}/resources`, body);
  const prod = (over: Record<string, unknown> = {}, approval: typeof CLOUD_APPROVAL | null = CLOUD_APPROVAL, record: Record<string, unknown> | null = verdictRecord()) =>
    cloudBody(TENANT, { environment: 'prod', ...over }, approval, record);
  return { fake, s, agent, compute, good, send, prod };
}

describe('the decider of a tenant, in the request that makes it', () => {
  it('is the built-in one for a request that names none, and no answer of that tenant has the member: Open Policy Agent is never asked for it', async () => {
    const { fake, s, compute, send } = await setup({}, {});
    const again = await s.harness.seed('run2', { organisations: WITH_ASSURER });
    expect(again.status, again.text).toBe(201);
    expect(Object.hasOwn(again.json ?? {}, 'decider')).toBe(false);
    expect(Object.hasOwn((await s.harness.call({ path: '/t/run2/state' })).json ?? {}, 'decider')).toBe(false);
    // The stand-in would refuse: the built-in decision passes the call, and the stand-in is not asked.
    fake.answer = refusing('plan_mismatch');
    answered(await send(compute, DEV, cloudBody(TENANT)), 201, null);
    expect(Object.keys(last(s))).toEqual([...MEMBERS, ...BUILTIN_MEMBERS]);
    expect(last(s).decider).toBe('builtin');
    expect(fake.asked).toHaveLength(0);
  });
  it.each(['builtin', 'opa'] as const)('is %s for a request that names it, and the answer and the state of the tenant show it after the organisations', async (decider) => {
    const { s } = await setup({}, {});
    const made = await s.harness.seed('run2', { organisations: WITH_ASSURER, decider });
    expect(made.status, made.text).toBe(201);
    expect(made.json?.decider).toBe(decider);
    expect(Object.keys(made.json ?? {})).toEqual(['tenant', 'created', 'organisations', 'decider', 'base', 'resources', 'audiences', 'counts']);
    const state = (await s.harness.call({ path: '/t/run2/state' })).json ?? {};
    expect(state.decider).toBe(decider);
    expect(Object.keys(state).slice(0, 4)).toEqual(['tenant', 'organisations', 'decider', 'seeded_at']);
  });
  it.each([['another name', 'rego'], ['the name in capitals', 'OPA'], ['a number', 7], ['null', null], ['a list', ['opa']], ['an empty text', '']])('refuses %s with 400, and makes no tenant', async (_name, decider) => {
    const { s } = await setup({}, {});
    const reply = await s.harness.seed('run2', { organisations: WITH_ASSURER, decider });
    answered(reply, 400, 'bad_request');
    expect(reply.json?.message).toContain('body.decider');
    expect((await s.harness.call({ path: '/t/run2/state' })).status).toBe(404);
    expect((await s.harness.seed('run2', { organisations: WITH_ASSURER, decider: 'opa' })).status).toBe(201);
  });
  it('refuses a tenant that names opa at a service with no address of Open Policy Agent: 409 decider_not_configured, and the tenant is not made with the built-in decider', async () => {
    const s = await scenario(TENANT, { organisations: WITH_ASSURER });
    const reply = await s.harness.seed('run2', { organisations: WITH_ASSURER, decider: 'opa' });
    answered(reply, 409, 'decider_not_configured');
    expect(last(s)).toMatchObject({ route: 'POST /admin/tenants', tenant: 'run2', decision: 'refused', rule: 'tenants.decider_not_configured' });
    expect(reply.json?.message).toContain('MOCK_OPA_URL');
    expect((await s.harness.call({ path: '/t/run2/state' })).status).toBe(404);
    // The same service makes the tenant with the built-in decider, named or not, and a service with an address makes the tenant that names opa.
    expect((await s.harness.seed('run2', { organisations: WITH_ASSURER, decider: 'builtin' })).status).toBe(201);
    expect((await s.harness.seed('run3', { organisations: WITH_ASSURER })).status).toBe(201);
    const withAddress = await setup({}, {});
    expect((await withAddress.s.harness.seed('run2', { organisations: WITH_ASSURER, decider: 'opa' })).status).toBe(201);
  });
  it('refuses a reset of a tenant that names opa at a service with no address, and the tenant keeps its built-in decider', async () => {
    const s = await scenario(TENANT, { organisations: WITH_ASSURER });
    answered(await s.harness.seed(TENANT, { organisations: WITH_ASSURER, decider: 'opa' }), 409, 'decider_not_configured');
    expect(Object.hasOwn((await s.harness.call({ path: `/t/${TENANT}/state` })).json ?? {}, 'decider')).toBe(false);
    expect((await s.harness.seed(TENANT, { organisations: WITH_ASSURER })).status).toBe(200);
  });
});

describe('a reset of a tenant', () => {
  it('keeps the decider opa: a reset that names builtin, and a reset that names none, is 409 tenant_decider_mismatch, and the tenant is as it was', async () => {
    const { s, compute, send } = await setup();
    answered(await send(compute, DEV, cloudBody(TENANT)), 201, null);
    for (const extra of [{ decider: 'builtin' }, {}]) {
      const reply = await s.harness.seed(TENANT, { organisations: WITH_ASSURER, ...extra });
      answered(reply, 409, 'tenant_decider_mismatch');
      expect(last(s)).toMatchObject({ route: 'POST /admin/tenants', decision: 'refused', rule: 'tenants.reset_decider' });
      expect(reply.json?.message).toContain('the tenant has the decider opa');
    }
    expect(await resourcesOf(s)).toHaveLength(1);
    expect((await s.harness.call({ path: `/t/${TENANT}/state` })).json?.decider).toBe('opa');
    // The reset that names the decider of the tenant is taken: the tenant is made again, with the same decider.
    const reset = await s.harness.seed(TENANT, { organisations: WITH_ASSURER, decider: 'opa' });
    expect([reset.status, reset.json?.created, reset.json?.decider]).toEqual([200, false, 'opa']);
    expect(await resourcesOf(s)).toEqual([]);
    answered(await send(compute, DEV, cloudBody(TENANT)), 201, null);
    expect(last(s).decider).toBe('opa');
  });
  it('keeps the built-in decider: a reset that names opa is 409 tenant_decider_mismatch, and a reset that names builtin or none is taken', async () => {
    const { fake, s, compute, send } = await setup({}, {});
    answered(await send(compute, DEV, cloudBody(TENANT)), 201, null);
    answered(await s.harness.seed(TENANT, { organisations: WITH_ASSURER, decider: 'opa' }), 409, 'tenant_decider_mismatch');
    expect(last(s).rule).toBe('tenants.reset_decider');
    expect(await resourcesOf(s)).toHaveLength(1);
    expect((await s.harness.seed(TENANT, { organisations: WITH_ASSURER })).status).toBe(200);
    expect((await s.harness.seed(TENANT, { organisations: WITH_ASSURER, decider: 'builtin' })).status).toBe(200);
    answered(await send(compute, DEV, cloudBody(TENANT)), 201, null);
    expect(last(s).decider).toBe('builtin');
    expect(fake.asked).toHaveLength(0);
  });
  it('checks the owner before the decider, and a reset by the owner that names another decider is refused too', async () => {
    const { s } = await setup({}, {});
    const owner = { use_case: 'cloud-provisioning', run: 'test-run' };
    expect((await s.harness.seed('owned', { organisations: WITH_ASSURER, decider: 'opa', operation: 'create', owner })).status).toBe(201);
    answered(await s.harness.seed('owned', { organisations: WITH_ASSURER, decider: 'builtin', operation: 'reset', owner: { ...owner, run: 'another-run' } }), 409, 'tenant_owner_mismatch');
    answered(await s.harness.seed('owned', { organisations: WITH_ASSURER, decider: 'builtin', operation: 'reset', owner }), 409, 'tenant_decider_mismatch');
    answered(await s.harness.seed('owned', { organisations: WITH_ASSURER, operation: 'reset', owner }), 409, 'tenant_decider_mismatch');
    expect((await s.harness.seed('owned', { organisations: WITH_ASSURER, decider: 'opa', operation: 'reset', owner })).status).toBe(200);
  });
});

describe('what the service sends to Open Policy Agent', () => {
  it('is one POST to the decision of the policy with provenance=true and the facts of the call as the input, and nothing else', async () => {
    const { fake, s, compute, send, prod } = await setup();
    answered(await send(compute, PROD, prod({ ...LARGE })), 201, null);
    expect(fake.asked).toHaveLength(1);
    const request = fake.asked[0]!;
    expect([request.method, request.url, request.contentType]).toEqual(['POST', '/v1/data/cloud/decision?provenance=true', 'application/json']);
    expect(OPA_DECISION_PATH).toBe('/v1/data/cloud/decision');
    expect(request.body).toStrictEqual({
      input: {
        address: { environment: 'prod', class: 'compute' },
        plan: { template: 'vm-general', size: 'large', class: 'compute', environment: 'prod', cost_class: 'high' },
        priced: { class: 'compute', units: 4, cost_class: 'high' },
        verdict: { state: 'good', verdict: 'allow' },
        approval: { state: 'good' },
        quota: { units: 8, used: 0 },
      },
    });
    // No credential of the caller goes on: Open Policy Agent writes each input into its decision log.
    for (const name of ['authorization', 'dpop', 'cookie', 'client-cert']) expect(request.headers).not.toContain(name);
    const sent = JSON.stringify(request);
    for (const secret of [OPERATOR_TOKEN, CLOUD_APPROVAL.attestation, String(REF), 'f6'.repeat(32), TENANT, compute.agent.did]) expect(sent).not.toContain(secret);
    expect(await resourcesOf(s)).toHaveLength(1);
  });
  it('says what each source gave, and never the words of a check: no record, a record and an approval that a check refused, and the quota of now', async () => {
    const { fake, s, compute, send, prod } = await setup();
    fake.answer = refusing('verdict_missing');
    answered(await send(compute, DEV, cloudBody(TENANT, {}, null, null)), 403, 'verdict_missing');
    expect(fake.inputs[0]).toMatchObject({ verdict: { state: 'missing' }, approval: { state: 'missing' }, quota: { units: 8, used: 0 } });
    s.harness.verdict = { ok: false, code: 'verdict_wrong_plan', detail: 'the words of the verdict check' };
    s.harness.answer = { ok: false, code: 'approval_expired', detail: 'the words of the approval check' };
    fake.answer = refusing('verdict_wrong_plan');
    answered(await send(compute, PROD, prod({ request_id: 'req-2' })), 403, 'verdict_wrong_plan');
    expect((fake.inputs[1] as Line).verdict).toStrictEqual({ state: 'refused', code: 'verdict_wrong_plan' });
    expect((fake.inputs[1] as Line).approval).toStrictEqual({ state: 'refused', code: 'approval_expired' });
    expect(JSON.stringify(fake.asked)).not.toContain('the words of');
    // A size that the catalogue does not have is a fact too: the input says that the price table has no line.
    answered(await send(compute, DEV, cloudBody(TENANT, { request_id: 'req-3', size: 'huge' })), 403, 'verdict_wrong_plan');
    expect((fake.inputs[2] as Line).priced).toBeNull();
  });
  it('gives the input of the adapter each member by name: a fact with a member more does not reach Open Policy Agent', () => {
    const facts = prodFacts({ verdict: { state: 'refused', code: 'verdict_invalid', detail: 'the words of the check' }, approval: { state: 'refused', code: 'approval_revoked', detail: 'the words of the check' } });
    const more = { ...facts, token: 'a token', address: { ...facts.address, token: 'a token' }, plan: { ...facts.plan, request_id: 'req-1', tenant: TENANT } };
    expect(opaInput(more)).toStrictEqual({
      address: { environment: 'prod', class: 'compute' }, plan: { template: 'vm-general', size: 'small', class: 'compute', environment: 'prod', cost_class: 'low' },
      priced: { class: 'compute', units: 1, cost_class: 'low' }, verdict: { state: 'refused', code: 'verdict_invalid' }, approval: { state: 'refused', code: 'approval_revoked' }, quota: { units: 8, used: 0 },
    });
  });
});

describe('an answer of Open Policy Agent that the service obeys', () => {
  it('a pass makes the resource, also for a call that the built-in decision would refuse: production with no approval', async () => {
    const { fake, s, compute, send, prod } = await setup();
    answered(await send(compute, PROD, prod({}, null)), 201, null);
    expect(fake.inputs[0]).toMatchObject({ address: { environment: 'prod' }, approval: { state: 'missing' } });
    expect((await resourcesOf(s)).map((resource) => [resource.system, resource.approval])).toEqual([[PROD, null]]);
    // The same call of a tenant with the built-in decider is refused: the decider of the tenant decides, and no other.
    const builtin = await setup({}, {});
    answered(await builtin.send(builtin.compute, PROD, builtin.prod({}, null)), 403, 'approval_not_found');
  });
  it.each(DECIDER_CODES)('a refusal with the code %s refuses the call with that code and its status, for a call that the built-in decision would pass, and nothing is made', async (code) => {
    const { fake, s, compute, send } = await setup();
    fake.answer = refusing(code);
    const reply = await send(compute, DEV, cloudBody(TENANT));
    answered(reply, STATUS_OF[code], code);
    expect(reply.status).toBe(403);
    expect(last(s)).toMatchObject({ decision: 'refused', code, rule: `policy.${code}` });
    expect(reply.json?.message).toBe(`the policy of the cloud systems of this tenant refused the call: ${code}`);
    expect(await resourcesOf(s)).toEqual([]);
    fake.answer = PASS;
    answered(await send(compute, DEV, cloudBody(TENANT)), 201, null);
  });
  it('a refusal with the code of a check that refused has the words of that check', async () => {
    const { fake, s, compute, good, send, prod } = await setup();
    fake.answer = (input) => {
      const { verdict, approval } = input as { verdict: { state: string; code?: string }; approval: { state: string; code?: string } };
      return verdict.state === 'refused' ? refusing(verdict.code ?? '') : approval.state === 'refused' ? refusing(approval.code ?? '') : PASS;
    };
    s.harness.verdict = { ok: false, code: 'verdict_wrong_assurer', detail: 'the words of the verdict check' };
    const badRecord = await send(compute, PROD, prod());
    answered(badRecord, 403, 'verdict_wrong_assurer');
    expect(badRecord.json?.message).toBe('the words of the verdict check');
    s.harness.verdict = good;
    s.harness.answer = { ok: false, code: 'approval_revoked', detail: 'the words of the approval check' };
    const badApproval = await send(compute, PROD, prod());
    answered(badApproval, 403, 'approval_revoked');
    expect(badApproval.json?.message).toBe('the words of the approval check');
    expect(last(s).rule).toBe('policy.approval_revoked');
    s.harness.answer = { ok: true };
    answered(await send(compute, PROD, prod()), 201, null);
  });
});

/** Each answer that is no decision. The stand-in gives it for the query of the service, and the rule of the refusal says what was wrong. */
const NOT_A_DECISION: ReadonlyArray<readonly [string, (fake: FakeOpa) => FakeAnswer, string]> = [
  ['a connection that is closed with no answer', () => 'hang-up', 'decider.failed'],
  ['a redirect, which is not followed', (fake) => ({ status: 307, body: '', headers: { location: `${fake.url}/v1/data/cloud/other` } }), 'decider.failed'],
  ['the status 500', () => ({ status: 500, body: '{"code":"internal_error","message":"x"}' }), 'decider.status'],
  ['the status 404', () => ({ status: 404, body: '{}' }), 'decider.status'],
  ['the status 400 for an input that it did not take', () => ({ status: 400, body: '{"code":"invalid_parameter"}' }), 'decider.status'],
  ['the status 201 with a pass', (fake) => ({ ...fake.decision({ allow: true }), status: 201 }), 'decider.status'],
  ['a body that is not JSON', () => ({ status: 200, body: 'allow' }), 'decider.bad_answer'],
  ['an empty body', () => ({ status: 200, body: '' }), 'decider.bad_answer'],
  ['a list in the place of the object', (fake) => ({ status: 200, body: `[${fake.decision({ allow: true }).body}]` }), 'decider.bad_answer'],
  ['an answer of more characters than a decision has', (fake) => ({ status: 200, body: fake.decision({ allow: true }).body.replace('{', `{"more":"${'x'.repeat(20_000)}",`) }), 'decider.bad_answer'],
  ['200 with no result: the policy has no decision for the call', () => ({ status: 200, body: JSON.stringify({ decision_id: 'decision-0001', provenance: { bundles: { '/policy': { revision: FAKE_REVISION } } } }) }), 'decider.no_result'],
  ['200 with an empty object', () => ({ status: 200, body: '{}' }), 'decider.no_result'],
  ['a pass with no decision id: the decision log is not on', () => ({ status: 200, body: JSON.stringify({ provenance: { bundles: { '/policy': { revision: FAKE_REVISION } } }, result: { allow: true } }) }), 'decider.no_decision_id'],
  ['a pass whose decision id is not an id', () => ({ status: 200, body: JSON.stringify({ decision_id: 'an id\nwith a line', provenance: { bundles: { '/policy': { revision: FAKE_REVISION } } }, result: { allow: true } }) }), 'decider.no_decision_id'],
  ['a pass with no provenance: the revision of the policy is not known', () => ({ status: 200, body: JSON.stringify({ decision_id: 'decision-0001', result: { allow: true } }) }), 'decider.no_revision'],
  ['a pass of a program with no bundle', () => ({ status: 200, body: JSON.stringify({ decision_id: 'decision-0001', provenance: { version: '0.0.0', bundles: {} }, result: { allow: true } }) }), 'decider.no_revision'],
  ['a pass of a program with two bundles', () => ({ status: 200, body: JSON.stringify({ decision_id: 'decision-0001', provenance: { bundles: { '/policy': { revision: FAKE_REVISION }, '/other': { revision: FAKE_REVISION } } }, result: { allow: true } }) }), 'decider.no_revision'],
  ['a pass of a bundle whose revision is not a SHA-256', () => ({ status: 200, body: JSON.stringify({ decision_id: 'decision-0001', provenance: { bundles: { '/policy': { revision: 'v1' } } }, result: { allow: true } }) }), 'decider.no_revision'],
  ['a pass of a bundle with no revision', () => ({ status: 200, body: JSON.stringify({ decision_id: 'decision-0001', provenance: { bundles: { '/policy': {} } }, result: { allow: true } }) }), 'decider.no_revision'],
  ['the result true, with no object', () => ({ result: true }), 'decider.bad_answer'],
  ['the result null', () => ({ result: null }), 'decider.bad_answer'],
  ['an empty result', () => ({ result: {} }), 'decider.bad_answer'],
  ['a list of results', () => ({ result: [{ allow: true }] }), 'decider.bad_answer'],
  ['allow as the text "true"', () => ({ result: { allow: 'true' } }), 'decider.bad_answer'],
  ['allow as the number 1', () => ({ result: { allow: 1 } }), 'decider.bad_answer'],
  ['a pass with a member more', () => ({ result: { allow: true, code: 'quota_exceeded' } }), 'decider.bad_answer'],
  ['a refusal with no code', () => ({ result: { allow: false } }), 'decider.bad_answer'],
  ['a refusal with a code that is not in the list', () => ({ result: { allow: false, code: 'not_allowed' } }), 'decider.bad_answer'],
  ['a refusal with a code of the service that is no code of a decider', () => ({ result: { allow: false, code: 'decider_unavailable' } }), 'decider.bad_answer'],
  ['a refusal with a list of codes', () => ({ result: { allow: false, code: ['quota_exceeded'] } }), 'decider.bad_answer'],
  ['a refusal with a member more', () => ({ result: { allow: false, code: 'quota_exceeded', reason: 'x' } }), 'decider.bad_answer'],
  ['a result with the code and no allow', () => ({ result: { code: 'quota_exceeded', reason: 'x' } }), 'decider.bad_answer'],
];

describe('an answer of Open Policy Agent that is no decision', () => {
  it.each(NOT_A_DECISION)('%s is 503 decider_unavailable: the call is not passed, it does not go to the built-in decision, and nothing is made', async (_name, answer, rule) => {
    const { fake, s, compute, send } = await setup();
    fake.answer = answer(fake);
    // The built-in decision would pass this call.
    const reply = await send(compute, DEV, cloudBody(TENANT));
    answered(reply, 503, 'decider_unavailable');
    expect(last(s)).toMatchObject({ decision: 'refused', code: 'decider_unavailable', rule, decider: 'opa', decision_id: null, policy_revision: null });
    expect(fake.asked).toHaveLength(1);
    expect(await resourcesOf(s)).toEqual([]);
    // The built-in decision would refuse this one. It is 503 too: the service did not ask the built-in decision in the place of Open Policy Agent.
    answered(await send(compute, DEV, cloudBody(TENANT, { request_id: 'req-2' }, null, null)), 503, 'decider_unavailable');
    expect(last(s).rule).toBe(rule);
    fake.answer = PASS;
    answered(await send(compute, DEV, cloudBody(TENANT)), 201, null);
  });
  it('an address where nothing listens is 503 decider_unavailable with the rule decider.failed, and the call passes when Open Policy Agent is there', async () => {
    const { fake, s, compute, send } = await setup();
    const gone = await FakeOpa.start();
    const other = await scenario('run2', { organisations: WITH_ASSURER, decider: 'opa' }, { opa: clientOf(gone) });
    await gone.stop();
    other.harness.verdict = s.harness.verdict;
    const agent = delegateTo(other, 'provisioning', [['cloud.provision', DEV]]);
    const specialist = delegateTo(other, 'compute-provisioner', [['cloud.provision', DEV]], { parent: agent.agent, parentDelegation: agent.delegation });
    answered(await callWithToken(other, specialist, DEV, 'POST', `/${DEV}/resources`, cloudBody('run2')), 503, 'decider_unavailable');
    expect(last(other)).toMatchObject({ rule: 'decider.failed', decision_id: null, policy_revision: null });
    expect(await resourcesOf(other)).toEqual([]);
    answered(await send(compute, DEV, cloudBody(TENANT)), 201, null);
    expect(fake.asked).toHaveLength(1);
  });
  it('a pass for a call with no verdict record that is good, or with a size that the price table does not have, makes nothing: 503 decider_unavailable', async () => {
    const { fake, s, compute, send } = await setup();
    answered(await send(compute, DEV, cloudBody(TENANT, { size: 'huge' })), 503, 'decider_unavailable');
    expect(last(s).rule).toBe('decider.pass_without_facts');
    s.harness.verdict = { ok: false, code: 'verdict_invalid', detail: 'x' };
    answered(await send(compute, DEV, cloudBody(TENANT)), 503, 'decider_unavailable');
    expect(last(s).rule).toBe('decider.pass_without_facts');
    // The line names the decision that the service could not obey.
    expect(last(s)).toMatchObject({ decision_id: fake.decisions.at(-1), policy_revision: FAKE_REVISION });
    expect(await resourcesOf(s)).toEqual([]);
  });
  it('a pass beyond the quota makes no resource: the write holds the quota for each decider, with the rule of the write', async () => {
    const { fake, s, compute, send } = await setup({}, { decider: 'opa', seed: { cloud_quotas: [{ class: 'compute', units: 1 }, { class: 'database', units: 1 }] } });
    answered(await send(compute, DEV, cloudBody(TENANT)), 201, null);
    answered(await send(compute, DEV, cloudBody(TENANT, { request_id: 'req-2' })), 403, 'quota_exceeded');
    // The line names the pass of the policy that the write refused.
    expect(last(s)).toMatchObject({ rule: 'quota.exceeded', decision_id: fake.decisions[1], policy_revision: FAKE_REVISION });
    expect(fake.inputs[1]).toMatchObject({ quota: { units: 1, used: 1 } });
    expect(await resourcesOf(s)).toHaveLength(1);
    // A policy that counts the quota refuses the same call itself, and the rule of the line says so.
    fake.answer = refusing('quota_exceeded');
    answered(await send(compute, DEV, cloudBody(TENANT, { request_id: 'req-3' })), 403, 'quota_exceeded');
    expect(last(s).rule).toBe('policy.quota_exceeded');
  });
  it('a tenant with the built-in decider at the same service is served while Open Policy Agent gives no decision', async () => {
    const { fake, s, compute, send } = await setup();
    fake.answer = { status: 500, body: '' };
    answered(await send(compute, DEV, cloudBody(TENANT)), 503, 'decider_unavailable');
    expect((await s.harness.seed('run2', { organisations: WITH_ASSURER })).status).toBe(201);
    const agent = delegateTo(s, 'provisioning-2', [['cloud.provision', DEV]], { tenant: 'run2' });
    const specialist = delegateTo(s, 'compute-2', [['cloud.provision', DEV]], { tenant: 'run2', parent: agent.agent, parentDelegation: agent.delegation });
    answered(await callWithToken(s, specialist, DEV, 'POST', `/${DEV}/resources`, cloudBody('run2'), 'run2'), 201, null);
    expect(fake.asked).toHaveLength(1);
  });
});

describe('a call that is refused before the decision', () => {
  it('does not ask Open Policy Agent when a source cannot be read: the verdict check, the gateway, the approval check', async () => {
    const { fake, s, compute, good, send, prod } = await setup();
    s.harness.verdict = 'throw';
    answered(await send(compute, DEV, cloudBody(TENANT)), 503, 'verdict_unavailable');
    s.harness.verdict = 'garbage';
    answered(await send(compute, DEV, cloudBody(TENANT)), 503, 'verdict_unavailable');
    s.harness.verdict = good;
    s.world.gateway.fault(`/1.0/identifiers/${good.assurerDid}`, 'network');
    answered(await send(compute, DEV, cloudBody(TENANT)), 503, 'gateway_unavailable');
    s.world.gateway.fault(`/1.0/identifiers/${good.assurerDid}`, null);
    s.harness.answer = 'throw';
    answered(await send(compute, PROD, prod()), 503, 'approval_unavailable');
    expect(last(s)).toMatchObject({ decider: 'opa', decision_id: null, policy_revision: null });
    // An approval that cannot be checked ends the call also for a plan that needs none: the input never says that a fact is not known.
    answered(await send(compute, DEV, cloudBody(TENANT, {}, CLOUD_APPROVAL)), 503, 'approval_unavailable');
    expect(fake.asked).toHaveLength(0);
    expect(await resourcesOf(s)).toEqual([]);
    s.harness.answer = { ok: true };
    answered(await send(compute, PROD, prod()), 201, null);
    expect(fake.asked).toHaveLength(1);
  });
  it('does not ask it for a call that the verifier, the need of the route or the body refuses, and for a second call for a request id', async () => {
    const { fake, s, agent, compute, send } = await setup();
    answered(await s.harness.call({ method: 'POST', path: `/t/${TENANT}/${DEV}/resources`, body: cloudBody(TENANT) }), 401, 'token_invalid');
    answered(await send(agent, DEV, cloudBody(TENANT)), 403, 'chain_too_shallow');
    answered(await send(compute, DEV, { ...cloudBody(TENANT), salt: 'short' }), 400, 'bad_request');
    expect(fake.asked).toHaveLength(0);
    for (const line of s.harness.logged().slice(-3)) expect([line.decider, line.decision_id, line.policy_revision]).toEqual(['opa', null, null]);
    answered(await send(compute, DEV, cloudBody(TENANT)), 201, null);
    answered(await send(compute, DEV, cloudBody(TENANT)), 409, 'duplicate_request');
    expect(last(s)).toMatchObject({ rule: 'cloud.duplicate', decision_id: null, policy_revision: null });
    expect(fake.asked).toHaveLength(1);
  });
});

describe('the time that Open Policy Agent has', () => {
  it('is 5 seconds at the most, inside the time limit of a cloud call', () => {
    expect(OPA_TIMEOUT_MS).toBe(5_000);
    expect(OPA_TIMEOUT_MS).toBeLessThan(CLOUD_CHECKS_TIMEOUT_MS);
  });
  it('an answer that does not come in that time is 503 decider_unavailable with the rule decider.timeout, and a late answer makes nothing', async () => {
    const { fake, s, compute, send } = await setup({ opaTimeoutMs: 100 });
    fake.delayMs = 400;
    const startedAt = performance.now();
    const late = await send(compute, DEV, cloudBody(TENANT));
    expect(performance.now() - startedAt).toBeLessThan(350);
    answered(late, 503, 'decider_unavailable');
    expect(last(s)).toMatchObject({ rule: 'decider.timeout', decision_id: null, policy_revision: null });
    expect(late.json?.message).toBe('Open Policy Agent did not answer in 100 ms');
    await wait(450);
    expect(await resourcesOf(s)).toEqual([]);
    fake.delayMs = 0;
    answered(await send(compute, DEV, cloudBody(TENANT)), 201, null);
  });
  it('a decider that never answers does not hold the call longer', async () => {
    const { fake, s, compute, send } = await setup({ opaTimeoutMs: 100 });
    fake.answer = 'never';
    answered(await send(compute, DEV, cloudBody(TENANT)), 503, 'decider_unavailable');
    expect(last(s).rule).toBe('decider.timeout');
    expect(await resourcesOf(s)).toEqual([]);
  });
  it('is what the checks of the call left of the one time limit: checks and a decider that each answer inside the limit are refused when together they do not', async () => {
    const { fake, s, compute, send } = await setup({ cloudChecksTimeoutMs: 500 });
    s.harness.verdictDelayMs = 300;
    fake.delayMs = 400;
    const late = await send(compute, DEV, cloudBody(TENANT));
    answered(late, 503, 'decider_unavailable');
    expect(last(s).rule).toBe('decider.timeout');
    expect(late.json?.message).toBe('Open Policy Agent did not answer inside the time limit of a cloud call: its verdict check, the read of the agent of its verdict record, its approval check and the answer of its decider have 500 ms together');
    expect(fake.asked).toHaveLength(1);
    expect(await resourcesOf(s)).toEqual([]);
    // The same checks with a decider that answers at once are inside the limit.
    fake.delayMs = 0;
    answered(await send(compute, DEV, cloudBody(TENANT)), 201, null);
  });
  it('is not asked when no time is left, and the call is refused at once', async () => {
    const spent = await setup({ cloudChecksTimeoutMs: 0 });
    // A plan with no verdict record and no approval asks no check, so the call comes to its decider with the limit over.
    answered(await spent.send(spent.compute, DEV, cloudBody(TENANT, {}, null, null)), 503, 'decider_unavailable');
    expect(last(spent.s).rule).toBe('decider.timeout');
    expect(spent.fake.asked).toHaveLength(0);
    const timed = await setup();
    timed.fake.answer = refusing('verdict_missing');
    answered(await timed.send(timed.compute, DEV, cloudBody(TENANT, {}, null, null)), 403, 'verdict_missing');
    expect(timed.fake.asked).toHaveLength(1);
  });
});

/** A stand-in policy that counts the quota, and passes each other call. */
const countsQuota = (input: unknown): FakeAnswer => {
  const { quota, priced } = input as { quota: { units: number; used: number }; priced: { units: number } };
  return quota.used + priced.units > quota.units ? refusing('quota_exceeded') : PASS;
};

describe('an answer of Open Policy Agent for facts that moved while it was asked', () => {
  it('does not count: a pass for a quota that another call filled in that time is asked again with the quota of now, and the call is refused', async () => {
    const { fake, s, compute, send } = await setup({}, { decider: 'opa', seed: { cloud_quotas: [{ class: 'compute', units: 4 }, { class: 'database', units: 4 }] } });
    fake.answer = countsQuota;
    const large = (request_id: string) => cloudBody(TENANT, { request_id, ...LARGE }, CLOUD_APPROVAL);
    const hold = fake.hold();
    const held = send(compute, DEV, large('req-1'));
    await hold.asked;
    answered(await send(compute, DEV, large('req-2')), 201, null);
    hold.release();
    answered(await held, 403, 'quota_exceeded');
    expect(fake.inputs.map((input) => (input as { quota: { used: number } }).quota.used)).toEqual([0, 0, 4]);
    // The line of the call names the decision that refused it: the third, and not the pass that did not count.
    const line = s.harness.logged().find((entry) => entry.code === 'quota_exceeded');
    expect(line).toMatchObject({ rule: 'policy.quota_exceeded', decision_id: fake.decisions[2], policy_revision: FAKE_REVISION });
    expect((await resourcesOf(s)).map((resource) => resource.request_id)).toEqual(['req-2']);
  });
  it('counts when nothing moved: the same call with no other call beside it is made with the one answer', async () => {
    const { fake, s, compute, send } = await setup({}, { decider: 'opa', seed: { cloud_quotas: [{ class: 'compute', units: 4 }, { class: 'database', units: 4 }] } });
    fake.answer = countsQuota;
    const hold = fake.hold();
    const held = send(compute, DEV, cloudBody(TENANT, { ...LARGE }, CLOUD_APPROVAL));
    await hold.asked;
    hold.release();
    answered(await held, 201, null);
    expect(fake.asked).toHaveLength(1);
    expect(await resourcesOf(s)).toHaveLength(1);
  });
  it('a second call for the request id that was made in that time is 409 duplicate_request, and a tenant that was made again is 409 tenant_changed', async () => {
    const { fake, s, compute, send } = await setup();
    const first = fake.hold();
    const held = send(compute, DEV, cloudBody(TENANT));
    await first.asked;
    answered(await send(compute, DEV, cloudBody(TENANT)), 201, null);
    first.release();
    answered(await held, 409, 'duplicate_request');
    expect(await resourcesOf(s)).toHaveLength(1);

    const second = fake.hold();
    const again = send(compute, DEV, cloudBody(TENANT, { request_id: 'req-2' }));
    await second.asked;
    expect((await s.harness.seed(TENANT, { organisations: WITH_ASSURER, decider: 'opa' })).status).toBe(200);
    second.release();
    answered(await again, 409, 'tenant_changed');
    const line = s.harness.logged().find((entry) => entry.code === 'tenant_changed');
    expect(line).toMatchObject({ decider: 'opa', decision_id: null, policy_revision: null });
    expect(await resourcesOf(s)).toEqual([]);
    answered(await send(compute, DEV, cloudBody(TENANT, { request_id: 'req-2' })), 201, null);
  });
});

describe('the line of a cloud call of a tenant whose decider is Open Policy Agent', () => {
  it('has the three cloud members and two more, in this order: the id of the decision and the revision of the policy that decided', async () => {
    const { fake, s, compute, send, prod } = await setup();
    answered(await send(compute, PROD, prod()), 201, null);
    expect(Object.keys(last(s))).toEqual([...MEMBERS, ...OPA_MEMBERS]);
    expect(last(s)).toMatchObject({ decision: 'allowed', code: null, rule: null, decider: 'opa', verdict_ref: REF, approval: CLOUD_APPROVAL.attestation, decision_id: 'decision-0001', policy_revision: FAKE_REVISION });
    // Each decision has its id, and the line names the revision that the answer gave.
    fake.revision = '7d'.repeat(32);
    fake.answer = refusing('quota_exceeded');
    answered(await send(compute, PROD, prod({ request_id: 'req-2' })), 403, 'quota_exceeded');
    expect(Object.keys(last(s))).toEqual([...MEMBERS, ...OPA_MEMBERS]);
    expect(last(s)).toMatchObject({ decision: 'refused', rule: 'policy.quota_exceeded', decision_id: 'decision-0002', policy_revision: '7d'.repeat(32) });
    expect(fake.decisions).toEqual(['decision-0001', 'decision-0002']);
  });
  it('has the two members as null for a call that Open Policy Agent did not decide, and the same members in the public log and in the log of the operator', async () => {
    const { fake, s, agent, compute, send, prod } = await setup();
    answered(await send(compute, PROD, prod()), 201, null);
    answered(await send(agent, PROD, prod({ request_id: 'req-2' })), 403, 'chain_too_shallow');
    fake.answer = { status: 500, body: '' };
    answered(await send(compute, PROD, prod({ request_id: 'req-3' })), 503, 'decider_unavailable');
    const expected = [['opa', 'decision-0001', FAKE_REVISION], ['opa', null, null], ['opa', null, null]];
    const publicLog = (await s.harness.call({ path: `/t/${TENANT}/log` })).json as { lines: Line[] }; // the shape of the answer of GET /log
    expect(publicLog.lines.map((line) => [line.decider, line.decision_id, line.policy_revision])).toEqual(expected);
    for (const line of publicLog.lines) expect(Object.keys(line)).toEqual([...MEMBERS, ...OPA_MEMBERS]);
    const operator = (await s.harness.call({ path: `/admin/tenants/${TENANT}/log`, headers: { authorization: `Bearer ${OPERATOR_TOKEN}` } })).json as { lines: Line[] };
    expect(operator.lines.map((line) => [line.decider, line.decision_id, line.policy_revision])).toEqual(expected);
  });
  it('leaves each other line as it is: a route that is no cloud route of the same tenant, and a cloud line of a tenant with the built-in decider at the same service', async () => {
    const { s, compute, send } = await setup();
    const writer = delegateTo(s, 'reorder', [['po.write', 'po']]);
    answered(await callWithToken(s, writer, 'po', 'POST', '/po', purchaseOrder(TENANT, 'run1-1')), 201, null);
    expect(Object.keys(last(s))).toEqual(MEMBERS);
    await s.harness.call({ path: `/t/${TENANT}/state` });
    expect(Object.keys(last(s))).toEqual(MEMBERS);
    expect((await s.harness.seed('run2', { organisations: WITH_ASSURER, decider: 'builtin' })).status).toBe(201);
    expect(Object.keys(last(s))).toEqual(MEMBERS);
    const agent = delegateTo(s, 'provisioning-2', [['cloud.provision', DEV]], { tenant: 'run2' });
    const specialist = delegateTo(s, 'compute-2', [['cloud.provision', DEV]], { tenant: 'run2', parent: agent.agent, parentDelegation: agent.delegation });
    answered(await callWithToken(s, specialist, DEV, 'POST', `/${DEV}/resources`, cloudBody('run2'), 'run2'), 201, null);
    expect(Object.keys(last(s))).toEqual([...MEMBERS, ...BUILTIN_MEMBERS]);
    answered(await send(compute, DEV, cloudBody(TENANT)), 201, null);
    expect(Object.keys(last(s))).toEqual([...MEMBERS, ...OPA_MEMBERS]);
  });
});

describe('decideWithOpa', () => {
  it('gives the decision with its id and the revision of the bundle, for a pass and for a refusal', async () => {
    const fake = await FakeOpa.start();
    expect(await decideWithOpa(clientOf(fake), devFacts())).toStrictEqual({ ok: true, value: { decision: { ok: true, value: null }, decisionId: 'decision-0001', revision: FAKE_REVISION } });
    fake.answer = refusing('verdict_denied');
    const refused = await decideWithOpa(clientOf(fake), devFacts());
    expect(refused).toMatchObject({ ok: true, value: { decision: { ok: false, refusal: { code: 'verdict_denied', rule: 'policy.verdict_denied', status: 403 } }, decisionId: 'decision-0002', revision: FAKE_REVISION } });
    expect(fake.inputs).toStrictEqual([opaInput(devFacts()), opaInput(devFacts())]);
  });
  it('waits the time that it is given and no longer, with the words that it is given, and takes an answer inside the time', async () => {
    const fake = await FakeOpa.start();
    fake.delayMs = 300;
    const late = await decideWithOpa(clientOf(fake), devFacts(), 50);
    expect(late).toMatchObject({ ok: false, refusal: { code: 'decider_unavailable', rule: 'decider.timeout', status: 503, message: 'Open Policy Agent did not answer in 50 ms' } });
    expect(await decideWithOpa(clientOf(fake), devFacts(), 50, 'the words of the caller')).toMatchObject({ ok: false, refusal: { rule: 'decider.timeout', message: 'the words of the caller' } });
    expect(await decideWithOpa(clientOf(fake), devFacts(), 5_000)).toMatchObject({ ok: true, value: { decision: { ok: true } } });
  });
  it('refuses with decider.failed when the call throws, and names no more of the error than its text', async () => {
    const broken = { url: 'http://opa.example.test:8181', fetch: (() => Promise.reject(new Error('the network of the test is down'))) as typeof fetch };
    const refused = await decideWithOpa(broken, devFacts());
    expect(refused).toMatchObject({ ok: false, refusal: { code: 'decider_unavailable', rule: 'decider.failed', status: 503 } });
    expect(refused.ok ? '' : refused.refusal.message).toBe('Open Policy Agent could not be asked: the network of the test is down');
  });

  /**
   * An Open Policy Agent whose answer comes in parts, with no socket: each part is made only when the reader asks for it, so the test sees how much of the answer was read. `text` gives
   * the part of a number, from 0, or null after the last part.
   */
  function inParts(text: (part: number) => string | null) {
    const seen = { parts: 0, chars: 0, cancelled: false };
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        const part = text(seen.parts);
        if (part === null) {
          controller.close();
          return;
        }
        seen.parts += 1;
        seen.chars += part.length;
        controller.enqueue(encoder.encode(part));
      },
      cancel() {
        seen.cancelled = true;
      },
    }, { highWaterMark: 0 });
    const client = { url: 'http://opa.example.test:8181', fetch: (async () => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch };
    return { seen, client };
  }
  /** A pass of the policy as one text of exactly `chars` characters: the decision, and a member more that fills the rest. */
  function passOf(chars: number): string {
    const decision = JSON.stringify({ decision_id: 'decision-0001', provenance: { bundles: { '/policy': { revision: FAKE_REVISION } } }, result: { allow: true }, more: '' });
    const text = decision.replace('"more":""', `"more":"${'x'.repeat(chars - decision.length)}"`);
    if (text.length !== chars) throw new Error('the answer of the test has not the length that the test asked for');
    return text;
  }
  const PART_CHARS = 4_096;

  it('stops the read of an answer that is longer than a decision: it is 503 decider_unavailable, and the rest of the answer is never read', async () => {
    // An answer of 4,096,000 characters, which begins as a pass does. A reader that takes the whole body first would ask for each of its 1,000 parts.
    const PARTS = 1_000;
    const head = passOf(PART_CHARS).slice(0, -2);
    const { seen, client } = inParts((part) => (part >= PARTS ? null : part === 0 ? head : 'x'.repeat(PART_CHARS)));
    const refused = await decideWithOpa(client, devFacts());
    expect(refused).toMatchObject({ ok: false, refusal: { code: 'decider_unavailable', rule: 'decider.bad_answer', status: 503 } });
    await wait(0);
    // The read ended with the part that took the answer over the limit: the fifth part of 4,096 characters, and a stream may hold one part more.
    expect(seen.parts).toBeGreaterThan(MAX_ANSWER_CHARS / PART_CHARS);
    expect(seen.parts).toBeLessThanOrEqual(MAX_ANSWER_CHARS / PART_CHARS + 2);
    expect(seen.chars).toBeLessThan(2 * MAX_ANSWER_CHARS);
    expect(seen.cancelled).toBe(true);
  });

  it('the twin: an answer of exactly the most characters is read to its end and obeyed, and one character more is refused', async () => {
    expect(MAX_ANSWER_CHARS).toBe(16_384);
    const partsOf = (text: string) => (part: number): string | null => (part * PART_CHARS >= text.length ? null : text.slice(part * PART_CHARS, (part + 1) * PART_CHARS));
    const most = inParts(partsOf(passOf(MAX_ANSWER_CHARS)));
    expect(await decideWithOpa(most.client, devFacts())).toStrictEqual({ ok: true, value: { decision: { ok: true, value: null }, decisionId: 'decision-0001', revision: FAKE_REVISION } });
    expect(most.seen).toStrictEqual({ parts: MAX_ANSWER_CHARS / PART_CHARS, chars: MAX_ANSWER_CHARS, cancelled: false });

    const over = inParts(partsOf(passOf(MAX_ANSWER_CHARS + 1)));
    expect(await decideWithOpa(over.client, devFacts())).toMatchObject({ ok: false, refusal: { code: 'decider_unavailable', rule: 'decider.bad_answer', status: 503 } });
  });

  it('counts characters and not bytes, also when a letter is cut between two parts: an answer of exactly the most characters, each filling letter two bytes long, is obeyed', async () => {
    // The answer has the most characters and more bytes than that. Each part is three bytes, so every second letter of two bytes is cut in its middle.
    const text = passOf(MAX_ANSWER_CHARS).replace(/x/g, '\u00e9');
    expect(text).toHaveLength(MAX_ANSWER_CHARS);
    const bytes = new TextEncoder().encode(text);
    expect(bytes.length).toBeGreaterThan(MAX_ANSWER_CHARS);
    let at = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (at >= bytes.length) controller.close();
        else controller.enqueue(bytes.slice(at, (at += 3)));
      },
    }, { highWaterMark: 0 });
    const client = { url: 'http://opa.example.test:8181', fetch: (async () => new Response(body, { status: 200 })) as typeof fetch };
    expect(await decideWithOpa(client, devFacts())).toMatchObject({ ok: true, value: { decision: { ok: true }, decisionId: 'decision-0001' } });
  });
});
