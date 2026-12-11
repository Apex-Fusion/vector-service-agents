// agents/provisioning-agent/src/model/choice.ts
// The checks that the parsers of the two choices share: an identifier that the model wrote, a text that the model wrote, and a list of texts that stand each at most one time. A check reads the shape and nothing
// else. It never changes a value. A refusal names the field and the rule, and it never repeats the value: the model wrote it.
import { accepted, refused } from '@vsa/usecase-kit/protocol';
import type { ProtocolResult } from '@vsa/usecase-kit/protocol';

/** The form of an identifier of the catalogue: 1 to 64 letters, digits, dots, hyphens and underscores, starting with a letter or a digit. It is the form that a plan takes for a template and for a size. */
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * The characters that a text of the model never holds: the control characters (among them the line feed and NUL), the format characters (zero width, direction, byte order mark and tag characters), the
 * line and paragraph separators, the surrogates that stand alone, and the default ignorable characters of the Unicode standard. A reader of the record cannot see such a character, and it can change how a
 * text reads without a change of a letter.
 */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Default_Ignorable_Code_Point}]/u;

/** An identifier, as the model wrote it. */
export function parseName(value: unknown, field: string): ProtocolResult<string> {
  return typeof value === 'string' && ID.test(value)
    ? accepted(value)
    : refused('bad_shape', `${field} must be 1 to 64 characters: letters, digits, dot, hyphen and underscore, and it starts with a letter or a digit`);
}

/** One of the values of a closed list, as the model wrote it. */
export function parseOneOf<T extends string>(value: unknown, field: string, values: readonly T[]): ProtocolResult<T> {
  const found = values.find((name) => name === value);
  return found === undefined ? refused('bad_shape', `${field} must be one of ${values.join(', ')}`) : accepted(found);
}

/** A text of 1 to `max` characters with no hidden character and with a character that is no white space. The text is checked as the model wrote it, and it is not changed. */
export function parseNote(value: unknown, field: string, max: number): ProtocolResult<string> {
  if (typeof value === 'string' && value.length >= 1 && value.length <= max && value.trim() !== '' && !HIDDEN.test(value)) return accepted(value);
  return refused('bad_shape', `${field} must be a text of 1 to ${max} characters that is not blank, with no control, format, separator, surrogate or default ignorable character`);
}

/** A list of `least` to `most` texts, and no text stands two times. The entries are checked in order, and the first one that is wrong ends the check. The list is not copied. */
export function parseNotes(value: unknown, field: string, least: number, most: number, max: number): ProtocolResult<readonly string[]> {
  if (!Array.isArray(value)) return refused('bad_shape', `${field} must be a list`);
  const entries: readonly unknown[] = value;
  if (entries.length < least || entries.length > most) return refused('bad_shape', `${field} must have ${least} to ${most} entries`);
  const seen = new Set<string>();
  for (const [index, entry] of entries.entries()) {
    const parsed = parseNote(entry, `${field}[${index}]`, max);
    if (!parsed.ok) return parsed;
    if (seen.has(parsed.value)) return refused('bad_shape', `${field}[${index}] is a value that the list has already`);
    seen.add(parsed.value);
  }
  return accepted([...seen]);
}
