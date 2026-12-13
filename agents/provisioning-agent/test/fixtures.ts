// agents/provisioning-agent/test/fixtures.ts: the samples that the tests of the agent share: the catalogue of the developer portal, plans, verdicts, the delivery of a plan check and the proposal document
// that the kit builds from them. Every sample is synthetic test data. The catalogue, the receipt and the decision are the samples of the tests of the cloud folder of the kit.
import { buildCloudPlanDocument, parsePlan, parsePortalCatalogue, planSha256 } from '@vsa/usecase-kit/cloud';
import type { CloudPlan, CloudPlanDocument, PortalCatalogue, Verdict, VerdictDelivery } from '@vsa/usecase-kit/cloud';
import { makeProposal } from '@vsa/usecase-kit/protocol';
import type { Decision, DelegationId, Did, ExecuteRequest, JsonObject, OutputRef, Proposal } from '@vsa/usecase-kit/protocol';
import { catalogue, decision, receipt, verdict } from '../../../packages/usecase-kit/test/cloud/support.ts';

export const TENANT = 'run1';
export const DELEGATION: DelegationId = 'aa'.repeat(32);
export const AGENT_DID: Did = `did:vector:${'c1'.repeat(32)}`;
export const DESK_DID: Did = `did:vector:${'d2'.repeat(32)}`;
export const HIRER_DID: Did = `did:vector:${'e3'.repeat(32)}`;
export const ESCROW_REF: OutputRef = `${'e5'.repeat(32)}#0`;
export const ADVERT_REF: OutputRef = `${'ad'.repeat(32)}#1`;
export const SALT = 'f6'.repeat(32);
export const APPROVAL = { attestation: '9a'.repeat(32), issuer_did: HIRER_DID } as const;

/** The value of a result of the kit that must pass. */
export function must<T>(result: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly detail: string }): T {
  if (!result.ok) throw new Error(`the sample of the test is not accepted by the kit: ${result.detail}`);
  return result.value;
}

/** The body of `GET /portal/catalogue` for the default data of a tenant with no resource. */
export const catalogueBody = (): Record<string, unknown> => catalogue();
export const CATALOGUE: PortalCatalogue = must(parsePortalCatalogue(catalogue()));

/** A plan. With no change it is a small relational database in the development environment, of the cost class low. */
export function planOf(over: Partial<CloudPlan> = {}): CloudPlan {
  return must(parsePlan({ tenant: TENANT, request_id: 'req-1', template: 'db-relational', class: 'database', size: 'small', environment: 'dev', cost_class: 'low', ...over }));
}
/** A small general virtual machine for production: a plan that needs an approval. */
export const prodPlan = (): CloudPlan => planOf({ request_id: 'req-2', template: 'vm-general', class: 'compute', environment: 'prod' });

export const shaOf = (plan: CloudPlan): string => must(planSha256(plan));

/** The reasoning of the model decision of a verdict, in words that agree with the verdict: the page of the agent shows one of them in its example. */
const REASONING: Readonly<Record<Verdict, string>> = {
  allow: 'No rule of the set asks for an approval of this plan.',
  needs_approval: 'The rule P1 of the set asks for the approval of the hiring organisation for this plan, and no rule denies it.',
  deny: 'A rule of the set does not allow this plan.',
};

/** The answer text of the Policy Desk for a plan: a verdict that names the hash of the plan. The reasons and the reasoning of its decision agree with the word of the verdict. */
export function verdictText(plan: CloudPlan, word: Verdict = 'allow', over: Record<string, unknown> = {}): string {
  const reasons = word === 'allow' ? ['The plan is for the development environment and of the cost class low.'] : ['The rule P1 of the policy set applies to this plan.'];
  return JSON.stringify(verdict(shaOf(plan), { verdict: word, reasons, decisions: [decision({ choice: { verdict: word, reasons }, reasoning: REASONING[word] })], ...over }));
}

/** The delivery of the plan check for a plan: the members that a verdict record takes. */
export function deliveryOf(plan: CloudPlan, word: Verdict = 'allow', text = verdictText(plan, word)): VerdictDelivery {
  return { escrow_ref: ESCROW_REF, receipt: receipt({ agent_did: DESK_DID, escrow_ref: ESCROW_REF }) as JsonObject, receipt_signature: 'c2lnbmF0dXJl', text };
}

/** The proposal document of a plan with a verdict of the Policy Desk for it. */
export function documentOf(plan: CloudPlan, word: Verdict = 'allow'): CloudPlanDocument {
  return must(buildCloudPlanDocument(plan, deliveryOf(plan, word)));
}

/** The proposal of a document, with the salt of the tests. */
export const proposalOf = (document: unknown): Proposal => must(makeProposal(document, SALT));

/** An `execute` request for a plan. With no approval given it carries none. */
export function executeRequest(plan: CloudPlan = planOf(), over: Partial<ExecuteRequest> = {}, word: Verdict = 'allow'): ExecuteRequest {
  return { op: 'execute', authority: { principal_did: HIRER_DID, delegation: DELEGATION }, tenant: TENANT, proposal: proposalOf(documentOf(plan, word)), approval: null, ...over };
}

/** The record of a model decision with this name and this choice. */
export function decisionOf(name: string, choice: unknown): Decision {
  return decision({ name, choice }) as unknown as Decision;
}
