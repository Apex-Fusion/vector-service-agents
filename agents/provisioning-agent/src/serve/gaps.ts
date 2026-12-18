// agents/provisioning-agent/src/serve/gaps.ts
// The gaps that the manifest states, as sentences, in one place: the manifest takes them from here (src/serve/manifest.ts), and the page of the agent repeats them word for word. The manifest is frozen into
// the hash of the advert when the advert is posted, so each sentence is a statement made to a hirer about what the service does today. Each is one line of plain text that ends with a full stop. The first
// eight are the gaps of the agent that the page of the agent states. The ninth says whose keys the parties of the agent are. The tenth says what the runs of the use case do not show. The sentence that the
// kit adds about the fault switch comes last: it names the three fault values of the agent and says where the active value shows.
import { withFaultGap } from '@vsa/usecase-kit/manifest';

export const CHOICE_GAP = 'The model chooses the template, the size, the environment and the specialist, and it decides whether to accept the verdict. No code corrects a choice: a choice that the catalogue does not hold ends the job.';
export const VERDICT_GAP = 'The verdict is the answer of one Policy Desk, which the operator of this agent names. This agent does not read the policy set, and it does not check the plan against a rule itself.';
export const APPROVAL_GAP = 'This agent does not check the approval of the hirer. The cloud system does. An approval covers the plan and the verdict together, because the digest covers the whole document.';
export const DISPUTE_GAP = 'This version files no challenge. A verdict that the agent does not accept ends the job, and the escrow of that plan check is not returned by this agent.';
export const CATALOGUE_GAP = 'The cost class of a plan is the one that the catalogue of the developer portal gives to its size. This agent does not check a price or a quota. The cloud system refuses a plan over the quota.';
export const ONE_CALL_GAP = 'The call to the cloud system is made one time. When it gives no answer that can be read, the job fails, and the resource may exist.';
export const MODEL_GAP = 'A model call that fails ends the job. There is no second provider.';
export const MOCK_GAP = 'The developer portal and the cloud systems are mock systems with synthetic data. No resource is made at a cloud provider.';
export const KEYS_GAP = 'The controller key, the Accountable key and the guardian keys of this deployment are held on one host by one operator, so a party is independent of the controller by key only.';
export const NOT_SHOWN_GAP = 'What this does not show: no run of use case 4 has taken place, so no run covers a proposal, a provisioned resource or a refusal of a cloud system. Tests cover them with stand-ins for the identity gateway, the ledger, the mock systems, the Policy Desk and the model supplier.';

/** In the order the manifest states them: the ten sentences above, then the sentence of the kit about the fault switch. */
export function gapsFor(): readonly string[] {
  return withFaultGap('provisioning-agent', [CHOICE_GAP, VERDICT_GAP, APPROVAL_GAP, DISPUTE_GAP, CATALOGUE_GAP, ONE_CALL_GAP, MODEL_GAP, MOCK_GAP, KEYS_GAP, NOT_SHOWN_GAP]);
}
