// agents/policy-desk/src/serve/wiring.ts
// The real ports of the Policy Desk: where the hook and the job get what they read and decide with. The folders of the hook (src/checks) and of the job (src/job) import neither each other nor this file;
// they get their ports in their deps, and this is the one place that makes them.
//
//   one paying key       The service key has one chain, one stranded store, one janitor and ONE queue (`lane`). The model hire of each decision runs in that queue, so no two hires build a transaction
//                        from the one wallet together. The key comes from the registry of the kit (`PayingKeys.add`), named by the key hash that the service key derives and in the folder
//                        `keys/<key hash>` of the state directory. The hash is given, so that `add` reads no wallet: the wallet of the real chain is a read of the node, and a node that is down would stop
//                        the start.
//   two gateway clients  The hook reads the gateway once, with a client whose timeout is the budget of the hook (CHECKS_READ_BUDGET_MS). The job asks the gateway for the X.509-SVID of the desk with a
//                        client whose timeout is CALL_TIMEOUT_MS: the hook is the only call that the runtime waits 10 s for.
//   the hook's ledger    Every read of the ledger by the hook ends inside the budget of the hook. The wiring sets that budget over the one that the environment of the ledger carries.
//   the policy store     One call for each job, on the client-certificate host of the mock service, through the transport that presents the X.509-SVID as the client certificate. It ends inside
//                        CALL_TIMEOUT_MS.
//   the decision         `decide` of the kit with the decision `verdict`, the four limits of the settings and the deadline of the job: 300 s after the job arrived, or earlier when `deliver_by` leaves
//                        less. One decision is one hire, with no second try.
//
// The Policy Desk is not buyer-side: it has no Module-1 port, no dispute code and no sub-delegation. It keeps no book. The janitor of its one paying key, which ends the escrows that a model hire left,
// starts with the service.
//
// A line that this file writes holds codes, references and the kind of an error, and never the message of an error: a message can name an address with a key in it, or a part of a request.
import { join } from 'node:path';
import { OgmiosProvider, createRealChain } from '@vsa/buyer-core';
import type { Chain, LedgerEnv, RealChainOptions } from '@vsa/buyer-core';
import { PayingKeys } from '@vsa/hire-kit';
import type { HireLedger, PayingKey } from '@vsa/hire-kit';
import { createGatewayClient } from '@vsa/id-kit/client';
import type { JobContext, PrecheckAnswer } from '@vsa/service-kit';
import { httpsTransport, systemClock } from '@vsa/usecase-kit/access';
import type { Clock, MtlsTransport } from '@vsa/usecase-kit/access';
import { ledgerPortOf } from '@vsa/usecase-kit/checks';
import type { ChecksPorts } from '@vsa/usecase-kit/checks';
import { decide } from '@vsa/usecase-kit/decision';
import type { PlanCheckMessage } from '@vsa/usecase-kit/protocol';
import { PassedChecks, createPrecheck } from '../checks/index.ts';
import { RUNTIME_MARGIN_MS, VERDICT_SPEC } from '../job/index.ts';
import type { VerdictDeps } from '../job/index.ts';
import { serviceKeyOf } from './keys.ts';
import { defaultLog } from './server.ts';
import { CALL_TIMEOUT_MS, JOB_DEADLINE_MS } from './settings.ts';
import type { ServiceConfig } from './start.ts';

/** The parts that a test replaces. The service itself uses the real one of each. */
export interface WireOptions {
  /** Makes the chain of the service key. The default is `createRealChain`, which builds, signs and submits on Vector mainnet. */
  readonly createChain?: (options: RealChainOptions) => Promise<Chain>;
  readonly fetchImpl?: typeof fetch;
  readonly clock?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly log?: (line: string) => void;
  /** The transport that presents the X.509-SVID as the client certificate. The default is `httpsTransport` of the kit. */
  readonly transport?: MtlsTransport;
  /** The ledger that the hook reads. Its budget is replaced by the budget of the hook. */
  readonly ledgerEnv?: LedgerEnv;
}

/** The hook as the job server takes it. */
export type Precheck = (request: PlanCheckMessage, context: JobContext) => Promise<PrecheckAnswer>;

export interface Wired {
  /** The paying key of the service key: its chain, its queue (`lane`), its stranded store and its janitor. */
  readonly key: PayingKey;
  readonly precheck: Precheck;
  /** The ports of the job that arrived at the time given, for the escrow that its context names. */
  readonly jobDeps: (arrivedAt: number, context: JobContext) => VerdictDeps;
}

/** A wait that never holds the process open: the timer is not cancelled when the work that it bounds ends first. */
const defaultSleep = (ms: number): Promise<void> => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref(); });

/** The book of what a model hire moved: the lock and the fee of its Post, the fee and the hash of its Accept. A line holds those numbers and the hash, and nothing else. */
function hireLedgerOf(log: (line: string) => void): HireLedger {
  return {
    posted: ({ lockLovelace, feeLovelace }) => { log(`model hire: posted, locked ${lockLovelace} lovelace, fee ${feeLovelace} lovelace`); },
    accepted: ({ feeLovelace, txHash }) => { log(`model hire: accepted in ${txHash}, fee ${feeLovelace} lovelace`); },
  };
}

/**
 * Makes the real parts of the service from its configuration and joins them: the chain and the paying key, the two gateway clients, the ledger of the hook, the record of the passed checks, the hook, and
 * the ports of the job. It reads files and makes no network call: the chain, the ledger, the gateway and the policy store are read when the hook and the job need them. It throws, naming what is wrong, and nothing
 * keeps running then.
 */
export async function wireService(config: ServiceConfig, options: WireOptions = {}): Promise<Wired> {
  const log = options.log ?? defaultLog;
  // A log that throws changes nothing: the hook, the job and the model hire each call it from a place that must not fail for it.
  const say = (line: string): void => {
    try {
      log(line);
    } catch {
      // The line is lost.
    }
  };
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const clock = options.clock ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const service = serviceKeyOf(config.service.privateKeyHex);
  const koiosUrl = config.endpoints.koiosUrl.replace(/\/+$/, '');

  const chain = await (options.createChain ?? createRealChain)({
    privateKeyHex: config.service.privateKeyHex, koiosUrl, ogmiosUrl: config.endpoints.ogmiosUrl, submitUrl: config.endpoints.submitUrl, identityDeployment: config.identityDeployment,
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }), ...(config.endpoints.indexerUrl === undefined ? {} : { indexerUrl: config.endpoints.indexerUrl }),
  });
  // The registry holds the one key. The key hash is the one that the service key derives, and the folder is `keys/<key hash>` of the state directory. The stranded file in it is read here.
  const key = await new PayingKeys(config.stateDir).add(chain, { dir: join(config.stateDir, 'keys', service.pkh), keyHash: service.pkh });

  const hookGateway = createGatewayClient({ baseUrl: config.endpoints.gatewayUrl, fetch: fetchImpl, now: clock, timeoutMs: config.checksBudgetMs });
  const jobGateway = createGatewayClient({ baseUrl: config.endpoints.gatewayUrl, fetch: fetchImpl, now: clock, timeoutMs: CALL_TIMEOUT_MS });
  const ledgerEnv: LedgerEnv = options.ledgerEnv ?? {
    provider: new OgmiosProvider({ ogmiosUrl: config.endpoints.ogmiosUrl, submitUrl: config.endpoints.submitUrl, koiosUrl }), deployment: config.identityDeployment, koiosUrl, fetchImpl,
  };
  // No `onFault`: the hook writes one line for each source that failed, with the kind of the cause, and that line is the one record of it.
  const ports: ChecksPorts = { clock, gateway: hookGateway, ledger: ledgerPortOf({ ...ledgerEnv, budgetMs: config.checksBudgetMs }) };

  const passed = new PassedChecks();
  const precheck = createPrecheck({ ports, passed, clock, log: say });

  const callClock: Clock = { now: clock, sleep: systemClock.sleep };
  const transport = options.transport ?? httpsTransport;
  const hireLedger = hireLedgerOf(say);
  const jobDeps = (arrivedAt: number, context: JobContext): VerdictDeps => ({
    agent: { did: config.agentDid, authenticationKey: service.authentication },
    svid: { client: jobGateway },
    calls: { fetch: fetchImpl, clock: callClock, bases: config.mock, timeoutMs: CALL_TIMEOUT_MS, transport },
    takeChecks: (escrowRef) => passed.take(escrowRef, clock()),
    // The deadline of the decision holds the hire: it never runs past the time at which the runtime stops waiting for the job. Nothing slow follows the decision, so the margin of the runtime is the one
    // time that is kept back. The job gives no verdict with less than RUNTIME_MARGIN_MS left before deliver_by.
    decide: (input) => decide(
      {
        key, limits: config.limits, clock, sleep, fetchImpl, ledger: hireLedger, log: say,
        deadlineMs: Math.min(arrivedAt + JOB_DEADLINE_MS, context.deliverByMs - RUNTIME_MARGIN_MS),
        ...(config.endpoints.indexerUrl === undefined ? {} : { indexerUrl: config.endpoints.indexerUrl }),
      },
      VERDICT_SPEC,
      input,
    ),
    fault: config.fault,
    clock,
    log: say,
  });
  return { key, precheck, jobDeps };
}
