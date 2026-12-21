// agents/provisioning-agent/src/subagents/ports.ts
// What the runs of the three subagents need from the outside, as ports: functions and plain values. The service joins them to the real chain, gateway, mock systems and files, and a test gives its own. This
// folder does not import the model, check, propose, execute or serve folders of the agent.
import type { KeyInput } from '@vsa/id-kit/client';
import type { CallDeps, Clock, LeftSubDelegation, SerialQueue, SubDelegationDeps, TokenDeps, TxSigner } from '@vsa/usecase-kit/access';
import type { FaultSwitch } from '@vsa/usecase-kit/fault';
import type { DelegationId, Did } from '@vsa/usecase-kit/protocol';

/** The three subagents. `catalog-reader` reads the developer portal. Each of the other two is the specialist of one resource class, and it provisions the plans of that class only. The log names a run by its subagent. */
export const SUBAGENT_NAMES = ['catalog-reader', 'compute-provisioner', 'database-provisioner'] as const;
export type SubagentName = (typeof SUBAGENT_NAMES)[number];
/** The two specialists. */
export type SpecialistName = Exclude<SubagentName, 'catalog-reader'>;

/**
 * A subagent of this agent: its DID, the authentication key that signs its subject token, its delegation key (the delegate key of its sub-delegation, and the key of the DPoP proof of its token), and the
 * signer of that same delegation key.
 */
export interface Subagent {
  readonly did: Did;
  readonly authenticationKey: KeyInput;
  readonly delegationKey: KeyInput;
  readonly signer: TxSigner;
}

/** A delegation key of this agent that the service holds. A delegation names one of them as its delegate. */
export interface DelegationKey {
  /** The signer of the key. It signs the Delegate and the Undelegate of a sub-delegation, and its hash is the delegate key of the delegation of the hirer. */
  readonly signer: TxSigner;
  /** The address of the wallet of the key. The wallet pays the fees of the sub-delegation and gets its deposit back. */
  readonly walletAddress: string;
  /** The queue of the wallet: the one object that holds every transaction of this key, also those of the hires and of the janitor. */
  readonly queue: SerialQueue;
}

/** A left sub-delegation and the key that ends it: the hash of the delegation key of this agent, which signs the Undelegate. `LeftEntry` of the janitor folder of the kit has the same two members. */
export interface LeftEntry {
  readonly left: LeftSubDelegation;
  readonly signer_key_hash: string;
}

/**
 * The list of left sub-delegations, as far as a run uses it. `LeftStore` of the janitor folder of the kit has these three methods. `list` gives every entry. It rejects when the list cannot be read, and a run
 * that cannot read the list sends nothing. It rejects with `DamagedLeftEntriesError` of the janitor folder when a file of the list is damaged: the run then goes on with the entries that the error carries,
 * unless a damaged file has the name `<id>.json` of its own sub-delegation. `put` stores the entry before the Delegate is sent. `remove` of an id that is not there is not an error. The service gives the one
 * list to the runs and to the janitor.
 */
export interface LeftSink {
  list(): Promise<readonly LeftEntry[]>;
  put(entry: LeftEntry): Promise<void>;
  remove(id: DelegationId): Promise<void>;
}

/**
 * The sub-delegations that a run of this process still uses. The janitor skips an entry whose id is in the set, because a pass during the wait for 3 confirmations would end the sub-delegation of a job that
 * still runs. A run adds the id before it writes the entry, and it deletes the id after it updated the entry.
 */
export interface InFlight {
  add(id: DelegationId): void;
  delete(id: DelegationId): void;
}

/**
 * Everything that a run of a subagent reads or does outside its own code. Each failure of a port is a typed result of the run, and no port gets a retry.
 * - `subagents` holds the three subagents by name. Each has its own keys, its own sub-delegation and its own token.
 * - `subDelegation` is the chain, the clock, the delegation script and the bases of the mock service. The wallet queue and the hook before the send come from this folder.
 * - `tokens` is the client of the gateway, `calls` is the fetch and the bases of the mock service, and `clock` is the clock of the job.
 * - `leftSink` and `inFlight` are the list of left sub-delegations and the set of the ids that a run still uses.
 * - `fault` is the fault switch of the process. A run of a specialist reads `mode` one time. `pauseMs` is the wait of the fault `pause_before_provision`, and a clean run never reads it.
 * - `log` gets one line for each step of a run that a person must be able to follow. Each line names the subagent. A line has codes, times and references of the chain, and no key, token or part of a
 *   request. A function that throws changes no result.
 */
export interface SubagentsDeps {
  readonly subagents: Readonly<Record<SubagentName, Subagent>>;
  readonly subDelegation: Omit<SubDelegationDeps, 'walletQueue' | 'beforeSend'>;
  readonly tokens: TokenDeps;
  readonly calls: CallDeps;
  readonly clock: Clock;
  readonly leftSink: LeftSink;
  readonly inFlight: InFlight;
  readonly fault: FaultSwitch<'provisioning-agent'>;
  readonly pauseMs: number;
  readonly log: (line: string) => void;
}

/** The time and the caller of one run. `deadline` is a time of the clock of the deps in milliseconds. `signal` aborts when the caller hangs up. */
export interface SubagentRun {
  readonly deadline: number;
  readonly signal?: AbortSignal;
}
