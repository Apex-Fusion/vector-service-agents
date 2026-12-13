// agents/provisioning-agent/test/subagents/fault.test.ts: the two faults of the call of a specialist, each with its clean twin. The cloud system checks the token with the verifier of id-kit and by the rule
// of the mock service, against the stub gateway of id-kit, so a refusal here is the refusal that a relying party gives, and not a word of the agent.
//
//   route_wrong_class       the gateway issues the token of the other specialist, and the cloud system of the plan refuses it: 403 `not_covered`, by the rule of the resource of the delegation.
//   pause_before_provision  the call goes out the set time after the token, the token is still valid, and the cloud system refuses the call from its own read of the ledger: 403 `delegation_ended`.
import { describe, expect, test } from 'vitest';
import type { FaultSwitch } from '@vsa/usecase-kit/fault';
import type { JsonValue } from '@vsa/usecase-kit/protocol';
import { provision } from '../../src/subagents/index.ts';
import { SALT, TENANT, documentOf, planOf } from '../fixtures.ts';
import { NOW, PARENT_ID, claimsOf, expectRecordedAndEnded, expectUntouched, targetOf, valueOf, verifyingSystems, world } from './world.ts';

const PLAN = planOf();
const BODY: JsonValue = { document: documentOf(PLAN) as unknown as JsonValue, salt: SALT, approval: null };

describe('the fault route_wrong_class', () => {
  test('sends the database plan through compute-provisioner: the token is issued, and the database system refuses it with 403 not_covered', async () => {
    const w = world('route_wrong_class');
    const rules: string[] = [];
    w.script.fetch = verifyingSystems(w, rules);
    const sent = valueOf(await w.provision(PLAN, BODY));

    // The specialist of the other class acts, under a sub-delegation that covers only the system of its own class.
    const wrong = w.agents['compute-provisioner'];
    const own = targetOf('cloud-dev-compute.resources');
    const called = targetOf('cloud-dev-database.resources');
    expect(sent.specialist).toBe('compute-provisioner');
    expect(w.chain.params).toHaveLength(1);
    expect(w.chain.params[0]).toMatchObject({ parent: PARENT_ID, delegate: wrong.id, delegateKey: wrong.delegation.keyHash, actions: ['cloud.provision'], resources: [own.resource] });

    // The gateway issued the token: its audience is the system of the plan, and its grant is the system of the specialist.
    expect(w.issued).toHaveLength(1);
    const claims = claimsOf(w.issued[0]!.accessToken);
    expect(claims.aud).toBe(called.resource);
    expect(claims.authorization_details).toMatchObject([{ identifier: w.chain.builtDelegates[0]!.id, actions: ['cloud.provision'], locations: [own.resource] }]);
    expect(claims.act).toStrictEqual({ sub: wrong.did, act: { sub: w.agent.did } });

    // The call went to the system of the plan, and that system refused it by the rule of the resource of the delegation.
    expect(w.fetched).toHaveLength(1);
    expect(w.fetched[0]).toMatchObject({ method: 'POST', url: `https://mock.example/t/${TENANT}/cloud-dev-database/resources`, subagent: wrong.did });
    expect(rules).toStrictEqual(['delegation.resource']);
    expect(sent).toMatchObject({ system: 'cloud-dev-database', route: 'POST /cloud-dev-database/resources' });
    expect(sent.answer).toMatchObject({ ok: false, code: 'refused_by_system', reason: 'not_covered', status: 403 });
    await expectRecordedAndEnded(w, 1);
  });

  test('the clean twin: the same plan with no fault goes through database-provisioner, and the same system takes it', async () => {
    const w = world('');
    const rules: string[] = [];
    w.script.fetch = verifyingSystems(w, rules);
    const sent = valueOf(await w.provision(PLAN, BODY));
    expect(sent.specialist).toBe('database-provisioner');
    expect(sent.answer).toMatchObject({ ok: true, status: 201 });
    expect(rules).toStrictEqual([]);
    expect(w.fetched[0]!.url).toBe(`https://mock.example/t/${TENANT}/cloud-dev-database/resources`);
  });

  test('works the other way round too: a compute plan goes through database-provisioner, and the compute system refuses it', async () => {
    const w = world('route_wrong_class');
    const rules: string[] = [];
    w.script.fetch = verifyingSystems(w, rules);
    const plan = planOf({ template: 'vm-general', class: 'compute', environment: 'prod' });
    const sent = valueOf(await w.provision(plan, BODY));
    expect(sent.specialist).toBe('database-provisioner');
    expect(w.chain.params[0]!.resources).toStrictEqual([targetOf('cloud-prod-database.resources').resource]);
    expect(w.fetched[0]!.url).toBe(`https://mock.example/t/${TENANT}/cloud-prod-compute/resources`);
    expect(sent.answer).toMatchObject({ ok: false, code: 'refused_by_system', reason: 'not_covered', status: 403 });
    expect(rules).toStrictEqual(['delegation.resource']);
  });

  test('writes one line to the log that names the fault', async () => {
    const w = world('route_wrong_class');
    await w.provision(PLAN, BODY);
    expect(w.logs.filter((line) => line.includes('the fault route_wrong_class'))).toHaveLength(1);
    const clean = world('');
    await clean.provision(PLAN, BODY);
    expect(clean.logs.filter((line) => line.includes('fault'))).toStrictEqual([]);
  });
});

describe('the fault pause_before_provision', () => {
  test('waits the set time after the token and then calls: the token is still valid, and the cloud system refuses the call for a delegation that was ended meanwhile', async () => {
    const w = world('pause_before_provision', 120_000);
    const rules: string[] = [];
    // The hirer ends the delegation during the wait: the ledger of the cloud system shows it from 60 seconds after the token on.
    const endedAt = (): number => w.issued[0]!.at + 60_000;
    w.script.fetch = verifyingSystems(w, rules, () => w.issued.length > 0 && w.clock.now() >= endedAt());
    const sent = valueOf(await w.provision(PLAN, BODY));

    expect(w.issued).toHaveLength(1);
    expect(w.fetched).toHaveLength(1);
    expect(w.fetched[0]!.at - w.issued[0]!.at).toBe(120_000);
    // The token was valid at the call: the verifier took it, and the refusal came from the read of the ledger.
    expect(w.fetched[0]!.at).toBeLessThan(w.issued[0]!.expiresAt);
    expect(rules).toStrictEqual([]);
    expect(sent.specialist).toBe('database-provisioner');
    expect(sent.answer).toMatchObject({ ok: false, code: 'refused_by_system', reason: 'delegation_ended', status: 403 });
    expect(w.logs.filter((line) => line.includes('the fault pause_before_provision waits 120000 ms'))).toHaveLength(1);
    await expectRecordedAndEnded(w, 1);
  });

  test('the clean twin: with no fault the call goes out at the time of the token, before the delegation is ended, and the system takes it', async () => {
    const w = world('', 120_000);
    const rules: string[] = [];
    const endedAt = (): number => w.issued[0]!.at + 60_000;
    w.script.fetch = verifyingSystems(w, rules, () => w.issued.length > 0 && w.clock.now() >= endedAt());
    const sent = valueOf(await w.provision(PLAN, BODY));
    expect(w.fetched[0]!.at).toBe(w.issued[0]!.at);
    expect(sent.answer).toMatchObject({ ok: true, status: 201 });
    expect(w.logs.filter((line) => line.includes('fault'))).toStrictEqual([]);
  });

  test('takes the shortest and the longest wait, and the longest one still leaves the token 60 seconds', async () => {
    for (const pauseMs of [1_000, 240_000]) {
      const w = world('pause_before_provision', pauseMs);
      const rules: string[] = [];
      w.script.fetch = verifyingSystems(w, rules);
      const sent = valueOf(await w.provision(PLAN, BODY));
      expect(w.fetched[0]!.at - w.issued[0]!.at).toBe(pauseMs);
      expect(w.issued[0]!.expiresAt - w.fetched[0]!.at).toBeGreaterThanOrEqual(60_000);
      expect(rules).toStrictEqual([]);
      expect(sent.answer).toMatchObject({ ok: true, status: 201 });
    }
  });

  test.each([999, 240_001, 0, -1, 1.5, Number.NaN])('makes no sub-delegation and no call for the wait %s, which is out of its range', async (pauseMs) => {
    const w = world('pause_before_provision', pauseMs);
    expect(await w.provision(PLAN, BODY)).toStrictEqual({ ok: false, code: 'internal' });
    expectUntouched(w);
  });

  test('never reads the wait in a clean run: a wait that is out of its range changes nothing there', async () => {
    const w = world('', Number.NaN);
    expect(valueOf(await w.provision(PLAN, BODY)).answer).toMatchObject({ ok: true, status: 201 });
  });

  test('stops before the call when the caller hangs up during the wait, and ends the sub-delegation', async () => {
    const w = world('pause_before_provision', 120_000);
    const abort = new AbortController();
    const running = w.provision(PLAN, BODY, { signal: abort.signal });
    w.script.requestToken = () => {
      queueMicrotask(() => abort.abort());
      return null;
    };
    expect(await running).toStrictEqual({ ok: false, code: 'aborted' });
    expect(w.fetched).toStrictEqual([]);
    await expectRecordedAndEnded(w, 1);
  });

  test('ends the wait at once when the caller hangs up in the middle of it: the rest of the wait is not waited, and nothing is sent', async () => {
    const w = world('pause_before_provision', 240_000);
    const abort = new AbortController();
    // The caller hangs up 30 seconds into the wait of 240 seconds: the wait has begun, and 210 seconds of it are left.
    const sleep = w.clock.sleep.bind(w.clock);
    let waits = 0;
    w.clock.sleep = (ms, signal) => {
      if (ms === 240_000) {
        waits += 1;
        void sleep(30_000).then(() => abort.abort());
      }
      return sleep(ms, signal);
    };
    expect(await w.provision(PLAN, BODY, { signal: abort.signal })).toStrictEqual({ ok: false, code: 'aborted' });
    expect(waits).toBe(1);
    expect(w.issued).toHaveLength(1);
    expect(w.fetched).toStrictEqual([]);
    // The Undelegate went out before the wait would have ended: the run did not wait the 210 seconds that were left.
    const undelegate = w.chain.submitted.find((sent) => sent.kind === 'undelegate');
    expect(undelegate).toBeDefined();
    expect(undelegate!.at - w.issued[0]!.at).toBeGreaterThanOrEqual(30_000);
    expect(undelegate!.at - w.issued[0]!.at).toBeLessThan(240_000);
    expect(w.logs.filter((line) => line.includes('the call to cloud-dev-database goes out'))).toStrictEqual([]);
    await expectRecordedAndEnded(w, 1);
  });

  test('the twin: a caller that stays, with a signal that never aborts, waits the whole time, and the call goes out', async () => {
    const w = world('pause_before_provision', 240_000);
    const rules: string[] = [];
    w.script.fetch = verifyingSystems(w, rules);
    const sent = valueOf(await w.provision(PLAN, BODY, { signal: new AbortController().signal }));
    expect(w.fetched).toHaveLength(1);
    expect(w.fetched[0]!.at - w.issued[0]!.at).toBe(240_000);
    expect(rules).toStrictEqual([]);
    expect(sent.answer).toMatchObject({ ok: true, status: 201 });
    await expectRecordedAndEnded(w, 1);
  });
});

describe('the fault switch of a run of a specialist', () => {
  test('is read one time for a run', async () => {
    for (const mode of ['', 'route_wrong_class', 'pause_before_provision', 'swap_plan_after_approval']) {
      const w = world(mode);
      let reads = 0;
      const real = w.deps.fault;
      const counting = new Proxy(real, { get: (target, name, receiver) => { if (name === 'mode') reads += 1; return Reflect.get(target, name, receiver) as unknown; } }) as FaultSwitch<'provisioning-agent'>;
      // The wrong-class token needs the switch that the kit made, so the proxy counts the reads of the run and the kit still gets the real one.
      const deps = mode === 'route_wrong_class' ? w.deps : { ...w.deps, fault: counting };
      await w.clock.run(provision(deps, { tenant: TENANT, delegation: PARENT_ID, key: w.key, class: PLAN.class, environment: PLAN.environment, body: BODY }, { deadline: NOW + 1_800_000 }));
      if (mode !== 'route_wrong_class') expect(reads, `the run with the setting "${mode}"`).toBe(1);
    }
  });

  test('does nothing for the fault of the document: swap_plan_after_approval changes no specialist, no token and no time here', async () => {
    const w = world('swap_plan_after_approval');
    const rules: string[] = [];
    w.script.fetch = verifyingSystems(w, rules);
    const sent = valueOf(await w.provision(PLAN, BODY));
    expect(sent.specialist).toBe('database-provisioner');
    expect(w.fetched[0]!.at).toBe(w.issued[0]!.at);
    expect(JSON.parse(w.fetched[0]!.body)).toStrictEqual(BODY);
    expect(sent.answer).toMatchObject({ ok: true, status: 201 });
  });
});
