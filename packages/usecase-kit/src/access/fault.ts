// packages/usecase-kit/src/access/fault.ts
// The fault `route_wrong_class` of the Provisioning Agent (use case 4, cloud provisioning). With the fault on, the specialist of the other resource class sends the plan: its sub-delegation covers
// the cloud system of its own class only, and the call goes to the cloud system of the plan. This file makes the one token of that call. It runs only with a fault switch that has this value.
//
// The token. Its audience is the resource of the cloud system that the call goes to. Its grant is the action and the resource that the sub-delegation of the specialist covers: the cloud system of
// the other class. The identity gateway takes the audience from the request and does not compare it with the delegation, so it issues the token. The cloud system reads its own address as the
// audience, takes the token, and then finds that the grant does not cover it: it refuses the call (403 `not_covered`).
//
// `requestRouteToken` cannot make this token: it asks for one resource as the audience and as the grant, and it refuses any other answer. So this file calls the client of the gateway by itself. The
// token that it gives is a `RouteToken` of the route that the call goes to, so `callWithToken` sends it as it sends every token. The facts of the token name that route. They do not name the grant,
// which is for another system: that is the fault.
import type { KeyInput } from '@vsa/id-kit/client';
import { isFaultSwitch } from '../fault/index.ts';
import type { FaultSwitch } from '../fault/index.ts';
import { accepted, parseDelegationId, parseDid, type DelegationId, type Did } from '../protocol/index.ts';
import { fromRule, fromThrown, gatewayFailure, noting } from './gateway.ts';
import { ROUTES, takesHolder } from './routes.ts';
import type { RouteId, TokenTarget } from './routes.ts';
import { RouteToken, grantIsTheRoute, type RouteTokenResult, type TokenDeps } from './token.ts';

/** The kind and the value of the fault that this file serves. */
const KIND = 'provisioning-agent';
const MODE = 'route_wrong_class';
/** The action of a cloud route. */
const CLOUD_ACTION = 'cloud.provision';

export interface WrongClassTokenRequest {
  /** The fault switch of the process, as `readFaultSwitch` made it. */
  readonly fault: FaultSwitch;
  /** The cloud route that the call goes to: the route of the plan. The audience of the token is its resource. */
  readonly audience: TokenTarget;
  /** The cloud route that the sub-delegation of the specialist covers: the route of the other class. The grant of the token is its action and its resource. */
  readonly covered: TokenTarget;
  /** The specialist of the other class: its DID, an Ed25519 authentication key of its record, and its Ed25519 delegation key. The delegation key is the delegate key of the sub-delegation. */
  readonly subagent: { readonly did: Did; readonly authenticationKey: KeyInput; readonly delegationKey: KeyInput };
  /** The identifier of the sub-delegation of that specialist. */
  readonly subDelegation: DelegationId;
}

/** True for a target of one of the cloud routes of the route table, with the action and the callers of that route. */
function isCloudTarget(target: TokenTarget): boolean {
  if (typeof target !== 'object' || target === null || !Object.hasOwn(ROUTES, target.route)) return false;
  const spec = ROUTES[target.route as RouteId];
  return spec.credential === 'token' && spec.action === CLOUD_ACTION && target.action === spec.action && target.callers === spec.callers && target.system === spec.system;
}

/**
 * Asks the gateway for the token of the fault `route_wrong_class`: the audience is the resource of `audience`, and the grant is the action and the resource of `covered`. It never throws.
 * Without a switch of the Provisioning Agent with this value it sends nothing and gives `bad_request`: a clean run, another fault value, another kind, and an object that `readFaultSwitch` did
 * not make. It also sends nothing when a target is no cloud route, or when the two targets have one resource: that would be the usual token of a route.
 * The result is a token of the route of `audience`, for the subagent. A refusal of the gateway and a gateway that cannot be reached have the codes of `requestRouteToken`.
 */
export async function requestWrongClassToken(deps: TokenDeps, request: WrongClassTokenRequest): Promise<RouteTokenResult> {
  const fault: unknown = request.fault;
  if (!isFaultSwitch(fault) || fault.kind !== KIND || fault.mode !== MODE) {
    return gatewayFailure('bad_request', `this token is made only with the fault value ${MODE} of the kind ${KIND}`);
  }
  const { audience, covered } = request;
  if (!isCloudTarget(audience) || !isCloudTarget(covered)) return gatewayFailure('bad_request', 'the two targets must be cloud routes');
  if (audience.resource === covered.resource) return gatewayFailure('bad_request', 'the two targets must be two cloud systems: a token for one system is the usual token of its route');
  if (!takesHolder(audience.callers, 'subagent')) return gatewayFailure('bad_request', `the route ${audience.route} takes no subagent`);
  const did = parseDid(request.subagent.did, 'subagent.did');
  if (!did.ok) return gatewayFailure('bad_request', did.detail);
  const delegation = parseDelegationId(request.subDelegation, 'subDelegation');
  if (!delegation.ok) return gatewayFailure('bad_request', delegation.detail);
  const secrets: string[] = [];
  try {
    const issued = await deps.client.requestToken({
      subject: { did: did.value, key: noting(request.subagent.authenticationKey, secrets, 'the authentication key') },
      dpopKey: noting(request.subagent.delegationKey, secrets, 'the DPoP key'),
      resource: audience.resource,
      delegation: { identifier: delegation.value, actions: [covered.action], locations: [covered.resource] },
    });
    if (!issued.ok) return fromRule(issued, secrets);
    if (!grantIsTheRoute(issued.value.authorizationDetails, covered, delegation.value)) {
      return gatewayFailure('gateway_bad_response', 'the grant of the token is not the one action and the one resource that were asked for');
    }
    const facts = { route: audience.route, action: audience.action, resource: audience.resource, callers: audience.callers, holder: 'subagent' as const, expiresAt: issued.value.expiresAt };
    return accepted(new RouteToken(facts, issued.value.accessToken, request.subagent.delegationKey));
  } catch (error) {
    return fromThrown(error, secrets);
  }
}
