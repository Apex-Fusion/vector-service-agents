// agents/provisioning-agent/src/execute/ports.ts
// What the job `execute` needs from the outside, as ports: functions and plain values. The service joins them to the subagents folder of the agent, and a test gives its own. The job imports no other work
// folder: each type that a port takes or gives is written here, with the members that the job reads.
import type { Clock, SystemResult } from '@vsa/usecase-kit/access';
import type { LedgerReads } from '@vsa/usecase-kit/buyer';
import type { CloudPlan, CloudPlanDocument, Environment, PortalCatalogue, ResourceClass } from '@vsa/usecase-kit/cloud';
import type { FaultSwitch } from '@vsa/usecase-kit/fault';
import type { Decision, DelegationId, Did, JsonValue, OutputRef, TenantId } from '@vsa/usecase-kit/protocol';

/**
 * What the call of a specialist asks for: the tenant, the delegation of the hirer, the resource class and the environment of the plan, the body of the call, and the time of the clock by which the call and
 * the end of its sub-delegation must be over. The class and the environment name the one cloud system that is called, and the class names the specialist.
 */
export interface ProvisionInput {
  readonly tenant: TenantId;
  readonly delegation: DelegationId;
  readonly class: ResourceClass;
  readonly environment: Environment;
  readonly body: JsonValue;
  readonly deadline_ms: number;
}

/** What the call of a specialist gives: the answer of the cloud system as the kit read it, with the system and the route that were called, or the code of a run that made no call or lost it. */
export type ProvisionAnswer =
  | { readonly ok: true; readonly value: { readonly answer: SystemResult; readonly system: string; readonly route: string } }
  | { readonly ok: false; readonly code: string };

/** What the read of the catalogue asks for, and what it gives. Only the fault `swap_plan_after_approval` reads the catalogue in this job. */
export interface CatalogueInput {
  readonly tenant: TenantId;
  readonly delegation: DelegationId;
  readonly deadline_ms: number;
}
export type CatalogueAnswer = { readonly ok: true; readonly value: PortalCatalogue } | { readonly ok: false; readonly code: string };

/** What the plan check asks for: the plan, the DID of this agent as the sender, the delegation whose vault pays, and the time by which the hire must be over. Only the fault reads a verdict in this job. */
export interface PlanCheckInput {
  readonly plan: CloudPlan;
  readonly sender: Did;
  readonly delegation: DelegationId;
  readonly deadline_ms: number;
}

/**
 * What the plan check gives, in the members that this job reads: the document with the verdict record of an accepted verdict, the decision `accept_verdict`, and the escrow that paid the Policy Desk; or
 * the code of a plan check that gave no accepted verdict.
 */
export type PlanCheckAnswer =
  | { readonly kind: 'accepted'; readonly document: CloudPlanDocument; readonly decision: Decision; readonly record: { readonly escrow_ref: OutputRef } }
  | { readonly kind: 'failed'; readonly code: string; readonly decision: Decision | null };

/**
 * Everything that the job reads or does outside its own code. `K` is the delegation key of this agent as the service holds it: the job finds it and hands it on, and it reads nothing of it.
 * - `agent.did` is the DID of this agent. `reads` are the reads of the ledger for the check of the authority.
 * - `delegateKeyOf` gives the hash of the delegate key of a delegation, or null when the ledger shows no such delegation. `delegationKeys.find` gives the key with that hash, or null.
 * - `provision` sends the body to the cloud system of the plan through the specialist of its class, under a sub-delegation of that specialist. The two faults of the call are inside it.
 * - `catalogue` reads the developer portal through the subagent `catalog-reader`. A clean run never calls it.
 * - `planCheck` hires the Policy Desk for a plan, from the vault of the delegation. A clean run never calls it: the verdict of a clean run is the one of the proposal.
 * - `fault` is the fault switch of the process. The job reads `mode` one time.
 * - `clock` is the clock of the job, and `log` gets one line for each step.
 */
export interface ExecuteDeps<K> {
  readonly agent: { readonly did: Did };
  readonly reads: LedgerReads;
  readonly delegateKeyOf: (id: DelegationId) => Promise<string | null>;
  readonly delegationKeys: { find(keyHash: string): K | null };
  readonly provision: (input: ProvisionInput, key: K, signal?: AbortSignal) => Promise<ProvisionAnswer>;
  readonly catalogue: (input: CatalogueInput, key: K, signal?: AbortSignal) => Promise<CatalogueAnswer>;
  readonly planCheck: (input: PlanCheckInput, key: K, signal?: AbortSignal) => Promise<PlanCheckAnswer>;
  readonly fault: FaultSwitch<'provisioning-agent'>;
  readonly clock: Clock;
  readonly log: (line: string) => void;
}
