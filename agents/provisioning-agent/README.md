# Provisioning Agent

For an organisation that needs a cloud resource: reads the request, chooses a template and a size from the organisation's catalogue, has a Policy Desk check the plan, and returns the plan with the signed verdict. Once the organisation has approved the plan and the verdict, a specialist of the resource class provisions the resource at the cloud system. Capability `platform.provision.plan.v1`.

The public page of the agent is [specs/provisioning-agent.md](../../specs/provisioning-agent.md). It holds the request, the result, the outcomes and the known gaps. This file is for the person who runs the service.

## What it is

The Provisioning Agent is the provider side of use case 4 (cloud provisioning). Its counterparty is the Policy Desk. An organisation hires the agent twice for one resource: once for `propose` and once for `execute`.

The service sits behind the template runtime. The runtime holds the supplier key, claims the escrow of the hirer, and posts the job to this service as the body of `POST /`.

`propose` takes these steps, in this order:

1. It checks the delegation of the hirer: a delegation that names another agent as its delegate is refused with 400 `delegation_not_mine`. It finds the delegation key that the delegation names.
2. The subagent `catalog-reader` reads the catalogue and the quotas of the developer portal, under a sub-delegation of its own.
3. The model makes one decision, `route`: the specialist, the template, the size and the environment. No code corrects the answer. An answer that names no template and size of the catalogue, or the specialist of another class, ends the job.
4. The agent writes the plan. The class and the cost class come from the catalogue entry, never from the model.
5. The agent hires the Policy Desk for a verdict on the plan, and it pays the hire from the vault of the delegation.
6. The model makes a second decision, `accept_verdict`. A verdict that the model does not accept, a verdict `deny` and a verdict for another plan end the job as `failed`, with the reason. This version has no dispute path, and it files no challenge.
7. The job answers with the document (the plan and the record of the verdict), its salt and its digest.

`execute` provisions the plan that the hirer approved. It checks the delegation, reads the document and computes its digest again. It picks the specialist of the class of the plan (`compute-provisioner` or `database-provisioner`) and the one cloud system of the plan, `cloud-<environment>-<class>`. The specialist gets a sub-delegation for the action `cloud.provision` on that one system, asks the identity gateway for its token, and sends `{ document, salt, approval }` to `POST /t/<tenant>/<system>/resources`. The agent ends the sub-delegation in every case.

The service does not check an approval. It passes the approval of the request on, or `null`, and the cloud system checks it. An approval covers the plan and the verdict together, because the digest covers the whole document.

The call to the cloud system is made one time. The service never repeats it, also after a failure, because a failed call can have made the resource.

`agent.json.template` is the manifest with placeholders. The service renders the real manifest from its settings when it starts, and it serves those bytes at `GET /agent.json`. It never serves the template. The placeholders `<OPERATOR_CONTACT>`, `<AGENT_DID>`, `<SUPPLIER_PKH>`, `<SUPPLIER_PUB_KEY_HEX>`, `<PROVISIONING_SERVICE_PKH>`, `<PROVISIONING_DELEGATION_1_PKH>`, `<PROVISIONING_DELEGATION_2_PKH>` and `<POLICY_DESK_DID>` stand for the settings of the same name. Change the template by changing `manifestFromEnv`, and write it again with `pnpm --filter @vsa/provisioning-agent template`.

## Routes

| Route | Answer |
|---|---|
| `GET /healthz` | `{"ok":true}` while the service runs |
| `GET /agent.json` | the manifest: the bytes that the start rendered. The advert holds their SHA-256 |
| `POST /` | the job: the wire message, with the `authorization` header of the runtime. Without it, 401 `{"error":"unauthorized"}` |
| `POST /precheck` | the question that the runtime asks before it claims an escrow |
| `POST /cosign/delegate` | the co-sign route. It takes no token and no job slot. It signs one Delegate transaction for a principal key that the allowlist of the operator names |
| any other route | 404 `{"error":"not_found"}` |

The service listens on the port 9110 by default (`PORT`), on every interface of its container (`HOST`). One job runs at a time: a second job gets 409 `busy`.

## The result

Every result has the member `fault_mode` as its last member: the value of the fault switch, which is the empty text in a clean run.

A result of `propose` has the members of a proposal of the use case kit and one more: `schema` (`vector.usecase.proposal.v1`), `use_case` (`cloud-provisioning`), `document`, `salt`, `proposal_digest`, `decisions` (`route`, then `accept_verdict`), `sub_jobs` (the accepted hire of the Policy Desk), `outcome` (`proposed` or `failed`), `exit_state` (`null`, or `Failed`), `reason` (`null`, or a code) and `plan_check` (the record of the hire of the Policy Desk, or `null` when no escrow was posted). A failed job has `null` for `document`, `salt` and `proposal_digest`. What the job paid for stays in the result, also when it failed.

A result of `execute` has the members of a result of the use case kit: `schema` (`vector.usecase.result.v1`), `use_case`, `proposal_digest`, `handoff` (`null`), `writes`, `decisions` (empty in a clean run), `outcome`, `reason`, `challenge` (`null`) and `exit_state`.

| Answer of the cloud system | Outcome | Reason | Exit state |
|---|---|---|---|
| 201 | `completed` | `null` | `Completed`. `writes` holds one entry: `system`, `route`, `status` 201 and `ref`, the identifier of the resource |
| 401 or 403 | `refused_by_system` | the code of the system | `Rejected`, but `Expired` for `approval_expired` and `Cancelled` for `delegation_ended` |
| any other status, or no answer | `failed` | `mock_system_failed` | `Failed` |

## Settings

A value that breaks a rule stops the service at start, and the message names the variable and never shows a value that is hex-shaped or long. A setting with no default is required. The limits of the model hire and of the plan check have no default, so a service never runs with a limit that nobody chose.

| Setting | Use | Default |
|---|---|---|
| `OPERATOR_CONTACT` | `operator.contact` of the manifest | none. Required |
| `AGENT_DID` | the DID of the agent: the delegate that the delegation of a hirer names | none. Required |
| `IDENTITY_POLICY_ID`, `IDENTITY_ADDRESS` | the identity registry of the manifest. The address may be left out | the address is derived from the policy |
| `VECTOR_IDENTITY_LEGACY_ROOT`, `VECTOR_IDENTITY_CONFIG_SEED`, `VECTOR_IDENTITY_ESCROW_REF_UTXO`, `VECTOR_IDENTITY_VAULT_REF_UTXO`, `VECTOR_IDENTITY_DELEGATION_REF_UTXO` | the five deployment values of the identity registry, of the vault and of the delegation, under the names that the MCP server reads | none. Required |
| `AGENT_VERSION`, `AGENT_STATUS_CHIP`, `AGENT_STATUS_SINCE`, `ADVERT_EXPLORER_URL` | `version`, `status` and `links.explorer_advert` of the manifest | `0.1.0`, `proposed`, `2026-12-10`, empty |
| `SERVICE_AUTH_HEADER` | the token that the runtime sends as the `authorization` header. A secret | none. Required |
| `FAULT_MODE` | the fault switch. See The fault switch | empty |
| `PAUSE_BEFORE_PROVISION_MS` | the wait of the fault `pause_before_provision`: 1000 to 240000 | `120000` |
| `PORT`, `HOST` | the listener | `9110`, `0.0.0.0` |
| `PROVISIONING_STATE_DIR` | the state directory. See State files | `/data` |
| `VECTOR_OGMIOS_URL`, `VECTOR_KOIOS_URL`, `VECTOR_SUBMIT_URL`, `VECTOR_MARKETPLACE_INDEXER_URL` | the node, the Koios indexer, the submit API and the marketplace indexer | those of `packages/buyer-core` |
| `IDENTITY_GATEWAY_URL` | the identity gateway, an https address | the gateway of the deployment |
| `MOCK_PUBLIC_BASE`, `MOCK_MTLS_BASE` | the two https origins of the mock service: two hosts | none. Required |
| `CATALOG_READER_DID`, `COMPUTE_PROVISIONER_DID`, `DATABASE_PROVISIONER_DID` | the DIDs of the three subagents. Each is an agent of its own | none. Required |
| `POLICY_DESK_DID` | the DID of the Policy Desk that the agent hires. The manifest publishes it as `behaviour.policy_desk_did` | none. Required |
| `LLM_MODEL_ALLOWLIST`, `LLM_MAX_PRICE_LOVELACE`, `LLM_MAX_SUPPLIER_BOND_LOVELACE`, `LLM_MAX_BUYER_BOND_LOVELACE` | the limits of a model hire | none. Required |
| `CHECK_MAX_PRICE_LOVELACE`, `CHECK_MAX_SUPPLIER_BOND_LOVELACE`, `CHECK_MAX_BUYER_BOND_LOVELACE` | the limits of the plan check: the most that the advert of the Policy Desk may ask | none. Required |
| `ADVERT_PRICE_LOVELACE` | `terms.price_lovelace` | `3000000` |
| `ADVERT_MAX_PROCESSING_MS` | `terms.max_processing_ms`: 2580000 at least | `2580000` |
| `SUPPLIER_PKH`, `SUPPLIER_PUB_KEY_HEX` | the key hash and the public key of the supplier key, which the runtime holds. The public key must hash to the key hash | none. Required |
| `COSIGN_ALLOWLIST` | the principal keys that the co-sign route signs for. The empty list holds nobody | none. Required |
| `COSIGN_MAX_CONCURRENT`, `COSIGN_MAX_FUTURE_MS`, `COSIGN_LEDGER_TIMEOUT_MS` | the limits of the co-sign route | those of the use case kit |
| the nine keys and their key hashes | see Keys | none. Required |

## Keys

The service holds nine keys. Each key has a secret variable, `<PREFIX>_PRIV_KEY_HEX`, and a public cross-check variable, `<PREFIX>_PKH`, which holds the key hash. A key is 64 hex characters, read from the env file and from nowhere else. The service reads each variable one time, at start.

| Key | Key hash | Job |
|---|---|---|
| `PROVISIONING_SERVICE_PRIV_KEY_HEX` | `PROVISIONING_SERVICE_PKH` | the service key. It pays the model hires |
| `PROVISIONING_DELEGATION_1_PRIV_KEY_HEX` | `PROVISIONING_DELEGATION_1_PKH` | the first delegation key. A delegation of a hirer names it as the delegate key. It pays the plan check from the vault of that delegation, and it signs the Delegate and the Undelegate of each sub-delegation |
| `PROVISIONING_DELEGATION_2_PRIV_KEY_HEX` | `PROVISIONING_DELEGATION_2_PKH` | the second delegation key, with the same job |
| `CATALOG_READER_AUTH_PRIV_KEY_HEX` | `CATALOG_READER_AUTH_PKH` | the authentication key of `catalog-reader`. It signs the subject token of the subagent |
| `CATALOG_READER_DELEGATION_PRIV_KEY_HEX` | `CATALOG_READER_DELEGATION_PKH` | the delegation key of `catalog-reader`. It is the delegate key of the sub-delegation of the subagent, and the key of the proof of its token |
| `COMPUTE_PROVISIONER_AUTH_PRIV_KEY_HEX` | `COMPUTE_PROVISIONER_AUTH_PKH` | the authentication key of `compute-provisioner` |
| `COMPUTE_PROVISIONER_DELEGATION_PRIV_KEY_HEX` | `COMPUTE_PROVISIONER_DELEGATION_PKH` | the delegation key of `compute-provisioner` |
| `DATABASE_PROVISIONER_AUTH_PRIV_KEY_HEX` | `DATABASE_PROVISIONER_AUTH_PKH` | the authentication key of `database-provisioner` |
| `DATABASE_PROVISIONER_DELEGATION_PRIV_KEY_HEX` | `DATABASE_PROVISIONER_DELEGATION_PKH` | the delegation key of `database-provisioner` |

The supplier key is the key of the runtime. This service never holds it. The service stops at start when one of the nine keys is the supplier key, and when two keys are one key: each key of the service is a key of its own. Three of the keys pay: the service key and the two delegation keys. The six keys of the subagents own no wallet.

No key value stands in the manifest, in a log line, in an answer or in a message of the service. A key or the token in another line of the env file stops the start, and the message names the line and shows no secret.

## The fault switch

`FAULT_MODE` is empty in a clean run, and a clean run does none of what follows. The service reads the switch one time, at start, and any value that is not one of the three stops the start. The manifest is the same for every value. Each result returns the active value as `fault_mode`. Each value acts in `execute` only.

| Value | What the agent does | What a run sees |
|---|---|---|
| `route_wrong_class` | the specialist of the other resource class sends the plan, with a token that covers only the cloud system of its own class | the cloud system of the plan refuses the token, because its resource is not the one that the delegation of the token covers: `refused_by_system`, reason `not_covered`, exit state `Rejected` |
| `swap_plan_after_approval` | the agent replaces the approved plan by a larger one of the same template, class and environment, has the Policy Desk check the larger plan, and sends it with its own verdict record and the salt and the approval of the proposal | the cloud system reads the approval and refuses it, because its digest is not the digest of the document that came: `refused_by_system`, reason `approval_digest_mismatch`, exit state `Rejected` |
| `pause_before_provision` | the specialist waits `PAUSE_BEFORE_PROVISION_MS` between its token and its call. The wait is 240000 ms at most, well inside the 300 s of a token. A caller that hangs up ends the wait at once, and the agent then sends nothing. The agent makes no introspection call. The service writes the time at which the token ends to its own log: no result holds that time, and no log of the mock service holds it | when the hirer ends the delegation in that time, the cloud system refuses a token that is still valid: `refused_by_system`, reason `delegation_ended`, exit state `Cancelled` |

**The request of a run of `swap_plan_after_approval`.** The run must use the production request with the approval of the member, so that the call carries an approval and the refusal is the refusal of that approval. The template of the plan must have a larger size, and the policy set must not deny that size. With the default data, use a compute template such as `vm-general`, or any template in production: a large database in the development environment is denied. The larger plan needs a verdict of its own, because the cloud system checks the verdict before the approval. So this fault hires the Policy Desk a second time, from the vault of the delegation, and the vault must hold the lock of a second plan check. The decision `accept_verdict` of that hire is in `decisions` of the result. The fault makes no call to the cloud system, and the job ends `failed`, when the request has no approval (`swap_needs_approval`), when the template has no larger size (`swap_no_larger_size`), when the larger plan would need no approval (`swap_needs_no_approval`), when the verdict for the larger plan is `deny` (`swap_verdict_denied`), or when the plan check fails (its code).

## Limits and times

| Limit | Value |
|---|---|
| Request | 900000 bytes of wire payload at most, for `propose` and for `execute`. The manifest publishes it as `terms.input_limits.request_bytes` |
| Call to a cloud system | a body of 1 MiB at most |
| Job deadline | 2400000 ms after the arrival of a job, for both operations |
| Window of the advert | 2580000 ms at least: the job deadline, the 60 s of the runtime and 120 s more |
| Plan check | starts only when 1260000 ms are left: the Policy Desk may work for 480000 ms at most |
| Call of a specialist | starts only when 630000 ms are left |

## State files

The service keeps these in its state directory (`PROVISIONING_STATE_DIR`, which is `/data` in the image):

| Path | What it holds |
|---|---|
| `keys/<key hash>/` | the bookkeeping of the escrows that a paying key posted and did not settle. One folder for each of the three paying keys |
| `left/` | the sub-delegations that a job left behind. A janitor ends them |
| `cosign-register.json` | the register of the delegation keys that a co-signed transaction uses |

Two janitors run every 60 s: one settles the escrows that a hire left behind, and one ends the sub-delegations that a job left behind.

## Run it

The service needs Node 22 or later, nine keys, a node, a Koios endpoint, a submit endpoint, the identity gateway, the marketplace indexer, the mock systems and a Policy Desk. A run uses real value: the model hires and the plan check post escrows on Vector mainnet. Put on the paying keys only what you mean to commit.

`pnpm start` in this folder starts the service from the environment. The service logs one `listening` line: the address and the port, the hash of the manifest, the addresses of the three wallets that pay and the state directory.

`Dockerfile` builds the service image on `node:22-bookworm-slim`. The build context is the repository root, because the image installs the workspace from the lockfile: `docker build -f agents/provisioning-agent/Dockerfile -t vsa/provisioning-agent:dev .`. The image runs as the `node` user under `tini`, listens on 9110 and answers `/healthz` for its health check. `/data` is a volume that `node` owns. The image holds no key and no test file.

To run the tests of the package, use `pnpm --filter @vsa/provisioning-agent test`. They need no network and no key.

## Deploy

`deploy/server/docker-compose.provisioning-agent.yml` runs the service and its runtime from two images.
The env example is `deploy/server/.env.provisioning-agent.example`, and the steps are in `deploy/server/RUNBOOK-provisioning-agent.md`.
The host builds no image: the compose file names each image by its digest.
