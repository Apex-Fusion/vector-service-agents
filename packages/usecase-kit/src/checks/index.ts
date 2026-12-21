// packages/usecase-kit/src/checks/index.ts
// The checks of a counterparty: what the Order Desk, the Insurer Intake Agent, the bid desk and the policy desk check before they do the work. The shared checks (the sender, the delegation, the vault
// payment and the approval), the function that runs a list of checks, and the `precheck` option of service-kit. And the check of a relying party for a work record: the signed receipt of an agent for one
// escrow, and the answer that the receipt names.
// Import it as `@vsa/usecase-kit/checks`.
export { CheckUnavailableError, ledgerPortOf } from './ports.ts';
export type { ChecksPorts, LedgerPort, ReceiptCheck, ReceiptQuestion } from './ports.ts';
export { runChecks } from './run.ts';
export type { CheckCode, CheckStep, ChecksOutcome, ChecksPassed, ChecksRecord, ChecksRefused, DigestPair, Facts, StepRefused, StepResult } from './run.ts';
export { checkSenderAccountable, checkSenderActive, checkSenderKey } from './sender.ts';
export type { ResolvedSender, SenderFacts } from './sender.ts';
export { checkDelegationNamesSender, checkDelegationUsable, checkVaultPaid } from './delegation.ts';
export { approvalCheckOf, checkApproval } from './approval.ts';
export { WORK_RECORD_MEMBERS, WORK_RECORD_READ_BUDGET_MS, WORK_RECORD_RULES, checkWorkRecord, workRecordCheckOf } from './work-record.ts';
export type { WorkRecordAccepted, WorkRecordCheck, WorkRecordCode, WorkRecordRefused, WorkRecordResult, WorkRecordRule } from './work-record.ts';
export { SHARED_CHECK_NAMES, sharedChecks } from './shared.ts';
export type { RequestOf, SharedInput } from './shared.ts';
export { MESSAGE_LIMIT, precheckOf } from './precheck.ts';
export type { ExtraCheck, PrecheckOptions } from './precheck.ts';
