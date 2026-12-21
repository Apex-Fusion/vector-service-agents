// packages/usecase-kit/test/cloud/surface.test.ts: the folder is the subpath `@vsa/usecase-kit/cloud`, and it has the shape that the package asks of a folder: it imports the protocol folder and no other
// folder, it reads no key file and no environment variable, and it opens no connection. It loads with vitest, with Node type stripping and with tsx, so that no type is imported as a value.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as byName from '@vsa/usecase-kit/cloud';
import * as byPath from '../../src/cloud/index.ts';

const PACKAGE = fileURLToPath(new URL('../../', import.meta.url));
const FOLDER = join(PACKAGE, 'src', 'cloud');
const files = readdirSync(FOLDER).filter((name) => name.endsWith('.ts'));

/** Runs Node in the package folder and returns what it prints. The flag for type stripping is in the arguments, so that a Node 22 version before 22.18 runs a .ts file too. */
function node(args: readonly string[]): string {
  return execFileSync(process.execPath, ['--no-warnings', ...args], { cwd: PACKAGE, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

const NAMES = [
  'CATALOGUE_MEMBERS', 'CLOUD_CAPABILITIES', 'CLOUD_PLAN_MEMBERS', 'CLOUD_PLAN_SCHEMA', 'COST_CLASSES', 'ENVIRONMENTS', 'MAX_CATALOGUE_TEMPLATES', 'MAX_CLOUD_UNITS', 'MAX_MONTHLY_COST',
  'MAX_POLICY_RULES', 'MAX_REASON_CHARS', 'MAX_REQUEST_TEXT_CHARS', 'MAX_RULE_CHARS', 'MAX_TEMPLATE_SIZES', 'MAX_VERDICT_REASONS', 'MAX_VERDICT_RESULT_CHARS', 'PLAN_MEMBERS', 'POLICY_DESK_CLAIM',
  'POLICY_SET_MEMBERS', 'PROVISIONING_CLAIM', 'PROVISIONING_REQUEST_MEMBERS', 'QUOTA_MEMBERS', 'RESOURCE_CLASSES', 'RULE_MEMBERS', 'SIZE_MEMBERS', 'TEMPLATE_MEMBERS', 'VERDICTS', 'VERDICT_DECISION',
  'VERDICT_MEMBERS', 'VERDICT_RECORD_MEMBERS', 'VERDICT_SCHEMA', 'buildCloudPlanDocument', 'checkVerdictForPlan', 'parseCloudPlanDocument', 'parsePlan', 'parsePolicyRules', 'parsePolicySet',
  'parsePortalCatalogue', 'parseProvisioningFields', 'parseProvisioningRequest', 'parseVerdict', 'parseVerdictRecord', 'parseVerdictText', 'planSha256', 'policySetSha256',
];

describe('the subpath @vsa/usecase-kit/cloud', () => {
  it('is the folder src/cloud, and it exports these values and no other', () => {
    expect(byName.PROVISIONING_CLAIM).toBe(byPath.PROVISIONING_CLAIM);
    expect(byName.parsePlan).toBe(byPath.parsePlan);
    expect(Object.keys(byName).sort()).toStrictEqual(NAMES);
  });

  it('exports no helper of its parsers: the rules of an identifier and of a decision stay inside', () => {
    for (const name of ['parseId', 'parseText', 'parseOneDecision', 'SIGNATURE']) expect(Object.keys(byName)).not.toContain(name);
  });

  it('loads with Node type stripping and with tsx, and gives the same names', () => {
    // The folder is loaded in a new Node process on purpose: the test exercises the loading boundary, so a static import of vitest cannot stand in for it.
    const script = "const m = await import('@vsa/usecase-kit/cloud'); console.log(Object.keys(m).sort().join(','));";
    expect(node(['--experimental-strip-types', '--input-type=module', '-e', script])).toBe(NAMES.join(','));
    expect(node(['--import', 'tsx', '--input-type=module', '-e', script])).toBe(NAMES.join(','));
  }, 60_000);
});

describe('the files of the folder', () => {
  it('are one file for each part', () => {
    expect([...files].sort()).toStrictEqual(['catalogue.ts', 'claims.ts', 'decision.ts', 'document.ts', 'ids.ts', 'index.ts', 'plan.ts', 'policy.ts', 'request.ts', 'verdict.ts']);
  });

  it.each(files)('%s imports the protocol folder and the files of this folder, and no other folder of the package', (name) => {
    const text = readFileSync(join(FOLDER, name), 'utf8');
    for (const match of text.matchAll(/(?:from|import)\s+'([^']+)'/g)) {
      const specifier = match[1]!;
      const allowed = specifier.startsWith('./') || specifier === '../protocol/index.ts';
      expect(allowed, `${name} imports ${specifier}`).toBe(true);
    }
  });

  it.each(files)('%s reads no environment variable and no file, makes no connection, and does not read the clock', (name) => {
    const text = readFileSync(join(FOLDER, name), 'utf8');
    for (const forbidden of ['process.env', 'node:fs', 'readFileSync', 'writeFileSync', 'node:child_process', 'node:http', 'node:https', 'node:net', 'node:dns', 'fetch(', 'Date.now', 'new Date()', 'Math.random']) {
      expect(text.includes(forbidden), `${name} uses ${forbidden}`).toBe(false);
    }
  });
});
