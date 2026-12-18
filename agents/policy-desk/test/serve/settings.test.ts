// agents/policy-desk/test/serve/settings.test.ts
// The settings of the Policy Desk, read by loadConfig: the defaults, each refusal with a value of the same setting that is accepted (its twin), the two origins of the mock service, and the fault switch,
// whose unknown value stops the start. The question: does a setting that is missing or wrong ever start a service, and does a message ever show a value that could be a secret?
import { describe, expect, test } from 'vitest';
import { VAULT_PAYER_IDENTITY_SETTINGS, rawHexToBech32 } from '@vsa/buyer-core';
import {
  BOND_LOVELACE, CALL_TIMEOUT_MS, CHECKS_READ_BUDGET_MAX_MS, GATEWAY_DEFAULT, HOOK_READS, HOOK_READS_LIMIT_MS, JOB_DEADLINE_MS, MIN_PROCESSING_WINDOW_MS, PORT_DEFAULT, PRICE_LOVELACE,
  STATE_DIR_DEFAULT, mockBasesOf,
} from '../../src/serve/settings.ts';
import { HOOK_READS as HOOK_READS_OF_THE_HOOK } from '../../src/checks/index.ts';
import { SETTINGS, loadConfig } from '../../src/serve/start.ts';
import { AGENT_DID, CONTACT, IDENTITY_SETTINGS, MOCK_MTLS_BASE, MOCK_PUBLIC_BASE, POLICY, SERVICE, SERVICE_ADDRESS, SUPPLIER, TOKEN, envWith, keyOf, message, shows } from './support.ts';

const full = envWith;

describe('loadConfig on a full environment', () => {
  test('gives the defaults for everything the operator leaves out, and the identity that the service key derives to', () => {
    const config = loadConfig(full());
    expect([config.host, config.port, config.stateDir]).toStrictEqual(['0.0.0.0', PORT_DEFAULT, STATE_DIR_DEFAULT]);
    expect([PORT_DEFAULT, STATE_DIR_DEFAULT]).toStrictEqual([9111, '/data']);
    expect(config.fault.mode).toBe('');
    expect(config.agentDid).toBe(AGENT_DID);
    expect(config.service).toStrictEqual({ privateKeyHex: SERVICE.privateKeyHex, pkh: SERVICE.pkh, address: SERVICE_ADDRESS });
    expect(config.supplier).toStrictEqual({ pkh: SUPPLIER.pkh, pubKeyHex: SUPPLIER.pubKeyHex });
    expect(config.endpoints.gatewayUrl).toBe(GATEWAY_DEFAULT);
    expect(config.mock).toStrictEqual({ publicBase: MOCK_PUBLIC_BASE, mtlsBase: MOCK_MTLS_BASE });
    expect(config.checksBudgetMs).toBe(1200);
    expect(config.authHeader).toBe(TOKEN);
  });

  test('reads every optional setting, and a value that a file leaves a space or a line break around is the value without it', () => {
    const config = loadConfig(full({ PORT: ' 9300\n', HOST: '127.0.0.1', POLICY_DESK_STATE_DIR: '/var/lib/policy-desk', CHECKS_READ_BUDGET_MS: '900', IDENTITY_GATEWAY_URL: 'https://gateway.example.test' }));
    expect([config.host, config.port, config.stateDir, config.checksBudgetMs, config.endpoints.gatewayUrl]).toStrictEqual(['127.0.0.1', 9300, '/var/lib/policy-desk', 900, 'https://gateway.example.test']);
  });

  test('the constants of the time hold together: the reads of the hook stay under the wait of the runtime, and the calls of the job fit its deadline', () => {
    expect(HOOK_READS).toBe(HOOK_READS_OF_THE_HOOK);
    expect(CHECKS_READ_BUDGET_MAX_MS * HOOK_READS).toBeLessThan(HOOK_READS_LIMIT_MS);
    expect((CHECKS_READ_BUDGET_MAX_MS + 1) * HOOK_READS).toBeGreaterThanOrEqual(HOOK_READS_LIMIT_MS);
    expect(2 * CALL_TIMEOUT_MS).toBeLessThan(JOB_DEADLINE_MS);
    expect(JOB_DEADLINE_MS).toBeLessThan(MIN_PROCESSING_WINDOW_MS);
    // The price and the two bonds of the advert: the buyer locks 4 million lovelace.
    expect([PRICE_LOVELACE, BOND_LOVELACE, PRICE_LOVELACE + 2 * BOND_LOVELACE]).toStrictEqual([2_000_000, 1_000_000, 4_000_000]);
  });
});

/** One refusal of the start: the setting, the value that is refused (undefined: not set), the message, and a value of the same setting that is accepted (the twin). */
type Row = readonly [setting: string, bad: string | undefined, refusal: RegExp, good: string | undefined];
const BAD_HASH = 'a'.repeat(56);
const REFUSALS: readonly Row[] = [
  ['OPERATOR_CONTACT', undefined, /^environment variable OPERATOR_CONTACT is required/, CONTACT],
  ['POLICY_DESK_SERVICE_PRIV_KEY_HEX', undefined, /^environment variable POLICY_DESK_SERVICE_PRIV_KEY_HEX is required/, SERVICE.privateKeyHex],
  ['POLICY_DESK_SERVICE_PRIV_KEY_HEX', 'not a key', /^environment variable POLICY_DESK_SERVICE_PRIV_KEY_HEX must be 64 lowercase hex characters \(a raw Ed25519 key\)$/, SERVICE.privateKeyHex],
  ['POLICY_DESK_SERVICE_PRIV_KEY_HEX', SERVICE.privateKeyHex.toUpperCase(), /^environment variable POLICY_DESK_SERVICE_PRIV_KEY_HEX must be 64 lowercase hex characters/, SERVICE.privateKeyHex],
  ['SERVICE_AUTH_HEADER', '', /^environment variable SERVICE_AUTH_HEADER is required/, TOKEN],
  ['AGENT_DID', 'did:vector:abc', /^environment variable AGENT_DID must be did:vector: and 64 lowercase hex characters/, AGENT_DID],
  ['FAULT_MODE', 'yes', /^environment variable FAULT_MODE must be /, 'no_submit'],
  ['FAULT_MODE', 'quote_off_price_list', /^environment variable FAULT_MODE must be /, 'skip_approval_flag'],
  ['FAULT_MODE', 'NO_SUBMIT', /^environment variable FAULT_MODE must be /, ''],
  ['PORT', '70000', /^environment variable PORT must be a port from 0 to 65535/, '9200'],
  ['CHECKS_READ_BUDGET_MS', '2250', /^environment variable CHECKS_READ_BUDGET_MS must be a whole number of milliseconds from 500 to 2249/, '2249'],
  ['CHECKS_READ_BUDGET_MS', '499', /^environment variable CHECKS_READ_BUDGET_MS must be a whole number of milliseconds from 500 to 2249/, '500'],
  ['ADVERT_MAX_PROCESSING_MS', '479999', /^environment variable ADVERT_MAX_PROCESSING_MS must be at least 480000/, '480000'],
  ['ADVERT_MAX_PROCESSING_MS', '86400001', /^environment variable ADVERT_MAX_PROCESSING_MS must be at most 86400000/, '86400000'],
  ['SUPPLIER_PKH', undefined, /^environment variable SUPPLIER_PKH is required/, SUPPLIER.pkh],
  ['SUPPLIER_PUB_KEY_HEX', keyOf('policy desk start test: another supplier key').pubKeyHex, /^environment variable SUPPLIER_PUB_KEY_HEX is not the public key of SUPPLIER_PKH/, SUPPLIER.pubKeyHex],
  ['POLICY_DESK_SERVICE_PKH', BAD_HASH, /^environment variable POLICY_DESK_SERVICE_PKH \(56 characters\) is not the key hash of the key in POLICY_DESK_SERVICE_PRIV_KEY_HEX/, SERVICE.pkh],
  ['MOCK_PUBLIC_BASE', undefined, /^environment variable MOCK_PUBLIC_BASE is required/, MOCK_PUBLIC_BASE],
  ['MOCK_MTLS_BASE', undefined, /^environment variable MOCK_MTLS_BASE is required/, MOCK_MTLS_BASE],
  ['MOCK_MTLS_BASE', 'http://mock-mtls.example.test', /^environment variable MOCK_MTLS_BASE must be an https origin/, MOCK_MTLS_BASE],
  ['MOCK_MTLS_BASE', 'https://mock-mtls.example.test/t/run1', /^environment variable MOCK_MTLS_BASE must be an https origin/, MOCK_MTLS_BASE],
  ['MOCK_MTLS_BASE', MOCK_PUBLIC_BASE, /^environment variable MOCK_MTLS_BASE must name another host than MOCK_PUBLIC_BASE/, MOCK_MTLS_BASE],
  ['LLM_MODEL_ALLOWLIST', undefined, /^environment variable LLM_MODEL_ALLOWLIST is required/, 'deepseek/deepseek-v4-flash'],
  ['LLM_MAX_PRICE_LOVELACE', '0', /^environment variable LLM_MAX_PRICE_LOVELACE /, '1'],
  ['LLM_MAX_SUPPLIER_BOND_LOVELACE', undefined, /^environment variable LLM_MAX_SUPPLIER_BOND_LOVELACE is required/, '2000000'],
  ['LLM_MAX_BUYER_BOND_LOVELACE', '2.5', /^environment variable LLM_MAX_BUYER_BOND_LOVELACE must be a whole number of lovelace/, '2000000'],
  ['IDENTITY_GATEWAY_URL', 'http://gateway.example.test', /^environment variable IDENTITY_GATEWAY_URL must be an https origin/, 'https://gateway.example.test'],
  ['VECTOR_OGMIOS_URL', 'http://node.example.test', /^environment variable VECTOR_OGMIOS_URL must be an https address$/, 'https://node.example.test'],
  ['VECTOR_IDENTITY_LEGACY_ROOT', undefined, /VECTOR_IDENTITY_LEGACY_ROOT/, IDENTITY_SETTINGS.VECTOR_IDENTITY_LEGACY_ROOT],
  ['IDENTITY_POLICY_ID', 'ab'.repeat(28), /^environment variable IDENTITY_POLICY_ID /, POLICY],
];

describe('every refusal of the start has its twin', () => {
  test.each(REFUSALS)('%s = %s is refused by its name, and the twin is accepted', (setting, bad, expected, good) => {
    expect(message(() => loadConfig(full({ [setting]: bad }))), `${setting} refused`).toMatch(expected);
    expect(() => loadConfig(full({ [setting]: good })), `${setting} twin`).not.toThrow();
  });

  test('SETTINGS has no name twice, holds the four identity names of buyer-core, and each required name stops the start when it is missing', () => {
    expect(new Set(SETTINGS).size).toBe(SETTINGS.length);
    for (const name of VAULT_PAYER_IDENTITY_SETTINGS) expect(SETTINGS, name).toContain(name);
    for (const name of ['OPERATOR_CONTACT', 'POLICY_DESK_SERVICE_PRIV_KEY_HEX', 'SERVICE_AUTH_HEADER', 'AGENT_DID', 'SUPPLIER_PKH', 'SUPPLIER_PUB_KEY_HEX', 'MOCK_PUBLIC_BASE', 'MOCK_MTLS_BASE',
      'LLM_MODEL_ALLOWLIST', 'LLM_MAX_PRICE_LOVELACE', 'LLM_MAX_SUPPLIER_BOND_LOVELACE', 'LLM_MAX_BUYER_BOND_LOVELACE']) {
      expect(SETTINGS, name).toContain(name);
      expect(() => loadConfig(full({ [name]: undefined })), name).toThrow(new RegExp(`^environment variable ${name} `));
    }
  });

  test('the fault switch is read one time at the start: each of the two values and the empty setting start, and the config holds the value', () => {
    for (const mode of ['', 'no_submit', 'skip_approval_flag']) expect(loadConfig(full({ FAULT_MODE: mode })).fault.mode).toBe(mode);
    expect(loadConfig(full({ FAULT_MODE: undefined })).fault.mode).toBe('');
  });
});

describe('the two origins of the mock service', () => {
  test('are two https hosts, given back as origins, and a message of a refusal gives the length of the value and never the value', () => {
    expect(mockBasesOf(full({ MOCK_PUBLIC_BASE: 'https://mock.example.test/', MOCK_MTLS_BASE: 'https://MOCK-MTLS.example.test' }))).toStrictEqual({ publicBase: MOCK_PUBLIC_BASE, mtlsBase: MOCK_MTLS_BASE });
    const withUser = 'https://user:hunter2-secret@mock-mtls.example.test';
    const text = message(() => mockBasesOf(full({ MOCK_MTLS_BASE: withUser })));
    expect(text).toBe(`environment variable MOCK_MTLS_BASE must be an https origin with no user, path, query or fragment, and it has ${withUser.length} characters`);
    expect(text).not.toContain('hunter2');
  });

  test('the same host on another port is the same host for the mock service only when the port is the same: the Host header tells the two apart', () => {
    expect(() => mockBasesOf(full({ MOCK_PUBLIC_BASE: 'https://mock.example.test:8443', MOCK_MTLS_BASE: 'https://mock.example.test:8443' }))).toThrow(/must name another host/);
    expect(() => mockBasesOf(full({ MOCK_PUBLIC_BASE: 'https://mock.example.test:8443', MOCK_MTLS_BASE: 'https://mock.example.test:9443' }))).not.toThrow();
  });
});

describe('a message of the start', () => {
  test('never shows the service key, in any form of the refusal', () => {
    const texts = [
      message(() => loadConfig(full({ POLICY_DESK_SERVICE_PRIV_KEY_HEX: 'not a key' }))),
      message(() => loadConfig(full({ POLICY_DESK_SERVICE_PKH: BAD_HASH }))),
      message(() => loadConfig(full({ AGENT_DID: `did:${SERVICE.privateKeyHex}` }))),
      message(() => loadConfig(full({ POLICY_DESK_SERVICE_PRIV_KEY_HEX: SUPPLIER.privateKeyHex }))),
      message(() => loadConfig(full({ SUPPLIER_PUB_KEY_HEX: SERVICE.privateKeyHex }))),
      message(() => loadConfig(full({ MOCK_MTLS_BASE: `https://${SERVICE.privateKeyHex}.example.test/x` }))),
    ];
    for (const text of texts) {
      expect(shows(text, SERVICE.privateKeyHex), text).toBe(false);
      expect(shows(text, SUPPLIER.privateKeyHex), text).toBe(false);
      expect(text.toLowerCase()).not.toContain(rawHexToBech32(SERVICE.privateKeyHex));
    }
  });
});
