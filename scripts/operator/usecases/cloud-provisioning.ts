// Data of use case 4 (cloud provisioning). This file holds public text, synthetic data and amounts in lovelace. The drift tests hold it to the kit, to the two agents and to the mock service.
import { CLAIM_STAKE_LOVELACE, CLAIM_WINDOW_MS } from '../lib/claim-constants.ts';
import type { AgentSpec, EndSpec, KeyUse, SubagentSpec, TenantSeed, UseCase } from '../lib/contract.ts';
import { CLOUD_CAPABILITIES } from '../lib/platform.ts';
import {
  ALFA, COLLATERAL, CORE_KEYS, DELTA, DEMONSTRATION_SENTENCE, ECHO, GOLF, MODULE_MANIFEST_PATH, RESULT_REFS, RESULT_WORDING, RUNTIME_COMMIT, line, organisationKeys, partiesOf,
} from './shared.ts';

const PROVISIONING_ENV = '.env.provisioning-agent';
const POLICY_ENV = '.env.policy-desk';
const PROVISIONING_ORIGIN = 'https://mp-suppliers-provisioning.vector.apexfusion.org';
const POLICY_ORIGIN = 'https://mp-suppliers-policy.vector.apexfusion.org';
const BOND_LOVELACE = 1_000_000n;
const ADVERT_DEPOSIT_LOVELACE = 2_500_000n;
const STAKE_LOVELACE = 10_000_000n;
const ACTIVE: EndSpec = { record: 'active', advert: 'listed', subagents: 'live', successor: null };
const SIGNING_PURPOSES = ['authentication', 'transaction'] as const;
const USE_CASE_WORDS = 'use case 4 (cloud provisioning)';

function supplierKey(key: string, file: string): KeyUse {
  return {
    key, purposes: SIGNING_PURPOSES,
    lines: [
      line(file, 'SUPPLIER_PRIV_KEY_HEX', 'secret'), line(file, 'SUPPLIER_PUB_KEY_HEX', 'pub'),
      line(file, 'SUPPLIER_PKH', 'pkh'), line(file, 'SUPPLIER_ADDRESS', 'address'),
    ],
  };
}

function keyPair(key: string, purposes: KeyUse['purposes'], file: string, prefix: string): KeyUse {
  return { key, purposes, lines: [line(file, `${prefix}_PRIV_KEY_HEX`, 'secret'), line(file, `${prefix}_PKH`, 'pkh')] };
}

const ADVERT_TERMS = { supplierBondLovelace: BOND_LOVELACE, buyerBondLovelace: BOND_LOVELACE, maxOutputTokens: 0, depositLovelace: ADVERT_DEPOSIT_LOVELACE };
// No agent of this use case opens a challenge, so no service wallet keeps a reserve for one.
const CLAIM_TERMS = { stakeLovelace: CLAIM_STAKE_LOVELACE, windowMs: CLAIM_WINDOW_MS, challengeReserveLovelace: null };

const POLICY_DESK: AgentSpec = {
  id: 'policy-desk', kind: 'policy-desk', name: 'Policy Desk',
  description: `${DEMONSTRATION_SENTENCE} Policy desk of an assurer in ${USE_CASE_WORDS}.`,
  capability: CLOUD_CAPABILITIES.check, organisation: GOLF.id, endpoint: POLICY_ORIGIN, folder: 'policy-desk',
  statusUrls: [`${POLICY_ORIGIN}/status`], serviceKey: 'policy-desk-service', serviceContainer: 'policy-service', serviceEnvFile: POLICY_ENV,
  exampleEnvFile: null, envManaged: { mock: true, module1: false }, publicKeyLines: [],
  keys: [supplierKey('policy-desk-supplier', POLICY_ENV), keyPair('policy-desk-service', SIGNING_PURPOSES, POLICY_ENV, 'POLICY_DESK_SERVICE')],
  parties: partiesOf(GOLF), guardianThreshold: 2,
  adverts: [{
    ...ADVERT_TERMS, model: 'policy-desk-v1', priceLovelace: 2_000_000n, windowMs: 480_000,
    supplierKey: 'policy-desk-supplier', origin: POLICY_ORIGIN, runtimeEnvFile: POLICY_ENV, runtimeContainer: 'policy-runtime',
  }],
  cosign: false, faultValues: ['no_submit', 'skip_approval_flag'], stakeLovelace: STAKE_LOVELACE,
  claim: { ...CLAIM_TERMS, claimType: CLOUD_CAPABILITIES.check },
  end: ACTIVE,
};

const PROVISIONING: AgentSpec = {
  id: 'provisioning-agent', kind: 'provisioning-agent', name: 'Provisioning Agent',
  description: `${DEMONSTRATION_SENTENCE} Agent of an organisation that needs cloud resources in ${USE_CASE_WORDS}.`,
  capability: CLOUD_CAPABILITIES.plan, organisation: ECHO.id, endpoint: PROVISIONING_ORIGIN, folder: 'provisioning-agent',
  statusUrls: [`${PROVISIONING_ORIGIN}/status`], serviceKey: 'provisioning-service', serviceContainer: 'provisioning-service', serviceEnvFile: PROVISIONING_ENV,
  exampleEnvFile: null, envManaged: { mock: true, module1: false }, publicKeyLines: [],
  keys: [
    supplierKey('provisioning-supplier', PROVISIONING_ENV),
    keyPair('provisioning-service', SIGNING_PURPOSES, PROVISIONING_ENV, 'PROVISIONING_SERVICE'),
    keyPair('provisioning-delegation-1', ['delegation'], PROVISIONING_ENV, 'PROVISIONING_DELEGATION_1'),
    keyPair('provisioning-delegation-2', ['delegation'], PROVISIONING_ENV, 'PROVISIONING_DELEGATION_2'),
  ],
  parties: partiesOf(ECHO), guardianThreshold: 2,
  adverts: [{
    ...ADVERT_TERMS, model: 'provisioning-agent-v1', priceLovelace: 3_000_000n, windowMs: 2_580_000,
    supplierKey: 'provisioning-supplier', origin: PROVISIONING_ORIGIN, runtimeEnvFile: PROVISIONING_ENV, runtimeContainer: 'provisioning-runtime',
  }],
  cosign: true, faultValues: ['route_wrong_class', 'swap_plan_after_approval', 'pause_before_provision'], stakeLovelace: STAKE_LOVELACE,
  claim: { ...CLAIM_TERMS, claimType: CLOUD_CAPABILITIES.plan },
  end: ACTIVE,
  // The agent hires the Policy Desk by the DID of this line.
  partyDids: [{ line: 'POLICY_DESK_DID', agent: POLICY_DESK.id }],
};

const AGENTS = [PROVISIONING, POLICY_DESK];

const SUBAGENT_WORK: Readonly<Record<string, string>> = {
  'catalog-reader': 'It reads the catalogue and the quotas of the developer portal.',
  'compute-provisioner': 'It sends a plan of the resource class compute to a cloud system.',
  'database-provisioner': 'It sends a plan of the resource class database to a cloud system.',
};
const SUBAGENTS: readonly SubagentSpec[] = Object.entries(SUBAGENT_WORK).map(([id, work]) => {
  const prefix = id.toUpperCase().replace(/-/g, '_');
  return {
    id, parent: PROVISIONING.id, name: id, epoch: 0,
    description: `${DEMONSTRATION_SENTENCE} Subagent of the Provisioning Agent in ${USE_CASE_WORDS}. ${work}`,
    keys: [
      keyPair(`${id}-auth`, ['authentication'], PROVISIONING_ENV, `${prefix}_AUTH`),
      keyPair(`${id}-delegation`, ['delegation'], PROVISIONING_ENV, `${prefix}_DELEGATION`),
    ],
  };
});

function useCaseKey(name: string, about: string): UseCase['keys'][number] {
  return { name, scope: 'use-case', about };
}

// The seed of a tenant: a catalogue of two templates, each with a small and a large size, the quotas, the price table and the policy set. All of it is synthetic.
// Request A of the clean run is a small relational database for development: the cost class is low and the environment is dev, so no rule asks for an approval.
// Request B is a small general virtual machine for production: rule P1 asks for an approval. The same plan serves the failure steps that need an approval (b, c and d).
// Step c needs a larger size of the template of its plan that no rule denies: the large virtual machine. Steps a and e use request A, which needs no approval.
const TENANT_SEED: TenantSeed = {
  cloud_catalogue: [
    { template: 'vm-general', class: 'compute', description: 'Virtual machine for general work (synthetic)', sizes: [{ size: 'small', units: 1 }, { size: 'large', units: 4 }] },
    { template: 'db-relational', class: 'database', description: 'Relational database (synthetic)', sizes: [{ size: 'small', units: 1 }, { size: 'large', units: 4 }] },
  ],
  cloud_quotas: [{ class: 'compute', units: 8 }, { class: 'database', units: 8 }],
  cloud_prices: [
    { template: 'vm-general', size: 'small', monthly_cost: 40, cost_class: 'low' },
    { template: 'vm-general', size: 'large', monthly_cost: 320, cost_class: 'high' },
    { template: 'db-relational', size: 'small', monthly_cost: 50, cost_class: 'low' },
    { template: 'db-relational', size: 'large', monthly_cost: 400, cost_class: 'high' },
  ],
  policy_set: [
    { id: 'P1', text: 'A plan for the production environment needs the approval of the hiring organisation.' },
    { id: 'P2', text: 'A plan of the cost class high needs the approval of the hiring organisation.' },
    { id: 'P3', text: 'A plan names a template of the catalogue, a size of that template, and the cost class that the price table gives to that size.' },
    { id: 'P4', text: 'A database of the size large is not allowed in the development environment.' },
  ],
};

// Each wallet needs one pure collateral output and a float that covers its items. The float rounds up to a multiple of 10 units. The fees are estimates.
// The three runs have 19 jobs of the Provisioning Agent (clean 4, failure 11, the second clean run 4) and 11 plan checks (clean 2, failure 7, the second clean run 2).
const SUPPLIER_ITEMS = [
  { what: 'Deposit of the advert', lovelace: ADVERT_DEPOSIT_LOVELACE },
  { what: 'Fee of the advert', lovelace: 350_000n },
  { what: 'Supplier bond', lovelace: BOND_LOVELACE },
];
const DELEGATION_ITEMS = [
  { what: 'Delegate and Undelegate for 19 sub-delegations', lovelace: 15_200_000n },
  { what: 'One delegation deposit in flight', lovelace: 2_200_000n },
  { what: 'Pay and Accept or Reclaim for 11 plan checks', lovelace: 11_000_000n },
  { what: 'Top-ups', lovelace: 1_000_000n },
];
const SERVICE_ITEMS = [
  { what: 'Stake', lovelace: STAKE_LOVELACE },
  { what: 'Opening of the stake', lovelace: 2_000_000n },
  { what: 'Fees of the stake', lovelace: 820_000n },
  { what: 'Two claims in flight', lovelace: 2n * CLAIM_STAKE_LOVELACE },
  { what: 'Fees of the claims', lovelace: 4_000_000n },
];

// The vault of a run pays the plan checks. One plan check locks 4 units: the price of the Policy Desk (2), the buyer bond (1) and the supplier bond (1). An Accept returns the bonds to their
// payers outside the vault, and a Reclaim returns the whole lock as an output of its own, so the open vault never gets a unit back: the vault holds the sum of the locks of the run.
//   clean:   2 plan checks (request A and request B)                                    2 x 4 =  8 units, vault  8 + 1.3 =  9.3
//   failure: 7 plan checks (steps a, b, d, e and f one each, step c two)                7 x 4 = 28 units, vault 28 + 1.3 = 29.3
// The 1.3 units are the least value of the vault output, which stays in it to the close. One payment is one plan check, so the limit of a transaction is 4 units in each run.
// A later failure run that repeats one step alone needs 4 + 1.3 units, and 8 + 1.3 for step c. The second clean run has the numbers of the clean run.
// The hirer pays each `propose` and each `execute` of the Provisioning Agent from its own wallet (3 units and two bonds of 1), not from the vault.
const USE_CASE: UseCase = {
  name: 'cloud-provisioning',
  title: 'Use case 4 (cloud provisioning)',
  keys: [
    ...CORE_KEYS, ...organisationKeys(GOLF),
    useCaseKey('provisioning-supplier', 'Supplier key of the Provisioning Agent runtime.'),
    useCaseKey(PROVISIONING.serviceKey, 'Service key of the Provisioning Agent. It signs for model hires, the stake and claims.'),
    useCaseKey('provisioning-delegation-1', 'First delegation key of the Provisioning Agent. It signs for plan checks and child delegations.'),
    useCaseKey('provisioning-delegation-2', 'Second delegation key of the Provisioning Agent. It signs for plan checks and child delegations.'),
    ...SUBAGENTS.flatMap((subagent) => [
      useCaseKey(`${subagent.id}-auth`, `Authentication key of ${subagent.id}.`),
      useCaseKey(`${subagent.id}-delegation`, `Delegation key of ${subagent.id}.`),
    ]),
    useCaseKey('policy-desk-supplier', 'Supplier key of the Policy Desk runtime.'),
    useCaseKey(POLICY_DESK.serviceKey, 'Service key of the Policy Desk. It signs for model hires, the stake and claims.'),
  ],
  organisations: [ECHO, GOLF],
  agents: AGENTS,
  subagents: SUBAGENTS,
  records: [],
  compliance: null,
  lifecycle: null,
  tenantSeed: TENANT_SEED,
  // The cloud systems take a verdict only from an agent of the assurer organisation. The supplier and the insurer are the organisations of the other use cases: this use case calls none of their systems.
  tenantOrganisations: { supplier: ALFA.domain, insurer: DELTA.domain, assurer: GOLF.domain },
  // The clean run uses a tenant with the decision of the mock service. The second clean run uses a tenant whose decider is the policy engine: the same requests and steps, another label, another tenant.
  tenantDeciders: [{ decider: 'builtin', tenantPrefix: 'cloud-clean' }, { decider: 'opa', tenantPrefix: 'cloud-opa' }],
  notCovered: {
    lead: 'No run covers these 5 items:',
    items: [
      'No run covers a jury for a wrong verdict of the Policy Desk.',
      'No run asks the identity gateway whether a token is still good. The log line of the cloud system is the proof.',
      'No run covers the expiry time of the refused token. The evidence holds the time of the Undelegate and of the refusal. Only the service log of the agent holds the expiry time.',
      'No run provisions a resource in a real cloud account. The cloud systems are mock systems with synthetic data.',
      'No run covers a verdict of deny or a plan above the quota.',
    ],
  },
  funding: [
    {
      wallet: 'fee', collateralLovelace: COLLATERAL, floatLovelace: 80_000_000n,
      items: [
        { what: 'Deposits of five records', lovelace: 50_000_000n },
        { what: 'Fees of the registrations', lovelace: 2_500_000n },
        { what: 'Deposits of four provenance and software attestations', lovelace: 20_000_000n },
        { what: 'Fees of the provenance and software attestations', lovelace: 1_360_000n },
      ],
    },
    {
      wallet: 'provisioning-supplier', collateralLovelace: COLLATERAL, floatLovelace: 20_000_000n,
      items: [...SUPPLIER_ITEMS, { what: 'Fees of about 19 jobs', lovelace: 16_150_000n }],
    },
    {
      wallet: 'policy-desk-supplier', collateralLovelace: COLLATERAL, floatLovelace: 20_000_000n,
      items: [...SUPPLIER_ITEMS, { what: 'Fees of about 11 plan checks', lovelace: 9_350_000n }],
    },
    { wallet: 'provisioning-delegation-1', collateralLovelace: COLLATERAL, floatLovelace: 30_000_000n, items: DELEGATION_ITEMS },
    { wallet: 'provisioning-delegation-2', collateralLovelace: COLLATERAL, floatLovelace: 30_000_000n, items: DELEGATION_ITEMS },
    {
      wallet: PROVISIONING.serviceKey, collateralLovelace: COLLATERAL, floatLovelace: 170_000_000n,
      items: [...SERVICE_ITEMS, { what: '21 model hires of 2.2 units each', lovelace: 46_200_000n }],
    },
    {
      wallet: POLICY_DESK.serviceKey, collateralLovelace: COLLATERAL, floatLovelace: 140_000_000n,
      items: [...SERVICE_ITEMS, { what: '10 model hires of 2.2 units each', lovelace: 22_000_000n }],
    },
  ],
  attestations: AGENTS.map(({ id }) => ({ agent: id, types: ['provenance', 'software'], format: 50, validDays: 365, envelope: null })),
  runs: [
    { id: 'clean', subject: 'the cloud catalogue and the policy set', tenantPrefix: 'cloud-clean', vaultUnits: 9.3, perTxUnits: 4, totalUnits: 8 },
    { id: 'failure', subject: 'the cloud catalogue and the policy set', tenantPrefix: 'cloud-failure', vaultUnits: 29.3, perTxUnits: 4, totalUnits: 28 },
  ],
  evidenceSteps: [
    {
      id: 'r1-01', run: 'clean', actor: 'hirer', primitive: 'Delegation with a co-signature, vault',
      what: 'The hirer delegates to the Provisioning Agent. The agent co-signs. The hirer submits and opens a vault under the delegation.',
      proof: { refs: { delegation: 1, vault: 1, transaction: 2 } },
    },
    {
      id: 'r1-02', run: 'clean', actor: 'counterparty', primitive: 'A verdict record checked by a relying party',
      what: 'The hirer hires `propose` with request A, a small database for development. The catalog-reader reads the catalogue with its own token. The agent pays the Policy Desk from the vault. The Policy Desk returns the verdict `allow` for the hash of the plan, and the agent accepts it.',
      proof: { refs: { escrow: 2, delegation: 1, vault: 1, transaction: 4 }, projectedRoutes: [['GET /portal/catalogue', 'token', 'allowed', 2, 1, 200]] },
    },
    {
      id: 'r1-03', run: 'clean', actor: 'agent', primitive: 'Routing by sub-delegation',
      what: 'The hirer hires `execute` with no approval. The agent sub-delegates to the database-provisioner, which sends the plan with its own token. The cloud system for development databases checks the verdict record and makes the resource.',
      proof: { refs: { ...RESULT_REFS.hire, delegation: 1 }, projectedRoutes: [['POST /cloud-dev-database/resources', 'token', 'allowed', 2, 1, 201]] },
    },
    {
      id: 'r1-04', run: 'clean', actor: 'counterparty', primitive: 'A verdict record checked by a relying party',
      what: 'The hirer hires `propose` with request B, a small virtual machine for production. The agent pays the Policy Desk from the vault. The Policy Desk returns the verdict `needs_approval` for the hash of the plan, and the agent accepts it.',
      proof: { refs: { escrow: 2, delegation: 1, vault: 1, transaction: 4 }, projectedRoutes: [['GET /portal/catalogue', 'token', 'allowed', 2, 1, 200]] },
    },
    {
      id: 'r1-05', run: 'clean', actor: 'hirer', primitive: 'Attestation: approval', what: 'The hirer approves the digest of the plan of request B with its verdict record.',
      proof: { refs: RESULT_REFS.approval },
    },
    {
      id: 'r1-06', run: 'clean', actor: 'agent', primitive: 'A conditional approval gate',
      what: 'The hirer hires `execute` with the approval. The compute-provisioner sends the plan with its own token. The cloud system for production compute checks the verdict record and the approval and makes the resource.',
      proof: { refs: { ...RESULT_REFS.hire, delegation: 1, attestation: 1 }, projectedRoutes: [['POST /cloud-prod-compute/resources', 'token', 'allowed', 2, 1, 201]] },
    },
    {
      id: 'r1-07', run: 'clean', actor: 'operator', primitive: 'The decider of a tenant',
      what: 'Each cloud call of the run names the decider of its tenant. A call that the policy engine decided names the id of the decision and the revision of the policy.',
      // A file of a tenant of the policy engine must also hold the decision id of each of the two cloud calls and the revision of the policy.
      proof: { refs: { escrow: 2, decider: 1 }, deciderRefs: { opa: { decision: 2, policy: 1 } } },
    },
    {
      id: 'r1-08', run: 'clean', actor: 'hirer', primitive: 'Vault close, undelegate', what: 'The hirer closes the vault and ends the delegation.',
      proof: { refs: RESULT_REFS.close },
    },
    {
      id: 'r2-a', run: 'failure', actor: 'agent', primitive: 'Routing by sub-delegation: the wrong specialist',
      what: 'The Provisioning Agent runs with the fault `route_wrong_class`. The compute-provisioner sends a database plan. Its sub-delegation does not cover the cloud system of the plan, and that system refuses the token.',
      proof: { refs: { ...RESULT_REFS.hire, delegation: 1 }, projectedRoutes: [['POST /cloud-dev-database/resources', 'token', 'refused', 2, 1, 403]] },
    },
    {
      id: 'r2-b', run: 'failure', actor: 'agent', primitive: 'Refusal by a system with no approval',
      what: 'The hirer hires `execute` of the production plan with no approval. The cloud system for production compute refuses the plan.',
      proof: { refs: RESULT_REFS.hire, projectedRoutes: [['POST /cloud-prod-compute/resources', 'token', 'refused', 2, 1, 403]] },
    },
    {
      id: 'r2-c', run: 'failure', actor: 'agent', primitive: 'Refusal of a plan that is not the approved plan',
      what: 'The Provisioning Agent runs with the fault `swap_plan_after_approval`. It pays a second plan check for a larger plan and sends that plan with the approval of the first. The cloud system refuses the approval, because its digest is not the digest of the plan that came.',
      proof: { refs: { escrow: 2, attestation: 1, transaction: 3 }, projectedRoutes: [['POST /cloud-prod-compute/resources', 'token', 'refused', 2, 1, 403]] },
    },
    {
      id: 'r2-d', run: 'failure', actor: 'hirer', primitive: 'Refusal of a revoked approval',
      what: 'The hirer approves the production plan and then revokes the approval. `execute` names the revoked approval, and the cloud system refuses it.',
      proof: { refs: { escrow: 1, attestation: 1, transaction: 4 }, projectedRoutes: [['POST /cloud-prod-compute/resources', 'token', 'refused', 2, 1, 403]] },
    },
    {
      id: 'r2-e', run: 'failure', actor: 'hirer', primitive: 'A live token refused after its authority ended',
      what: 'The Provisioning Agent runs with the fault `pause_before_provision`. The specialist gets its token and waits. The hirer ends the delegation in that time. The cloud system refuses the token, which has not expired.',
      proof: { refs: { escrow: 1, delegation: 1, transaction: 3 }, projectedRoutes: [['POST /cloud-dev-database/resources', 'token', 'refused', 2, 1, 403]] },
    },
    {
      id: 'r2-f', run: 'failure', actor: 'counterparty', primitive: 'Escrow: reclaim after a claim with no result',
      what: 'The Policy Desk runs with the fault `no_submit`. It claims the escrow of the plan check and submits nothing. After the deadline the Provisioning Agent reclaims the escrow, and the refund is an output at the vault. `propose` ends as failed.',
      proof: { refs: { escrow: 2, vault: 1, transaction: 3 } },
    },
  ],
  results: {
    runPrefix: 'use-case-4',
    wording: {
      'Delegation with a co-signature, vault': {
        shows: 'The ledger records the co-signed delegation and the vault it authorizes.',
        doesNotShow: 'That the agent used or exhausted the vault limit.',
      },
      'A verdict record checked by a relying party': {
        shows: 'The evidence links the vault-paid plan check to the signed verdict, which names the hash of the plan and of the policy set.',
        doesNotShow: 'That the verdict is right, or that another model gives the same verdict.',
      },
      'Routing by sub-delegation': {
        shows: 'The specialist of the resource class sent the plan under a sub-delegation of its own. The cloud system allowed the call and holds the resource.',
        doesNotShow: 'That a resource exists in a real cloud account. The cloud systems are mock systems.',
      },
      'Attestation: approval': RESULT_WORDING.approval,
      'A conditional approval gate': {
        shows: 'The cloud system allowed the production plan with the approval. The resource names that approval and the verdict record.',
        doesNotShow: 'That the hirer read the plan. The approval covers the digest only.',
      },
      'The decider of a tenant': {
        shows: 'Each cloud line of the run names the decider of the tenant. A line of the policy engine names a decision id and the pinned policy revision.',
        doesNotShow: 'That the policy engine and the decision of the mock service agree on a call that this run did not make.',
      },
      // The other use cases say here that tests alone cover the refusal of a live token after the end. The failure run of this use case shows that refusal in its step r2-e.
      'Vault close, undelegate': {
        shows: RESULT_WORDING.close.shows,
        doesNotShow: 'That a system refuses a live token after the end. Step r2-e of the failure run shows that refusal.',
      },
      'Routing by sub-delegation: the wrong specialist': {
        shows: 'The cloud system refused the token of the specialist of the other class with the code not_covered. It holds no resource for the request.',
        doesNotShow: 'That the system would refuse each other token that the delegation does not cover.',
      },
      'Refusal by a system with no approval': {
        shows: 'The cloud system refused the production plan when the request had no approval.',
        doesNotShow: 'That the system would refuse a plan with a valid approval.',
      },
      'Refusal of a plan that is not the approved plan': {
        shows: 'The cloud system refused the approval with the code approval_digest_mismatch for a plan that was not the approved one.',
        doesNotShow: 'That the Policy Desk would deny the larger plan. Its second verdict is a model decision.',
      },
      'Refusal of a revoked approval': {
        shows: 'The ledger holds the revoke of the approval before the hire. The cloud system refused the plan with the code approval_revoked.',
        doesNotShow: 'How fast a system sees a revoke that lands while a call is on its way.',
      },
      'A live token refused after its authority ended': {
        shows: 'The ledger holds the Undelegate with its block time. The cloud system refused the token after that time with the code delegation_ended.',
        doesNotShow: 'The expiry time of the token. No result and no line of the log of the mock service holds it. The agent writes it to its own service log only.',
      },
      'Escrow: reclaim after a claim with no result': {
        shows: 'The ledger holds the Claim of the Policy Desk, no Submit, and the Reclaim of the payer after the deadline, with the refund at the vault.',
        doesNotShow: 'Why the Policy Desk submitted nothing. The fault value is in its service log only.',
      },
    },
  },
  moduleManifestPath: MODULE_MANIFEST_PATH,
  runtimeCommit: RUNTIME_COMMIT,
};

export default USE_CASE;
