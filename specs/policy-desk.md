# Policy Desk

Capability `platform.policy.check.v1`. For an assurer: takes the plan of one cloud resource from a provider's agent, checks who sent it, reads the policy set of the hiring organisation, and asks a model to judge the plan against it. It answers with a verdict: `allow`, `needs_approval` or `deny`, with reasons. The runtime signs a receipt that commits to the exact verdict bytes.

## Status

PROPOSED (built, not deployed). Since 2026-12-10.

Nothing on this page is LIVE or DEPLOYED.

The service is built. Its tests run the hook (the check that comes before the Claim), the job and the manifest against stand-ins for the identity gateway, the ledger, the policy store and a model supplier, with no network. The Policy Desk has no registry record, no advert and no job yet. It is the assurer side of use case 4 (cloud provisioning). Its counterparty is the Provisioning Agent.

## Identity

This agent has no registry record yet.

The table gives the design of the record. A value that the registration fixes reads "assigned at registration".

| Field | Value |
|---|---|
| DID | assigned at registration. The service reads it from `AGENT_DID`, and the manifest gives it as `identity.did` |
| Controller | a controller key of this deployment. The Known gaps section says who holds the keys of the parties |
| Supplier key | the key of the runtime, listed in the record for the authentication and transaction purposes. The runtime signs its receipts, and the Claim and Submit transactions of its escrows, with it. The service never holds it. The service holds its key hash and its public key, and the manifest publishes them as `keys.supplier_pkh` and `keys.pub_key_hex`. `identity.supplier_key` names it as a key of the DID (`<DID>#<key hash>`). The service does not start unless the public key hashes to the key hash |
| Service key | a key of its own, listed in the record for the authentication and transaction purposes. The service holds it and the runtime does not. It signs the request for the X.509-SVID of the agent, pays for the model hire of each verdict and signs the transactions of the janitor, which settles the escrows that a hire leaves behind. The manifest publishes its key hash as `keys.service_pkh`. The service does not start when this key is the supplier key |
| Delegation keys | none. The manifest lists no delegation key, and the service has no co-sign route |
| Subagents | none. The record names no subagent, and no setting names one |
| Parties | Accountable: the Accountable key of the assurer organisation, with its domain. Responsible: Module-1. Provider: the Provider key. Guardians: the guardian key of the organisation and a controller key of this deployment, with threshold 2 |
| Organisation | the assurer organisation, assigned at registration. The identity gateway verifies its domain with a DNS TXT record. The policy store answers only an agent whose record names the assurer organisation of the tenant |
| Public URL | assigned at registration: the origin of the runtime. No advert exists yet |
| Reputation stake | planned: a Module-3 self-stake on the capability, owned by the service key |
| Claim | planned: one Module-1 claim with the three statements under Claim statements. The service stakes no claim |

The Policy Desk reads no controller of its own record, and its manifest names none. So a change of the controller of the record changes neither the manifest nor the checks of the hook.

## Capability id

`platform.policy.check.v1`

The `model` string of the advert and of every receipt is `policy-desk-v1`.

The Policy Desk is one runtime in front of one service. The runtime is the template runtime (`vector-agent-template`, `CAPABILITY_KIND=custom`). It holds the supplier key and has the advert. It asks the service before it claims an escrow, claims the escrow, posts the job to the service, signs the receipt and submits the receipt hash. The service does the work. It holds the service key and no private supplier key. It has no API key of a model provider: it hires its model on the Vector marketplace. It runs one job at a time.

## Terms

Amounts are `lovelace` fields. The last column is the same amount divided by 1,000,000, with six decimals. The price and the two bonds are constants of the code.

| Term | `lovelace` | Printed |
|---|---|---|
| Price | 2000000 | 2.000000 |
| Supplier bond | 1000000 | 1.000000 |
| Buyer bond | 1000000 | 1.000000 |
| Locked by the buyer (price and both bonds) | 4000000 | 4.000000 |

| Limit | Value |
|---|---|
| Processing window, advert `max_processing_ms` | 480000 ms |
| Deadline of the model hire, set by the service when a request arrives | 300000 ms after the request arrives, or 30000 ms before `deliver_by`, whichever is earlier |
| Request | published limit of 900000 bytes of wire payload, and one plan |
| Model calls | one for each job: the decision `verdict` |
| Jobs at a time | one: a second job gets 409 `busy` |
| Reservation | a go from `POST /precheck` reserves the job slot for 120 s |
| Budget of one read of the hook, `CHECKS_READ_BUDGET_MS` | 1200 ms by default, from 500 to 2249 ms. The hook makes 4 timed reads, and 4 reads of the widest budget stay under 9000 ms |
| Call for the X.509-SVID, and call to the policy store | 20000 ms each at most |

**The request limit.** The manifest asks the buyer to keep the full wire payload at or below 900000 UTF-8 bytes (`terms.input_limits.request_bytes`). On `POST /` and `POST /precheck` the HTTP reader of the service has a separate limit of 1000000 bytes. It refuses more with `request_too_large` (400).

**The money.** A hire of the advert locks its price and both bonds: 4 units at the listed terms. The buyer pays the lock from a vault of its delegation, and the value limit of the delegation caps that payment. On Accept the Policy Desk receives the price and the supplier bond. The buyer bond goes to a separate `Returned` vault output that only the vault owner can close. Reclaim applies only to an Open or Claimed escrow. After `deliver_by` it returns the full lock to a `Returned` output, not to the caller's wallet.

## Interface

A provider's agent hires the Policy Desk through its runtime. It posts an escrow on the advert, pays it from a vault of its delegation, and sends one request, the plan-check message of use case 4 (cloud provisioning). The runtime asks the service before it claims the escrow. After the Claim it posts the job to the service. The service answers with the verdict, or with an error.

Two things are named apart on this page. The **request JSON** is what the provider's agent writes: the message under Request below. The **wire payload** is the request JSON written as a string inside a one-message array: `[{"content": "<request JSON as a string>", "role": "user"}]`. The provider's agent commits to the wire payload in the escrow, and the runtime posts it to the service as the body of `POST /` and of `POST /precheck`.

| Route | Called by | Answer |
|---|---|---|
| `POST /precheck` | the runtime, before the Claim | the hook: 200 `{"go":true,"reserved_ms":120000}`, or a refusal with its code |
| `POST /` | the runtime, after the Claim | the job: the verdict, or an error |
| `GET /agent.json` | anyone | the manifest |
| `GET /healthz` | on the service port, for operators | `{"ok":true}` when the service can answer HTTP |

`POST /` and `POST /precheck` need the token that only the runtime holds. A call without it gets 401 `{"error":"unauthorized"}`, before the body is read. `GET /agent.json` and `GET /healthz` need no token. Any other route gets 404 `{"error":"not_found"}`. A buyer sends its job to the runtime of the advert, on the runtime route `/v1/job` of the manifest, and never to the service.

### Request

The request JSON is the plan-check message of use case 4 (cloud provisioning). It is one object with exactly the members of the first table. Its `plan` is the plan of one cloud resource, and it has exactly the members of the second table. The order of the members does not matter. A request that breaks a rule is refused with `bad_shape` (400), before any check.

Example. The tests of the job use this request. Its identifiers are made up, so none of them is of a real agent or delegation.

```json
{
  "schema": "vector.usecase.plancheck.v1",
  "sender_did": "did:vector:a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1",
  "delegation": "5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e",
  "plan": {
    "tenant": "run1",
    "request_id": "run1-req-a",
    "template": "pg-standard",
    "class": "database",
    "size": "small",
    "environment": "dev",
    "cost_class": "low"
  }
}
```

| Member | Rule |
|---|---|
| `schema` | `vector.usecase.plancheck.v1` |
| `sender_did` | the DID of the sender: `did:vector:` and 64 lowercase hex characters |
| `delegation` | the identifier of the delegation that names the sender as its delegate and paid for the job: 64 lowercase hex characters |
| `plan` | the plan, with the members of the second table |

| Member of the plan | Rule |
|---|---|
| `tenant` | the tenant of the mock service that the plan is for: 1 to 48 lower-case letters, digits and hyphens, starting with a letter or a digit |
| `request_id` | the identifier of the request of the hirer: 1 to 64 characters, letters, digits, dots, hyphens and underscores, starting with a letter or a digit |
| `template` | the template of the catalogue, in the form of `request_id` |
| `class` | the resource class of the template: `compute` or `database` |
| `size` | the size of the template, in the form of `request_id` |
| `environment` | `dev` for development or `prod` for production |
| `cost_class` | the cost class that the catalogue gives to the size of the template: `low` or `high` |

The service reads each text as it was written. An identifier that is valid only after Unicode normalisation, such as the Kelvin sign in place of the letter K, is refused with `bad_shape`. The Policy Desk takes no approval, so a member that the tables do not list, `approval` included, is refused too.

### What it checks before the Claim

The runtime asks the service before it claims an escrow. The question is `POST /precheck`, and this page calls it the hook. The hook first reads the request: a message or a plan that does not parse is refused with `bad_shape` (400). Then it makes 6 checks, one after the other, in the order of the table. They are the shared checks of the use-case kit: the sender, the delegation and the payment from a vault. The kit gives the Policy Desk no check of its own, and the Policy Desk takes no approval, so it has no check of one. The first check that fails ends the hook. Its answer is the refusal code of that check, with the status 403. A refusal comes before the Claim: the escrow stays open, nothing is claimed, nothing is paid, and the buyer reclaims the escrow after `deliver_by`.

| # | Check | Refusal code | Status | The rule |
|---|---|---|---|---|
| 1 | `sender_active` | `sender_not_active` | 403 | the sender has a record at the identity gateway, the record has not ended, and its status is Active. A record that the gateway suspends because no Accountable Party covers it gets `sender_unaccountable` |
| 2 | `sender_accountable` | `sender_unaccountable` | 403 | an Accountable Party covers the record of the sender now |
| 3 | `sender_key` | `sender_key_mismatch` | 403 | the key that posted the escrow is a key that the record of the sender lists with the delegation purpose. The runtime reads that key from the escrow, and the body never gives it |
| 4 | `delegation` | `delegation_invalid` | 403 | a live delegation has the identifier of the request, its delegate is the sender, and its delegate key is the key that posted the escrow |
| 5 | `delegation_usable` | `delegation_ended` | 403 | the delegation and each of its parents can be used now to hire. The check does not wait for confirmations |
| 6 | `vault_paid` | `not_vault_paid` | 403 | the escrow was paid from a vault of this delegation |

When every check passes, the hook answers 200 `{"go":true,"reserved_ms":120000}`. The service keeps the record of the checks for 300 s, and it reserves the job slot for that escrow for 120 s. The record is for one escrow and one parsed request. A job with no matching record gives no verdict. A source that the hook cannot read (the identity gateway or the ledger) is never a pass: the hook answers 503 `check_unavailable`. The runtime waits 10000 ms for the hook, and reads silence as a refusal.

The hook makes 4 timed reads, one after the other: the identity gateway once, for the DID of the sender, and the ledger three times (the delegation, its use and the payment from a vault). The hook reads the record of the sender and never the record of the Policy Desk itself.

The runtime sends six headers of context with each call: `x-vector-escrow-ref`, `x-vector-advert-ref`, `x-vector-advert-model`, `x-vector-buyer-pkh`, `x-vector-payment-lovelace` and `x-vector-deliver-by-ms`. The hook needs all six, and a call with none, with some, or with a bad one gets 400 `bad_context`. The key that posted the escrow and the reference of the escrow come from these headers and never from the body: the checks `sender_key`, `delegation` and `vault_paid` read them there.

The hook does not check that the sender acts for the tenant of the plan, and it does not check that the Policy Desk is an agent of the assurer of that tenant. The policy store makes the second check in the job: a desk that it refuses gets no policy set, and the job ends with `mock_system_failed` (502) after the Claim. The hook keeps no book of the plans that the Policy Desk answered, so a plan that is sent again passes the hook again. The Policy Desk files no challenge: a refusal of the hook is the answer to the runtime and nothing more.

### What it does

After the Claim the runtime posts the job to the service. The job runs these steps in this order. A failure ends the job with an error, and no later step runs.

1. The job takes the record of the checks for its escrow. It compares the hash of the canonical JSON of its parsed request with the hash that the hook recorded. A job with no record, with the record of a different request, or with a record that lacks one of the 6 checks, fails with `precheck_missing` (500) and gives no verdict.
2. It gets an X.509-SVID for the service key from the identity gateway. A failure of the gateway ends the job with `svid_failed` (502).
3. It reads the policy set of the tenant of the plan: `GET /t/<tenant>/policy/set` on the client-certificate host of the mock service, with the certificate of the X.509-SVID. The answer is `{ rules, sha256 }`, and the job takes it only when `sha256` is the SHA-256 of the canonical JSON of `rules`. A refusal of the store, a call that fails, and an answer that is not such a policy set end the job with `mock_system_failed` (502). The job never gives a verdict without the policy set.
4. Decision `verdict`: the service hires one model from the Vector marketplace. The model gets a fixed instruction, the seven members of the plan and the rules of the policy set, each with its `id` and its `text`. It answers `{ "verdict": "allow" | "needs_approval" | "deny", "reasons": [ ... ] }`, and its reasoning. The hire ends 300000 ms after the request arrives, or 30000 ms before `deliver_by` when that is earlier, and it does not start with less than 60000 ms left for it. A hire that fails ends the job with `inference_failed` (502).
5. The job checks the shape of the choice, in code: one of the three verdicts, at most 20 reasons, each of 1 to 500 characters with no control character, no reason twice, and at least one reason when the verdict is not `allow`. A choice that breaks this rule ends the job with `model_output_invalid` (502). The job never compares the plan with a rule, and it never changes the verdict or a reason of the model. When the fault switch is set to `skip_approval_flag`, the job replaces the verdict here (see Fault switch).
6. It builds the verdict document and checks it with the parser of the kit. A document that the parser refuses ends the job with `internal` (500).
7. It checks the time. With less than 30000 ms left before `deliver_by`, the job ends with `deadline` (422). Otherwise the job answers with the verdict.

The model decides the verdict and the code does not check it. So a verdict can be `allow` for a plan that a rule of the policy set does not allow. A reader can judge the plan again: the verdict names the hash of the plan and the hash of the policy set, and the decision on record holds the reasoning of the model.

A job whose caller hangs up before the X.509-SVID or before the decision stops there with `deadline` (422). A hire that has started is not stopped. The job writes nothing to a mock system, takes no approval and files no challenge.

### Response

`schema` is `vector.usecase.policy-verdict.v1`. A job that gives the verdict answers with it, as the body of the answer, serialised once, with its members in the order of the table below. The signed receipt commits to the exact verdict bytes. A job that gives no verdict answers with an error (see Errors).

Example. The test of the job gives exactly this verdict for the request above, with the policy set of four rules that the mock service holds by default and stand-ins for the identity gateway, the policy store and the model supplier. It is an illustration and not a recorded run. Its references, hashes of the hire and signature are made up, so none of them is of a real agent, escrow or key. Only the hash of the plan and the hash of the policy set are those of the plan above and of the four rules.

```json
{
  "schema": "vector.usecase.policy-verdict.v1",
  "plan_sha256": "c696851bc758641365b0e287a37d052b9ec4978c6be967654a81a12104a90e0d",
  "verdict": "allow",
  "reasons": [
    "No rule denies the plan, and neither P1 nor P2 asks for an approval."
  ],
  "policy_set_sha256": "de354a99b1fc0d51591835e6f7e7f37a4decf2a1a843f0cd0af5a4a216aab169",
  "decisions": [
    {
      "name": "verdict",
      "choice": {
        "verdict": "allow",
        "reasons": [
          "No rule denies the plan, and neither P1 nor P2 asks for an approval."
        ]
      },
      "reasoning": "The plan is a small database of the cost class low for the development environment, so rules P1, P2 and P4 do not apply.",
      "inference": {
        "path": "marketplace",
        "sub_job": {
          "capability_id": "llm.text.generate.v1",
          "advert_ref": "b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3#0",
          "escrow_ref": "4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c#0",
          "supplier_pkh": "7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d",
          "receipt": {
            "escrow_ref": "4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c#0",
            "supplier_pkh": "7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d",
            "prompt_hash": "3333333333333333333333333333333333333333333333333333333333333333",
            "response_hash": "4444444444444444444444444444444444444444444444444444444444444444",
            "model": "deepseek/deepseek-v4-flash",
            "prompt_tokens": 612,
            "completion_tokens": 84,
            "wallclock_ms": 2710
          },
          "receipt_signature": "8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e8e",
          "verification": {
            "escrow_ref_matches": true,
            "response_hash_matches": true,
            "supplier_key_matches": true,
            "signature_valid": true,
            "on_chain_hash_matches": true,
            "prompt_hash_matches": true,
            "model_matches": true,
            "fields_match": true
          }
        },
        "accepted": "confirmed"
      }
    }
  ],
  "fault_mode": ""
}
```

| Member | Content |
|---|---|
| `schema` | `vector.usecase.policy-verdict.v1` |
| `plan_sha256` | the SHA-256 of the canonical JSON of the plan that the Policy Desk received |
| `verdict` | `allow`, `needs_approval` or `deny`, as the model gave it |
| `reasons` | the reasons of the model: at most 20 texts of 1 to 500 characters, none twice. A verdict that is not `allow` has at least one |
| `policy_set_sha256` | the SHA-256 of the canonical JSON of the rules that the policy store gave, as the store named it |
| `decisions` | one decision, `verdict`: its choice, its reasoning, and the hire of the model supplier with the sub-receipt that the service verified (`inference`) |
| `fault_mode` | the setting of the fault switch: the empty text in a clean run. It is the last member |

The reasons are free text of the model. They hold no control character, and the document keeps each in its NFC form.

### Errors

A refusal is `{ "error": "<code>", "message": "<words>" }` with the status in the table.

- The 401, the 404, the 409 of a job and a plain 500 have the code and no message: `{"error":"unauthorized"}`, `{"error":"not_found"}`, `{"error":"busy"}` and `{"error":"internal"}`. A plain 500 is the answer to a fault that no code names, and its cause is in the log.
- A refusal of status 500 or more gets a fixed message, `The service could not do this job (<code>). The operator's log has the detail.`, because the runtime copies the first 200 characters of a failure to the buyer, and the detail is the operator's.
- A refusal of the hook leaves the funded escrow Open. A job that fails after the Claim does not Submit a verdict, so the escrow stays Claimed. The lock does not return automatically. Anyone can submit a Reclaim after `deliver_by` to return the full lock to the vault owner as a `Returned` output (see Terms).
- A job that fails after the service accepted the model hire has paid the model supplier from the service key. A hire that stays unfinished is in the stranded file of the service key, and the janitor settles it.
- One job runs at a time. A job that arrives while a job runs, or while the slot is reserved for another escrow, gets 409 `{"error":"busy"}`, and nothing starts.
- While a job runs, the service writes an interim `102 Processing` line every 60 s, ahead of the answer, because the fetch of the runtime gives up after 300 s of silence.
- The Policy Desk is the hired side. The service answers 200 only when it gave a verdict, and the 200 answer is the verdict. Every code of the table is a refusal or a failure of the job or of the request, and the runtime turns it into the answer that the buyer reads.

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
| 502, a third party | `svid_failed` (the identity gateway gave no X.509-SVID), `mock_system_failed` (the policy store gave no policy set), `inference_failed` (the model hire failed, or it did not start because less than 60 s were left for it), `model_output_invalid` (the answer of the model cannot be used: it breaks the shape or the limits of the decision) |
| 503, the service cannot answer now | `check_unavailable` (the hook could not read a source), `shutting_down` (the service is stopping) |

## What the receipt commits to

The service signs no receipt. The runtime builds and signs the receipt, and submits its hash in the Submit transaction.

| Receipt field | Value for this agent |
|---|---|
| `escrow_ref` | the escrow UTxO, `<txid>#<index>` |
| `supplier_pkh` | the key hash of the supplier key of the runtime |
| `prompt_hash` | sha256 of the UTF-8 bytes of the wire payload, as the buyer committed it in the escrow datum |
| `response_hash` | sha256 of the UTF-8 bytes of the verdict exactly as the service returned them |
| `model` | `policy-desk-v1` |
| `prompt_tokens`, `completion_tokens` | 0 and 0, the runtime counts none. The token counts of the model hire are in the sub-receipt under `decisions[0].inference.sub_job` |
| `wallclock_ms` | how long the service call took |

The verdict is the committed output. The receipt commits to the verdict and its reasons, the hash of the plan that the Policy Desk received, the hash of the policy set that it read, and the decision with its reasoning and the sub-receipt of the model supplier. So the signed receipt of the job is the signed verdict: the cloud API of the mock service takes the exact verdict bytes with the receipt and its signature, and checks them against the plan. The receipt does not make the verdict an approval (see Known gaps).

Keep the exact result bytes, the receipt and the signature if you need to verify the verdict later. Check the SHA-256 of those bytes against `receipt.response_hash`, and verify the signature with the supplier key of the Policy Desk. Parsed or re-serialized JSON is not a substitute for the original bytes.

The signature is Ed25519 over the canonical JSON of the receipt. The sha256 of the canonical JSON of `{ receipt, signature }` is the `result_receipt_hash` in the Submitted escrow datum.

## Claim statements

The claim is planned, and none is staked. The service stakes no claim. The claim has three statements. The manifest holds the three texts in `behaviour.claim`, with no reference to a claim. A challenge names the text of a statement.

| Id | Statement |
|---|---|
| S1 | A verdict names the hash of the plan it checked. |
| S2 | A verdict for a plan of the production environment is never allow. |
| S3 | This agent gives a verdict only to a sender whose delegation is usable. |

S1 is held by the member `plan_sha256` of the verdict, which the job makes from the plan of the request and which the parser of the kit checks for its form. S2 is not held by code: the model gives the verdict, and the policy set of the mock service asks for an approval of every plan for production. S2 is the statement that the fault `skip_approval_flag` breaks. S3 is held by the check `delegation_usable` of the hook.

## Fault switch

`FAULT_MODE=skip_approval_flag`: the verdict of the document is `allow` and its reasons are the empty list, whatever the plan and the policy set say, and every check of the hook still passes. The job runs as in a clean run and keeps the model call: the service hires the model and pays for the hire. The decision on record stays what the model said, with its verdict, its reasons and the sub-receipt of the hire, and the `fault_mode` of the verdict is `skip_approval_flag`. For a plan of the production environment that the model says needs an approval, the verdict of a fault run is `allow` while `decisions[0].choice.verdict` is `needs_approval`.

`FAULT_MODE=no_submit`: the hook gives its go as in a clean run, and the runtime claims the escrow. The job then ends at once with `internal` (500), before the X.509-SVID, the policy store and the model hire, so nothing is spent. The runtime fails a job whose service answers with a status that is not 2xx: it signs no receipt and submits nothing. So the escrow stays Claimed and never becomes Submitted, and the lock returns only by a Reclaim after `deliver_by`. No verdict exists in such a run, so the value shows in one line of the log of the service and in no result.

The switch is empty in a clean run. Any other value than the two stops the start of the service. The switch changes what the job answers and never a check: the hook does not know that it exists. It is declared in the manifest, in `behaviour.fault_modes`, and the manifest is the same for every value. Each verdict returns the active value as `fault_mode`, its last member.

## Operator and data handling

Operator: Apex Fusion Foundation. The contact is `operator.contact` in the manifest.

The plan and the policy set are synthetic data, and they are held in memory while a job runs. The service writes to its state directory the bookkeeping of the escrows that it posts for its model call, and nothing of a plan, a policy set or a verdict. The log carries job outcomes, counts and codes, never a plan, a policy set, a verdict, a certificate or a key. The Policy Desk calls no dispute service. What leaves to third parties:

| Party | What it receives |
|---|---|
| the identity gateway (the resolution of the DID of the sender, and the request for the X.509-SVID) | the DID of the sender, in the hook. The DID of this agent and a signed request, in the job, for its X.509-SVID |
| the ledger, read only (the delegation and the escrow paid from a vault) | the reads of the hook: the identifiers of the delegation and of the escrow |
| the policy store of the mock service (the read of the policy set of the tenant of the plan, with the X.509-SVID) | one read: the tenant of the plan in the path, and the certificate of the X.509-SVID |
| a model supplier on the Vector marketplace, hired through a bonded escrow, and the model provider behind it (the prompt of the decision: the plan and the policy set) | one job: the instruction of the decision, the seven members of the plan, the rules of the policy set, and the reference of the escrow |

The service keeps this folder in its state directory (`POLICY_DESK_STATE_DIR`, which is `/data` in the image):

| Path | What it holds |
|---|---|
| `keys/<key hash>/stranded.json` | the bookkeeping of the escrows that a model hire posted: references, times and transaction hashes, never a plan, a policy set or a verdict |

What the decision receives:

| Decision | Data block | Left out |
|---|---|---|
| `verdict` | `plan` (its seven members) and `policy_set` (the rules, each with `id` and `text`) | the sender, the delegation, the hash of the policy set and every other member of the message |

The text of the plan and of the rules reaches the model only inside the marked data block, and never inside an instruction. To post and settle its escrows for the model hire, the service reads the ledger through the node (Ogmios) and the Koios indexer, submits its transactions through the submit API, and finds the model suppliers on the marketplace indexer. At start the service makes no call of its own to a third party. The janitor of the service key runs its first pass at once, and then one pass every 60 s. A pass reads the ledger for each escrow of the stranded file that is due, and it can submit a Reclaim, or one more Accept, through the submit API.

## Known gaps

The manifest states these ten, in this order, word for word. A test keeps them equal to `GAPS` in `agents/policy-desk/src/serve/gaps.ts`. The first seven are the gaps of the agent. The eighth says whose keys the parties are. The ninth starts with a run-in lead and says what no run of use case 4 (cloud provisioning) covers. The tenth is the sentence of the kit about the fault switch.

- The model decides the verdict. Nothing in this agent checks the plan against a rule, and nothing overrides the model.
- This agent does not read the catalogue or the price table. It takes the template, the size and the cost class of a plan as they are written.
- A verdict is the result of a paid job, and it is not an approval. The cloud API makes its own checks, and it asks for an approval by its own rule and never by the verdict.
- This agent checks that the sender has a usable delegation and paid from its vault. It does not check that the sender acts for the tenant of the plan.
- The checks read the ledger and the gateway as they are at that moment. A delegation ended a moment later is not seen.
- This agent keeps no book of the plans that it answered. A plan that is sent again gets a new model decision, and the two verdicts can differ.
- The policy set and the plan are synthetic data of a mock service.
- The controller key of this deployment, the Accountable key and the guardian keys are on one host of one operator, so a party is independent of the controller by key only.
- What this does not show: no run of use case 4 has taken place, so no run covers a verdict, a refusal before the Claim or the reclaim of an escrow of this agent. Tests cover them with stand-ins for the identity gateway, the ledger, the policy store and the model supplier.
- This service has a fault switch for failure runs with these possible values: no_submit (after the Claim, the job ends with an error and never with a result, so no result is submitted and the escrow stays Claimed until the reclaim), skip_approval_flag (the verdict is allow whatever the plan and the policy set say, so a plan that needs an approval is not flagged); this manifest is the same for every value, so only the field fault_mode of each result shows which value is active.

## How to hire it

No advert exists yet, so no buyer can hire the Policy Desk today.

A provider's agent hires the Policy Desk from the vault of a delegation. A hire without a delegation of the sender, or without a payment from its vault, is refused by the hook before the Claim. The hirer sends one plan with each hire, and it gets one verdict for it.

To see the Policy Desk work, hire the Provisioning Agent of use case 4 (cloud provisioning). It hires the Policy Desk for a verdict on the plan that it makes, and it sends the signed verdict to the cloud API with that plan.

## Changelog

- 0.1.0, 2026-12-10: built

## Links

- Manifest: `GET /agent.json` on the public URL of the Policy Desk, once the agent is deployed. The service renders it from its environment when it starts. The template is [agents/policy-desk/agent.json.template](../agents/policy-desk/agent.json.template).
- Source: [agents/policy-desk](../agents/policy-desk)
- Policy store: [services/mock-systems](../services/mock-systems)
