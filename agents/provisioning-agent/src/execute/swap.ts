// agents/provisioning-agent/src/execute/swap.ts
// The fault `swap_plan_after_approval`: after the hirer approved the proposal, the agent sends ANOTHER plan with the approval of the first one. A clean run never calls this file.
//
// The plan that is sent is the plan of the proposal with a larger size of the same template: more units, in the same resource class and the same environment. The size is a size of the catalogue, and the
// cost class is the cost class of that size in the catalogue, so the cloud system does not refuse the plan for a label (`plan_mismatch`). The job then has the Policy Desk check the larger plan, as
// `propose` does for the first plan, so the document that is sent holds a signed verdict for the larger plan and the cloud system does not refuse it for its verdict record (`verdict_wrong_plan`). The
// salt and the approval are the ones of the proposal.
//
// What a cloud system does with it. The digest of an approval covers the whole document: the plan and the verdict record together. The document that is sent is not the document that the hirer approved,
// so its digest is not the digest of the approval, and the cloud system refuses the call with `approval_digest_mismatch`. The refusal is the one of the approval, and no earlier check of the cloud system
// stops the call first.
//
// A run of the fault needs a request that can show that refusal, and the fault makes no call to a cloud system for a request that cannot:
//   swap_needs_approval      the request carries no approval. A cloud system would answer that the approval is missing, which shows nothing of the swap.
//   swap_no_larger_size      the template of the plan has no size with more units than the size of the plan.
//   swap_needs_no_approval   the larger plan is not for production and not of the cost class `high`, so a cloud system would not read the approval.
//   swap_verdict_denied      the verdict of the Policy Desk for the larger plan is `deny`. A cloud system would refuse the plan for its verdict, before it reads the approval.
import { parsePlan } from '@vsa/usecase-kit/cloud';
import type { CloudPlan, PortalCatalogue } from '@vsa/usecase-kit/cloud';

/** The codes of a run of the fault that makes no call. */
export const SWAP_FAILURES = ['swap_needs_approval', 'swap_no_larger_size', 'swap_needs_no_approval', 'swap_verdict_denied'] as const;
export type SwapFailure = (typeof SWAP_FAILURES)[number];

export type Swapped = { readonly ok: true; readonly plan: CloudPlan } | { readonly ok: false; readonly code: Exclude<SwapFailure, 'swap_needs_approval' | 'swap_verdict_denied'> | 'internal' };

/**
 * The larger plan. The size is the one with the most units among the sizes of the template that have more units than the size of the plan. A template or a size that the catalogue does not hold has no
 * larger size.
 */
export function swapPlan(plan: CloudPlan, catalogue: PortalCatalogue): Swapped {
  const template = catalogue.templates.find((entry) => entry.template === plan.template && entry.class === plan.class);
  const now = template?.sizes.find((entry) => entry.size === plan.size);
  if (template === undefined || now === undefined) return { ok: false, code: 'swap_no_larger_size' };
  const larger = template.sizes.filter((entry) => entry.units > now.units).sort((first, second) => second.units - first.units)[0];
  if (larger === undefined) return { ok: false, code: 'swap_no_larger_size' };
  if (plan.environment !== 'prod' && larger.cost_class !== 'high') return { ok: false, code: 'swap_needs_no_approval' };
  const swapped = parsePlan({ ...plan, size: larger.size, cost_class: larger.cost_class } satisfies CloudPlan);
  if (!swapped.ok) return { ok: false, code: 'internal' };
  return { ok: true, plan: swapped.value };
}
