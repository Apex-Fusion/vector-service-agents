// agents/provisioning-agent/src/subagents/catalogue.ts
// The read of the developer portal: the catalogue and the quotas of the tenant, through the subagent `catalog-reader`. The route is `portal.catalogue` (action `portal.catalogue.read`, resource
// `<public base>/t/<tenant>/portal`), and the parser is `parsePortalCatalogue` of the kit. The agent itself never reads the portal: the token is the token of the subagent, under its own sub-delegation.
//
// A refusal or a failure of the call gives the code of the system only when it is one of `PORTAL_CODES`. Any other code of a system, such as its `internal` or its `ledger_unavailable`, is
// `mock_system_failed`, so that a code of a system never looks like a code of this agent.
import { GATEWAY_FAILURES, SUB_DELEGATION_FAILURES, callWithToken, requestSubagentToken, tokenTarget } from '@vsa/usecase-kit/access';
import type { SystemFailed, SystemRefused } from '@vsa/usecase-kit/access';
import { parsePortalCatalogue } from '@vsa/usecase-kit/cloud';
import type { PortalCatalogue } from '@vsa/usecase-kit/cloud';
import type { Book } from './bookkeeping.ts';
import type { SubagentRun, SubagentsDeps } from './ports.ts';
import { failedRun, runUnder, tokenOf } from './under.ts';
import type { UnderRequest, UnderResult } from './under.ts';

/** The longest time of the job of the catalogue reader: the patience of the token, one token request, and one call of the portal with room to spare. */
export const CATALOGUE_JOB_TIMEOUT_MS = 240_000;

/** The codes that the read gives itself. `mock_system_failed` is the one code for every answer of the portal that is not a catalogue and not one of `PORTAL_CODES`. */
const OWN_FAILURES = ['catalogue_read_timeout', 'catalogue_invalid', 'mock_system_failed', 'deadline', 'aborted', 'internal'] as const;

/**
 * The codes of the portal that the read passes on as its reason, and no other code of a mock system: the five refusals of the credential of a token route, which are the codes that the mock service gives with
 * the status 401 or 403 for a token.
 */
export const PORTAL_CODES = ['token_invalid', 'not_covered', 'delegation_ended', 'chain_too_deep', 'actor_not_active'] as const;
const PASSED_ON: ReadonlySet<string> = new Set(PORTAL_CODES);

/**
 * Every code that `readCatalogue` gives as the reason of a failed read, and no other code: the own codes, the codes of the portal that the read passes on, `sub_delegation_` and the code of the access folder
 * for the failure of a sub-delegation, and `token_` and the code of the access folder for the failure of a token.
 */
export const CATALOGUE_FAILURES: readonly string[] = Object.freeze([
  ...OWN_FAILURES,
  ...PORTAL_CODES,
  ...SUB_DELEGATION_FAILURES.map((code) => `sub_delegation_${code}`),
  ...GATEWAY_FAILURES.map((code) => `token_${code}`),
]);

/** What the read of the catalogue asks for: the tenant, the delegation of the hirer, and the delegation key of this agent that the delegation names. */
export interface CatalogueRequest extends UnderRequest {
  readonly tenant: string;
}

/** The reason of a call that the portal refused or failed: the code of the portal when it is one of `PORTAL_CODES`, and `mock_system_failed` for any other code and for no code. */
function reasonOf(answer: SystemRefused | SystemFailed): string {
  const code = answer.code === 'refused_by_system' ? answer.reason : answer.systemCode;
  return code !== null && PASSED_ON.has(code) ? code : 'mock_system_failed';
}

/**
 * Reads the catalogue and the quotas of the tenant through `catalog-reader`, and ends its sub-delegation. The result is the catalogue that the kit checked with the end of the sub-delegation, or the code of
 * the failure (a code of `CATALOGUE_FAILURES`). A tenant that makes no route is `internal`, and nothing is sent. The call is made one time.
 */
export async function readCatalogue(deps: SubagentsDeps, request: CatalogueRequest, run: SubagentRun): Promise<UnderResult<PortalCatalogue>> {
  const book: Book = { deps, name: 'catalog-reader' };
  const target = tokenTarget(deps.calls.bases, request.tenant, 'portal.catalogue');
  if (target.ok !== true) return failedRun(book, 'internal');
  const subagent = deps.subagents['catalog-reader'];
  return runUnder(book, request, run, {
    name: 'catalog-reader',
    subagent,
    target: target.value,
    jobTimeoutMs: CATALOGUE_JOB_TIMEOUT_MS,
    timeoutCode: 'catalogue_read_timeout',
    job: async (handle) => {
      const token = await tokenOf(book, run, handle, () =>
        requestSubagentToken(deps.tokens, {
          target: target.value,
          subagent: { did: subagent.did, authenticationKey: subagent.authenticationKey, delegationKey: subagent.delegationKey },
          subDelegation: handle.id,
        }));
      if (!token.ok) return token;
      const answer = await callWithToken(deps.calls, token.value, target.value);
      if (answer.ok !== true) return { ok: false, code: reasonOf(answer) };
      const parsed = parsePortalCatalogue(answer.body);
      return parsed.ok === true ? { ok: true, value: parsed.value } : { ok: false, code: 'catalogue_invalid' };
    },
  });
}
