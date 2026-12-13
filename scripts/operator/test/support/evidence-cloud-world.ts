// scripts/operator/test/support/evidence-cloud-world.ts - a world for the evidence task of use case 4 (cloud provisioning): a fake ledger, a fake mock service and the files of one run.
// `cloudRun` writes the run record, the reports and the facts of a clean run or of a failure run, runs the task `evidence` and gives the file that it wrote. Each option breaks one fact of the run,
// so that a test can show the rule that refuses it. No part of this world touches a network.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { blake2b256Hex } from '../../../../packages/buyer-core/src/index.ts';
import { PURPOSE } from '../../../../packages/buyer-core/src/vendored/mcp/identity-rules.ts';
import { REDEEMER } from '../../../../packages/buyer-core/src/vendored/mcp/marketplace-constants.ts';
import type { Contract, Row, TxIo, TxRow } from '../../../../packages/buyer-core/test/fixtures/ledger-read-world.ts';
import {
  DAY, attestation, attestationUtxo, delegation, delegationUtxo, koiosRow, ledgerWorld, liveRecord, MAINNET, recordUtxo, vaultUtxo,
} from '../../../../packages/buyer-core/test/fixtures/ledger-read-world.ts';
import { advertUtxo, escrowUtxo, identityEscrow, IDENTITY_ADVERT } from '../../../../packages/buyer-core/test/fixtures/escrow-identity.fixture.ts';
import { VERDICT_SCHEMA, buildCloudPlanDocument, planSha256 } from '../../../../packages/usecase-kit/src/cloud/index.ts';
import type { CloudPlan } from '../../../../packages/usecase-kit/src/cloud/index.ts';
import { makeProposal, PROPOSAL_SCHEMA, RECEIPT_CHECKS, RESULT_SCHEMA } from '../../../../packages/usecase-kit/src/protocol/index.ts';
import type { ProtocolResult } from '../../../../packages/usecase-kit/src/protocol/index.ts';
import { canonicalize, plutusAddressFromBech32, plutusAddressToBech32, promptHashForPayload } from '../../../../packages/vector-read/src/index.ts';
import { decodeVaultDatum, encodeVaultDatum, utf8Hex } from '../../../../packages/vector-read/src/identity-codec.ts';
import type { Delegator } from '../../../../packages/vector-read/src/identity-codec.ts';
import { parseKeyText } from '../../../checks/lib/keys.ts';
import type { Utxo } from '../../../checks/lib/platform.ts';
import { CLAIM_STAKE_LOVELACE, CLAIM_WINDOW_MS, RUN_APPROVAL_VALIDITY_MS } from '../../lib/claim-constants.ts';
import type { AgentSpec, TenantDecider } from '../../lib/contract.ts';
import { cloudProvisioning } from '../../lib/evidence/cloud-provisioning.ts';
import { isObject, txOf } from '../../lib/evidence/types.ts';
import type { Obj } from '../../lib/evidence/types.ts';
import { FactsFile } from '../../lib/facts.ts';
import { MOCK_PUBLIC_BASE } from '../../lib/mock-hosts.ts';
import { canonicalSha256 } from '../../lib/platform.ts';
import { runTask } from '../../lib/runner.ts';
import { createEvidenceTask } from '../../tasks/evidence.ts';
import data from '../../usecases/cloud-provisioning.ts';
import { PackHosted } from './pack-hosted.ts';
import { ScriptedNode, hashOf, taskWorld } from './task-world.ts';

/** The revision of the policy of the mock service, written by hand: the SHA-256 of `services/mock-systems/policy/cloud.rego`. The data test holds it to that file and to the value that the pack computes. */
export const CLOUD_POLICY_SHA256 = '39454f1e99ae7c4ef641bb504e10ed691569242223c54d108a578aa964714e65';

const BASE = Date.UTC(2026, 11, 1);
const MS = 60_000;
const ms = (minute: number): number => BASE + minute * MS;
const iso = (minute: number): string => new Date(ms(minute)).toISOString();
const hash = (label: string): string => hashOf(`cloud evidence ${label}`);
const block = (minute: number) => ({ hash: hash(`block ${minute}`), abs_slot: 30_000_000 + minute * 60, block_height: 9_000_000 + minute, block_time: ms(minute) / 1000 });
const datumHash = (hex: string): string => blake2b256Hex(Buffer.from(hex, 'hex'));
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const ref = (label: string, ix = 0): string => `${hash(label)}#${ix}`;
const id = (agent: string): string => hash(`did ${agent}`);
const did = (agent: string): string => `did:vector:${id(agent)}`;
const key = (name: string) => parseKeyText(hash(`test key ${name}`), 'run');
const keyAddress = (pkh: string): string => plutusAddressToBech32({ paymentCredential: { type: 'VerificationKey', hash: pkh }, stakeCredential: null }, 1);
const agent = data.agents.find(({ kind }) => kind === 'provisioning-agent')!;
const desk = data.agents.find(({ kind }) => kind === 'policy-desk')!;
const principal = key('hirer');
const parentKey = key('provisioning delegation');
const owner: Delegator = { type: 'PrincipalKey', hash: principal.keyHash, organisation: null };
const DECLARED_ISSUER = did('hirer');
const VERIFY = Object.fromEntries(RECEIPT_CHECKS.map((name) => [name, true]));
const DELEGATION = hash('delegation');
const ROOT_VAULT = ref('vault');
const asRef = (utxo: Utxo): string => `${utxo.txHash}#${utxo.outputIndex}`;
const wallet = keyAddress(principal.keyHash);
const HOSTED = 'https://builder.example/mcp';
const INDEXER = 'https://marketplace.example';
const KOIOS = 'https://koios.example';
const MOCK_TOKEN = hash('fixture mock operator token');
const POLICY_SET = hash('policy set');
const LOCK = 4_000_000n;
/** The minute at which each request of a run starts. The failure run has the order that the pack drives: b, d, a, c, f, and e last, because its Undelegate ends the delegation of the run. */
const STARTS = { clean: { 1: 10, 2: 30 }, failure: { b: 10, d: 40, a: 70, c: 100, f: 140, e: 200 } } as const;
const END = { clean: 60, failure: 250 } as const;
type Key = '1' | '2' | 'a' | 'b' | 'c' | 'd' | 'e' | 'f';

export interface CloudOptions {
  /** The decider that the tenant fact names. Absent: the tenant was made with no decider, and its lines say `builtin`. */
  readonly decider?: TenantDecider;
  /** A failure run with these steps only. */
  readonly only?: readonly Key[];
  readonly wrongAuthority?: boolean;
  readonly noClose?: boolean;
  /** The verdict of request 1 names the hash of another plan. */
  readonly otherPlanVerdict?: boolean;
  /** The verdict of request 2 is `allow`. */
  readonly allowProduction?: boolean;
  /** The plan check of request 1 is paid from the wallet and not from the vault. */
  readonly walletCheck?: boolean;
  /** The log holds no read of the catalogue for request 1. */
  readonly noCatalogueRead?: boolean;
  /**
   * What the cloud system did with the call of a step, against what the signed result says, or what the line of the call says against what the mock service writes. `engine-decision`: the line
   * names a decision of the policy engine for a call that the engine did not decide.
   */
  readonly call?: { readonly step: Key; readonly change: 'refused' | 'other-code' | 'no-resource' | 'resource' | 'same-digest' | 'first-verdict' | 'other-decider' | 'other-revision' | 'no-decision-id' | 'right-specialist' | 'after-submit'
    | 'no-digest' | 'no-verdict-ref' | 'names-digest' | 'names-verdict' | 'names-approval' | 'engine-decision' };
  /** The approval of request 2 covers another digest. */
  readonly otherApproval?: boolean;
  /** The approval of step d is not revoked. */
  readonly notRevoked?: boolean;
  /** The Undelegate of step e is after the refused call. */
  readonly lateUndelegate?: boolean;
  /** The Reclaim of step f is before the deadline of the escrow. */
  readonly earlyReclaim?: boolean;
  /** The plan check of step f is posted after the Submit of its proposal. */
  readonly lateCheck?: boolean;
  /** The resource of the sub-delegation of the specialist of request 1: the system on another origin, or the route of the system and not the system. */
  readonly resource?: 'other-origin' | 'route-path';
  /** The plan check of step b gets no answer and ends with a Reclaim, as the plan check of step f does: the Policy Desk runs with its fault, and the run has no `execute` of the step. */
  readonly lostCheck?: 'b';
  /** The log holds one more read of the policy set, with the X.509-SVID of an agent that is no agent of the run. */
  readonly strangerPolicyRead?: boolean;
  /**
   * The fault entries of the run: none for the Provisioning Agent, or the result of `propose` of step b names a fault that no entry shows, or the Provisioning Agent runs `propose` of step b
   * with a fault value that an entry shows and that its result names, and with none again from `execute` on.
   */
  readonly fault?: 'no-entry' | 'in-clean-step' | 'switch-in-clean-step';
}

function accepted<T>(result: ProtocolResult<T, string>): T {
  if (!result.ok) throw new Error(result.detail);
  return result.value;
}
function input(reference: string, credential = principal.keyHash, address = wallet): TxIo {
  return { tx_hash: txOf(reference), tx_index: Number(reference.slice(65)), payment_addr: { cred: credential, bech32: address }, value: '5000000', inline_datum: null, asset_list: [] };
}
function io(utxo: Utxo): TxIo {
  const row = koiosRow(utxo);
  return { ...input(asRef(utxo), row.payment_cred, utxo.address), value: row.value, inline_datum: utxo.datum ? { bytes: utxo.datum } : null,
    datum_hash: utxo.datum ? datumHash(utxo.datum) : null, asset_list: row.asset_list };
}
function spend(script: string, source: TxIo, action: number, fields: unknown[] = []): Contract {
  return { script_hash: script, spends_input: { tx_hash: source.tx_hash, tx_index: source.tx_index }, valid_contract: true,
    input: { redeemer: { purpose: 'spend', datum: { hash: hash('redeemer'), value: { constructor: action, fields } } } } };
}
const mint = (script: string): Contract => ({
  script_hash: script, spends_input: null, valid_contract: true, input: { redeemer: { purpose: 'mint', datum: { hash: hash('mint redeemer'), value: { constructor: 0, fields: [] } } } },
});
const movement = (policy_id: string, asset_name: string, quantity: string): Obj => ({ policy_id, asset_name, quantity });

interface Hire {
  readonly step: string; readonly agent: AgentSpec; readonly result: Obj | null; readonly at: number; readonly submitted: number; readonly end: number;
  readonly request?: string; readonly paid: boolean; readonly deliverBy?: number;
}
interface Delivered { readonly escrow: string; readonly receipt: Obj; readonly signature: string; readonly text: string }

export async function cloudRun(kind: 'clean' | 'failure', options: CloudOptions = {}) {
  const failure = kind === 'failure';
  const label = failure ? 'r2' : 'r1';
  const tenant = `fixture-${label}`;
  const decider = options.decider ?? 'builtin';
  const makers = new Map(data.agents.map((one) => [one.id, key(one.id)]));
  const txs: TxRow[] = [];
  const blocks = new Map<string, ReturnType<typeof block>>();
  const blocksOf = new Map<string, ReturnType<typeof block>>();
  const epochs = new Map<string, number>();
  const outputs: Row[] = [];
  const live: Utxo[] = [];
  const settled = new Set<string>();
  const submittedByEscrow = new Map<string, string>();
  const entries: Obj[] = [];
  const reports = new Map<string, string>();
  const initial = new Map<string, Utxo>();
  const subDelegations: Obj[] = [];
  const approvals: Obj[] = [];
  const log: Obj[] = [];
  const privateLog: Obj[] = [];
  const resources: Obj[] = [];
  const faults: Obj[] = [];
  let vaultHead = ROOT_VAULT;
  const vaultOutputs = new Map<string, Utxo>();
  const steps = (Object.keys(STARTS[kind]) as Key[]).filter((one) => options.only === undefined || options.only.includes(one));
  const vaultFunds = failure ? 29_300_000n : 9_300_000n;
  const tx = (tx_hash: string, at: number, inputs: TxIo[] = [], made: TxIo[] = [], plutus_contracts: Contract[] = [], assets_minted: Obj[] = [], fields: Obj = {}): void => {
    const atBlock = block(at);
    const index = epochs.get(atBlock.hash) ?? 0;
    epochs.set(atBlock.hash, index + 1);
    blocks.set(atBlock.hash, atBlock);
    blocksOf.set(tx_hash, atBlock);
    txs.push({ tx_hash, tx_timestamp: atBlock.block_time, inputs, outputs: made, plutus_contracts, assets_minted, fee: '200000',
      block_hash: atBlock.hash, absolute_slot: atBlock.abs_slot, block_height: atBlock.block_height, tx_block_index: index, ...fields });
    settled.add(tx_hash);
  };
  const historical = (utxo: Utxo, is_spent: boolean): void => { outputs.push(koiosRow(utxo, { is_spent, datum_hash: utxo.datum ? datumHash(utxo.datum) : null })); };
  let models = 0;
  /** A model decision. The core confirms the transaction of its escrow, and this module reads no more of it. */
  const decision = (name: string, choice: unknown): Obj => {
    const escrow_ref = ref(`model ${models++}`);
    settled.add(txOf(escrow_ref));
    return { name, choice, reasoning: 'Private model reasoning.', inference: { path: 'marketplace', accepted: 'confirmed', sub_job: {
      capability_id: 'llm.text.generate.v1', advert_ref: ref('model advert'), escrow_ref, supplier_pkh: key('model supplier').keyHash,
      receipt: { escrow_ref, model: 'fixture-model' }, receipt_signature: 'ab'.repeat(64), verification: VERIFY,
    } } };
  };
  /** A line of the log of the mock service for a token call, with the members that a cloud line adds. */
  const access = (actors: string[], delegationId: string, route: string, at: number, status: number, more: Obj = {}): Obj => ({
    tenant, at: iso(at), route, act: actors, sub: `https://gateway.example/principals/key/${principal.keyHash}`, delegation: delegationId,
    credential: 'token', status, decision: status < 400 ? 'allowed' : 'refused', code: null, rule: null, path: 'do not publish caller paths', ...more,
  });
  /** The line of the read of the policy set. The Policy Desk reads it for each plan check that it answers, with the X.509-SVID of its service key: the line has no actor chain and no delegation. */
  const policyRead = (of: string, at: number): Obj => ({
    tenant, at: iso(at), route: 'GET /policy/set', act: [], sub: `spiffe://gateway.example/agent/${of}`, delegation: null,
    credential: 'x509-svid', status: 200, decision: 'allowed', code: null, rule: null, path: 'do not publish caller paths',
  });

  const baseDelegation = delegation({ delegator: owner, delegate: id(options.wrongAuthority ? desk.id : agent.id), delegateKey: parentKey.keyHash, depth: 1,
    notBefore: ms(1), notAfter: ms(331), value: { perTx: LOCK, total: vaultFunds, periodMs: DAY },
    actions: ['marketplace.hire.v1', 'portal.catalogue.read', 'cloud.provision'].map(utf8Hex) });
  const delegationOutput = delegationUtxo(DELEGATION, baseDelegation, { txHash: hash('delegate') });
  historical(delegationOutput, true);
  tx(hash('delegate'), 1, [input(ref('delegate seed'))], [io(delegationOutput)], [mint(MAINNET.delegation.hash)], [movement(MAINNET.delegation.hash, DELEGATION, '1')]);
  // The hirer ends the delegation after the vault is closed. In step e it ends it while the specialist waits.
  const undelegateAt = steps.includes('e') ? STARTS.failure.e + (options.lateUndelegate ? 21 : 17) : END[kind] + 1;
  tx(hash('undelegate'), undelegateAt, [io(delegationOutput)], [], [mint(MAINNET.delegation.hash)], [movement(MAINNET.delegation.hash, DELEGATION, '-1')]);
  const root = vaultUtxo({ type: 'Live', owner, delegation: DELEGATION, spent: 0n, periodStart: 0 }, vaultFunds, { txHash: txOf(ROOT_VAULT), outputIndex: 0 });
  vaultOutputs.set(ROOT_VAULT, root);
  historical(root, true);
  tx(txOf(ROOT_VAULT), 2, [input(ref('vault seed'))], [io(root)]);
  const hirer = { ...recordUtxo(id('hirer'), liveRecord({ controller: principal.publicKeyHex })), txHash: hash('hirer registration') };
  historical(hirer, false);
  live.push(hirer);
  tx(hirer.txHash, 0, [], [io(hirer)]);
  for (const one of data.agents) {
    const maker = makers.get(one.id)!;
    const record = liveRecord({ createdAt: ms(0) - DAY }, one === agent ? [maker.publicKeyHex, parentKey.publicKeyHex] : [maker.publicKeyHex]);
    const utxo = { ...recordUtxo(id(one.id), record), txHash: hash(`registered ${one.id}`) };
    initial.set(one.id, utxo);
    historical(utxo, false);
    live.push(utxo);
    tx(utxo.txHash, 0, [input(ref(`register ${one.id}`))], [io(utxo)], [mint(MAINNET.identity.hash)], [movement(MAINNET.identity.hash, id(one.id), '1')]);
    const publicAdvert = advertUtxo({ ...IDENTITY_ADVERT, supplier_pkh: maker.keyHash, capability_id: one.capability, model: one.adverts[0]!.model, agent_id: id(one.id),
      endpoint_url: one.endpoint }, { txHash: hash(`advert ${one.id}`), address: MAINNET.advert.address });
    historical(publicAdvert, false);
    tx(publicAdvert.txHash, 0, [input(ref(`advert seed ${one.id}`))], [io(publicAdvert)]);
  }
  for (const child of data.subagents) {
    const record = { ...recordUtxo(id(child.id), liveRecord({ lineage: { type: 'Subagent', parent: id(agent.id), parentEpoch: 0, depth: 1 },
      keys: [{ keyType: 'Ed25519', key: key(`${child.id}-auth`).publicKeyHex, purposes: PURPOSE.authentication, pop: null },
        { keyType: 'Ed25519', key: key(`${child.id}-delegation`).publicKeyHex, purposes: PURPOSE.delegation, pop: null }],
    })), txHash: hash(`record ${child.id}`) };
    historical(record, false);
    initial.set(child.id, record);
    live.push(record);
    tx(record.txHash, 0, [input(ref(`record seed ${child.id}`))], [io(record)], [mint(MAINNET.identity.hash)], [movement(MAINNET.identity.hash, id(child.id), '1')],
      { reference_inputs: [io(initial.get(agent.id)!)] });
  }

  /** One hire on the fake ledger with its report: Post, Claim, Submit and Accept, or Post, Claim and the Reclaim of the payer when the hire has no result. */
  function installHire(hire: Hire): Delivered {
    const { step, result } = hire;
    const post = hash(`post ${step}`);
    const escrow = `${post}#0`;
    const claim = hash(`claimed ${step}`);
    const submission = hash(`submitted ${step}`);
    const end = hash(`${result === null ? 'reclaim' : 'accept'} ${step}`);
    const maker = makers.get(hire.agent.id)!;
    const resultText = JSON.stringify(result);
    const prompt = hire.request === undefined ? hash(`prompt ${step}`) : promptHashForPayload(hire.request);
    const advert = hire.agent.adverts[0]!;
    const receipt = { escrow_ref: escrow, prompt_hash: prompt, response_hash: sha256(resultText), model: advert.model, supplier_pkh: maker.keyHash, prompt_tokens: 0, completion_tokens: 0, wallclock_ms: 5_000 };
    const signature = maker.signMessage(Buffer.from(canonicalize(receipt), 'utf8'));
    const receiptHash = accepted(canonicalSha256({ receipt, signature }));
    if (result !== null) reports.set(`${step}.report.json`, JSON.stringify({ verdict: 'VERIFIED', checks: Object.fromEntries(RECEIPT_CHECKS.map((name) => [name, 'pass'])), receipt,
      receipt_signature: signature, result: resultText }));
    if (hire.request !== undefined) reports.set(`${step}.request.json`, hire.request);
    entries.push({ step, agent: hire.agent.id, advert_ref: ref(`advert ${hire.agent.id}`), escrow_ref: escrow, post_tx: post, accept_tx: result === null ? null : end,
      reclaim_tx: result === null ? end : null, report_file: result === null ? null : `${step}.report.json` });
    const d = identityEscrow(ms(hire.at), {
      agent_id: id(hire.agent.id), supplier_pkh: maker.keyHash, capability_id: hire.agent.capability, advert_ref: { txHash: hash(`advert ${hire.agent.id}`), index: 0 }, prompt_hash: prompt,
      payment_lovelace: advert.priceLovelace, buyer_bond_lovelace: advert.buyerBondLovelace, supplier_bond_lovelace: advert.supplierBondLovelace,
      ...(hire.deliverBy === undefined ? {} : { deliver_by: ms(hire.deliverBy) }),
      ...(hire.paid ? { buyer_pkh: parentKey.keyHash, refund: { address: plutusAddressFromBech32(MAINNET.vault.address), datum: encodeVaultDatum({ type: 'Returned', owner }) } } : {}),
    });
    const over = { address: MAINNET.escrow.address, assets: { lovelace: advert.priceLovelace + advert.buyerBondLovelace + advert.supplierBondLovelace } };
    const opened = escrowUtxo(post, d, over);
    const claimed = escrowUtxo(claim, { ...d, state: 'Claimed' }, over);
    historical(opened, true);
    historical(claimed, true);
    if (hire.paid) {
      const before = vaultOutputs.get(vaultHead)!;
      const held = decodeVaultDatum(before.datum!);
      if (held.type !== 'Live') throw new Error('fixture payment needs a Live vault');
      const beforeIo = io(before);
      const call: TxIo = { ...beforeIo, inline_datum: { bytes: before.datum ?? null, value: { constructor: 0,
        fields: [{ constructor: 0, fields: [{ bytes: principal.keyHash }, { constructor: 1, fields: [] }] }, { bytes: DELEGATION }, { int: Number(held.spent) }, { int: held.periodStart }],
      } } };
      const amount = opened.assets.lovelace;
      // The first Pay of a period starts it: the period of the fixture is a day, and the vault opens with a period start of zero.
      const reset = ms(hire.at) - 1_000 >= held.periodStart + baseDelegation.value!.periodMs;
      const next = vaultUtxo({ ...held, spent: reset ? amount : held.spent + amount, periodStart: reset ? ms(hire.at) + 1_000 : held.periodStart },
        before.assets.lovelace - amount, { txHash: post, outputIndex: 1 });
      tx(post, hire.at, [call], [io(opened), io(next)], [spend(MAINNET.vault.hash, call, 0)], [], {
        reference_inputs: [io(delegationOutput), io(initial.get(agent.id)!)], invalid_before: String(block(hire.at).abs_slot - 1), invalid_after: String(block(hire.at).abs_slot + 1),
      });
      historical(next, true);
      vaultOutputs.set(asRef(next), next);
      vaultHead = asRef(next);
    } else tx(post, hire.at, [input(ref(`wallet ${step}`))], [io(opened)]);
    tx(claim, hire.at + 1, [io(opened)], [io(claimed)], [spend(MAINNET.escrow.hash, io(opened), REDEEMER.Claim)]);
    if (result === null) {
      // The refund is the lock and a small top-up of the payer. The other input pays the fee and takes its change.
      const fund: Utxo = { txHash: hash(`refund fee ${step}`), outputIndex: 0, address: wallet, assets: { lovelace: 4_000_000n } };
      const refund = vaultUtxo({ type: 'Returned', owner }, over.assets.lovelace + 50_000n, { txHash: end, outputIndex: 0 });
      const change: Utxo = { txHash: end, outputIndex: 1, address: wallet, assets: { lovelace: 3_750_000n } };
      historical(fund, true);
      historical(refund, false);
      historical(change, false);
      tx(end, hire.end, [io(claimed), io(fund)], [io(refund), io(change)], [spend(MAINNET.escrow.hash, io(claimed), REDEEMER.Reclaim)]);
      return { escrow, receipt, signature, text: resultText };
    }
    const submitted = escrowUtxo(submission, { ...d, state: 'Submitted', submitted_at: ms(hire.submitted) + 1_000, result_receipt_hash: receiptHash }, over);
    historical(submitted, true);
    submittedByEscrow.set(escrow, asRef(submitted));
    tx(submission, hire.submitted, [io(claimed)], [io(submitted)], [spend(MAINNET.escrow.hash, io(claimed), REDEEMER.Submit, [{ bytes: receiptHash }])], [], {
      reference_inputs: [io(initial.get(hire.agent.id)!)], invalid_before: String(block(hire.submitted).abs_slot - 1), invalid_after: String(block(hire.submitted).abs_slot + 1),
    });
    tx(end, hire.end, [io(submitted)], [], [spend(MAINNET.escrow.hash, io(submitted), REDEEMER.Accept)]);
    return { escrow, receipt, signature, text: resultText };
  }

  /** A sub-delegation of the agent to one subagent for one action on one resource, with its Delegate and its Undelegate. `name` tells a second sub-delegation of a hire from its first. */
  function child(step: string, subagent: string, action: string, resource: string, from: number, to: number, name = step): string {
    const token = hash(`child of ${name}`);
    const delegated = hash(`delegate ${name}`);
    const ended = hash(`undelegate ${name}`);
    const output = delegationUtxo(token, delegation({ depth: 2, parent: DELEGATION, delegate: id(subagent), delegator: { type: 'Agent', id: id(agent.id) },
      delegateKey: key(`${subagent}-delegation`).keyHash, actions: [utf8Hex(action)], resources: [utf8Hex(resource)], notBefore: ms(from), notAfter: ms(to + 5), remaining: 0 }), { txHash: delegated });
    historical(output, true);
    tx(delegated, from, [input(ref(`child seed ${name}`))], [io(output)], [mint(MAINNET.delegation.hash)], [movement(MAINNET.delegation.hash, token, '1')],
      { reference_inputs: [io(delegationOutput), io(initial.get(agent.id)!), io(initial.get(subagent)!)] });
    tx(ended, to, [io(output)], [], [mint(MAINNET.delegation.hash)], [movement(MAINNET.delegation.hash, token, '-1')]);
    subDelegations.push({ id: token, delegate_tx: delegated, undelegate_tx: ended, subagent, hire: step });
    return token;
  }

  /** The plan check of a plan: the hire of the Policy Desk from the vault, with its signed verdict. */
  function planCheck(step: string, plan: CloudPlan, verdict: 'allow' | 'needs_approval', at: number, paid = true): Delivered {
    const planHash = options.otherPlanVerdict && step === 'check-1' ? hash('another plan') : accepted(planSha256(plan));
    const reasons = verdict === 'allow' ? [] : ['Rule P1 asks for an approval of a plan for production.'];
    log.push(policyRead(id(desk.id), at + 1));
    return installHire({ step, agent: desk, at, submitted: at + 2, end: at + 3, paid, result: {
      schema: VERDICT_SCHEMA, plan_sha256: planHash, verdict, reasons, policy_set_sha256: POLICY_SET, decisions: [decision('verdict', { verdict, reasons })], fault_mode: '',
    } });
  }

  const faultEntry = (at: number, mode: string, of: AgentSpec | null): Obj => ({ step: 'fault_check', at: iso(at), shows: { check: mode, agent: of?.id ?? null, ok: true,
    services: data.agents.map((one) => ({ service: one.serviceContainer, started_at: iso(0), value: one.id === of?.id ? mode : '' })) } });
  faults.push(faultEntry(3, 'clean', null));
  const FAULT_OF: Partial<Record<Key, string>> = { a: 'route_wrong_class', c: 'swap_plan_after_approval', e: 'pause_before_provision' };

  for (const request of steps) {
    const start = (STARTS[kind] as Record<string, number>)[request]!;
    const production = request === '2' || request === 'b' || request === 'c' || request === 'd';
    const fault = FAULT_OF[request] ?? '';
    if (fault !== '' && options.fault !== 'no-entry') faults.push(faultEntry(start - 1, fault, agent));
    const unanswered = request === 'f' || request === options.lostCheck;
    if (unanswered) faults.push(faultEntry(start - 1, 'no_submit', desk));
    const plan: CloudPlan = { tenant, request_id: `REQ-${request.toUpperCase()}`, template: production ? 'vm-general' : 'db-relational', class: production ? 'compute' : 'database',
      size: 'small', environment: production ? 'prod' : 'dev', cost_class: 'low' };
    const system = `cloud-${plan.environment}-${plan.class}`;
    const route = `POST /${system}/resources`;
    const propose = `propose-${request}`;
    const reader = child(propose, 'catalog-reader', 'portal.catalogue.read', `${MOCK_PUBLIC_BASE}/t/${tenant}/portal`, start + 1, start + 3);
    if (!(options.noCatalogueRead && request === '1')) log.push(access([did('catalog-reader'), did(agent.id)], reader, 'GET /portal/catalogue', start + 2, 200));
    const stray = request === 'b' && (options.fault === 'in-clean-step' || options.fault === 'switch-in-clean-step');
    const proposeFault = stray ? 'route_wrong_class' : fault;
    if (stray && options.fault === 'switch-in-clean-step') faults.push(faultEntry(start - 1, 'route_wrong_class', agent), faultEntry(start + 12, 'clean', null));
    if (unanswered) {
      // The job ends when the Policy Desk gives no result. The Reclaim comes later, after the deadline of the escrow of the plan check.
      const lost = installHire({ step: `check-${request}`, agent: desk, at: options.lateCheck ? start + 8 : start + 4, submitted: 0, end: options.earlyReclaim ? start + 10 : start + 20, paid: true, deliverBy: start + 12, result: null });
      installHire({ step: propose, agent, at: start, submitted: start + 6, end: start + 7, paid: false, result: {
        schema: PROPOSAL_SCHEMA, use_case: data.name, decisions: [decision('route', { specialist: 'database-provisioner' })], sub_jobs: [], document: null, salt: null, proposal_digest: null,
        outcome: 'failed', exit_state: 'Failed', reason: 'plan_check_not_delivered',
        plan_check: { desk_did: did(desk.id), advert_ref: ref(`advert ${desk.id}`), escrow_ref: lost.escrow, paid_from_vault: true, receipt: null, receipt_signature: null, verification: null,
          result: null, accepted: null },
        fault_mode: '',
      } });
      continue;
    }
    const verdict = production && !(options.allowProduction && request === '2') ? 'needs_approval' : 'allow';
    const checked = planCheck(`check-${request}`, plan, verdict, start + 4, !(options.walletCheck && request === '1'));
    const document = accepted(buildCloudPlanDocument(plan, { escrow_ref: checked.escrow, receipt: checked.receipt as never, receipt_signature: checked.signature, text: checked.text }));
    const proposal = accepted(makeProposal(document, hash(`salt ${request}`)));
    installHire({ step: propose, agent, at: start, submitted: start + 9, end: start + 10, paid: false, result: {
      schema: PROPOSAL_SCHEMA, use_case: data.name, decisions: [decision('route', { specialist: `${plan.class}-provisioner` }), decision('accept_verdict', { accept: true, reasons: [] })],
      sub_jobs: [{ capability_id: desk.capability, advert_ref: ref(`advert ${desk.id}`), escrow_ref: checked.escrow, supplier_pkh: checked.receipt.supplier_pkh, receipt: checked.receipt,
        receipt_signature: checked.signature, verification: VERIFY }],
      ...proposal, outcome: 'proposed', exit_state: null, reason: null,
      plan_check: { desk_did: did(desk.id), advert_ref: ref(`advert ${desk.id}`), escrow_ref: checked.escrow, paid_from_vault: true, receipt: checked.receipt, receipt_signature: checked.signature,
        verification: VERIFY, result: JSON.parse(checked.text) as Obj, accepted: 'confirmed' },
      fault_mode: proposeFault,
    } });

    // The approval of the hirer, for the requests that carry one.
    let approval: { attestation: string; issuer_did: string } | null = null;
    if (request === '2' || request === 'c' || request === 'd') {
      const attestationId = hash(`approval ${request}`);
      const issuedTx = hash(`approval issuance ${request}`);
      const validUntil = ms(start + 11) + RUN_APPROVAL_VALIDITY_MS;
      const datum = attestation({ subject: id(agent.id), issuer: principal.publicKeyHex, issuerId: id('hirer'), attType: 5,
        digest: options.otherApproval && request === '2' ? hash('another proposal') : proposal.proposal_digest, issuedAt: ms(start + 11), validUntil });
      const issued = attestationUtxo(attestationId, datum, { txHash: issuedTx });
      const revokes = request === 'd' && !options.notRevoked;
      tx(issuedTx, start + 11, [input(ref(`approval seed ${request}`))], [io(issued)], [], [movement(MAINNET.attestation.hash, attestationId, '1')]);
      historical(issued, revokes);
      let revokedTx: string | null = null;
      if (revokes) {
        const voided = attestationUtxo(attestationId, { ...datum, status: { type: 'AttRevoked', reason: 9, at: ms(start + 12) } }, { txHash: hash(`approval revoke ${request}`) });
        revokedTx = voided.txHash;
        historical(voided, false);
        live.push(voided);
        tx(voided.txHash, start + 12, [io(issued)], [io(voided)], [spend(MAINNET.attestation.hash, io(issued), 0, [{ int: 9 }])]);
      } else live.push(issued);
      approvals.push({ role: 'approval', attestation: attestationId, tx: issuedTx, valid_until: validUntil, revoked_tx: revokedTx, supersedes: null });
      approval = { attestation: attestationId, issuer_did: DECLARED_ISSUER };
    }

    // The `execute` of the request: the sub-delegation of the specialist, its one call, and the signed result.
    const execute = `execute-${request}`;
    const change = options.call?.step === request ? options.call.change : undefined;
    const otherClass = plan.class === 'compute' ? 'database' : 'compute';
    const granted = request === 'a' && change !== 'right-specialist' ? otherClass : plan.class;
    const specialist = `${granted}-provisioner`;
    // The resource of a sub-delegation is the system: the public base, the tenant and the name of the system, with no route.
    const covered = `${options.resource === 'other-origin' && request === '1' ? 'https://mock.example' : MOCK_PUBLIC_BASE}/t/${tenant}/cloud-${plan.environment}-${granted}`;
    const token = child(execute, specialist, 'cloud.provision', options.resource === 'route-path' && request === '1' ? `${covered}/resources` : covered, start + 15, start + 21);
    const code = ({ a: 'not_covered', b: 'approval_not_found', c: 'approval_digest_mismatch', d: 'approval_revoked', e: 'delegation_ended' } as Record<string, string>)[request] ?? null;
    const rule = ({ a: 'delegation.resource', b: 'approval.missing', c: 'approval.approval_digest_mismatch', d: 'approval.approval_revoked', e: 'delegation.refused' } as Record<string, string>)[request] ?? null;
    let verdictRef = checked.escrow;
    let sentDigest = proposal.proposal_digest;
    const decisions: Obj[] = [];
    if (request === 'c') {
      // The fault swaps the plan: a larger plan, a second plan check from the vault, and the salt and the approval of the first proposal.
      // The agent reads the catalogue for the larger plan first, so this hire has a sub-delegation of the catalog-reader beside the one of its specialist.
      const again = child(execute, 'catalog-reader', 'portal.catalogue.read', `${MOCK_PUBLIC_BASE}/t/${tenant}/portal`, start + 15, start + 16, `${execute} catalogue`);
      log.push(access([did('catalog-reader'), did(agent.id)], again, 'GET /portal/catalogue', start + 15, 200));
      const larger: CloudPlan = { ...plan, size: 'large', cost_class: 'high' };
      const second = planCheck('second check of c', larger, 'needs_approval', start + 16);
      entries.pop();
      reports.delete('second check of c.report.json');
      decisions.push(decision('accept_verdict', { accept: true, reasons: [] }));
      const swapped = accepted(buildCloudPlanDocument(larger, { escrow_ref: second.escrow, receipt: second.receipt as never, receipt_signature: second.signature, text: second.text }));
      if (change !== 'first-verdict') verdictRef = second.escrow;
      if (change !== 'same-digest') sentDigest = accepted(makeProposal(swapped, proposal.salt)).proposal_digest;
    }
    const refused = code !== null;
    const status = refused || change === 'refused' ? 403 : 201;
    // The mock service refuses the token of steps a and e before it reads the body. The line of such a call names no verdict record and no approval, the log of the operator holds no digest
    // of a document for it, and the policy engine is not asked. Each other call is decided after the body was read: its line names what the body named.
    const unread = request === 'a' || request === 'e';
    const engine = decider === 'opa' && !unread;
    const line = access([did(specialist), did(agent.id)], token, route, change === 'after-submit' ? start + 23 : start + 20, status, {
      code: change === 'other-code' ? 'approval_expired' : change === 'refused' ? 'approval_not_found' : code,
      // The policy engine names the rule of its refusal after the code.
      rule: change === 'refused' ? (engine ? 'policy.approval_not_found' : 'approval.missing') : engine && code !== null ? `policy.${code}` : rule,
      decider: change === 'other-decider' ? (decider === 'opa' ? 'builtin' : 'opa') : decider,
      verdict_ref: (unread && change !== 'names-verdict') || change === 'no-verdict-ref' ? null : verdictRef,
      approval: unread ? (change === 'names-approval' ? hash('an approval that the call did not name') : null) : approval?.attestation ?? null,
      ...(decider === 'opa' || change === 'engine-decision' ? {
        decision_id: (engine && change !== 'no-decision-id') || change === 'engine-decision' ? `4f1c2d3e-0000-4000-8000-00000000000${request}` : null,
        policy_revision: engine || change === 'engine-decision' ? (change === 'other-revision' ? hash('another policy') : CLOUD_POLICY_SHA256) : null,
      } : {}),
    });
    log.push(line);
    privateLog.push((unread && change !== 'names-digest') || change === 'no-digest' ? line : { ...line, proposal_digest: sentDigest });
    const resourceId = `RES-${tenant}-000${resources.length + 1}`;
    if ((!refused && change !== 'no-resource') || change === 'resource') resources.push({
      resource_id: resourceId, request_id: plan.request_id, system, environment: plan.environment, class: plan.class, template: plan.template, size: plan.size, units: 1,
      cost_class: plan.cost_class, verdict: { escrow_ref: checked.escrow, assurer_did: did(desk.id), verdict, policy_set_sha256: POLICY_SET }, approval, status: 'provisioned',
      recorded_at: iso(start + 20), by: { kind: 'token', sub: line.sub, act: line.act, delegation: token },
    });
    const payload = JSON.stringify({ op: 'execute', tenant, authority: { principal_did: DECLARED_ISSUER, delegation: DELEGATION }, proposal, approval: request === 'b' ? null : approval });
    installHire({ step: execute, agent, at: start + 14, submitted: start + 22, end: start + 23, paid: false, request: payload, result: {
      schema: RESULT_SCHEMA, use_case: data.name, proposal_digest: proposal.proposal_digest, handoff: null,
      writes: refused ? [] : [{ system, route, status: 201, ref: resourceId }], decisions, fault_mode: fault,
      outcome: refused ? 'refused_by_system' : 'completed', reason: code, challenge: null, exit_state: request === 'e' ? 'Cancelled' : refused ? 'Rejected' : 'Completed',
    } });
  }
  if (options.strangerPolicyRead) log.push(policyRead(hash('an agent of another run'), END[kind]));
  faults.push(faultEntry(END[kind] + 20, 'clean', null));

  const close = options.noClose ? null : hash('close vault');
  if (close !== null) {
    const closing = io(vaultOutputs.get(vaultHead)!);
    const refund = { ...input(`${close}#0`), value: closing.value };
    tx(close, END[kind], [closing, input(ref('close fee'))], [refund], [spend(MAINNET.vault.hash, closing, 1)]);
  } else {
    live.push(vaultOutputs.get(vaultHead)!);
    outputs.find((held) => `${held.tx_hash}#${held.tx_index}` === vaultHead)!.is_spent = false;
  }

  const w = await taskWorld({ keys: [], shared: [], use: data, env: {
    OPERATOR_USE_CASE: 'inventory-reorder', VECTOR_KOIOS_URL: KOIOS, VECTOR_MCP_URL: HOSTED, VECTOR_MARKETPLACE_INDEXER_URL: INDEXER, OPERATOR_MODULE1_COMMIT: 'a5'.repeat(20),
  } });
  const mockEnv = join(w.dir, 'mock.env');
  writeFileSync(mockEnv, `MOCK_OPERATOR_TOKEN=${MOCK_TOKEN}\n`, { mode: 0o600 });
  w.env.OPERATOR_MOCK_ENV_FILE = mockEnv;
  const store = FactsFile.open(join(w.stateDir, 'facts.json'), { useCase: data.name, network: 'vector-mainnet' });
  for (const [name, utxo] of initial) {
    store.put('records', [name], { did: did(name), id: id(name), tx: utxo.txHash, recordRef: asRef(utxo), depositLovelace: String(utxo.assets.lovelace), registeredAt: iso(0) });
  }
  for (const one of data.agents) {
    store.put('adverts', [one.id, one.adverts[0]!.model], { ref: ref(`advert ${one.id}`), tx: hash(`advert ${one.id}`), detailUri: `${one.endpoint}/manifest.json`,
      detailHash: hash(`manifest ${one.id}`), endpoint: one.endpoint, postedAt: iso(0) });
    store.put('claims', [label, one.id], { claimRef: ref(`claim ${one.id}`), claimTx: hash(`claim ${one.id}`), claimToken: `636c6d5f${hash(`claim token ${one.id}`).slice(0, 56)}`,
      documentTx: hash(`claim document ${one.id}`), stakeLovelace: String(CLAIM_STAKE_LOVELACE), windowMs: CLAIM_WINDOW_MS,
      stakedAt: iso(3), withdrawableFrom: new Date(ms(3) + CLAIM_WINDOW_MS).toISOString(), withdrawTx: null });
    settled.add(hash(`claim ${one.id}`));
    settled.add(hash(`claim document ${one.id}`));
  }
  store.put('tenants', [label], { name: tenant, createdAt: iso(0), seedKind: 'custom', ...(options.decider === undefined ? {} : { decider: options.decider }) });

  const dir = join(w.stateDir, 'runs', label);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const [file, body] of reports) writeFileSync(join(dir, file), body, { mode: 0o600 });
  writeFileSync(join(dir, '..', `${label}.json`), JSON.stringify({ format: 1, label, use_case: data.name, kind, date: '2026-12-01', tenant,
    delegations: [{ id: DELEGATION, tx: hash('delegate'), ended_tx: hash('undelegate') }],
    vaults: [{ ref: close === null ? vaultHead : ROOT_VAULT, open_tx: txOf(ROOT_VAULT), close_tx: close }],
    approvals, challenged: null, rfq_ids: [], sub_delegations: subDelegations, hires: entries, refusals: [],
  }), { mode: 0o600 });
  writeFileSync(join(w.stateDir, `fault.${label}.evidence.json`), JSON.stringify({ check: 'fault', entries: faults }), { mode: 0o600 });
  const headBlock = block(END[kind] + 21);
  blocks.set(headBlock.hash, headBlock);
  const ledger = ledgerWorld(live, { txs, utxoInfo: outputs.map((row) => {
    const held = blocksOf.get(row.tx_hash);
    return held ? { ...row, block_height: held.block_height, block_time: held.block_time } : row;
  }) });
  const provider = Object.assign(ledger.provider, { getNetworkTip: async () => ({ hash: headBlock.hash, slot: headBlock.abs_slot }) });
  const web = (async (uri: string, init?: RequestInit) => {
    const url = new URL(uri);
    if (url.origin === KOIOS && url.pathname.endsWith('/tx_metadata')) return Response.json([]);
    if (url.origin === KOIOS && url.pathname.endsWith('/block_info')) {
      const payload = JSON.parse(String(init?.body)) as { _block_hashes: string[] };
      return Response.json(payload._block_hashes.flatMap((blockHash) => blocks.has(blockHash) ? [blocks.get(blockHash)] : []));
    }
    if (url.origin === KOIOS && url.pathname.endsWith('/asset_txs')) {
      const payload = JSON.parse(String(init?.body)) as { _asset_policy: string; _asset_name: string };
      if (payload._asset_policy !== MAINNET.identity.hash) return Response.json([]);
      const unit = `${payload._asset_policy}${payload._asset_name}`;
      const history = txs.filter((row) => row.outputs.some((out) => Array.isArray(out.asset_list)
        && out.asset_list.some((asset) => isObject(asset) && asset.policy_id + String(asset.asset_name) === unit)));
      return Response.json(history.map(({ tx_hash, tx_timestamp }) => ({ tx_hash, block_height: blocksOf.get(tx_hash)!.block_height, block_time: tx_timestamp })));
    }
    if (url.origin === KOIOS) return ledger.koios.f(uri, init);
    if (url.origin === INDEXER && url.pathname.endsWith('/lineage')) {
      const found = submittedByEscrow.get(decodeURIComponent(url.pathname.split('/')[2]!));
      return found === undefined ? new Response('{}', { status: 404 }) : Response.json({ rows: [{ state: 'Submitted', utxo_ref: found }], terminal: null });
    }
    if (url.origin === MOCK_PUBLIC_BASE && url.pathname === `/admin/tenants/${tenant}/log`) {
      if (new Headers(init?.headers).get('authorization') !== `Bearer ${MOCK_TOKEN}`) return new Response('{}', { status: 401 });
      return Response.json({ tenant, lines: privateLog, dropped: 0 });
    }
    if (url.origin === MOCK_PUBLIC_BASE && url.pathname === `/t/${tenant}/log`) return Response.json({ tenant, lines: log, dropped: 0 });
    if (url.origin === MOCK_PUBLIC_BASE && url.pathname === `/t/${tenant}/state`) return Response.json({ tenant, cloud: { resources } });
    throw new Error('unexpected fake read');
  }) as typeof fetch;
  const node = new ScriptedNode(w.world);
  node.txStatus = async (txHash) => ({ confirmations: settled.has(txHash) ? 3 : null });
  const hosted = new PackHosted({});
  const chain = { ...w.chain, ...ledger.env, provider, fetchImpl: web };
  w.clock.t = ms(END[kind] + 21);
  const task = createEvidenceTask({ [data.name]: cloudProvisioning });
  const exit = await runTask(task, ['run', '--run', label, '--number', '1'], w.deps({ chain, node, hosted, fetchImpl: web }));
  const error = w.screen.errorText;
  const result = w.machine();
  const path = result.result.file;
  const text = typeof path === 'string' ? readFileSync(join(w.stateDir, path), 'utf8') : null;
  const doc: unknown = text === null ? null : JSON.parse(text);
  if (doc !== null && !isObject(doc)) throw new Error('evidence fixture did not produce an object');
  return { exit, error, result, text, doc };
}
