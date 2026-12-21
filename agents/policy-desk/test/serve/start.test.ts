// agents/policy-desk/test/serve/start.test.ts
// The start of the Policy Desk and the roles of its keys. The service holds one key, the service key, in one setting, and the token of the runtime in another: each is refused in every other setting and
// in the manifest. The supplier key is the runtime's, and the service key is never that key. The start makes nothing for an environment that it refuses, and it listens only with a state directory that
// it can write. The question: can a key or the token reach a line that is printed or published, and can a service start that holds the key of its runtime?
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { rawHexToBech32 } from '@vsa/buyer-core';
import { manifestFromEnv } from '../../src/serve/manifest.ts';
import { SETTINGS, loadConfig, startService } from '../../src/serve/start.ts';
import { SERVICE, SERVICE_ADDRESS, SUPPLIER, TOKEN, envWith, message, shows } from './support.ts';
import { cleanDirs, makeWorld, tempDir } from './world.ts';

afterEach(() => { cleanDirs(); });

const full = envWith;

describe('the service key and the token in the lines of other settings', () => {
  const lines = (secret: string): string[] => [secret, secret.toUpperCase(), `prefix-${secret}-suffix`, `did:vector:agent:${secret}`];

  test('the service key in any other setting is refused, naming that setting and not showing the key: raw, in another case, inside a longer value, and as bech32', () => {
    const key = SERVICE.privateKeyHex;
    for (const name of SETTINGS.filter((setting) => setting !== 'POLICY_DESK_SERVICE_PRIV_KEY_HEX')) {
      for (const value of [...lines(key), rawHexToBech32(key)]) {
        const text = message(() => loadConfig(full({ [name]: value })));
        expect(text, `${name} = ${value.slice(0, 12)}`).toBe(`environment variable ${name} holds the service key, which belongs in POLICY_DESK_SERVICE_PRIV_KEY_HEX alone: it would be printed or published. Take it out of ${name}`);
        expect(shows(text, key)).toBe(false);
      }
    }
  });

  test('the token in any other setting is refused, naming that setting and not showing it: whole or by its credential, in any case, inside a longer value', () => {
    const credential = TOKEN.slice('Bearer '.length);
    for (const name of SETTINGS.filter((setting) => setting !== 'SERVICE_AUTH_HEADER' && setting !== 'POLICY_DESK_SERVICE_PRIV_KEY_HEX')) {
      for (const value of [TOKEN, credential.toUpperCase(), `x${credential}y`]) {
        const text = message(() => loadConfig(full({ [name]: value })));
        expect(text, name).toBe(`environment variable ${name} holds the service token, which belongs in SERVICE_AUTH_HEADER alone: it would be printed or published. Take it out of ${name}`);
        expect(shows(text, credential)).toBe(false);
      }
    }
    // In the line of the key, the token is refused by the form of a key, which shows nothing either.
    expect(message(() => loadConfig(full({ POLICY_DESK_SERVICE_PRIV_KEY_HEX: TOKEN })))).toBe('environment variable POLICY_DESK_SERVICE_PRIV_KEY_HEX must be 64 lowercase hex characters (a raw Ed25519 key)');
  });

  test('the control: a short value that is not a secret in a line is accepted, because the search is for the whole key and the whole token', () => {
    expect(() => loadConfig(full({ OPERATOR_CONTACT: `ops-${SERVICE.privateKeyHex.slice(0, 20)}@example.test` }))).not.toThrow();
    expect(() => loadConfig(full({ OPERATOR_CONTACT: `ops-${TOKEN.slice(0, 12)}@example.test` }))).not.toThrow();
  });
});

describe('the keys of the service and of the supplier', () => {
  test('the supplier key is never the service key: a service that held the key of its runtime does not start, and the same supplier key beside a service key of its own starts', () => {
    const asSupplier = { POLICY_DESK_SERVICE_PRIV_KEY_HEX: SUPPLIER.privateKeyHex };
    expect(message(() => loadConfig(full(asSupplier)))).toBe("environment variable POLICY_DESK_SERVICE_PRIV_KEY_HEX holds the supplier key: the supplier key is the runtime's, and the service key must be a key of its own");
    expect(loadConfig(full()).service.pkh).toBe(SERVICE.pkh);
  });

  test('the key hash that the operator wrote down is checked against the key, in any case, and a hash of another key stops the start', () => {
    expect(loadConfig(full({ POLICY_DESK_SERVICE_PKH: SERVICE.pkh.toUpperCase() })).manifest).toStrictEqual(loadConfig(full()).manifest);
    expect(message(() => loadConfig(full({ POLICY_DESK_SERVICE_PKH: SUPPLIER.pkh })))).toMatch(/^environment variable POLICY_DESK_SERVICE_PKH \(56 characters\) is not the key hash of the key/);
  });

  test('a private key in the line of the public key is refused by the key hash that the line must give, and the message shows nothing of it', () => {
    const text = message(() => loadConfig(full({ SUPPLIER_PUB_KEY_HEX: SUPPLIER.privateKeyHex })));
    expect(text).toMatch(/^environment variable SUPPLIER_PUB_KEY_HEX is not the public key of SUPPLIER_PKH/);
    expect(shows(text, SUPPLIER.privateKeyHex)).toBe(false);
  });

  test('the manifest publishes the key hash of each key and the public key of the supplier, and no private key', () => {
    const { text } = loadConfig(full()).manifest;
    const manifest = JSON.parse(text) as { keys: Record<string, string> };
    expect(manifest.keys).toStrictEqual({ supplier_pkh: SUPPLIER.pkh, pub_key_hex: SUPPLIER.pubKeyHex, service_pkh: SERVICE.pkh });
    for (const secret of [SERVICE.privateKeyHex, SUPPLIER.privateKeyHex, rawHexToBech32(SERVICE.privateKeyHex), TOKEN.slice('Bearer '.length)]) expect(text.toLowerCase()).not.toContain(secret);
  });
});

describe('the manifest is looked at last', () => {
  test('for the service key in both its forms and in any case, and for the token: whatever puts either in a value that is published, the start stops, unprinted', () => {
    for (const leaked of [SERVICE.privateKeyHex, SERVICE.privateKeyHex.toUpperCase(), rawHexToBech32(SERVICE.privateKeyHex)]) {
      const text = message(() => loadConfig(full(), (env) => ({ ...manifestFromEnv(env), description: `from somewhere else: ${leaked}` })));
      expect(text).toBe('the manifest would publish the service key: a value that goes into it holds the key, and the service does not start with it');
    }
    const token = message(() => loadConfig(full(), (env) => ({ ...manifestFromEnv(env), description: `from somewhere else: ${TOKEN}` })));
    expect(token).toBe('the manifest would publish the service token: a value that goes into it holds the token of SERVICE_AUTH_HEADER, and the service does not start with it');
    // The control: the builder itself gives a manifest that the start takes.
    expect(() => loadConfig(full(), (env) => manifestFromEnv(env))).not.toThrow();
  });

  test('the builder of the manifest is given an environment with no secret in it, and every setting of the fault switch in turn, whatever the live value is', () => {
    for (const live of ['', 'no_submit', 'skip_approval_flag']) {
      const seen: NodeJS.ProcessEnv[] = [];
      loadConfig(full({ FAULT_MODE: live }), (env) => { seen.push(env); return manifestFromEnv(env); });
      expect(new Set(seen.map((env) => env.FAULT_MODE)), live).toStrictEqual(new Set(['', 'no_submit', 'skip_approval_flag']));
      for (const env of seen) {
        expect(Object.keys(env)).not.toContain('POLICY_DESK_SERVICE_PRIV_KEY_HEX');
        expect(Object.keys(env)).not.toContain('SERVICE_AUTH_HEADER');
        expect(JSON.stringify(env)).not.toContain(SERVICE.privateKeyHex);
        expect(JSON.stringify(env)).not.toContain(TOKEN);
      }
    }
  });

  test('a manifest that changes with the fault setting stops the start, and so does a placeholder in a served value', () => {
    const leaking: Parameters<typeof loadConfig>[1] = (env) => ({ ...manifestFromEnv(env), description: `${manifestFromEnv(env).description}${env.FAULT_MODE ?? ''}` });
    expect(message(() => loadConfig(full(), leaking))).toMatch(/^the manifest is refused \(manifest_changes_with_fault\)/);
    expect(message(() => loadConfig(full({ OPERATOR_CONTACT: '<OPERATOR_CONTACT>' })))).toMatch(/^the manifest is refused \(manifest_has_placeholder\)/);
  });
});

describe('startService', () => {
  test('logs one line when it listens: the address, the address of the service key and the state directory, and no key; stop is safe to call twice', async () => {
    const world = makeWorld();
    const service = await startService(world.env, world.options);
    try {
      expect(world.logs).toContain(`listening on 127.0.0.1:${service.port}; service address ${SERVICE_ADDRESS}; state directory ${world.stateDir}`);
      for (const line of world.logs) expect(shows(line, SERVICE.privateKeyHex)).toBe(false);
      expect((await fetch(`http://127.0.0.1:${service.port}/healthz`)).status).toBe(200);
    } finally {
      await service.stop();
      await service.stop();
    }
    await expect(fetch(`http://127.0.0.1:${service.port}/healthz`)).rejects.toThrow();
  });

  test('a setting that is wrong stops the start by its name before anything is made: no chain is built and the state directory stays empty', async () => {
    for (const over of [{ FAULT_MODE: 'yes' }, { MOCK_MTLS_BASE: undefined }, { POLICY_DESK_SERVICE_PRIV_KEY_HEX: SUPPLIER.privateKeyHex }] as const) {
      const world = makeWorld();
      let chains = 0;
      const env = { ...world.env };
      for (const [name, value] of Object.entries(over)) {
        if (value === undefined) delete env[name];
        else env[name] = value;
      }
      await expect(startService(env, { ...world.options, createChain: async () => { chains += 1; return world.m.chain; } })).rejects.toThrow(new RegExp(`^environment variable ${Object.keys(over)[0]} `));
      expect(chains).toBe(0);
      expect(readdirSync(world.stateDir)).toStrictEqual([]);
    }
  });

  test('a state directory that cannot be written stops the start, naming the setting, and the same start with a directory that can be written listens', async () => {
    const world = makeWorld();
    const missing = join(tempDir(), 'not-made');
    await expect(startService({ ...world.env, POLICY_DESK_STATE_DIR: missing }, world.options)).rejects.toThrow(/^environment variable POLICY_DESK_STATE_DIR names /);
    expect(existsSync(missing)).toBe(false);
    const service = await startService(world.env, world.options);
    await service.stop();
    expect(service.port).toBeGreaterThan(0);
  });
});
