// packages/usecase-kit/src/cloud/plan.ts
// The plan of use case 4 (cloud provisioning): the one resource that the Provisioning Agent asks a cloud system for, with the labels that the agent gave it. The agent sends it to the Policy Desk as the
// `plan` object of a plan check, the verdict of the Policy Desk names its hash, and the proposal document carries it to the cloud system.
//
// The parser takes what a cloud system of the mock service takes, and no more:
//   tenant       1 to 48 lower-case letters, digits and hyphens, starting with a letter or a digit (the protocol takes 64 characters for the tenant of a request: the cloud systems take 48, and they take
//                only the tenant of their own address)
//   request_id   an identifier of 1 to 64 letters, digits, dots, hyphens and underscores, starting with a letter or a digit
//   template     the same form: a template of the catalogue of the tenant
//   class        compute or database
//   size         the form of an identifier: a size of the template
//   environment  dev or prod
//   cost_class   low or high
// A cloud system compares each label with its own address and with the tables of the tenant. The parser checks the form only: it reads no catalogue.
// A member is read one time as data. The result is a new plain object with its members in the order above. Each text is checked as it is written, and every form above is ASCII, so a text that passes is
// in the NFC form that the hash binds already. An accessor, the key `__proto__` and a member that is not listed are refused. The detail of a refusal names the field and never repeats the value.
import { accepted, canonicalSha256, checkMembers, parseDocument, refused } from '../protocol/index.ts';
import type { Digest, ProtocolResult, TenantId } from '../protocol/index.ts';
import { parseId, parseOneOf } from './ids.ts';

/** The resource classes of a plan. A cloud system takes the plans of one class. */
export const RESOURCE_CLASSES = ['compute', 'database'] as const;
export type ResourceClass = (typeof RESOURCE_CLASSES)[number];

/** The environments of a plan. A cloud system serves one environment. */
export const ENVIRONMENTS = ['dev', 'prod'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

/** The cost classes that the price table of a tenant gives to a size of a template. */
export const COST_CLASSES = ['low', 'high'] as const;
export type CostClass = (typeof COST_CLASSES)[number];

/** The members of a plan, in the order of the copy. */
export const PLAN_MEMBERS = ['tenant', 'request_id', 'template', 'class', 'size', 'environment', 'cost_class'] as const;

/** The plan of one cloud resource. */
export interface CloudPlan {
  readonly tenant: TenantId;
  /** The identifier of the request of the hirer. A tenant holds one resource for each request id, without regard to case. */
  readonly request_id: string;
  readonly template: string;
  readonly class: ResourceClass;
  readonly size: string;
  readonly environment: Environment;
  /** The cost class that the catalogue of the tenant gives to the size of the template. */
  readonly cost_class: CostClass;
}

const TENANT = /^[a-z0-9][a-z0-9-]{0,47}$/;

function parseTenant(value: unknown, field: string): ProtocolResult<TenantId> {
  return typeof value === 'string' && TENANT.test(value)
    ? accepted(value)
    : refused('bad_shape', `${field} must be 1 to 48 characters: lower-case letters, digits and hyphens, and it starts with a letter or a digit`);
}

/**
 * A plan with exactly the members above, as a new plain object, or a refusal with the code `bad_shape`. `field` is the name that the detail of a refusal gives to the plan: a caller that reads the
 * object of a plan check passes `request.plan`.
 */
export function parsePlan(value: unknown, field = 'plan'): ProtocolResult<CloudPlan> {
  const copy = parseDocument(value, field);
  if (!copy.ok) return copy;
  const members = checkMembers(copy.value, field, PLAN_MEMBERS);
  if (members !== null) return members;
  const tenant = parseTenant(copy.value.tenant, `${field}.tenant`);
  if (!tenant.ok) return tenant;
  const requestId = parseId(copy.value.request_id, `${field}.request_id`);
  if (!requestId.ok) return requestId;
  const template = parseId(copy.value.template, `${field}.template`);
  if (!template.ok) return template;
  const resourceClass = parseOneOf(copy.value.class, `${field}.class`, RESOURCE_CLASSES);
  if (!resourceClass.ok) return resourceClass;
  const size = parseId(copy.value.size, `${field}.size`);
  if (!size.ok) return size;
  const environment = parseOneOf(copy.value.environment, `${field}.environment`, ENVIRONMENTS);
  if (!environment.ok) return environment;
  const costClass = parseOneOf(copy.value.cost_class, `${field}.cost_class`, COST_CLASSES);
  if (!costClass.ok) return costClass;
  return accepted({
    tenant: tenant.value, request_id: requestId.value, template: template.value, class: resourceClass.value, size: size.value, environment: environment.value, cost_class: costClass.value,
  });
}

/**
 * The hash of a plan: the SHA-256 of the canonical text of its copy, with no salt, as 64 lower-case hex characters. It is the `plan_sha256` of a verdict. A plan that `parsePlan` refuses has no hash: the
 * refusal names `plan`. A caller that holds a copy of the parser gets the same hash as a caller that holds the input.
 */
export function planSha256(plan: CloudPlan): ProtocolResult<Digest> {
  const checked = parsePlan(plan);
  return checked.ok ? canonicalSha256(checked.value, 'plan') : checked;
}
