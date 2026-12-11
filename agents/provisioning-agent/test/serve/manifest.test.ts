// agents/provisioning-agent/test/serve/manifest.test.ts: the manifest of the Provisioning Agent: the same bytes on every render, the same bytes for every fault setting, a template file that equals the
// render of the template, and a hash that is the SHA-256 of the bytes that a server serves. The gaps are the ten sentences of the page and then the one sentence of the kit. The manifest holds no secret, and
// its builder reads the public settings and no other.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { CLOUD_CAPABILITIES, MAX_REQUEST_TEXT_CHARS, PROVISIONING_CLAIM } from '@vsa/usecase-kit/cloud';
import { faultGap, renderManifest } from '@vsa/usecase-kit/manifest';
import { FAULT_MODES, MAX_REQUEST_BYTES } from '@vsa/usecase-kit/protocol';
import { gapsFor } from '../../src/serve/gaps.ts';
import { keyOf } from '../../src/serve/keys.ts';
import { DESCRIPTION, EXECUTE_SCHEMA, PROPOSE_SCHEMA, REQUEST_SCHEMA, SOURCE_URL, SPEC_URL, TEMPLATE_ENV, TENANT_CHARS, manifestFromEnv, renderTemplate } from '../../src/serve/manifest.ts';
import { AGENT_DID, KEY_NUMBERS, KEY_VARIABLES, PKH_VARIABLES, POLICY_DESK_DID, SUBAGENT_DIDS, SUPPLIER, completeEnv, messageOf, rawKey, secretsOf } from './support.ts';

const templateFile = fileURLToPath(new URL('../../agent.json.template', import.meta.url));

/** The environment of the manifest: the complete environment, with the key hashes that the service derives from its keys. */
const manifestEnv = (over: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => completeEnv({
  [PKH_VARIABLES.service]: keyOf(rawKey(KEY_NUMBERS.service)).pkh,
  [PKH_VARIABLES.delegation1]: keyOf(rawKey(KEY_NUMBERS.delegation1)).pkh,
  [PKH_VARIABLES.delegation2]: keyOf(rawKey(KEY_NUMBERS.delegation2)).pkh,
  ...over,
});

const render = (env: NodeJS.ProcessEnv = manifestEnv()) => {
  const rendered = renderManifest('provisioning-agent', (setting) => manifestFromEnv({ ...env, FAULT_MODE: setting }));
  if (!rendered.ok) throw new Error(`${rendered.code}: ${rendered.detail}`);
  return rendered.value;
};

/** The manifest of the render, as the data that a hirer reads. */
const parsed = (env: NodeJS.ProcessEnv = manifestEnv()): unknown => JSON.parse(render(env).text);

/** The member at a path of a value, or `undefined` when a step of the path is no member. */
const at = (value: unknown, ...path: readonly (string | number)[]): unknown =>
  path.reduce<unknown>((current, step) => (typeof current === 'object' && current !== null ? Reflect.get(current, step) : undefined), value);

/** Every name of a member, at any depth of a JSON value. */
function memberNames(value: unknown, into: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) for (const entry of value) memberNames(entry, into);
  else if (typeof value === 'object' && value !== null) {
    for (const [name, entry] of Object.entries(value)) {
      into.add(name);
      memberNames(entry, into);
    }
  }
  return into;
}

/** An environment that records every name that is read from it, and every enumeration of it. */
function recording(env: NodeJS.ProcessEnv): { readonly env: NodeJS.ProcessEnv; readonly read: Set<string> } {
  const read = new Set<string>();
  const proxy = new Proxy(env, {
    get: (target, name) => {
      if (typeof name === 'string') read.add(name);
      return Reflect.get(target, name);
    },
    ownKeys: (target) => {
      read.add('<enumerated>');
      return Reflect.ownKeys(target);
    },
  });
  return { env: proxy, read };
}

describe('the bytes of the manifest', () => {
  test('are the same on every render, and the hash is the SHA-256 of the text', () => {
    const [first, second] = [render(), render()];
    expect(second.text).toBe(first.text);
    expect(second.sha256).toBe(first.sha256);
    expect(first.sha256).toBe(createHash('sha256').update(first.text, 'utf8').digest('hex'));
    expect(JSON.stringify(manifestFromEnv(manifestEnv()))).toBe(first.text);
  });

  test('are the same for the empty setting, for each fault value of the agent, and for a value that no kind lists', () => {
    const env = manifestEnv();
    const clean = JSON.stringify(manifestFromEnv({ ...env, FAULT_MODE: '' }));
    for (const value of [...FAULT_MODES['provisioning-agent'], undefined, 'skip_approval_flag', 'zq9-marker-value']) expect(JSON.stringify(manifestFromEnv({ ...env, FAULT_MODE: value }))).toBe(clean);
    expect(render(env).text).toBe(clean);
  });

  test('change with a setting of the manifest and with nothing else', () => {
    const base = render().sha256;
    for (const change of [{ LLM_MODEL_ALLOWLIST: 'other/model' }, { AGENT_DID: `did:vector:${'c3'.repeat(32)}` }, { ADVERT_PRICE_LOVELACE: '4000000' }, { ADVERT_MAX_PROCESSING_MS: '3000000' }, { POLICY_DESK_DID: `did:vector:${'d9'.repeat(32)}` }]) {
      expect(render(manifestEnv(change)).sha256, Object.keys(change)[0]).not.toBe(base);
    }
    const unrelated = { PORT: '9999', HOST: 'localhost', MOCK_PUBLIC_BASE: 'https://other.example', CATALOG_READER_DID: `did:vector:${'d1'.repeat(32)}`, CHECK_MAX_PRICE_LOVELACE: '3000000', PAUSE_BEFORE_PROVISION_MS: '5000' };
    expect(render(manifestEnv(unrelated)).sha256).toBe(base);
  });

  test('hold the fault values in the two places of the kit only: the list of the possible values and the one gap sentence, and no member fault_mode', () => {
    const manifest = parsed();
    const text = render().text;
    expect(at(manifest, 'behaviour', 'fault_modes')).toStrictEqual(['route_wrong_class', 'swap_plan_after_approval', 'pause_before_provision']);
    const sentence = faultGap('provisioning-agent');
    expect(sentence).not.toBeNull();
    expect((at(manifest, 'gaps') as string[]).at(-1)).toBe(sentence);
    expect(text).not.toMatch(/"fault_mode"\s*:/);
    for (const other of ['skip_approval_flag', 'no_submit', 'invert_scores']) expect(text).not.toContain(other);
  });

  test('are made by a builder that reads the public settings of the manifest and no other, and never a key, the token, a subagent or the fault switch', () => {
    const env = manifestEnv({ FAULT_MODE: 'route_wrong_class' });
    const spy = recording(env);
    const text = JSON.stringify(manifestFromEnv(spy.env));
    expect([...spy.read].sort()).toStrictEqual([
      'ADVERT_EXPLORER_URL', 'ADVERT_MAX_PROCESSING_MS', 'ADVERT_PRICE_LOVELACE', 'AGENT_DID', 'AGENT_STATUS_CHIP', 'AGENT_STATUS_SINCE', 'AGENT_VERSION', 'IDENTITY_ADDRESS', 'IDENTITY_POLICY_ID',
      'LLM_MAX_PRICE_LOVELACE', 'LLM_MODEL_ALLOWLIST', 'OPERATOR_CONTACT', 'POLICY_DESK_DID', 'PROVISIONING_DELEGATION_1_PKH', 'PROVISIONING_DELEGATION_2_PKH', 'PROVISIONING_SERVICE_PKH', 'SUPPLIER_PKH',
      'SUPPLIER_PUB_KEY_HEX',
    ]);
    for (const secret of [...Object.values(KEY_VARIABLES), 'SERVICE_AUTH_HEADER', 'FAULT_MODE']) expect(spy.read.has(secret)).toBe(false);
    const lower = text.toLowerCase();
    for (const secret of secretsOf(env)) expect(lower).not.toContain(secret.toLowerCase());
    for (const did of Object.values(SUBAGENT_DIDS)) expect(text).not.toContain(did);
  });
});

describe('the template', () => {
  test('is the render of the template environment, byte for byte: indented JSON with a line break at the end and placeholders for the operator values', () => {
    const file = readFileSync(templateFile, 'utf8');
    expect(file).toBe(renderTemplate());
    expect(file.endsWith('}\n')).toBe(true);
    const placeholders = [
      'OPERATOR_CONTACT', 'AGENT_DID', 'SUPPLIER_PKH', 'SUPPLIER_PUB_KEY_HEX', 'PROVISIONING_SERVICE_PKH', 'PROVISIONING_DELEGATION_1_PKH', 'PROVISIONING_DELEGATION_2_PKH', 'POLICY_DESK_DID',
    ] as const satisfies readonly (keyof typeof TEMPLATE_ENV)[];
    for (const name of placeholders) {
      expect(file).toContain(`<${name}>`);
      expect(TEMPLATE_ENV[name]).toBe(`<${name}>`);
    }
    expect(JSON.parse(file)).toMatchObject({ name: 'Provisioning Agent', capability_id: 'platform.provision.plan.v1', status: { chip: 'proposed', since: '2026-12-10' } });
  });

  test('has the same members as the served manifest, the same gaps, and a model and a ceiling that are values and not placeholders', () => {
    const template: unknown = JSON.parse(readFileSync(templateFile, 'utf8'));
    expect([...memberNames(template)].sort()).toStrictEqual([...memberNames(parsed())].sort());
    expect(at(template, 'behaviour', 'model')).toStrictEqual({ allowlist: ['deepseek/deepseek-v4-flash'], max_price_lovelace: 1_000_000 });
    expect(at(template, 'gaps')).toStrictEqual(at(parsed(), 'gaps'));
  });

  test('is never served: a manifest that still has a placeholder is refused by the render of a served manifest', () => {
    const rendered = renderManifest('provisioning-agent', () => manifestFromEnv(TEMPLATE_ENV));
    expect(rendered.ok).toBe(false);
    if (!rendered.ok) expect(rendered.code).toBe('manifest_has_placeholder');
  });
});

describe('the members of the manifest', () => {
  test('name the agent, its capability, its identity, its keys, the Policy Desk, its status and its links', () => {
    const manifest = parsed();
    expect(manifest).toMatchObject({
      name: 'Provisioning Agent', capability_id: CLOUD_CAPABILITIES.plan, version: '0.1.0', description: DESCRIPTION, operator: { name: 'Apex Fusion Foundation', contact: 'ops@example.test' },
      status: { chip: 'proposed', since: '2026-12-10' }, links: { spec: SPEC_URL, source: SOURCE_URL },
    });
    expect(at(manifest, 'identity', 'did')).toBe(AGENT_DID);
    expect(at(manifest, 'identity', 'supplier_key')).toBe(`${AGENT_DID}#${SUPPLIER.keyHash}`);
    expect(at(manifest, 'keys')).toStrictEqual({
      supplier_pkh: SUPPLIER.keyHash, pub_key_hex: SUPPLIER.publicKey, service_pkh: keyOf(rawKey(KEY_NUMBERS.service)).pkh,
      delegation_pkhs: [keyOf(rawKey(KEY_NUMBERS.delegation1)).pkh, keyOf(rawKey(KEY_NUMBERS.delegation2)).pkh],
    });
    expect(at(manifest, 'behaviour', 'policy_desk_did')).toBe(POLICY_DESK_DID);
    expect(memberNames(manifest).has('controller')).toBe(false);
  });

  test('take the status from the settings, and a wrong status and a Policy Desk that is no DID stop the render by their variables', () => {
    expect(at(parsed(manifestEnv({ AGENT_STATUS_CHIP: 'deployed', AGENT_STATUS_SINCE: '2027-01-15' })), 'status')).toStrictEqual({ chip: 'deployed', since: '2027-01-15' });
    expect(messageOf(() => manifestFromEnv(manifestEnv({ AGENT_STATUS_CHIP: 'done' })))).toContain('AGENT_STATUS_CHIP');
    const bad = `did:web:${'c7'.repeat(20)}`;
    const message = messageOf(() => manifestFromEnv(manifestEnv({ POLICY_DESK_DID: bad })));
    expect(message).toContain('POLICY_DESK_DID must be did:vector:');
    expect(message).not.toContain(bad);
  });

  test('have a request schema with the two operations: propose with the request in the words of the organisation, and execute with the proposal and the approval', () => {
    const [propose, execute] = [PROPOSE_SCHEMA, EXECUTE_SCHEMA];
    expect(REQUEST_SCHEMA.oneOf).toStrictEqual([propose, execute]);
    expect(at(parsed(), 'interface', 'request_schema')).toStrictEqual(JSON.parse(JSON.stringify(REQUEST_SCHEMA)));
    expect(propose.required).toStrictEqual(['op', 'authority', 'tenant', 'request']);
    expect(propose.additionalProperties).toBe(false);
    expect(propose.properties.request.required).toStrictEqual(['request_id', 'text']);
    expect(propose.properties.request.properties.text.maxLength).toBe(MAX_REQUEST_TEXT_CHARS);
    expect(propose.properties.tenant.maxLength).toBe(TENANT_CHARS);
    expect(execute.required).toStrictEqual(['op', 'authority', 'tenant', 'proposal', 'approval']);
    expect(execute.properties.proposal.required).toStrictEqual(['document', 'salt', 'proposal_digest']);
    expect(execute.properties.approval.oneOf[0]).toStrictEqual({ type: 'null' });
  });

  test('have notes that say that an approval covers the plan and the verdict together, and that name the open co-sign route', () => {
    const notes = at(parsed(), 'interface', 'notes') as string[];
    expect(notes).toContain('An approval covers the plan and the verdict together: the digest that the hirer approves is the digest of the whole document.');
    expect(notes.some((note) => note.includes('POST /cosign/delegate'))).toBe(true);
    expect(notes.some((note) => note.includes('end propose as failed'))).toBe(true);
  });

  test('have a behaviour with the claim of the agent word for word, both operations, the models, and the routes that the agent calls', () => {
    const behaviour = at(parsed(), 'behaviour');
    expect(JSON.stringify(at(behaviour, 'claim'))).toContain(JSON.stringify(PROVISIONING_CLAIM.statements[0].text).slice(1, -1));
    for (const statement of PROVISIONING_CLAIM.statements) expect(JSON.stringify(behaviour)).toContain(JSON.stringify(statement.text).slice(1, -1));
    expect(at(behaviour, 'model')).toStrictEqual({ allowlist: ['deepseek/deepseek-v4-flash'], max_price_lovelace: 1_000_000 });
    expect(at(behaviour, 'relying_on', 'mock_systems')).toStrictEqual([
      'GET /t/{tenant}/portal/catalogue', 'POST /t/{tenant}/cloud-dev-compute/resources', 'POST /t/{tenant}/cloud-dev-database/resources', 'POST /t/{tenant}/cloud-prod-compute/resources',
      'POST /t/{tenant}/cloud-prod-database/resources',
    ]);
    expect(at(behaviour, 'relying_on', 'gateway_routes')).toStrictEqual(['POST /token']);
    expect(typeof at(behaviour, 'data_handling')).toBe('string');
    expect(Array.isArray(at(behaviour, 'third_parties'))).toBe(true);
  });

  test('state the ten gaps of the page in their order, and then the one sentence of the kit about the fault switch', () => {
    const gaps = at(parsed(), 'gaps') as string[];
    expect(gaps).toStrictEqual([...gapsFor()]);
    expect(gaps).toHaveLength(11);
    expect(gaps[2]).toBe('This agent does not check the approval of the hirer. The cloud system does. An approval covers the plan and the verdict together, because the digest covers the whole document.');
    expect(gaps[3]).toContain('This version files no challenge.');
    for (const gap of gaps) {
      expect(gap.endsWith('.')).toBe(true);
      expect(gap).not.toContain('\n');
    }
  });
});

describe('the terms', () => {
  test('are the price 3 and both bonds 1, in a window of 2,580,000 ms, and the input limits are the limits of the intake', () => {
    expect(at(parsed(), 'terms')).toStrictEqual({
      price_lovelace: 3_000_000, supplier_bond_lovelace: 1_000_000, buyer_bond_lovelace: 1_000_000, max_processing_ms: 2_580_000,
      input_limits: { request_bytes: MAX_REQUEST_BYTES, request_text_chars: MAX_REQUEST_TEXT_CHARS, tenant_chars: TENANT_CHARS },
    });
    expect(MAX_REQUEST_BYTES).toBe(900_000);
  });

  test('follow a price and a window that the operator sets', () => {
    expect(at(parsed(manifestEnv({ ADVERT_PRICE_LOVELACE: '4000000', ADVERT_MAX_PROCESSING_MS: '3000000' })), 'terms')).toMatchObject({ price_lovelace: 4_000_000, max_processing_ms: 3_000_000 });
  });
});
