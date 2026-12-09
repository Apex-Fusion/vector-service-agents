// Does the developer portal or the policy store of use case 4 ever answer a caller that has no right to it? Each test makes one call that must be refused, with the call that is accepted
// beside it: the same route and the fault taken away. The portal takes a token for the action `portal.catalogue.read` on the system `portal` of the tenant. The policy store takes the
// X.509-SVID of an agent of the assurer organisation of the tenant, on the client-certificate host. A tenant that names no assurer has no policy store: the route is 404 there, and each
// route of use cases 1 to 3 answers as it did.
import { describe, expect, it } from 'vitest';
import type { StubAgent } from '@vsa/id-kit/testing';
import { WITH_ASSURER, assurerAgent, callWithToken, delegateTo, insurerAgent, scenario, supplierAgent, tokenFor } from './support/scenario.ts';
import type { Scenario } from './support/scenario.ts';
import { ASSURER_ORG, MTLS_HOST } from './support/world.ts';

const TENANT = 'run1';
const POLICY = `/t/${TENANT}/policy/set`;

const refused = (reply: { status: number; json: Record<string, unknown> | null }, status: number, code: string) => {
  expect([reply.status, reply.json?.error]).toEqual([status, code]);
};
const last = (s: Scenario): Record<string, unknown> | undefined => s.harness.logged().at(-1);

async function policy(s: Scenario, agent: StubAgent, path = POLICY) {
  return s.harness.call({ path, host: MTLS_HOST, headers: { 'client-cert': await s.world.clientCert(agent) } });
}

describe('the policy store of a tenant that names no assurer', () => {
  it('is not found: 404 with a rule of its own, for an agent of the assurer organisation too, and no certificate is read', async () => {
    const s = await scenario(TENANT);
    const desk = assurerAgent(s);
    const reply = await policy(s, desk);
    refused(reply, 404, 'not_found');
    expect(reply.json?.message).toBe('the tenant run1 names no assurer organisation, so it has no such route: make the tenant with organisations.assurer');
    expect(last(s)).toMatchObject({ route: 'GET /policy/set', tenant: TENANT, host: 'mtls', credential: 'x509-svid', sub: null, decision: 'refused', status: 404, code: 'not_found', rule: 'tenant.no_assurer' });
    // The answer is the same with no certificate at all: the certificate is not what was refused.
    refused(await s.harness.call({ path: POLICY, host: MTLS_HOST }), 404, 'not_found');
    expect(last(s)?.rule).toBe('tenant.no_assurer');
  });
  it('answers before the role as in each tenant: POST is 405 and the host of tokens is 421, and the state still shows the rules', async () => {
    const s = await scenario(TENANT);
    const post = await s.harness.call({ method: 'POST', path: POLICY, host: MTLS_HOST, body: {} });
    refused(post, 405, 'method_not_allowed');
    expect(post.headers.allow).toBe('GET');
    refused(await s.harness.call({ path: POLICY }), 421, 'wrong_host');
    const state = await s.harness.call({ path: `/t/${TENANT}/state` });
    expect(state.status, state.text).toBe(200);
    expect(Object.keys(state.json?.policy as object)).toEqual(['rules', 'sha256']);
    expect(state.json).not.toHaveProperty('organisations.assurer');
    // The same tenant with an assurer shows the same rules, and its route answers them.
    const withAssurer = await scenario(TENANT, { organisations: WITH_ASSURER });
    const answered = await policy(withAssurer, assurerAgent(withAssurer));
    expect(answered.status, answered.text).toBe(200);
    expect(answered.json).toEqual(state.json?.policy);
  });
  it('is found when the tenant is made with an assurer: the same agent reads the rules', async () => {
    const s = await scenario(TENANT, { organisations: WITH_ASSURER });
    const reply = await policy(s, assurerAgent(s));
    expect(reply.status, reply.text).toBe(200);
    expect(last(s)).toMatchObject({ decision: 'allowed', status: 200, code: null, rule: null });
  });
  it('leaves the routes of the supplier and of the insurer as they were: both answer in a tenant with no assurer', async () => {
    const s = await scenario(TENANT);
    const catalogue = await s.harness.call({ path: `/t/${TENANT}/supplier/catalogue/GLV-NIT-M`, host: MTLS_HOST, headers: { 'client-cert': await s.world.clientCert(supplierAgent(s)) } });
    expect(catalogue.status, catalogue.text).toBe(200);
    const audience = s.harness.resource(TENANT, 'insurer');
    const requirements = await s.harness.call({ path: `/t/${TENANT}/insurer/requirements/SYN-MRI-LS`, headers: { authorization: `Bearer ${await s.world.jwtSvid(insurerAgent(s), audience)}` } });
    expect(requirements.status, requirements.text).toBe(200);
  });
});

describe('the policy store and the organisation of the caller', () => {
  it('refuses an agent of the supplier, an agent of the insurer and an agent of no organisation, and takes the agent of the assurer', async () => {
    const s = await scenario(TENANT, { organisations: WITH_ASSURER });
    for (const agent of [supplierAgent(s), insurerAgent(s), s.world.agent('plain')]) {
      refused(await policy(s, agent), 403, 'organisation_mismatch');
      expect(last(s)).toMatchObject({ rule: 'agent.organisation', sub: `spiffe://id.vector.apexfusion.org/agent/${agent.id}` });
    }
    expect((await policy(s, assurerAgent(s))).status).toBe(200);
  });
  it('refuses an agent whose record names the assurer and the gateway has not verified it, and takes the one that is verified', async () => {
    const s = await scenario(TENANT, { organisations: WITH_ASSURER });
    const unverified = s.world.agent('desk-unverified', { organisation: { domain: ASSURER_ORG, verified: false } });
    refused(await policy(s, unverified), 403, 'organisation_unverified');
    expect((await policy(s, assurerAgent(s))).status).toBe(200);
  });
  it('refuses an agent of the assurer that is suspended after its certificate was made, and takes it before the hold and after it', async () => {
    const s = await scenario(TENANT, { organisations: WITH_ASSURER });
    const desk = assurerAgent(s);
    // The certificate is made while the agent is Active: the gateway gives none to an agent that is suspended.
    const header = await s.world.clientCert(desk);
    const call = () => s.harness.call({ path: POLICY, host: MTLS_HOST, headers: { 'client-cert': header } });
    expect((await call()).status).toBe(200);
    s.world.gateway.setStatus(desk, 'suspended', 'hold');
    refused(await call(), 403, 'agent_not_active');
    expect(last(s)?.rule).toBe('agent.status');
    s.world.gateway.setStatus(desk, 'active');
    expect((await call()).status).toBe(200);
  });
  it('gives the agent of the assurer no route of the supplier: the role of the need decides, and not the certificate', async () => {
    const s = await scenario(TENANT, { organisations: WITH_ASSURER });
    const desk = assurerAgent(s);
    refused(await policy(s, desk, `/t/${TENANT}/supplier/catalogue/GLV-NIT-M`), 403, 'organisation_mismatch');
    expect((await policy(s, supplierAgent(s), `/t/${TENANT}/supplier/catalogue/GLV-NIT-M`)).status).toBe(200);
  });
  it('is the policy store of its own tenant: the agent of the assurer of one tenant is refused at a tenant with another assurer', async () => {
    const s = await scenario(TENANT, { organisations: WITH_ASSURER });
    expect((await s.harness.seed('run2', { organisations: { ...WITH_ASSURER, assurer: 'other-assurer.example.test' } })).status).toBe(201);
    const desk = assurerAgent(s);
    refused(await policy(s, desk, '/t/run2/policy/set'), 403, 'organisation_mismatch');
    expect((await policy(s, desk)).status).toBe(200);
  });
});

describe('the policy store and its host', () => {
  it('is served on the client-certificate host only: 421 on the host of tokens, and it takes GET only', async () => {
    const s = await scenario(TENANT, { organisations: WITH_ASSURER });
    refused(await s.harness.call({ path: POLICY }), 421, 'wrong_host');
    expect(last(s)?.rule).toBe('host.mtls_only');
    const post = await s.harness.call({ method: 'POST', path: POLICY, host: MTLS_HOST, body: {} });
    refused(post, 405, 'method_not_allowed');
    expect(post.headers.allow).toBe('GET');
    expect((await policy(s, assurerAgent(s))).status).toBe(200);
  });
  it('is refused with no certificate: 401 svid_missing, and the same call with the certificate is taken', async () => {
    const s = await scenario(TENANT, { organisations: WITH_ASSURER });
    refused(await s.harness.call({ path: POLICY, host: MTLS_HOST }), 401, 'svid_missing');
    expect((await policy(s, assurerAgent(s))).status).toBe(200);
  });
});

describe('the developer portal and the token', () => {
  it('refuses a token whose delegation covers another action on the portal, and takes the one that covers the read', async () => {
    const s = await scenario(TENANT);
    const other = delegateTo(s, 'other', [['erp.stock.read', 'portal']]);
    refused(await callWithToken(s, other, 'portal', 'GET', '/portal/catalogue'), 403, 'not_covered');
    expect(last(s)?.rule).toBe('delegation.action');
    const reader = delegateTo(s, 'reader', [['portal.catalogue.read', 'portal']]);
    expect((await callWithToken(s, reader, 'portal', 'GET', '/portal/catalogue')).status).toBe(200);
  });
  it('refuses a token for another system of the tenant, and a token for the portal of another tenant: the audience is the portal of this tenant', async () => {
    const s = await scenario(TENANT);
    expect((await s.harness.seed('run2')).status).toBe(201);
    const agent = delegateTo(s, 'provisioning', [['portal.catalogue.read', 'portal'], ['portal.catalogue.read', 'erp']]);
    const forErp = await tokenFor(s, agent, 'erp');
    refused(await s.harness.tokenCall({ tenant: TENANT, credential: forErp, method: 'GET', route: '/portal/catalogue' }), 401, 'token_invalid');
    expect(last(s)?.rule).toBe('token.audience');
    const elsewhere = delegateTo(s, 'elsewhere', [['portal.catalogue.read', 'portal']], { tenant: 'run2' });
    const forRun2 = await tokenFor(s, elsewhere, 'portal', 'run2');
    refused(await s.harness.tokenCall({ tenant: TENANT, credential: forRun2, method: 'GET', route: '/portal/catalogue' }), 401, 'token_invalid');
    expect((await callWithToken(s, agent, 'portal', 'GET', '/portal/catalogue')).status).toBe(200);
    expect((await callWithToken(s, elsewhere, 'portal', 'GET', '/portal/catalogue', undefined, 'run2')).status).toBe(200);
  });
  it('refuses a token whose delegation has ended, and takes it while the delegation is usable', async () => {
    const s = await scenario(TENANT);
    const agent = delegateTo(s, 'provisioning', [['portal.catalogue.read', 'portal']]);
    const credential = await tokenFor(s, agent, 'portal');
    expect((await s.harness.tokenCall({ tenant: TENANT, credential, method: 'GET', route: '/portal/catalogue' })).status).toBe(200);
    s.world.end(agent.delegation);
    refused(await s.harness.tokenCall({ tenant: TENANT, credential, method: 'GET', route: '/portal/catalogue' }), 403, 'delegation_ended');
  });
  it('refuses a chain of three: the portal takes the agent or its subagent, and no agent below', async () => {
    const s = await scenario(TENANT);
    const agent = delegateTo(s, 'provisioning', [['portal.catalogue.read', 'portal']], { remaining: 2 });
    const reader = delegateTo(s, 'reader', [['portal.catalogue.read', 'portal']], { parent: agent.agent, parentDelegation: agent.delegation, remaining: 1 });
    const below = delegateTo(s, 'below', [['portal.catalogue.read', 'portal']], { parent: reader.agent, parentDelegation: reader.delegation, remaining: 0 });
    refused(await callWithToken(s, below, 'portal', 'GET', '/portal/catalogue'), 403, 'chain_too_deep');
    expect((await callWithToken(s, reader, 'portal', 'GET', '/portal/catalogue')).status).toBe(200);
  });
  it('is on the host of tokens only, and it serves the portal of a tenant with no assurer: the portal needs none', async () => {
    const s = await scenario(TENANT);
    const reader = delegateTo(s, 'reader', [['portal.catalogue.read', 'portal']]);
    const credential = await tokenFor(s, reader, 'portal');
    const headers = await s.world.presented(credential, 'GET', `${s.harness.resource(TENANT, 'portal')}/catalogue`);
    refused(await s.harness.call({ path: `/t/${TENANT}/portal/catalogue`, host: MTLS_HOST, headers }), 421, 'wrong_host');
    expect((await callWithToken(s, reader, 'portal', 'GET', '/portal/catalogue')).status).toBe(200);
  });
});
