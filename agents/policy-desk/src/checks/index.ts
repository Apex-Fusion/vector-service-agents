// agents/policy-desk/src/checks/index.ts
// The hook of the Policy Desk: what it checks before the runtime claims an escrow. The record of the checks that passed (which the job takes later), and the pre-check itself: the shared checks of the use-case
// kit for the kind `policy-desk`. This folder imports neither the job nor the server.
export { PASSED_CHECKS_LIMIT, PASSED_CHECKS_TTL_MS, PassedChecks } from './passed.ts';
export type { PassedEntry } from './passed.ts';
export { HOOK_READS, createPrecheck } from './precheck.ts';
export type { PrecheckDeps } from './precheck.ts';
