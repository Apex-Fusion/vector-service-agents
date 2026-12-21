// agents/provisioning-agent/test/propose/support.ts: the world of the tests of the job `propose`. Every port is a function of the test: the reads of the ledger, the read of the catalogue, the decision
// `route` and the plan check. The clock is the one of the access tests of the kit, moved by the test. Each port records what it was given, so a test can see what the job asked and in which order.
import type { DelegationReading, LedgerReads, LiveVaults } from '@vsa/usecase-kit/buyer';
import { parseVerdictText } from '@vsa/usecase-kit/cloud';
import type { CloudPlan, Verdict } from '@vsa/usecase-kit/cloud';
import { agentIdOf } from '@vsa/usecase-kit/protocol';
import type { SubJob } from '@vsa/usecase-kit/protocol';
import { runPropose } from '../../src/propose/index.ts';
import type { CatalogueInput, PlanCheckInput, PlanCheckOutcome, PlanCheckRecord, ProposeDeps, ProposeRequest, ProvisioningResult } from '../../src/propose/index.ts';
import { FakeClock, NOW } from '../../../../packages/usecase-kit/test/access/support.ts';
import { ADVERT_REF, AGENT_DID, CATALOGUE, DELEGATION, DESK_DID, ESCROW_REF, HIRER_DID, TENANT, decisionOf, deliveryOf, documentOf, must } from '../fixtures.ts';

export { NOW };

/** The delegation key that the tests hold: any value, because the job only passes it on. */
export const KEY = { name: 'delegation key 1' } as const;
export type Key = typeof KEY;
export const KEY_HASH = 'c9'.repeat(28);

export const CHECKS = { escrow_ref_matches: true, response_hash_matches: true, supplier_key_matches: true, signature_valid: true, on_chain_hash_matches: true, prompt_hash_matches: true, model_matches: true, fields_match: true };

/** A `propose` request for a small database for the test team. */
export function request(over: Partial<ProposeRequest> = {}): ProposeRequest {
  return { op: 'propose', authority: { principal_did: HIRER_DID, delegation: DELEGATION }, tenant: TENANT, request: { request_id: 'req-1', text: 'A small relational database for the test team.' }, ...over };
}

/** The choice of the model for the request: a small relational database in the development environment. */
export const CHOICE = { specialist: 'database-provisioner', template: 'db-relational', size: 'small', environment: 'dev' } as const;

/** The answer of the decision `route` with a choice. */
export const routed = (choice: Record<string, unknown> = { ...CHOICE }) => ({ ok: true as const, decision: decisionOf('route', choice), choice: choice as never });

/** The record of the plan check of a plan. */
export function recordOf(plan: CloudPlan, word: Verdict = 'allow'): PlanCheckRecord {
  const delivery = deliveryOf(plan, word);
  return {
    desk_did: DESK_DID, advert_ref: ADVERT_REF, escrow_ref: ESCROW_REF, paid_from_vault: true, receipt: delivery.receipt, receipt_signature: delivery.receipt_signature, verification: CHECKS,
    result: { text: delivery.text }, accepted: 'confirmed',
  };
}

/** The accepted end of the plan check of a plan, as the check folder gives it. */
export function checked(plan: CloudPlan, word: Verdict = 'allow'): Extract<PlanCheckOutcome, { kind: 'accepted' }> {
  const delivery = deliveryOf(plan, word);
  const subJob: SubJob = {
    capability_id: 'platform.policy.check.v1', advert_ref: ADVERT_REF, escrow_ref: ESCROW_REF, supplier_pkh: '3c'.repeat(28), receipt: delivery.receipt, receipt_signature: delivery.receipt_signature,
    verification: CHECKS,
  };
  return {
    kind: 'accepted', verdict: must(parseVerdictText(delivery.text)), document: documentOf(plan, word), record: recordOf(plan, word), sub_job: subJob,
    decision: decisionOf('accept_verdict', { accept: true, reasons: [] }),
  };
}

export interface World {
  readonly clock: FakeClock;
  /** What the ledger shows of the delegation, or an error to throw. */
  reading: DelegationReading | null | Error;
  /** The key hash of the delegate of the delegation, or an error to throw. */
  delegateKey: string | null | Error;
  /** The ports as a test sets them. Each gets what the job gave it. */
  catalogue: (input: CatalogueInput) => unknown;
  route: (input: { text: string; catalogue: unknown }) => unknown;
  planCheck: (input: PlanCheckInput) => unknown;
  readonly asked: { catalogue: CatalogueInput[]; route: Array<{ text: string; catalogue: unknown }>; planCheck: PlanCheckInput[]; keys: unknown[]; order: string[] };
  readonly log: string[];
  readonly deps: ProposeDeps<Key>;
  run(given?: ProposeRequest, signal?: AbortSignal): Promise<ProvisioningResult>;
}

export function world(): World {
  const clock = new FakeClock(NOW);
  const asked: World['asked'] = { catalogue: [], route: [], planCheck: [], keys: [], order: [] };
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
    catalogue: () => ({ ok: true, value: structuredClone(CATALOGUE) }),
    route: () => routed(),
    planCheck: (input) => checked(input.plan),
    deps: {
      agent: { did: AGENT_DID },
      reads,
      delegateKeyOf: async () => {
        asked.order.push('delegation_key');
        if (made.delegateKey instanceof Error) throw made.delegateKey;
        return made.delegateKey;
      },
      delegationKeys: { find: (hash) => (hash === KEY_HASH ? KEY : null) },
      catalogue: async (input, key) => {
        asked.order.push('catalogue');
        asked.catalogue.push(input);
        asked.keys.push(key);
        return (await made.catalogue(input)) as never;
      },
      route: async (input) => {
        asked.order.push('route');
        asked.route.push(input);
        return (await made.route(input)) as never;
      },
      planCheck: async (input, key) => {
        asked.order.push('plan_check');
        asked.planCheck.push(input);
        asked.keys.push(key);
        return (await made.planCheck(input)) as never;
      },
      clock,
      log: (line) => void log.push(line),
    },
    run: (given = request(), signal) => clock.run(runPropose(made.deps, given, NOW, signal)),
  };
  return made;
}

/** A port that never answers. */
export const never = (): Promise<never> => new Promise<never>(() => undefined);
