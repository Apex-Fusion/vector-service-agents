// agents/provisioning-agent/test/serve/support.ts: what the tests of the serve folder share: the nine keys of the tests, the supplier key, the DIDs of the agent, of its three subagents and of the Policy
// Desk, a complete environment, the secrets of an environment, the settings of the wiring that an environment gives, and a place for the state directory. A key of the tests is 32 bytes of one number, which
// is a raw Ed25519 key, and it is the key of the same number in the fixture world of buyer-core, so the co-sign route reads the records that the fixture world holds for them. No test uses the network and no
// key is real.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buyerSubDelegatorDeployment, rawHexToBech32 } from '@vsa/buyer-core';
import { CONFIG_SEED, DEPLOYMENT, testKey } from '../../../../packages/buyer-core/test/fixtures/identity-world.ts';
import { KEY_ROLES, keyOf } from '../../src/serve/keys.ts';
import { agentDidOf, checkLimitsOf, endpointsFromEnv, faultOf, limitsOf, mockBasesOf, pauseOf, policyDeskOf, stateDirOf, subagentDidsOf, supplierKeyOf } from '../../src/serve/settings.ts';
import type { WiringSettings } from '../../src/serve/wiring.ts';

/** The raw key of the number `n`: 32 bytes that all hold `n`, as 64 lower-case hex characters. */
export const rawKey = (n: number): string => Buffer.alloc(32, n).toString('hex');

/** The nine keys of the service, by the variable that holds each. */
export const KEY_VARIABLES = {
  service: 'PROVISIONING_SERVICE_PRIV_KEY_HEX',
  delegation1: 'PROVISIONING_DELEGATION_1_PRIV_KEY_HEX',
  delegation2: 'PROVISIONING_DELEGATION_2_PRIV_KEY_HEX',
  catalogReaderAuthentication: 'CATALOG_READER_AUTH_PRIV_KEY_HEX',
  catalogReaderDelegation: 'CATALOG_READER_DELEGATION_PRIV_KEY_HEX',
  computeProvisionerAuthentication: 'COMPUTE_PROVISIONER_AUTH_PRIV_KEY_HEX',
  computeProvisionerDelegation: 'COMPUTE_PROVISIONER_DELEGATION_PRIV_KEY_HEX',
  databaseProvisionerAuthentication: 'DATABASE_PROVISIONER_AUTH_PRIV_KEY_HEX',
  databaseProvisionerDelegation: 'DATABASE_PROVISIONER_DELEGATION_PRIV_KEY_HEX',
} as const;
/** The public cross-check variable of each key: the key hash. */
export const PKH_VARIABLES = {
  service: 'PROVISIONING_SERVICE_PKH',
  delegation1: 'PROVISIONING_DELEGATION_1_PKH',
  delegation2: 'PROVISIONING_DELEGATION_2_PKH',
  catalogReaderAuthentication: 'CATALOG_READER_AUTH_PKH',
  catalogReaderDelegation: 'CATALOG_READER_DELEGATION_PKH',
  computeProvisionerAuthentication: 'COMPUTE_PROVISIONER_AUTH_PKH',
  computeProvisionerDelegation: 'COMPUTE_PROVISIONER_DELEGATION_PKH',
  databaseProvisionerAuthentication: 'DATABASE_PROVISIONER_AUTH_PKH',
  databaseProvisionerDelegation: 'DATABASE_PROVISIONER_DELEGATION_PKH',
} as const;
/** The numbers of the fixture world of the co-sign route: delegation 1 is key 21, delegation 2 is 22 and the service key is 24. The six keys of the subagents are 41 to 46. */
export const KEY_NUMBERS = {
  service: 24, delegation1: 21, delegation2: 22,
  catalogReaderAuthentication: 41, catalogReaderDelegation: 42, computeProvisionerAuthentication: 43, computeProvisionerDelegation: 44, databaseProvisionerAuthentication: 45, databaseProvisionerDelegation: 46,
} as const;
export type Role = keyof typeof KEY_VARIABLES;
export const ROLES = Object.keys(KEY_VARIABLES) as Role[];

/** The supplier key of the tests: a public key and its key hash. The private key is the runtime's, and no test has it. */
export const SUPPLIER = testKey(23);
/** The key of the member who delegates: the principal key that the allowlist holds. */
export const PRINCIPAL = testKey(31);

export const AGENT_DID = `did:vector:${'a1'.repeat(32)}`;
export const SUBAGENT_DIDS = { 'catalog-reader': `did:vector:${'b2'.repeat(32)}`, 'compute-provisioner': `did:vector:${'b3'.repeat(32)}`, 'database-provisioner': `did:vector:${'b4'.repeat(32)}` } as const;
export const POLICY_DESK_DID = `did:vector:${'d2'.repeat(32)}`;
export const TOKEN = `Bearer ${'4f'.repeat(24)}`;
export const CONTACT = 'ops@example.test';

/** Every secret of an environment, as the texts that must stand in no log, no manifest, no answer and no detail: each key in its hex and bech32 forms, and the token with its credential. */
export function secretsOf(env: NodeJS.ProcessEnv = completeEnv()): string[] {
  const keys = Object.values(KEY_VARIABLES).map((name) => String(env[name]));
  return [...keys, ...keys.map((key) => rawHexToBech32(key)), String(env.SERVICE_AUTH_HEADER), String(env.SERVICE_AUTH_HEADER).slice('Bearer '.length)];
}

/** A complete environment: every setting that the service requires, and the optional ones left out. A test changes the members it needs. */
export function completeEnv(over: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    OPERATOR_CONTACT: CONTACT,
    AGENT_DID,
    CATALOG_READER_DID: SUBAGENT_DIDS['catalog-reader'],
    COMPUTE_PROVISIONER_DID: SUBAGENT_DIDS['compute-provisioner'],
    DATABASE_PROVISIONER_DID: SUBAGENT_DIDS['database-provisioner'],
    POLICY_DESK_DID,
    SERVICE_AUTH_HEADER: TOKEN,
    IDENTITY_POLICY_ID: DEPLOYMENT.identity.hash,
    VECTOR_IDENTITY_LEGACY_ROOT: DEPLOYMENT.legacyRoot,
    VECTOR_IDENTITY_CONFIG_SEED: `${CONFIG_SEED.txHash}#${CONFIG_SEED.outputIndex}`,
    VECTOR_IDENTITY_ESCROW_REF_UTXO: `${'e0'.repeat(32)}#4`,
    VECTOR_IDENTITY_VAULT_REF_UTXO: `${'e0'.repeat(32)}#3`,
    VECTOR_IDENTITY_DELEGATION_REF_UTXO: `${'e0'.repeat(32)}#2`,
    MOCK_PUBLIC_BASE: 'https://mock.example',
    MOCK_MTLS_BASE: 'https://mock-mtls.example',
    SUPPLIER_PKH: SUPPLIER.keyHash,
    SUPPLIER_PUB_KEY_HEX: SUPPLIER.publicKey,
    LLM_MODEL_ALLOWLIST: 'deepseek/deepseek-v4-flash',
    LLM_MAX_PRICE_LOVELACE: '1000000',
    LLM_MAX_SUPPLIER_BOND_LOVELACE: '2000000',
    LLM_MAX_BUYER_BOND_LOVELACE: '2000000',
    CHECK_MAX_PRICE_LOVELACE: '2000000',
    CHECK_MAX_SUPPLIER_BOND_LOVELACE: '2000000',
    CHECK_MAX_BUYER_BOND_LOVELACE: '2000000',
    COSIGN_ALLOWLIST: PRINCIPAL.keyHash,
    PORT: '0',
    HOST: '127.0.0.1',
    ...Object.fromEntries(ROLES.map((role) => [KEY_VARIABLES[role], rawKey(KEY_NUMBERS[role])])),
    ...over,
  };
}

/** The message of the error that `work` throws. The test fails when it throws nothing. */
export function messageOf(work: () => unknown): string {
  try {
    work();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('the call did not throw');
}

/** The settings of the wiring that an environment gives, as the start reads them: the nine keys are made from their variables, and every other value comes from its reader of the settings. */
export function wiringSettingsOf(env: NodeJS.ProcessEnv = completeEnv()): WiringSettings {
  return {
    stateDir: stateDirOf(env),
    agentDid: agentDidOf(env),
    subagentDids: subagentDidsOf(env),
    policyDesk: policyDeskOf(env),
    supplier: supplierKeyOf(env),
    keys: Object.fromEntries(KEY_ROLES.map((role) => [role, keyOf(String(env[KEY_VARIABLES[role]]))])) as WiringSettings['keys'],
    endpoints: endpointsFromEnv(env),
    mock: mockBasesOf(env),
    identityDeployment: buyerSubDelegatorDeployment(env),
    modelLimits: limitsOf(env),
    checkLimits: checkLimitsOf(env),
    fault: faultOf(env),
    pauseMs: pauseOf(env),
  };
}

const dirs: string[] = [];
/** A new folder for a state directory. Each test file calls `cleanDirs` in `afterEach`. */
export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'provisioning-serve-'));
  dirs.push(dir);
  return dir;
}
export function cleanDirs(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}
