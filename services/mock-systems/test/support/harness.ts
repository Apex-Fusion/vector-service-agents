// services/mock-systems/test/support/harness.ts
// The service on a real HTTP server on 127.0.0.1 (a port that the system gives), with the world of the tests behind it, and a client that sends the header fields that a proxy would
// send: the Host header of the host of tokens or of the client-certificate host, and a Client-Cert header. The approval check is a fake that the test gives: it records what it was
// asked, and it answers with what the test says. A test that asks for the real check (`realApproval`) gets the check of src/wiring.ts on the ledger and the gateway of the world: the
// attestations of the world are what it reads. The fake exists only here: no source of the service builds one.
// The verdict check of a cloud route is a fake of the same kind. A test sets what it answers (`verdict`), and reads what it was asked (`verdicts`). A test that asks for the real check
// (`verdictLedger`) gets the check of src/wiring.ts on the gateway of the world and on the ledger that the test gives: the ledger of the escrow of a plan check
// (test/support/verdict-record.ts).
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { LedgerEnv } from '@vsa/buyer-core';
import { errorText, listen } from '@vsa/service-kit';
import { createApp } from '../../src/app.ts';
import type { App } from '../../src/app.ts';
import type { ApprovalAnswer, ApprovalCheck, ApprovalInput } from '../../src/approval.ts';
import type { OpaClient } from '../../src/opa.ts';
import type { VerdictAnswer, VerdictCheck, VerdictInput } from '../../src/verdict.ts';
import { wireApprovalCheck, wireVerdictCheck } from '../../src/wiring.ts';
import { INSURER_ORG, MTLS_HOST, OPERATOR_TOKEN, PUBLIC_BASE, PUBLIC_HOST, SUPPLIER_ORG, World, resourceOf } from './world.ts';
import type { IssuedCredential } from './world.ts';
import { send } from './net.ts';
import type { CallOptions, Reply } from './net.ts';

export type { CallOptions, Reply } from './net.ts';

/** What a test may set when it starts the service. */
export interface HarnessOptions {
  /** How long a call waits for the approval check, in milliseconds. The default is the one of the app. */
  approvalTimeoutMs?: number;
  /** Gives the app the real approval check, wired to the ledger and the gateway of the world, in place of the fake check. */
  realApproval?: boolean;
  /** How long a cloud call waits for the verdict check and the approval check together, in milliseconds. The default is the one of the app. */
  cloudChecksTimeoutMs?: number;
  /** Gives the app the real verdict check, wired to the gateway of the world and to the ledger that this gives at each call, in place of the fake check. */
  verdictLedger?: () => LedgerEnv;
  /** Where the app reaches Open Policy Agent: the stand-in of test/support/opa.ts. With none, the app has no address of it, as a service with no MOCK_OPA_URL. */
  opa?: OpaClient;
  /** How long a cloud call waits for one answer of Open Policy Agent at the most, in milliseconds. The default is the one of the app. */
  opaTimeoutMs?: number;
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

export class Harness {
  readonly lines: string[] = [];
  readonly approvals: ApprovalInput[] = [];
  /** What the fake approval check answers. A test changes it. */
  answer: ApprovalAnswer | 'throw' | 'garbage' = { ok: true };
  /** How long the fake approval check waits before it answers, in milliseconds of the real clock. */
  approvalDelayMs = 0;
  readonly verdicts: VerdictInput[] = [];
  /** What the fake verdict check answers. A test of a cloud route sets it: until then the check says that the record is not valid. */
  verdict: VerdictAnswer | 'throw' | 'garbage' | 'never' = { ok: false, code: 'verdict_invalid', detail: 'the test set no answer of the verdict check' };
  /** How long the fake verdict check waits before it answers, in milliseconds of the real clock. */
  verdictDelayMs = 0;
  /** The reads of the real verdict check that failed: the source, and the words of the cause. The service writes them to its log, and no answer shows them. */
  readonly verdictFaults: Array<{ source: string; message: string }> = [];
  /** A resolution of the gateway that is slow: the gateway client of the service waits `ms` milliseconds of the real clock before it reads the record of `did`. Null: no resolution waits. */
  slowResolve: { did: string; ms: number } | null = null;
  /** When set, the fake approval check waits for this promise before it answers. Use `holdApproval`. */
  private approvalGate: Promise<void> | null = null;
  private onApprovalAsked: (() => void) | null = null;
  readonly app: App;
  readonly server: Server;
  port = 0;

  constructor(readonly world: World, options: HarnessOptions = {}) {
    const fake: ApprovalCheck = async (input) => {
      this.approvals.push(input);
      this.onApprovalAsked?.();
      if (this.approvalGate !== null) await this.approvalGate;
      if (this.approvalDelayMs > 0) await wait(this.approvalDelayMs);
      if (this.answer === 'throw') throw new Error('the check broke');
      if (this.answer === 'garbage') return { ok: 'true' } as unknown as ApprovalAnswer;
      return this.answer;
    };
    // The real check is wired again for each call, over the ledger of the world as it is then, as the check of the token reads the ledger of the world at each call.
    const real: ApprovalCheck = (input) => wireApprovalCheck({ ledger: world.approvalLedgerEnv(), gateway: world.client, now: world.now })(input);
    const approvalCheck = options.realApproval === true ? real : fake;
    const fakeVerdict: VerdictCheck = async (input) => {
      this.verdicts.push(input);
      if (this.verdictDelayMs > 0) await wait(this.verdictDelayMs);
      if (this.verdict === 'never') return new Promise<VerdictAnswer>(() => undefined);
      if (this.verdict === 'throw') throw new Error('the verdict check broke');
      if (this.verdict === 'garbage') return { ok: 'true' } as unknown as VerdictAnswer;
      return this.verdict;
    };
    // The real check is wired again for each call, over the ledger of the escrow as it is then.
    const { verdictLedger } = options;
    const onFault = (source: string, cause: unknown): void => { this.verdictFaults.push({ source, message: errorText(cause, 300) }); };
    const verdictCheck: VerdictCheck = verdictLedger === undefined ? fakeVerdict : (input) => wireVerdictCheck({ ledger: verdictLedger(), gateway: world.client, now: world.now, onFault })(input);
    // The gateway client of the service, with the wait that a test sets for the record of one agent. The check of a token resolves the agents of its act chain with this client too, so
    // the wait is for one DID and not for each resolution.
    const client = world.identity.client;
    const identity = { ...world.identity, client: { ...client, resolve: async (did: string) => { if (this.slowResolve?.did === did) await wait(this.slowResolve.ms); return client.resolve(did); } } };
    this.app = createApp({
      config: { publicBase: PUBLIC_BASE, publicHost: PUBLIC_HOST, mtlsHost: MTLS_HOST, operatorToken: OPERATOR_TOKEN },
      identity, approvalCheck, approvalTimeoutMs: options.approvalTimeoutMs, verdictCheck,
      cloudChecksTimeoutMs: options.cloudChecksTimeoutMs, opa: options.opa ?? null, opaTimeoutMs: options.opaTimeoutMs, now: world.now, writeLog: (line) => { this.lines.push(line); },
    });
    this.server = createServer((req, res) => { void this.app.handle(req, res); });
  }

  static async start(world: World = new World(), options: HarnessOptions = {}): Promise<Harness> {
    const harness = new Harness(world, options);
    await listen(harness.server, 0, '127.0.0.1');
    harness.port = (harness.server.address() as AddressInfo).port;
    return harness;
  }

  /** Holds the approval check: the next call of it waits. `asked` is settled when the check was asked, so that a test knows that a call is in the middle of its checks. */
  holdApproval(): { asked: Promise<void>; release: () => void } {
    let release = (): void => undefined;
    let asked = (): void => undefined;
    this.approvalGate = new Promise<void>((resolve) => { release = resolve; });
    const askedPromise = new Promise<void>((resolve) => { asked = resolve; });
    this.onApprovalAsked = asked;
    return { asked: askedPromise, release: () => { this.approvalGate = null; this.onApprovalAsked = null; release(); } };
  }

  /** Sends the text as it is on a new connection and gives the status line and the text of the answer. For a request that the HTTP client of Node will not make, such as two Host headers. */
  raw(text: string): Promise<{ status: number; text: string }> {
    return new Promise((resolve, reject) => {
      const socket = connect({ host: '127.0.0.1', port: this.port }, () => { socket.write(text); });
      const chunks: Buffer[] = [];
      socket.on('data', (chunk: Buffer) => chunks.push(chunk));
      socket.on('error', reject);
      socket.on('close', () => {
        const answer = Buffer.concat(chunks).toString('utf8');
        resolve({ status: Number(/^HTTP\/1\.[01] (\d{3})/.exec(answer)?.[1] ?? 0), text: answer });
      });
    });
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => { this.server.close(() => resolve()); this.server.closeAllConnections(); });
  }

  call(options: CallOptions): Promise<Reply> {
    return send(this.port, options);
  }

  /** `POST /admin/tenants` with the operator token. */
  seed(tenant: string, extra: Record<string, unknown> = {}, token: string = OPERATOR_TOKEN): Promise<Reply> {
    return this.call({
      method: 'POST', path: '/admin/tenants', headers: { authorization: `Bearer ${token}` },
      body: { tenant, organisations: { supplier: SUPPLIER_ORG, insurer: INSURER_ORG }, ...extra },
    });
  }

  /** The lines of the log of the service (stdout), as objects. */
  logged(): Array<Record<string, unknown>> {
    return this.lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  /** A call to a route that needs a token: the credential for the system of the route, and one call. */
  async tokenCall(options: { tenant: string; credential: IssuedCredential; method: string; route: string; body?: unknown; url?: string }): Promise<Reply> {
    const path = `/t/${options.tenant}${options.route}`;
    const headers = await this.world.presented(options.credential, options.method, options.url ?? `${PUBLIC_BASE}${path}`);
    return this.call({ method: options.method, path, headers, body: options.body });
  }

  resource(tenant: string, system: string): string {
    return resourceOf(tenant, system);
  }
}
