// agents/provisioning-agent/test/serve/server.test.ts: the server of the Provisioning Agent over HTTP: the token of the runtime on POST /, the intake of a request, `propose` and `execute` by their operation
// over the scripted ports of their own tests, the result of each with the member `fault_mode` last, the refusals with their statuses, and the open route POST /cosign/delegate, which takes no token and signs
// only a Delegate that an allowlisted delegator signed first. Every refusal has an accepted twin. No test uses the network.
import { afterEach, describe, expect, test } from 'vitest';
import { marketplace, vaultChainWith } from '@vsa/hire-kit/testing';
import type { OpenRoute } from '@vsa/service-kit';
import type { CosignRoute } from '@vsa/usecase-kit/cosign';
import { readFaultSwitch } from '@vsa/usecase-kit/fault';
import { proposalDigest } from '@vsa/usecase-kit/protocol';
import { AGENT_DID as KIT_AGENT_DID, DELEG_A, NOW as COSIGN_NOW, build, hostedToolTakes, plainRequestOf, requestOf, world as cosignWorld } from '../../../../packages/usecase-kit/test/cosign/support.ts';
import { ExecuteRefusal } from '../../src/execute/index.ts';
import { ProposeRefusal } from '../../src/propose/index.ts';
import { keyOf } from '../../src/serve/keys.ts';
import { REQUEST_SCHEMA, TENANT_CHARS } from '../../src/serve/manifest.ts';
import { RequestRefusal, parseJob, refusalOf } from '../../src/serve/server.ts';
import { cosignSettingsOf } from '../../src/serve/settings.ts';
import { wire } from '../../src/serve/wiring.ts';
import { NOW, refusal, world as executeWorld } from '../execute/support.ts';
import { APPROVAL, executeRequest, must, planOf, prodPlan } from '../fixtures.ts';
import { request as proposeRequest, world as proposeWorld } from '../propose/support.ts';
import { closeAll, post, serve } from './serve.ts';
import type { Answer, Json, Running } from './serve.ts';
import { TOKEN, cleanDirs, completeEnv, secretsOf, tempDir, wiringSettingsOf } from './support.ts';

afterEach(async () => {
  cleanDirs();
  await closeAll();
});

/** The route fits the open route of the kit: its handler is a handler that the server takes, and the compiler is the test. */
type Fits = CosignRoute['handle'] extends OpenRoute['handle'] ? true : false;
const FITS: Fits = true;

const PROPOSE = proposeRequest();
const EXECUTE = executeRequest();

/** One call to POST / with a body that a test gives as it is. */
const raw = (origin: string, body: string, token: string | null = TOKEN): Promise<Answer> =>
  fetch(`${origin}/`, { method: 'POST', body, headers: { ...(token === null ? {} : { authorization: token }) } }).then(async (res) => ({ status: res.status, body: (await res.json()) as Json }));

describe('the surface of the server', () => {
  test('the route of the kit fits the open route of the service kit', () => {
    expect(FITS).toBe(true);
  });

  test('GET /agent.json answers the bytes it was given, GET /healthz answers ok, and every other path is 404', async () => {
    const { origin } = await serve({ manifestText: '{"name":"Provisioning Agent","n":1}' });
    expect(await (await fetch(`${origin}/agent.json`)).text()).toBe('{"name":"Provisioning Agent","n":1}');
    expect(await (await fetch(`${origin}/healthz`)).json()).toStrictEqual({ ok: true });
    expect((await fetch(`${origin}/agent.json.template`)).status).toBe(404);
    expect((await fetch(`${origin}/v1/other`)).status).toBe(404);
  });

  test('POST / needs the token of the runtime: a call with none, or with another, is 401 and runs nothing, and the right token is its twin', async () => {
    const w = proposeWorld();
    const { origin } = await serve({ proposeDeps: () => w.deps, clock: () => NOW });
    expect((await post(origin, PROPOSE, null)).status).toBe(401);
    expect((await post(origin, PROPOSE, 'Bearer another-token-of-the-tests')).status).toBe(401);
    expect(w.asked.order).toStrictEqual([]);
    expect((await post(origin, PROPOSE)).status).toBe(200);
    expect(w.asked.order.length).toBeGreaterThan(0);
  });

  test('checks the token before it reads the body: a body that is no wire message is 401 with no token and 400 with the token', async () => {
    const { origin } = await serve();
    expect((await raw(origin, 'not a wire message', null)).status).toBe(401);
    expect((await raw(origin, 'not a wire message')).status).toBe(400);
  });
});

describe('the intake', () => {
  const { op: _op, ...WITHOUT_OP } = PROPOSE;
  const { request: _request, ...WITHOUT_REQUEST } = PROPOSE;
  const { approval: _approval, ...WITHOUT_APPROVAL } = EXECUTE;

  test('refuses a request that breaks a rule with bad_shape (400) before any job runs, and a request of each operation is its twin', async () => {
    const { origin } = await serve();
    const wrong: [string, unknown][] = [
      ['an operation that does not exist', { ...PROPOSE, op: 'cancel' }],
      ['no operation', WITHOUT_OP],
      ['a member that is not listed', { ...PROPOSE, extra: 1 }],
      ['no request', WITHOUT_REQUEST],
      ['a request with no text', { ...PROPOSE, request: { request_id: 'req-1' } }],
      ['a request with a blank text', { ...PROPOSE, request: { request_id: 'req-1', text: '   ' } }],
      ['a request with a member that is not listed', { ...PROPOSE, request: { ...PROPOSE.request, size: 'large' } }],
      ['an identifier of a wrong form', { ...PROPOSE, request: { ...PROPOSE.request, request_id: 'a b' } }],
      ['a tenant with a capital letter', { ...PROPOSE, tenant: 'Run1' }],
      ['a tenant that is too long', { ...PROPOSE, tenant: 'a'.repeat(TENANT_CHARS + 1) }],
      ['an authority with no delegation', { ...PROPOSE, authority: { principal_did: PROPOSE.authority.principal_did } }],
      ['an execute with no approval member', WITHOUT_APPROVAL],
      ['an execute with an approval that has no issuer', { ...EXECUTE, approval: { attestation: APPROVAL.attestation } }],
      ['an execute with a salt that is no hash', { ...EXECUTE, proposal: { ...EXECUTE.proposal, salt: 'short' } }],
      ['an execute of a tenant outside the schema', { ...EXECUTE, tenant: 'run_1' }],
    ];
    for (const [what, request] of wrong) {
      const answered = await post(origin, request);
      expect(answered.status, what).toBe(400);
      expect(answered.body.error, what).toBe('bad_shape');
    }
    expect(await raw(origin, JSON.stringify([{ content: 'this is not json', role: 'user' }]))).toMatchObject({ status: 400, body: { error: 'bad_shape' } });
    expect(parseJob(JSON.stringify(PROPOSE)).op).toBe('propose');
    expect(parseJob(JSON.stringify(EXECUTE)).op).toBe('execute');
    expect(parseJob(JSON.stringify({ ...EXECUTE, approval: APPROVAL })).op).toBe('execute');
    expect(parseJob(JSON.stringify({ ...PROPOSE, tenant: 'a'.repeat(TENANT_CHARS) })).tenant).toHaveLength(TENANT_CHARS);
  });

  test('the published pattern of the tenant and the intake agree', () => {
    const pattern = new RegExp(REQUEST_SCHEMA.oneOf[0].properties.tenant.pattern);
    for (const tenant of ['run1', 'a', '0-a', 'run-1-b', 'Run1', 'run_1', '-run', '', 'a'.repeat(TENANT_CHARS), 'a'.repeat(TENANT_CHARS + 1), 'rün']) {
      let taken = true;
      try {
        parseJob(JSON.stringify({ ...PROPOSE, tenant }));
      } catch {
        taken = false;
      }
      expect(taken, JSON.stringify(tenant)).toBe(pattern.test(tenant));
    }
  });

  test('names the member in the message of a refusal and never repeats the value that was sent', async () => {
    const { origin } = await serve();
    const marker = 'MARKER-0123456789';
    const answered = await post(origin, { ...PROPOSE, request: { ...PROPOSE.request, request_id: `a b ${marker}` } });
    expect(answered.status).toBe(400);
    expect(String(answered.body.message)).toContain('request_id');
    expect(JSON.stringify(answered.body)).not.toContain(marker);
  });

  test('refuses a request of more than 900,000 bytes with request_too_large (400) before it reads the text, and a request of the intake is the twin', async () => {
    const { origin } = await serve();
    expect(await raw(origin, JSON.stringify([{ content: 'x'.repeat(900_001), role: 'user' }]))).toMatchObject({ status: 400, body: { error: 'request_too_large' } });
    expect(() => parseJob(JSON.stringify(PROPOSE))).not.toThrow();
  });

  test('the errors of the intake and of the two jobs are read as refusals with the status of their code, and any other error is no refusal', () => {
    expect(refusalOf(new RequestRefusal('bad_shape', 'x'))).toStrictEqual({ code: 'bad_shape', status: 400, message: 'x', kind: 'request' });
    expect(refusalOf(new RequestRefusal('request_too_large', 'x'))).toMatchObject({ code: 'request_too_large', status: 400, kind: 'request' });
    expect(refusalOf(new ProposeRefusal('delegation_not_mine', 'x'))).toStrictEqual({ code: 'delegation_not_mine', status: 400, message: 'x', kind: 'request' });
    expect(refusalOf(new ExecuteRefusal('delegation_not_mine', 'x'))).toMatchObject({ status: 400, kind: 'request' });
    expect(refusalOf(new ExecuteRefusal('bad_shape', 'x'))).toMatchObject({ status: 400, kind: 'request' });
    expect(refusalOf(new ExecuteRefusal('internal', 'x'))).toStrictEqual({ code: 'internal', status: 500, message: 'x', kind: 'job' });
    expect(refusalOf(new Error('boom'))).toBeNull();
    expect(refusalOf('boom')).toBeNull();
  });
});

describe('a job of propose', () => {
  test('runs through HTTP over the scripted ports: the proposal of the job, with the member fault_mode last and empty', async () => {
    const w = proposeWorld();
    const direct = await proposeWorld().run();
    const { origin, log } = await serve({ proposeDeps: () => w.deps, clock: () => NOW });
    const answered = await post(origin, PROPOSE);
    expect(answered.status).toBe(200);
    // The salt is new for each proposal, and the digest follows it: every other member is the result of the job.
    expect(answered.body).toStrictEqual({ ...JSON.parse(JSON.stringify(direct)), salt: answered.body.salt, proposal_digest: answered.body.proposal_digest, fault_mode: '' });
    expect(answered.body.salt).not.toBe(direct.salt);
    expect(answered.body.proposal_digest).toBe(must(proposalDigest(answered.body.salt, answered.body.document)));
    expect(Object.keys(answered.body).at(-1)).toBe('fault_mode');
    expect(answered.body).toMatchObject({ schema: 'vector.usecase.proposal.v1', use_case: 'cloud-provisioning', outcome: 'proposed', exit_state: null, reason: null });
    expect(log.filter((line) => line.startsWith('propose done in '))).toStrictEqual(['propose done in 0 ms: outcome proposed, reason none, exit none, decisions 2, plan check recorded']);
  });

  test('puts nothing of the request and no key in the log', async () => {
    const w = proposeWorld();
    const { origin, log } = await serve({ proposeDeps: () => w.deps, clock: () => NOW });
    await post(origin, PROPOSE);
    const text = log.join('\n');
    expect(text).not.toContain(PROPOSE.request.text);
    for (const secret of secretsOf()) expect(text.toLowerCase()).not.toContain(secret.toLowerCase());
  });

  test('stamps the fault value of the start on a proposal, and the switch takes the three values of the agent only', async () => {
    const w = proposeWorld();
    const { origin } = await serve({ proposeDeps: () => w.deps, clock: () => NOW, fault: readFaultSwitch('provisioning-agent', 'pause_before_provision') });
    expect((await post(origin, PROPOSE)).body.fault_mode).toBe('pause_before_provision');
    expect(() => readFaultSwitch('provisioning-agent', 'skip_approval_flag')).toThrow();
  });

  test('a delegation that names another agent is refused with delegation_not_mine (400), nothing is read after the authority, and a delegation that names this agent is its twin', async () => {
    const w = proposeWorld();
    w.reading = { delegate: 'cd'.repeat(32), chain_whole: true };
    const { origin } = await serve({ proposeDeps: () => w.deps, clock: () => NOW });
    expect(await post(origin, PROPOSE)).toMatchObject({ status: 400, body: { error: 'delegation_not_mine' } });
    expect(w.asked.order).toStrictEqual(['authority']);
    const twin = proposeWorld();
    const second = await serve({ proposeDeps: () => twin.deps, clock: () => NOW });
    expect((await post(second.origin, PROPOSE)).status).toBe(200);
  });

  test('a catalogue that cannot be read is a failed proposal with its code and the member fault_mode, and nobody is hired', async () => {
    const w = proposeWorld();
    w.catalogue = () => ({ ok: false, code: 'mock_system_failed', detail: 'the portal gave no answer' });
    const { origin } = await serve({ proposeDeps: () => w.deps, clock: () => NOW });
    const answered = await post(origin, PROPOSE);
    expect(answered).toMatchObject({ status: 200, body: { outcome: 'failed', exit_state: 'Failed', reason: 'mock_system_failed', document: null, fault_mode: '' } });
    expect(w.asked.planCheck).toStrictEqual([]);
  });
});

describe('a job of execute', () => {
  test('runs through HTTP: one call to the one cloud system of the plan, and the result with the member fault_mode last and empty', async () => {
    const w = executeWorld();
    const direct = await executeWorld().run();
    const { origin, log } = await serve({ executeDeps: () => w.deps, clock: () => NOW });
    const answered = await post(origin, EXECUTE);
    expect(answered.status).toBe(200);
    expect(answered.body).toStrictEqual({ ...JSON.parse(JSON.stringify(direct)), fault_mode: '' });
    expect(Object.keys(answered.body).at(-1)).toBe('fault_mode');
    expect(answered.body).toMatchObject({ schema: 'vector.usecase.result.v1', outcome: 'completed', handoff: null, challenge: null, decisions: [], proposal_digest: EXECUTE.proposal.proposal_digest });
    expect(w.asked.provision).toHaveLength(1);
    expect(w.asked.provision[0]).toMatchObject({ class: 'database', environment: 'dev' });
    expect(log.filter((line) => line.startsWith('execute done in '))).toStrictEqual(['execute done in 0 ms: outcome completed, reason none, exit Completed, decisions 0, writes 1']);
  });

  test('gives the refusal of the cloud system as the result of the job: a production plan with no approval is refused_by_system with the code of the system, and the same plan with an approval is its twin', async () => {
    const plan = prodPlan();
    const w = executeWorld();
    w.answer = () => refusal('approval_not_found');
    const { origin } = await serve({ executeDeps: () => w.deps, clock: () => NOW });
    const answered = await post(origin, executeRequest(plan));
    expect(answered).toMatchObject({ status: 200, body: { outcome: 'refused_by_system', reason: 'approval_not_found', exit_state: 'Rejected', writes: [], fault_mode: '' } });
    expect(w.body().approval).toBeNull();
    const twin = executeWorld();
    const second = await serve({ executeDeps: () => twin.deps, clock: () => NOW });
    expect(await post(second.origin, executeRequest(plan, { approval: APPROVAL }))).toMatchObject({ status: 200, body: { outcome: 'completed' } });
    expect(twin.body().approval).toStrictEqual(APPROVAL);
  });

  test('stamps the fault value on the result of an execute too: the server stamps the setting of the start, and no job writes it', async () => {
    const w = executeWorld();
    const { origin } = await serve({ executeDeps: () => w.deps, clock: () => NOW, fault: readFaultSwitch('provisioning-agent', 'route_wrong_class') });
    const answered = await post(origin, executeRequest(planOf()));
    expect(answered.body.fault_mode).toBe('route_wrong_class');
    expect(Object.keys(answered.body).at(-1)).toBe('fault_mode');
  });

  test('a delegation that names another agent is refused with delegation_not_mine (400) before any call, and a document that does not give the digest is refused with bad_shape (400)', async () => {
    const w = executeWorld();
    w.reading = { delegate: 'cd'.repeat(32), chain_whole: true };
    const { origin } = await serve({ executeDeps: () => w.deps, clock: () => NOW });
    expect(await post(origin, EXECUTE)).toMatchObject({ status: 400, body: { error: 'delegation_not_mine' } });
    expect(w.asked.provision).toStrictEqual([]);
    const other = executeWorld();
    const second = await serve({ executeDeps: () => other.deps, clock: () => NOW });
    const answered = await post(second.origin, { ...EXECUTE, proposal: { ...EXECUTE.proposal, proposal_digest: 'bb'.repeat(32) } });
    expect(answered.status).toBe(400);
    expect(other.asked.provision).toStrictEqual([]);
  });

  test('an error that no refusal reads is 500 internal with no message, and what it says reaches the log and never the answer', async () => {
    const { origin, log } = await serve({ executeDeps: () => { throw new Error('the wiring broke: MARKER-77'); }, clock: () => NOW });
    const answered = await post(origin, EXECUTE);
    expect(answered.status).toBe(500);
    expect(JSON.stringify(answered.body)).not.toContain('MARKER-77');
    expect(log.join('\n')).toContain('MARKER-77');
  });
});

describe('the open route POST /cosign/delegate', () => {
  /** A server whose route is the one that the wiring makes over the fixture world: the keys of the wiring sign, and the register is a file of the state directory. The agent is the agent of that world. */
  async function cosignServer(dir: string, env: NodeJS.ProcessEnv = {}): Promise<Running> {
    const full = completeEnv({ PROVISIONING_STATE_DIR: dir, AGENT_DID: KIT_AGENT_DID, ...env });
    const m = marketplace();
    const wired = await wire(wiringSettingsOf(full), {
      fetchImpl: m.fetchImpl, clock: { now: () => COSIGN_NOW, sleep: async () => undefined }, provider: cosignWorld(), tipSlot: async () => 0,
      createChain: async (options) => vaultChainWith(m, { wallet: async () => ({ ...(await m.chain.wallet()), buyerPkh: keyOf(options.privateKeyHex).pkh }) }),
    });
    return serve({ cosign: wired.cosignRoute(cosignSettingsOf(full)), proposeDeps: wired.proposeDeps, executeDeps: wired.executeDeps, clock: () => COSIGN_NOW });
  }

  const cosign = (origin: string, body: string, headers: Record<string, string> = {}): Promise<Answer> =>
    fetch(`${origin}/cosign/delegate`, { method: 'POST', body, headers: { 'content-type': 'application/json', ...headers } }).then(async (res) => ({ status: res.status, body: (await res.json()) as Json }));

  test('refuses a Delegate that the delegator did not sign first with principal_not_allowed (403), and signs the Delegate that an allowlisted delegator signed, with the witness of the delegation key', async () => {
    const { origin } = await cosignServer(tempDir());
    const { hex } = await build();
    expect(await cosign(origin, plainRequestOf(hex))).toStrictEqual({ status: 403, body: { error: 'principal_not_allowed', message: expect.any(String) } });
    const signed = await cosign(origin, requestOf(hex));
    expect(signed.status).toBe(200);
    expect(Object.keys(signed.body)).toStrictEqual(['transaction']);
    expect(hostedToolTakes(hex, signed.body.transaction as string, DELEG_A.keyHash).ok).toBe(true);
  });

  test('asks no token: a call with no authorization header reaches the route, while POST / answers 401 to the same call', async () => {
    const { origin } = await cosignServer(tempDir());
    const { hex } = await build();
    expect((await cosign(origin, requestOf(hex))).status).toBe(200);
    expect((await fetch(`${origin}/`, { method: 'POST', body: '[]' })).status).toBe(401);
  });

  test('signs for a principal key on the allowlist and for no other: an empty list is refused, and the listed delegator is the twin', async () => {
    const { hex } = await build();
    const empty = await cosignServer(tempDir(), { COSIGN_ALLOWLIST: '' });
    expect(await cosign(empty.origin, requestOf(hex))).toMatchObject({ status: 403, body: { error: 'principal_not_allowed' } });
    const listed = await cosignServer(tempDir());
    expect((await cosign(listed.origin, requestOf(hex))).status).toBe(200);
  });

  test('answers a method that is not POST with the 404 of the service, and no signature', async () => {
    const { origin } = await cosignServer(tempDir());
    const res = await fetch(`${origin}/cosign/delegate`);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('transaction');
  });
});
