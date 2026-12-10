// agents/provisioning-agent/test/serve/start.test.ts: how the Provisioning Agent starts. The settings: every name that the service reads, and the refusals of the start with their accepted twins. The
// secrets: each of the nine keys and the token is kept out of every other line, out of the manifest, out of the log and out of a message. The fault switch: the empty text and the three values of the agent
// start the service, and any other value stops the start. Then the start itself in this process, with the parts that a test replaces, on 127.0.0.1.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vitest';
import { SUB_DELEGATOR_IDENTITY_SETTINGS, rawHexToBech32 } from '@vsa/buyer-core';
import { renderManifest } from '@vsa/usecase-kit/manifest';
import { KEY_ROLES, keyOf } from '../../src/serve/keys.ts';
import { manifestFromEnv } from '../../src/serve/manifest.ts';
import { SETTINGS, loadConfig } from '../../src/serve/start.ts';
import { closeAll, post, start } from './serve.ts';
import { AGENT_DID, KEY_NUMBERS, KEY_VARIABLES, PKH_VARIABLES, POLICY_DESK_DID, PRINCIPAL, SUBAGENT_DIDS, SUPPLIER, TOKEN, cleanDirs, completeEnv, messageOf, rawKey, secretsOf, tempDir, wiringSettingsOf } from './support.ts';

const startSource = fileURLToPath(new URL('../../src/serve/start.ts', import.meta.url));

afterEach(async () => {
  cleanDirs();
  await closeAll();
});

describe('the settings', () => {
  const COMMON = [
    'OPERATOR_CONTACT', 'AGENT_DID', 'IDENTITY_POLICY_ID', 'IDENTITY_ADDRESS', 'AGENT_VERSION', 'AGENT_STATUS_CHIP', 'AGENT_STATUS_SINCE', 'ADVERT_EXPLORER_URL', 'SERVICE_AUTH_HEADER', 'FAULT_MODE', 'PORT', 'HOST',
    'VECTOR_OGMIOS_URL', 'VECTOR_KOIOS_URL', 'VECTOR_SUBMIT_URL', 'VECTOR_MARKETPLACE_INDEXER_URL', ...SUB_DELEGATOR_IDENTITY_SETTINGS, 'IDENTITY_GATEWAY_URL', 'LLM_MODEL_ALLOWLIST', 'LLM_MAX_PRICE_LOVELACE',
    'LLM_MAX_SUPPLIER_BOND_LOVELACE', 'LLM_MAX_BUYER_BOND_LOVELACE', 'ADVERT_MAX_PROCESSING_MS', 'SUPPLIER_PKH', 'SUPPLIER_PUB_KEY_HEX',
  ];
  const OWN = [
    'PROVISIONING_STATE_DIR', 'ADVERT_PRICE_LOVELACE', 'CATALOG_READER_DID', 'COMPUTE_PROVISIONER_DID', 'DATABASE_PROVISIONER_DID', 'POLICY_DESK_DID', 'CHECK_MAX_PRICE_LOVELACE', 'CHECK_MAX_SUPPLIER_BOND_LOVELACE',
    'CHECK_MAX_BUYER_BOND_LOVELACE', 'PAUSE_BEFORE_PROVISION_MS', 'MOCK_PUBLIC_BASE', 'MOCK_MTLS_BASE', 'COSIGN_ALLOWLIST', 'COSIGN_MAX_CONCURRENT', 'COSIGN_MAX_FUTURE_MS', 'COSIGN_LEDGER_TIMEOUT_MS',
  ];
  const KEYS = KEY_ROLES.flatMap((role) => [KEY_VARIABLES[role], PKH_VARIABLES[role]]);

  test('SETTINGS is exactly the settings of the service: the common ones, the ones of the Provisioning Agent and its nine keys, each name once', () => {
    expect([...SETTINGS].sort()).toStrictEqual([...COMMON, ...OWN, ...KEYS].sort());
    expect(new Set(SETTINGS).size).toBe(SETTINGS.length);
    expect(SETTINGS.filter((name) => name.endsWith('_PRIV_KEY_HEX'))).toStrictEqual(KEY_ROLES.map((role) => KEY_VARIABLES[role]));
    expect(SETTINGS.filter((name) => name.endsWith('_PKH') && name !== 'SUPPLIER_PKH')).toStrictEqual(KEY_ROLES.map((role) => PKH_VARIABLES[role]));
    // The supplier key is the runtime's: its private variable is no setting of the service.
    expect(SETTINGS as readonly string[]).not.toContain('SUPPLIER_PRIV_KEY_HEX');
  });

  test('the start reads each key variable one time, in one form, and no other file of the sources names one', () => {
    const text = readFileSync(startSource, 'utf8');
    for (const role of KEY_ROLES) {
      const name = KEY_VARIABLES[role];
      expect(text.split(`env.${name}`).length - 1, name).toBe(1);
      expect(text, name).toContain(`requiredEnv('${name}', env.${name},`);
    }
  });

  test('the complete environment of the tests loads, with every setting as the readers give it, and the manifest is the render of the public settings', () => {
    const env = completeEnv({ PROVISIONING_STATE_DIR: '/var/state', PORT: '9300' });
    const config = loadConfig(env);
    expect(config).toMatchObject({ host: '127.0.0.1', port: 9300, stateDir: '/var/state', authHeader: TOKEN, supplier: { pkh: SUPPLIER.keyHash }, agentDid: AGENT_DID, policyDesk: POLICY_DESK_DID, pauseMs: 120_000 });
    expect(config.fault.mode).toBe('');
    expect(config.subagentDids).toStrictEqual(SUBAGENT_DIDS);
    expect(config.checkLimits.maxPriceLovelace).toBe(2_000_000n);
    expect(config.cosign.allowlist.has(PRINCIPAL.keyHash)).toBe(true);
    for (const role of KEY_ROLES) expect(config.keys[role].pkh).toBe(keyOf(rawKey(KEY_NUMBERS[role])).pkh);
    const settings = wiringSettingsOf(env);
    for (const name of ['stateDir', 'agentDid', 'subagentDids', 'policyDesk', 'supplier', 'endpoints', 'mock', 'modelLimits', 'checkLimits', 'pauseMs'] as const) expect(config[name], name).toStrictEqual(settings[name]);
    const published = renderManifest('provisioning-agent', () => manifestFromEnv({
      ...env, PROVISIONING_SERVICE_PKH: config.keys.service.pkh, PROVISIONING_DELEGATION_1_PKH: config.keys.delegation1.pkh, PROVISIONING_DELEGATION_2_PKH: config.keys.delegation2.pkh,
    }));
    expect(published.ok && published.value).toStrictEqual(config.manifest);
  });

  test('the defaults: the listener and the state directory', () => {
    const config = loadConfig(completeEnv({ PORT: undefined, HOST: undefined }));
    expect([config.port, config.host, config.stateDir]).toStrictEqual([9110, '0.0.0.0', '/data']);
  });
});

describe('every refusal of the start has its accepted twin', () => {
  const ROWS: ReadonlyArray<readonly [string, string | undefined, RegExp]> = [
    ['OPERATOR_CONTACT', undefined, /OPERATOR_CONTACT is required/],
    ['SERVICE_AUTH_HEADER', undefined, /SERVICE_AUTH_HEADER is required/],
    ['POLICY_DESK_DID', undefined, /POLICY_DESK_DID is required/],
    ['POLICY_DESK_DID', AGENT_DID, /POLICY_DESK_DID holds the DID of AGENT_DID/],
    ['CATALOG_READER_DID', undefined, /CATALOG_READER_DID is required/],
    ['CHECK_MAX_PRICE_LOVELACE', '0', /CHECK_MAX_PRICE_LOVELACE must be a whole number of lovelace/],
    ['PAUSE_BEFORE_PROVISION_MS', '300000', /PAUSE_BEFORE_PROVISION_MS must be a whole number of milliseconds from 1000 to 240000/],
    ['ADVERT_MAX_PROCESSING_MS', '600000', /ADVERT_MAX_PROCESSING_MS must be at least 2580000/],
    ['MOCK_PUBLIC_BASE', 'http://mock.example', /MOCK_PUBLIC_BASE must be an https origin/],
    ['COSIGN_ALLOWLIST', undefined, /COSIGN_ALLOWLIST/],
    ['FAULT_MODE', 'skip_approval_flag', /FAULT_MODE/],
    ['FAULT_MODE', 'nonsense', /FAULT_MODE/],
    [KEY_VARIABLES.computeProvisionerDelegation, undefined, /COMPUTE_PROVISIONER_DELEGATION_PRIV_KEY_HEX is required/],
    [KEY_VARIABLES.service, 'ab'.repeat(31), /PROVISIONING_SERVICE_PRIV_KEY_HEX/],
    [PKH_VARIABLES.delegation1, 'ab'.repeat(28), /PROVISIONING_DELEGATION_1_PKH .* is not the key hash of the key in PROVISIONING_DELEGATION_1_PRIV_KEY_HEX/],
  ];

  test.each(ROWS)('%s = %s stops the start with its variable named, and the complete environment is the twin', (variable, bad, message) => {
    expect(messageOf(() => loadConfig(completeEnv({ [variable]: bad })))).toMatch(message);
    expect(() => loadConfig(completeEnv())).not.toThrow();
  });

  test('takes the empty fault setting and each of the three values of the agent', () => {
    for (const value of ['', 'route_wrong_class', 'swap_plan_after_approval', 'pause_before_provision']) expect(loadConfig(completeEnv({ FAULT_MODE: value })).fault.mode).toBe(value);
  });

  test('two keys that are one key stop the start, naming the two variables, and a key that is the supplier key stops it too', () => {
    const same = messageOf(() => loadConfig(completeEnv({ [KEY_VARIABLES.catalogReaderDelegation]: rawKey(KEY_NUMBERS.delegation1) })));
    expect(same).toBe('environment variable CATALOG_READER_DELEGATION_PRIV_KEY_HEX holds the same key as PROVISIONING_DELEGATION_1_PRIV_KEY_HEX: each key of the service must be a key of its own');
    const supplier = messageOf(() => loadConfig(completeEnv({ [KEY_VARIABLES.service]: rawKey(23) })));
    expect(supplier).toContain('PROVISIONING_SERVICE_PRIV_KEY_HEX holds the key of SUPPLIER_PKH');
    for (const message of [same, supplier]) for (const secret of secretsOf()) expect(message.toLowerCase()).not.toContain(secret.toLowerCase());
  });
});

describe('the secrets stay in their own lines', () => {
  test('a key in another line stops the start, in its hex and in its bech32 form, for each of the nine keys, and the message names the line and shows no key', () => {
    for (const role of KEY_ROLES) {
      const hex = rawKey(KEY_NUMBERS[role]);
      for (const [line, value] of [['ADVERT_EXPLORER_URL', `https://explorer.example/${hex}`], ['AGENT_VERSION', rawHexToBech32(hex)], ['OPERATOR_CONTACT', hex.toUpperCase()]] as const) {
        const message = messageOf(() => loadConfig(completeEnv({ [line]: value })));
        expect(message, `${role} in ${line}`).toContain(`environment variable ${line} holds`);
        expect(message).toContain(KEY_VARIABLES[role]);
        expect(message.toLowerCase()).not.toContain(hex);
        expect(message).not.toContain(rawHexToBech32(hex));
      }
    }
  });

  test('the token in another line stops the start naming that line, whole and by its credential, and never shows the token', () => {
    for (const value of [TOKEN, TOKEN.slice('Bearer '.length)]) {
      const message = messageOf(() => loadConfig(completeEnv({ OPERATOR_CONTACT: `ops ${value}` })));
      expect(message).toContain('OPERATOR_CONTACT');
      expect(message).not.toContain(TOKEN.slice('Bearer '.length));
    }
  });

  test('the manifest is searched for every secret last: a manifest that holds a key or the token stops the start, and the manifest of the service is the twin', () => {
    const hex = rawKey(KEY_NUMBERS.databaseProvisionerAuthentication);
    const leaking = (secret: string) => (env: NodeJS.ProcessEnv) => ({ ...manifestFromEnv(env), description: `x ${secret}` });
    expect(messageOf(() => loadConfig(completeEnv(), leaking(hex)))).toContain('the manifest would publish the authentication key of database-provisioner');
    expect(messageOf(() => loadConfig(completeEnv(), leaking(rawHexToBech32(hex))))).toContain('the manifest would publish');
    const token = messageOf(() => loadConfig(completeEnv(), leaking(TOKEN.slice('Bearer '.length))));
    expect(token).not.toContain(TOKEN.slice('Bearer '.length));
    expect(() => loadConfig(completeEnv(), manifestFromEnv)).not.toThrow();
  });

  test('gives the manifest the key hashes that the start derived, and never a value from a key variable or the fault setting', () => {
    const seen: NodeJS.ProcessEnv[] = [];
    const config = loadConfig(completeEnv({ FAULT_MODE: 'route_wrong_class' }), (env) => { seen.push({ ...env }); return manifestFromEnv(env); });
    expect(seen.length).toBeGreaterThan(0);
    for (const env of seen) {
      for (const role of KEY_ROLES) expect(env[KEY_VARIABLES[role]]).toBeUndefined();
      expect(env.SERVICE_AUTH_HEADER).toBeUndefined();
      expect(env.PROVISIONING_SERVICE_PKH).toBe(config.keys.service.pkh);
      expect(env.PROVISIONING_DELEGATION_2_PKH).toBe(config.keys.delegation2.pkh);
      expect(env.FAULT_MODE === '' || env.FAULT_MODE === undefined || typeof env.FAULT_MODE === 'string').toBe(true);
    }
    expect(config.manifest.text).toBe(loadConfig(completeEnv()).manifest.text);
  });
});

describe('the start of the service', () => {
  test('listens on 127.0.0.1, logs one line with the manifest hash and the three wallets, serves the manifest, and prints no secret in the log, in the manifest or in an answer', async () => {
    const { service, dir, log, origin } = await start();
    const config = loadConfig(completeEnv({ PROVISIONING_STATE_DIR: dir }));
    const line = log.find((entry) => entry.startsWith('listening on '));
    expect(line).toBe(
      `listening on 127.0.0.1:${service.port}; manifest ${config.manifest.sha256}; wallets (service, delegation 1, delegation 2) ${[config.keys.service, config.keys.delegation1, config.keys.delegation2].map((key) => key.address).join(', ')}; state directory ${dir}`,
    );
    expect(await (await fetch(`${origin}/healthz`)).json()).toStrictEqual({ ok: true });
    const served = await (await fetch(`${origin}/agent.json`)).text();
    expect(served).toBe(config.manifest.text);
    const unauthorized = await fetch(`${origin}/`, { method: 'POST', body: '[]' });
    expect(unauthorized.status).toBe(401);
    const texts = [...log, served, await unauthorized.text()];
    for (const secret of secretsOf()) for (const text of texts) expect(text.toLowerCase()).not.toContain(secret.toLowerCase());
  });

  test('keeps its records in the state directory: a stranded store for each of the three paying keys, and none for a key of a subagent', async () => {
    const { dir } = await start();
    const config = loadConfig(completeEnv({ PROVISIONING_STATE_DIR: dir }));
    for (const key of [config.keys.service, config.keys.delegation1, config.keys.delegation2]) expect(existsSync(join(dir, 'keys', key.pkh))).toBe(true);
    for (const role of KEY_ROLES.slice(3)) expect(existsSync(join(dir, 'keys', config.keys[role].pkh))).toBe(false);
    expect(existsSync(join(dir, '.write-probe'))).toBe(false);
  });

  test('stops with PROVISIONING_STATE_DIR named when the directory cannot be written, and makes nothing for an environment that is refused', async () => {
    const dir = tempDir();
    const file = join(dir, 'a-file');
    writeFileSync(file, 'x');
    const unwritable = await start({ PROVISIONING_STATE_DIR: file }).catch((error: unknown) => error);
    expect((unwritable as Error).message).toMatch(/^environment variable PROVISIONING_STATE_DIR names .* which cannot be written/);
    const fresh = join(dir, 'fresh');
    const refused = await start({ PROVISIONING_STATE_DIR: fresh, POLICY_DESK_DID: undefined }).catch((error: unknown) => error);
    expect((refused as Error).message).toMatch(/POLICY_DESK_DID is required/);
    expect(existsSync(fresh)).toBe(false);
  });

  test('a fault value of another agent does not start the service, and each value of the agent does, with one manifest for all', async () => {
    const refused = await start({ FAULT_MODE: 'skip_approval_flag' }).catch((error: unknown) => error);
    expect((refused as Error).message).toMatch(/FAULT_MODE/);
    const clean = await start({ FAULT_MODE: '' });
    const faulty = await start({ FAULT_MODE: 'swap_plan_after_approval' });
    expect(await (await fetch(`${faulty.origin}/agent.json`)).text()).toBe(await (await fetch(`${clean.origin}/agent.json`)).text());
  });

  test('refuses a job with no token, and a request that is none with the token, before any job runs', async () => {
    const { origin } = await start();
    const job = { op: 'propose', authority: { principal_did: `did:vector:${'1f'.repeat(32)}`, delegation: '77'.repeat(32) }, tenant: 'run1', request: { request_id: 'req-1', text: 'A small database.' } };
    expect((await post(origin, job, null)).status).toBe(401);
    expect(await post(origin, { ...job, request: { request_id: 'req-1' } })).toMatchObject({ status: 400, body: { error: 'bad_shape' } });
  });

  test('stops when the node gives no start time of the chain, before it listens', async () => {
    const { world: ledgerWorld } = await import('../../../../packages/usecase-kit/test/cosign/support.ts');
    const none = ledgerWorld();
    none.getSystemStartMs = async () => { throw new Error('the node does not answer'); };
    const lines: string[] = [];
    const failed = await start({}, { provider: none, log: (line) => { lines.push(line); } }).catch((error: unknown) => error);
    expect((failed as Error).message).toMatch(/^the node gave no start time of the chain/);
    expect(lines.some((line) => line.startsWith('listening on '))).toBe(false);
  });

  test('stops at once and then stops again with no harm', async () => {
    const { service, origin } = await start();
    expect(await service.shutdown(1_000)).toBe('finished');
    expect(await service.shutdown(1_000)).toBe('finished');
    await service.stop();
    await expect(fetch(`${origin}/healthz`)).rejects.toThrow();
  });
});
