// scripts/operator/lib/subagents.ts - the subagents of an agent by the epoch of their parent, and the facts of the ends that raised that epoch.
// An end of the subagents raises the subagent epoch of the parent record by one. A subagent record names the epoch that its parent had when the record was made, so an end revokes the records of that
// epoch only. After an end the data can name new records with the same names and keys. The name is the role of the subagent in its parent, and the id of a later record is another id.
import type { Facts, SubagentEndFact, SubagentSpec, UseCase } from './contract.ts';

type Subagents = Pick<UseCase, 'subagents'>;
type EndFacts = Pick<Facts, 'subagentEnds'>;

/** The subagents of `parent` whose records are for the subagent epoch `epoch` of the parent. */
export function childrenAt(use: Subagents, parent: string, epoch: number): SubagentSpec[] {
  return use.subagents.filter((sub) => sub.parent === parent && sub.epoch === epoch);
}

/** For each role of `parent`, its subagent of the newest epoch. A role keeps the place of its first subagent in the data. */
export function newestChildren(use: Subagents, parent: string): SubagentSpec[] {
  const roles = new Map<string, SubagentSpec>();
  for (const sub of use.subagents) {
    const held = roles.get(sub.name);
    if (sub.parent === parent && (held === undefined || sub.epoch > held.epoch)) roles.set(sub.name, sub);
  }
  return [...roles.values()];
}

/** The key of the fact of the end of `epoch`: the id of the parent for the first end, and the id and the epoch for each later end. */
export const endKey = (parent: string, epoch: number): string => (epoch === 0 ? parent : `${parent}:${epoch}`);

/** The fact of the end of `epoch`, or undefined. A fact under the key of another epoch is not the end of this epoch. */
export function endOf(facts: EndFacts, parent: string, epoch: number): SubagentEndFact | undefined {
  const key = endKey(parent, epoch);
  const fact = Object.hasOwn(facts.subagentEnds, key) ? facts.subagentEnds[key] : undefined;
  return fact !== undefined && fact.epochBefore === epoch ? fact : undefined;
}

/** The facts of the ends of `parent`, in the order of their epochs. */
export function endsOf(facts: EndFacts, parent: string): SubagentEndFact[] {
  return Object.entries(facts.subagentEnds).filter(([key, fact]) => key === endKey(parent, fact.epochBefore)).map(([, fact]) => fact).sort((a, b) => a.epochBefore - b.epochBefore);
}

/** The subagent epoch of a parent at `time` (POSIX milliseconds): the epoch after the last end that the ledger confirmed at or before it, and 0 when there is none. */
export function epochAt(ends: readonly { readonly epochAfter: number; readonly at: number }[], time: number): number {
  return ends.reduce((epoch, end) => (end.at <= time ? Math.max(epoch, end.epochAfter) : epoch), 0);
}
