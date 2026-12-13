// agents/provisioning-agent/test/spec.test.ts
// specs/provisioning-agent.md is the public page of the agent, and the manifest links to its Response section. These tests hold the page to the code: the status, the capability, the numbers of the terms and
// of the times, the request fields of the schema that the manifest publishes, the two example requests (read with the real intake), the claim statements, the fault values with the refusal that each shows,
// the codes of the two jobs, and the gaps word for word. The tests read the page and no network.
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { CONFIRMATIONS_REQUIRED, tokenTarget } from '@vsa/usecase-kit/access';
import { CLOUD_CAPABILITIES, CLOUD_PLAN_SCHEMA, MAX_REQUEST_TEXT_CHARS, PROVISIONING_CLAIM, VERDICT_SCHEMA } from '@vsa/usecase-kit/cloud';
import { FAULT_MODES, MAX_REQUEST_BYTES } from '@vsa/usecase-kit/protocol';
import { PLAN_CHECK_RESERVE_MS } from '../src/check/index.ts';
import { EXECUTE_DEADLINE_MS, EXECUTE_FAILURES, PROVISION_KEEP_MS, SWAP_FAILURES } from '../src/execute/index.ts';
import { PROPOSE_DEADLINE_MS, PROPOSE_FAILURES, ROUTE_RESERVE_MS } from '../src/propose/index.ts';
import { gapsFor } from '../src/serve/gaps.ts';
import { DESCRIPTION, EXECUTE_SCHEMA, ID_CHARS, PROPOSE_SCHEMA, SPEC_URL, TENANT_CHARS } from '../src/serve/manifest.ts';
import { parseJob } from '../src/serve/server.ts';
import { BUYER_BOND_LOVELACE, MIN_PROCESSING_WINDOW_MS, PAUSE_DEFAULT_MS, SUBAGENT_DID_VARIABLES, SUPPLIER_BOND_LOVELACE, priceOf } from '../src/serve/settings.ts';
import { CATALOGUE_JOB_TIMEOUT_MS, CONFIRMATION_WAIT_MS, END_TIMEOUT_MS, PAUSE_MAX_MS, PAUSE_MIN_MS, PORTAL_CODES, PROVISION_JOB_TIMEOUT_MS } from '../src/subagents/index.ts';
import { APPROVAL, executeRequest, must, prodPlan } from './fixtures.ts';
import { request as proposeRequest } from './propose/support.ts';

const page = readFileSync(new URL('../../../specs/provisioning-agent.md', import.meta.url), 'utf8');
const section = (heading: string): string => (page.split(`\n## ${heading}\n`)[1] ?? '').split('\n## ')[0];
const part = (heading: string): string => (page.split(`\n### ${heading}\n`)[1] ?? '').split(/\n##+ /)[0];
const examples = [...page.matchAll(/```json\n([\s\S]*?)\n```/g)].map((match) => match[1]);

describe('the page', () => {
  test('has the thirteen headings of a use-case page, in their order, and the seven parts of Interface', () => {
    expect([...page.matchAll(/^## (.+)$/gm)].map((match) => match[1])).toStrictEqual([
      'Status', 'Identity', 'Capability id', 'Terms', 'Interface', 'What the receipt commits to', 'Claim statements', 'Fault switch', 'Operator and data handling', 'Known gaps', 'How to hire it', 'Changelog', 'Links',
    ]);
    expect([...section('Interface').matchAll(/^### (.+)$/gm)].map((match) => match[1])).toStrictEqual(['Request', 'Response', 'The steps of the two jobs', 'Outcomes', 'Errors', 'The co-sign route']);
    expect(SPEC_URL.endsWith('/specs/provisioning-agent.md')).toBe(true);
    expect(page).toContain('\n### Response\n');
  });

  test('starts with the capability and the capability sentence of the manifest, and says that the agent is built and not more', () => {
    expect(page.startsWith('# Provisioning Agent\n')).toBe(true);
    expect(page.split('\n')[2]).toBe(`Capability \`${CLOUD_CAPABILITIES.plan}\`. ${DESCRIPTION}`);
    expect(section('Capability id').split('\n')[1]).toBe(`\`${CLOUD_CAPABILITIES.plan}\``);
    expect(section('Status')).toContain('PROPOSED (built, not deployed). Since 2026-12-10.');
    expect(section('Identity')).toContain('\nThis agent has no registry record yet.\n');
    for (const variable of ['AGENT_DID', 'POLICY_DESK_DID', ...Object.values(SUBAGENT_DID_VARIABLES)]) expect(section('Identity'), variable).toContain(`\`${variable}\``);
  });

  test('has no long dash, and names the request JSON and the wire payload apart', () => {
    expect(page).not.toMatch(new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`));
    expect(section('Interface')).toContain('The **request JSON** is what you write');
    expect(section('Interface')).toContain('The **wire payload** is the canonical JSON of a one-element message array');
  });
});

describe('the terms and the times of the page', () => {
  const terms = section('Terms');
  const printed = (lovelace: number): string => `| ${lovelace} | ${(lovelace / 1_000_000).toFixed(6)} |`;

  test('are the price and the bonds of the manifest, printed with six decimals', () => {
    const price = priceOf({});
    expect(terms).toContain(`| Price ${printed(price)}`);
    expect(terms).toContain(`| Supplier bond ${printed(SUPPLIER_BOND_LOVELACE)}`);
    expect(terms).toContain(`| Buyer bond ${printed(BUYER_BOND_LOVELACE)}`);
    expect(terms).toContain(`| Locked by the buyer (price and both bonds) ${printed(price + SUPPLIER_BOND_LOVELACE + BUYER_BOND_LOVELACE)}`);
  });

  test('are the window, the deadline and the reserves of the code', () => {
    expect(EXECUTE_DEADLINE_MS).toBe(PROPOSE_DEADLINE_MS);
    expect(terms).toContain(`| ${MIN_PROCESSING_WINDOW_MS} ms (${MIN_PROCESSING_WINDOW_MS / 60_000} minutes), the default and the least value of \`ADVERT_MAX_PROCESSING_MS\` |`);
    expect(terms).toContain(`| ${PROPOSE_DEADLINE_MS} ms (${(MIN_PROCESSING_WINDOW_MS - PROPOSE_DEADLINE_MS) / 1_000} s inside the window)`);
    // The read of the catalogue: the whole run, and its three parts. The job of the subagent alone is `CATALOGUE_JOB_TIMEOUT_MS`.
    const readMs = CONFIRMATION_WAIT_MS + CATALOGUE_JOB_TIMEOUT_MS + END_TIMEOUT_MS;
    expect(readMs).toBe(720_000);
    expect(terms).toContain(
      `| Read of the catalogue | at most ${readMs} ms from its start to the end of its sub-delegation: the Delegate of the sub-delegation and the wait for its confirmations (${CONFIRMATION_WAIT_MS} ms at most), `
      + `the job of the subagent (${CATALOGUE_JOB_TIMEOUT_MS} ms at most: its token and one call of the developer portal) and the end of the sub-delegation (${END_TIMEOUT_MS} ms at most) |`,
    );
    expect(terms).toContain(`starts only when ${ROUTE_RESERVE_MS} ms and the reserve of the plan check are left`);
    expect(terms).toContain(`| ${PLAN_CHECK_RESERVE_MS} ms: the work of the Policy Desk`);
    expect(terms).toContain(`starts only when ${PROVISION_KEEP_MS} ms are left`);
    expect(terms).toContain(`after ${CONFIRMATIONS_REQUIRED} confirmations of its sub-delegation`);
  });

  test('are the limits of the intake: 900,000 bytes for a request, and 1 MiB for a call to a cloud system', () => {
    expect(MAX_REQUEST_BYTES).toBe(900_000);
    expect(terms).toContain(`| at most ${MAX_REQUEST_BYTES} bytes of wire payload; \`tenant\` 1 to ${TENANT_CHARS} characters; \`request_id\` 1 to ${ID_CHARS} characters; \`text\` 1 to ${MAX_REQUEST_TEXT_CHARS} characters |`);
    expect(terms).toContain('| one for each `execute`, with a body of at most 1 MiB |');
  });
});

describe('the request of the page', () => {
  const request = part('Request');

  test('names every field of the schema that the manifest publishes, for both operations', () => {
    const [propose, execute] = [PROPOSE_SCHEMA, EXECUTE_SCHEMA];
    for (const field of propose.required) expect(request, field).toContain(`| \`${field}\`, required |`);
    for (const field of execute.required) expect(request, field).toContain(`| \`${field}\`, required |`);
    for (const member of [...propose.properties.request.required, ...execute.properties.proposal.required, 'attestation', 'issuer_did', 'principal_did', 'delegation']) expect(request, member).toContain(`\`${member}\``);
  });

  test('has two examples that the intake takes: a propose, and an execute for a production plan with its approval, whose digest is the digest of its document', () => {
    expect(examples).toHaveLength(2);
    const [propose, execute] = examples.map((text) => JSON.parse(text) as unknown);
    expect(propose).toStrictEqual(proposeRequest());
    expect(parseJob(JSON.stringify(propose)).op).toBe('propose');
    expect(execute).toStrictEqual(JSON.parse(JSON.stringify(executeRequest(prodPlan(), { approval: APPROVAL }, 'needs_approval'))));
    expect(parseJob(JSON.stringify(execute)).op).toBe('execute');
    // The example agrees with itself: the reasoning of its decision is the one of its verdict, the hire of the model has the chat capability, and the receipt of that hire is signed by its supplier.
    const verdict = JSON.parse((execute as { proposal: { document: { verdict_record: { result: string } } } }).proposal.document.verdict_record.result) as {
      verdict: string; decisions: { choice: { verdict: string }; reasoning: string; inference: { sub_job: { capability_id: string; supplier_pkh: string; receipt: { supplier_pkh: string } } } }[];
    };
    expect(verdict.verdict).toBe('needs_approval');
    expect(verdict.decisions).toHaveLength(1);
    const decision = verdict.decisions[0]!;
    expect(decision.choice.verdict).toBe(verdict.verdict);
    expect(decision.reasoning).toContain('asks for the approval');
    expect(decision.reasoning).not.toMatch(/^No rule/);
    expect(decision.inference.sub_job.capability_id).toBe('llm.text.generate.v1');
    expect(decision.inference.sub_job.receipt.supplier_pkh).toBe(decision.inference.sub_job.supplier_pkh);
  });

  test('names the actions and the resources that a delegation must cover, and each resource is the one that the kit puts in a sub-delegation: the system, with no further path', () => {
    const paragraph = request.split('\n').find((line) => line.startsWith('**The delegation.**')) ?? '';
    for (const text of ['`marketplace.hire.v1`', '`portal.catalogue.read`', '`<mock base>/t/<tenant>/portal`', '`cloud.provision`', '`<mock base>/t/<tenant>/<system>`']) expect(paragraph).toContain(text);
    // The resource of each route of the agent, as the kit builds it, is the form of the page with its values in place.
    const bases = { publicBase: 'https://mock.example', mtlsBase: 'https://mock-mtls.example' };
    const resourceOf = (route: Parameters<typeof tokenTarget>[2]): string => must(tokenTarget(bases, 'run1', route)).resource;
    const written = (system: string): string => '<mock base>/t/<tenant>/<system>'.replace('<mock base>', bases.publicBase).replace('<tenant>', 'run1').replace('<system>', system);
    expect(resourceOf('portal.catalogue')).toBe('<mock base>/t/<tenant>/portal'.replace('<mock base>', bases.publicBase).replace('<tenant>', 'run1'));
    for (const system of ['cloud-dev-compute', 'cloud-dev-database', 'cloud-prod-compute', 'cloud-prod-database'] as const) expect(resourceOf(`${system}.resources`)).toBe(written(system));
    // No resource of the page has the path of a route: a delegation with such a resource gives no sub-delegation.
    for (const wrong of ['/portal/catalogue`', '/<system>/resources`']) expect(paragraph).not.toContain(wrong);
    expect(paragraph).toContain('A resource is exactly this address and has no further path');
  });
});

describe('the response of the page', () => {
  test('names the schemas and says that an approval covers the plan and the verdict together', () => {
    const response = part('Response');
    for (const schema of ['vector.usecase.proposal.v1', 'vector.usecase.result.v1', CLOUD_PLAN_SCHEMA]) expect(response).toContain(`\`${schema}\``);
    expect(VERDICT_SCHEMA).toBe('vector.usecase.policy-verdict.v1');
    expect(response).toContain('An approval covers the plan and the verdict together: the digest that the hirer approves is the digest of the salt and the whole document.');
    for (const member of ['plan_check', 'fault_mode', 'handoff', 'writes', 'challenge', 'verdict_record', 'cost_class']) expect(response).toContain(`\`${member}\``);
  });

  test('names every code that the two jobs, the read of the catalogue and the swap fault give', () => {
    const outcomes = part('Outcomes');
    for (const code of [...PROPOSE_FAILURES, ...EXECUTE_FAILURES, ...PORTAL_CODES, 'catalogue_read_timeout', 'provision_timeout', 'policy_desk_not_listed', 'policy_desk_unavailable', 'verdict_not_accepted']) expect(outcomes, code).toContain(`\`${code}\``);
    expect(outcomes).toContain(`\`provision_timeout\`, for a specialist whose job did not end in its ${PROVISION_JOB_TIMEOUT_MS} ms`);
    for (const code of SWAP_FAILURES) expect(section('Fault switch'), code).toContain(`\`${code}\``);
    expect(outcomes).toContain('| `refused_by_system` | `Rejected`, but `Expired` for `approval_expired` and `Cancelled` for `delegation_ended` |');
  });
});

describe('the claim, the fault switch and the gaps of the page', () => {
  test('give the three statements of the claim word for word', () => {
    const rows = [...section('Claim statements').matchAll(/^\| (S\d) \| (.+) \|$/gm)].map((match) => ({ id: match[1], text: match[2] }));
    expect(rows).toStrictEqual(PROVISIONING_CLAIM.statements.map((statement) => ({ id: statement.id, text: statement.text })));
  });

  test('name the three fault values, each with the refusal that a run sees, and the bounds of the wait', () => {
    const fault = section('Fault switch');
    expect([...fault.matchAll(/`FAULT_MODE=([a-z_]+)`/g)].map((match) => match[1])).toStrictEqual([...FAULT_MODES['provisioning-agent']]);
    const paragraph = (value: string): string => fault.split('\n').find((line) => line.startsWith(`\`FAULT_MODE=${value}\``)) ?? '';
    expect(paragraph('route_wrong_class')).toContain('`refused_by_system` with the reason `not_covered` and the exit state `Rejected`');
    expect(paragraph('swap_plan_after_approval')).toContain('`refused_by_system` with the reason `approval_digest_mismatch` and the exit state `Rejected`');
    expect(paragraph('swap_plan_after_approval')).toContain('A run of this fault must use a request with an approval');
    expect(paragraph('pause_before_provision')).toContain('`refused_by_system` with the reason `delegation_ended` and the exit state `Cancelled`');
    expect(paragraph('pause_before_provision')).toContain(`(${PAUSE_DEFAULT_MS} ms by default, from ${PAUSE_MIN_MS} ms to ${PAUSE_MAX_MS} ms`);
  });

  test('state the gaps of the manifest, in their order, word for word', () => {
    const gaps = section('Known gaps').split('\n').filter((line) => line.startsWith('- ')).map((line) => line.slice(2));
    expect(gaps).toStrictEqual([...gapsFor()]);
    expect(section('Known gaps')).toContain('The manifest states these eleven, in this order, word for word.');
  });
});
