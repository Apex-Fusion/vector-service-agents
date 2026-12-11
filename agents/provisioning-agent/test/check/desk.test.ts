// agents/provisioning-agent/test/check/desk.test.ts: the reader of the Policy Desk. It gives the one Active advert of the desk that the operator set, as the indexer lists it and as the chain shows it. Each
// rule has a refusal and an accepted twin: the first test is the twin of them all. A source that cannot be read is never a pass, and it is never the answer "not listed".
import { describe, expect, test } from 'vitest';
import { CLOUD_CAPABILITIES } from '@vsa/usecase-kit/cloud';
import type { Did } from '@vsa/usecase-kit/protocol';
import { DESK_READ_BUDGET_MS, readDesk } from '../../src/check/index.ts';
import type { AdvertRead, SupplierRow } from '../../src/check/index.ts';
import { ADVERT_REF, DESK_DID } from '../fixtures.ts';
import { DESK_ID, row, shown } from './world.ts';

const OTHER_REF = `${'0b'.repeat(32)}#0`;
const MARKER = 'zq9-marker-of-the-test';

interface Sources {
  rows?: () => unknown;
  advert?: () => unknown;
  clock?: () => number;
}

function reader(sources: Sources = {}): { deps: Parameters<typeof readDesk>[0]; asked: { capabilities: string[]; refs: string[] } } {
  const asked = { capabilities: [] as string[], refs: [] as string[] };
  return {
    asked,
    deps: {
      listAdverts: async (capability) => {
        asked.capabilities.push(capability);
        return (sources.rows ?? (() => [row()]))() as readonly SupplierRow[];
      },
      readAdvert: async (ref) => {
        asked.refs.push(ref);
        return (sources.advert ?? (() => shown()))() as AdvertRead;
      },
      clock: sources.clock ?? (() => 1_000),
    },
  };
}

describe('readDesk', () => {
  test('gives the advert of the desk: the indexer is asked for the capability of the Policy Desk, and the chain for the one advert that it lists', async () => {
    const { deps, asked } = reader();
    expect(await readDesk(deps, DESK_DID)).toStrictEqual({ ok: true, value: { advert_ref: ADVERT_REF } });
    expect(asked).toStrictEqual({ capabilities: [CLOUD_CAPABILITIES.check], refs: [ADVERT_REF] });
  });

  test('takes the one advert of the desk among the rows of other agents, of other capabilities and of retired adverts, and an advert that is listed two times', async () => {
    const rows = [
      row({ utxo_ref: OTHER_REF, agent_id: 'f0'.repeat(32) }), row({ utxo_ref: OTHER_REF, capability_id: CLOUD_CAPABILITIES.plan }), row({ utxo_ref: OTHER_REF, advert_status: 'Retired' }),
      row({ utxo_ref: OTHER_REF, agent_id: null }), row(), row({ utxo_ref: ADVERT_REF.toUpperCase().replace('#', '#') }),
    ];
    expect(await readDesk(reader({ rows: () => rows }).deps, DESK_DID)).toStrictEqual({ ok: true, value: { advert_ref: ADVERT_REF } });
  });

  test.each([
    ['no row', []],
    ['only a row of another agent', [row({ agent_id: 'f0'.repeat(32) })]],
    ['only a row of another capability', [row({ capability_id: CLOUD_CAPABILITIES.plan })]],
    ['only a retired advert', [row({ advert_status: 'Retired' })]],
    ['a row with an agent id in capitals, which is not an id', [row({ agent_id: DESK_ID.toUpperCase() })]],
    ['two Active adverts of the desk: the reader does not pick one of two', [row(), row({ utxo_ref: OTHER_REF })]],
  ])('gives policy_desk_not_listed for %s, and does not read the chain', async (_what, rows) => {
    const { deps, asked } = reader({ rows: () => rows });
    expect(await readDesk(deps, DESK_DID)).toMatchObject({ ok: false, code: 'policy_desk_not_listed' });
    expect(asked.refs).toStrictEqual([]);
  });

  test.each([
    ['an advert that is spent', shown({ spent: true })],
    ['an advert that is retired', shown({ advert: { status: 'Retired', capability_id: CLOUD_CAPABILITIES.check } })],
    ['an advert of another capability', shown({ advert: { status: 'Active', capability_id: CLOUD_CAPABILITIES.plan } })],
    ['an advert that names another agent', shown({ agentId: 'f0'.repeat(32) })],
    ['an advert of the legacy layout, which names no agent', shown({ agentId: null })],
  ])('gives policy_desk_not_listed when the chain shows %s', async (_what, advert) => {
    expect(await readDesk(reader({ advert: () => advert }).deps, DESK_DID)).toMatchObject({ ok: false, code: 'policy_desk_not_listed' });
  });

  test.each([
    ['the indexer throws', { rows: () => { throw new Error(MARKER); } }],
    ['the indexer gives no list', { rows: () => ({ rows: [] }) }],
    ['the indexer lists the advert of the desk with a reference that cannot be read', { rows: () => [row({ utxo_ref: MARKER })] }],
    ['the chain throws', { advert: () => { throw new Error(MARKER); } }],
    ['the chain answers with an error for the advert that the indexer lists', { advert: () => ({ error: MARKER }) }],
    ['the chain gives a reading of the wrong shape', { advert: () => ({ spent: 'no', agentId: DESK_ID, advert: {} }) }],
    ['the chain gives no reading', { advert: () => null }],
    ['the clock throws', { clock: () => { throw new Error(MARKER); } }],
    ['the clock gives no number', { clock: () => Number.NaN }],
  ] as ReadonlyArray<readonly [string, Sources]>)('gives policy_desk_unavailable when %s, and the detail repeats no word of the source', async (_what, sources) => {
    const result = await readDesk(reader(sources).deps, DESK_DID);
    expect(result).toMatchObject({ ok: false, code: 'policy_desk_unavailable' });
    if (!result.ok) expect(result.detail).not.toContain(MARKER);
  });

  test('starts no read after its 20 seconds: an indexer that took 20 seconds leaves no time for the chain, and one that took a millisecond less does', async () => {
    for (const [took, code] of [[DESK_READ_BUDGET_MS, 'policy_desk_unavailable'], [DESK_READ_BUDGET_MS - 1, null]] as const) {
      let now = 1_000;
      const { deps, asked } = reader({ rows: () => { now += took; return [row()]; }, clock: () => now });
      const result = await readDesk(deps, DESK_DID);
      if (code === null) expect(result.ok).toBe(true);
      else expect(result).toMatchObject({ ok: false, code });
      expect(asked.refs).toHaveLength(code === null ? 1 : 0);
    }
  });

  test('gives policy_desk_not_listed for a desk that is not a DID, and asks no source', async () => {
    const { deps, asked } = reader();
    expect(await readDesk(deps, 'did:web:policy-desk.example' as Did)).toMatchObject({ ok: false, code: 'policy_desk_not_listed' });
    expect(asked).toStrictEqual({ capabilities: [], refs: [] });
  });

  test('never throws: a row with a member that throws when it is read is policy_desk_unavailable', async () => {
    const hostile = Object.defineProperty({ ...row() }, 'capability_id', { enumerable: true, get: () => { throw new Error(MARKER); } });
    expect(await readDesk(reader({ rows: () => [hostile] }).deps, DESK_DID)).toMatchObject({ ok: false, code: 'policy_desk_unavailable' });
  });
});
