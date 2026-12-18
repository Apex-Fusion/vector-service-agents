// agents/policy-desk/test/spec.test.ts
// specs/policy-desk.md, held to the code: the frame of the page, the terms, the two examples, the table of the hook, the table of the errors, the claim, the fault switch, the gaps and the links. A
// number or a name on the page is a constant of the code or a value that a test of the job gives, so a change of one is a change of this test too. Nothing here uses the network.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { RESERVATION_MS } from '@vsa/service-kit';
import { SHARED_CHECK_NAMES } from '@vsa/usecase-kit/checks';
import { CLOUD_CAPABILITIES, MAX_REASON_CHARS, MAX_VERDICT_REASONS, POLICY_DESK_CLAIM, VERDICT_SCHEMA, checkVerdictForPlan, parseVerdictText } from '@vsa/usecase-kit/cloud';
import { HIRE_MIN_MS } from '@vsa/usecase-kit/decision';
import { COUNTERPARTY_REFUSALS, ERROR_STATUS, FAULT_MODES, MAX_REQUEST_BYTES, PLANCHECK_SCHEMA, accepted } from '@vsa/usecase-kit/protocol';
import { HOOK_READS, PASSED_CHECKS_TTL_MS } from '../src/checks/index.ts';
import { RUNTIME_MARGIN_MS, VERDICT_REFUSAL_STATUS } from '../src/job/index.ts';
import { GAPS } from '../src/serve/gaps.ts';
import { SPEC_URL, TEMPLATE_ENV, manifestFromEnv } from '../src/serve/manifest.ts';
import { parsePlanCheckRequest } from '../src/serve/server.ts';
import {
  BOND_LOVELACE, CALL_TIMEOUT_MS, CHECKS_READ_BUDGET_DEFAULT_MS, CHECKS_READ_BUDGET_MAX_MS, CHECKS_READ_BUDGET_MIN_MS, HOOK_READS_LIMIT_MS, JOB_DEADLINE_MS, MIN_PROCESSING_WINDOW_MS, PRICE_LOVELACE,
  RUNTIME_PRECHECK_WAIT_MS,
} from '../src/serve/settings.ts';
import { makeRig } from './job/rig.ts';
import { ADVERT_MODEL, PROD_PLAN_VALUE, approvalChoice, decisionOf, messageOf, planOf } from './job/samples.ts';

const root = new URL('../../../', import.meta.url);
const page = readFileSync(new URL('specs/policy-desk.md', root), 'utf8');
/** The text under a heading of the second level, up to the next one. */
const section = (heading: string): string => (page.split(`\n## ${heading}\n`)[1] ?? '').split('\n## ')[0] ?? '';
/** The text under a heading of the third level of Interface, up to the next heading. */
const part = (heading: string): string => (section('Interface').split(`\n### ${heading}\n`)[1] ?? '').split('\n### ')[0] ?? '';
/** The JSON blocks of a text, in order. */
const jsonBlocks = (text: string): string[] => [...text.matchAll(/```json\n([\s\S]*?)\n```/g)].map((match) => match[1] ?? '');
/** The rows of the tables of a text, as cells, without the header and the rule under it. */
const rows = (text: string): string[][] =>
  text.split('\n').filter((line) => line.startsWith('| ') && !line.startsWith('|---')).map((line) => line.slice(2, -2).split(' | '));
const HEADINGS = [
  'Status', 'Identity', 'Capability id', 'Terms', 'Interface', 'What the receipt commits to', 'Claim statements', 'Fault switch', 'Operator and data handling', 'Known gaps', 'How to hire it',
  'Changelog', 'Links',
];

describe('specs/policy-desk.md: the frame', () => {
  test('the page has the thirteen headings of its profile in order, and Interface has the five parts that the tests below read', () => {
    expect([...page.matchAll(/^## (.+)$/gm)].map((match) => match[1])).toStrictEqual(HEADINGS);
    expect([...section('Interface').matchAll(/^### (.+)$/gm)].map((match) => match[1])).toStrictEqual(['Request', 'What it checks before the Claim', 'What it does', 'Response', 'Errors']);
  });

  test('the title, the capability, the model and the status are those of the manifest, and no word of a later status stands outside the one sentence that denies it', () => {
    const template = manifestFromEnv(TEMPLATE_ENV);
    expect(page.startsWith(`# ${template.name}\n`)).toBe(true);
    expect(page.split('\n')[2]).toContain(`\`${CLOUD_CAPABILITIES.check}\``);
    expect(section('Capability id').split('\n')[1]).toBe(`\`${template.capability_id}\``);
    expect(section('Capability id')).toContain(`is \`${ADVERT_MODEL}\`.`);
    expect(section('Status').split('\n')).toContain(`PROPOSED (built, not deployed). Since ${template.status.since}.`);
    expect(template.status.chip).toBe('proposed');
    // The sentence of the profile that denies the two later states, and its two words in capitals, which stand nowhere else on the page.
    const denial = 'Nothing on this page is LIVE or DEPLOYED.';
    const words = denial.match(/\b[A-Z]{4,}\b/g) ?? [];
    expect(words).toHaveLength(2);
    expect(section('Status')).toContain(denial);
    for (const word of words) expect(page.replace(denial, '').split(/\b/), word).not.toContain(word);
    expect(section('Identity')).toContain('\nThis agent has no registry record yet.\n');
    expect(page).not.toMatch(/[\u2013\u2014]/);
    expect(SPEC_URL.endsWith('/specs/policy-desk.md')).toBe(true);
  });

  test('the Changelog is the version of the manifest, and the Links name files that exist', () => {
    expect(section('Changelog')).toContain(`- ${manifestFromEnv(TEMPLATE_ENV).version}, 2026-12-10: built`);
    const links = [...section('Links').matchAll(/\]\((\.\.\/[^)]+)\)/g)].map((match) => match[1] ?? '');
    expect(links).toStrictEqual(['../agents/policy-desk/agent.json.template', '../agents/policy-desk', '../services/mock-systems']);
    for (const link of links) expect(existsSync(fileURLToPath(new URL(link.slice(3), root))), link).toBe(true);
  });
});

describe('specs/policy-desk.md: the Terms', () => {
  test('the three rows of price and bonds, and the lock, are the constants of the code and the terms of the manifest', () => {
    const printed = (lovelace: number): string => (lovelace / 1_000_000).toFixed(6);
    const terms = rows(section('Terms'));
    for (const [label, lovelace] of [['Price', PRICE_LOVELACE], ['Supplier bond', BOND_LOVELACE], ['Buyer bond', BOND_LOVELACE]] as const) {
      expect(terms, label).toContainEqual([label, String(lovelace), printed(lovelace)]);
    }
    const lock = PRICE_LOVELACE + 2 * BOND_LOVELACE;
    expect(terms).toContainEqual(['Locked by the buyer (price and both bonds)', String(lock), printed(lock)]);
    const manifest = manifestFromEnv(TEMPLATE_ENV);
    expect([manifest.terms.price_lovelace, manifest.terms.supplier_bond_lovelace, manifest.terms.buyer_bond_lovelace]).toStrictEqual([PRICE_LOVELACE, BOND_LOVELACE, BOND_LOVELACE]);
    expect(section('Terms')).toContain(`locks its price and both bonds: ${lock / 1_000_000} units at the listed terms`);
  });

  test('the limits are the constants of the code: the window, the deadline of the hire, the request, the reservation, the budget of a read and the timeout of a call', () => {
    const terms = section('Terms');
    expect(terms).toContain(`| Processing window, advert \`max_processing_ms\` | ${MIN_PROCESSING_WINDOW_MS} ms |`);
    expect(terms).toContain(`${JOB_DEADLINE_MS} ms after the request arrives, or ${RUNTIME_MARGIN_MS} ms before \`deliver_by\`, whichever is earlier`);
    expect(terms).toContain(`published limit of ${MAX_REQUEST_BYTES} bytes of wire payload`);
    expect(terms).toContain(`reserves the job slot for ${RESERVATION_MS / 1000} s`);
    expect(terms).toContain(`${CHECKS_READ_BUDGET_DEFAULT_MS} ms by default, from ${CHECKS_READ_BUDGET_MIN_MS} to ${CHECKS_READ_BUDGET_MAX_MS} ms. The hook makes ${HOOK_READS} timed reads, and ${HOOK_READS} reads of the widest budget stay under ${HOOK_READS_LIMIT_MS} ms`);
    expect(terms).toContain(`${CALL_TIMEOUT_MS} ms each at most`);
  });
});

describe('specs/policy-desk.md: the request and the hook', () => {
  test('the example is the message of the samples of the job, the service takes it, and the tables list the members of the message and of the plan in their order', () => {
    const [example] = jsonBlocks(part('Request'));
    expect(example).toBe(JSON.stringify(messageOf(), null, 2));
    expect(parsePlanCheckRequest(example ?? '')).toStrictEqual(messageOf());
    const members = rows(part('Request')).map(([name]) => name).filter((name) => name !== 'Member' && name !== 'Member of the plan');
    const message = JSON.parse(example ?? '{}') as { plan: object };
    expect(members).toStrictEqual([...Object.keys(message), ...Object.keys(message.plan)].map((name) => `\`${name}\``));
    expect(part('Request')).toContain(`| \`schema\` | \`${PLANCHECK_SCHEMA}\` |`);
  });

  test('the 6 checks are the shared checks of the kit in their order, with the 6 refusal codes of the kit in their order, each with the status of the protocol', () => {
    const table = rows(part('What it checks before the Claim')).filter(([first]) => /^\d+$/.test(first ?? ''));
    expect(table.map(([, check]) => check)).toStrictEqual(SHARED_CHECK_NAMES['policy-desk'].map((name) => `\`${name}\``));
    expect(table.map(([, , code]) => code)).toStrictEqual(COUNTERPARTY_REFUSALS['policy-desk'].map((code) => `\`${code}\``));
    for (const [, , code, status] of table) expect(status, code).toBe(String(ERROR_STATUS[(code ?? '').replaceAll('`', '') as keyof typeof ERROR_STATUS]));
    const text = part('What it checks before the Claim');
    expect(text).toContain(`makes ${table.length} checks`);
    expect(text).toContain(`keeps the record of the checks for ${PASSED_CHECKS_TTL_MS / 1000} s, and it reserves the job slot for that escrow for ${RESERVATION_MS / 1000} s`);
    expect(text).toContain(`The runtime waits ${RUNTIME_PRECHECK_WAIT_MS} ms for the hook`);
    expect(text).toContain(`The hook makes ${HOOK_READS} timed reads`);
    expect(text).toContain(`${ERROR_STATUS.check_unavailable} \`check_unavailable\``);
  });
});

describe('specs/policy-desk.md: the job, the response and the errors', () => {
  test('the example is the verdict that the job gives for the request of the page, and the members of the table are its members in their order', async () => {
    const rig = makeRig();
    const verdict = await rig.run();
    const [example] = jsonBlocks(part('Response'));
    expect(example).toBe(JSON.stringify(verdict, null, 2));
    // The page shows the verdict with line breaks. The bytes that the job answers are the same document serialised once, and the parser of a reader takes them.
    const bytes = JSON.stringify(JSON.parse(example ?? '{}'));
    const read = parseVerdictText(bytes);
    expect(read.ok && JSON.stringify(read.value)).toBe(bytes);
    if (read.ok) expect(checkVerdictForPlan(read.value, planOf()).ok).toBe(true);
    const members = rows(part('Response')).map(([name]) => name).filter((name) => name !== 'Member');
    expect(members).toStrictEqual(Object.keys(verdict).map((name) => `\`${name}\``));
    expect(part('Response')).toContain(`\`schema\` is \`${VERDICT_SCHEMA}\`.`);
    expect(part('Response')).toContain(`at most ${MAX_VERDICT_REASONS} texts of 1 to ${MAX_REASON_CHARS} characters`);
    expect(part('Response').startsWith('\n`schema`')).toBe(true);
  });

  test('What it does names the limits of the job as the code has them, and each code that it names has the status of the protocol', () => {
    const text = part('What it does');
    expect(text).toContain(`The hire ends ${JOB_DEADLINE_MS} ms after the request arrives, or ${RUNTIME_MARGIN_MS} ms before \`deliver_by\` when that is earlier, and it does not start with less than ${HIRE_MIN_MS} ms left for it`);
    expect(text).toContain(`at most ${MAX_VERDICT_REASONS} reasons, each of 1 to ${MAX_REASON_CHARS} characters`);
    expect(text).toContain(`With less than ${RUNTIME_MARGIN_MS} ms left before \`deliver_by\`, the job ends with \`deadline\` (${VERDICT_REFUSAL_STATUS.deadline})`);
    const named = [...text.matchAll(/`([a-z_]+)` \((\d{3})\)/g)].map((match) => [match[1], Number(match[2])] as const);
    expect(named.length).toBeGreaterThanOrEqual(7);
    for (const [code, status] of named) expect(status, code).toBe(ERROR_STATUS[code as keyof typeof ERROR_STATUS]);
    for (const code of ['precheck_missing', 'svid_failed', 'mock_system_failed', 'inference_failed', 'model_output_invalid', 'internal', 'deadline']) expect(named.map(([name]) => name), code).toContain(code);
  });

  test('the table of the errors gives every code under the status of the protocol, and it holds the codes of the hook and of the job, and no code of another agent', () => {
    const table = rows(part('Errors')).filter(([status]) => /^\d{3}, /.test(status ?? ''));
    const listed = table.flatMap(([status, codes]) => [...(codes ?? '').matchAll(/`([a-z_]+)`(?= \(|,|$)/g)].map((match) => [match[1] ?? '', Number((status ?? '').slice(0, 3))] as const));
    // The two codes that the server of the service kit gives and the protocol does not list: the context headers and a route that does not exist.
    const statusOf: Readonly<Record<string, number>> = { ...ERROR_STATUS, bad_context: 400, not_found: 404 };
    for (const [code, status] of listed) expect(status, code).toBe(statusOf[code]);
    const names = listed.map(([code]) => code).sort();
    expect(new Set(names).size).toBe(names.length);
    expect(names).toStrictEqual([
      ...new Set([...Object.keys(VERDICT_REFUSAL_STATUS), ...COUNTERPARTY_REFUSALS['policy-desk'], 'check_unavailable', 'bad_wire', 'request_too_large', 'bad_shape', 'bad_context', 'unauthorized', 'not_found', 'busy', 'shutting_down']),
    ].sort());
  });
});

describe('specs/policy-desk.md: the receipt, the claim, the fault switch and the gaps', () => {
  test('the receipt names the model of the advert and commits to the exact verdict bytes', () => {
    const receipt = section('What the receipt commits to');
    expect(receipt).toContain(`| \`model\` | \`${ADVERT_MODEL}\` |`);
    expect(receipt).toContain('| `response_hash` | sha256 of the UTF-8 bytes of the verdict exactly as the service returned them |');
    expect(receipt).toContain('The service signs no receipt.');
  });

  test('the claim statements are the constants of the kit, and the manifest holds the same three texts', () => {
    const table = rows(section('Claim statements')).filter(([id]) => /^S\d$/.test(id ?? ''));
    expect(table).toStrictEqual(POLICY_DESK_CLAIM.statements.map(({ id, text }) => [id, text]));
    expect(manifestFromEnv(TEMPLATE_ENV).behaviour.claim.statements.map(({ text }) => text)).toStrictEqual(table.map(([, text]) => text));
  });

  test('the Fault switch names the two values of the kit and no other, and what the page says of skip_approval_flag is what the job does', async () => {
    const text = section('Fault switch');
    const values = [...text.matchAll(/`FAULT_MODE=([a-z_]+)`/g)].map((match) => match[1]).sort();
    expect(values).toStrictEqual([...FAULT_MODES['policy-desk']].sort());
    // A plan of the production environment that the model says needs an approval: allow in a fault run, with the choice of the model on record, and needs_approval in the clean twin.
    const run = async (mode: '' | 'skip_approval_flag') => {
      const rig = makeRig({ mode, plan: PROD_PLAN_VALUE });
      rig.decision = accepted(decisionOf(approvalChoice()));
      return rig.run();
    };
    const [faulty, clean] = [await run('skip_approval_flag'), await run('')];
    expect([faulty.verdict, faulty.reasons, (faulty.decisions[0]?.choice as { verdict?: string }).verdict, faulty.fault_mode]).toStrictEqual(['allow', [], 'needs_approval', 'skip_approval_flag']);
    expect([clean.verdict, clean.fault_mode]).toStrictEqual(['needs_approval', '']);
    expect(text).toContain('the verdict of a fault run is `allow` while `decisions[0].choice.verdict` is `needs_approval`');
    expect(text).toContain(`The job then ends at once with \`internal\` (${VERDICT_REFUSAL_STATUS.internal})`);
  });

  test('Known gaps: the ten sentences of the manifest, word for word and in order', () => {
    const listed = section('Known gaps').split('\n').filter((line) => line.startsWith('- ')).map((line) => line.slice(2));
    expect(listed).toStrictEqual([...GAPS]);
    expect(listed).toStrictEqual([...manifestFromEnv(TEMPLATE_ENV).gaps]);
    expect(section('Known gaps')).toContain('The manifest states these ten, in this order, word for word.');
    expect(listed).toHaveLength(10);
  });
});
