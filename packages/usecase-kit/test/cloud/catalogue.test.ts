// packages/usecase-kit/test/cloud/catalogue.test.ts: the catalogue and the quotas of a tenant, as the developer portal of the mock service answers them. The Provisioning Agent reads the answer before it
// writes a plan. The parser takes what the portal sends, and no more. Each refusal has an accepted twin.
import { describe, expect, it } from 'vitest';
import {
  CATALOGUE_MEMBERS, MAX_CATALOGUE_TEMPLATES, MAX_CLOUD_UNITS, MAX_MONTHLY_COST, MAX_TEMPLATE_SIZES, QUOTA_MEMBERS, SIZE_MEMBERS, TEMPLATE_MEMBERS, parsePortalCatalogue,
} from '@vsa/usecase-kit/cloud';
import type { Json } from './support.ts';
import { KELVIN, MARKER, NFC, NFD, catalogue, change, expectRefused, must } from './support.ts';

const template = (name: string): Json => ({ template: name, class: 'compute', description: 'A template (synthetic)', sizes: [{ size: 'small', units: 1, monthly_cost: 1, cost_class: 'low' }] });
const size = (name: string): Json => ({ size: name, units: 1, monthly_cost: 1, cost_class: 'low' });

describe('the lists of the catalogue', () => {
  it('are the members that the portal sends, and the limits of the seed of a tenant', () => {
    expect([...CATALOGUE_MEMBERS]).toStrictEqual(['templates', 'quotas']);
    expect([...TEMPLATE_MEMBERS]).toStrictEqual(['template', 'class', 'description', 'sizes']);
    expect([...SIZE_MEMBERS]).toStrictEqual(['size', 'units', 'monthly_cost', 'cost_class']);
    expect([...QUOTA_MEMBERS]).toStrictEqual(['class', 'units', 'used']);
    expect([MAX_CATALOGUE_TEMPLATES, MAX_TEMPLATE_SIZES, MAX_CLOUD_UNITS, MAX_MONTHLY_COST]).toStrictEqual([50, 8, 1_000_000, 10_000_000]);
  });
});

describe('parsePortalCatalogue', () => {
  it('takes the answer for the default seed, and the copy holds the same members in the order of the lists', () => {
    const result = parsePortalCatalogue(catalogue());
    expect(result).toStrictEqual({ ok: true, value: catalogue() });
    const copy = must(result);
    expect(Object.keys(copy)).toStrictEqual([...CATALOGUE_MEMBERS]);
    expect(Object.keys(copy.templates[0]!)).toStrictEqual([...TEMPLATE_MEMBERS]);
    expect(Object.keys(copy.templates[0]!.sizes[0]!)).toStrictEqual([...SIZE_MEMBERS]);
    expect(Object.keys(copy.quotas[0]!)).toStrictEqual([...QUOTA_MEMBERS]);
  });

  it('gives a copy that shares no object with the input', () => {
    const input = catalogue();
    const copy = must(parsePortalCatalogue(input));
    expect(copy.templates).not.toBe(input.templates);
    expect(copy.templates[0]).not.toBe((input.templates as Json[])[0]);
    expect(copy.quotas[0]).not.toBe((input.quotas as Json[])[0]);
  });

  it('takes 1 template and 50 templates, and refuses none and 51', () => {
    const withTemplates = (count: number): Json => ({ ...catalogue(), templates: Array.from({ length: count }, (_, index) => template(`t-${index}`)) });
    expect(parsePortalCatalogue(withTemplates(1)).ok).toBe(true);
    expect(parsePortalCatalogue(withTemplates(50)).ok).toBe(true);
    expectRefused(parsePortalCatalogue(withTemplates(0)), 'catalogue.templates');
    expectRefused(parsePortalCatalogue(withTemplates(51)), 'catalogue.templates');
  });

  it('takes 1 size and 8 sizes of a template, and refuses none and 9', () => {
    const withSizes = (count: number): Json => change(catalogue(), ['templates', 0, 'sizes'], Array.from({ length: count }, (_, index) => size(`s-${index}`)));
    expect(parsePortalCatalogue(withSizes(1)).ok).toBe(true);
    expect(parsePortalCatalogue(withSizes(8)).ok).toBe(true);
    expectRefused(parsePortalCatalogue(withSizes(0)), 'catalogue.templates[0].sizes');
    expectRefused(parsePortalCatalogue(withSizes(9)), 'catalogue.templates[0].sizes');
  });

  it('refuses a template two times and a size two times in one template, names the second and never the name, and takes the same size in two templates', () => {
    expectRefused(parsePortalCatalogue(change(catalogue(), ['templates', 2, 'template'], 'vm-general')), 'catalogue.templates[2].template is in the list two times');
    expectRefused(parsePortalCatalogue(change(catalogue(), ['templates', 1, 'sizes', 1, 'size'], 'small')), 'catalogue.templates[1].sizes[1].size is in the list two times');
    expect(parsePortalCatalogue(catalogue()).ok).toBe(true);
  });

  it('asks for one quota for each resource class: a class two times, one quota and three quotas are refused', () => {
    expectRefused(parsePortalCatalogue(change(catalogue(), ['quotas', 1, 'class'], 'compute')), 'catalogue.quotas[1].class is in the list two times');
    expectRefused(parsePortalCatalogue(change(catalogue(), ['quotas'], [{ class: 'compute', units: 8, used: 0 }])), 'catalogue.quotas must have 2 entries');
    expectRefused(parsePortalCatalogue(change(catalogue(), ['quotas', 2], { class: 'database', units: 8, used: 0 })), 'catalogue.quotas must have 2 entries');
    expect(parsePortalCatalogue(change(catalogue(), ['quotas'], [{ class: 'database', units: 0, used: 0 }, { class: 'compute', units: 1_000_000, used: 12 }])).ok).toBe(true);
  });

  it.each([
    [['templates', 0, 'template'], ['', 'a b', `a${KELVIN}`, MARKER, 1, null], ['vm.2', 'A']],
    [['templates', 0, 'class'], ['', 'storage', 'Compute', MARKER, null], ['compute', 'database']],
    [['templates', 0, 'description'], ['', 'a'.repeat(201), 'a\u0001', 7, null], ['a', 'a'.repeat(200), 'two\nlines']],
    [['templates', 0, 'sizes', 0, 'size'], ['', '-s', MARKER, 2, null], ['small', 's.1']],
    [['templates', 0, 'sizes', 0, 'units'], [0, -1, 1.5, 1_000_001, '1', Number.NaN, null], [1, 1_000_000]],
    [['templates', 0, 'sizes', 0, 'monthly_cost'], [-1, 10_000_001, Number.POSITIVE_INFINITY, '40', null], [0, 0.5, 10_000_000]],
    [['templates', 0, 'sizes', 0, 'cost_class'], ['', 'medium', 'LOW', MARKER, null], ['low', 'high']],
    [['quotas', 0, 'units'], [-1, 0.5, 1_000_001, '8', null], [0, 1_000_000]],
    [['quotas', 0, 'used'], [-1, 0.5, '0', 2 ** 53, null], [0, 8, 4_000_000]],
  ] as const)('refuses a value of another form at %j, names the member and never the value, and takes its good forms', (path, bad, good) => {
    const field = path.reduce<string>((at, step) => (typeof step === 'number' ? `${at}[${step}]` : `${at}.${step}`), 'catalogue');
    for (const value of bad) expectRefused(parsePortalCatalogue(change(catalogue(), path, value)), field);
    for (const value of good) expect(parsePortalCatalogue(change(catalogue(), path, value)).ok, String(value)).toBe(true);
  });

  it('refuses a member that is missing and a member that is not listed, at each level, and takes the answer without the change', () => {
    expectRefused(parsePortalCatalogue(change(catalogue(), ['quotas'], undefined)), 'catalogue has no member "quotas"');
    expectRefused(parsePortalCatalogue({ ...catalogue(), prices: [] }), 'catalogue has the member "prices"');
    expectRefused(parsePortalCatalogue(change(catalogue(), ['templates', 0, 'description'], undefined)), 'catalogue.templates[0] has no member "description"');
    expectRefused(parsePortalCatalogue(change(catalogue(), ['templates', 0, 'sizes', 0, 'monthly_cost'], undefined)), 'catalogue.templates[0].sizes[0] has no member "monthly_cost"');
    expectRefused(parsePortalCatalogue(change(catalogue(), ['templates', 0, 'sizes', 0, 'price'], 1)), 'catalogue.templates[0].sizes[0] has the member "price"');
    expectRefused(parsePortalCatalogue(change(catalogue(), ['quotas', 0, 'used'], undefined)), 'catalogue.quotas[0] has no member "used"');
    expect(parsePortalCatalogue(catalogue()).ok).toBe(true);
  });

  it('copies a description in the NFC form, and reads the number minus zero as 0', () => {
    const copy = must(parsePortalCatalogue(change(change(catalogue(), ['templates', 0, 'description'], NFD), ['templates', 0, 'sizes', 0, 'monthly_cost'], -0)));
    expect(copy.templates[0]!.description).toBe(NFC);
    expect(Object.is(copy.templates[0]!.sizes[0]!.monthly_cost, 0)).toBe(true);
  });

  it.each([null, undefined, [], 'text', 7])('refuses %s as the answer', (value) => {
    expect(parsePortalCatalogue(value)).toStrictEqual({ ok: false, code: 'bad_shape', detail: 'catalogue must be a JSON object' });
  });
});
