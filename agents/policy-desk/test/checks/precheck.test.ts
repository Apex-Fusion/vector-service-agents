// agents/policy-desk/test/checks/precheck.test.ts: the hook of the Policy Desk, as the runtime asks it before it claims an escrow. A go is the answer only when the 6 checks passed, and then the record of
// the checks waits for the job with the hash of the request. A refusal is the status and the code of the protocol, and the escrow stays open. The question: does the hook ever give a go for a wrong
// sender, delegation or vault payment? Is the buyer key ever taken from the body? Is a source that cannot be read ever a pass?
import { describe, expect, it } from 'vitest';
import { ed25519Key } from '@vsa/id-kit/testing';
import type { JobContext, PrecheckAnswer } from '@vsa/service-kit';
import { SHARED_CHECK_NAMES } from '@vsa/usecase-kit/checks';
import type { ChecksPorts } from '@vsa/usecase-kit/checks';
import { COUNTERPARTY_REFUSALS, ERROR_STATUS, canonicalSha256, parsePlanCheck } from '@vsa/usecase-kit/protocol';
import type { PlanCheckMessage } from '@vsa/usecase-kit/protocol';
import { HOOK_READS, PassedChecks, createPrecheck } from '../../src/checks/index.ts';
import type { PrecheckDeps } from '../../src/checks/index.ts';
import { planOf } from './samples.ts';
import { PLAIN_ESCROW_REF, T, failing, makeWorld, withLedger } from './support.ts';
import type { World } from './support.ts';

const STRANGER = ed25519Key('policy desk test: a stranger').keyHash;
/** The six checks that a go records, in the order of the page: the shared checks of the kit for a policy desk. */
const CHECKS = ['sender_active', 'sender_accountable', 'sender_key', 'delegation', 'delegation_usable', 'vault_paid'];

type Hook = (request: PlanCheckMessage, context: JobContext) => Promise<PrecheckAnswer>;

interface RigOptions {
  readonly context?: JobContext;
  readonly ports?: ChecksPorts;
  readonly passed?: PrecheckDeps['passed'];
}

interface Rig {
  readonly world: World;
  readonly context: JobContext;
  readonly hook: Hook;
  readonly passed: PassedChecks;
  readonly logs: string[];
  /** The hook on the request and the context of the world. */
  run(): Promise<PrecheckAnswer>;
}

/** The hook over the world, with the real record of passed checks, a clock at the time of the checks, and a log that keeps its lines. */
function rigOf(world: World, over: RigOptions = {}): Rig {
  const logs: string[] = [];
  const passed = new PassedChecks();
  const hook = createPrecheck({ ports: over.ports ?? world.ports, passed: over.passed ?? passed, clock: () => T, log: (line) => { logs.push(line); } });
  const context = over.context ?? world.context;
  return { world, context, hook, passed, logs, run: () => hook(world.request, context) };
}

/** The refusal of an answer: a test that expects a refusal fails when the answer is a go. */
function refusalOf(answer: PrecheckAnswer): { status: number; error: string; message: string } {
  if (answer.go) throw new Error('the hook gave a go');
  return { status: answer.status, error: answer.error, message: answer.message };
}

const hashOf = (request: PlanCheckMessage): string => {
  const hash = canonicalSha256(request);
  if (!hash.ok) throw new Error(hash.detail);
  return hash.value;
};

describe('a request that passes every check', () => {
  it('gets { go: true }, and the record of passed checks holds the 6 checks with the hash of the request', async () => {
    const rig = rigOf(makeWorld());
    expect(await rig.run()).toEqual({ go: true });
    const entry = rig.passed.take(rig.context.escrowRef, T);
    if (entry === null) throw new Error('no record of the checks');
    expect(entry.request_sha256).toBe(hashOf(rig.world.request));
    expect(Object.keys(entry.record.checks)).toEqual(CHECKS);
    expect(Object.keys(entry.record.checks)).toEqual([...SHARED_CHECK_NAMES['policy-desk']]);
    expect(Object.values(entry.record.checks).every((value) => value === true)).toBe(true);
    expect(entry.record.facts).toEqual({ organisation: 'provider.example', organisation_verified: true });
    expect(rig.logs).toEqual([]);
  });

  it('holds the hash of the request as the server parses it, and two bodies that differ in a member of the plan have two hashes', async () => {
    const world = makeWorld();
    const rig = rigOf(world);
    await rig.run();
    const parsed = parsePlanCheck(JSON.parse(JSON.stringify(world.request)));
    if (!parsed.ok) throw new Error(parsed.detail);
    const first = rig.passed.take(rig.context.escrowRef, T)?.request_sha256;
    expect(first).toBe(hashOf(parsed.value));
    const other: PlanCheckMessage = { ...world.request, plan: planOf({ environment: 'prod' }) };
    expect(await rig.hook(other, rig.context)).toEqual({ go: true });
    const second = rig.passed.take(rig.context.escrowRef, T)?.request_sha256;
    expect(second).toBe(hashOf(other));
    expect(second).not.toBe(first);
  });

  it('is a rejection and never a go when the record cannot be put: the answer is a fault of the service', async () => {
    const rig = rigOf(makeWorld(), { passed: { put: () => { throw new Error('the store is broken'); } } });
    await expect(rig.run()).rejects.toThrow('the store is broken');
  });
});

describe('the 6 refusal codes of the hook', () => {
  const CASES: Array<[string, () => Rig]> = [
    ['sender_not_active', () => { const w = makeWorld(); w.gateway.setStatus(w.sender, 'suspended'); return rigOf(w); }],
    ['sender_unaccountable', () => rigOf(makeWorld({ organisation: null }))],
    ['sender_key_mismatch', () => { const w = makeWorld(); return rigOf(w, { context: { ...w.context, buyerPkh: STRANGER } }); }],
    ['delegation_invalid', () => rigOf(makeWorld({ delegation: { delegate: 'b7'.repeat(32) } }))],
    ['delegation_ended', () => rigOf(makeWorld({ delegation: { notAfter: T - 1 } }))],
    ['not_vault_paid', () => { const w = makeWorld(); return rigOf(w, { context: { ...w.context, escrowRef: PLAIN_ESCROW_REF } }); }],
  ];

  it('lists every code of COUNTERPARTY_REFUSALS for the Policy Desk, and no code of an approval', () => {
    expect(CASES.map(([code]) => code)).toEqual([...COUNTERPARTY_REFUSALS['policy-desk']]);
    expect(CASES).toHaveLength(6);
  });

  it.each(CASES)('refuses with %s and its status, leaves no record, and the same request with no defect gets a go', async (code, refusing) => {
    const rig = refusing();
    const refusal = refusalOf(await rig.run());
    expect(refusal.error).toBe(code);
    expect(refusal.status).toBe(ERROR_STATUS[code as keyof typeof ERROR_STATUS]);
    expect(refusal.status).toBe(403);
    expect(rig.passed.take(rig.context.escrowRef, T)).toBeNull();
    expect(await rigOf(makeWorld()).run()).toEqual({ go: true });
  });
});

describe('the buyer key', () => {
  it('comes from the job context and never from the body: a member of the body that looks like a buyer key is not read', async () => {
    const world = makeWorld();
    // The body names a key that is not the delegate key, and the context holds the right key: a go.
    const lying = { ...world.request, buyer_pkh: STRANGER } as unknown as PlanCheckMessage;
    expect(await rigOf(world).hook(lying, world.context)).toEqual({ go: true });
    // The twin: the context holds a key that is not the delegate key, and the body names the right key: a refusal.
    const wrong: JobContext = { ...world.context, buyerPkh: STRANGER };
    const naming = { ...world.request, buyer_pkh: world.delegateKey.keyHash } as unknown as PlanCheckMessage;
    expect(refusalOf(await rigOf(world, { context: wrong }).hook(naming, wrong)).error).toBe('sender_key_mismatch');
  });
});

describe('a source that cannot be read', () => {
  it('is 503 check_unavailable and never a go, for each read of the ledger, and the answer and the log hold no part of the cause', async () => {
    for (const read of ['readDelegation', 'delegationUse', 'escrowPaid'] as const) {
      const world = makeWorld();
      const rig = rigOf(world, { ports: withLedger(world, { [read]: failing }) });
      const refusal = refusalOf(await rig.run());
      expect(refusal.error, read).toBe('check_unavailable');
      expect(refusal.status, read).toBe(503);
      expect(rig.passed.take(rig.context.escrowRef, T), read).toBeNull();
      expect(`${refusal.message}\n${rig.logs.join('\n')}`, read).not.toMatch(/koios\.example|secret-token-123/);
      expect(rig.logs.length, read).toBeGreaterThan(0);
    }
    // The control: the same world with a ledger that answers gets a go.
    expect(await rigOf(makeWorld()).run()).toEqual({ go: true });
  });

  it('is 503 check_unavailable when the identity gateway does not answer, and the same world with a gateway that answers gets a go', async () => {
    const world = makeWorld();
    const gateway: ChecksPorts['gateway'] = { ...world.ports.gateway, resolve: failing };
    const refusal = refusalOf(await rigOf(world, { ports: { ...world.ports, gateway } }).run());
    expect([refusal.error, refusal.status]).toEqual(['check_unavailable', 503]);
    expect(await rigOf(world).run()).toEqual({ go: true });
  });
});

describe('the reads of the hook', () => {
  it('are HOOK_READS timed reads for a go: the gateway one time and the ledger three times', async () => {
    const world = makeWorld();
    let reads = 0;
    const counted = <A extends unknown[], R>(read: (...args: A) => R) => (...args: A): R => { reads += 1; return read(...args); };
    const ledger = world.ports.ledger;
    const ports = withLedger(world, { readDelegation: counted(ledger.readDelegation), delegationUse: counted(ledger.delegationUse), escrowPaid: counted(ledger.escrowPaid) });
    expect(await rigOf(world, { ports }).run()).toEqual({ go: true });
    expect(world.gateway.requests.map((request) => request.path)).toEqual([`/1.0/identifiers/${world.sender.did}`]);
    expect(reads + world.gateway.requests.length).toBe(HOOK_READS);
    expect(HOOK_READS).toBe(4);
  });
});

describe('the deps of the hook', () => {
  it('are checked before any request: a hook with no store of passed checks, no clock or no gateway is a TypeError', () => {
    const world = makeWorld();
    const good: PrecheckDeps = { ports: world.ports, passed: new PassedChecks(), clock: () => T, log: () => undefined };
    expect(() => createPrecheck(good)).not.toThrow();
    expect(() => createPrecheck({ ...good, passed: {} as PrecheckDeps['passed'] })).toThrow(TypeError);
    expect(() => createPrecheck({ ...good, clock: undefined as unknown as PrecheckDeps['clock'] })).toThrow(TypeError);
    expect(() => createPrecheck({ ...good, ports: { ...world.ports, gateway: {} as ChecksPorts['gateway'] } })).toThrow(TypeError);
  });
});
