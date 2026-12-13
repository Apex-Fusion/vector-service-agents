#!/usr/bin/env node
// deploy/server/prove-mock-opa.mjs - local proof that the two deciders of the cloud systems of the mock service give the same answer.
//
// A tenant of the mock service has one of two deciders: the built-in decision (services/mock-systems/src/cloud.ts), or Open Policy Agent (OPA) with the policy of the folder
// services/mock-systems/policy. The script gives one table of cases to both, and it fails on any difference:
//   - each named case of services/mock-systems/test/support/cloud-cases.ts, which also names the answer that both must give;
//   - the facts of each combination of that file (23,040 sets of facts), on which the two are compared;
//   - inputs that are not of the shape that the service sends: the policy must give no decision for them.
// It asks the real OPA, the image that docker-compose.mock-systems.yml pins, started with the arguments of that file and with the policy folder of the repository as its bundle. It
// also checks what the service and a reader of the evidence rely on: each answer has a decision id, each answer names the revision of the bundle, the revision is the SHA-256 of the
// policy file, and OPA refuses a write of a policy or of data over its API. No CI job runs the policy, so run this script after each change of the policy or of the built-in decision.
//
// Run it in the foreground, from the root of the repository, after `pnpm install`. It needs Node 22 and Docker:
//   node deploy/server/prove-mock-opa.mjs
// The script starts OPA in a container that publishes its port on the loopback address only, and it removes the container at its end.
// Settings (all optional): PROOF_OPA_PORT (18181), and PROOF_OPA_URL. With PROOF_OPA_URL the script starts no container. It asks the OPA at that http origin, which must be a program
// that was started for this proof with the same image, the same arguments and the same policy folder: the script tries to write to it, to see the write refused.
// The exit code is 0 when every check passes.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = join(here, '..', '..');

/** The version of OPA and its image by digest. docker-compose.mock-systems.yml names the same image, and a test holds the two together. */
export const OPA_VERSION = '1.23.2';
export const OPA_IMAGE = 'openpolicyagent/opa@sha256:f57f4160734681b7214bc24d9f39492de30aef329159fda6fed053b5b0ad8363';
/** The port of OPA inside its container, and the address of the setting MOCK_OPA_URL on the network of the compose project. */
export const OPA_PORT = 8181;
export const OPA_URL = `http://opa:${OPA_PORT}`;
/** Where the bundle is in the container. OPA names a bundle of a folder by its path, so this is also the name of the bundle in an answer. */
export const OPA_BUNDLE = '/policy';
/**
 * The arguments of OPA, as the compose file gives them. `--skip-version-check` stops the one call that OPA makes on its own, to ask for its latest release. The decision log on the
 * console gives each answer its decision id. There is no `--watch`: the policy of a running container does not change.
 */
export const OPA_ARGS = ['run', '--server', `--addr=0.0.0.0:${OPA_PORT}`, '--skip-version-check', '--set=decision_logs.console=true', '--bundle', OPA_BUNDLE];
/** The memory limit of the container. */
export const OPA_MEMORY = '256m';
/** The policy folder in the repository. */
export const POLICY_FOLDER = 'services/mock-systems/policy';
/** The path of the query of the service. The table that the script loads names the path of the service, and the script compares the two. */
export const DECISION_PATH = '/v1/data/cloud/decision';

/** What a decider said: `pass`, the code of a refusal, or the reason why the answer is no decision. */
export function answerOf(body) {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return 'no JSON object';
  if (!Object.hasOwn(body, 'result')) return 'no result';
  const { result } = body;
  if (typeof result !== 'object' || result === null || Array.isArray(result)) return 'a result of another shape';
  const members = Object.keys(result).length;
  if (result.allow === true && members === 1) return 'pass';
  if (result.allow === false && members === 2 && typeof result.code === 'string') return result.code;
  return 'a result of another shape';
}

/** The revision of the one bundle of an answer, or null. */
export function revisionOf(body) {
  const bundles = Object.values(body?.provenance?.bundles ?? {});
  return bundles.length === 1 && typeof bundles[0]?.revision === 'string' ? bundles[0].revision : null;
}

/** Inputs that are not of the shape that the service sends, made from one that is. The policy has no decision for each. */
export function malformedInputs(good) {
  const without = (object, name) => Object.fromEntries(Object.entries(object).filter(([key]) => key !== name));
  return [
    ['an empty input', {}],
    ['no input', undefined],
    ['a list', [good]],
    ...Object.keys(good).map((name) => [`no ${name}`, without(good, name)]),
    ['a member more', { ...good, tenant: 'run1' }],
    ['an environment that is not in the list', { ...good, address: { ...good.address, environment: 'test' } }],
    ['a class that is not in the list', { ...good, address: { ...good.address, class: 'storage' }, plan: { ...good.plan, class: 'storage' } }],
    ['an address with a member more', { ...good, address: { ...good.address, tenant: 'run1' } }],
    ['a plan with no size', { ...good, plan: without(good.plan, 'size') }],
    ['a plan with a cost class that is not in the list', { ...good, plan: { ...good.plan, cost_class: 'free' } }],
    ['a price line with no units', { ...good, priced: without(good.priced, 'units') }],
    ['a price line with units as a text', { ...good, priced: { ...good.priced, units: '1' } }],
    ['a price line with units below nothing', { ...good, priced: { ...good.priced, units: -1 } }],
    ['a price line with units that are no whole number', { ...good, priced: { ...good.priced, units: 0.5 } }],
    ['a price line that is false', { ...good, priced: false }],
    ['a verdict with a state that is not in the list', { ...good, verdict: { state: 'unknown' } }],
    ['a verdict that is good and names no verdict', { ...good, verdict: { state: 'good' } }],
    ['a verdict that is not in the list', { ...good, verdict: { state: 'good', verdict: 'maybe' } }],
    ['a verdict that was refused with a code that is not in the list', { ...good, verdict: { state: 'refused', code: 'verdict_unavailable' } }],
    ['a verdict with the words of a check', { ...good, verdict: { state: 'refused', code: 'verdict_invalid', detail: 'x' } }],
    ['a verdict that is good with a member more', { ...good, verdict: { state: 'good', verdict: 'allow', code: 'verdict_invalid' } }],
    ['an approval with a state that is not in the list', { ...good, approval: { state: 'unknown' } }],
    ['an approval that was refused with a code that is not in the list', { ...good, approval: { state: 'refused', code: 'approval_unavailable' } }],
    ['an approval that is good with a member more', { ...good, approval: { state: 'good', code: 'approval_expired' } }],
    ['a quota with no use', { ...good, quota: { units: 8 } }],
    ['a quota with units as a text', { ...good, quota: { units: '8', used: 0 } }],
    ['a quota below nothing', { ...good, quota: { units: 8, used: -1 } }],
    ['a quota that is null', { ...good, quota: null }],
  ];
}

// The table, the built-in decision and the input of the adapter are TypeScript of the mock service. A child process loads them with the loader of the service, and prints what the
// script compares. The script itself has no dependency.
const LOADER = `
import { CLOUD_CASES, sweepFacts } from './test/support/cloud-cases.ts';
import { decideCloud } from './src/cloud.ts';
import { CLOUD_POLICY_SHA256, OPA_DECISION_PATH, opaInput } from './src/opa.ts';
const builtin = (facts) => { const decided = decideCloud(facts); return decided.ok ? 'pass' : decided.refusal.code; };
const cases = CLOUD_CASES.map((given) => ({ name: given.name, input: opaInput(given.facts), table: given.answer, builtin: builtin(given.facts) }));
const sweep = sweepFacts().map((facts) => ({ input: opaInput(facts), builtin: builtin(facts) }));
process.stdout.write(JSON.stringify({ sha256: CLOUD_POLICY_SHA256, path: OPA_DECISION_PATH, cases, sweep }));
`;

function loadTable() {
  const loaded = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', LOADER], { cwd: join(root, 'services', 'mock-systems'), encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (loaded.status !== 0) throw new Error(`the table of cases could not be loaded. Run "pnpm install" at the root of the repository first.\n${(loaded.stderr || '').slice(0, 2000)}`);
  return JSON.parse(loaded.stdout);
}

function need(tool, args) {
  const r = spawnSync(tool, args, { encoding: 'utf8' });
  if (r.error || r.status !== 0) throw new Error(`this script needs ${tool}: "${tool} ${args.join(' ')}" failed${r.stderr ? `: ${r.stderr.trim().slice(0, 300)}` : ''}`);
  return r.stdout.trim();
}

function portOf(name, fallback) {
  const value = process.env[name] === undefined || process.env[name] === '' ? fallback : Number(process.env[name]);
  if (!Number.isInteger(value) || value < 1024 || value > 65_535) throw new Error(`${name} must be a port from 1024 to 65535`);
  return value;
}

/** The origin of an OPA that the caller names: plain http, a host and a port, and nothing else. An address with a path, a query, a fragment, a user name or a password is refused: the script sends it no credential. */
export function originOf(name, value) {
  let url;
  try { url = new URL(value); } catch { throw new Error(`${name} must be an http origin such as http://127.0.0.1:18181`); }
  if (url.protocol !== 'http:' || url.pathname !== '/' || url.search !== '' || url.hash !== '' || url.username !== '' || url.password !== '') throw new Error(`${name} must be an http origin such as http://127.0.0.1:18181`);
  return url.origin;
}

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** One request to OPA, with a time limit. The answer is its status and its body as JSON, or as text when it is no JSON. */
async function request(base, method, path, body) {
  const type = typeof body === 'string' ? 'text/plain' : method === 'PATCH' ? 'application/json-patch+json' : 'application/json';
  const response = await fetch(`${base}${path}`, {
    method, redirect: 'error', signal: AbortSignal.timeout(10_000),
    ...(body === undefined ? {} : { headers: { 'content-type': type }, body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
  const text = await response.text();
  try { return { status: response.status, body: JSON.parse(text) }; } catch { return { status: response.status, body: text }; }
}

/** Runs `work` for each item, `width` at a time, and gives the results in the order of the items. */
async function each(items, width, work) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    for (let index = next++; index < items.length; index = next++) results[index] = await work(items[index], index);
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker));
  return results;
}

async function main() {
  const policy = readFileSync(join(root, POLICY_FOLDER, 'cloud.rego'));
  const sha256 = createHash('sha256').update(policy).digest('hex');
  const manifest = JSON.parse(readFileSync(join(root, POLICY_FOLDER, '.manifest'), 'utf8'));
  const table = loadTable();

  const rows = [];
  const failures = [];
  const check = (name, problems, shown = '') => {
    rows.push({ name, shown, ok: problems.length === 0 });
    if (problems.length > 0) failures.push(`${name}: ${problems.join('; ')}`);
  };

  check('the revision of the manifest is the SHA-256 of the policy file, and the service names the same value', [
    ...(manifest.revision === sha256 ? [] : [`the manifest says ${manifest.revision}, and the file has ${sha256}`]),
    ...(table.sha256 === sha256 ? [] : [`the service says ${table.sha256}, and the file has ${sha256}`]),
    ...(Object.hasOwn(manifest, 'roots') ? ['the manifest names roots: the bundle would not own every path'] : []),
    ...(table.path === DECISION_PATH ? [] : [`the service asks ${table.path}, and this script asks ${DECISION_PATH}`]),
  ], sha256);

  const given = process.env.PROOF_OPA_URL ?? '';
  const started = given === '';
  const container = `prove-mock-opa-${process.pid}`;
  const docker = (...args) => spawnSync('docker', args, { encoding: 'utf8' });
  let base = started ? '' : originOf('PROOF_OPA_URL', given);
  let cleaned = !started;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    docker('rm', '--force', container);
  };
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { cleanup(); process.exit(130); });

  try {
    if (started) {
      need('docker', ['version', '--format', '{{.Server.Version}}']);
      const port = portOf('PROOF_OPA_PORT', 18181);
      const mount = `${join(root, POLICY_FOLDER)}:${OPA_BUNDLE}:ro`;
      // The strict check of the compiler, with no network.
      const strict = docker('run', '--rm', '--network', 'none', '--volume', mount, OPA_IMAGE, 'check', '--strict', `${OPA_BUNDLE}/cloud.rego`);
      check('the strict check of the compiler passes the policy file', strict.status === 0 ? [] : [`opa check --strict failed: ${(strict.stderr || strict.stdout || '').trim().slice(0, 500)}`]);
      // The hardening lines and the memory limit of the compose file. The one difference is the port, which the proof publishes on the loopback address.
      const run = docker(
        'run', '--detach', '--name', container, '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', '--memory', OPA_MEMORY,
        '--publish', `127.0.0.1:${port}:${OPA_PORT}`, '--volume', mount, OPA_IMAGE, ...OPA_ARGS,
      );
      if (run.status !== 0) throw new Error(`docker could not start OPA: ${(run.stderr || '').trim().slice(0, 500)}`);
      base = `http://127.0.0.1:${port}`;
    }

    // OPA answers its health check when the bundle is loaded.
    let healthy = false;
    for (let attempt = 0; attempt < 100 && !healthy; attempt += 1) {
      healthy = await request(base, 'GET', '/health?bundles=true').then((r) => r.status === 200, () => false);
      if (!healthy) await wait(200);
    }
    if (!healthy) throw new Error(`OPA at ${base} did not answer its health check in 20 seconds${started ? `:\n${(docker('logs', '--tail', '20', container).stderr || '').slice(0, 2000)}` : ''}`);

    const decide = (input) => request(base, 'POST', `${DECISION_PATH}?provenance=true`, input === undefined ? {} : { input });
    /** What is wrong with an answer as an answer of the pinned OPA with the bundle of the repository. */
    const evidence = (answer) => [
      ...(answer.status === 200 ? [] : [`the status was ${answer.status}`]),
      ...(typeof answer.body?.decision_id === 'string' && answer.body.decision_id !== '' ? [] : ['the answer has no decision id']),
      ...(revisionOf(answer.body) === sha256 ? [] : [`the answer names the revision ${revisionOf(answer.body)}, and the policy file has ${sha256}`]),
      ...(Object.keys(answer.body?.provenance?.bundles ?? {}).join() === OPA_BUNDLE ? [] : [`the bundle of the answer is not ${OPA_BUNDLE}`]),
      ...(answer.body?.provenance?.version === OPA_VERSION ? [] : [`the program is OPA ${answer.body?.provenance?.version}, and the pinned version is ${OPA_VERSION}`]),
    ];

    // Each named case: the table, the built-in decision and OPA give one answer.
    const ids = new Set();
    for (const row of table.cases) {
      const answer = await decide(row.input);
      const opa = answerOf(answer.body);
      ids.add(answer.body?.decision_id);
      check(row.name, [
        ...evidence(answer),
        ...(row.builtin === row.table ? [] : [`the built-in decision says ${row.builtin}, and the table says ${row.table}`]),
        ...(opa === row.table ? [] : [`OPA says ${opa}, and the table says ${row.table}`]),
      ], `${row.table}`);
    }
    check('each answer has a decision id of its own', ids.size === table.cases.length && !ids.has(undefined) ? [] : [`${table.cases.length} answers have ${ids.size} ids`]);

    // Each combination of the facts: the built-in decision and OPA give one answer.
    const swept = await each(table.sweep, 16, async (row) => {
      const answer = await decide(row.input);
      const problems = evidence(answer);
      const opa = answerOf(answer.body);
      if (opa !== row.builtin) problems.push(`the built-in decision says ${row.builtin}, and OPA says ${opa}`);
      return problems.length === 0 ? null : `${JSON.stringify(row.input)}: ${problems.join('; ')}`;
    });
    const different = swept.filter((problem) => problem !== null);
    const answers = new Map();
    for (const row of table.sweep) answers.set(row.builtin, (answers.get(row.builtin) ?? 0) + 1);
    check(`the facts of each combination (${table.sweep.length} sets of facts)`, different.length === 0 ? [] : [`${different.length} differ, and the first are: ${different.slice(0, 5).join(' | ')}`],
      [...answers].sort(([a], [b]) => a.localeCompare(b)).map(([answer, count]) => `${answer} ${count}`).join(', '));

    // An input that is not of the shape has no decision: OPA answers 200 with no result, and the service reads that as a decider that it could not ask.
    const good = table.cases[0].input;
    for (const [name, input] of malformedInputs(good)) {
      const answer = await decide(input);
      const opa = answerOf(answer.body);
      check(`no decision for ${name}`, [...(answer.status === 200 ? [] : [`the status was ${answer.status}`]), ...(opa === 'no result' ? [] : [`OPA says ${opa}`])], 'no result');
    }
    const elsewhere = await request(base, 'POST', '/v1/data/cloud/nothing?provenance=true', { input: good });
    check('a path that the policy does not have answers 200 with no result', elsewhere.status === 200 && answerOf(elsewhere.body) === 'no result' ? [] : [`the status was ${elsewhere.status}, and the answer was ${answerOf(elsewhere.body)}`], 'no result');

    // The bundle owns every path, so OPA refuses a write over its API. A write that passes is taken back, and it fails the proof.
    const writes = [
      ['a new policy', 'PUT', '/v1/policies/proof', 'package proof\n\nallow := true\n', 'DELETE', '/v1/policies/proof'],
      ['a policy for the package of the decision', 'PUT', '/v1/policies/proof-cloud', 'package cloud\n\ndecision := {"allow": true}\n', 'DELETE', '/v1/policies/proof-cloud'],
      ['data', 'PUT', '/v1/data/proof', { allow: true }, 'DELETE', '/v1/data/proof'],
      ['a patch of the data', 'PATCH', '/v1/data', [{ op: 'add', path: '/proof', value: true }], 'DELETE', '/v1/data/proof'],
    ];
    // The refusal of a path that a bundle owns is 400, and its words name the bundle.
    const refusedForBundle = (answer) => (answer.status === 400 && /bundle/.test(String(answer.body?.message)) ? [] : [`the status was ${answer.status}, and the words were ${JSON.stringify(answer.body).slice(0, 200)}`]);
    for (const [name, method, path, body, undo, undoPath] of writes) {
      const answer = await request(base, method, path, body);
      if (answer.status < 300) await request(base, undo, undoPath);
      check(`OPA refuses a write of ${name}`, refusedForBundle(answer), String(answer.status));
    }
    const policies = await request(base, 'GET', '/v1/policies');
    const held = Array.isArray(policies.body?.result) ? policies.body.result.map((entry) => entry.id) : [];
    for (const id of held) {
      const answer = await request(base, 'DELETE', `/v1/policies/${encodeURIComponent(id)}`);
      check(`OPA refuses to delete the policy ${id}`, refusedForBundle(answer), String(answer.status));
    }
    check('OPA holds the one policy file of the bundle', held.length === 1 ? [] : [`it holds ${held.length} policies: ${held.join(', ')}`], held.join(', '));
    const after = await decide(good);
    check('the decision is the same after the writes that were refused', [...evidence(after), ...(answerOf(after.body) === table.cases[0].table ? [] : [`OPA says ${answerOf(after.body)}`])], table.cases[0].table);

    if (started) {
      // The decision log on the console has the last decision, with its id.
      await wait(500);
      const logs = docker('logs', '--tail', '50', container);
      const logged = `${logs.stdout}${logs.stderr}`.includes(after.body?.decision_id ?? 'no decision id');
      check('the decision log on the console has the id of the last decision', logged ? [] : ['the log of the container does not hold the id']);
    }

    console.log(`\nOPA ${OPA_VERSION} at ${base}${started ? ` in ${OPA_IMAGE}` : ' (PROOF_OPA_URL)'}; the policy folder ${POLICY_FOLDER}, revision ${sha256}\n`);
    const width = Math.min(110, Math.max(...rows.map((r) => r.name.length)));
    for (const r of rows) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name.padEnd(width)}  ${r.shown}`);
    if (started) {
      const stats = docker('stats', '--no-stream', '--format', '{{.MemUsage}}', container);
      if (stats.status === 0) console.log(`\nmemory of the container after the run: ${stats.stdout.trim()}`);
    }
    console.log(`\n${rows.length - failures.length} of ${rows.length} checks pass.`);
    for (const f of failures) console.log(`FAILED: ${f}`);
    if (failures.length > 0) process.exitCode = 1;
  } finally {
    cleanup();
    if (started) console.log(`removed: container ${container}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
