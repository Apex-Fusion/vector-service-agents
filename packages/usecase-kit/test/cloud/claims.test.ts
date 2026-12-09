// packages/usecase-kit/test/cloud/claims.test.ts: the capabilities and the claim statements of the two agents of use case 4 (cloud provisioning). The manifest of an agent, its claim document and the
// challenge of the other agent all use these constants, so a challenge names the text that the claim holds. The texts below are the golden texts: a change of a word shows here.
import { describe, expect, it } from 'vitest';
import { BID_DESK_CLAIM, SOURCING_CLAIM } from '@vsa/usecase-kit/bids';
import { CLOUD_CAPABILITIES, POLICY_DESK_CLAIM, PROVISIONING_CLAIM } from '@vsa/usecase-kit/cloud';
import { claimDocument, readClaimDocument } from '@vsa/usecase-kit/dispute';
import { INVENTORY_CAPABILITIES, ORDER_DESK_CLAIM, REORDER_CLAIM } from '@vsa/usecase-kit/inventory';
import { MAX_STATEMENT_CHARS, buildClaim, parseClaim } from '@vsa/usecase-kit/manifest';
import { INTAKE_CLAIM, PRIORAUTH_CAPABILITIES, PRIORAUTH_CLAIM } from '@vsa/usecase-kit/priorauth';
import type { ManifestClaim, ProtocolResult } from '@vsa/usecase-kit/protocol';
import { parseStatementText } from '../../src/dispute/documents.ts';

const PROVISIONING_TEXTS = [
  'This agent provisions only the plan whose hash the verdict of the Policy Desk names.',
  'This agent sends a plan of each resource class to the specialist of that class.',
  'This agent pays the Policy Desk only from the vault of the delegation it was given.',
] as const;

const POLICY_DESK_TEXTS = [
  'A verdict names the hash of the plan it checked.',
  'A verdict for a plan of the production environment is never allow.',
  'This agent gives a verdict only to a sender whose delegation is usable.',
] as const;

const AGENT = `did:vector:${'ec'.repeat(32)}`;
const MANIFEST_SHA = 'ab'.repeat(32);

function must<T>(result: ProtocolResult<T, string>): T {
  if (!result.ok) throw new Error(`the sample must pass, and it was refused: ${result.detail}`);
  return result.value;
}

const CLAIMS = [
  ['the Provisioning Agent', PROVISIONING_CLAIM, PROVISIONING_TEXTS, CLOUD_CAPABILITIES.plan],
  ['the Policy Desk', POLICY_DESK_CLAIM, POLICY_DESK_TEXTS, CLOUD_CAPABILITIES.check],
] as const;

describe('the capabilities of use case 4', () => {
  it('are the capability of the Provisioning Agent and the capability of the Policy Desk, and the object is frozen', () => {
    expect(CLOUD_CAPABILITIES).toStrictEqual({ plan: 'platform.provision.plan.v1', check: 'platform.policy.check.v1' });
    expect(Object.isFrozen(CLOUD_CAPABILITIES)).toBe(true);
    expect(Reflect.set(CLOUD_CAPABILITIES, 'plan', 'changed')).toBe(false);
  });

  it('are no capability of another use case, so a search for an agent of another use case does not find these agents', () => {
    const others: readonly string[] = [...Object.values(INVENTORY_CAPABILITIES), ...Object.values(PRIORAUTH_CAPABILITIES), 'supplychain.rfq.evaluate.v1', 'supplychain.rfq.quote.v1', 'llm.text.generate.v1'];
    for (const capability of Object.values(CLOUD_CAPABILITIES)) expect(others, capability).not.toContain(capability);
    expect(new Set(Object.values(CLOUD_CAPABILITIES)).size).toBe(2);
  });
});

describe.each(CLAIMS)('the claim of %s', (_name, claim, texts, capability) => {
  it('has exactly three statements, with the ids S1, S2 and S3 in this order, and no claim reference', () => {
    expect(Object.keys(claim)).toStrictEqual(['statements']);
    expect(claim.statements).toHaveLength(3);
    expect(claim.statements.map((statement) => statement.id)).toStrictEqual(['S1', 'S2', 'S3']);
    for (const statement of claim.statements) expect(Object.keys(statement)).toStrictEqual(['id', 'text']);
  });

  it('holds the texts of the statements word for word', () => {
    expect(claim.statements.map((statement) => statement.text)).toStrictEqual([...texts]);
  });

  it('holds plain texts: one line, no control character, no space at either end, and the NFC form', () => {
    for (const { text } of claim.statements) {
      expect(text, text).toBe(text.trim());
      expect(text, text).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
      expect(text, text).toBe(text.normalize('NFC'));
      expect(text.length, text).toBeGreaterThan(0);
      expect(text.endsWith('.'), text).toBe(true);
    }
  });

  it('holds texts that fit a document for a juror and the manifest: each passes the rule of a statement of the dispute folder, and the three texts differ', () => {
    claim.statements.forEach(({ text }, index) => {
      expect(parseStatementText(text, `statements[${index}].text`)).toStrictEqual({ ok: true, value: text });
      expect(text.length, text).toBeLessThanOrEqual(MAX_STATEMENT_CHARS);
    });
    expect(new Set(claim.statements.map((statement) => statement.text)).size).toBe(3);
  });

  it('is taken by the claim parser of the manifest folder, and it is the claim that the builder makes from its three texts', () => {
    expect(parseClaim(claim)).toStrictEqual({ ok: true, value: claim });
    expect(must(parseClaim(claim))).not.toBe(claim);
    expect(buildClaim([...texts])).toStrictEqual({ ok: true, value: claim });
  });

  it('is taken by the claim document of the dispute folder, which writes one row for each statement, and the document reads back as the claim', () => {
    const document = must(claimDocument({ agent_did: AGENT, capability_id: capability, manifest_sha256: MANIFEST_SHA, claim }));
    texts.forEach((text, index) => expect(document.text).toContain(`\nS${index + 1}: ${text}\n`));
    expect(must(readClaimDocument(document.bytes))).toStrictEqual({ agent_did: AGENT, capability_id: capability, manifest_sha256: MANIFEST_SHA, claim });
  });

  it('cannot be changed: the claim, its list and each statement are frozen', () => {
    expect(Object.isFrozen(claim)).toBe(true);
    expect(Object.isFrozen(claim.statements)).toBe(true);
    for (const statement of claim.statements) expect(Object.isFrozen(statement)).toBe(true);
    expect(Reflect.set(claim.statements[0], 'text', 'changed')).toBe(false);
    expect(Reflect.set(claim, 'statements', [])).toBe(false);
    expect(claim.statements.map((statement) => statement.text)).toStrictEqual([...texts]);
  });
});

describe('the two claims', () => {
  it('share no text, and share no text with the claims of the other use cases: a challenge that names one text cannot be read as a challenge of another claim', () => {
    const all = [...PROVISIONING_CLAIM.statements, ...POLICY_DESK_CLAIM.statements].map((statement) => statement.text);
    expect(new Set(all).size).toBe(6);
    const others: readonly ManifestClaim[] = [REORDER_CLAIM, ORDER_DESK_CLAIM, PRIORAUTH_CLAIM, INTAKE_CLAIM, SOURCING_CLAIM, BID_DESK_CLAIM];
    expect(new Set([...all, ...others.flatMap((claim) => claim.statements.map((statement) => statement.text))]).size).toBe(24);
  });

  it('are two different claims, and each is used by the agent of its capability', () => {
    expect(PROVISIONING_CLAIM).not.toStrictEqual(POLICY_DESK_CLAIM);
    expect(PROVISIONING_CLAIM.statements[0].text).toContain('provisions only the plan');
    expect(POLICY_DESK_CLAIM.statements[1].text).toContain('is never allow');
  });
});
