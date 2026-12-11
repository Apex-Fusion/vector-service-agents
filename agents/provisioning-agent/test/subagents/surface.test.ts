// agents/provisioning-agent/test/subagents/surface.test.ts: the names that the subagents folder exports, and what its sources import. The wiring of the service takes its ports from this folder, so a name
// that leaves it, an import of another folder of the agent, a read of a file, of the environment or of the time of day, or a timer that is not the clock port is a change of its contract.
import { describe, expect, test } from 'vitest';
import * as subagents from '../../src/subagents/index.ts';
import { expectContained, folderOf } from '../surface.ts';

const folder = folderOf('subagents');

describe('the subagents folder', () => {
  test('exports these values, and no other', () => {
    expect(Object.keys(subagents).sort()).toStrictEqual([
      'CATALOGUE_FAILURES', 'CATALOGUE_JOB_TIMEOUT_MS', 'CONFIRMATION_WAIT_MS', 'END_TIMEOUT_MS', 'MIN_CONFIRMATION_WAIT_MS', 'PAUSE_MAX_MS', 'PAUSE_MIN_MS', 'PORTAL_CODES', 'PROVISION_JOB_TIMEOUT_MS',
      'SPECIALIST_OF', 'SUBAGENT_NAMES', 'cloudSystemOf', 'isPauseMs', 'leastRunMs', 'provision', 'readCatalogue',
    ]);
  });

  test('has these source files, and no other', () => {
    expect(folder.files).toStrictEqual(['bookkeeping.ts', 'catalogue.ts', 'index.ts', 'ports.ts', 'provision.ts', 'under.ts']);
  });

  test('imports the access, cloud, janitor and protocol folders of the kit, the types of the fault switch and of the identity client, and its own files, and nothing else', () => {
    expectContained(folder, ['@vsa/usecase-kit/access', '@vsa/usecase-kit/cloud', '@vsa/usecase-kit/janitor', '@vsa/usecase-kit/protocol'], ['@vsa/usecase-kit/fault', '@vsa/id-kit/client']);
  });

  test('names the three subagents, and one specialist for each resource class', () => {
    expect([...subagents.SUBAGENT_NAMES]).toStrictEqual(['catalog-reader', 'compute-provisioner', 'database-provisioner']);
    expect(subagents.SPECIALIST_OF).toStrictEqual({ compute: 'compute-provisioner', database: 'database-provisioner' });
    expect(subagents.cloudSystemOf('prod', 'database')).toBe('cloud-prod-database');
  });

  test('keeps the wait of the pause fault well inside the 300 seconds of a token and inside the job of a specialist', () => {
    expect(subagents.PAUSE_MIN_MS).toBe(1_000);
    expect(subagents.PAUSE_MAX_MS).toBe(240_000);
    expect(subagents.PAUSE_MAX_MS).toBeLessThanOrEqual(300_000 - 60_000);
    expect(subagents.PROVISION_JOB_TIMEOUT_MS).toBe(480_000);
    expect(subagents.PROVISION_JOB_TIMEOUT_MS).toBeGreaterThan(subagents.PAUSE_MAX_MS + 120_000);
    expect(subagents.leastRunMs(subagents.PROVISION_JOB_TIMEOUT_MS)).toBe(630_000);
    for (const [ms, taken] of [[999, false], [1_000, true], [240_000, true], [240_001, false], [1_000.5, false], ['120000', false], [Number.NaN, false]] as const) expect(subagents.isPauseMs(ms)).toBe(taken);
  });
});
