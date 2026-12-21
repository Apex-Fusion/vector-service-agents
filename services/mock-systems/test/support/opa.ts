// services/mock-systems/test/support/opa.ts
// A stand-in for Open Policy Agent: a small HTTP server on 127.0.0.1 (a port that the system gives) that records each request and answers with what the test says. It tests the adapter of
// the service (src/opa.ts) and the cloud handler, and not the policy: it holds no rule, and it reads its input only when a test gives it a function. The real program and the policy of the
// repository are run by hand (deploy/server/prove-mock-opa.mjs). The stand-in exists only here: no source of the service builds one.
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { listen } from '@vsa/service-kit';
import { afterEach } from 'vitest';

/** The revision that the stand-in names, unless the test says another: a SHA-256 that is not the one of the policy of the repository. */
export const FAKE_REVISION = '5c'.repeat(32);

/** What the policy answers: a pass, or a refusal with a code. A test can give any value, also one that is no answer of the policy. */
export type FakeResult = unknown;

/**
 * What the stand-in answers to a request:
 *   { result }           200 with a decision id, the revision of one bundle and the result, as the real program answers with its decision log on and for `provenance=true`;
 *   { status, body }     this status and this text, exactly;
 *   'never'              nothing: the request stays open;
 *   'hang-up'            the connection is closed with no answer.
 */
export type FakeAnswer = { readonly result: FakeResult } | { readonly status: number; readonly body: string; readonly headers?: Record<string, string> } | 'never' | 'hang-up';

export interface FakeAsked {
  readonly method: string;
  readonly url: string;
  readonly contentType: string | undefined;
  /** The names of the header fields of the request, in lower case. */
  readonly headers: readonly string[];
  readonly body: unknown;
}

const open: FakeOpa[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((fake) => fake.stop()));
});

export class FakeOpa {
  readonly asked: FakeAsked[] = [];
  /** The ids of the decisions that the stand-in gave, in their order. */
  readonly decisions: string[] = [];
  /** What the stand-in answers. A function gets the input of the request. A test changes it. */
  answer: FakeAnswer | ((input: unknown) => FakeAnswer) = { result: { allow: true } };
  revision = FAKE_REVISION;
  /** How long the stand-in waits before it answers, in milliseconds of the real clock. */
  delayMs = 0;
  private gate: Promise<void> | null = null;
  private onAsked: (() => void) | null = null;
  private readonly server: Server;
  port = 0;

  private constructor() {
    this.server = createServer((req, res) => { void this.handle(req, res); });
  }

  /** A stand-in that listens. It stops after the test. */
  static async start(): Promise<FakeOpa> {
    const fake = new FakeOpa();
    await listen(fake.server, 0, '127.0.0.1');
    fake.port = (fake.server.address() as AddressInfo).port;
    open.push(fake);
    return fake;
  }

  /** The origin of the stand-in: the value of the setting MOCK_OPA_URL. */
  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  /** The inputs that the stand-in was asked with, in their order. */
  get inputs(): unknown[] {
    return this.asked.map((request) => (request.body as { input?: unknown } | null)?.input);
  }

  /** The answer of the real program for a result: the id of the decision, the revision of the one bundle, and the result. */
  decision(result: FakeResult, id: string = `decision-${String(this.decisions.length + 1).padStart(4, '0')}`): { status: number; body: string } {
    this.decisions.push(id);
    return { status: 200, body: JSON.stringify({ decision_id: id, provenance: { version: '0.0.0', bundles: { '/policy': { revision: this.revision } } }, result }) };
  }

  /** Holds the next answer: the request waits until `release`. `asked` is settled when the request came, so that a test knows that a call waits on its decider. */
  hold(): { asked: Promise<void>; release: () => void } {
    let release = (): void => undefined;
    let asked = (): void => undefined;
    this.gate = new Promise<void>((resolve) => { release = resolve; });
    const askedPromise = new Promise<void>((resolve) => { asked = resolve; });
    this.onAsked = asked;
    return { asked: askedPromise, release };
  }

  async stop(): Promise<void> {
    if (!this.server.listening) return;
    await new Promise<void>((resolve) => { this.server.close(() => resolve()); this.server.closeAllConnections(); });
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk as Uint8Array));
    const text = Buffer.concat(chunks).toString('utf8');
    let body: unknown = text;
    try { body = JSON.parse(text); } catch { /* the test sees the text */ }
    this.asked.push({ method: req.method ?? '', url: req.url ?? '', contentType: req.headers['content-type'], headers: Object.keys(req.headers), body });
    // The answer is the one of the moment of the request: a test that holds a request changes the answer for the next one.
    const input = (body as { input?: unknown } | null)?.input;
    const chosen = typeof this.answer === 'function' ? this.answer(input) : this.answer;
    const answer = typeof chosen === 'object' && 'result' in chosen ? this.decision(chosen.result) : chosen;
    const gate = this.gate;
    if (gate !== null) {
      // One request is held, and the requests after it are not.
      this.gate = null;
      this.onAsked?.();
      this.onAsked = null;
      await gate;
    }
    if (this.delayMs > 0) await new Promise((resolve) => { setTimeout(resolve, this.delayMs); });
    if (answer === 'never') return;
    if (answer === 'hang-up') {
      req.socket.destroy();
      return;
    }
    res.writeHead(answer.status, { 'content-type': 'application/json', ...('headers' in answer ? answer.headers : {}) });
    res.end(answer.body);
  }
}
