// services/mock-systems/test/verdict-wiring.test.ts
// The real wiring of the verdict check of a cloud call (src/wiring.ts). The service runs the check of a work record of the use-case kit on the ledger and the gateway that it has, and then
// reads the verdict document and compares it with the plan. These tests use the escrow fixtures of packages/buyer-core and the stub gateway of @vsa/id-kit: the Policy Desk signs the receipt
// of a plan check, the escrow of that job holds the hash of the signed receipt, and the real check reads it (test/support/verdict-record.ts). No test touches a network.
// The question of these tests: does a cloud system ever make a resource for a verdict record that is wrong, and does it ever answer anything but 503 when the check cannot read its sources?
// Each refusal has the call that is accepted beside it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CALL_TIMEOUT_MS } from '@vsa/usecase-kit/access';
import { INDEXER_URL } from '../../../packages/buyer-core/src/vendored/mcp/marketplace-constants.ts';
import { CheckUnavailableError, WORK_RECORD_READ_BUDGET_MS, WORK_RECORD_RULES } from '@vsa/usecase-kit/checks';
import { CLOUD_CHECKS_TIMEOUT_MS } from '../src/app.ts';
import { KOIOS_DEFAULT } from '../src/config.ts';
import type { Outcome, VerdictCode } from '../src/errors.ts';
import { LEDGER_BUDGET_MS } from '../src/ledger.ts';
import { OPA_TIMEOUT_MS } from '../src/opa.ts';
import { NO_VERDICT_CHECK, startService } from '../src/start.ts';
import { decideVerdict } from '../src/verdict.ts';
import type { VerdictFinding, VerdictInput } from '../src/verdict.ts';
import { APPROVAL_READ_BUDGET_MS, VERDICT_READ_BUDGET_MS, wireVerdictCheck } from '../src/wiring.ts';
import type { VerdictSources } from '../src/wiring.ts';
import { freePort, listening, send as sendTo } from './support/net.ts';
import { WITH_ASSURER, callWithToken, cloudBody, cloudPlan, delegateTo, resourcesOf, scenario } from './support/scenario.ts';
import type { CloudBody, Scenario } from './support/scenario.ts';
import { AUTHENTICATION, TRANSACTION, VERDICT_ESCROW_REF, VERDICT_KOIOS, VERDICT_POLICY_SET, VerdictLedger, policyDesk, verdictText } from './support/verdict-record.ts';
import type { SentRecord } from './support/verdict-record.ts';
import { ASSURER_ORG, INSURER_ORG, OPERATOR_TOKEN, PUBLIC_BASE, SUPPLIER_ORG, T0, World, resourceOf, serviceEnvironment } from './support/world.ts';

const TENANT = 'run1';
const DEV = 'cloud-dev-compute';
const ROUTE = `/${DEV}/resources`;
const INDEXER = 'https://indexer.example.test';
/** An https address on the loopback interface at a port where nothing listens: the start must not need it, and a read of it fails at once. */
const nobody = async (): Promise<string> => `https://127.0.0.1:${await freePort()}`;

const refused = (reply: { status: number; json: Record<string, unknown> | null; text: string }, status: number, code: string) => {
  expect([reply.status, reply.json?.error], reply.text).toEqual([status, code]);
};
const lastRule = (s: Scenario): unknown => s.harness.logged().at(-1)?.rule;
const record = (sent: SentRecord): Record<string, unknown> => ({ ...sent });

/**
 * A tenant with an assurer, a specialist with a delegation for the development address, and the Policy Desk of the assurer, which answered `verdict` for the plan of the body and was paid
 * through an escrow that the hirer settled. The service runs the real verdict check on the ledger of that escrow. `use` puts another escrow in its place and gives the body with its record.
 */
async function setup(verdict: 'allow' | 'needs_approval' | 'deny' = 'allow') {
  const holder: { ledger?: VerdictLedger } = {};
  const s = await scenario(TENANT, { organisations: WITH_ASSURER }, { verdictLedger: () => holder.ledger!.env() });
  const agent = delegateTo(s, 'provisioning', [['cloud.provision', DEV]]);
  const compute = delegateTo(s, 'compute-provisioner', [['cloud.provision', DEV]], { parent: agent.agent, parentDelegation: agent.delegation });
  const desk = policyDesk(s.world);
  const plan = cloudPlan(TENANT);
  const ledger = new VerdictLedger(desk, verdictText(plan, verdict));
  holder.ledger = ledger;
  const body = (sent: SentRecord = ledger.record): CloudBody => cloudBody(TENANT, {}, null, record(sent));
  const use = (other: VerdictLedger): CloudBody => { holder.ledger = other; return body(other.record); };
  const send = (sent: CloudBody) => callWithToken(s, compute, DEV, 'POST', ROUTE, sent);
  return { s, desk, plan, ledger, body, use, send };
}
type Setup = Awaited<ReturnType<typeof setup>>;

describe('the real verdict check on the whole route', () => {
  it('makes the resource of a plan with a real verdict record of a settled escrow: the check reads the escrow, the receipt and the agent, and the resource names what it found', async () => {
    const { s, desk, ledger, body, send } = await setup();
    const reply = await send(body());
    expect(reply.status, reply.text).toBe(201);
    expect(reply.json).toMatchObject({ resource_id: 'RES-run1-0001', system: DEV, status: 'provisioned' });
    expect(s.harness.logged().at(-1)).toMatchObject({ route: `POST ${ROUTE}`, decision: 'allowed', status: 201 });
    expect((await resourcesOf(s)).map((resource) => resource.verdict)).toEqual([{ escrow_ref: VERDICT_ESCROW_REF, assurer_did: desk.agent.did, verdict: 'allow', policy_set_sha256: VERDICT_POLICY_SET }]);
    // The escrow was settled, so no output of it is live: the hash of the receipt is read from the output that the marketplace indexer lists.
    expect(ledger.calls.some((url) => !url.startsWith(`${VERDICT_KOIOS}/`) && url.includes('/escrows?buyer='))).toBe(true);
    expect(s.harness.verdictFaults).toEqual([]);
  });
  it('takes the record of an escrow that is still Submitted: the hash is on a live output, and the marketplace indexer is not asked', async () => {
    const { ledger, body, send } = await setup();
    ledger.state = 'submitted';
    ledger.indexerDown = true;
    const reply = await send(body());
    expect(reply.status, reply.text).toBe(201);
    expect(ledger.calls.every((url) => url.startsWith(`${VERDICT_KOIOS}/`))).toBe(true);
  });

  interface Wrong {
    /** The rule of src/wiring.ts that refuses: the words of the refusal begin with it. */
    readonly rule: string;
    readonly code: VerdictCode;
    readonly what: string;
    /** Makes the record or the world wrong in this one way, and gives the body of the call. */
    readonly make: (world: Setup) => CloudBody;
    /** Puts the world right again, for the twin. */
    readonly mend?: (world: Setup) => void;
  }
  const withoutModel = (receipt: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(receipt).filter(([name]) => name !== 'model'));
  const wrong: readonly Wrong[] = [
    { rule: 'record_form', code: 'verdict_invalid', what: 'the receipt has no model', make: (w) => w.body({ ...w.ledger.record, receipt: withoutModel(w.ledger.record.receipt) }) },
    { rule: 'signature', code: 'verdict_invalid', what: 'the signature is of another receipt', make: (w) => w.body({ ...w.ledger.record, receipt: { ...w.ledger.record.receipt, prompt_tokens: 121 } }) },
    {
      rule: 'key_listed', code: 'verdict_invalid', what: 'the record of the agent does not list the key for transactions',
      make: (w) => { w.s.world.gateway.setPurposes(w.desk.agent, w.desk.key, AUTHENTICATION); return w.body(); },
      mend: (w) => { w.s.world.gateway.setPurposes(w.desk.agent, w.desk.key, TRANSACTION); },
    },
    {
      rule: 'agent_active', code: 'verdict_wrong_assurer', what: 'the agent of the receipt is suspended',
      make: (w) => { w.s.world.gateway.setStatus(w.desk.agent, 'suspended', 'hold'); return w.body(); },
      mend: (w) => { w.s.world.gateway.setStatus(w.desk.agent, 'active'); },
    },
    { rule: 'result_hash', code: 'verdict_invalid', what: 'the answer text is not the text that the receipt names', make: (w) => w.body({ ...w.ledger.record, result: verdictText(w.plan, 'needs_approval') }) },
    {
      rule: 'on_ledger', code: 'verdict_invalid', what: 'the escrow holds the hash of another receipt',
      make: (w) => { w.ledger.onLedger = '7a'.repeat(32); return w.body(); },
      mend: (w) => { w.ledger.onLedger = null; },
    },
    // The next two are records that the desk really signed and submitted: the check of the work record passes them, and the answer text is read then.
    {
      rule: 'verdict_form', code: 'verdict_invalid', what: 'the answer that the desk signed and submitted is no verdict document',
      make: (w) => w.use(new VerdictLedger(w.desk, '{"verdict":"allow"}')), mend: (w) => { w.use(w.ledger); },
    },
    {
      rule: 'verdict_plan', code: 'verdict_wrong_plan', what: 'the verdict that the desk signed and submitted is for another plan',
      make: (w) => w.use(new VerdictLedger(w.desk, verdictText(cloudPlan(TENANT, { request_id: 'req-2' })))), mend: (w) => { w.use(w.ledger); },
    },
  ];

  it('covers each rule of the check that a record of a call can fail, once: the rules of a work record of the kit but the first, and the two of the verdict document', () => {
    expect(wrong.map((entry) => entry.rule)).toEqual([...WORK_RECORD_RULES.filter((rule) => rule !== 'record_present'), 'verdict_form', 'verdict_plan']);
  });
  it.each(wrong)('$rule, $what: the call is 403 $code and nothing is made, and the same plan with the record that is right is made', async ({ rule, code, make, mend }) => {
    const world = await setup();
    const { s, send, body } = world;
    const reply = await send(make(world));
    refused(reply, 403, code);
    expect(String(reply.json?.message)).toMatch(new RegExp(`^${rule}: `));
    expect(lastRule(s)).toBe(`verdict.${code}`);
    expect(await resourcesOf(s)).toEqual([]);
    mend?.(world);
    const twin = await send(body());
    expect(twin.status, twin.text).toBe(201);
    expect(await resourcesOf(s)).toHaveLength(1);
  });
  it('a plan with no verdict record is 403 verdict_missing before the check is asked, and the same plan with its record is made', async () => {
    const { s, ledger, body, send } = await setup();
    refused(await send(cloudBody(TENANT, {}, null, null)), 403, 'verdict_missing');
    expect(lastRule(s)).toBe('verdict.missing');
    expect(ledger.calls).toEqual([]);
    expect((await send(body())).status).toBe(201);
  });

  it('refuses a verdict of deny that is real in every other way, 403 verdict_denied, and takes needs_approval for a plan that needs no approval', async () => {
    const denied = await setup('deny');
    refused(await denied.send(denied.body()), 403, 'verdict_denied');
    expect(lastRule(denied.s)).toBe('verdict.denied');
    expect(await resourcesOf(denied.s)).toEqual([]);
    const asked = await setup('needs_approval');
    expect((await asked.send(asked.body())).status).toBe(201);
    expect((await resourcesOf(asked.s)).map((resource) => (resource.verdict as { verdict: string }).verdict)).toEqual(['needs_approval']);
  });
  it('refuses a real record of an agent of another organisation, 403 verdict_wrong_assurer: the check passes the record, and the route compares the organisation with the assurer of the tenant', async () => {
    const world = await setup();
    const { s, plan, ledger, send, body, use } = world;
    const stranger = policyDesk(s.world, 'stranger-desk', SUPPLIER_ORG);
    refused(await send(use(new VerdictLedger(stranger, verdictText(plan)))), 403, 'verdict_wrong_assurer');
    expect(lastRule(s)).toBe('verdict.verdict_wrong_assurer');
    expect(s.harness.verdictFaults).toEqual([]);
    expect(await resourcesOf(s)).toEqual([]);
    use(ledger);
    expect((await send(body())).status).toBe(201);
    expect(await resourcesOf(s)).toHaveLength(1);
  });

  const identifier = (w: Setup): string => `/1.0/identifiers/${w.desk.agent.did}`;
  const unreadable: ReadonlyArray<readonly [what: string, source: string, fault: (world: Setup) => void, mend: (world: Setup) => void]> = [
    ['the marketplace indexer', 'escrow', (w) => { w.ledger.indexerDown = true; }, (w) => { w.ledger.indexerDown = false; }],
    ['the indexer of the ledger', 'escrow', (w) => { w.ledger.koiosDown = true; }, (w) => { w.ledger.koiosDown = false; }],
    ['the identity gateway, for the agent of the receipt', 'identity gateway', (w) => { w.s.world.gateway.fault(identifier(w), 'network'); }, (w) => { w.s.world.gateway.fault(identifier(w), null); }],
  ];
  it.each(unreadable)('a check that cannot read %s is 503 verdict_unavailable and nothing is made, the fault names the source, and the same call is made when it answers', async (_what, source, fault, mend) => {
    const world = await setup();
    const { s, send, body } = world;
    fault(world);
    const reply = await send(body());
    refused(reply, 503, 'verdict_unavailable');
    expect(lastRule(s)).toBe('verdict.failed');
    expect(String(reply.json?.message)).toMatch(/^the verdict check could not run: /);
    expect(s.harness.verdictFaults.map((entry) => entry.source)).toEqual([source]);
    expect(await resourcesOf(s)).toEqual([]);
    mend(world);
    expect((await send(body())).status).toBe(201);
  });
  it.each([['is only Claimed: the desk has not submitted a receipt', 'claimed'], ['was settled and the marketplace indexer lists no Submitted output of it', 'unlisted']] as const)(
    'an escrow that %s is 503 verdict_unavailable, never a refusal and never a pass: the read cannot tell it from an indexer that is behind', async (_what, state) => {
      const { s, ledger, send, body } = await setup();
      ledger.state = state;
      refused(await send(body()), 503, 'verdict_unavailable');
      expect(lastRule(s)).toBe('verdict.failed');
      expect(await resourcesOf(s)).toEqual([]);
      ledger.state = 'settled';
      expect((await send(body())).status).toBe(201);
    });
});

/** A world with the Policy Desk and the settled escrow of one plan check. The wired check is bound to the ledger of that escrow and to the gateway of the world. */
function direct(result?: string) {
  const world = new World();
  const desk = policyDesk(world);
  const plan = cloudPlan(TENANT);
  const ledger = new VerdictLedger(desk, result ?? verdictText(plan));
  const faults: string[] = [];
  const sources = (): VerdictSources => ({ ledger: ledger.env(), gateway: world.client, now: world.now, onFault: (source) => { faults.push(source); } });
  const input: VerdictInput = { plan, record: ledger.record, atMs: world.now() };
  return { world, desk, plan, ledger, faults, sources, input, check: wireVerdictCheck(sources()) };
}

describe('the wired verdict check', () => {
  it('answers the agent of the receipt, the verdict and the hash of the policy set for a record that is good, and nothing else: the facts of the kit do not go on', async () => {
    const { check, input, desk } = direct();
    expect(await check(input)).toStrictEqual({ ok: true, assurerDid: desk.agent.did, verdict: 'allow', policySetSha256: VERDICT_POLICY_SET });
  });
  it('answers a refusal with its code and its sentence and with no other member, and the sentence begins with the rule that refused', async () => {
    const { check, input } = direct();
    const answer = await check({ ...input, record: { ...input.record, receipt_signature: '00'.repeat(64) } });
    expect(answer).toStrictEqual({ ok: false, code: 'verdict_invalid', detail: expect.stringMatching(/^signature: /) });
    expect(await check(input)).toMatchObject({ ok: true });
  });
  it('answers verdict_missing for an input with no record, with the first rule of the kit: the route never asks so, and the check does not pass it', async () => {
    const { check, input } = direct();
    expect(await check({ ...input, record: null as unknown as VerdictInput['record'] })).toStrictEqual({ ok: false, code: 'verdict_missing', detail: expect.stringMatching(/^record_present: /) });
  });
  it('compares the verdict with the plan of the call: the same record is refused for a plan with one other value, and no member of the plan is left out of its hash', async () => {
    const { check, input, plan } = direct();
    for (const [member, value] of [['request_id', 'req-2'], ['size', 'large'], ['environment', 'prod'], ['cost_class', 'high'], ['class', 'database'], ['template', 'vm-memory'], ['tenant', 'run2']] as const) {
      expect(await check({ ...input, plan: { ...plan, [member]: value } }), member).toStrictEqual({ ok: false, code: 'verdict_wrong_plan', detail: expect.stringMatching(/^verdict_plan: /) });
    }
    expect(await check({ ...input, plan: Object.fromEntries(Object.entries(plan).reverse()) })).toMatchObject({ ok: true });
  });
  it('gives the verdict as the document says it: needs_approval and deny are answers of a good record, and the route and its decider read them', async () => {
    for (const verdict of ['needs_approval', 'deny'] as const) {
      const { check, input } = direct(verdictText(cloudPlan(TENANT), verdict));
      expect(await check(input)).toMatchObject({ ok: true, verdict });
    }
  });
  it('throws for a plan that the parser of the kit does not take: the reader of the service took it, so the two differ, and the decision of the service is 503 and never a pass', async () => {
    const { check, input, plan } = direct();
    const other = { ...input, plan: { ...plan, region: 'north' } };
    await expect(check(other)).rejects.toBeInstanceOf(TypeError);
    const decided = await decideVerdict(check, other, 1_000);
    expect(decided.ok).toBe(false);
    if (!decided.ok) expect([decided.refusal.status, decided.refusal.code, decided.refusal.rule]).toEqual([503, 'verdict_unavailable', 'verdict.failed']);
    expect(await check(input)).toMatchObject({ ok: true });
  });
  it('does not catch a source that cannot be read: the exception of the kit comes out, the fault names the source, and the decision of the service is 503 verdict_unavailable', async () => {
    const { ledger, input, sources, faults } = direct();
    ledger.indexerDown = true;
    const check = wireVerdictCheck(sources());
    await expect(check(input)).rejects.toBeInstanceOf(CheckUnavailableError);
    expect(faults).toEqual(['escrow']);
    const decided = await decideVerdict(check, input, 1_000);
    expect(decided.ok).toBe(false);
    if (!decided.ok) expect([decided.refusal.status, decided.refusal.code, decided.refusal.rule]).toEqual([503, 'verdict_unavailable', 'verdict.failed']);
    ledger.indexerDown = false;
    expect(await wireVerdictCheck(sources())(input)).toMatchObject({ ok: true });
  });
  it('runs with no receiver of faults: a source that cannot be read is the same exception', async () => {
    const { world, ledger, input } = direct();
    ledger.koiosDown = true;
    await expect(wireVerdictCheck({ ledger: ledger.env(), gateway: world.client, now: world.now })(input)).rejects.toBeInstanceOf(CheckUnavailableError);
  });
});

describe('the time budgets of a cloud call', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('fit: the reads of the verdict check, of the approval check and the answer of Open Policy Agent are inside the limit of the handler, and with the check of the token inside the wait of an agent', () => {
    expect(VERDICT_READ_BUDGET_MS).toBe(WORK_RECORD_READ_BUDGET_MS);
    expect(VERDICT_READ_BUDGET_MS + 2 * APPROVAL_READ_BUDGET_MS + OPA_TIMEOUT_MS).toBeLessThanOrEqual(CLOUD_CHECKS_TIMEOUT_MS);
    expect(LEDGER_BUDGET_MS + CLOUD_CHECKS_TIMEOUT_MS).toBeLessThan(DEFAULT_CALL_TIMEOUT_MS);
  });

  it('ends a check by its own budget when the ledger never answers: the decision is 503 with the rule verdict.failed, at the budget and not at the limit of the handler', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { world, ledger, input } = direct();
    const never = (() => new Promise<never>(() => undefined)) as unknown as typeof fetch;
    const check = wireVerdictCheck({ ledger: { ...ledger.env(), fetchImpl: never }, gateway: world.client, now: world.now });
    const decided: Outcome<VerdictFinding>[] = [];
    void decideVerdict(check, input, CLOUD_CHECKS_TIMEOUT_MS).then((outcome) => decided.push(outcome));
    await vi.advanceTimersByTimeAsync(VERDICT_READ_BUDGET_MS - 1);
    expect(decided).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(decided).toHaveLength(1);
    const [outcome] = decided;
    expect(outcome!.ok).toBe(false);
    if (!outcome!.ok) expect([outcome.refusal.status, outcome.refusal.code, outcome.refusal.rule]).toEqual([503, 'verdict_unavailable', 'verdict.failed']);
  });
});

describe('the start with the wiring of the verdict check', () => {
  const approvalFake = () => async () => ({ ok: true as const });

  it('gives the wiring the ledger of its settings, the gateway client, the clock of the service and a receiver of faults that writes to the log', async () => {
    const world = new World();
    const agent = world.agent('probe');
    const port = await freePort();
    const seen: VerdictSources[] = [];
    const lines: string[] = [];
    const wireVerdict = (sources: VerdictSources) => { seen.push(sources); return async () => ({ ok: false as const, code: 'verdict_invalid' as const, detail: 'x' }); };
    const started = await startService(serviceEnvironment(port), { fetch: world.gateway.fetch, now: world.now, writeLog: (line) => { lines.push(line); }, wire: approvalFake, wireVerdict });
    try {
      expect(seen).toHaveLength(1);
      const [sources] = seen;
      expect(sources!.now()).toBe(T0);
      expect(sources!.ledger.koiosUrl).toBe(KOIOS_DEFAULT);
      expect(sources!.ledger.deployment.escrow.hash).toMatch(/^[0-9a-f]{56}$/);
      const resolved = await sources!.gateway.resolve(agent.did);
      expect(resolved.ok, JSON.stringify(resolved)).toBe(true);
      // The cause of a failed read goes to the log of the service, clipped, with the source and the time of the clock of the service.
      sources!.onFault?.('escrow', new TypeError(`fetch failed ${'x'.repeat(400)}`));
      const fault = JSON.parse(lines.at(-1)!) as Record<string, unknown>;
      expect(fault).toMatchObject({ at: new Date(T0).toISOString(), event: 'verdict_source_fault', source: 'escrow' });
      expect(String(fault.message).length).toBeLessThanOrEqual(310);
    } finally {
      await started.shutdown();
    }
  });

  it('sends the reads of the marketplace indexer to the address of VECTOR_MARKETPLACE_INDEXER_URL, shows that address in its first log line, and sends each other request as it is', async () => {
    const port = await freePort();
    const asked: string[] = [];
    const fetchImpl = (async (input: Parameters<typeof fetch>[0]) => { asked.push(String(input)); return new Response('[]', { status: 200 }); }) as typeof fetch;
    const seen: VerdictSources[] = [];
    const lines: string[] = [];
    const wireVerdict = (sources: VerdictSources) => { seen.push(sources); return async () => ({ ok: false as const, code: 'verdict_invalid' as const, detail: 'x' }); };
    const started = await startService(serviceEnvironment(port, { VECTOR_MARKETPLACE_INDEXER_URL: INDEXER }), { fetch: fetchImpl, writeLog: (line) => { lines.push(line); }, wire: approvalFake, wireVerdict });
    try {
      expect(JSON.parse(lines.at(-1)!)).toMatchObject({ event: 'listening', ledger: { koios: KOIOS_DEFAULT, marketplace_indexer: INDEXER } });
      // The read code of buyer-core asks the indexer at its own constant: that is the request that the fetch of the ledger sends on.
      await seen[0]!.ledger.fetchImpl!(`${INDEXER_URL}/escrows?buyer=${'ab'.repeat(28)}`);
      await seen[0]!.ledger.fetchImpl!(`${KOIOS_DEFAULT}/api/v1/tip`);
      expect(asked).toEqual([`${INDEXER}/escrows?buyer=${'ab'.repeat(28)}`, `${KOIOS_DEFAULT}/api/v1/tip`]);
    } finally {
      await started.shutdown();
    }
  });

  it('runs the real check when it is given no option: a plan whose verdict record cannot be verified, because the indexer of the ledger gives no answer, is 503 verdict_unavailable, the log names the source, and nothing is made', async () => {
    const world = new World();
    const port = await freePort();
    const dead = await nobody();
    const lines: string[] = [];
    // The gateway of the world answers. Each other request is a request of a ledger read, and nobody answers it.
    const fetchImpl = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => (String(input).startsWith(dead) ? Promise.reject(new TypeError('fetch failed')) : world.gateway.fetch(input, init))) as typeof fetch;
    const started = await startService(serviceEnvironment(port, { VECTOR_OGMIOS_URL: dead, VECTOR_KOIOS_URL: dead, VECTOR_MARKETPLACE_INDEXER_URL: dead }), {
      fetch: fetchImpl, now: world.now, ledger: world.ledger, writeLog: (line) => { lines.push(line); },
    });
    try {
      const organisations = { supplier: SUPPLIER_ORG, insurer: INSURER_ORG, assurer: ASSURER_ORG };
      const made = await sendTo(port, { method: 'POST', path: '/admin/tenants', headers: { authorization: `Bearer ${OPERATOR_TOKEN}` }, body: { tenant: TENANT, organisations } });
      expect(made.status).toBe(201);
      // A cloud route takes the token of a subagent: the agent of the member, and the specialist below it.
      const parent = world.agent('provisioning');
      const parentDelegation = world.delegate({ delegate: parent, actions: ['cloud.provision'], resources: [resourceOf(TENANT, DEV)], remaining: 1 });
      const sender = world.agent('compute-provisioner', { parent });
      const delegation = world.delegate({ delegate: sender, delegator: parent, parent: parentDelegation, actions: ['cloud.provision'], resources: [resourceOf(TENANT, DEV)], remaining: 0 });
      const desk = policyDesk(world);
      // The record is real, and its escrow is on a fixture ledger. The service does not read that ledger: it reads the indexer of its settings, and nobody answers there.
      const ledger = new VerdictLedger(desk, verdictText(cloudPlan(TENANT)));
      const credential = await world.token(sender, delegation, resourceOf(TENANT, DEV));
      const headers = await world.presented(credential, 'POST', `${PUBLIC_BASE}/t/${TENANT}${ROUTE}`);
      const reply = await sendTo(port, { method: 'POST', path: `/t/${TENANT}${ROUTE}`, headers, body: cloudBody(TENANT, {}, null, record(ledger.record)) });
      refused(reply, 503, 'verdict_unavailable');
      const logged = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(logged.filter((line) => line.event === 'verdict_source_fault').map((line) => line.source)).toEqual(['escrow']);
      expect(logged.at(-1)).toMatchObject({ rule: 'verdict.failed', status: 503 });
      const state = await sendTo(port, { path: `/t/${TENANT}/state` });
      expect(state.json).toMatchObject({ cloud: { resources: [] } });
    } finally {
      await started.shutdown();
    }
  });

  it('refuses a start for which the wiring gives no verdict check, with the text of NO_VERDICT_CHECK, and the start opens no port', async () => {
    const port = await freePort();
    await expect(startService(serviceEnvironment(port), { wire: approvalFake, wireVerdict: () => null, writeLog: () => undefined })).rejects.toThrow(NO_VERDICT_CHECK);
    expect(await listening(port)).toBe(false);
  });

  it('starts when the wiring gives a check: the same settings listen', async () => {
    const port = await freePort();
    const started = await startService(serviceEnvironment(port), { wire: approvalFake, wireVerdict: () => async () => ({ ok: false, code: 'verdict_invalid', detail: 'x' }), writeLog: () => undefined });
    try {
      expect(await listening(port)).toBe(true);
    } finally {
      await started.shutdown();
    }
    expect(await listening(port)).toBe(false);
  });
});
