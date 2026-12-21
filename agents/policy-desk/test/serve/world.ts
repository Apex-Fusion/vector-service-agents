// agents/policy-desk/test/serve/world.ts
// The world of the tests of the service over HTTP. It joins the fixtures of the repo: the stub gateway of id-kit (the sender, the Policy Desk itself and its X.509-SVID), the ledger world of buyer-core
// (the delegation and the record of the sender, read by the real read code over an offline node and a fake Koios), the stub marketplace of hire-kit (a FakeChain whose wallet is the service key, the
// indexer and a model supplier), and the fake policy store of the tests of the job. One clock drives all of them: the clock of the marketplace. No test uses the network: the one listener is the service
// itself, on 127.0.0.1.
import { createPublicKey } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ALLOWLIST, INDEXER, LLM_ADVERT, marketplace } from '@vsa/hire-kit/testing';
import type { Marketplace } from '@vsa/hire-kit/testing';
import { resolveKey } from '@vsa/id-kit/client';
import { createStubGateway, ed25519Key } from '@vsa/id-kit/testing';
import type { StubAgent, StubGateway, TestKey } from '@vsa/id-kit/testing';
import { CONTEXT_HEADERS } from '@vsa/service-kit';
import type { JobContext } from '@vsa/service-kit';
import { keyObjectOfRawKey } from '@vsa/usecase-kit/live';
import { PLANCHECK_SCHEMA } from '@vsa/usecase-kit/protocol';
import type { Document, PlanCheckMessage } from '@vsa/usecase-kit/protocol';
import { CAPTURE, CAPTURE_MS, ISSUER_KEY, delegation, delegationUtxo, ledgerWorld, liveRecord, recordUtxo } from '../../../../packages/buyer-core/test/fixtures/ledger-read-world.ts';
import type { LedgerWorld } from '../../../../packages/buyer-core/test/fixtures/ledger-read-world.ts';
import type { StartOptions } from '../../src/serve/start.ts';
import { Store } from '../job/rig.ts';
import { PLAN_VALUE } from '../job/samples.ts';
import { SERVICE, envWith } from './support.ts';

/** The time of the world: a minute after the tip of the captured ledger. */
export const T = CAPTURE_MS + 60_000;
/** The delegation that the captured payment names, and the escrow that it made. */
export const DELEGATION_ID = CAPTURE.payment.delegation;
export const ESCROW_REF = CAPTURE.payment.escrow_ref;
/** An escrow that a wallet paid and no vault. */
export const PLAIN_ESCROW_REF = CAPTURE.plain_escrow.escrow_ref;
export const ADVERT_REF = `${'d4'.repeat(32)}#1`;
export const LABEL = 'policy desk service test: the policy desk';
/** The DID of the Policy Desk in the stub gateway. A label fixes the identifier of a stub agent, so it is known before the gateway is made. */
export const DESK_DID: string = createStubGateway().createAgent({ label: LABEL }).did;

/** The service key as a key of the stub gateway: the key that signs the request of the Policy Desk for its X.509-SVID is an authentication key of its DID. */
function serviceTestKey(): TestKey {
  const privateKey = keyObjectOfRawKey(SERVICE.privateKeyHex);
  const resolved = resolveKey(privateKey);
  return { kind: resolved.kind, privateKey, publicKey: createPublicKey(privateKey), jwk: resolved.jwk, publicKeyHex: resolved.publicKey, keyHash: resolved.keyHash, thumbprint: resolved.thumbprint };
}

/** What a model says for a plan: its reasoning and its choice, as the one JSON object that the decision asks for. */
export const answerOf = (verdict: string, reasons: readonly string[]): string => JSON.stringify({ reasoning: 'Each rule of the policy set was read against the plan.', choice: { verdict, reasons } });
export const ALLOWS = answerOf('allow', ['No rule denies the plan, and neither P1 nor P2 asks for an approval.']);
export const NEEDS_APPROVAL = answerOf('needs_approval', ['P1: the plan is for the production environment.']);

/** The values that a test of the world changes. */
export interface WorldOptions {
  /** The plan of the request. The default is the plan of the samples of the job. */
  readonly plan?: Document;
  /** The setting of the fault switch. */
  readonly fault?: string;
  /** What the model answers. The default allows the plan. */
  readonly answer?: string;
  /** Settings that replace those of the environment. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface World {
  /** The marketplace of the model hire. Its clock is the clock of the world. */
  readonly m: Marketplace;
  readonly gateway: StubGateway;
  readonly sender: StubAgent;
  /** The Policy Desk itself, as an agent of the gateway: the job asks for its X.509-SVID with the service key. */
  readonly desk: StubAgent;
  readonly delegateKey: TestKey;
  readonly ledger: LedgerWorld;
  /** The policy store behind the transport, and the order in which it was reached. */
  readonly store: Store;
  /** The message that the sender sends: the plan and the delegation of the captured payment. */
  readonly message: PlanCheckMessage;
  /** What the runtime says about the escrow: the captured payment from a vault, the advert and the model of the Policy Desk, and the delegation key as the buyer key. */
  readonly context: JobContext;
  /** The environment of the service. The listener is on a port that the system picks, and the state directory is new. */
  readonly env: NodeJS.ProcessEnv;
  readonly stateDir: string;
  /** What the service is given in place of its real parts. */
  readonly options: StartOptions;
  readonly logs: string[];
}

const dirs: string[] = [];
/** A new empty directory, removed by `cleanDirs`. */
export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'policy-desk-service-'));
  dirs.push(dir);
  return dir;
}
export function cleanDirs(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

/**
 * A world in which every check of the hook passes and the job gives its verdict. The sender is an agent of the stub gateway with a verified organisation and a delegation key. The delegation names it,
 * and the ledger holds its record. The escrow was paid from a vault of the delegation. The policy store gives the policy set of the samples, and the model allows the plan.
 */
export function makeWorld(over: WorldOptions = {}): World {
  const m = marketplace({ t0: T, buyerPkh: SERVICE.pkh, listed: ['llm'] });
  m.llm.answer = over.answer ?? ALLOWS;
  const gateway = createStubGateway({ now: () => m.clock.now });
  const delegateKey = ed25519Key('policy desk service test: the delegate key');
  const sender = gateway.createAgent({ label: 'policy desk service test: the sender', delegation: delegateKey, organisation: { domain: 'provider.example', verified: true } });
  const desk = gateway.createAgent({ label: LABEL, authentication: serviceTestKey() });
  if (desk.did !== DESK_DID) throw new Error('the stub gateway gave another DID to the Policy Desk');
  const utxos = [
    delegationUtxo(DELEGATION_ID, delegation({ delegate: sender.id, delegateKey: delegateKey.keyHash, delegator: { type: 'PrincipalKey', hash: ISSUER_KEY.keyHash, organisation: null } })),
    recordUtxo(sender.id, liveRecord({}, [delegateKey.publicKeyHex])),
  ];
  const ledger = ledgerWorld(utxos, { txs: [CAPTURE.payment.tx, CAPTURE.plain_escrow.tx] });
  const message: PlanCheckMessage = { schema: PLANCHECK_SCHEMA, sender_did: sender.did, delegation: DELEGATION_ID, plan: over.plan ?? PLAN_VALUE };
  const context: JobContext = { escrowRef: ESCROW_REF, advertRef: ADVERT_REF, advertModel: 'policy-desk-v1', buyerPkh: delegateKey.keyHash, paymentLovelace: 4_000_000n, deliverByMs: T + 300_000 };

  const store = new Store([]);
  const logs: string[] = [];
  const stateDir = tempDir();
  const gatewayOrigin = new URL(gateway.baseUrl).origin;
  // The gateway answers its own origin. Every other call goes to the model supplier or the marketplace.
  const routed: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.origin === gatewayOrigin) return gateway.fetch(input, init);
    return m.fetchImpl(input, init);
  };
  const env = envWith({
    AGENT_DID: DESK_DID, PORT: '0', HOST: '127.0.0.1', POLICY_DESK_STATE_DIR: stateDir, IDENTITY_GATEWAY_URL: gateway.baseUrl, VECTOR_MARKETPLACE_INDEXER_URL: INDEXER,
    LLM_MODEL_ALLOWLIST: ALLOWLIST.join(','), LLM_MAX_PRICE_LOVELACE: String(LLM_ADVERT.price_lovelace), LLM_MAX_SUPPLIER_BOND_LOVELACE: String(LLM_ADVERT.supplier_bond_lovelace),
    LLM_MAX_BUYER_BOND_LOVELACE: String(LLM_ADVERT.buyer_bond_lovelace), FAULT_MODE: over.fault ?? '', ...over.env,
  });
  // The hire waits `ms` by moving the clock of the world, after a turn of the event loop.
  const sleep = (ms: number): Promise<void> => new Promise<void>((resolve) => { setImmediate(() => { m.clock.now += ms; resolve(); }); });
  const options: StartOptions = {
    createChain: async () => m.chain, fetchImpl: routed, clock: () => m.clock.now, sleep, log: (line) => { logs.push(line); }, transport: store.transport, ledgerEnv: ledger.env,
    janitorIntervalMs: 3_600_000,
  };
  return { m, gateway, sender, desk, delegateKey, ledger, store, message, context, env, stateDir, options, logs };
}

/** The six headers of the context, as the runtime writes them. */
export function headersOf(context: JobContext): Record<string, string> {
  return {
    [CONTEXT_HEADERS.escrowRef]: context.escrowRef,
    [CONTEXT_HEADERS.advertRef]: context.advertRef,
    [CONTEXT_HEADERS.advertModel]: encodeURIComponent(context.advertModel),
    [CONTEXT_HEADERS.buyerPkh]: context.buyerPkh,
    [CONTEXT_HEADERS.paymentLovelace]: String(context.paymentLovelace),
    [CONTEXT_HEADERS.deliverByMs]: String(context.deliverByMs),
  };
}

/** A message in the wire form that the runtime posts: a one-element array whose content is the request JSON as a text. */
export const wire = (request: unknown): string => JSON.stringify([{ content: typeof request === 'string' ? request : JSON.stringify(request), role: 'user' }]);
