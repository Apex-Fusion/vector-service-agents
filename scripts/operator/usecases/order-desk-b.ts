// scripts/operator/usecases/order-desk-b.ts - the data of Order Desk B: a second Order Desk of the organisation alfa, kept as a small use case of its own. The file holds the keys, the one agent with its three adverts
// and the funding. Order Desk B runs the images of the Order Desk of use case 1 (inventory reorder), on its own host, with its own keys, env files, host names and ports. It has no run, no evidence step, no
// attestation, no subagent and no record besides the agent. Its lots (the models, the prices, the bonds, the windows and the deposits) are those of the Order Desk of use case 1: the file reads them from the data of
// that use case, and gives each lot its own names. The operator tasks read this value and nothing else about the use case. The keys, the organisations and the helpers that every use case shares are in `shared.ts`.
// The file holds public text and amounts in lovelace (bigint). It holds no key, no wallet address, no DID and no hash of a run, and no contact address: the contact is a setting.
import { INVENTORY_CAPABILITIES } from '../../../packages/usecase-kit/src/inventory/index.ts';
import { CLAIM_STAKE_LOVELACE, CLAIM_WINDOW_MS } from '../lib/claim-constants.ts';
import type { AdvertSpec, AgentSpec, FundingLine, KeyUse, UseCase } from '../lib/contract.ts';
import inventoryReorder from './inventory-reorder.ts';
import { ALFA, COLLATERAL, CORE_KEYS, DELTA, DEMONSTRATION_SENTENCE, MODULE_MANIFEST_PATH, RUNTIME_COMMIT, line, organisationKeys, partiesOf } from './shared.ts';

const ORDER_ENV = '.env.order-desk-b';
const ORDER_SMALL_ENV = '.env.order-desk-b-small';
const ORDER_MEDIUM_ENV = '.env.order-desk-b-medium';
const ORDER_LARGE_ENV = '.env.order-desk-b-large';

const ORDERS_SMALL_ORIGIN = 'https://mp-suppliers-orders-b-small.vector.apexfusion.org';
const ORDERS_MEDIUM_ORIGIN = 'https://mp-suppliers-orders-b-medium.vector.apexfusion.org';
const ORDERS_LARGE_ORIGIN = 'https://mp-suppliers-orders-b-large.vector.apexfusion.org';

const ORDER_KEYS: readonly KeyUse[] = [
  {
    key: 'order-b-small-supplier', purposes: ['authentication', 'transaction'],
    lines: [
      line(ORDER_SMALL_ENV, 'SUPPLIER_PRIV_KEY_HEX', 'secret'), line(ORDER_SMALL_ENV, 'SUPPLIER_PUB_KEY_HEX', 'pub'), line(ORDER_SMALL_ENV, 'SUPPLIER_PKH', 'pkh'), line(ORDER_SMALL_ENV, 'SUPPLIER_ADDRESS', 'address'),
      line(ORDER_ENV, 'SMALL_SUPPLIER_PKH', 'pkh'), line(ORDER_ENV, 'SMALL_SUPPLIER_PUB_KEY_HEX', 'pub'),
    ],
  },
  {
    key: 'order-b-medium-supplier', purposes: ['authentication', 'transaction'],
    lines: [
      line(ORDER_MEDIUM_ENV, 'SUPPLIER_PRIV_KEY_HEX', 'secret'), line(ORDER_MEDIUM_ENV, 'SUPPLIER_PUB_KEY_HEX', 'pub'), line(ORDER_MEDIUM_ENV, 'SUPPLIER_PKH', 'pkh'), line(ORDER_MEDIUM_ENV, 'SUPPLIER_ADDRESS', 'address'),
      line(ORDER_ENV, 'MEDIUM_SUPPLIER_PKH', 'pkh'), line(ORDER_ENV, 'MEDIUM_SUPPLIER_PUB_KEY_HEX', 'pub'),
    ],
  },
  {
    key: 'order-b-large-supplier', purposes: ['authentication', 'transaction'],
    lines: [
      line(ORDER_LARGE_ENV, 'SUPPLIER_PRIV_KEY_HEX', 'secret'), line(ORDER_LARGE_ENV, 'SUPPLIER_PUB_KEY_HEX', 'pub'), line(ORDER_LARGE_ENV, 'SUPPLIER_PKH', 'pkh'), line(ORDER_LARGE_ENV, 'SUPPLIER_ADDRESS', 'address'),
      line(ORDER_ENV, 'LARGE_SUPPLIER_PKH', 'pkh'), line(ORDER_ENV, 'LARGE_SUPPLIER_PUB_KEY_HEX', 'pub'),
    ],
  },
  { key: 'order-desk-b-service', purposes: ['authentication', 'transaction'], lines: [line(ORDER_ENV, 'ORDER_DESK_SERVICE_PRIV_KEY_HEX', 'secret'), line(ORDER_ENV, 'ORDER_DESK_SERVICE_PKH', 'pkh')] },
];

// The lots of the Order Desk of use case 1. Each advert of Order Desk B takes the model, the price, the bonds, the window, the token limit and the deposit of the advert with the same model there, and the names below.
const FIRST_DESK = inventoryReorder.agents.find(({ id }) => id === 'order-desk');
if (FIRST_DESK === undefined) throw new Error('the data of use case 1 holds no agent order-desk');
const LOT_NAMES: Readonly<Record<string, Pick<AdvertSpec, 'supplierKey' | 'origin' | 'runtimeEnvFile' | 'runtimeContainer'>>> = {
  'lot-small': { supplierKey: 'order-b-small-supplier', origin: ORDERS_SMALL_ORIGIN, runtimeEnvFile: ORDER_SMALL_ENV, runtimeContainer: 'orders-b-small-runtime' },
  'lot-medium': { supplierKey: 'order-b-medium-supplier', origin: ORDERS_MEDIUM_ORIGIN, runtimeEnvFile: ORDER_MEDIUM_ENV, runtimeContainer: 'orders-b-medium-runtime' },
  'lot-large': { supplierKey: 'order-b-large-supplier', origin: ORDERS_LARGE_ORIGIN, runtimeEnvFile: ORDER_LARGE_ENV, runtimeContainer: 'orders-b-large-runtime' },
};
const ADVERTS: readonly AdvertSpec[] = FIRST_DESK.adverts.map((advert) => {
  const names = LOT_NAMES[advert.model];
  if (names === undefined) throw new Error(`Order Desk B holds no names for the lot ${advert.model}`);
  return { ...advert, ...names };
});

const ORDER_DESK_B: AgentSpec = {
  id: 'order-desk-b', kind: 'order-desk', name: 'Order Desk B',
  description: `${DEMONSTRATION_SENTENCE} Second order desk of a supplier. It runs the code of the Order Desk of use case 1 (inventory reorder).`,
  capability: INVENTORY_CAPABILITIES.order, organisation: ALFA.id, endpoint: ORDERS_SMALL_ORIGIN, folder: 'order-desk-b', serviceEnvFile: ORDER_ENV, serviceKey: 'order-desk-b-service',
  statusUrls: [`${ORDERS_SMALL_ORIGIN}/status`, `${ORDERS_MEDIUM_ORIGIN}/status`, `${ORDERS_LARGE_ORIGIN}/status`],
  keys: ORDER_KEYS, parties: partiesOf(ALFA), guardianThreshold: 2,
  adverts: ADVERTS,
  cosign: false, faultValues: ['confirm_wrong_lot'], stakeLovelace: 10_000_000n,
  claim: { stakeLovelace: CLAIM_STAKE_LOVELACE, windowMs: CLAIM_WINDOW_MS, claimType: INVENTORY_CAPABILITIES.order, challengeReserveLovelace: null },
  serviceContainer: 'orders-b-service', exampleEnvFile: null, envManaged: { mock: true, module1: true }, publicKeyLines: [],
  end: { record: 'active', advert: 'listed', subagents: 'live', successor: null },
};

// The funding of each wallet, in lovelace: one pure output of `COLLATERAL` as collateral, and a float. The float is the sum of the items, and it is not rounded: Order Desk B has no run, so the items hold the steps of the
// deploy (the record, the stake and the three adverts) and the first order only. The run wallet sends each wallet what it lacks. A wallet that holds enough gets nothing.
const SUPPLIER_ITEMS: FundingLine['items'] = [
  { what: 'Deposit of the advert', lovelace: 2_500_000n },
  { what: 'Fee of the advert', lovelace: 350_000n },
  { what: 'Supplier bond', lovelace: 1_000_000n },
  { what: 'Fees of about 2 jobs', lovelace: 1_800_000n },
];

const USE_CASE: UseCase = {
  name: 'order-desk-b',
  title: 'Order Desk B (a second Order Desk)',
  keys: [
    ...CORE_KEYS,
    ...organisationKeys(ALFA),
    { name: 'order-b-small-supplier', scope: 'use-case', about: 'Supplier key of the Order Desk B runtime for the small lot.' },
    { name: 'order-b-medium-supplier', scope: 'use-case', about: 'Supplier key of the Order Desk B runtime for the medium lot.' },
    { name: 'order-b-large-supplier', scope: 'use-case', about: 'Supplier key of the Order Desk B runtime for the large lot.' },
    { name: 'order-desk-b-service', scope: 'use-case', about: 'Service key of Order Desk B.' },
  ],
  organisations: [ALFA],
  agents: [ORDER_DESK_B],
  subagents: [],
  funding: [
    {
      wallet: 'fee', collateralLovelace: COLLATERAL, floatLovelace: 10_500_000n,
      items: [
        { what: 'Deposit of the record', lovelace: 10_000_000n },
        { what: 'Fee of the registration', lovelace: 500_000n },
      ],
    },
    { wallet: 'order-b-small-supplier', collateralLovelace: COLLATERAL, floatLovelace: 5_650_000n, items: SUPPLIER_ITEMS },
    { wallet: 'order-b-medium-supplier', collateralLovelace: COLLATERAL, floatLovelace: 5_650_000n, items: SUPPLIER_ITEMS },
    { wallet: 'order-b-large-supplier', collateralLovelace: COLLATERAL, floatLovelace: 5_650_000n, items: SUPPLIER_ITEMS },
    {
      wallet: 'order-desk-b-service', collateralLovelace: COLLATERAL, floatLovelace: 17_220_000n,
      items: [
        { what: 'Stake', lovelace: 10_000_000n },
        { what: 'Opening of the stake', lovelace: 2_000_000n },
        { what: 'Fees of the stake', lovelace: 820_000n },
        { what: 'Two model hires of 2.2 units each', lovelace: 4_400_000n },
      ],
    },
  ],
  attestations: [],
  runs: [],
  evidenceSteps: [],
  // No run, no evidence and no results page: the run prefix is null, so Order Desk B has no use case number, and the wording table has no entry.
  results: { runPrefix: null, wording: {} },
  moduleManifestPath: MODULE_MANIFEST_PATH,
  runtimeCommit: RUNTIME_COMMIT,
  records: [],
  compliance: null,
  lifecycle: null,
  tenantSeed: null,
  tenantOrganisations: { supplier: ALFA.domain, insurer: DELTA.domain },
  notCovered: {
    lead: 'Order Desk B has no runs of its own. No run covers these items:',
    items: [
      'The claim, the challenge and the hold of Order Desk B.',
      'The attestations of Order Desk B.',
      'The orders that Order Desk B takes. The Order Desk of use case 1 has the runs for the same code.',
    ],
  },
};

export default USE_CASE;
