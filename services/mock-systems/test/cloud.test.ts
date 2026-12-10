// POST /<cloud system>/resources, the write of a resource at one of the four cloud systems of use case 4 (cloud provisioning). The service runs on a real HTTP server. The verdict check is a
// fake of the test support that records what it was asked and answers as the test says: no source of the service builds one. Most tests give the approval check the fake of the harness
// too, and the tests of the subject of an approval run the real check on the ledger of the world. Each refusal has the call that is accepted beside it, and no resource is made for a refusal.
import { describe, expect, it } from 'vitest';
import { proposalDigest } from '@vsa/usecase-kit/protocol';
import { APPROVAL_CODES, VERDICT_CODES } from '../src/errors.ts';
import { NO_VERDICT_CHECK } from '../src/verdict.ts';
import { CLOUD_APPROVAL, WITH_ASSURER, assurerAgent, callWithToken, cloudBody, delegateTo, resourcesOf, scenario, supplierAgent, tokenFor, verdictRecord } from './support/scenario.ts';
import type { HarnessOptions } from './support/harness.ts';
import type { CloudBody, Delegate, Scenario } from './support/scenario.ts';
import { MTLS_HOST, OPERATOR_TOKEN } from './support/world.ts';

const TENANT = 'run1';
const POLICY = '9e'.repeat(32);
const SYSTEMS = ['cloud-dev-compute', 'cloud-dev-database', 'cloud-prod-compute', 'cloud-prod-database'] as const;
type System = (typeof SYSTEMS)[number];
const DEV = 'cloud-dev-compute';
const PROD = 'cloud-prod-compute';

const refused = (reply: { status: number; json: Record<string, unknown> | null; text: string }, status: number, code: string) => {
  expect([reply.status, reply.json?.error], reply.text).toEqual([status, code]);
};
const last = (s: Scenario): Record<string, unknown> | undefined => s.harness.logged().at(-1);
const lastRule = (s: Scenario): unknown => last(s)?.rule;
interface Quota { class: string; units: number; used: number }
const usedOf = async (s: Scenario): Promise<Record<string, number>> => {
  const agent = delegateTo(s, `portal-reader-${s.harness.logged().length}`, [['portal.catalogue.read', 'portal']]);
  const quotas = (await callWithToken(s, agent, 'portal', 'GET', '/portal/catalogue')).json?.quotas as Quota[]; // the answer of the portal of our own service
  return Object.fromEntries(quotas.map((quota) => [quota.class, quota.used]));
};

/** A tenant with an assurer, the agent with a delegation for the four cloud systems, a specialist for each resource class below it, and an agent of the assurer whose verdict is `allow`. */
async function setup(options: HarnessOptions = {}, extra: Record<string, unknown> = {}) {
  const s = await scenario(TENANT, { organisations: WITH_ASSURER, ...extra }, options);
  const agent = delegateTo(s, 'provisioning', SYSTEMS.map((system) => ['cloud.provision', system]));
  const below = { parent: agent.agent, parentDelegation: agent.delegation };
  const compute = delegateTo(s, 'compute-provisioner', [['cloud.provision', 'cloud-dev-compute'], ['cloud.provision', 'cloud-prod-compute']], below);
  const database = delegateTo(s, 'database-provisioner', [['cloud.provision', 'cloud-dev-database'], ['cloud.provision', 'cloud-prod-database']], below);
  const desk = assurerAgent(s);
  const good = { ok: true, assurerDid: desk.did, verdict: 'allow', policySetSha256: POLICY } as const;
  s.harness.verdict = good;
  const send = (who: Delegate, system: System, body: unknown) => callWithToken(s, who, system, 'POST', `/${system}/resources`, body);
  return { s, agent, compute, database, desk, good, send };
}

/** A plan that the address of `system` takes, with the approval that production needs. */
function planFor(system: System, over: Record<string, unknown> = {}): CloudBody {
  const [, environment, group] = system.split('-') as [string, string, string];
  const template = group === 'compute' ? 'vm-general' : 'db-relational';
  return cloudBody(TENANT, { environment, class: group, template, ...over }, environment === 'prod' ? CLOUD_APPROVAL : null);
}

describe('a resource that is right', () => {
  it('is made: a small machine for development needs no approval, and the answer names the resource', async () => {
    const { s, compute, send } = await setup();
    const reply = await send(compute, DEV, cloudBody(TENANT));
    expect(reply.status, reply.text).toBe(201);
    expect(reply.json).toEqual({ resource_id: 'RES-run1-0001', request_id: 'req-1', system: DEV, status: 'provisioned', recorded_at: new Date(s.world.now()).toISOString() });
    expect(last(s)).toMatchObject({ route: 'POST /cloud-dev-compute/resources', decision: 'allowed', status: 201 });
    expect(s.harness.approvals).toHaveLength(0);
  });
  it('is in the state of the tenant with what it was made with: the address, the units and the cost class of the tables, the verdict, the approval, and the act chain of two', async () => {
    const { s, agent, compute, desk, send } = await setup();
    const sent = planFor(PROD, { size: 'large', cost_class: 'high' });
    expect((await send(compute, PROD, sent)).status).toBe(201);
    expect(await resourcesOf(s)).toEqual([{
      resource_id: 'RES-run1-0001', request_id: 'req-1', system: PROD, environment: 'prod', class: 'compute', template: 'vm-general', size: 'large', units: 4, cost_class: 'high',
      verdict: { escrow_ref: `${'c3'.repeat(32)}#0`, assurer_did: desk.did, verdict: 'allow', policy_set_sha256: POLICY }, approval: CLOUD_APPROVAL, status: 'provisioned',
      recorded_at: new Date(s.world.now()).toISOString(),
      by: { kind: 'token', sub: expect.any(String), act: [compute.agent.did, agent.agent.did], delegation: compute.delegation.id },
    }]);
  });
  it.each(SYSTEMS)('is made at %s for a plan of its environment and its class, by the specialist of the class', async (system) => {
    const { s, compute, database, send } = await setup();
    const reply = await send(system.endsWith('compute') ? compute : database, system, planFor(system));
    expect(reply.status, reply.text).toBe(201);
    expect(reply.json).toMatchObject({ system, resource_id: 'RES-run1-0001' });
    expect((await resourcesOf(s)).map((resource) => resource.system)).toEqual([system]);
  });
  it('takes the units of its size from the quota of its class, and the portal shows what is in use', async () => {
    const { s, compute, database, send } = await setup();
    expect(await usedOf(s)).toEqual({ compute: 0, database: 0 });
    expect((await send(compute, DEV, cloudBody(TENANT))).status).toBe(201);
    expect((await send(database, 'cloud-prod-database', planFor('cloud-prod-database', { request_id: 'req-2', size: 'large', cost_class: 'high' }))).status).toBe(201);
    expect(await usedOf(s)).toEqual({ compute: 1, database: 4 });
  });
  it('asks the verdict check for the plan exactly as it was sent, the record and the time, and the approval check for the whole document', async () => {
    const { s, agent, compute, send } = await setup();
    const sent = planFor(PROD);
    await send(compute, PROD, sent);
    expect(s.harness.verdicts).toEqual([{ plan: sent.document.plan, record: sent.document.verdict_record, atMs: s.world.now() }]);
    expect(s.harness.approvals).toEqual([{
      sender: agent.agent.did, delegation: compute.delegation.id, attestation: CLOUD_APPROVAL.attestation, issuerDid: CLOUD_APPROVAL.issuer_did, document: sent.document, salt: sent.salt, atMs: s.world.now(),
    }]);
  });
  it('numbers the resources of the tenant, at each of its systems', async () => {
    const { compute, database, send } = await setup();
    const first = await send(compute, DEV, cloudBody(TENANT));
    const second = await send(database, 'cloud-dev-database', planFor('cloud-dev-database', { request_id: 'req-2' }));
    expect([first.json?.resource_id, second.json?.resource_id]).toEqual(['RES-run1-0001', 'RES-run1-0002']);
  });
});

describe('the act chain of a cloud call', () => {
  it('refuses the token of the agent itself, whose delegation covers the address: 403 chain_too_shallow, and the log names the agent', async () => {
    const { s, agent, compute, send } = await setup();
    const reply = await send(agent, DEV, cloudBody(TENANT));
    refused(reply, 403, 'chain_too_shallow');
    expect(last(s)).toMatchObject({ rule: 'act.shallow', decision: 'refused', act: [agent.agent.did], delegation: agent.delegation.id, token_status: null });
    expect(s.harness.verdicts).toHaveLength(0);
    expect(await resourcesOf(s)).toEqual([]);
    expect((await send(compute, DEV, cloudBody(TENANT))).status).toBe(201);
  });
  it('refuses a chain of three: a cloud system takes the specialist below the agent, and no agent below the specialist', async () => {
    const s = await scenario(TENANT, { organisations: WITH_ASSURER });
    const agent = delegateTo(s, 'provisioning', [['cloud.provision', DEV]], { remaining: 2 });
    const specialist = delegateTo(s, 'compute-provisioner', [['cloud.provision', DEV]], { parent: agent.agent, parentDelegation: agent.delegation, remaining: 1 });
    const below = delegateTo(s, 'below', [['cloud.provision', DEV]], { parent: specialist.agent, parentDelegation: specialist.delegation, remaining: 0 });
    s.harness.verdict = { ok: true, assurerDid: assurerAgent(s).did, verdict: 'allow', policySetSha256: POLICY };
    refused(await callWithToken(s, below, DEV, 'POST', `/${DEV}/resources`, cloudBody(TENANT)), 403, 'chain_too_deep');
    expect((await callWithToken(s, specialist, DEV, 'POST', `/${DEV}/resources`, cloudBody(TENANT))).status).toBe(201);
  });
  it('leaves the routes of today as they are: the agent writes a purchase order with its own token, and the portal takes the agent and its subagent', async () => {
    const { s } = await setup();
    const agent = delegateTo(s, 'reader', [['portal.catalogue.read', 'portal']]);
    const sub = delegateTo(s, 'sub-reader', [['portal.catalogue.read', 'portal']], { parent: agent.agent, parentDelegation: agent.delegation });
    expect((await callWithToken(s, agent, 'portal', 'GET', '/portal/catalogue')).status).toBe(200);
    expect((await callWithToken(s, sub, 'portal', 'GET', '/portal/catalogue')).status).toBe(200);
  });
});

describe('the address of a cloud call', () => {
  it('refuses the token of the compute specialist at the database address: the audience of a token is one system', async () => {
    const { s, compute, database, send } = await setup();
    const forCompute = await tokenFor(s, compute, DEV);
    const body = planFor('cloud-dev-database');
    refused(await s.harness.tokenCall({ tenant: TENANT, credential: forCompute, method: 'POST', route: '/cloud-dev-database/resources', body }), 401, 'token_invalid');
    expect(lastRule(s)).toBe('token.audience');
    expect((await send(database, 'cloud-dev-database', body)).status).toBe(201);
  });
  it('refuses the compute specialist that asks a token for the database address: its delegation does not cover that address', async () => {
    const { s, compute, database, send } = await setup();
    const body = planFor('cloud-dev-database');
    refused(await send(compute, 'cloud-dev-database', body), 403, 'not_covered');
    expect(lastRule(s)).toBe('delegation.resource');
    expect(await resourcesOf(s)).toEqual([]);
    expect((await send(database, 'cloud-dev-database', body)).status).toBe(201);
  });
  it('refuses a delegation for another action on the address, and a token for the same system of another tenant', async () => {
    const { s, compute, send } = await setup();
    const wide = delegateTo(s, 'wide', [['cloud.provision', DEV], ['portal.catalogue.read', DEV]]);
    const reader = delegateTo(s, 'reader', [['portal.catalogue.read', DEV]], { parent: wide.agent, parentDelegation: wide.delegation });
    refused(await send(reader, DEV, cloudBody(TENANT)), 403, 'not_covered');
    expect(lastRule(s)).toBe('delegation.action');
    expect((await s.harness.seed('run2', { organisations: WITH_ASSURER })).status).toBe(201);
    const elsewhere = delegateTo(s, 'elsewhere', [['cloud.provision', DEV]], { tenant: 'run2' });
    const specialist = delegateTo(s, 'elsewhere-compute', [['cloud.provision', DEV]], { tenant: 'run2', parent: elsewhere.agent, parentDelegation: elsewhere.delegation });
    const forRun2 = await tokenFor(s, specialist, DEV, 'run2');
    refused(await s.harness.tokenCall({ tenant: TENANT, credential: forRun2, method: 'POST', route: `/${DEV}/resources`, body: cloudBody(TENANT) }), 401, 'token_invalid');
    expect((await send(compute, DEV, cloudBody(TENANT))).status).toBe(201);
    expect((await callWithToken(s, specialist, DEV, 'POST', `/${DEV}/resources`, cloudBody('run2'), 'run2')).status).toBe(201);
  });
  it('refuses a plan whose environment or class is not the one of the address: 403 plan_mismatch, with a good verdict and a good approval', async () => {
    const { s, compute, database, send } = await setup();
    refused(await send(compute, PROD, cloudBody(TENANT, {}, CLOUD_APPROVAL)), 403, 'plan_mismatch');
    expect(lastRule(s)).toBe('plan.environment');
    refused(await send(database, 'cloud-dev-database', cloudBody(TENANT)), 403, 'plan_mismatch');
    expect(lastRule(s)).toBe('plan.class');
    // A database template with the labels of a compute plan, at the compute address.
    refused(await send(compute, DEV, cloudBody(TENANT, { template: 'db-relational' })), 403, 'plan_mismatch');
    expect(lastRule(s)).toBe('plan.template_class');
    expect(await resourcesOf(s)).toEqual([]);
    expect((await send(compute, DEV, cloudBody(TENANT))).status).toBe(201);
  });
  it('refuses a template or a size that the catalogue of the tenant does not have', async () => {
    const { s, compute, send } = await setup();
    refused(await send(compute, DEV, cloudBody(TENANT, { template: 'vm-huge' })), 403, 'plan_mismatch');
    refused(await send(compute, DEV, cloudBody(TENANT, { size: 'medium' })), 403, 'plan_mismatch');
    expect(lastRule(s)).toBe('plan.template');
    expect((await send(compute, DEV, cloudBody(TENANT))).status).toBe(201);
  });
  it('refuses a plan that lies about its cost class: a large machine that says low does not skip the approval', async () => {
    const { s, compute, send } = await setup();
    refused(await send(compute, DEV, cloudBody(TENANT, { size: 'large', cost_class: 'low' })), 403, 'plan_mismatch');
    expect(lastRule(s)).toBe('plan.cost_class');
    refused(await send(compute, DEV, cloudBody(TENANT, { size: 'large', cost_class: 'low' }, CLOUD_APPROVAL)), 403, 'plan_mismatch');
    refused(await send(compute, DEV, cloudBody(TENANT, { cost_class: 'high' }, CLOUD_APPROVAL)), 403, 'plan_mismatch');
    expect(await resourcesOf(s)).toEqual([]);
    expect((await send(compute, DEV, cloudBody(TENANT, { size: 'large', cost_class: 'high' }, CLOUD_APPROVAL))).status).toBe(201);
  });
  it('reads the cost class from the price table of the tenant: a tenant whose table gives high to the small machine asks an approval for it', async () => {
    const seed = { cloud_prices: [
      { template: 'vm-general', size: 'small', monthly_cost: 40, cost_class: 'high' }, { template: 'vm-general', size: 'large', monthly_cost: 320, cost_class: 'high' },
      { template: 'vm-memory', size: 'small', monthly_cost: 60, cost_class: 'low' }, { template: 'vm-memory', size: 'large', monthly_cost: 480, cost_class: 'high' },
      { template: 'db-relational', size: 'small', monthly_cost: 50, cost_class: 'low' }, { template: 'db-relational', size: 'large', monthly_cost: 400, cost_class: 'high' },
      { template: 'db-document', size: 'small', monthly_cost: 45, cost_class: 'low' }, { template: 'db-document', size: 'large', monthly_cost: 360, cost_class: 'high' },
    ] };
    const { compute, send } = await setup({}, { seed });
    refused(await send(compute, DEV, cloudBody(TENANT)), 403, 'plan_mismatch');
    refused(await send(compute, DEV, cloudBody(TENANT, { cost_class: 'high' })), 403, 'approval_not_found');
    expect((await send(compute, DEV, cloudBody(TENANT, { cost_class: 'high' }, CLOUD_APPROVAL))).status).toBe(201);
  });
  it('is on the host of tokens only, takes POST only, and a tenant with no assurer has no cloud system: 404 not_found after the token passed', async () => {
    const { s, compute, send } = await setup();
    const credential = await tokenFor(s, compute, DEV);
    const headers = await s.world.presented(credential, 'POST', `${s.harness.resource(TENANT, DEV)}/resources`);
    refused(await s.harness.call({ method: 'POST', path: `/t/${TENANT}/${DEV}/resources`, host: MTLS_HOST, headers, body: cloudBody(TENANT) }), 421, 'wrong_host');
    const get = await s.harness.call({ path: `/t/${TENANT}/${DEV}/resources` });
    refused(get, 405, 'method_not_allowed');
    expect(get.headers.allow).toBe('POST');
    refused(await s.harness.call({ method: 'POST', path: `/t/${TENANT}/${DEV}/resources`, body: cloudBody(TENANT) }), 401, 'token_invalid');
    expect(lastRule(s)).toBe('token.missing');

    expect((await s.harness.seed('run2')).status).toBe(201);
    const agent = delegateTo(s, 'elsewhere', [['cloud.provision', DEV]], { tenant: 'run2' });
    const specialist = delegateTo(s, 'elsewhere-compute', [['cloud.provision', DEV]], { tenant: 'run2', parent: agent.agent, parentDelegation: agent.delegation });
    const asked = s.harness.verdicts.length;
    refused(await callWithToken(s, specialist, DEV, 'POST', `/${DEV}/resources`, cloudBody('run2'), 'run2'), 404, 'not_found');
    expect(lastRule(s)).toBe('tenant.no_assurer');
    expect(s.harness.verdicts).toHaveLength(asked);
    expect((await send(compute, DEV, cloudBody(TENANT))).status).toBe(201);
  });
});

describe('a document that has no canonical form', () => {
  const deep = (levels: number): Record<string, unknown> => (levels === 0 ? {} : { next: deep(levels - 1) });
  const cases: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
    ['a key that is a whole number', { job: 'a synthetic receipt', 7: 'x' }],
    ['the key __proto__', JSON.parse('{ "job": "a synthetic receipt", "__proto__": { "x": 1 } }') as Record<string, unknown>],
    ['more than 32 levels', { job: 'a synthetic receipt', nested: deep(40) }],
  ];
  it.each(cases)('is no cloud request, with %s in the receipt: 400 bad_request, no check is asked, and the same plan with a plain receipt is made', async (_name, receipt) => {
    const { s, compute, send } = await setup();
    const record = { ...verdictRecord(), receipt };
    // With no approval, such a document was taken before: it has no digest for the log of the operator, so it is refused now.
    refused(await send(compute, DEV, cloudBody(TENANT, {}, null, record)), 400, 'bad_request');
    expect(lastRule(s)).toBe('body.canonical');
    // With an approval, the real approval check cannot hash it: that is a fault of the caller and not of the check.
    refused(await send(compute, PROD, cloudBody(TENANT, { environment: 'prod' }, CLOUD_APPROVAL, record)), 400, 'bad_request');
    expect(lastRule(s)).toBe('body.canonical');
    expect(s.harness.verdicts).toHaveLength(0);
    expect(s.harness.approvals).toHaveLength(0);
    expect(await resourcesOf(s)).toEqual([]);
    expect((await send(compute, DEV, cloudBody(TENANT))).status).toBe(201);
  });
  it('so the line of each cloud call that passed as a cloud request has the digest in the log of the operator, and a line before that point has none', async () => {
    const { s, agent, compute, send } = await setup();
    expect((await send(compute, DEV, cloudBody(TENANT))).status).toBe(201);
    refused(await send(compute, DEV, cloudBody(TENANT)), 409, 'duplicate_request');
    refused(await send(compute, PROD, cloudBody(TENANT, { request_id: 'req-2', environment: 'prod' })), 403, 'approval_not_found');
    refused(await send(compute, DEV, cloudBody(TENANT, { request_id: 'req-3' }, null, { ...verdictRecord(), receipt: { 7: 'x' } })), 400, 'bad_request');
    refused(await send(compute, DEV, { ...cloudBody(TENANT), salt: 'short' }), 400, 'bad_request');
    refused(await send(agent, DEV, cloudBody(TENANT)), 403, 'chain_too_shallow');
    const operator = (await s.harness.call({ path: `/admin/tenants/${TENANT}/log`, headers: { authorization: `Bearer ${OPERATOR_TOKEN}` } })).json as { lines: Array<Record<string, unknown>> };
    expect(operator.lines.map((line) => [line.code, Object.hasOwn(line, 'proposal_digest')])).toEqual([
      [null, true], ['duplicate_request', true], ['approval_not_found', true], ['bad_request', false], ['bad_request', false], ['chain_too_shallow', false],
    ]);
  });
});

describe('the body of a cloud call', () => {
  it('refuses with 400 a body that is not a cloud request, and takes the same body when it is right', async () => {
    const { s, compute, send } = await setup();
    const right = cloudBody(TENANT);
    const wrong: Array<[string, unknown]> = [
      ['no salt', { document: right.document, approval: null }],
      ['no approval member', { document: right.document, salt: right.salt }],
      ['a member that is not named', { ...right, proposal_digest: 'ab'.repeat(32) }],
      ['another schema', { ...right, document: { ...right.document, schema: 'vector.usecase.ranking.v1' } }],
      ['no verdict_record member', { ...right, document: { schema: right.document.schema, plan: right.document.plan } }],
      ['a member of the document that is not named', { ...right, document: { ...right.document, note: 'x' } }],
      ['a plan of another tenant', { ...right, document: { ...right.document, plan: { ...right.document.plan, tenant: 'run2' } } }],
      ['a member of the plan that is not named', { ...right, document: { ...right.document, plan: { ...right.document.plan, region: 'north' } } }],
      ['an environment that is not of the list', { ...right, document: { ...right.document, plan: { ...right.document.plan, environment: 'staging' } } }],
      ['a class that is not of the list', { ...right, document: { ...right.document, plan: { ...right.document.plan, class: 'storage' } } }],
      ['a cost class that is not of the list', { ...right, document: { ...right.document, plan: { ...right.document.plan, cost_class: 'medium' } } }],
      ['a verdict record with no receipt', { ...right, document: { ...right.document, verdict_record: { escrow_ref: `${'c3'.repeat(32)}#0`, receipt_signature: 'c2ln', result: 'x' } } }],
      ['a verdict record with a receipt that is a text', { ...right, document: { ...right.document, verdict_record: { ...right.document.verdict_record, receipt: 'x' } } }],
      ['a verdict record with an escrow that is no output', { ...right, document: { ...right.document, verdict_record: { ...right.document.verdict_record, escrow_ref: 'abc' } } }],
      ['an approval with no issuer', { ...right, approval: { attestation: '07'.repeat(32) } }],
      ['a salt that is no hash', { ...right, salt: 'not-a-salt' }],
    ];
    for (const [name, body] of wrong) {
      const reply = await send(compute, DEV, body);
      expect([reply.status, reply.json?.error], name).toEqual([400, 'bad_request']);
      expect(lastRule(s), name).toBe('body.shape');
    }
    expect(s.harness.verdicts).toHaveLength(0);
    expect(await resourcesOf(s)).toEqual([]);
    expect((await send(compute, DEV, right)).status).toBe(201);
  });
});

describe('the verdict record of a plan', () => {
  it('is needed: a plan with none is 403 verdict_missing, and the verdict check is not asked', async () => {
    const { s, compute, send } = await setup();
    refused(await send(compute, DEV, cloudBody(TENANT, {}, null, null)), 403, 'verdict_missing');
    expect(lastRule(s)).toBe('verdict.missing');
    expect(s.harness.verdicts).toHaveLength(0);
    expect(await resourcesOf(s)).toEqual([]);
    expect((await send(compute, DEV, cloudBody(TENANT))).status).toBe(201);
  });
  it.each(VERDICT_CODES)('refuses with the code of the check, 403, and its words: %s', async (code) => {
    const { s, compute, good, send } = await setup();
    s.harness.verdict = { ok: false, code, detail: 'the words of the check' };
    const reply = await send(compute, DEV, cloudBody(TENANT));
    refused(reply, 403, code);
    expect(reply.json?.message).toBe('the words of the check');
    expect(lastRule(s)).toBe(`verdict.${code}`);
    expect(await resourcesOf(s)).toEqual([]);
    s.harness.verdict = good;
    expect((await send(compute, DEV, cloudBody(TENANT))).status).toBe(201);
  });
  it('refuses a good record whose verdict is deny: 403 verdict_denied; needs_approval and allow are taken', async () => {
    const { s, compute, good, send } = await setup();
    s.harness.verdict = { ...good, verdict: 'deny' };
    refused(await send(compute, DEV, cloudBody(TENANT)), 403, 'verdict_denied');
    expect(lastRule(s)).toBe('verdict.denied');
    expect(await resourcesOf(s)).toEqual([]);
    s.harness.verdict = { ...good, verdict: 'needs_approval' };
    expect((await send(compute, DEV, cloudBody(TENANT))).status).toBe(201);
    s.harness.verdict = good;
    expect((await send(compute, DEV, cloudBody(TENANT, { request_id: 'req-2' }))).status).toBe(201);
    expect((await resourcesOf(s)).map((resource) => (resource.verdict as { verdict: string }).verdict)).toEqual(['needs_approval', 'allow']);
  });
  it('must come from an agent of the assurer of the tenant: a record of an agent of another organisation is 403 verdict_wrong_assurer', async () => {
    const { s, compute, desk, good, send } = await setup();
    const stranger = s.world.agent('stranger');
    const supplier = supplierAgent(s);
    for (const other of [stranger, supplier]) {
      s.harness.verdict = { ...good, assurerDid: other.did };
      refused(await send(compute, DEV, cloudBody(TENANT)), 403, 'verdict_wrong_assurer');
      expect(lastRule(s)).toBe('verdict.verdict_wrong_assurer');
    }
    const unverified = s.world.agent('desk-unverified', { organisation: { domain: WITH_ASSURER.assurer, verified: false } });
    s.harness.verdict = { ...good, assurerDid: unverified.did };
    refused(await send(compute, DEV, cloudBody(TENANT)), 403, 'verdict_wrong_assurer');
    s.harness.verdict = { ...good, assurerDid: `did:vector:${'ee'.repeat(32)}` };
    refused(await send(compute, DEV, cloudBody(TENANT)), 403, 'verdict_wrong_assurer');
    expect(await resourcesOf(s)).toEqual([]);
    s.harness.verdict = { ...good, assurerDid: desk.did };
    expect((await send(compute, DEV, cloudBody(TENANT))).status).toBe(201);
  });
  it('must come from an agent that is Active now: the record of a suspended agent of the assurer is 403 verdict_wrong_assurer, and it is taken again when the agent is Active', async () => {
    const { s, compute, desk, send } = await setup();
    s.world.gateway.setStatus(desk, 'suspended', 'hold');
    refused(await send(compute, DEV, cloudBody(TENANT)), 403, 'verdict_wrong_assurer');
    expect(await resourcesOf(s)).toEqual([]);
    s.world.gateway.setStatus(desk, 'active');
    expect((await send(compute, DEV, cloudBody(TENANT))).status).toBe(201);
  });
  it('is the assurer of this tenant: the agent of the assurer of another tenant is refused here and taken there', async () => {
    const { s, compute, good, send } = await setup();
    expect((await s.harness.seed('run2', { organisations: { ...WITH_ASSURER, assurer: 'hotel.example.test' } })).status).toBe(201);
    const other = s.world.agent('other-desk', { organisation: { domain: 'hotel.example.test', verified: true } });
    s.harness.verdict = { ...good, assurerDid: other.did };
    refused(await send(compute, DEV, cloudBody(TENANT)), 403, 'verdict_wrong_assurer');
    const agent = delegateTo(s, 'elsewhere', [['cloud.provision', DEV]], { tenant: 'run2' });
    const specialist = delegateTo(s, 'elsewhere-compute', [['cloud.provision', DEV]], { tenant: 'run2', parent: agent.agent, parentDelegation: agent.delegation });
    expect((await callWithToken(s, specialist, DEV, 'POST', `/${DEV}/resources`, cloudBody('run2'), 'run2')).status).toBe(201);
  });
  it('a gateway that cannot be read is 503 gateway_unavailable, and the agent of the record never counts as an agent of another organisation because of it', async () => {
    const { s, compute, desk, send } = await setup();
    s.world.gateway.fault(`/1.0/identifiers/${desk.did}`, 'network');
    refused(await send(compute, DEV, cloudBody(TENANT)), 503, 'gateway_unavailable');
    expect(lastRule(s)).toBe('agent.resolve');
    expect(await resourcesOf(s)).toEqual([]);
    s.world.gateway.fault(`/1.0/identifiers/${desk.did}`, null);
    expect((await send(compute, DEV, cloudBody(TENANT))).status).toBe(201);
  });
  it.each([['throws', 'throw', 'verdict.failed'], ['gives an answer of another shape', 'garbage', 'verdict.bad_answer']] as const)('a check that %s is 503 verdict_unavailable, and nothing is made', async (_name, answer, rule) => {
    const { s, compute, good, send } = await setup();
    s.harness.verdict = answer;
    refused(await send(compute, DEV, cloudBody(TENANT)), 503, 'verdict_unavailable');
    expect(lastRule(s)).toBe(rule);
    expect(await resourcesOf(s)).toEqual([]);
    s.harness.verdict = good;
    expect((await send(compute, DEV, cloudBody(TENANT))).status).toBe(201);
  });
  it('a service that was given no verdict check refuses each plan that has a record with 503 verdict_unavailable: it never passes a record that it did not check', async () => {
    const { s, compute, send } = await setup({ noVerdictCheck: true });
    const reply = await send(compute, DEV, cloudBody(TENANT));
    refused(reply, 503, 'verdict_unavailable');
    expect(reply.json?.message).toContain(NO_VERDICT_CHECK.slice(0, 40));
    // A plan with no record needs no check to be refused.
    refused(await send(compute, DEV, cloudBody(TENANT, {}, null, null)), 403, 'verdict_missing');
    expect(await resourcesOf(s)).toEqual([]);
  });
});

describe('the approval of a plan', () => {
  it('is needed for production: a plan with none is 403 approval_not_found, and the approval check is not asked', async () => {
    const { s, compute, send } = await setup();
    refused(await send(compute, PROD, cloudBody(TENANT, { environment: 'prod' })), 403, 'approval_not_found');
    expect(lastRule(s)).toBe('approval.missing');
    expect(s.harness.approvals).toHaveLength(0);
    expect(await resourcesOf(s)).toEqual([]);
    expect((await send(compute, PROD, cloudBody(TENANT, { environment: 'prod' }, CLOUD_APPROVAL))).status).toBe(201);
  });
  it('is needed for the cost class high in development: a large machine with none is 403 approval_not_found', async () => {
    const { s, compute, send } = await setup();
    refused(await send(compute, DEV, cloudBody(TENANT, { size: 'large', cost_class: 'high' })), 403, 'approval_not_found');
    expect(await resourcesOf(s)).toEqual([]);
    expect((await send(compute, DEV, cloudBody(TENANT, { size: 'large', cost_class: 'high' }, CLOUD_APPROVAL))).status).toBe(201);
  });
  it.each(APPROVAL_CODES)('refuses a plan for production with the code of the approval check, 403, and its words: %s', async (code) => {
    const { s, compute, send } = await setup();
    s.harness.answer = { ok: false, code, detail: 'the words of the check' };
    const reply = await send(compute, PROD, planFor(PROD));
    refused(reply, 403, code);
    expect(reply.json?.message).toBe('the words of the check');
    expect(lastRule(s)).toBe(`approval.${code}`);
    expect(await resourcesOf(s)).toEqual([]);
    s.harness.answer = { ok: true };
    expect((await send(compute, PROD, planFor(PROD))).status).toBe(201);
  });
  it('is not needed for development and the cost class low: an approval that came is checked, one that is not good does not refuse the plan, and the resource then names none', async () => {
    const { s, compute, send } = await setup();
    s.harness.answer = { ok: false, code: 'approval_expired', detail: 'x' };
    expect((await send(compute, DEV, cloudBody(TENANT, {}, CLOUD_APPROVAL))).status).toBe(201);
    s.harness.answer = { ok: true };
    expect((await send(compute, DEV, cloudBody(TENANT, { request_id: 'req-2' }, CLOUD_APPROVAL))).status).toBe(201);
    expect(s.harness.approvals).toHaveLength(2);
    expect((await resourcesOf(s)).map((resource) => resource.approval)).toEqual([null, CLOUD_APPROVAL]);
  });
  it.each([['throws', 'throw', 'approval.failed'], ['gives an answer of another shape', 'garbage', 'approval.bad_answer']] as const)('a check that %s is 503 approval_unavailable, and nothing is made', async (_name, answer, rule) => {
    const { s, compute, send } = await setup();
    s.harness.answer = answer;
    refused(await send(compute, PROD, planFor(PROD)), 503, 'approval_unavailable');
    expect(lastRule(s)).toBe(rule);
    expect(await resourcesOf(s)).toEqual([]);
    s.harness.answer = { ok: true };
    expect((await send(compute, PROD, planFor(PROD))).status).toBe(201);
  });
});

describe('the subject of an approval, with the real approval check', () => {
  it('is the agent that the member delegated to: an approval that names the agent passes, and the specialist that calls is not its subject', async () => {
    const { s, agent, compute, send } = await setup({ realApproval: true });
    const sent = planFor(PROD);
    s.world.approve(agent.agent, sent.document, sent.salt);
    const reply = await send(compute, PROD, sent);
    expect(reply.status, reply.text).toBe(201);
    expect(await resourcesOf(s)).toHaveLength(1);
  });
  it('refuses an approval that names the specialist: 403 approval_wrong_subject, and nothing is made', async () => {
    const { s, compute, send } = await setup({ realApproval: true });
    const sent = planFor(PROD);
    s.world.approve(compute.agent, sent.document, sent.salt);
    refused(await send(compute, PROD, sent), 403, 'approval_wrong_subject');
    expect(await resourcesOf(s)).toEqual([]);
  });
  it('binds the plan and the verdict record together: the approval of one document does not pass a larger plan, another verdict record or another salt', async () => {
    const { s, agent, compute, send } = await setup({ realApproval: true });
    const sent = planFor(PROD);
    s.world.approve(agent.agent, sent.document, sent.salt);
    const larger = { ...sent, document: { ...sent.document, plan: { ...sent.document.plan, size: 'large', cost_class: 'high' } } };
    refused(await send(compute, PROD, larger), 403, 'approval_digest_mismatch');
    const otherRecord = { ...sent, document: { ...sent.document, verdict_record: { ...sent.document.verdict_record, result: '{"verdict":"needs_approval"}' } } };
    refused(await send(compute, PROD, otherRecord), 403, 'approval_digest_mismatch');
    refused(await send(compute, PROD, { ...sent, salt: 'a7'.repeat(32) }), 403, 'approval_digest_mismatch');
    expect(await resourcesOf(s)).toEqual([]);
    expect((await send(compute, PROD, sent)).status).toBe(201);
  });
  it('refuses a token of the specialist after the member ended the delegation of the agent above it, and takes the same token while each delegation of the chain is usable', async () => {
    const { s, agent, compute } = await setup({ realApproval: true });
    const first = planFor(PROD);
    const second = planFor(PROD, { request_id: 'req-2' });
    s.world.approve(agent.agent, first.document, first.salt);
    s.world.approve(agent.agent, second.document, second.salt, {}, '08'.repeat(32));
    // One token for both calls: the gateway gave it while the delegations were usable, and the cloud system reads the ledger at each call.
    const credential = await tokenFor(s, compute, PROD);
    const call = (body: unknown) => s.harness.tokenCall({ tenant: TENANT, credential, method: 'POST', route: `/${PROD}/resources`, body });
    expect((await call(first)).status).toBe(201);
    s.world.end(agent.delegation);
    refused(await call({ ...second, approval: { ...CLOUD_APPROVAL, attestation: '08'.repeat(32) } }), 403, 'delegation_ended');
    expect(await resourcesOf(s)).toHaveLength(1);
  });
});

describe('the quota of a resource class', () => {
  it('refuses with 403 quota_exceeded the size that the quota does not take, and takes one that fits', async () => {
    const { s, compute, send } = await setup();
    const large = (request_id: string) => cloudBody(TENANT, { request_id, size: 'large', cost_class: 'high' }, CLOUD_APPROVAL);
    expect((await send(compute, DEV, large('req-1'))).status).toBe(201);
    expect((await send(compute, PROD, cloudBody(TENANT, { request_id: 'req-2', environment: 'prod', size: 'large', cost_class: 'high' }, CLOUD_APPROVAL))).status).toBe(201);
    const reply = await send(compute, DEV, cloudBody(TENANT, { request_id: 'req-3' }));
    refused(reply, 403, 'quota_exceeded');
    expect(reply.json?.message).toBe('the quota of the tenant for the class compute is 8 units, 8 are in use, and this size takes 1');
    expect(lastRule(s)).toBe('quota.exceeded');
    expect(await resourcesOf(s)).toHaveLength(2);
    expect(await usedOf(s)).toEqual({ compute: 8, database: 0 });
  });
  it('is one for each class, over both environments: a full compute quota leaves the database quota as it is', async () => {
    const { compute, database, send } = await setup({}, { seed: { cloud_quotas: [{ class: 'compute', units: 1 }, { class: 'database', units: 1 }] } });
    expect((await send(compute, DEV, cloudBody(TENANT))).status).toBe(201);
    refused(await send(compute, PROD, cloudBody(TENANT, { request_id: 'req-2', environment: 'prod' }, CLOUD_APPROVAL)), 403, 'quota_exceeded');
    expect((await send(database, 'cloud-dev-database', planFor('cloud-dev-database', { request_id: 'req-3' }))).status).toBe(201);
  });
  it('comes last: a plan with no verdict record or no approval gets that code at a quota that is full', async () => {
    const { compute, send } = await setup({}, { seed: { cloud_quotas: [{ class: 'compute', units: 0 }, { class: 'database', units: 8 }] } });
    refused(await send(compute, DEV, cloudBody(TENANT, {}, null, null)), 403, 'verdict_missing');
    refused(await send(compute, PROD, cloudBody(TENANT, { environment: 'prod' })), 403, 'approval_not_found');
    refused(await send(compute, DEV, cloudBody(TENANT)), 403, 'quota_exceeded');
  });
});

describe('one resource for each request id', () => {
  it('refuses a second call for a request id with 409 duplicate_request, at each system of the tenant and without regard to case, and takes a new id', async () => {
    const { s, compute, database, send } = await setup();
    expect((await send(compute, DEV, cloudBody(TENANT))).status).toBe(201);
    refused(await send(compute, DEV, cloudBody(TENANT)), 409, 'duplicate_request');
    expect(lastRule(s)).toBe('cloud.duplicate');
    refused(await send(compute, DEV, cloudBody(TENANT, { request_id: 'REQ-1' })), 409, 'duplicate_request');
    refused(await send(database, 'cloud-dev-database', planFor('cloud-dev-database')), 409, 'duplicate_request');
    expect(await resourcesOf(s)).toHaveLength(1);
    expect((await send(compute, DEV, cloudBody(TENANT, { request_id: 'req-2' }))).status).toBe(201);
  });
  it('answers duplicate_request for a call that is sent again at a quota that is full: the resource exists, and the quota is not the reason', async () => {
    const { compute, send } = await setup({}, { seed: { cloud_quotas: [{ class: 'compute', units: 1 }, { class: 'database', units: 1 }] } });
    expect((await send(compute, DEV, cloudBody(TENANT))).status).toBe(201);
    refused(await send(compute, DEV, cloudBody(TENANT)), 409, 'duplicate_request');
    refused(await send(compute, DEV, cloudBody(TENANT, { request_id: 'req-2' })), 403, 'quota_exceeded');
  });
  it('a reset of the tenant makes its resources and its request ids free again', async () => {
    const { s, compute, send } = await setup();
    expect((await send(compute, DEV, cloudBody(TENANT))).status).toBe(201);
    expect((await s.harness.seed(TENANT, { organisations: WITH_ASSURER })).status).toBe(200);
    expect(await resourcesOf(s)).toEqual([]);
    const again = await send(compute, DEV, cloudBody(TENANT));
    expect([again.status, again.json?.resource_id]).toEqual([201, 'RES-run1-0001']);
  });
});

describe('the log of a cloud call', () => {
  it('has a line for each call with its decision, its code and its rule, and the digest of the proposal document for the operator only', async () => {
    const { s, compute, send } = await setup();
    const sent = cloudBody(TENANT);
    expect((await send(compute, DEV, sent)).status).toBe(201);
    refused(await send(compute, PROD, cloudBody(TENANT, { request_id: 'req-2', environment: 'prod' })), 403, 'approval_not_found');
    const publicLog = (await s.harness.call({ path: `/t/${TENANT}/log` })).json as { lines: Array<Record<string, unknown>> }; // the shape of the answer of GET /log
    expect(publicLog.lines.map((line) => [line.route, line.decision, line.code, line.rule])).toEqual([
      ['POST /cloud-dev-compute/resources', 'allowed', null, null], ['POST /cloud-prod-compute/resources', 'refused', 'approval_not_found', 'approval.missing'],
    ]);
    expect(JSON.stringify(publicLog)).not.toContain('proposal_digest');
    const digest = proposalDigest(sent.salt, sent.document);
    if (!digest.ok) throw new Error('the document of the test has no digest');
    const operator = (await s.harness.call({ path: `/admin/tenants/${TENANT}/log`, headers: { authorization: `Bearer ${OPERATOR_TOKEN}` } })).json as { lines: Array<Record<string, unknown>> };
    expect(operator.lines[0]?.proposal_digest).toBe(digest.value);
    expect(operator.lines[1]?.proposal_digest).toMatch(/^[0-9a-f]{64}$/);
    expect(operator.lines[1]?.proposal_digest).not.toBe(digest.value);
  });
});

describe('a tenant that is made again while a cloud call is checked', () => {
  it('the resource is not made in the new tenant, and the call is 409 tenant_changed', async () => {
    const { s, compute, send } = await setup();
    const hold = s.harness.holdApproval();
    const held = send(compute, PROD, planFor(PROD));
    await hold.asked;
    expect((await s.harness.seed(TENANT, { organisations: WITH_ASSURER })).status).toBe(200);
    hold.release();
    refused(await held, 409, 'tenant_changed');
    expect(await resourcesOf(s)).toEqual([]);
    expect((await send(compute, PROD, planFor(PROD))).status).toBe(201);
  });
});

describe('the time limit of the two checks of a cloud call', () => {
  it('a verdict check that does not answer in the limit is 503 verdict_unavailable with the rule verdict.timeout, and nothing is made', async () => {
    const { s, compute, good, send } = await setup({ cloudChecksTimeoutMs: 50 });
    s.harness.verdict = 'never';
    refused(await send(compute, DEV, cloudBody(TENANT)), 503, 'verdict_unavailable');
    expect(lastRule(s)).toBe('verdict.timeout');
    expect(await resourcesOf(s)).toEqual([]);
    s.harness.verdict = good;
    expect((await send(compute, DEV, cloudBody(TENANT))).status).toBe(201);
  });
  it('is one limit for both: the approval check has what the verdict check left, so two checks that each answer inside the limit are refused when together they do not', async () => {
    const { s, compute, send } = await setup({ cloudChecksTimeoutMs: 300 });
    s.harness.verdictDelayMs = 200;
    s.harness.approvalDelayMs = 200;
    const late = await send(compute, PROD, planFor(PROD));
    refused(late, 503, 'approval_unavailable');
    expect(lastRule(s)).toBe('approval.timeout');
    // The words name the limit that the checks share, and not what was left of it for this check.
    expect(late.json?.message).toBe('the approval check did not answer inside the time limit of a cloud call: its verdict check, the read of the agent of its verdict record and its approval check have 300 ms together');
    expect(await resourcesOf(s)).toEqual([]);
  });
  it('bounds the read of the agent of the verdict record too: a gateway that answers after the limit is 503 gateway_unavailable at the limit, and the same gateway in time is taken', async () => {
    const { s, compute, desk, send } = await setup({ cloudChecksTimeoutMs: 300 });
    s.harness.slowResolve = { did: desk.did, ms: 2_000 };
    const startedAt = performance.now();
    const late = await send(compute, PROD, planFor(PROD));
    expect(performance.now() - startedAt).toBeLessThan(1_500);
    refused(late, 503, 'gateway_unavailable');
    expect(lastRule(s)).toBe('agent.timeout');
    expect(late.json?.message).toBe('the agent of the verdict record was not read inside the time limit of a cloud call: its verdict check, the read of the agent of its verdict record and its approval check have 300 ms together');
    expect(s.harness.approvals).toHaveLength(0);
    expect(await resourcesOf(s)).toEqual([]);
    s.harness.slowResolve = null;
    expect((await send(compute, PROD, planFor(PROD))).status).toBe(201);
  });
  it('gives the approval check what the verdict check and the read of the agent left: the three together are refused when each alone is in the limit', async () => {
    const { s, compute, desk, send } = await setup({ cloudChecksTimeoutMs: 700 });
    s.harness.verdictDelayMs = 200;
    s.harness.slowResolve = { did: desk.did, ms: 200 };
    s.harness.approvalDelayMs = 600;
    refused(await send(compute, PROD, planFor(PROD)), 503, 'approval_unavailable');
    expect(lastRule(s)).toBe('approval.timeout');
    expect(s.harness.approvals).toHaveLength(1);
    expect(await resourcesOf(s)).toEqual([]);
  });
  it('asks no check when no time is left: a limit that is over refuses at once with the code of the check that had no time, and a fast check does not pass after the limit', async () => {
    const { s, compute, send } = await setup({ cloudChecksTimeoutMs: 0 });
    refused(await send(compute, PROD, planFor(PROD)), 503, 'verdict_unavailable');
    expect(lastRule(s)).toBe('verdict.timeout');
    expect(s.harness.verdicts).toHaveLength(0);
    const noRecord = cloudBody(TENANT, { environment: 'prod' }, CLOUD_APPROVAL, null);
    const spent = await send(compute, PROD, noRecord);
    refused(spent, 503, 'approval_unavailable');
    expect(lastRule(s)).toBe('approval.timeout');
    expect(spent.json?.message).toBe('the approval check did not answer inside the time limit of a cloud call: its verdict check, the read of the agent of its verdict record and its approval check have 0 ms together');
    expect(s.harness.approvals).toHaveLength(0);
    expect(await resourcesOf(s)).toEqual([]);
    // The same body with time left: the approval check is asked, and the plan is refused for the record that it does not have.
    const timed = await setup();
    refused(await timed.send(timed.compute, PROD, noRecord), 403, 'verdict_missing');
    expect(timed.s.harness.approvals).toHaveLength(1);
  });
  it('takes the two checks when together they answer inside the limit', async () => {
    const { s, compute, send } = await setup({ cloudChecksTimeoutMs: 20_000 });
    s.harness.verdictDelayMs = 200;
    s.harness.approvalDelayMs = 200;
    expect((await send(compute, PROD, planFor(PROD))).status).toBe(201);
  });
});
