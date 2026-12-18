// packages/usecase-kit/test/cloud/document.test.ts: the proposal document of use case 4 (cloud provisioning): the plan and the record of its verdict. The hirer approves its digest, and a cloud system
// reads it. The parser takes what a cloud system of the mock service takes for a document with a verdict record, and no more. Each refusal has an accepted twin.
import { describe, expect, it } from 'vitest';
import { DOCUMENT_SCHEMAS, makeProposal, proposalDigest } from '@vsa/usecase-kit/protocol';
import {
  CLOUD_PLAN_MEMBERS, CLOUD_PLAN_SCHEMA, MAX_VERDICT_RESULT_CHARS, VERDICT_RECORD_MEMBERS, buildCloudPlanDocument, parseCloudPlanDocument, parsePlan, parseVerdict, parseVerdictRecord, parseVerdictText,
  planSha256,
} from '@vsa/usecase-kit/cloud';
import type { CloudPlan, VerdictDelivery } from '@vsa/usecase-kit/cloud';
import type { Json } from './support.ts';
import { ESCROW_REF, KELVIN, MARKER, NFC, NFD, change, expectRefused, must, plan, receipt, verdict } from './support.ts';

const SALT = '33'.repeat(32);
const PLAN: CloudPlan = must(parsePlan(plan()));
/** The answer text of the Policy Desk: the JSON text of the copy of its verdict. */
const RESULT = JSON.stringify(must(parseVerdict(verdict(must(planSha256(PLAN))))));
const record = (over: Json = {}): Json => ({ escrow_ref: ESCROW_REF, receipt: receipt(), receipt_signature: 'cd'.repeat(64), result: RESULT, ...over });
const document = (over: Json = {}): Json => ({ schema: 'vector.usecase.cloud-plan.v1', plan: plan(), verdict_record: record(), ...over });
const delivery = (over: Partial<VerdictDelivery> = {}): VerdictDelivery => ({ escrow_ref: ESCROW_REF, receipt: receipt() as VerdictDelivery['receipt'], receipt_signature: 'cd'.repeat(64), text: RESULT, ...over });

describe('the names of the document', () => {
  it('are the document schema of the use case, the members in their order, and the limit of the answer text', () => {
    expect(CLOUD_PLAN_SCHEMA).toBe('vector.usecase.cloud-plan.v1');
    expect(CLOUD_PLAN_SCHEMA).toBe(DOCUMENT_SCHEMAS['cloud-provisioning']);
    expect([...CLOUD_PLAN_MEMBERS]).toStrictEqual(['schema', 'plan', 'verdict_record']);
    expect([...VERDICT_RECORD_MEMBERS]).toStrictEqual(['escrow_ref', 'receipt', 'receipt_signature', 'result']);
    expect(MAX_VERDICT_RESULT_CHARS).toBe(200_000);
  });
});

describe('parseCloudPlanDocument', () => {
  it('takes the sample, and the copy holds the same members in the order of the lists', () => {
    const result = parseCloudPlanDocument(document());
    expect(result).toStrictEqual({ ok: true, value: document() });
    expect(Object.keys(must(result))).toStrictEqual([...CLOUD_PLAN_MEMBERS]);
    expect(Object.keys(must(result).verdict_record)).toStrictEqual([...VERDICT_RECORD_MEMBERS]);
  });

  it('keeps the answer text as it is: the verdict is read from it, and its bytes are the bytes that the receipt names', () => {
    const copy = must(parseCloudPlanDocument(document()));
    expect(copy.verdict_record.result).toBe(RESULT);
    expect(parseVerdictText(copy.verdict_record.result)).toMatchObject({ ok: true, value: { verdict: 'allow', plan_sha256: must(planSha256(PLAN)) } });
  });

  it('gives the copy that a proposal holds: the digest of the copy is the digest of the input, and a proposal of the copy holds the same answer text', () => {
    const input = document({ verdict_record: record({ receipt: receipt({ note: NFD }) }) });
    const copy = must(parseCloudPlanDocument(input));
    expect(copy.verdict_record.receipt.note).toBe(NFC);
    expect(proposalDigest(SALT, copy)).toStrictEqual(proposalDigest(SALT, input));
    const proposal = must(makeProposal(copy, SALT));
    expect(proposal.document).toStrictEqual(copy);
    expect(Reflect.get(proposal.document.verdict_record as object, 'result')).toBe(RESULT);
  });

  it('refuses an answer text that is not in the NFC form: a proposal would change it, and the receipt names the hash of its bytes', () => {
    const notNfc = JSON.stringify({ reasons: [NFD] });
    expect(parseCloudPlanDocument(document({ verdict_record: record({ result: notNfc }) }))).toMatchObject({ ok: false, code: 'bad_shape', detail: expect.stringContaining('document.verdict_record.result must be in the NFC form') });
    expect(parseCloudPlanDocument(document({ verdict_record: record({ result: notNfc.normalize('NFC') }) })).ok).toBe(true);
  });

  it('takes a document with no verdict record from no one: null and a missing member are refused', () => {
    expectRefused(parseCloudPlanDocument(document({ verdict_record: null })), 'document.verdict_record must be a JSON object');
    expectRefused(parseCloudPlanDocument(change(document(), ['verdict_record'], undefined)), 'document has no member "verdict_record"');
    expect(parseCloudPlanDocument(document()).ok).toBe(true);
  });

  it.each([
    ['escrow_ref', ['', `${'e5'.repeat(32)}`, `${'E5'.repeat(32)}#0`, `${'e5'.repeat(32)}#01`, `${'e5'.repeat(32)}#1234567`, MARKER, 7, null], [`${'e5'.repeat(32)}#0`, `${'e5'.repeat(32)}#123456`]],
    ['receipt', ['{}', [], 7, null], [{}, { escrow_ref: ESCROW_REF }]],
    ['receipt_signature', ['', 'ab cd', 'ab\n', 'a'.repeat(1025), `ab${KELVIN}`, 7, null], ['a', 'a'.repeat(1024), 'AbC+/=_-']],
    ['result', ['', 'a'.repeat(200_001), 'a\u0001', 'a\u007f', {}, 7, null], ['a', 'a'.repeat(200_000), '{"a":\n\t1}']],
  ] as const)('refuses a verdict record with a %s of another form, names the member and never the value, and takes its good forms', (name, bad, good) => {
    for (const value of bad) expectRefused(parseCloudPlanDocument(document({ verdict_record: record({ [name]: value }) })), `document.verdict_record.${name}`);
    for (const value of good) expect(parseCloudPlanDocument(document({ verdict_record: record({ [name]: value }) })).ok, JSON.stringify(value).slice(0, 40)).toBe(true);
  });

  it.each(VERDICT_RECORD_MEMBERS)('refuses a verdict record with no member %s: the four members stay together', (name) => {
    expect(parseCloudPlanDocument(change(document(), ['verdict_record', name], undefined))).toStrictEqual({ ok: false, code: 'bad_shape', detail: `document.verdict_record has no member "${name}"` });
  });

  it('refuses another schema, a plan that the plan parser refuses, and a member that is not listed, at each level', () => {
    expectRefused(parseCloudPlanDocument(document({ schema: 'vector.usecase.po.v1' })), 'document.schema must be "vector.usecase.cloud-plan.v1"');
    expectRefused(parseCloudPlanDocument(document({ plan: { ...plan(), environment: 'staging' } })), 'document.plan.environment');
    expectRefused(parseCloudPlanDocument(document({ plan: { ...plan(), units: 4 } })), 'document.plan has the member "units"');
    expectRefused(parseCloudPlanDocument(document({ approval: null })), 'document has the member "approval"');
    expectRefused(parseCloudPlanDocument(document({ verdict_record: record({ verification: {} }) })), 'document.verdict_record has the member "verification"');
    expect(parseCloudPlanDocument(document()).ok).toBe(true);
  });

  it.each([null, undefined, [], 'text', 7])('refuses %s as the document, and does not throw on hostile input', (value) => {
    expect(parseCloudPlanDocument(value)).toStrictEqual({ ok: false, code: 'bad_shape', detail: 'document must be a JSON object' });
    const throwing = new Proxy({}, { ownKeys: () => { throw new Error(MARKER); } });
    expect(() => parseCloudPlanDocument(throwing)).not.toThrow();
    expectRefused(parseCloudPlanDocument(throwing), 'document');
  });
});

describe('parseVerdictRecord', () => {
  it('takes the four members and refuses a fifth, with the rules of the document', () => {
    expect(parseVerdictRecord(record())).toStrictEqual({ ok: true, value: record() });
    expectRefused(parseVerdictRecord(record({ supplier_pkh: '3c'.repeat(28) })), 'verdict_record has the member "supplier_pkh"');
    expectRefused(parseVerdictRecord(record({ result: JSON.stringify({ reasons: [NFD] }) })), 'verdict_record.result must be in the NFC form');
    expectRefused(parseVerdictRecord(null), 'verdict_record must be a JSON object');
  });
});

describe('buildCloudPlanDocument', () => {
  it('builds the document from the plan and the delivery of the hire, and the answer text of the delivery is the result of the record', () => {
    const built = buildCloudPlanDocument(PLAN, delivery());
    expect(built).toStrictEqual({ ok: true, value: document() });
    expect(parseCloudPlanDocument(must(built))).toStrictEqual(built);
  });

  it('takes a delivery with more members than the four that it reads, as the buyer folder gives it', () => {
    const verified = { ...delivery(), advert_ref: `${'ad'.repeat(32)}#1`, result: {}, verification: {} };
    expect(buildCloudPlanDocument(PLAN, verified)).toStrictEqual({ ok: true, value: document() });
  });

  it('refuses a part that the parser refuses, and builds nothing: a plan of another form, an answer text that is empty, and no delivery', () => {
    expectRefused(buildCloudPlanDocument({ ...PLAN, environment: 'staging' as never }, delivery()), 'document.plan.environment');
    expectRefused(buildCloudPlanDocument(PLAN, delivery({ text: '' })), 'document.verdict_record.result');
    expectRefused(buildCloudPlanDocument(PLAN, delivery({ receipt_signature: 'ab cd' })), 'document.verdict_record.receipt_signature');
    expectRefused(buildCloudPlanDocument(PLAN, null as unknown as VerdictDelivery), 'delivery must be an object');
    expect(buildCloudPlanDocument(PLAN, delivery()).ok).toBe(true);
  });
});
