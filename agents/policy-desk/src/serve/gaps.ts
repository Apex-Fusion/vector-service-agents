// agents/policy-desk/src/serve/gaps.ts
// The known gaps of the Policy Desk, as its manifest states them. The first seven are the gaps of its page, in the order of the page. The eighth says that the keys of the parties stand on one host. The
// ninth says what no run shows. The kit adds the one sentence about the fault switch at the end (`withFaultGap`): it names each possible fault value and what it does, and the manifest never names the
// active value.
import { withFaultGap } from '@vsa/usecase-kit/manifest';

/** The gaps of the page of the Policy Desk, in its order. */
export const PAGE_GAPS = [
  'The model decides the verdict. Nothing in this agent checks the plan against a rule, and nothing overrides the model.',
  'This agent does not read the catalogue or the price table. It takes the template, the size and the cost class of a plan as they are written.',
  'A verdict is the result of a paid job, and it is not an approval. The cloud API makes its own checks, and it asks for an approval by its own rule and never by the verdict.',
  'This agent checks that the sender has a usable delegation and paid from its vault. It does not check that the sender acts for the tenant of the plan.',
  'The checks read the ledger and the gateway as they are at that moment. A delegation ended a moment later is not seen.',
  'This agent keeps no book of the plans that it answered. A plan that is sent again gets a new model decision, and the two verdicts can differ.',
  'The policy set and the plan are synthetic data of a mock service.',
] as const;

/** The controller key, the Accountable key and the guardian keys are on one host of one operator, so a party is independent of the controller by key only. */
export const CONTROLLER_GAP =
  'The controller key of this deployment, the Accountable key and the guardian keys are on one host of one operator, so a party is independent of the controller by key only.';

/** What no run shows: no run of use case 4 has taken place. Its lead is the run-in lead of the page. */
export const NOT_SHOWN_GAP =
  'What this does not show: no run of use case 4 has taken place, so no run covers a verdict, a refusal before the Claim or the reclaim of an escrow of this agent. Tests cover them with stand-ins for the identity gateway, the ledger, the policy store and the model supplier.';

/** The gaps of the manifest: the page, the keys of the parties, what no run shows, and the sentence of the kit about the fault switch. */
export const GAPS: readonly string[] = withFaultGap('policy-desk', [...PAGE_GAPS, CONTROLLER_GAP, NOT_SHOWN_GAP]);
