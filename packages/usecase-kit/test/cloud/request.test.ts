// packages/usecase-kit/test/cloud/request.test.ts: the fields of a `propose` request of the Provisioning Agent: one member `request`, with a request id and what the hirer asks for in its own words. Each
// refusal has an accepted twin.
import { describe, expect, it } from 'vitest';
import { parseRequest } from '@vsa/usecase-kit/protocol';
import { MAX_REQUEST_TEXT_CHARS, PROVISIONING_REQUEST_MEMBERS, parsePlan, parseProvisioningFields, parseProvisioningRequest } from '@vsa/usecase-kit/cloud';
import { AGENT_DID, DELEGATION, KELVIN, MARKER, NFC, NFD, expectRefused, must, plan } from './support.ts';

const request = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ request_id: 'req-1', text: 'A small relational database for the test team, in the development environment.', ...over });
const propose = (fields: Record<string, unknown>): Record<string, unknown> => ({ op: 'propose', authority: { principal_did: AGENT_DID, delegation: DELEGATION }, tenant: 'run1', ...fields });

describe('parseProvisioningRequest', () => {
  it('takes a request id and a text, and the copy holds the two members in this order', () => {
    expect([...PROVISIONING_REQUEST_MEMBERS]).toStrictEqual(['request_id', 'text']);
    expect(MAX_REQUEST_TEXT_CHARS).toBe(2000);
    const result = parseProvisioningRequest({ text: request().text, request_id: 'req-1' });
    expect(result).toStrictEqual({ ok: true, value: request() });
    expect(Object.keys(must(result))).toStrictEqual(['request_id', 'text']);
  });

  it('takes as request id what a plan takes as request_id, and no more', () => {
    for (const value of ['', 'a', 'a'.repeat(64), 'a'.repeat(65), '-a', 'a b', 'a.b_c-d', `a${KELVIN}`, MARKER, 7, null]) {
      expect(parseProvisioningRequest(request({ request_id: value })).ok, String(value)).toBe(parsePlan({ ...plan(), request_id: value }).ok);
    }
    expectRefused(parseProvisioningRequest(request({ request_id: MARKER })), 'request.request_id');
  });

  it('takes a text of 1 to 2,000 characters with line breaks, and refuses an empty text, a blank text, a longer text, a control character and a value that is not a text', () => {
    for (const value of ['a', 'a'.repeat(2000), 'two\nlines\tand a tab\r\n']) expect(parseProvisioningRequest(request({ text: value })).ok, value.slice(0, 20)).toBe(true);
    for (const value of ['', ' ', '\n\t ', 'a'.repeat(2001), 'a\u0000', 'a\u001b[0m', 7, null, ['a']]) expectRefused(parseProvisioningRequest(request({ text: value })), 'request.text');
  });

  it('copies the text in the NFC form', () => {
    expect(must(parseProvisioningRequest(request({ text: NFD }))).text).toBe(NFC);
  });

  it('refuses a member that is missing and a member that is not listed: a request names no template and no environment of its own', () => {
    expectRefused(parseProvisioningRequest({ request_id: 'req-1' }), 'request has no member "text"');
    expectRefused(parseProvisioningRequest(request({ environment: 'prod' })), 'request has the member "environment"');
    expectRefused(parseProvisioningRequest('a database'), 'request must be a JSON object');
    expect(parseProvisioningRequest(request()).ok).toBe(true);
  });
});

describe('parseProvisioningFields', () => {
  it('is the fields parser of a propose request: the request has the member request and no other field', () => {
    const parsed = must(parseRequest(propose({ request: request() }), parseProvisioningFields));
    expect(parsed).toMatchObject({ op: 'propose', tenant: 'run1', request: request() });
  });

  it('refuses a propose request with no member request, with another field, and with a request of another form', () => {
    expect(parseRequest(propose({}), parseProvisioningFields)).toMatchObject({ ok: false, code: 'bad_shape', detail: 'request has no member "request"' });
    expect(parseRequest(propose({ request: request(), plan: plan() }), parseProvisioningFields)).toMatchObject({ ok: false, code: 'bad_shape' });
    expect(parseRequest(propose({ request: request({ text: '' }) }), parseProvisioningFields)).toMatchObject({ ok: false, code: 'bad_shape', detail: expect.stringContaining('request.request.text') });
    expect(parseRequest(propose({ request: request() }), parseProvisioningFields).ok).toBe(true);
  });

  it('never throws: fields that cannot be read are refused', () => {
    const throwing = new Proxy({}, { ownKeys: () => { throw new Error(MARKER); } });
    expect(() => parseProvisioningFields(throwing)).not.toThrow();
    expect(parseProvisioningFields(throwing)).toMatchObject({ ok: false, code: 'bad_shape' });
  });
});
