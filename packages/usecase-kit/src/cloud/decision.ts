// packages/usecase-kit/src/cloud/decision.ts
// The one decision that a verdict carries: the model decision of the Policy Desk, with the hire that bought it. It has the form of a decision of the protocol, and the rules are the rules that the bids
// folder holds for the decision of a quote. A kit folder imports the protocol folder and no other folder, so the rules are written again here. The index of the folder does not export this file.
//
// The sub-job of the decision has the members of `SubJob` of the protocol: the capability, the advert, the escrow, the key hash of the supplier, the receipt as the supplier signed it, its signature and
// the eight checks of the buyer. The parser checks the form only. It does not verify a receipt.
import { RECEIPT_CHECKS, accepted, checkMembers, parseKeyHash, parseOutputRef, refused } from '../protocol/index.ts';
import type { Decision, JsonValue, ProtocolResult, ReceiptVerification, SubJob } from '../protocol/index.ts';
import { isList, objectOf, valuesOf } from './ids.ts';

/** The identifier of a capability: the form of an identifier of a system. */
const CAPABILITY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** The signature of a receipt: printable characters with no space. A signature is hex or base64, so no more is asked of it. */
export const SIGNATURE = /^[\x21-\x7e]{1,1024}$/;

function parseVerification(value: JsonValue, field: string): ProtocolResult<ReceiptVerification> {
  const verification = objectOf(value, field);
  if (!verification.ok) return verification;
  const members = checkMembers(verification.value, field, RECEIPT_CHECKS);
  if (members !== null) return members;
  for (const name of RECEIPT_CHECKS) {
    if (typeof verification.value[name] !== 'boolean') return refused('bad_shape', `${field}.${name} must be true or false`);
  }
  // Each of the eight checks is a member and a boolean (the loop above), so the entries make the object of the type.
  return accepted(Object.fromEntries(RECEIPT_CHECKS.map((name) => [name, verification.value[name]])) as ReceiptVerification);
}

function parseSubJob(value: JsonValue, field: string): ProtocolResult<SubJob> {
  const subJob = objectOf(value, field);
  if (!subJob.ok) return subJob;
  const members = checkMembers(subJob.value, field, ['capability_id', 'advert_ref', 'escrow_ref', 'supplier_pkh', 'receipt', 'receipt_signature', 'verification']);
  if (members !== null) return members;
  const capability = subJob.value.capability_id;
  if (typeof capability !== 'string' || !CAPABILITY.test(capability)) return refused('bad_shape', `${field}.capability_id must be 1 to 64 characters: letters, digits, dot, hyphen and underscore, and it starts with a letter or a digit`);
  const advert = parseOutputRef(subJob.value.advert_ref, `${field}.advert_ref`);
  if (!advert.ok) return advert;
  const escrow = parseOutputRef(subJob.value.escrow_ref, `${field}.escrow_ref`);
  if (!escrow.ok) return escrow;
  const supplier = parseKeyHash(subJob.value.supplier_pkh, `${field}.supplier_pkh`);
  if (!supplier.ok) return supplier;
  const receipt = objectOf(subJob.value.receipt, `${field}.receipt`);
  if (!receipt.ok) return receipt;
  const signature = subJob.value.receipt_signature;
  if (typeof signature !== 'string' || !SIGNATURE.test(signature)) return refused('bad_shape', `${field}.receipt_signature must be 1 to 1024 printable characters with no space`);
  const verification = parseVerification(subJob.value.verification, `${field}.verification`);
  if (!verification.ok) return verification;
  return accepted({
    capability_id: capability, advert_ref: advert.value, escrow_ref: escrow.value, supplier_pkh: supplier.value, receipt: receipt.value, receipt_signature: signature, verification: verification.value,
  });
}

function parseInference(value: JsonValue, field: string): ProtocolResult<Decision['inference']> {
  const inference = objectOf(value, field);
  if (!inference.ok) return inference;
  const members = checkMembers(inference.value, field, ['path', 'sub_job', 'accepted']);
  if (members !== null) return members;
  if (inference.value.path !== 'marketplace') return refused('bad_shape', `${field}.path must be "marketplace"`);
  const how = inference.value.accepted;
  if (how !== 'confirmed' && how !== 'pending') return refused('bad_shape', `${field}.accepted must be "confirmed" or "pending"`);
  const subJob = parseSubJob(inference.value.sub_job, `${field}.sub_job`);
  if (!subJob.ok) return subJob;
  const result: Decision['inference'] = { path: 'marketplace', sub_job: subJob.value, accepted: how };
  return accepted(result);
}

/** One decision of the protocol with the name `name`: the choice as the model gave it (any JSON), the reasoning (a text that is not blank), and the hire that bought it. */
function parseDecision(value: JsonValue, field: string, name: string): ProtocolResult<Decision> {
  const decision = objectOf(value, field);
  if (!decision.ok) return decision;
  const members = checkMembers(decision.value, field, ['name', 'choice', 'reasoning', 'inference']);
  if (members !== null) return members;
  const { choice, reasoning } = decision.value;
  if (decision.value.name !== name) return refused('bad_shape', `${field}.name must be "${name}"`);
  if (typeof reasoning !== 'string' || reasoning.trim() === '') return refused('bad_shape', `${field}.reasoning must be a text that is not blank`);
  const inference = parseInference(decision.value.inference, `${field}.inference`);
  if (!inference.ok) return inference;
  return accepted({ name, choice, reasoning, inference: inference.value });
}

/** A list of exactly one decision, with the name `name`. A list with no decision, with two decisions, or with a decision of another name is refused. */
export function parseOneDecision(value: JsonValue, field: string, name: string): ProtocolResult<readonly Decision[]> {
  if (!isList(value)) return refused('bad_shape', `${field} must be a list`);
  if (value.length !== 1) return refused('bad_shape', `${field} must hold exactly one decision, named "${name}"`);
  return valuesOf(Array.from(value, (entry, index) => parseDecision(entry, `${field}[${index}]`, name)));
}
