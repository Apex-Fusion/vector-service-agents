// services/mock-systems/src/tenants.ts
// The tenants. One tenant is the world of one run: the seed data, what the callers wrote, and the log of the calls. All of it is in memory. A restart of the service loses it, and
// `put` replaces a tenant only when the request permits a reset. A reset empties the tenant's writes and log.
// A write is a typed decision: it is a record, or a refusal that names the rule (a second order for one purchase order number, a second entry for one request number, a second resource
// for one request id, a resource that the quota does not take).
// A record holds who wrote it (`by`): the verified identity of the caller, never a token, a proof or a certificate.
// A tenant has a decider for its cloud systems (src/cloud.ts). The request that makes the tenant names it, or names none, and a reset keeps it.
import { canonicalSha256 } from '@vsa/usecase-kit/protocol';
import type { Digest } from '@vsa/usecase-kit/protocol';
import { pass, refuse } from './errors.ts';
import type { ErrorCode, Outcome } from './errors.ts';
import { DEFAULT_DECIDER } from './cloud.ts';
import type { CloudSystem, Decider, Environment } from './cloud.ts';
import type { CloudPlan, IntakeRequest, PurchaseOrder, RankingRequest, SubmissionRequest, SupplierOrderRequest } from './documents.ts';
import type { Verdict } from './verdict.ts';
import type { CatalogueEntry, CloudQuota, CostClass, Criterion, Guideline, LotName, RecordSet, RequirementSet, ResourceClass, Seed, StockReading, Vendor } from './seed.ts';
import type { Json } from './validate.ts';

/** The most tenants that the service holds, and the most log lines of one tenant. The limits keep the memory of the service bounded. */
export const MAX_TENANTS = 100;
export const MAX_LOG_LINES = 5_000;

/** Who made a call, as the service verified it. */
export type Actor =
  | { readonly kind: 'token'; readonly sub: string; readonly act: readonly string[]; readonly delegation: string }
  | { readonly kind: 'x509-svid'; readonly spiffe_id: string; readonly did: string }
  | { readonly kind: 'jwt-svid'; readonly spiffe_id: string; readonly did: string };

/** What the verifier says of the status list of a token call that was allowed: the list was read, or it was not and the call went on. */
export type TokenStatusNote =
  | { readonly read: true; readonly age_seconds: number | null }
  | { readonly read: false; readonly reason: 'unavailable' | 'stale'; readonly detail: string };

/** One call, as it goes to the log. It has the verified identity, the route, the tenant and the decision with the rule that refused. It never has a credential. */
export interface LogLine {
  readonly at: string;
  readonly tenant: string | null;
  readonly route: string | null;
  readonly method: string;
  readonly path: string;
  readonly host: 'token' | 'mtls' | 'other';
  readonly credential: 'token' | 'x509-svid' | 'jwt-svid' | 'operator' | 'none';
  readonly sub: string | null;
  readonly act: readonly string[];
  readonly delegation: string | null;
  readonly decision: 'allowed' | 'refused';
  readonly status: number;
  readonly code: ErrorCode | null;
  readonly rule: string | null;
  readonly token_status: TokenStatusNote | null;
}

/**
 * What the line of a call to a cloud system has beyond the members of each line. Only a line of a cloud route has them: a line of each other route keeps its members, because a public evidence file
 * holds raw lines. `decider` is a fact of the tenant. The two references are what the call named, as soon as the service read its body, and also on a refusal: `verdict_ref` is the escrow
 * of the verdict record, and `approval` is the attestation. Each is `null` when the call named none, and when the call was refused before its whole body was read. A reference in a line
 * does not say that the record or the approval is good: `decision` and `code` say what the service decided.
 */
interface CloudReferences {
  readonly verdict_ref: string | null;
  readonly approval: string | null;
}

/**
 * What the line of a cloud call of a tenant whose decider is `opa` has beyond the three cloud members. `decision_id` is the id of the decision in the decision log of Open Policy Agent, and
 * `policy_revision` is the revision of the bundle that decided: the SHA-256 of its policy file. Both are set on a line whose decision is the decision of Open Policy Agent: a call that it
 * passed, and a call that it refused with a code of its list. Both are `null` on each other line of such a tenant: a call that was refused before Open Policy Agent was asked, and a call
 * that it did not decide (`decider_unavailable`). One line with the code `decider_unavailable` keeps both: the line with the rule `decider.pass_without_facts`. Open Policy Agent decided
 * that call and passed it, and the service could not obey the pass, so the line names the decision that it could not obey (src/routes.ts). The line of a tenant whose decider is
 * `builtin` has neither member.
 */
interface PolicyDecision {
  readonly decision_id: string | null;
  readonly policy_revision: string | null;
}

export type CloudLineMembers = ({ readonly decider: 'builtin' } & CloudReferences) | ({ readonly decider: 'opa' } & CloudReferences & PolicyDecision);

/** The line of a call to a cloud system. */
export type CloudLogLine = LogLine & CloudLineMembers;

type OperatorLogLine = (LogLine | CloudLogLine) & { proposal_digest?: Digest };
interface LogView<Line extends LogLine = LogLine> {
  tenant: string;
  dropped: number;
  lines: Line[];
}

export interface PoRecord { record_id: string; po_number: string; document: PurchaseOrder; recorded_at: string; by: Actor }
export interface SupplierOrder { order_id: string; po_number: string; po_sha256: string; sku: string; lot: LotName; quantity: number; ship_by: string; status: 'placed'; recorded_at: string; by: Actor }
export interface Submission { submission_id: string; order_id: string; request_number: string; intake_id: string; status: 'complete' | 'incomplete' | null; recorded_at: string; by: Actor }
export interface IntakeRecord { intake_id: string; request_number: string; service_code: string; status: 'complete' | 'incomplete'; missing: string[]; request: Json; recorded_at: string; by: Actor }
export interface RankingRecord {
  ranking_id: string;
  rfq_id: string;
  top: { rank: 1; desk_did: string; organisation: string | null };
  ranking: Json;
  approval: { attestation: string; issuer_did: string };
  recorded_at: string;
  by: Actor;
}

/** A resource that a cloud system made: the plan that it is of, the units that it takes of the quota, the verdict and the approval that it was made with, and who made it. */
export interface CloudResource {
  resource_id: string;
  request_id: string;
  system: CloudSystem;
  environment: Environment;
  class: ResourceClass;
  template: string;
  size: string;
  units: number;
  cost_class: CostClass;
  verdict: { escrow_ref: string; assurer_did: string; verdict: Verdict; policy_set_sha256: string };
  /** The approval that passed the approval check for the resource. `null` for a resource that needed none and came with none that is good. */
  approval: { attestation: string; issuer_did: string } | null;
  status: 'provisioned';
  recorded_at: string;
  by: Actor;
}

/** What the tables of the tenant say of one size of one template: the class of the template, the units of the size, and the cost class of the price table. */
export interface PricedSize {
  class: ResourceClass;
  units: number;
  cost_class: CostClass;
}

/** The organisations of a tenant, by role. A tenant of use case 4 names an assurer. A tenant that names none has no system of an assurer. */
export interface Organisations {
  readonly supplier: string;
  readonly insurer: string;
  readonly assurer?: string;
}
export type OrganisationRole = keyof Organisations;

/** What the developer portal answers: each template with its sizes, each size with its price and its cost class, and the quotas of the tenant with the units that are in use now. */
export interface PortalCatalogue {
  templates: Array<{ template: string; class: ResourceClass; description: string; sizes: Array<{ size: string; units: number; monthly_cost: number; cost_class: CostClass }> }>;
  quotas: Array<CloudQuota & { used: number }>;
}

/** What the policy store answers: the rules, and the SHA-256 of their canonical JSON, so that a verdict can name the set that it was checked against. */
export interface PolicySet {
  rules: Criterion[];
  sha256: Digest;
}

/** The operator run that owns a guarded tenant. The owner is not part of the tenant's public state. */
interface TenantOwner {
  readonly use_case: string;
  readonly run: string;
}

export interface TenantWrite {
  readonly operation: 'create' | 'reset';
  readonly owner: TenantOwner;
}

interface StoredTenant {
  readonly tenant: Tenant;
  readonly owner?: TenantOwner;
}

const numbered = (prefix: string, tenant: string, n: number): string => `${prefix}-${tenant}-${String(n).padStart(4, '0')}`;

export class Tenant {
  readonly id: string;
  readonly organisations: Organisations;
  /** What decides on the facts of a cloud call of this tenant. */
  readonly decider: Decider;
  /** The decider as the request named it. A tenant whose request named none shows none in its state, as a tenant of use cases 1 to 3. */
  readonly #namedDecider: Decider | undefined;
  readonly seededAt: number;
  readonly #stock: Map<string, StockReading>;
  readonly #catalogue: Map<string, CatalogueEntry>;
  readonly #records: Map<string, RecordSet>;
  readonly #guidelines: Map<string, Guideline>;
  readonly #requirements: Map<string, RequirementSet>;
  readonly #templates: PortalCatalogue['templates'];
  readonly #priced = new Map<string, PricedSize>();
  readonly #resources: CloudResource[] = [];
  readonly #resourceKeys = new Set<string>();
  readonly #policySha256: Digest;
  readonly #seed: Seed;
  readonly #pos: PoRecord[] = [];
  readonly #poKeys = new Set<string>();
  readonly #orders: SupplierOrder[] = [];
  readonly #orderKeys = new Set<string>();
  readonly #submissions: Submission[] = [];
  readonly #submissionKeys = new Set<string>();
  readonly #intakes: IntakeRecord[] = [];
  readonly #intakeKeys = new Set<string>();
  readonly #rankings: RankingRecord[] = [];
  readonly #lines: LogLine[] = [];
  // Keep digests out of the public rows. Eviction releases the old row and its digest.
  #proposalDigests: WeakMap<LogLine, Digest> | undefined;
  #dropped = 0;

  constructor(id: string, organisations: Organisations, seed: Seed, seededAt: number, decider?: Decider) {
    this.id = id;
    this.decider = decider ?? DEFAULT_DECIDER;
    this.#namedDecider = decider;
    // A tenant with no assurer has no `assurer` member at all: its answers are the answers of a tenant of use cases 1 to 3.
    this.organisations = { supplier: organisations.supplier, insurer: organisations.insurer, ...(organisations.assurer === undefined ? {} : { assurer: organisations.assurer }) };
    this.seededAt = seededAt;
    this.#seed = structuredClone(seed);
    this.#stock = new Map(this.#seed.erp.map((r) => [r.sku, r]));
    this.#catalogue = new Map(this.#seed.catalogue.map((c) => [c.sku, c]));
    this.#records = new Map(this.#seed.records.map((r) => [r.order.order_id, r]));
    this.#guidelines = new Map(this.#seed.guidelines.map((g) => [g.code, g]));
    this.#requirements = new Map(this.#seed.requirements.map((r) => [r.service_code, r]));
    const prices = new Map(this.#seed.cloud_prices.map((price) => [`${price.template}\n${price.size}`, price]));
    this.#templates = this.#seed.cloud_catalogue.map((entry) => ({
      template: entry.template, class: entry.class, description: entry.description,
      sizes: entry.sizes.map((size) => {
        // `parseSeed` holds each size to a price. A seed that came another way and has none is a fault of the service, and no tenant is made of it.
        const price = prices.get(`${entry.template}\n${size.size}`);
        if (price === undefined) throw new Error(`the seed has no price for the size ${size.size} of the template ${entry.template}`);
        this.#priced.set(`${entry.template}\n${size.size}`, { class: entry.class, units: size.units, cost_class: price.cost_class });
        return { size: size.size, units: size.units, monthly_cost: price.monthly_cost, cost_class: price.cost_class };
      }),
    }));
    const digest = canonicalSha256(this.#seed.policy_set, 'policy_set');
    if (!digest.ok) throw new Error(`the policy set of the seed has no canonical form: ${digest.detail}`);
    this.#policySha256 = digest.value;
  }

  // ── reads of the seed data: a copy, so that no caller changes what the tenant holds ──

  stock(sku: string): StockReading | undefined { return copy(this.#stock.get(sku)); }
  catalogue(sku: string): CatalogueEntry | undefined { return copy(this.#catalogue.get(sku)); }
  recordSet(orderId: string): RecordSet | undefined { return copy(this.#records.get(orderId)); }
  guideline(code: string): Guideline | undefined { return copy(this.#guidelines.get(code)); }
  requirements(serviceCode: string): RequirementSet | undefined { return copy(this.#requirements.get(serviceCode)); }
  vendors(): Vendor[] { return structuredClone(this.#seed.vendors); }
  portalCatalogue(): PortalCatalogue { return structuredClone({ templates: this.#templates, quotas: this.#seed.cloud_quotas.map((quota) => ({ ...quota, used: this.#used(quota.class) })) }); }
  /** What the catalogue and the price table say of a size of a template, or `undefined` when the tenant has no such size. */
  priced(template: string, size: string): PricedSize | undefined { return copy(this.#priced.get(`${template}\n${size}`)); }
  /** The quota of a resource class, and the units that the resources of the class take now, in every environment. */
  quota(name: ResourceClass): { units: number; used: number } {
    // `parseSeed` holds each class to a quota. A seed that came another way and has none gives a quota of nothing.
    return { units: this.#seed.cloud_quotas.find((quota) => quota.class === name)?.units ?? 0, used: this.#used(name) };
  }
  /** Whether the tenant has a resource for the request id. The request id counts without regard to case. */
  hasResource(requestId: string): boolean { return this.#resourceKeys.has(requestId.toLowerCase()); }
  #used(name: ResourceClass): number { return this.#resources.reduce((sum, resource) => (resource.class === name ? sum + resource.units : sum), 0); }
  policySet(): PolicySet { return { rules: structuredClone(this.#seed.policy_set), sha256: this.#policySha256 }; }

  // ── writes ──

  /** The PO store takes one order for each purchase order number. The number counts without regard to case. */
  recordPo(document: PurchaseOrder, by: Actor, now: string): Outcome<PoRecord> {
    const key = document.po_number.toLowerCase();
    if (this.#poKeys.has(key)) return refuse('duplicate_po', 'po_store.duplicate', `the PO store already has an order for the purchase order number ${document.po_number}`);
    this.#poKeys.add(key);
    const record: PoRecord = { record_id: numbered('PO', this.id, this.#pos.length + 1), po_number: document.po_number, document, recorded_at: now, by };
    this.#pos.push(record);
    return pass(structuredClone(record));
  }

  /** The supplier portal takes one order for each purchase order number, for an item of its catalogue. */
  placeOrder(request: SupplierOrderRequest, by: Actor, now: string): Outcome<SupplierOrder> {
    if (!this.#catalogue.has(request.sku)) return refuse('sku_not_found', 'supplier.sku', `the catalogue of the supplier has no item ${request.sku}`);
    const key = request.po_number.toLowerCase();
    if (this.#orderKeys.has(key)) return refuse('duplicate_po', 'supplier.duplicate', `the supplier portal already has an order for the purchase order number ${request.po_number}`);
    this.#orderKeys.add(key);
    const order: SupplierOrder = { order_id: numbered('SO', this.id, this.#orders.length + 1), ...request, status: 'placed', recorded_at: now, by };
    this.#orders.push(order);
    return pass(structuredClone(order));
  }

  /** The records system keeps one submission for each request number of an order. */
  recordSubmission(orderId: string, request: SubmissionRequest, by: Actor, now: string): Outcome<Submission> {
    if (!this.#records.has(orderId)) return refuse('order_not_found', 'records.order', `the records system has no order ${orderId}`);
    const key = `${orderId}\n${request.request_number.toLowerCase()}`;
    if (this.#submissionKeys.has(key)) return refuse('duplicate_submission', 'records.duplicate', `the order ${orderId} already has a submission for the request number ${request.request_number}`);
    this.#submissionKeys.add(key);
    const submission: Submission = { submission_id: numbered('SUB', this.id, this.#submissions.length + 1), order_id: orderId, ...request, recorded_at: now, by };
    this.#submissions.push(submission);
    return pass(structuredClone(submission));
  }

  /** The insurer portal files one entry for each request number. */
  fileRequest(request: IntakeRequest, by: Actor, now: string): Outcome<IntakeRecord> {
    const key = request.request_number.toLowerCase();
    if (this.#intakeKeys.has(key)) return refuse('duplicate_request', 'insurer.duplicate', `the insurer portal already has an entry for the request number ${request.request_number}`);
    this.#intakeKeys.add(key);
    const intake: IntakeRecord = {
      intake_id: numbered('INT', this.id, this.#intakes.length + 1), request_number: request.request_number, service_code: request.service_code, status: request.status,
      missing: [...request.missing], request: structuredClone(request.request), recorded_at: now, by,
    };
    this.#intakes.push(intake);
    return pass(structuredClone(intake));
  }

  /** The sourcing record keeps each ranking that passed the approval checks. The caller has made them: this only records. */
  recordRanking(request: RankingRequest & { approval: { attestation: string; issuer_did: string } }, by: Actor, now: string): RankingRecord {
    const record: RankingRecord = {
      ranking_id: numbered('RK', this.id, this.#rankings.length + 1), rfq_id: request.rfq_id, top: { rank: 1, desk_did: request.top, organisation: request.topOrganisation },
      ranking: structuredClone(request.ranking), approval: { ...request.approval }, recorded_at: now, by,
    };
    this.#rankings.push(record);
    return structuredClone(record);
  }

  /**
   * A cloud system makes one resource for each request id of the tenant, and only inside the quota of its class. The caller has made the checks of the route: this holds the two rules of
   * the write, at the moment of the write. The request id counts without regard to case.
   */
  provision(
    system: CloudSystem, address: { environment: Environment; class: ResourceClass }, plan: CloudPlan, priced: PricedSize, verdict: CloudResource['verdict'], approval: CloudResource['approval'], by: Actor, now: string,
  ): Outcome<CloudResource> {
    const key = plan.request_id.toLowerCase();
    if (this.#resourceKeys.has(key)) return refuse('duplicate_request', 'cloud.duplicate', `the tenant already has a resource for the request id ${plan.request_id}`);
    const quota = this.quota(address.class);
    if (quota.used + priced.units > quota.units) return refuse('quota_exceeded', 'quota.exceeded', `the quota of the tenant for the class ${address.class} is ${quota.units} units, ${quota.used} are in use, and this size takes ${priced.units}`);
    this.#resourceKeys.add(key);
    const resource: CloudResource = {
      resource_id: numbered('RES', this.id, this.#resources.length + 1), request_id: plan.request_id, system, environment: address.environment, class: address.class, template: plan.template, size: plan.size,
      units: priced.units, cost_class: priced.cost_class, verdict: { ...verdict }, approval: approval === null ? null : { ...approval }, status: 'provisioned', recorded_at: now, by,
    };
    this.#resources.push(resource);
    return pass(structuredClone(resource));
  }

  // ── the log ──

  /** Adds one line. A tenant keeps the last MAX_LOG_LINES lines, and it counts the lines that it dropped, so that a reader sees a loss. */
  log(line: LogLine, digest?: Digest): void {
    this.#lines.push(line);
    if (digest !== undefined) (this.#proposalDigests ??= new WeakMap()).set(line, digest);
    if (this.#lines.length > MAX_LOG_LINES) {
      this.#lines.shift();
      this.#dropped += 1;
    }
  }

  logView(): LogView {
    return { tenant: this.id, dropped: this.#dropped, lines: structuredClone(this.#lines) };
  }

  /** Adds the private digests to a copy of the log: the digest of a ranking, and the digest of the proposal document of a cloud call. The caller must have the operator token. */
  operatorLogView(): LogView<OperatorLogLine> {
    const view: LogView<OperatorLogLine> = this.logView();
    const digests = this.#proposalDigests;
    if (digests === undefined) return view;
    for (let index = 0; index < this.#lines.length; index += 1) {
      const digest = digests.get(this.#lines[index]!);
      if (digest !== undefined) view.lines[index]!.proposal_digest = digest;
    }
    return view;
  }

  /** How many entries of each part of the seed the tenant holds. */
  counts(): Record<string, number> {
    return {
      erp: this.#seed.erp.length, catalogue: this.#seed.catalogue.length, records: this.#seed.records.length, guidelines: this.#seed.guidelines.length,
      requirements: this.#seed.requirements.length, vendors: this.#seed.vendors.length, cloud_catalogue: this.#seed.cloud_catalogue.length, cloud_quotas: this.#seed.cloud_quotas.length,
      cloud_prices: this.#seed.cloud_prices.length, policy_set: this.#seed.policy_set.length,
    };
  }

  /** The data of the tenant, for the evidence file: the seed data and every write. It holds no credential. */
  state(): Json {
    return structuredClone({
      tenant: this.id,
      organisations: this.organisations,
      ...(this.#namedDecider === undefined ? {} : { decider: this.#namedDecider }),
      seeded_at: new Date(this.seededAt).toISOString(),
      erp: { stock: this.#seed.erp },
      po_store: { orders: this.#pos },
      supplier: { catalogue: this.#seed.catalogue, orders: this.#orders },
      records: { orders: this.#seed.records, submissions: this.#submissions },
      guidelines: this.#seed.guidelines,
      insurer: { requirements: this.#seed.requirements, requests: this.#intakes },
      vendors: this.#seed.vendors,
      sourcing: { rankings: this.#rankings },
      portal: { catalogue: this.#seed.cloud_catalogue, quotas: this.#seed.cloud_quotas, prices: this.#seed.cloud_prices },
      cloud: { resources: this.#resources },
      policy: { rules: this.#seed.policy_set, sha256: this.#policySha256 },
    });
  }
}

function copy<T>(value: T | undefined): T | undefined {
  return value === undefined ? undefined : structuredClone(value);
}

export class TenantStore {
  readonly #tenants = new Map<string, StoredTenant>();
  readonly #now: () => number;
  readonly #max: number;

  constructor(options: { now: () => number; maxTenants?: number }) {
    this.#now = options.now;
    this.#max = options.maxTenants ?? MAX_TENANTS;
  }

  get size(): number { return this.#tenants.size; }

  get(id: string): Tenant | undefined { return this.#tenants.get(id)?.tenant; }

  /**
   * Check the operation, the owner and the decider, then update the map without an asynchronous step. `decider` is the decider as the request names it: a request that names none names the
   * built-in one. A reset makes the tenant again from the request, and the decider is a fact that a run began with: a reset keeps it, and a reset that names another one is refused.
   */
  put(id: string, organisations: Organisations, seed: Seed, write?: TenantWrite, decider?: Decider): Outcome<{ tenant: Tenant; created: boolean }> {
    const existing = this.#tenants.get(id);
    const created = existing === undefined;
    if (created) {
      if (write?.operation === 'reset') return refuse('tenant_not_found', 'tenants.reset_missing', 'a reset requires an existing tenant');
      if (this.#tenants.size >= this.#max) return refuse('tenant_limit', 'tenants.limit', `the service holds ${this.#max} tenants, the most that it takes`);
    } else {
      if (write?.operation === 'create') return refuse('tenant_exists', 'tenants.create_occupied', 'the tenant name is already in use');
      const owner = existing.owner;
      if (write === undefined ? owner !== undefined : owner === undefined || owner.use_case !== write.owner.use_case || owner.run !== write.owner.run) {
        return refuse('tenant_owner_mismatch', 'tenants.reset_owner', 'this request does not have ownership of the tenant');
      }
      const named = decider ?? DEFAULT_DECIDER;
      if (named !== existing.tenant.decider) {
        return refuse('tenant_decider_mismatch', 'tenants.reset_decider', `the tenant has the decider ${existing.tenant.decider}, and a reset keeps it: this request names ${named}${decider === undefined ? ', as each request with no decider does' : ''}`);
      }
    }
    const tenant = new Tenant(id, organisations, seed, this.#now(), decider);
    const owner = created && write !== undefined ? { ...write.owner } : existing?.owner;
    this.#tenants.set(id, owner === undefined ? { tenant } : { tenant, owner });
    return pass({ tenant, created });
  }
}
