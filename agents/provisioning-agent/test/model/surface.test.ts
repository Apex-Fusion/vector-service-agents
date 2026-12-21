// agents/provisioning-agent/test/model/surface.test.ts: the names that the model folder exports, and what its sources import. The wiring of the service takes the two decisions and their inputs from this
// folder, so a name that leaves it, an import that comes in, or a read of a file, of the environment or of the clock is a change of its contract.
import { describe, expect, test } from 'vitest';
import * as model from '../../src/model/index.ts';
import { expectContained, folderOf } from '../surface.ts';

const folder = folderOf('model');

describe('the model folder', () => {
  test('exports these values, and no other', () => {
    expect(Object.keys(model).sort()).toStrictEqual(['ACCEPT_VERDICT_DECISION', 'ROUTE_DECISION', 'SPECIALISTS', 'SPECIALIST_OF_CLASS', 'acceptVerdictInput', 'routeInput']);
  });

  test('has these source files, and no other', () => {
    expect(folder.files).toStrictEqual(['choice.ts', 'index.ts', 'route.ts', 'verdict.ts']);
  });

  test('imports the kit folders of the protocol, the decision and the cloud and its own files, reads nothing and waits for nothing', () => {
    expectContained(folder, ['@vsa/usecase-kit/protocol', '@vsa/usecase-kit/cloud'], ['@vsa/usecase-kit/decision']);
  });
});
