// agents/provisioning-agent/test/serve/settings.test.ts: the readers of the settings of the Provisioning Agent. Each reader gives the value of its variable or throws an Error that names the variable. Each
// refusal has its accepted twin, and a message never repeats a value that is long or that looks like a key.
import { describe, expect, test } from 'vitest';
import { PROPOSE_DEADLINE_MS } from '../../src/propose/index.ts';
import { PAUSE_MAX_MS, PAUSE_MIN_MS } from '../../src/subagents/index.ts';
import {
  JOB_DEADLINE_MS, MIN_PROCESSING_WINDOW_MS, PAUSE_DEFAULT_MS, PORT_DEFAULT, SUBAGENT_DID_VARIABLES, agentDidOf, checkLimitsOf, cosignSettingsOf, endpointsFromEnv, faultOf, hostOf, limitsOf, mockBasesOf, pauseOf,
  policyDeskOf, portOf, priceOf, processingWindowOf, stateDirOf, subagentDidsOf, supplierKeyOf,
} from '../../src/serve/settings.ts';
import { AGENT_DID, POLICY_DESK_DID, PRINCIPAL, SUBAGENT_DIDS, SUPPLIER, completeEnv, messageOf, rawKey } from './support.ts';

/** The message of a setting that is required and not set. */
const notSet = (name: string): RegExp => new RegExp(`^environment variable ${name} is required \\(.*\\) and is not set$`);

describe('the DIDs', () => {
  test('are the agent, its three subagents and the Policy Desk', () => {
    const env = completeEnv();
    expect(agentDidOf(env)).toBe(AGENT_DID);
    expect(subagentDidsOf(env)).toStrictEqual(SUBAGENT_DIDS);
    expect(policyDeskOf(env)).toBe(POLICY_DESK_DID);
    expect(SUBAGENT_DID_VARIABLES).toStrictEqual({ 'catalog-reader': 'CATALOG_READER_DID', 'compute-provisioner': 'COMPUTE_PROVISIONER_DID', 'database-provisioner': 'DATABASE_PROVISIONER_DID' });
  });

  test.each(['AGENT_DID', 'CATALOG_READER_DID', 'COMPUTE_PROVISIONER_DID', 'DATABASE_PROVISIONER_DID', 'POLICY_DESK_DID'])('%s is required and must be a DID, and the message gives the length and never the value', (name) => {
    const read = (env: NodeJS.ProcessEnv) => { agentDidOf(env); subagentDidsOf(env); policyDeskOf(env); };
    expect(messageOf(() => read(completeEnv({ [name]: undefined })))).toMatch(notSet(name));
    const bad = `did:web:${'c7'.repeat(20)}`;
    const message = messageOf(() => read(completeEnv({ [name]: bad })));
    expect(message).toContain(`environment variable ${name} must be did:vector:`);
    expect(message).not.toContain(bad);
    expect(() => read(completeEnv())).not.toThrow();
  });

  test('a subagent is an agent of its own: the DID of the agent, and the DID of another subagent, are refused by the variable', () => {
    expect(messageOf(() => subagentDidsOf(completeEnv({ COMPUTE_PROVISIONER_DID: AGENT_DID })))).toContain('COMPUTE_PROVISIONER_DID holds the DID of AGENT_DID');
    expect(messageOf(() => subagentDidsOf(completeEnv({ DATABASE_PROVISIONER_DID: SUBAGENT_DIDS['catalog-reader'] })))).toContain('DATABASE_PROVISIONER_DID holds the same DID as CATALOG_READER_DID');
  });

  test('the Policy Desk is another agent: the DID of the agent, and the DID of a subagent, are refused', () => {
    expect(messageOf(() => policyDeskOf(completeEnv({ POLICY_DESK_DID: AGENT_DID })))).toContain('POLICY_DESK_DID holds the DID of AGENT_DID');
    expect(messageOf(() => policyDeskOf(completeEnv({ POLICY_DESK_DID: SUBAGENT_DIDS['compute-provisioner'] })))).toContain('POLICY_DESK_DID holds the same DID as COMPUTE_PROVISIONER_DID');
  });
});

describe('the fault switch and its wait', () => {
  test('takes the empty setting and the three values of the agent, and no other value', () => {
    expect(faultOf(completeEnv()).mode).toBe('');
    for (const value of ['route_wrong_class', 'swap_plan_after_approval', 'pause_before_provision']) expect(faultOf(completeEnv({ FAULT_MODE: value })).mode).toBe(value);
    for (const value of ['skip_approval_flag', 'invert_scores', 'ROUTE_WRONG_CLASS', 'nonsense']) expect(messageOf(() => faultOf(completeEnv({ FAULT_MODE: value })))).toContain('FAULT_MODE');
  });

  test('waits 120 seconds by default, and takes a wait from 1 second to 240 seconds: well inside the 300 seconds of a token', () => {
    expect(pauseOf(completeEnv())).toBe(PAUSE_DEFAULT_MS);
    expect(PAUSE_DEFAULT_MS).toBe(120_000);
    expect(pauseOf(completeEnv({ PAUSE_BEFORE_PROVISION_MS: String(PAUSE_MIN_MS) }))).toBe(1_000);
    expect(pauseOf(completeEnv({ PAUSE_BEFORE_PROVISION_MS: String(PAUSE_MAX_MS) }))).toBe(240_000);
    for (const bad of ['999', '240001', '0', '-5', '1.5', 'soon', '300000']) expect(messageOf(() => pauseOf(completeEnv({ PAUSE_BEFORE_PROVISION_MS: bad }))), bad).toContain('PAUSE_BEFORE_PROVISION_MS');
  });
});

describe('the listener, the state directory and the advert', () => {
  test('have these defaults: the port 9110, every interface, and /data', () => {
    const env = completeEnv({ PORT: undefined, HOST: undefined });
    expect([portOf(env), hostOf(env), stateDirOf(env)]).toStrictEqual([9110, '0.0.0.0', '/data']);
    expect(PORT_DEFAULT).toBe(9110);
    expect(stateDirOf(completeEnv({ PROVISIONING_STATE_DIR: '/var/state' }))).toBe('/var/state');
  });

  test('refuse a port above 65535 and a host with a space, and take the twins', () => {
    expect(messageOf(() => portOf(completeEnv({ PORT: '65536' })))).toContain('PORT');
    expect(portOf(completeEnv({ PORT: '65535' }))).toBe(65_535);
    expect(messageOf(() => hostOf(completeEnv({ HOST: 'two words' })))).toContain('HOST');
    expect(hostOf(completeEnv({ HOST: '127.0.0.1' }))).toBe('127.0.0.1');
  });

  test('give a window of the advert that holds the deadline of a job, the 60 seconds of the runtime and 120 seconds more, and refuse a shorter one', () => {
    expect(JOB_DEADLINE_MS).toBe(PROPOSE_DEADLINE_MS);
    expect(MIN_PROCESSING_WINDOW_MS).toBe(2_580_000);
    expect(processingWindowOf(completeEnv())).toBe(2_580_000);
    expect(processingWindowOf(completeEnv({ ADVERT_MAX_PROCESSING_MS: '3000000' }))).toBe(3_000_000);
    expect(messageOf(() => processingWindowOf(completeEnv({ ADVERT_MAX_PROCESSING_MS: '2579999' })))).toContain('ADVERT_MAX_PROCESSING_MS must be at least 2580000');
    expect(messageOf(() => processingWindowOf(completeEnv({ ADVERT_MAX_PROCESSING_MS: '86400001' })))).toContain('ADVERT_MAX_PROCESSING_MS must be at most 86400000');
  });

  test('give the price 3,000,000 lovelace by default, and refuse a price of 0', () => {
    expect(priceOf(completeEnv())).toBe(3_000_000);
    expect(priceOf(completeEnv({ ADVERT_PRICE_LOVELACE: '4000000' }))).toBe(4_000_000);
    expect(messageOf(() => priceOf(completeEnv({ ADVERT_PRICE_LOVELACE: '0' })))).toContain('ADVERT_PRICE_LOVELACE');
  });

  test('take a supplier key whose key hash is the hash of its public key, and refuse a public key of another key without a word of either', () => {
    expect(supplierKeyOf(completeEnv())).toStrictEqual({ pkh: SUPPLIER.keyHash, pubKeyHex: SUPPLIER.publicKey });
    const other = rawKey(9);
    const message = messageOf(() => supplierKeyOf(completeEnv({ SUPPLIER_PUB_KEY_HEX: other })));
    expect(message).toContain('SUPPLIER_PUB_KEY_HEX is not the public key of SUPPLIER_PKH');
    expect(message).not.toContain(other);
  });
});

describe('the addresses', () => {
  test('need two https origins of two hosts for the mock service', () => {
    expect(mockBasesOf(completeEnv())).toStrictEqual({ publicBase: 'https://mock.example', mtlsBase: 'https://mock-mtls.example' });
    expect(messageOf(() => mockBasesOf(completeEnv({ MOCK_PUBLIC_BASE: 'http://mock.example' })))).toContain('MOCK_PUBLIC_BASE must be an https origin');
    expect(messageOf(() => mockBasesOf(completeEnv({ MOCK_PUBLIC_BASE: 'https://mock.example/t/run1' })))).toContain('MOCK_PUBLIC_BASE must be an https origin');
    expect(messageOf(() => mockBasesOf(completeEnv({ MOCK_MTLS_BASE: 'https://mock.example' })))).toContain('MOCK_MTLS_BASE must name another host');
    expect(messageOf(() => mockBasesOf(completeEnv({ MOCK_MTLS_BASE: undefined })))).toMatch(notSet('MOCK_MTLS_BASE'));
  });

  test('have the gateway of the deployment as the default, an https gateway and an https node, and no indexer unless one is set', () => {
    const endpoints = endpointsFromEnv(completeEnv());
    expect(endpoints.gatewayUrl).toBe('https://id.vector.apexfusion.org');
    expect(endpoints.indexerUrl).toBeUndefined();
    expect(endpointsFromEnv(completeEnv({ VECTOR_MARKETPLACE_INDEXER_URL: 'https://indexer.example' })).indexerUrl).toBe('https://indexer.example');
    expect(messageOf(() => endpointsFromEnv(completeEnv({ IDENTITY_GATEWAY_URL: 'http://gateway.example' })))).toContain('IDENTITY_GATEWAY_URL');
    expect(messageOf(() => endpointsFromEnv(completeEnv({ VECTOR_OGMIOS_URL: 'http://node.example' })))).toContain('VECTOR_OGMIOS_URL must be an https address');
    expect(endpointsFromEnv(completeEnv({ VECTOR_OGMIOS_URL: 'https://node.example' })).ogmiosUrl).toBe('https://node.example');
  });
});

describe('the limits of the hires', () => {
  test('are three limits for the model hire and three for the plan check, each required and each a whole number of lovelace above 0', () => {
    expect(limitsOf(completeEnv())).toMatchObject({ allowlist: ['deepseek/deepseek-v4-flash'], maxPriceLovelace: 1_000_000n, maxSupplierBondLovelace: 2_000_000n, maxBuyerBondLovelace: 2_000_000n });
    expect(checkLimitsOf(completeEnv({ CHECK_MAX_PRICE_LOVELACE: '500000' }))).toStrictEqual({ maxPriceLovelace: 500_000n, maxSupplierBondLovelace: 2_000_000n, maxBuyerBondLovelace: 2_000_000n });
    for (const name of ['CHECK_MAX_PRICE_LOVELACE', 'CHECK_MAX_SUPPLIER_BOND_LOVELACE', 'CHECK_MAX_BUYER_BOND_LOVELACE']) {
      expect(messageOf(() => checkLimitsOf(completeEnv({ [name]: undefined })))).toMatch(notSet(name));
      for (const bad of ['0', '-1', '1.5', '1e6', 'much']) expect(messageOf(() => checkLimitsOf(completeEnv({ [name]: bad }))), `${name}=${bad}`).toContain(`environment variable ${name} must be a whole number of lovelace`);
    }
    for (const name of ['LLM_MODEL_ALLOWLIST', 'LLM_MAX_PRICE_LOVELACE', 'LLM_MAX_SUPPLIER_BOND_LOVELACE', 'LLM_MAX_BUYER_BOND_LOVELACE']) {
      expect(messageOf(() => limitsOf(completeEnv({ [name]: undefined })))).toMatch(notSet(name));
    }
  });
});

describe('the co-sign settings', () => {
  test('need the allowlist of principal keys: no setting stops the start, and an empty list signs for nobody', () => {
    expect(cosignSettingsOf(completeEnv()).allowlist.has(PRINCIPAL.keyHash)).toBe(true);
    expect(cosignSettingsOf(completeEnv({ COSIGN_ALLOWLIST: '' })).allowlist.size).toBe(0);
    expect(messageOf(() => cosignSettingsOf(completeEnv({ COSIGN_ALLOWLIST: undefined })))).toContain('COSIGN_ALLOWLIST');
    expect(messageOf(() => cosignSettingsOf(completeEnv({ COSIGN_ALLOWLIST: 'not-a-key-hash' })))).toContain('COSIGN_ALLOWLIST');
  });
});
