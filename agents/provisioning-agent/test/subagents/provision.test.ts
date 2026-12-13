// agents/provisioning-agent/test/subagents/provision.test.ts: the call of a specialist to the one cloud system of a plan, in a clean run. The sub-delegation is real transaction bytes on the fake ledger of
// the kit, the token comes from the stub gateway, and the cloud system checks the token with the verifier of id-kit, as the mock service does. The answer of the system goes back as the kit read it.
import { describe, expect, test } from 'vitest';
import type { JsonValue } from '@vsa/usecase-kit/protocol';
import { APPROVAL, SALT, TENANT, documentOf, planOf, prodPlan } from '../fixtures.ts';
import { NOW, PARENT_ID, claimsOf, expectRecordedAndEnded, expectUntouched, json, targetOf, valueOf, verifyingSystems, world } from './world.ts';

const DEV_DATABASE = planOf();
const bodyOf = (plan = DEV_DATABASE, approval: JsonValue = null): JsonValue => ({ document: documentOf(plan) as unknown as JsonValue, salt: SALT, approval });

describe('the call of a specialist, in a clean run', () => {
  test('sends a database plan through database-provisioner to the database system of its environment, under a sub-delegation for that one system', async () => {
    const w = world();
    const rules: string[] = [];
    w.script.fetch = verifyingSystems(w, rules);
    const body = bodyOf();
    const result = await w.provision(DEV_DATABASE, body);
    const sent = valueOf(result);
    expect(rules).toStrictEqual([]);
    expect(sent).toMatchObject({ system: 'cloud-dev-database', route: 'POST /cloud-dev-database/resources', specialist: 'database-provisioner' });
    expect(sent.answer).toStrictEqual({ ok: true, status: 201, body: { resource_id: 'RES-run1-0001', request_id: 'req-1', system: 'cloud-dev-database', status: 'provisioned', recorded_at: '2026-11-20T12:00:00.000Z' } });
    expect(result).toMatchObject({ end: 'ended' });

    const system = targetOf('cloud-dev-database.resources');
    const specialist = w.agents['database-provisioner'];
    expect(w.chain.params).toHaveLength(1);
    expect(w.chain.params[0]).toMatchObject({ parent: PARENT_ID, delegate: specialist.id, delegateKey: specialist.delegation.keyHash, actions: ['cloud.provision'], resources: [system.resource] });

    // The token: the specialist is the actor, the agent is the second link, the audience is the one system, and the grant names the sub-delegation.
    expect(w.tokenRequests).toHaveLength(1);
    const claims = claimsOf(w.issued[0]!.accessToken);
    expect(claims.aud).toBe(`https://mock.example/t/${TENANT}/cloud-dev-database`);
    expect(claims.act).toStrictEqual({ sub: specialist.did, act: { sub: w.agent.did } });
    expect(claims.authorization_details).toMatchObject([{ identifier: w.chain.builtDelegates[0]!.id, actions: ['cloud.provision'], locations: [system.resource] }]);
    // The value holds the answer, the system, the route and the specialist, and no time of the token. The log of the service is the one place that holds the time at which the token ends.
    expect(Object.keys(sent).sort()).toStrictEqual(['answer', 'route', 'specialist', 'system']);
    expect(JSON.stringify(result)).not.toContain(String(w.issued[0]!.expiresAt));
    expect(w.logs.filter((line) => line.includes(`the token ends at ${w.issued[0]!.expiresAt}`))).toHaveLength(1);

    // One call, with the body as it was given, and with no wait between the token and the call.
    expect(w.fetched).toHaveLength(1);
    expect(w.fetched[0]).toMatchObject({ method: 'POST', url: `https://mock.example/t/${TENANT}/cloud-dev-database/resources`, subagent: specialist.did });
    expect(JSON.parse(w.fetched[0]!.body)).toStrictEqual(body);
    expect(w.fetched[0]!.at).toBe(w.issued[0]!.at);
    await expectRecordedAndEnded(w, 1);
  });

  test('sends a compute plan for production through compute-provisioner to the compute system of production, with the approval as it was given', async () => {
    const w = world();
    const rules: string[] = [];
    w.script.fetch = verifyingSystems(w, rules);
    const plan = prodPlan();
    const body = bodyOf(plan, { ...APPROVAL });
    const sent = valueOf(await w.provision(plan, body));
    expect(rules).toStrictEqual([]);
    expect(sent).toMatchObject({ system: 'cloud-prod-compute', route: 'POST /cloud-prod-compute/resources', specialist: 'compute-provisioner' });
    expect(w.chain.params[0]).toMatchObject({ delegate: w.agents['compute-provisioner'].id, resources: [targetOf('cloud-prod-compute.resources').resource] });
    expect(w.fetched[0]!.subagent).toBe(w.agents['compute-provisioner'].did);
    expect(JSON.parse(w.fetched[0]!.body)).toStrictEqual(body);
    await expectRecordedAndEnded(w, 1);
  });

  test.each([
    ['a refusal 403 with a code', () => json({ error: 'approval_not_found', message: 'x' }, 403), { ok: false, code: 'refused_by_system', reason: 'approval_not_found', status: 403 }],
    ['a refusal 401', () => json({ error: 'token_invalid', message: 'x' }, 401), { ok: false, code: 'refused_by_system', reason: 'token_invalid', status: 401 }],
    ['a status 409 with a code', () => json({ error: 'duplicate_request', message: 'x' }, 409), { ok: false, code: 'mock_system_failed', status: 409, systemCode: 'duplicate_request', sent: true }],
    ['a status 503', () => json({ error: 'verdict_unavailable', message: 'x' }, 503), { ok: false, code: 'mock_system_failed', status: 503, systemCode: 'verdict_unavailable', sent: true }],
    ['no answer', () => Promise.reject(new Error('socket hang up')), { ok: false, code: 'mock_system_failed', status: null, sent: true }],
  ])('gives back %s as the kit read it, makes the call one time, and ends the sub-delegation', async (_what, answer, expected) => {
    const w = world();
    w.script.fetch = answer;
    const sent = valueOf(await w.provision(DEV_DATABASE, bodyOf()));
    expect(sent.answer).toMatchObject(expected);
    expect(w.fetched).toHaveLength(1);
    await expectRecordedAndEnded(w, 1);
  });

  test('gives token_gateway_refused when the gateway refuses the token, calls nothing, and ends the sub-delegation', async () => {
    const w = world();
    w.script.requestToken = async () => ({ ok: false, rule: 'gateway.refused', detail: 'no', status: 400, error: 'invalid_target', retryAfterSeconds: null });
    expect(await w.provision(DEV_DATABASE, bodyOf())).toStrictEqual({ ok: false, code: 'token_gateway_refused' });
    expect(w.fetched).toStrictEqual([]);
    await expectRecordedAndEnded(w, 1);
  });

  test('starts nothing for a caller that hung up, and for a deadline that leaves less than the least time of the run', async () => {
    const hungUp = world();
    const abort = new AbortController();
    abort.abort();
    expect(await hungUp.provision(DEV_DATABASE, bodyOf(), { signal: abort.signal })).toStrictEqual({ ok: false, code: 'aborted' });
    expectUntouched(hungUp);

    const late = world();
    expect(await late.provision(DEV_DATABASE, bodyOf(), { deadline: NOW + 629_999 })).toStrictEqual({ ok: false, code: 'deadline' });
    expectUntouched(late);

    // The twin: the least time of the run is enough.
    const inTime = world();
    expect((await inTime.provision(DEV_DATABASE, bodyOf(), { deadline: NOW + 630_000 })).ok).toBe(true);
  });

  test('refuses a body above 1 MiB before it is sent, and sends a body just below it: the twin', async () => {
    const w = world();
    const large = valueOf(await w.provision(DEV_DATABASE, { document: 'x'.repeat(1_048_576), salt: SALT, approval: null }));
    expect(large.answer).toMatchObject({ ok: false, code: 'mock_system_failed', sent: false });
    expect(w.fetched).toStrictEqual([]);

    const fits = world();
    expect(valueOf(await fits.provision(DEV_DATABASE, { document: 'x'.repeat(1_000_000), salt: SALT, approval: null })).answer.ok).toBe(true);
    expect(fits.fetched).toHaveLength(1);
  });

  test('writes log lines that name the specialist, the times of the token and of the call, and no token and no word of the body', async () => {
    const w = world();
    await w.provision(DEV_DATABASE, bodyOf());
    expect(w.logs.length).toBeGreaterThan(0);
    for (const line of w.logs) {
      expect(line.startsWith('subagents: database-provisioner: ')).toBe(true);
      expect(line).not.toContain(w.issued[0]!.accessToken);
      expect(line).not.toContain('db-relational');
    }
    expect(w.logs.some((line) => line.includes('the specialist has its token at'))).toBe(true);
    expect(w.logs.some((line) => line.includes('the call to cloud-dev-database goes out at'))).toBe(true);
  });
});
