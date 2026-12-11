// scripts/operator/lib/trials/cloud.ts - the claim trial of use case 4 (cloud provisioning).
// The kit has no evidence document for this use case, because this version has no dispute path. So the trial holds the claim document of each of the two agents and no evidence document.
import { claimFile, trialAgent, trialSubjects } from './shared.ts';
import type { TrialBuilder } from './shared.ts';

export const cloudTrial: TrialBuilder = (use, facts) => {
  const provisioning = trialAgent(use, facts, 'provisioning-agent', '8a', '8b');
  const desk = trialAgent(use, facts, 'policy-desk', '8c', '8d');
  return {
    ...trialSubjects(provisioning, desk),
    cases: [
      { name: 'provisioning-claim', fields: { kind: null, claimer: provisioning.id }, files: [claimFile('provisioning-claim', provisioning)] },
      { name: 'policy-desk-claim', fields: { kind: null, claimer: desk.id }, files: [claimFile('policy-desk-claim', desk)] },
    ],
  };
};
