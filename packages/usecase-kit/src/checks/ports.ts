// packages/usecase-kit/src/checks/ports.ts
// The ports of the checks. Every read of the chain, every call to the identity gateway and every read of the clock goes through a port. A test gives fixtures and fakes.
// The code of the checks reads no key file and no environment variable.
//
// A read that fails is never a pass. A port can throw, or the gateway can refuse the call. The check then ends with the code `check_unavailable`. It never ends with the code of a rule.
import { HIRE_ACTION, checkAttestation, checkDelegationUse, escrowPaidFromVault, escrowResource, readDelegation, verifyJob, withinBudget } from '@vsa/buyer-core';
import type { AttestationCheck, DelegationUseCheck, DelegationView, EscrowVaultResult, LedgerEnv } from '@vsa/buyer-core';
import type { GatewayClient } from '@vsa/id-kit/client';
import type { AttestationId, DelegationId, OutputRef } from '../protocol/index.ts';

/** What `escrowReceipt` asks: the receipt of a job as its supplier signed it, the escrow that it names, the answer text of the job, and the public key that the caller found for the signer. */
export interface ReceiptQuestion {
  readonly escrowRef: OutputRef;
  /** The receipt as it came. Any JSON value: one that is no receipt fails the rows that read it. */
  readonly receipt: unknown;
  /** The signature as the supplier wrote it. The receipt hash on the ledger covers this exact text. */
  readonly signature: string;
  /** The answer text of the job, byte for byte. */
  readonly result: string;
  /** The Ed25519 key that the caller holds for the signer: 64 lower-case hex characters. The read asks no supplier for a key. */
  readonly supplierPubKeyHex: string;
}

/**
 * The answer of `escrowReceipt`: one row for each check of a receipt against its escrow, and what the read found on the ledger. A row is `pass`, `fail` or `skipped`. `skipped` is a row
 * that could not be run: it is never a pass.
 */
export type ReceiptCheck = Awaited<ReturnType<typeof verifyJob>>;

/** The reads of the ledger that the checks need. Each one can throw: that is a read that failed. The checks check the type of each answer (answers.ts). */
export interface LedgerPort {
  /** The resource of a hire from a vault: `script:` and the hash of the escrow script. The use of a delegation is the use for the hire action on this resource. */
  readonly hireResource: string;
  /** The delegation and its parents up to the root. The chain is empty when the delegation is not live. */
  readDelegation(id: DelegationId): Promise<DelegationView>;
  /** Can the delegation be used at the time `atMs` to hire a supplier, that is, to pay an escrow from a vault? It asks for no confirmations. The answer names the resource that it is for. */
  delegationUse(id: DelegationId, atMs: number): Promise<DelegationUseCheck>;
  /** The attestation, and each condition of the validity rule at the time `atMs`. The attestation is null when no authentic output holds it. */
  attestation(id: AttestationId, atMs: number): Promise<AttestationCheck>;
  /** Was the escrow paid from a vault of the delegation? */
  escrowPaid(escrowRef: OutputRef, delegation: DelegationId): Promise<EscrowVaultResult>;
  /**
   * The receipt of a job, held to the escrow that it names. The read takes the supplier key, the request and the agent from the Post output of the escrow, and the receipt hash from the
   * Submitted output of the escrow, which can be live or spent. It throws when the Post output cannot be read. The row `on_chain_hash_matches` is `skipped` when the read finds no
   * Submitted output that is provably of the escrow.
   */
  escrowReceipt(question: ReceiptQuestion): Promise<ReceiptCheck>;
}

export interface ChecksPorts {
  /** The time now, in milliseconds since 1970: a whole number. A run reads it once. */
  readonly clock: () => number;
  /** The identity gateway. The checks use the DID resolution of its client. */
  readonly gateway: Pick<GatewayClient, 'resolve'>;
  readonly ledger: LedgerPort;
  /**
   * Called with the source and the cause of a read that failed, or of a hook that failed. The check does not show the cause to the buyer: the message of a failed read can name a
   * host. The service decides what it writes to its log. A hook that throws changes nothing.
   */
  readonly onFault?: (source: string, cause: unknown) => void;
}

/**
 * The ledger port on a `LedgerEnv` (the node, the deployment and Koios). The use of a delegation is the use of a vault payment: the hire action on the escrow script of the deployment.
 * All five reads end inside `env.budgetMs`. The reads of a delegation, of its use and of an attestation open a budget of their own. The vault read runs inside `withinBudget` in the same way:
 * its Koios call has a limit of 15 seconds, which is more than the 10 seconds that the runtime waits for a pre-check. So a caller gives an env with a short `budgetMs`.
 * The read of a receipt runs inside `withinBudget` too. It is always given the key of the signer, so it sends no request to a supplier. An escrow that was settled has no live output:
 * the read then asks the marketplace indexer of the process for the outputs of the buyer, through the fetch of the env, and it uses an output only after it read it from Koios and proved
 * that it descends from the escrow.
 */
export function ledgerPortOf(env: LedgerEnv): LedgerPort {
  const hireResource = escrowResource(env.deployment.escrow.hash);
  return {
    hireResource,
    readDelegation: (id) => readDelegation(env, id),
    delegationUse: (id, atMs) => checkDelegationUse(env, { id, action: HIRE_ACTION, resource: hireResource, atMs }),
    attestation: (id, atMs) => checkAttestation(env, { id, atMs }),
    escrowPaid: (escrowRef, delegation) => withinBudget(env, (inside) => escrowPaidFromVault(inside, escrowRef, delegation)),
    escrowReceipt: (question) => withinBudget(env, (inside) => verifyJob(inside.provider, inside.koiosUrl, {
      escrowRef: question.escrowRef, receipt: question.receipt, signature: question.signature, result: question.result, supplierPubKeyHex: question.supplierPubKeyHex,
      deployment: inside.deployment,
    }, inside.fetchImpl)),
  };
}

/** A source that could not be read, or that gave an answer that is not for the check. A check that reads through a port throws it; a list of checks turns it into `check_unavailable`. */
export class CheckUnavailableError extends Error {
  readonly code = 'check_unavailable' as const;
  constructor(readonly source: string) {
    super(`the ${source} could not be read`);
    this.name = 'CheckUnavailableError';
  }
}

/** Tells the service about a fault. A hook that throws changes nothing. */
export function reportFault(ports: ChecksPorts, source: string, cause: unknown): void {
  try { ports.onFault?.(source, cause); } catch { /* a hook that fails must not change the answer of a check */ }
}

/** One read through a port. A read that throws is a read that failed: the service is told, and the check ends with CheckUnavailableError. */
export async function readThrough<T>(ports: ChecksPorts, source: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (cause) {
    reportFault(ports, source, cause);
    throw new CheckUnavailableError(source);
  }
}

/** An answer that is not for the check that asked (another id, another time, a part that is missing). It is a source that did not answer: never a pass, and never the code of a rule. */
export function badAnswer(ports: ChecksPorts, source: string, why: string): never {
  reportFault(ports, source, new TypeError(`the answer of the ${source} is not usable: ${why}`));
  throw new CheckUnavailableError(source);
}

/** The time of a run: one whole number of milliseconds. A clock that gives anything else is a fault of the service, and it is never read as a time. */
export function nowOf(ports: ChecksPorts): number {
  const now = ports.clock();
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError('the clock must give a whole number of milliseconds since 1970');
  return now;
}
