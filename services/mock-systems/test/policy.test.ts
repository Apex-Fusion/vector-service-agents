// The folder `policy`: the bundle that Open Policy Agent loads for a tenant whose decider is `opa`. These tests read the files of the folder, and they run no policy: the real program
// runs it, by hand (deploy/server/prove-mock-opa.mjs). They hold what a reader of the evidence relies on: the revision of the bundle is the SHA-256 of the policy file, the service
// names the same value, the bundle owns every path of the program, and the policy reads nothing but its input.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { APPROVAL_CODES, DECIDER_CODES, VERDICT_CODES } from '../src/errors.ts';
import { CLOUD_POLICY_SHA256, OPA_DECISION_PATH } from '../src/opa.ts';

const FOLDER = new URL('../policy/', import.meta.url);
const read = (name: string): Buffer => readFileSync(new URL(name, FOLDER));
const policy = read('cloud.rego').toString('utf8');
/** The policy with no comment: what the program runs. */
const rules = policy.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');
/** The texts of the set that the policy gives the name. */
const setOf = (name: string): string[] => {
  const body = new RegExp(`^${name} := \\{([^}]*)\\}`, 'm').exec(rules)?.[1];
  if (body === undefined) throw new Error(`the policy has no set ${name}`);
  return [...body.matchAll(/"([^"]*)"/g)].map((match) => match[1]!);
};

describe('the bundle of the policy of the cloud systems', () => {
  it('holds the policy file and its manifest, and no other file: the program loads each file of the folder', () => {
    expect(readdirSync(FOLDER).sort()).toEqual(['.manifest', 'cloud.rego']);
  });
  it('has the SHA-256 of the policy file as its revision, and the service names the same value', () => {
    const sha256 = createHash('sha256').update(read('cloud.rego')).digest('hex');
    const manifest = JSON.parse(read('.manifest').toString('utf8')) as Record<string, unknown>;
    expect(manifest.revision).toBe(sha256);
    expect(CLOUD_POLICY_SHA256).toBe(sha256);
    expect(CLOUD_POLICY_SHA256).toMatch(/^[0-9a-f]{64}$/);
  });
  it('names no roots in its manifest, so the bundle owns every path and the program refuses a write of a policy or of data over its API', () => {
    const manifest = JSON.parse(read('.manifest').toString('utf8')) as Record<string, unknown>;
    expect(Object.keys(manifest)).toEqual(['revision']);
  });
});

describe('the policy file', () => {
  it('is the package that the service asks, with the rule of the decision', () => {
    expect(OPA_DECISION_PATH).toBe('/v1/data/cloud/decision');
    expect(rules).toMatch(/^package cloud$/m);
    expect(rules).toMatch(/^decision := /m);
    expect(rules.match(/^package /gm)).toHaveLength(1);
  });
  it('reads nothing but its input: no call to a network, no word of the program or of its host, no clock and no chance', () => {
    // `http.send` would let the policy call any host from inside the network of the mock service.
    expect(rules).not.toContain('http.send');
    for (const reach of ['net.', 'opa.runtime', 'time.', 'rand.', 'uuid.', 'io.jwt', 'crypto.', 'data.', 'import ']) expect(rules, reach).not.toContain(reach);
  });
  it('knows each code of the two checks, and refuses with the codes of a decider and no other', () => {
    expect(setOf('verdict_codes')).toEqual([...VERDICT_CODES]);
    expect(setOf('approval_codes')).toEqual([...APPROVAL_CODES]);
    const named = [...rules.matchAll(/"([a-z]+(?:_[a-z]+)+)"/g)].map((match) => match[1]!).filter((text) => !['needs_approval', 'cost_class'].includes(text));
    expect([...new Set(named)].sort()).toEqual([...DECIDER_CODES].sort());
  });
  it('gives a pass only by the rule that names each condition, and never as the rest of a refusal', () => {
    // The one pass of the file. An `else` with no condition, or a default, would pass a call that no rule named.
    expect(rules.match(/"allow": true/g)).toHaveLength(1);
    expect(rules).toMatch(/\} else := \{"allow": true\} if \{\n\twell_formed\n\tallowed\n\}/);
    expect(rules).not.toMatch(/^default /m);
  });
});
