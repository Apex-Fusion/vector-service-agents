import { isDeepStrictEqual } from 'node:util';
// The package entry does not export this lookup or the rules for live holds and parties.
import { findConfigRecord } from '../../../packages/buyer-core/src/vendored/mcp/identity-deployment.ts';
import { accountable, holdsOf, REASON_DISPUTE_VERDICT, terminal } from '../../../packages/buyer-core/src/vendored/mcp/identity-rules.ts';
import { PreconditionError } from '../../checks/lib/session.ts';
import type { AgentSpec, SubagentSpec, TaskDefinition, TaskFlags, UseCase } from '../lib/contract.ts';
import { effectiveStatus } from '../lib/platform.ts';
import type { RecordUtxo } from '../lib/platform.ts';
import { readRecord, recordFact, recordSpendStep, resolverReading } from '../lib/record-spend.ts';
import { FlagError, runSteps } from '../lib/runner.ts';
import { childrenAt, endKey, endOf } from '../lib/subagents.ts';

// An end raises the subagent epoch of the parent by one and revokes the subagents of the epoch that it ended. The first end keeps its step name, and each later end has the name and the fact of its epoch.
const STEP = 'end-subagents';
const TOOL = 'vector_build_identity_end_subagents';
const EPOCH = /^(?:0|[1-9][0-9]{0,2})$/;

interface Extra { agent: AgentSpec; epoch: number; children: readonly SubagentSpec[] }

const stepOf = (epoch: number): string => (epoch === 0 ? STEP : `${STEP}-${epoch}`);

/** The subagent epoch to end: `--epoch`, or 0 for the first end. */
function epochOf(flags: TaskFlags): number {
  const given = flags.value('epoch');
  if (given === undefined) return 0;
  if (!EPOCH.test(given)) throw new FlagError('--epoch is the subagent epoch of the parent record that the end ends: a whole number, 0 for the first end.');
  return Number(given);
}

function agentOf(use: UseCase, id: string | undefined): AgentSpec {
  if (id !== undefined) {
    const found = use.agents.find((agent) => agent.id === id);
    if (found === undefined) throw new FlagError(`--agent must name an agent in ${use.name}.`);
    if (found.end.subagents !== 'ended') throw new FlagError('The use case does not mark the selected agent to end its subagents.');
    return found;
  }
  const selected = use.agents.filter((agent) => agent.end.subagents === 'ended');
  if (selected.length !== 1) throw new FlagError('Specify --agent. The use case does not identify one agent whose subagents must end.');
  return selected[0]!;
}

function directChild(parent: RecordUtxo, child: RecordUtxo, epoch: number, name: string): string | null {
  const lineage = child.record.lineage;
  if (lineage.type !== 'Subagent' || lineage.parent !== parent.id || lineage.depth !== 1) return `${name} is not a direct child of the selected agent.`;
  if (lineage.parentEpoch !== epoch) return `${name} is not from the current parent epoch ${epoch}.`;
  return null;
}

function endStep(agentId: string, epoch: number) {
  return recordSpendStep<Extra>({
    step: stepOf(epoch), agentId, tool: TOOL, expectSigners: ['controller', 'fee'], irreversible: 'end-subagents', args: () => ({}),
    async before(parent, session) {
      if (parent.record.controller !== session.registry.publicKeyOf('controller')) throw new PreconditionError('The controller key does not control the selected record.');
      if (terminal(parent.record.status)) throw new PreconditionError('The selected parent record has ended.');
      if (parent.record.subagentEpoch !== epoch) throw new PreconditionError(`The parent record is at the subagent epoch ${parent.record.subagentEpoch}, and --epoch names ${epoch}: an end ends the subagents of the epoch of the parent record.`);
      if (session.extra.children.length === 0) throw new PreconditionError(`The use case lists no subagents of ${agentId} for the epoch ${epoch}.`);
      const now = session.clock.now();
      const ancestors = new Map([[parent.id, parent.record]]);
      const parentStatus = effectiveStatus(parent.record, new Map(), now, now);
      if (parentStatus === 'Suspended') {
        const { provider, deployment } = session.chain;
        const config = await findConfigRecord(provider, deployment);
        const activeHolds = holdsOf(parent.record.status).filter(({ until }) => until > now);
        if (config === null || !accountable(parent.record, now, now) || activeHolds.length === 0 || !activeHolds.every(({ by, reason, since }) =>
          by.type === 'Script' && by.hash === config.m1 && reason === REASON_DISPUTE_VERDICT && since <= now)) {
          throw new PreconditionError('The parent is Suspended for a reason other than a verified Module-1 verdict hold.');
        }
      }
      for (const { id } of session.extra.children) {
        const child = await readRecord(session, recordFact(session, id).id);
        const problem = directChild(parent, child, parent.record.subagentEpoch, id);
        if (problem !== null) throw new PreconditionError(problem);
        if (terminal(child.record.status) || !accountable(child.record, now, now) || holdsOf(child.record.status).some(({ until }) => until > now)) {
          throw new PreconditionError(`The subagent ${id} is not Active on its own.`);
        }
        // A child otherwise Active can inherit the confirmed parent hold. This check authorizes only the parent epoch change.
        if (effectiveStatus(child.record, ancestors, now, now) !== parentStatus) throw new PreconditionError(`The status of ${id} does not match its parent.`);
      }
    },
    checkBuild(before, after) {
      if (!isDeepStrictEqual(after.record, { ...before.record, subagentEpoch: before.record.subagentEpoch + 1 })
        || after.utxo.assets.lovelace !== before.utxo.assets.lovelace) return 'Only the subagent epoch can change.';
      return null;
    },
    async after(parent, session, before) {
      if (parent.record.subagentEpoch !== before.subagentEpoch + 1) return ['The parent epoch did not rise by one.'];
      const now = session.clock.now();
      const ancestors = new Map([[parent.id, parent.record]]);
      for (const { id } of session.extra.children) {
        let child: RecordUtxo;
        try { child = await readRecord(session, recordFact(session, id).id); } catch (err) {
          if (!(err instanceof PreconditionError)) throw err;
          return [err.message];
        }
        const problem = directChild(parent, child, before.subagentEpoch, id);
        if (problem !== null) return [problem];
        if (terminal(child.record.status) || effectiveStatus(child.record, ancestors, now, now) !== 'Revoked') {
          return [`The epoch change does not show ${id} as Revoked.`];
        }
      }
      return [];
    },
    facts(session, { txHash, at, before, record }) {
      session.facts.put('subagentEnds', [endKey(agentId, epoch)], { tx: txHash, at, epochBefore: before.subagentEpoch, epochAfter: record.record.subagentEpoch });
    },
    async evidence(session, before) {
      const subagents = await Promise.all(session.extra.children.map(async ({ id }) => ({
        agent: id, before: before.effective, after: 'Revoked', resolver: await resolverReading(session, recordFact(session, id).did),
      })));
      return { subagents };
    },
  });
}

const task: TaskDefinition<Extra> = {
  name: STEP, title: 'End the subagents of an agent for one epoch of its record', flags: [], valued: ['agent', 'epoch'],
  needs: { keys: () => ['controller', 'fee'], chain: true, hosted: [TOOL, 'vector_resolve_did'], approval: 'submit' },
  steps: (_use, flags) => [stepOf(epochOf(flags))],
  parse(_env, _settings, use, flags) {
    if (flags.has('run')) throw new FlagError('The end of subagents is permanent and takes no --run label.');
    const agent = agentOf(use, flags.value('agent'));
    const epoch = epochOf(flags);
    return { agent, epoch, children: childrenAt(use, agent.id, epoch) };
  },
  async next(session) {
    const { agent, epoch } = session.extra;
    const recorded = session.state.step(stepOf(epoch));
    if (recorded?.verified_at || (recorded === undefined && endOf(session.facts.read(), agent.id, epoch) !== undefined)) {
      throw new PreconditionError(`The end of the subagents for ${agent.id} at the epoch ${epoch} is already recorded. Give --epoch <n> to end the subagents of a later epoch.`);
    }
    return runSteps(session, [endStep(agent.id, epoch)]);
  },
  async cleanup() { return { kind: 'done', message: 'The end of subagents is permanent. There is nothing to take back.' }; },
  result(session) {
    const { agent, epoch } = session.extra;
    return { agent: agent.id, did: session.facts.read().records[agent.id]?.did ?? null, end: endOf(session.facts.read(), agent.id, epoch) ?? null };
  },
};

export default task;
