// agents/provisioning-agent/src/propose/index.ts
// The job `propose` of the Provisioning Agent (use case 4, cloud provisioning). Every source of data comes in through a port: this folder reads no environment variable and no key, and it does not import the
// other work folders of the agent (`model`, `subagents`, `check`, `execute` and `serve`).
//
//   propose  the steps of the job, its deadline and its codes (src/propose.ts)
//   result   the result of the job: the result of the kit, and `plan_check` (src/result.ts)
//   ports    `ProposeDeps` and the types that its ports take and give (src/ports.ts)
export { PLAN_CHECK_KEEP_MS, PROPOSE_DEADLINE_MS, PROPOSE_FAILURES, ProposeRefusal, ROUTE_RESERVE_MS, TENANT_RULE, runPropose } from './propose.ts';
export { failedProvisioning, proposedProvisioning, reasonOf } from './result.ts';
export type { Held, ProvisioningFailed, ProvisioningMembers, ProvisioningProposal, ProvisioningResult } from './result.ts';
export type { CatalogueAnswer, CatalogueInput, DecisionAnswer, PlanCheckInput, PlanCheckOutcome, PlanCheckRecord, ProposeDeps, ProposeRequest, RouteChoice } from './ports.ts';
