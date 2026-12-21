// packages/usecase-kit/src/checks/work-record.ts
// The check of a work record, for a relying party. A work record is what an agent gave for one paid job: the escrow of the job, the receipt that the agent signed, the signature, and the
// answer text that the receipt names by its hash. A cloud system of use case 4 gets one with each plan: the verdict record of the policy desk. ONE function makes the checks in this order,
// and the first refusal is the answer. Each refusal has a code of the verdict record and the name of its rule.
//   the record is there                                                            verdict_missing        record_present
//   the record has its four members, and the receipt has the form of a receipt     verdict_invalid        record_form
//   the signature of the receipt verifies with the key that the receipt names      verdict_invalid        signature
//   the record of the agent that the receipt names lists that key for transactions verdict_invalid        key_listed
//   that agent is Active now                                                       verdict_wrong_assurer  agent_active
//   the SHA-256 of the answer text is the `response_hash` of the receipt           verdict_invalid        result_hash
//   the escrow holds the hash of this signed receipt, and the receipt is its own   verdict_invalid        on_ledger
//
// The receipt holds the hash of the key and not the key. The key comes from the DID document of the agent that the receipt names, which the identity gateway gives: the verification method
// whose key has that hash. So the gateway is read before the signature is checked. An agent with no record, and an agent whose record ended, have no document and no key: the refusal is the
// one of an agent that is not Active. A record that does not hold the key is the refusal of the key.
//
// The last check reads the ledger (`escrowReceipt` of the ledger port). The receipt must be the receipt of the escrow that it names: the supplier key and the agent of the escrow are the key
// and the agent of the receipt, the request hash is the one that the buyer committed to, and the Submitted output of the escrow holds the SHA-256 of the signed receipt. The output can be
// spent: a buyer accepts a result before it uses it.
//
// The check does not read the answer text. A caller parses it. The check does not compare the organisation of the agent with anything: only a caller knows which organisation it expects.
//
// A source that cannot be read is not a refusal of the record. The check then throws CheckUnavailableError, as the approval check does: the gateway did not answer, the read of the ledger
// failed, or an answer cannot be judged. Three cases of the ledger are in this group, because the read cannot tell them from a source that is behind: the Post output of the escrow is not
// found, the escrow has no Submitted output yet, and no Submitted output can be proven to be of the escrow. None of them is ever a pass.
import { AGENT_RECEIPT_FIELDS, verifyReceipt } from '@vsa/buyer-core';
import { VERDICT_REFUSALS, agentIdOf, checkMembers, isKeyHash, isPlainObject, parseDid, parseDocument, parseOutputRef, refused, accepted } from '../protocol/index.ts';
import type { Did, OutputRef, ProtocolResult } from '../protocol/index.ts';
import { RECEIPT_ROWS, receiptCheckOf, resolutionOf } from './answers.ts';
import { DIGEST_BYTES, clip, ed25519KeyOfMultikey, isHex, keyHashOf } from './ids.ts';
import { badAnswer, readThrough } from './ports.ts';
import type { ChecksPorts } from './ports.ts';
import { checkSenderActive } from './sender.ts';
import type { ResolvedSender } from './sender.ts';
import { resolveSender } from './shared.ts';

/**
 * The budget of the one ledger read of this check, in milliseconds: a relying party gives the check a ledger port on an env with this `budgetMs`. A cloud system of use case 4 waits for
 * three things in one call: this check, the approval check (two ledger reads of 12 seconds each) and a call to its policy engine (5 seconds). With 8 seconds here that is 37 seconds at the
 * most, which is well inside the 60 seconds that an agent waits for one call to a mock system. The call to the gateway is not in this budget: the client of the gateway has its own limit.
 */
export const WORK_RECORD_READ_BUDGET_MS = 8_000;

/** The members of a work record. */
export const WORK_RECORD_MEMBERS = ['escrow_ref', 'receipt', 'receipt_signature', 'result'] as const;

/** The rules of the check, in the order in which it makes them. */
export const WORK_RECORD_RULES = ['record_present', 'record_form', 'signature', 'key_listed', 'agent_active', 'result_hash', 'on_ledger'] as const;
export type WorkRecordRule = (typeof WORK_RECORD_RULES)[number];

/** The codes of the check: the three codes of a verdict record that need no plan and no tenant. */
export type WorkRecordCode = Extract<(typeof VERDICT_REFUSALS)[number], 'verdict_missing' | 'verdict_invalid' | 'verdict_wrong_assurer'>;

const CODE_OF = {
  record_present: 'verdict_missing',
  record_form: 'verdict_invalid',
  signature: 'verdict_invalid',
  key_listed: 'verdict_invalid',
  agent_active: 'verdict_wrong_assurer',
  result_hash: 'verdict_invalid',
  on_ledger: 'verdict_invalid',
} as const satisfies Record<WorkRecordRule, WorkRecordCode>;

/** A record that passed every check. */
export interface WorkRecordAccepted {
  readonly ok: true;
  /** The agent that signed the receipt. Its record lists the key of the signature for transactions, and it is Active now. It is the agent that the escrow hired. */
  readonly agent_did: Did;
  /** The escrow of the job. */
  readonly escrow_ref: OutputRef;
  /** The answer text of the job, as the record held it. Its SHA-256 is the `response_hash` of the receipt. */
  readonly result: string;
}

export interface WorkRecordRefused {
  readonly ok: false;
  readonly code: WorkRecordCode;
  readonly rule: WorkRecordRule;
  /** Words for a log. They repeat no value of the record. */
  readonly detail: string;
}

export type WorkRecordResult = WorkRecordAccepted | WorkRecordRefused;

/** The check bound to its ports. It throws CheckUnavailableError when a source cannot be read: a caller treats a throw as "not available", and never as a pass. */
export type WorkRecordCheck = (record: unknown) => Promise<WorkRecordResult>;

const refusedBy = (rule: WorkRecordRule, detail: string): WorkRecordRefused => ({ ok: false, code: CODE_OF[rule], rule, detail });

interface ReadRecord {
  readonly escrowRef: OutputRef;
  readonly receipt: Record<string, unknown>;
  readonly signature: string;
  readonly result: string;
  readonly agent: Did;
  /** The hash of the key that the receipt names as its signer. */
  readonly keyHash: string;
}

/**
 * The record as a checked copy. Each member is read one time as data, so an accessor or a Proxy cannot give another value later. The receipt has exactly the nine fields of a receipt of an
 * identity escrow. Its escrow is the escrow of the record, its agent is a DID, its key hash and its response hash have their form. The other fields are held to the escrow by the read of the
 * ledger. The signature and the answer text are texts: the checks after this one judge them.
 */
function readRecord(value: unknown): ProtocolResult<ReadRecord> {
  const copy = parseDocument(value, 'record');
  if (!copy.ok) return copy;
  const record: Record<string, unknown> = copy.value;
  const members = checkMembers(record, 'record', WORK_RECORD_MEMBERS);
  if (members !== null) return members;
  const escrowRef = parseOutputRef(record.escrow_ref, 'record.escrow_ref');
  if (!escrowRef.ok) return escrowRef;
  const receipt = record.receipt;
  if (!isPlainObject(receipt)) return refused('bad_shape', 'record.receipt must be a JSON object');
  const fields = checkMembers(receipt, 'record.receipt', AGENT_RECEIPT_FIELDS);
  if (fields !== null) return fields;
  if (receipt.escrow_ref !== escrowRef.value) return refused('bad_shape', 'record.receipt.escrow_ref must be the escrow of the record');
  const agent = parseDid(receipt.agent_did, 'record.receipt.agent_did');
  if (!agent.ok) return agent;
  if (!isKeyHash(receipt.supplier_pkh)) return refused('bad_shape', 'record.receipt.supplier_pkh must be 56 lower-case hex characters');
  if (!isHex(receipt.response_hash, DIGEST_BYTES)) return refused('bad_shape', 'record.receipt.response_hash must be 64 lower-case hex characters');
  if (typeof record.receipt_signature !== 'string') return refused('bad_shape', 'record.receipt_signature must be a text');
  if (typeof record.result !== 'string') return refused('bad_shape', 'record.result must be a text');
  return accepted({ escrowRef: escrowRef.value, receipt, signature: record.receipt_signature, result: record.result, agent: agent.value, keyHash: receipt.supplier_pkh });
}

/**
 * The Ed25519 key of the DID document of the agent whose hash is `keyHash`, as 64 hex characters, or null when the document holds none. A verification method counts when the agent
 * controls it and its text is an Ed25519 key with this hash. The identifier of the method is not read: the hash of the key bytes decides.
 */
function documentKeyOf(agent: ResolvedSender, keyHash: string): string | null {
  const methods = agent.document.verificationMethod;
  if (!Array.isArray(methods)) return null;
  for (const method of methods as readonly unknown[]) {
    if (!isPlainObject(method) || method.controller !== agent.did) continue;
    const key = ed25519KeyOfMultikey(method.publicKeyMultibase);
    if (key !== null && keyHashOf(key) === keyHash) return key;
  }
  return null;
}

/**
 * Checks a work record. See the head of this file for the checks, their codes and their rules. It never throws for a record, whatever the record is: a record of the wrong form is a refusal.
 * It throws CheckUnavailableError for a source that cannot be read, and for an answer that this check cannot judge. Decided: a caller treats a throw as "not available". It never treats it
 * as a pass, and it never treats it as a refusal of the record.
 */
export async function checkWorkRecord(ports: ChecksPorts, record: unknown): Promise<WorkRecordResult> {
  if (record === null || record === undefined) return refusedBy('record_present', 'there is no record');
  const read = readRecord(record);
  if (!read.ok) return refusedBy('record_form', read.detail);
  const { escrowRef, receipt, signature, result, agent, keyHash } = read.value;

  const resolution = resolutionOf(await resolveSender(ports, agent), agent);
  if (!resolution.ok) return badAnswer(ports, 'identity gateway', resolution.detail);
  if (resolution.value.kind === 'not_found') return refusedBy('agent_active', 'the agent that the receipt names has no record at the identity gateway');
  if (resolution.value.kind === 'deactivated') return refusedBy('agent_active', `the record of the agent that the receipt names has ended (${resolution.value.effectiveStatus})`);
  const signer = resolution.value;
  const publicKey = documentKeyOf(signer, keyHash);
  if (publicKey === null) return refusedBy('key_listed', 'the record of the agent that the receipt names does not hold the key that the receipt names');

  // The checks that need no ledger: the signature and the hash of the answer text. The members of the escrow are not known yet, so the rows that compare with them are not read here.
  const own = verifyReceipt({
    receipt, signature, escrowRef, result, supplierPubKeyHex: publicKey, escrowSupplierPkh: keyHash, escrowPromptHash: '', escrowAgentId: agentIdOf(agent), resultReceiptHashOnChain: null,
  });
  if (own.checks.signature_valid.state !== 'pass') return refusedBy('signature', `the signature of the receipt does not verify with the key that the receipt names (${clip(own.checks.signature_valid.note, 100)})`);
  // The purposes must be a list. A text has `includes` too, and it matches a part of the text.
  const listed = signer.keys.some((key) => key.type === 'Ed25519' && key.keyHash === keyHash && Array.isArray(key.purposes) && key.purposes.includes('transaction'));
  if (!listed) return refusedBy('key_listed', 'the record of the agent that the receipt names does not list the key of the signature for transactions');
  const active = checkSenderActive(signer, agent);
  if (!active.ok) {
    if (active.code === 'check_unavailable') return badAnswer(ports, 'identity gateway', active.detail);
    return refusedBy('agent_active', `the agent that the receipt names is not Active (${signer.effectiveStatus})`);
  }
  if (own.checks.response_hash_matches.state !== 'pass') return refusedBy('result_hash', 'the SHA-256 of the answer text is not the response_hash of the receipt');

  const answer = await readThrough(ports, 'escrow', () => ports.ledger.escrowReceipt({ escrowRef, receipt, signature, result, supplierPubKeyHex: publicKey }));
  const asked = receiptCheckOf(answer, escrowRef);
  if (!asked.ok) return badAnswer(ports, 'escrow', asked.detail);
  const rows = asked.value.checks;
  for (const name of RECEIPT_ROWS) {
    if (rows[name].state === 'fail') return refusedBy('on_ledger', `the receipt is not the receipt that the escrow holds: ${name} (${clip(rows[name].note, 100)})`);
  }
  for (const name of RECEIPT_ROWS) {
    if (rows[name].state !== 'pass') return badAnswer(ports, 'escrow', `the check ${name} could not be made: ${clip(rows[name].note, 200)}`);
  }
  // Every row passed, so the escrow hired the agent of the receipt and pays the key of the signature. An answer that says another thing cannot be judged.
  if (asked.value.agentDid !== agent || asked.value.supplierPkh !== keyHash) return badAnswer(ports, 'escrow', 'every row passed, and the escrow names another agent or another key than the receipt');
  return { ok: true, agent_did: agent, escrow_ref: escrowRef, result };
}

/** The check bound to its ports, for a service that takes the check as a dependency. It throws CheckUnavailableError as `checkWorkRecord` does. */
export function workRecordCheckOf(ports: ChecksPorts): WorkRecordCheck {
  return (record) => checkWorkRecord(ports, record);
}
