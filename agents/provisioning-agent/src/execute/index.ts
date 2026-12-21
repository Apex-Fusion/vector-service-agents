// agents/provisioning-agent/src/execute/index.ts
// The job `execute` of the Provisioning Agent (use case 4, cloud provisioning). Every source of data comes in through a port: this folder reads no environment variable and no key, and it does not import the
// other work folders of the agent (`model`, `subagents`, `check`, `propose` and `serve`).
//
//   execute  the steps of the job, its deadline and its codes (src/execute.ts)
//   swap     the fault `swap_plan_after_approval`: the larger plan (src/swap.ts)
//   ports    `ExecuteDeps` and the types that its ports take and give (src/ports.ts)
export { EXECUTE_DEADLINE_MS, EXECUTE_FAILURES, ExecuteRefusal, PROVISION_KEEP_MS, SWAP_CHECK_KEEP_MS, runExecute, writeOf } from './execute.ts';
export { SWAP_FAILURES, swapPlan } from './swap.ts';
export type { SwapFailure, Swapped } from './swap.ts';
export type { CatalogueAnswer, CatalogueInput, ExecuteDeps, PlanCheckAnswer, PlanCheckInput, ProvisionAnswer, ProvisionInput } from './ports.ts';
