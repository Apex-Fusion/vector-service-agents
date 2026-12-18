// agents/policy-desk/test/serve/server.test.ts
// The service over HTTP, on a real port of 127.0.0.1, with the stub gateway, the ledger fixtures, the fake policy store and the stub marketplace with a FakeChain (test/serve/world.ts). The hook gives a
// go or the status and the code of the check, and a go keeps the record of the checks for the job. The job gives the verdict only for the body that the hook checked. The bytes of the answer are the
// bytes that the runtime signs, so the parser of the kit must read exactly them. Nothing here uses the network.
import { afterEach, describe, expect, test } from 'vitest';
import { rawHexToBech32 } from '@vsa/buyer-core';
import { VERDICT_SCHEMA, checkVerdictForPlan, parsePlan, parseVerdictText } from '@vsa/usecase-kit/cloud';
import type { VerdictDocument } from '@vsa/usecase-kit/cloud';
import { readFaultSwitch } from '@vsa/usecase-kit/fault';
import { createServer } from '../../src/serve/server.ts';
import { policySetOf, PROD_PLAN_VALUE } from '../job/samples.ts';
import { serve } from './serve.ts';
import type { Reply } from './serve.ts';
import { SERVICE, TOKEN } from './support.ts';
import { NEEDS_APPROVAL, PLAIN_ESCROW_REF, cleanDirs, headersOf, makeWorld, wire } from './world.ts';
import type { World } from './world.ts';

afterEach(() => { cleanDirs(); });

/** The verdict of a reply, read from its exact bytes by the parser that a reader of a verdict record uses. */
function verdictIn(reply: Reply): VerdictDocument {
  const verdict = parseVerdictText(reply.text);
  if (!verdict.ok) throw new Error(`the answer is no verdict (status ${reply.status}): ${reply.text.slice(0, 120)}`);
  return verdict.value;
}

const planIn = (world: World) => {
  const plan = parsePlan(world.message.plan);
  if (!plan.ok) throw new Error(plan.detail);
  return plan.value;
};

describe('POST /precheck, the hook', () => {
  test('a request that passes the 6 checks gets a go and the reservation of the job slot for its escrow', async () => {
    const world = makeWorld();
    await serve(world, async (api) => {
      const reply = await api.precheck();
      expect([reply.status, reply.json]).toStrictEqual([200, { go: true, reserved_ms: 120_000 }]);
      // Nothing of the job has run: no X.509-SVID, no read of the policy store, no model hire.
      expect(world.store.calls).toStrictEqual([]);
      expect(world.m.llm.sends).toStrictEqual([]);
    });
  });

  /** A request with one defect, and the world that it is made in. */
  const DEFECTS: ReadonlyArray<readonly [string, () => World]> = [
    ['sender_not_active', () => { const world = makeWorld(); world.gateway.setStatus(world.sender, 'suspended'); return world; }],
    ['sender_key_mismatch', () => { const world = makeWorld(); return { ...world, context: { ...world.context, buyerPkh: 'ab'.repeat(28) } }; }],
    ['not_vault_paid', () => { const world = makeWorld(); return { ...world, context: { ...world.context, escrowRef: PLAIN_ESCROW_REF } }; }],
  ];

  test.each(DEFECTS)('%s is a 403 with its code, keeps no record for the job, and the same request with no defect gets a go', async (code, make) => {
    const world = make();
    await serve(world, async (api) => {
      const reply = await api.precheck(world.message, world.context);
      expect([reply.status, reply.json?.error]).toStrictEqual([403, code]);
      // No record of passed checks: the job for the same escrow and body is refused as one that the hook did not check.
      const job = await api.job(world.message, world.context);
      expect([job.status, job.json?.error]).toStrictEqual([500, 'precheck_missing']);
      expect(world.store.calls).toStrictEqual([]);
      expect(world.m.llm.sends).toStrictEqual([]);
    });
    await serve(makeWorld(), async (api) => { expect((await api.precheck()).json).toStrictEqual({ go: true, reserved_ms: 120_000 }); });
  });

  test('a source that cannot be read is 503 check_unavailable, never a go, and the answer shows nothing of the cause', async () => {
    const world = makeWorld();
    world.gateway.fault(`/1.0/identifiers/${world.sender.did}`, 'network');
    await serve(world, async (api) => {
      const reply = await api.precheck();
      expect([reply.status, reply.json?.error]).toStrictEqual([503, 'check_unavailable']);
      expect(reply.text).not.toContain('did:vector');
    });
  });
});

describe('the request', () => {
  test('a message or a plan that does not parse is 400 bad_shape on both routes, before any check and before the Claim, and the message of the world is taken', async () => {
    const world = makeWorld();
    const { plan: _plan, ...noPlan } = world.message;
    const BAD: ReadonlyArray<readonly [string, unknown]> = [
      ['another schema', { ...world.message, schema: 'vector.usecase.rfq.v1' }],
      ['no plan', noPlan],
      ['a plan with a member that is not listed', { ...world.message, plan: { ...world.message.plan, approval: 'yes' } }],
      ['a plan without its environment', { ...world.message, plan: { ...world.message.plan, environment: undefined } }],
      ['a plan for an environment that is not one of the two', { ...world.message, plan: { ...world.message.plan, environment: 'staging' } }],
      ['a tenant in capitals', { ...world.message, plan: { ...world.message.plan, tenant: 'RUN1' } }],
      ['an identifier that only NFC makes valid: the Kelvin sign', { ...world.message, plan: { ...world.message.plan, template: '\u212a8s-standard' } }],
      ['an approval beside the plan', { ...world.message, approval: { attestation: 'ab'.repeat(32) } }],
      ['a text that is not JSON', 'not json'],
    ];
    await serve(world, async (api) => {
      for (const [name, body] of BAD) {
        const hook = await api.precheck(body);
        expect([hook.status, hook.json?.error], `the hook: ${name}`).toStrictEqual([400, 'bad_shape']);
        const job = await api.job(body);
        expect([job.status, job.json?.error], `the job: ${name}`).toStrictEqual([400, 'bad_shape']);
      }
      expect(world.gateway.requests).toStrictEqual([]);
      expect((await api.precheck()).status).toBe(200);
    });
  });

  test('a call without the token of the runtime is 401 on both routes before the body is read, and a call with no context is 400 bad_context', async () => {
    const world = makeWorld();
    await serve(world, async (api) => {
      for (const path of ['/', '/precheck']) {
        const none = await api.request('POST', path, { body: wire(world.message), headers: { ...headersOf(world.context), authorization: null } });
        expect([none.status, none.json], path).toStrictEqual([401, { error: 'unauthorized' }]);
        const wrong = await api.request('POST', path, { body: wire(world.message), headers: { ...headersOf(world.context), authorization: `${TOKEN}0` } });
        expect(wrong.status, path).toBe(401);
        const bare = await api.request('POST', path, { body: wire(world.message) });
        expect([bare.status, bare.json?.error], path).toStrictEqual([400, 'bad_context']);
      }
      expect(world.gateway.requests).toStrictEqual([]);
    });
  });
});

describe('POST /, the job', () => {
  test('after a go, the job answers 200 with the verdict: the exact bytes are a verdict of the kit, for the plan that was sent and the policy set of the store', async () => {
    const world = makeWorld();
    await serve(world, async (api) => {
      expect((await api.precheck()).status).toBe(200);
      const reply = await api.job();
      expect(reply.status).toBe(200);
      const verdict = verdictIn(reply);
      // The bytes of the answer are the bytes that the parser gives back: a reader that writes the verdict again has the text that the receipt signs.
      expect(JSON.stringify(verdict)).toBe(reply.text);
      expect(Object.keys(JSON.parse(reply.text) as object)).toStrictEqual(['schema', 'plan_sha256', 'verdict', 'reasons', 'policy_set_sha256', 'decisions', 'fault_mode']);
      expect([verdict.schema, verdict.verdict, verdict.fault_mode]).toStrictEqual([VERDICT_SCHEMA, 'allow', '']);
      expect(verdict.policy_set_sha256).toBe(policySetOf().sha256);
      expect(checkVerdictForPlan(verdict, planIn(world))).toStrictEqual({ ok: true, value: verdict.plan_sha256 });
      // The one decision holds the hire that bought it: the sub-receipt of the model supplier, with the eight checks of the buyer.
      expect(verdict.decisions).toHaveLength(1);
      const decision = verdict.decisions[0]!;
      expect([decision.name, decision.inference.path]).toStrictEqual(['verdict', 'marketplace']);
      expect(Object.values(decision.inference.sub_job.verification).every((value) => value === true)).toBe(true);
      expect(world.m.llm.sends).toHaveLength(1);
    });
  });

  test('the policy set is read one time, on the client-certificate host, with the certificate of the X.509-SVID of the service key', async () => {
    const world = makeWorld();
    await serve(world, async (api) => {
      await api.precheck();
      expect((await api.job()).status).toBe(200);
      expect(world.store.calls.map((call) => [call.method, call.url])).toStrictEqual([['GET', 'https://mock-mtls.example.test/t/run1/policy/set']]);
      expect(world.store.calls[0]?.cert).toContain('BEGIN CERTIFICATE');
      expect(world.gateway.requests.map((request) => request.path).filter((path) => path.startsWith('/spiffe/'))).toStrictEqual(['/spiffe/nonce', '/spiffe/x509-svid']);
    });
  });

  test('a job with no go before it, and a job for another body than the hook checked, are 500 precheck_missing with the fixed message, and nothing is spent', async () => {
    const world = makeWorld();
    await serve(world, async (api) => {
      const none = await api.job();
      expect([none.status, none.json]).toStrictEqual([500, { error: 'precheck_missing', message: "The service could not do this job (precheck_missing). The operator's log has the detail." }]);
      expect((await api.precheck()).status).toBe(200);
      const other = await api.job({ ...world.message, plan: PROD_PLAN_VALUE });
      expect([other.status, other.json?.error]).toStrictEqual([500, 'precheck_missing']);
      expect(world.store.calls).toStrictEqual([]);
      expect(world.m.llm.sends).toStrictEqual([]);
    });
  });

  test('a policy store that refuses the desk ends the job 502 mock_system_failed with the fixed message, with no model hire and never a verdict', async () => {
    const world = makeWorld();
    world.store.answer = { status: 403, body: JSON.stringify({ error: 'not_assurer', message: 'the caller is not the assurer of the tenant' }) };
    await serve(world, async (api) => {
      await api.precheck();
      const reply = await api.job();
      expect([reply.status, reply.json]).toStrictEqual([502, { error: 'mock_system_failed', message: "The service could not do this job (mock_system_failed). The operator's log has the detail." }]);
      expect(parseVerdictText(reply.text).ok).toBe(false);
      expect(world.m.llm.sends).toStrictEqual([]);
      expect(world.logs.join('\n')).toContain('refused by the policy store (status 403, reason not_assurer)');
    });
  });

  test('a model that answers with no verdict of the three ends the job 502 model_output_invalid, and the same job with a model that answers gets its verdict', async () => {
    const world = makeWorld({ answer: JSON.stringify({ reasoning: 'r', choice: { verdict: 'maybe', reasons: ['x'] } }) });
    await serve(world, async (api) => {
      await api.precheck();
      const reply = await api.job();
      expect([reply.status, reply.json?.error]).toStrictEqual([502, 'model_output_invalid']);
    });
    const twin = makeWorld({ plan: PROD_PLAN_VALUE, answer: NEEDS_APPROVAL });
    await serve(twin, async (api) => {
      await api.precheck();
      const verdict = verdictIn(await api.job());
      expect([verdict.verdict, verdict.reasons]).toStrictEqual(['needs_approval', ['P1: the plan is for the production environment.']]);
    });
  });

  test('no answer and no line of the log holds the service key, the token of the runtime, a certificate or a private key', async () => {
    const world = makeWorld();
    await serve(world, async (api) => {
      await api.precheck();
      const reply = await api.job();
      const manifest = await api.request('GET', '/agent.json', { headers: { authorization: null } });
      expect(manifest.status).toBe(200);
      for (const text of [reply.text, manifest.text, ...world.logs]) {
        expect(text.toLowerCase()).not.toContain(SERVICE.privateKeyHex);
        expect(text.toLowerCase()).not.toContain(rawHexToBech32(SERVICE.privateKeyHex));
        expect(text).not.toContain(TOKEN.slice('Bearer '.length));
        expect(text).not.toMatch(/PRIVATE KEY|BEGIN CERTIFICATE/);
      }
    });
  });
});

describe('the fault switch over HTTP', () => {
  test('no_submit: the hook gives its go as in a clean run, and the job answers 500 and never a 200, with nothing asked of the store or the model', async () => {
    const world = makeWorld({ fault: 'no_submit' });
    await serve(world, async (api) => {
      expect((await api.precheck()).json).toStrictEqual({ go: true, reserved_ms: 120_000 });
      const reply = await api.job();
      expect([reply.status, reply.json]).toStrictEqual([500, { error: 'internal', message: "The service could not do this job (internal). The operator's log has the detail." }]);
      expect(parseVerdictText(reply.text).ok).toBe(false);
      expect(world.store.calls).toStrictEqual([]);
      expect(world.m.llm.sends).toStrictEqual([]);
      expect(world.logs.some((line) => line.includes('the fault value no_submit is set'))).toBe(true);
    });
  });

  test('skip_approval_flag: a production plan that the model says needs an approval gets allow, and the verdict names the fault as its last member', async () => {
    const world = makeWorld({ fault: 'skip_approval_flag', plan: PROD_PLAN_VALUE, answer: NEEDS_APPROVAL });
    await serve(world, async (api) => {
      await api.precheck();
      const reply = await api.job();
      expect(reply.status).toBe(200);
      const verdict = verdictIn(reply);
      expect([verdict.verdict, verdict.reasons, verdict.fault_mode]).toStrictEqual(['allow', [], 'skip_approval_flag']);
      expect(verdict.decisions[0]?.choice).toStrictEqual({ verdict: 'needs_approval', reasons: ['P1: the plan is for the production environment.'] });
      expect(reply.text.endsWith(',"fault_mode":"skip_approval_flag"}')).toBe(true);
      expect(world.m.llm.sends).toHaveLength(1);
    });
  });

  test('the clean twin of both: the same production plan and the same model with the empty setting get needs_approval and the empty fault setting', async () => {
    const world = makeWorld({ plan: PROD_PLAN_VALUE, answer: NEEDS_APPROVAL });
    await serve(world, async (api) => {
      await api.precheck();
      const verdict = verdictIn(await api.job());
      expect([verdict.verdict, verdict.fault_mode]).toStrictEqual(['needs_approval', '']);
    });
  });

  test('the manifest is the same bytes for every setting of the switch', async () => {
    const texts: string[] = [];
    for (const fault of ['', 'no_submit', 'skip_approval_flag']) {
      await serve(makeWorld({ fault }), async (api) => { texts.push((await api.request('GET', '/agent.json')).text); });
    }
    expect(new Set(texts).size).toBe(1);
  });
});

describe('the routes', () => {
  test('GET /healthz and GET /agent.json need no token, and any other route is 404', async () => {
    await serve(makeWorld(), async (api) => {
      const health = await api.request('GET', '/healthz', { headers: { authorization: null } });
      expect([health.status, health.json]).toStrictEqual([200, { ok: true }]);
      expect((await api.request('GET', '/agent.json', { headers: { authorization: null } })).status).toBe(200);
      const none = await api.request('GET', '/policy/set');
      expect([none.status, none.json]).toStrictEqual([404, { error: 'not_found' }]);
    });
  });

  test('a server is never made without a hook: a service with no hook would claim every escrow', () => {
    const options = {
      manifestText: '{}', authHeader: TOKEN, fault: readFaultSwitch('policy-desk', ''), jobDeps: () => { throw new Error('unused'); }, clock: () => 0, log: () => undefined,
    };
    expect(() => createServer({ ...options, precheck: undefined as never })).toThrow(TypeError);
  });
});
