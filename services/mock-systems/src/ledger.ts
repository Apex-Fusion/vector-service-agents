// services/mock-systems/src/ledger.ts
// The ledger as the service reads it: the node and the indexer of Vector, the marketplace indexer, and the identity registry deployment. The service only reads. It signs nothing, holds no
// key and submits no transaction. The provider of buyer-core wants the address of the submit endpoint when it is made, and no code of this service calls it.
// The marketplace indexer is read by one check only: the verdict check of a cloud call, for an escrow that was settled (src/wiring.ts). The read code of buyer-core builds the address of
// that request on a constant that it takes from VECTOR_MARKETPLACE_INDEXER_URL when its module loads, and it takes no address as an argument. So the fetch of the ledger sends each request
// for that constant to the indexer of the settings (`indexerFetch` of buyer-core). With no setting, the request goes as buyer-core wrote it.
import { OgmiosProvider, VECTOR_SUBMIT_URL, checkDelegationUse, indexerFetch } from '@vsa/buyer-core';
import type { LedgerEnv } from '@vsa/buyer-core';
import type { ServiceConfig } from './config.ts';
import type { LedgerPort } from './identity.ts';

/** The most time that one check of a delegation may take: every read of one check runs inside this budget. A check that does not end in it is a refusal (the ledger could not be read). */
export const LEDGER_BUDGET_MS = 20_000;

export function createLedgerEnv(config: Pick<ServiceConfig, 'ogmiosUrl' | 'koiosUrl' | 'indexerUrl' | 'deployment'>, fetchImpl: typeof fetch): LedgerEnv {
  const provider = new OgmiosProvider({ ogmiosUrl: config.ogmiosUrl, submitUrl: VECTOR_SUBMIT_URL, koiosUrl: config.koiosUrl });
  return { provider, deployment: config.deployment, koiosUrl: config.koiosUrl, fetchImpl: indexerFetch(config.indexerUrl ?? undefined, fetchImpl), budgetMs: LEDGER_BUDGET_MS };
}

/** The check of a delegation on the ledger (`checkDelegationUse` of buyer-core) for a ledger environment. It reads the chain of the delegation, and each delegate and the root delegator. */
export const ledgerPort = (env: LedgerEnv): LedgerPort => (params) => checkDelegationUse(env, params);
