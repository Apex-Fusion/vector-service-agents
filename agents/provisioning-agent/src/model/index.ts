// agents/provisioning-agent/src/model/index.ts
// The two model decisions of the Provisioning Agent (use case 4, cloud provisioning): the fixed text of each, the parser of its choice, and the input that the model reads. This folder reads no file, no
// environment variable and no key, it calls nothing, and it does not import the other folders of the agent. The fields of a `propose` request are read by `parseProvisioningFields` of the kit.
//
//   route    the decision `route`: the specialist, the template, the size and the environment of a request
//   verdict  the decision `accept_verdict`: whether the agent accepts the verdict of the Policy Desk on its plan
//   choice   the checks that the two parsers share
export { ROUTE_DECISION, SPECIALISTS, SPECIALIST_OF_CLASS, routeInput } from './route.ts';
export type { RouteChoice, Specialist } from './route.ts';
export { ACCEPT_VERDICT_DECISION, acceptVerdictInput } from './verdict.ts';
export type { AcceptVerdictChoice } from './verdict.ts';
