// scripts/operator/test/evidence-cloud-policy-file.test.ts - the policy file of the mock service, which the evidence of use case 4 (cloud provisioning) reads for the revision of the policy.
// The file system gives a file that cannot be read only by chance, so this file makes the read of that one path fail. Every other path is read as it is. No test uses the network.
import type * as NodeFs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { cloudPolicySha256 } from '../lib/evidence/cloud-provisioning.ts';
import { cloudRun } from './support/evidence-cloud-world.ts';

const fault = vi.hoisted(() => ({ on: true }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();
  const readFileSync = ((path: unknown, ...rest: unknown[]) => {
    if (fault.on && String(path).endsWith('/services/mock-systems/policy/cloud.rego')) throw Object.assign(new Error('a fault of the test'), { code: 'ENOENT' });
    return (actual.readFileSync as (...args: unknown[]) => unknown)(path, ...rest);
  }) as typeof actual.readFileSync;
  return { ...actual, readFileSync };
});

describe('the policy file of the mock service', () => {
  it('shows no decider step for a tenant of the policy engine while the file cannot be read, and needs no file for a tenant with the decision of the mock service', async () => {
    fault.on = true;
    expect(() => cloudPolicySha256()).toThrow();
    const refused = await cloudRun('clean', { decider: 'opa' });
    expect(refused.exit).toBe(2);
    expect(refused.error).toContain('decider: the policy file of the mock service cannot be read, so the revision of a call cannot be checked');
    expect(refused.doc).toBeNull();
    const builtin = await cloudRun('clean');
    expect(builtin.exit, builtin.error).toBe(0);
    expect(builtin.doc).not.toHaveProperty('policy_revision');
  });

  it('reads the file at the first use that succeeds, and shows the step then', async () => {
    fault.on = false;
    const revision = cloudPolicySha256();
    expect(revision).toMatch(/^[0-9a-f]{64}$/);
    const got = await cloudRun('clean', { decider: 'opa' });
    expect(got.exit, got.error).toBe(0);
    expect(got.doc).toMatchObject({ decider: 'opa', policy_revision: revision });
  });
});
