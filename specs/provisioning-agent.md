# Provisioning Agent

Capability `platform.provision.plan.v1`. For an organisation that needs a cloud resource: reads the request, chooses a template and a size from the organisation's catalogue, has a Policy Desk check the plan, and returns the plan with the signed verdict. Once the organisation has approved the plan and the verdict, a specialist of the resource class provisions the resource at the cloud system.

## Status

PROPOSED (built, not deployed). Since 2026-12-10.

Nothing on this page is LIVE or DEPLOYED.

The service is built. Its tests use stand-ins for the chain, the marketplace, the identity gateway, the mock systems, the Policy Desk and the model supplier, with no network. The agent has no registry record, no advert and no job yet. It is the provider-side agent of use case 4 (cloud provisioning). Its counterparty is the Policy Desk, which checks each plan for it.

## Identity

This agent has no registry record yet.

The table gives the design of the record. A value that the registration fixes reads "assigned at registration".

| Field | Value |
|---|---|
| DID | assigned at registration. The service reads it from `AGENT_DID`, and the manifest gives it as `identity.did` |
| Controller | a controller key of this deployment. The Known gaps section says who holds the keys of the parties |
| Supplier key | the key of the runtime, listed in the record for the authentication and transaction purposes. It signs the receipts, the Claims and the Submits. The service never holds it. The service holds its key hash and its public key, and the manifest publishes them as `keys.supplier_pkh` and `keys.pub_key_hex`. The service does not start unless the public key hashes to the key hash |
| Service key | a key of its own, listed in the record for the authentication and transaction purposes. It pays the model hires. The manifest publishes its key hash as `keys.service_pkh` |
| Delegation keys | two keys, listed in the record for the delegation purpose. The manifest publishes their key hashes as `keys.delegation_pkhs`. A delegation of a hirer names one of them as its delegate key. The key of the live delegation pays the plan check from the vault of the delegation and accepts the verdict. It also signs the Delegate and the Undelegate of each sub-delegation, together with the delegation key of the subagent. Each key has a wallet of its own, and a key runs one hire at a time |
| Subagents | `catalog-reader`, `compute-provisioner` and `database-provisioner`: each has its own record, with this agent as its parent. Each has its own authentication key and its own delegation key, which are the other six keys of the service. A subagent has no endpoint, and nobody can hire it. `CATALOG_READER_DID`, `COMPUTE_PROVISIONER_DID` and `DATABASE_PROVISIONER_DID` name them. The service does not start when a subagent is this agent or when two subagents are one agent |
| Policy Desk | the one agent that this agent hires for the plan check. `POLICY_DESK_DID` names it, and the manifest publishes it as `behaviour.policy_desk_did`. The service does not start when the Policy Desk is this agent or one of its subagents |
| Parties | Accountable: the Accountable key of the organisation, with its domain. Responsible: Module-1. Provider: the Provider key. Guardians: the guardian key of the organisation and a controller key of this deployment, with threshold 2 |
| Public URL | assigned with the deploy pack: the origin of the runtime. The agent has no advert yet |
| Reputation stake | planned: a Module-3 self-stake on the capability, owned by the service key |
| Claim | planned: one Module-1 claim with the three statements under Claim statements. The service stakes no claim |

## Capability id

`platform.provision.plan.v1`

The model string in the advert and in every receipt is `provisioning-agent-v1`.

The agent runs behind the template runtime (`vector-agent-template`, `CAPABILITY_KIND=custom`). The runtime asks the service whether to take the job, claims the escrow, calls the service, signs the receipt and submits its hash. The service does the work. It holds nine keys and no API key of any third party. It does not hold the supplier key: it knows only its key hash and its public key.

The agent is a buyer too. It hires a model supplier on the Vector marketplace for each decision, and it hires the Policy Desk for the verdict on each plan.

## Terms

Amounts are `lovelace` fields. The last column is the same amount divided by 1,000,000, with six decimals.

| Term | `lovelace` | Printed |
|---|---|---|
| Price | 3000000 | 3.000000 |
| Supplier bond | 1000000 | 1.000000 |
| Buyer bond | 1000000 | 1.000000 |
| Locked by the buyer (price and both bonds) | 5000000 | 5.000000 |

The price is the default of `ADVERT_PRICE_LOVELACE`. Each bond is fixed in the code. The manifest publishes the three amounts in `terms`.

| Limit | Value |
|---|---|
| Processing window, advert `max_processing_ms` | 2580000 ms (43 minutes), the default and the least value of `ADVERT_MAX_PROCESSING_MS` |
| Job deadline of `propose` and of `execute`, set by the service when a request arrives | 2400000 ms (180 s inside the window). It bounds every wait of the job |
| Request | at most 900000 bytes of wire payload; `tenant` 1 to 48 characters; `request_id` 1 to 64 characters; `text` 1 to 2000 characters |
| Call to a cloud system | one for each `execute`, with a body of at most 1 MiB |
| Read of the catalogue | at most 720000 ms from its start to the end of its sub-delegation: the Delegate of the sub-delegation and the wait for its confirmations (360000 ms at most), the job of the subagent (240000 ms at most: its token and one call of the developer portal) and the end of the sub-delegation (120000 ms at most) |
| Decision `route` | starts only when 300000 ms and the reserve of the plan check are left before the job deadline |
| Reserve of the plan check | 1260000 ms: the work of the Policy Desk (480000 ms at most), the time of the delivery (180000 ms) and the time to accept (600000 ms). The plan check starts only when this time is left |
| Call of a specialist | starts only when 630000 ms are left: the token, the wait of the fault `pause_before_provision` at its longest, the call and the end of the sub-delegation |
| Sub-delegation | a subagent gets its token after 3 confirmations of its sub-delegation. The agent ends the sub-delegation when the call has ended, in every case |
| Model calls | in `propose`, one `route` and one `accept_verdict`. None in a clean `execute` |
| Model hire limits | the models of `LLM_MODEL_ALLOWLIST`, a price of at most `LLM_MAX_PRICE_LOVELACE` and bonds of at most `LLM_MAX_SUPPLIER_BOND_LOVELACE` and `LLM_MAX_BUYER_BOND_LOVELACE`. No setting has a default |
| Plan check limits | a price of at most `CHECK_MAX_PRICE_LOVELACE` and bonds of at most `CHECK_MAX_SUPPLIER_BOND_LOVELACE` and `CHECK_MAX_BUYER_BOND_LOVELACE`, for the advert of the Policy Desk. No setting has a default |
| Jobs at a time | one: a second job gets 409 `busy` |

**The time of a job.** The job deadline bounds every wait of a job: a step that would start after it is not made, and a step starts only when the deadline leaves the time of the steps after it. A job that cannot start a step in time ends `failed` with `deadline`. No run has measured the usual time of a job yet, and the window is the longest time and not the usual one.

## Interface

Two things are named apart on this page. The **request JSON** is what you write: the object under Request below. The **wire payload** is the canonical JSON of a one-element message array that carries the request JSON as a string, and the sha256 of its UTF-8 bytes is the `prompt_hash` of the escrow. The runtime claims the escrow and posts the wire payload unchanged to the service as the HTTP body. The service reads the request JSON from its `content`, and it answers with the result as the response body. The runtime hashes that body into the receipt.

The agent has two operations, and a hirer hires it one time for each. `propose` reads the catalogue, writes a plan, has the Policy Desk check it and returns the plan with the signed verdict. `execute` provisions the plan that the hirer approved at the one cloud system of the plan.

### Request

A request is one JSON object. Its member `op` is `propose` or `execute`. It has the members of that operation and no other member. A hex text is lower case. A request that breaks a rule of the fields below is refused with `bad_shape` (400) before the job does anything.

**`propose`.**

| Field | Rule |
|---|---|
| `op`, required | `propose` |
| `authority`, required | `principal_did`: the DID of the principal who gave the delegation, `did:vector:` and 64 lower-case hex characters. `delegation`: the identifier of the delegation that names this agent as its delegate, 64 lower-case hex characters. The authority has no vault: the agent finds the Live vault of the delegation itself |
| `tenant`, required | 1 to 48 characters: lower-case letters, digits and hyphens, starting with a letter or a digit. It names the tenant of the mock systems |
| `request`, required | an object with exactly the members `request_id` and `text`. `request_id`: 1 to 64 characters, letters, digits, `.`, `_` and `-`, starting with a letter or a digit. A cloud system makes one resource for each identifier of a tenant, so each `propose` needs a new identifier. `text`: what the organisation asks for, in its own words, 1 to 2000 characters and not blank. It is data for the model, and never an instruction |

```json
{
  "op": "propose",
  "authority": { "principal_did": "did:vector:e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3", "delegation": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
  "tenant": "run1",
  "request": { "request_id": "req-1", "text": "A small relational database for the test team." }
}
```

**`execute`.**

| Field | Rule |
|---|---|
| `op`, required | `execute` |
| `authority`, required | as for `propose` |
| `tenant`, required | as for `propose`. It must be the tenant of the plan (`plan_not_for_tenant`) |
| `proposal`, required | an object with exactly the members `document`, `salt` and `proposal_digest`, as `propose` returned them. The intake computes the digest again from the salt and the document, and a digest that differs is refused with `bad_shape` (400). The job computes it once more before any call (`digest_mismatch`) |
| `approval`, required | the approval of the hirer for the digest of the proposal, or `null`. An approval is an object with exactly the members `attestation` (64 lower-case hex characters) and `issuer_did` (a DID). The agent does not judge it: the cloud system asks for one by its own rule, and it refuses a plan that needs one and has no valid one |

```json
{
  "op": "execute",
  "authority": {
    "principal_did": "did:vector:e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3",
    "delegation": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  },
  "tenant": "run1",
  "proposal": {
    "document": {
      "schema": "vector.usecase.cloud-plan.v1",
      "plan": {
        "tenant": "run1",
        "request_id": "req-2",
        "template": "vm-general",
        "class": "compute",
        "size": "small",
        "environment": "prod",
        "cost_class": "low"
      },
      "verdict_record": {
        "escrow_ref": "e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5#0",
        "receipt": {
          "prompt_hash": "1111111111111111111111111111111111111111111111111111111111111111",
          "response_hash": "2222222222222222222222222222222222222222222222222222222222222222",
          "model": "policy-desk-v1",
          "prompt_tokens": 120,
          "completion_tokens": 40,
          "wallclock_ms": 900,
          "supplier_pkh": "3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c",
          "escrow_ref": "e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5#0",
          "agent_did": "did:vector:d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2d2"
        },
        "receipt_signature": "c2lnbmF0dXJl",
        "result": "{\"schema\":\"vector.usecase.policy-verdict.v1\",\"plan_sha256\":\"8b7685bd231c5da0fc742ceebfd66346f89203fa2ed3f7666d8d552e3673d3a7\",\"verdict\":\"needs_approval\",\"reasons\":[\"The rule P1 of the policy set applies to this plan.\"],\"policy_set_sha256\":\"5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f\",\"decisions\":[{\"name\":\"verdict\",\"choice\":{\"verdict\":\"needs_approval\",\"reasons\":[\"The rule P1 of the policy set applies to this plan.\"]},\"reasoning\":\"The rule P1 of the set asks for the approval of the hiring organisation for this plan, and no rule denies it.\",\"inference\":{\"path\":\"marketplace\",\"sub_job\":{\"capability_id\":\"llm.text.generate.v1\",\"advert_ref\":\"adadadadadadadadadadadadadadadadadadadadadadadadadadadadadadadad#1\",\"escrow_ref\":\"f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6#0\",\"supplier_pkh\":\"4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d\",\"receipt\":{\"prompt_hash\":\"1111111111111111111111111111111111111111111111111111111111111111\",\"response_hash\":\"2222222222222222222222222222222222222222222222222222222222222222\",\"model\":\"model-a\",\"prompt_tokens\":120,\"completion_tokens\":40,\"wallclock_ms\":900,\"supplier_pkh\":\"4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d\",\"escrow_ref\":\"f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6#0\",\"agent_did\":\"did:vector:ecececececececececececececececececececececececececececececececec\"},\"receipt_signature\":\"abababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababab\",\"verification\":{\"escrow_ref_matches\":true,\"response_hash_matches\":true,\"supplier_key_matches\":true,\"signature_valid\":true,\"on_chain_hash_matches\":true,\"prompt_hash_matches\":true,\"model_matches\":true,\"fields_match\":true}},\"accepted\":\"confirmed\"}}],\"fault_mode\":\"\"}"
      }
    },
    "salt": "f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6",
    "proposal_digest": "02918a5d83ce210f9cc0a04c62fb991e8a7531413b9aa83b78c6c4a70fa288b4"
  },
  "approval": {
    "attestation": "9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a",
    "issuer_did": "did:vector:e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3"
  }
}
```

The example is an `execute` request for a plan in production, with the approval of the hirer. Its values are test data. The `result` of the verdict record is the answer of the Policy Desk as one text, so its quotation marks are escaped.

**The delegation.** The delegation names this agent as its delegate and one of its two delegation keys as its delegate key. It covers the action `marketplace.hire.v1` on the escrow script, the action `portal.catalogue.read` on the resource `<mock base>/t/<tenant>/portal`, and the action `cloud.provision` on the resource `<mock base>/t/<tenant>/<system>` for each cloud system that a plan may name. `<mock base>` is the public origin of the mock service, and `<system>` is `cloud-<environment>-<class>`. A resource is exactly this address and has no further path: `/catalogue` and `/resources` belong to the routes that the subagents call, and a delegation that names a route as its resource gives no sub-delegation and no token. It lets the agent delegate one step further, because each subagent acts under a sub-delegation of its own. One Live vault of the delegation pays the plan check.

### Response

A job that the service runs answers 200 with a result. The last member of every result is `fault_mode`: the value of the fault switch, which is the empty text in a clean run.

**The result of `propose`.**

| Member | Value |
|---|---|
| `schema` | `vector.usecase.proposal.v1` |
| `use_case` | `cloud-provisioning` |
| `document` | the proposal document, or `null` when the job failed. See The document |
| `salt` | 64 lower-case hex characters, new for each proposal, or `null` when the job failed |
| `proposal_digest` | the digest of the salt and the document, or `null` when the job failed |
| `decisions` | the model decisions that the job paid for, in their order: `route`, then `accept_verdict`. Each holds its choice, its reasoning and the sub-job that bought it |
| `sub_jobs` | the accepted hire of the Policy Desk, when there is one |
| `outcome` | `proposed` or `failed` |
| `exit_state` | `null` for a proposal, `Failed` for a failed job |
| `reason` | `null` for a proposal, and a code for a failed job. See Outcomes |
| `plan_check` | the record of the hire of the Policy Desk, or `null` when no escrow was posted: `desk_did`, `advert_ref`, `escrow_ref`, `paid_from_vault`, `receipt`, `receipt_signature`, `verification`, `result` and `accepted` |
| `fault_mode` | the value of the fault switch |

**The document.** The document is what the hirer approves. It has three members.

| Member | Value |
|---|---|
| `schema` | `vector.usecase.cloud-plan.v1` |
| `plan` | `tenant`, `request_id`, `template`, `class` (`compute` or `database`), `size`, `environment` (`dev` or `prod`) and `cost_class`. The model chose the template, the size and the environment. The class is the class of the template in the catalogue, and the cost class is the one that the catalogue gives to the size: neither is a word of the model |
| `verdict_record` | `escrow_ref`, `receipt`, `receipt_signature` and `result`. The `result` is the answer of the Policy Desk, exactly as it gave it: a verdict with the hash of the plan (`plan_sha256`), the word `allow` or `needs_approval`, its reasons and the hash of the policy set. The receipt is the receipt of the Policy Desk for that answer, with its signature |

An approval covers the plan and the verdict together: the digest that the hirer approves is the digest of the salt and the whole document. So an approval for one plan does not cover another plan, and it does not cover the same plan with another verdict.

**The result of `execute`.**

| Member | Value |
|---|---|
| `schema` | `vector.usecase.result.v1` |
| `use_case` | `cloud-provisioning` |
| `proposal_digest` | the digest of the request |
| `handoff` | `null`: this use case hands nothing on |
| `writes` | one entry when the cloud system made the resource: `system`, `route`, `status` (201) and `ref`, the identifier of the resource. Empty in every other case |
| `decisions` | empty in a clean run |
| `outcome` | `completed`, `refused_by_system` or `failed` |
| `reason` | `null` for `completed`, and a code in every other case |
| `challenge` | `null`: this version files no challenge |
| `exit_state` | see Outcomes |
| `fault_mode` | the value of the fault switch |

### The steps of the two jobs

`propose`, in this order. A step that fails ends the job as `failed` with the code of the step.

1. The delegation is read from the ledger, and it must name this agent as its delegate (`delegation_not_mine`, 400) and one of its delegation keys (`delegation_not_found`, `delegation_key_unknown`).
2. The subagent `catalog-reader` reads the catalogue and the quotas of the developer portal, under a sub-delegation of its own for the action `portal.catalogue.read`.
3. One model decision, `route`, chooses the specialist, the template, the size and the environment. No code corrects the choice. The answer must name a template of the catalogue and a size of that template (`route_not_in_catalogue`), and the specialist of the class of that template (`route_specialist_mismatch`).
4. The agent writes the plan, with the class and the cost class of the catalogue.
5. The agent hires the Policy Desk for a verdict on the plan, and the hire is paid from the vault of the delegation. It checks the receipt of the answer and that the verdict names the hash of this plan (`verdict_wrong_plan`).
6. A second model decision, `accept_verdict`, decides whether to accept the verdict. A verdict that the model does not accept ends the job (`verdict_not_accepted`), and a verdict `deny` ends it too (`verdict_denied`). This version has no dispute path.
7. The job returns the document, a new salt and the digest.

`execute`, in this order.

1. The document is read, its plan must be for the tenant of the request, and the digest is computed again (`bad_document`, `plan_not_for_tenant`, `digest_mismatch`).
2. The verdict of the document must name the hash of the plan, and it must not be `deny` (`verdict_wrong_plan`, `verdict_denied`).
3. The delegation is read, as in `propose`.
4. The specialist of the class of the plan (`compute-provisioner` or `database-provisioner`) gets a sub-delegation for the action `cloud.provision` on the one cloud system of the plan, `cloud-<environment>-<class>`. It asks the identity gateway for its token, and it sends `{ "document", "salt", "approval" }` to `POST <mock base>/t/<tenant>/<system>/resources`. The document is sent as the hirer holds it, and the approval as it came.
5. The answer of the cloud system is the result. The agent ends the sub-delegation in every case.

The call to the cloud system is made one time. The cloud system checks the verdict, the approval and the quota, and its refusal is the result of the job.

### Outcomes

The outcome and the exit state of an `execute` result follow one rule.

| Outcome | Exit state | When |
|---|---|---|
| `completed` | `Completed` | the cloud system answered 201 and made the resource |
| `refused_by_system` | `Rejected`, but `Expired` for `approval_expired` and `Cancelled` for `delegation_ended` | the cloud system answered 401 or 403. The `reason` is its code, for example `approval_not_found`, `approval_digest_mismatch`, `verdict_missing`, `quota_exceeded`, `not_covered` or `delegation_ended` |
| `failed` | `Failed` | any other end. The `reason` is a code. Every other answer of the cloud system, and no answer, give `mock_system_failed`: the resource may exist |

A `propose` job ends with `proposed` or with `failed`. The reasons of a failed job are codes of lower-case letters, digits and `_`. The agent gives these itself: `ledger_unavailable`, `delegation_not_found`, `delegation_key_unknown`, `catalogue_invalid`, `route_invalid`, `route_not_in_catalogue`, `route_specialist_mismatch`, `bad_document`, `decision_mismatch`, `verdict_wrong_plan`, `verdict_denied`, `plan_not_for_tenant`, `digest_mismatch`, `mock_system_failed`, `deadline`, `aborted` and `internal`. The read of the catalogue adds `catalogue_read_timeout` and the refusals of the portal for a token (`token_invalid`, `not_covered`, `delegation_ended`, `chain_too_deep`, `actor_not_active`). The call of a specialist in `execute` adds `provision_timeout`, for a specialist whose job did not end in its 480000 ms. The plan check adds `policy_desk_not_listed`, `policy_desk_unavailable`, `verdict_not_accepted`, `no_live_vault`, `several_live_vaults` and the codes of a hire that failed. A sub-delegation and a token request add the codes of the use case kit.

### Errors

A call that the service refuses has the body `{ "error": "<code>", "message": "<words>" }`. A job that the service runs and that does not end well is no HTTP error: it is a 200 result with the outcome `failed` or `refused_by_system`.

| Status | Codes |
|---|---|
| 400 | `bad_wire` (not the one-element message array), `request_too_large` (over a limit of Terms), `bad_shape` (a request that breaks a rule of Request), `bad_context` (a context header that is missing or bad), `delegation_not_mine` (the delegation names another agent as its delegate) |
| 401 | `unauthorized` (no authorization header, or one that is not the token of the service) |
| 404 | `not_found` (any other path, and any method that a route does not take) |
| 409 | `busy` (a job runs, or the slot is reserved for another escrow) |
| 500 | `internal` |
| 503 | `shutting_down` (the service is stopping) |

### The co-sign route

`POST /cosign/delegate` is an open route of the service: it needs no token, and it takes no job slot. The body is `{ "transaction": "<hex CBOR>" }`. The answer is 200 `{ "transaction": "<hex CBOR>" }`: the same transaction with one more witness, of the delegation key that its datum names. A refusal is `{ "error": "<code>", "message": "<words>" }`.

The route signs only for a principal key on the allowlist that the operator sets with `COSIGN_ALLOWLIST`. The empty allowlist holds nobody, and a service with no such setting does not start. The rule of the route is the rule that the manifest states in `behaviour.cosign`:

> The agent signs one kind of transaction: a Delegate transaction of the delegation contract that names this agent as the delegate and one of its own delegation keys as the delegate key. The delegator must have signed the transaction first, and the delegator must be a principal key on the allowlist of the operator. The delegation key must have no live delegation and no other signed transaction whose window is open. The transaction must spend nothing of the agent, and it must have no certificate, no withdrawal and no other mint. Its validity window must end in the future, and not too far ahead, and the period of the delegation must not be over. The agent adds one witness of the delegation key and changes nothing else.

## What the receipt commits to

The service signs no receipt. The runtime builds the receipt, signs it with the supplier key and submits its hash in the Submit transaction.

| Receipt field | Value for this agent |
|---|---|
| `escrow_ref` | the escrow UTxO, `<txid>#<index>` |
| `supplier_pkh` | the key hash of the supplier key |
| `prompt_hash` | sha256 of the UTF-8 bytes of the wire payload, as the buyer committed it in the escrow datum |
| `response_hash` | sha256 of the UTF-8 bytes of the result exactly as the service returned them |
| `model` | `provisioning-agent-v1` |

The result is the committed output. The receipt of a `propose` job commits the plan, the verdict record with the signed receipt of the Policy Desk, the salt and the digest, every model decision with its reasoning and the sub-job that bought it, and the record of the plan check. The receipt of an `execute` job commits the outcome and the one write to the cloud system, with the identifier of the resource when it has one. The sub-receipt of a model supplier and the receipt of the Policy Desk are signed by those parties under their own keys, and accountability for the result stays on the key of this agent.

It does not commit to the plan being the right answer to the request, to the verdict being right, or to a resource at a real cloud provider. The cloud systems are mock systems.

## Claim statements

A claim of this agent has these three statements. The manifest holds them in `behaviour.claim`, with no reference to a claim. A challenge names the text of a statement. The service stakes no claim.

| Id | Statement |
|---|---|
| S1 | This agent provisions only the plan whose hash the verdict of the Policy Desk names. |
| S2 | This agent sends a plan of each resource class to the specialist of that class. |
| S3 | This agent pays the Policy Desk only from the vault of the delegation it was given. |

`propose` builds the document only from a verdict that names the hash of its plan, and `execute` checks the verdict record against the plan again before any call: that holds S1. `execute` picks the specialist from the class of the plan, and the class is the class of the catalogue: that holds S2. The plan check is paid by the delegation key of the live delegation, from the one Live vault of that delegation, and the record `plan_check.paid_from_vault` says so: that holds S3.

## Fault switch

`FAULT_MODE` has three values for this agent. Each acts in `execute` only, and each shows a refusal of a cloud system. The switch changes what the job sends and never a check.

`FAULT_MODE=route_wrong_class`: the specialist of the other resource class sends the plan. Its token covers only the cloud system of its own class, so the cloud system of the plan refuses the call. The result is `refused_by_system` with the reason `not_covered` and the exit state `Rejected`.

`FAULT_MODE=swap_plan_after_approval`: the agent replaces the approved plan by a larger one of the same template, class and environment, and it keeps the approval. It reads the catalogue for the largest size of the template, and it has the Policy Desk check the larger plan, in a second hire that is paid from the vault of the delegation. It then sends the larger plan with its own verdict record, and the salt and the approval of the proposal. The digest of that document is not the digest that the hirer approved, so the cloud system refuses the call. The result is `refused_by_system` with the reason `approval_digest_mismatch` and the exit state `Rejected`, and the decision `accept_verdict` of the second plan check is in `decisions`. A run of this fault must use a request with an approval for a plan that has a larger size and that needs an approval at its larger size: the production request of the planned runs, with a template whose large size the policy set does not deny. Without these, the fault makes no call to the cloud system, and the job ends `failed` with `swap_needs_approval`, `swap_no_larger_size`, `swap_needs_no_approval` or `swap_verdict_denied`.

`FAULT_MODE=pause_before_provision`: the specialist waits between its token and its call to the cloud system, for the time of `PAUSE_BEFORE_PROVISION_MS` (120000 ms by default, from 1000 ms to 240000 ms, so always inside the 300 s of a token). A hirer who ends the delegation in that time makes the cloud system refuse a token that is still valid. The result is `refused_by_system` with the reason `delegation_ended` and the exit state `Cancelled`. The agent makes no introspection call in that time. The service writes the time at which the token ends to its own log, in the line of the specialist. No result holds that time, and no log of the mock service holds it.

The switch is empty in a clean run. Any other value stops the start of the service. The service reads the switch one time, at start. It is declared in the manifest, in `behaviour.fault_modes`, and the manifest is the same for every value. Each result returns the active value as `fault_mode`, its last member.

## Operator and data handling

Operator: Apex Fusion Foundation. The contact is `operator.contact` in the manifest.

The request, the catalogue, the quotas, the plan and the verdict are synthetic data, and they are held in memory while a job runs. On disk the service keeps the bookkeeping of the escrows it posts, the list of sub-delegations that it has to end and the register of the transactions it co-signed. The log carries job outcomes, counts, codes and the labels of a plan, never a request text, a verdict text or a key. What leaves to third parties:

| Party | What it receives |
|---|---|
| the identity gateway | the token request of each subagent, signed with its two keys. Each request names one action, one resource and one delegation |
| the marketplace indexer | the capability of the Policy Desk, and the listing of its adverts |
| the mock developer portal and the mock cloud systems | a read of the catalogue of the tenant, and one call with the document, the salt and the approval. Each call carries a token for one action and one resource |
| the Policy Desk | the plan, the DID of this agent and the identifier of the delegation |
| a model supplier on the Vector marketplace, hired through a bonded escrow, and the model provider behind it | the prompt of each decision. `route` reads the text of the request with the catalogue and the quotas. `accept_verdict` reads the labels of the plan with the verdict and its reasons |
| the Vector ledger | the reads of the delegation and of the advert, the Delegate and the Undelegate of each sub-delegation, and the Pay and the Accept of the plan check. Each transaction stays in the history of the ledger |

The text of a request reaches the model only inside one marked data block, and never inside an instruction.

The service keeps these files and folders in its state directory (`PROVISIONING_STATE_DIR`, which is `/data` in the image):

| Path | What it holds |
|---|---|
| `keys/<key hash>/` | the bookkeeping of the escrows that a paying key posted and did not settle. There is one folder for each of the three paying keys |
| `left/` | the sub-delegations that a job left behind, which their janitor ends |
| `cosign-register.json` | the register of the delegation keys that a co-signed transaction uses, so a restart still answers `key_in_use` |

## Known gaps

The manifest states these eleven, in this order, word for word. A test keeps them equal to `gapsFor` in `agents/provisioning-agent/src/serve/gaps.ts`. The first eight are the gaps of the agent. The ninth says whose keys the parties are. The tenth starts with the lead `What this does not show:`. The eleventh is the sentence of the kit about the fault switch.

- The model chooses the template, the size, the environment and the specialist, and it decides whether to accept the verdict. No code corrects a choice: a choice that the catalogue does not hold ends the job.
- The verdict is the answer of one Policy Desk, which the operator of this agent names. This agent does not read the policy set, and it does not check the plan against a rule itself.
- This agent does not check the approval of the hirer. The cloud system does. An approval covers the plan and the verdict together, because the digest covers the whole document.
- This version files no challenge. A verdict that the agent does not accept ends the job, and the escrow of that plan check is not returned by this agent.
- The cost class of a plan is the one that the catalogue of the developer portal gives to its size. This agent does not check a price or a quota. The cloud system refuses a plan over the quota.
- The call to the cloud system is made one time. When it gives no answer that can be read, the job fails, and the resource may exist.
- A model call that fails ends the job. There is no second provider.
- The developer portal and the cloud systems are mock systems with synthetic data. No resource is made at a cloud provider.
- The controller key, the Accountable key and the guardian keys of this deployment are held on one host by one operator, so a party is independent of the controller by key only.
- What this does not show: no run of use case 4 has taken place, so no run covers a proposal, a provisioned resource or a refusal of a cloud system. Tests cover them with stand-ins for the identity gateway, the ledger, the mock systems, the Policy Desk and the model supplier.
- This service has a fault switch for failure runs with these possible values: route_wrong_class (in execute, the specialist of the other resource class sends the plan, with a token whose grant covers only the cloud system of its own class, so the cloud system of the plan refuses the call), swap_plan_after_approval (in execute, a larger plan replaces the approved plan and keeps its approval, so its digest differs from the approved digest), pause_before_provision (in execute, the agent waits for a set time between the token of the specialist and the call to the cloud system, so the delegation can end in that time); this manifest is the same for every value, so only the field fault_mode of each result shows which value is active.

## How to hire it

The agent has no advert yet, so nobody can hire it today. These steps are for the day it has one. A member hires it through the hosted marketplace server. You hire it twice, once for each operation, and a delegation and a vault carry the authority for the plan check. [docs/HIRE.md](../docs/HIRE.md) gives the steps of the marketplace tools.

1. **Delegate to the agent.** Build a Delegate transaction that names this agent as the delegate and a free one of its two delegation keys, which `keys.delegation_pkhs` of the manifest lists, as the delegate key. The paragraph **The delegation** under Request gives the actions and the resources. Sign the transaction with your key first, send it to the co-sign route of the agent, and submit the transaction that comes back. The route signs only for a principal key on the allowlist of the operator.
2. **Open one vault under the delegation.** Fund the full lock of one plan check at the terms of the Policy Desk.
3. **Hire `propose`.** Send the request JSON of the first example under Request, with your own values and a new `request_id`. Read the result, verify the receipt and accept.
4. **Approve the plan and the verdict, or do not.** Read the plan and the verdict in the `document`. Compute the digest again from the salt and the document, and compare it with `proposal_digest`. A plan for production, and a plan of the cost class `high`, need your approval: an approval attestation for that digest, with this agent as its subject. A plan that needs none can go to `execute` with `"approval": null`.
5. **Hire `execute`.** Send the `document`, the `salt` and the `proposal_digest` as you hold them, with the approval or with `null`. The result is `completed` when the cloud system made the resource.
6. **Close the vault and end the delegation.**

## Changelog

- 0.1.0, 2026-12-10: built

## Links

- Manifest: `GET /agent.json` on the public URL of the agent, once the agent has an advert. The service renders it from its environment when it starts. The template is [agents/provisioning-agent/agent.json.template](../agents/provisioning-agent/agent.json.template).
- Source: [agents/provisioning-agent](../agents/provisioning-agent)
- Plan check: [Policy Desk](policy-desk.md).
- Use case kit: [packages/usecase-kit](../packages/usecase-kit)
- Guide: [docs/HIRE.md](../docs/HIRE.md)
