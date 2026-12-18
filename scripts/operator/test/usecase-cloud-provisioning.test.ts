// Hold the cloud provisioning data to the kit, the two agents, their deployment files and the mock service. These tests start no service.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { SETTINGS as POLICY_DESK_SETTINGS } from '../../../agents/policy-desk/src/serve/start.ts';
import { SETTINGS as PROVISIONING_SETTINGS } from '../../../agents/provisioning-agent/src/serve/start.ts';
import { COST_CLASSES, ENVIRONMENTS, RESOURCE_CLASSES } from '../../../packages/usecase-kit/src/cloud/index.ts';
import { FAULT_MODES } from '../../../packages/usecase-kit/src/protocol/faults.ts';
import { CLOUD_POLICY_SHA256 as MOCK_POLICY_SHA256 } from '../../../services/mock-systems/src/opa.ts';
import { defaultSeed, parseSeed } from '../../../services/mock-systems/src/seed.ts';
import { CLAIM_STAKE_LOVELACE, CLAIM_WINDOW_MS } from '../lib/claim-constants.ts';
import type { AdvertSpec, AgentSpec } from '../lib/contract.ts';
import { cloudPolicySha256, cloudProvisioning } from '../lib/evidence/cloud-provisioning.ts';
import { CLOUD_CAPABILITIES, POLICY_DESK_CLAIM, PROVISIONING_CLAIM } from '../lib/platform.ts';
import data from '../usecases/cloud-provisioning.ts';
import { ALFA, CORE_KEYS, DELTA, ECHO, GOLF, RESULT_WORDING, organisationKeys, partiesOf } from '../usecases/shared.ts';
import { CLOUD_POLICY_SHA256 } from './support/evidence-cloud-world.ts';

const UNIT = 1_000_000n;
const TENANT_NAME = /^[a-z0-9][a-z0-9-]{0,47}$/;

const read = (path: string): string => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
function need<T>(value: T | undefined | null, what: string): T {
  if (value === undefined || value === null) throw new Error(`Missing ${what}`);
  return value;
}
const agentOf = (id: string): AgentSpec => need(data.agents.find((agent) => agent.id === id), id);
function advertOf(agent: AgentSpec): AdvertSpec {
  expect(agent.adverts, agent.id).toHaveLength(1);
  return need(agent.adverts[0], `${agent.id} advert`);
}
const lockOf = (advert: AdvertSpec): bigint => advert.priceLovelace + advert.supplierBondLovelace + advert.buyerBondLovelace;

interface ComposeService { container_name: string; environment: Record<string, string>; ports: string[]; env_file: { path: string; required: boolean }[] }
interface Compose { name: string; services: { runtime: ComposeService; service: ComposeService } }
interface Template {
  name: string;
  capability_id: string;
  keys: Record<string, string | string[]>;
  interface: { routes: Record<string, string> };
  terms: { price_lovelace: number; supplier_bond_lovelace: number; buyer_bond_lovelace: number; max_processing_ms: number };
  behaviour: { claim: typeof PROVISIONING_CLAIM; fault_modes: string[]; cosign?: { route: string }; policy_desk_did?: string; relying_on: { mock_systems: string[] } };
}

function exampleOf(text: string): Record<string, string> {
  const entries = Array.from(text.matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm), ([, name, value]) => [name, value] as const);
  expect(new Set(entries.map(([name]) => name)).size, 'duplicate env lines').toBe(entries.length);
  return Object.fromEntries(entries);
}

const PROVISIONING = agentOf('provisioning-agent');
const POLICY_DESK = agentOf('policy-desk');
/** The two agents with what the kit and the agent say about each: the claim, the settings that the service reads, and the port of the service inside its network. */
const PACKS = [
  { agent: PROVISIONING, claim: PROVISIONING_CLAIM, settings: PROVISIONING_SETTINGS as readonly string[], runtimePort: 8114, servicePort: 9110, serviceRoutes: ['/agent.json', '/cosign/delegate'] },
  { agent: POLICY_DESK, claim: POLICY_DESK_CLAIM, settings: POLICY_DESK_SETTINGS as readonly string[], runtimePort: 8115, servicePort: 9111, serviceRoutes: ['/agent.json'] },
].map((pack) => {
  const exampleText = read(`deploy/server/${pack.agent.serviceEnvFile}.example`);
  return {
    ...pack, exampleText, example: exampleOf(exampleText),
    compose: parseYaml(read(`deploy/server/docker-compose.${pack.agent.id}.yml`)) as Compose,
    template: JSON.parse(read(`agents/${pack.agent.id}/agent.json.template`)) as Template,
    caddy: read(`deploy/server/Caddyfile.${pack.agent.id}.snippet`),
  };
});

describe('the agents of the cloud use case', () => {
  it('has the Provisioning Agent in the organisation echo and the Policy Desk in the organisation golf, with the capabilities and the claims of the kit', () => {
    expect(data.name).toBe('cloud-provisioning');
    expect(data.agents.map(({ id, kind, organisation, capability }) => [id, kind, organisation, capability])).toEqual([
      ['provisioning-agent', 'provisioning-agent', ECHO.id, CLOUD_CAPABILITIES.plan], ['policy-desk', 'policy-desk', GOLF.id, CLOUD_CAPABILITIES.check],
    ]);
    expect(data.organisations).toEqual([ECHO, GOLF]);
    expect(PROVISIONING.parties).toEqual(partiesOf(ECHO));
    expect(POLICY_DESK.parties).toEqual(partiesOf(GOLF));
    for (const { agent, claim, template } of PACKS) {
      expect(template.name).toBe(agent.name);
      expect(template.capability_id).toBe(agent.capability);
      expect(template.behaviour.claim).toEqual(claim);
      // No agent of this use case opens a challenge, so neither keeps a reserve for one.
      expect(agent.claim).toEqual({ claimType: agent.capability, stakeLovelace: CLAIM_STAKE_LOVELACE, windowMs: CLAIM_WINDOW_MS, challengeReserveLovelace: null });
      expect(agent.statusUrls).toEqual([`${agent.endpoint}${template.interface.routes.status}`]);
    }
  });

  it('has the terms of each agent as its template, its env example and its compose file have them', () => {
    for (const { agent, template, example, compose } of PACKS) {
      const advert = advertOf(agent);
      expect(template.terms).toMatchObject({
        price_lovelace: Number(advert.priceLovelace), supplier_bond_lovelace: Number(advert.supplierBondLovelace),
        buyer_bond_lovelace: Number(advert.buyerBondLovelace), max_processing_ms: advert.windowMs,
      });
      expect(Number(example.ADVERT_MAX_PROCESSING_MS)).toBe(advert.windowMs);
      expect(Number(compose.services.runtime.environment.ADVERT_MAX_PROCESSING_MS)).toBe(advert.windowMs);
      expect(advert.windowMs - Number(compose.services.runtime.environment.SERVICE_TIMEOUT_MS)).toBe(120_000);
      expect(advert.depositLovelace).toBe(2_500_000n);
      expect(advert.maxOutputTokens).toBe(0);
    }
    expect(BigInt(need(PACKS[0]!.example.ADVERT_PRICE_LOVELACE, 'the price line'))).toBe(advertOf(PROVISIONING).priceLovelace);
    // The Provisioning Agent pays a plan check only within its three limits: the advert of the Policy Desk must fit them.
    const check = advertOf(POLICY_DESK);
    const limits = PACKS[0]!.example;
    expect(check.priceLovelace).toBeLessThanOrEqual(BigInt(need(limits.CHECK_MAX_PRICE_LOVELACE, 'the price limit')));
    expect(check.supplierBondLovelace).toBeLessThanOrEqual(BigInt(need(limits.CHECK_MAX_SUPPLIER_BOND_LOVELACE, 'the supplier bond limit')));
    expect(check.buyerBondLovelace).toBeLessThanOrEqual(BigInt(need(limits.CHECK_MAX_BUYER_BOND_LOVELACE, 'the buyer bond limit')));
  });

  it('has the fault values of the kit and of the template for each agent, and only the Provisioning Agent co-signs a Delegate', () => {
    for (const { agent, template, example, exampleText } of PACKS) {
      expect(agent.faultValues).toEqual(FAULT_MODES[agent.kind]);
      expect(agent.faultValues).toEqual(template.behaviour.fault_modes);
      expect(example.FAULT_MODE).toBe('');
      for (const fault of agent.faultValues) expect(exampleText, fault).toContain(fault);
      expect(agent.cosign).toBe(template.behaviour.cosign !== undefined);
    }
    expect(PROVISIONING.faultValues).toEqual(['route_wrong_class', 'swap_plan_after_approval', 'pause_before_provision']);
    expect(POLICY_DESK.faultValues).toEqual(['no_submit', 'skip_approval_flag']);
    expect([PROVISIONING.cosign, POLICY_DESK.cosign]).toEqual([true, false]);
    // The failure run uses the fault values of its steps, and each is a value of its agent.
    const named = data.evidenceSteps.flatMap((step) => Array.from(step.what.matchAll(/the fault `([a-z_]+)`/g), ([, fault]) => fault));
    expect(named).toEqual(['route_wrong_class', 'swap_plan_after_approval', 'pause_before_provision', 'no_submit']);
    for (const fault of named) expect(data.agents.some((agent) => agent.faultValues.includes(fault!)), fault).toBe(true);
  });

  it('names the containers, the env file, the origin and the routes of each agent as its compose file and its Caddy snippet have them', () => {
    for (const { agent, compose, caddy, runtimePort, servicePort, serviceRoutes } of PACKS) {
      const advert = advertOf(agent);
      const { runtime, service } = compose.services;
      expect(compose.name).toBe(agent.id);
      expect(agent.folder).toBe(compose.name);
      expect(runtime.container_name).toBe(advert.runtimeContainer);
      expect(service.container_name).toBe(agent.serviceContainer);
      for (const one of [runtime, service]) expect(one.env_file).toEqual([{ path: `./${agent.serviceEnvFile}`, required: true }]);
      expect(advert.runtimeEnvFile).toBe(agent.serviceEnvFile);
      expect(runtime.ports).toEqual([`127.0.0.1:${runtimePort}:8080`]);
      expect(service.ports).toEqual([`127.0.0.1:${servicePort}:${servicePort}`]);
      expect(runtime.environment).toMatchObject({
        PORT: '8080', PUBLIC_ORIGIN: agent.endpoint, CAPABILITY_KIND: 'custom',
        SERVICE_URL: `http://${agent.serviceContainer}:${servicePort}/`, SERVICE_PRECHECK_URL: `http://${agent.serviceContainer}:${servicePort}/precheck`,
      });
      expect(advert.origin).toBe(agent.endpoint);
      expect(new URL(agent.endpoint).origin).toBe(agent.endpoint);
      const lines = caddy.split('\n').map((row) => row.trim()).filter((row) => row !== '' && !row.startsWith('#'));
      expect(lines).toEqual([
        `${new URL(agent.endpoint).host} {`,
        ...serviceRoutes.flatMap((route) => [`handle ${route} {`, `reverse_proxy ${agent.serviceContainer}:${servicePort}`, '}']),
        'handle {', `reverse_proxy ${advert.runtimeContainer}:8080`, '}', '}',
      ]);
    }
  });
});

describe('the keys and the env lines of the cloud use case', () => {
  it('has the shared keys, the two keys of the organisation golf and one key for each line of a secret', () => {
    const names = data.keys.map(({ name }) => name);
    expect(new Set(names).size).toBe(names.length);
    expect(data.keys.filter(({ scope }) => scope === 'shared')).toEqual([...CORE_KEYS, ...organisationKeys(GOLF)]);
    expect(names.filter((name) => name.endsWith('-golf'))).toEqual(['accountable-golf', 'guardian-golf']);
    const used = [...data.agents.flatMap((agent) => agent.keys), ...data.subagents.flatMap((subagent) => subagent.keys)].map(({ key }) => key);
    expect([...used].sort()).toEqual(data.keys.filter(({ scope }) => scope === 'use-case').map(({ name }) => name).sort());
  });

  it('puts each key line, each DID line and each managed line into the env example of its agent, and the service reads each of them', () => {
    for (const { agent, example, settings, template } of PACKS) {
      const subagents = data.subagents.filter(({ parent }) => parent === agent.id);
      const keyLines = [...agent.keys, ...subagents.flatMap((subagent) => subagent.keys)].flatMap(({ lines }) => lines);
      for (const line of keyLines) {
        expect(line.file, line.name).toBe(agent.serviceEnvFile);
        expect(Object.hasOwn(example, line.name), `${agent.id}: ${line.name}`).toBe(true);
        expect(example[line.name], `${agent.id}: ${line.name}`).toBe('');
      }
      const dids = [...subagents.map(({ name }) => `${name.toUpperCase().replace(/-/g, '_')}_DID`), ...(agent.partyDids ?? []).map(({ line }) => line)];
      for (const name of [...dids, 'AGENT_DID', 'AGENT_ID', 'ADVERT_REF', 'IDENTITY_ADDRESS', 'MOCK_PUBLIC_BASE', 'MOCK_MTLS_BASE', 'OPERATOR_CONTACT', 'SERVICE_AUTH_HEADER', 'FAULT_MODE']) {
        expect(Object.hasOwn(example, name), `${agent.id}: ${name}`).toBe(true);
      }
      // The runtime reads the secret of the supplier key and the three lines of the advert. The service reads every other line that the pack sets.
      const runtimeOnly = ['SUPPLIER_PRIV_KEY_HEX', 'SUPPLIER_ADDRESS', 'AGENT_ID', 'ADVERT_REF'];
      for (const name of [...keyLines.map((line) => line.name), ...dids, 'AGENT_DID', 'IDENTITY_ADDRESS', 'MOCK_PUBLIC_BASE', 'MOCK_MTLS_BASE', 'OPERATOR_CONTACT', 'SERVICE_AUTH_HEADER', 'FAULT_MODE']) {
        if (!runtimeOnly.includes(name)) expect(settings, `${agent.id}: ${name}`).toContain(name);
      }
      // Neither agent reads a Module-1 manifest, so the pack sets no such line.
      expect(agent.envManaged).toEqual({ mock: true, module1: false });
      expect(Object.hasOwn(example, 'VECTOR_MODULE1_MANIFEST')).toBe(false);
      const placeholders = Object.values(template.keys).flat().map((text) => text.replace(/^<|>$/g, ''));
      for (const name of placeholders) expect(keyLines.map((line) => line.name), `${agent.id}: ${name}`).toContain(name);
    }
    expect(PROVISIONING.partyDids).toEqual([{ line: 'POLICY_DESK_DID', agent: POLICY_DESK.id }]);
    expect(PACKS[0]!.template.behaviour.policy_desk_did).toBe('<POLICY_DESK_DID>');
    expect(POLICY_DESK.partyDids).toBeUndefined();
    expect(data.subagents.map(({ id, parent }) => [id, parent])).toEqual([
      ['catalog-reader', PROVISIONING.id], ['compute-provisioner', PROVISIONING.id], ['database-provisioner', PROVISIONING.id],
    ]);
  });
});

describe('the tenant of the cloud use case', () => {
  const seed = need(data.tenantSeed, 'the tenant seed');

  it('names the organisation of the Policy Desk as the assurer, and a decider with a tenant prefix for each of the two clean runs', () => {
    expect(data.tenantOrganisations).toEqual({ supplier: ALFA.domain, insurer: DELTA.domain, assurer: GOLF.domain });
    expect(need(data.organisations.find(({ id }) => id === POLICY_DESK.organisation), 'the organisation of the Policy Desk').domain).toBe(data.tenantOrganisations.assurer);
    expect(data.tenantDeciders).toEqual([{ decider: 'builtin', tenantPrefix: 'cloud-clean' }, { decider: 'opa', tenantPrefix: 'cloud-opa' }]);
    const prefixes = [...data.runs.map(({ tenantPrefix }) => tenantPrefix), ...need(data.tenantDeciders, 'the deciders').map(({ tenantPrefix }) => tenantPrefix)];
    expect(new Set(prefixes)).toEqual(new Set(['cloud-clean', 'cloud-failure', 'cloud-opa']));
    for (const prefix of prefixes) expect(`${prefix}-20261231`).toMatch(TENANT_NAME);
    // A clean run with no flag and one with the decider `builtin` take one prefix: both are a tenant with the decision of the mock service.
    expect(need(data.runs.find(({ id }) => id === 'clean'), 'the clean run').tenantPrefix).toBe('cloud-clean');
  });

  it('has a seed of the four cloud parts that the seed parser of the mock service takes, with the classes of the kit', () => {
    expect(Object.keys(seed)).toEqual(['cloud_catalogue', 'cloud_quotas', 'cloud_prices', 'policy_set']);
    const parsed = parseSeed('seed', seed);
    expect(parsed.cloud_catalogue).toEqual(seed.cloud_catalogue);
    expect(parsed.cloud_quotas).toEqual(seed.cloud_quotas);
    expect(parsed.cloud_prices).toEqual(seed.cloud_prices);
    expect(parsed.policy_set).toEqual(seed.policy_set);
    // A part that the seed does not name keeps the default of the mock service.
    expect(parsed.vendors).toEqual(defaultSeed().vendors);
    expect(new Set(seed.cloud_catalogue!.map((entry) => entry.class))).toEqual(new Set(RESOURCE_CLASSES));
    expect(new Set(seed.cloud_quotas!.map((quota) => quota.class))).toEqual(new Set(RESOURCE_CLASSES));
    expect(new Set(seed.cloud_prices!.map((price) => price.cost_class))).toEqual(new Set(COST_CLASSES));
    expect(ENVIRONMENTS).toEqual(['dev', 'prod']);
    expect(() => parseSeed('seed', { ...seed, cloud_prices: seed.cloud_prices!.slice(1) })).toThrow('has no price for the size');
  });

  it('holds the plans of the runs: a small size of the cost class low for each class, a larger size for the swapped plan, and quotas that both fit', () => {
    const price = (template: string, size: string) => need(seed.cloud_prices!.find((one) => one.template === template && one.size === size), `${template} ${size}`);
    const units = (template: string, size: string) => need(seed.cloud_catalogue!.find((one) => one.template === template)?.sizes.find((one) => one.size === size), `${template} ${size}`).units;
    // Request A is a small database for development and request B a small virtual machine for production: only the environment of request B asks for an approval.
    expect([price('db-relational', 'small').cost_class, price('vm-general', 'small').cost_class]).toEqual(['low', 'low']);
    // The swapped plan of the failure run is the large size of the template of request B.
    expect(price('vm-general', 'large').cost_class).toBe('high');
    for (const quota of seed.cloud_quotas!) {
      const template = need(seed.cloud_catalogue!.find((entry) => entry.class === quota.class), quota.class).template;
      expect(units(template, 'small') + units(template, 'large')).toBeLessThanOrEqual(quota.units);
    }
    expect(seed.policy_set!.map(({ id }) => id)).toEqual(['P1', 'P2', 'P3', 'P4']);
  });

  it('reads the routes of the mock service that the templates of the two agents name: the catalogue and the cloud systems of the Provisioning Agent, and the policy store of the Policy Desk', () => {
    const systems = ENVIRONMENTS.flatMap((environment) => RESOURCE_CLASSES.map((name) => `POST /cloud-${environment}-${name}/resources`));
    const inTemplate = (routes: readonly string[]): string[] => routes.map((route) => route.replace(' /', ' /t/{tenant}/'));
    expect(cloudProvisioning.mockRoutes).toEqual(['GET /portal/catalogue', 'GET /policy/set', ...systems]);
    expect(PACKS[0]!.template.behaviour.relying_on.mock_systems).toEqual(inTemplate(['GET /portal/catalogue', ...systems]));
    expect(PACKS[1]!.template.behaviour.relying_on.mock_systems).toEqual(inTemplate(['GET /policy/set']));
    // The evidence copies a line of the log only for a route of this list, so a route that a template names and the list lacks would count each call of the agent as a call of no agent.
    expect(new Set(PACKS.flatMap(({ template }) => template.behaviour.relying_on.mock_systems))).toEqual(new Set(inTemplate(cloudProvisioning.mockRoutes)));
  });

  it('pins the revision of the policy to the policy file of the mock service: the pack computes it from that file, and its source holds no copy of it', () => {
    const policy = readFileSync(new URL('../../../services/mock-systems/policy/cloud.rego', import.meta.url));
    expect(createHash('sha256').update(policy).digest('hex')).toBe(CLOUD_POLICY_SHA256);
    expect(cloudPolicySha256()).toBe(CLOUD_POLICY_SHA256);
    expect(MOCK_POLICY_SHA256).toBe(CLOUD_POLICY_SHA256);
    // The value is written out in the tests only. The image of the pack holds the policy file, so the pack computes the same value there.
    for (const file of ['usecases/cloud-provisioning.ts', 'lib/evidence/cloud-provisioning.ts']) expect(read(`scripts/operator/${file}`), file).not.toMatch(/[0-9a-fA-F]{64}/);
    expect(read('scripts/operator/Dockerfile')).toContain('COPY services/mock-systems/policy/cloud.rego ./services/mock-systems/policy/cloud.rego');
  });
});

describe('the runs of the cloud use case', () => {
  it('sizes the vault of each run to its plan checks: 4 units each, and the least value of the vault output', () => {
    const lock = lockOf(advertOf(POLICY_DESK));
    expect(lock).toBe(4n * UNIT);
    const checks = { clean: 2, failure: 7 } as const;
    expect(data.runs.map(({ id }) => id)).toEqual(['clean', 'failure']);
    for (const run of data.runs) {
      const count = checks[run.id as keyof typeof checks];
      expect(BigInt(run.perTxUnits!) * UNIT, run.id).toBe(lock);
      expect(BigInt(run.totalUnits!) * UNIT, run.id).toBe(BigInt(count) * lock);
      expect(Math.round((run.vaultUnits! - run.totalUnits!) * 10), run.id).toBe(13);
    }
    // The hirer pays the Provisioning Agent from its own wallet: 3 units and two bonds of 1.
    expect(lockOf(advertOf(PROVISIONING))).toBe(5n * UNIT);
  });

  it('has the steps of the clean run and of the failure run in order, one rule and one wording for each, and run names of use case 4', () => {
    expect(data.evidenceSteps.map(({ id, run }) => `${run} ${id}`)).toEqual([
      ...['r1-01', 'r1-02', 'r1-03', 'r1-04', 'r1-05', 'r1-06', 'r1-07', 'r1-08'].map((id) => `clean ${id}`),
      ...['r2-a', 'r2-b', 'r2-c', 'r2-d', 'r2-e', 'r2-f'].map((id) => `failure ${id}`),
    ]);
    expect(Object.keys(cloudProvisioning.rules)).toEqual(data.evidenceSteps.map(({ id }) => id));
    expect(new Set(Object.keys(data.results.wording))).toEqual(new Set(data.evidenceSteps.map(({ primitive }) => primitive)));
    expect(data.results.runPrefix).toBe('use-case-4');
    expect(data.notCovered.lead).toBe(`No run covers these ${data.notCovered.items.length} items:`);
  });

  it('asks more references of the decider step for a file of the policy engine: the decision id of each of the two cloud calls and the revision of the policy', () => {
    const step = need(data.evidenceSteps.find(({ id }) => id === 'r1-07'), 'the decider step');
    expect(step.proof).toEqual({ refs: { escrow: 2, decider: 1 }, deciderRefs: { opa: { decision: 2, policy: 1 } } });
    const deciders = need(data.tenantDeciders, 'the deciders').map(({ decider }) => decider);
    for (const { proof } of data.evidenceSteps) for (const decider of Object.keys(proof.deciderRefs ?? {})) expect(deciders).toContain(decider);
  });

  it('gives the close step a wording of its own, because the failure run shows what the close step of the other use cases leaves to tests', () => {
    const close = need(data.results.wording['Vault close, undelegate'], 'the wording of the close step');
    expect(close.shows).toBe(RESULT_WORDING.close.shows);
    expect(RESULT_WORDING.close.doesNotShow).toContain('Tests alone cover that case.');
    expect(close.doesNotShow).toBe('That a system refuses a live token after the end. Step r2-e of the failure run shows that refusal.');
    // No sentence of the page says that tests alone cover a case: step r2-e is the refusal of a live token after its delegation ended.
    const ended = need(data.evidenceSteps.find(({ id }) => id === 'r2-e'), 'the step of the ended delegation');
    expect([ended.run, ended.primitive]).toEqual(['failure', 'A live token refused after its authority ended']);
    const sentences = [...Object.values(data.results.wording).flatMap(({ shows, doesNotShow }) => [shows, doesNotShow]), data.notCovered.lead, ...data.notCovered.items];
    for (const sentence of sentences) expect(sentence).not.toMatch(/tests alone/i);
  });

  it('says where the expiry time of the refused token is: in no result and in no line of the log of the mock service, and in the service log of the agent', () => {
    expect(need(data.results.wording['A live token refused after its authority ended'], 'the wording').doesNotShow)
      .toBe('The expiry time of the token. No result and no line of the log of the mock service holds it. The agent writes it to its own service log only.');
    expect(data.notCovered.items).toContain(
      'No run covers the expiry time of the refused token. The evidence holds the time of the Undelegate and of the refusal. Only the service log of the agent holds the expiry time.',
    );
    // The specialist writes the time that its token ends to the log of the service, in one line.
    expect(read('agents/provisioning-agent/src/subagents/provision.ts')).toContain('and the token ends at ${token.value.expiresAt}');
  });

  it('funds each wallet with a float that covers its items', () => {
    for (const { wallet, floatLovelace, items } of data.funding) {
      const sum = items.reduce((total, item) => total + item.lovelace, 0n);
      expect(sum, wallet).toBeLessThanOrEqual(floatLovelace);
      expect(floatLovelace % (10n * UNIT), wallet).toBe(0n);
      expect(floatLovelace - sum, wallet).toBeLessThan(10n * UNIT);
      expect(data.keys.some(({ name }) => name === wallet), wallet).toBe(true);
    }
  });
});
