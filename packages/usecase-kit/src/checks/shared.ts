// packages/usecase-kit/src/checks/shared.ts
// The checks that every counterparty makes before it does the work, as a list for `runChecks`, in this order:
//   sender_active, sender_accountable, sender_key              (the sender)
//   delegation, delegation_usable                              (the delegation)
//   vault_paid                                                 (the escrow was paid from a vault of that delegation)
//   approval_found, approval_type, approval_subject, approval_issuer, approval_valid, approval_digest   (the approval: the Order Desk and the Insurer Intake Agent)
// A bid desk gets a request for quotation, and a policy desk gets a plan to check. Neither carries an approval, so the list of each ends after `vault_paid`.
//
// What a pass learns, as facts: `organisation` and `organisation_verified` (the organisation of the sender and whether the gateway verified it: recorded, never a reason to refuse),
// and for an approval `approval_attestation`, `approval_issuer_did`, `approval_issuer_key_hash` and `approval_valid_until`.
//
// The buyer key is the key hash of the job context. The runtime read it from the escrow on the ledger.
// Nothing in the body of the request names it. A member of the body that looks like a buyer key is not read.
import type { JobContext } from '@vsa/service-kit';
import type { Resolution } from '@vsa/id-kit/client';
import {
  COUNTERPARTY_KINDS, HANDOFF_SCHEMA, PLANCHECK_SCHEMA, RFQ_SCHEMA, accepted, isPlainObject, parseDelegationId, parseDid, parseKeyHash, parseOutputRef, refused,
} from '../protocol/index.ts';
import type { CounterpartyKind, Did, Handoff, PlanCheckMessage, RfqMessage } from '../protocol/index.ts';
import { checkApproval } from './approval.ts';
import { checkDelegationNamesSender, checkDelegationUsable, checkVaultPaid } from './delegation.ts';
import { CheckUnavailableError, nowOf, readThrough, reportFault } from './ports.ts';
import type { ChecksPorts } from './ports.ts';
import type { CheckStep } from './run.ts';
import { checkSenderAccountable, checkSenderActive, checkSenderKey } from './sender.ts';
import type { ResolvedSender } from './sender.ts';

/** The schema of the request that each kind of counterparty takes. A new kind is a new row. */
const REQUEST_SCHEMA_OF = {
  'order-desk': HANDOFF_SCHEMA,
  'insurer-intake-agent': HANDOFF_SCHEMA,
  'bid-desk': RFQ_SCHEMA,
  'policy-desk': PLANCHECK_SCHEMA,
} as const satisfies Record<CounterpartyKind, string>;

/** The request that a counterparty of this kind takes: a handoff, for a bid desk a request for quotation, and for a policy desk a plan to check. It is the message with the schema of the kind. */
export type RequestOf<K extends CounterpartyKind> = Extract<Handoff | RfqMessage | PlanCheckMessage, { readonly schema: (typeof REQUEST_SCHEMA_OF)[K] }>;

/**
 * Whether the request of each kind carries an approval that the shared checks check. Only a handoff carries one, so the type refuses a row that says true for a kind with another request. A new kind
 * is a new row.
 */
const TAKES_APPROVAL: { readonly [K in CounterpartyKind]: RequestOf<K> extends Handoff ? true : false } = {
  'order-desk': true,
  'insurer-intake-agent': true,
  'bid-desk': false,
  'policy-desk': false,
};

/** What the shared checks need: the kind, the request that the service parsed, and the job context of the runtime. */
export type SharedInput = { readonly [K in CounterpartyKind]: { readonly kind: K; readonly request: RequestOf<K>; readonly context: JobContext } }[CounterpartyKind];

/**
 * True for the input of a kind whose request carries an approval. The table decides, and no kind is named here. Only a row that says false takes the approval step away: a kind that has no row keeps
 * the step, as it did before the table. `assertShared` refuses such a kind first, so this direction is the safe one and no input reaches it today.
 */
const takesApproval = (input: SharedInput): input is Extract<SharedInput, { readonly request: Handoff }> => TAKES_APPROVAL[input.kind] !== false;

const SENDER = ['sender_active', 'sender_accountable', 'sender_key'] as const;
const DELEGATION = ['delegation', 'delegation_usable', 'vault_paid'] as const;
const APPROVAL = ['approval_found', 'approval_type', 'approval_subject', 'approval_issuer', 'approval_valid', 'approval_digest'] as const;

/** The name of each shared check of each kind, in the order that they run. A service that answers with a `checks` object takes the names from here, and adds the names of its own checks. */
export const SHARED_CHECK_NAMES = {
  'order-desk': [...SENDER, ...DELEGATION, ...APPROVAL],
  'insurer-intake-agent': [...SENDER, ...DELEGATION, ...APPROVAL],
  'bid-desk': [...SENDER, ...DELEGATION],
  'policy-desk': [...SENDER, ...DELEGATION],
} as const satisfies Record<CounterpartyKind, readonly string[]>;

/** A TypeError for an input of the wrong form. The message names the field and never the value. */
function assertShared(input: SharedInput): void {
  if (!isPlainObject(input) || !isPlainObject(input.request) || !isPlainObject(input.context)) throw new TypeError('the shared checks need a kind, a request and a job context');
  if (!(COUNTERPARTY_KINDS as readonly unknown[]).includes(input.kind)) throw new TypeError(`kind must be one of ${COUNTERPARTY_KINDS.join(', ')}`);
  const schema = REQUEST_SCHEMA_OF[input.kind];
  if (input.request.schema !== schema) throw new TypeError(`a request to a ${input.kind} must have the schema ${schema}`);
  const checked = [
    parseDid(input.request.sender_did, 'request.sender_did'), parseDelegationId(input.request.delegation, 'request.delegation'), parseOutputRef(input.context.escrowRef, 'context.escrowRef'),
    parseKeyHash(input.context.buyerPkh, 'context.buyerPkh'),
  ];
  for (const part of checked) if (!part.ok) throw new TypeError(`the input of the shared checks is wrong: ${part.detail}`);
}

/**
 * The DID resolution of the sender, as the client of the gateway gave it. A call that failed, and an answer that is not a result of the client (`ok` is not true), are a source that did not
 * answer. The first check of the sender checks the type of the resolution, and that it is the resolution of this DID. The check of a work record reads the agent of a receipt with it.
 */
export async function resolveSender(ports: ChecksPorts, sender: Did): Promise<Resolution> {
  const result: unknown = await readThrough(ports, 'identity gateway', () => ports.gateway.resolve(sender));
  if (!isPlainObject(result) || result.ok !== true) {
    reportFault(ports, 'identity gateway', new Error(isPlainObject(result) ? `${String(result.rule)}: ${String(result.detail)}` : 'the client of the gateway gave no result'));
    throw new CheckUnavailableError('identity gateway');
  }
  // The type of the value is checked by checkSenderActive, which is the next call.
  return result.value as Resolution;
}

/**
 * The shared checks of a counterparty kind, as the steps of one run. The list is for one request: it reads the clock once, when it is made, so that every check uses the same time, and its
 * steps share what an earlier step read. Run it with `runChecks`, and add the checks of the kind after it. It throws a TypeError for an input of the wrong form.
 */
export function sharedChecks(ports: ChecksPorts, input: SharedInput): CheckStep[] {
  assertShared(input);
  const now = nowOf(ports);
  const { request, context } = input;
  const sender = request.sender_did;
  const delegation = request.delegation;
  let resolved: ResolvedSender | null = null;
  const senderRecord = (): ResolvedSender => {
    if (resolved === null) throw new TypeError('the check of the sender ran before the sender was read');
    return resolved;
  };

  // A refusal with the code `check_unavailable` is an answer that was not usable. The service is told, as it is for a read that failed.
  const refuse = <R extends { readonly code: string; readonly detail: string }>(source: string, refusal: R): R => {
    if (refusal.code === 'check_unavailable') reportFault(ports, source, new TypeError(refusal.detail));
    return refusal;
  };

  const steps: CheckStep[] = [
    {
      names: ['sender_active'],
      run: async () => {
        const active = checkSenderActive(await resolveSender(ports, sender), sender);
        if (!active.ok) return refuse('identity gateway', active);
        resolved = active.value;
        return accepted({});
      },
    },
    {
      names: ['sender_accountable'],
      run: async () => {
        const accountable = checkSenderAccountable(senderRecord(), now);
        return accountable.ok ? accepted({ organisation: accountable.value.organisation, organisation_verified: accountable.value.organisationVerified }) : refuse('identity gateway', accountable);
      },
    },
    {
      names: ['sender_key'],
      run: async () => {
        const key = checkSenderKey(senderRecord(), context.buyerPkh);
        return key.ok ? accepted({}) : key;
      },
    },
    {
      names: ['delegation'],
      run: async () => {
        const view = await readThrough(ports, 'delegation', () => ports.ledger.readDelegation(delegation));
        const named = checkDelegationNamesSender(view, delegation, sender, context.buyerPkh);
        return named.ok ? accepted({}) : refuse('delegation', named);
      },
    },
    {
      names: ['delegation_usable'],
      run: async () => {
        const use = await readThrough(ports, 'delegation use', () => ports.ledger.delegationUse(delegation, now));
        const usable = checkDelegationUsable(use, delegation, now, ports.ledger.hireResource);
        return usable.ok ? accepted({}) : refuse('delegation use', usable);
      },
    },
    {
      names: ['vault_paid'],
      run: async () => {
        const paid = await readThrough(ports, 'vault payment', () => ports.ledger.escrowPaid(context.escrowRef, delegation));
        const checked = checkVaultPaid(paid, context.escrowRef, delegation);
        return checked.ok ? accepted({}) : refuse('vault payment', checked);
      },
    },
  ];
  if (!takesApproval(input)) return steps;

  const handoff = input.request;
  steps.push({
    names: APPROVAL,
    run: async () => {
      const result = await checkApproval(ports, { approval: handoff.approval, sender_did: sender, delegation, document: handoff.document, salt: handoff.salt, now_ms: now });
      if (result.ok) {
        return accepted({
          approval_attestation: result.attestation, approval_issuer_did: result.issuer_did, approval_issuer_key_hash: result.issuer_key_hash, approval_valid_until: result.valid_until,
        });
      }
      if (result.code === 'approval_digest_mismatch') {
        return { ...refused(result.code, result.detail), digests: { expected_digest: result.expected_digest, observed_digest: result.observed_digest } };
      }
      return refused(result.code, result.detail);
    },
  });
  return steps;
}
