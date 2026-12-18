// agents/provisioning-agent/test/serve/wiring.test.ts: the indexer of the reader of the Policy Desk. The wiring gives the plan check a port that lists the adverts of a capability
// (`adverts.listAdverts`), over `fetchSuppliers` of buyer-core. That reader builds its request on the indexer that the process had when it loaded, so the wiring must send the request to the indexer of
// the settings (`endpoints.indexerUrl`), as the hires of the same service do. The test wires the service over the fixture world of the co-sign tests, takes the port from the deps that the plan check
// gets, and reads the address that the port asks. The indexer is a function of the test: no test uses the network.
import { afterEach, describe, expect, test } from 'vitest';
import { marketplace, vaultChainWith } from '@vsa/hire-kit/testing';
import { CLOUD_CAPABILITIES } from '@vsa/usecase-kit/cloud';
import { INDEXER_URL } from '../../../../packages/buyer-core/src/vendored/mcp/marketplace-constants.ts';
import { NOW, world as ledgerWorld } from '../../../../packages/usecase-kit/test/cosign/support.ts';
import type { CheckDeps } from '../../src/check/index.ts';
import { keyOf } from '../../src/serve/keys.ts';
import { wire } from '../../src/serve/wiring.ts';
import { cleanDirs, completeEnv, tempDir, wiringSettingsOf } from './support.ts';

afterEach(() => {
  cleanDirs();
});

/** An indexer of the settings that is not the one that buyer-core was loaded with. */
const OTHER_INDEXER = 'https://indexer.other.example';

/** The addresses that the port `listAdverts` of a wired service asks for the adverts of the Policy Desk, with the settings of `env`. The indexer answers with an empty list. */
async function askedFor(env: NodeJS.ProcessEnv): Promise<string[]> {
  const m = marketplace();
  const asked: string[] = [];
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (new URL(url).pathname !== '/suppliers') return m.fetchImpl(input, init);
    asked.push(url);
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const settings = wiringSettingsOf(completeEnv({ PROVISIONING_STATE_DIR: tempDir(), ...env }));
  const given: CheckDeps[] = [];
  const wired = await wire(settings, {
    fetchImpl, clock: { now: () => NOW, sleep: async () => undefined }, provider: ledgerWorld(), tipSlot: async () => 0,
    createChain: async (options) => vaultChainWith(m, { wallet: async () => ({ ...(await m.chain.wallet()), buyerPkh: keyOf(options.privateKeyHex).pkh }) }),
    // The plan check of the test keeps the deps that the wiring made for it, and does nothing.
    runners: { planCheck: async (deps) => { given.push(deps); return undefined as never; } },
  });
  await wired.proposeDeps(NOW).planCheck({} as never, { paying: wired.delegations[0]!, material: settings.keys.delegation1 }, undefined);
  expect(given).toHaveLength(1);
  expect(await given[0]!.adverts.listAdverts(CLOUD_CAPABILITIES.check)).toStrictEqual([]);
  return asked;
}

describe('the listing of the adverts of the Policy Desk', () => {
  test('asks the indexer of the settings, and not the one that buyer-core was loaded with', async () => {
    expect(INDEXER_URL).not.toBe(OTHER_INDEXER);
    expect(await askedFor({ VECTOR_MARKETPLACE_INDEXER_URL: OTHER_INDEXER })).toStrictEqual([`${OTHER_INDEXER}/suppliers`]);
  });

  test('the twin: with no indexer in the settings the request goes as buyer-core wrote it', async () => {
    expect(await askedFor({})).toStrictEqual([`${INDEXER_URL}/suppliers`]);
  });
});
