import { expect, it } from 'vitest';
import { childrenAt, endKey, endOf, endsOf, epochAt, newestChildren } from '../lib/subagents.ts';
import data from '../usecases/prior-authorization.ts';

const PARENT = 'prior-authorization-agent';
const ids = (specs: readonly { id: string }[]): string[] => specs.map(({ id }) => id);

it('picks the subagents of the epoch that a run belongs to: the epoch of the parent at the first Post, from the ends that the ledger confirmed before it', () => {
  // Block times: the first end at 1000 and the second at 2000. A Post at the time of an end is after it.
  const ends = [{ epochAfter: 1, at: 1000 }, { epochAfter: 2, at: 2000 }];
  expect([999, 1000, 1999, 2000, 9999].map((time) => epochAt(ends, time))).toEqual([0, 1, 1, 2, 2]);
  expect([999, 1000, 2000].map((time) => epochAt([...ends].reverse(), time))).toEqual([0, 1, 2]);
  expect(epochAt([], 1000)).toBe(0);

  expect(ids(childrenAt(data, PARENT, 0))).toEqual(['record-reader', 'drafter']);
  expect(ids(childrenAt(data, PARENT, 1))).toEqual(['record-reader-2', 'drafter-2']);
  expect(childrenAt(data, PARENT, 2)).toEqual([]);
  expect(childrenAt(data, 'insurer-intake-agent', 0)).toEqual([]);
  expect(ids(newestChildren(data, PARENT))).toEqual(['record-reader-2', 'drafter-2']);
  expect(newestChildren(data, 'insurer-intake-agent')).toEqual([]);

  // The first end is under the id of the parent and a later end under the id and its epoch. A fact under the key of another epoch or another parent is no end of this parent.
  const first = { tx: 'a'.repeat(64), at: '2026-12-02T10:00:00.000Z', epochBefore: 0, epochAfter: 1 };
  const second = { tx: 'b'.repeat(64), at: '2026-12-09T10:00:00.000Z', epochBefore: 1, epochAfter: 2 };
  const facts = { subagentEnds: { [PARENT]: first, [endKey(PARENT, 1)]: second, [endKey(PARENT, 7)]: { ...second, epochBefore: 2, epochAfter: 3 }, 'insurer-intake-agent': first } };
  expect([endKey(PARENT, 0), endKey(PARENT, 1)]).toEqual([PARENT, `${PARENT}:1`]);
  expect(endsOf(facts, PARENT)).toEqual([first, second]);
  expect([0, 1, 2, 7].map((epoch) => endOf(facts, PARENT, epoch))).toEqual([first, second, undefined, undefined]);
});
