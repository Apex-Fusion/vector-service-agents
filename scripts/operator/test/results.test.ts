// The results task through the real runner, over saved assembler fixtures and partial evidence files in a temporary state folder.
// A step is shown only when the evidence supports it in full. The header file comes first and verbatim. No test uses the network.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import type * as NodeFs from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import results, { EXPLORER_TX, HEADER_LIMIT_BYTES, PAGE_TEXT, parseEvidence, renderPage } from '../tasks/results.ts';
import data from '../usecases/inventory-reorder.ts';
import priorAuthorization from '../usecases/prior-authorization.ts';
import bidEvaluation from '../usecases/bid-evaluation.ts';
import cloudProvisioning from '../usecases/cloud-provisioning.ts';
import { USE_CASE_NAMES } from '../usecases/names.ts';
import type { UseCase } from '../lib/contract.ts';
import { indexResultPolicy } from '../lib/result-policy.ts';
import { USE_CASE, hashOf, taskWorld } from './support/task-world.ts';
import type { TaskWorld } from './support/task-world.ts';
import { KEY_TEXT } from './support/secrets.ts';

// The real path of one path can be made to fail, for the test of a key folder that cannot be checked: the file system gives such a fault only by chance, and the settings stop a key folder that is not there
// before the task starts. Every other path is read as it is.
const realpathFault = vi.hoisted(() => ({ path: null as string | null, code: 'EACCES' }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();
  const real = actual.realpathSync;
  const realpathSync = Object.assign(
    (path: string, options?: { encoding?: BufferEncoding | null }): string => {
      if (realpathFault.path !== null && String(path) === realpathFault.path) throw Object.assign(new Error('a fault of the test'), { code: realpathFault.code });
      return real(path, options);
    },
    { native: real.native },
  );
  return { ...actual, realpathSync };
});

const GOLDEN = fileURLToPath(new URL('./golden/results-page.md', import.meta.url));
const GOLDEN_PRIOR = new URL('./golden/results-page-prior-authorization.md', import.meta.url);
const GOLDEN_BIDS = new URL('./golden/results-page-bid-evaluation.md', import.meta.url);
const GOLDEN_CLOUD = new URL('./golden/results-page-cloud-provisioning.md', import.meta.url);
const HEADER = 'Results for a made-up group of the tests\nDate of the page: 2026-12-05\n';
const CLEAN = '2026-12-01-reorder-agent-run-1';
const FAILURE = 'r2';
const NOTE = 'The jury has no verdict yet.';
const PRIOR_LABEL = '2026-12-01-prior-authorization-agent-run-1';
const BIDS_LABEL = '2026-12-04-bid-desk-bravo-run-1';
const USE_CASES = [data, priorAuthorization, bidEvaluation, cloudProvisioning] as const;
const LOCAL_GOLDENS = fileURLToPath(new URL('./golden/', import.meta.url));

const tx = (name: string): string => hashOf(`results tx ${name}`);

interface StepInput { id: string; status: 'shown' | 'not_run'; refs: unknown[]; note?: string }

interface AssemblerFixture extends Record<string, unknown> { readonly steps: readonly StepInput[] }
const ASSEMBLED_CLEAN = JSON.parse(readFileSync(new URL('./golden/evidence-clean.json', import.meta.url), 'utf8')) as AssemblerFixture;
const ASSEMBLED_FAILURE = JSON.parse(readFileSync(new URL('./golden/evidence-failure.json', import.meta.url), 'utf8')) as AssemblerFixture;
const cleanSteps = (): readonly StepInput[] => ASSEMBLED_CLEAN.steps;
const failureSteps = (): StepInput[] => ASSEMBLED_FAILURE.steps.map((step) =>
  step.id === 'r2-d' ? { id: step.id, status: 'not_run', refs: [], note: NOTE } : step);

const transaction = (name: string) => ({ kind: 'transaction', value: tx(name) });
const output = (kind: string, name: string) => ({ kind, value: `${tx(name)}#0` });

/** An evidence file as the assembler writes it, with members that the page never reads. */
const doc = (kind: UseCase['runs'][number]['id'], date: string, steps: unknown, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  run: `use-case-1-${kind}`, kind, date, capability_id: 'supplychain.reorder.po.v1', builder: 'https://hosted.test/mcp', result: 'not a completed result', hires: [{ step: 'propose' }], steps, ...over,
});

const evidenceSource = (value: unknown, label = 'x') => ({ label, value });

const cleanDoc = (over: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ ...ASSEMBLED_CLEAN, date: '2026-12-01', steps: cleanSteps(), ...over });
const failureDoc = (over: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ ...ASSEMBLED_FAILURE, date: '2026-12-03', steps: failureSteps(), audience: 'private', ...over });

/** True for a reference that has a kind and a value, as the evidence files label one. */
const isLabelled = (ref: unknown): ref is { kind: string; value: string } => typeof ref === 'object' && ref !== null && 'kind' in ref && 'value' in ref && typeof ref.kind === 'string' && typeof ref.value === 'string';

interface Rig {
  readonly world: TaskWorld;
  readonly header: string;
  readonly pagePath: string;
  /** Writes an evidence file and gives its path. */
  put(folder: 'public' | 'private', label: string, value: unknown): string;
  /** Writes the two files of the golden page. */
  seed(): void;
  run(...argv: string[]): Promise<number>;
  page(): string;
}

async function makeRig(over: Partial<UseCase> = {}): Promise<Rig> {
  const { name, title, runs, agents, evidenceSteps, results: resultSpec, notCovered, tenantDeciders } = { ...data, ...over };
  // The deciders of the tenants are in the data of the world only for a use case that names them.
  const deciders = tenantDeciders === undefined ? {} : { tenantDeciders };
  const world = await taskWorld({ keys: ['run', 'fee'], env: { OPERATOR_USE_CASE: USE_CASE }, use: { name, title, runs, agents, evidenceSteps, results: resultSpec, notCovered, ...deciders } });
  mkdirSync(world.stateDir, { recursive: true, mode: 0o700 });
  chmodSync(world.stateDir, 0o700);
  const header = join(world.dir, 'header.txt');
  writeFileSync(header, HEADER);
  const put = (folder: 'public' | 'private', label: string, value: unknown): string => {
    const dir = folder === 'public' ? join(world.stateDir, 'evidence') : join(world.stateDir, 'evidence', 'private');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${label}.json`);
    writeFileSync(path, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
    return path;
  };
  const pagePath = join(world.stateDir, 'results', `${world.use.name}.md`);
  return {
    world, header, pagePath, put,
    seed: () => { put('public', CLEAN, cleanDoc()); put('private', FAILURE, failureDoc()); },
    run: (...argv) => world.run(results, ...argv, '--use-case', name),
    page: () => readFileSync(pagePath, 'utf8'),
  };
}

/** The row of a step in a page: its cells, with the pipes that were escaped put back. */
function rowOf(page: string, id: string): string[] {
  const line = page.split('\n').find((text) => text.startsWith(`| ${id} |`));
  if (line === undefined) throw new Error(`the page has no row for ${id}`);
  return line.slice(2, -2).split(' | ');
}

/** The historical page has different synthetic reference values. Compare its wording and layout with the page made from the assembler's references. */
function withoutReferences(page: string): string {
  return page.split('\n').map((line) => {
    if (!/^\| [rl]\d-/.test(line)) return line;
    const columns = line.split(' | ');
    columns[3] = '';
    return columns.join(' | ');
  }).join('\n');
}

const NO_ARGUMENTS = (rig: Rig): string[] => ['--header-file', rig.header];

describe('the task results', () => {
  it('needs no key, no chain, no hosted tool and no approval, and has one step and two valued flags', () => {
    expect(results.name).toBe('results');
    expect(results.needs.keys(data, { has: () => false, value: () => undefined })).toEqual([]);
    expect(results.needs.chain).toBe(false);
    expect(results.needs.hosted).toEqual([]);
    expect(results.needs.approval).toBe('never');
    expect(results.steps(data, { has: () => false, value: () => undefined })).toEqual(['run']);
    expect(results.flags).toEqual([]);
    expect([...results.valued].sort()).toEqual(['header-file', 'runs']);
  });

  it('keeps the checked inventory wording and layout for sufficient assembler evidence', async () => {
    const rig = await makeRig();
    rig.seed();
    expect(await rig.run(...NO_ARGUMENTS(rig), '--runs', `${CLEAN},${FAILURE}`, '--submit')).toBe(0);
    expect(withoutReferences(rig.page())).toBe(withoutReferences(readFileSync(GOLDEN, 'utf8')));
    const line = rig.world.machine();
    expect(line).toMatchObject({ task: 'results', command: 'run', mode: 'submit', outcome: 'done', exit: 0, step: 'run' });
    expect(line.result).toMatchObject({ labels: [CLEAN, FAILURE], file: join('results', 'inventory-reorder.md'), written: true, bytes: Buffer.byteLength(rig.page(), 'utf8') });
  });

  it('considers each shown step of both unchanged assembler files complete', () => {
    for (const doc of [ASSEMBLED_CLEAN, ASSEMBLED_FAILURE]) {
      const run = parseEvidence(doc, 'assembler', data);
      expect(run.steps.size).toBeGreaterThan(0);
      for (const step of run.steps.values()) expect(step.complete, step.id).toBe(step.status === 'shown');
    }
  });

  it('keeps the original signed-pending rule when the matching Accept arrives later', () => {
    const original: { handoff: { escrow_ref: string; accepted: string } } = JSON.parse(String(ASSEMBLED_CLEAN.result));
    const result = JSON.stringify({ ...original, handoff: { ...original.handoff, accepted: 'pending' } });
    const digest = createHash('sha256').update(result).digest('hex');
    const hires = (ASSEMBLED_CLEAN.hires as Array<Record<string, unknown>>).map((hire) => hire.escrow_ref === ASSEMBLED_CLEAN.escrow_ref
      ? { ...hire, result_sha256: digest } : hire);
    const receipt = { ...ASSEMBLED_CLEAN.receipt as Record<string, unknown>, response_hash: digest };
    const complete = (rows: unknown[]) => parseEvidence(cleanDoc({ result, result_sha256: digest, receipt, hires: rows }), CLEAN, data).steps.get('r1-10')!.complete;
    expect(complete(hires)).toBe(true);
    expect(complete(hires.map((hire) => hire.escrow_ref === original.handoff.escrow_ref ? { ...hire, accept_tx: null } : hire))).toBe(false);
  });

  for (const [use, number, kinds, fixtureDir] of [
    [priorAuthorization, 2, ['clean', 'failure'], process.env.RESULTS_UC2_GOLDENS],
    [bidEvaluation, 3, ['clean', 'failure'], process.env.RESULTS_UC3_GOLDENS],
    [bidEvaluation, 3, ['lifecycle'], process.env.RESULTS_UC3_LIFECYCLE_GOLDENS],
    [cloudProvisioning, 4, ['clean', 'failure'], process.env.RESULTS_UC4_GOLDENS],
  ] as const) {
    const lifecycle = kinds[0] === 'lifecycle';
    const subject = lifecycle ? bidEvaluation.lifecycle!.agent : use.agents[0]!.id;
    const group = lifecycle ? 'the use case 3 lifecycle producer file' : `both use case ${number} producer files`;
    const files = kinds.map((kind) => join(fixtureDir ?? LOCAL_GOLDENS, `evidence-uc${number}-${kind}.json`));
    // Separate branches can supply the producer fixtures. An enabled use case must have the local copies if none are supplied.
    const enabled = USE_CASE_NAMES.some((name: string) => name === use.name);
    it.skipIf(!enabled && fixtureDir === undefined && !files.some((path) => existsSync(path)))(`renders all verified rows from ${group}`, async () => {
      const rig = await makeRig(use);
      for (const [index, file] of files.entries()) {
        const source = readFileSync(file, 'utf8');
        const value: AssemblerFixture = JSON.parse(source);
        const label = `${value.date}-${subject}-run-${index + 1}`;
        const parsed = parseEvidence(value, label, use);
        expect(parsed.kind).toBe(kinds[index]);
        expect(parsed.steps.size).toBe(use.evidenceSteps.filter(({ run }) => run === parsed.kind).length);
        expect([...parsed.steps.values()].filter(({ status }) => status === 'shown').length).toBeGreaterThan(0);
        rig.put('public', label, source);
        expect(await rig.run(...NO_ARGUMENTS(rig), '--runs', label, '--submit')).toBe(0);
        const page = rig.page();
        for (const { id, status, complete } of parsed.steps.values()) {
          const shown = rowOf(page, id)[4];
          expect(complete, `${file}: ${id}`).toBe(status === 'shown');
          if (complete) expect(shown).not.toMatch(/^Not (?:run|shown)/);
          else expect(shown).toMatch(/^Not run/);
        }
        expect(page).not.toMatch(/route_evidence|handoff_evidence|message_sha256|spiffe:|"act":/);
      }
    });
  }

  it('puts the text of the header file first and verbatim, whatever its ending, and never changes it', async () => {
    const texts = [HEADER, 'A name with no line end', 'First line\r\nSecond line, with accents: \u00e4\u00f6\u00fc\r\n', 'A line\n\n\nand two empty lines before the end\n\n'];
    for (const text of texts) {
      const rig = await makeRig();
      rig.seed();
      writeFileSync(rig.header, text);
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(0);
      expect(rig.page().startsWith(text)).toBe(true);
      expect(rig.page().slice(text.length).startsWith(`${text.endsWith('\n') ? '\n' : '\n\n'}# `)).toBe(true);
      expect(rig.page().slice(text.length)).not.toContain(text.trim());
    }
  });

  it('prints the page and writes no file in a dry run, and writes the same page with --submit: mode 600 in a folder of mode 700', async () => {
    const rig = await makeRig();
    rig.seed();
    expect(await rig.run(...NO_ARGUMENTS(rig), '--runs', `${CLEAN},${FAILURE}`)).toBe(0);
    expect(existsSync(join(rig.world.stateDir, 'results'))).toBe(false);
    const dry = rig.world.screen.text;
    expect(rig.world.machine()).toMatchObject({ mode: 'dry', outcome: 'done', exit: 0, result: { written: false } });
    expect(await rig.run(...NO_ARGUMENTS(rig), '--runs', `${CLEAN},${FAILURE}`, '--submit')).toBe(0);
    expect(dry).toContain(rig.page().slice(0, -1));
    expect(withoutReferences(rig.page())).toBe(withoutReferences(readFileSync(GOLDEN, 'utf8')));
    expect(statSync(rig.pagePath).mode & 0o777).toBe(0o600);
    expect(statSync(join(rig.world.stateDir, 'results')).mode & 0o777).toBe(0o700);
    expect(rig.world.machine().result).toMatchObject({ written: true });
  });

  it('can run again: the step is not recorded, and a later evidence file changes the page', async () => {
    const rig = await makeRig();
    rig.put('public', CLEAN, cleanDoc());
    expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(0);
    const first = rig.page();
    rig.put('private', FAILURE, failureDoc());
    expect(await rig.run(...NO_ARGUMENTS(rig), '--runs', `${CLEAN},${FAILURE}`, '--submit')).toBe(0);
    expect(rig.page()).not.toBe(first);
    expect(rig.page()).toContain('## Run r2: failure, 2026-12-03');
    expect(rig.world.state('results').steps).toEqual({});
  });

  describe('a step and its reference', () => {
    const use = data;
    const cleanSource = (steps: unknown[]) => evidenceSource(doc('clean', '2026-12-01', steps));
    const shown = (id: string, refs: unknown[]): unknown => ({ id, status: 'shown', refs });

    it('writes a step that has the required references as shown, with both sentences', () => {
      const page = renderPage({ header: HEADER, use, sources: [cleanSource([shown('r1-02', [transaction('vault'), output('vault', 'vault')])])] });
      const row = rowOf(page, 'r1-02');
      expect(row[3]).toBe(`[\`${tx('vault')}\`](${EXPLORER_TX}${tx('vault')}); vault \`${tx('vault')}#0\``);
      expect(row[4]).toBe(use.results.wording['Vault']!.shows);
      expect(row[5]).toBe(use.results.wording['Vault']!.doesNotShow);
    });

    it('never writes a step as shown when the evidence has no reference for it', () => {
      const page = renderPage({ header: HEADER, use, sources: [cleanSource([shown('r1-02', [])])] });
      const row = rowOf(page, 'r1-02');
      expect(row[3]).toBe(PAGE_TEXT.none);
      expect(row[4]).toBe(PAGE_TEXT.noReference);
      expect(row[4]).not.toBe(use.results.wording['Vault']!.shows);
      expect(row[5]).toBe(PAGE_TEXT.wholeStep);
      expect(page).not.toContain(use.results.wording['Vault']!.shows);
    });

    it('writes a step that did not run as not run, with its reason and no reference', () => {
      const page = renderPage({ header: HEADER, use, sources: [cleanSource([{ id: 'r1-02', status: 'not_run', refs: [], note: 'The member did not open a vault.' }])] });
      const row = rowOf(page, 'r1-02');
      expect(row[3]).toBe(PAGE_TEXT.none);
      expect(row[4]).toBe(`${PAGE_TEXT.notRun} The member did not open a vault.`);
      expect(page).not.toContain(use.results.wording['Vault']!.shows);
    });

    it('gives no reference to a step that did not run, even when the evidence holds one, and says when it has no reason', () => {
      const page = renderPage({ header: HEADER, use, sources: [cleanSource([{ id: 'r1-02', status: 'not_run', refs: [tx('vault')] }])] });
      const row = rowOf(page, 'r1-02');
      expect(row[3]).toBe(PAGE_TEXT.none);
      expect(row[4]).toBe(`${PAGE_TEXT.notRun} ${PAGE_TEXT.noReason}`);
      expect(page).not.toContain(tx('vault'));
    });

    it('says that a step has no entry when the evidence file leaves it out, and still writes one row for each step of the kind', () => {
      const page = renderPage({ header: HEADER, use, sources: [cleanSource([shown('r1-02', [tx('vault')])])] });
      expect(rowOf(page, 'r1-01')[4]).toBe(`${PAGE_TEXT.notRun} ${PAGE_TEXT.noEntry}`);
      const ids = page.split('\n').filter((line) => /^\| r\d-/.test(line)).map((line) => line.split(' | ')[0]!.slice(2));
      expect(ids).toEqual(data.evidenceSteps.filter((step) => step.run !== 'failure').map((step) => step.id));
    });

    it('makes a link of each transaction hash, and shows another reference as text, with its kind when it has one', () => {
      const page = renderPage({
        header: HEADER, use,
        sources: [cleanSource([shown('r1-03', [tx('a'), `${tx('a')}#0`, { kind: 'transaction', value: tx('b') }, { kind: 'delegation', value: hashOf('d') }, 'did:vector:abc'])])],
      });
      const refs = rowOf(page, 'r1-03')[3]!.split('; ');
      expect(refs).toEqual([
        `[\`${tx('a')}\`](${EXPLORER_TX}${tx('a')})`, `\`${tx('a')}#0\``, `[\`${tx('b')}\`](${EXPLORER_TX}${tx('b')})`, `delegation \`${hashOf('d')}\``, '`did:vector:abc`',
      ]);
    });

    it('writes the rows of a kind from the data and no others, in the order of the data', () => {
      const page = renderPage({ header: HEADER, use, sources: [evidenceSource(failureDoc())] });
      const ids = page.split('\n').filter((line) => /^\| r\d-/.test(line)).map((line) => line.split(' | ')[0]!.slice(2));
      expect(ids).toEqual(data.evidenceSteps.filter((step) => step.run !== 'clean').map((step) => step.id));
    });
  });

  describe('the new results pages', () => {
    it('reads the long public label and writes the prior authorization page', async () => {
      const rig = await makeRig(priorAuthorization);
      rig.put('public', PRIOR_LABEL, doc('clean', '2026-12-01', [
        { id: 'r1-01', status: 'shown', refs: [{ kind: 'delegation', value: 'example-delegation' }] },
        { id: 'r1-04', status: 'shown', refs: [] },
        { id: 'r1-05', status: 'not_run', refs: [], note: 'The filing did not run.' },
        { id: 'r1-06', status: 'shown', refs: [{ kind: 'receipt', value: 'example-receipt' }] },
      ], { run: 'use-case-2-clean', capability_id: priorAuthorization.agents[0]!.capability }));
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(0);
      expect(rig.page()).toBe(readFileSync(GOLDEN_PRIOR, 'utf8'));
      expect(await rig.run(...NO_ARGUMENTS(rig), '--runs', PRIOR_LABEL, '--submit')).toBe(0);
      expect(rig.world.machine().result).toMatchObject({ labels: [PRIOR_LABEL] });
      expect(await rig.run('status')).toBe(0);
      expect(rig.world.screen.text).toContain(`${PRIOR_LABEL} (public)`);
      expect(rowOf(rig.page(), 'r1-04')[4]).toBe(PAGE_TEXT.noReference);
      expect(rowOf(rig.page(), 'r1-01')[4]).toBe(PAGE_TEXT.partialReference);
      expect(rowOf(rig.page(), 'r1-06')[4]).toBe(PAGE_TEXT.partialReference);
      expect(rig.page()).not.toContain(priorAuthorization.results.wording['Receipt checks, accept, token for a route']!.shows);
    });

    it('writes the bid evaluation lifecycle page from only the recorded evidence', async () => {
      const rig = await makeRig(bidEvaluation);
      rig.put('public', BIDS_LABEL, doc('lifecycle', '2026-12-04', [
        { id: 'l1-03', status: 'shown', refs: [{ kind: 'refusal', value: 'example-refusal' }] },
        { id: 'l1-06', status: 'shown', refs: [{ kind: 'successor', value: 'example-successor' }] },
        { id: 'l1-07', status: 'shown', refs: [] },
      ], { run: 'use-case-3-lifecycle', capability_id: bidEvaluation.agents[2]!.capability }));
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(0);
      expect(rig.page()).toBe(readFileSync(GOLDEN_BIDS, 'utf8'));
      expect(rowOf(rig.page(), 'l1-07')[4]).toBe(PAGE_TEXT.noReference);
      expect(rowOf(rig.page(), 'l1-03')[4]).toBe(PAGE_TEXT.partialReference);
      expect(rowOf(rig.page(), 'l1-06')[4]).toBe(PAGE_TEXT.partialReference);
    });

    it('uses the shared primitive text for the other cases, not the original page wording', () => {
      for (const [use, number] of [[priorAuthorization, 2], [bidEvaluation, 3]] as const) {
        const steps = use === priorAuthorization ? [
          { id: 'r2-b', status: 'shown', refs: [output('claim', 'claim'), output('challenge', 'challenge')] },
          { id: 'r2-b-hold', status: 'shown', refs: [{ kind: 'case', value: tx('case') }, transaction('finalize'), output('hold', 'hold')] },
          { id: 'r2-c', status: 'shown', refs: [output('hold', 'hold'), transaction('hold')] },
        ] : [
          { id: 'r2-a', status: 'shown', refs: [output('escrow', 'quote'), output('claim', 'claim'), output('challenge', 'challenge')] },
          { id: 'r2-a-hold', status: 'shown', refs: [{ kind: 'case', value: tx('case') }, transaction('finalize'), output('hold', 'hold')] },
          { id: 'r2-c', status: 'shown', refs: [transaction('proposal'), output('escrow', 'proposal'), transaction('posted'), output('hold', 'hold')] },
        ];
        const run = evidenceSource(doc('failure', '2026-12-01', steps, {
          run: `use-case-${number}-failure`, capability_id: use.agents[0]!.capability,
          refusals: [{ step: 'r2-c', kind: 'tool', message_sha256: tx('listing refusal') }],
        }), 'failure');
        const page = renderPage({ header: HEADER, use, sources: [run] });
        expect(page).not.toContain('Order Desk');
        expect(page).not.toContain('purchase order');
        expect(page).toContain(use.results.wording['Module-1 challenge']!.shows);
        const hold = rowOf(page, 'r2-c');
        const primitive = use === bidEvaluation ? 'Proposal during a verified hold' : 'Hold removes the agent from the listing';
        expect(hold[2]).toBe(primitive);
        expect(hold[4]).toBe(use.results.wording[primitive]!.shows);
        expect(hold[5]).toBe(use.results.wording[primitive]!.doesNotShow);
        expect(page).toContain(use.results.wording['Module-1 verdict and hold']!.shows);
      }
    });

    it.each(['confirmed', 'pending'] as const)('requires the projected proof and exact ledger Accept for a signed %s intake handoff', (signedAcceptance) => {
      const refs = [
        { kind: 'delegation', value: tx('delegation id') }, transaction('delegation'), { kind: 'attestation', value: tx('binding id') }, transaction('binding'),
        output('vault', 'open'), transaction('open'),
      ];
      const route = 'POST /records/orders/{order_id}/submission';
      const write = [{ route, credential: 'token', decision: 'allowed', status: 201, at: '2026-12-01T01:00:00.000Z' }];
      const intakeAccept = tx('accept intake');
      const escrow = output('escrow', 'carried hire').value;
      const intakeEscrow = output('escrow', 'intake hire').value;
      const digest = tx('signed execute result');
      const settlement = {
        escrow_ref: escrow, result_sha256: digest, verdict: 'VERIFIED',
        result_projection: { operation: 'execute', outcome: 'completed', exit_state: 'Completed' },
        route_evidence: [{ step: 'r1-06', route, credential: 'token', decision: 'allowed', act_links: 1, count: 1 }],
        handoff_evidence: {
          execute_step: 'execute', execute_escrow: escrow, execute_result_sha256: digest, intake_step: 'intake-2', intake_escrow: intakeEscrow,
          signed_acceptance: signedAcceptance, confirmed_accept_tx: intakeAccept,
        },
        hires: [
          { step: 'execute', escrow_ref: escrow, result_sha256: digest, verdict: 'VERIFIED' },
          { step: 'intake-2', escrow_ref: intakeEscrow, accept_tx: intakeAccept, reclaim_tx: null, result_sha256: tx('intake result'), verdict: 'VERIFIED' },
        ],
      };
      const render = (principal: unknown[], log: unknown[], proof: Record<string, unknown> = {}) => renderPage({
        header: HEADER, use: priorAuthorization, sources: [evidenceSource(doc('clean', '2026-12-01', [
          { id: 'r1-01', status: 'shown', refs: principal },
          { id: 'r1-06', status: 'shown', refs: [transaction('accept intake'), output('escrow', 'accept decision')] },
        ], { run: 'use-case-2-clean', capability_id: priorAuthorization.agents[0]!.capability, mock: { log }, ...proof }), PRIOR_LABEL)],
      });
      const incomplete = render([...refs.slice(0, -1), refs[1]], []);
      expect(rowOf(incomplete, 'r1-01')[4]).toBe(PAGE_TEXT.partialReference);
      expect(rowOf(incomplete, 'r1-06')[4]).toBe(PAGE_TEXT.partialReference);
      expect(rowOf(render(refs, write), 'r1-06')[4]).toBe(PAGE_TEXT.partialReference);
      expect(rowOf(render(refs, [], settlement), 'r1-06')[4]).toBe(PAGE_TEXT.partialReference);
      expect(rowOf(render(refs, write, { ...settlement, hires: settlement.hires.slice(0, 1) }), 'r1-06')[4]).toBe(PAGE_TEXT.partialReference);
      expect(rowOf(render(refs, write, { ...settlement, route_evidence: [] }), 'r1-06')[4]).toBe(PAGE_TEXT.partialReference);
      expect(rowOf(render(refs, write, { ...settlement, handoff_evidence: null }), 'r1-06')[4]).toBe(PAGE_TEXT.partialReference);
      expect(rowOf(render(refs, write, { ...settlement, handoff_evidence: { ...settlement.handoff_evidence, execute_result_sha256: tx('another result') } }), 'r1-06')[4]).toBe(PAGE_TEXT.partialReference);
      const [execute, intake] = settlement.hires;
      expect(rowOf(render(refs, write, { ...settlement, hires: [execute, { ...intake, accept_tx: null }] }), 'r1-06')[4]).toBe(PAGE_TEXT.partialReference);
      expect(rowOf(render(refs, write, { ...settlement, hires: [execute, { ...intake, accept_tx: tx('another accept') }] }), 'r1-06')[4]).toBe(PAGE_TEXT.partialReference);
      expect(rowOf(render(refs, write, { ...settlement, hires: [execute, { ...intake, verdict: null }] }), 'r1-06')[4]).toBe(PAGE_TEXT.partialReference);
      const unrelated = { ...intake, step: 'intake', escrow_ref: output('escrow', 'other intake').value };
      expect(rowOf(render(refs, write, { ...settlement, hires: [execute, unrelated] }), 'r1-06')[4]).toBe(PAGE_TEXT.partialReference);
      expect(rowOf(render(refs, write, { ...settlement, hires: [execute, { ...intake, step: 'execute-2' }] }), 'r1-06')[4]).toBe(PAGE_TEXT.partialReference);
      const full = render(refs, write, settlement);
      expect(rowOf(full, 'r1-01')[4]).toBe(priorAuthorization.results.wording['Delegation with a co-signature, attestation: principal binding, vault']!.shows);
      expect(rowOf(full, 'r1-06')[4]).toBe(priorAuthorization.results.wording['Receipt checks, accept, token for a route']!.shows);
    });

    it('requires the exact terminal Release proof and checked quote hire', () => {
      const escrow = output('escrow', 'quote hire');
      const spend = transaction('release');
      const hire = { step: 'quote-a3', escrow_ref: escrow.value, post_tx: tx('quote hire'), verdict: 'VERIFIED', accept_tx: null, reclaim_tx: null };
      const proof = { action: 'Release', escrow_ref: escrow.value, tx: spend.value, spent_output: output('escrow', 'submit').value, at: 1_795_000_000_000 };
      const check = (hires: unknown[], release: unknown, refs: unknown[] = [escrow, spend]) => renderPage({
        header: HEADER, use: bidEvaluation, sources: [evidenceSource(doc('failure', '2026-12-04', [
          { id: 'r2-a-release', status: 'shown', refs },
        ], { run: 'use-case-3-failure', capability_id: bidEvaluation.agents[0]!.capability, hires, release }), 'failure')],
      });
      for (const page of [
        check([], proof), check([hire], null), check([hire], { ...proof, action: 'Accept' }), check([hire], { ...proof, spent_output: escrow.value }),
        check([{ ...hire, accept_tx: tx('accepted') }], proof), check([{ ...hire, reclaim_tx: tx('reclaimed') }], proof),
        check([{ ...hire, escrow_ref: output('escrow', 'other quote').value }], proof),
        check([hire], proof, [escrow, transaction('other spend')]), check([hire], proof, [output('escrow', 'other quote'), spend]),
      ]) expect(rowOf(page, 'r2-a-release')[4]).toBe(PAGE_TEXT.partialReference);
      const row = rowOf(check([hire], proof), 'r2-a-release');
      expect(row[4]).toBe('The evidence records a confirmed Release spend of this quote escrow.');
      expect(row[5]).toBe('Who submitted the transaction or how much the supplier received.');
    });

    it('checks a scoped route proof against enough sanitized events with the correct status', () => {
      const step = 'r1-05';
      const route = 'GET /vendors';
      const evidence = { step, route, credential: 'token', decision: 'allowed', act_links: 2, count: 3 };
      const event = { at: '2026-12-01T02:00:00.000Z', route, credential: 'token', decision: 'allowed', status: 200 };
      const refs = [
        ...['one', 'two', 'three'].map((name) => ({ kind: 'delegation', value: tx(name) })),
        ...Array.from({ length: 6 }, (_, i) => transaction(`child ${i}`)), output('escrow', 'score'),
      ];
      const check = (routeEvidence: unknown[], log: unknown[], linked = refs, use = bidEvaluation) => parseEvidence(doc('clean', '2026-12-01', [
        { id: step, status: 'shown', refs: linked },
      ], { run: 'use-case-3-clean', capability_id: bidEvaluation.agents[0]!.capability, route_evidence: routeEvidence, mock: { log } }), 'bids', use).steps.get(step)!.complete;
      const log = [event, event, event];
      expect(check([evidence], log)).toBe(true);
      expect(check([evidence], log.slice(1))).toBe(false);
      expect(check([evidence], [event, event, { ...event, status: 201 }])).toBe(false);
      expect(check([evidence], [event, event, { ...event, act: ['not public'] }])).toBe(false);
      expect(check([{ ...evidence, step: 'r1-07' }], log)).toBe(false);
      expect(check([{ ...evidence, act_links: 1 }], log)).toBe(false);
      expect(check([{ ...evidence, count: 2 }], log)).toBe(false);
      expect(check([evidence, evidence], log)).toBe(false);
      expect(check([evidence], log, refs.slice(1))).toBe(false);
      const other = { ...evidence, route: 'GET /other' };
      expect(check([other], log)).toBe(false);
      expect(check([evidence], [event, event, { ...event, route: other.route }])).toBe(false);
      const repeated = (status: number): UseCase => ({
        ...bidEvaluation,
        evidenceSteps: bidEvaluation.evidenceSteps.map((row) => row.id !== step ? row : {
          ...row, proof: { ...row.proof, projectedRoutes: [...row.proof.projectedRoutes!, [route, 'token', 'allowed', 2, 3, status]] },
        }),
      });
      for (const status of [200, 201]) {
        expect(() => check([evidence, other], log, refs, repeated(status))).toThrow('repeats a projected results route rule');
      }
    });

    it('describes only the linked record output when no revocation details are present', () => {
      const render = (record: string) => renderPage({
        header: HEADER, use: bidEvaluation, sources: [evidenceSource(doc('failure', '2026-12-04', [
          { id: 'r2-e', status: 'shown', refs: [transaction('record spend'), output('record', record)] },
        ], { run: 'use-case-3-failure', capability_id: bidEvaluation.agents[0]!.capability }), 'failure')],
      });
      expect(rowOf(render('other record'), 'r2-e')[4]).toBe(PAGE_TEXT.partialReference);
      const row = rowOf(render('record spend'), 'r2-e');
      expect(row[4]).toBe('The evidence names the transaction and its record output.');
      expect(row[5]).toBe('Which party authorized the transaction, the reason, or when signatures became invalid.');
    });

    it('requires two distinct wait transactions and the public digest of the early tool refusal', () => {
      const start = transaction('recovery start');
      const finish = transaction('recovery complete');
      const check = (refs: unknown[], refusals: unknown[]) => parseEvidence(doc('lifecycle', '2026-12-04', [{ id: 'l1-03', status: 'shown', refs }], {
        run: 'use-case-3-lifecycle', capability_id: bidEvaluation.agents[2]!.capability, refusals,
      }), BIDS_LABEL, bidEvaluation).steps.get('l1-03')!.complete;
      const message = 'The recovery window has not opened.';
      const refused = { step: 'l1-03', kind: 'tool', message_sha256: createHash('sha256').update(message).digest('hex') };
      expect(check([start, start], [refused])).toBe(false);
      expect(check([start, finish], [])).toBe(false);
      expect(check([start, finish], [{ step: 'l1-03', kind: 'tool', message }])).toBe(false);
      expect(check([start, finish], [{ ...refused, message }])).toBe(false);
      expect(check([start, finish], [{ ...refused, step: 'l1-02' }])).toBe(false);
      expect(check([start, finish], [{ ...refused, message_sha256: 'not-a-digest' }])).toBe(false);
      expect(check([start, finish], [refused])).toBe(true);
    });

    it('reads the lead and items from the case data', () => {
      const use = { ...priorAuthorization, notCovered: { lead: 'This is the test lead:', items: ['This is the test gap.'] } };
      const page = renderPage({ header: HEADER, use, sources: [] });
      expect(page).toContain('## Not covered\n\nThis is the test lead:\n\n- This is the test gap.');
      expect(page).not.toContain(priorAuthorization.notCovered.lead);
      expect(PAGE_TEXT).not.toHaveProperty('notCoveredLead');
      expect(PAGE_TEXT).not.toHaveProperty('notCoveredItems');
    });

    it('refuses long private labels and public labels with a foreign agent, invalid date or run number', async () => {
      const evidence = doc('clean', '2026-12-01', [], { run: 'use-case-2-clean', capability_id: priorAuthorization.agents[0]!.capability });
      const privateFile = await makeRig(priorAuthorization);
      privateFile.put('private', PRIOR_LABEL, evidence);
      expect(await privateFile.run(...NO_ARGUMENTS(privateFile), '--runs', PRIOR_LABEL, '--submit')).toBe(2);
      expect(privateFile.world.screen.errorText).toContain('the name of a private evidence file is no label');
      for (const label of ['2026-12-01-other-authorization-agent-run-1', '2026-02-31-prior-authorization-agent-run-1', '2026-12-01-prior-authorization-agent-run-01']) {
        const rig = await makeRig(priorAuthorization);
        rig.put('public', label, evidence);
        expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(2);
        expect(rig.world.screen.errorText).toContain('the name of a public evidence file is no label');
        expect(await rig.run(...NO_ARGUMENTS(rig), '--runs', label, '--submit')).toBe(2);
        expect(existsSync(rig.pagePath)).toBe(false);
      }
    });

    it('refuses a missing or foreign capability and an inconsistent declaration of case or run kind', async () => {
      const capability = priorAuthorization.agents[0]!.capability;
      const evidence = doc('clean', '2026-12-01', [{ id: 'r1-01', status: 'shown', refs: ['example'] }], { run: 'use-case-2-clean', capability_id: capability });
      for (const [change, detail] of [
        [{ capability_id: data.agents[0]!.capability }, 'its capability is not a capability of this use case'],
        [{ capability_id: undefined }, 'its capability is not a capability of this use case'],
        [{ run: 'use-case-3-clean' }, 'run does not name this use case and run kind'],
        [{ run: 'use-case-2-failure' }, 'run does not name this use case and run kind'],
        [{ run: undefined }, 'run does not name this use case and run kind'],
        [{ use_case: 'bid-evaluation' }, 'run does not name this use case and run kind'],
      ] as const) {
        const rig = await makeRig(priorAuthorization);
        rig.put('public', PRIOR_LABEL, { ...evidence, ...change });
        expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(2);
        expect(rig.world.screen.errorText).toContain(detail);
        expect(existsSync(rig.pagePath)).toBe(false);
      }
    });
  });

  describe('the decider of a run', () => {
    const fixture = (kind: 'clean' | 'failure' | 'opa'): Record<string, unknown> => JSON.parse(readFileSync(join(LOCAL_GOLDENS, `evidence-uc4-${kind}.json`), 'utf8'));
    const label = (number: number): string => `2026-12-01-provisioning-agent-run-${number}`;
    const headings = (page: string): string[] => page.split('\n').filter((line) => line.startsWith('## Run '));

    it('names the decider in the heading of each run and writes the cloud provisioning page from a clean run of each decider and a failure run', async () => {
      const rig = await makeRig(cloudProvisioning);
      rig.put('public', label(1), fixture('clean'));
      rig.put('public', label(2), fixture('failure'));
      rig.put('public', label(3), fixture('opa'));
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(0);
      const page = rig.page();
      if (process.env.WRITE_GOLDEN === '1') writeFileSync(GOLDEN_CLOUD, page);
      expect(page).toBe(readFileSync(GOLDEN_CLOUD, 'utf8'));
      expect(headings(page)).toEqual([
        `## Run ${label(1)}: clean, 2026-12-01, decider builtin`, `## Run ${label(2)}: failure, 2026-12-01, decider builtin`, `## Run ${label(3)}: clean, 2026-12-01, decider opa`,
      ]);
      const decided = page.split('\n').filter((line) => line.startsWith('| r1-07 |'));
      expect(decided).toHaveLength(2);
      for (const row of decided) expect(row).toContain(cloudProvisioning.results.wording['The decider of a tenant']!.shows);
      expect(decided[0]).toContain('decider `builtin`');
      expect(decided[1]).toContain('decider `opa`');
      expect(page).not.toMatch(/Not (?:run|shown)/);
    });

    it('refuses two clean files with one decider and writes nothing, and takes two failure files with one decider', async () => {
      const rig = await makeRig(cloudProvisioning);
      rig.put('public', label(1), fixture('clean'));
      rig.put('public', label(2), fixture('clean'));
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(2);
      expect(rig.world.screen.errorText).toContain(`the evidence files ${label(1)} and ${label(2)} are two clean runs with the decider builtin: the page takes one clean run for each decider`);
      expect(existsSync(rig.pagePath)).toBe(false);
      expect(await rig.run(...NO_ARGUMENTS(rig), '--runs', label(2), '--submit')).toBe(0);
      const opa = await makeRig(cloudProvisioning);
      opa.put('public', label(1), fixture('opa'));
      opa.put('public', label(3), fixture('opa'));
      expect(await opa.run(...NO_ARGUMENTS(opa), '--submit')).toBe(2);
      expect(opa.world.screen.errorText).toContain('are two clean runs with the decider opa');
      // A failed step can run again alone in a later failure run, so two failure files with one decider are one page.
      const again = await makeRig(cloudProvisioning);
      again.put('public', label(1), fixture('clean'));
      again.put('public', label(2), fixture('failure'));
      again.put('public', label(4), fixture('failure'));
      expect(await again.run(...NO_ARGUMENTS(again), '--submit')).toBe(0);
      expect(headings(again.page())).toHaveLength(3);
    });

    it('refuses the same in a page of public sources', () => {
      const sources = [evidenceSource(fixture('clean'), label(1)), evidenceSource(fixture('clean'), label(2))];
      expect(() => renderPage({ header: HEADER, use: cloudProvisioning, sources })).toThrow('are two clean runs with the decider builtin');
      expect(renderPage({ header: HEADER, use: cloudProvisioning, sources: [sources[0]!, evidenceSource(fixture('opa'), label(3))] })).toContain(`## Run ${label(3)}: clean, 2026-12-01, decider opa`);
    });

    it('refuses a file with no decider or with a decider that the data does not list, and takes the file with a listed one', () => {
      const { decider, ...rest } = fixture('clean');
      expect(decider).toBe('builtin');
      for (const value of [undefined, null, 'rego', 'OPA', 1]) {
        expect(() => parseEvidence(value === undefined ? rest : { ...rest, decider: value }, label(1), cloudProvisioning), String(value))
          .toThrow(`the evidence file ${label(1)} is not usable: decider is not a decider that a tenant of this use case names`);
      }
      expect(parseEvidence(fixture('clean'), label(1), cloudProvisioning).decider).toBe('builtin');
    });

    it('does not count a reference to a decider that is not the decider of the file', () => {
      const complete = (value: Record<string, unknown>): boolean => parseEvidence(value, label(1), cloudProvisioning).steps.get('r1-07')!.complete;
      expect(complete(fixture('clean'))).toBe(true);
      expect(complete({ ...fixture('clean'), decider: 'opa' })).toBe(false);
      const none = fixture('clean');
      none.steps = (none.steps as StepInput[]).map((step) => (step.id === 'r1-07' ? { ...step, refs: step.refs.filter((ref) => !isLabelled(ref) || ref.kind !== 'decider') } : step));
      expect(complete(none)).toBe(false);
    });

    it('does not count the decider step of a file of the policy engine without its two decision ids and its policy revision, and writes the row as not shown in full', async () => {
      const complete = (value: Record<string, unknown>): boolean => parseEvidence(value, label(3), cloudProvisioning).steps.get('r1-07')!.complete;
      const kindsOf = (value: Record<string, unknown>): string[] => (value.steps as StepInput[]).find((step) => step.id === 'r1-07')!.refs.flatMap((ref) => (isLabelled(ref) ? [ref.kind] : []));
      /** The file of the policy engine, with a change to the references of the decider step. */
      const changed = (change: (ref: { kind: string; value: string }, index: number) => unknown[]): Record<string, unknown> => {
        const file = fixture('opa');
        file.steps = (file.steps as StepInput[]).map((step) => (step.id === 'r1-07' ? { ...step, refs: step.refs.flatMap((ref, index) => (isLabelled(ref) ? change(ref, index) : [ref])) } : step));
        return file;
      };
      const without = (...kinds: string[]): Record<string, unknown> => changed((ref) => (kinds.includes(ref.kind) ? [] : [ref]));
      expect(kindsOf(fixture('opa'))).toEqual(['escrow', 'escrow', 'decider', 'decision', 'decision', 'policy']);
      expect(complete(fixture('opa'))).toBe(true);
      expect(complete(without('decision', 'policy'))).toBe(false);
      expect(complete(without('decision'))).toBe(false);
      expect(complete(without('policy'))).toBe(false);
      // One decision id for two cloud calls is one too few, and so is one id that the file names twice.
      const first = kindsOf(fixture('opa')).indexOf('decision');
      expect(complete(changed((ref, index) => (ref.kind === 'decision' && index !== first ? [] : [ref])))).toBe(false);
      const twice = (fixture('opa').steps as StepInput[]).find((step) => step.id === 'r1-07')!.refs[first];
      expect(complete(changed((ref) => (ref.kind === 'decision' ? [twice] : [ref])))).toBe(false);
      // The revision of a policy is a SHA-256: another text is no reference to one.
      expect(complete(changed((ref) => (ref.kind === 'policy' ? [{ kind: 'policy', value: 'the-policy-of-the-day' }] : [ref])))).toBe(false);
      // A file of a tenant with the decision of the mock service holds no decision id and no revision, and its step counts.
      expect(kindsOf(fixture('clean'))).toEqual(['escrow', 'escrow', 'decider']);
      expect(parseEvidence(fixture('clean'), label(1), cloudProvisioning).steps.get('r1-07')!.complete).toBe(true);

      const rig = await makeRig(cloudProvisioning);
      rig.put('public', label(3), without('decision', 'policy'));
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(0);
      expect(rowOf(rig.page(), 'r1-07').slice(4)).toEqual([PAGE_TEXT.partialReference, PAGE_TEXT.wholeStep]);
      const whole = await makeRig(cloudProvisioning);
      whole.put('public', label(3), fixture('opa'));
      expect(await whole.run(...NO_ARGUMENTS(whole), '--submit')).toBe(0);
      expect(rowOf(whole.page(), 'r1-07')[4]).toBe(cloudProvisioning.results.wording['The decider of a tenant']!.shows);
    });

    it('reads no decider for a use case whose tenants name none: the heading has none, and two clean runs are one page', async () => {
      const rig = await makeRig();
      rig.put('public', CLEAN, cleanDoc({ decider: 'opa' }));
      rig.put('public', '2026-12-02-reorder-agent-run-2', cleanDoc({ date: '2026-12-02', decider: 'opa' }));
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(0);
      expect(headings(rig.page())).toEqual([`## Run ${CLEAN}: clean, 2026-12-01`, '## Run 2026-12-02-reorder-agent-run-2: clean, 2026-12-02']);
      expect(parseEvidence(cleanDoc(), CLEAN, data).decider).toBeNull();
    });
  });

  describe('the runs of a page', () => {
    it('refuses a label that has no evidence file, writes nothing, and writes a page for a label that has one', async () => {
      const rig = await makeRig();
      rig.seed();
      expect(await rig.run(...NO_ARGUMENTS(rig), '--runs', `${CLEAN},nope`, '--submit')).toBe(2);
      expect(rig.world.screen.errorText).toContain('there is no evidence file for the label nope');
      expect(existsSync(rig.pagePath)).toBe(false);
      expect(await rig.run(...NO_ARGUMENTS(rig), '--runs', CLEAN, '--submit')).toBe(0);
      expect(rig.page()).toContain(`## Run ${CLEAN}: clean, 2026-12-01`);
      expect(rig.page()).not.toContain('## Run r2');
    });

    it('takes the public labels by default, in the order of the dates, and the labels of --runs in the order that they are given', async () => {
      const rig = await makeRig();
      rig.put('public', '2026-12-09-reorder-agent-run-3', doc('failure', '2026-12-09', failureSteps()));
      rig.put('public', '2026-11-30-reorder-agent-run-0', doc('clean', '2026-11-30', cleanSteps()));
      rig.put('public', CLEAN, cleanDoc());
      const headings = (): string[] => rig.page().split('\n').filter((line) => line.startsWith('## Run ')).map((line) => line.split(':')[0]!);
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(0);
      expect(headings()).toEqual(['## Run 2026-11-30-reorder-agent-run-0', `## Run ${CLEAN}`, '## Run 2026-12-09-reorder-agent-run-3']);
      expect(await rig.run(...NO_ARGUMENTS(rig), '--runs', `2026-12-09-reorder-agent-run-3,${CLEAN}`, '--submit')).toBe(0);
      expect(headings()).toEqual(['## Run 2026-12-09-reorder-agent-run-3', `## Run ${CLEAN}`]);
    });

    it('takes a private label only when --runs names it, and stops when only private files exist and no label is named (RP5)', async () => {
      const rig = await makeRig();
      rig.seed();
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(0);
      expect(rig.page()).toContain(`## Run ${CLEAN}`);
      expect(rig.page()).not.toContain('## Run r2');
      expect(rig.page()).not.toContain(NOTE);
      expect(rig.world.machine().result).toMatchObject({ labels: [CLEAN] });
      expect(await rig.run(...NO_ARGUMENTS(rig), '--runs', `${CLEAN},${FAILURE}`, '--submit')).toBe(0);
      expect(rig.page()).toContain('## Run r2: failure, 2026-12-03');
      expect(rig.page()).toContain(NOTE);
      const privateOnly = await makeRig();
      privateOnly.put('private', FAILURE, failureDoc());
      expect(await privateOnly.run(...NO_ARGUMENTS(privateOnly), '--submit')).toBe(2);
      expect(privateOnly.world.screen.errorText).toContain('there is no public evidence file');
      expect(existsSync(privateOnly.pagePath)).toBe(false);
      expect(await privateOnly.run(...NO_ARGUMENTS(privateOnly), '--runs', FAILURE, '--submit')).toBe(0);
    });

    it('uses a raw lifecycle refusal only from a verified private evidence folder', async () => {
      const rig = await makeRig(bidEvaluation);
      const label = 'recovery-wait';
      const raw = 'The tool rejected early completion. Private detail.';
      const evidence = doc('lifecycle', '2026-12-04', [
        { id: 'l1-03', status: 'shown', refs: [transaction('recovery start'), transaction('recovery complete')] },
      ], {
        run: 'use-case-3-lifecycle', capability_id: bidEvaluation.agents[2]!.capability, audience: 'private',
        refusals: [{ step: 'l1-03', kind: 'tool', message: raw }],
      });
      expect(parseEvidence(evidence, label, bidEvaluation).steps.get('l1-03')?.complete).toBe(false);
      const page = renderPage({ header: HEADER, use: bidEvaluation, sources: [evidenceSource(evidence, label)] });
      expect(rowOf(page, 'l1-03')[4]).toBe(PAGE_TEXT.partialReference);
      expect(page).not.toContain(raw);
      rig.put('public', label, evidence);
      expect(await rig.run(...NO_ARGUMENTS(rig), '--runs', label, '--submit')).toBe(0);
      expect(rowOf(rig.page(), 'l1-03')[4]).toBe(PAGE_TEXT.partialReference);
      expect(rig.page()).not.toContain(raw);
      rig.put('private', 'private-wait', evidence);
      expect(await rig.run(...NO_ARGUMENTS(rig), '--runs', 'private-wait', '--submit')).toBe(0);
      expect(rowOf(rig.page(), 'l1-03')[4]).toBe(bidEvaluation.results.wording['Waiting time of a recovery']!.shows);
      expect(rig.page()).not.toContain(raw);
      expect(rig.world.screen.errorText).not.toContain(raw);

      const prior = await makeRig(priorAuthorization);
      prior.put('private', label, doc('failure', '2026-12-04', [
        { id: 'r2-c', status: 'shown', refs: [transaction('hold'), output('hold', 'hold')] },
      ], {
        run: 'use-case-2-failure', capability_id: priorAuthorization.agents[0]!.capability,
        refusals: [{ step: 'r2-c', kind: 'tool', message: raw }],
      }));
      expect(await prior.run(...NO_ARGUMENTS(prior), '--runs', label, '--submit')).toBe(0);
      expect(rowOf(prior.page(), 'r2-c')[4]).toBe(PAGE_TEXT.partialReference);

      const linked = await makeRig(bidEvaluation);
      linked.put('public', label, evidence);
      symlinkSync(join(linked.world.stateDir, 'evidence'), join(linked.world.stateDir, 'evidence', 'private'));
      expect(await linked.run(...NO_ARGUMENTS(linked), '--runs', label, '--submit')).toBe(2);
      expect(linked.world.screen.errorText).toContain('the private evidence folder is not a directory');
      expect(existsSync(linked.pagePath)).toBe(false);
    });

    it('refuses a list that is no list of labels: an empty item, a label twice, a bad label, an empty value, and too many', async () => {
      const rig = await makeRig();
      rig.seed();
      const labels = Array.from({ length: 17 }, (_, index) => `l${index}`).join(',');
      for (const list of [`${CLEAN},`, `,${CLEAN}`, `${CLEAN},${CLEAN}`, 'Upper', 'under_score', `${'a'.repeat(33)}`, '', labels]) {
        const arg = list === '' ? '--runs=' : `--runs=${list}`;
        expect(await rig.run(...NO_ARGUMENTS(rig), arg, '--submit'), list).toBe(2);
      }
      expect(existsSync(rig.pagePath)).toBe(false);
      expect(await rig.run(...NO_ARGUMENTS(rig), `--runs=${CLEAN},${FAILURE}`, '--submit')).toBe(0);
    });

    it('stops with exit 2 when there is no evidence file at all', async () => {
      const rig = await makeRig();
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(2);
      expect(rig.world.screen.errorText).toContain('there is no public evidence file');
      expect(existsSync(rig.pagePath)).toBe(false);
    });

    it('refuses two files with one label, a name that is no label, and a link, and skips the hidden and temporary files', async () => {
      const rig = await makeRig();
      rig.seed();
      rig.put('public', '.hidden', 'not json at all');
      writeFileSync(join(rig.world.stateDir, 'evidence', `${CLEAN}.json.tmp`), 'not json at all');
      writeFileSync(join(rig.world.stateDir, 'evidence', 'notes.txt'), 'not json at all');
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(0);
      rig.put('private', CLEAN, cleanDoc());
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(2);
      expect(rig.world.screen.errorText).toContain(`two evidence files have the label ${CLEAN}`);
      const other = await makeRig();
      other.seed();
      other.put('public', 'Bad_Name', cleanDoc());
      expect(await other.run(...NO_ARGUMENTS(other), '--submit')).toBe(2);
      expect(other.world.screen.errorText).toContain('is no label');
      const linked = await makeRig();
      linked.seed();
      symlinkSync(join(linked.world.stateDir, 'evidence', `${CLEAN}.json`), join(linked.world.stateDir, 'evidence', 'linked.json'));
      expect(await linked.run(...NO_ARGUMENTS(linked), '--submit')).toBe(2);
      expect(linked.world.screen.errorText).toContain('not a regular file');
    });
  });

  describe('the header file', () => {
    it('is required: a run without --header-file, with an empty value, or with a file that is not there stops with exit 2', async () => {
      const rig = await makeRig();
      rig.seed();
      expect(await rig.run('--submit')).toBe(2);
      expect(rig.world.screen.errorText).toContain('--header-file is required');
      expect(await rig.run('--header-file=', '--submit')).toBe(2);
      expect(await rig.run('--header-file', join(rig.world.dir, 'absent.txt'), '--submit')).toBe(2);
      expect(rig.world.screen.errorText).toContain('the header file cannot be read');
      expect(existsSync(rig.pagePath)).toBe(false);
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(0);
    });

    it('is refused above 8 KiB, and a file of exactly 8 KiB passes', async () => {
      const rig = await makeRig();
      rig.seed();
      writeFileSync(rig.header, `${'x'.repeat(HEADER_LIMIT_BYTES - 1)}\n`);
      expect(statSync(rig.header).size).toBe(8192);
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(0);
      writeFileSync(rig.header, `${'x'.repeat(HEADER_LIMIT_BYTES)}\n`);
      expect(statSync(rig.header).size).toBe(8193);
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(2);
      expect(rig.world.screen.errorText).toContain('the header file is larger than 8192 bytes');
      expect(rig.world.screen.errorText).not.toContain('xxxxxxxx');
    });

    it('is refused when it is a folder, a link, no UTF-8 text, text with a NUL character, blank, or text with a mark of a secret', async () => {
      const rig = await makeRig();
      rig.seed();
      const refused = async (message: string): Promise<void> => {
        expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(2);
        expect(rig.world.screen.errorText).toContain(message);
        expect(existsSync(rig.pagePath)).toBe(false);
      };
      const real = join(rig.world.dir, 'real.txt');
      writeFileSync(real, HEADER);
      rig.world.screen.errors.length = 0;
      writeFileSync(rig.header, Buffer.from([0x52, 0xff, 0xfe, 0x0a]));
      await refused('is not UTF-8 text');
      writeFileSync(rig.header, 'a\0b\n');
      await refused('NUL character');
      writeFileSync(rig.header, ' \n\t\n');
      await refused('holds no text');
      writeFileSync(rig.header, `Group\n${KEY_TEXT}\n`);
      await refused('mark of a secret');
      expect(rig.world.screen.text).not.toContain(KEY_TEXT);
      expect(await rig.run('--header-file', join(rig.world.dir), '--submit')).toBe(2);
      expect(rig.world.screen.errorText).toContain('not a regular file');
      const link = join(rig.world.dir, 'link.txt');
      symlinkSync(real, link);
      expect(await rig.run('--header-file', link, '--submit')).toBe(2);
      expect(await rig.run('--header-file', real, '--submit')).toBe(0);
    });

    it('is refused when it is a file of the key folder, by its real path and also through a link to the folder, and the same text outside the folder passes (RP1)', async () => {
      const rig = await makeRig();
      rig.seed();
      const root = rig.world.keys.root;
      writeFileSync(join(root, 'header.txt'), HEADER);
      const folderLink = join(rig.world.dir, 'keys-link');
      symlinkSync(root, folderLink);
      for (const path of [join(root, 'header.txt'), join(root, 'shared', 'fee.seed'), join(folderLink, 'header.txt'), join(folderLink, 'shared', 'fee.seed')]) {
        expect(await rig.run('--header-file', path, '--submit'), path).toBe(2);
        expect(rig.world.screen.errorText).toContain('the header file is inside the key folder');
      }
      expect(existsSync(rig.pagePath)).toBe(false);
      expect(rig.world.screen.text).not.toContain(rig.world.keys.seedOf('fee'));
      expect(rig.world.screen.errorText).not.toContain(rig.world.keys.seedOf('fee'));
      expect(rig.world.screen.text).not.toContain(HEADER.split('\n')[0]!);
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(0);
    });

    it('is refused when its text holds 40 or more hex characters in a row, and a text with 39 passes (RP2)', async () => {
      const rig = await makeRig();
      rig.seed();
      const refused = [`MOCK_OPERATOR_TOKEN=${'ab'.repeat(32)}\n`, `Group ${'0'.repeat(40)}\n`, `${'F'.repeat(64)}\n`];
      for (const text of refused) {
        writeFileSync(rig.header, text);
        expect(await rig.run(...NO_ARGUMENTS(rig), '--submit'), text).toBe(2);
        expect(rig.world.screen.errorText).toContain('40 or more hex characters in a row');
        expect(rig.world.screen.text).not.toContain(text.trim());
        expect(rig.world.screen.errorText).not.toContain(text.trim());
        expect(existsSync(rig.pagePath)).toBe(false);
      }
      for (const text of [`Group ${'0'.repeat(39)}\n`, `${'ab'.repeat(19)}-${'cd'.repeat(19)}\n`]) {
        writeFileSync(rig.header, text);
        expect(await rig.run(...NO_ARGUMENTS(rig), '--submit'), text).toBe(0);
      }
    });

    it('is refused when a line of its text has the form NAME=value, as a line of an env file has, even when the value is no hex; a text with an equals sign in another place passes', async () => {
      const rig = await makeRig();
      rig.seed();
      const token = 'Zk3'.repeat(16);
      const refused = [`MOCK_OPERATOR_TOKEN=${token}\n`, 'Group\nPORT=9120\n', 'Group\r\nname=value\r\n', 'A_B1=\n', `Group\n_x=${token}`];
      for (const text of refused) {
        writeFileSync(rig.header, text);
        rig.world.screen.lines.length = 0;
        rig.world.screen.errors.length = 0;
        expect(await rig.run(...NO_ARGUMENTS(rig), '--submit'), text).toBe(2);
        expect(rig.world.screen.errorText, text).toContain('the header file holds a line of the form NAME=value');
        expect(rig.world.screen.text, text).not.toContain(token);
        expect(rig.world.screen.errorText, text).not.toContain(token);
        expect(existsSync(rig.pagePath), text).toBe(false);
      }
      for (const text of ['Group: a=b\n', 'rate = 5\nGroup A=B is made up\n', '=value\n', '1ABC=2\n', 'Results for the made-up group\n']) {
        writeFileSync(rig.header, text);
        expect(await rig.run(...NO_ARGUMENTS(rig), '--submit'), text).toBe(0);
      }
    });

    it('is refused when the key folder cannot be checked: a real path of it that fails with a code other than ENOENT stops the run with exit 2, and a key folder that is not there is no reason to refuse', async () => {
      const rig = await makeRig();
      rig.seed();
      realpathFault.path = resolve(rig.world.keys.root);
      try {
        for (const code of ['EACCES', 'ELOOP', 'EIO']) {
          realpathFault.code = code;
          rig.world.screen.errors.length = 0;
          expect(await rig.run(...NO_ARGUMENTS(rig), '--submit'), code).toBe(2);
          expect(rig.world.screen.errorText, code).toContain(`the key folder cannot be checked (${code})`);
          expect(existsSync(rig.pagePath), code).toBe(false);
        }
        // A key folder that is not there holds no header file, so the check has nothing to find and the run goes on.
        realpathFault.code = 'ENOENT';
        expect(await rig.run(...NO_ARGUMENTS(rig), '--submit'), 'ENOENT').toBe(0);
      } finally {
        realpathFault.path = null;
      }
      // The twin: no fault, and the same run writes the page.
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(0);
    });
  });

  describe('an evidence file that is not usable', () => {
    const FILE_BROKEN: Array<[string, (value: Record<string, unknown>) => unknown, string]> = [
      ['a JSON value that is no object', () => ['x'], 'it is not a JSON object'],
      ['a kind that no run has', (value) => ({ ...value, kind: 'unknown-kind' }), 'kind is not the id of a run'],
      ['no kind', ({ kind: _kind, ...rest }) => rest, 'kind is not the id of a run'],
      ['a date that is no date', (value) => ({ ...value, date: '2026-13-45' }), 'date is not a date'],
      ['a date with a time', (value) => ({ ...value, date: '2026-12-01T10:00:00Z' }), 'date is not a date'],
      ['steps that are no list', (value) => ({ ...value, steps: {} }), 'steps is not a list'],
      ['a step that is no object', (value) => ({ ...value, steps: ['r1-01'] }), 'steps[0] is not an object'],
      ['a step id that is no id', (value) => ({ ...value, steps: [{ id: 'R1 01', status: 'shown', refs: [tx('x')] }] }), 'is not a step id'],
      ['a step that the data does not know', (value) => ({ ...value, steps: [{ id: 'r9-99', status: 'shown', refs: [tx('x')] }] }), 'is not a step of a run of this kind'],
      ['a step of the other kind', (value) => ({ ...value, steps: [{ id: 'r2-a', status: 'shown', refs: [tx('x')] }] }), 'is not a step of a run of this kind'],
      ['a step twice', (value) => ({ ...value, steps: [{ id: 'r1-01', status: 'shown', refs: [tx('x')] }, { id: 'r1-01', status: 'shown', refs: [tx('y')] }] }), 'repeats a step'],
      ['a status that is neither shown nor not_run', (value) => ({ ...value, steps: [{ id: 'r1-01', status: 'done', refs: [tx('x')] }] }), 'neither shown nor not_run'],
      ['refs that are no list', (value) => ({ ...value, steps: [{ id: 'r1-01', status: 'shown', refs: tx('x') }] }), 'refs is not a list'],
      ['too many refs', (value) => ({ ...value, steps: [{ id: 'r1-01', status: 'shown', refs: Array.from({ length: 33 }, (_, index) => tx(`r${index}`)) }] }), 'refs is not a list'],
      ['a reference that is a number', (value) => ({ ...value, steps: [{ id: 'r1-01', status: 'shown', refs: [7] }] }), 'no reference'],
      ['a reference with a space', (value) => ({ ...value, steps: [{ id: 'r1-01', status: 'shown', refs: ['a b'] }] }), 'no reference'],
      ['a labelled reference with a third member', (value) => ({ ...value, steps: [{ id: 'r1-01', status: 'shown', refs: [{ kind: 'escrow', value: tx('x'), more: 1 }] }] }), 'no reference'],
      ['a labelled transaction that is no hash', (value) => ({ ...value, steps: [{ id: 'r1-01', status: 'shown', refs: [{ kind: 'transaction', value: 'abc' }] }] }), 'no reference'],
      ['a note that is no text', (value) => ({ ...value, steps: [{ id: 'r1-01', status: 'not_run', refs: [], note: 7 }] }), 'note is not a text'],
      ['a note that is too long', (value) => ({ ...value, steps: [{ id: 'r1-01', status: 'not_run', refs: [], note: 'x'.repeat(2001) }] }), 'note is not a text'],
      ['a note with a mark of a secret', (value) => ({ ...value, steps: [{ id: 'r1-01', status: 'not_run', refs: [], note: `see ${KEY_TEXT}` }] }), 'mark of a secret'],
      ['a reference with a mark of a secret', (value) => ({ ...value, steps: [{ id: 'r1-01', status: 'shown', refs: [{ kind: 'escrow', value: KEY_TEXT }] }] }), 'mark of a secret'],
    ];
    for (const [name, change, rule] of FILE_BROKEN) {
      it(`refuses ${name} with exit 2, names the file and the rule, and writes nothing`, async () => {
        const rig = await makeRig();
        rig.put('public', CLEAN, change(cleanDoc()));
        expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(2);
        expect(rig.world.screen.errorText).toContain(`the evidence file ${CLEAN} is not usable`);
        expect(rig.world.screen.errorText).toContain(rule);
        expect(rig.world.screen.errorText).not.toContain(KEY_TEXT);
        expect(existsSync(rig.pagePath)).toBe(false);
      });
    }

    it('refuses text that is not JSON, and a file above the limit, and accepts the same file when it is repaired', async () => {
      const rig = await makeRig();
      rig.put('public', CLEAN, '{ not json');
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(2);
      expect(rig.world.screen.errorText).toContain(`the evidence file ${CLEAN} is not JSON`);
      rig.put('public', CLEAN, `${JSON.stringify(cleanDoc({ result: 'x'.repeat(4 * 1024 * 1024) }))}\n`);
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(2);
      expect(rig.world.screen.errorText).toContain('at most 4194304 bytes');
      rig.put('public', CLEAN, cleanDoc());
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(0);
    });

    it('accepts a file with every member that the refusals above break, in its good form', async () => {
      const rig = await makeRig();
      rig.put('public', CLEAN, cleanDoc({ extra_member: { token: 'a member that the page never reads', seed: 1 } }));
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(0);
      expect(rig.page()).toContain(`## Run ${CLEAN}: clean, 2026-12-01`);
    });
  });

  describe('the table of what a primitive shows and does not show', () => {
    it('has exactly the primitives of each case, each with two sentences and no dash that is not a hyphen', () => {
      for (const use of USE_CASES) {
        expect(indexResultPolicy(use.results, use.runs, use.evidenceSteps), use.name).toBeInstanceOf(Map);
        expect(new Set(Object.keys(use.results.wording))).toEqual(new Set(use.evidenceSteps.map((step) => step.primitive)));
        for (const [primitive, text] of Object.entries(use.results.wording)) {
          expect(text.shows.length, primitive).toBeGreaterThan(20);
          expect(text.doesNotShow.length, primitive).toBeGreaterThan(20);
          expect(`${text.shows}${text.doesNotShow}`).toMatch(/^[\x20-\x7e]*$/);
        }
      }
    });

    it('uses only the selected case data for the run, row proof and wording', () => {
      const row = { id: 'r1-02', status: 'shown', refs: [transaction('vault'), output('vault', 'vault')] };
      const evidence = doc('clean', '2026-12-01', [row], { run: 'use-case-47-clean' });
      const use = {
        ...data, name: 'test-case', results: {
          runPrefix: 'use-case-47' as const,
          wording: { ...data.results.wording, Vault: { shows: 'The case declares what this row shows.', doesNotShow: 'The case declares its limit.' } },
        },
      };
      const checked = parseEvidence(evidence, 'test', use);
      expect(checked.steps.get(row.id)?.complete).toBe(true);
      expect(rowOf(renderPage({ header: HEADER, use, sources: [evidenceSource(evidence, 'test')] }), row.id)[4]).toBe(use.results.wording.Vault.shows);
      const stricter = { ...use, evidenceSteps: use.evidenceSteps.map((step) => step.id === 'r1-02' ? { ...step, proof: { refs: { vault: 2, transaction: 1 } } } : step) };
      expect(parseEvidence(evidence, 'test', stricter).steps.get('r1-02')?.complete).toBe(false);
      const renderStricter = (value: unknown) => renderPage({ header: HEADER, use: stricter, sources: [evidenceSource(value, 'test')] });
      expect(rowOf(renderStricter(evidence), row.id)[4]).toBe(PAGE_TEXT.partialReference);
      expect(rowOf(renderStricter({ ...evidence, steps: [{ ...row, complete: true }] }), row.id)[4]).toBe(PAGE_TEXT.partialReference);
      expect(() => renderStricter(checked)).toThrow('run does not name this use case and run kind');
      expect(() => renderStricter({ ...evidence, steps: checked.steps })).toThrow('steps is not a list');
      expect(() => parseEvidence(evidence, 'test', data)).toThrow('run does not name this use case and run kind');
    });

    it('does not use a different proof for a step that occurs twice in the same run', async () => {
      const steps = [{ id: 'r1-02', status: 'shown', refs: [transaction('vault')] }];
      const evidence = doc('clean', '2026-12-01', steps);
      const original = data.evidenceSteps.find(({ id }) => id === 'r1-02')!;
      expect(parseEvidence(evidence, CLEAN, data).steps.get(original.id)?.complete).toBe(false);

      const loose = { ...original, what: 'Check just the transaction.', proof: { refs: { transaction: 1 } } };
      for (const run of ['clean', 'both'] as const) {
        const use = { ...data, evidenceSteps: [...data.evidenceSteps, { ...loose, run }] };
        expect(() => parseEvidence(evidence, CLEAN, use)).toThrow('id applies more than once');
        expect(() => renderPage({ header: HEADER, use, sources: [evidenceSource(evidence, CLEAN)] })).toThrow('id applies more than once');
        const rig = await makeRig(use);
        rig.put('public', CLEAN, evidence);
        expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(2);
        expect(rig.world.screen.errorText).toContain('id applies more than once');
        expect(existsSync(rig.pagePath)).toBe(false);
      }

      const disjoint: UseCase = { ...data, evidenceSteps: [...data.evidenceSteps, { ...loose, run: 'failure' }] };
      const clean = parseEvidence(evidence, CLEAN, disjoint);
      const failure = doc('failure', '2026-12-01', steps);
      expect(clean.steps.get(original.id)?.complete).toBe(false);
      expect(parseEvidence(failure, FAILURE, disjoint).steps.get(original.id)?.complete).toBe(true);
      const page = renderPage({ header: HEADER, use: disjoint, sources: [evidenceSource(failure, FAILURE)] });
      expect(page.split('\n').filter((line) => line.startsWith(`| ${original.id} |`))).toHaveLength(1);
      expect(rowOf(page, original.id)[1]).toBe(loose.what);
    });

    it('refuses an empty or malformed proof without going through the loader', () => {
      const evidence = doc('clean', '2026-12-01', [
        { id: 'r1-02', status: 'shown', refs: [transaction('vault'), output('vault', 'vault')] },
      ]);
      expect(parseEvidence(evidence, CLEAN, data).steps.get('r1-02')?.complete).toBe(true);
      for (const proof of [{ refs: {} }, { refs: { vault: 1, transaction: 0 } }, { refs: {}, audit: 'not public' }]) {
        const use = { ...data, evidenceSteps: data.evidenceSteps.map((row) => row.id === 'r1-02' ? { ...row, proof } : row) };
        expect(() => parseEvidence(evidence, CLEAN, use)).toThrow(/^the results policy is not usable: an evidence step/);
      }
    });

    it('stops a run with exit 2 when a step of the data has a primitive that the table lacks, and passes with the primitive in the table', async () => {
      for (const primitive of ['A primitive that is new', 'constructor']) {
        const added = { id: 'r1-12', run: 'clean' as const, what: 'A step that the table does not know.', primitive, actor: 'agent' as const, proof: { refs: { transaction: 1 } } };
        const enough = cleanDoc({ steps: [...cleanSteps(), { id: added.id, status: 'shown', refs: [transaction('unknown primitive')] }] });
        const incomplete = { ...data, evidenceSteps: [...data.evidenceSteps, added] };
        expect(() => parseEvidence(enough, CLEAN, incomplete)).toThrow('an evidence step has no results wording');
        const rig = await makeRig(incomplete);
        rig.put('public', CLEAN, enough);
        expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(2);
        expect(rig.world.screen.errorText).toContain('an evidence step has no results wording');
        expect(existsSync(rig.pagePath)).toBe(false);
      }
      const plain = await makeRig();
      plain.seed();
      expect(await plain.run(...NO_ARGUMENTS(plain), '--submit')).toBe(0);
    });

    it('stops a run with exit 2 when the page would hold a mark of a secret, and shows nothing of it', async () => {
      const rig = await makeRig();
      rig.put('public', CLEAN, doc('clean', '2026-12-01', [{ id: 'r1-02', status: 'shown', refs: [{ kind: 'bearer', value: 'x' }] }]));
      expect(await rig.run(...NO_ARGUMENTS(rig))).toBe(2);
      expect(rig.world.screen.errorText).toContain('the page holds a mark of a secret');
      expect(rig.world.screen.text).not.toContain('bearer');
      expect(existsSync(rig.pagePath)).toBe(false);
    });
  });

  describe('the content of the page', () => {
    it('holds only the header, the table, the data, the evidence and the fixed text of the page, and ends with the section Not covered', async () => {
      const rig = await makeRig();
      rig.seed();
      expect(await rig.run(...NO_ARGUMENTS(rig), '--runs', `${CLEAN},${FAILURE}`, '--submit')).toBe(0);
      const page = rig.page();
      const refs = [...cleanSteps(), ...failureSteps()].flatMap((step) => step.refs).flatMap((ref) => (typeof ref === 'string' ? [ref] : isLabelled(ref) ? [ref.kind, ref.value] : []));
      const known = [
        HEADER, data.title, EXPLORER_TX, CLEAN, FAILURE, 'clean', 'failure', '2026-12-01', '2026-12-03', NOTE, ...refs,
        ...Object.values(PAGE_TEXT).flat(), data.notCovered.lead, ...data.notCovered.items,
        ...Object.values(data.results.wording).flatMap((text) => [text.shows, text.doesNotShow]), ...data.evidenceSteps.flatMap((step) => [step.id, step.what, step.primitive]),
      ];
      let rest = page;
      for (const text of [...new Set(known)].sort((a, b) => b.length - a.length)) rest = rest.split(text).join('');
      expect(rest.match(/[A-Za-z0-9]/g)).toBeNull();
      const tail = page.slice(page.indexOf('## Not covered'));
      for (const item of [...data.notCovered.items, ...PAGE_TEXT.limitsItems]) expect(tail).toContain(item);
      expect(page.trimEnd().endsWith(PAGE_TEXT.limitsItems.at(-1)!)).toBe(true);
    });

    it('says that the jury result is a sample only in the page of a use case that has a step of a jury', () => {
      const tailOf = (use: UseCase): string[] => {
        const page = renderPage({ header: HEADER, use, sources: [] });
        return page.slice(page.indexOf(PAGE_TEXT.limitsLead)).trimEnd().split('\n').slice(2);
      };
      const [models, operator] = PAGE_TEXT.limitsItems;
      const needsCase = (use: UseCase): boolean => use.evidenceSteps.some(({ proof }) => proof.refs.case !== undefined);
      expect(PAGE_TEXT.limitsItems).toHaveLength(2);
      expect(USE_CASES.map((use) => [use.name, needsCase(use)])).toEqual([[data.name, true], [priorAuthorization.name, true], [bidEvaluation.name, true], [cloudProvisioning.name, false]]);
      for (const use of USE_CASES) {
        expect(tailOf(use), use.name).toEqual(needsCase(use) ? [`- ${models}`, `- ${PAGE_TEXT.juryLimit}`, `- ${operator}`] : [`- ${models}`, `- ${operator}`]);
      }
      // The data decides, and not the name of the use case: with a step that needs the reference of a case, the page of cloud provisioning has the sentence too.
      const [first, ...rest] = cloudProvisioning.evidenceSteps;
      const withJury: UseCase = { ...cloudProvisioning, evidenceSteps: [{ ...first!, proof: { ...first!.proof, refs: { ...first!.proof.refs, case: 1 } } }, ...rest] };
      expect(tailOf(withJury)).toEqual([`- ${models}`, `- ${PAGE_TEXT.juryLimit}`, `- ${operator}`]);
      // The page of cloud provisioning says in "Not covered" that no run covers a jury, and no line below it speaks of a jury result.
      const page = renderPage({ header: HEADER, use: cloudProvisioning, sources: [] });
      expect(page).toContain('No run covers a jury for a wrong verdict of the Policy Desk.');
      expect(page).not.toContain('jury result');
    });

    it('changes only the header when the header file changes', async () => {
      const rig = await makeRig();
      rig.seed();
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(0);
      const first = rig.page();
      writeFileSync(rig.header, 'Another group of the tests\n');
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(0);
      expect(rig.page()).toBe(first.split(HEADER).join('Another group of the tests\n'));
      expect(first.startsWith(HEADER)).toBe(true);
    });

    it('shows no text of the rest of the evidence file: the result text and the other members stay out of the page', async () => {
      const rig = await makeRig();
      rig.put('public', CLEAN, cleanDoc({ result: 'the secret answer of the agent', hires: [{ step: 'propose', note: 'a hire that the page does not list' }] }));
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(0);
      expect(rig.page()).not.toContain('the secret answer of the agent');
      expect(rig.page()).not.toContain('a hire that the page does not list');
    });
  });

  describe('status', () => {
    it('lists the evidence files by folder, and says whether the page exists', async () => {
      const rig = await makeRig();
      rig.seed();
      expect(await rig.run('status')).toBe(0);
      expect(rig.world.screen.text).toContain(`evidence files: ${CLEAN} (public), ${FAILURE} (private)`);
      expect(rig.world.screen.text).toContain('page: results/inventory-reorder.md does not exist yet');
      expect(await rig.run(...NO_ARGUMENTS(rig), '--submit')).toBe(0);
      expect(await rig.run('status')).toBe(0);
      expect(rig.world.screen.text).toMatch(/page: results\/inventory-reorder\.md exists, \d+ bytes/);
    });

    it('says that there is no evidence file when there is none', async () => {
      const rig = await makeRig();
      expect(await rig.run('status')).toBe(0);
      expect(rig.world.screen.text).toContain('evidence files: none');
    });
  });

  it('takes nothing back in cleanup', async () => {
    const rig = await makeRig();
    expect(await rig.run('cleanup')).toBe(0);
    expect(rig.world.machine()).toMatchObject({ command: 'cleanup', outcome: 'done', exit: 0 });
  });
});
