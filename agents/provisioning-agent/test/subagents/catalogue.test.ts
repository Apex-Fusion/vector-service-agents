// agents/provisioning-agent/test/subagents/catalogue.test.ts: the read of the developer portal through the subagent `catalog-reader`. The sub-delegation is real transaction bytes on the fake ledger of the
// kit, the token comes from the stub gateway, and the portal is a scripted fetch. Each refusal has an accepted twin: the first test is the twin of them all.
import { describe, expect, test } from 'vitest';
import { CATALOGUE_FAILURES, PORTAL_CODES } from '../../src/subagents/index.ts';
import { CATALOGUE, TENANT, catalogueBody } from '../fixtures.ts';
import { NOW, PARENT_ID, claimsOf, expectRecordedAndEnded, expectUntouched, json, targetOf, valueOf, verifyingSystems, world } from './world.ts';

describe('the read of the catalogue', () => {
  test('gives the catalogue and the quotas through catalog-reader, under a sub-delegation for the one action on the portal, and ends that sub-delegation', async () => {
    const w = world();
    const rules: string[] = [];
    w.script.fetch = verifyingSystems(w, rules);
    const result = await w.catalogue();
    expect(result).toStrictEqual({ ok: true, value: CATALOGUE, end: 'ended' });
    expect(rules).toStrictEqual([]);

    // The sub-delegation: one action, one resource, one hop below the delegation of the hirer, to the delegate key of catalog-reader.
    const portal = targetOf('portal.catalogue');
    expect(w.chain.params).toHaveLength(1);
    expect(w.chain.params[0]).toMatchObject({ parent: PARENT_ID, delegate: w.agents['catalog-reader'].id, delegateKey: w.agents['catalog-reader'].delegation.keyHash, actions: ['portal.catalogue.read'], resources: [portal.resource] });

    // The token is the token of the subagent: the agent is the second link of its act chain, and its audience is the portal.
    expect(w.tokenRequests).toHaveLength(1);
    expect(w.tokenRequests[0]!.subject.did).toBe(w.agents['catalog-reader'].did);
    const claims = claimsOf(w.issued[0]!.accessToken);
    expect(claims.aud).toBe(`https://mock.example/t/${TENANT}/portal`);
    expect(claims.act).toStrictEqual({ sub: w.agents['catalog-reader'].did, act: { sub: w.agent.did } });

    // One call, with the token and a proof.
    expect(w.fetched).toHaveLength(1);
    expect(w.fetched[0]).toMatchObject({ method: 'GET', url: `https://mock.example/t/${TENANT}/portal/catalogue`, subagent: w.agents['catalog-reader'].did, body: '' });
    expect(w.fetched[0]!.authorization).toMatch(/^DPoP /);
    expect(w.fetched[0]!.dpop).toBeTypeOf('string');
    await expectRecordedAndEnded(w, 1);
  });

  test.each(PORTAL_CODES.map((code) => [code, code === 'token_invalid' ? 401 : 403] as const))('passes on the refusal %s of the portal as its reason, and ends the sub-delegation', async (code, status) => {
    const w = world();
    w.script.fetch = () => json({ error: code, message: 'refused' }, status);
    expect(await w.catalogue()).toStrictEqual({ ok: false, code });
    expect(w.fetched).toHaveLength(1);
    await expectRecordedAndEnded(w, 1);
  });

  test.each([
    ['a refusal with a code that is not a code of a token route', () => json({ error: 'ledger_unavailable', message: 'x' }, 403)],
    ['a status 500 with a code of the system', () => json({ error: 'internal', message: 'x' }, 500)],
    ['a status 404', () => json({ error: 'not_found', message: 'x' }, 404)],
    ['a page that is not JSON', () => new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } })],
    ['no answer', () => Promise.reject(new Error('socket hang up'))],
  ])('gives mock_system_failed for %s, makes the call one time, and ends the sub-delegation', async (_what, answer) => {
    const w = world();
    w.script.fetch = answer;
    expect(await w.catalogue()).toStrictEqual({ ok: false, code: 'mock_system_failed' });
    expect(w.fetched).toHaveLength(1);
    await expectRecordedAndEnded(w, 1);
  });

  test.each([
    ['a body with no quotas', { templates: catalogueBody().templates }],
    ['a body with a member that the kit does not know', { ...catalogueBody(), prices: [] }],
    ['a body with no template', { ...catalogueBody(), templates: [] }],
    ['a list', [catalogueBody()]],
  ])('gives catalogue_invalid for %s', async (_what, body) => {
    const w = world();
    w.script.fetch = () => json(body);
    expect(await w.catalogue()).toStrictEqual({ ok: false, code: 'catalogue_invalid' });
    await expectRecordedAndEnded(w, 1);
  });

  test('gives token_gateway_refused when the gateway refuses the token, calls nothing, and ends the sub-delegation', async () => {
    const w = world();
    w.script.requestToken = async () => ({ ok: false, rule: 'gateway.refused', detail: 'no', status: 400, error: 'invalid_target', retryAfterSeconds: null });
    expect(await w.catalogue()).toStrictEqual({ ok: false, code: 'token_gateway_refused' });
    expect(w.fetched).toStrictEqual([]);
    await expectRecordedAndEnded(w, 1);
  });

  test('keeps asking while the gateway says that the delegation is too young, and reads the catalogue then', async () => {
    const w = world();
    w.script.requestToken = (_request, attempt) => (attempt <= 2
      ? Promise.resolve({ ok: false, rule: 'gateway.refused', detail: `delegation ${'ab'.repeat(32)} has fewer than 3 confirmations`, status: 400, error: 'invalid_authorization_details', retryAfterSeconds: null })
      : null);
    expect((await w.catalogue()).ok).toBe(true);
    expect(w.tokenRequests).toHaveLength(3);
    expect(w.tokenTimes[2]! - w.tokenTimes[0]!).toBe(10_000);
    await expectRecordedAndEnded(w, 1);
  });

  test('starts nothing for a caller that hung up, and for a deadline that leaves less than the least time of the run', async () => {
    const hungUp = world();
    const abort = new AbortController();
    abort.abort();
    expect(await hungUp.catalogue({ signal: abort.signal })).toStrictEqual({ ok: false, code: 'aborted' });
    expectUntouched(hungUp);

    const late = world();
    expect(await late.catalogue({ deadline: NOW + 389_999 })).toStrictEqual({ ok: false, code: 'deadline' });
    expectUntouched(late);

    // The twin: one millisecond more is the least time, and the run reads the catalogue.
    const inTime = world();
    expect((await inTime.catalogue({ deadline: NOW + 390_000 })).ok).toBe(true);
  });

  test('sends no Delegate when the list of left sub-delegations cannot be read, and sends it when the list can be read: the twin', async () => {
    const w = world();
    w.sink.listFailure = () => new Error('the disk cannot be read');
    expect(await w.catalogue()).toStrictEqual({ ok: false, code: 'sub_delegation_journal_failed' });
    expect(w.chain.submitted).toStrictEqual([]);
    expect(w.fetched).toStrictEqual([]);
    expect(w.live.size).toBe(0);
    expect(w.logs.some((line) => line.includes('catalog-reader') && line.includes('cannot be read'))).toBe(true);

    w.sink.listFailure = null;
    expect((await w.catalogue()).ok).toBe(true);
  });

  test('writes log lines that name the subagent and hold no token, and every code that it gives is a code of its list', async () => {
    const w = world();
    w.script.fetch = () => json({ error: 'not_covered', message: 'x' }, 403);
    const result = await w.catalogue();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(CATALOGUE_FAILURES).toContain(result.code);
    expect(w.logs.length).toBeGreaterThan(0);
    for (const line of w.logs) {
      expect(line.startsWith('subagents: catalog-reader: ')).toBe(true);
      expect(line).not.toContain(w.issued[0]!.accessToken);
    }
    expect(valueOf(await world().catalogue())).toStrictEqual(CATALOGUE);
  });
});
