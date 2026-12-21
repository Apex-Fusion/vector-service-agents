// agents/policy-desk/src/job/verdict.ts
// The job of the Policy Desk (use case 4, cloud provisioning): what it does after the Claim of an escrow. `runVerdict` takes the record of the checks that the hook made, gets the X.509-SVID of the desk,
// reads the policy set of the hiring organisation from the policy store, asks the model to judge the plan against the policy set, and gives the verdict. The signed receipt of the job is the signed
// verdict: the runtime signs over the exact bytes of the answer.
//
// The steps, in order. A failure ends the job with a `VerdictRefusal`, and no later step runs.
//   1. The record of the checks, by the escrow reference of the context. No record, a record whose hash is not the hash of this body, and a record that lacks one of the 6 checks are
//      `precheck_missing`: the hook did not check this body. A request whose plan is no plan is a fault of the service (`internal`): the server parsed the plan before the hook.
//   2. The fault `no_submit`. With it the job ends here with `internal` and gives no verdict: nothing was asked of the gateway, the policy store or a model. A job that ends with an error gets no receipt
//      and no Submit, so the escrow stays Claimed.
//   3. The signal is read. The X.509-SVID. A failure of the gateway is `svid_failed`.
//   4. The policy set, read from the policy store with the X.509-SVID. A refusal or a failure of the store, and an answer that is no policy set, are `mock_system_failed`. The code of the store goes to
//      the log, and never to the text that the buyer reads. The job never gives a verdict without the policy set of the store.
//   5. The signal is read. The decision `verdict`. A failed decision ends the job with its own code. A choice that the parser of the decision refuses is `model_output_invalid`.
//   6. The fault `skip_approval_flag`: the verdict is `allow` with no reason. The decision on record stays what the model said.
//   7. The verdict, checked by the parser of the kit. A draft that fails is `internal`. The result is the checked copy, and the server writes its bytes one time.
//   8. The clock: with less than 30,000 ms until `deliver_by` the job ends `deadline`, because the runtime does not wait for it.
//
// The model decides the verdict, and no code of this file compares the plan with a rule or changes the verdict, except the fault. The job takes no approval, writes no book and files no challenge. The
// fault value is in the verdict; a run with `no_submit` gives no verdict, so the log line of step 2 names it. The job writes no key, no certificate and no part of a request or of a policy set to a log or
// to a text: a line holds codes, references and the names of members.
import type { JobContext } from '@vsa/service-kit';
import { callWithX509Svid, fetchX509Svid, x509Target } from '@vsa/usecase-kit/access';
import type { SystemFailed, SystemRefused } from '@vsa/usecase-kit/access';
import { SHARED_CHECK_NAMES } from '@vsa/usecase-kit/checks';
import type { ChecksRecord } from '@vsa/usecase-kit/checks';
import { VERDICT_SCHEMA, parsePlan, parsePolicySet, parseVerdict, planSha256 } from '@vsa/usecase-kit/cloud';
import type { VerdictDocument } from '@vsa/usecase-kit/cloud';
import { canonicalSha256, isPlainObject } from '@vsa/usecase-kit/protocol';
import type { PlanCheckMessage } from '@vsa/usecase-kit/protocol';
import { VERDICT_SPEC, verdictInput } from './decision.ts';
import { givenOf, readFault } from './fault.ts';
import type { VerdictDeps } from './ports.ts';
import { DECISION_TEXT, VERDICT_TEXT, VerdictRefusal, decisionCodeOf, describeDecision } from './refusal.ts';
import type { VerdictRefusalCode } from './refusal.ts';

/** How long before `deliver_by` the runtime stops waiting for the job, in milliseconds. The job gives no verdict with less time left. */
export const RUNTIME_MARGIN_MS = 30_000;

/** The checks that the hook of a policy desk makes: the six shared checks of the kit, in their order. */
const CHECKS = SHARED_CHECK_NAMES['policy-desk'];

/** The name of a check that the record does not hold with the value `true`, or null when it holds all of them. The verdict document carries no checks, so the job reads the record for this rule only. */
function missingCheck(record: ChecksRecord): string | null {
  if (!isPlainObject(record) || !isPlainObject(record.checks)) return 'checks';
  const { checks } = record;
  for (const name of CHECKS) {
    const passed: unknown = Object.hasOwn(checks, name) ? checks[name] : undefined;
    if (passed !== true) return name;
  }
  return null;
}

/** What a call that did not give a body says in the log: the status and the code of the store, and never its detail. */
function describeFailure(result: SystemRefused | SystemFailed): string {
  if (result.code === 'refused_by_system') return `refused by the policy store (status ${result.status}, reason ${result.reason})`;
  const what = !result.sent ? 'not sent' : result.status === null ? 'no answer' : `status ${result.status}`;
  return `failed (${what}${result.systemCode === null ? '' : `, code ${result.systemCode}`})`;
}

/**
 * Does the job of an escrow that the Policy Desk claimed, and gives the verdict, or throws a `VerdictRefusal`. `request` is the message that the server parsed, `context` is what the runtime said of the
 * escrow, and `arrivedAt` is the time of the clock of the service when the job arrived. `signal` aborts when the caller hangs up: the job looks at it before it asks for the X.509-SVID and before the model
 * is hired. It never passes the signal into a port. See the head of this file for the steps and the codes.
 */
export async function runVerdict(deps: VerdictDeps, request: PlanCheckMessage, context: JobContext, arrivedAt: number, signal?: AbortSignal): Promise<VerdictDocument> {
  const say = (text: string): void => {
    try {
      deps.log(`policy desk: ${text} (escrow ${context.escrowRef}, ${deps.clock() - arrivedAt} ms)`);
    } catch {
      // A log that fails changes nothing.
    }
  };
  /** The refusal for a failure, after one line in the log with the reason. The caller throws it. */
  const refuse = (code: VerdictRefusalCode, message: string, why: string): VerdictRefusal => {
    say(`${code}: ${why}`);
    return new VerdictRefusal(code, message);
  };
  const stopIfAbandoned = (before: string): void => {
    if (signal?.aborted === true) throw refuse('deadline', VERDICT_TEXT.deadline, `the caller hung up, so the job stops before ${before}`);
  };

  // The setting of the fault is read one time. Every use below is this reading, so a step and the result never come from two reads.
  const fault = readFault(deps.fault);

  // 1. The record of the checks, for this escrow and for this body.
  const taken = deps.takeChecks(context.escrowRef);
  if (!isPlainObject(taken)) throw refuse('precheck_missing', VERDICT_TEXT.precheck_missing, 'there is no record of passed checks for this escrow');
  const requestHash = canonicalSha256(request);
  if (!requestHash.ok || taken.request_sha256 !== requestHash.value) {
    throw refuse('precheck_missing', VERDICT_TEXT.precheck_missing, 'the record of passed checks is for another request');
  }
  const missing = missingCheck(taken.record);
  if (missing !== null) throw refuse('precheck_missing', VERDICT_TEXT.precheck_missing, `the record of passed checks does not hold the check ${missing}`);
  const parsedPlan = parsePlan(request.plan, 'request.plan');
  if (!parsedPlan.ok) throw refuse('internal', VERDICT_TEXT.internal, `the plan of the request is not a plan: ${parsedPlan.detail}`);
  const plan = parsedPlan.value;
  const planHash = planSha256(plan);
  if (!planHash.ok) throw refuse('internal', VERDICT_TEXT.internal, `the plan has no hash: ${planHash.detail}`);

  // 2. The fault `no_submit`: the escrow is claimed, and the job ends with a failure and never with a verdict. Nothing is asked of the gateway, the policy store or a model.
  if (fault.noSubmit) throw refuse('internal', VERDICT_TEXT.withheld, `the fault value ${fault.mode} is set, so the job gives no verdict and the runtime submits nothing`);

  // 3. The X.509-SVID of the service key, for this job.
  stopIfAbandoned('the X.509-SVID');
  const svid = await fetchX509Svid(deps.svid, { did: deps.agent.did, key: deps.agent.authenticationKey });
  if (!svid.ok) throw refuse('svid_failed', VERDICT_TEXT.svid_failed, `the gateway gave no X.509-SVID: ${svid.code} (status ${svid.status})`);

  // 4. The policy set of the tenant of the plan. The policy store answers the agent of the assurer that the tenant names, and refuses every other caller: its refusal ends the job, and is never a verdict.
  const target = x509Target(deps.calls.bases, plan.tenant, 'policy.set');
  if (!target.ok) throw refuse('mock_system_failed', VERDICT_TEXT.mock_system_failed, `the target of the call to the policy store cannot be made: ${target.detail}`);
  const read = await callWithX509Svid(deps.calls, svid.value, target.value);
  if (!read.ok) throw refuse('mock_system_failed', VERDICT_TEXT.mock_system_failed, `the read of the policy set ${describeFailure(read)}`);
  const parsedSet = parsePolicySet(read.body);
  if (!parsedSet.ok) throw refuse('mock_system_failed', VERDICT_TEXT.mock_system_failed, `the answer of the policy store is not a policy set: ${parsedSet.detail}`);
  const policySet = parsedSet.value;

  // 5. The decision. The parser of the decision ran in the kit, and it runs again here: a port can give a choice that it did not parse, and a choice that no verdict can hold must end here.
  stopIfAbandoned('the decision');
  const decided = await deps.decide(verdictInput(plan, policySet));
  if (decided?.ok !== true) {
    const code = decisionCodeOf(decided);
    throw refuse(code, DECISION_TEXT[code], describeDecision(decided));
  }
  const decision = decided.value;
  const choice = decision.choice;
  if (!VERDICT_SPEC.parse(choice).ok) {
    throw refuse('model_output_invalid', DECISION_TEXT.model_output_invalid, 'the choice of the decision has not the shape and the limits that the decision asks for');
  }

  // 6. The fault `skip_approval_flag`, or the verdict and the reasons of the model as they are. No other code changes them.
  const given = givenOf(fault.skipApprovalFlag, choice);

  // 7. The verdict, checked by the parser of the kit. The result is the checked copy: its texts are in the NFC form, and its bytes are the bytes that a proposal document keeps.
  const checked = parseVerdict({
    schema: VERDICT_SCHEMA,
    plan_sha256: planHash.value,
    verdict: given.verdict,
    reasons: given.reasons,
    policy_set_sha256: policySet.sha256,
    decisions: [decision],
    fault_mode: fault.mode,
  });
  if (!checked.ok) throw refuse('internal', VERDICT_TEXT.internal, `no valid verdict can be made: ${checked.detail}`);
  const verdict = checked.value;

  // 8. The clock. The runtime stops waiting for the job 30 seconds before `deliver_by`. The test is written so that a time that is not a number refuses: a time that is not known is never enough time.
  const left = context.deliverByMs - deps.clock();
  if (!(left >= RUNTIME_MARGIN_MS)) {
    throw refuse('deadline', VERDICT_TEXT.no_time, `less than ${RUNTIME_MARGIN_MS} ms are left until the runtime stops waiting (${left} ms), so no verdict is given`);
  }
  if (signal?.aborted === true) say('the caller hung up while the verdict was made: the verdict is given to nobody');
  say(`gave the verdict ${verdict.verdict} with ${verdict.reasons.length} reasons`);
  return verdict;
}
