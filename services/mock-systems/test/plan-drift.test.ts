// services/mock-systems/test/plan-drift.test.ts
// The reader of a cloud request of the service (src/documents.ts) and the parser of the proposal document of the use-case kit (`@vsa/usecase-kit/cloud`). The two are written apart: the
// agents build the document with the kit, a cloud system reads it with the reader of the service, and the verdict check of the service reads the plan again with the parser of the kit
// (src/wiring.ts). So the two must take the same documents. These tests hold them together: the same schema, the same members, the same value lists, the same limits, and a table of
// documents that both take or both refuse.
// One difference is meant, and the table states it: the service takes a document whose `verdict_record` is null and refuses the call later (403 `verdict_missing`), and the kit takes no
// such document, because an agent never proposes a plan with no verdict.
// The service takes a document as a cloud request when its reader takes it and the document has a digest (step 2 of a cloud route). The reader checks the tenant of the plan against the
// tenant of the URL, which the kit does not know: each row is read with the tenant of its own plan as the tenant of the URL.
import { describe, expect, it } from 'vitest';
import {
  CLOUD_PLAN_MEMBERS as KIT_DOCUMENT_MEMBERS, CLOUD_PLAN_SCHEMA, COST_CLASSES as KIT_COST_CLASSES, ENVIRONMENTS as KIT_ENVIRONMENTS, MAX_VERDICT_RESULT_CHARS as KIT_MAX_RESULT_CHARS, PLAN_MEMBERS,
  RESOURCE_CLASSES as KIT_RESOURCE_CLASSES, VERDICTS as KIT_VERDICTS, VERDICT_RECORD_MEMBERS as KIT_RECORD_MEMBERS, parseCloudPlanDocument, parsePlan,
} from '@vsa/usecase-kit/cloud';
import { WORK_RECORD_MEMBERS } from '@vsa/usecase-kit/checks';
import { proposalDigest } from '@vsa/usecase-kit/protocol';
import { ENVIRONMENTS } from '../src/cloud.ts';
import { CLOUD_DOCUMENT_MEMBERS, CLOUD_DOCUMENT_SCHEMA, CLOUD_PLAN_MEMBERS, MAX_VERDICT_RESULT_CHARS, VERDICT_RECORD_MEMBERS, parseCloudRequest } from '../src/documents.ts';
import { COST_CLASSES, RESOURCE_CLASSES } from '../src/seed.ts';
import { Invalid } from '../src/validate.ts';
import { VERDICTS } from '../src/verdict.ts';

type Json = Record<string, unknown>;
const SALT = 'f6'.repeat(32);
const REF = `${'c3'.repeat(32)}#0`;

const plan = (over: Json = {}): Json => ({ tenant: 'run1', request_id: 'req-1', template: 'vm-general', class: 'compute', size: 'small', environment: 'dev', cost_class: 'low', ...over });
const record = (over: Json = {}): Json => ({ escrow_ref: REF, receipt: { job: 'a synthetic receipt', response_hash: '8d'.repeat(32) }, receipt_signature: 'c2lnbmF0dXJl', result: '{"verdict":"allow"}', ...over });
const document = (over: Json = {}): Json => ({ schema: CLOUD_DOCUMENT_SCHEMA, plan: plan(), verdict_record: record(), ...over });
const without = (value: Json, member: string): Json => Object.fromEntries(Object.entries(value).filter(([name]) => name !== member));
const nested = (levels: number): Json => (levels === 0 ? { end: true } : { down: nested(levels - 1) });
/** A value as a caller sends it: the text of a body, read as JSON. A key `__proto__` and a number that is not finite come only this way. */
const sent = (text: string): unknown => JSON.parse(text);

/** The tenant of the URL for a row: the tenant that its own plan names, or `run1` for a document with no such text. */
function urlTenantOf(value: unknown): string {
  const named = typeof value === 'object' && value !== null ? (value as { plan?: { tenant?: unknown } | null }).plan?.tenant : undefined;
  return typeof named === 'string' ? named : 'run1';
}

/** Does the service take the document as a cloud request? Its reader takes it, and the document has a digest. A refusal of the reader is `Invalid`: each other error is a fault of the test. */
function serviceTakes(value: unknown): boolean {
  try {
    parseCloudRequest({ document: value, salt: SALT, approval: null }, urlTenantOf(value));
  } catch (error) {
    if (error instanceof Invalid) return false;
    throw error;
  }
  return proposalDigest(SALT, value).ok;
}
const kitTakes = (value: unknown): boolean => parseCloudPlanDocument(value).ok;

describe('the lists of the two readers', () => {
  it('have the same schema, the same members in the same order, and the same limit of the answer text', () => {
    expect(CLOUD_DOCUMENT_SCHEMA).toBe(CLOUD_PLAN_SCHEMA);
    expect([...CLOUD_DOCUMENT_MEMBERS]).toStrictEqual([...KIT_DOCUMENT_MEMBERS]);
    expect([...CLOUD_PLAN_MEMBERS]).toStrictEqual([...PLAN_MEMBERS]);
    expect([...VERDICT_RECORD_MEMBERS]).toStrictEqual([...KIT_RECORD_MEMBERS]);
    expect(MAX_VERDICT_RESULT_CHARS).toBe(KIT_MAX_RESULT_CHARS);
  });
  it('keep the four members of a verdict record, which are the members of a work record of the check', () => {
    expect([...VERDICT_RECORD_MEMBERS]).toStrictEqual(['escrow_ref', 'receipt', 'receipt_signature', 'result']);
    expect([...WORK_RECORD_MEMBERS]).toStrictEqual([...VERDICT_RECORD_MEMBERS]);
  });
  it('have the same value lists: the resource classes, the environments, the cost classes and the verdicts', () => {
    expect([...RESOURCE_CLASSES]).toStrictEqual([...KIT_RESOURCE_CLASSES]);
    expect([...ENVIRONMENTS]).toStrictEqual([...KIT_ENVIRONMENTS]);
    expect([...COST_CLASSES]).toStrictEqual([...KIT_COST_CLASSES]);
    expect([...VERDICTS]).toStrictEqual([...KIT_VERDICTS]);
  });
});

/** The table: a name, the document, and whether both readers take it. */
const TAKEN: Array<[string, unknown]> = [
  ['the sample', document()],
  ['each value of each list', document({ plan: plan({ class: 'database', environment: 'prod', cost_class: 'high' }) })],
  ['a tenant of 48 characters', document({ plan: plan({ tenant: 'a'.repeat(48) }) })],
  ['a tenant that starts with a digit and has a hyphen', document({ plan: plan({ tenant: '1-run' }) })],
  ['a request id of 64 characters with a dot, a hyphen and an underscore', document({ plan: plan({ request_id: `R.q-1_${'x'.repeat(58)}` }) })],
  ['a template and a size in upper case', document({ plan: plan({ template: 'VM-General', size: 'XL' }) })],
  ['the members of the plan in another order', document({ plan: Object.fromEntries(Object.entries(plan()).reverse()) })],
  ['an output index of 6 digits', document({ verdict_record: record({ escrow_ref: `${'c3'.repeat(32)}#999999` }) })],
  ['an empty receipt', document({ verdict_record: record({ receipt: {} }) })],
  ['a receipt with a list, a number, a boolean and null', document({ verdict_record: record({ receipt: { list: [1, 'two', null], flag: true, deep: nested(10) } }) })],
  ['a signature of 1,024 characters', document({ verdict_record: record({ receipt_signature: '~'.repeat(1024) }) })],
  ['an answer text of 200,000 characters', document({ verdict_record: record({ result: 'x'.repeat(200_000) }) })],
  ['an answer text with a tab, a line feed and a carriage return', document({ verdict_record: record({ result: '{\t"verdict":\r\n"allow"}' }) })],
  ['an answer text with a letter of two bytes, in the NFC form', document({ verdict_record: record({ result: '{"reason":"café"}' }) })],
];

const REFUSED: Array<[string, unknown]> = [
  ['null', null],
  ['a text', 'document'],
  ['a list', [document()]],
  ['another schema', document({ schema: 'vector.usecase.po.v1' })],
  ['no schema', without(document(), 'schema')],
  ['no plan', without(document(), 'plan')],
  ['no verdict record', without(document(), 'verdict_record')],
  ['one more member of the document', document({ note: 'x' })],
  ['a plan that is a list', document({ plan: [plan()] })],
  ['a plan that is null', document({ plan: null })],
  ...PLAN_MEMBERS.map((member): [string, unknown] => [`a plan with no ${member}`, document({ plan: without(plan(), member) })]),
  ['one more member of the plan', document({ plan: plan({ region: 'north' }) })],
  ['a tenant in upper case', document({ plan: plan({ tenant: 'Run1' }) })],
  ['a tenant with an underscore', document({ plan: plan({ tenant: 'run_1' }) })],
  ['a tenant with a space', document({ plan: plan({ tenant: 'run 1' }) })],
  ['a tenant that starts with a hyphen', document({ plan: plan({ tenant: '-run' }) })],
  ['a tenant of 49 characters', document({ plan: plan({ tenant: 'a'.repeat(49) }) })],
  ['an empty tenant', document({ plan: plan({ tenant: '' }) })],
  ['a tenant with a letter that is not ASCII', document({ plan: plan({ tenant: 'café' }) })],
  ['a tenant that is a number', document({ plan: plan({ tenant: 7 }) })],
  ['an empty request id', document({ plan: plan({ request_id: '' }) })],
  ['a request id with a space', document({ plan: plan({ request_id: 'a b' }) })],
  ['a request id of 65 characters', document({ plan: plan({ request_id: 'a'.repeat(65) }) })],
  ['a request id that starts with a dot', document({ plan: plan({ request_id: '.req' }) })],
  ['a request id with the Kelvin sign', document({ plan: plan({ request_id: 'req-K' }) })],
  ['a request id that is a number', document({ plan: plan({ request_id: 5 }) })],
  ['a template with a slash', document({ plan: plan({ template: '../x' }) })],
  ['a size that is a number', document({ plan: plan({ size: 5 }) })],
  ['a class that is not of the list', document({ plan: plan({ class: 'storage' }) })],
  ['a class in upper case', document({ plan: plan({ class: 'Compute' }) })],
  ['an environment that is not of the list', document({ plan: plan({ environment: 'staging' }) })],
  ['an environment in upper case', document({ plan: plan({ environment: 'PROD' }) })],
  ['a cost class that is not of the list', document({ plan: plan({ cost_class: 'medium' }) })],
  ['a cost class that is a number', document({ plan: plan({ cost_class: 1 }) })],
  ['a verdict record that is a text', document({ verdict_record: 'record' })],
  ['a verdict record that is a list', document({ verdict_record: [record()] })],
  ...KIT_RECORD_MEMBERS.map((member): [string, unknown] => [`a verdict record with no ${member}`, document({ verdict_record: without(record(), member) })]),
  ['one more member of the verdict record', document({ verdict_record: record({ verification: {} }) })],
  ['an escrow reference with no index', document({ verdict_record: record({ escrow_ref: 'c3'.repeat(32) }) })],
  ['an escrow reference in upper case', document({ verdict_record: record({ escrow_ref: REF.toUpperCase() }) })],
  ['an output index with a leading zero', document({ verdict_record: record({ escrow_ref: `${'c3'.repeat(32)}#01` }) })],
  ['an output index of 7 digits', document({ verdict_record: record({ escrow_ref: `${'c3'.repeat(32)}#1000000` }) })],
  ['a receipt that is a text', document({ verdict_record: record({ receipt: '{}' }) })],
  ['a receipt that is a list', document({ verdict_record: record({ receipt: [{}] }) })],
  ['a receipt that is null', document({ verdict_record: record({ receipt: null }) })],
  ['a receipt of more than 32 levels', document({ verdict_record: record({ receipt: nested(40) }) })],
  ['a receipt with a key that is not in the NFC form', document({ verdict_record: record({ receipt: { 'é': 'x' } }) })],
  ['a receipt with a key that is a whole number', document({ verdict_record: record({ receipt: { 7: 'x' } }) })],
  ['a receipt with the key __proto__', sent(JSON.stringify(document()).replace('"job"', '"__proto__":1,"job"'))],
  ['a receipt with a number that is not finite', sent(JSON.stringify(document()).replace('"job":"a synthetic receipt"', '"job":1e999'))],
  ['an empty signature', document({ verdict_record: record({ receipt_signature: '' }) })],
  ['a signature with a space', document({ verdict_record: record({ receipt_signature: 'with a space' }) })],
  ['a signature of 1,025 characters', document({ verdict_record: record({ receipt_signature: 'x'.repeat(1025) }) })],
  ['a signature with a letter that is not ASCII', document({ verdict_record: record({ receipt_signature: 'sigé' }) })],
  ['a signature that is a number', document({ verdict_record: record({ receipt_signature: 7 }) })],
  ['an empty answer text', document({ verdict_record: record({ result: '' }) })],
  ['an answer text of 200,001 characters', document({ verdict_record: record({ result: 'x'.repeat(200_001) }) })],
  ['an answer text with the character U+0000', document({ verdict_record: record({ result: 'a\u0000b' }) })],
  ['an answer text with the character U+007F', document({ verdict_record: record({ result: 'a\u007fb' }) })],
  ['an answer text that is not in the NFC form', document({ verdict_record: record({ result: '{"reason":"café"}' }) })],
  ['an answer text that is an object', document({ verdict_record: record({ result: { verdict: 'allow' } }) })],
];

describe('the table of documents', () => {
  it.each(TAKEN)('both take %s', (_name, value) => {
    expect([serviceTakes(value), kitTakes(value)]).toStrictEqual([true, true]);
  });
  it.each(REFUSED)('both refuse %s, and both take the sample beside it', (_name, value) => {
    expect([serviceTakes(value), kitTakes(value)]).toStrictEqual([false, false]);
    expect([serviceTakes(document()), kitTakes(document())]).toStrictEqual([true, true]);
  });
  it('the one difference: the service takes a document with no verdict record, to refuse the call for it, and the kit takes none', () => {
    const none = document({ verdict_record: null });
    expect([serviceTakes(none), kitTakes(none)]).toStrictEqual([true, false]);
    expect(parseCloudRequest({ document: none, salt: SALT, approval: null }, 'run1').verdictRecord).toBeNull();
  });
});

describe('the plan of a document that the service took', () => {
  it.each(TAKEN)('is a plan that the parser of the kit takes, with the same seven values: %s', (_name, value) => {
    const read = parseCloudRequest({ document: value, salt: SALT, approval: null }, urlTenantOf(value));
    const parsed = parsePlan(read.planDocument);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value).toStrictEqual(read.plan);
  });
  it('is the plan of the tenant of the URL only: the service refuses the plan of another tenant, which the kit cannot know', () => {
    const other = document({ plan: plan({ tenant: 'run2' }) });
    expect(kitTakes(other)).toBe(true);
    expect(() => parseCloudRequest({ document: other, salt: SALT, approval: null }, 'run1')).toThrow(/^body\.document\.plan\.tenant must be the tenant of the URL$/);
    expect(parseCloudRequest({ document: other, salt: SALT, approval: null }, 'run2').plan.tenant).toBe('run2');
  });
});
