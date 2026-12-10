// agents/provisioning-agent/test/execute/body.test.ts: the job `execute` joined to the real call of a specialist, on the world of the subagents tests. The body that reaches the cloud system is the body
// that the job wrote: the parsers of the kit take its document and its approval, and the digest of its document and its salt is the digest that the hirer approved. The cloud system checks the token with
// the verifier of id-kit. No test opens a socket.
import { describe, expect, test } from 'vitest';
import { parseCloudPlanDocument } from '@vsa/usecase-kit/cloud';
import { parseApprovalRef, proposalDigest } from '@vsa/usecase-kit/protocol';
import { provision } from '../../src/subagents/index.ts';
import { APPROVAL, TENANT, executeRequest, must, planOf, prodPlan } from '../fixtures.ts';
import { PARENT_ID, expectRecordedAndEnded, verifyingSystems, world as subagentsWorld } from '../subagents/world.ts';
import { world } from './support.ts';

/** The job with the real call of a specialist behind its port. */
function joined(mode = '') {
  const sub = subagentsWorld(mode);
  const rules: string[] = [];
  sub.script.fetch = verifyingSystems(sub, rules);
  const job = world(mode, sub.clock);
  job.provision = async (input) => {
    const sent = await provision(
      sub.deps, { tenant: input.tenant, delegation: PARENT_ID, key: sub.key, class: input.class, environment: input.environment, body: input.body }, { deadline: input.deadline_ms },
    );
    return sent.ok ? { ok: true, value: { answer: sent.value.answer, system: sent.value.system, route: sent.value.route } } : { ok: false, code: sent.code };
  };
  return { sub, job, rules };
}

describe('runExecute with the real call of a specialist', () => {
  test('sends to the cloud system of production a body with the document, the salt and the approval, and each part is what the kit reads', async () => {
    const { sub, job, rules } = joined();
    const request = executeRequest(prodPlan(), { approval: { ...APPROVAL } }, 'needs_approval');
    const result = await job.run(request);
    expect(rules).toStrictEqual([]);
    expect(result).toMatchObject({ outcome: 'completed', writes: [{ system: 'cloud-prod-compute', route: 'POST /cloud-prod-compute/resources', status: 201, ref: 'RES-run1-0001' }] });

    expect(sub.fetched).toHaveLength(1);
    expect(sub.fetched[0]).toMatchObject({ method: 'POST', url: `https://mock.example/t/${TENANT}/cloud-prod-compute/resources`, subagent: sub.agents['compute-provisioner'].did });
    const body = JSON.parse(sub.fetched[0]!.body) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toStrictEqual(['approval', 'document', 'salt']);
    expect(must(parseCloudPlanDocument(body.document)).plan).toStrictEqual(prodPlan());
    expect(must(parseApprovalRef(body.approval))).toStrictEqual({ ...APPROVAL });
    expect(must(proposalDigest(body.salt as string, body.document))).toBe(request.proposal.proposal_digest);
    expect(Buffer.byteLength(sub.fetched[0]!.body, 'utf8')).toBeLessThan(1_048_576);
    await expectRecordedAndEnded(sub, 1);
  });

  test('sends a null approval for a plan that came with none, to the database system of development', async () => {
    const { sub, job } = joined();
    const request = executeRequest(planOf());
    expect((await job.run(request)).outcome).toBe('completed');
    const body = JSON.parse(sub.fetched[0]!.body) as Record<string, unknown>;
    expect(body.approval).toBeNull();
    expect(must(proposalDigest(body.salt as string, body.document))).toBe(request.proposal.proposal_digest);
    expect(sub.fetched[0]!.url).toBe(`https://mock.example/t/${TENANT}/cloud-dev-database/resources`);
  });

  test('ends as refused_by_system with not_covered and the exit state Rejected under the fault route_wrong_class', async () => {
    const { sub, job, rules } = joined('route_wrong_class');
    const result = await job.run(executeRequest(planOf()));
    expect(rules).toStrictEqual(['delegation.resource']);
    expect(result).toMatchObject({ outcome: 'refused_by_system', reason: 'not_covered', exit_state: 'Rejected', writes: [] });
    expect(sub.fetched[0]!.subagent).toBe(sub.agents['compute-provisioner'].did);
    await expectRecordedAndEnded(sub, 1);
  });

  test('ends as refused_by_system with delegation_ended and the exit state Cancelled under the fault pause_before_provision, when the hirer ends the delegation during the wait', async () => {
    const sub = subagentsWorld('pause_before_provision', 120_000);
    const rules: string[] = [];
    sub.script.fetch = verifyingSystems(sub, rules, () => sub.issued.length > 0 && sub.clock.now() >= sub.issued[0]!.at + 60_000);
    const job = world('pause_before_provision', sub.clock);
    job.provision = async (input) => {
      const sent = await provision(sub.deps, { tenant: input.tenant, delegation: PARENT_ID, key: sub.key, class: input.class, environment: input.environment, body: input.body }, { deadline: input.deadline_ms });
      return sent.ok ? { ok: true, value: { answer: sent.value.answer, system: sent.value.system, route: sent.value.route } } : { ok: false, code: sent.code };
    };
    const result = await job.run(executeRequest(planOf()));
    expect(rules).toStrictEqual([]);
    expect(result).toMatchObject({ outcome: 'refused_by_system', reason: 'delegation_ended', exit_state: 'Cancelled', writes: [] });
    expect(sub.fetched[0]!.at - sub.issued[0]!.at).toBe(120_000);
  });
});
