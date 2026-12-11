// packages/usecase-kit/test/checks/ids.test.ts: the form of a hex member, the hash of a key, and the key of a DID document. A member is read only in the form of its kind: lower-case hex characters, and the exact length.
// `Buffer.from(text, 'hex')` stops at the first character that is not hex. So a text that only starts like a key must never read as the key.
import { createGatewayClient } from '@vsa/id-kit/client';
import { createStubGateway, ed25519Key, p256Key } from '@vsa/id-kit/testing';
import { describe, expect, it } from 'vitest';
import { KEY_BYTES, KEY_HASH_BYTES, ed25519KeyOfMultikey, isHex, keyHashOf } from '../../src/checks/ids.ts';
import { ISSUER_KEY, leavingForm } from './support.ts';

describe('isHex', () => {
  it('accepts a text of lower-case hex characters that has exactly the length of its kind', () => {
    expect(isHex('00ff', 2)).toBe(true);
    expect(isHex('0123456789abcdef', 8)).toBe(true);
    expect(isHex(ISSUER_KEY.publicKey, KEY_BYTES)).toBe(true);
    expect(isHex(ISSUER_KEY.keyHash, KEY_HASH_BYTES)).toBe(true);
  });

  it('refuses a text in upper case, a text with another character, and a text of another length', () => {
    for (const text of leavingForm(ISSUER_KEY.publicKey)) expect(isHex(text, KEY_BYTES), text).toBe(false);
    for (const text of leavingForm(ISSUER_KEY.keyHash)) expect(isHex(text, KEY_HASH_BYTES), text).toBe(false);
    // The length is the length of the kind: a key is not a key hash, and the other way round.
    expect(isHex(ISSUER_KEY.publicKey, KEY_HASH_BYTES)).toBe(false);
    expect(isHex(ISSUER_KEY.keyHash, KEY_BYTES)).toBe(false);
  });

  it('refuses a value that is not a text, also when it holds the same bytes', () => {
    for (const value of [undefined, null, 7, true, {}, ['ab'], Buffer.from('ab', 'hex'), new Uint8Array([0xab])]) expect(isHex(value, 1)).toBe(false);
    expect(isHex('ab', 1)).toBe(true);
  });
});

describe('keyHashOf', () => {
  it('gives the hash of a key as the registry holds it', () => {
    expect(keyHashOf(ISSUER_KEY.publicKey)).toBe(ISSUER_KEY.keyHash);
  });

  it('refuses a text that is not a key in lower-case hex: a key with more characters after it is not read as the key', () => {
    for (const text of leavingForm(ISSUER_KEY.publicKey)) expect(() => keyHashOf(text), text).toThrow(TypeError);
    // The error has a fixed text: it never repeats the text that it refused.
    expect(() => keyHashOf(`${ISSUER_KEY.publicKey}zz`)).toThrowError(new TypeError('a public key is 64 lower-case hex characters'));
  });
});

describe('ed25519KeyOfMultikey', () => {
  /** The texts of the keys in the DID document that the stub gateway gives for an agent with an Ed25519 key and a P-256 key. */
  async function documentKeys(): Promise<{ ed25519: string; p256: string; publicKeyHex: string }> {
    const gateway = createStubGateway();
    const key = ed25519Key('ids test: an Ed25519 key');
    const other = p256Key('ids test: a P-256 key');
    const agent = gateway.createAgent({ label: 'ids test agent', authentication: key, keys: [{ key, purposes: 1 }, { key: other, purposes: 1 }] });
    const resolved = await createGatewayClient({ baseUrl: gateway.baseUrl, fetch: gateway.fetch, now: gateway.now }).resolve(agent.did);
    if (!resolved.ok || resolved.value.kind !== 'resolved') throw new Error('the stub gateway did not resolve the agent');
    const methods = resolved.value.document.verificationMethod as Array<{ id: string; publicKeyMultibase: string }>;
    const textOf = (keyHash: string): string => methods.find((method) => method.id.endsWith(`#${keyHash}`))!.publicKeyMultibase;
    return { ed25519: textOf(key.keyHash), p256: textOf(other.keyHash), publicKeyHex: key.publicKeyHex };
  }

  it('gives the key of an Ed25519 verification method as the gateway writes it', async () => {
    const keys = await documentKeys();
    expect(keys.ed25519).toMatch(/^z6Mk/);
    expect(ed25519KeyOfMultikey(keys.ed25519)).toBe(keys.publicKeyHex);
  });

  it('gives null for a P-256 key, for a text in another form, and for a value that is not a text', async () => {
    const keys = await documentKeys();
    expect(ed25519KeyOfMultikey(keys.p256)).toBeNull();
    const text = keys.ed25519;
    // No letter z in front, another base letter, a character that base58 does not have (0, O, I and l), one character less, one more, zero bytes in front, and a very long text.
    for (const other of [text.substring(1), `m${text.substring(1)}`, `${text.substring(0, 10)}0${text.substring(11)}`, `${text.substring(0, 10)}O${text.substring(11)}`,
      `${text.substring(0, 10)}I${text.substring(11)}`, `${text.substring(0, 10)}l${text.substring(11)}`, text.substring(0, text.length - 1), `${text}1`, `z1${text.substring(1)}`, `${text} `, '', 'z',
      `z${'2'.repeat(5000)}`]) {
      expect(ed25519KeyOfMultikey(other), other.substring(0, 60)).toBeNull();
    }
    for (const value of [undefined, null, 7, {}, [text], Buffer.from(text)]) expect(ed25519KeyOfMultikey(value)).toBeNull();
  });
});
