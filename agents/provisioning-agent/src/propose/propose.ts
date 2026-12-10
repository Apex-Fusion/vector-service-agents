// agents/provisioning-agent/src/propose/propose.ts
// The job `propose` of the Provisioning Agent. It takes the request of a hirer for one cloud resource, and it gives a proposal: the plan of the resource together with the verdict of the Policy Desk on that
// plan. The hirer approves the document as a whole, and the job `execute` provisions it. The steps, in this order. A step that fails ends the job with the result `failed` and the code of the step.
//
//   1. request       The request and the tenant are read. A request that is not one is refused (`bad_shape`): no step starts.
//   2. authority     The delegation names this agent as its delegate (`checkAuthority` of the kit). A delegation of another agent is refused (`delegation_not_mine`).
//   3. key           The delegation key of this agent that the delegation names.                                     `delegation_not_found`, `delegation_key_unknown`
//   4. catalogue     The catalogue and the quotas of the developer portal, read through the subagent `catalog-reader`.  the code of the read
//   5. route         ONE model decision: the specialist, the template, the size and the environment. No code overrides the model. The answer must name a template of the catalogue and a size of that
//                    template (`route_not_in_catalogue`), and the specialist of the class of that template (`route_specialist_mismatch`): any other answer ends the job.
//   6. plan          The plan, as `parsePlan` of the kit wants it. The class is the class of the template, and the cost class is the cost class of the size in the catalogue: never a word of the model.
//   7. plan check    The hire of the Policy Desk from the vault of the delegation. The second model decision, `accept_verdict`, is inside the hire. A verdict that is not accepted
//                    (`verdict_not_accepted`), a verdict for another plan (`verdict_wrong_plan`) and every other end of the hire that is not an accepted verdict end the job.
//   8. verdict       A verdict `deny` ends the job (`verdict_denied`): the Policy Desk was paid for its answer, and the answer is no.
//   9. proposal      The document (`buildCloudPlanDocument` of the kit made it from the plan and the delivery of the hire), a new salt, and the digest.
//
// This version has no dispute path: a verdict that the agent does not accept is the end of the job, and no challenge is filed.
//
// The result holds what the job paid for, also when it failed: each model decision in `decisions`, the accepted hire of the Policy Desk in `sub_jobs`, and the record of that hire in `plan_check`.
//
// Time. Every wait of the job is bounded by the deadline: `PROPOSE_DEADLINE_MS` after the arrival of the job. A step starts only when the deadline leaves the time of the steps after it. A caller that hangs
// up stops the job before its next step: no step starts after that, and what the job paid for stays in the result.
import { within } from '@vsa/usecase-kit/access';
import { checkAuthority } from '@vsa/usecase-kit/buyer';
import { ENVIRONMENTS, checkVerdictForPlan, parseCloudPlanDocument, parsePlan, parsePortalCatalogue, parseProvisioningRequest, parseVerdictText, planSha256 } from '@vsa/usecase-kit/cloud';
import type { CloudPlan, Environment, PortalCatalogue, ProvisioningRequest, ResourceClass } from '@vsa/usecase-kit/cloud';
import { ERROR_STATUS, canonicalJson, isPlainObject, parseJsonValue } from '@vsa/usecase-kit/protocol';
import type { Decision, DelegationId, JsonValue, SubJob, TenantId } from '@vsa/usecase-kit/protocol';
import type { PlanCheckRecord, ProposeDeps, ProposeRequest } from './ports.ts';
import { failedProvisioning, proposedProvisioning } from './result.ts';
import type { Held, ProvisioningFailed, ProvisioningResult } from './result.ts';

/**
 * The job deadline of the Provisioning Agent: the time from the arrival of a job to the end of every wait of `propose`, in milliseconds. It is the one source of that number: the service takes its job
 * deadline from it, and the window of the manifest is this value plus 180,000 ms. It holds the read of the catalogue (720,000 ms at most), `ROUTE_RESERVE_MS`, `PLAN_CHECK_KEEP_MS` and 120,000 ms to spare.
 */
export const PROPOSE_DEADLINE_MS = 2_400_000;

/** The time that the job keeps for the decision `route`, in milliseconds: one model hire. */
export const ROUTE_RESERVE_MS = 300_000;

/**
 * The time that the job keeps for the plan check, in milliseconds. It is `PLAN_CHECK_RESERVE_MS` of the check folder (the work of the desk, the buffer of `deliver_by`, and the window of the Accept): the
 * plan check itself starts only with that time left, and a test holds the two numbers together.
 */
export const PLAN_CHECK_KEEP_MS = 1_260_000;

/** The rule of the tenant, for the refusal of a request whose tenant makes no plan. */
export const TENANT_RULE = 'request.tenant must be 1 to 48 characters: lower-case letters, digits and hyphens, and it starts with a letter or a digit';

/** The specialist of each resource class, as the decision `route` names it. */
const SPECIALIST_OF: Readonly<Record<ResourceClass, string>> = { compute: 'compute-provisioner', database: 'database-provisioner' };

/** The codes that the job gives itself. The read of the catalogue and the plan check add their own codes. */
const OWN_FAILURES = [
  'ledger_unavailable', 'delegation_not_found', 'delegation_key_unknown', 'catalogue_invalid', 'route_invalid', 'route_not_in_catalogue', 'route_specialist_mismatch', 'bad_document',
  'decision_mismatch', 'verdict_wrong_plan', 'verdict_denied', 'deadline', 'aborted', 'internal',
] as const;

/** The codes that `runPropose` gives itself for a failed job. */
export const PROPOSE_FAILURES: readonly string[] = Object.freeze([...OWN_FAILURES]);

/** A request that the job refuses before it does anything. The service answers with the status of the code. */
export class ProposeRefusal extends Error {
  readonly code: 'delegation_not_mine' | 'bad_shape';
  readonly status: number;

  constructor(code: 'delegation_not_mine' | 'bad_shape', message: string) {
    super(message);
    this.name = 'ProposeRefusal';
    this.code = code;
    this.status = ERROR_STATUS[code];
  }
}

type Attempt<T> = { readonly state: 'value'; readonly value: T } | { readonly state: 'threw' } | { readonly state: 'timed_out' };

/** A copy that the job owns, or null for a value that cannot be copied. */
function copyOf<T>(value: T): { readonly copy: T } | null {
  try {
    return { copy: structuredClone(value) };
  } catch {
    return null;
  }
}

/** The state of one job: what it read of the request, its deadline, and what it holds for its result. */
class Job<K> {
  readonly deps: ProposeDeps<K>;
  readonly asked: ProvisioningRequest;
  readonly tenant: TenantId;
  readonly delegation: DelegationId;
  readonly deadline: number;
  readonly signal: AbortSignal | undefined;
  readonly decisions: Decision[] = [];
  readonly subJobs: SubJob[] = [];
  planCheck: PlanCheckRecord | null = null;

  constructor(deps: ProposeDeps<K>, request: ProposeRequest, arrivedAt: number, signal: AbortSignal | undefined) {
    const asked = parseProvisioningRequest(request.request, 'request.request');
    if (!asked.ok) throw new ProposeRefusal('bad_shape', asked.detail);
    // A plan with stand-in labels shows whether the tenant and the identifier of the request can stand in a plan at all.
    const trial = parsePlan({ tenant: request.tenant, request_id: asked.value.request_id, template: 'template', class: 'compute', size: 'size', environment: 'dev', cost_class: 'low' });
    if (!trial.ok) throw new ProposeRefusal('bad_shape', TENANT_RULE);
    this.deps = deps;
    this.asked = asked.value;
    this.tenant = request.tenant;
    this.delegation = request.authority.delegation;
    this.deadline = arrivedAt + PROPOSE_DEADLINE_MS;
    this.signal = signal;
  }

  held(): Held {
    return { decisions: this.decisions, sub_jobs: this.subJobs, plan_check: this.planCheck };
  }

  note(line: string): void {
    try {
      this.deps.log(line);
    } catch {
      // The line is lost, and the job goes on.
    }
  }

  failed(step: string, code: unknown): ProvisioningFailed {
    const result = failedProvisioning(this.held(), code);
    this.note(`propose stopped at ${step}: ${result.reason}`);
    return result;
  }

  lost(step: string, answer: Attempt<unknown>, threw: string): ProvisioningFailed {
    return this.failed(step, answer.state === 'timed_out' ? 'deadline' : threw);
  }

  /** The milliseconds to the deadline, or 0 when the clock gives no time. */
  left(): number {
    let now: unknown;
    try {
      now = this.deps.clock.now();
    } catch {
      return 0;
    }
    if (typeof now !== 'number' || !Number.isFinite(now)) return 0;
    const left = Math.floor(Math.min(this.deadline - now, PROPOSE_DEADLINE_MS));
    return left >= 1 ? left : 0;
  }

  /** The failed result when no step may start: the caller hung up, or the deadline leaves less than `needMs`. Else null. */
  stopped(step: string, needMs = 1): ProvisioningFailed | null {
    if (this.signal?.aborted === true) return this.failed(step, 'aborted');
    return this.left() >= needMs ? null : this.failed(step, 'deadline');
  }

  /** One call of a port, bounded by the deadline. A port that throws and a port that does not answer in time are states, and never a throw of the job. */
  async attempt<T>(call: () => Promise<T>): Promise<Attempt<T>> {
    const left = this.left();
    if (left < 1) return { state: 'timed_out' };
    try {
      const bounded = await within(this.deps.clock, left, () => call());
      return bounded.timedOut ? { state: 'timed_out' } : { state: 'value', value: bounded.value };
    } catch {
      return { state: 'threw' };
    }
  }
}

/** True for the record of a decision: it has a name, the reasoning, and the inference with its sub-job. */
function isDecision(value: unknown): value is Decision {
  if (typeof value !== 'object' || value === null) return false;
  const inference: unknown = Reflect.get(value, 'inference');
  if (typeof inference !== 'object' || inference === null) return false;
  const subJob: unknown = Reflect.get(inference, 'sub_job');
  return typeof Reflect.get(value, 'name') === 'string' && typeof Reflect.get(value, 'reasoning') === 'string' && typeof subJob === 'object' && subJob !== null;
}

/**
 * Holds the choice that a port typed to the choice that the record of the decision holds. The job acts on the recorded choice only: a port that gives another choice than the record is `decision_mismatch`,
 * because the result would show one choice and the job would have acted on another.
 */
function checkedChoice(typed: unknown, recorded: unknown): { readonly ok: true; readonly value: JsonValue } | { readonly ok: false; readonly code: 'bad_document' | 'decision_mismatch' } {
  const typedCopy = parseJsonValue(typed, 'choice');
  const recordedCopy = parseJsonValue(recorded, 'decision.choice');
  if (!typedCopy.ok || !recordedCopy.ok) return { ok: false, code: 'bad_document' };
  const typedText = canonicalJson(typedCopy.value, 'choice');
  const recordedText = canonicalJson(recordedCopy.value, 'decision.choice');
  if (typedText.ok !== true || recordedText.ok !== true) return { ok: false, code: 'bad_document' };
  return typedText.value === recordedText.value ? { ok: true, value: recordedCopy.value } : { ok: false, code: 'decision_mismatch' };
}

/**
 * The plan that the choice of the model names. The template must be a template of the catalogue and the size a size of that template: the job does not correct a name. The class and the cost class come from
 * the catalogue. The specialist must be the one of the class of the template: the job sends a plan of each class to the specialist of that class, and it does not correct the model either.
 */
function planOf(job: { readonly tenant: TenantId; readonly asked: ProvisioningRequest }, catalogue: PortalCatalogue, chosen: JsonValue): { readonly ok: true; readonly plan: CloudPlan } | { readonly ok: false; readonly code: string } {
  if (!isPlainObject(chosen)) return { ok: false, code: 'route_invalid' };
  const { specialist, template: templateName, size: sizeName, environment } = chosen;
  if (typeof specialist !== 'string' || typeof templateName !== 'string' || typeof sizeName !== 'string') return { ok: false, code: 'route_invalid' };
  if (!(ENVIRONMENTS as readonly unknown[]).includes(environment)) return { ok: false, code: 'route_invalid' };
  const template = catalogue.templates.find((entry) => entry.template === templateName);
  if (template === undefined) return { ok: false, code: 'route_not_in_catalogue' };
  const size = template.sizes.find((entry) => entry.size === sizeName);
  if (size === undefined) return { ok: false, code: 'route_not_in_catalogue' };
  if (specialist !== SPECIALIST_OF[template.class]) return { ok: false, code: 'route_specialist_mismatch' };
  const plan = parsePlan({
    tenant: job.tenant, request_id: job.asked.request_id, template: template.template, class: template.class, size: size.size, environment: environment as Environment, cost_class: size.cost_class,
  });
  return plan.ok ? { ok: true, plan: plan.value } : { ok: false, code: 'bad_document' };
}

async function steps<K>(job: Job<K>): Promise<ProvisioningResult> {
  const { deps, signal } = job;

  // 2. The authority.
  const beforeAuthority = job.stopped('authority');
  if (beforeAuthority !== null) return beforeAuthority;
  const authority = await job.attempt(() => checkAuthority(deps.reads, deps.agent.did, job.delegation));
  if (authority.state !== 'value') return job.lost('authority', authority, 'internal');
  const checked = authority.value;
  if (checked.ok !== true) {
    if (checked.code === 'ledger_unavailable') return job.failed('authority', 'ledger_unavailable');
    job.note(`propose refused at authority: ${checked.code}`);
    throw new ProposeRefusal(checked.code, checked.detail);
  }

  // 3. The delegation key.
  const beforeKey = job.stopped('delegation_key');
  if (beforeKey !== null) return beforeKey;
  const keyHash = await job.attempt(() => deps.delegateKeyOf(job.delegation));
  if (keyHash.state !== 'value') return job.lost('delegation_key', keyHash, 'ledger_unavailable');
  if (keyHash.value === null) return job.failed('delegation_key', 'delegation_not_found');
  let key: K | null;
  try {
    key = typeof keyHash.value === 'string' ? deps.delegationKeys.find(keyHash.value) : null;
  } catch {
    return job.failed('delegation_key', 'internal');
  }
  if (key === null || key === undefined) return job.failed('delegation_key', 'delegation_key_unknown');
  const held: K = key;

  // 4. The catalogue. The read keeps the time of the steps after it.
  const beforeCatalogue = job.stopped('catalogue', ROUTE_RESERVE_MS + PLAN_CHECK_KEEP_MS + 1);
  if (beforeCatalogue !== null) return beforeCatalogue;
  const read = await job.attempt(() => deps.catalogue({ tenant: job.tenant, delegation: job.delegation, deadline_ms: job.deadline - ROUTE_RESERVE_MS - PLAN_CHECK_KEEP_MS }, held, signal));
  if (read.state !== 'value') return job.lost('catalogue', read, 'internal');
  const answer = read.value;
  if (typeof answer !== 'object' || answer === null) return job.failed('catalogue', 'internal');
  if (answer.ok !== true) return job.failed('catalogue', answer.code);
  const parsed = parsePortalCatalogue(answer.value);
  if (!parsed.ok) return job.failed('catalogue', 'catalogue_invalid');
  const catalogue = parsed.value;

  // 5. The decision `route`.
  const beforeRoute = job.stopped('route', ROUTE_RESERVE_MS + PLAN_CHECK_KEEP_MS);
  if (beforeRoute !== null) return beforeRoute;
  const routed = await job.attempt(() => deps.route({ text: job.asked.text, catalogue: structuredClone(catalogue) }));
  if (routed.state !== 'value') return job.lost('route', routed, 'internal');
  const route = routed.value;
  if (typeof route !== 'object' || route === null) return job.failed('route', 'internal');
  if (route.ok !== true) return job.failed('route', route.code);
  const given: unknown = route.decision;
  if (!isDecision(given)) return job.failed('route', 'internal');
  const kept = copyOf(given);
  if (kept === null) return job.failed('route', 'internal');
  const at = job.decisions.push(kept.copy) - 1;
  const recorded = checkedChoice(route.choice, kept.copy.choice);
  if (!recorded.ok) return job.failed('route', recorded.code);
  job.decisions[at] = { ...kept.copy, choice: recorded.value };

  // 6. The plan.
  const planned = planOf(job, catalogue, recorded.value);
  if (!planned.ok) return job.failed('route', planned.code);
  const { plan } = planned;
  const planHash = planSha256(plan);
  if (!planHash.ok) return job.failed('plan', 'bad_document');
  job.note(`propose: the plan is ${plan.template}, ${plan.size}, ${plan.environment}, of the class ${plan.class} and the cost class ${plan.cost_class}`);

  // 7. The plan check.
  const beforeCheck = job.stopped('plan_check', PLAN_CHECK_KEEP_MS);
  if (beforeCheck !== null) return beforeCheck;
  const hired = await job.attempt(() => deps.planCheck({ plan: structuredClone(plan), sender: deps.agent.did, delegation: job.delegation, deadline_ms: job.deadline }, held, signal));
  if (hired.state !== 'value') return job.lost('plan_check', hired, 'internal');
  const owned = copyOf(hired.value);
  if (owned === null || typeof owned.copy !== 'object' || owned.copy === null) return job.failed('plan_check', 'internal');
  const outcome = owned.copy;
  job.planCheck = outcome.record ?? null;
  if (outcome.decision !== null && outcome.decision !== undefined) {
    if (!isDecision(outcome.decision)) return job.failed('plan_check', 'internal');
    job.decisions.push(outcome.decision);
  }
  if (outcome.kind !== 'accepted') return job.failed('plan_check', outcome.kind === 'failed' ? outcome.code : 'internal');
  if (typeof outcome.sub_job !== 'object' || outcome.sub_job === null || job.planCheck === null) return job.failed('plan_check', 'internal');
  job.subJobs.push(outcome.sub_job);

  // 8. The verdict. The job reads it from the document that it is about to propose, and not from a second member of the answer of the port.
  const document = parseCloudPlanDocument(outcome.document);
  if (!document.ok) return job.failed('verdict', 'bad_document');
  const documentPlan = planSha256(document.value.plan);
  if (!documentPlan.ok || documentPlan.value !== planHash.value) return job.failed('verdict', 'bad_document');
  const verdict = parseVerdictText(document.value.verdict_record.result);
  if (!verdict.ok || !checkVerdictForPlan(verdict.value, plan).ok) return job.failed('verdict', 'verdict_wrong_plan');
  if (verdict.value.verdict === 'deny') return job.failed('verdict', 'verdict_denied');

  // 9. The proposal.
  const result = proposedProvisioning(document.value, job.held());
  if (result.outcome !== 'proposed') job.note(`propose stopped at result: ${result.reason}`);
  else job.note(`propose: the proposal holds the verdict ${verdict.value.verdict}`);
  return result;
}

/**
 * Runs the job `propose` (see the head of this file). `arrivedAt` is the time that the job arrived, by the clock of the deps, and the deadline of every wait is `PROPOSE_DEADLINE_MS` after it. `signal`
 * aborts when the caller hangs up. It throws a `ProposeRefusal` for a request that is not one and for a delegation of another agent, before anything is read through a subagent or paid. Every other end is
 * a result: `proposed` with the document, the salt and the digest, or `failed` with a code. An error that no step names is the result `failed` with `internal`, with what the job held.
 */
export async function runPropose<K>(deps: ProposeDeps<K>, request: ProposeRequest, arrivedAt: number, signal?: AbortSignal): Promise<ProvisioningResult> {
  const job = new Job(deps, request, arrivedAt, signal);
  try {
    return await steps(job);
  } catch (error) {
    if (error instanceof ProposeRefusal) throw error;
    return job.failed('an unexpected error', 'internal');
  }
}
