// agents/provisioning-agent/src/check/index.ts
// The plan check of the Provisioning Agent (use case 4, cloud provisioning): the hire of the Policy Desk for one plan, paid from the vault of the delegation. Every source of data comes in through a port:
// this folder reads no environment variable and no key, and it does not import the other work folders of the agent (`model`, `subagents`, `propose`, `execute` and `serve`).
//
//   check   the hire and its end (src/check.ts)
//   judge   the decision on the answer of the desk: code checks, then the model decision `accept_verdict` (src/judge.ts)
//   desk    the reader of the one advert of the Policy Desk (src/desk.ts)
//   ports   `CheckDeps`, the input, the result and the codes (src/ports.ts)
export { runPlanCheck } from './check.ts';
export { NOT_ACCEPTED, judgeVerdict } from './judge.ts';
export type { JudgeDeps, Learned, VerdictJudge } from './judge.ts';
export { DESK_FAILURES, DESK_READ_BUDGET_MS, readDesk } from './desk.ts';
export type { AdvertRead, DeskDeps, DeskFailureCode, DeskView, SupplierRow } from './desk.ts';
export { CODE, DESK_WORK_MS, PLAN_CHECK_CODES, PLAN_CHECK_RESERVE_MS } from './ports.ts';
export type { AcceptVerdictAnswer, AcceptVerdictChoice, CheckDeps, PlanCheckInput, PlanCheckRecord, PlanCheckResult } from './ports.ts';
