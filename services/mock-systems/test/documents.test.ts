// The bodies of the writes. Each reader gives a new object with the fields that it knows. A document that names another tenant than the one of the URL is refused. Each refusal has its
// accepted twin, and a value of the wrong type is an error that names its path.
import { describe, expect, it } from 'vitest';
import { parseCloudRequest, parseIntake, parsePurchaseOrder, parseRanking, parseSubmission, parseSupplierOrder } from '../src/documents.ts';
import { Invalid } from '../src/validate.ts';

const DID_A = `did:vector:${'a1'.repeat(32)}`;
const DID_B = `did:vector:${'b2'.repeat(32)}`;
const REF = `${'c3'.repeat(32)}#0`;

const problem = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(Invalid);
    return (error as Invalid).message;
  }
  throw new Error('the document was accepted');
};

const purchaseOrder = () => ({
  schema: 'vector.usecase.po.v1', po_number: 'run1-1', tenant: 'run1', sku: 'GLV-NIT-M', lot: 'lot-medium', quantity: 50, needed_by: '2026-12-01', supplier_did: DID_A, advert_ref: REF,
  stock_reading_sha256: 'd4'.repeat(32),
});

describe('the purchase order of the PO store', () => {
  it('is read field by field', () => {
    expect(parsePurchaseOrder(purchaseOrder(), 'run1')).toEqual(purchaseOrder());
  });
  it('refuses another tenant, another schema, a field that is not named and a missing field', () => {
    expect(problem(() => parsePurchaseOrder(purchaseOrder(), 'run2'))).toBe('body.tenant must be the tenant of the URL');
    expect(problem(() => parsePurchaseOrder({ ...purchaseOrder(), schema: 'vector.usecase.po.v2' }, 'run1'))).toBe('body.schema must be vector.usecase.po.v1');
    expect(problem(() => parsePurchaseOrder({ ...purchaseOrder(), note: 'x' }, 'run1'))).toBe('body.note is not a field of this object');
    const { lot: _lot, ...short } = purchaseOrder();
    expect(problem(() => parsePurchaseOrder(short, 'run1'))).toBe('body.lot is required');
  });
  it('refuses a value of the wrong type or form', () => {
    expect(problem(() => parsePurchaseOrder({ ...purchaseOrder(), quantity: '50' }, 'run1'))).toBe('body.quantity must be a whole number from 1 to 1000000');
    expect(problem(() => parsePurchaseOrder({ ...purchaseOrder(), quantity: 0 }, 'run1'))).toBe('body.quantity must be a whole number from 1 to 1000000');
    expect(problem(() => parsePurchaseOrder({ ...purchaseOrder(), lot: 'lot-huge' }, 'run1'))).toBe('body.lot must be one of lot-small, lot-medium, lot-large');
    expect(problem(() => parsePurchaseOrder({ ...purchaseOrder(), needed_by: '2026-12-32' }, 'run1'))).toBe('body.needed_by must be a date that exists');
    expect(problem(() => parsePurchaseOrder({ ...purchaseOrder(), supplier_did: 'did:vector:x' }, 'run1'))).toMatch(/^body\.supplier_did must be a DID/);
    expect(problem(() => parsePurchaseOrder({ ...purchaseOrder(), advert_ref: 'abc#0' }, 'run1'))).toMatch(/^body\.advert_ref must be a reference/);
    expect(problem(() => parsePurchaseOrder({ ...purchaseOrder(), po_number: 'a b' }, 'run1'))).toMatch(/^body\.po_number must be 1 to 64/);
  });
});

describe('the order of the supplier portal', () => {
  const order = () => ({ po_number: 'run1-1', po_sha256: 'e5'.repeat(32), sku: 'GLV-NIT-M', lot: 'lot-medium', quantity: 50, ship_by: '2026-11-28' });
  it('is read field by field', () => {
    expect(parseSupplierOrder(order())).toEqual(order());
  });
  it('refuses the wrong type, a field that is not named and a lot that is not one of the three', () => {
    expect(problem(() => parseSupplierOrder({ ...order(), quantity: 50.5 }))).toBe('body.quantity must be a whole number from 1 to 1000000');
    expect(problem(() => parseSupplierOrder({ ...order(), tenant: 'run1' }))).toBe('body.tenant is not a field of this object');
    expect(problem(() => parseSupplierOrder({ ...order(), lot: 'medium' }))).toBe('body.lot must be one of lot-small, lot-medium, lot-large');
  });
});

describe('the submission of the records system', () => {
  it('has a request number and an intake reference, and a status or none', () => {
    expect(parseSubmission({ request_number: 'run1-1', intake_id: 'INT-run1-0001' })).toEqual({ request_number: 'run1-1', intake_id: 'INT-run1-0001', status: null });
    expect(parseSubmission({ request_number: 'run1-1', intake_id: 'INT-run1-0001', status: 'incomplete' }).status).toBe('incomplete');
  });
  it('refuses a status that is not one of the two, and a missing reference', () => {
    expect(problem(() => parseSubmission({ request_number: 'run1-1', intake_id: 'INT-run1-0001', status: 'done' }))).toBe('body.status must be one of complete, incomplete');
    expect(problem(() => parseSubmission({ request_number: 'run1-1' }))).toBe('body.intake_id is required');
  });
});

describe('the request of the insurer portal', () => {
  const request = () => ({ schema: 'vector.usecase.priorauth-request.v1', request_number: 'run1-1', tenant: 'run1', service_code: 'SYN-MRI-LS', justification: 'text' });
  it('keeps the request as it came, and reads the status and the list of what is missing', () => {
    const body = { request: request(), status: 'incomplete', missing: ['R3'] };
    const parsed = parseIntake(body, 'run1');
    expect(parsed.request).toBe(body.request);
    expect(parsed).toMatchObject({ request_number: 'run1-1', service_code: 'SYN-MRI-LS', status: 'incomplete', missing: ['R3'] });
  });
  it('refuses another tenant, another schema, a status that is not one of the two and a list that is a text', () => {
    expect(problem(() => parseIntake({ request: request(), status: 'complete', missing: [] }, 'run2'))).toBe('body.request.tenant must be the tenant of the URL');
    expect(problem(() => parseIntake({ request: { ...request(), schema: 'x' }, status: 'complete', missing: [] }, 'run1'))).toBe('body.request.schema must be vector.usecase.priorauth-request.v1');
    expect(problem(() => parseIntake({ request: request(), status: 'maybe', missing: [] }, 'run1'))).toBe('body.status must be one of complete, incomplete');
    expect(problem(() => parseIntake({ request: request(), status: 'complete', missing: 'R3' }, 'run1'))).toBe('body.missing must be a list');
    expect(problem(() => parseIntake({ request: 'text', status: 'complete', missing: [] }, 'run1'))).toBe('body.request must be a JSON object');
  });
});

describe('the ranking of the sourcing record', () => {
  const ranking = () => ({
    schema: 'vector.usecase.ranking.v1', rfq_id: 'rfq-1', tenant: 'run1', ranked: [{ rank: 2, desk_did: DID_B, organisation: 'bravo.example.org' }, { rank: 1, desk_did: DID_A, organisation: 'alfa.example.org' }], excluded: [],
  });
  const body = () => ({ ranking: ranking(), salt: 'f6'.repeat(32), approval: { attestation: '07'.repeat(32), issuer_did: DID_B } });

  it('takes the supplier of rank 1, and keeps the ranking exactly as it was sent: its digest depends on it', () => {
    const sent = body();
    const parsed = parseRanking(sent, 'run1');
    expect(parsed.ranking).toBe(sent.ranking);
    expect(parsed).toMatchObject({ rfq_id: 'rfq-1', top: DID_A, topOrganisation: 'alfa.example.org', salt: 'f6'.repeat(32), approval: { attestation: '07'.repeat(32), issuer_did: DID_B } });
  });
  it('takes a null approval as null, so that the route can refuse it', () => {
    expect(parseRanking({ ...body(), approval: null }, 'run1').approval).toBeNull();
  });
  it('refuses a body with no approval field: null says that none was given, and a missing field says nothing', () => {
    const { approval: _approval, ...without } = body();
    expect(problem(() => parseRanking(without, 'run1'))).toBe('body.approval is required');
  });
  it('refuses another tenant, another schema, no entry of rank 1, two of them, and two entries of one rank', () => {
    expect(problem(() => parseRanking(body(), 'run2'))).toBe('body.ranking.tenant must be the tenant of the URL');
    expect(problem(() => parseRanking({ ...body(), ranking: { ...ranking(), schema: 'x' } }, 'run1'))).toBe('body.ranking.schema must be vector.usecase.ranking.v1');
    expect(problem(() => parseRanking({ ...body(), ranking: { ...ranking(), ranked: [{ rank: 2, desk_did: DID_A }] } }, 'run1'))).toBe('body.ranking.ranked must have one entry with rank 1');
    expect(problem(() => parseRanking({ ...body(), ranking: { ...ranking(), ranked: [{ rank: 1, desk_did: DID_A }, { rank: 1, desk_did: DID_B }] } }, 'run1'))).toBe('body.ranking.ranked has the rank 1 two times');
    expect(problem(() => parseRanking({ ...body(), ranking: { ...ranking(), ranked: [] } }, 'run1'))).toBe('body.ranking.ranked must have 1 to 20 items');
  });
  it('refuses a rank that is not a whole number, a desk that is no DID, a salt that is not 64 hex characters, and an approval of the wrong form', () => {
    expect(problem(() => parseRanking({ ...body(), ranking: { ...ranking(), ranked: [{ rank: '1', desk_did: DID_A }] } }, 'run1'))).toBe('body.ranking.ranked[0].rank must be a whole number from 1 to 1000');
    expect(problem(() => parseRanking({ ...body(), ranking: { ...ranking(), ranked: [{ rank: 1, desk_did: 'did:vector:abc' }] } }, 'run1'))).toMatch(/^body\.ranking\.ranked\[0\]\.desk_did must be a DID/);
    expect(problem(() => parseRanking({ ...body(), salt: 'abc' }, 'run1'))).toBe('body.salt must have 64 characters');
    expect(problem(() => parseRanking({ ...body(), salt: 'zz'.repeat(32) }, 'run1'))).toBe('body.salt must be 64 lower case hex characters');
    expect(problem(() => parseRanking({ ...body(), approval: { attestation: '07'.repeat(32) } }, 'run1'))).toBe('body.approval.issuer_did is required');
    expect(problem(() => parseRanking({ ...body(), approval: 'yes' }, 'run1'))).toBe('body.approval must be a JSON object');
    expect(problem(() => parseRanking({ ...body(), approval: { attestation: '07'.repeat(32), issuer_did: DID_B, extra: 1 } }, 'run1'))).toBe('body.approval.extra is not a field of this object');
  });
});

const cloudPlan = () => ({ tenant: 'run1', request_id: 'req-1', template: 'vm-general', class: 'compute', size: 'small', environment: 'dev', cost_class: 'low' });
const verdictRecord = () => ({ escrow_ref: REF, receipt: { job: 'a synthetic receipt', response_hash: '8d'.repeat(32) }, receipt_signature: 'c2lnbmF0dXJl', result: '{"verdict":"allow"}' });
const cloudRequest = () => ({
  document: { schema: 'vector.usecase.cloud-plan.v1', plan: cloudPlan(), verdict_record: verdictRecord() as ReturnType<typeof verdictRecord> | null }, salt: 'f6'.repeat(32),
  approval: { attestation: '07'.repeat(32), issuer_did: DID_B } as { attestation: string; issuer_did: string } | null,
});

describe('the request of a cloud system', () => {
  it('is read: the plan with its seven members, the verdict record, the salt and the approval, and the document and the plan are the objects that were sent', () => {
    const sent = cloudRequest();
    const read = parseCloudRequest(sent, 'run1');
    expect(read.plan).toEqual(cloudPlan());
    expect(read.verdictRecord).toEqual(verdictRecord());
    expect([read.salt, read.approval]).toEqual(['f6'.repeat(32), { attestation: '07'.repeat(32), issuer_did: DID_B }]);
    // The approval check hashes the document and the verdict names the hash of the plan, so neither is built again.
    expect(read.document).toBe(sent.document);
    expect(read.planDocument).toBe(sent.document.plan);
  });
  it('takes a null verdict record and a null approval: the route decides what a plan with none gets', () => {
    const sent = cloudRequest();
    sent.document.verdict_record = null;
    sent.approval = null;
    const read = parseCloudRequest(sent, 'run1');
    expect([read.verdictRecord, read.approval]).toEqual([null, null]);
  });
  it('refuses another tenant, another schema, a member that is not named and a member that is missing, each with its path', () => {
    const sent = cloudRequest();
    expect(problem(() => parseCloudRequest(sent, 'run2'))).toContain('body.document.plan.tenant');
    expect(problem(() => parseCloudRequest({ ...sent, document: { ...sent.document, schema: 'vector.usecase.po.v1' } }, 'run1'))).toContain('body.document.schema');
    expect(problem(() => parseCloudRequest({ ...sent, note: 'x' }, 'run1'))).toContain('body.note');
    expect(problem(() => parseCloudRequest({ ...sent, document: { ...sent.document, note: 'x' } }, 'run1'))).toContain('body.document.note');
    expect(problem(() => parseCloudRequest({ ...sent, document: { ...sent.document, plan: { ...cloudPlan(), region: 'north' } } }, 'run1'))).toContain('body.document.plan.region');
    expect(problem(() => parseCloudRequest({ document: sent.document, salt: sent.salt }, 'run1'))).toContain('body.approval');
    expect(problem(() => parseCloudRequest({ ...sent, document: { schema: sent.document.schema, plan: cloudPlan() } }, 'run1'))).toContain('body.document.verdict_record');
    for (const member of Object.keys(cloudPlan())) {
      const plan: Record<string, unknown> = cloudPlan();
      delete plan[member];
      expect(problem(() => parseCloudRequest({ ...sent, document: { ...sent.document, plan } }, 'run1')), member).toContain(`body.document.plan.${member}`);
    }
    expect(parseCloudRequest(sent, 'run1').plan.tenant).toBe('run1');
  });
  it.each([
    ['environment', 'staging'], ['environment', 'PROD'], ['class', 'storage'], ['cost_class', 'medium'], ['cost_class', 1], ['request_id', ''], ['request_id', 'a b'], ['template', '../x'], ['size', 5],
    ['tenant', 'Run1'], ['tenant', 'run_1'], ['tenant', '-run1'], ['tenant', 7],
  ])('refuses the plan member %s with the value %j, and takes the plan with the value of the list', (member, value) => {
    const sent = cloudRequest();
    expect(problem(() => parseCloudRequest({ ...sent, document: { ...sent.document, plan: { ...cloudPlan(), [member]: value } } }, 'run1'))).toContain(`body.document.plan.${member}`);
    expect(parseCloudRequest(sent, 'run1').plan).toEqual(cloudPlan());
  });
  it('takes each environment, each class and each cost class of its list: the route compares them with the address and the price table', () => {
    for (const over of [{ environment: 'prod' }, { class: 'database' }, { cost_class: 'high' }]) {
      const sent = cloudRequest();
      expect(parseCloudRequest({ ...sent, document: { ...sent.document, plan: { ...cloudPlan(), ...over } } }, 'run1').plan).toEqual({ ...cloudPlan(), ...over });
    }
  });
  it.each([
    ['escrow_ref', 'abc'], ['escrow_ref', undefined], ['receipt', 'a text'], ['receipt', ['a list']], ['receipt', null], ['receipt_signature', ''], ['receipt_signature', 'with a space'],
    ['receipt_signature', 'x'.repeat(1025)], ['result', 5], ['result', ''], ['result', 'x'.repeat(200_001)], ['result', '{"reason":"cafe\u0301"}'],
  ])('refuses the verdict record member %s with the value %j, and takes the record that is right', (member, value) => {
    const sent = cloudRequest();
    const record: Record<string, unknown> = { ...verdictRecord(), [member]: value };
    if (value === undefined) delete record[member];
    expect(problem(() => parseCloudRequest({ ...sent, document: { ...sent.document, verdict_record: record } }, 'run1'))).toContain(`body.document.verdict_record.${member}`);
    expect(parseCloudRequest(sent, 'run1').verdictRecord).toEqual(verdictRecord());
  });
  it('refuses a verdict record with a member that is not named, a salt that is no hash and an approval of another form', () => {
    const sent = cloudRequest();
    expect(problem(() => parseCloudRequest({ ...sent, document: { ...sent.document, verdict_record: { ...verdictRecord(), verification: {} } } }, 'run1'))).toContain('body.document.verdict_record.verification');
    expect(problem(() => parseCloudRequest({ ...sent, salt: 'abc' }, 'run1'))).toContain('body.salt');
    expect(problem(() => parseCloudRequest({ ...sent, approval: { attestation: '07'.repeat(32) } }, 'run1'))).toContain('body.approval.issuer_did');
    expect(problem(() => parseCloudRequest({ ...sent, approval: { attestation: 'abc', issuer_did: DID_B } }, 'run1'))).toContain('body.approval.attestation');
    expect(problem(() => parseCloudRequest({ ...sent, approval: 'yes' }, 'run1'))).toContain('body.approval');
  });
  it('refuses a tenant of the plan that has not the form of a tenant with the words of the form, and a tenant of the right form that is not the tenant of the URL with the words of the URL', () => {
    const sent = cloudRequest();
    const withTenant = (tenant: string) => ({ ...sent, document: { ...sent.document, plan: { ...cloudPlan(), tenant } } });
    expect(problem(() => parseCloudRequest(withTenant('Run1'), 'Run1'))).toBe('body.document.plan.tenant must be 1 to 48 lower case letters, digits or hyphens, and start with a letter or a digit');
    expect(problem(() => parseCloudRequest(withTenant('run2'), 'run1'))).toBe('body.document.plan.tenant must be the tenant of the URL');
    expect(parseCloudRequest(withTenant('run2'), 'run2').plan.tenant).toBe('run2');
  });
  it('refuses an answer of the assurer that is not in the NFC form, and takes the same answer in that form: the receipt names the hash of its bytes', () => {
    const sent = cloudRequest();
    const withResult = (result: string) => ({ ...sent, document: { ...sent.document, verdict_record: { ...verdictRecord(), result } } });
    expect(problem(() => parseCloudRequest(withResult('{"reason":"cafe\u0301"}'), 'run1'))).toBe('body.document.verdict_record.result must be in the NFC form');
    expect(parseCloudRequest(withResult('{"reason":"caf\u00e9"}'), 'run1').verdictRecord?.result).toBe('{"reason":"caf\u00e9"}');
  });
  it('takes an answer of the assurer of 200,000 characters and a signature of 1,024', () => {
    const sent = cloudRequest();
    const record = { ...verdictRecord(), result: 'x'.repeat(200_000), receipt_signature: 'x'.repeat(1024) };
    expect(parseCloudRequest({ ...sent, document: { ...sent.document, verdict_record: record } }, 'run1').verdictRecord?.result).toHaveLength(200_000);
  });
});
