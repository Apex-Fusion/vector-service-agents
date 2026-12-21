// scripts/operator/test/evidence-cloud-provisioning.test.ts - the evidence rules of use case 4 (cloud provisioning), over the fake world of `support/evidence-cloud-world.ts`.
// Each rule has a run that it shows and a run in which one fact is broken and the rule shows nothing. A clean run shows every step, so a broken clean run ends with an error that names the step. A
// failure run may leave a step out, so a broken failure run writes its file and marks the step as not run.
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VERDICT_SCHEMA } from '../../../packages/usecase-kit/src/cloud/index.ts';
import { PROPOSAL_SCHEMA, RESULT_SCHEMA } from '../../../packages/usecase-kit/src/protocol/index.ts';
import { CLOUD_REPORT_SCHEMAS, cloudProvisioning } from '../lib/evidence/cloud-provisioning.ts';
import type { Obj } from '../lib/evidence/types.ts';
import data from '../usecases/cloud-provisioning.ts';
import { parseEvidence } from '../tasks/results.ts';
import { CLOUD_POLICY_SHA256, cloudRun } from './support/evidence-cloud-world.ts';
import type { CloudOptions } from './support/evidence-cloud-world.ts';

interface Step { id: string; status: 'shown' | 'not_run'; refs: Array<{ kind: string; value: string }>; note: string }
const ids = (kind: 'clean' | 'failure') => data.evidenceSteps.filter(({ run }) => run === kind).map(({ id }) => id);
const steps = (doc: Obj | null): Step[] => (doc?.steps ?? []) as Step[];
const stepOf = (doc: Obj | null, id: string): Step | undefined => steps(doc).find((step) => step.id === id);
const shownIds = (doc: Obj | null): string[] => steps(doc).filter(({ status }) => status === 'shown').map(({ id }) => id);

function checkGolden(kind: 'clean' | 'failure' | 'opa', actual: string): void {
  const path = new URL(`./golden/evidence-uc4-${kind}.json`, import.meta.url);
  if (process.env.WRITE_GOLDEN === '1') writeFileSync(path, actual);
  expect(actual).toBe(readFileSync(path, 'utf8'));
}

describe('cloud evidence module', () => {
  it('covers the two run kinds and uses the role and schema contracts of the data and the kit', () => {
    expect(cloudProvisioning.runKinds).toEqual(['clean', 'failure']);
    expect(Object.keys(cloudProvisioning.rules)).toEqual([...ids('clean'), ...ids('failure')]);
    const provisioning = data.agents.filter(({ kind }) => kind === 'provisioning-agent').map(({ id }) => id);
    expect(cloudProvisioning.agentOf('propose')).toEqual(provisioning);
    expect(cloudProvisioning.agentOf('execute')).toEqual(provisioning);
    expect(cloudProvisioning.agentOf('check')).toEqual(data.agents.filter(({ kind }) => kind === 'policy-desk').map(({ id }) => id));
    expect(cloudProvisioning.agentOf('not-a-role')).toEqual([]);
    expect(cloudProvisioning.reportOptional).toEqual(['check']);
    expect(cloudProvisioning.subDelegationRoles).toEqual(['propose', 'execute']);
    expect(CLOUD_REPORT_SCHEMAS).toEqual({ propose: PROPOSAL_SCHEMA, execute: RESULT_SCHEMA, check: VERDICT_SCHEMA });
    expect(cloudProvisioning.hosted).toEqual([]);
    expect(cloudProvisioning.mockRoutes).toEqual(['GET /portal/catalogue', 'GET /policy/set', 'POST /cloud-dev-compute/resources', 'POST /cloud-dev-database/resources',
      'POST /cloud-prod-compute/resources', 'POST /cloud-prod-database/resources']);
  });

  it.each(['clean', 'failure'] as const)('writes the complete %s run from checked reports and independent reads', async (kind) => {
    const got = await cloudRun(kind);
    expect(got.exit, got.error).toBe(0);
    expect(steps(got.doc).map(({ id, status }) => [id, status]), JSON.stringify(steps(got.doc))).toEqual(ids(kind).map((id) => [id, 'shown']));
    const consumed = parseEvidence(got.doc, kind === 'clean' ? 'r1' : 'r2', data);
    expect([...consumed.steps.keys()]).toEqual(ids(kind));
    expect([...consumed.steps.values()].every((step) => step.status === 'shown' && step.complete)).toBe(true);
    expect(got.doc).toMatchObject({ kind, run: `use-case-4-${kind}`, decider: 'builtin', exit_state: kind === 'clean' ? 'Completed' : 'Cancelled' });
    expect(got.doc).not.toHaveProperty('result');
    expect(got.doc).not.toHaveProperty('receipt_signature');
    expect(got.doc).not.toHaveProperty('policy_revision');
    const mock = got.doc?.mock as { log: Obj[]; state: Obj };
    expect(mock.state).toEqual({ resources: kind === 'clean' ? 2 : 0 });
    expect(mock.log.every((row) => Object.keys(row).join() === 'at,route,credential,decision,status')).toBe(true);
    const text = got.text!;
    for (const phrase of ['Private model reasoning.', 'do not publish caller paths', 'Rule P1 asks']) expect(text).not.toContain(phrase);
    checkGolden(kind, text);
  });

  it('names the steps of a failure run in the public file: each refusal code, the reclaim and the Undelegate', async () => {
    const { doc } = await cloudRun('failure');
    expect((doc?.outcomes as Obj[]).map(({ step, reason, exit_state, fault_mode }) => [step, reason, exit_state, fault_mode])).toEqual([
      ['execute-b', 'approval_not_found', 'Rejected', null], ['execute-d', 'approval_revoked', 'Rejected', null], ['execute-a', 'not_covered', 'Rejected', 'route_wrong_class'],
      ['execute-c', 'approval_digest_mismatch', 'Rejected', 'swap_plan_after_approval'], ['execute-e', 'delegation_ended', 'Cancelled', 'pause_before_provision'],
    ]);
    expect((doc?.approvals as Obj[]).map(({ hire, state }) => [hire, state])).toEqual([['execute-d', 'revoked'], ['execute-c', 'active']]);
    expect(doc?.reclaim).toMatchObject({ step: 'check-f', refund_outputs: [expect.stringMatching(/^[0-9a-f]{64}#0$/)] });
    expect(doc?.undelegate).toMatchObject({ tx: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(doc?.fault_mode).toEqual({ 'provisioning-agent': 'pause_before_provision', 'policy-desk': 'no_submit' });
    expect((doc?.route_evidence as Obj[]).map(({ step, route, decision }) => [step, route, decision])).toEqual([
      ['r2-a', 'POST /cloud-dev-database/resources', 'refused'], ['r2-b', 'POST /cloud-prod-compute/resources', 'refused'], ['r2-c', 'POST /cloud-prod-compute/resources', 'refused'],
      ['r2-d', 'POST /cloud-prod-compute/resources', 'refused'], ['r2-e', 'POST /cloud-dev-database/resources', 'refused'],
    ]);
  });

  it.each(['a', 'b', 'c', 'd', 'e', 'f'] as const)('shows step %s alone in a failure run that repeats only that step', async (key) => {
    const got = await cloudRun('failure', { only: [key] });
    expect(got.exit, got.error).toBe(0);
    expect(shownIds(got.doc)).toEqual([`r2-${key}`]);
    expect(steps(got.doc).filter(({ status }) => status === 'not_run').every(({ note }) => note === 'the run does not contain this hire')).toBe(true);
    expect(got.doc?.exit_state).toBe(key === 'e' ? 'Cancelled' : key === 'f' ? 'Failed' : 'Rejected');
  });

  it('shows the reclaim step for the plan check of step f only: a plan check of another step that got no answer is not that step', async () => {
    const got = await cloudRun('failure', { only: ['b'], lostCheck: 'b' });
    expect(got.exit, got.error).toBe(0);
    expect(shownIds(got.doc)).toEqual([]);
    expect(stepOf(got.doc, 'r2-f')).toMatchObject({ status: 'not_run', refs: [], note: 'the run does not contain this hire' });
    expect(got.doc?.reclaim).toBeNull();
    expect(got.doc?.fault_mode).toEqual({ 'provisioning-agent': '', 'policy-desk': '' });
    // The same hires with the letter of the reclaim step are that step.
    const twin = await cloudRun('failure', { only: ['f'] });
    expect(shownIds(twin.doc)).toEqual(['r2-f']);
    expect(twin.doc?.reclaim).toMatchObject({ step: 'check-f' });
  });

  // ---- the calls of the run in the log of the tenant ----

  it.each([['clean', 2], ['failure', 6]] as const)('counts each call of an agent of the %s run as a call of the run: the reads of the policy set by the Policy Desk are in the log of the file', async (kind, reads) => {
    const got = await cloudRun(kind);
    expect(got.exit, got.error).toBe(0);
    const mock = got.doc?.mock as { log: Obj[]; unattributed_lines: number };
    expect(mock.unattributed_lines).toBe(0);
    // One read for each plan check that the Policy Desk answered: the plan check of step f got no answer, and step c has two.
    expect(mock.log.filter((row) => row.route === 'GET /policy/set')).toHaveLength(reads);
    expect(mock.log.filter((row) => row.route === 'GET /policy/set').every((row) => row.credential === 'x509-svid' && row.decision === 'allowed' && row.status === 200)).toBe(true);
  });

  it('does not copy a read of the policy set by an agent that is no agent of the run, and counts it', async () => {
    const got = await cloudRun('clean', { strangerPolicyRead: true });
    expect(got.exit, got.error).toBe(0);
    const mock = got.doc?.mock as { log: Obj[]; unattributed_lines: number };
    expect(mock.unattributed_lines).toBe(1);
    expect(mock.log.filter((row) => row.route === 'GET /policy/set')).toHaveLength(2);
  });

  // ---- the decider of the tenant ----

  it('shows the decider, the decision ids and the pinned policy revision of a clean run of a tenant of the policy engine', async () => {
    const got = await cloudRun('clean', { decider: 'opa' });
    expect(got.exit, got.error).toBe(0);
    expect(shownIds(got.doc)).toEqual(ids('clean'));
    expect(got.doc).toMatchObject({ run: 'use-case-4-clean', decider: 'opa', policy_revision: CLOUD_POLICY_SHA256 });
    expect(got.doc?.cloud_calls).toEqual([
      { step: 'execute-1', route: 'POST /cloud-dev-database/resources', decider: 'opa', decision_id: expect.stringMatching(/^4f1c/), policy_revision: CLOUD_POLICY_SHA256 },
      { step: 'execute-2', route: 'POST /cloud-prod-compute/resources', decider: 'opa', decision_id: expect.stringMatching(/^4f1c/), policy_revision: CLOUD_POLICY_SHA256 },
    ]);
    const kinds = stepOf(got.doc, 'r1-07')!.refs.map(({ kind }) => kind);
    expect(kinds).toEqual(['escrow', 'escrow', 'decider', 'decision', 'decision', 'policy']);
    const consumed = parseEvidence(got.doc, 'r3', data);
    expect(consumed.decider).toBe('opa');
    expect([...consumed.steps.values()].every((step) => step.status === 'shown' && step.complete)).toBe(true);
    // The file of the second clean run: the results page reads it beside the file of the first.
    checkGolden('opa', got.text!);
  });

  it('shows the decider of a clean run of a tenant that was made with the decider builtin, with no decision id', async () => {
    const got = await cloudRun('clean', { decider: 'builtin' });
    expect(got.exit, got.error).toBe(0);
    expect(stepOf(got.doc, 'r1-07')!.refs.map(({ kind, value }) => kind === 'decider' ? value : kind)).toEqual(['escrow', 'escrow', 'builtin']);
    expect((got.doc?.cloud_calls as Obj[]).every((row) => row.decision_id === null && row.policy_revision === null)).toBe(true);
  });

  it.each([
    ['a line that names another decider', { call: { step: '1', change: 'other-decider' } }, 'decider: a cloud call of the run does not name the decider of its tenant'],
    ['a line of the policy engine with another policy revision', { decider: 'opa', call: { step: '2', change: 'other-revision' } }, 'does not name a decision id and the pinned revision'],
    ['a line of the policy engine with no decision id', { decider: 'opa', call: { step: '1', change: 'no-decision-id' } }, 'does not name a decision id and the pinned revision'],
  ] as const)('refuses the decider step for %s', async (_title, options, message) => {
    const got = await cloudRun('clean', options as CloudOptions);
    expect(got.exit).toBe(2);
    expect(got.error).toContain('steps.r1-07');
    expect(got.error).toContain(message);
  });

  // ---- the decider of the tenant in a failure run: each step checks the line of its own call ----

  it('shows each step of a failure run of a tenant of the policy engine: the engine decided the calls whose body the cloud system read, and no other', async () => {
    const got = await cloudRun('failure', { decider: 'opa' });
    expect(got.exit, got.error).toBe(0);
    expect(shownIds(got.doc)).toEqual(ids('failure'));
    expect(got.doc).toMatchObject({ run: 'use-case-4-failure', decider: 'opa' });
    const consumed = parseEvidence(got.doc, 'r4', data);
    expect(consumed.decider).toBe('opa');
    expect([...consumed.steps.values()].every((step) => step.status === 'shown' && step.complete)).toBe(true);
  });

  it.each([
    ['r2-b', 'a line that names another decider than the policy engine of the tenant', { decider: 'opa', call: { step: 'b', change: 'other-decider' } }, 'decider: a cloud call of the run does not name the decider of its tenant'],
    ['r2-b', 'a line of the policy engine with another policy revision', { decider: 'opa', call: { step: 'b', change: 'other-revision' } }, 'decider: a call of the policy engine does not name a decision id and the pinned revision of the policy'],
    ['r2-d', 'a line of the policy engine with no decision id', { decider: 'opa', call: { step: 'd', change: 'no-decision-id' } }, 'decider: a call of the policy engine does not name a decision id and the pinned revision of the policy'],
    ['r2-a', 'a line of the refused token that names a decision of the policy engine', { decider: 'opa', call: { step: 'a', change: 'engine-decision' } },
      'decider: a call that the cloud system refused before it read the body names a decision of the policy engine'],
    ['r2-d', 'a line that names the policy engine on a tenant with the decision of the mock service', { call: { step: 'd', change: 'other-decider' } }, 'decider: a cloud call of the run does not name the decider of its tenant'],
    ['r2-b', 'a line with a decision of a policy engine on a tenant with the decision of the mock service', { call: { step: 'b', change: 'engine-decision' } },
      'decider: a call names a decision of a policy engine that the tenant does not use'],
  ] as const)('does not show %s for %s', async (id, _title, options, message) => {
    const got = await cloudRun('failure', options as CloudOptions);
    expect(got.exit, got.error).toBe(0);
    expect(stepOf(got.doc, id)).toMatchObject({ status: 'not_run', refs: [] });
    expect(stepOf(got.doc, id)!.note).toContain(message);
    expect(shownIds(got.doc)).toEqual(ids('failure').filter((one) => one !== id));
  });

  // ---- the clean run: one refusal for each rule. The complete run above is the run that each rule shows. ----

  it.each([
    ['r1-01', 'a delegation to another agent', { wrongAuthority: true }, 'the delegation does not authorize this Provisioning Agent and its required actions'],
    ['r1-02', 'a verdict for the hash of another plan', { otherPlanVerdict: true }, 'verdict: the signed verdict does not name the hash of this plan'],
    ['r1-02', 'a plan check that the wallet paid', { walletCheck: true }, 'plan_check: the ledger proves no Pay from the run delegation'],
    ['r1-02', 'no read of the catalogue in the log', { noCatalogueRead: true }, 'catalogue: the log does not show the read of the catalog-reader under its own sub-delegation'],
    ['r1-03', 'a call that the system refused, with the same references', { call: { step: '1', change: 'refused' } }, 'execute: the allowed call, its actor and the stored resource are not proven'],
    ['r1-03', 'no resource in the state of the tenant', { call: { step: '1', change: 'no-resource' } }, 'execute: the allowed call, its actor and the stored resource are not proven'],
    ['r1-03', 'a sub-delegation for the system on another origin than the mock service of the settings', { resource: 'other-origin' },
      'execute: the call is not the call of the specialist of this step under a sub-delegation for the cloud system of its own class'],
    ['r1-03', 'a sub-delegation for the route of the system and not for the system', { resource: 'route-path' },
      'execute: the call is not the call of the specialist of this step under a sub-delegation for the cloud system of its own class'],
    ['r1-03', 'a call whose line names no verdict record', { call: { step: '1', change: 'no-verdict-ref' } }, 'execute: the call does not carry the document of the signed proposal with the verdict record of its plan check'],
    ['r1-06', 'a call with no digest of a document in the log of the operator', { call: { step: '2', change: 'no-digest' } }, 'execute: the call does not carry the document of the signed proposal with the verdict record of its plan check'],
    ['r1-03', 'a call after the Submit of the hire', { call: { step: '1', change: 'after-submit' } }, 'execute: the log does not hold one call under the sub-delegation of this hire'],
    ['r1-04', 'a verdict allow for the production plan', { allowProduction: true }, 'propose: the plan or its verdict is not the one of this step'],
    ['r1-06', 'a call that the system refused though it names the approval', { call: { step: '2', change: 'refused' } }, 'execute: the allowed call, its actor and the stored resource are not proven'],
    ['r1-08', 'a vault that is not closed', { noClose: true }, 'the run vault is not closed, or the run delegation is not ended'],
  ] as const)('refuses %s for %s', async (id, _title, options, message) => {
    const got = await cloudRun('clean', options as CloudOptions);
    expect(got.exit).toBe(2);
    expect(got.error).toContain(`steps.${id}`);
    expect(got.error).toContain(message);
  });

  it('refuses r1-05 for an approval of another digest: the core names the digest, and the step is not shown', async () => {
    const got = await cloudRun('clean', { otherApproval: true });
    expect(got.exit).toBe(2);
    expect(got.error).toContain('approvals[0].digest');
    expect(got.error).toContain('steps.r1-05');
  });

  // ---- the failure run: one refusal for each rule ----

  it.each([
    ['r2-a', 'the specialist of the class of the plan', { call: { step: 'a', change: 'right-specialist' } }, 'execute: the call is not the call of the specialist of this step under a sub-delegation for the cloud system of its own class'],
    ['r2-a', 'a refusal with another code', { call: { step: 'a', change: 'other-code' } }, 'execute: the refusal not_covered of the cloud system, the signed result and the absence of a resource are not all proven'],
    ['r2-a', 'a line of the refused token with the digest of a document', { call: { step: 'a', change: 'names-digest' } }, 'execute: the cloud system refuses this token before it reads the body, and the line of the call names a document, a verdict record or an approval'],
    ['r2-a', 'a line of the refused token that names an approval', { call: { step: 'a', change: 'names-approval' } }, 'execute: the cloud system refuses this token before it reads the body'],
    ['r2-e', 'a line of the refused token that names a verdict record', { call: { step: 'e', change: 'names-verdict' } }, 'execute: the cloud system refuses this token before it reads the body'],
    ['r2-b', 'a call with no digest of a document in the log of the operator', { call: { step: 'b', change: 'no-digest' } }, 'execute: the call does not carry the document of the signed proposal with the verdict record of its plan check'],
    ['r2-d', 'a call whose line names no verdict record', { call: { step: 'd', change: 'no-verdict-ref' } }, 'execute: the call does not carry the document of the signed proposal with the verdict record of its plan check'],
    ['r2-b', 'a refusal with another code', { call: { step: 'b', change: 'other-code' } }, 'execute: the refusal approval_not_found of the cloud system, the signed result and the absence of a resource are not all proven'],
    ['r2-b', 'a resource that the tenant holds for the request', { call: { step: 'b', change: 'resource' } }, 'execute: the refusal approval_not_found of the cloud system'],
    ['r2-c', 'a call with the digest of the approved proposal', { call: { step: 'c', change: 'same-digest' } }, 'execute: the call does not carry another plan with a second plan check of the run vault'],
    ['r2-c', 'a call with the verdict record of the first plan check', { call: { step: 'c', change: 'first-verdict' } }, 'execute: the call does not carry another plan with a second plan check of the run vault'],
    ['r2-d', 'an approval that is not revoked', { notRevoked: true }, 'execute: the committed request does not name the approval of this step in its expected state'],
    ['r2-e', 'an Undelegate after the refused call', { lateUndelegate: true }, 'execute: the Undelegate of the hirer is not proven between the Post of the hire and the refused call'],
    ['r2-f', 'a Reclaim before the deadline of the escrow', { earlyReclaim: true }, 'reclaim: the Reclaim is not after the deadline of the claimed escrow'],
    ['r2-f', 'a plan check that is paid after the Submit of its proposal', { lateCheck: true }, 'reclaim: the plan check is not paid inside the proposal'],
  ] as const)('does not show %s for %s', async (id, _title, options, message) => {
    const got = await cloudRun('failure', options as CloudOptions);
    expect(got.exit, got.error).toBe(0);
    expect(stepOf(got.doc, id)).toMatchObject({ status: 'not_run', refs: [] });
    expect(stepOf(got.doc, id)!.note).toContain(message);
    expect(shownIds(got.doc)).toEqual(ids('failure').filter((one) => one !== id));
  });

  it.each([
    ['no passing entry of the fault task for the Provisioning Agent', { fault: 'no-entry' }, 'no passing entry before the hire execute-a shows its service with the fault value of the step'],
    ['a result of a step with no fault that names a fault value', { fault: 'in-clean-step' }, 'the fault_mode does not match this step and agent'],
    ['a propose job of a step with no fault that ran with a fault value, which an entry shows and its result names', { fault: 'switch-in-clean-step' },
      'no passing entry before the hire propose-b shows its service with the fault value of the step'],
  ] as const)('refuses a failure run with %s', async (_title, options, message) => {
    const got = await cloudRun('failure', options as CloudOptions);
    expect(got.exit).toBe(2);
    expect(got.error).toContain(message);
  });
});
