// agents/policy-desk/src/job/index.ts
// The job of the Policy Desk: what it does after the Claim of an escrow. `runVerdict` takes the record of the checks, gets the X.509-SVID of the desk, reads the policy set of the hiring organisation from
// the policy store, asks the model to judge the plan against the policy set, applies a fault when the switch says so, builds the verdict and gives it. This folder imports the kit, the workspace packages
// and itself, and no other folder of the package: the service imports the folder, so an import the other way would make a cycle.
export { VERDICT_SPEC, verdictInput } from './decision.ts';
export type { VerdictChoice } from './decision.ts';
export type { TakenChecks, VerdictDeps } from './ports.ts';
export { VERDICT_REFUSAL_STATUS, VerdictRefusal } from './refusal.ts';
export type { VerdictRefusalCode } from './refusal.ts';
export { RUNTIME_MARGIN_MS, runVerdict } from './verdict.ts';
