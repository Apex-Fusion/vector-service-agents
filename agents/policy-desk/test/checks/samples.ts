// agents/policy-desk/test/checks/samples.ts
// The values that the tests of the hook share and that need no ledger: the plan of one cloud resource, the advert and its model. Every value has the form that the protocol names. No value is a key.
import type { Document, JsonValue } from '@vsa/usecase-kit/protocol';

/** The advert that the escrow of the samples was posted on, and the model of that advert. */
export const ADVERT_REF = `${'d4'.repeat(32)}#1`;
export const ADVERT_MODEL = 'policy-desk-v1';

/** A plan that the parser of the kit takes: a small development database. */
export const PLAN: Document = { tenant: 'run1', request_id: 'run1-req-a', template: 'pg-standard', class: 'database', size: 'small', environment: 'dev', cost_class: 'low' };

/** The plan of the samples with members replaced. */
export const planOf = (over: Readonly<Record<string, JsonValue>> = {}): Document => ({ ...PLAN, ...over });
