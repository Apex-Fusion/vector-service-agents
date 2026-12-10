// The tenants: the data of one run, and the writes. A write is a record or a refusal that names its rule: one order for each purchase order number, one entry for each request number.
// One resource for each request id, inside the quota of its class. A reset makes the tenant again, so its writes and its log are gone. A read gives a copy. The state holds no credential.
import { describe, expect, it } from 'vitest';
import { canonicalSha256 } from '@vsa/usecase-kit/protocol';
import { MAX_LOG_LINES, TenantStore } from '../src/tenants.ts';
import type { Actor, CloudResource, LogLine, PricedSize, Tenant } from '../src/tenants.ts';
import { defaultSeed } from '../src/seed.ts';
import type { CloudPlan, SupplierOrderRequest } from '../src/documents.ts';

const ORGS = { supplier: 'alfa.example.test', insurer: 'delta.example.test' };
const WHEN = '2026-11-19T12:00:00.000Z';
const BY: Actor = { kind: 'token', sub: 'https://id.example.test/principals/key/abc', act: [`did:vector:${'a1'.repeat(32)}`], delegation: 'd1'.repeat(32) };
const SVID: Actor = { kind: 'x509-svid', spiffe_id: `spiffe://id.example.test/agent/${'a1'.repeat(32)}`, did: `did:vector:${'a1'.repeat(32)}` };

function made(id = 'run1'): Tenant {
  const result = new TenantStore({ now: () => Date.UTC(2026, 10, 19, 12) }).put(id, ORGS, defaultSeed());
  if (!result.ok) throw new Error('the tenant was refused');
  return result.value.tenant;
}

const purchaseOrder = (po_number: string) => ({
  schema: 'vector.usecase.po.v1' as const, po_number, tenant: 'run1', sku: 'GLV-NIT-M', lot: 'lot-medium' as const, quantity: 50, needed_by: '2026-12-01', supplier_did: `did:vector:${'a1'.repeat(32)}`,
  advert_ref: `${'c3'.repeat(32)}#0`, stock_reading_sha256: 'd4'.repeat(32),
});
const supplierOrder = (po_number: string, sku = 'GLV-NIT-M'): SupplierOrderRequest => ({ po_number, po_sha256: 'e5'.repeat(32), sku, lot: 'lot-medium', quantity: 50, ship_by: '2026-11-28' });
const line = (n: number): LogLine => ({
  at: WHEN, tenant: 'run1', route: 'GET /vendors', method: 'GET', path: `/t/run1/vendors?n=${n}`, host: 'token', credential: 'token', sub: null, act: [], delegation: null, decision: 'allowed', status: 200,
  code: null, rule: null, token_status: null,
});

describe('the store', () => {
  it('makes a tenant with its organisations, and tells a new tenant from one that was made again', () => {
    const store = new TenantStore({ now: () => 1_000 });
    const first = store.put('run1', ORGS, defaultSeed());
    expect(first.ok && first.value.created).toBe(true);
    expect(store.get('run1')?.organisations).toEqual(ORGS);
    expect(store.get('run1')?.seededAt).toBe(1_000);
    const again = store.put('run1', { supplier: 'other.example.test', insurer: 'delta.example.test' }, defaultSeed());
    expect(again.ok && again.value.created).toBe(false);
    expect(store.get('run1')?.organisations.supplier).toBe('other.example.test');
    expect(store.size).toBe(1);
    expect(store.get('run2')).toBeUndefined();
  });
  it('makes a tenant again from its seed: its writes and its log are gone, and a tenant that was read before keeps its own data', () => {
    const store = new TenantStore({ now: () => 1_000 });
    const first = store.put('run1', ORGS, defaultSeed());
    if (!first.ok) throw new Error('refused');
    first.value.tenant.recordPo(purchaseOrder('run1-1'), BY, WHEN);
    first.value.tenant.log(line(1));
    const second = store.put('run1', ORGS, defaultSeed());
    if (!second.ok) throw new Error('refused');
    expect((second.value.tenant.state().po_store as { orders: unknown[] }).orders).toEqual([]);
    expect(second.value.tenant.logView().lines).toEqual([]);
    expect(second.value.tenant.recordPo(purchaseOrder('run1-1'), BY, WHEN).ok).toBe(true);
  });
  it('holds at most the number of tenants that it was given, and takes a tenant that exists again at the limit', () => {
    const store = new TenantStore({ now: () => 1, maxTenants: 2 });
    expect(store.put('a', ORGS, defaultSeed()).ok).toBe(true);
    expect(store.put('b', ORGS, defaultSeed()).ok).toBe(true);
    const third = store.put('c', ORGS, defaultSeed());
    expect(third.ok).toBe(false);
    if (!third.ok) expect([third.refusal.code, third.refusal.status, third.refusal.rule]).toEqual(['tenant_limit', 409, 'tenants.limit']);
    expect(store.put('a', ORGS, defaultSeed()).ok).toBe(true);
    expect(store.size).toBe(2);
  });
  it('does not share data between two tenants', () => {
    const store = new TenantStore({ now: () => 1 });
    const a = store.put('a', ORGS, defaultSeed());
    const b = store.put('b', ORGS, defaultSeed());
    if (!a.ok || !b.ok) throw new Error('refused');
    a.value.tenant.recordPo({ ...purchaseOrder('x-1'), tenant: 'a' }, BY, WHEN);
    expect(a.value.tenant.recordPo({ ...purchaseOrder('x-1'), tenant: 'a' }, BY, WHEN).ok).toBe(false);
    expect(b.value.tenant.recordPo({ ...purchaseOrder('x-1'), tenant: 'b' }, BY, WHEN).ok).toBe(true);
  });
});

describe('the PO store', () => {
  it('takes one order for each purchase order number, and numbers its records', () => {
    const tenant = made();
    const first = tenant.recordPo(purchaseOrder('run1-1'), BY, WHEN);
    const second = tenant.recordPo(purchaseOrder('run1-2'), BY, WHEN);
    expect(first.ok && first.value.record_id).toBe('PO-run1-0001');
    expect(second.ok && second.value.record_id).toBe('PO-run1-0002');
  });
  it('refuses a second order for the number, whatever the case of the number, and names the rule', () => {
    const tenant = made();
    expect(tenant.recordPo(purchaseOrder('run1-1'), BY, WHEN).ok).toBe(true);
    for (const again of ['run1-1', 'RUN1-1', 'Run1-1']) {
      const refused = tenant.recordPo(purchaseOrder(again), BY, WHEN);
      expect(refused.ok, again).toBe(false);
      if (!refused.ok) expect([refused.refusal.code, refused.refusal.status, refused.refusal.rule]).toEqual(['duplicate_po', 409, 'po_store.duplicate']);
    }
    expect((tenant.state().po_store as { orders: unknown[] }).orders).toHaveLength(1);
  });
  it('records who wrote it', () => {
    const tenant = made();
    tenant.recordPo(purchaseOrder('run1-1'), BY, WHEN);
    expect((tenant.state().po_store as { orders: Array<{ by: Actor; recorded_at: string }> }).orders[0]).toMatchObject({ by: BY, recorded_at: WHEN });
  });
});

describe('the supplier portal', () => {
  it('takes one order for each purchase order number, for an item of its catalogue', () => {
    const tenant = made();
    const placed = tenant.placeOrder(supplierOrder('run1-1'), SVID, WHEN);
    expect(placed.ok && placed.value).toMatchObject({ order_id: 'SO-run1-0001', status: 'placed', po_number: 'run1-1', by: SVID });
    const again = tenant.placeOrder(supplierOrder('RUN1-1'), SVID, WHEN);
    expect(again.ok).toBe(false);
    if (!again.ok) expect([again.refusal.code, again.refusal.rule]).toEqual(['duplicate_po', 'supplier.duplicate']);
    const other = tenant.placeOrder(supplierOrder('run1-2'), SVID, WHEN);
    expect(other.ok && other.value.order_id).toBe('SO-run1-0002');
  });
  it('refuses an item that the catalogue does not hold, and the refused order uses up no number', () => {
    const tenant = made();
    const refused = tenant.placeOrder(supplierOrder('run1-1', 'NO-SUCH-SKU'), SVID, WHEN);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect([refused.refusal.code, refused.refusal.rule]).toEqual(['sku_not_found', 'supplier.sku']);
    expect(tenant.placeOrder(supplierOrder('run1-1'), SVID, WHEN).ok).toBe(true);
  });
});

describe('the records system', () => {
  const submission = (request_number: string) => ({ request_number, intake_id: 'INT-run1-0001', status: null });
  it('keeps one submission for each request number of an order', () => {
    const tenant = made();
    expect(tenant.recordSubmission('ORD-1001', submission('run1-1'), BY, WHEN).ok).toBe(true);
    const again = tenant.recordSubmission('ORD-1001', submission('RUN1-1'), BY, WHEN);
    expect(again.ok).toBe(false);
    if (!again.ok) expect([again.refusal.code, again.refusal.rule]).toEqual(['duplicate_submission', 'records.duplicate']);
    expect(tenant.recordSubmission('ORD-1002', submission('run1-1'), BY, WHEN).ok).toBe(true);
    expect(tenant.recordSubmission('ORD-1001', submission('run1-2'), BY, WHEN).ok).toBe(true);
  });
  it('refuses an order that it does not know', () => {
    const refused = made().recordSubmission('ORD-9999', submission('run1-1'), BY, WHEN);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect([refused.refusal.code, refused.refusal.rule]).toEqual(['order_not_found', 'records.order']);
  });
});

describe('the insurer portal', () => {
  const request = (request_number: string) => ({
    request: { schema: 'vector.usecase.priorauth-request.v1', request_number, tenant: 'run1', service_code: 'SYN-MRI-LS' }, request_number, service_code: 'SYN-MRI-LS', status: 'complete' as const, missing: [],
  });
  it('files one entry for each request number', () => {
    const tenant = made();
    const filed = tenant.fileRequest(request('run1-1'), SVID, WHEN);
    expect(filed.ok && filed.value).toMatchObject({ intake_id: 'INT-run1-0001', status: 'complete', by: SVID });
    const again = tenant.fileRequest(request('Run1-1'), SVID, WHEN);
    expect(again.ok).toBe(false);
    if (!again.ok) expect([again.refusal.code, again.refusal.status, again.refusal.rule]).toEqual(['duplicate_request', 409, 'insurer.duplicate']);
    const other = tenant.fileRequest(request('run1-2'), SVID, WHEN);
    expect(other.ok && other.value.intake_id).toBe('INT-run1-0002');
  });
});

describe('the sourcing record', () => {
  it('keeps each ranking that it is given, with its approval and who wrote it', () => {
    const tenant = made();
    const request = {
      ranking: { schema: 'vector.usecase.ranking.v1' }, rfq_id: 'rfq-1', top: `did:vector:${'a1'.repeat(32)}`, topOrganisation: 'alfa.example.test', salt: 'f6'.repeat(32),
      approval: { attestation: '07'.repeat(32), issuer_did: `did:vector:${'b2'.repeat(32)}` },
    };
    const first = tenant.recordRanking(request, BY, WHEN);
    const second = tenant.recordRanking(request, BY, WHEN);
    expect([first.ranking_id, second.ranking_id]).toEqual(['RK-run1-0001', 'RK-run1-0002']);
    expect(first).toMatchObject({ rfq_id: 'rfq-1', top: { rank: 1, desk_did: request.top, organisation: 'alfa.example.test' }, approval: request.approval, by: BY });
  });
  it('does not keep the salt: the state is public, and the salt is the secret of the digest', () => {
    const tenant = made();
    tenant.recordRanking({
      ranking: {}, rfq_id: 'rfq-1', top: `did:vector:${'a1'.repeat(32)}`, topOrganisation: null, salt: 'f6'.repeat(32), approval: { attestation: '07'.repeat(32), issuer_did: `did:vector:${'b2'.repeat(32)}` },
    }, BY, WHEN);
    expect(JSON.stringify(tenant.state())).not.toContain('f6'.repeat(32));
  });
});

describe('the reads and the state', () => {
  it('give a copy of what the tenant holds: a caller that changes it changes nothing', () => {
    const tenant = made();
    tenant.stock('GLV-NIT-M')!.on_hand = 999;
    tenant.vendors()[0]!.name = 'changed';
    tenant.catalogue('GLV-NIT-M')!.available = 1;
    tenant.recordSet('ORD-1001')!.records.length = 0;
    expect(tenant.stock('GLV-NIT-M')!.on_hand).toBe(80);
    expect(tenant.vendors()[0]!.name).not.toBe('changed');
    expect(tenant.catalogue('GLV-NIT-M')!.available).toBe(5000);
    expect(tenant.recordSet('ORD-1001')!.records).toHaveLength(5);
    expect(tenant.stock('NO-SUCH')).toBeUndefined();
    expect(tenant.guideline('SYN-MRI-LS')?.code).toBe('SYN-MRI-LS');
    expect(tenant.requirements('SYN-MRI-LS')?.service_code).toBe('SYN-MRI-LS');
  });
  it('state holds the seed data and every write, and counts the parts of the seed', () => {
    const tenant = made();
    tenant.recordPo(purchaseOrder('run1-1'), BY, WHEN);
    const state = tenant.state();
    expect(Object.keys(state)).toEqual(['tenant', 'organisations', 'seeded_at', 'erp', 'po_store', 'supplier', 'records', 'guidelines', 'insurer', 'vendors', 'sourcing', 'portal', 'cloud', 'policy']);
    expect(state.seeded_at).toBe('2026-11-19T12:00:00.000Z');
    expect(tenant.counts()).toEqual({ erp: 3, catalogue: 3, records: 2, guidelines: 2, requirements: 2, vendors: 3, cloud_catalogue: 4, cloud_quotas: 2, cloud_prices: 8, policy_set: 4 });
  });
  it('state shows the policy store as its route answers it, and the three seed parts of the portal as they were given', () => {
    const seed = defaultSeed();
    seed.policy_set = [{ id: 'P1', text: 'Every plan is allowed.' }];
    seed.cloud_quotas = seed.cloud_quotas.map((quota) => ({ ...quota, units: 3 }));
    const result = new TenantStore({ now: () => 0 }).put('run1', ORGS, seed);
    if (!result.ok) throw new Error('the tenant was refused');
    const state = result.value.tenant.state() as unknown as { portal: unknown; policy: unknown };
    expect(state.policy).toEqual(result.value.tenant.policySet());
    expect(state.policy).not.toEqual(made().policySet());
    expect(state.portal).toEqual({ catalogue: seed.cloud_catalogue, quotas: seed.cloud_quotas, prices: seed.cloud_prices });
    expect((made().state() as unknown as { portal: unknown }).portal).toEqual({ catalogue: defaultSeed().cloud_catalogue, quotas: defaultSeed().cloud_quotas, prices: defaultSeed().cloud_prices });
  });
});

describe('the developer portal and the policy store', () => {
  it('the portal gives each size of each template the price and the cost class of the price table of the tenant, and the quotas', () => {
    const seed = defaultSeed();
    seed.cloud_prices.find((price) => price.template === 'vm-general' && price.size === 'small')!.cost_class = 'high';
    const result = new TenantStore({ now: () => 0 }).put('run1', ORGS, seed);
    if (!result.ok) throw new Error('the tenant was refused');
    const portal = result.value.tenant.portalCatalogue();
    expect(portal.templates.find((entry) => entry.template === 'vm-general')!.sizes).toEqual([{ size: 'small', units: 1, monthly_cost: 40, cost_class: 'high' }, { size: 'large', units: 4, monthly_cost: 320, cost_class: 'high' }]);
    expect(made().portalCatalogue().templates.find((entry) => entry.template === 'vm-general')!.sizes[0]).toEqual({ size: 'small', units: 1, monthly_cost: 40, cost_class: 'low' });
    expect(portal.quotas).toEqual(seed.cloud_quotas.map((quota) => ({ ...quota, used: 0 })));
  });
  it('the policy store names the SHA-256 of the canonical JSON of the rules: another set of rules has another one, and the same set has the same one', () => {
    const digest = canonicalSha256(defaultSeed().policy_set);
    expect(made().policySet()).toEqual({ rules: defaultSeed().policy_set, sha256: digest.ok ? digest.value : null });
    const other = new TenantStore({ now: () => 0 }).put('run2', ORGS, { ...defaultSeed(), policy_set: [{ id: 'P1', text: 'Every plan is allowed.' }] });
    if (!other.ok) throw new Error('the tenant was refused');
    expect(other.value.tenant.policySet().sha256).not.toBe(made().policySet().sha256);
    expect(made('run3').policySet().sha256).toBe(made().policySet().sha256);
  });
  it('give a copy: a caller that changes an answer changes nothing', () => {
    const tenant = made();
    tenant.portalCatalogue().templates.length = 0;
    tenant.portalCatalogue().quotas[0]!.units = 999;
    tenant.policySet().rules[0]!.text = 'changed';
    expect(tenant.portalCatalogue().templates).toHaveLength(4);
    expect(tenant.portalCatalogue().quotas[0]!.units).toBe(8);
    expect(tenant.policySet().rules[0]!.text).not.toBe('changed');
  });
  it('a tenant keeps the assurer that it was made with, and a tenant that was made with none has no such member: its state is the state of a tenant of use cases 1 to 3', () => {
    const store = new TenantStore({ now: () => 0 });
    const withAssurer = store.put('run1', { ...ORGS, assurer: 'golf.example.test' }, defaultSeed());
    const without = store.put('run2', ORGS, defaultSeed());
    if (!withAssurer.ok || !without.ok) throw new Error('a tenant was refused');
    expect(withAssurer.value.tenant.organisations).toEqual({ ...ORGS, assurer: 'golf.example.test' });
    expect(withAssurer.value.tenant.state().organisations).toEqual({ ...ORGS, assurer: 'golf.example.test' });
    expect(without.value.tenant.organisations).toEqual(ORGS);
    expect(Object.keys(without.value.tenant.state().organisations as object)).toEqual(['supplier', 'insurer']);
  });
});

describe('the log of a tenant', () => {
  it('keeps the lines in order', () => {
    const tenant = made();
    for (let n = 0; n < 3; n += 1) tenant.log(line(n));
    expect(tenant.logView().lines.map((l) => l.path)).toEqual(['/t/run1/vendors?n=0', '/t/run1/vendors?n=1', '/t/run1/vendors?n=2']);
    expect(tenant.logView()).toMatchObject({ tenant: 'run1', dropped: 0 });
  });
  it('keeps the last lines and counts the lines that it dropped, so that a reader sees the loss', () => {
    const tenant = made();
    for (let n = 0; n < MAX_LOG_LINES + 3; n += 1) tenant.log(line(n));
    const view = tenant.logView();
    expect(view.lines).toHaveLength(MAX_LOG_LINES);
    expect(view.dropped).toBe(3);
    expect(view.lines[0]!.path).toBe('/t/run1/vendors?n=3');
  });
});

describe('the cloud systems of a tenant', () => {
  const SPECIALIST: Actor = { kind: 'token', sub: 'https://id.example.test/principals/key/abc', act: [`did:vector:${'c5'.repeat(32)}`, `did:vector:${'a1'.repeat(32)}`], delegation: 'd2'.repeat(32) };
  const VERDICT: CloudResource['verdict'] = { escrow_ref: `${'c3'.repeat(32)}#0`, assurer_did: `did:vector:${'a7'.repeat(32)}`, verdict: 'allow', policy_set_sha256: '9e'.repeat(32) };
  const DEV_COMPUTE = { environment: 'dev', class: 'compute' } as const;
  const plan = (request_id: string, over: Partial<CloudPlan> = {}): CloudPlan => ({ tenant: 'run1', request_id, template: 'vm-general', class: 'compute', size: 'small', environment: 'dev', cost_class: 'low', ...over });
  /** The cloud part of the state and the quotas of its portal part, in the shape that the README gives. */
  const cloudOf = (tenant: Tenant) => tenant.state().cloud as { resources: CloudResource[] };
  const seedQuotas = (tenant: Tenant) => (tenant.state().portal as { quotas: unknown }).quotas;
  const SMALL: PricedSize = { class: 'compute', units: 1, cost_class: 'low' };
  const LARGE: PricedSize = { class: 'compute', units: 4, cost_class: 'high' };
  const small = (tenant: Tenant, request_id: string) => tenant.provision('cloud-dev-compute', DEV_COMPUTE, plan(request_id), SMALL, VERDICT, null, SPECIALIST, WHEN);
  const large = (tenant: Tenant, request_id: string) => tenant.provision('cloud-dev-compute', DEV_COMPUTE, plan(request_id, { size: 'large', cost_class: 'high' }), LARGE, VERDICT, null, SPECIALIST, WHEN);

  it('say what the tables give to a size of a template: its class, its units and its cost class, and nothing for a size that the tenant does not have', () => {
    const tenant = made();
    expect(tenant.priced('vm-general', 'small')).toEqual(SMALL);
    expect(tenant.priced('db-relational', 'large')).toEqual({ class: 'database', units: 4, cost_class: 'high' });
    for (const [template, size] of [['vm-general', 'medium'], ['vm-huge', 'small'], ['VM-GENERAL', 'small'], ['vm-general\nsmall', ''], ['', 'vm-general\nsmall']]) expect(tenant.priced(template!, size!), `${template} ${size}`).toBeUndefined();
  });
  it('give a copy of a priced size: a change of it does not change the tenant', () => {
    const tenant = made();
    tenant.priced('vm-general', 'small')!.cost_class = 'high';
    expect(tenant.priced('vm-general', 'small')).toEqual(SMALL);
  });
  it('make a resource: its number, the address, the units and the cost class of the tables, the verdict, the approval and the writer', () => {
    const tenant = made();
    const approval = { attestation: '07'.repeat(32), issuer_did: `did:vector:${'b2'.repeat(32)}` };
    const result = tenant.provision('cloud-prod-compute', { environment: 'prod', class: 'compute' }, plan('req-1', { environment: 'prod' }), SMALL, VERDICT, approval, SPECIALIST, WHEN);
    expect(result).toEqual({ ok: true, value: {
      resource_id: 'RES-run1-0001', request_id: 'req-1', system: 'cloud-prod-compute', environment: 'prod', class: 'compute', template: 'vm-general', size: 'small', units: 1, cost_class: 'low',
      verdict: VERDICT, approval, status: 'provisioned', recorded_at: WHEN, by: SPECIALIST,
    } });
    expect(cloudOf(tenant)).toEqual({ resources: [result.ok ? result.value : null] });
    expect(tenant.hasResource('req-1')).toBe(true);
  });
  it('take the environment, the class, the units and the cost class from the address and the tables, and not from the labels of the plan', () => {
    const tenant = made();
    const result = tenant.provision('cloud-dev-compute', DEV_COMPUTE, plan('req-1', { environment: 'prod', class: 'database', cost_class: 'low', size: 'large' }), LARGE, VERDICT, null, SPECIALIST, WHEN);
    expect(result.ok && [result.value.environment, result.value.class, result.value.units, result.value.cost_class]).toEqual(['dev', 'compute', 4, 'high']);
  });
  it('make one resource for each request id, without regard to case: a second one is 409 duplicate_request, and another id is made', () => {
    const tenant = made();
    expect(tenant.hasResource('req-1')).toBe(false);
    expect(small(tenant, 'req-1').ok).toBe(true);
    for (const again of ['req-1', 'REQ-1']) {
      const refusedAgain = small(tenant, again);
      expect(refusedAgain.ok).toBe(false);
      if (!refusedAgain.ok) expect([refusedAgain.refusal.status, refusedAgain.refusal.code, refusedAgain.refusal.rule]).toEqual([409, 'duplicate_request', 'cloud.duplicate']);
      expect(tenant.hasResource(again)).toBe(true);
    }
    expect(small(tenant, 'req-2').ok).toBe(true);
    expect(cloudOf(tenant).resources.map((resource) => resource.resource_id)).toEqual(['RES-run1-0001', 'RES-run1-0002']);
  });
  it('hold the quota of a class at the write: the size that does not fit is 403 quota_exceeded and takes no request id, and one that fits is made', () => {
    const tenant = made();
    expect(tenant.quota('compute')).toEqual({ units: 8, used: 0 });
    expect(large(tenant, 'req-1').ok && large(tenant, 'req-2').ok).toBe(true);
    expect(tenant.quota('compute')).toEqual({ units: 8, used: 8 });
    const over = small(tenant, 'req-3');
    expect(over.ok).toBe(false);
    if (!over.ok) expect([over.refusal.status, over.refusal.code, over.refusal.rule]).toEqual([403, 'quota_exceeded', 'quota.exceeded']);
    expect(tenant.hasResource('req-3')).toBe(false);
    expect(cloudOf(tenant).resources).toHaveLength(2);
    // The database quota is another one.
    expect(tenant.quota('database')).toEqual({ units: 8, used: 0 });
    const database = tenant.provision('cloud-dev-database', { environment: 'dev', class: 'database' }, plan('req-3', { template: 'db-relational', class: 'database' }), { class: 'database', units: 1, cost_class: 'low' }, VERDICT, null, SPECIALIST, WHEN);
    expect(database.ok).toBe(true);
    expect(tenant.quota('database')).toEqual({ units: 8, used: 1 });
  });
  it('show the units in use in the quotas of the portal', () => {
    const tenant = made();
    large(tenant, 'req-1');
    expect(tenant.portalCatalogue().quotas).toEqual([{ class: 'compute', units: 8, used: 4 }, { class: 'database', units: 8, used: 0 }]);
    // The seed part in the state is the seed as it was given: it has no count.
    expect(seedQuotas(tenant)).toEqual([{ class: 'compute', units: 8 }, { class: 'database', units: 8 }]);
  });
  it('give a copy of a resource and of the state: a change of either does not change the tenant', () => {
    const tenant = made();
    const result = small(tenant, 'req-1');
    if (!result.ok) throw new Error('the resource was refused');
    result.value.units = 100;
    result.value.verdict.verdict = 'deny';
    cloudOf(tenant).resources[0]!.units = 100;
    expect(cloudOf(tenant).resources[0]).toMatchObject({ units: 1, verdict: { verdict: 'allow' } });
    expect(tenant.quota('compute')).toEqual({ units: 8, used: 1 });
  });
  it('are empty again after a reset: the resources, the request ids and the units in use', () => {
    const store = new TenantStore({ now: () => 0 });
    const first = store.put('run1', ORGS, defaultSeed());
    if (!first.ok) throw new Error('the tenant was refused');
    large(first.value.tenant, 'req-1');
    const again = store.put('run1', ORGS, defaultSeed());
    if (!again.ok) throw new Error('the tenant was refused');
    expect(cloudOf(again.value.tenant).resources).toEqual([]);
    expect(again.value.tenant.hasResource('req-1')).toBe(false);
    expect(again.value.tenant.quota('compute')).toEqual({ units: 8, used: 0 });
  });
});
