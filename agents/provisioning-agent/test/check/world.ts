// agents/provisioning-agent/test/check/world.ts: the world of the tests of the plan check. The Policy Desk is a template supplier behind one fetch and one FakeChain that holds a vault, with its own advert,
// key and endpoint. The paying key is a delegation key of the agent: the escrow that the vault pays names it as its buyer. The model is a scripted function, and the listing of the indexer is a table that a
// test sets. Nothing uses the network, and the clock is the one of the test.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeChain } from '@vsa/buyer-core';
import type { VaultChain } from '@vsa/buyer-core';
import { PayingKeys } from '@vsa/hire-kit';
import type { HireLedger } from '@vsa/hire-kit';
import { T0, stubKey } from '@vsa/hire-kit/testing';
import type { StubKey } from '@vsa/hire-kit/testing';
import type { DelegationReading, HireLimits, LedgerReads, LiveVaults } from '@vsa/usecase-kit/buyer';
import { CLOUD_CAPABILITIES } from '@vsa/usecase-kit/cloud';
import type { CloudPlan, VerdictDocument } from '@vsa/usecase-kit/cloud';
import { agentIdOf } from '@vsa/usecase-kit/protocol';
import type { DelegationId } from '@vsa/usecase-kit/protocol';
import { canonicalize, sha256Utf8Hex } from '@vsa/vector-read';
import type { IdentityAdvertDatum } from '@vsa/vector-read';
import { PLAN_CHECK_RESERVE_MS, runPlanCheck } from '../../src/check/index.ts';
import type { AcceptVerdictAnswer, AdvertRead, CheckDeps, PlanCheckInput, PlanCheckResult, SupplierRow } from '../../src/check/index.ts';
import { ADVERT_REF, AGENT_DID, DELEGATION, DESK_DID, decisionOf, planOf, verdictText } from '../fixtures.ts';

export { T0 };

export const DESK_ID = agentIdOf(DESK_DID);
/** The endpoint of the advert: an address of the documentation range, as the tests of the other agents use it, so the fetch of the hire kit looks up no host name. No test calls it. */
export const DESK_ENDPOINT = 'https://203.0.113.61';
export const DESK_MODEL = 'policy-desk-v1';
/** The delegation key of the agent: the buyer of the escrow that the vault pays. */
export const BUYER_PKH = 'c9'.repeat(28);
export const LIMIT = { perTx: 7_000_000n, total: 14_000_000n, periodMs: 86_400_000 };
/** The three limits of the hire of the Policy Desk: its price and the bonds of its advert. */
export const LIMITS: HireLimits = { maxPriceLovelace: 1_000_000n, maxSupplierBondLovelace: 2_000_000n, maxBuyerBondLovelace: 2_000_000n };
/** The `max_processing_ms` of the advert. */
const WINDOW_MS = 480_000;

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
/** Not the key of the advert: what a forged receipt is signed with. */
const FORGER = stubKey('provisioning check test: somebody else');

/** The reads of the ledger that follow the FakeChain. A test sets the delegation, or makes a read fail. */
export class FakeReads implements LedgerReads {
  readonly delegations = new Map<string, DelegationReading | null>();

  constructor(private readonly chain: FakeChain) {}

  async delegation(id: DelegationId): Promise<DelegationReading | null> {
    return this.delegations.get(id) ?? null;
  }

  async liveVaults(id: DelegationId, _atMs: number): Promise<LiveVaults> {
    const refs = this.chain.vaults().filter((vault) => vault.kind === 'Live' && !vault.consumed && vault.delegation === id).map((vault) => vault.ref);
    return { refs, complete: true };
  }
}

/** The message of a wire payload: the payload is the one-element message list of the runtime, and the content of its element is the JSON text of the message. */
export function messageOf(payload: string): unknown {
  const list = JSON.parse(payload) as Array<{ content: string }>;
  return JSON.parse(list[0]!.content);
}

interface DeskJob {
  readonly escrowRef: string;
  readonly payload: string;
  finished?: Record<string, unknown>;
}

/** The Policy Desk as the runtime of the agent template serves it: `GET /capability`, `GET /status`, `POST /v1/job` and `GET /v1/job/:id`. It plays the Claim and the Submit on the FakeChain. */
export class DeskSupplier {
  /** Every send, with the escrow that it names and the payload of its body. */
  readonly sends: Array<{ escrowRef: string; payload: string }> = [];
  readonly jobs = new Map<string, DeskJob>();
  /** Answer every send with this refusal, before the Claim: the escrow stays Open. */
  refuse: { status: number; code: string } | null = null;
  /** The job fails after its Claim: the poll says that it failed, and nothing is submitted. */
  failJob = false;
  /** Sign the receipt with another key than the key of the advert. */
  forge = false;
  /** The text that the job answers for the payload that it got. By default it is a verdict `allow` for the plan of the message. */
  answer: (payload: string) => string = (payload) => verdictText((messageOf(payload) as { plan: CloudPlan }).plan);

  constructor(readonly key: StubKey, private readonly chain: FakeChain) {}

  async handle(method: string, path: string, body: string): Promise<Response> {
    if (method === 'GET' && path === '/capability') {
      return json(200, {
        capability_id: CLOUD_CAPABILITIES.check, model: DESK_MODEL, max_output_tokens: 8192, max_processing_ms: WINDOW_MS, price_lovelace: '200000', advert_ref: ADVERT_REF, supplier_pkh: this.key.pkh,
        pub_key_hex: this.key.pubKeyHex, agent_id: DESK_ID, agent_did: DESK_DID,
      });
    }
    if (method === 'GET' && path === '/status') return json(200, { status: 'free', last_seen: '2026-11-24T09:00:00.000Z', active_sessions: 0, max_sessions: 1 });
    if (method === 'POST' && path === '/v1/job') return this.post(body);
    if (method === 'GET' && path.startsWith('/v1/job/')) return this.poll(decodeURIComponent(path.slice('/v1/job/'.length)));
    return json(404, { reason: 'no_route', message: `nothing at ${method} ${path}` });
  }

  private post(body: string): Response {
    const request = JSON.parse(body) as { escrow_ref?: unknown; payload?: unknown };
    const escrowRef = typeof request.escrow_ref === 'string' ? request.escrow_ref : '';
    const payload = typeof request.payload === 'string' ? request.payload : '';
    this.sends.push({ escrowRef, payload });
    if (this.refuse !== null) return json(this.refuse.status, { error: this.refuse.code, message: `the service refused the job (${this.refuse.code})`, reason: this.refuse.code });
    const datum = this.chain.escrowDatum(escrowRef);
    if (datum === undefined) return json(404, { reason: 'escrow_not_found', message: 'no such escrow' });
    if (sha256Utf8Hex(payload) !== datum.prompt_hash) return json(409, { reason: 'prompt_mismatch', message: 'the payload does not hash to the prompt_hash of the escrow' });
    this.chain.markClaimed(escrowRef);
    const id = `00000000-0000-4000-8000-${String(this.jobs.size + 1).padStart(12, '0')}`;
    this.jobs.set(id, { escrowRef, payload });
    return json(202, { job_id: id, status: 'accepted', escrow_ref: escrowRef });
  }

  private poll(id: string): Response {
    const job = this.jobs.get(id);
    if (job === undefined) return json(404, { reason: 'job_not_found', message: `no job found with id ${id}` });
    if (this.failJob) return json(502, { status: 'failed', reason: 'service_failure', message: 'the service did not answer', escrow_ref: job.escrowRef });
    if (job.finished === undefined) {
      const text = this.answer(job.payload);
      const receipt = {
        escrow_ref: job.escrowRef, supplier_pkh: this.key.pkh, prompt_hash: sha256Utf8Hex(job.payload), response_hash: sha256Utf8Hex(text), model: DESK_MODEL, prompt_tokens: 0, completion_tokens: 0,
        wallclock_ms: 1204, agent_did: DESK_DID,
      };
      const signature = (this.forge ? FORGER : this.key).sign(receipt);
      this.chain.markSubmitted(job.escrowRef, sha256Utf8Hex(canonicalize({ receipt, signature })));
      job.finished = {
        choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        receipt, receipt_signature: signature, escrow_ref: job.escrowRef, submitted_ref: `${'ef'.repeat(32)}#0`,
      };
    }
    return json(200, job.finished);
  }
}

/** The answer of a model that accepts a verdict. */
export const yes = (): AcceptVerdictAnswer => ({ ok: true, decision: decisionOf('accept_verdict', { accept: true, reasons: [] }), choice: { accept: true, reasons: [] } });
/** The answer of a model that does not accept a verdict. */
export function no(reasons: readonly string[] = ['The verdict is allow, and the plan is for production.']): AcceptVerdictAnswer {
  return { ok: true, decision: decisionOf('accept_verdict', { accept: false, reasons: [...reasons] }), choice: { accept: false, reasons: [...reasons] } };
}

/** The model as a function. By default it accepts. */
export class ScriptedModel {
  readonly calls: Array<{ plan: CloudPlan; verdict: VerdictDocument }> = [];
  answer: (input: { plan: CloudPlan; verdict: VerdictDocument }) => unknown = yes;

  readonly acceptVerdict = async (input: { plan: CloudPlan; verdict: VerdictDocument }): Promise<AcceptVerdictAnswer> => {
    this.calls.push(input);
    // A test gives the answer of a port, and it may give an answer that breaks the type, to see what the plan check does with it.
    return (await this.answer(input)) as AcceptVerdictAnswer;
  };
}

export interface World {
  readonly clock: { now: number };
  readonly chain: FakeChain;
  readonly desk: DeskSupplier;
  readonly reads: FakeReads;
  readonly model: ScriptedModel;
  readonly log: string[];
  readonly booked: { posted: number; accepted: number };
  /** The rows that the indexer lists, and what the chain shows of the advert. A test replaces them. */
  listing: { rows: () => readonly SupplierRow[] | Promise<readonly SupplierRow[]>; advert: () => AdvertRead | Promise<AdvertRead> };
  /** The capabilities that the indexer was asked for, and the references that the chain was asked for. */
  readonly listed: string[];
  readonly read: string[];
  readonly deps: CheckDeps;
  readonly vault: string;
  input(over?: Partial<PlanCheckInput>): PlanCheckInput;
  run(input?: PlanCheckInput, deps?: CheckDeps, signal?: AbortSignal): Promise<PlanCheckResult>;
  /** The Pays that were made: a Pay spends the vault that it pays from. */
  paid(): number;
}

const dirs: string[] = [];
/** Removes the state folders of the paying keys that `world` made. Each test file calls it in `afterEach`. */
export function cleanWorlds(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

/** The row of the indexer for the advert of the desk. */
export const row = (over: Partial<SupplierRow> = {}): SupplierRow => ({ utxo_ref: ADVERT_REF, capability_id: CLOUD_CAPABILITIES.check, advert_status: 'Active', agent_id: DESK_ID, ...over });
/** What the chain shows of the advert of the desk. */
export const shown = (over: Partial<Extract<AdvertRead, { spent: boolean }>> = {}): AdvertRead => ({ spent: false, agentId: DESK_ID, advert: { status: 'Active', capability_id: CLOUD_CAPABILITIES.check }, ...over });

export async function world(options: { readonly limit?: typeof LIMIT } = {}): Promise<World> {
  const dir = mkdtempSync(join(tmpdir(), 'provisioning-check-'));
  dirs.push(dir);
  const clock = { now: T0 };
  const deskKey = stubKey('provisioning check test: policy desk');
  const advert: IdentityAdvertDatum = {
    supplier_pkh: deskKey.pkh, capability_id: CLOUD_CAPABILITIES.check, model: DESK_MODEL, max_output_tokens: 8192, max_processing_ms: WINDOW_MS, price_lovelace: 200_000n, supplier_bond_lovelace: 1_000_000n,
    buyer_bond_lovelace: 1_000_000n, endpoint_url: DESK_ENDPOINT, detail_uri: '', detail_hash: sha256Utf8Hex(''), advertised_at: 1_786_529_315_923, status: 'Active', agent_id: DESK_ID,
  };
  const chain = new FakeChain({ adverts: { [ADVERT_REF]: advert }, clock: () => clock.now, prefix: 'provisioning-check-test/', buyerPkh: BUYER_PKH });
  const desk = new DeskSupplier(deskKey, chain);
  const fetchImpl = (async (target: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(target));
    if (url.origin !== DESK_ENDPOINT) return json(404, { reason: 'no_route', message: `nothing at ${url.href}` });
    return desk.handle(init.method ?? 'GET', url.pathname, typeof init.body === 'string' ? init.body : '');
  }) as typeof fetch;
  const paying: VaultChain = {
    wallet: () => chain.wallet(), postEscrow: (args) => chain.postEscrow(args), reclaim: (ref) => chain.reclaim(ref), escrowState: (ref) => chain.escrowState(ref),
    onChainReceiptHash: (ref) => chain.onChainReceiptHash(ref), readAdvert: (ref) => chain.readAdvert(ref), accept: (ref) => chain.accept(ref), payFromVault: (args) => chain.payFromVault(args),
  };
  const key = await new PayingKeys(dir).add(paying);
  const reads = new FakeReads(chain);
  reads.delegations.set(DELEGATION, { delegate: agentIdOf(AGENT_DID), chain_whole: true });
  const booked = { posted: 0, accepted: 0 };
  const ledger: HireLedger = { posted: () => { booked.posted += 1; }, accepted: () => { booked.accepted += 1; } };
  const model = new ScriptedModel();
  const log: string[] = [];
  const listed: string[] = [];
  const read: string[] = [];
  const made: World = {
    clock, chain, desk, reads, model, log, booked, listed, read,
    listing: { rows: () => [row()], advert: () => shown() },
    deps: {
      key,
      hire: { clock: () => clock.now, sleep: async (ms) => { clock.now += ms; }, fetchImpl, ledger },
      reads,
      limits: LIMITS,
      desk: DESK_DID,
      adverts: {
        listAdverts: async (capability) => {
          listed.push(capability);
          return made.listing.rows();
        },
        readAdvert: async (ref) => {
          read.push(ref);
          return made.listing.advert();
        },
      },
      acceptVerdict: model.acceptVerdict,
      clock: () => clock.now,
      log: (line) => { log.push(line); },
    },
    vault: chain.openVault({ delegation: DELEGATION, lovelace: 40_000_000n, limit: options.limit ?? LIMIT }),
    input: (over = {}) => ({ plan: planOf(), sender: AGENT_DID, delegation: DELEGATION, deadline_ms: T0 + PLAN_CHECK_RESERVE_MS + 60_000, ...over }),
    run: (given = made.input(), used = made.deps, signal) => runPlanCheck(used, given, signal),
    paid: () => chain.vaults().filter((vault) => vault.consumed).length,
  };
  return made;
}

/** The failed end of a plan check. The test fails when the plan check was accepted. */
export function failedOf(result: PlanCheckResult): Extract<PlanCheckResult, { kind: 'failed' }> {
  if (result.kind !== 'failed') throw new Error('the plan check of the test was accepted, and the test expected a failure');
  return result;
}

/** The accepted end of a plan check. The test fails when the plan check failed. */
export function acceptedOf(result: PlanCheckResult): Extract<PlanCheckResult, { kind: 'accepted' }> {
  if (result.kind !== 'accepted') throw new Error(`the plan check of the test failed with ${result.code}, and the test expected an accepted verdict`);
  return result;
}
