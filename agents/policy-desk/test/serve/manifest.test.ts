// agents/policy-desk/test/serve/manifest.test.ts
// The manifest of the Policy Desk: the same bytes for every setting of the fault switch and on every render; the terms and the lock of the advert; the claim, the gaps and the members, with no controller
// and no secret; the request schema; and the template, which is the render of the same builder with placeholders. No test here starts a service.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { rawHexToBech32 } from '@vsa/buyer-core';
import { CLOUD_CAPABILITIES, POLICY_DESK_CLAIM, parsePlan } from '@vsa/usecase-kit/cloud';
import { faultGap, parseBehaviourAdditions, renderManifest } from '@vsa/usecase-kit/manifest';
import { MAX_REQUEST_BYTES, PLANCHECK_SCHEMA, parsePlanCheck } from '@vsa/usecase-kit/protocol';
import { CONTROLLER_GAP, GAPS, NOT_SHOWN_GAP, PAGE_GAPS } from '../../src/serve/gaps.ts';
import { AGENT_NAME, REQUEST_SCHEMA, SPEC_URL, TEMPLATE_ENV, manifestFromEnv, renderTemplate } from '../../src/serve/manifest.ts';
import type { PolicyDeskManifest } from '../../src/serve/manifest.ts';
import { BOND_LOVELACE, MIN_PROCESSING_WINDOW_MS, PRICE_LOVELACE } from '../../src/serve/settings.ts';
import { PLAN_VALUE } from '../job/samples.ts';
import { AGENT_DID, CONTACT, SERVICE, SUPPLIER, TOKEN, envWith, message } from './support.ts';

type Over = Readonly<Record<string, string | undefined>>;

const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');
const here = (file: string): URL => new URL(`../../${file}`, import.meta.url);
/** The settings of the deployment, with the key hash of the service that the start puts in, so that the builder reads it as it reads the other public settings. */
const settings = (over: Over = {}): NodeJS.ProcessEnv => envWith({ POLICY_DESK_SERVICE_PKH: SERVICE.pkh, POLICY_DESK_SERVICE_PRIV_KEY_HEX: undefined, SERVICE_AUTH_HEADER: undefined, ...over });
const served = (over: Over = {}) => {
  const rendered = renderManifest('policy-desk', (setting) => manifestFromEnv({ ...settings(over), FAULT_MODE: setting }));
  if (!rendered.ok) throw new Error(`${rendered.code}: ${rendered.detail}`);
  return rendered.value;
};
const manifestOf = (over: Over = {}): PolicyDeskManifest => JSON.parse(served(over).text);

/** Every member name of a value, at any depth. A list has no member names. */
function memberNames(value: unknown): string[] {
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, member]) => (Array.isArray(value) ? [] : [key]).concat(memberNames(member)));
}

describe('the bytes of the manifest', () => {
  test('are the same for the empty fault setting and for each fault value: the kit renders every setting and gives one text and one hash', () => {
    const seen: string[] = [];
    const rendered = renderManifest('policy-desk', (setting) => { seen.push(setting); return manifestFromEnv({ ...settings(), FAULT_MODE: setting }); });
    expect(rendered.ok).toBe(true);
    expect(new Set(seen)).toStrictEqual(new Set(['', 'no_submit', 'skip_approval_flag']));
    for (const value of ['no_submit', 'skip_approval_flag']) expect(JSON.stringify(manifestFromEnv({ ...settings(), FAULT_MODE: value }))).toBe(JSON.stringify(manifestFromEnv(settings())));
  });

  test('are the same on every render, and the hash is the SHA-256 of the text that the service serves', () => {
    const first = served();
    for (const next of [served(), served()]) expect(next).toStrictEqual(first);
    expect(first.sha256).toBe(sha256(first.text));
  });

  test('a builder that lets the fault setting in, or that names a fault value in another place, is refused by the kit', () => {
    const leaking = renderManifest('policy-desk', (setting) => ({ ...manifestFromEnv(settings()), description: `fault ${setting}` }));
    expect(leaking.ok ? 'ok' : leaking.code).toBe('manifest_changes_with_fault');
    for (const value of ['no_submit', 'skip_approval_flag']) {
      const named = renderManifest('policy-desk', () => ({ ...manifestFromEnv(settings()), description: `the fault is ${value}` }));
      expect(named.ok ? 'ok' : named.code, value).toBe('manifest_names_fault');
    }
  });

  test('name each fault value in its two places only: the list of possible values and the one gap sentence, and no member says which value is active', () => {
    const { text } = served();
    for (const value of ['no_submit', 'skip_approval_flag']) expect(text.split(value), value).toHaveLength(3);
    expect(text).not.toMatch(/"fault_mode"\s*:/);
    const manifest = manifestOf();
    expect(manifest.behaviour.fault_modes).toStrictEqual(['no_submit', 'skip_approval_flag']);
    expect(manifest.gaps.filter((gap) => gap.includes('no_submit'))).toStrictEqual([faultGap('policy-desk')]);
  });
});

describe('the members of the manifest', () => {
  test('are the name, the capability, the operator, the identity, the keys, the terms and the links of the Policy Desk', () => {
    const manifest = manifestOf();
    expect([manifest.schema, manifest.name, manifest.capability_id, manifest.version]).toStrictEqual(['vector.agent-manifest.v2', 'Policy Desk', 'platform.policy.check.v1', '0.1.0']);
    expect([AGENT_NAME, CLOUD_CAPABILITIES.check]).toStrictEqual([manifest.name, manifest.capability_id]);
    expect(manifest.operator).toStrictEqual({ name: 'Apex Fusion Foundation', contact: CONTACT });
    expect(manifest.identity.did).toBe(AGENT_DID);
    expect(manifest.identity.supplier_key).toBe(`${AGENT_DID}#${SUPPLIER.pkh}`);
    expect(manifest.keys).toStrictEqual({ supplier_pkh: SUPPLIER.pkh, pub_key_hex: SUPPLIER.pubKeyHex, service_pkh: SERVICE.pkh });
    expect(manifest.interface.routes).toStrictEqual({ job: '/v1/job', status: '/status', capability: '/capability' });
    expect(manifest.interface.response_schema).toStrictEqual({ $ref: `${SPEC_URL}#response` });
    expect(manifest.status).toStrictEqual({ chip: 'proposed', since: '2026-12-10' });
    expect(manifest.links.spec).toBe('https://github.com/Apex-Fusion/vector-service-agents/blob/main/specs/policy-desk.md');
  });

  test('give the terms of the advert: the price of 2, a bond of 1 on each side, so a lock of 4 million lovelace, and the window of 480 s', () => {
    const { terms } = manifestOf();
    expect(terms).toStrictEqual({
      price_lovelace: PRICE_LOVELACE, supplier_bond_lovelace: BOND_LOVELACE, buyer_bond_lovelace: BOND_LOVELACE, max_processing_ms: MIN_PROCESSING_WINDOW_MS, input_limits: { request_bytes: MAX_REQUEST_BYTES },
    });
    expect(terms.price_lovelace + terms.supplier_bond_lovelace + terms.buyer_bond_lovelace).toBe(4_000_000);
    expect(manifestOf({ ADVERT_MAX_PROCESSING_MS: '600000' }).terms.max_processing_ms).toBe(600_000);
  });

  test('hold the three statements of the claim of the kit, the model limits, and the routes that the agent relies on, and the kit reads the additions back', () => {
    const { behaviour } = manifestOf();
    expect(behaviour.claim.statements).toStrictEqual(POLICY_DESK_CLAIM.statements.map(({ id, text }) => ({ id, text })));
    expect(behaviour.model).toStrictEqual({ allowlist: ['deepseek/deepseek-v4-flash'], max_price_lovelace: 1_000_000 });
    expect(behaviour.relying_on).toStrictEqual({
      mock_systems: ['GET /t/{tenant}/policy/set'], gateway_routes: ['POST /spiffe/nonce', 'POST /spiffe/x509-svid', 'GET /1.0/identifiers/{did}'],
    });
    const { data_handling: _data, third_parties: _third, ...additions } = behaviour;
    expect(parseBehaviourAdditions('policy-desk', additions).ok).toBe(true);
  });

  test('state the gaps of the page, the gap of the keys, what no run shows, and the one sentence of the kit about the fault switch, in that order', () => {
    const { gaps } = manifestOf();
    expect(gaps).toStrictEqual([...PAGE_GAPS, CONTROLLER_GAP, NOT_SHOWN_GAP, faultGap('policy-desk')]);
    expect(gaps).toStrictEqual([...GAPS]);
    expect(PAGE_GAPS).toHaveLength(7);
  });

  test('name no controller, no address of the mock service and no secret: not the service key, not the token, and no setting that holds one', () => {
    const { text } = served();
    expect(memberNames(JSON.parse(text)).filter((name) => /controller|priv|secret|token|auth/i.test(name))).toStrictEqual([]);
    for (const secret of [SERVICE.privateKeyHex, rawHexToBech32(SERVICE.privateKeyHex), TOKEN.slice('Bearer '.length), 'mock.example.test', 'mock-mtls.example.test']) expect(text.toLowerCase()).not.toContain(secret);
  });

  test('refuse a service key hash that is the supplier key hash, and a DID or a key of another form, by the name of its setting', () => {
    expect(message(() => manifestFromEnv(settings({ POLICY_DESK_SERVICE_PKH: SUPPLIER.pkh })))).toMatch(/^environment variable POLICY_DESK_SERVICE_PKH names the supplier key/);
    expect(message(() => manifestFromEnv(settings({ POLICY_DESK_SERVICE_PKH: undefined })))).toMatch(/^environment variable POLICY_DESK_SERVICE_PKH is required/);
    expect(message(() => manifestFromEnv(settings({ AGENT_DID: 'did:vector:abc' })))).toMatch(/^environment variable AGENT_DID /);
    expect(() => manifestFromEnv(settings())).not.toThrow();
  });
});

describe('the request schema', () => {
  const properties = REQUEST_SCHEMA.properties;
  const plan = properties.plan.properties;

  test('lists the members of the message and of the plan as the parsers of the kit take them, with no member that is not listed', () => {
    const golden = { schema: PLANCHECK_SCHEMA, sender_did: AGENT_DID, delegation: 'cd'.repeat(32), plan: PLAN_VALUE };
    expect(parsePlanCheck(golden).ok).toBe(true);
    expect(parsePlan(golden.plan).ok).toBe(true);
    expect(Object.keys(golden)).toStrictEqual(REQUEST_SCHEMA.required);
    expect(Object.keys(golden.plan)).toStrictEqual(properties.plan.required);
    expect(Object.keys(plan)).toStrictEqual(properties.plan.required);
    expect([REQUEST_SCHEMA.additionalProperties, properties.plan.additionalProperties]).toStrictEqual([false, false]);
    expect(parsePlanCheck({ ...golden, extra: 1 }).ok).toBe(false);
    expect(parsePlan({ ...golden.plan, extra: 1 }).ok).toBe(false);
  });

  test('gives each text member the pattern that the parser of the plan holds, and each closed member the values that it takes', () => {
    const rows: Array<[string, string, string[], string[]]> = [
      ['tenant', plan.tenant.pattern, ['run1', 'a', `a${'-'.repeat(47)}`], ['RUN1', '', '-run1', 'run_1', 'a'.repeat(49)]],
      ['request_id', plan.request_id.pattern, ['run1-req-a', 'A.b_c-1'], ['', '-a', 'a b', 'a'.repeat(65)]],
      ['template', plan.template.pattern, ['pg-standard'], ['pg standard', '\u212a8s']],
      ['size', plan.size.pattern, ['small'], ['', '.small']],
    ];
    for (const [member, pattern, accepted, refused] of rows) {
      const form = new RegExp(pattern);
      for (const text of accepted) expect([form.test(text), parsePlan({ ...PLAN_VALUE, [member]: text }).ok], `${member} ${text}`).toStrictEqual([true, true]);
      for (const text of refused) expect([form.test(text), parsePlan({ ...PLAN_VALUE, [member]: text }).ok], `${member} ${JSON.stringify(text)}`).toStrictEqual([false, false]);
    }
    for (const [member, values] of [['class', plan.class.enum], ['environment', plan.environment.enum], ['cost_class', plan.cost_class.enum]] as const) {
      for (const value of values) expect(parsePlan({ ...PLAN_VALUE, [member]: value }).ok, `${member} ${value}`).toBe(true);
      expect(parsePlan({ ...PLAN_VALUE, [member]: 'other' }).ok, member).toBe(false);
    }
  });
});

describe('the template', () => {
  test('is the render of the builder with placeholders, and agent.json.template equals it', () => {
    const template = renderTemplate();
    expect(readFileSync(here('agent.json.template'), 'utf8')).toBe(template);
    expect(template.endsWith('}\n')).toBe(true);
    expect(renderTemplate()).toBe(template);
  });

  test('names a placeholder for each value that the operator gives, and for nothing else', () => {
    const template = renderTemplate();
    const found = [...new Set(template.match(/<[A-Z][A-Z0-9_]*>/g) ?? [])].sort();
    expect(found).toStrictEqual(['<AGENT_DID>', '<OPERATOR_CONTACT>', '<POLICY_DESK_SERVICE_PKH>', '<SUPPLIER_PKH>', '<SUPPLIER_PUB_KEY_HEX>']);
    for (const value of Object.values(TEMPLATE_ENV)) if (value.startsWith('<')) expect(found).toContain(value);
    const manifest = JSON.parse(template) as PolicyDeskManifest;
    expect(manifest.identity.supplier_key).toBe('<AGENT_DID>#<SUPPLIER_PKH>');
    expect(manifest.keys).toStrictEqual({ supplier_pkh: '<SUPPLIER_PKH>', pub_key_hex: '<SUPPLIER_PUB_KEY_HEX>', service_pkh: '<POLICY_DESK_SERVICE_PKH>' });
  });

  test('holds the real terms, the claim and the gaps of the manifest, and is never the manifest that a service serves', () => {
    const template = JSON.parse(renderTemplate()) as PolicyDeskManifest;
    expect(template.terms).toStrictEqual(manifestOf().terms);
    expect(template.behaviour.claim.statements.map((statement) => statement.text)).toStrictEqual(POLICY_DESK_CLAIM.statements.map((statement) => statement.text));
    expect(template.behaviour.fault_modes).toStrictEqual(['no_submit', 'skip_approval_flag']);
    expect(template.gaps).toStrictEqual([...GAPS]);
    expect(served().text).not.toMatch(/<[A-Z][A-Z0-9_]*>/);
  });

  test('the kit refuses a served manifest that has a placeholder, and renders the same builder as a template', () => {
    const refused = renderManifest('policy-desk', () => manifestFromEnv(TEMPLATE_ENV));
    expect(refused.ok ? 'ok' : refused.code).toBe('manifest_has_placeholder');
    expect(renderManifest('policy-desk', () => manifestFromEnv(TEMPLATE_ENV), { template: true }).ok).toBe(true);
    const named = renderManifest('policy-desk', () => manifestFromEnv(settings({ OPERATOR_CONTACT: '<OPERATOR_CONTACT>' })));
    expect(named.ok ? 'ok' : named.code).toBe('manifest_has_placeholder');
  });
});
