// packages/usecase-kit/src/cloud/document.ts
// The proposal document of use case 4 (cloud provisioning): the plan, and the record of the verdict that the Policy Desk gave for it. The hirer approves the digest of this document, so one approval
// covers the plan and the verdict. The Provisioning Agent sends the document to a cloud system with its salt and the approval. The members, in this order:
//   schema, plan, verdict_record { escrow_ref, receipt, receipt_signature, result }
//
// The verdict record is the delivery of the hire of the Policy Desk, with the member names of a sub-job of the protocol (`SubJob`):
//   escrow_ref         the escrow that paid the Policy Desk: an output reference with an index of at most 6 digits, as the cloud systems take it
//   receipt            the receipt as the Policy Desk signed it: a JSON object
//   receipt_signature  1 to 1024 printable characters with no space
//   result             the answer text of the Policy Desk, exactly as it gave it: 1 to 200,000 characters with no control character that the cloud systems refuse. The receipt names the SHA-256 of
//                      its bytes, so the text must stay as it is. The digest of a proposal binds the NFC form of every text, and a text that is not in the NFC form would change on the way: it is
//                      refused here. A Policy Desk that answers with the copy of `parseVerdict` gives a text in the NFC form.
// The parser checks the form only. It verifies no signature, reads no ledger and does not read the verdict from `result`: the check of a work record (checks folder) and `parseVerdictText` do that. A
// cloud system takes a document whose `verdict_record` is null and refuses the call (`verdict_missing`). This parser takes no such document: an agent never proposes a plan with no verdict.
//
// The parser reads its input with `parseDocument` of the protocol: each member is read one time as data. The plan, the escrow and the signature are ASCII and are checked as they are written. The
// receipt is free JSON, and the copy holds each of its texts in the NFC form. So the copy is the document as a proposal holds it. An accessor, the key `__proto__` and a member that is not listed are
// refused. The detail of a refusal names the field and never repeats the value.
import { DOCUMENT_SCHEMAS, accepted, checkMembers, parseCanonicalDocument, parseDocument, parseOutputRef, refused } from '../protocol/index.ts';
import type { JsonObject, JsonValue, OutputRef, ProtocolResult } from '../protocol/index.ts';
import { SIGNATURE } from './decision.ts';
import { hasControl, objectOf } from './ids.ts';
import { parsePlan } from './plan.ts';
import type { CloudPlan } from './plan.ts';

/** The schema of the proposal document: the document schema of the use case in the table of the protocol. */
export const CLOUD_PLAN_SCHEMA = DOCUMENT_SCHEMAS['cloud-provisioning'];

/** The members of the proposal document and of its verdict record, in the order of the copy. */
export const CLOUD_PLAN_MEMBERS = ['schema', 'plan', 'verdict_record'] as const;
export const VERDICT_RECORD_MEMBERS = ['escrow_ref', 'receipt', 'receipt_signature', 'result'] as const;

/** The most characters of the answer text of the Policy Desk in a verdict record. */
export const MAX_VERDICT_RESULT_CHARS = 200_000;
/** The most digits that a cloud system takes in the index of an output. */
const MAX_INDEX_DIGITS = 6;

/** The record of the verdict: the escrow that paid for it, the signed receipt of the Policy Desk, and the answer text that the receipt names by its hash. */
export interface VerdictRecord {
  readonly escrow_ref: OutputRef;
  readonly receipt: JsonObject;
  readonly receipt_signature: string;
  readonly result: string;
}

/** The proposal document of a plan. */
export interface CloudPlanDocument {
  readonly schema: typeof CLOUD_PLAN_SCHEMA;
  readonly plan: CloudPlan;
  readonly verdict_record: VerdictRecord;
}

function parseEscrowRef(value: unknown, field: string): ProtocolResult<OutputRef> {
  const ref = parseOutputRef(value, field);
  if (!ref.ok) return ref;
  if (ref.value.length - ref.value.indexOf('#') - 1 > MAX_INDEX_DIGITS) return refused('bad_shape', `${field} must have an output index of at most ${MAX_INDEX_DIGITS} digits`);
  return ref;
}

function parseResult(value: unknown, field: string): ProtocolResult<string> {
  if (typeof value !== 'string') return refused('bad_shape', `${field} must be a text`);
  if (value.length < 1 || value.length > MAX_VERDICT_RESULT_CHARS) return refused('bad_shape', `${field} must have 1 to ${MAX_VERDICT_RESULT_CHARS} characters`);
  if (hasControl(value)) return refused('bad_shape', `${field} must not hold a control character`);
  if (value.normalize('NFC') !== value) return refused('bad_shape', `${field} must be in the NFC form: the receipt names the hash of its bytes, and a proposal holds every text in the NFC form`);
  return accepted(value);
}

function recordOf(value: JsonValue, field: string): ProtocolResult<VerdictRecord> {
  const record = objectOf(value, field);
  if (!record.ok) return record;
  const members = checkMembers(record.value, field, VERDICT_RECORD_MEMBERS);
  if (members !== null) return members;
  const escrow = parseEscrowRef(record.value.escrow_ref, `${field}.escrow_ref`);
  if (!escrow.ok) return escrow;
  const asCame = objectOf(record.value.receipt, `${field}.receipt`);
  if (!asCame.ok) return asCame;
  const receipt = parseCanonicalDocument(asCame.value, `${field}.receipt`);
  if (!receipt.ok) return receipt;
  const signature = record.value.receipt_signature;
  if (typeof signature !== 'string' || !SIGNATURE.test(signature)) return refused('bad_shape', `${field}.receipt_signature must be 1 to 1024 printable characters with no space`);
  const result = parseResult(record.value.result, `${field}.result`);
  if (!result.ok) return result;
  return accepted({ escrow_ref: escrow.value, receipt: receipt.value, receipt_signature: signature, result: result.value });
}

/** A verdict record with exactly the four members above, as a new plain object, or a refusal with the code `bad_shape`. */
export function parseVerdictRecord(value: unknown, field = 'verdict_record'): ProtocolResult<VerdictRecord> {
  const copy = parseDocument(value, field);
  return copy.ok ? recordOf(copy.value, field) : copy;
}

/**
 * The proposal document with exactly the members above, as a new plain object, or a refusal with the code `bad_shape`. `field` is the name that the detail of a refusal gives to the document. The copy is
 * the document as a proposal holds it, so the digest of the copy with a salt is the digest of the input with that salt.
 */
export function parseCloudPlanDocument(value: unknown, field = 'document'): ProtocolResult<CloudPlanDocument> {
  const copy = parseDocument(value, field);
  if (!copy.ok) return copy;
  const members = checkMembers(copy.value, field, CLOUD_PLAN_MEMBERS);
  if (members !== null) return members;
  if (copy.value.schema !== CLOUD_PLAN_SCHEMA) return refused('bad_shape', `${field}.schema must be "${CLOUD_PLAN_SCHEMA}"`);
  const plan = parsePlan(copy.value.plan, `${field}.plan`);
  if (!plan.ok) return plan;
  const record = recordOf(copy.value.verdict_record, `${field}.verdict_record`);
  if (!record.ok) return record;
  const document: CloudPlanDocument = { schema: CLOUD_PLAN_SCHEMA, plan: plan.value, verdict_record: record.value };
  return accepted(document);
}

/** The delivery of the hire of the Policy Desk, as the buyer folder gives it for a completed hire (`VerifiedDelivery`): the members that a verdict record takes. */
export interface VerdictDelivery {
  readonly escrow_ref: OutputRef;
  readonly receipt: JsonObject;
  readonly receipt_signature: string;
  /** The text of the answer of the Policy Desk, as it gave it. */
  readonly text: string;
}

/**
 * Builds the proposal document from the plan and the delivery of the hire of the Policy Desk. The answer text of the delivery becomes the `result` of the verdict record, as it is. Every part is checked
 * by `parseCloudPlanDocument`, so a document that this builds is a document that the parser takes. The builder does not hold the verdict to the plan: `checkVerdictForPlan` does that, and the agent
 * calls it before it builds.
 */
export function buildCloudPlanDocument(plan: CloudPlan, delivery: VerdictDelivery): ProtocolResult<CloudPlanDocument> {
  if (typeof delivery !== 'object' || delivery === null) return refused('bad_shape', 'delivery must be an object');
  return parseCloudPlanDocument({
    schema: CLOUD_PLAN_SCHEMA,
    plan,
    verdict_record: { escrow_ref: delivery.escrow_ref, receipt: delivery.receipt, receipt_signature: delivery.receipt_signature, result: delivery.text },
  });
}
