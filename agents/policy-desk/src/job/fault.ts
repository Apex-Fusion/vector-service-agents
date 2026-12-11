// agents/policy-desk/src/job/fault.ts
// The two faults of the Policy Desk: `no_submit` and `skip_approval_flag`. A fault makes an agent do one wrong thing on purpose in a failure run, so that the Provisioning Agent, the cloud API and the
// escrow can show how they answer.
//
//   no_submit            after the Claim the job ends with a failure and never with a verdict. The runtime signs no receipt and submits nothing, so the escrow stays Claimed, and the payer reclaims it
//                        after `deliver_by`. The job stops before it asks for the X.509-SVID, reads the policy store or hires the model, so the run spends nothing but the Claim.
//   skip_approval_flag   the verdict is `allow` whatever the plan and the policy set say. The model is hired and decides as in a clean run, and its decision is on record in the verdict as it was made.
//                        The job then writes `allow` and no reason in place of what the model chose.
//
// A fault changes WHAT the job gives, and never a check: no check of the Policy Desk takes a fault value, and the hook does not know that a fault exists. A fault is on for exactly its value. The empty
// setting is a clean run. The job reads the value from the switch that the service made at its start (`readFaultSwitch` of the kit refuses every other value there), and nothing else turns a fault on:
// not the body of a request, not the context of a call, not the environment.
import type { Verdict } from '@vsa/usecase-kit/cloud';
import type { FaultSwitch } from '@vsa/usecase-kit/fault';
import type { FaultMode, FaultSetting } from '@vsa/usecase-kit/protocol';
import type { VerdictChoice } from './decision.ts';

/** The two fault values of the Policy Desk. The type holds each to a value that the kit lists for this kind of agent. */
const NO_SUBMIT: FaultMode<'policy-desk'> = 'no_submit';
const SKIP_APPROVAL_FLAG: FaultMode<'policy-desk'> = 'skip_approval_flag';

/** What the job knows of the switch: the value that it read, and which fault is on. At most one of the two is on. */
export interface FaultReading {
  readonly mode: FaultSetting<'policy-desk'>;
  readonly noSubmit: boolean;
  readonly skipApprovalFlag: boolean;
}

/** Reads the switch ONE time. The job uses the reading for every step, so a step and the result never come from two reads. */
export function readFault(fault: FaultSwitch<'policy-desk'>): FaultReading {
  const mode = fault.mode;
  return Object.freeze({ mode, noSubmit: mode === NO_SUBMIT, skipApprovalFlag: mode === SKIP_APPROVAL_FLAG });
}

/** The verdict and the reasons of a verdict document. */
export interface Given {
  readonly verdict: Verdict;
  readonly reasons: readonly string[];
}

/**
 * The verdict and the reasons that the job gives. With the fault off they are the verdict and a copy of the reasons of the choice. With `skip_approval_flag` on they are `allow` and no reason, whatever
 * the choice says: the reasons of another verdict would speak against the `allow`. The choice that was given is not changed: the decision on record stays what the model said.
 */
export function givenOf(skipApprovalFlag: boolean, choice: VerdictChoice): Given {
  return skipApprovalFlag ? { verdict: 'allow', reasons: [] } : { verdict: choice.verdict, reasons: [...choice.reasons] };
}
