// services/mock-systems/src/cloud.ts
// The decision of a cloud route. A cloud system is one address: one environment and one resource class. The route gathers the facts of a call (src/routes.ts), and `decideCloud` decides
// on them for a tenant whose decider is `builtin`. It reads nothing: no ledger, no gateway, no clock and no tenant. A fact that could not be read never comes here, because the route
// refuses such a call before (503). The policy of the folder `policy` states the same rules for Open Policy Agent, the decider of an `opa` tenant.
//
// The order, and the first failure ends the call:
//   1. the plan fits the address and the tables of the tenant: its environment and its resource class are the ones of the address, its template has that class and has its size, and its cost
//      class is the one that the price table of the tenant gives to that size (`plan_mismatch`). The labels of a plan are never trusted: the address and the tables decide;
//   2. the plan has a verdict record (`verdict_missing`), the record is good (`verdict_invalid`, `verdict_wrong_assurer`, `verdict_wrong_plan`), and its verdict is not `deny` (`verdict_denied`);
//   3. a plan for production, and a plan of the cost class `high`, has an approval (`approval_not_found`) that passed the approval check (the code of the check);
//   4. the quota of the tenant for the resource class takes the units of the size (`quota_exceeded`).
import { pass, refuse } from './errors.ts';
import type { ApprovalCode, DeciderCode, Outcome, Refused, VerdictCode } from './errors.ts';
import type { CostClass, ResourceClass } from './seed.ts';
import type { Verdict } from './verdict.ts';

export const ENVIRONMENTS = ['dev', 'prod'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

/** The cloud systems: one for each environment and each resource class. A delegation covers an address by its exact text, so each scope of a specialist is a system of its own. */
export const CLOUD_SYSTEMS = {
  'cloud-dev-compute': { environment: 'dev', class: 'compute' },
  'cloud-dev-database': { environment: 'dev', class: 'database' },
  'cloud-prod-compute': { environment: 'prod', class: 'compute' },
  'cloud-prod-database': { environment: 'prod', class: 'database' },
} as const satisfies Record<string, { readonly environment: Environment; readonly class: ResourceClass }>;
export type CloudSystem = keyof typeof CLOUD_SYSTEMS;
export const CLOUD_SYSTEM_NAMES = Object.keys(CLOUD_SYSTEMS) as CloudSystem[];

/**
 * The deciders of a cloud call: what decides on the facts of a call that passed its token. `builtin` is the decision of this file. `opa` is Open Policy Agent with the policy of the folder
 * `policy` (src/opa.ts asks it). The decider is a fact of a tenant: the request that makes the tenant names it. The line of each cloud call names the decider of its tenant, so that a reader
 * of the log knows which one decided. A call of a tenant has one decider: a call of an `opa` tenant never comes to `decideCloud`, also when Open Policy Agent cannot be asked.
 */
export const DECIDERS = ['builtin', 'opa'] as const;
export type Decider = (typeof DECIDERS)[number];
/** The decider of a tenant whose request names none. */
export const DEFAULT_DECIDER: Decider = 'builtin';

/** The facts of one cloud call. Each is a fact that the service read or was sent: none says that a thing is not known. */
export interface CloudFacts {
  /** The address that was called. */
  readonly address: { readonly environment: Environment; readonly class: ResourceClass };
  /** The labels of the plan, as it was sent. */
  readonly plan: { readonly template: string; readonly size: string; readonly class: ResourceClass; readonly environment: Environment; readonly cost_class: CostClass };
  /** What the catalogue and the price table of the tenant say of the template and the size of the plan. Null: the tenant has no such size of such a template. */
  readonly priced: { readonly class: ResourceClass; readonly units: number; readonly cost_class: CostClass } | null;
  /** The verdict record. `missing`: the plan came with none. A record that is good has its verdict; one that is not has the code of the check. */
  readonly verdict: { readonly state: 'missing' } | { readonly state: 'good'; readonly verdict: Verdict } | { readonly state: 'refused'; readonly code: VerdictCode; readonly detail: string };
  /** The approval. `missing`: the call came with none. The approval check ran for an approval that came, whether the plan needs one or not. */
  readonly approval: { readonly state: 'missing' } | { readonly state: 'good' } | { readonly state: 'refused'; readonly code: ApprovalCode; readonly detail: string };
  /** The quota of the tenant for the resource class of the address, and the units that its resources of that class take now. */
  readonly quota: { readonly units: number; readonly used: number };
}

const no = (code: DeciderCode, rule: string, message: string): Refused => refuse(code, rule, message);

/** Whether the address and the price table ask for an approval: a plan for production, and a plan of the cost class `high`. No label of the plan decides it. */
export const needsApproval = (environment: Environment, costClass: CostClass): boolean => environment === 'prod' || costClass === 'high';

/** The decision on the facts of a cloud call: a pass, or the first refusal in the order of this file. A refusal names a code of `DECIDER_CODES`. */
export function decideCloud(facts: CloudFacts): Outcome<null> {
  const { address, plan, priced, verdict, approval, quota } = facts;
  if (plan.environment !== address.environment) return no('plan_mismatch', 'plan.environment', `the plan is for the environment ${plan.environment}, and this address is of the environment ${address.environment}`);
  if (plan.class !== address.class) return no('plan_mismatch', 'plan.class', `the plan is of the resource class ${plan.class}, and this address takes the class ${address.class}`);
  if (priced === null) return no('plan_mismatch', 'plan.template', `the catalogue of the tenant has no size ${plan.size} of a template ${plan.template}`);
  if (priced.class !== address.class) return no('plan_mismatch', 'plan.template_class', `the template ${plan.template} is of the resource class ${priced.class}, and this address takes the class ${address.class}`);
  if (plan.cost_class !== priced.cost_class) return no('plan_mismatch', 'plan.cost_class', `the plan says the cost class ${plan.cost_class}, and the price table of the tenant gives ${priced.cost_class} to this size`);

  if (verdict.state === 'missing') return no('verdict_missing', 'verdict.missing', 'the plan came with no verdict record, and a cloud system takes only a plan that the assurer of the tenant checked');
  if (verdict.state === 'refused') return no(verdict.code, `verdict.${verdict.code}`, verdict.detail);
  if (verdict.verdict === 'deny') return no('verdict_denied', 'verdict.denied', 'the verdict of the assurer for this plan is deny');

  if (needsApproval(address.environment, priced.cost_class)) {
    if (approval.state === 'missing') return no('approval_not_found', 'approval.missing', 'the plan came with no approval, and a plan for production or of the cost class high needs the approval of its hirer');
    if (approval.state === 'refused') return no(approval.code, `approval.${approval.code}`, approval.detail);
  }

  if (quota.used + priced.units > quota.units) {
    return no('quota_exceeded', 'quota.exceeded', `the quota of the tenant for the class ${address.class} is ${quota.units} units, ${quota.used} are in use, and this size takes ${priced.units}`);
  }
  return pass(null);
}
