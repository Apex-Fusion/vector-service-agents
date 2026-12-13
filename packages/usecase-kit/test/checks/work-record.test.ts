// packages/usecase-kit/test/checks/work-record.test.ts: the check of a work record. One test for each rule, each with an accepted twin: the same world with no change is accepted. Then the
// order of the rules, and the sources that cannot be read: they are never a pass, and never a refusal of the record.
// The world joins two fixtures of the repo. The agent that signs is an agent of the stub gateway of id-kit, with a key for transactions. The escrow is the identity escrow of the fixtures of
// buyer-core, read by the real read code (`ledgerPortOf`) over an offline node, a fake Koios and a fake marketplace indexer. No test here touches the network.
import { sign } from 'node:crypto';
import type { UTxO } from '@lucid-evolution/lucid';
import { createGatewayClient } from '@vsa/id-kit/client';
import { createStubGateway, ed25519Key, identifier } from '@vsa/id-kit/testing';
import type { StubAgent, StubGateway, TestKey } from '@vsa/id-kit/testing';
import { canonicalize, sha256Utf8Hex } from '@vsa/vector-read';
import type { IdentityEscrowDatum } from '@vsa/vector-read';
import { describe, expect, it } from 'vitest';
import { DEPLOYMENT, NOW, identityWorld } from '../../../buyer-core/test/fixtures/identity-world.ts';
import { CHAIN_TXS, CLAIM_TX, ESCROW_REF, POST_TX, SUBMIT_TX, chainFake, escrowUtxo, identityEscrow } from '../../../buyer-core/test/fixtures/escrow-identity.fixture.ts';
import {
  CheckUnavailableError, WORK_RECORD_MEMBERS, WORK_RECORD_READ_BUDGET_MS, WORK_RECORD_RULES, checkWorkRecord, ledgerPortOf, workRecordCheckOf,
} from '../../src/checks/index.ts';
import type { ChecksPorts, ReceiptCheck, WorkRecordResult } from '../../src/checks/index.ts';
import { buildCloudPlanDocument, checkVerdictForPlan, parseCloudPlanDocument, parsePlan, parseVerdictText, planSha256 } from '../../src/cloud/index.ts';
import { AGENT_RECEIPT_FIELDS } from '@vsa/buyer-core';
import { plan as samplePlan, verdict as sampleVerdict } from '../cloud/support.ts';
import { failing, withMember } from './support.ts';

/** The purposes of a key of a record, as the bits of the registry. */
const AUTHENTICATION = 1;
const TRANSACTION = 8;
const KOIOS = 'https://koios.example';
const RESULT = '{"schema":"vector.usecase.policy-verdict.v1","verdict":"allow"}';
const SUBMITTED_REF = `${SUBMIT_TX}#0`;

type Receipt = Record<string, unknown>;

interface WorldOptions {
  /** Changes the datum of the escrow, in each of its outputs. */
  escrow?: Partial<IdentityEscrowDatum>;
  /** The receipt hash that the Submitted output holds. The default is the hash of the signed receipt of the world. */
  onLedger?: string;
  /**
   * Where the escrow is. `settled` (the default): the buyer accepted, every output is spent, and the indexer lists the Submitted output. `submitted`: the Submitted output is live.
   * `claimed`: the supplier has not submitted. `unlisted`: settled, and the indexer lists nothing. `missing`: Koios has no output at the reference.
   */
  state?: 'settled' | 'submitted' | 'claimed' | 'unlisted' | 'missing';
  /** The answer text of the job. The default is a short text: the check does not read it. */
  result?: string;
  /** The budget of the ledger read. */
  budgetMs?: number;
  /** Replaces the fetch of the ledger. */
  fetch?: typeof fetch;
}

interface World {
  readonly gateway: StubGateway;
  readonly desk: StubAgent;
  /** The key that the record of the desk lists for transactions: the supplier key of the escrow. */
  readonly key: TestKey;
  readonly ports: ChecksPorts;
  readonly faults: Array<[string, unknown]>;
  /** Every request to Koios and to the indexer, in order. */
  readonly ledgerCalls: string[];
  /** The record that the desk gave for the escrow. */
  readonly record: { escrow_ref: string; receipt: Receipt; receipt_signature: string; result: string };
}

const signed = (receipt: Receipt, key: TestKey): string => sign(null, Buffer.from(canonicalize(receipt), 'utf8'), key.privateKey).toString('hex');

/** A world in which the record passes. The desk is Active, its record lists the key for transactions, the escrow hired the desk and pays the key, and the escrow holds the hash of the signed receipt. */
function makeWorld(over: WorldOptions = {}): World {
  const gateway = createStubGateway({ now: () => NOW });
  const key = ed25519Key('work record test: the transaction key');
  const authentication = ed25519Key('work record test: the authentication key');
  const desk = gateway.createAgent({
    label: 'work record test desk', authentication, keys: [{ key: authentication, purposes: AUTHENTICATION }, { key, purposes: TRANSACTION }],
    organisation: { domain: 'assurer.example', verified: true },
  });

  const posted = identityEscrow(NOW - 10 * 60_000, { supplier_pkh: key.keyHash, agent_id: desk.id, ...over.escrow });
  const receipt: Receipt = {
    prompt_hash: identityEscrow(NOW).prompt_hash, response_hash: sha256Utf8Hex(over.result ?? RESULT), model: 'echo-v1', prompt_tokens: 120, completion_tokens: 40, wallclock_ms: 900,
    supplier_pkh: key.keyHash, escrow_ref: ESCROW_REF, agent_did: desk.did,
  };
  const signature = signed(receipt, key);
  const receiptHash = over.onLedger ?? sha256Utf8Hex(canonicalize({ receipt, signature }));
  const claimed: IdentityEscrowDatum = { ...posted, state: 'Claimed' };
  const submitted: IdentityEscrowDatum = { ...posted, state: 'Submitted', submitted_at: NOW - 5 * 60_000, result_receipt_hash: receiptHash };
  const outputs = { post: escrowUtxo(POST_TX, posted), claim: escrowUtxo(CLAIM_TX, claimed), submit: escrowUtxo(SUBMIT_TX, submitted) };
  const state = over.state ?? 'settled';
  const live: UTxO[] = state === 'submitted' ? [outputs.submit] : state === 'claimed' ? [outputs.claim] : [];
  const spent: UTxO[] = state === 'missing' ? [] : state === 'submitted' ? [outputs.post, outputs.claim] : state === 'claimed' ? [outputs.post] : [outputs.post, outputs.claim, outputs.submit];
  // The row of the indexer for the Submitted output, with the members that the read compares with the Post output.
  const listed = {
    utxo_ref: SUBMITTED_REF, state: 'Submitted', layout: 'identity', buyer_pkh: posted.buyer_pkh, supplier_pkh: posted.supplier_pkh,
    advert_ref: `${posted.advert_ref.txHash}#${posted.advert_ref.index}`, capability_id: posted.capability_id, request_spec_hash: posted.request_spec_hash, prompt_hash: posted.prompt_hash,
    payment_lovelace: String(posted.payment_lovelace), buyer_bond_lovelace: String(posted.buyer_bond_lovelace), supplier_bond_lovelace: String(posted.supplier_bond_lovelace),
    deliver_by: posted.deliver_by, posted_at: posted.posted_at, agent_id: posted.agent_id,
  };
  const chain = chainFake({ live, spent, txs: CHAIN_TXS, escrows: state === 'settled' ? [listed] : [] });

  const faults: Array<[string, unknown]> = [];
  const client = createGatewayClient({ baseUrl: gateway.baseUrl, fetch: gateway.fetch, now: gateway.now });
  const ledger = ledgerPortOf({ provider: identityWorld(live), deployment: DEPLOYMENT, koiosUrl: KOIOS, fetchImpl: over.fetch ?? chain.f, budgetMs: over.budgetMs ?? WORK_RECORD_READ_BUDGET_MS });
  const ports: ChecksPorts = { clock: () => NOW, gateway: client, ledger, onFault: (source, cause) => { faults.push([source, cause]); } };
  return { gateway, desk, key, ports, faults, ledgerCalls: chain.calls, record: { escrow_ref: ESCROW_REF, receipt, receipt_signature: signature, result: over.result ?? RESULT } };
}

/** The record of the world with a changed receipt, signed again with `key`: a receipt that its signer really made. */
function resigned(world: World, change: Receipt, key: TestKey = world.key): World['record'] {
  const receipt = { ...world.record.receipt, ...change };
  return { ...world.record, receipt, receipt_signature: signed(receipt, key) };
}

const refusal = (rule: string, code: string) => ({ ok: false, rule, code });
const resolutions = (world: World): number => world.gateway.requests.filter((request) => request.path.startsWith('/1.0/identifiers/')).length;

async function expectUnavailable(ports: ChecksPorts, record: unknown, source: string): Promise<void> {
  const outcome = await checkWorkRecord(ports, record).then((answer) => answer, (error: unknown) => error);
  expect(outcome).toBeInstanceOf(CheckUnavailableError);
  expect((outcome as CheckUnavailableError).source).toBe(source);
}

describe('a record that passes', () => {
  it('is accepted with the agent, the escrow and the answer text, when the escrow was settled and the indexer names its Submitted output', async () => {
    const world = makeWorld();
    expect(await checkWorkRecord(world.ports, world.record)).toStrictEqual({ ok: true, agent_did: world.desk.did, escrow_ref: ESCROW_REF, result: RESULT });
    expect(world.faults).toStrictEqual([]);
    expect(resolutions(world)).toBe(1);
    expect(world.ledgerCalls.some((url) => url.endsWith(`/escrows?buyer=${identityEscrow(NOW).buyer_pkh}`))).toBe(true);
  });

  it('is accepted when the Submitted output of the escrow is live, with no call to the indexer', async () => {
    const world = makeWorld({ state: 'submitted' });
    expect(await checkWorkRecord(world.ports, world.record)).toStrictEqual({ ok: true, agent_did: world.desk.did, escrow_ref: ESCROW_REF, result: RESULT });
    expect(world.ledgerCalls.some((url) => url.includes('/escrows'))).toBe(false);
  });

  it('is accepted by the check bound to its ports', async () => {
    const world = makeWorld();
    expect(await workRecordCheckOf(world.ports)(world.record)).toMatchObject({ ok: true, agent_did: world.desk.did });
  });

  it('asks no supplier for a key: every request of the ledger read goes to Koios or to the indexer', async () => {
    const world = makeWorld();
    await checkWorkRecord(world.ports, world.record);
    expect(world.ledgerCalls.length).toBeGreaterThan(0);
    for (const url of world.ledgerCalls) expect(url.startsWith(`${KOIOS}/`) || url.includes('/escrows?buyer=')).toBe(true);
  });
});

describe('the rule record_present', () => {
  it.each([['null', null], ['undefined', undefined]])('refuses %s with verdict_missing, and reads nothing', async (_what, record) => {
    const world = makeWorld();
    expect(await checkWorkRecord(world.ports, record)).toMatchObject(refusal('record_present', 'verdict_missing'));
    expect(resolutions(world)).toBe(0);
    expect(world.ledgerCalls).toStrictEqual([]);
    expect((await checkWorkRecord(world.ports, world.record)).ok).toBe(true);
  });
});

describe('the rule record_form', () => {
  const throwing = new Proxy({}, { ownKeys() { throw new Error('no keys'); }, getPrototypeOf() { throw new Error('no prototype'); } });
  const cases: Array<[string, (world: World) => unknown]> = [
    ['a text', () => 'record'],
    ['a list', (w) => [w.record]],
    ['an object that throws when it is read', () => throwing],
    ['a record with no result', (w) => ({ escrow_ref: w.record.escrow_ref, receipt: w.record.receipt, receipt_signature: w.record.receipt_signature })],
    ['a record with one more member', (w) => ({ ...w.record, verdict: 'allow' })],
    ['a record whose result is an accessor', (w) => Object.defineProperty({ ...w.record }, 'result', { get: () => RESULT, enumerable: true })],
    ['an escrow reference in upper case', (w) => ({ ...w.record, escrow_ref: w.record.escrow_ref.toUpperCase() })],
    ['an escrow reference with no index', (w) => ({ ...w.record, escrow_ref: POST_TX })],
    ['a receipt that is a text', (w) => ({ ...w.record, receipt: JSON.stringify(w.record.receipt) })],
    ['a receipt that is null', (w) => ({ ...w.record, receipt: null })],
    ['a receipt with no agent, as a legacy escrow has it', (w) => ({ ...w.record, receipt: Object.fromEntries(Object.entries(w.record.receipt).filter(([name]) => name !== 'agent_did')) })],
    ['a receipt with one more field', (w) => ({ ...w.record, receipt: { ...w.record.receipt, verdict: 'allow' } })],
    ['a receipt for another escrow', (w) => ({ ...w.record, receipt: { ...w.record.receipt, escrow_ref: `${CLAIM_TX}#0` } })],
    ['a receipt whose agent is not a DID', (w) => ({ ...w.record, receipt: { ...w.record.receipt, agent_did: w.desk.id } })],
    ['a receipt whose key hash is a key', (w) => ({ ...w.record, receipt: { ...w.record.receipt, supplier_pkh: w.key.publicKeyHex } })],
    ['a receipt whose response hash is in upper case', (w) => ({ ...w.record, receipt: { ...w.record.receipt, response_hash: String(w.record.receipt.response_hash).toUpperCase() } })],
    ['a signature that is a number', (w) => ({ ...w.record, receipt_signature: 7 })],
    ['a result that is an object', (w) => ({ ...w.record, result: JSON.parse(RESULT) as unknown })],
  ];

  it.each(cases)('refuses %s with verdict_invalid, never throws, and reads nothing', async (_what, make) => {
    const world = makeWorld();
    const outcome = await checkWorkRecord(world.ports, make(world));
    expect(outcome).toMatchObject(refusal('record_form', 'verdict_invalid'));
    expect(resolutions(world)).toBe(0);
    expect(world.ledgerCalls).toStrictEqual([]);
    expect((await checkWorkRecord(world.ports, world.record)).ok).toBe(true);
  });

  it('names the field in the detail, and repeats no value of the record', async () => {
    const world = makeWorld();
    const marker = 'zq9-marker-7f3';
    const outcome = await checkWorkRecord(world.ports, { ...world.record, receipt: { ...world.record.receipt, agent_did: marker } });
    expect(outcome).toMatchObject({ ok: false, rule: 'record_form' });
    expect(JSON.stringify(outcome)).toContain('record.receipt.agent_did');
    expect(JSON.stringify(outcome)).not.toContain(marker);
  });
});

describe('the rule signature', () => {
  it('refuses a receipt that was changed after it was signed', async () => {
    const world = makeWorld();
    const changed = { ...world.record, receipt: { ...world.record.receipt, completion_tokens: 41 } };
    expect(await checkWorkRecord(world.ports, changed)).toMatchObject(refusal('signature', 'verdict_invalid'));
    expect(world.ledgerCalls).toStrictEqual([]);
    expect((await checkWorkRecord(world.ports, world.record)).ok).toBe(true);
  });

  it('refuses a signature that another key made over the same receipt', async () => {
    const world = makeWorld();
    const other = { ...world.record, receipt_signature: signed(world.record.receipt, ed25519Key('work record test: a key of nobody')) };
    expect(await checkWorkRecord(world.ports, other)).toMatchObject(refusal('signature', 'verdict_invalid'));
    expect((await checkWorkRecord(world.ports, world.record)).ok).toBe(true);
  });

  it.each([['an empty text', ''], ['a text that is not hex', 'zz'.repeat(64)], ['a signature with one more byte', (text: string) => `${text}00`]] as const)('refuses %s as the signature', async (_what, make) => {
    const world = makeWorld();
    const signature = typeof make === 'string' ? make : make(world.record.receipt_signature);
    expect(await checkWorkRecord(world.ports, { ...world.record, receipt_signature: signature })).toMatchObject(refusal('signature', 'verdict_invalid'));
  });
});

describe('the rule key_listed', () => {
  it('refuses a key that the record of the agent lists for authentication only', async () => {
    const world = makeWorld();
    world.gateway.setPurposes(world.desk, world.key, AUTHENTICATION);
    expect(await checkWorkRecord(world.ports, world.record)).toMatchObject(refusal('key_listed', 'verdict_invalid'));
    expect(world.ledgerCalls).toStrictEqual([]);
    world.gateway.setPurposes(world.desk, world.key, TRANSACTION);
    expect((await checkWorkRecord(world.ports, world.record)).ok).toBe(true);
  });

  it('refuses a key that the record of the agent does not hold any more', async () => {
    const world = makeWorld();
    world.gateway.removeKey(world.desk, world.key);
    expect(await checkWorkRecord(world.ports, world.record)).toMatchObject(refusal('key_listed', 'verdict_invalid'));
  });

  it('refuses a receipt that names another agent than the one that holds the key, though the signature is good', async () => {
    const world = makeWorld();
    const other = world.gateway.createAgent({ label: 'work record test: another desk', organisation: { domain: 'assurer.example', verified: true } });
    expect(await checkWorkRecord(world.ports, resigned(world, { agent_did: other.did }))).toMatchObject(refusal('key_listed', 'verdict_invalid'));
    expect(world.ledgerCalls).toStrictEqual([]);
    expect((await checkWorkRecord(world.ports, world.record)).ok).toBe(true);
  });

  it('refuses a receipt that names the authentication key of the agent, signed with that key', async () => {
    const world = makeWorld();
    const record = resigned(world, { supplier_pkh: world.desk.authentication.keyHash }, world.desk.authentication);
    expect(await checkWorkRecord(world.ports, record)).toMatchObject(refusal('key_listed', 'verdict_invalid'));
  });

  it('refuses a key that the DID document holds in a verification method that another agent controls, and takes it when the agent of the receipt controls the method', async () => {
    const world = makeWorld();
    const other = world.gateway.createAgent({ label: 'work record test: another controller', organisation: { domain: 'assurer.example', verified: true } });
    // The gateway answers as it does, and the test changes one member: the controller of the verification method that holds the key of the receipt.
    const methodId = `${world.desk.did}#${world.key.keyHash}`;
    const seen: unknown[] = [];
    const controlledBy = (controller: string): ChecksPorts => ({
      ...world.ports,
      gateway: {
        resolve: async (did) => {
          const answer = structuredClone(await world.ports.gateway.resolve(did));
          const methods: unknown = answer.ok && 'document' in answer.value ? answer.value.document.verificationMethod : undefined;
          if (!Array.isArray(methods)) throw new Error('the gateway of the test gave no verification methods');
          const method = (methods as Array<Record<string, unknown>>).find((one) => one.id === methodId);
          if (method === undefined) throw new Error('the gateway of the test gave no verification method for the key of the receipt');
          seen.push(method.controller);
          method.controller = controller;
          return answer;
        },
      },
    });
    const refused = await checkWorkRecord(controlledBy(other.did), world.record);
    expect(refused).toMatchObject(refusal('key_listed', 'verdict_invalid'));
    expect(refused.ok ? '' : refused.detail).toContain('does not hold the key that the receipt names');
    expect(world.ledgerCalls).toStrictEqual([]);
    // The twin: the same answer of the gateway with the agent of the receipt as the controller, which is what the gateway gave.
    expect((await checkWorkRecord(controlledBy(world.desk.did), world.record)).ok).toBe(true);
    expect(seen).toStrictEqual([world.desk.did, world.desk.did]);
  });
});

describe('the rule agent_active', () => {
  it('refuses an agent that is suspended with verdict_wrong_assurer, and takes it again when it is Active', async () => {
    const world = makeWorld();
    world.gateway.setStatus(world.desk, 'suspended', 'hold');
    expect(await checkWorkRecord(world.ports, world.record)).toMatchObject(refusal('agent_active', 'verdict_wrong_assurer'));
    expect(world.ledgerCalls).toStrictEqual([]);
    world.gateway.setStatus(world.desk, 'active');
    expect((await checkWorkRecord(world.ports, world.record)).ok).toBe(true);
  });

  it.each(['revoked', 'retired'] as const)('refuses an agent whose record ended (%s)', async (status) => {
    const world = makeWorld();
    world.gateway.setStatus(world.desk, status);
    expect(await checkWorkRecord(world.ports, world.record)).toMatchObject(refusal('agent_active', 'verdict_wrong_assurer'));
    expect(world.ledgerCalls).toStrictEqual([]);
  });

  it('refuses a receipt that names an agent with no record', async () => {
    const world = makeWorld();
    const record = resigned(world, { agent_did: `did:vector:${identifier('work record test: nobody')}` });
    expect(await checkWorkRecord(world.ports, record)).toMatchObject(refusal('agent_active', 'verdict_wrong_assurer'));
  });
});

describe('the rule result_hash', () => {
  it('refuses an answer text that is not the text that the receipt names', async () => {
    const world = makeWorld();
    const changed = { ...world.record, result: RESULT.replace('allow', 'deny') };
    expect(await checkWorkRecord(world.ports, changed)).toMatchObject(refusal('result_hash', 'verdict_invalid'));
    expect(world.ledgerCalls).toStrictEqual([]);
    expect((await checkWorkRecord(world.ports, world.record)).ok).toBe(true);
  });

  it('refuses an answer text with one more space at its end', async () => {
    const world = makeWorld();
    expect(await checkWorkRecord(world.ports, { ...world.record, result: `${RESULT} ` })).toMatchObject(refusal('result_hash', 'verdict_invalid'));
  });
});

describe('the rule on_ledger', () => {
  const twin = async (): Promise<void> => {
    const world = makeWorld();
    expect((await checkWorkRecord(world.ports, world.record)).ok).toBe(true);
  };

  it('refuses a signed receipt whose hash is not the hash that the escrow holds', async () => {
    const world = makeWorld({ onLedger: 'cd'.repeat(32) });
    const outcome = await checkWorkRecord(world.ports, world.record);
    expect(outcome).toMatchObject(refusal('on_ledger', 'verdict_invalid'));
    expect((outcome as { detail: string }).detail).toContain('on_chain_hash_matches');
    await twin();
  });

  it('refuses a second receipt of the same agent for the same escrow: the escrow holds the hash of the first', async () => {
    const world = makeWorld();
    const second = '{"schema":"vector.usecase.policy-verdict.v1","verdict":"allow","reasons":[]}';
    const record = { ...resigned(world, { response_hash: sha256Utf8Hex(second) }), result: second };
    expect(await checkWorkRecord(world.ports, record)).toMatchObject(refusal('on_ledger', 'verdict_invalid'));
    expect((await checkWorkRecord(world.ports, world.record)).ok).toBe(true);
  });

  it('refuses a receipt whose escrow hired another agent', async () => {
    const world = makeWorld({ escrow: { agent_id: identifier('work record test: the agent of the escrow') } });
    const outcome = await checkWorkRecord(world.ports, world.record);
    expect(outcome).toMatchObject(refusal('on_ledger', 'verdict_invalid'));
    expect((outcome as { detail: string }).detail).toContain('fields_match');
    await twin();
  });

  it('refuses a receipt whose escrow pays another key', async () => {
    const world = makeWorld({ escrow: { supplier_pkh: ed25519Key('work record test: the supplier of the escrow').keyHash } });
    const outcome = await checkWorkRecord(world.ports, world.record);
    expect(outcome).toMatchObject(refusal('on_ledger', 'verdict_invalid'));
    expect((outcome as { detail: string }).detail).toContain('supplier_key_matches');
  });

  it('refuses a receipt for another request than the one that the escrow committed to', async () => {
    const world = makeWorld({ escrow: { prompt_hash: 'ab'.repeat(32) } });
    const outcome = await checkWorkRecord(world.ports, world.record);
    expect(outcome).toMatchObject(refusal('on_ledger', 'verdict_invalid'));
    expect((outcome as { detail: string }).detail).toContain('prompt_hash_matches');
  });
});

describe('the order of the rules', () => {
  it('gives the rule that comes first when a record breaks two', async () => {
    // The signature before the purposes of the key.
    const first = makeWorld();
    first.gateway.setPurposes(first.desk, first.key, AUTHENTICATION);
    expect(await checkWorkRecord(first.ports, { ...first.record, receipt: { ...first.record.receipt, model: 'other' } })).toMatchObject({ rule: 'signature' });
    // The key before the status.
    const second = makeWorld();
    second.gateway.setPurposes(second.desk, second.key, AUTHENTICATION);
    second.gateway.setStatus(second.desk, 'suspended', 'hold');
    expect(await checkWorkRecord(second.ports, second.record)).toMatchObject({ rule: 'key_listed' });
    // The status before the hash of the answer text.
    const third = makeWorld();
    third.gateway.setStatus(third.desk, 'suspended', 'hold');
    expect(await checkWorkRecord(third.ports, { ...third.record, result: 'other' })).toMatchObject({ rule: 'agent_active' });
    // The hash of the answer text before the ledger.
    const fourth = makeWorld({ onLedger: 'cd'.repeat(32) });
    expect(await checkWorkRecord(fourth.ports, { ...fourth.record, result: 'other' })).toMatchObject({ rule: 'result_hash' });
    expect(fourth.ledgerCalls).toStrictEqual([]);
  });

  it('has one code for each rule, in the order of the checks', () => {
    expect([...WORK_RECORD_RULES]).toStrictEqual(['record_present', 'record_form', 'signature', 'key_listed', 'agent_active', 'result_hash', 'on_ledger']);
    expect([...WORK_RECORD_MEMBERS]).toStrictEqual(['escrow_ref', 'receipt', 'receipt_signature', 'result']);
  });
});

describe('a source that cannot be read', () => {
  it.each([
    ['a gateway that answers 503', { status: 503, body: '{}' }], ['a network that fails', 'network' as const], ['an answer that is not a resolution', { status: 200, body: 'not json' }],
  ])('throws CheckUnavailableError for %s, and never refuses the record', async (_what, fault) => {
    const world = makeWorld();
    world.gateway.fault(`/1.0/identifiers/${world.desk.did}`, fault);
    await expectUnavailable(world.ports, world.record, 'identity gateway');
    expect(world.faults).toHaveLength(1);
    expect(world.ledgerCalls).toStrictEqual([]);
    world.gateway.fault(`/1.0/identifiers/${world.desk.did}`, null);
    expect((await checkWorkRecord(world.ports, world.record)).ok).toBe(true);
  });

  it('throws CheckUnavailableError when the ledger cannot be read, and tells the service the cause', async () => {
    const world = makeWorld({ fetch: failing as unknown as typeof fetch });
    await expectUnavailable(world.ports, world.record, 'escrow');
    expect(world.faults.map(([source]) => source)).toStrictEqual(['escrow']);
  });

  it('ends inside the budget of the read when the ledger does not answer', async () => {
    const never = (() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;
    const world = makeWorld({ fetch: never, budgetMs: 40 });
    const started = performance.now();
    await expectUnavailable(world.ports, world.record, 'escrow');
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it.each([
    ['the Post output of the escrow is not found', 'missing'],
    ['the escrow is Claimed and has no receipt hash yet', 'claimed'],
    ['the escrow was settled and the indexer lists no Submitted output of it', 'unlisted'],
  ] as const)('throws CheckUnavailableError when %s: the read cannot tell it from a source that is behind', async (_what, state) => {
    const world = makeWorld({ state });
    await expectUnavailable(world.ports, world.record, 'escrow');
    expect(world.faults).toHaveLength(1);
    const twin = makeWorld();
    expect((await checkWorkRecord(twin.ports, twin.record)).ok).toBe(true);
  });

  it('has a budget that leaves a cloud call inside the time that an agent waits for it', () => {
    // This check, the two reads of 12 seconds of the approval check and the 5 seconds of a policy engine, against the 60 seconds of one call to a mock system.
    expect(WORK_RECORD_READ_BUDGET_MS).toBe(8_000);
    expect(WORK_RECORD_READ_BUDGET_MS + 2 * 12_000 + 5_000).toBeLessThanOrEqual(40_000);
  });
});

describe('an answer of the ledger port that cannot be judged', () => {
  const answerOf = async (world: World): Promise<ReceiptCheck> => world.ports.ledger.escrowReceipt({
    escrowRef: ESCROW_REF, receipt: world.record.receipt, signature: world.record.receipt_signature, result: world.record.result, supplierPubKeyHex: world.key.publicKeyHex,
  });
  const withAnswer = (world: World, answer: unknown): ChecksPorts => ({ ...world.ports, ledger: { ...world.ports.ledger, escrowReceipt: async () => answer as ReceiptCheck } });

  it('takes the answer of the real read as it is', async () => {
    const world = makeWorld();
    const answer = await answerOf(world);
    expect(answer).toMatchObject({ verdict: 'verified', escrowRef: ESCROW_REF, agentDid: world.desk.did, supplierPkh: world.key.keyHash, submittedRef: SUBMITTED_REF, submittedSpent: true, submittedVia: 'indexer', keyFrom: 'argument' });
    expect(await checkWorkRecord(withAnswer(world, answer), world.record)).toMatchObject({ ok: true });
  });

  const changes: Array<[string, (answer: ReceiptCheck, world: World) => unknown]> = [
    ['null', () => null],
    ['a text', () => 'verified'],
    ['an answer for another escrow', (a) => withMember(a, 'escrowRef', `${CLAIM_TX}#0`)],
    ['an answer with no rows', (a) => withMember(a, 'checks', null)],
    ['a row that is missing', (a) => withMember(a, 'checks', { ...a.checks, signature_valid: undefined })],
    ['a row with a state that is not known', (a) => withMember(a, 'checks.on_chain_hash_matches.state', 'ok')],
    ['a row with no note', (a) => withMember(a, 'checks.fields_match.note', null)],
    ['a row that was skipped under the verdict verified', (a) => withMember(a, 'checks.on_chain_hash_matches.state', 'skipped')],
    ['the verdict failed over rows that all pass', (a) => withMember(a, 'verdict', 'failed')],
    ['rows that all pass for an escrow of another agent', (a) => withMember(a, 'agentDid', `did:vector:${identifier('work record test: another agent')}`)],
    ['rows that all pass for an escrow of a legacy layout', (a) => withMember(a, 'agentDid', null)],
    ['rows that all pass for an escrow of another key', (a, w) => withMember(a, 'supplierPkh', w.desk.authentication.keyHash)],
    ['a supplier key hash in upper case', (a) => withMember(a, 'supplierPkh', a.supplierPkh.toUpperCase())],
  ];

  it.each(changes)('throws CheckUnavailableError for %s, and never passes the record', async (_what, change) => {
    const world = makeWorld();
    const answer = await answerOf(world);
    await expectUnavailable(withAnswer(world, change(answer, world)), world.record, 'escrow');
    expect(world.faults.at(-1)?.[0]).toBe('escrow');
  });

  it('throws CheckUnavailableError for a row that was skipped, with a verdict that says so', async () => {
    const world = makeWorld();
    const answer = withMember(withMember(await answerOf(world), 'checks.on_chain_hash_matches.state', 'skipped'), 'verdict', 'incomplete');
    await expectUnavailable(withAnswer(world, answer), world.record, 'escrow');
  });

  it('refuses the record for a row that failed, with a verdict that says so', async () => {
    const world = makeWorld();
    const answer = withMember(withMember(await answerOf(world), 'checks.prompt_hash_matches.state', 'fail'), 'verdict', 'failed');
    expect(await checkWorkRecord(withAnswer(world, answer), world.record)).toMatchObject(refusal('on_ledger', 'verdict_invalid'));
  });

  it('throws CheckUnavailableError when the port throws', async () => {
    const world = makeWorld();
    await expectUnavailable({ ...world.ports, ledger: { ...world.ports.ledger, escrowReceipt: failing } }, world.record, 'escrow');
    const cause = world.faults.at(-1)?.[1];
    expect(cause).toBeInstanceOf(TypeError);
  });
});

describe('the detail of a refusal', () => {
  it('is one short line with no long hex value', async () => {
    const results: WorkRecordResult[] = [];
    const tampered = makeWorld({ onLedger: 'cd'.repeat(32) });
    results.push(await checkWorkRecord(tampered.ports, tampered.record));
    const hired = makeWorld({ escrow: { agent_id: identifier('work record test: the agent of the escrow') } });
    results.push(await checkWorkRecord(hired.ports, hired.record));
    const changed = makeWorld();
    results.push(await checkWorkRecord(changed.ports, { ...changed.record, receipt_signature: 'zz' }));
    for (const result of results) {
      expect(result.ok).toBe(false);
      const detail = (result as { detail: string }).detail;
      expect(detail.length).toBeLessThanOrEqual(260);
      expect(detail).not.toMatch(/[0-9a-f]{56,}/);
      expect(detail).not.toMatch(/[^\x20-\x7e]/);
    }
  });
});

describe('the verdict record of a cloud plan document', () => {
  /** The world of a Policy Desk that answered `verdict` for the plan, and the proposal document that the Provisioning Agent built from the plan and the delivery. */
  function cloudWorld(verdictFor: (planSha: string) => Record<string, unknown>) {
    const parsedPlan = parsePlan(samplePlan());
    if (!parsedPlan.ok) throw new Error(parsedPlan.detail);
    const plan = parsedPlan.value;
    const planSha = planSha256(plan);
    if (!planSha.ok) throw new Error(planSha.detail);
    const text = JSON.stringify(verdictFor(planSha.value));
    const world = makeWorld({ result: text });
    const built = buildCloudPlanDocument(plan, { escrow_ref: world.record.escrow_ref, receipt: world.record.receipt as never, receipt_signature: world.record.receipt_signature, text });
    if (!built.ok) throw new Error(built.detail);
    return { world, plan, document: built.value };
  }

  it('goes from the bytes of the document to the verdict: the parser of the document, this check, the parser of the verdict, and the rule of the plan', async () => {
    const { world, plan, document } = cloudWorld((planSha) => sampleVerdict(planSha));
    // A relying party gets the document as JSON text.
    const received = parseCloudPlanDocument(JSON.parse(JSON.stringify(document)));
    if (!received.ok) throw new Error(received.detail);
    const checked = await checkWorkRecord(world.ports, received.value.verdict_record);
    expect(checked).toMatchObject({ ok: true, agent_did: world.desk.did, escrow_ref: ESCROW_REF });
    if (!checked.ok) return;
    const verdict = parseVerdictText(checked.result);
    if (!verdict.ok) throw new Error(verdict.detail);
    expect(checkVerdictForPlan(verdict.value, received.value.plan)).toMatchObject({ ok: true });
    expect(verdict.value.verdict).toBe('allow');
    expect(plan).toStrictEqual(received.value.plan);
  });

  it('gives the verdict of another plan the refusal verdict_wrong_plan after the record passed: the record is good, and it is not for this plan', async () => {
    const { world, document } = cloudWorld(() => sampleVerdict('7a'.repeat(32)));
    const checked = await checkWorkRecord(world.ports, document.verdict_record);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const verdict = parseVerdictText(checked.result);
    if (!verdict.ok) throw new Error(verdict.detail);
    expect(checkVerdictForPlan(verdict.value, document.plan)).toMatchObject({ ok: false, code: 'verdict_wrong_plan' });
  });

  it('has the member names of a verdict record of the cloud folder, and a receipt with the nine fields of the buyer code', () => {
    const { document } = cloudWorld((planSha) => sampleVerdict(planSha));
    expect(Object.keys(document.verdict_record)).toStrictEqual([...WORK_RECORD_MEMBERS]);
    expect(Object.keys(document.verdict_record.receipt).sort()).toStrictEqual([...AGENT_RECEIPT_FIELDS].sort());
  });
});
