// agents/provisioning-agent/test/propose/surface.test.ts: the names that the propose folder exports, what its sources import, and the times of the job. The service takes its job deadline from this folder,
// and the time that the job keeps for the plan check must be the time that the plan check needs.
import { describe, expect, test } from 'vitest';
import { PLAN_CHECK_RESERVE_MS } from '../../src/check/index.ts';
import * as propose from '../../src/propose/index.ts';
import { CATALOGUE_JOB_TIMEOUT_MS, CONFIRMATION_WAIT_MS, END_TIMEOUT_MS, leastRunMs } from '../../src/subagents/index.ts';
import { expectContained, folderOf } from '../surface.ts';

const folder = folderOf('propose');

describe('the propose folder', () => {
  test('exports these values, and no other', () => {
    expect(Object.keys(propose).sort()).toStrictEqual([
      'PLAN_CHECK_KEEP_MS', 'PROPOSE_DEADLINE_MS', 'PROPOSE_FAILURES', 'ProposeRefusal', 'ROUTE_RESERVE_MS', 'TENANT_RULE', 'failedProvisioning', 'proposedProvisioning', 'reasonOf', 'runPropose',
    ]);
  });

  test('has these source files, and no other', () => {
    expect(folder.files).toStrictEqual(['index.ts', 'ports.ts', 'propose.ts', 'result.ts']);
  });

  test('imports the access, buyer, cloud and protocol folders of the kit and its own files, and nothing else: no other folder of the agent', () => {
    expectContained(folder, ['@vsa/usecase-kit/access', '@vsa/usecase-kit/buyer', '@vsa/usecase-kit/cloud', '@vsa/usecase-kit/protocol']);
  });

  test('keeps for the plan check exactly the time that the plan check needs', () => {
    expect(propose.PLAN_CHECK_KEEP_MS).toBe(PLAN_CHECK_RESERVE_MS);
  });

  test('has a deadline that holds the longest read of the catalogue, the decision route, the plan check, and time to spare', () => {
    const longestRead = CONFIRMATION_WAIT_MS + CATALOGUE_JOB_TIMEOUT_MS + END_TIMEOUT_MS;
    expect(longestRead).toBe(720_000);
    expect(propose.PROPOSE_DEADLINE_MS).toBe(2_400_000);
    expect(propose.PROPOSE_DEADLINE_MS - longestRead - propose.ROUTE_RESERVE_MS - propose.PLAN_CHECK_KEEP_MS).toBe(120_000);
    // The read of the catalogue starts with the time that its run needs at the least.
    expect(propose.PROPOSE_DEADLINE_MS - propose.ROUTE_RESERVE_MS - propose.PLAN_CHECK_KEEP_MS).toBeGreaterThanOrEqual(leastRunMs(CATALOGUE_JOB_TIMEOUT_MS));
  });

  test('gives codes that have the form of a code, and reads every other reason as internal', () => {
    for (const code of propose.PROPOSE_FAILURES) expect(code).toMatch(/^[a-z0-9_]{1,64}$/);
    expect(propose.reasonOf('verdict_denied')).toBe('verdict_denied');
    for (const other of ['Not A Code', '', 7, null, undefined, 'x'.repeat(65)]) expect(propose.reasonOf(other)).toBe('internal');
  });
});
