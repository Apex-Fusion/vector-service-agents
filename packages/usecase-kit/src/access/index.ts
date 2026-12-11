// packages/usecase-kit/src/access/index.ts
// The credentials of an agent for the systems that it calls, and the sub-delegation to a subagent. Import it as `@vsa/usecase-kit/access`.
//   - routes: the mock routes, and the target of one call (src/routes.ts);
//   - a token for one route, and the token of a subagent (src/token.ts);
//   - the token of the fault `route_wrong_class` of the Provisioning Agent, which is made only with that fault value (src/fault.ts);
//   - a call with a token, with a JWT-SVID, or with an X.509-SVID, and the typed result of a call (src/call.ts, src/answer.ts);
//   - the SVIDs of a counterparty (src/svid.ts, src/mtls.ts);
//   - the sub-delegation, ended in a `finally` path (src/subdelegation.ts, src/signer.ts), the transaction rules that the keys follow (src/txcheck.ts), the slot rule of the deployment (src/slot.ts), and the
//     queue of a wallet (src/queue.ts).
// Every access to the gateway, the ledger, a mock system and the clock goes through a parameter. The folder reads no key file and no environment variable.
// The folder imports the protocol folder, and the fault folder for the check of a fault switch.
export { SYSTEMS, ROUTES, jwtSvidTarget, tokenTarget, x509Target } from './routes.ts';
export type {
  CredentialKind, HttpMethod, JwtSvidRouteId, JwtSvidTarget, MockBases, RouteId, RouteTarget, SystemName, TokenCallers, TokenRouteId, TokenTarget, X509RouteId, X509Target,
} from './routes.ts';

export { systemClock, within } from './ports.ts';
export type { Bounded, Clock } from './ports.ts';

export { createSerialQueue, takeTurn } from './queue.ts';
export type { TurnResult } from './queue.ts';
export type { SerialQueue } from '../protocol/index.ts';
export { MAX_COLLATERAL_LOVELACE, MAX_DELEGATION_DEPOSIT_LOVELACE, MAX_TX_FEE_LOVELACE, addressHexOf, delegationScriptProblem, undelegateTxProblem } from './txcheck.ts';
export type { DelegationScript } from './txcheck.ts';

export { GATEWAY_FAILURES } from './gateway.ts';
export type { GatewayFailure, GatewayFailureCode } from './gateway.ts';

export { RouteToken, askWhileTooYoung, requestRouteToken, requestSubagentToken } from './token.ts';
export type { PatientOptions, RouteTokenRequest, RouteTokenResult, SubagentTokenRequest, TokenDeps, TokenHolder } from './token.ts';
export { requestWrongClassToken } from './fault.ts';
export type { WrongClassTokenRequest } from './fault.ts';

export { MAX_CODE_CHARS, REFUSAL_WITHOUT_CODE, codeIn, readAnswer } from './answer.ts';
export type { SystemAnswered, SystemFailed, SystemRefused, SystemResult } from './answer.ts';

export { DEFAULT_CALL_TIMEOUT_MS, DEFAULT_MAX_ANSWER_BYTES, callWithJwtSvid, callWithToken, callWithX509Svid } from './call.ts';
export type { CallDeps } from './call.ts';

export { JwtSvidCredential, X509SvidCredential, fetchJwtSvid, fetchX509Svid } from './svid.ts';
export type { SvidAgent, SvidDeps, TlsCredentials } from './svid.ts';
export { httpsTransport } from './mtls.ts';
export type { MtlsReply, MtlsRequest, MtlsTransport } from './mtls.ts';

export {
  CONFIRMATIONS_REQUIRED, DEFAULT_CONFIRMATION_WAIT_MS, DEFAULT_END_TIMEOUT_MS, DEFAULT_LANDING_WAIT_MS, DEFAULT_POLL_MS, DEFAULT_STEP_TIMEOUT_MS, MAX_SUB_DELEGATION_MS, MIN_SUB_DELEGATION_MS,
  SUB_DELEGATION_FAILURES,
  withSubDelegation,
} from './subdelegation.ts';
export type {
  DelegationChain, DelegationDatum, LeftSubDelegation, LiveDelegation, Readiness, SubDelegationDeps, SubDelegationEnd, SubDelegationFailure, SubDelegationFailureCode, SubDelegationHandle,
  SubDelegationLimits, SubDelegationOutcome, SubDelegationRequest, SubDelegationRun, TxSigner,
} from './subdelegation.ts';
export { txSignerOfRawKey } from './signer.ts';
export type { RawKeySigner } from './signer.ts';
export { deploymentSlotAt } from './slot.ts';
export type { SlotClockSource } from './slot.ts';
