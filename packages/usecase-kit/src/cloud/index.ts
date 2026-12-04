// packages/usecase-kit/src/cloud/index.ts
// What the Provisioning Agent and the Policy Desk of use case 4 (cloud provisioning) share. Import it as `@vsa/usecase-kit/cloud`. The two agents are two packages and they do not import each other, so the
// kit holds what both read. Today the folder holds the names only. The documents of the use case (the plan, the catalog and the verdict) come with the agents.
//
//   claims   the capabilities of the two agents, and their claim statements
export { CLOUD_CAPABILITIES, POLICY_DESK_CLAIM, PROVISIONING_CLAIM } from './claims.ts';
