// agents/provisioning-agent/test/execute/surface.test.ts: the names that the execute folder exports, what its sources import, and the times of the job. The times that the fault of the job keeps for its
// plan check and for the call of the specialist must be the times that those two need.
import { describe, expect, test } from 'vitest';
import { PLAN_CHECK_RESERVE_MS } from '../../src/check/index.ts';
import * as execute from '../../src/execute/index.ts';
import { PROPOSE_DEADLINE_MS } from '../../src/propose/index.ts';
import { CATALOGUE_JOB_TIMEOUT_MS, PROVISION_JOB_TIMEOUT_MS, leastRunMs } from '../../src/subagents/index.ts';
import { expectContained, folderOf } from '../surface.ts';

const folder = folderOf('execute');

describe('the execute folder', () => {
  test('exports these values, and no other', () => {
    expect(Object.keys(execute).sort()).toStrictEqual(['EXECUTE_DEADLINE_MS', 'EXECUTE_FAILURES', 'ExecuteRefusal', 'PROVISION_KEEP_MS', 'SWAP_CHECK_KEEP_MS', 'SWAP_FAILURES', 'runExecute', 'swapPlan', 'writeOf']);
  });

  test('has these source files, and no other', () => {
    expect(folder.files).toStrictEqual(['execute.ts', 'index.ts', 'ports.ts', 'swap.ts']);
  });

  test('imports the access, buyer, cloud and protocol folders of the kit, the type of the fault switch, and its own files, and nothing else: no other folder of the agent', () => {
    expectContained(folder, ['@vsa/usecase-kit/access', '@vsa/usecase-kit/buyer', '@vsa/usecase-kit/cloud', '@vsa/usecase-kit/protocol'], ['@vsa/usecase-kit/fault']);
  });

  test('has the deadline of a job of the service, which is the deadline of propose', () => {
    expect(execute.EXECUTE_DEADLINE_MS).toBe(PROPOSE_DEADLINE_MS);
  });

  test('keeps for the call of the specialist the least time of its run, and for the plan check of the fault the time of a hire', () => {
    expect(execute.PROVISION_KEEP_MS).toBe(leastRunMs(PROVISION_JOB_TIMEOUT_MS));
    expect(execute.SWAP_CHECK_KEEP_MS).toBe(PLAN_CHECK_RESERVE_MS);
    // What the fault leaves for its read of the catalogue is at least the least time of that read.
    expect(execute.EXECUTE_DEADLINE_MS - execute.SWAP_CHECK_KEEP_MS - execute.PROVISION_KEEP_MS).toBe(510_000);
    expect(510_000).toBeGreaterThanOrEqual(leastRunMs(CATALOGUE_JOB_TIMEOUT_MS));
  });

  test('gives codes that have the form of a code', () => {
    for (const code of [...execute.EXECUTE_FAILURES, ...execute.SWAP_FAILURES]) expect(code).toMatch(/^[a-z0-9_]{1,64}$/);
  });
});
