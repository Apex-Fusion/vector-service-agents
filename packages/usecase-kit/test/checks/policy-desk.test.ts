// packages/usecase-kit/test/checks/policy-desk.test.ts: the checks of a policy desk, from the bytes of a plan-check message to the answer of the pre-check. The message is read with `parsePlanCheck`,
// its plan is a plan of the cloud folder, and the pre-check runs inside a real `createJobServer` on the loopback interface, with the context headers of the runtime. A policy desk runs the six
// shared checks and no approval step: a plan check comes before the approval of the plan.
import type { Server } from 'node:http';
import { describe, expect, it } from 'vitest';
import { createJobServer } from '@vsa/service-kit';
import type { JobContext, Refusal } from '@vsa/service-kit';
import { SHARED_CHECK_NAMES, precheckOf, runChecks, sharedChecks } from '../../src/checks/index.ts';
import type { ChecksPorts, ChecksRecord } from '../../src/checks/index.ts';
import { parsePlan } from '../../src/cloud/index.ts';
import { ERROR_STATUS, PLANCHECK_SCHEMA, parseJsonText, parsePlanCheck } from '../../src/protocol/index.ts';
import type { PlanCheckMessage } from '../../src/protocol/index.ts';
import { ATTESTATION_ID, DELEGATION_ID, OTHER_DID, PLAIN_ESCROW_REF, T, makeWorld } from './support.ts';
import type { World } from './support.ts';

const PLAN = { tenant: 'run1', request_id: 'req-1', template: 'db-relational', class: 'database', size: 'small', environment: 'dev', cost_class: 'low' };
const SIX = ['sender_active', 'sender_accountable', 'sender_key', 'delegation', 'delegation_usable', 'vault_paid'];

/** The message as the Provisioning Agent sends it: JSON text with the four members, and a plan that the plan parser of the cloud folder takes. */
const messageText = (world: World, over: Record<string, unknown> = {}): string => JSON.stringify({ schema: PLANCHECK_SCHEMA, sender_did: world.sender.did, delegation: DELEGATION_ID, plan: PLAN, ...over });

function parsed(text: string): PlanCheckMessage {
  const json = parseJsonText(text);
  const message = json.ok ? parsePlanCheck(json.value) : json;
  if (!message.ok) throw new Error(message.detail);
  return message.value;
}

/** The ports with a ledger that writes the name of each read to `calls`. */
function spied(world: World, calls: string[]): ChecksPorts {
  const real = world.ports.ledger;
  return {
    ...world.ports,
    ledger: {
      hireResource: real.hireResource,
      readDelegation: (id) => { calls.push('readDelegation'); return real.readDelegation(id); },
      delegationUse: (id, at) => { calls.push('delegationUse'); return real.delegationUse(id, at); },
      attestation: (id, at) => { calls.push('attestation'); return real.attestation(id, at); },
      escrowPaid: (ref, id) => { calls.push('escrowPaid'); return real.escrowPaid(ref, id); },
      escrowReceipt: (question) => { calls.push('escrowReceipt'); return real.escrowReceipt(question); },
    },
  };
}

describe('the shared checks of a policy desk', () => {
  it('run the six checks on a message that parsePlanCheck read, in order, and read no approval', async () => {
    const world = makeWorld({ attestation: null });
    const request = parsed(messageText(world));
    expect(parsePlan(request.plan).ok).toBe(true);
    const calls: string[] = [];
    const outcome = await runChecks(sharedChecks(spied(world, calls), { kind: 'policy-desk', request, context: world.context }));
    expect(outcome.ok).toBe(true);
    expect(Object.keys(outcome.record.checks)).toStrictEqual(SIX);
    expect([...SHARED_CHECK_NAMES['policy-desk']]).toStrictEqual(SIX);
    expect(calls).toStrictEqual(['readDelegation', 'delegationUse', 'escrowPaid']);
    expect(outcome.record.facts).toStrictEqual({ organisation: 'buyer.example', organisation_verified: true });
  });

  it('pass with no approval on the ledger and with an approval for another document alike: the kind has no approval step', async () => {
    for (const world of [makeWorld({ attestation: null }), makeWorld({ attestation: { digest: 'ee'.repeat(32) } }), makeWorld({ attestation: { attType: 15 } })]) {
      const outcome = await runChecks(sharedChecks(world.ports, { kind: 'policy-desk', request: parsed(messageText(world)), context: world.context }));
      expect(outcome.ok).toBe(true);
      expect(Object.keys(outcome.record.checks).filter((name) => name.startsWith('approval'))).toStrictEqual([]);
    }
  });

  it('take no message that carries an approval, a salt or a document: the parser refuses the member before any check', () => {
    const world = makeWorld();
    for (const over of [{ approval: { attestation: ATTESTATION_ID, issuer_did: OTHER_DID } }, { approval: null }, { salt: 'ab'.repeat(32) }, { document: PLAN }]) {
      const json = parseJsonText(messageText(world, over));
      expect(json.ok && parsePlanCheck(json.value)).toMatchObject({ ok: false, code: 'bad_shape' });
    }
    const json = parseJsonText(messageText(world));
    expect(json.ok && parsePlanCheck(json.value).ok).toBe(true);
  });
});

describe('the pre-check of a policy desk inside createJobServer, as the runtime calls it', () => {
  const TOKEN = `Bearer ${'ab'.repeat(16)}`;

  class Bad extends Error { constructor(readonly refusal: Refusal) { super(refusal.message); } }
  const wire = (text: string): string => JSON.stringify([{ content: text, role: 'user' }]);
  const headers = (context: JobContext): Record<string, string> => ({
    authorization: TOKEN, 'x-vector-escrow-ref': context.escrowRef, 'x-vector-advert-ref': context.advertRef, 'x-vector-advert-model': context.advertModel, 'x-vector-buyer-pkh': context.buyerPkh,
    'x-vector-payment-lovelace': String(context.paymentLovelace), 'x-vector-deliver-by-ms': String(context.deliverByMs),
  });

  async function precheck(world: World, text: string, context: JobContext = world.context, passed: Array<[ChecksRecord, PlanCheckMessage]> = []): Promise<{ status: number; body: unknown }> {
    const server: Server = createJobServer<PlanCheckMessage, { done: true }>({
      manifestText: '{}', authHeader: TOKEN, clock: () => T, log: () => undefined,
      parse: (json) => {
        const read = parseJsonText(json);
        const message = read.ok ? parsePlanCheck(read.value) : read;
        if (!message.ok) throw new Bad({ code: message.code, status: ERROR_STATUS[message.code], message: message.detail, kind: 'request' });
        return message.value;
      },
      run: async () => ({ done: true }), refusalOf: (error) => (error instanceof Bad ? error.refusal : null),
      precheck: precheckOf({ kind: 'policy-desk', ports: world.ports, onPass: (record, request) => { passed.push([record, request]); } }),
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    try {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      const reply = await fetch(`http://127.0.0.1:${port}/precheck`, { method: 'POST', body: wire(text), headers: headers(context) });
      return { status: reply.status, body: await reply.json() };
    } finally {
      server.close();
      server.closeAllConnections();
    }
  }

  it('answers 200 with go for a plan check that passes the six checks, and gives the record and the plan to the hook', async () => {
    const world = makeWorld({ attestation: null });
    const passed: Array<[ChecksRecord, PlanCheckMessage]> = [];
    expect(await precheck(world, messageText(world), world.context, passed)).toStrictEqual({ status: 200, body: { go: true, reserved_ms: 120000 } });
    expect(passed).toHaveLength(1);
    expect(Object.keys(passed[0]![0].checks)).toStrictEqual(SIX);
    expect(passed[0]![1].plan).toStrictEqual(PLAN);
  });

  it('answers 403 with the code of the check that refused, and calls no hook', async () => {
    const suspended = makeWorld({ attestation: null });
    suspended.gateway.setStatus(suspended.sender, 'suspended');
    const passed: Array<[ChecksRecord, PlanCheckMessage]> = [];
    expect(await precheck(suspended, messageText(suspended), suspended.context, passed)).toMatchObject({ status: 403, body: { error: 'sender_not_active' } });
    const ended = makeWorld({ attestation: null, delegation: { notAfter: T - 1 } });
    expect(await precheck(ended, messageText(ended), ended.context, passed)).toMatchObject({ status: 403, body: { error: 'delegation_ended' } });
    const plain = makeWorld({ attestation: null });
    expect(await precheck(plain, messageText(plain), { ...plain.context, escrowRef: PLAIN_ESCROW_REF }, passed)).toMatchObject({ status: 403, body: { error: 'not_vault_paid' } });
    expect(passed).toStrictEqual([]);
  });

  it('answers 400 for a handoff and for a plan check with an approval: a policy desk reads the plan-check message only', async () => {
    const world = makeWorld();
    expect(await precheck(world, JSON.stringify(world.handoff))).toMatchObject({ status: 400, body: { error: 'bad_shape' } });
    expect(await precheck(world, messageText(world, { approval: world.handoff.approval }))).toMatchObject({ status: 400, body: { error: 'bad_shape' } });
  });
});
