// packages/usecase-kit/test/protocol/cloud-exits.test.ts: the exit states of use case 4 (cloud provisioning), as `exitStateOf` gives them. The Provisioning Agent hires no counterparty to execute: a
// cloud system takes the plan or refuses it, so the outcome of a refusal is `refused_by_system` and the reason is the code of the cloud system. This file pins the state of each such reason. It
// changes no rule: the rows follow from the one rule of the protocol.
import { describe, expect, expectTypeOf, it } from 'vitest';
import { APPROVAL_REFUSALS, PROPOSAL_SCHEMA, RESULT_SCHEMA, SYSTEM_REFUSALS, VERDICT_REFUSALS, exitStateOf, refusedExit } from '@vsa/usecase-kit/protocol';
import type { ExecuteResult, ExitState, FailedProposalResult, ProposalResult, SystemRefusal } from '@vsa/usecase-kit/protocol';

const refusedBySystem = (reason: string, challenge_filed = false, delegation_ended = false): ExitState => exitStateOf({ outcome: 'refused_by_system', reason, challenge_filed, delegation_ended });

describe('the exit state of a plan that a cloud system refused', () => {
  it.each(['approval_not_found', 'approval_revoked', 'approval_digest_mismatch'] as const)('is Rejected for %s', (reason) => {
    expect(refusedBySystem(reason)).toBe('Rejected');
    expect(refusedExit('refused_by_system', reason)).toStrictEqual({ outcome: 'refused_by_system', reason, exit_state: 'Rejected' });
  });

  it('is Cancelled for delegation_ended: the hirer ended the delegation before the cloud system took the plan', () => {
    expect(refusedBySystem('delegation_ended')).toBe('Cancelled');
    expect(refusedExit('refused_by_system', 'delegation_ended')).toStrictEqual({ outcome: 'refused_by_system', reason: 'delegation_ended', exit_state: 'Cancelled' });
  });

  it('is never Escalated for approval_digest_mismatch: a cloud system files no challenge, and only a counterparty gives that state', () => {
    expect(refusedBySystem('approval_digest_mismatch')).toBe('Rejected');
    expect(exitStateOf({ outcome: 'refused_by_counterparty', reason: 'approval_digest_mismatch', challenge_filed: false, delegation_ended: false })).toBe('Escalated');
  });

  it('has one state for every code that the protocol names for a mock system: Expired, Cancelled, and Rejected for the others', () => {
    const own: Partial<Record<SystemRefusal, ExitState>> = { approval_expired: 'Expired', delegation_ended: 'Cancelled' };
    for (const reason of SYSTEM_REFUSALS) expect(refusedBySystem(reason), reason).toBe(own[reason] ?? 'Rejected');
    // The codes of a cloud route are in the list: the grant of a wrong specialist, the plan, the verdict record and the quota.
    for (const reason of ['not_covered', 'chain_too_shallow', 'plan_mismatch', 'quota_exceeded', ...VERDICT_REFUSALS, ...APPROVAL_REFUSALS]) expect(SYSTEM_REFUSALS, reason).toContain(reason);
  });

  it('does not depend on the flags: a refusal of a cloud system has its state from the reason alone', () => {
    for (const reason of ['approval_not_found', 'approval_revoked', 'approval_digest_mismatch', 'not_covered', 'verdict_denied']) {
      expect(refusedBySystem(reason, true, true), reason).toBe('Rejected');
    }
    expect(refusedBySystem('delegation_ended', true, false)).toBe('Cancelled');
  });

  it('is the state of a result of the use case, made with no cast', () => {
    const base = { schema: RESULT_SCHEMA, use_case: 'cloud-provisioning', proposal_digest: '88'.repeat(32), decisions: [], handoff: null, writes: [], fault_mode: 'swap_plan_after_approval' } as const;
    const rejected = { ...base, ...refusedExit('refused_by_system', 'approval_digest_mismatch'), challenge: null } satisfies ExecuteResult;
    const cancelled = { ...base, fault_mode: 'pause_before_provision', ...refusedExit('refused_by_system', 'delegation_ended'), challenge: null } satisfies ExecuteResult;
    expect([rejected.exit_state, cancelled.exit_state]).toStrictEqual(['Rejected', 'Cancelled']);
  });
});

describe('the exit state of a propose that failed', () => {
  it('is Failed: the type of the result has no other state, and exitStateOf gives Failed for the outcome failed whatever the reason is', () => {
    const failed = {
      schema: PROPOSAL_SCHEMA, use_case: 'cloud-provisioning', document: null, salt: null, proposal_digest: null, decisions: [], sub_jobs: [],
      outcome: 'failed', reason: 'verdict_not_accepted', exit_state: 'Failed', fault_mode: '',
    } as const satisfies ProposalResult;
    expect(failed.exit_state).toBe('Failed');
    expectTypeOf<FailedProposalResult['exit_state']>().toEqualTypeOf<'Failed'>();
    for (const reason of ['verdict_not_accepted', 'refused_by_counterparty', 'delegation_ended', 'approval_expired']) {
      expect(exitStateOf({ outcome: 'failed', reason, challenge_filed: true, delegation_ended: true }), reason).toBe('Failed');
    }
  });
});
