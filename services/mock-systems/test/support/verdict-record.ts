// services/mock-systems/test/support/verdict-record.ts
// A real verdict record for the tests of the wired verdict check: the Policy Desk of the world answers a plan check with a verdict document, signs the receipt of that job with a key that
// its record lists for transactions, and the escrow of the job holds the hash of the signed receipt. The escrow is the identity escrow of the fixtures of packages/buyer-core, read by the
// real read code over an offline node, a fake indexer of the ledger and a fake marketplace indexer. The desk is an agent of the stub gateway of the world. No test touches a network.
// The ledger of the escrow is a ledger of its own: the delegations and the approvals of the world are on the ledger of test/support/world.ts, and the two share nothing but the clock of
// the service, which the read of an escrow does not use.
import { createHash, sign } from 'node:crypto';
import type { LedgerEnv } from '@vsa/buyer-core';
import { ed25519Key } from '@vsa/id-kit/testing';
import type { StubAgent, TestKey } from '@vsa/id-kit/testing';
import { VERDICT_DECISION, VERDICT_SCHEMA, parsePlan, planSha256 } from '@vsa/usecase-kit/cloud';
import { CHAIN_TXS, CLAIM_TX, ESCROW_REF, POST_TX, SUBMIT_TX, chainFake, escrowUtxo, identityEscrow } from '../../../../packages/buyer-core/test/fixtures/escrow-identity.fixture.ts';
import { DEPLOYMENT, NOW, identityWorld } from '../../../../packages/buyer-core/test/fixtures/identity-world.ts';
import { canonicalize } from '../../../../packages/vector-read/src/index.ts';
import { ASSURER_ORG } from './world.ts';
import type { World } from './world.ts';

/** The purposes of a key of a record, as the bits of the registry. */
export const AUTHENTICATION = 1;
export const TRANSACTION = 8;
export const VERDICT_KOIOS = 'https://koios.example';
export const VERDICT_ESCROW_REF = ESCROW_REF;
export const VERDICT_POLICY_SET = '5f'.repeat(32);

type Receipt = Record<string, unknown>;
type Datum = ReturnType<typeof identityEscrow>;
type Output = ReturnType<typeof escrowUtxo>;

const sha256Hex = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const signed = (receipt: Receipt, key: TestKey): string => sign(null, Buffer.from(canonicalize(receipt), 'utf8'), key.privateKey).toString('hex');

/** The Policy Desk of a tenant: an Active agent whose record names `organisation`, verified, and lists `key` for transactions. */
export interface Desk {
  readonly agent: StubAgent;
  /** The key that signs the receipts of the desk: the supplier key of its escrows. */
  readonly key: TestKey;
}

export function policyDesk(world: World, label = 'policy-desk', organisation: string = ASSURER_ORG): Desk {
  const key = ed25519Key(`${label}: the transaction key`);
  const authentication = ed25519Key(`${label}: the authentication key`);
  const agent = world.agent(label, { authentication, keys: [{ key: authentication, purposes: AUTHENTICATION }, { key, purposes: TRANSACTION }], organisation: { domain: organisation, verified: true } });
  return { agent, key };
}

/** The hash of a plan, as the kit gives it: the `plan_sha256` of a verdict for that plan. */
export function planHashOf(plan: unknown): string {
  const parsed = parsePlan(plan);
  if (!parsed.ok) throw new Error(`the plan of the test is no plan of the kit: ${parsed.detail}`);
  const hash = planSha256(parsed.value);
  if (!hash.ok) throw new Error(hash.detail);
  return hash.value;
}

/** The one decision of a verdict: the model decision of the Policy Desk, with the hire that bought it. The values are synthetic: the cloud system reads the form only. */
const decision = (verdict: string, reasons: string[]): Record<string, unknown> => {
  const escrow = `${'f6'.repeat(32)}#0`;
  return {
    name: VERDICT_DECISION, choice: { verdict, reasons }, reasoning: 'The rules of the set were read against the plan (synthetic).',
    inference: {
      path: 'marketplace', accepted: 'confirmed',
      sub_job: {
        capability_id: 'llm.text.generate.v1', advert_ref: `${'ad'.repeat(32)}#1`, escrow_ref: escrow, supplier_pkh: '4d'.repeat(28),
        receipt: {
          prompt_hash: '11'.repeat(32), response_hash: '22'.repeat(32), model: 'model-a', prompt_tokens: 120, completion_tokens: 40, wallclock_ms: 900, supplier_pkh: '4d'.repeat(28),
          escrow_ref: escrow, agent_did: `did:vector:${'ec'.repeat(32)}`,
        },
        receipt_signature: 'ab'.repeat(64),
        verification: {
          escrow_ref_matches: true, response_hash_matches: true, supplier_key_matches: true, signature_valid: true, on_chain_hash_matches: true, prompt_hash_matches: true, model_matches: true,
          fields_match: true,
        },
      },
    },
  };
};

/** The verdict document of the Policy Desk for a plan, as the text of its answer. `over` changes members of the document. */
export function verdictText(plan: unknown, verdict: 'allow' | 'needs_approval' | 'deny' = 'allow', over: Record<string, unknown> = {}): string {
  const reasons = verdict === 'allow' ? [] : ['A rule of the policy set asks for it (synthetic).'];
  return JSON.stringify({
    schema: VERDICT_SCHEMA, plan_sha256: planHashOf(plan), verdict, reasons, policy_set_sha256: VERDICT_POLICY_SET, decisions: [decision(verdict, reasons)], fault_mode: '', ...over,
  });
}

/** The verdict record as a proposal document holds it. */
export interface SentRecord {
  escrow_ref: string;
  receipt: Receipt;
  receipt_signature: string;
  result: string;
}

/**
 * Where the escrow of the job is. `settled`: the hirer accepted the work, every output is spent, and the marketplace indexer lists the Submitted output. `submitted`: the Submitted output
 * is live, and no indexer is asked. `claimed`: the desk has not submitted. `unlisted`: settled, and the marketplace indexer lists nothing.
 */
export type EscrowState = 'settled' | 'submitted' | 'claimed' | 'unlisted';

/** The ledger of one plan check: the escrow that paid the desk, and what a test changes of it. */
export class VerdictLedger {
  state: EscrowState = 'settled';
  /** When set, the Submitted output holds this hash in place of the hash of the signed receipt. */
  onLedger: string | null = null;
  /** When set, each request to the marketplace indexer fails with a network error. */
  indexerDown = false;
  /** When set, each request to the indexer of the ledger fails with a network error. */
  koiosDown = false;
  /** Every request of the reads of the escrow, in order: to the indexer of the ledger and to the marketplace indexer. */
  readonly calls: string[] = [];
  readonly record: SentRecord;
  private readonly posted: Datum;

  /** The desk answered `result` for the job of the escrow, and signed the receipt of that answer. */
  constructor(readonly desk: Desk, result: string) {
    this.posted = identityEscrow(NOW - 10 * 60_000, { supplier_pkh: desk.key.keyHash, agent_id: desk.agent.id });
    const receipt: Receipt = {
      prompt_hash: this.posted.prompt_hash, response_hash: sha256Hex(result), model: 'echo-v1', prompt_tokens: 120, completion_tokens: 40, wallclock_ms: 900,
      supplier_pkh: desk.key.keyHash, escrow_ref: ESCROW_REF, agent_did: desk.agent.did,
    };
    this.record = { escrow_ref: ESCROW_REF, receipt, receipt_signature: signed(receipt, desk.key), result };
  }

  /** The record with a changed receipt, signed again by the desk: a receipt that its signer really made. */
  resigned(change: Receipt, over: Partial<SentRecord> = {}): SentRecord {
    const receipt = { ...this.record.receipt, ...change };
    return { ...this.record, receipt, receipt_signature: signed(receipt, this.desk.key), ...over };
  }

  /** The ledger as it is now, for one read: the node, the two indexers and the deployment of the fixtures. */
  env(): LedgerEnv {
    const { posted } = this;
    const receiptHash = this.onLedger ?? sha256Hex(canonicalize({ receipt: this.record.receipt, signature: this.record.receipt_signature }));
    const outputs = {
      post: escrowUtxo(POST_TX, posted), claim: escrowUtxo(CLAIM_TX, { ...posted, state: 'Claimed' }),
      submit: escrowUtxo(SUBMIT_TX, { ...posted, state: 'Submitted', submitted_at: NOW - 5 * 60_000, result_receipt_hash: receiptHash }),
    };
    const live: Output[] = this.state === 'submitted' ? [outputs.submit] : this.state === 'claimed' ? [outputs.claim] : [];
    const spent: Output[] = this.state === 'submitted' ? [outputs.post, outputs.claim] : this.state === 'claimed' ? [outputs.post] : [outputs.post, outputs.claim, outputs.submit];
    // The row of the marketplace indexer for the Submitted output, with the members that the read compares with the Post output.
    const listed = {
      utxo_ref: `${SUBMIT_TX}#0`, state: 'Submitted', layout: 'identity', buyer_pkh: posted.buyer_pkh, supplier_pkh: posted.supplier_pkh,
      advert_ref: `${posted.advert_ref.txHash}#${posted.advert_ref.index}`, capability_id: posted.capability_id, request_spec_hash: posted.request_spec_hash, prompt_hash: posted.prompt_hash,
      payment_lovelace: String(posted.payment_lovelace), buyer_bond_lovelace: String(posted.buyer_bond_lovelace), supplier_bond_lovelace: String(posted.supplier_bond_lovelace),
      deliver_by: posted.deliver_by, posted_at: posted.posted_at, agent_id: posted.agent_id,
    };
    const chain = chainFake({ live, spent, txs: CHAIN_TXS, escrows: this.state === 'settled' ? [listed] : [] });
    const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = String(input);
      this.calls.push(url);
      const toKoios = url.startsWith(`${VERDICT_KOIOS}/`);
      if (toKoios ? this.koiosDown : this.indexerDown) throw new TypeError('fetch failed');
      return chain.f(input, init);
    }) as typeof fetch;
    return { provider: identityWorld(live), deployment: DEPLOYMENT, koiosUrl: VERDICT_KOIOS, fetchImpl };
  }
}
