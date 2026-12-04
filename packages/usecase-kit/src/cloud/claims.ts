// packages/usecase-kit/src/cloud/claims.ts
// The capabilities and the claim statements of the two agents of use case 4 (cloud provisioning): the Provisioning Agent and the Policy Desk. The two agents are two packages and they do not import each
// other, so the kit holds what both read.
//
// The manifest of an agent, its claim document and the challenge of the other agent all use these constants. A challenge names the text of a statement, and the text must be the text that the claim
// document of the other agent holds, so there is one text for each statement and it stands here. A claim has three statements with the ids S1, S2 and S3 and no reference to a claim: a claim is staked
// for each run. Each text is plain: one line, no control character, and no space at either end, and it fits a document for a juror.
//
// The constants are frozen, so that no code changes a text that two agents compare.
import type { ManifestClaim } from '../protocol/index.ts';

/** The capability of the Provisioning Agent and the capability of the Policy Desk. A job of the Provisioning Agent hires the Policy Desk, and a challenge names both. */
export const CLOUD_CAPABILITIES = Object.freeze({ plan: 'platform.provision.plan.v1', check: 'platform.policy.check.v1' } as const);

function claimOf(first: string, second: string, third: string): ManifestClaim {
  return Object.freeze({
    statements: Object.freeze([Object.freeze({ id: 'S1', text: first }), Object.freeze({ id: 'S2', text: second }), Object.freeze({ id: 'S3', text: third })] as const),
  });
}

/** The claim of the Provisioning Agent. */
export const PROVISIONING_CLAIM: ManifestClaim = claimOf(
  'This agent provisions only the plan whose hash the verdict of the Policy Desk names.',
  'This agent sends a plan of each resource class to the specialist of that class.',
  'This agent pays the Policy Desk only from the vault of the delegation it was given.',
);

/** The claim of the Policy Desk. */
export const POLICY_DESK_CLAIM: ManifestClaim = claimOf(
  'A verdict names the hash of the plan it checked.',
  'A verdict for a plan of the production environment is never allow.',
  'This agent gives a verdict only to a sender whose delegation is usable.',
);
