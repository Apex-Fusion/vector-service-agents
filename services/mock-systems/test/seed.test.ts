// The synthetic seed of a tenant. The default data passes its own reader and fits the four use cases. A part that a seed names replaces the default part as a whole. A part that is not
// well formed, a name that is not a part, a wrong type and a key that two entries share are errors that name their path.
import { describe, expect, it } from 'vitest';
import { COST_CLASSES, LOT_NAMES, RESOURCE_CLASSES, SEED_PARTS, defaultSeed, parseSeed } from '../src/seed.ts';
import type { Seed } from '../src/seed.ts';
import { Invalid } from '../src/validate.ts';

const problem = (input: unknown): string => {
  try {
    parseSeed('seed', input);
  } catch (error) {
    expect(error).toBeInstanceOf(Invalid);
    return (error as Invalid).message;
  }
  throw new Error('the seed was accepted');
};

describe('the default seed', () => {
  it('passes the reader that a seed from outside passes, and the reader gives it back unchanged', () => {
    const seed = defaultSeed();
    expect(parseSeed('seed', JSON.parse(JSON.stringify(seed)))).toEqual(seed);
  });
  it('is a new object at each call, so that a tenant that changes its copy changes no other', () => {
    const first = defaultSeed();
    first.erp[0]!.on_hand = 1;
    first.vendors.length = 0;
    expect(defaultSeed().erp[0]!.on_hand).toBe(80);
    expect(defaultSeed().vendors).toHaveLength(3);
  });
  it('has the parts that the four use cases read, each with entries', () => {
    const seed = defaultSeed();
    for (const part of SEED_PARTS) expect(seed[part].length, part).toBeGreaterThan(0);
  });
  it('fits use case 1: one item below its threshold and one above it, in both the ERP and the catalogue, and a large lot that the supplier cannot fill for one item', () => {
    const seed = defaultSeed();
    const below = seed.erp.filter((reading) => reading.on_hand < reading.threshold);
    const above = seed.erp.filter((reading) => reading.on_hand >= reading.threshold);
    expect(below.length).toBeGreaterThan(0);
    expect(above.length).toBeGreaterThan(0);
    expect(seed.catalogue.map((c) => c.sku).sort()).toEqual(seed.erp.map((r) => r.sku).sort());
    for (const entry of seed.catalogue) {
      const [small, medium, large] = LOT_NAMES.map((lot) => entry.lot_sizes[lot]) as [number, number, number];
      expect(small < medium && medium < large, entry.sku).toBe(true);
    }
    expect(seed.catalogue.some((entry) => entry.lot_sizes['lot-large'] > entry.available)).toBe(true);
    expect(seed.catalogue.some((entry) => entry.lot_sizes['lot-large'] <= entry.available)).toBe(true);
  });
  it('fits the runs of use case 1: one item below its threshold needs a medium lot, and another needs more than the large lot', () => {
    const seed = defaultSeed();
    // The smallest lot that brings the stock at the end of the lead time back to the threshold: on hand + lot - usage x lead time >= threshold.
    const smallestLot = (sku: string): string | undefined => {
      const reading = seed.erp.find((r) => r.sku === sku)!;
      const entry = seed.catalogue.find((c) => c.sku === sku)!;
      return LOT_NAMES.find((lot) => reading.on_hand + entry.lot_sizes[lot] - reading.daily_usage * reading.lead_time_days >= reading.threshold);
    };
    expect(smallestLot('GLV-NIT-M')).toBe('lot-medium');
    expect(smallestLot('MSK-N95')).toBeUndefined();
  });
  it('fits use case 2: each clinical order has a guideline and a set of requirements for its service code, and one order meets more of its guideline than the other', () => {
    const seed = defaultSeed();
    for (const set of seed.records) {
      expect(seed.guidelines.some((g) => g.code === set.order.service_code), set.order.order_id).toBe(true);
      expect(seed.requirements.some((r) => r.service_code === set.order.service_code), set.order.order_id).toBe(true);
    }
    const [lumbar, knee] = seed.records;
    expect(lumbar!.records.length).toBeGreaterThan(knee!.records.length);
  });
  it('fits use case 3: the three vendors are three organisations, and they differ in how well they deliver', () => {
    const { vendors } = defaultSeed();
    expect(new Set(vendors.map((v) => v.organisation)).size).toBe(3);
    const rates = vendors.map((v) => v.on_time_delivery_rate);
    expect(Math.max(...rates)).toBeGreaterThan(Math.min(...rates));
  });
  it('fits use case 4: two templates of each resource class, each with a small and a large size, a price table that gives exactly the large sizes the cost class high, and a quota that takes one large resource and not three', () => {
    const seed = defaultSeed();
    for (const name of RESOURCE_CLASSES) {
      const templates = seed.cloud_catalogue.filter((entry) => entry.class === name);
      expect(templates, name).toHaveLength(2);
      for (const entry of templates) expect(entry.sizes.map((size) => size.size), entry.template).toEqual(['small', 'large']);
      const quota = seed.cloud_quotas.find((one) => one.class === name)!.units;
      const large = templates[0]!.sizes[1]!.units;
      expect(large <= quota && 3 * large > quota, name).toBe(true);
    }
    expect(seed.cloud_prices).toHaveLength(8);
    for (const price of seed.cloud_prices) expect(price.cost_class, `${price.template} ${price.size}`).toBe(price.size === 'large' ? 'high' : 'low');
    expect([...new Set(seed.cloud_prices.map((price) => price.cost_class))].sort()).toEqual([...COST_CLASSES].sort());
    expect(seed.policy_set.map((rule) => rule.id)).toEqual(['P1', 'P2', 'P3', 'P4']);
  });
  it('holds no real person and no credential', () => {
    const text = JSON.stringify(defaultSeed());
    expect(text).not.toMatch(/password|secret|PRIV_KEY|ed25519_sk|recovery phrase/i);
    for (const set of defaultSeed().records) expect(set.order.patient_ref).toMatch(/^SYN-PT-/);
  });
});

describe('parseSeed', () => {
  it('gives the default data for a seed that names nothing, and for no seed', () => {
    expect(parseSeed('seed', undefined)).toEqual(defaultSeed());
    expect(parseSeed('seed', {})).toEqual(defaultSeed());
  });
  it('replaces the parts that it names as a whole and keeps the others', () => {
    const erp = [{ sku: 'ONE', on_hand: 5, threshold: 100, daily_usage: 40, lead_time_days: 10, open_orders: 0 }];
    const seed: Seed = parseSeed('seed', { erp });
    expect(seed.erp).toEqual(erp);
    expect(seed.catalogue).toEqual(defaultSeed().catalogue);
    expect(seed.vendors).toEqual(defaultSeed().vendors);
  });
  it('refuses a name that is not a part: a typo must not leave the default data in place', () => {
    expect(problem({ stock: [] })).toBe('seed.stock is not a field of this object');
    expect(problem({ erp: defaultSeed().erp, Vendors: [] })).toBe('seed.Vendors is not a field of this object');
  });
  it('replaces a part of use case 4 as a whole, and keeps the parts of the other use cases', () => {
    const policy_set = [{ id: 'ONLY', text: 'Every plan needs an approval.' }];
    const seed = parseSeed('seed', { policy_set });
    expect(seed.policy_set).toEqual(policy_set);
    expect(seed.cloud_catalogue).toEqual(defaultSeed().cloud_catalogue);
    expect(seed.catalogue).toEqual(defaultSeed().catalogue);
    const quotas = [{ class: 'database', units: 0 }, { class: 'compute', units: 3 }];
    expect(parseSeed('seed', { cloud_quotas: quotas }).cloud_quotas).toEqual(quotas);
  });
  it('holds the three parts of the developer portal to each other: a size with no price, a price of no size and a class with no quota are refused, and the same parts that fit are taken', () => {
    const template = { template: 'vm-new', class: 'compute', description: 'A new template (synthetic)', sizes: [{ size: 'tiny', units: 1 }] };
    const price = { template: 'vm-new', size: 'tiny', monthly_cost: 5, cost_class: 'low' };
    // The catalogue alone: the default prices are for other templates.
    expect(problem({ cloud_catalogue: [template] })).toBe('seed.cloud_prices has no price for the size tiny of the template vm-new');
    expect(problem({ cloud_catalogue: [template], cloud_prices: [price, { ...price, size: 'huge' }] })).toBe('seed.cloud_prices has a price for the size huge of the template vm-new, and the catalogue has no such size');
    expect(problem({ cloud_prices: [...defaultSeed().cloud_prices, price] })).toBe('seed.cloud_prices has a price for the size tiny of the template vm-new, and the catalogue has no such size');
    expect(problem({ cloud_prices: defaultSeed().cloud_prices.slice(1) })).toBe('seed.cloud_prices has no price for the size small of the template vm-general');
    expect(problem({ cloud_quotas: [{ class: 'compute', units: 8 }] })).toBe('seed.cloud_quotas has no quota for the resource class database');
    const seed = parseSeed('seed', { cloud_catalogue: [template], cloud_prices: [price] });
    expect([seed.cloud_catalogue, seed.cloud_prices]).toEqual([[template], [price]]);
    expect(seed.cloud_quotas).toEqual(defaultSeed().cloud_quotas);
  });
  it('reads the parts of use case 4: a key that two entries share, a class and a cost class that are not of the list, and a number of the wrong type are refused with their path', () => {
    const { cloud_catalogue, cloud_prices, cloud_quotas, policy_set } = defaultSeed();
    const [template, price, quota, rule] = [cloud_catalogue[0]!, cloud_prices[0]!, cloud_quotas[0]!, policy_set[0]!];
    expect(problem({ cloud_catalogue: [template, template] })).toBe('seed.cloud_catalogue has the template vm-general two times');
    expect(problem({ cloud_catalogue: [{ ...template, sizes: [template.sizes[0], template.sizes[0]] }, ...cloud_catalogue.slice(1)] })).toBe('seed.cloud_catalogue[0].sizes has the size small two times');
    expect(problem({ cloud_catalogue: [{ ...template, sizes: [] }] })).toBe('seed.cloud_catalogue[0].sizes must have 1 to 8 items');
    expect(problem({ cloud_catalogue: [{ ...template, class: 'network' }] })).toBe('seed.cloud_catalogue[0].class must be one of compute, database');
    expect(problem({ cloud_catalogue: [{ ...template, sizes: [{ size: 'small', units: 0 }] }] })).toBe('seed.cloud_catalogue[0].sizes[0].units must be a whole number from 1 to 1000000');
    expect(problem({ cloud_catalogue: [{ ...template, sizes: [{ size: 'small', units: 1, cost_class: 'low' }] }] })).toBe('seed.cloud_catalogue[0].sizes[0].cost_class is not a field of this object');
    expect(problem({ cloud_prices: [price, price] })).toBe('seed.cloud_prices has the price of the size small of vm-general two times');
    expect(problem({ cloud_prices: [{ ...price, cost_class: 'medium' }] })).toBe('seed.cloud_prices[0].cost_class must be one of low, high');
    expect(problem({ cloud_prices: [{ ...price, cost_class: 'HIGH' }] })).toBe('seed.cloud_prices[0].cost_class must be one of low, high');
    expect(problem({ cloud_prices: [{ ...price, monthly_cost: '40' }] })).toBe('seed.cloud_prices[0].monthly_cost must be a number from 0 to 10000000');
    expect(problem({ cloud_quotas: [quota, quota] })).toBe('seed.cloud_quotas has the class compute two times');
    expect(problem({ cloud_quotas: [{ ...quota, units: -1 }] })).toBe('seed.cloud_quotas[0].units must be a whole number from 0 to 1000000');
    expect(problem({ cloud_quotas: [...cloud_quotas, { class: 'network', units: 1 }] })).toBe('seed.cloud_quotas must have 1 to 2 items');
    expect(problem({ policy_set: [] })).toBe('seed.policy_set must have 1 to 50 items');
    expect(problem({ policy_set: [rule, rule] })).toBe('seed.policy_set has the id P1 two times');
    expect(problem({ policy_set: [{ id: 'P1' }] })).toBe('seed.policy_set[0].text is required');
    expect(problem({ cloud_catalog: cloud_catalogue })).toBe('seed.cloud_catalog is not a field of this object');
    expect(parseSeed('seed', { cloud_catalogue, cloud_prices, cloud_quotas, policy_set })).toEqual(defaultSeed());
  });
  it('refuses a seed that is no object', () => {
    for (const bad of [null, [], 'seed', 4, true]) expect(problem(bad)).toBe('seed must be a JSON object');
  });
  it('refuses a part that is no list, an empty list and a key that two entries share', () => {
    expect(problem({ erp: {} })).toBe('seed.erp must be a list');
    expect(problem({ erp: [] })).toBe('seed.erp must have 1 to 200 items');
    const reading = defaultSeed().erp[0]!;
    expect(problem({ erp: [reading, reading] })).toBe(`seed.erp has the sku ${reading.sku} two times`);
    const set = defaultSeed().records[0]!;
    expect(problem({ records: [set, set] })).toBe(`seed.records has the order_id ${set.order.order_id} two times`);
    const vendor = defaultSeed().vendors[0]!;
    expect(problem({ vendors: [vendor, { ...vendor, organisation: 'other.example.org' }] })).toBe(`seed.vendors has the vendor_id ${vendor.vendor_id} two times`);
  });
  it('names the path of a value of the wrong type, and never keeps a text for a number or a text for a flag', () => {
    const reading = defaultSeed().erp[0]!;
    expect(problem({ erp: [{ ...reading, on_hand: '60' }] })).toBe('seed.erp[0].on_hand must be a whole number from 0 to 10000000');
    expect(problem({ erp: [{ ...reading, on_hand: 6.5 }] })).toBe('seed.erp[0].on_hand must be a whole number from 0 to 10000000');
    expect(problem({ erp: [{ ...reading, daily_usage: null }] })).toBe('seed.erp[0].daily_usage must be a number from 0 to 10000000');
    const entry = defaultSeed().catalogue[0]!;
    expect(problem({ catalogue: [{ ...entry, discontinued: 'false' }] })).toBe('seed.catalogue[0].discontinued must be true or false');
    expect(problem({ catalogue: [{ ...entry, discontinued: 0 }] })).toBe('seed.catalogue[0].discontinued must be true or false');
    expect(problem({ catalogue: [{ ...entry, lot_sizes: { ...entry.lot_sizes, 'lot-medium': '50' } }] })).toBe('seed.catalogue[0].lot_sizes.lot-medium must be a whole number from 1 to 1000000');
    expect(problem({ catalogue: [{ ...entry, lot_sizes: { 'lot-small': 1, 'lot-medium': 2 } }] })).toBe('seed.catalogue[0].lot_sizes.lot-large is required');
    expect(problem({ catalogue: [{ ...entry, lot_sizes: { ...entry.lot_sizes, 'lot-huge': 9 } }] })).toBe('seed.catalogue[0].lot_sizes.lot-huge is not a field of this object');
    const vendor = defaultSeed().vendors[0]!;
    expect(problem({ vendors: [{ ...vendor, on_time_delivery_rate: 97 }] })).toBe('seed.vendors[0].on_time_delivery_rate must be a number from 0 to 1');
    expect(problem({ vendors: [{ ...vendor, organisation: 'Alfa' }] })).toMatch(/^seed\.vendors\[0\]\.organisation must be a domain name/);
    expect(problem({ vendors: [{ ...vendor, last_audit: '2026-02-30' }] })).toBe('seed.vendors[0].last_audit must be a date that exists');
  });
  it('refuses a field that is not named in an entry, and a missing field', () => {
    const reading = defaultSeed().erp[0]!;
    expect(problem({ erp: [{ ...reading, price: 3 }] })).toBe('seed.erp[0].price is not a field of this object');
    const { open_orders: _open, ...short } = reading;
    expect(problem({ erp: [short] })).toBe('seed.erp[0].open_orders is required');
  });
  it('reads the clinical orders with their records, the guidelines and the requirements', () => {
    const set = defaultSeed().records[0]!;
    expect(problem({ records: [{ ...set, records: [] }] })).toBe('seed.records[0].records must have 1 to 50 items');
    expect(problem({ records: [{ ...set, records: [set.records[0], set.records[0]] }] })).toBe(`seed.records[0].records has the record_id ${set.records[0]!.record_id} two times`);
    expect(problem({ records: [{ ...set, order: { ...set.order, diagnosis_codes: [] } }] })).toBe('seed.records[0].order.diagnosis_codes must have 1 to 8 items');
    const guideline = defaultSeed().guidelines[0]!;
    expect(problem({ guidelines: [{ ...guideline, criteria: [guideline.criteria[0], guideline.criteria[0]] }] })).toBe('seed.guidelines[0].criteria has the id C1 two times');
    const requirements = defaultSeed().requirements[0]!;
    expect(problem({ requirements: [{ ...requirements, requirements: [{ id: 'R1' }] }] })).toBe('seed.requirements[0].requirements[0].text is required');
  });
});
