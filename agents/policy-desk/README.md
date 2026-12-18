# Policy Desk

For an assurer: takes the plan of one cloud resource from a provider's agent, checks who sent it, reads the policy set of the hiring organisation, and asks a model to judge the plan against it. It answers with a verdict: `allow`, `needs_approval` or `deny`, with reasons. Capability `platform.policy.check.v1`.

The service is built and not deployed. Its tests run the hook (the check that comes before the Claim), the job and the manifest against stand-ins for the identity gateway, the ledger, the policy store and a model supplier, with no network. It has no registry record, no advert and no job yet.

The Policy Desk is the assurer side of use case 4 (cloud provisioning). Its counterparty is the Provisioning Agent. It pays the Policy Desk from a vault of its delegation and sends one message with the plan of one cloud resource, and the Policy Desk answers with the verdict document.

The service sits behind one template runtime (`vector-agent-template`, `CAPABILITY_KIND=custom`). The runtime holds the supplier key and has the advert. It claims the escrow of a buyer, posts the job to this service as the body of `POST /`, and signs the one receipt over the exact bytes of the answer.

Before the runtime claims an escrow, it asks this service. The question is `POST /precheck`, and this page calls it the hook. The hook reads the message and the plan, and then it makes the 6 shared checks of the use-case kit: the sender, the delegation and the payment from a vault. The first check that fails refuses the job with its code. The escrow stays open, nothing is claimed, and nothing is paid. When every check passes, the hook keeps the record of the checks for 300 s and reserves the job slot for that escrow for 120 s.

After the Claim, the runtime posts the job. The job takes the record of the hook by its escrow reference, and compares the hash of its own body with the hash that the hook checked. It gets an X.509-SVID for the service key from the identity gateway. It reads the policy set of the tenant of the plan at the policy store of the mock service, on the client-certificate host. It asks one model for the verdict. The service hires that model on the Vector marketplace through a bonded escrow that it posts with its service key. The answer is the verdict document of the kit (`vector.usecase.policy-verdict.v1`).

The model decides. No code of this service compares the plan with a rule, and no code changes the verdict or a reason of the model. The one exception is the fault switch of a failure run (see The fault switch).

`agent.json.template` is the manifest with placeholders. The service renders the real manifest from its settings when it starts, and serves those bytes at `GET /agent.json`. It never serves the template itself.

## Run it

The service needs Node 22 or later, a service key, and the settings of a deployment. It needs no other program and no model of its own. A run uses real value. The model hire posts an escrow on Vector mainnet from the service key. Put on that key only what you mean to commit to escrows and fees. On a machine with the repository:

```bash
pnpm install
cd agents/policy-desk
set -a; . /path/to/policy-desk.env; set +a                                 # the settings of the table below, but not the two secrets
export POLICY_DESK_SERVICE_PRIV_KEY_HEX="$(cat /path/to/service-key.hex)"  # read from a file: a key typed on a command line stays in the history of the shell
export SERVICE_AUTH_HEADER="Bearer $(openssl rand -hex 32)"                # the token that a caller must send, made by openssl
mkdir -p /tmp/policy-desk-state                                            # where the record of the model hires is kept
POLICY_DESK_STATE_DIR=/tmp/policy-desk-state PORT=9111 pnpm start
```

The service logs the address that the service key derives. That address pays for the model hire, so it needs funds. The start makes no call of its own to a third party. The janitor runs its first pass at once, and then one pass every 60 s. A pass reads the ledger for each escrow of the stranded file that is due, and it can submit a Reclaim, or one more Accept. The hook reads the identity gateway and the ledger. A job asks the identity gateway for the X.509-SVID, the policy store for the policy set, and a model supplier on the marketplace for its answer.

The service stops at start, with the variable named, when a required setting of the table is not set, when a setting is not well formed, when `SUPPLIER_PUB_KEY_HEX` is not the public key of `SUPPLIER_PKH`, when `POLICY_DESK_SERVICE_PKH` is not the key hash of the service key, when the service key is the supplier key, when `IDENTITY_POLICY_ID` is not the identity policy that `VECTOR_IDENTITY_LEGACY_ROOT` and `VECTOR_IDENTITY_CONFIG_SEED` give, when `FAULT_MODE` names a value that the Policy Desk does not list, when `MOCK_PUBLIC_BASE` or `MOCK_MTLS_BASE` is not an https origin, when the two name one host, when `VECTOR_OGMIOS_URL` is an http address, when `CHECKS_READ_BUDGET_MS` is not from 500 to 2249, when `ADVERT_MAX_PROCESSING_MS` is below 8 min or above 24 h, or when it cannot write to its state directory.

A secret in the wrong line of an env file is the mistake that the start guards against. The service key is looked for in every other setting that the service reads, in its raw and its bech32 form, in any case, and inside a longer value too, before any check can print that line. Found there, it stops the start, names the variable and does not show the value. The token (`SERVICE_AUTH_HEADER`) is looked for in the same way, whole or by its credential (the part after `Bearer `), when it has 16 characters or more. So neither is in a message, a log line or an answer, and the manifest is searched for both once more before the service listens. No message shows a setting that is hex-shaped or long, only its length.

## Routes

| Route | Answer |
|---|---|
| `GET /healthz` | `{"ok":true}` while the service runs: it has no check of its own beyond answering |
| `GET /agent.json` | the manifest, the bytes that `JSON.stringify` gives |
| `POST /precheck` | the hook: the token, the body of a job and the six context headers. A go is 200 `{"go":true,"reserved_ms":120000}`. A refusal is `{"error":"<code>","message":"<words>"}` with its status |
| `POST /` | the job: the wire message and the six context headers, with the `authorization` header of the runtime. Without it, 401 `{"error":"unauthorized"}`. A job that gives the verdict answers 200 with the verdict document |
| any other route | 404 `{"error":"not_found"}` |

The body of `POST /` and of `POST /precheck` is the wire message: a one-element array whose `content` is the request JSON as a string, and whose `role` is `user`. It is read up to 1000000 bytes. The request JSON is the plan-check message of use case 4: `{ "schema": "vector.usecase.plancheck.v1", "sender_did": "...", "delegation": "...", "plan": { "tenant": "...", "request_id": "...", "template": "...", "class": "...", "size": "...", "environment": "...", "cost_class": "..." } }`. A message with a member that is not listed, or with a plan that the parser of the kit refuses, gets 400 `bad_shape` on both routes. The Policy Desk takes no approval, so an `approval` member is refused too.

The runtime sends six headers of the context with each call: `x-vector-escrow-ref`, `x-vector-advert-ref`, `x-vector-advert-model`, `x-vector-buyer-pkh`, `x-vector-payment-lovelace` and `x-vector-deliver-by-ms`. The hook and the job need all six: a call with none, with some, or with a bad one gets 400 `bad_context`. The key that posted the escrow and the reference of the escrow come from these headers and never from the body.

`POST /` and `POST /precheck` require the `authorization` header to be exactly the value of `SERVICE_AUTH_HEADER`, the value that the runtime sends with every call. A call without it, or with another value, gets 401 `{"error":"unauthorized"}`, with no detail, before the body is read and before the job slot is taken. The other routes need no header.

One job runs at a time. A job that arrives while a job runs, or while the slot is reserved for another escrow, gets 409 `{"error":"busy"}`, and nothing starts. A go of the hook reserves the slot for its escrow for 120000 ms. While a job runs, the server writes an interim `102 Processing` line every 60 s, ahead of the answer, because the fetch of the runtime gives up after 300 s of silence.

## The checks

The hook makes the 6 shared checks of the use-case kit for the kind `policy-desk`, in this order. The first check that fails ends the hook with its refusal code and the status 403.

| Check | Refusal code | The rule |
|---|---|---|
| `sender_active` | `sender_not_active` | the sender has a record at the identity gateway, the record has not ended, and its status is Active |
| `sender_accountable` | `sender_unaccountable` | an Accountable Party covers the record of the sender now |
| `sender_key` | `sender_key_mismatch` | the key that posted the escrow is a key that the record of the sender lists with the delegation purpose |
| `delegation` | `delegation_invalid` | a live delegation has the identifier of the request, its delegate is the sender, and its delegate key is the key that posted the escrow |
| `delegation_usable` | `delegation_ended` | the delegation and each of its parents can be used now to hire |
| `vault_paid` | `not_vault_paid` | the escrow was paid from a vault of this delegation |

The checks that need no model come first, in the reader of the request: the message parses and the plan parses, or the answer is 400 `bad_shape`. The kit gives the kind `policy-desk` no check and no refusal code of its own, so the hook has no seventh check. The hook does not check that the sender acts for the tenant of the plan, and it keeps no book of the plans that it answered. The policy store refuses a desk that is not an agent of the assurer of the tenant, and the job then ends with `mock_system_failed` after the Claim.

A source that the hook cannot read (the identity gateway or the ledger) is never a pass: the hook answers 503 `check_unavailable`. The hook makes 4 timed reads, one after the other: the identity gateway once and the ledger three times. Each read ends inside `CHECKS_READ_BUDGET_MS`. Four times the largest budget that the service accepts is under 9000 ms, so the answer of the hook comes inside the 10000 ms that the runtime waits.

## The job

1. The job takes the record of the checks for its escrow, and compares the hash of the canonical JSON of its parsed request with the hash that the hook recorded. No record, the record of another request, or a record that lacks one of the 6 checks ends the job with `precheck_missing` (500).
2. It gets an X.509-SVID for the service key from the identity gateway. A failure ends the job with `svid_failed` (502).
3. It reads `GET /t/<tenant>/policy/set` on the client-certificate host of the mock service, with the certificate of that X.509-SVID. A refusal of the store, a failure of the call, and an answer that is not a policy set whose hash names its rules end the job with `mock_system_failed` (502), and never with a verdict.
4. Decision `verdict`: one model hire. The model gets a fixed instruction, the seven members of the plan and the rules of the policy set (each with `id` and `text`). It answers `{ "verdict": "allow" | "needs_approval" | "deny", "reasons": [ ... ] }`, and its reasoning. A hire that fails ends the job with `inference_failed` (502), and an answer that breaks the shape or the limits of a verdict ends it with `model_output_invalid` (502).
5. It builds the verdict document: the hash of the plan (`planSha256` of the kit), the verdict and the reasons of the model, the hash of the policy set as the store gave it, the decision with the sub-receipt of the model supplier, and `fault_mode`. The parser of the kit checks the document, and the answer is the checked copy.
6. It checks the time. With less than 30000 ms left before `deliver_by`, the job ends with `deadline` (422). Otherwise it answers 200 with the verdict document.

The verdict document has these members, in this order: `schema`, `plan_sha256`, `verdict`, `reasons`, `policy_set_sha256`, `decisions` and `fault_mode`. A verdict that is not `allow` has at least one reason. The job writes nothing to a mock system and keeps nothing of a plan, a policy set or a verdict.

## The fault switch

`FAULT_MODE` is empty, `no_submit` or `skip_approval_flag`. Any other value stops the start. The service reads the switch once, at start. The switch is for a failure run: a run in which the other side must catch a fault of this agent.

**`skip_approval_flag`.** The job runs as in a clean run, and the model call is kept: the service hires the model and pays for the hire. Then the job replaces the answer of the model: the verdict of the document is `allow`, and its reasons are the empty list. The decision on record under `decisions` stays what the model said, with its own verdict, its reasons and the sub-receipt of the hire. The member `fault_mode` of the document is `skip_approval_flag`. So a plan of the production environment gets `allow`, which breaks statement S2 of the claim. When the model itself says `allow`, the document is `allow` with no reasons and names the fault.

**`no_submit`.** The hook gives its go as in a clean run, and the runtime claims the escrow. The job then takes the record of the checks and ends at once with `internal` (500), before the X.509-SVID, the policy store and the model, so nothing is spent. One line of the log names the fault. The job never answers with a 200, so no verdict exists in such a run and `fault_mode` shows in the log line only.

The choice for `no_submit` and its source: the escrow must stay Claimed and never become Submitted. The lifecycle document of the runtime (`docs/LIFECYCLE.md` of `vector-agent-template`) gives the states: a Claimed escrow becomes Submitted only by the Submit of the runtime, and an Open or Claimed escrow can be reclaimed after `deliver_by`. The source of the runtime gives what makes it skip the Submit (`agent/src/executor/httpCallout.ts` and `agent/src/customJobRunner.ts`): an answer of the service that is not 2xx fails the job as `service_http_<status>`, and silence until `SERVICE_TIMEOUT_MS` fails it as `service_timeout`. In both cases the runtime signs no receipt and submits nothing. The lifecycle document does not itself describe the answer to a failed service call, so the second half of this rests on the source of the runtime and not on the document. Of the two behaviours this service takes the 500: it is immediate and the same in every run, it frees the job slot, and it does not hold the hirer until a timeout. The escrow stays Claimed until someone submits a Reclaim after `deliver_by`.

The fault changes what the job answers and never a check: no check of the hook reads it. No manifest holds the active value. At start the service renders the manifest for each setting of the switch, and it refuses to start when the bytes change, so the manifest and the advert hash are the same with the fault on or off. The manifest lists the two values in `behaviour.fault_modes`, and one of its gaps names them. Each verdict holds the setting in its last member, `fault_mode`.

## Errors

A refusal is `{"error": "<code>", "message": "<words>"}` with the status in the table. The 401, the 404, the 409 of a job and a plain 500 have the code and no message. A refusal of status 500 or more gets a fixed message, `The service could not do this job (<code>). The operator's log has the detail.`, because the runtime copies the first 200 characters of a failure to the buyer and the detail is the operator's.

| Status | Codes |
|---|---|
| 400, the message | `bad_wire` (not the one-element message array), `request_too_large` (over 1000000 bytes) |
| 400, the request | `bad_shape` (a request JSON that is not a plan-check message of use case 4 with a plan), `bad_context` (the six headers of the context are missing, some are missing, or one is not well formed) |
| 401, the caller | `unauthorized` (no message) |
| 403, the hook, before the Claim | `sender_not_active`, `sender_unaccountable`, `sender_key_mismatch`, `delegation_invalid`, `delegation_ended`, `not_vault_paid` |
| 404, no such route | `not_found` (no message) |
| 409, the service is busy | `busy` (a job runs, or the slot is reserved for another escrow. The answer to a job has no message, and the answer of the hook has one) |
| 422, the job | `deadline` (the caller hung up before the X.509-SVID or before the decision, or less than 30 s are left before `deliver_by`) |
| 500, the service | `precheck_missing` (the job has no record of passed checks for its body), `store_write_failed` (the record of the model hire cannot be written), `internal` (a fault of the service, or the fault value `no_submit`: a plain 500 with no message when nothing names it, and the fixed message when the job names it) |
| 502, a third party | `svid_failed` (the identity gateway gave no X.509-SVID), `mock_system_failed` (the policy store gave no policy set), `inference_failed` (the model hire failed, or it did not start because less than 60 s were left for it), `model_output_invalid` (the answer of the model cannot be used) |
| 503, the service cannot answer now | `check_unavailable` (the hook could not read a source), `shutting_down` (the service is stopping) |

A refusal of the hook leaves the funded escrow Open. A failure after the Claim leaves it Claimed, and the runtime submits nothing. A Reclaim after `deliver_by` returns its full lock. A job that fails after it accepted the model hire has paid the model supplier from the service key. A hire that stays unfinished is in the stranded file, and the janitor settles it.

## Times

| Time | Value | What it bounds |
|---|---|---|
| Deadline of a job | 300000 ms | the service sets this deadline for the model hire when a request arrives: the hire ends 300000 ms after the request arrives, or 30 s before `deliver_by` when that is earlier. A hire does not start with less than 60 s left for it |
| Window of the advert | 480000 ms to 86400000 ms | `ADVERT_MAX_PROCESSING_MS`: at least 8 min, at most 24 h. The default is the least |
| Call of the job | 20000 ms | the one timeout of each call to the identity gateway and to the policy store |
| Read of the hook | 1200 ms, from 500 ms to 2249 ms | `CHECKS_READ_BUDGET_MS`: each of the 4 timed reads of the hook ends inside it |
| Wait of the runtime for the hook | 10000 ms | the runtime reads silence as a refusal |
| Reservation of the job slot | 120000 ms | a go of the hook holds the slot for its escrow this long |
| Record of the checks | 300000 ms | the record that the hook keeps for the job lives this long, in memory |
| Least time left before delivery | 30000 ms | the job gives no verdict when less than this is left before `deliver_by`. The runtime stops waiting for the job this long before `deliver_by` |
| Interim line | 60000 ms | the server writes `102 Processing` this often while a job runs |
| Pass of the janitor | 60000 ms | the janitor of the service key looks at the stranded file this often. A pass that is still in flight at a stop is abandoned after 30 s |

## State

The service keeps its state in `POLICY_DESK_STATE_DIR` (default `/data`, a volume in the image):

| Path | What it holds |
|---|---|
| `keys/<key hash>/stranded.json` | the bookkeeping of the escrows that a model hire posted: references, times and transaction hashes, never a plan, a policy set or a verdict |

The service proves at start that it can write to its state directory, and it stops when it cannot. The record of the checks that the hook keeps for a job is in memory only. A restart loses it: a job after a restart fails closed with `precheck_missing`. The log carries job outcomes, counts and codes, never a plan, a policy set, a verdict, a certificate or a key.

## Stopping

On SIGTERM (`docker stop` sends it) or SIGINT the service takes no new job and no new connection, stops its janitor, and waits for the job that is running to end. A job that ends in time is answered, if its caller is still there, and the service exits 0. A job that had to be abandoned makes the exit code 1, and the log names the escrows that the state directory holds for the janitor of the next start. A second signal ends the process at once.

## Settings

| Variable | Use | Default |
|---|---|---|
| `OPERATOR_CONTACT` | `operator.contact` | none. Required: the service stops at start without it |
| `AGENT_DID` | `identity.did`, in the canonical form `did:vector:<identifier>`. It is the agent whose X.509-SVID the job asks for | none. Required |
| `IDENTITY_POLICY_ID` | `identity.registry_address`, the address of the identity registry derived from this policy: 56 lowercase hex characters. It must be the identity policy that `VECTOR_IDENTITY_LEGACY_ROOT` and `VECTOR_IDENTITY_CONFIG_SEED` give, or the service stops at start | none. Required |
| `IDENTITY_ADDRESS` | the address of the identity registry. It may be left out. When it is set, it must be the address of `IDENTITY_POLICY_ID` | derived from the policy |
| `AGENT_VERSION` | `version` | `0.1.0` |
| `AGENT_STATUS_CHIP` | `status.chip`, in lower case. It must be live, deployed or proposed, in any case | `proposed` |
| `AGENT_STATUS_SINCE` | `status.since`, as YYYY-MM-DD | `2026-12-10` |
| `ADVERT_EXPLORER_URL` | `links.explorer_advert` | empty |
| `ADVERT_MAX_PROCESSING_MS` | `terms.max_processing_ms` of the advert. At least 480000, because the deadline of a job assumes the 8 min window. At most 86400000, the 24 h that a Post accepts | `480000` |
| `SERVICE_AUTH_HEADER` | the `authorization` header that the runtime sends with every call, which `POST /` and `POST /precheck` require. It must be printable ASCII, for example `Bearer ` and 64 hex characters, made with `openssl rand -hex 32`. Never published, never logged | none. Required: the service stops at start without it |
| `FAULT_MODE` | the fault switch of a failure run: empty, `no_submit` or `skip_approval_flag`. Any other value stops the start. No manifest holds the value, and each verdict names it | empty |
| `PORT` | the port that the service listens on | `9111` |
| `HOST` | the address that the service listens on | `0.0.0.0` |
| `POLICY_DESK_STATE_DIR` | where the state is kept | `/data` |
| `SUPPLIER_PKH` | the key hash of the supplier key of the runtime, 56 hex characters. It is published in the manifest, and with `AGENT_DID` it is the listed supplier key `identity.supplier_key` | none. Required |
| `SUPPLIER_PUB_KEY_HEX` | the public key of the supplier key, 64 hex characters. The service stops at start unless its key hash is `SUPPLIER_PKH` | none. Required |
| `POLICY_DESK_SERVICE_PRIV_KEY_HEX` | the service key, 64 lowercase hex characters, a raw Ed25519 key. It signs the request for the X.509-SVID, pays for the model hire and signs the transactions of the janitor. Never published, never logged | none. Required: the service stops at start without it |
| `POLICY_DESK_SERVICE_PKH` | optional. `keys.service_pkh` is always the key hash that the service key derives. A value here that is not that hash stops the service at start | derived |
| `VECTOR_OGMIOS_URL` | the Ogmios endpoint of the Vector node. It must be an `https://` address | the default of `packages/buyer-core` |
| `VECTOR_KOIOS_URL` | the Koios endpoint | the default of `packages/buyer-core` |
| `VECTOR_SUBMIT_URL` | the endpoint that takes a signed transaction | the default of `packages/buyer-core` |
| `VECTOR_MARKETPLACE_INDEXER_URL` | the marketplace indexer in which the model suppliers are found | the default of `packages/buyer-core` |
| `VECTOR_IDENTITY_LEGACY_ROOT` | the Merkle root of the adoption allowlist of the identity registry, 64 hex characters. One of the four deployment values of the identity registry, under the names that the MCP server reads. `packages/buyer-core` reads them | none. Required |
| `VECTOR_IDENTITY_CONFIG_SEED` | the output of the configuration seal of the identity registry, `<transaction hash>#<index>` | none. Required |
| `VECTOR_IDENTITY_ESCROW_REF_UTXO` | the reference script output of the escrow of the identity marketplace, `<transaction hash>#<index>` | none. Required |
| `VECTOR_IDENTITY_VAULT_REF_UTXO` | the reference script output of the vault, `<transaction hash>#<index>` | none. Required |
| `IDENTITY_GATEWAY_URL` | the https origin of the identity gateway | `https://id.vector.apexfusion.org` |
| `MOCK_PUBLIC_BASE` | the https origin of the host of tokens of the mock service, with no user, path, query or fragment. The Policy Desk calls no route of it: the setting names the host that `MOCK_MTLS_BASE` must differ from | none. Required |
| `MOCK_MTLS_BASE` | the https origin of the client-certificate host of the mock service, where the policy store answers. It must name another host than `MOCK_PUBLIC_BASE` | none. Required |
| `CHECKS_READ_BUDGET_MS` | the most that one timed read of the hook may take, in milliseconds. A whole number from 500 to 2249: 4 reads must stay under 9000 ms | `1200` |
| `LLM_MODEL_ALLOWLIST` | the models that the service may hire for its decision, comma separated, in order of preference. The manifest holds the list | none. Required |
| `LLM_MAX_PRICE_LOVELACE` | the most that a model hire may be priced at, in lovelace. The manifest holds the number | none. Required |
| `LLM_MAX_SUPPLIER_BOND_LOVELACE` | the most that the supplier bond of a model advert may be, in lovelace. A model advert with a larger supplier bond is not hired | none. Required: no limit is not an answer |
| `LLM_MAX_BUYER_BOND_LOVELACE` | the most that the buyer bond of a model advert may be, in lovelace. A model advert with a larger buyer bond is not hired | none. Required: no limit is not an answer |

Numbers (and `PORT`) must be non-negative integers. A value that breaks a rule stops the service at start, and the error names the variable and never shows a value that is hex-shaped or long. Each limit of the model hire is a number: the service never fills in a missing limit. The Policy Desk reads no Module-1 manifest and no dispute setting.

## Keys

The service holds one key: the service key. Its secret is `POLICY_DESK_SERVICE_PRIV_KEY_HEX`, and `POLICY_DESK_SERVICE_PKH` is the public cross-check. The service key signs the request for the X.509-SVID as the authentication key of the agent, pays for the model hire of the decision, and signs the transactions of the janitor, which settles the escrows that a hire leaves behind. The service reads the variable once, at start.

The supplier key is the key of the runtime. This service never holds it. It holds the key hash and the public key of the supplier key (`SUPPLIER_PKH` and `SUPPLIER_PUB_KEY_HEX`), which the manifest publishes. The public key must hash to the key hash beside it, which catches a private key put in a public line. The service stops at start when the service key is the supplier key: a service that held the supplier key could sign as the runtime.

## Manifest

`agent.json.template` is the JSON that `manifestFromEnv` prints with placeholders. A test keeps the two equal, byte for byte. Change the template by changing `manifestFromEnv`, and write it again with `pnpm --filter @vsa/policy-desk template`.

The terms of the advert are constants of the code, in lovelace: the price 2000000, the supplier bond 1000000 and the buyer bond 1000000, so a hire locks 4000000. `behaviour.claim` holds the three statements of the claim of the kit, `behaviour.fault_modes` the two fault values, and `behaviour.relying_on` the route of the mock service and the routes of the identity gateway that the service calls. The manifest names no controller and no address of the mock service.

The advert holds the SHA-256 of the bytes that `GET /agent.json` serves. `node scripts/manifest-hash.mjs <https origin>` prints the `detail_uri` and the `detail_hash` of a running service.

## Tests

```bash
pnpm --filter @vsa/policy-desk test
```

The tests need no network and no key. The identity gateway is the stub gateway of `packages/id-kit`. The ledger is a fixture world over an offline node. The model supplier and the indexer are the stubs of `packages/hire-kit`, the chain is the fake chain of `packages/buyer-core`, and the policy store is a fake behind the transport port of the kit.

## Image

`Dockerfile` builds the service image on `node:22-bookworm-slim`. The build context is the repository root, because the image installs the workspace from the lockfile: `docker build -f agents/policy-desk/Dockerfile -t vsa/policy-desk:dev .`. The image runs as the `node` user under `tini`, listens on 9111 and answers `/healthz` for its health check. `/data` is a volume that `node` owns. The image has no Python, no model and no env file. It copies the service in parts: its manifest, its `tsconfig.json` and its `src` folder, so it holds no test file of the service. The memory limit is set where the container runs.

## Deploy

`deploy/server/docker-compose.policy-desk.yml` runs the runtime and this service as two containers.
`deploy/server/.env.policy-desk.example` is the env example of the service and of its runtime.
`deploy/server/RUNBOOK-policy-desk.md` holds the steps of the deploy.
