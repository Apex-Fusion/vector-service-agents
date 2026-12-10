// packages/usecase-kit/src/cloud/policy.ts
// The policy set of a tenant, as the policy store of the mock service answers it (`GET /policy/set`): `{ rules, sha256 }`. The Policy Desk reads it and checks a plan against its rules, and its verdict
// names the hash of the set, `policy_set_sha256`, so that a reader knows which rules the verdict was made with.
//
// The parser takes what the store sends, and no more, with one exception: it refuses a rule text that NFC makes longer than its limit, although the store takes it:
//   rules    1 to 50 rules with an `id` that no other rule has
//   rule     `id` is an identifier; `text` is 1 to 500 characters
//   sha256   64 lower-case hex characters: the SHA-256 of the canonical JSON of `rules`, with no salt
// The parser computes the hash of the rules that it read and refuses a set whose `sha256` is another value: the hash that a verdict names is then the hash of the rules that the Policy Desk holds. The
// canonical form writes each text in the NFC form, so the hash of the copy is the hash of the rules as the store holds them.
// The parser reads its input with `parseDocument` of the protocol: each member is read one time as data, and the result is a new plain object. An accessor, the key `__proto__` and a member that is not
// listed are refused. The detail of a refusal names the field and never repeats the value.
import { accepted, canonicalSha256, checkMembers, parseDigest, parseDocument, parseJsonValue, refused } from '../protocol/index.ts';
import type { Digest, JsonValue, ProtocolResult } from '../protocol/index.ts';
import { checkUnique, objectOf, parseId, parseList, parseText } from './ids.ts';

/** The most rules of a policy set, and the most characters of the text of one rule. */
export const MAX_POLICY_RULES = 50;
export const MAX_RULE_CHARS = 500;

/** The members of the answer of the policy store and of a rule, in the order of the copy. */
export const POLICY_SET_MEMBERS = ['rules', 'sha256'] as const;
export const RULE_MEMBERS = ['id', 'text'] as const;

/** One rule of the hiring organisation that a plan is checked against. */
export interface PolicyRule {
  readonly id: string;
  readonly text: string;
}

/** The answer of the policy store: the rules, and the hash that names them. */
export interface PolicySet {
  readonly rules: readonly PolicyRule[];
  readonly sha256: Digest;
}

function parseRule(value: JsonValue, field: string): ProtocolResult<PolicyRule> {
  const entry = objectOf(value, field);
  if (!entry.ok) return entry;
  const members = checkMembers(entry.value, field, RULE_MEMBERS);
  if (members !== null) return members;
  const id = parseId(entry.value.id, `${field}.id`);
  if (!id.ok) return id;
  const text = parseText(entry.value.text, `${field}.text`, MAX_RULE_CHARS);
  if (!text.ok) return text;
  return accepted({ id: id.value, text: text.value });
}

/** The rules of a policy set as a new list, or a refusal with the code `bad_shape`. */
export function parsePolicyRules(value: unknown, field = 'rules'): ProtocolResult<readonly PolicyRule[]> {
  const copy = parseJsonValue(value, field);
  if (!copy.ok) return copy;
  const rules = parseList(copy.value, field, 1, MAX_POLICY_RULES, parseRule);
  if (!rules.ok) return rules;
  return checkUnique(rules.value, field, (rule) => rule.id, '.id') ?? rules;
}

/**
 * The hash of the rules of a policy set: the SHA-256 of the canonical text of the list, with no salt, as 64 lower-case hex characters. It is the `sha256` of the answer of the policy store and the
 * `policy_set_sha256` of a verdict. Rules that `parsePolicyRules` refuses have no hash.
 */
export function policySetSha256(rules: readonly PolicyRule[]): ProtocolResult<Digest> {
  const checked = parsePolicyRules(rules);
  return checked.ok ? canonicalSha256(checked.value, 'rules') : checked;
}

/** The answer of the policy store with exactly the members above, as a new plain object, or a refusal with the code `bad_shape`. A set whose `sha256` is not the hash of its rules is refused. */
export function parsePolicySet(value: unknown, field = 'policy_set'): ProtocolResult<PolicySet> {
  const copy = parseDocument(value, field);
  if (!copy.ok) return copy;
  const members = checkMembers(copy.value, field, POLICY_SET_MEMBERS);
  if (members !== null) return members;
  const rules = parsePolicyRules(copy.value.rules, `${field}.rules`);
  if (!rules.ok) return rules;
  const named = parseDigest(copy.value.sha256, `${field}.sha256`);
  if (!named.ok) return named;
  const hash = canonicalSha256(rules.value, `${field}.rules`);
  if (!hash.ok) return hash;
  if (hash.value !== named.value) return refused('bad_shape', `${field}.sha256 must be the SHA-256 of the canonical JSON of ${field}.rules`);
  return accepted({ rules: rules.value, sha256: named.value });
}
