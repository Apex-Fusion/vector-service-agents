// agents/provisioning-agent/test/deploy.test.ts
// The deploy pack of the Provisioning Agent, in deploy/server: the compose file, the env example and the Caddy block. Two containers run it: a runtime in front of a service. The runtime holds the supplier key, serves the
// advert, claims the escrow of a hirer and calls the service. The service does the work and holds the nine keys of the agent: the service key, two delegation keys and two keys for each of its three subagents. Both read one env file.
//
// A guard here takes a text and gives the list of what is wrong with it. The list is empty for the real file, and it names the rule for each copy that breaks one. Each refusal has an accepted twin.
// The question of the pack: can a container start with a key that it must not hold, on a public port, from an image that a tag can move, from a build on the host, or on a network that another container shares?
// No test here uses the network, Docker or the clock. The guards of the repository root (scripts/deploy.test.mjs) hold the pack against the other packs of the host: the names, the ports and the README of the host.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { parse, stringify } from 'yaml';
import { JOB_DEADLINE_MS, MAX_PROCESSING_WINDOW_MS, MIN_PROCESSING_WINDOW_MS, PORT_DEFAULT, PRICE_DEFAULT_LOVELACE, STATE_DIR_DEFAULT } from '../src/serve/settings.ts';
import { SETTINGS, SHUTDOWN_WAIT_MS } from '../src/serve/start.ts';

// --- the files ---------------------------------------------------------------------------------------------------------------------------------------

const root = fileURLToPath(new URL('../../../', import.meta.url));
const readPack = (name: string): string => readFileSync(join(root, 'deploy', 'server', name), 'utf8');
const START_TEXT = readFileSync(new URL('../src/serve/start.ts', import.meta.url), 'utf8');
const README_TEXT = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

const FILES = {
  compose: 'docker-compose.provisioning-agent.yml',
  example: '.env.provisioning-agent.example',
  snippet: 'Caddyfile.provisioning-agent.snippet',
  runbook: 'RUNBOOK-provisioning-agent.md',
} as const;
/** The env file that the service and the runtime both read. */
const ENV_FILE = '.env.provisioning-agent';

const composeText = readPack(FILES.compose);
const exampleText = readPack(FILES.example);
const snippetText = readPack(FILES.snippet);

// --- what the pack says: names, ports, hosts, images ------------------------------------------------------------------------------------------------

const REPOSITORY = 'ghcr.io/apex-fusion/vector-service-agents';
const RUNTIME_CONTAINER = 'provisioning-runtime';
const SERVICE_CONTAINER = 'provisioning-service';
const PROJECT = 'provisioning-agent';
const RUNTIME_PORT = 8080;
const RUNTIME_HOST_PORT = 8114;
const SERVICE_UPSTREAM = `${SERVICE_CONTAINER}:${PORT_DEFAULT}`;
const RUNTIME_UPSTREAM = `${RUNTIME_CONTAINER}:${RUNTIME_PORT}`;
const HOST = 'mp-suppliers-provisioning.vector.apexfusion.org';
const VOLUME = 'provisioning-state';
/** The setting of the service that names its state directory: the compose file sets it to the volume. */
const STATE_DIR_SETTING = 'PROVISIONING_STATE_DIR';
/** The runtime waits this long for the service beyond the deadline of a job. */
const RUNTIME_EXTRA_WAIT_MS = 60_000;
const SERVICE_TIMEOUT_MS = JOB_DEADLINE_MS + RUNTIME_EXTRA_WAIT_MS;
/** The runtime refuses to boot unless its wait for the service ends this long before the window of the advert. */
const RUNTIME_WINDOW_MARGIN_MS = 60_000;
/** The service stops a job at the end of its wait, and compose gives it this much more time to log what it abandoned and to exit. */
const STOP_GRACE = `${SHUTDOWN_WAIT_MS / 1000 + 30}s`;
/** The paths that the Caddy block sends to the service. Every other path goes to the runtime. */
const SERVICE_PATHS: readonly string[] = ['/agent.json', '/cosign/delegate'];

/** The variables of the service that hold a key: the runtime blanks every one of them. The settings of the service name them, and the start file reads each one in the call that takes it. */
const KEY_VARIABLES = SETTINGS.filter((name) => name.endsWith('_PRIV_KEY_HEX'));
const KEY_VARIABLES_OF_THE_START = [...START_TEXT.matchAll(/requiredEnv\('([A-Z0-9_]+_PRIV_KEY_HEX)', env\./g)].map((hit) => hit[1]);

/** A text of the shape of a key, made here so that this file holds no such run. */
const HEX = 'ab'.repeat(32);

// --- small helpers -------------------------------------------------------------------------------------------------------------------------------------

type Model = Record<string, any>;
const isModel = (value: unknown): value is Model => typeof value === 'object' && value !== null && !Array.isArray(value);
/** The same value in every key order. */
const canonical = (value: unknown): string => JSON.stringify(value, (_key, part: unknown) => (isModel(part) ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => a.localeCompare(b))) : part));
const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);
/** A name whose value is a secret: the text of a problem about it never shows the value. */
const SECRET_NAME = /PRIV_KEY|SECRET|TOKEN|PASSWORD|API_KEY|AUTH_HEADER/;

/** What a fault expects of a problem: a pattern that the problem matches. */
type Fault = readonly [what: string, text: string, expected: RegExp];
/** Each fault gives a problem that the pattern matches, and no problem shows the text of the shape of a key. */
function expectRefused(faults: readonly Fault[], problemsOf: (text: string) => string[]): void {
  for (const [what, text, expected] of faults) {
    const problems = problemsOf(text);
    expect(problems.some((problem) => expected.test(problem)), `${what}: found ${JSON.stringify(problems)}`).toBe(true);
    expect(problems.join('\n').includes(HEX), `${what}: a problem shows no value of the shape of a key`).toBe(false);
  }
}

/** Replaces every copy of a part. A part that the text does not hold stops the test: a change that changes nothing proves nothing. */
function swap(text: string, from: string, to: string): string {
  expect(text.split(from).length, `the text holds: ${from}`).toBeGreaterThan(1);
  return text.split(from).join(to);
}

/** The text of a copy of the compose file: parsed, changed by `change`, and written again. */
function composeWith(change: (compose: Model) => void): string {
  const copy = structuredClone(parse(composeText)) as Model;
  change(copy);
  return stringify(copy);
}

// --- the compose file ----------------------------------------------------------------------------------------------------------------------------------

/** What the runtime sets in its environment. The compose values win over the env file, so these are the values of the container. Every key variable of the service is blank. */
const RUNTIME_ENVIRONMENT: Readonly<Record<string, string>> = {
  CAPABILITY_KIND: 'custom',
  SERVICE_URL: `http://${SERVICE_UPSTREAM}/`,
  SERVICE_PRECHECK_URL: `http://${SERVICE_UPSTREAM}/precheck`,
  SERVICE_CONTENT_TYPE: 'application/json',
  SERVICE_TIMEOUT_MS: String(SERVICE_TIMEOUT_MS),
  ADVERT_MAX_PROCESSING_MS: String(MIN_PROCESSING_WINDOW_MS),
  PORT: String(RUNTIME_PORT),
  PUBLIC_ORIGIN: `https://${HOST}`,
  RELEASE_WATCHER: '1',
  ...Object.fromEntries(KEY_VARIABLES.map((name) => [name, ''])),
};
/** What the service sets in its environment: where it listens, its state directory, and a blank for the supplier key, which is the key of the runtime. */
const SERVICE_ENVIRONMENT: Readonly<Record<string, string>> = { PORT: String(PORT_DEFAULT), HOST: '0.0.0.0', SUPPLIER_PRIV_KEY_HEX: '', [STATE_DIR_SETTING]: STATE_DIR_DEFAULT };
/** What both containers have: a restart rule, no capability, no new privilege and a log with a limit. */
const BOTH_HAVE: Readonly<Record<string, unknown>> = {
  restart: 'unless-stopped',
  cap_drop: ['ALL'],
  security_opt: ['no-new-privileges:true'],
  logging: { driver: 'json-file', options: { 'max-size': '10m', 'max-file': '3' } },
};
/** A key of a container that the pack never has: a build on the host, a network of its own, more rights, a view of the host. */
const NEVER = ['build', 'networks', 'network_mode', 'privileged', 'cap_add', 'pid', 'ipc', 'devices', 'extra_hosts', 'user'] as const;
const DIGEST = /@sha256:(?:<digest>|[0-9a-f]{64})$/;
const CONTAINERS = {
  runtime: { image: `${REPOSITORY}/agent-runtime`, container: RUNTIME_CONTAINER, environment: RUNTIME_ENVIRONMENT, port: `127.0.0.1:${RUNTIME_HOST_PORT}:${RUNTIME_PORT}`, volumes: undefined, memory: '768m' },
  service: { image: `${REPOSITORY}/provisioning-agent`, container: SERVICE_CONTAINER, environment: SERVICE_ENVIRONMENT, port: `127.0.0.1:${PORT_DEFAULT}:${PORT_DEFAULT}`, volumes: [`${VOLUME}:${STATE_DIR_DEFAULT}`], memory: '1024m' },
} as const;

/** What is wrong with a compose file of the pack. A problem names the container, the key and the rule, and never a value of a key variable. */
function composeProblems(text: string): string[] {
  const problems: string[] = [];
  const compose: unknown = parse(text);
  if (!isModel(compose) || !isModel(compose.services)) return ['the compose file has no services'];
  if (compose.name !== PROJECT) problems.push(`the project must be ${PROJECT}`);
  if ('networks' in compose) problems.push('the compose file must have no networks key: the two containers are alone on the default network of the project');
  if (!same(Object.keys(compose.services).sort(), ['runtime', 'service'])) problems.push('the containers must be the runtime and the service, and no other');
  if (!same(compose.volumes, { [VOLUME]: { name: VOLUME } })) problems.push(`the one volume must be ${VOLUME}, under its own name`);
  for (const [name, want] of Object.entries(CONTAINERS)) {
    const container: unknown = compose.services[name];
    if (!isModel(container)) {
      problems.push(`the ${name} is missing`);
      continue;
    }
    for (const key of NEVER) if (key in container) problems.push(`the ${name} must have no ${key} key`);
    if (typeof container.image !== 'string' || !container.image.startsWith(`${want.image}@`) || !DIGEST.test(container.image)) problems.push(`the ${name} must name the image ${want.image} by its digest`);
    if (container.container_name !== want.container) problems.push(`the container of the ${name} must be ${want.container}`);
    if (!same(container.env_file, [{ path: `./${ENV_FILE}`, required: true }])) problems.push(`the ${name} must read ${ENV_FILE} and need it`);
    const environment: Model = isModel(container.environment) ? container.environment : {};
    for (const [key, value] of Object.entries(want.environment)) if (environment[key] !== value) problems.push(`the ${name} must set ${key} to ${value === '' ? 'an empty string' : JSON.stringify(value)}`);
    for (const key of Object.keys(environment)) if (!Object.hasOwn(want.environment, key)) problems.push(`the ${name} sets ${key}, which the pack does not give it`);
    for (const [key, value] of Object.entries(environment)) if (SECRET_NAME.test(key) && value !== '') problems.push(`the ${name} writes a value for ${key}`);
    if (!same(container.ports, [want.port])) problems.push(`the ${name} must publish ${want.port} and no other port`);
    if (!same(container.volumes, want.volumes)) problems.push(`the ${name} must mount ${want.volumes === undefined ? 'nothing' : want.volumes.join(', ')}`);
    if (container.mem_limit !== want.memory) problems.push(`the ${name} must have the memory limit ${want.memory}`);
    for (const [key, value] of Object.entries(BOTH_HAVE)) if (!same(container[key], value)) problems.push(`the ${name} must have ${key} ${JSON.stringify(value)}`);
  }
  const { runtime, service } = compose.services as Model;
  if (isModel(runtime) && !same(runtime.depends_on, ['service'])) problems.push('the runtime must start after the service');
  if (isModel(service) && service.stop_grace_period !== STOP_GRACE) problems.push(`the service must have ${STOP_GRACE} to stop: its wait for a job that runs, and 30 s more`);
  return problems;
}

describe('the compose file', () => {
  test('the real file passes: two containers, each image by digest, each port on 127.0.0.1, no shared network, and each container with its own keys only', () => {
    expect(composeProblems(composeText)).toStrictEqual([]);
  });

  test('the runtime blanks each key of the service, and the keys of the service are those that the start reads', () => {
    expect(KEY_VARIABLES).toHaveLength(9);
    expect([...KEY_VARIABLES].sort()).toStrictEqual([...KEY_VARIABLES_OF_THE_START].sort());
    const runtime = (parse(composeText) as Model).services.runtime.environment as Record<string, string>;
    expect(Object.keys(runtime).filter((name) => name.endsWith('_PRIV_KEY_HEX')).sort()).toStrictEqual([...KEY_VARIABLES].sort());
    for (const name of KEY_VARIABLES) expect(runtime[name], name).toBe('');
    expect(Object.hasOwn(runtime, 'SUPPLIER_PRIV_KEY_HEX'), 'the runtime keeps the supplier key of the env file').toBe(false);
  });

  test('the times: the runtime waits 60 s longer than the deadline of a job, and its wait ends 60 s or more before the window of the advert', () => {
    expect([JOB_DEADLINE_MS, SERVICE_TIMEOUT_MS, MIN_PROCESSING_WINDOW_MS]).toStrictEqual([2_400_000, 2460000, 2580000]);
    expect(MIN_PROCESSING_WINDOW_MS - SERVICE_TIMEOUT_MS).toBeGreaterThanOrEqual(RUNTIME_WINDOW_MARGIN_MS);
    expect(MIN_PROCESSING_WINDOW_MS).toBeLessThanOrEqual(MAX_PROCESSING_WINDOW_MS);
    const runtime = (parse(composeText) as Model).services.runtime.environment as Record<string, string>;
    expect([Number(runtime.SERVICE_TIMEOUT_MS), Number(runtime.ADVERT_MAX_PROCESSING_MS)]).toStrictEqual([SERVICE_TIMEOUT_MS, MIN_PROCESSING_WINDOW_MS]);
    expect(STOP_GRACE).toBe('330s');
  });

  test('the guard refuses each copy that breaks one rule', () => {
    const key = KEY_VARIABLES[0];
    const faults: readonly Fault[] = [
      ['a runtime that does not blank a key of the service', composeWith((c) => { delete c.services.runtime.environment[key]; }), /^the runtime must set [A-Z0-9_]+_PRIV_KEY_HEX to an empty string$/],
      ['a runtime with a value for a key of the service', composeWith((c) => { c.services.runtime.environment[key] = HEX; }), /^the runtime writes a value for [A-Z0-9_]+_PRIV_KEY_HEX$/],
      ['a service that does not blank the supplier key', composeWith((c) => { delete c.services.service.environment.SUPPLIER_PRIV_KEY_HEX; }), /^the service must set SUPPLIER_PRIV_KEY_HEX to an empty string$/],
      ['a service with a value for the supplier key', composeWith((c) => { c.services.service.environment.SUPPLIER_PRIV_KEY_HEX = HEX; }), /^the service writes a value for SUPPLIER_PRIV_KEY_HEX$/],
      ['a service that gets one of its keys from the compose file', composeWith((c) => { c.services.service.environment[key] = ''; }), /^the service sets [A-Z0-9_]+_PRIV_KEY_HEX, which the pack does not give it$/],
      ['a token of the service in the compose file', composeWith((c) => { c.services.runtime.environment.SERVICE_AUTH_HEADER = 'Bearer x'; }), /^the runtime writes a value for SERVICE_AUTH_HEADER$/],
      ['the switch of the fault in the compose file', composeWith((c) => { c.services.service.environment.FAULT_MODE = ''; }), /^the service sets FAULT_MODE, which the pack does not give it$/],
      ['a runtime on every address of the host', composeWith((c) => { c.services.runtime.ports = [`${RUNTIME_HOST_PORT}:${RUNTIME_PORT}`]; }), /^the runtime must publish 127\.0\.0\.1:/],
      ['a service on every address of the host', composeWith((c) => { c.services.service.ports = [`0.0.0.0:${PORT_DEFAULT}:${PORT_DEFAULT}`]; }), /^the service must publish 127\.0\.0\.1:/],
      ['a second port on the service', composeWith((c) => { c.services.service.ports.push('127.0.0.1:9229:9229'); }), /^the service must publish 127\.0\.0\.1:/],
      ['an image of the service by a tag', composeWith((c) => { c.services.service.image = `${REPOSITORY}/provisioning-agent:latest`; }), /^the service must name the image \S+ by its digest$/],
      ['the image of the service in the place of the image of the runtime', composeWith((c) => { c.services.runtime.image = `${REPOSITORY}/provisioning-agent@sha256:<digest>`; }), /^the runtime must name the image \S+agent-runtime by its digest$/],
      ['a build on the host', composeWith((c) => { c.services.service.build = '.'; }), /^the service must have no build key$/],
      ['a network that another container shares', composeWith((c) => { c.networks = { proxy: { external: true } }; c.services.service.networks = ['proxy']; }), /^the service must have no networks key$/],
      ['a networks key of the file', composeWith((c) => { c.networks = { default: { name: 'shared' } }; }), /^the compose file must have no networks key/],
      ['the network of the host', composeWith((c) => { c.services.runtime.network_mode = 'host'; }), /^the runtime must have no network_mode key$/],
      ['a privileged service', composeWith((c) => { c.services.service.privileged = true; }), /^the service must have no privileged key$/],
      ['a runtime that keeps its capabilities', composeWith((c) => { delete c.services.runtime.cap_drop; }), /^the runtime must have cap_drop \["ALL"\]$/],
      ['a service that may gain privileges', composeWith((c) => { c.services.service.security_opt = []; }), /^the service must have security_opt/],
      ['a log with no limit', composeWith((c) => { delete c.services.service.logging; }), /^the service must have logging/],
      ['an env file that a container does not need', composeWith((c) => { c.services.runtime.env_file = [{ path: `./${ENV_FILE}`, required: false }]; }), /^the runtime must read \S+ and need it$/],
      ['another env file for the service', composeWith((c) => { c.services.service.env_file = ['./.env']; }), /^the service must read \S+ and need it$/],
      ['a wait of the runtime that ends with the deadline of the job', composeWith((c) => { c.services.runtime.environment.SERVICE_TIMEOUT_MS = String(JOB_DEADLINE_MS); }), /^the runtime must set SERVICE_TIMEOUT_MS to "2460000"$/],
      ['a window of the advert that the wait of the runtime fills', composeWith((c) => { c.services.runtime.environment.ADVERT_MAX_PROCESSING_MS = String(SERVICE_TIMEOUT_MS); }), /^the runtime must set ADVERT_MAX_PROCESSING_MS to "2580000"$/],
      ['a runtime that calls the service by the alias of compose', composeWith((c) => { c.services.runtime.environment.SERVICE_URL = `http://service:${PORT_DEFAULT}/`; }), /^the runtime must set SERVICE_URL to /],
      ['a runtime with no check before the Claim', composeWith((c) => { delete c.services.runtime.environment.SERVICE_PRECHECK_URL; }), /^the runtime must set SERVICE_PRECHECK_URL to /],
      ['a service on another port than its image', composeWith((c) => { c.services.service.environment.PORT = String(PORT_DEFAULT + 1); }), /^the service must set PORT to /],
      ['a state directory of the host', composeWith((c) => { c.services.service.volumes = [`/srv/state:${STATE_DIR_DEFAULT}`]; }), /^the service must mount /],
      ['a volume on the runtime', composeWith((c) => { c.services.runtime.volumes = [`${VOLUME}:${STATE_DIR_DEFAULT}`]; }), /^the runtime must mount nothing$/],
      ['a volume with the name that compose makes', composeWith((c) => { c.volumes = { [VOLUME]: {} }; }), /^the one volume must be /],
      ['a short stop of the service', composeWith((c) => { c.services.service.stop_grace_period = '10s'; }), /^the service must have 330s to stop/],
      ['a runtime that starts before the service', composeWith((c) => { delete c.services.runtime.depends_on; }), /^the runtime must start after the service$/],
      ['a third container', composeWith((c) => { c.services.helper = { image: 'example' }; }), /^the containers must be the runtime and the service, and no other$/],
      ['another container name', composeWith((c) => { c.services.service.container_name = 'service'; }), /^the container of the service must be /],
      ['another project', composeWith((c) => { c.name = 'agents'; }), /^the project must be /],
      ['a memory limit that is gone', composeWith((c) => { delete c.services.service.mem_limit; }), /^the service must have the memory limit 1024m$/],
    ];
    expectRefused(faults, composeProblems);
  });

  test('the twins pass: the keys of the file in another order, and each image by a real digest', () => {
    const reversed = (model: Model): Model => Object.fromEntries(Object.entries(model).reverse());
    expect(composeProblems(composeWith((c) => { c.services = reversed(c.services); for (const name of Object.keys(c.services)) c.services[name] = { ...reversed(c.services[name]), environment: reversed(c.services[name].environment) }; }))).toStrictEqual([]);
    expect(composeProblems(swap(composeText, '@sha256:<digest>', `@sha256:${HEX}`))).toStrictEqual([]);
  });
});

// --- the env example -----------------------------------------------------------------------------------------------------------------------------------

/** The names that the runtime reads from an env file (the template of the runtime). The last one is optional: the runtime has its own default. */
const RUNTIME_READS = [
  'SUPPLIER_PRIV_KEY_HEX', 'SUPPLIER_PUB_KEY_HEX', 'SUPPLIER_PKH', 'SUPPLIER_ADDRESS', 'NETWORK_ID', 'OGMIOS_URL', 'VECTOR_ZERO_TIME_MS', 'LIVE_CHAIN', 'ESCROW_REF_UTXO', 'ADVERT_REF_UTXO',
  'IDENTITY_ESCROW_REF_UTXO', 'IDENTITY_ADVERT_REF_UTXO', 'IDENTITY_POLICY_ID', 'AGENT_ID', 'ADVERT_REF', 'CAPABILITY_KIND', 'SERVICE_URL', 'SERVICE_PRECHECK_URL', 'SERVICE_AUTH_HEADER',
  'SERVICE_CONTENT_TYPE', 'SERVICE_TIMEOUT_MS', 'ADVERT_MAX_PROCESSING_MS', 'PUBLIC_ORIGIN', 'RELEASE_WATCHER', 'PORT', 'WALLET_HEALTH_INTERVAL_MS',
] as const;
const OPTIONAL_NAMES: readonly string[] = ['WALLET_HEALTH_INTERVAL_MS'];
/** The lines that the example gives a value: the status that the manifest shows before the deploy, and the numbers that the code holds. */
const GIVEN: Readonly<Record<string, string>> = {
  NETWORK_ID: '1',
  LIVE_CHAIN: '1',
  AGENT_STATUS_CHIP: 'proposed',
  ADVERT_MAX_PROCESSING_MS: String(MIN_PROCESSING_WINDOW_MS),
  ADVERT_PRICE_LOVELACE: String(PRICE_DEFAULT_LOVELACE),
};
/** The lines that stay empty in the example: the operator fills the records of the agent after the registration, and the switch of the fault stays off. */
const EMPTY: readonly string[] = ['AGENT_ID', 'ADVERT_REF', 'AGENT_DID', 'IDENTITY_ADDRESS', 'FAULT_MODE', 'PAUSE_BEFORE_PROVISION_MS', 'COSIGN_ALLOWLIST'];
/** A value that is a long run of hex characters. A key has this shape, and so has a script reference of the chain. */
const LONG_HEX = /[0-9a-fA-F]{56,}/;
/** The published values of the chain, as the example of the Sourcing Agent holds them: a long run of hex characters in this example is one of them, under the same name. */
const PUBLISHED_FILE = '.env.sourcing-agent.example';

type Entry = { readonly name: string; readonly value: string };
const emptyValue = (value: string): boolean => value === '' || value === '""';
/** The lines of an env file that are no comment and not empty, each as a name and a value, and the count of the lines that are neither a comment nor a setting. */
function entriesOf(text: string): { entries: Entry[]; other: number } {
  const lines = text.split('\n').filter((line) => line.trim() !== '' && !line.startsWith('#'));
  const entries = lines.map((line) => /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line)).filter((hit) => hit !== null).map((hit) => ({ name: hit[1], value: hit[2] }));
  return { entries, other: lines.length - entries.length };
}
const PUBLISHED = Object.fromEntries(entriesOf(readPack(PUBLISHED_FILE)).entries.filter((entry) => LONG_HEX.test(entry.value)).map((entry) => [entry.name, entry.value]));

/** What is wrong with an env example of the pack, beside its compose file. A problem names the line by its name, and never by its value. */
function exampleProblems(text: string, composeFile: string = composeText): string[] {
  const problems: string[] = [];
  const { entries, other } = entriesOf(text);
  if (other > 0) problems.push(`${other} line of the example is no comment and no setting`);
  const names = entries.map((entry) => entry.name);
  for (const name of new Set(names)) if (names.filter((other) => other === name).length > 1) problems.push(`${name} stands twice`);
  const value = (name: string): string | undefined => entries.find((entry) => entry.name === name)?.value;
  // A container gets a name from the compose file when its environment sets it: the compose value wins over the env file. A line of the example is of use when one of the containers that read the name gets it from the env file.
  const services = (parse(composeFile) as Model).services as Record<string, Model>;
  const readers = (name: string): string[] => [...((SETTINGS as readonly string[]).includes(name) ? ['service'] : []), ...((RUNTIME_READS as readonly string[]).includes(name) ? ['runtime'] : [])];
  const fromCompose = (name: string): boolean => readers(name).every((container) => Object.hasOwn(services[container].environment as Model, name));
  for (const { name, value: given } of entries) {
    if (readers(name).length === 0) problems.push(`${name} is no setting of the service and no setting of the runtime`);
    else if (fromCompose(name)) problems.push(`${name} is set by the compose file, which wins: a line here would do nothing`);
    if (SECRET_NAME.test(name) && !emptyValue(given)) problems.push(`${name} must be empty`);
    if (LONG_HEX.test(given) && PUBLISHED[name] !== given) problems.push(`${name} holds a long run of hex characters that is no published value of the chain`);
    if (Object.hasOwn(GIVEN, name) && GIVEN[name] !== given) problems.push(`${name} must be ${GIVEN[name]}`);
    if (EMPTY.includes(name) && !emptyValue(given)) problems.push(`${name} must be empty`);
  }
  for (const name of new Set<string>([...SETTINGS, ...RUNTIME_READS])) if (value(name) === undefined && !OPTIONAL_NAMES.includes(name) && !fromCompose(name)) problems.push(`${name} is missing`);
  return problems;
}

describe('the env example', () => {
  test('the real file passes: each setting of the service and of the runtime that the compose file does not set, once, and no value in a key line', () => {
    expect(exampleProblems(exampleText)).toStrictEqual([]);
    const names = entriesOf(exampleText).entries.map((entry) => entry.name);
    expect(names.slice(0, 4)).toStrictEqual(['SUPPLIER_PRIV_KEY_HEX', 'SUPPLIER_PUB_KEY_HEX', 'SUPPLIER_PKH', 'SUPPLIER_ADDRESS']);
    expect((SETTINGS as readonly string[]).filter((name) => !names.includes(name))).toStrictEqual(['PORT', 'HOST', 'PROVISIONING_STATE_DIR']);
    for (const name of KEY_VARIABLES) expect(names.indexOf(name.replace('_PRIV_KEY_HEX', '_PKH')), `the key hash of ${name} follows the key`).toBe(names.indexOf(name) + 1);
  });

  test('the example names the two hosts of the mock service, and gives no address of them', () => {
    const { entries } = entriesOf(exampleText);
    for (const name of ['MOCK_PUBLIC_BASE', 'MOCK_MTLS_BASE']) expect(entries.find((entry) => entry.name === name)?.value, name).toMatch(/^<[a-z ]+>$/);
    expect(entries.find((entry) => entry.name === 'OPERATOR_CONTACT')?.value).toMatch(/^<[a-z ]+>$/);
  });

  test('the guard refuses each copy that breaks one rule', () => {
    const key = KEY_VARIABLES[0];
    const faults: readonly Fault[] = [
      ['a key of the service with a value', swap(exampleText, `\n${key}=\n`, `\n${key}=${HEX}\n`), /_PRIV_KEY_HEX must be empty$/],
      ['a supplier key with a value', swap(exampleText, 'SUPPLIER_PRIV_KEY_HEX=\n', `SUPPLIER_PRIV_KEY_HEX=${HEX}\n`), /^SUPPLIER_PRIV_KEY_HEX must be empty$/],
      ['a token of the service with a value', swap(exampleText, '\nSERVICE_AUTH_HEADER=""\n', '\nSERVICE_AUTH_HEADER="Bearer x"\n'), /^SERVICE_AUTH_HEADER must be empty$/],
      ['a key under a name that is no key name', swap(exampleText, '\nAGENT_VERSION=\n', `\nAGENT_VERSION=${HEX}\n`), /^AGENT_VERSION holds a long run of hex characters that is no published value of the chain$/],
      ['a reference of the chain that is not the published one', swap(exampleText, `\nESCROW_REF_UTXO=${PUBLISHED.ESCROW_REF_UTXO}\n`, `\nESCROW_REF_UTXO=${HEX}#0\n`), /^ESCROW_REF_UTXO holds a long run of hex characters that is no published value of the chain$/],
      ['a key of the service that the example leaves out', swap(exampleText, `\n${key}=\n`, '\n'), /_PRIV_KEY_HEX is missing$/],
      ['a setting of the runtime that the example leaves out', swap(exampleText, '\nADVERT_REF=\n', '\n'), /^ADVERT_REF is missing$/],
      ['the host of the mock service for the certificate, left out', swap(exampleText, '\nMOCK_MTLS_BASE=', '\n# MOCK_MTLS_BASE='), /^MOCK_MTLS_BASE is missing$/],
      ['a line that the compose file sets', `${exampleText}PORT=${PORT_DEFAULT}\n`, /^PORT is set by the compose file, which wins/],
      ['the timeout of the runtime, which the compose file sets', `${exampleText}SERVICE_TIMEOUT_MS=${SERVICE_TIMEOUT_MS}\n`, /^SERVICE_TIMEOUT_MS is set by the compose file, which wins/],
      ['a name that nothing reads', `${exampleText}POST_ADVERT_NOW=1\n`, /^POST_ADVERT_NOW is no setting of the service and no setting of the runtime$/],
      ['a name that stands twice', `${exampleText}AGENT_VERSION=\n`, /^AGENT_VERSION stands twice$/],
      ['a line that is no setting', `${exampleText}export FOO\n`, /^1 line of the example is no comment and no setting$/],
      ['the switch of the fault, on', swap(exampleText, '\nFAULT_MODE=\n', '\nFAULT_MODE=no_submit\n'), /^FAULT_MODE must be empty$/],
      ['an agent identifier before the registration', swap(exampleText, '\nAGENT_ID=\n', '\nAGENT_ID=1\n'), /^AGENT_ID must be empty$/],
      ['the status of a deployed agent', swap(exampleText, '\nAGENT_STATUS_CHIP=proposed\n', '\nAGENT_STATUS_CHIP=deployed\n'), /^AGENT_STATUS_CHIP must be proposed$/],
      ['a window of the advert below the least window', swap(exampleText, `\nADVERT_MAX_PROCESSING_MS=${MIN_PROCESSING_WINDOW_MS}\n`, `\nADVERT_MAX_PROCESSING_MS=${SERVICE_TIMEOUT_MS}\n`), /^ADVERT_MAX_PROCESSING_MS must be 2580000$/],
    ];
    expectRefused(faults, exampleProblems);
  });

  test('the twins pass: a comment more, the token line with no quotes, and the optional line of the runtime', () => {
    expect(exampleProblems(`# A comment of the operator.\n${exampleText}`)).toStrictEqual([]);
    expect(exampleProblems(swap(exampleText, '\nSERVICE_AUTH_HEADER=""\n', '\nSERVICE_AUTH_HEADER=\n'))).toStrictEqual([]);
    expect(exampleProblems(`${exampleText}WALLET_HEALTH_INTERVAL_MS=60000\n`)).toStrictEqual([]);
  });
});

// --- the Caddy block -----------------------------------------------------------------------------------------------------------------------------------

const BEGIN = `# ${PROJECT} vhosts (BEGIN)\n`;
const END = `# ${PROJECT} vhosts (END)\n`;

/** What is wrong with the snippet of the pack: the two markers, the one host, and the upstream of each path. */
function snippetProblems(text: string): string[] {
  const problems: string[] = [];
  if (text.split(BEGIN).length !== 2 || text.split(END).length !== 2 || text.indexOf(BEGIN) > text.indexOf(END)) return ['the snippet must hold one BEGIN marker and one END marker of the project, in this order'];
  if (!text.endsWith(END)) problems.push('no line may follow the END marker');
  if (text.split(BEGIN)[0].split('\n').some((line) => line !== '' && !line.startsWith('#'))) problems.push('a line before the BEGIN marker is no comment');
  const lines = text.split(BEGIN)[1].split(END)[0].split('\n').filter((line) => line.trim() !== '');
  const hosts = lines.filter((line) => /^\S/.test(line) && line !== '}');
  if (!same(hosts, [`${HOST} {`])) problems.push(`the block must have the one host ${HOST}`);
  const routes: string[] = [];
  let path: string | null = null;
  for (const line of lines.map((part) => part.trim())) {
    const handle = /^handle(?: (\S+))? \{$/.exec(line);
    const upstream = /^reverse_proxy (\S+)$/.exec(line);
    if (handle) path = handle[1] ?? 'every other path';
    else if (upstream) routes.push(`${path ?? 'a path with no handle'} to ${upstream[1]}`);
    else if (line !== '}' && !hosts.includes(line)) problems.push('the block holds a line that is no host, no handle and no upstream');
  }
  const wanted = [...SERVICE_PATHS.map((servicePath) => `${servicePath} to ${SERVICE_UPSTREAM}`), `every other path to ${RUNTIME_UPSTREAM}`];
  if (!same([...routes].sort(), [...wanted].sort())) problems.push(`the block must send ${wanted.join(', ')}; it sends ${routes.join(', ') || 'nothing'}`);
  return problems;
}

describe('the Caddy block', () => {
  test('the real file passes: one host, the name of the runtime, with the manifest and the co-sign route sent to the service and every other path to the runtime', () => {
    expect(snippetProblems(snippetText)).toStrictEqual([]);
    expect(`https://${HOST}`).toBe((parse(composeText) as Model).services.runtime.environment.PUBLIC_ORIGIN);
    expect(snippetText.includes(`docker network connect ${PROJECT}_default <caddy container>`), 'the snippet gives the join of the network of the project').toBe(true);
  });

  test('the guard refuses each copy that breaks one rule', () => {
    const toService = `        reverse_proxy ${SERVICE_UPSTREAM}\n`;
    const toRuntime = `        reverse_proxy ${RUNTIME_UPSTREAM}\n`;
    const manifest = `    handle /agent.json {\n${toService}    }\n`;
    const faults: readonly Fault[] = [
      ['the manifest sent to the runtime', swap(snippetText, manifest, `    handle /agent.json {\n${toRuntime}    }\n`), /^the block must send /],
      ['the manifest with no handle of its own', swap(snippetText, manifest, ''), /^the block must send /],
      ['every other path sent to the service', swap(snippetText, `    handle {\n${toRuntime}`, `    handle {\n${toService}`), /^the block must send /],
      ['the check before the Claim opened to the public', swap(snippetText, manifest, `${manifest}    handle /precheck {\n${toService}    }\n`), /^the block must send /],
      ['the co-sign route sent to the runtime, which does not serve it', swap(snippetText, `    handle /cosign/delegate {\n${toService}    }\n`, `    handle /cosign/delegate {\n${toRuntime}    }\n`), /^the block must send /],
      ['the co-sign route with no handle of its own', swap(snippetText, `    handle /cosign/delegate {\n${toService}    }\n`, ''), /^the block must send /],
      ['an upstream that is a port of the host', swap(snippetText, toService, `        reverse_proxy 127.0.0.1:${PORT_DEFAULT}\n`), /^the block must send /],
      ['another host name', swap(snippetText, `\n${HOST} {\n`, '\nexample.invalid {\n'), /^the block must have the one host /],
      ['a second host', swap(snippetText, END, `second.example.invalid {\n    handle {\n${toRuntime}    }\n}\n${END}`), /^the block must have the one host /],
      ['a certificate that Caddy signs itself', swap(snippetText, `\n${HOST} {\n`, `\n${HOST} {\n    tls internal\n`), /^the block holds a line that is no host, no handle and no upstream$/],
      ['the markers of another project', swap(snippetText, BEGIN, '# agents vhosts (BEGIN)\n'), /^the snippet must hold one BEGIN marker and one END marker of the project, in this order$/],
      ['a line after the END marker', `${snippetText}import other\n`, /^no line may follow the END marker$/],
      ['a line before the BEGIN marker that is no comment', swap(snippetText, BEGIN, `import other\n${BEGIN}`), /^a line before the BEGIN marker is no comment$/],
    ];
    expectRefused(faults, snippetProblems);
  });

  test('the twins pass: the handles in another order, and a comment more above the block', () => {
    const manifest = `    handle /agent.json {\n        reverse_proxy ${SERVICE_UPSTREAM}\n    }\n`;
    const rest = `    handle {\n        reverse_proxy ${RUNTIME_UPSTREAM}\n    }\n`;
    expect(snippetProblems(swap(swap(snippetText, manifest, ''), rest, `${rest}${manifest}`))).toStrictEqual([]);
    expect(snippetProblems(swap(snippetText, BEGIN, `# A comment of the operator.\n${BEGIN}`))).toStrictEqual([]);
  });
});

// --- the README of the agent ---------------------------------------------------------------------------------------------------------------------------

describe('the README of the agent', () => {
  test('the section Deploy names the compose file, the env example and the runbook of the pack, in this order, and each file is there', () => {
    const section = README_TEXT.split('\n## Deploy\n')[1]?.split('\n## ')[0] ?? '';
    const named = [...section.matchAll(/`(deploy\/server\/[^`]+)`/g)].map((hit) => hit[1]);
    expect(named).toStrictEqual([FILES.compose, FILES.example, FILES.runbook].map((file) => `deploy/server/${file}`));
    for (const file of [...named, `deploy/server/${FILES.snippet}`]) expect(existsSync(join(root, file)), file).toBe(true);
    expect(/no compose file|no env example|no runbook/.test(section), 'the section does not say that the pack is missing').toBe(false);
  });

  test('the port that the README gives for the service is the port that the compose file publishes and gives to the service', () => {
    expect(README_TEXT.includes(`\`${PORT_DEFAULT}\``), 'the README gives the port of the service').toBe(true);
    const service = (parse(composeText) as Model).services.service as Model;
    expect([service.ports, service.environment.PORT]).toStrictEqual([[`127.0.0.1:${PORT_DEFAULT}:${PORT_DEFAULT}`], String(PORT_DEFAULT)]);
  });
});
