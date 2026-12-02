// agents/insurer-intake-agent/src/checks/precheck.ts
// The `precheck` option of the Insurer Intake Agent: the hook that the runtime asks before it claims an escrow (SERVICE_PRECHECK_URL). A refusal leaves the escrow Open, so nothing is claimed and nothing is paid.
// It is `precheckOf` of the use-case kit: the 12 shared checks (the sender, the delegation, the payment from a vault and the approval), then the three checks of the Insurer Intake Agent (extra.ts), in the order
// of its page.
//
//   every check passed   { go: true }. The record of the checks goes to the sink of passed checks, with the SHA-256 of the request that was checked. The job takes the record by the escrow reference of its context.
//   a refusal            { go: false, status, error: <code>, message }. The status is the status of the code in ERROR_STATUS: 403 for the code of a rule, 503 for `check_unavailable`.
//   a fault              the answer is a rejection, and the server answers 500 and never a go. A record that cannot be put is a fault too.
//
// The reads. The hook makes six timed reads, one after the other: the identity gateway one time, and the ledger five times (the delegation, its use, the payment from a vault, the approval, and the delegation again
// for the root delegator of the approval). The runtime waits 10 seconds for the whole hook, so the service gives each timed read a budget such that six reads end well inside that time. The read of the intake book is
// local to the service and has no budget of its own.
//
// The challenge. A refusal for `approval_digest_mismatch` means that the sender sent a request that its hirer did not approve, and that breaks the first statement of the claim of the Prior Authorization Agent.
// The Insurer Intake Agent then challenges the open claim of the sender, with the two digests as evidence. The runtime waits 10 seconds for the hook, and a challenge takes two transactions, so the hook answers
// first. `onRefused` only gives a task to `schedule` and returns. It never waits for the task, and the answer never holds a reference of the challenge: the reference goes to the log and to the journal of the
// dispute. The task catches every error. It logs the code and the references of the result, and never the detail of a refusal or the message of an error: a detail can name a host or hold a part of a request.
// The evidence holds the two digests, a short argument that the statement S1 covers the text and the salt, and the references of the approval, and no text of the request and no salt.
import { precheckOf } from '@vsa/usecase-kit/checks';
import type { ChecksPorts } from '@vsa/usecase-kit/checks';
import type { ApprovalChallengeInput, ChallengeResult, Dispute } from '@vsa/usecase-kit/dispute';
import { PRIORAUTH_CAPABILITIES, PRIORAUTH_CLAIM } from '@vsa/usecase-kit/priorauth';
import { canonicalSha256, isPlainObject } from '@vsa/usecase-kit/protocol';
import type { ApprovalDigestMismatch, Did, Handoff } from '@vsa/usecase-kit/protocol';
import type { JobContext, PrecheckAnswer } from '@vsa/service-kit';
import { intakeChecks } from './extra.ts';
import type { BookReader, PassedSink } from './ports.ts';

export interface PrecheckDeps {
  /** The clock, the identity gateway and the ledger of the checks. Each read of a port ends inside the time budget that the caller gave it: the runtime waits 10 seconds for the whole hook. */
  readonly ports: ChecksPorts;
  /** The intake book, as far as the hook reads it. */
  readonly book: BookReader;
  /** The DID of this agent: the insurer that an authorization request must name. */
  readonly self: Did;
  /** Where the record of the checks that passed goes. The job takes it from the same store. */
  readonly passed: PassedSink;
  /** The Module-1 path of this agent. The hook uses `challengeApproval` only. */
  readonly dispute: Pick<Dispute, 'challengeApproval'>;
  /**
   * Starts a task in the background and returns at once: the hook never waits for it. The task catches its own errors, so it never rejects. The service gives `(task) => { setImmediate(() => { void task(); }); }`.
   * The task then starts after the server wrote the answer. `queueMicrotask` is wrong for this: its task starts before the server writes the answer, and a part of the challenge that does not wait holds the answer
   * back. A test gives a function that keeps the task and runs it by hand.
   */
  readonly schedule: (task: () => Promise<void>) => void;
  /** One line for each step of a challenge, with references of the chain and codes. A line has no key and no part of a request. A function that throws changes nothing. */
  readonly log: (line: string) => void;
}

/** The log line for the result of a challenge: the code and the references of the chain that the result names, and nothing of its detail. */
function describeResult(escrow: string, result: ChallengeResult): string {
  if (result.ok) {
    const { record } = result.value;
    return `insurer intake agent: challenge filed for the escrow ${escrow}: claim ${record.claim}, evidence ${record.evidence}, challenge ${record.challenge}`;
  }
  const landed = [
    result.evidence === null ? null : `evidence ${result.evidence.tx_hash}`,
    result.sent === null ? null : `sent ${result.sent.tx_hash}`,
    result.challenge === null ? null : `challenge ${result.challenge.challenge}`,
    result.wrong_document === null ? null : `wrong document ${result.wrong_document.tx_hash}`,
  ].filter((part): part is string => part !== null);
  return `insurer intake agent: challenge not filed for the escrow ${escrow}: ${result.code}${landed.length === 0 ? '' : ` (${landed.join(', ')})`}`;
}

/**
 * The `precheck` option of the service kit for the Insurer Intake Agent. It throws a TypeError for input of the wrong form, before any request.
 * `ports.onFault` gets the cause of each read that failed, the intake book included. The hook gives a go only when the 15 checks passed.
 */
export function createPrecheck(deps: PrecheckDeps): (request: Handoff, context: JobContext) => Promise<PrecheckAnswer> {
  if (!isPlainObject(deps)) throw new TypeError('the hook of the Insurer Intake Agent needs its ports, book, DID, store of passed checks, dispute, schedule and log');
  const { ports, passed, dispute, schedule, log } = deps;
  if (!isPlainObject(ports) || typeof ports.clock !== 'function') throw new TypeError('the ports of the hook must have a clock');
  if (typeof passed !== 'object' || passed === null || typeof passed.put !== 'function') throw new TypeError('the store of passed checks must have the function put');
  if (typeof dispute !== 'object' || dispute === null || typeof dispute.challengeApproval !== 'function') throw new TypeError('the dispute must have the function challengeApproval');
  if (typeof schedule !== 'function' || typeof log !== 'function') throw new TypeError('schedule and log must be functions');
  const say = (line: string): void => {
    try {
      log(line);
    } catch {
      // A log that fails must not change the answer of the hook or stop the task.
    }
  };
  const extra = intakeChecks({ book: deps.book, self: deps.self, onFault: (source, cause) => { ports.onFault?.(source, cause); } });

  return precheckOf({
    kind: 'insurer-intake-agent',
    ports,
    extra,
    onPass: (record, request, context) => {
      const hash = canonicalSha256(request);
      if (!hash.ok) throw new TypeError(`the request cannot be hashed: ${hash.detail}`);
      passed.put(context.escrowRef, { record, request_sha256: hash.value }, ports.clock());
    },
    onRefused: (refusal, request, context) => {
      if (refusal.code !== 'approval_digest_mismatch') return;
      const { digests } = refusal;
      const { approval } = request;
      if (digests === null || approval === null) {
        say(`insurer intake agent: no challenge for the escrow ${context.escrowRef}: the refusal has no digests or the request has no approval`);
        return;
      }
      // The full result of the approval check, as the evidence builder of the dispute reads it: never the bare pair of digests.
      const mismatch: ApprovalDigestMismatch = {
        ok: false, code: refusal.code, detail: refusal.detail, expected_digest: digests.expected_digest, observed_digest: digests.observed_digest,
      };
      const input: ApprovalChallengeInput = {
        sender: request.sender_did,
        escrow_ref: context.escrowRef,
        capability_id: PRIORAUTH_CAPABILITIES.intake,
        claim_capability_id: PRIORAUTH_CAPABILITIES.draft,
        statement_text: PRIORAUTH_CLAIM.statements[0].text,
        buyer_pkhs: [context.buyerPkh],
        evidence: { kind: 'approval_digest', use_case: 'prior-authorization', approval, mismatch },
      };
      // The task starts after the answer, and nothing waits for it. It catches every error and logs the kind of it.
      schedule(async () => {
        try {
          say(describeResult(context.escrowRef, await dispute.challengeApproval(input)));
        } catch (error) {
          // The log names the kind of the error (its name, or the type of a value that is no Error). It never holds the message of the error.
          say(`insurer intake agent: the challenge for the escrow ${context.escrowRef} stopped with an error (${error instanceof Error ? error.name : typeof error})`);
        }
      });
    },
  });
}
