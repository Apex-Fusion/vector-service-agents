// agents/provisioning-agent/src/subagents/index.ts
// The three subagents of the Provisioning Agent (use case 4, cloud provisioning): `catalog-reader`, which reads the developer portal, and the two specialists `compute-provisioner` and
// `database-provisioner`, which call the cloud systems. Each run has its own sub-delegation and its own token, and the sub-delegation is ended in every case. Every source of data comes in through a port: this
// folder reads no environment variable and no key, and it does not import the folders of the jobs (`model`, `check`, `propose`, `execute` and `serve`).
//
//   catalogue    the read of the catalogue and the quotas, through `catalog-reader` (src/catalogue.ts)
//   provision    the call of the specialist of a plan to its cloud system, and the two faults of that call (src/provision.ts)
//   under        one job of one subagent under one sub-delegation, and the budgets of a run (src/under.ts)
//   bookkeeping  the list of left sub-delegations and the set of the sub-delegations in use, kept in step with each run (src/bookkeeping.ts)
//   ports        `SubagentsDeps` and the types of its members (src/ports.ts)
export { CATALOGUE_FAILURES, CATALOGUE_JOB_TIMEOUT_MS, PORTAL_CODES, readCatalogue } from './catalogue.ts';
export type { CatalogueRequest } from './catalogue.ts';
export { PAUSE_MAX_MS, PAUSE_MIN_MS, PROVISION_JOB_TIMEOUT_MS, SPECIALIST_OF, cloudSystemOf, isPauseMs, provision } from './provision.ts';
export type { ProvisionRequest, Provisioned } from './provision.ts';
export { CONFIRMATION_WAIT_MS, END_TIMEOUT_MS, MIN_CONFIRMATION_WAIT_MS, leastRunMs } from './under.ts';
export type { EndState, UnderRequest, UnderResult } from './under.ts';
export { SUBAGENT_NAMES } from './ports.ts';
export type { DelegationKey, InFlight, LeftEntry, LeftSink, SpecialistName, Subagent, SubagentName, SubagentRun, SubagentsDeps } from './ports.ts';
