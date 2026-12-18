// agents/provisioning-agent/test/check/surface.test.ts: the names that the check folder exports, and what its sources import. The wiring of the service takes the plan check from this folder, so a name that
// leaves it, an import of another folder of the agent, or a read of a file, of the environment or of the time of day is a change of its contract.
import { describe, expect, test } from 'vitest';
import { ACCEPT_WINDOW_MS, DELIVER_BY_BUFFER_MS } from '@vsa/buyer-core';
import { COUNTERPARTY_REFUSALS } from '@vsa/usecase-kit/protocol';
import * as check from '../../src/check/index.ts';
import { expectContained, folderOf } from '../surface.ts';

const folder = folderOf('check');

describe('the check folder', () => {
  test('exports these values, and no other', () => {
    expect(Object.keys(check).sort()).toStrictEqual(['CODE', 'DESK_FAILURES', 'DESK_READ_BUDGET_MS', 'DESK_WORK_MS', 'NOT_ACCEPTED', 'PLAN_CHECK_CODES', 'PLAN_CHECK_RESERVE_MS', 'judgeVerdict', 'readDesk', 'runPlanCheck']);
  });

  test('has these source files, and no other', () => {
    expect(folder.files).toStrictEqual(['check.ts', 'desk.ts', 'index.ts', 'judge.ts', 'ports.ts']);
  });

  test('imports the buyer, cloud and protocol folders of the kit, buyer-core, the text of service-kit, the hash of vector-read, the types of the hire kit, and its own files, and nothing else', () => {
    expectContained(folder, ['@vsa/usecase-kit/buyer', '@vsa/usecase-kit/cloud', '@vsa/usecase-kit/protocol', '@vsa/buyer-core', '@vsa/service-kit/text', '@vsa/vector-read'], ['@vsa/hire-kit']);
  });

  test('keeps the time of a hire: the work of the desk, the buffer of the delivery and the window of the Accept', () => {
    expect(check.DESK_WORK_MS).toBe(480_000);
    expect(check.PLAN_CHECK_RESERVE_MS).toBe(check.DESK_WORK_MS + DELIVER_BY_BUFFER_MS + ACCEPT_WINDOW_MS);
    expect(check.PLAN_CHECK_RESERVE_MS).toBe(1_260_000);
    expect(check.DESK_READ_BUDGET_MS).toBe(20_000);
  });

  test('gives codes that have the form of a code, with each refusal of a Policy Desk and each code of its own among them', () => {
    for (const code of check.PLAN_CHECK_CODES) expect(code).toMatch(/^[a-z0-9_]{1,64}$/);
    for (const code of [...COUNTERPARTY_REFUSALS['policy-desk'], ...Object.values(check.CODE), ...check.DESK_FAILURES]) expect(check.PLAN_CHECK_CODES).toContain(code);
    expect(new Set(check.PLAN_CHECK_CODES).size).toBe(check.PLAN_CHECK_CODES.length);
  });
});
