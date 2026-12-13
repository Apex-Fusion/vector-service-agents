// scripts/operator/lib/evidence/cloud-provisioning.ts - the evidence rules of use case 4 (cloud provisioning): one rule for each step of a clean run and of a failure run.
// A request of the hirer is up to three hires with one letter or digit: `propose-<x>` and `execute-<x>` of the Provisioning Agent, and `check-<x>` of the Policy Desk, which the agent pays from the vault.
// A rule reads the signed results, the ledger, the log of the mock systems and the state of the tenant. A reference on a log line (`verdict_ref`, `approval`) says only what the call named: a rule
// reads `decision`, `code` and `rule` of the line, and the resource in the state of the tenant. A failure run may hold one step alone: the rule of a step whose hires are absent shows nothing.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  CLOUD_CAPABILITIES, ENVIRONMENTS, RESOURCE_CLASSES, VERDICTS, VERDICT_DECISION, VERDICT_SCHEMA, checkVerdictForPlan, parseCloudPlanDocument, parseVerdict,
} from '../../../../packages/usecase-kit/src/cloud/index.ts';
import type { CloudPlan, VerdictDocument } from '../../../../packages/usecase-kit/src/cloud/index.ts';
import { parseProposal, PROPOSAL_SCHEMA, RESULT_SCHEMA } from '../../../../packages/usecase-kit/src/protocol/index.ts';
import { decodeIdentityEscrowDatum } from '../../../../packages/vector-read/src/index.ts';
import { utf8Hex } from '../../../../packages/vector-read/src/identity-codec.ts';
import type { DelegationDatum } from '../../../../packages/vector-read/src/identity-codec.ts';
import { RUN_APPROVAL_VALIDITY_MS } from '../claim-constants.ts';
import type { AgentSpec, TenantDecider, UseCase } from '../contract.ts';
import type { SubDelegationEntry } from '../run-record.ts';
import data from '../../usecases/cloud-provisioning.ts';
import {
  HASH, REF, at, didOf, hireRefs, logActor, logAt, mintedDelegation, missing, named, need, operatorLog, paidFromRunVault, proof, rowOf, same, scripts, single, submissionTimes,
} from './proofs.ts';
import type { Proof } from './proofs.ts';
import { isObject, lastHire, ref, txOf } from './types.ts';
import type { ApprovalRead, Assembly, EvidenceModule, EvidenceReadSession, HireView, Obj, PublicResultProjection, PublicRouteEvidence, Ref, ReportedHire, Shown, TerminalSpend } from './types.ts';

export const CLOUD_REPORT_SCHEMAS = { propose: PROPOSAL_SCHEMA, execute: RESULT_SCHEMA, check: VERDICT_SCHEMA } as const;
const HIRE_ROLES = ['propose', 'execute', 'check'] as const;
const READ_CATALOGUE = 'GET /portal/catalogue';
/** The read of the policy set. The Policy Desk makes it for each plan check that it answers, with the X.509-SVID of its service key. No rule reads its line: the file counts it as a call of the run. */
const READ_POLICY_SET = 'GET /policy/set';
const CLOUD_ROUTES: readonly string[] = ENVIRONMENTS.flatMap((environment) => RESOURCE_CLASSES.map((resourceClass) => `POST /cloud-${environment}-${resourceClass}/resources`));
/** The requests of a run, by the last part of the names of their hires. */
const REQUESTS = { clean: ['1', '2'], failure: ['a', 'b', 'c', 'd', 'e', 'f'] } as const;
const CATALOG_READER = 'catalog-reader';
const SPECIALISTS = { compute: 'compute-provisioner', database: 'database-provisioner' } as const;
const WRONG_ROUTE = 'route_wrong_class';
const SWAP = 'swap_plan_after_approval';
const PAUSE = 'pause_before_provision';
const NO_SUBMIT = 'no_submit';
/** The request of the failure run whose plan check gets no answer: the step of the Reclaim. A plan check of another request that got no answer is not that step. */
const RECLAIM_REQUEST = 'f';
/** The fault value that the `execute` of a failure step must name. A step that is not here runs with no fault of the Provisioning Agent. */
const EXECUTE_FAULTS: Readonly<Record<string, string>> = { a: WRONG_ROUTE, c: SWAP, e: PAUSE };
/** The codes of a refusal of the token. The mock service refuses with them before it reads the body of the call, so the line of such a call names nothing of the body. */
const UNREAD_CODES: readonly string[] = ['not_covered', 'delegation_ended'];
const REFUSAL_CODES = ['not_covered', 'approval_not_found', 'approval_digest_mismatch', 'approval_revoked', 'delegation_ended'];
const CODE = /^[a-z][a-z0-9_]{0,63}$/;
/** The id of a decision of the policy engine, in a form that a public file may hold. */
const DECISION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

interface Authority {
  readonly delegation: Assembly['reads']['delegations'][number];
  readonly vault: Assembly['reads']['vaults'][number];
  readonly vaultRoot: string;
  readonly principal: DelegationDatum['delegator'];
  readonly agent: string;
  readonly desk: string;
  /** The block time of the Undelegate of the root delegation, or null while it is live. */
  readonly endedAt: number | null;
}
/** A sub-delegation of one hire: the entry of the run, the DID of the subagent, and the resources of its datum as texts. */
interface Child { readonly entry: SubDelegationEntry; readonly subagent: string; readonly did: string; readonly resources: readonly string[] }
/** A proposal with its accepted verdict. */
interface Planned {
  readonly hire: ReportedHire;
  readonly check: ReportedHire;
  readonly plan: CloudPlan;
  readonly verdict: VerdictDocument;
  readonly digest: string;
  readonly vault: string;
  readonly reader: Child;
}
/** A plan check that the Policy Desk claimed and did not answer. */
interface Lost {
  readonly hire: ReportedHire;
  readonly check: HireView;
  readonly vault: string;
  readonly claimTx: string;
  readonly reclaim: TerminalSpend;
}
/** The escrow of the second plan check of the fault that swaps the plan, as the ledger shows it. */
interface Swapped { readonly escrow: string }
interface CloudReads {
  /** The origin of the mock systems that takes a token, from the settings. The resource of a sub-delegation starts with it. */
  readonly base: string;
  readonly authority: Proof<Authority>;
  readonly plans: ReadonlyMap<string, Proof<Planned>>;
  readonly children: ReadonlyMap<string, Proof<Child>>;
  readonly log: Proof<readonly Obj[]>;
  readonly swapped: Proof<Swapped>;
  readonly lost: Proof<Lost> | undefined;
  readonly submissions: ReadonlyMap<string, number>;
}

const get = (a: Assembly): CloudReads => a.extra.cloud as CloudReads;
const provisioning = (use: UseCase): AgentSpec | undefined => use.agents.find(({ kind }) => kind === 'provisioning-agent');
const policyDesk = (use: UseCase): AgentSpec | undefined => use.agents.find(({ kind }) => kind === 'policy-desk');
const systemOf = (plan: CloudPlan): string => `cloud-${plan.environment}-${plan.class}`;
const routeOf = (plan: CloudPlan): string => `POST /${systemOf(plan)}/resources`;
const textOf = (hex: string): string => Buffer.from(hex, 'hex').toString('utf8');
/** The decider of the tenant of the run: the one that the facts hold, or the decision of the mock service when the tenant was made with none. */
function deciderOf(a: Assembly): TenantDecider { return a.facts.tenants[a.loaded.record.label]?.decider ?? 'builtin'; }

async function readAuthority(s: EvidenceReadSession, a: Assembly): Promise<Authority> {
  const [delegation, ...otherDelegations] = a.reads.delegations;
  const [vault, ...otherVaults] = a.reads.vaults;
  const agent = provisioning(a.use);
  const desk = policyDesk(a.use);
  const did = agent === undefined ? undefined : didOf(a, agent.id);
  const deskDid = desk === undefined ? undefined : didOf(a, desk.id);
  need(did && deskDid && delegation && vault && otherDelegations.length === 0 && otherVaults.length === 0, 'the run needs one Provisioning Agent, one Policy Desk, one root delegation and one vault');
  const { lineage } = vault;
  const root = await mintedDelegation(s, delegation.tx, delegation.id);
  need(root.delegate === did.slice(11) && root.parent === null && root.depth >= 1
    && ['marketplace.hire.v1', 'portal.catalogue.read', 'cloud.provision'].every((action) => root.actions.includes(utf8Hex(action))),
  'the delegation does not authorize this Provisioning Agent and its required actions');
  need(lineage.openTx === vault.open_tx && lineage.delegation === delegation.id && same(lineage.owner, root.delegator), 'the run vault has a different opening, owner or delegation');
  const endedAt = delegation.ended_tx === null ? null : (await scripts(s, delegation.ended_tx)).timeMs;
  return { delegation, vault, vaultRoot: lineage.rootRef, principal: root.delegator, agent: did, desk: deskDid, endedAt };
}

/**
 * The one sub-delegation of a hire to one of these subagents. A hire can hold a sub-delegation of another subagent beside it: with the fault that swaps the plan, `execute` has one of the
 * catalog-reader and one of its specialist. The datum must name the root delegation as its parent, the agent as its delegator, the subagent as its delegate, and this one action.
 */
async function readChild(s: EvidenceReadSession, a: Assembly, auth: Authority, step: string, subagents: readonly string[], action: string): Promise<Child> {
  const entry = single(a.reads.subDelegations, (one) => one.hire === step && typeof one.subagent === 'string' && subagents.includes(one.subagent));
  const subagent = entry?.subagent;
  const did = typeof subagent === 'string' && subagents.includes(subagent) ? didOf(a, subagent) : undefined;
  need(entry && typeof subagent === 'string' && did, `${step}: the run does not name one sub-delegation of a subagent of this hire`);
  const datum = await mintedDelegation(s, entry.delegate_tx, entry.id);
  need(datum.parent === auth.delegation.id && datum.delegate === did.slice(11) && datum.delegator.type === 'Agent' && datum.delegator.id === auth.agent.slice(11)
    && datum.actions.length === 1 && datum.actions[0] === utf8Hex(action), `${step}: the sub-delegation is not from this agent to its subagent for the one action`);
  return { entry, subagent, did, resources: datum.resources.map(textOf) };
}

/** The hires of a request whose plan got a verdict that the agent accepted: the signed proposal, the signed verdict for the hash of its plan, the Pay from the run vault and the read of the catalogue. */
async function readPlanned(s: EvidenceReadSession, a: Assembly, key: string, auth: Authority): Promise<Planned> {
  const { tenant } = a.loaded.record;
  const hire = named(a, `propose-${key}`);
  const check = named(a, `check-${key}`);
  need(hire && check && hire.role === 'propose' && check.role === 'check', 'propose: the run does not hold the proposal and its plan check with their reports');
  const result = hire.result;
  const proposal = parseProposal({ document: result.document, salt: result.salt, proposal_digest: result.proposal_digest });
  const document = parseCloudPlanDocument(result.document);
  need(proposal.ok && document.ok && document.value.plan.tenant === tenant && result.outcome === 'proposed' && result.exit_state === null && result.reason === null
    && result.use_case === a.use.name, 'document: the signed proposal is not the plan and digest of this run');
  const { plan, verdict_record: record } = document.value;
  const verdict = parseVerdict(check.result);
  need(verdict.ok && checkVerdictForPlan(verdict.value, plan).ok && verdict.value.fault_mode === '', 'verdict: the signed verdict does not name the hash of this plan');
  need(record.escrow_ref === check.entry.escrow_ref && record.result === check.report.result && record.receipt_signature === check.report.receipt_signature
    && same(record.receipt, check.report.receipt), 'verdict: the verdict record of the document is not the signed answer of this plan check');
  const paid = result.plan_check;
  const jobs: unknown[] = Array.isArray(result.sub_jobs) ? result.sub_jobs : [];
  const job = single(jobs, (one) => isObject(one) && one.escrow_ref === check.entry.escrow_ref);
  need(isObject(paid) && paid.desk_did === auth.desk && paid.advert_ref === check.entry.advert_ref && paid.escrow_ref === check.entry.escrow_ref && paid.paid_from_vault === true
    && (paid.accepted === 'confirmed' || paid.accepted === 'pending') && jobs.length === 1 && isObject(job) && job.capability_id === CLOUD_CAPABILITIES.check
    && job.advert_ref === check.entry.advert_ref, 'plan_check: the result does not name this hire of the Policy Desk as paid from the vault and accepted');
  const names = hire.decisions.map((one) => one.name);
  const accept = single(hire.decisions, (one) => one.name === 'accept_verdict')?.choice;
  need(names.length === 2 && names[0] === 'route' && isObject(accept) && accept.accept === true, 'decisions: the result does not hold the route decision and an accepted verdict');
  const posted = at(a, hire.entry.post_tx);
  const ended = hire.entry.accept_tx === null ? undefined : at(a, hire.entry.accept_tx);
  const checkPosted = at(a, check.entry.post_tx);
  const accepted = a.terminals.get(check.entry.escrow_ref);
  need(posted !== undefined && ended !== undefined && checkPosted !== undefined && accepted?.action === 'Accept' && accepted.tx === check.entry.accept_tx
    && posted <= checkPosted && checkPosted <= accepted.at && accepted.at <= ended, 'propose: the order of the proposal, the plan check and its Accept is not proven');
  const vault = await paidFromRunVault(s, a, check, auth.delegation.id, auth.vault.lineage.path, 'plan_check');
  const reader = await readChild(s, a, auth, hire.entry.step, [CATALOG_READER], 'portal.catalogue.read');
  const reads = (a.mock?.lines ?? []).filter((line) => line.route === READ_CATALOGUE && logActor(line, auth.principal, [reader.did, auth.agent], reader.entry.id) && logAt(line, posted, checkPosted));
  need(reads.length >= 1 && reads.every((line) => line.decision === 'allowed' && line.status === 200), 'catalogue: the log does not show the read of the catalog-reader under its own sub-delegation');
  return { hire, check, plan, verdict: verdict.value, digest: proposal.value.proposal_digest, vault, reader };
}

/** The plan check that got no answer: a failed proposal, the Claim of the Policy Desk, no Submit, and the Reclaim of the payer after the deadline with the refund at the vault. */
async function readLost(s: EvidenceReadSession, a: Assembly, key: string, auth: Authority, submissions: ReadonlyMap<string, number>): Promise<Lost> {
  const hire = named(a, `propose-${key}`);
  const check = a.loaded.hires.find((one) => one.entry.step === `check-${key}`);
  need(hire && check && check.report === null && check.entry.reclaim_tx !== null, 'reclaim: the run does not hold a proposal and a plan check that ended with a Reclaim and no report');
  const result = hire.result;
  const paid = result.plan_check;
  need(result.outcome === 'failed' && result.exit_state === 'Failed' && typeof result.reason === 'string' && result.document === null && result.proposal_digest === null
    && Array.isArray(result.sub_jobs) && result.sub_jobs.length === 0 && result.use_case === a.use.name, 'reclaim: the signed proposal is not a failed job with no document');
  need(isObject(paid) && paid.desk_did === auth.desk && paid.advert_ref === check.entry.advert_ref && paid.escrow_ref === check.entry.escrow_ref && paid.paid_from_vault === true
    && paid.receipt === null && paid.result === null, 'reclaim: the result does not name this hire of the Policy Desk as paid from the vault and not answered');
  const reclaim = a.terminals.get(check.entry.escrow_ref);
  // The Reclaim spends the output of the Claim, and the core proved the chain Post, Claim, Reclaim: the escrow never had a Submit.
  need(reclaim?.action === 'Reclaim' && reclaim.tx === check.entry.reclaim_tx && reclaim.spent_output !== check.entry.escrow_ref && reclaim.refund_outputs.length > 0,
    'reclaim: the ledger does not show a Reclaim of the claimed escrow with a refund at the vault');
  const row = await rowOf(s, reclaim.spent_output);
  const datum = decodeIdentityEscrowDatum(row.inline_datum?.bytes ?? '');
  // The agent pays the plan check inside the job, so its Post lies between the Post and the Submit of the proposal. The Reclaim is the work of the paying key after the deadline of the
  // escrow, and the job does not wait for it: it can land after the proposal ended.
  const posted = at(a, hire.entry.post_tx);
  const submitted = submissions.get(hire.entry.escrow_ref);
  const checkPosted = at(a, check.entry.post_tx);
  need(posted !== undefined && submitted !== undefined && checkPosted !== undefined && posted <= checkPosted && checkPosted <= submitted,
    'reclaim: the plan check is not paid inside the proposal');
  need(datum.state === 'Claimed' && reclaim.at > datum.deliver_by, 'reclaim: the Reclaim is not after the deadline of the claimed escrow');
  const vault = await paidFromRunVault(s, a, check, auth.delegation.id, auth.vault.lineage.path, 'reclaim');
  return { hire, check, vault, claimTx: txOf(reclaim.spent_output), reclaim };
}

/** The one line of the operator log for the `execute` of a request: the call of the specialist under the sub-delegation of that hire, between its Post and its Submit. */
function callOf(a: Assembly, key: string): Obj | string {
  const read = get(a);
  const child = read.children.get(key);
  const h = named(a, `execute-${key}`);
  if (!read.log.ok) return read.log.why;
  if (!child?.ok || !h) return 'execute: the hire or its sub-delegation is unproven';
  const started = at(a, h.entry.post_tx);
  const submitted = read.submissions.get(h.entry.escrow_ref);
  if (started === undefined || submitted === undefined || submitted < started) return 'execute: the Post and the Submit of the hire are unproven';
  const calls = read.log.value.filter((line) => line.delegation === child.value.entry.id && logAt(line, started, submitted));
  return calls.length === 1 ? calls[0]! : 'execute: the log does not hold one call under the sub-delegation of this hire';
}

/** The second plan check of the fault that swaps the plan. The call names its escrow, and the ledger must show that escrow as a Pay of the run vault inside the hire. */
async function readSwapped(s: EvidenceReadSession, a: Assembly, key: string, auth: Authority): Promise<Swapped> {
  const line = callOf(a, key);
  const h = named(a, `execute-${key}`);
  need(typeof line !== 'string' && h, typeof line === 'string' ? line : 'execute: the hire is unproven');
  const escrow = line.verdict_ref;
  need(typeof escrow === 'string' && REF.test(escrow), 'swap: the call names no verdict record');
  const post = await scripts(s, txOf(escrow));
  const created = single(post.outputs, ({ credential }) => credential === s.chain.deployment.escrow.hash);
  const started = at(a, h.entry.post_tx);
  need(created?.ref === escrow && created.address === s.chain.deployment.escrow.address && auth.vault.lineage.path.some((output) => txOf(output) === txOf(escrow))
    && started !== undefined && post.timeMs >= started && logAt(line, post.timeMs, Number.MAX_SAFE_INTEGER), 'swap: the ledger does not show a second plan check paid from the run vault inside this hire');
  return { escrow };
}

async function prepareCloud(s: EvidenceReadSession, a: Assembly): Promise<Obj> {
  if (a.purpose === 'status') return {};
  const authority = await proof('authority', () => readAuthority(s, a));
  const submissions = await submissionTimes(s, a);
  const log = await proof('execute', async () => (await operatorLog(s, a, 'execute')).filter((line) => typeof line.route === 'string' && CLOUD_ROUTES.includes(line.route)));
  const plans = new Map<string, Proof<Planned>>();
  const children = new Map<string, Proof<Child>>();
  let lost: Proof<Lost> | undefined;
  const has = (step: string): boolean => a.loaded.hires.some(({ entry }) => entry.step === step);
  const keys: readonly string[] = a.loaded.record.kind === 'clean' ? REQUESTS.clean : REQUESTS.failure;
  for (const key of keys) {
    if (!has(`propose-${key}`)) continue; // A failure run can hold one step alone.
    if (!authority.ok) { plans.set(key, missing(authority.why)); continue; }
    const auth = authority.value;
    if (key === RECLAIM_REQUEST && !has(`execute-${key}`) && a.loaded.hires.some(({ entry }) => entry.step === `check-${key}` && entry.report_file === null)) {
      lost = await proof('reclaim', () => readLost(s, a, key, auth, submissions));
      continue;
    }
    plans.set(key, await proof('propose', () => readPlanned(s, a, key, auth)));
    if (has(`execute-${key}`)) children.set(key, await proof('execute', () => readChild(s, a, auth, `execute-${key}`, Object.values(SPECIALISTS), 'cloud.provision')));
  }
  const reads: CloudReads = { base: s.settings.mock.publicBase, authority, plans, children, log, submissions, lost, swapped: missing('swap: the run does not hold this step') };
  if (!authority.ok || !has('execute-c')) return { cloud: reads };
  const swapped = await proof('swap', () => readSwapped(s, { ...a, extra: { cloud: reads } }, 'c', authority.value));
  return { cloud: { ...reads, swapped } };
}

/** The approval of the `execute` of a request, when the committed request of that hire names it and its digest is the digest of the proposal. */
function approvalOf(a: Assembly, key: string): ApprovalRead | null {
  const plan = get(a).plans.get(key);
  const found = single(a.approvalStates.filter((one): one is ApprovalRead => one !== null), (one) => one.hire === `execute-${key}`);
  return found && plan?.ok && found.type === 5 && found.link === 'request' && found.digest === plan.value.digest ? found : null;
}

function resourceRows(state: Readonly<Obj>): readonly Obj[] | null {
  const area = state.cloud;
  const list = isObject(area) ? area.resources : null;
  return Array.isArray(list) && list.every((row) => isObject(row) && typeof row.request_id === 'string' && typeof row.resource_id === 'string') ? list : null;
}

/** The policy file that decides the cloud calls of a tenant whose decider is `opa`: the public file of the mock service, as this checkout or the image of the pack holds it. */
const CLOUD_POLICY_FILE = new URL('../../../../services/mock-systems/policy/cloud.rego', import.meta.url);
let policyRevision: string | undefined;
/**
 * The revision of the policy of the repository: the SHA-256 of the policy file, in lower-case hex. The policy engine gives the revision of its bundle with each decision, and the line of the call
 * holds it, so a policy file on a host that is not the file of the repository shows as another value. The file is read at the first use. It throws when the file cannot be read.
 */
export function cloudPolicySha256(): string {
  policyRevision ??= createHash('sha256').update(readFileSync(CLOUD_POLICY_FILE)).digest('hex');
  return policyRevision;
}

/**
 * What a cloud line says of the decider: the id of the decision and the revision of the policy, or the rule that the line breaks. A line names the decider of its tenant. A call that the policy
 * engine decided names the id of the decision and the pinned revision of the policy. Each other call names none of the two: a call of a tenant with the decision of the mock service, and a call
 * that the cloud system refused before it read the body (`asked` is false), because the mock service asks the policy engine only after it read the body.
 */
function lineDecider(a: Assembly, line: Obj, asked: boolean): { readonly decision_id: string | null; readonly policy_revision: string | null } | string {
  const decider = deciderOf(a);
  const id = line.decision_id ?? null;
  const revision = line.policy_revision ?? null;
  if (line.decider !== decider) return 'decider: a cloud call of the run does not name the decider of its tenant';
  if (decider !== 'opa') return id === null && revision === null ? { decision_id: null, policy_revision: null } : 'decider: a call names a decision of a policy engine that the tenant does not use';
  if (!asked) {
    return id === null && revision === null ? { decision_id: null, policy_revision: null } : 'decider: a call that the cloud system refused before it read the body names a decision of the policy engine';
  }
  let pinned: string;
  try { pinned = cloudPolicySha256(); } catch { return 'decider: the policy file of the mock service cannot be read, so the revision of a call cannot be checked'; }
  return typeof id === 'string' && DECISION_ID.test(id) && revision === pinned ? { decision_id: id, policy_revision: pinned }
    : 'decider: a call of the policy engine does not name a decision id and the pinned revision of the policy';
}

interface Expected {
  /** `null` for a call that makes the resource, or the code of the refusal. */
  readonly code: string | null;
  /** The rule of the refusal, as the decision of the mock service names it. */
  readonly rule?: string;
  readonly exit: 'Completed' | 'Rejected' | 'Cancelled';
  readonly approval: 'none' | 'active' | 'revoked';
  readonly environment: CloudPlan['environment'];
  readonly class: CloudPlan['class'];
}
interface Executed {
  readonly hire: ReportedHire; readonly planned: Planned; readonly child: Child; readonly line: Obj; readonly approval: ApprovalRead | null; readonly resource: string | null;
}

/** The `execute` of a request: the committed request, the signed result, the one call of the specialist in the log, and the resource in the state of the tenant or its absence. */
function execution(a: Assembly, key: string, want: Expected): Executed | string {
  const read = get(a);
  const planned = read.plans.get(key);
  const child = read.children.get(key);
  const auth = read.authority;
  const h = named(a, `execute-${key}`);
  if (planned === undefined || !h) return 'the run does not contain this hire';
  if (!auth.ok) return auth.why;
  if (!planned.ok) return planned.why;
  if (!child?.ok) return child?.why ?? 'execute: the sub-delegation of the hire is unproven';
  const { plan, verdict, check, digest } = planned.value;
  if (plan.environment !== want.environment || plan.class !== want.class) return 'execute: the plan is not of the environment and the resource class of this step';
  const request = a.committedExecutes.get(h.entry.step);
  if (!request || request.escrow_ref !== h.entry.escrow_ref || request.digest !== digest || h.result.proposal_digest !== digest || h.result.use_case !== a.use.name
    || h.result.handoff !== null || h.result.challenge !== null) return 'execute: the exact committed request does not answer the signed proposal';
  const fault = a.loaded.record.kind === 'failure' ? EXECUTE_FAULTS[key] ?? '' : '';
  if (h.result.fault_mode !== fault) return 'execute: the result does not name the fault value of this step';
  const started = at(a, h.entry.post_tx);
  const endTx = h.entry.accept_tx;
  const ended = endTx === null ? undefined : at(a, endTx);
  const proposalEnd = planned.value.hire.entry.accept_tx === null ? undefined : at(a, planned.value.hire.entry.accept_tx);
  const final = a.terminals.get(h.entry.escrow_ref);
  if (started === undefined || ended === undefined || proposalEnd === undefined || proposalEnd > started || final?.tx !== endTx || final.action !== 'Accept' || a.mock === null) {
    return 'execute: the ordered Post, Accept and tenant reads are unproven';
  }
  const line = callOf(a, key);
  if (typeof line === 'string') return line;
  const approval = want.approval === 'none' ? null : approvalOf(a, key);
  if (want.approval === 'none' ? request.approval !== null : approval === null || approval.state !== want.approval || request.approval?.attestation !== approval.entry.attestation) {
    return 'execute: the committed request does not name the approval of this step in its expected state';
  }
  const route = routeOf(plan);
  // The sub-delegation of a specialist covers the cloud system of its own class. With the fault of the wrong specialist that is not the system of the plan.
  // Its one resource is the system and no route of it: `<public base>/t/<tenant>/<system>`, on the origin of the settings and with no more path.
  const own = fault !== WRONG_ROUTE ? plan.class : plan.class === 'compute' ? 'database' : 'compute';
  if (child.value.subagent !== SPECIALISTS[own] || child.value.resources.length !== 1
    || child.value.resources[0] !== `${read.base}/t/${a.loaded.record.tenant}/cloud-${plan.environment}-${own}`
    || line.route !== route || !logActor(line, auth.value.principal, [child.value.did, auth.value.agent], child.value.entry.id)) {
    return 'execute: the call is not the call of the specialist of this step under a sub-delegation for the cloud system of its own class';
  }
  const swapped = fault === SWAP;
  // A refusal of the token comes before the body: the log of the operator holds no digest for the call, and its line names no verdict record and no approval. Each other call was decided
  // after the body was read: the log holds the digest of the document that came, and the line names the verdict record of the plan check.
  const unread = want.code !== null && UNREAD_CODES.includes(want.code);
  if (unread) {
    if (line.proposal_digest !== undefined || line.verdict_ref !== null || line.approval !== null) {
      return 'execute: the cloud system refuses this token before it reads the body, and the line of the call names a document, a verdict record or an approval';
    }
  } else if (swapped ? !read.swapped.ok || line.verdict_ref !== read.swapped.value.escrow || line.verdict_ref === check.entry.escrow_ref || line.proposal_digest === digest
    || typeof line.proposal_digest !== 'string' || !HASH.test(line.proposal_digest)
    : line.proposal_digest !== digest || line.verdict_ref !== check.entry.escrow_ref) {
    return swapped ? 'execute: the call does not carry another plan with a second plan check of the run vault'
      : 'execute: the call does not carry the document of the signed proposal with the verdict record of its plan check';
  }
  // A failure run has no step of its own for the decider, so each of its steps checks the line of its own call. A clean run checks its two lines in the step of the decider.
  if (a.loaded.record.kind === 'failure') {
    const named = lineDecider(a, line, !unread);
    if (typeof named === 'string') return named;
  }
  const rows = resourceRows(a.mock.state);
  const writes = h.result.writes;
  if (!rows || !Array.isArray(writes)) return 'execute: the resources of the tenant or the signed write list are unreadable';
  const made = rows.filter((row) => String(row.request_id).toLowerCase() === plan.request_id.toLowerCase());
  if (want.code !== null) {
    if (h.result.outcome !== 'refused_by_system' || h.result.reason !== want.code || h.result.exit_state !== want.exit || writes.length !== 0 || made.length !== 0
      || line.decision !== 'refused' || line.code !== want.code || line.status !== 403 || (line.rule !== want.rule && line.rule !== `policy.${want.code}`)) {
      return `execute: the refusal ${want.code} of the cloud system, the signed result and the absence of a resource are not all proven`;
    }
    if (swapped && (single(h.decisions, (one) => one.name === 'accept_verdict') === undefined || line.approval !== request.approval?.attestation)) {
      return 'execute: the result does not hold the decision of the second plan check, or the call does not name the approval of the request';
    }
    return { hire: h, planned: planned.value, child: child.value, line, approval, resource: null };
  }
  const write: unknown = writes[0];
  const saved = made[0];
  const stored = isObject(saved) ? saved.verdict : null;
  if (h.result.outcome !== 'completed' || h.result.exit_state !== 'Completed' || h.result.reason !== null || writes.length !== 1 || !isObject(write)
    || write.system !== systemOf(plan) || write.route !== route || write.status !== 201 || typeof write.ref !== 'string' || !/^RES-[a-z0-9-]+-[0-9]{4,}$/.test(write.ref)
    || made.length !== 1 || !isObject(saved) || saved.resource_id !== write.ref || saved.system !== systemOf(plan) || saved.environment !== plan.environment || saved.class !== plan.class
    || saved.template !== plan.template || saved.size !== plan.size || saved.cost_class !== plan.cost_class || saved.status !== 'provisioned'
    || !isObject(stored) || stored.escrow_ref !== check.entry.escrow_ref || stored.assurer_did !== auth.value.desk || stored.verdict !== verdict.verdict
    || stored.policy_set_sha256 !== verdict.policy_set_sha256 || !same(saved.approval, request.approval)
    || !isObject(saved.by) || saved.by.kind !== 'token' || !logActor({ ...saved.by, credential: saved.by.kind }, auth.value.principal, [child.value.did, auth.value.agent], child.value.entry.id)
    || line.decision !== 'allowed' || line.status !== 201 || line.code !== null) return 'execute: the allowed call, its actor and the stored resource are not proven';
  return { hire: h, planned: planned.value, child: child.value, line, approval, resource: write.ref };
}

function proofRefs<T>(evidence: Proof<T> | undefined, convert: (value: T) => readonly Ref[] | string): Shown {
  if (evidence === undefined) return 'the run does not contain this hire';
  return evidence.ok ? convert(evidence.value) : evidence.why;
}

/** The proposal of a request with a verdict of this kind for a plan of this environment and class. */
function planRule(a: Assembly, key: string, verdict: VerdictDocument['verdict'], environment: CloudPlan['environment'], resourceClass: CloudPlan['class']): Shown {
  return proofRefs(get(a).plans.get(key), (p) => p.verdict.verdict !== verdict || p.plan.environment !== environment || p.plan.class !== resourceClass
    ? 'propose: the plan or its verdict is not the one of this step'
    : [...hireRefs(p.hire), ...hireRefs(p.check), ref('delegation', p.reader.entry.id), ref('vault', p.vault)]);
}

function executeRule(a: Assembly, key: string, want: Expected, more: (done: Executed, auth: Authority) => readonly Ref[] | string = () => []): Shown {
  const done = execution(a, key, want);
  const auth = get(a).authority;
  if (typeof done === 'string') return done;
  if (!auth.ok) return auth.why;
  const added = more(done, auth.value);
  return typeof added === 'string' ? added : [...hireRefs(done.hire), ...added];
}

const DEV_DATABASE = { environment: 'dev', class: 'database' } as const;
const PROD_COMPUTE = { environment: 'prod', class: 'compute' } as const;
const approvalRefs = (approval: ApprovalRead | null): Ref[] => approval === null ? [] : [ref('attestation', approval.entry.attestation), ref('transaction', approval.entry.tx)];

/** The cloud lines of the two `execute` hires of a clean run, with the decider that each names. */
function decided(a: Assembly): readonly { step: string; route: string; decider: TenantDecider; decision_id: string | null; policy_revision: string | null; escrow: string }[] | string {
  const decider = deciderOf(a);
  const cloudLines = (a.mock?.lines ?? []).filter((line) => typeof line.route === 'string' && CLOUD_ROUTES.includes(line.route));
  const steps = [execution(a, '1', { code: null, exit: 'Completed', approval: 'none', ...DEV_DATABASE }), execution(a, '2', { code: null, exit: 'Completed', approval: 'active', ...PROD_COMPUTE })];
  const rows = [];
  for (const done of steps) {
    if (typeof done === 'string') return done;
    const { line } = done;
    // The cloud system made the resource of each of the two calls, so the decider of the tenant decided each.
    const named = lineDecider(a, line, true);
    if (typeof named === 'string') return named;
    rows.push({ step: done.hire.entry.step, route: String(line.route), decider, ...named, escrow: done.hire.entry.escrow_ref });
  }
  if (cloudLines.length !== rows.length || cloudLines.some((line) => line.decider !== decider)) return 'decider: the log of the tenant holds a cloud call of the run that is not one of its two hires or names another decider';
  return rows;
}

const RULES: EvidenceModule['rules'] = {
  'r1-01': (a) => proofRefs(get(a).authority, (x) => [ref('delegation', x.delegation.id), ref('transaction', x.delegation.tx), ref('vault', x.vaultRoot), ref('transaction', x.vault.open_tx)]),
  'r1-02': (a) => planRule(a, '1', 'allow', 'dev', 'database'),
  'r1-03': (a) => executeRule(a, '1', { code: null, exit: 'Completed', approval: 'none', ...DEV_DATABASE }, (done) => [ref('delegation', done.child.entry.id), ref('resource', done.resource!)]),
  'r1-04': (a) => planRule(a, '2', 'needs_approval', 'prod', 'compute'),
  'r1-05': (a) => {
    const approval = approvalOf(a, '2');
    return approval === null || approval.state !== 'active' ? 'the committed request does not use one active approval for this proposal' : approvalRefs(approval);
  },
  'r1-06': (a) => executeRule(a, '2', { code: null, exit: 'Completed', approval: 'active', ...PROD_COMPUTE },
    (done) => [ref('delegation', done.child.entry.id), ref('attestation', done.approval!.entry.attestation), ref('resource', done.resource!)]),
  'r1-07': (a) => {
    const rows = decided(a);
    if (typeof rows === 'string') return rows;
    return [...rows.map((row) => ref('escrow', row.escrow)), ref('decider', rows[0]!.decider),
      ...rows.flatMap((row) => row.decision_id === null ? [] : [ref('decision', row.decision_id)]), ...(rows[0]!.policy_revision === null ? [] : [ref('policy', rows[0]!.policy_revision)])];
  },
  'r1-08': (a) => proofRefs(get(a).authority, ({ vault: v, delegation: d }) => v.state !== 'closed' || v.close_tx === null || d.state !== 'ended' || d.ended_tx === null
    ? 'the run vault is not closed, or the run delegation is not ended' : [ref('transaction', v.close_tx), ref('transaction', d.ended_tx)]),
  'r2-a': (a) => executeRule(a, 'a', { code: 'not_covered', rule: 'delegation.resource', exit: 'Rejected', approval: 'none', ...DEV_DATABASE }, (done) => [ref('delegation', done.child.entry.id)]),
  'r2-b': (a) => executeRule(a, 'b', { code: 'approval_not_found', rule: 'approval.missing', exit: 'Rejected', approval: 'none', ...PROD_COMPUTE }),
  'r2-c': (a) => executeRule(a, 'c', { code: 'approval_digest_mismatch', rule: 'approval.approval_digest_mismatch', exit: 'Rejected', approval: 'active', ...PROD_COMPUTE },
    (done) => proofRefs(get(a).swapped, (swap) => [...approvalRefs(done.approval), ref('escrow', swap.escrow)])),
  'r2-d': (a) => executeRule(a, 'd', { code: 'approval_revoked', rule: 'approval.approval_revoked', exit: 'Rejected', approval: 'revoked', ...PROD_COMPUTE }, (done) => {
    const revoked = done.approval!.entry.revoked_tx;
    return revoked === null ? 'execute: the run names no revocation of the approval' : [...approvalRefs(done.approval), ref('transaction', revoked)];
  }),
  'r2-e': (a) => executeRule(a, 'e', { code: 'delegation_ended', rule: 'delegation.refused', exit: 'Cancelled', approval: 'none', ...DEV_DATABASE }, (done, auth) => {
    const posted = at(a, done.hire.entry.post_tx);
    const ended = auth.delegation.ended_tx;
    // The hirer ends the delegation while the specialist waits: after the Post of the hire, and before the call that the system refused.
    if (ended === null || auth.endedAt === null || posted === undefined || auth.endedAt <= posted || !logAt(done.line, auth.endedAt, Number.MAX_SAFE_INTEGER)) {
      return 'execute: the Undelegate of the hirer is not proven between the Post of the hire and the refused call';
    }
    return [ref('delegation', auth.delegation.id), ref('transaction', ended)];
  }),
  'r2-f': (a) => proofRefs(get(a).lost, (x) => [...hireRefs(x.hire), ref('transaction', x.check.entry.post_tx), ref('escrow', x.check.entry.escrow_ref), ref('transaction', x.claimTx),
    ref('transaction', x.reclaim.tx), ...x.reclaim.refund_outputs.map((output) => ref('vault', output))]),
};

/** The value of the fault switch of a service at a time: the value in the last passing entry of the fault task at or before it. */
function switchAt(a: Assembly, agent: AgentSpec, time: number): string | undefined {
  const entry = a.faults.filter((f) => f.ok && f.atMs <= time).sort((x, y) => y.atMs - x.atMs)[0];
  return entry?.services.find(({ service }) => service === agent.serviceContainer)?.value;
}

function faultProblems(a: Assembly): Array<{ member: string; detail: string }> {
  const issues: Array<{ member: string; detail: string }> = [];
  if (a.loaded.record.kind !== 'failure') return issues;
  const agent = provisioning(a.use);
  const desk = policyDesk(a.use);
  if (!agent || !desk) return issues;
  for (const h of a.loaded.hires) {
    const posted = at(a, h.entry.post_tx);
    const key = h.entry.step.slice(h.role.length + 1);
    const owner = h.role === 'check' ? desk : agent;
    const seen = posted === undefined ? undefined : switchAt(a, owner, posted);
    // A service reads its switch at start, so the last passing entry before the Post names the value that the hire ran with. `execute` runs with the fault value of its step, and a plan
    // check with none, or with the fault of the Policy Desk when it gave no answer. `propose` of a step whose `execute` has a fault can run before or after that switch is set, so it takes
    // the value that the entry shows. `propose` of a step with no such fault (b, d and f) runs with no fault value.
    const wanted = h.role === 'execute' ? EXECUTE_FAULTS[key] ?? '' : h.role === 'check' ? (h.report === null ? NO_SUBMIT : '') : Object.hasOwn(EXECUTE_FAULTS, key) ? seen : '';
    if (seen === undefined || seen !== wanted) {
      issues.push({ member: 'fault_check', detail: `no passing entry before the hire ${h.entry.step} shows its service with the fault value of the step` });
      continue;
    }
    if (h.report !== null && h.result.fault_mode !== wanted) issues.push({ member: `hires[${h.index}].report_file`, detail: 'the fault_mode does not match this step and agent' });
  }
  return issues;
}

function moduleDocument(a: Assembly): Readonly<Obj> & { readonly run: string } {
  const read = get(a);
  const { kind, label } = a.loaded.record;
  const clean = kind === 'clean';
  const claims = a.facts.claims[label] ?? {};
  const shown = (step: string): boolean => Array.isArray(RULES[step]!(a));
  const plans = [...read.plans.entries()].flatMap(([key, p]) => p.ok ? [{ key, ...p.value }] : []);
  const executed = a.loaded.hires.filter((h): h is ReportedHire => h.role === 'execute' && h.report !== null);
  const approvals = a.approvalStates.filter((one): one is ApprovalRead => one !== null && approvalOf(a, one.hire.slice('execute-'.length)) === one);
  const rows = clean ? decided(a) : 'not a clean run';
  const steps: readonly [string, string, PublicRouteEvidence['decision']][] = clean
    ? [['r1-03', '1', 'allowed'], ['r1-06', '2', 'allowed']]
    : [['r2-a', 'a', 'refused'], ['r2-b', 'b', 'refused'], ['r2-c', 'c', 'refused'], ['r2-d', 'd', 'refused'], ['r2-e', 'e', 'refused']];
  const routeEvidence: PublicRouteEvidence[] = [
    ...(clean ? (['r1-02', 'r1-04'] as const).map((step) => ({ step, route: READ_CATALOGUE, credential: 'token' as const, decision: 'allowed' as const, act_links: 2, count: 1 })) : []),
    ...steps.flatMap(([step, key, decision]) => {
      const plan = read.plans.get(key);
      return plan?.ok ? [{ step, route: routeOf(plan.value.plan), credential: 'token' as const, decision, act_links: 2, count: 1 }] : [];
    }),
  ];
  const faults = new Map<string, string>();
  for (const [key, mode] of Object.entries(EXECUTE_FAULTS)) if (!clean && shown(`r2-${key}`)) faults.set(provisioning(a.use)?.id ?? '', mode);
  if (!clean && shown('r2-f')) faults.set(policyDesk(a.use)?.id ?? '', NO_SUBMIT);
  return {
    run: `use-case-4-${kind}`,
    claims: Object.fromEntries(a.use.agents.flatMap(({ id }) => {
      const c = claims[id];
      return c === undefined ? [] : [[id, { claim_ref: c.claimRef, document_tx: c.documentTx, claim_tx: c.claimTx, claim_token: c.claimToken,
        stake_lovelace: c.stakeLovelace, window_ms: c.windowMs, staked_at: c.stakedAt, withdrawable_from: c.withdrawableFrom, withdraw_tx: c.withdrawTx }]];
    })),
    // The last fault value that a shown step of the run proves for each agent. A failure run sets more than one value, one after the other: `outcomes` names the value of each hire.
    fault_mode: Object.fromEntries(a.use.agents.map(({ id }) => [id, faults.get(id) ?? ''])),
    decider: deciderOf(a),
    // The revision that the rule of the decider checked on each cloud line of a clean run. Each step of a failure run checks the decider, the decision id and the revision on the line of its
    // own call, and the file of a failure run lists no cloud call and names no revision.
    ...(typeof rows !== 'string' && typeof rows[0]?.policy_revision === 'string' ? { policy_revision: rows[0].policy_revision } : {}),
    cloud_calls: typeof rows === 'string' ? [] : rows.map(({ escrow: _escrow, ...row }) => row),
    plans: plans.map((p) => ({
      step: p.hire.entry.step, check: p.check.entry.step, request_id: p.plan.request_id, template: p.plan.template, class: p.plan.class, size: p.plan.size, environment: p.plan.environment,
      cost_class: p.plan.cost_class, plan_sha256: p.verdict.plan_sha256, policy_set_sha256: p.verdict.policy_set_sha256, verdict: p.verdict.verdict, proposal_digest: p.digest,
      verdict_escrow: p.check.entry.escrow_ref, vault_ref: p.vault,
    })),
    approvals: approvals.map((approval) => ({ attestation: approval.entry.attestation, tx: approval.entry.tx, revoked_tx: approval.entry.revoked_tx, state: approval.state,
      subject: approval.subject, digest: approval.digest, issued_at: approval.issued_at, valid_until: approval.valid_until, checked_at: approval.checked_at, hire: approval.hire })),
    outcomes: executed.map((h) => ({ step: h.entry.step, escrow_ref: h.entry.escrow_ref, ...projectPublicResult(h).fields })),
    reclaim: read.lost?.ok && shown('r2-f') ? { step: read.lost.value.check.entry.step, escrow_ref: read.lost.value.check.entry.escrow_ref, claim_tx: read.lost.value.claimTx,
      tx: read.lost.value.reclaim.tx, at: read.lost.value.reclaim.at, refund_outputs: read.lost.value.reclaim.refund_outputs } : null,
    undelegate: !clean && shown('r2-e') && read.authority.ok ? { delegation: read.authority.value.delegation.id, tx: read.authority.value.delegation.ended_tx, at: read.authority.value.endedAt } : null,
    route_evidence: routeEvidence.filter(({ step }) => shown(step)),
  };
}

function projectPublicResult(h: ReportedHire): PublicResultProjection {
  const fields: Record<string, PublicResultProjection['fields'][string]> = {};
  const { result } = h;
  const digest = (name: string): void => { const value = result[name]; if (typeof value === 'string' && HASH.test(value)) fields[name] = value; };
  if (typeof result.fault_mode === 'string' && (result.fault_mode === '' || CODE.test(result.fault_mode))) fields.fault_mode = result.fault_mode === '' ? null : result.fault_mode;
  if (h.role === 'check') {
    if (typeof result.verdict === 'string' && (VERDICTS as readonly string[]).includes(result.verdict)) fields.verdict = result.verdict;
    digest('plan_sha256');
    digest('policy_set_sha256');
    return { fields, decisionNames: [VERDICT_DECISION] };
  }
  if (result.outcome === 'proposed' || result.outcome === 'completed' || result.outcome === 'refused_by_system' || result.outcome === 'failed') fields.outcome = result.outcome;
  if (result.reason === null || (typeof result.reason === 'string' && (h.role === 'execute' ? REFUSAL_CODES.includes(result.reason) : CODE.test(result.reason)))) fields.reason = result.reason;
  if (result.exit_state === null || result.exit_state === 'Completed' || result.exit_state === 'Rejected' || result.exit_state === 'Cancelled' || result.exit_state === 'Failed') {
    fields.exit_state = result.exit_state;
  }
  digest('proposal_digest');
  return { fields, decisionNames: ['route', 'accept_verdict'] };
}

export const cloudProvisioning: EvidenceModule = {
  runKinds: ['clean', 'failure'],
  rules: RULES,
  hireRoles: HIRE_ROLES,
  agentOf: (role) => role === 'check' ? data.agents.filter(({ kind }) => kind === 'policy-desk').map(({ id }) => id)
    : role === 'propose' || role === 'execute' ? data.agents.filter(({ kind }) => kind === 'provisioning-agent').map(({ id }) => id) : [],
  // A plan check that the Policy Desk claimed and did not answer has no report: it ends with the Reclaim of the payer.
  reportOptional: ['check'],
  // The catalog-reader works in `propose`, and a specialist in `execute`.
  subDelegationRoles: ['propose', 'execute'],
  reportSchemas: CLOUD_REPORT_SCHEMAS,
  carriedOf: (hires) => (lastHire(hires, 'execute') ?? lastHire(hires, 'propose'))?.entry ?? null,
  challengeOf: () => null,
  holdOf: () => null,
  hireOfApproval(a, index) {
    const entry = a.loaded.record.approvals[index];
    if (entry === undefined || entry.role !== 'approval') return null;
    const steps = [...a.committedExecutes].filter(([, request]) => request.approval?.attestation === entry.attestation).map(([step]) => step);
    return steps.length === 1 ? steps[0]! : null;
  },
  approvalExpectations(a, index) {
    const step = cloudProvisioning.hireOfApproval(a, index);
    const auth = get(a).authority;
    const plan = step === null ? undefined : get(a).plans.get(step.slice('execute-'.length));
    need(auth.ok && plan?.ok, 'the signed proposal and root delegation are unproven');
    const owner = auth.value.principal;
    return { digest: plan.value.digest, maxValidityMs: RUN_APPROVAL_VALIDITY_MS,
      issuer: owner.type === 'PrincipalKey' ? { type: 'key_hash', hash: owner.hash } : { type: 'did', id: owner.id } };
  },
  // A run needs the claim of each agent that it hires.
  claimAgents: (a) => a.use.agents.filter(({ id }) => a.loaded.record.hires.some(({ agent }) => agent === id)).map(({ id }) => id),
  // A run can end with a failed proposal and no hire of execute: the exit state is the one of the last job of the Provisioning Agent that names one.
  exitStateOf: (hires) => [...hires].reverse().find((h) => h.role !== 'check' && typeof h.result?.exit_state === 'string')?.result?.exit_state,
  faultProblems,
  hosted: [],
  prepare: prepareCloud,
  mockRoutes: [READ_CATALOGUE, READ_POLICY_SET, ...CLOUD_ROUTES],
  counts(state) {
    const rows = resourceRows(state);
    return rows === null ? null : { resources: rows.length };
  },
  moduleDocument,
  projectPublicResult,
};
