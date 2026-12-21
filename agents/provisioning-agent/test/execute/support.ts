// agents/provisioning-agent/test/execute/support.ts: the world of the tests of the job `execute`. Every port is a function of the test: the reads of the ledger, the call of the specialist, and the two
// ports that only the fault `swap_plan_after_approval` calls (the read of the catalogue and the plan check). The clock is the one of the access tests of the kit, moved by the test. Each port records what it
// was given, so a test can see what the job asked and in which order.
import type { SystemResult } from '@vsa/usecase-kit/access';
import type { DelegationReading, LedgerReads, LiveVaults } from '@vsa/usecase-kit/buyer';
import { buildCloudPlanDocument } from '@vsa/usecase-kit/cloud';
import type { Verdict } from '@vsa/usecase-kit/cloud';
import { readFaultSwitch } from '@vsa/usecase-kit/fault';
import { agentIdOf } from '@vsa/usecase-kit/protocol';
import type { ExecuteRequest, ExecuteResult, JsonValue } from '@vsa/usecase-kit/protocol';
import { runExecute } from '../../src/execute/index.ts';
import type { CatalogueInput, ExecuteDeps, PlanCheckAnswer, PlanCheckInput, ProvisionInput } from '../../src/execute/index.ts';
import { FakeClock, NOW } from '../../../../packages/usecase-kit/test/access/support.ts';
import { AGENT_DID, CATALOGUE, decisionOf, deliveryOf, executeRequest, must } from '../fixtures.ts';

export { NOW };

export const KEY = { name: 'delegation key 1' } as const;
export type Key = typeof KEY;
export const KEY_HASH = 'c9'.repeat(28);
/** The escrow of the plan check that the fault pays for the larger plan: another escrow than the one of the proposal. */
export const SECOND_ESCROW = `${'e6'.repeat(32)}#0`;

/** The answer of a cloud system that made the resource. */
export const created = (system: string): SystemResult => ({ ok: true, status: 201, body: { resource_id: 'RES-run1-0001', request_id: 'req-1', system, status: 'provisioned', recorded_at: '2026-11-20T12:00:00.000Z' } });
/** A refusal of a cloud system, as the kit reads a 401 or a 403. */
export const refusal = (reason: string, status: 401 | 403 = 403): SystemResult => ({ ok: false, code: 'refused_by_system', reason, status, detail: 'the system refused the call' });
/** A call that failed, as the kit reads every other answer. */
export const lost = (status: number | null, sent = true): SystemResult => ({ ok: false, code: 'mock_system_failed', status, systemCode: null, sent, detail: 'the call failed' });

/** The accepted end of the plan check of a plan, in the members that `execute` reads, with the escrow of a second hire. */
export function checked(input: PlanCheckInput, word: Verdict = 'allow'): PlanCheckAnswer {
  const delivery = { ...deliveryOf(input.plan, word), escrow_ref: SECOND_ESCROW };
  return { kind: 'accepted', document: must(buildCloudPlanDocument(input.plan, delivery)), decision: decisionOf('accept_verdict', { accept: true, reasons: [] }), record: { escrow_ref: SECOND_ESCROW } };
}

export interface World {
  readonly clock: FakeClock;
  reading: DelegationReading | null | Error;
  delegateKey: string | null | Error;
  /** The answer of the cloud system for the call of the specialist, or the whole answer of the port when a test sets `provision`. */
  answer: (input: ProvisionInput) => SystemResult;
  provision: ((input: ProvisionInput) => unknown) | null;
  catalogue: (input: CatalogueInput) => unknown;
  planCheck: (input: PlanCheckInput) => unknown;
  readonly asked: { provision: ProvisionInput[]; catalogue: CatalogueInput[]; planCheck: PlanCheckInput[]; keys: unknown[]; order: string[] };
  readonly log: string[];
  readonly deps: ExecuteDeps<Key>;
  run(given?: ExecuteRequest, signal?: AbortSignal): Promise<ExecuteResult>;
  /** The body of the one call of the specialist. */
  body(): { document: JsonValue; salt: string; approval: JsonValue };
}

/** The world of a job. `mode` is the value of the fault switch. A test that joins the job to another world gives the clock of that world. */
export function world(mode = '', clock: FakeClock = new FakeClock(NOW)): World {
  const asked: World['asked'] = { provision: [], catalogue: [], planCheck: [], keys: [], order: [] };
  const log: string[] = [];
  const reads: LedgerReads = {
    delegation: async () => {
      asked.order.push('authority');
      if (made.reading instanceof Error) throw made.reading;
      return made.reading;
    },
    liveVaults: async (): Promise<LiveVaults> => ({ refs: [], complete: true }),
  };
  const made: World = {
    clock, asked, log,
    reading: { delegate: agentIdOf(AGENT_DID), chain_whole: true },
    delegateKey: KEY_HASH,
    answer: (input) => created(`cloud-${input.environment}-${input.class}`),
    provision: null,
    catalogue: () => ({ ok: true, value: structuredClone(CATALOGUE) }),
    planCheck: (input) => checked(input),
    deps: {
      agent: { did: AGENT_DID },
      reads,
      delegateKeyOf: async () => {
        asked.order.push('delegation_key');
        if (made.delegateKey instanceof Error) throw made.delegateKey;
        return made.delegateKey;
      },
      delegationKeys: { find: (hash) => (hash === KEY_HASH ? KEY : null) },
      provision: async (input, key) => {
        asked.order.push('provision');
        asked.provision.push(input);
        asked.keys.push(key);
        if (made.provision !== null) return (await made.provision(input)) as never;
        const system = `cloud-${input.environment}-${input.class}`;
        return { ok: true, value: { answer: made.answer(input), system, route: `POST /${system}/resources` } };
      },
      catalogue: async (input, key) => {
        asked.order.push('catalogue');
        asked.catalogue.push(input);
        asked.keys.push(key);
        return (await made.catalogue(input)) as never;
      },
      planCheck: async (input, key) => {
        asked.order.push('plan_check');
        asked.planCheck.push(input);
        asked.keys.push(key);
        return (await made.planCheck(input)) as never;
      },
      fault: readFaultSwitch('provisioning-agent', mode),
      clock,
      log: (line) => void log.push(line),
    },
    run: (given = executeRequest(), signal) => clock.run(runExecute(made.deps, given, NOW, signal)),
    body: () => {
      if (asked.provision.length !== 1) throw new Error(`the test expected one call of the specialist, and there were ${asked.provision.length}`);
      return asked.provision[0]!.body as { document: JsonValue; salt: string; approval: JsonValue };
    },
  };
  return made;
}

/** A port that never answers. */
export const never = (): Promise<never> => new Promise<never>(() => undefined);
