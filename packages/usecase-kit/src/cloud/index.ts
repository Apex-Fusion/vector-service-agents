// packages/usecase-kit/src/cloud/index.ts
// What the Provisioning Agent and the Policy Desk of use case 4 (cloud provisioning) share, and what a cloud system reads of them. Import it as `@vsa/usecase-kit/cloud`. The two agents are two
// packages and they do not import each other, so the kit holds what both read. Each document has a strict parser that returns a copy.
//
//   claims     the capabilities of the two agents, and their claim statements
//   plan       the plan of one cloud resource, its value lists, and its hash
//   catalogue  the catalogue and the quotas of a tenant, as the developer portal answers them
//   policy     the policy set of a tenant, as the policy store answers it, and its hash
//   verdict    the verdict that the Policy Desk returns, and the rule that holds a verdict to a plan
//   document   the proposal document: the plan and the record of its verdict, and the builder of the document
//   request    the fields of a `propose` request of the Provisioning Agent
export { CLOUD_CAPABILITIES, POLICY_DESK_CLAIM, PROVISIONING_CLAIM } from './claims.ts';
export { COST_CLASSES, ENVIRONMENTS, PLAN_MEMBERS, RESOURCE_CLASSES, parsePlan, planSha256 } from './plan.ts';
export type { CloudPlan, CostClass, Environment, ResourceClass } from './plan.ts';
export { CATALOGUE_MEMBERS, MAX_CATALOGUE_TEMPLATES, MAX_CLOUD_UNITS, MAX_MONTHLY_COST, MAX_TEMPLATE_SIZES, QUOTA_MEMBERS, SIZE_MEMBERS, TEMPLATE_MEMBERS, parsePortalCatalogue } from './catalogue.ts';
export type { CatalogueSize, CatalogueTemplate, CloudQuota, PortalCatalogue } from './catalogue.ts';
export { MAX_POLICY_RULES, MAX_RULE_CHARS, POLICY_SET_MEMBERS, RULE_MEMBERS, parsePolicyRules, parsePolicySet, policySetSha256 } from './policy.ts';
export type { PolicyRule, PolicySet } from './policy.ts';
export { MAX_REASON_CHARS, MAX_VERDICT_REASONS, VERDICTS, VERDICT_DECISION, VERDICT_MEMBERS, VERDICT_SCHEMA, checkVerdictForPlan, parseVerdict, parseVerdictText } from './verdict.ts';
export type { Verdict, VerdictDocument, VerdictForPlanRefusal } from './verdict.ts';
export { CLOUD_PLAN_MEMBERS, CLOUD_PLAN_SCHEMA, MAX_VERDICT_RESULT_CHARS, VERDICT_RECORD_MEMBERS, buildCloudPlanDocument, parseCloudPlanDocument, parseVerdictRecord } from './document.ts';
export type { CloudPlanDocument, VerdictDelivery, VerdictRecord } from './document.ts';
export { MAX_REQUEST_TEXT_CHARS, PROVISIONING_REQUEST_MEMBERS, parseProvisioningFields, parseProvisioningRequest } from './request.ts';
export type { ProvisioningFields, ProvisioningRequest } from './request.ts';
