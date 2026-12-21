// scripts/operator/lib/evidence/proofs.ts - the reads and the small checks that the evidence modules of several use cases share.
// A module proves each step from the ledger, from the log of the mock systems and from the signed reports of the run. The helpers here hold no word of one use case: a module gives the route, the
// actors and the name of its own check. A failed read is never an assertion of absence: `proof` turns it into a reason, and a rule answers that reason and shows nothing.
import type { KoiosUtxo } from '../../../../packages/buyer-core/src/vendored/mcp/marketplace-indexer.ts';
import { decodeDelegationDatum } from '../../../../packages/vector-read/src/identity-codec.ts';
import type { DelegationDatum } from '../../../../packages/vector-read/src/identity-codec.ts';
import { readLimited } from '../build-record.ts';
import { EnvFile } from '../envfile.ts';
import { canonicalSha256, koiosUtxoInfo } from '../platform.ts';
import { scriptTxInfoOf, txInfoOf } from '../run-record.ts';
import type { ScriptTxInfo, TxInfo } from '../run-record.ts';
import { isObject, ref, txOf } from './types.ts';
import type { Assembly, EvidenceReadSession, Obj, Ref, ReportedHire } from './types.ts';

export const HASH = /^[0-9a-f]{64}$/;
export const REF = /^[0-9a-f]{64}#(?:0|[1-9][0-9]{0,5})$/;
/** The name of a tenant, as the mock service takes it. */
const TENANT_NAME = /^[a-z0-9][a-z0-9-]{0,47}$/;
/** The form that the mock service asks of its operator token. A value of another form is never sent. */
const TOKEN_FORM = /^[A-Za-z0-9._~+/=-]{32,128}$/;

/** A check of a module that did not hold. Its message names a rule and never a value of a remote answer. */
export class ProofError extends Error {}

export type Proof<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly why: string };
export const proved = <T>(value: T): Proof<T> => ({ ok: true, value });
export const missing = (why: string): Proof<never> => ({ ok: false, why });
export function need(pass: unknown, message: string): asserts pass { if (!pass) throw new ProofError(message); }
/** A failed read is not an assertion of absence. Do not copy a remote error into evidence. */
export async function proof<T>(source: string, read: () => Promise<T>): Promise<Proof<T>> {
  try { return proved(await read()); }
  catch (err) { return missing(err instanceof ProofError ? err.message : `${source}: read_failed`); }
}

export const txInfo = (s: EvidenceReadSession, tx: string): Promise<TxInfo> => txInfoOf(s.chain.fetchImpl, s.chain.koiosUrl, tx);
export const scripts = (s: EvidenceReadSession, tx: string): Promise<ScriptTxInfo> => scriptTxInfoOf(s.chain.fetchImpl, s.chain.koiosUrl, tx);
export const outputRef = (row: KoiosUtxo): string => `${row.tx_hash}#${row.tx_index}`;

/** The hire of a step, when the run has it with a checked report. */
export function named(a: Assembly, step: string): ReportedHire | undefined {
  return a.loaded.hires.find((hire): hire is ReportedHire => hire.entry.step === step && hire.report !== null);
}
/** The DID of a record of the facts, when the fact is consistent. */
export function didOf(a: Assembly, agent: string): string | undefined {
  const f = a.facts.records[agent];
  return f && HASH.test(f.id) && f.did === `did:vector:${f.id}` ? f.did : undefined;
}
export function hireRefs(h: ReportedHire): Ref[] {
  return [ref('transaction', h.entry.post_tx), ref('escrow', h.entry.escrow_ref),
    ...(h.entry.accept_tx === null ? [] : [ref('transaction', h.entry.accept_tx)])];
}
export function single<T>(list: readonly T[], predicate: (item: T) => boolean): T | undefined {
  const matches = list.filter(predicate);
  return matches.length === 1 ? matches[0] : undefined;
}
export function same(a: unknown, b: unknown): boolean {
  const x = canonicalSha256(a); const y = canonicalSha256(b);
  return x.ok && y.ok && x.value === y.value;
}
export function cached<T>(cache: Map<string, Promise<T>>, key: string, read: (key: string) => Promise<T>): Promise<T> {
  const held = cache.get(key) ?? read(key);
  cache.set(key, held);
  return held;
}
/** The block time of a transaction of the run, when the assembly holds it. */
export function at(a: Assembly, tx: string): number | undefined { return a.times.get(tx); }

export async function confirmed(s: EvidenceReadSession, hash: string, member: string): Promise<void> {
  need(HASH.test(hash) && ((await s.node.txStatus(hash)).confirmations ?? 0) >= 1, `${member}: the transaction is not confirmed`);
}

export async function rowsOf(s: EvidenceReadSession, refs: string[]): Promise<KoiosUtxo[]> {
  return refs.length === 0 ? [] : koiosUtxoInfo(s.chain.koiosUrl, refs, s.chain.fetchImpl, 512 * 1024);
}
export async function rowOf(s: EvidenceReadSession, reference: string): Promise<KoiosUtxo> {
  need(REF.test(reference), 'the archived output reference is invalid');
  const rows = await rowsOf(s, [reference]);
  need(rows.length === 1 && outputRef(rows[0]!) === reference, 'the archive does not show the exact output');
  return rows[0]!;
}
export function tokenAt(row: KoiosUtxo, site: { address: string; hash: string }, token: string): boolean {
  const policy = row.asset_list?.filter((asset) => isObject(asset) && asset.policy_id === site.hash);
  return row.address === site.address && row.payment_cred === site.hash && policy?.length === 1
    && isObject(policy[0]) && policy[0].asset_name === token && (policy[0].quantity === '1' || policy[0].quantity === 1);
}
export function hasSpend(info: ScriptTxInfo, hash: string, input: string, action: number, fields: readonly unknown[]): boolean {
  return info.inputs.filter((one) => one.ref === input && one.credential === hash).length === 1
    && single(info.spends, (one) => one.script === hash && one.input === input && one.valid && one.action === action && same(one.fields, fields)) !== undefined;
}

/** Use the original mint output, including after an undelegation burned its token. */
export async function mintedDelegation(s: EvidenceReadSession, tx: string, id: string): Promise<DelegationDatum> {
  const site = s.chain.deployment.delegation;
  const info = await scripts(s, tx);
  need(info.minted.some((one) => one.policy === site.hash && one.name === id && one.quantity === 1n), 'the delegation transaction did not mint the expected token');
  const refs = info.outputs.filter((one) => one.credential === site.hash).map((one) => one.ref);
  const found = single(await rowsOf(s, refs), (row) => refs.includes(outputRef(row)) && tokenAt(row, site, id));
  need(found && typeof found.inline_datum?.bytes === 'string', 'the original delegation output and datum are not proven');
  return decodeDelegationDatum(found.inline_datum.bytes);
}

/**
 * The vault output that paid a hire of the run. The Pay must be under this delegation, and it must be the next step of the proven path of the run vault: the transaction that posts the escrow
 * continues the vault, and it makes this escrow and no other. `check` starts each message.
 */
export async function paidFromRunVault(s: EvidenceReadSession, a: Assembly, hire: ReportedHire | { readonly entry: ReportedHire['entry'] }, delegation: string, path: readonly string[],
    check: string): Promise<string> {
  const payment = await a.paidFromVault(hire.entry);
  need(payment.paid && payment.delegation === delegation && REF.test(payment.vault_ref), `${check}: the ledger proves no Pay from the run delegation`);
  const index = path.indexOf(payment.vault_ref);
  const next = index < 0 ? undefined : path[index + 1];
  need(next !== undefined && txOf(next) === hire.entry.post_tx, `${check}: the Pay is not the next continuation of this run vault`);
  const post = await scripts(s, hire.entry.post_tx);
  const created = single(post.outputs, ({ credential }) => credential === s.chain.deployment.escrow.hash);
  need(created?.ref === hire.entry.escrow_ref && created.address === s.chain.deployment.escrow.address, `${check}: the Pay does not fund a sole escrow for this hire`);
  return payment.vault_ref;
}

/** True when a log line is a token call of exactly these actors, under this delegation, for the principal who gave the root delegation. */
export function logActor(line: Obj, principal: DelegationDatum['delegator'], actors: readonly string[], delegation: string): boolean {
  const { act, sub } = line;
  const subject = principal.type === 'Agent' ? sub === `did:vector:${principal.id}`
    : typeof sub === 'string' && sub.endsWith(`/principals/key/${principal.hash}`);
  return subject && line.credential === 'token' && line.delegation === delegation && Array.isArray(act)
    && act.length === actors.length && actors.every((actor, i) => act[i] === actor);
}

export function logAt(line: Obj, start: number, end: number): boolean {
  const time = typeof line.at === 'string' ? Date.parse(line.at) : Number.NaN;
  return time >= start && time <= end;
}

/**
 * The lines of the log of the operator for the tenant of the run. That log has the digest of the document of each write, which the public log lacks. The token is read from the env file of the
 * mock systems at the call and goes into one header. `check` starts each message. Never copy a line of this log into evidence.
 */
export async function operatorLog(s: EvidenceReadSession, a: Assembly, check: string): Promise<readonly Obj[]> {
  const { tenant } = a.loaded.record;
  const { mockEnvFile } = s.settings;
  need(tenant && TENANT_NAME.test(tenant) && mockEnvFile !== null, `${check}: the private mock log is not configured`);
  const token = EnvFile.open(mockEnvFile).get('MOCK_OPERATOR_TOKEN');
  need(token && TOKEN_FORM.test(token), `${check}: the private mock log credential is not configured`);
  const response = await s.fetchImpl(`${s.settings.mock.publicBase}/admin/tenants/${tenant}/log`, {
    headers: { accept: 'application/json', authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  need(response.status === 200, `${check}: the private mock log could not be read`);
  const bytes = await readLimited(response, 1024 * 1024);
  need(bytes, `${check}: the private mock log exceeds its read limit`);
  const log: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  need(isObject(log) && log.tenant === tenant && log.dropped === 0 && Array.isArray(log.lines) && log.lines.every(isObject),
    `${check}: the private mock log for this tenant is unproven or incomplete`);
  return log.lines.filter((line: Obj) => line.tenant === tenant);
}

/** The block time of the Submit of each hire with a checked receipt, by its escrow. */
export async function submissionTimes(s: EvidenceReadSession, a: Assembly): Promise<ReadonlyMap<string, number>> {
  const entries = [...a.receiptAttributions];
  const times = new Map<string, number>();
  for (let i = 0; i < entries.length; i += 4) {
    await Promise.all(entries.slice(i, i + 4).map(async ([escrow, { submitted_ref: output }]) => {
      const result = await proof('submitted', async () => {
        const tx = await scripts(s, txOf(output));
        need(tx.outputs.some((one) => one.ref === output && one.credential === s.chain.deployment.escrow.hash), 'submitted: the output is not in the confirmed transaction');
        return tx.timeMs;
      });
      if (result.ok) times.set(escrow, result.value);
    }));
  }
  return times;
}
