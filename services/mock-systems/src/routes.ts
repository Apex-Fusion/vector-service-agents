// services/mock-systems/src/routes.ts
// The routes of the systems, each with the need that its row names. A route has one of five needs:
//   token  a token of the identity gateway with an exact action and an exact resource, and an act chain no shorter and no deeper than the route takes (1 for an agent, 2 for a subagent);
//   x509   an X.509-SVID as the client certificate, on the client-certificate host only, of an agent whose record names the organisation of the tenant that has the role of the need;
//   jwt    a JWT-SVID, on the host of tokens, of an agent whose record names the organisation of the tenant that has the role of the need;
//   open   none: the route only reads (the state and the log of the tenant);
//   admin  the operator token (the app handles the operator routes).
// A handler runs after the need was met. It returns a typed decision: a reply with its status, or a refusal. The write rules are in `Tenant` (one order for each purchase order number,
// one entry for each request number, one resource for each request id and inside the quota), in `rankingRoute` (the approval checks, and the supplier of the top rank) and in `cloudRoute`
// (the facts of a cloud call; the decider of the tenant decides on them: src/cloud.ts, or Open Policy Agent through src/opa.ts).
import { proposalDigest } from '@vsa/usecase-kit/protocol';
import type { Digest } from '@vsa/usecase-kit/protocol';
import { decideApproval } from './approval.ts';
import type { ApprovalCheck } from './approval.ts';
import { CLOUD_SYSTEMS, CLOUD_SYSTEM_NAMES, decideCloud } from './cloud.ts';
import type { CloudFacts, CloudSystem } from './cloud.ts';
import { parseCloudRequest, parseIntake, parsePurchaseOrder, parseRanking, parseSubmission, parseSupplierOrder } from './documents.ts';
import { APPROVAL_CODES, pass, refuse } from './errors.ts';
import type { Outcome } from './errors.ts';
import { authorizeAgent, authorizeSupplier } from './identity.ts';
import type { CallTrace, IdentityDeps } from './identity.ts';
import { decideWithOpa } from './opa.ts';
import type { OpaClient } from './opa.ts';
import type { Actor, CloudResource, OrganisationRole, PricedSize, Tenant } from './tenants.ts';
import { decideVerdict } from './verdict.ts';
import type { VerdictCheck } from './verdict.ts';

/** The systems that a token is for. The resource of a route is `<public base>/t/<tenant>/<system>`. */
export const TOKEN_SYSTEMS = ['erp', 'po', 'records', 'guidelines', 'vendors', 'sourcing', 'portal', ...CLOUD_SYSTEM_NAMES] as const;
export type System = (typeof TOKEN_SYSTEMS)[number];
/** The system that a JWT-SVID is for: its audience is `<public base>/t/<tenant>/insurer`. */
export const JWT_AUDIENCE_SYSTEM = 'insurer';

/**
 * Which agent of the act chain an approval of the route must name as its subject. `caller`: the agent that makes the call. `root-delegate`: the agent that the member delegated to, which
 * is the last of the act chain, when a subagent of it makes the call. A route with no approval names none.
 */
export type ApprovalSubject = 'caller' | 'root-delegate';

export type Need =
  | { readonly kind: 'token'; readonly action: string; readonly system: System; readonly minActors: 1 | 2; readonly maxActors: 1 | 2; readonly approvalSubject?: ApprovalSubject }
  | { readonly kind: 'x509'; readonly organisation: OrganisationRole }
  | { readonly kind: 'jwt'; readonly organisation: OrganisationRole }
  | { readonly kind: 'open' }
  | { readonly kind: 'admin' };

export interface Ok {
  readonly status: number;
  readonly body: unknown;
}

export interface Call {
  /** The tenant as it was when the call began. A handler that waits for a check reads `current()` before it writes. */
  readonly tenant: Tenant;
  current(): Tenant | undefined;
  readonly params: Readonly<Record<string, string>>;
  /** The parsed JSON body of a POST. It is read after the need was met. */
  readonly body: unknown;
  /** Who made the call, as it was verified. Null for a route that needs nothing. */
  readonly actor: Actor | null;
  /** The agent that asked, for a token call: the first of the act chain. */
  readonly sender: string | null;
  /** The agent that an approval of this route must name as its subject, as the need of the route says. Null for a route with no approval. */
  readonly approvalSubject: string | null;
  readonly now: () => number;
  readonly approvalCheck: ApprovalCheck;
  /** How long the call waits for the approval check, in milliseconds. */
  readonly approvalTimeoutMs: number;
  readonly verdictCheck: VerdictCheck;
  /** How long a cloud call waits for the verdict check and the approval check together, in milliseconds. A call of a tenant whose decider is `opa` waits for Open Policy Agent inside the same limit. */
  readonly cloudChecksTimeoutMs: number;
  /** Where the service reaches Open Policy Agent, or null for a service with no address of it. */
  readonly opa: OpaClient | null;
  /** How long a cloud call waits for one answer of Open Policy Agent at the most, in milliseconds. */
  readonly opaTimeoutMs: number;
  readonly identity: IdentityDeps;
  readonly trace: CallTrace;
  /** Set only by the ranking handler and the cloud handler for the operator log, never for the response or the public log. */
  proposalDigest?: Digest;
  /**
   * The references of the line of a cloud call, which the cloud handler sets as soon as it read the body. The app keeps the object, so a reference that was set is in the line of a call that
   * was refused later, and of one that failed. Null for a route whose line has no cloud members.
   */
  readonly cloudLine: CloudLineDraft | null;
}

/**
 * What the cloud handler sets for the line of a cloud call, while the call runs. The two references are what the call named: each is null until the body was read, and when the call named
 * none. The decision id and the revision of the policy are those of the answer of Open Policy Agent that decided the call: each is null until then, and for a call that it did not decide.
 * The line of a tenant whose decider is built in does not show the last two.
 */
export interface CloudLineDraft {
  verdict_ref: string | null;
  approval: string | null;
  decision_id: string | null;
  policy_revision: string | null;
}

export type Handler = (call: Call) => Promise<Outcome<Ok>> | Outcome<Ok>;

export interface Route {
  /** The name of the route in the log and in the documents. */
  readonly id: string;
  readonly method: 'GET' | 'POST';
  /** The segments after `/t/<tenant>`. A segment that starts with `:` is a parameter. */
  readonly segments: readonly string[];
  readonly need: Need;
  /** `cloud`: the line of each call to this route has the cloud members (see `CloudLineMembers`). A route that names nothing has a line with the members of each line, and no other. */
  readonly line?: 'cloud';
  readonly handle: Handler;
}

/** The exact public URL of a system of a tenant: the resource of a token, and the audience of a JWT-SVID. */
export const systemUrl = (publicBase: string, tenant: string, system: string): string => `${publicBase}/t/${tenant}/${system}`;

const iso = (call: Call): string => new Date(call.now()).toISOString();

/** The actor of a write. A route with a write has a need, so the actor is there; a call without one is a fault of the service, and it is refused. */
function writer(call: Call): Actor {
  if (call.actor === null) throw new Error('a write route ran with no verified caller');
  return call.actor;
}

function found<T>(thing: T | undefined, notFound: () => Outcome<never>): Outcome<Ok> {
  return thing === undefined ? notFound() : pass({ status: 200, body: thing });
}

const stockRoute: Route = {
  id: 'GET /erp/stock/{sku}', method: 'GET', segments: ['erp', 'stock', ':sku'], need: { kind: 'token', action: 'erp.stock.read', system: 'erp', minActors: 1, maxActors: 2 },
  handle: (call) => found(call.tenant.stock(call.params.sku!), () => refuse('sku_not_found', 'erp.sku', `the ERP has no item ${call.params.sku}`)),
};

const poRoute: Route = {
  id: 'POST /po', method: 'POST', segments: ['po'], need: { kind: 'token', action: 'po.write', system: 'po', minActors: 1, maxActors: 1 },
  handle(call) {
    const document = parsePurchaseOrder(call.body, call.tenant.id);
    const recorded = call.tenant.recordPo(document, writer(call), iso(call));
    if (!recorded.ok) return recorded;
    const { record_id, po_number, recorded_at } = recorded.value;
    return pass({ status: 201, body: { record_id, po_number, status: 'recorded', recorded_at } });
  },
};

const catalogueRoute: Route = {
  id: 'GET /supplier/catalogue/{sku}', method: 'GET', segments: ['supplier', 'catalogue', ':sku'], need: { kind: 'x509', organisation: 'supplier' },
  handle: (call) => found(call.tenant.catalogue(call.params.sku!), () => refuse('sku_not_found', 'supplier.sku', `the catalogue of the supplier has no item ${call.params.sku}`)),
};

const supplierOrderRoute: Route = {
  id: 'POST /supplier/orders', method: 'POST', segments: ['supplier', 'orders'], need: { kind: 'x509', organisation: 'supplier' },
  handle(call) {
    const placed = call.tenant.placeOrder(parseSupplierOrder(call.body), writer(call), iso(call));
    if (!placed.ok) return placed;
    const { order_id, po_number, recorded_at } = placed.value;
    return pass({ status: 201, body: { order_id, po_number, status: 'placed', recorded_at } });
  },
};

const recordRoute: Route = {
  id: 'GET /records/orders/{order_id}', method: 'GET', segments: ['records', 'orders', ':order_id'], need: { kind: 'token', action: 'record.read', system: 'records', minActors: 1, maxActors: 2 },
  handle: (call) => found(call.tenant.recordSet(call.params.order_id!), () => refuse('order_not_found', 'records.order', `the records system has no order ${call.params.order_id}`)),
};

const guidelineRoute: Route = {
  id: 'GET /guidelines/{code}', method: 'GET', segments: ['guidelines', ':code'], need: { kind: 'token', action: 'guideline.read', system: 'guidelines', minActors: 1, maxActors: 2 },
  handle: (call) => found(call.tenant.guideline(call.params.code!), () => refuse('guideline_not_found', 'guidelines.code', `the guideline store has no guideline ${call.params.code}`)),
};

const submissionRoute: Route = {
  id: 'POST /records/orders/{order_id}/submission', method: 'POST', segments: ['records', 'orders', ':order_id', 'submission'],
  need: { kind: 'token', action: 'priorauth.submit', system: 'records', minActors: 1, maxActors: 1 },
  handle(call) {
    const recorded = call.tenant.recordSubmission(call.params.order_id!, parseSubmission(call.body), writer(call), iso(call));
    if (!recorded.ok) return recorded;
    const { submission_id, order_id, request_number, intake_id, recorded_at } = recorded.value;
    return pass({ status: 201, body: { submission_id, order_id, request_number, intake_id, recorded_at } });
  },
};

const requirementsRoute: Route = {
  id: 'GET /insurer/requirements/{service_code}', method: 'GET', segments: ['insurer', 'requirements', ':service_code'], need: { kind: 'jwt', organisation: 'insurer' },
  handle: (call) => found(call.tenant.requirements(call.params.service_code!), () => refuse('requirements_not_found', 'insurer.service_code', `the insurer portal has no requirements for ${call.params.service_code}`)),
};

const intakeRoute: Route = {
  id: 'POST /insurer/requests', method: 'POST', segments: ['insurer', 'requests'], need: { kind: 'jwt', organisation: 'insurer' },
  handle(call) {
    const filed = call.tenant.fileRequest(parseIntake(call.body, call.tenant.id), writer(call), iso(call));
    if (!filed.ok) return filed;
    const { intake_id, request_number, status, missing, recorded_at } = filed.value;
    return pass({ status: 201, body: { intake_id, request_number, status, missing, received_at: recorded_at } });
  },
};

const vendorsRoute: Route = {
  id: 'GET /vendors', method: 'GET', segments: ['vendors'], need: { kind: 'token', action: 'vendor.read', system: 'vendors', minActors: 1, maxActors: 2 },
  handle: (call) => pass({ status: 200, body: { vendors: call.tenant.vendors() } }),
};

/**
 * The write of an approved ranking. In this order, and the first failure ends the call:
 *   1. the body is a ranking with one entry of rank 1, a salt and an approval (or null);
 *   2. no approval is `approval_not_found`;
 *   3. the approval check that the app was given passes, for the ranking that was sent, and it answers in the time limit (503 `approval_unavailable` when it does not);
 *   4. the supplier of rank 1 resolves and is Active now;
 *   5. the tenant is still the one that the caller was verified for.
 * Only then is the ranking written.
 */
const rankingRoute: Route = {
  id: 'POST /sourcing/rankings', method: 'POST', segments: ['sourcing', 'rankings'], need: { kind: 'token', action: 'sourcing.award.write', system: 'sourcing', minActors: 1, maxActors: 1, approvalSubject: 'caller' },
  async handle(call) {
    const request = parseRanking(call.body, call.tenant.id);
    const by = writer(call);
    const digest = proposalDigest(request.salt, request.ranking);
    // A document that has no canonical digest provides no observation. It still follows the existing approval path.
    if (request.approval === null) {
      if (digest.ok) call.proposalDigest = digest.value;
      return refuse('approval_not_found', 'approval.missing', 'the ranking came with no approval, and the sourcing record takes only a ranking that its hirer approved');
    }
    if (call.approvalSubject === null || by.kind !== 'token') throw new Error('the ranking route ran with no verified token');
    const approved = await decideApproval(call.approvalCheck, {
      sender: call.approvalSubject, delegation: by.delegation, attestation: request.approval.attestation, issuerDid: request.approval.issuer_did, document: request.ranking, salt: request.salt, atMs: call.now(),
    }, call.approvalTimeoutMs);
    if (!approved.ok) return approved;
    const supplier = await authorizeSupplier(call.identity, request.top, call.trace);
    if (!supplier.ok) return supplier;
    if (call.current() !== call.tenant) return refuse('tenant_changed', 'tenant.changed', `the tenant ${call.tenant.id} was made again while the call ran: send the call again`);
    const record = call.tenant.recordRanking({ ...request, approval: request.approval }, by, iso(call));
    if (digest.ok) call.proposalDigest = digest.value;
    return pass({ status: 201, body: { ranking_id: record.ranking_id, rfq_id: record.rfq_id, top: record.top, recorded_at: record.recorded_at } });
  },
};

const portalCatalogueRoute: Route = {
  id: 'GET /portal/catalogue', method: 'GET', segments: ['portal', 'catalogue'], need: { kind: 'token', action: 'portal.catalogue.read', system: 'portal', minActors: 1, maxActors: 2 },
  handle: (call) => pass({ status: 200, body: call.tenant.portalCatalogue() }),
};

const policySetRoute: Route = {
  id: 'GET /policy/set', method: 'GET', segments: ['policy', 'set'], need: { kind: 'x509', organisation: 'assurer' },
  handle: (call) => pass({ status: 200, body: call.tenant.policySet() }),
};

/**
 * The write of a resource at one cloud system. The route gathers the facts of the call, and `decideCloud` (src/cloud.ts) decides on them. In this order, and the first failure ends the call:
 *   1. the tenant names an assurer (404 `not_found` when it names none: such a tenant has no cloud system);
 *   2. the body is a cloud request: a proposal document with a plan of this tenant and a verdict record (or null), a salt and an approval (or null). The document has a canonical form,
 *      so it has a digest (400 `bad_request` when it has none);
 *   3. the verdict check that the app was given answers for a record that came (503 `verdict_unavailable` when it does not), and the agent that signed a good record resolves, is Active and
 *      names the assurer organisation of the tenant, verified (503 `gateway_unavailable` when the gateway cannot be read);
 *   4. the approval check answers for an approval that came, for the document that was sent, with the agent that the member delegated to as its subject (503 `approval_unavailable`). The
 *      verdict check, the read of the agent and the approval check have one time limit together. When it is over, nothing more is asked: the call ends with the 503 of the step that had no
 *      time;
 *   5. the tenant is still the one that the caller was verified for (409 `tenant_changed`);
 *   6. the tenant has no resource for the request id (409 `duplicate_request`). A call that is sent again for a resource that exists gets this answer, whatever its plan says now;
 *   7. the decider of the tenant passes the facts: the plan fits the address and the tables of the tenant, the verdict record is good and is not `deny`, a plan for production or of the cost
 *      class `high` has a good approval, and the quota takes the size. The decider is `decideCloud` (src/cloud.ts), or Open Policy Agent for a tenant whose decider is `opa` (src/opa.ts).
 * Only then is the resource made. A source that cannot be read ends the call before the decision: the decider never sees a fact that is not known. The approval check runs for each
 * approval that came. A plan that needs no approval is not refused for an approval that is not good, and its resource then names no approval.
 * With the built-in decider nothing waits between 5 and the write, so the quota that the decision reads is the quota that the write holds. Open Policy Agent takes time to answer, and
 * another call of the tenant can write in that time. So its answer counts only while the tenant, its resources and the quota are as they were when it was asked. When one of them moved,
 * steps 5 to 7 run again with the facts of now. The answer has 5 seconds at the most, inside the one time limit of step 4. A call of an `opa` tenant never comes to `decideCloud`: when
 * Open Policy Agent gives no answer that the service can obey, the call ends with 503 `decider_unavailable`.
 * The write holds its two rules for each decider (`Tenant.provision`): one resource for each request id, and no resource beyond the quota. So a pass of a policy that does not count the
 * quota makes no resource beyond it: the write refuses with `quota_exceeded` and the rule `quota.exceeded`, and the rule of a refusal of the policy is `policy.quota_exceeded`.
 */
const LATE = Symbol('the wait did not end in time');

/** The answer of `run`, or `LATE` when it does not come in `ms` milliseconds. With no time left, `run` is not called. What a wait that was left answers later changes nothing. */
async function within<T>(run: () => Promise<T>, ms: number): Promise<T | typeof LATE> {
  if (ms <= 0) return LATE;
  let timer: NodeJS.Timeout | undefined;
  try {
    const limit = new Promise<typeof LATE>((resolve) => {
      timer = setTimeout(() => resolve(LATE), ms);
      // The timer does not keep the process alive: a stop of the service does not wait for a gateway that never answers.
      timer.unref();
    });
    return await Promise.race([run(), limit]);
  } finally {
    clearTimeout(timer);
  }
}

function cloudRoute(system: CloudSystem): Route {
  const address = CLOUD_SYSTEMS[system];
  return {
    id: `POST /${system}/resources`, method: 'POST', segments: [system, 'resources'], need: { kind: 'token', action: 'cloud.provision', system, minActors: 2, maxActors: 2, approvalSubject: 'root-delegate' },
    line: 'cloud',
    async handle(call) {
      const assurer = call.tenant.organisations.assurer;
      if (assurer === undefined) return refuse('not_found', 'tenant.no_assurer', `the tenant ${call.tenant.id} names no assurer organisation, so it has no cloud system: make the tenant with organisations.assurer`);
      const request = parseCloudRequest(call.body, call.tenant.id);
      const by = writer(call);
      if (call.approvalSubject === null || by.kind !== 'token') throw new Error('a cloud route ran with no verified token');
      // The document is the proposal document of the plan, and the approval names its digest. A document that has no canonical form has no digest, so it is no cloud request: the caller
      // sent it, and no check is asked for it. From here on each line of the call has the digest in the log of the operator.
      const digest = proposalDigest(request.salt, request.document);
      if (!digest.ok) return refuse('bad_request', 'body.canonical', `body.document has no canonical form, so it has no digest: ${digest.detail}`);
      call.proposalDigest = digest.value;
      // The body passed as a cloud request: the line of the call names the two references from here on, whatever the checks below decide.
      if (call.cloudLine === null) throw new Error('a cloud route ran with no cloud members for its line');
      call.cloudLine.verdict_ref = request.verdictRecord?.escrow_ref ?? null;
      call.cloudLine.approval = request.approval?.attestation ?? null;
      // The verdict check and the approval check wait on the ledger, and the read of the agent of the verdict record waits on the gateway. The three have one time limit together, so
      // that a cloud call ends before the caller stops to wait. Nothing is asked when the limit is over, and the words of a refusal name the limit and not what was left of it.
      const limitMs = call.cloudChecksTimeoutMs;
      const startedAt = performance.now();
      const left = (): number => Math.ceil(limitMs - (performance.now() - startedAt));
      const byOpa = call.tenant.decider === 'opa';
      const waits = byOpa ? 'its verdict check, the read of the agent of its verdict record, its approval check and the answer of its decider' : 'its verdict check, the read of the agent of its verdict record and its approval check';
      const late = (what: string): string => `${what} inside the time limit of a cloud call: ${waits} have ${limitMs} ms together`;

      let verdict: CloudFacts['verdict'] = { state: 'missing' };
      let verdictOf: CloudResource['verdict'] | null = null;
      if (request.verdictRecord !== null) {
        const verdictLate = late('the verdict check did not answer');
        const forVerdict = left();
        if (forVerdict <= 0) return refuse('verdict_unavailable', 'verdict.timeout', verdictLate);
        const found = await decideVerdict(call.verdictCheck, { plan: request.planDocument, record: request.verdictRecord, atMs: call.now() }, forVerdict, verdictLate);
        if (!found.ok) return found;
        if (!found.value.good) verdict = { state: 'refused', code: found.value.code, detail: found.value.detail };
        else {
          const { assurerDid, policySetSha256 } = found.value;
          const agent = await within(() => authorizeAgent(call.identity, assurerDid, assurer, call.trace), left());
          if (agent === LATE) return refuse('gateway_unavailable', 'agent.timeout', late('the agent of the verdict record was not read'));
          if (agent.ok) {
            verdict = { state: 'good', verdict: found.value.verdict };
            verdictOf = { escrow_ref: request.verdictRecord.escrow_ref, assurer_did: assurerDid, verdict: found.value.verdict, policy_set_sha256: policySetSha256 };
          } else if (agent.refusal.code === 'gateway_unavailable') return agent;
          else verdict = { state: 'refused', code: 'verdict_wrong_assurer', detail: `the verdict record is not of an Active agent of the assurer of the tenant: ${agent.refusal.message}` };
        }
      }

      let approval: CloudFacts['approval'] = { state: 'missing' };
      if (request.approval !== null) {
        const approvalLate = late('the approval check did not answer');
        const forApproval = left();
        if (forApproval <= 0) return refuse('approval_unavailable', 'approval.timeout', approvalLate);
        const approved = await decideApproval(call.approvalCheck, {
          sender: call.approvalSubject, delegation: by.delegation, attestation: request.approval.attestation, issuerDid: request.approval.issuer_did, document: request.document, salt: request.salt, atMs: call.now(),
        }, forApproval, approvalLate);
        if (approved.ok) approval = { state: 'good' };
        else {
          const code = APPROVAL_CODES.find((candidate) => candidate === approved.refusal.code);
          if (code === undefined) return approved;
          approval = { state: 'refused', code, detail: approved.refusal.message };
        }
      }

      const { template, size, environment, cost_class } = request.plan;
      const plan = { template, size, class: request.plan.class, environment, cost_class };
      let priced: PricedSize | null = null;
      for (;;) {
        // From here to the write nothing waits for the built-in decider: the quota that the decision reads is the quota that the write holds.
        if (call.current() !== call.tenant) return refuse('tenant_changed', 'tenant.changed', `the tenant ${call.tenant.id} was made again while the call ran: send the call again`);
        if (call.tenant.hasResource(request.plan.request_id)) return refuse('duplicate_request', 'cloud.duplicate', `the tenant already has a resource for the request id ${request.plan.request_id}`);
        priced = call.tenant.priced(template, size) ?? null;
        const facts: CloudFacts = { address, plan, priced, verdict, approval, quota: call.tenant.quota(address.class) };
        if (!byOpa) {
          const decided = decideCloud(facts);
          if (!decided.ok) return decided;
          break;
        }
        // The decider of this tenant is Open Policy Agent. From here on the call passes only with its answer, and it never goes to the built-in decision.
        if (call.opa === null) return refuse('decider_unavailable', 'decider.not_configured', `the decider of the tenant ${call.tenant.id} is Open Policy Agent, and this service has no address of it (MOCK_OPA_URL)`);
        const forDecider = Math.min(call.opaTimeoutMs, left());
        const deciderLate = forDecider < call.opaTimeoutMs ? late('Open Policy Agent did not answer') : `Open Policy Agent did not answer in ${call.opaTimeoutMs} ms`;
        if (forDecider <= 0) return refuse('decider_unavailable', 'decider.timeout', deciderLate);
        const asked = await decideWithOpa(call.opa, facts, forDecider, deciderLate);
        if (!asked.ok) return asked;
        // The answer took time. It counts only while the tenant, its resources and the quota of the class are as they were when Open Policy Agent was asked: when one moved, ask again.
        if (call.current() !== call.tenant || call.tenant.hasResource(request.plan.request_id) || call.tenant.quota(address.class).used !== facts.quota.used) continue;
        call.cloudLine.decision_id = asked.value.decisionId;
        call.cloudLine.policy_revision = asked.value.revision;
        if (!asked.value.decision.ok) return asked.value.decision;
        // A resource holds its units and its verdict record. A pass for a call that has none of the two is no answer of the policy of the cloud systems, and the service cannot obey it.
        if (priced === null || verdictOf === null) {
          return refuse('decider_unavailable', 'decider.pass_without_facts', 'Open Policy Agent passed a call that has no line of the price table or no good verdict record: no resource can be made for it');
        }
        break;
      }
      if (priced === null || verdictOf === null) throw new Error('the decision passed a cloud call with no price or no verdict');
      const made = call.tenant.provision(system, address, request.plan, priced, verdictOf, approval.state === 'good' ? request.approval : null, by, iso(call));
      if (!made.ok) return made;
      const { resource_id, request_id, status, recorded_at } = made.value;
      return pass({ status: 201, body: { resource_id, request_id, system, status, recorded_at } });
    },
  };
}

const cloudRoutes: Route[] = CLOUD_SYSTEM_NAMES.map(cloudRoute);

const stateRoute: Route = { id: 'GET /state', method: 'GET', segments: ['state'], need: { kind: 'open' }, handle: (call) => pass({ status: 200, body: call.tenant.state() }) };
const logRoute: Route = { id: 'GET /log', method: 'GET', segments: ['log'], need: { kind: 'open' }, handle: (call) => pass({ status: 200, body: call.tenant.logView() }) };

/** The routes of a tenant, in the order of the table of the README. The app handles the routes under `/admin`. */
export const ROUTES: readonly Route[] = [
  stockRoute, poRoute, catalogueRoute, supplierOrderRoute, recordRoute, guidelineRoute, submissionRoute, requirementsRoute, intakeRoute, vendorsRoute, rankingRoute,
  portalCatalogueRoute, policySetRoute, ...cloudRoutes, stateRoute, logRoute,
];

/** The routes whose path matches `segments` (the path after `/t/<tenant>`, as a list), with the parameters of the match. A path can match the routes of more than one method. */
export function matchRoutes(segments: readonly string[]): { routes: Route[]; params: Record<string, string> } {
  const routes: Route[] = [];
  let params: Record<string, string> = {};
  for (const route of ROUTES) {
    if (route.segments.length !== segments.length) continue;
    const found: Record<string, string> = {};
    const fits = route.segments.every((part, index) => {
      const given = segments[index]!;
      if (part.startsWith(':')) {
        found[part.slice(1)] = given;
        return given !== '';
      }
      return part === given;
    });
    if (fits) {
      routes.push(route);
      params = found;
    }
  }
  return { routes, params };
}
