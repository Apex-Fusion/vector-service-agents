// agents/provisioning-agent/src/propose/ports.ts
// What the job `propose` needs from the outside, as ports: functions and plain values. The service joins them to the folders of the agent (`subagents`, `model` and `check`), and a test gives its own. The job
// imports none of those folders: each type that a port takes or gives is written here, with the members that the job reads.
import type { Clock } from '@vsa/usecase-kit/access';
import type { LedgerReads } from '@vsa/usecase-kit/buyer';
import type { CloudPlan, CloudPlanDocument, PortalCatalogue, ProvisioningFields, VerdictDocument } from '@vsa/usecase-kit/cloud';
import type { Decision, DelegationId, Did, JsonObject, OutputRef, ProposeRequest as ProtocolProposeRequest, ReceiptVerification, SubJob, TenantId } from '@vsa/usecase-kit/protocol';

/** A `propose` request of the Provisioning Agent: the shared members, and `request` with the identifier and the text of what the hirer asks for. */
export type ProposeRequest = ProtocolProposeRequest<ProvisioningFields>;

/** The answer of a decision port: the record of the decision with the choice that it holds, or the code of the failure. */
export type DecisionAnswer<C> = { readonly ok: true; readonly decision: Decision; readonly choice: C } | { readonly ok: false; readonly code: string };

/** The choice of the decision `route`: the specialist, and the template, the size and the environment of the plan. */
export interface RouteChoice {
  readonly specialist: string;
  readonly template: string;
  readonly size: string;
  readonly environment: string;
}

/** What the read of the catalogue asks for. `deadline_ms` is the time of the clock by which the read and the end of its sub-delegation must be over. */
export interface CatalogueInput {
  readonly tenant: TenantId;
  readonly delegation: DelegationId;
  readonly deadline_ms: number;
}

/** What the read of the catalogue gives: the catalogue and the quotas that the kit checked, or the code of the failure. */
export type CatalogueAnswer = { readonly ok: true; readonly value: PortalCatalogue } | { readonly ok: false; readonly code: string };

/** What the plan check asks for: the plan, the DID of this agent as the sender, the delegation, and the deadline of the job. */
export interface PlanCheckInput {
  readonly plan: CloudPlan;
  readonly sender: Did;
  readonly delegation: DelegationId;
  readonly deadline_ms: number;
}

/** The record of the hire of the Policy Desk, as the result of `propose` holds it in `plan_check`. */
export interface PlanCheckRecord {
  readonly desk_did: Did;
  readonly advert_ref: OutputRef;
  readonly escrow_ref: OutputRef;
  readonly paid_from_vault: boolean;
  readonly receipt: JsonObject | null;
  readonly receipt_signature: string | null;
  readonly verification: ReceiptVerification | null;
  readonly result: JsonObject | null;
  readonly accepted: 'confirmed' | 'pending' | 'no' | null;
}

/** What the plan check gives: an accepted verdict with the proposal document, or the code of the failure with what the hire left. */
export type PlanCheckOutcome =
  | {
    readonly kind: 'accepted';
    readonly verdict: VerdictDocument;
    readonly document: CloudPlanDocument;
    readonly record: PlanCheckRecord;
    readonly sub_job: SubJob;
    readonly decision: Decision;
  }
  | { readonly kind: 'failed'; readonly code: string; readonly record: PlanCheckRecord | null; readonly decision: Decision | null };

/**
 * Everything that the job reads or does outside its own code. `K` is the delegation key of this agent as the service holds it: the job finds it and hands it on, and it reads nothing of it.
 * - `agent.did` is the DID of this agent. `reads` are the reads of the ledger for the check of the authority.
 * - `delegateKeyOf` gives the hash of the delegate key of a delegation, or null when the ledger shows no such delegation. `delegationKeys.find` gives the key with that hash, or null.
 * - `catalogue` reads the developer portal through the subagent `catalog-reader`, under a sub-delegation of its own.
 * - `route` is the model decision `route`. It gets the text of the request and the catalogue.
 * - `planCheck` hires the Policy Desk for the plan from the vault of the delegation. The model decision `accept_verdict` is inside it.
 * - `clock` is the clock of the job: the time in milliseconds, and the sleep that bounds a wait. Every wait of the job ends at `arrivedAt + PROPOSE_DEADLINE_MS` by this clock. `log` gets one line for each stop.
 */
export interface ProposeDeps<K> {
  readonly agent: { readonly did: Did };
  readonly reads: LedgerReads;
  readonly delegateKeyOf: (id: DelegationId) => Promise<string | null>;
  readonly delegationKeys: { find(keyHash: string): K | null };
  readonly catalogue: (input: CatalogueInput, key: K, signal?: AbortSignal) => Promise<CatalogueAnswer>;
  readonly route: (input: { readonly text: string; readonly catalogue: PortalCatalogue }) => Promise<DecisionAnswer<RouteChoice>>;
  readonly planCheck: (input: PlanCheckInput, key: K, signal?: AbortSignal) => Promise<PlanCheckOutcome>;
  readonly clock: Clock;
  readonly log: (line: string) => void;
}
