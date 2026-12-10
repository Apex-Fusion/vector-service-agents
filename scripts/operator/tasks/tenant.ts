// scripts/operator/tasks/tenant.ts - make or reset the tenant of a run on the mock systems.
// A new tenant needs a confirmed missing state and an atomic create request. A reset removes writes and log entries.
// A reset needs --reset, a matching local fact, and a matching owner in the mock service.
// `--decider <builtin or opa>` names what decides the cloud calls of the tenant. The task takes it only for a decider that the data of the use case lists, sends it in the request, and takes the
// answer only when it names the same decider. The fact of the tenant keeps it. A reset must name the decider of the fact, or none when the fact has none: the mock service keeps the decider of a tenant.
// The token is read from the env file of the mock at the moment of the call, held in one local variable, and put into the header and nowhere else: no argument, line of output, message, fact,
// state or evidence entry holds it. An error of a failed call names the status and the code of the answer, and never a header, a message of the answer or a message of the network.
import { iso } from '../../checks/lib/format.ts';
import { PreconditionError } from '../../checks/lib/session.ts';
import type { TaskDefinition, TaskSession, TenantDecider, TenantFact, TenantSeed } from '../lib/contract.ts';
import { EnvFile, EnvFileError } from '../lib/envfile.ts';
import { INVENTORY_CAPABILITIES } from '../lib/platform.ts';
import { codeOf } from '../lib/registry.ts';
import { FlagError } from '../lib/runner.ts';

/** The name of a tenant: the mock service takes 1 to 48 lower-case letters, digits and hyphens, and a first character that is no hyphen. */
const TENANT_NAME = /^[a-z0-9][a-z0-9-]{0,47}$/;
/** The form that the mock service asks of its operator token: 32 to 128 characters of letters, digits and `. _ ~ + / = -`. A value of another form is never sent, so it never reaches an error text of the network. */
const TOKEN_FORM = /^[A-Za-z0-9._~+/=-]{32,128}$/;
const TOKEN_LINE = 'MOCK_OPERATOR_TOKEN';
/** The code of a refusal of the mock service: lower-case words with underscores. Any other text of an answer is not shown. */
const REFUSAL_CODE = /^[a-z][a-z_]{0,39}$/;
/** The parts of the seed for the cloud systems: the task sends each as the data holds it, and compares its count in the answer. */
const CLOUD_PARTS = ['cloud_catalogue', 'cloud_quotas', 'cloud_prices', 'policy_set'] as const satisfies readonly (keyof TenantSeed)[];
const CALL_LIMIT_MS = 30_000;
const MAX_ANSWER_BYTES = 1_048_576;

interface Extra { result: Readonly<Record<string, unknown>> | null }

/** What `status` reads of the state and the log of a tenant. */
interface TenantCounts {
  readonly orders: { readonly store: number; readonly supplier: number } | null;
  readonly sections: readonly string[];
  readonly lines: number;
  readonly dropped: number;
}

/** The answer of the mock service as text: the status and the text of the body. No header is kept. */
interface Answer { readonly status: number; readonly text: string }

/** The reason of an error of the env file for a message: it holds no value and no path. A system error gives its short code. */
const reasonOf = (err: unknown): string => (err instanceof EnvFileError ? err.message : codeOf(err));

/** The short code of a failed call: the code of the network (ECONNREFUSED), and nothing of the message, which can name a header. */
function networkCode(err: unknown): string {
  const cause = typeof err === 'object' && err !== null && 'cause' in err ? err.cause : err;
  const code = typeof cause === 'object' && cause !== null && 'code' in cause ? cause.code : undefined;
  return typeof code === 'string' && /^[A-Z0-9_]{2,24}$/.test(code) ? code : 'ERROR';
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The JSON of a text, or undefined when the text is no JSON. */
function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
}

/** The code of a refusal in the body of an answer, or null. */
function refusalCodeOf(text: string): string | null {
  const body = parseJson(text);
  return isObject(body) && typeof body.error === 'string' && REFUSAL_CODE.test(body.error) ? body.error : null;
}

/** The number of entries in a section's list of orders, or null. */
function ordersIn(section: unknown): number | null {
  return isObject(section) && Array.isArray(section.orders) ? section.orders.length : null;
}

/** The counts that `status` prints, or null when the state or the log has not the form that the mock service documents. */
function countsOf(name: string, state: string, log: string, includeOrders: boolean): TenantCounts | null {
  const stateBody = parseJson(state);
  const logBody = parseJson(log);
  if (!isObject(stateBody) || stateBody.tenant !== name || !isObject(logBody) || logBody.tenant !== name || !Array.isArray(logBody.lines)
    || logBody.lines.some((line: unknown) => !isObject(line) || line.tenant !== name)) return null;
  const { dropped } = logBody;
  if (typeof dropped !== 'number' || !Number.isSafeInteger(dropped) || dropped < 0) return null;
  const lines = logBody.lines.length;
  if (includeOrders) {
    const store = ordersIn(stateBody.po_store);
    const supplier = ordersIn(stateBody.supplier);
    return store === null || supplier === null ? null : { orders: { store, supplier }, sections: [], lines, dropped };
  }
  const sections = Object.entries(stateBody).flatMap(([name, value]) =>
    name !== 'organisations' && /^[a-z][a-z_]{0,30}$/.test(name) && (Array.isArray(value) || isObject(value)) ? [name] : []);
  return { orders: null, sections, lines, dropped };
}

async function call(session: TaskSession<Extra>, method: 'GET' | 'POST', path: string, init: { headers: Record<string, string>; body?: string }): Promise<Answer> {
  let response: Response;
  try {
    response = await session.fetchImpl(`${session.settings.mock.publicBase}${path}`, { ...init, method, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(CALL_LIMIT_MS) });
  } catch (err) {
    throw new Error(`the call to the mock service failed (${networkCode(err)}), and nothing is known of the tenant`);
  }
  const length = response.headers.get('content-length');
  let declared: number | null = null;
  if (length !== null) {
    declared = Number(length);
    if (!/^\d+$/.test(length) || !Number.isSafeInteger(declared) || declared > MAX_ANSWER_BYTES) {
      void response.body?.cancel().catch(() => undefined);
      throw new Error('the answer of the mock service has an invalid or oversized Content-Length, and nothing is known of the tenant');
    }
  }
  let bytes = 0;
  let text = '';
  const reader = response.body?.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    if (reader !== undefined) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_ANSWER_BYTES) {
          void reader.cancel().catch(() => undefined);
          break;
        }
        text += decoder.decode(value, { stream: true });
      }
      if (bytes <= MAX_ANSWER_BYTES) text += decoder.decode();
    }
  } catch (err) {
    void reader?.cancel().catch(() => undefined);
    throw new Error(`the answer of the mock service could not be read in full (${networkCode(err)}), and nothing is known of the tenant`);
  } finally {
    reader?.releaseLock();
  }
  if (bytes > MAX_ANSWER_BYTES) throw new Error(`the answer of the mock service exceeds ${MAX_ANSWER_BYTES} bytes, and nothing is known of the tenant`);
  const encoding = response.headers.get('content-encoding')?.toLowerCase();
  if (declared !== null && (encoding === undefined || encoding === 'identity') && bytes !== declared) {
    throw new Error('the answer of the mock service does not match its Content-Length, and nothing is known of the tenant');
  }
  return { status: response.status, text };
}

/** The refusal that an answer with another status than the expected ones is: the status and the code, and no header and no message. A refused token is a setting (nothing was done). */
function refusalOf(answer: Answer, token?: string): Error {
  const code = refusalCodeOf(answer.text);
  const detail = `HTTP ${answer.status}${code === null || (token !== undefined && code.includes(token)) ? '' : ` ${code}`}`;
  return answer.status === 401 || answer.status === 403
    ? new PreconditionError(`the mock service refused the operator token (${detail}): check the file of the token`)
    : new Error(`the mock service refused the call (${detail})`);
}

/** The operator token: read from the env file of the mock now, and checked for its form. A refusal names the setting or the line and never the value. */
function operatorToken(path: string | null): string {
  if (path === null) throw new PreconditionError('OPERATOR_MOCK_ENV_FILE is not set: it names the env file of the mock systems, which holds the operator token');
  let token: string | undefined;
  try { token = EnvFile.open(path).get(TOKEN_LINE); } catch (err) {
    throw new PreconditionError(`the env file of the mock systems cannot be used (${reasonOf(err)})`);
  }
  if (token === undefined || token === '') throw new PreconditionError(`the env file of the mock systems has no value in the line ${TOKEN_LINE}`);
  if (!TOKEN_FORM.test(token)) throw new PreconditionError(`the line ${TOKEN_LINE} of the env file of the mock systems does not have the form that the mock service takes: 32 to 128 characters of letters, digits and . _ ~ + / = -`);
  return token;
}

/** The decider that `--decider` names, or undefined with no flag. The data of the use case lists the deciders that its tenants can name. A flag problem is exit 2 and names the flag. */
function deciderOf(session: TaskSession<Extra>): { decider: TenantDecider; tenantPrefix: string } | undefined {
  const given = session.flags.value('decider');
  if (given === undefined) return undefined;
  const listed = session.use.tenantDeciders ?? [];
  if (listed.length === 0) throw new FlagError('--decider is not for this use case: its tenants name no decider');
  const spec = listed.find((one) => one.decider === given);
  if (spec === undefined) throw new FlagError(`--decider is one of: ${listed.map((one) => one.decider).join(', ')}`);
  return spec;
}

/** The name of the tenant: `--name`, or the prefix of the run kind and the date. A clean run with `--decider` takes the prefix that the data gives to that decider. A flag problem is exit 2 and names the flag. */
function tenantName(session: TaskSession<Extra>, decider: { tenantPrefix: string } | undefined): { name: string; subject: string | null } {
  const given = session.flags.value('name');
  const kind = session.flags.value('kind');
  if (given === undefined && kind === undefined) throw new FlagError('give --kind <clean or failure> or --name <tenant>: the task has no table of run labels, so the name of the tenant comes from one of them');
  const runs = session.use.runs.filter((run) => run.id !== 'lifecycle');
  const spec = kind === undefined ? undefined : runs.find((run) => run.id === kind);
  if (kind !== undefined && spec === undefined) throw new FlagError(`--kind is one of: ${runs.map((run) => run.id).join(', ')}`);
  const date = new Date(session.clock.now()).toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = decider !== undefined && spec?.id === 'clean' ? decider.tenantPrefix : spec?.tenantPrefix;
  const name = given ?? `${prefix}-${date}`;
  if (!TENANT_NAME.test(name)) throw new FlagError('the name of a tenant has 1 to 48 lower-case letters, digits or hyphens, and its first character is no hyphen');
  return { name, subject: spec?.subject ?? null };
}

/** The tenant that the facts hold for a run, or undefined. */
function heldBy(session: TaskSession<Extra>, run: string): TenantFact | undefined {
  const tenants = session.facts.read().tenants;
  return Object.hasOwn(tenants, run) ? tenants[run] : undefined;
}

async function create(session: TaskSession<Extra>): Promise<{ kind: 'dry' } | { kind: 'done'; message: string }> {
  const run = session.flags.value('run');
  if (run === undefined) throw new FlagError('--run <label> is required: the tenant belongs to a run');
  const chosen = deciderOf(session);
  const decider = chosen?.decider;
  const { name, subject } = tenantName(session, chosen);
  const facts = session.facts.read();
  const other = Object.entries(facts.tenants).find(([label, fact]) => fact.name === name && label !== run);
  if (other !== undefined) throw new PreconditionError(`the facts hold the tenant ${name} for the run ${other[0]}: use another name`);
  const held = Object.hasOwn(facts.tenants, run) ? facts.tenants[run] : undefined;
  const reset = session.flags.has('reset');
  if (held !== undefined && held.name !== name) throw new PreconditionError(`the facts hold the tenant ${held.name} for the run ${run}: give --name ${held.name} with --reset to reset it, or use another run label`);
  if (held !== undefined && !reset) throw new PreconditionError(`the facts hold the tenant ${name} for the run ${run} already. Give --reset to remove its writes and log and reset it`);
  if (held === undefined && reset) throw new PreconditionError(`--reset requires a local tenant fact for the run ${run}`);
  if (held !== undefined && held.decider !== decider) {
    throw new PreconditionError(`the facts hold the tenant ${name} with ${held.decider === undefined ? 'no decider' : `the decider ${held.decider}`}: a reset keeps the decider of a tenant, so give ${held.decider === undefined ? 'no --decider' : `--decider ${held.decider}`}`);
  }
  // The member `decider` is in the request only with the flag: a request with none makes a tenant as the mock service made it before the member existed.
  const target = {
    tenant: name, organisations: session.use.tenantOrganisations, ...(decider === undefined ? {} : { decider }),
    operation: reset ? 'reset' : 'create', owner: { use_case: session.use.name, run },
  };
  const domains = new Set<string>();
  const vendors = session.use.tenantSeed?.vendors?.map((vendor) => {
    const organisation = session.use.organisations.find((one) => one.id === vendor.organisation);
    if (organisation === undefined) throw new PreconditionError(`vendor ${vendor.vendor_id}: the data does not name the organisation ${vendor.organisation}`);
    const domain = organisation.domain.toLowerCase();
    if (domains.has(domain)) throw new PreconditionError(`vendor ${vendor.vendor_id}: more than one vendor uses the organisation domain ${organisation.domain}`);
    domains.add(domain);
    return { ...vendor, organisation: organisation.domain };
  });
  // The seed that the request carries: the vendors with their domains, and each cloud part that the data names. A part that the data does not name keeps the default of the mock service.
  const parts: Record<string, readonly unknown[]> = vendors === undefined ? {} : { vendors };
  for (const part of CLOUD_PARTS) {
    const rows = session.use.tenantSeed?.[part];
    if (rows !== undefined) parts[part] = rows;
  }
  const seeded = Object.keys(parts);
  if (session.mode === 'dry') {
    if (session.settings.mockEnvFile === null) throw new PreconditionError('OPERATOR_MOCK_ENV_FILE is not set: it names the env file of the mock systems, which holds the operator token');
    session.out.out('the request that --submit sends (a dry run sends nothing):');
    if (!reset) session.out.out(`  GET ${session.settings.mock.publicBase}/t/${name}/state must first confirm that the name is unused`);
    session.out.out(`  POST ${session.settings.mock.publicBase}/admin/tenants`);
    session.out.out('  header authorization: the operator token of the mock systems, read from its env file at the call (not shown)');
    session.out.out(`  body ${JSON.stringify(target)}`);
    if (vendors !== undefined) for (const { vendor_id, organisation } of vendors) session.out.out(`  vendor ${vendor_id}: ${organisation}`);
    for (const part of CLOUD_PARTS) if (Object.hasOwn(parts, part)) session.out.out(`  seed part ${part}: ${parts[part]!.length} entries`);
    session.extra.result = { tenant: name };
    return { kind: 'dry' };
  }
  const token = operatorToken(session.settings.mockEnvFile);
  if (!reset) {
    const probe = await call(session, 'GET', `/t/${name}/state`, { headers: { accept: 'application/json' } });
    if (probe.status === 200) throw new PreconditionError(`the mock service already has a tenant named ${name}: choose another name`);
    if (probe.status !== 404 || refusalCodeOf(probe.text) !== 'tenant_not_found') {
      throw new Error(`cannot confirm that the tenant ${name} is absent (HTTP ${probe.status}): no create request was sent`);
    }
  }
  const body = seeded.length === 0 ? target : { ...target, seed: parts };
  const answer = await call(session, 'POST', '/admin/tenants', { headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
  if (answer.status !== 200 && answer.status !== 201) throw refusalOf(answer, token);
  const result = parseJson(answer.text);
  const created = answer.status === 201;
  if (created === reset || !isObject(result) || result.tenant !== name || result.created !== created) {
    throw new Error(`the mock service answered HTTP ${answer.status} with a status or body that does not confirm the requested operation: the state of the tenant ${name} is not known`);
  }
  if (vendors !== undefined && (!isObject(result.counts) || result.counts.vendors !== vendors.length)) {
    throw new Error(`the vendor count in the answer does not match the seed of ${vendors.length} vendors: the state of the tenant ${name} is not known`);
  }
  for (const part of CLOUD_PARTS) {
    if (Object.hasOwn(parts, part) && (!isObject(result.counts) || result.counts[part] !== parts[part]!.length)) {
      throw new Error(`the count of ${part} in the answer does not match the seed of ${parts[part]!.length} entries: the state of the tenant ${name} is not known`);
    }
  }
  // The answer names the decider only when the request named one. Another value, and a decider that nobody asked for, is a tenant that the run must not use.
  if ((decider === undefined ? Object.hasOwn(result, 'decider') : result.decider !== decider)) {
    throw new Error(`the answer does not confirm ${decider === undefined ? 'a tenant with no named decider' : `the decider ${decider}`}: the state of the tenant ${name} is not known`);
  }
  const fact: TenantFact = { name, createdAt: iso(session.clock.now()), seedKind: seeded.length === 0 ? 'default' : 'custom', ...(decider === undefined ? {} : { decider }) };
  try { session.facts.put('tenants', [run], fact, { replace: held !== undefined }); } catch (err) {
    throw new Error(`the tenant ${name} is ${created ? 'made' : 'reset'}, but the facts file could not take the fact tenants.${run} (${err instanceof Error ? err.message : 'an error'}). Check the mock tenant before any further write`);
  }
  session.extra.result = { tenant: name, created };
  const seed = `the ${fact.seedKind} seed${subject === null ? '' : ` (the run reads ${subject})`}${decider === undefined ? '' : `, with the decider ${decider}`}`;
  return {
    kind: 'done',
    message: created
      ? `the tenant ${name} is new: the mock service made it from ${seed}`
      : `the tenant ${name} existed: the mock service reset it from ${seed}, and its writes and its log are gone`,
  };
}

/** One read of the state or the log of a tenant. The route needs no credential, so no header but `accept` goes with it. */
async function read(session: TaskSession<Extra>, name: string, what: 'state' | 'log'): Promise<string> {
  const answer = await call(session, 'GET', `/t/${name}/${what}`, { headers: { accept: 'application/json' } });
  if (answer.status !== 200) throw refusalOf(answer);
  return answer.text;
}

const task: TaskDefinition<Extra> = {
  name: 'tenant',
  title: 'Make the tenant of a run on the mock systems',
  flags: ['reset'],
  valued: ['name', 'kind', 'decider'],
  needs: { keys: () => [], chain: false, hosted: [], approval: 'never' },
  steps: () => ['create'],
  parse: () => ({ result: null }),
  next: create,
  async cleanup() {
    return { kind: 'done', message: 'there is nothing to take back: the mock service has no route that removes a tenant' };
  },
  async status(session) {
    const run = session.flags.value('run');
    if (run === undefined) return ['tenant: give --run <label> to read the tenant of a run'];
    const held = heldBy(session, run);
    if (held === undefined) return [`tenant: the facts hold no tenant for the run ${run}`];
    // The supplier portal is the reason to report order counts. The mock state can include them even if no agent uses that portal.
    const includeOrders = session.use.agents.some((agent) => agent.capability === INVENTORY_CAPABILITIES.order);
    const counts = countsOf(held.name, await read(session, held.name, 'state'), await read(session, held.name, 'log'), includeOrders);
    if (counts === null) throw new Error(`the state or the log of the tenant ${held.name} does not have the form that the mock service documents`);
    return [
      `tenant ${held.name} of the run ${run}: made at ${held.createdAt} from the ${held.seedKind} seed${held.decider === undefined ? '' : `, decider ${held.decider}`}`,
      counts.orders === null
        ? `  state sections: ${counts.sections.join(', ') || 'none'}`
        : `  orders in the PO store: ${counts.orders.store}, orders at the supplier portal: ${counts.orders.supplier}`,
      `  lines in the log: ${counts.lines}, dropped: ${counts.dropped}`,
    ];
  },
  result: (session) => session.extra.result ?? {},
};

export default task;
