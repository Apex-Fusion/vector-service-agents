// packages/usecase-kit/src/cloud/catalogue.ts
// The catalogue and the quotas of a tenant, as the developer portal of the mock service answers them (`GET /portal/catalogue`): `{ templates, quotas }`. The Provisioning Agent reads the answer before it
// writes a plan: the template, the size and the cost class of a plan come from it.
//
// The parser takes what the portal sends, and no more, with one exception: it refuses a description that NFC makes longer than its limit, although the portal takes it. The limits are the limits of the
// seed of a tenant, and each text is counted in UTF-16 code units, as the service counts it:
//   templates   1 to 50 templates with a `template` that no other template has
//   template    `template` is an identifier; `class` is compute or database; `description` is 1 to 200 characters; `sizes` is 1 to 8 sizes with a `size` that no other size of the template has
//   size        `size` is an identifier; `units` is a whole number from 1 to 1,000,000; `monthly_cost` is a number from 0 to 10,000,000; `cost_class` is low or high
//   quotas      one quota for each resource class
//   quota       `class` is compute or database; `units` is a whole number from 0 to 1,000,000; `used` is a whole number of 0 or more: the units that the resources of the class take now
// The parser reads its input with `parseDocument` of the protocol: each member is read one time as data, and the result is a new plain object with its members in the order above. An accessor, the key
// `__proto__` and a member that is not listed are refused. The detail of a refusal names the field and never repeats the value.
import { accepted, checkMembers, parseDocument } from '../protocol/index.ts';
import type { JsonValue, ProtocolResult } from '../protocol/index.ts';
import { checkUnique, objectOf, parseAmount, parseId, parseList, parseOneOf, parseText, parseWhole } from './ids.ts';
import { COST_CLASSES, RESOURCE_CLASSES } from './plan.ts';
import type { CostClass, ResourceClass } from './plan.ts';

/** The most templates of a catalogue, and the most sizes of one template. */
export const MAX_CATALOGUE_TEMPLATES = 50;
export const MAX_TEMPLATE_SIZES = 8;
/** The most units of one size, and the most units of a quota. */
export const MAX_CLOUD_UNITS = 1_000_000;
/** The highest monthly cost of a size. */
export const MAX_MONTHLY_COST = 10_000_000;

const MAX_DESCRIPTION_CHARS = 200;

/** The members of the answer of the portal, of a template, of a size and of a quota, in the order of the copy. */
export const CATALOGUE_MEMBERS = ['templates', 'quotas'] as const;
export const TEMPLATE_MEMBERS = ['template', 'class', 'description', 'sizes'] as const;
export const SIZE_MEMBERS = ['size', 'units', 'monthly_cost', 'cost_class'] as const;
export const QUOTA_MEMBERS = ['class', 'units', 'used'] as const;

/** One size of a template: the units that a resource of the size takes from the quota of its class, and the price and the cost class that the price table of the tenant gives it. */
export interface CatalogueSize {
  readonly size: string;
  readonly units: number;
  readonly monthly_cost: number;
  readonly cost_class: CostClass;
}

/** One template of the catalogue: a kind of resource that a plan can name, with its sizes. */
export interface CatalogueTemplate {
  readonly template: string;
  readonly class: ResourceClass;
  readonly description: string;
  readonly sizes: readonly CatalogueSize[];
}

/** The quota of the tenant for one resource class: the most units that its resources of the class take together, and the units that they take now, in both environments. */
export interface CloudQuota {
  readonly class: ResourceClass;
  readonly units: number;
  readonly used: number;
}

/** The answer of the developer portal: the templates and the quotas of the tenant. */
export interface PortalCatalogue {
  readonly templates: readonly CatalogueTemplate[];
  readonly quotas: readonly CloudQuota[];
}

function parseSize(value: JsonValue, field: string): ProtocolResult<CatalogueSize> {
  const entry = objectOf(value, field);
  if (!entry.ok) return entry;
  const members = checkMembers(entry.value, field, SIZE_MEMBERS);
  if (members !== null) return members;
  const size = parseId(entry.value.size, `${field}.size`);
  if (!size.ok) return size;
  const units = parseWhole(entry.value.units, `${field}.units`, 1, MAX_CLOUD_UNITS);
  if (!units.ok) return units;
  const cost = parseAmount(entry.value.monthly_cost, `${field}.monthly_cost`, MAX_MONTHLY_COST);
  if (!cost.ok) return cost;
  const costClass = parseOneOf(entry.value.cost_class, `${field}.cost_class`, COST_CLASSES);
  if (!costClass.ok) return costClass;
  return accepted({ size: size.value, units: units.value, monthly_cost: cost.value, cost_class: costClass.value });
}

function parseTemplate(value: JsonValue, field: string): ProtocolResult<CatalogueTemplate> {
  const entry = objectOf(value, field);
  if (!entry.ok) return entry;
  const members = checkMembers(entry.value, field, TEMPLATE_MEMBERS);
  if (members !== null) return members;
  const template = parseId(entry.value.template, `${field}.template`);
  if (!template.ok) return template;
  const resourceClass = parseOneOf(entry.value.class, `${field}.class`, RESOURCE_CLASSES);
  if (!resourceClass.ok) return resourceClass;
  const description = parseText(entry.value.description, `${field}.description`, MAX_DESCRIPTION_CHARS);
  if (!description.ok) return description;
  const sizes = parseList(entry.value.sizes, `${field}.sizes`, 1, MAX_TEMPLATE_SIZES, parseSize);
  if (!sizes.ok) return sizes;
  const twice = checkUnique(sizes.value, `${field}.sizes`, (size) => size.size, '.size');
  if (twice !== null) return twice;
  return accepted({ template: template.value, class: resourceClass.value, description: description.value, sizes: sizes.value });
}

function parseQuota(value: JsonValue, field: string): ProtocolResult<CloudQuota> {
  const entry = objectOf(value, field);
  if (!entry.ok) return entry;
  const members = checkMembers(entry.value, field, QUOTA_MEMBERS);
  if (members !== null) return members;
  const resourceClass = parseOneOf(entry.value.class, `${field}.class`, RESOURCE_CLASSES);
  if (!resourceClass.ok) return resourceClass;
  const units = parseWhole(entry.value.units, `${field}.units`, 0, MAX_CLOUD_UNITS);
  if (!units.ok) return units;
  const used = parseWhole(entry.value.used, `${field}.used`, 0, Number.MAX_SAFE_INTEGER);
  if (!used.ok) return used;
  return accepted({ class: resourceClass.value, units: units.value, used: used.value });
}

/**
 * The answer of the developer portal with exactly the members above, as a new plain object, or a refusal with the code `bad_shape`. Each resource class has one quota: the portal answers one for each, and
 * an agent that reads a class with no quota could not tell a full quota from none.
 */
export function parsePortalCatalogue(value: unknown, field = 'catalogue'): ProtocolResult<PortalCatalogue> {
  const copy = parseDocument(value, field);
  if (!copy.ok) return copy;
  const members = checkMembers(copy.value, field, CATALOGUE_MEMBERS);
  if (members !== null) return members;
  const templates = parseList(copy.value.templates, `${field}.templates`, 1, MAX_CATALOGUE_TEMPLATES, parseTemplate);
  if (!templates.ok) return templates;
  const sameTemplate = checkUnique(templates.value, `${field}.templates`, (template) => template.template, '.template');
  if (sameTemplate !== null) return sameTemplate;
  const quotas = parseList(copy.value.quotas, `${field}.quotas`, RESOURCE_CLASSES.length, RESOURCE_CLASSES.length, parseQuota);
  if (!quotas.ok) return quotas;
  const sameClass = checkUnique(quotas.value, `${field}.quotas`, (quota) => quota.class, '.class');
  if (sameClass !== null) return sameClass;
  return accepted({ templates: templates.value, quotas: quotas.value });
}
