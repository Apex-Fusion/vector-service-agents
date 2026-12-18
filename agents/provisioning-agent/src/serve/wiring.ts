// agents/provisioning-agent/src/serve/wiring.ts
// Joins the folders of the agent (`model`, `subagents`, `check`, `propose`, `execute`) and the kit to the real parts: the chain of each paying key, the gateway, the ledger, the node, the model hires, the
// readers of the advert of the Policy Desk and the durable files. The folders never import each other, and they take every outside source as a port. This file builds the ports, and nothing else decides
// what a job does. It reads no environment variable and no key: the settings and the key material come in as values (src/serve/start.ts reads them).
//
// One queue for each paying key. The `lane` of a `PayingKey` is that queue, and the same object goes to every user of the key. The service key has one wallet, so its lane runs the model hires, one at a
// time. Each delegation key has one wallet too: its lane runs the vault Pay and the Accept of the plan check, the Delegate and the Undelegate of each sub-delegation of a subagent, and the work of the janitor
// of left sub-delegations, which never starts a transaction while the lane is busy. The six keys of the subagents are no paying keys: they sign a sub-delegation and a token, and they own no wallet and no
// queue.
//
// One set of delegation ids. A run of a subagent adds the id of its sub-delegation to the set before its Delegate is sent, and deletes it after the run has updated the list of left sub-delegations. The
// janitor of that list skips an id that is in the set, so it never ends the sub-delegation of a job that still runs.
//
// One deadline for each job. A decision hires a model, and a hire needs the deadline of its job. The deps of a job are made when the job arrives (`proposeDeps`, `executeDeps`): the decision of that job
// holds the deadline of that job, and no other job can change it. The decision `route` ends early enough to leave the time of the plan check. A clean `execute` asks no model: only its fault
// `swap_plan_after_approval` runs a plan check, whose decision ends early enough to leave the time of the call.
//
// One co-sign route for the process. The route signs a Delegate for one of the two delegation keys. It refuses a Delegate that spends an output of any other key of the agent: the service key, the supplier
// key and the six keys of the subagents. Its register of the signed bodies is a file of the state directory, so a restart does not free a delegation key that signed a body. The route reads the validity
// window of a transaction against the start time of the chain, and the start asks the node for that time one time, with a bound.
//
// Two kinds of janitor. One janitor works on the stranded escrows of each of the three paying keys: it takes back an escrow after its `deliver_by` when the terms of the escrow allow it. One works on the left
// sub-delegations. They start together and stop together. Each has its own bound at a stop: a pass that hangs on a call to the node is abandoned, and its entries stay in the state directory for the next
// start.
import { join } from 'node:path';
import { OgmiosProvider, createRealChain, fetchSuppliers, indexerFetch, readAdvert, readDelegation } from '@vsa/buyer-core';
import type { IdentityDeployment, LedgerEnv, RealChainOptions, VaultChain } from '@vsa/buyer-core';
import { PayingKeys, stopJanitorWithin } from '@vsa/hire-kit';
import type { HireLedger, PayingKey } from '@vsa/hire-kit';
import { createGatewayClient } from '@vsa/id-kit/client';
import type { GatewayClient } from '@vsa/id-kit/client';
import { within } from '@vsa/service-kit';
import { systemClock } from '@vsa/usecase-kit/access';
import type { Clock, MockBases } from '@vsa/usecase-kit/access';
import { ledgerReadsFrom } from '@vsa/usecase-kit/buyer';
import type { HireLimits } from '@vsa/usecase-kit/buyer';
import { FileKeyRegister, createCosignRoute, providerLedger } from '@vsa/usecase-kit/cosign';
import type { CosignRoute, CosignSettings } from '@vsa/usecase-kit/cosign';
import { decide } from '@vsa/usecase-kit/decision';
import type { DecisionDeps, ModelLimits } from '@vsa/usecase-kit/decision';
import type { FaultSwitch } from '@vsa/usecase-kit/fault';
import { FileLeftStore, startJanitor } from '@vsa/usecase-kit/janitor';
import type { JanitorDeps } from '@vsa/usecase-kit/janitor';
import { delegationChainOf, tipSlotOf } from '@vsa/usecase-kit/live';
import type { DelegationId, Did } from '@vsa/usecase-kit/protocol';
import { runPlanCheck } from '../check/index.ts';
import type { AdvertRead, CheckDeps, SupplierRow } from '../check/index.ts';
import { EXECUTE_DEADLINE_MS, PROVISION_KEEP_MS } from '../execute/index.ts';
import type { ExecuteDeps } from '../execute/index.ts';
import { ACCEPT_VERDICT_DECISION, ROUTE_DECISION, acceptVerdictInput, routeInput } from '../model/index.ts';
import { PLAN_CHECK_KEEP_MS, PROPOSE_DEADLINE_MS } from '../propose/index.ts';
import type { ProposeDeps } from '../propose/index.ts';
import { provision, readCatalogue } from '../subagents/index.ts';
import type { DelegationKey, SubagentName, SubagentsDeps } from '../subagents/index.ts';
import { KEY_ROLES, keyClashOf } from './keys.ts';
import type { KeyMaterial, KeyRole } from './keys.ts';
import type { Endpoints, SupplierKey } from './settings.ts';

/** The most time that one check of a delegation may take: every read of one check runs inside this budget. A check that does not end in it is a refusal (the ledger could not be read). */
export const LEDGER_BUDGET_MS = 20_000;
/** The most time that one read of the tip of the node may take, for the janitor. */
export const TIP_TIMEOUT_MS = 10_000;
/** The most time that the start waits for the node to give the start time of the chain. */
export const SYSTEM_START_TIMEOUT_MS = 15_000;
/** The state files of the service, inside the state directory. The stranded store of each paying key is in the folder `keys/<key hash>`. */
export const STATE_FILES = { left: 'left', register: 'cosign-register.json' } as const;

/** The two keys of each subagent, by their roles. */
const SUBAGENT_KEYS: Readonly<Record<SubagentName, { readonly authentication: KeyRole; readonly delegation: KeyRole }>> = {
  'catalog-reader': { authentication: 'catalogReaderAuthentication', delegation: 'catalogReaderDelegation' },
  'compute-provisioner': { authentication: 'computeProvisionerAuthentication', delegation: 'computeProvisionerDelegation' },
  'database-provisioner': { authentication: 'databaseProvisionerAuthentication', delegation: 'databaseProvisionerDelegation' },
};

/**
 * What the wiring needs, as values: the state directory, the identities of the agent, of its three subagents and of the Policy Desk, the nine keys, the public values of the supplier key, the endpoints, the
 * mock service, the identity deployment, the limits of the two kinds of hire, the fault switch and the wait of its pause.
 */
export interface WiringSettings {
  readonly stateDir: string;
  readonly agentDid: Did;
  /** The DIDs of the three subagents, by name. */
  readonly subagentDids: Readonly<Record<SubagentName, Did>>;
  /** The DID of the Policy Desk that the plan check hires. */
  readonly policyDesk: Did;
  readonly supplier: SupplierKey;
  readonly keys: Readonly<Record<KeyRole, KeyMaterial>>;
  readonly endpoints: Endpoints;
  readonly mock: MockBases;
  readonly identityDeployment: IdentityDeployment;
  /** The four limits of a model hire. */
  readonly modelLimits: ModelLimits;
  /** The three limits of the plan check. */
  readonly checkLimits: HireLimits;
  readonly fault: FaultSwitch<'provisioning-agent'>;
  /** The wait of the fault `pause_before_provision`, in milliseconds. */
  readonly pauseMs: number;
}

/** The node of the service: the provider of the ledger reads, which also gives the start time of the chain. */
export type ChainProvider = LedgerEnv['provider'] & { getSystemStartMs(): Promise<number> };

/**
 * The readers under the reader of the Policy Desk, by the shapes that the reader uses of them. The real readers of buyer-core have more members, and each of them fits. A test replaces them: the service uses
 * the real ones.
 */
export interface DeskSources {
  readonly fetchSuppliers: (options: { fetchImpl: typeof fetch; capability_id: string }) => Promise<readonly SupplierRow[]>;
  readonly readAdvert: (ref: string, fetchImpl: typeof fetch, koiosUrl: string, identityAdvertAddress: string | null) => Promise<AdvertRead>;
}

/** The steps that spend money or act through a subagent, and that take the deps that the wiring makes for them. A test replaces them to read the deps. */
export interface Runners {
  readonly planCheck: typeof runPlanCheck;
  readonly catalogue: typeof readCatalogue;
  readonly provision: typeof provision;
}

/** The parts of the wiring that a test replaces. The service passes none of them, except the log. */
export interface WiringOptions {
  readonly fetchImpl?: typeof fetch;
  readonly clock?: Clock;
  readonly log?: (line: string) => void;
  /** Makes the chain of a key. Default `createRealChain`, which builds, signs and submits on Vector mainnet. */
  readonly createChain?: (options: RealChainOptions) => Promise<VaultChain>;
  /** The node. Default the Ogmios provider of buyer-core at the address of VECTOR_OGMIOS_URL. */
  readonly provider?: ChainProvider;
  readonly sources?: Partial<DeskSources>;
  readonly runners?: Partial<Runners>;
  /** The slot of the tip of the node, for the janitor. Default the reader of the kit at the address of VECTOR_OGMIOS_URL. */
  readonly tipSlot?: () => Promise<number>;
}

/** A delegation key of the agent as the jobs hand it on: its paying key, and its key material. */
export interface DelegationKeyEntry {
  readonly paying: PayingKey;
  readonly material: KeyMaterial;
}

/** What the wiring gives: the parts that the start and a test read, the deps of each job, and the janitors. */
export interface Wired {
  readonly systemStartMs: number;
  readonly provider: ChainProvider;
  readonly ledger: LedgerEnv;
  readonly gateway: GatewayClient;
  readonly service: PayingKey;
  readonly delegations: readonly PayingKey[];
  readonly leftStore: FileLeftStore;
  /** The ids of the sub-delegations that a run of this process still uses. */
  readonly inFlight: ReadonlySet<string>;
  readonly subagentsDeps: SubagentsDeps;
  proposeDeps(arrivedAt: number): ProposeDeps<DelegationKeyEntry>;
  executeDeps(arrivedAt: number): ExecuteDeps<DelegationKeyEntry>;
  janitorDeps(stopWaitMs: number): JanitorDeps;
  cosignRoute(settings: CosignSettings): CosignRoute;
  startJanitors(intervalMs: number, stopWaitMs: number): { stop(): Promise<void> };
  abandonedLine(waitMs: number): string;
}

/** The paying key of a chain, checked against the key that the chain was made of. */
function checkPaying(key: PayingKey, material: KeyMaterial, what: string): PayingKey {
  if (key.keyHash !== material.pkh) throw new Error(`the chain of the ${what} key does not belong to that key: its key hash is not the key hash of the key`);
  return key;
}

/** The start time of the chain, from the node, with a bound. The co-sign route reads the validity window of a transaction against it. */
async function systemStartOf(provider: ChainProvider): Promise<number> {
  let ms: number;
  try {
    ms = await within(provider.getSystemStartMs(), SYSTEM_START_TIMEOUT_MS);
  } catch {
    throw new Error('the node gave no start time of the chain: the co-sign route needs it to read the validity window of a transaction, so the service does not start without it');
  }
  if (!Number.isSafeInteger(ms) || ms <= 0) throw new Error('the node gave a start time of the chain that is not a time: the co-sign route needs it, so the service does not start with it');
  return ms;
}

/** Builds the ports of the service from its settings. It asks the node for the start time of the chain, and it makes the chain of each of the three paying keys. Nothing else is read or sent here. */
export async function wire(settings: WiringSettings, options: WiringOptions = {}): Promise<Wired> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const clock = options.clock ?? systemClock;
  const log = options.log ?? ((): void => undefined);
  const { endpoints, keys, identityDeployment } = settings;
  const now = (): number => clock.now();
  const sleep = (ms: number): Promise<void> => clock.sleep(ms);
  const note = (line: string): void => {
    try {
      log(line);
    } catch {
      // The line is lost.
    }
  };
  const clash = keyClashOf(keys, settings.supplier.pkh);
  if (clash !== null) {
    throw new Error(clash.kind === 'equal'
      ? `the keys ${clash.first} and ${clash.second} of the service are one key: each key must be a key of its own`
      : `the key ${clash.role} of the service is the supplier key: each key must be a key of its own`);
  }

  const provider: ChainProvider = options.provider ?? new OgmiosProvider({ ogmiosUrl: endpoints.ogmiosUrl, submitUrl: endpoints.submitUrl, koiosUrl: endpoints.koiosUrl });
  const ledger: LedgerEnv = { provider, deployment: identityDeployment, koiosUrl: endpoints.koiosUrl, fetchImpl, budgetMs: LEDGER_BUDGET_MS };
  const systemStartMs = await systemStartOf(provider);

  const chainOf = (role: KeyRole): Promise<VaultChain> => keys[role].withKey((privateKeyHex) => (options.createChain ?? createRealChain)({
    privateKeyHex, koiosUrl: endpoints.koiosUrl, ogmiosUrl: endpoints.ogmiosUrl, submitUrl: endpoints.submitUrl, fetchImpl, identityDeployment,
    ...(endpoints.indexerUrl === undefined ? {} : { indexerUrl: endpoints.indexerUrl }),
  }));
  const registry = new PayingKeys(settings.stateDir);
  const service = checkPaying(await registry.add(await chainOf('service')), keys.service, 'service');
  const delegation1 = checkPaying(await registry.add(await chainOf('delegation1')), keys.delegation1, 'first delegation');
  const delegation2 = checkPaying(await registry.add(await chainOf('delegation2')), keys.delegation2, 'second delegation');
  const delegations: readonly PayingKey[] = [delegation1, delegation2];
  const delegationKeys: readonly KeyMaterial[] = [keys.delegation1, keys.delegation2];
  const entries: readonly DelegationKeyEntry[] = [{ paying: delegation1, material: keys.delegation1 }, { paying: delegation2, material: keys.delegation2 }];
  const entryOf = (keyHash: string): DelegationKeyEntry | null => entries.find((entry) => entry.material.pkh === keyHash) ?? null;
  const otherKeyHashes: readonly string[] = [...KEY_ROLES.map((role) => keys[role]).filter((material) => !delegationKeys.includes(material)).map((material) => material.pkh), settings.supplier.pkh];

  const gateway = createGatewayClient({ baseUrl: endpoints.gatewayUrl, fetch: fetchImpl, now });
  const reads = ledgerReadsFrom(ledger);
  const delegationChain = delegationChainOf({ ...ledger, provider });
  const leftStore = new FileLeftStore(join(settings.stateDir, STATE_FILES.left));

  const ids = new Set<string>();
  const inFlight = { add: (id: DelegationId): void => { ids.add(id); }, delete: (id: DelegationId): void => { ids.delete(id); } };

  /** The hash of the delegate key of a delegation: the leaf of its chain on the ledger. Null when the ledger shows no such delegation. */
  const delegateKeyOf = async (id: DelegationId): Promise<string | null> => {
    const leaf = (await readDelegation(ledger, id)).chain[0];
    return leaf === undefined ? null : leaf.delegation.delegateKey;
  };

  const hireLedger: HireLedger = {
    posted: ({ lockLovelace, feeLovelace }) => { note(`booked a Post: lock ${lockLovelace} lovelace, fee ${feeLovelace} lovelace`); },
    accepted: ({ feeLovelace, txHash }) => { note(`booked an Accept: fee ${feeLovelace} lovelace, transaction ${txHash}`); },
  };
  const indexer = endpoints.indexerUrl === undefined ? {} : { indexerUrl: endpoints.indexerUrl };
  const decisionDeps = (deadlineMs: number): DecisionDeps => ({ key: service, limits: settings.modelLimits, clock: now, sleep, deadlineMs, fetchImpl, ledger: hireLedger, log: note, ...indexer });

  // The two model decisions. Each answer holds the record of the decision and a copy of the choice that the record holds.
  const routeOf = (arrivedAt: number): ProposeDeps<DelegationKeyEntry>['route'] => async ({ text, catalogue }) => {
    const decided = await decide(decisionDeps(arrivedAt + PROPOSE_DEADLINE_MS - PLAN_CHECK_KEEP_MS), ROUTE_DECISION, routeInput(text, catalogue));
    if (!decided.ok) return { ok: false, code: decided.reason };
    const { specialist, template, size, environment } = decided.value.choice;
    return { ok: true, decision: decided.value, choice: { specialist, template, size, environment } };
  };
  const acceptVerdictOf = (deadlineMs: number): CheckDeps['acceptVerdict'] => async ({ plan, verdict }) => {
    const decided = await decide(decisionDeps(deadlineMs), ACCEPT_VERDICT_DECISION, acceptVerdictInput(plan, verdict));
    if (!decided.ok) return { ok: false, code: decided.reason };
    const { accept, reasons } = decided.value.choice;
    return { ok: true, decision: decided.value, choice: { accept, reasons: [...reasons] } };
  };

  // The three subagents, each with its DID and its two keys.
  const subagentOf = (name: SubagentName): SubagentsDeps['subagents'][SubagentName] => {
    const roles = SUBAGENT_KEYS[name];
    return { did: settings.subagentDids[name], authenticationKey: keys[roles.authentication].keyObject, delegationKey: keys[roles.delegation].keyObject, signer: keys[roles.delegation].signer };
  };
  const calls = { fetch: fetchImpl, clock, bases: settings.mock };
  const tokens = { client: gateway };
  const subagentsDeps: SubagentsDeps = {
    subagents: { 'catalog-reader': subagentOf('catalog-reader'), 'compute-provisioner': subagentOf('compute-provisioner'), 'database-provisioner': subagentOf('database-provisioner') },
    subDelegation: { chain: delegationChain, clock, delegationScript: identityDeployment.delegation, bases: settings.mock },
    tokens,
    calls,
    clock,
    leftSink: leftStore,
    inFlight,
    fault: settings.fault,
    pauseMs: settings.pauseMs,
    log: note,
  };
  const agentKeyOf = (key: DelegationKeyEntry): DelegationKey => ({ signer: key.material.signer, walletAddress: key.material.address, queue: key.paying.lane });

  const runners: Runners = { planCheck: options.runners?.planCheck ?? runPlanCheck, catalogue: options.runners?.catalogue ?? readCatalogue, provision: options.runners?.provision ?? provision };
  const sources: DeskSources = { fetchSuppliers, readAdvert, ...options.sources };

  const catalogueOf: ProposeDeps<DelegationKeyEntry>['catalogue'] = async (input, key, signal) => {
    const read = await runners.catalogue(subagentsDeps, { tenant: input.tenant, delegation: input.delegation, key: agentKeyOf(key) }, { deadline: input.deadline_ms, ...(signal === undefined ? {} : { signal }) });
    return read.ok ? { ok: true, value: read.value } : { ok: false, code: read.code };
  };
  const provisionOf: ExecuteDeps<DelegationKeyEntry>['provision'] = async (input, key, signal) => {
    const sent = await runners.provision(
      subagentsDeps,
      { tenant: input.tenant, delegation: input.delegation, key: agentKeyOf(key), class: input.class, environment: input.environment, body: input.body },
      { deadline: input.deadline_ms, ...(signal === undefined ? {} : { signal }) },
    );
    return sent.ok ? { ok: true, value: { answer: sent.value.answer, system: sent.value.system, route: sent.value.route } } : { ok: false, code: sent.code };
  };
  // The plan check of a job. `decisionDeadlineMs` is the deadline of the model hire of its decision: the deadline of `propose`, and for the fault of `execute` the time that is left before the call.
  const planCheckOf = (decisionDeadlineMs: number): ProposeDeps<DelegationKeyEntry>['planCheck'] => (input, key, signal) => {
    const deps: CheckDeps = {
      key: key.paying,
      hire: { clock: now, sleep, fetchImpl, ledger: hireLedger, log: note, ...indexer },
      reads,
      limits: settings.checkLimits,
      desk: settings.policyDesk,
      adverts: {
        // `fetchSuppliers` of buyer-core takes no address of an indexer: it builds its request on the one that VECTOR_MARKETPLACE_INDEXER_URL gave it when it loaded. `indexerFetch` of buyer-core sends
        // that request to the indexer of the settings, so the listing and the hires read one indexer. With no setting the request goes as buyer-core wrote it.
        listAdverts: (capabilityId) => sources.fetchSuppliers({ fetchImpl: indexerFetch(endpoints.indexerUrl, fetchImpl), capability_id: capabilityId }),
        // `readAdvert` gets the advert address of the identity deployment: without it every advert of a Policy Desk reads as an error, and the reader gives `policy_desk_unavailable`.
        readAdvert: (ref) => sources.readAdvert(ref, fetchImpl, endpoints.koiosUrl, identityDeployment.advert.address),
      },
      acceptVerdict: acceptVerdictOf(decisionDeadlineMs),
      clock: now,
      log: note,
    };
    return runners.planCheck(deps, input, signal);
  };

  let tip: (() => Promise<number>) | undefined;
  const tipSlot = options.tipSlot ?? (async (): Promise<number> => {
    tip ??= tipSlotOf({ fetch: fetchImpl, ogmiosUrl: endpoints.ogmiosUrl, timeoutMs: TIP_TIMEOUT_MS });
    return tip();
  });
  const janitorDeps = (stopWaitMs: number): JanitorDeps => ({
    store: leftStore, chain: delegationChain, delegationScript: identityDeployment.delegation,
    signerOf: (keyHash) => entryOf(keyHash)?.material.signer ?? null,
    queueOf: (keyHash) => {
      const entry = entryOf(keyHash);
      if (entry === null) throw new Error('the janitor asked for the queue of a key that the service does not hold');
      return entry.paying.lane;
    },
    tipSlot, clock, log: note, inFlight: (id) => ids.has(id), stopWaitMs,
  });

  return {
    systemStartMs, provider, ledger, gateway, service, delegations, leftStore, inFlight: ids, subagentsDeps,
    proposeDeps: (arrivedAt) => ({
      agent: { did: settings.agentDid },
      reads,
      delegateKeyOf,
      delegationKeys: { find: entryOf },
      catalogue: catalogueOf,
      route: routeOf(arrivedAt),
      planCheck: planCheckOf(arrivedAt + PROPOSE_DEADLINE_MS),
      clock,
      log: note,
    }),
    executeDeps: (arrivedAt) => ({
      agent: { did: settings.agentDid },
      reads,
      delegateKeyOf,
      delegationKeys: { find: entryOf },
      provision: provisionOf,
      catalogue: catalogueOf,
      planCheck: planCheckOf(arrivedAt + EXECUTE_DEADLINE_MS - PROVISION_KEEP_MS),
      fault: settings.fault,
      clock,
      log: note,
    }),
    janitorDeps,
    cosignRoute: (cosign) => {
      const made = createCosignRoute({
        agentDid: settings.agentDid,
        deployment: identityDeployment,
        delegationKeys: delegationKeys.map((material) => ({ publicKey: material.publicKeyHex, sign: (bodyHash: Uint8Array) => material.signBodyHash(bodyHash) })),
        otherKeyHashes,
        settings: cosign,
        ledger: providerLedger(provider, identityDeployment),
        register: new FileKeyRegister(join(settings.stateDir, STATE_FILES.register)),
        systemStartMs,
        now,
        log: note,
      });
      if (!made.ok) throw new Error(`the co-sign route is refused: ${made.detail}`);
      return made.value;
    },
    startJanitors: (intervalMs, stopWaitMs) => {
      const left = startJanitor(janitorDeps(stopWaitMs), intervalMs);
      const stranded = registry.startJanitors(intervalMs, { clock: now, log: note });
      return { stop: async () => { await Promise.all([stopJanitorWithin(stranded, stopWaitMs, note), left.stop()]); } };
    },
    abandonedLine: (waitMs) => {
      const refs = registry.list().flatMap((key) => key.stranded.list().map((entry) => entry.escrow_ref));
      return `stopping: the job that is running did not finish within ${waitMs} ms and is abandoned; the state directory holds ${refs.length} ${refs.length === 1 ? 'escrow' : 'escrows'} `
        + `for the janitors of the next start${refs.length === 0 ? '' : `: ${refs.join(', ')}`}`;
    },
  };
}
