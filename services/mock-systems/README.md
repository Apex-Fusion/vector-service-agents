# Mock systems

The mock systems are stand-ins with synthetic data. They are the systems that the agents of four use cases call:

- use case 1 (inventory reorder): the ERP, the PO store and the supplier portal;
- use case 2 (prior authorization): the records system, the guidelines store and the insurer portal;
- use case 3 (supplier bid evaluation): the vendor master and the sourcing record;
- use case 4 (cloud provisioning): the developer portal, the policy store and the four cloud systems. The cloud systems run their checks: the verdict check of a plan and the approval check are the checks of the use-case kit. See "The verdict check of a plan".

One service serves all of them. It has no real data behind it. It holds no key and no wallet.

The service is for tests and for runs of the agents. Each run has its own **tenant**: its own data, its own writes and its own log.
The service checks who calls and with what right, like a real system would. It reads the identity gateway and the Vector ledger to do this.

## Routes

A tenant has the name `<tenant>`. The resource of a system is `<public base>/t/<tenant>/<system>`. `<public base>` is the setting `MOCK_PUBLIC_BASE`.

| Route | Need | System |
|---|---|---|
| `GET /healthz` | none, on any host, no log line | |
| `POST /admin/tenants` | the operator token | |
| `GET /admin/tenants/<tenant>/log` | the operator token | |
| `GET /t/<tenant>/state` | none | |
| `GET /t/<tenant>/log` | none | |
| `GET /t/<tenant>/erp/stock/{sku}` | token `erp.stock.read` on `erp`. The agent or its subagent calls. | ERP (use case 1) |
| `POST /t/<tenant>/po` | token `po.write` on `po`. The agent calls. | PO store (use case 1) |
| `GET /t/<tenant>/supplier/catalogue/{sku}` | X.509-SVID of an agent of the supplier organisation | Supplier portal (use case 1) |
| `POST /t/<tenant>/supplier/orders` | X.509-SVID of an agent of the supplier organisation | Supplier portal (use case 1) |
| `GET /t/<tenant>/records/orders/{order_id}` | token `record.read` on `records`. The agent or its subagent calls. | Records system (use case 2) |
| `GET /t/<tenant>/guidelines/{code}` | token `guideline.read` on `guidelines`. The agent or its subagent calls. | Guidelines store (use case 2) |
| `POST /t/<tenant>/records/orders/{order_id}/submission` | token `priorauth.submit` on `records`. The agent calls. | Records system (use case 2) |
| `GET /t/<tenant>/insurer/requirements/{service_code}` | JWT-SVID of an agent of the insurer organisation | Insurer portal (use case 2) |
| `POST /t/<tenant>/insurer/requests` | JWT-SVID of an agent of the insurer organisation | Insurer portal (use case 2) |
| `GET /t/<tenant>/vendors` | token `vendor.read` on `vendors`. The agent or its subagent calls. | Vendor master (use case 3) |
| `POST /t/<tenant>/sourcing/rankings` | token `sourcing.award.write` on `sourcing`. The agent calls. The approval check and the check of the top supplier come after the token. | Sourcing record (use case 3) |
| `GET /t/<tenant>/portal/catalogue` | token `portal.catalogue.read` on `portal`. The agent or its subagent calls. | Developer portal (use case 4) |
| `GET /t/<tenant>/policy/set` | X.509-SVID of an agent of the assurer organisation. In a tenant that names no assurer the route answers 404 `not_found`. | Policy store (use case 4) |
| `POST /t/<tenant>/cloud-dev-compute/resources` | token `cloud.provision` on `cloud-dev-compute`. A subagent calls. The checks of a cloud system come after the token. | Cloud system: development, compute (use case 4) |
| `POST /t/<tenant>/cloud-dev-database/resources` | token `cloud.provision` on `cloud-dev-database`. A subagent calls. The checks of a cloud system come after the token. | Cloud system: development, database (use case 4) |
| `POST /t/<tenant>/cloud-prod-compute/resources` | token `cloud.provision` on `cloud-prod-compute`. A subagent calls. The checks of a cloud system come after the token. | Cloud system: production, compute (use case 4) |
| `POST /t/<tenant>/cloud-prod-database/resources` | token `cloud.provision` on `cloud-prod-database`. A subagent calls. The checks of a cloud system come after the token. | Cloud system: production, database (use case 4) |

"The agent calls" means that the act chain of the token has one agent. "The agent or its subagent calls" means that it has one or two.
"A subagent calls" means that it has exactly two: the token of the agent itself is refused (403 `chain_too_shallow`), also when the delegation of the agent covers the system.
A chain of three is refused on every route.

A cloud system is one environment and one resource class. Each has its own resource, so a delegation for one system is a delegation for no other.
The agent gives each specialist (a subagent) a delegation for the systems of its class only. A token for the compute system is not valid at the database system.

`GET /t/<tenant>/portal/catalogue` answers `{ templates, quotas }`. A template has `template`, `class` (`compute` or `database`), `description` and `sizes`. A size has `size`, `units`, `monthly_cost` and `cost_class` (`low` or `high`): the price and the cost class are the ones of the price table of the tenant. A quota has `class`, `units` and `used`: the units that the resources of the class take now, in both environments.
`GET /t/<tenant>/policy/set` answers `{ rules, sha256 }`. A rule has `id` and `text`. `sha256` is the SHA-256 of the canonical JSON of `rules`, as the use-case kit writes it (`canonicalSha256`).

### What a write does

A body is JSON (`application/json`) of at most 1 MiB. It has the fields that the route names and no other. A field that is not named is a 400 with the path of the field.
A body that names a tenant must name the tenant of the URL.

| Route | Fields of the body | Rule of the write | Answer |
|---|---|---|---|
| `POST /po` | `schema` (`vector.usecase.po.v1`), `po_number`, `tenant`, `sku`, `lot` (`lot-small`, `lot-medium` or `lot-large`), `quantity`, `needed_by`, `supplier_did`, `advert_ref`, `stock_reading_sha256` | One order for each `po_number`. The case does not count. A second order is 409 `duplicate_po`. | 201 with `record_id`, `po_number`, `status`, `recorded_at` |
| `POST /supplier/orders` | `po_number`, `po_sha256`, `sku`, `lot`, `quantity`, `ship_by` | The SKU is in the catalogue (404 `sku_not_found`). One order for each `po_number` (409 `duplicate_po`). | 201 with `order_id`, `po_number`, `status`, `recorded_at` |
| `POST /records/orders/{order_id}/submission` | `request_number`, `intake_id`, `status` (optional) | The order exists (404 `order_not_found`). One submission for each `request_number` of an order (409 `duplicate_submission`). | 201 with `submission_id`, `order_id`, `request_number`, `intake_id`, `recorded_at` |
| `POST /insurer/requests` | `request` (an object with `schema` `vector.usecase.priorauth-request.v1`, `tenant`, `request_number` and `service_code`; the rest is kept as sent), `status` (`complete` or `incomplete`), `missing` | One entry for each `request_number` (409 `duplicate_request`). An incomplete request is filed as it is. | 201 with `intake_id`, `request_number`, `status`, `missing`, `received_at` |
| `POST /sourcing/rankings` | `ranking` (an object with `schema` `vector.usecase.ranking.v1`, `tenant`, `rfq_id` and a list `ranked` with exactly one entry of rank 1), `salt`, `approval` (`null`, or an object with `attestation` and `issuer_did`) | See below. | 201 with `ranking_id`, `rfq_id`, `top`, `recorded_at` |
| `POST /<cloud system>/resources` | `document` (the proposal document of a plan, see below), `salt`, `approval` (`null`, or an object with `attestation` and `issuer_did`) | See "What a cloud system checks". One resource for each `request_id` of the tenant. The case does not count. A second one is 409 `duplicate_request`. | 201 with `resource_id`, `request_id`, `system`, `status`, `recorded_at` |

The sourcing record takes a ranking in this order. The first failure ends the call:

1. The body is a ranking.
2. An `approval` of `null` is 403 `approval_not_found`.
3. The approval check passes for the ranking exactly as it was sent. A check that does not pass gives one of the codes `approval_*` (403). A check that fails to run is 503 `approval_unavailable`: a source that it reads cannot be read, or it does not answer in 30 seconds. The log line then has the rule `approval.failed` or `approval.timeout`. A late answer changes nothing.
4. The supplier of rank 1 resolves at the identity gateway and is Active now (403 `supplier_not_active`).
5. The tenant is still the one that the caller was verified for (409 `tenant_changed`).

The approval check is the check of the use-case kit. See "The approval check of a ranking".

### What a cloud system checks

The `document` of a cloud call is the proposal document of a plan. It has three members and no other:

```json
{
  "schema": "vector.usecase.cloud-plan.v1",
  "plan": { "tenant": "run1", "request_id": "req-1", "template": "vm-general", "class": "compute", "size": "small", "environment": "dev", "cost_class": "low" },
  "verdict_record": { "escrow_ref": "<64 hex characters>#0", "receipt": {}, "receipt_signature": "<signature>", "result": "<the answer of the assurer, as text>" }
}
```

- `plan` has the seven members above and no other. `tenant` is the tenant of the URL. `class` is `compute` or `database`, `environment` is `dev` or `prod`, and `cost_class` is `low` or `high`.
- `verdict_record` is `null`, or the record of the plan check: the escrow, the signed receipt of the assurer, and the answer that the receipt names. `receipt` is a JSON object, and the service keeps it as sent. `result` is a text of at most 200,000 characters in the NFC form: the receipt names the hash of its bytes, so the service takes no text that has a second form.
- The approval covers the whole document, so one approval binds the plan and its verdict record together.

A cloud system takes a call in this order. The first failure ends the call:

1. The token passes, and its act chain has exactly two agents (403 `chain_too_shallow`, 403 `chain_too_deep`).
2. The tenant names an assurer organisation (404 `not_found` with the rule `tenant.no_assurer`: such a tenant has no cloud system).
3. The body is a cloud request, and its plan names the tenant of the URL (400 `bad_request`). The document has a canonical form, so it has a digest: a document that has none is no cloud request (400 `bad_request` with the rule `body.canonical`), and no check is asked for it.
4. The verdict check answers for a verdict record that came (503 `verdict_unavailable` when it does not, or when a source that it reads cannot be read). See "The verdict check of a plan". The agent that signed a good record resolves at the identity gateway (503 `gateway_unavailable` when the gateway cannot be read).
5. The approval check answers for an approval that came (503 `approval_unavailable` when it does not). The subject of the approval is the agent that the member delegated to: the last agent of the act chain, and not the subagent that calls.
6. The tenant is still the one that the caller was verified for (409 `tenant_changed`).
7. The tenant has no resource for the `request_id` (409 `duplicate_request`). A call that is sent again for a resource that exists gets this answer.
8. The plan fits the address and the tables of the tenant (403 `plan_mismatch`): its `environment` and its `class` are the ones of the system that was called, its `template` is of that class and has its `size`, and its `cost_class` is the one that the price table of the tenant gives to that size.
9. The plan has a verdict record (403 `verdict_missing`), the record is good (403 `verdict_invalid`, `verdict_wrong_assurer`, `verdict_wrong_plan`), and its verdict is not `deny` (403 `verdict_denied`). A record is of the assurer when the agent that signed it is Active now and its record names the assurer organisation of the tenant, verified.
10. A plan for production, and a plan of the cost class `high`, has an approval (403 `approval_not_found`) that passed the approval check (one of the codes `approval_*`, 403).
11. The quota of the tenant for the resource class takes the units of the size (403 `quota_exceeded`). One quota counts the resources of a class in both environments.

The service does not trust the labels of a plan. The environment and the resource class come from the address that was called, and the cost class comes from the price table of the tenant. A plan that says `low` for a size that the table gives `high` is refused, with an approval and with none.
Whether a plan needs an approval follows from the address and the price table only. A verdict of `needs_approval` adds no rule here.
The approval check runs for each approval that came. A plan that needs no approval is not refused for an approval that is not good, and its resource then names no approval.
Three steps of a cloud call wait on a source: the verdict check, the read of the agent of the verdict record at the gateway, and the approval check. They have one time limit together, 37 seconds, so that a cloud call ends before an agent stops to wait for it. See "The time of a cloud call". Each step gets what the steps before it left. When the limit is over, no further step is asked, and the call ends with the 503 of the step that had no time: `verdict_unavailable` (rule `verdict.timeout`), `gateway_unavailable` (rule `agent.timeout`) or `approval_unavailable` (rule `approval.timeout`). The message names the limit of 37 seconds, and not what was left of it. An answer that comes after the limit never passes.
Steps 8 to 11 are one decision on facts that the service gathered before. The decider of the tenant makes it: the built-in decision (`decideCloud` in `src/cloud.ts`), or Open Policy Agent for a tenant that names it. See "The decider of a tenant". The decider reads nothing. A source that cannot be read ends the call before the decision, with a 503.

A resource has `resource_id`, `request_id`, `system`, `environment`, `class`, `template`, `size`, `units`, `cost_class`, `verdict` (`escrow_ref`, `assurer_did`, `verdict`, `policy_set_sha256`), `approval` (or `null`), `status`, `recorded_at` and `by`. `GET /state` shows the resources of the tenant in `cloud.resources`.

## Tenants

`POST /admin/tenants` makes a tenant. The caller sends the operator token as `Authorization: Bearer <operator token>`, on the host of tokens.

```json
{ "tenant": "run1", "organisations": { "supplier": "alfa.example.org", "insurer": "delta.example.org", "assurer": "golf.example.org" } }
```

- `tenant` is 1 to 48 lower case letters, digits or hyphens. It starts with a letter or a digit.
- `organisations.supplier` is the organisation that an agent of the supplier portal must name in its record. `organisations.insurer` is the same for the insurer portal.
- `organisations.assurer` is optional. It is the organisation that an agent of the policy store must name in its record. In a tenant that is made with no assurer the route of the policy store answers 404 `not_found`, and no answer about that tenant has an `assurer` member. The four cloud systems need the assurer too: in such a tenant each of them answers 404 `not_found`, after the token of a subagent passed. The rules are seed data of each tenant: `GET /state` shows `policy.rules` and `policy.sha256` with an assurer and with none.
- `decider` is optional: `"builtin"` or `"opa"`. It names what decides the calls to the cloud systems of the tenant. A request that names none makes a tenant with the built-in decision. See "The decider of a tenant".
- `seed` is optional. It replaces whole parts of the data: `erp`, `catalogue`, `records`, `guidelines`, `requirements`, `vendors`, `cloud_catalogue`, `cloud_quotas`, `cloud_prices` and `policy_set`. A part that it does not name keeps the default data. A name that is not a part is a 400.
- The three parts of the developer portal must fit each other after the seed is read: each size of each template of `cloud_catalogue` has one line in `cloud_prices`, each line of `cloud_prices` names a size of a template, and each resource class has a line in `cloud_quotas`. A seed that breaks this is a 400. So a seed that replaces `cloud_catalogue` with other templates must replace `cloud_prices` too.
- `operation` and `owner` are optional together. Use `operation: "create"` or `operation: "reset"` with `owner: { "use_case": "<use case>", "run": "<run label>" }`. The use case has at most 48 lower-case letters, digits or hyphens and starts with a letter. The run label has the same characters. It has at most 32 characters and starts with a letter or a digit.

The answer is 201 with `created: true` for a new tenant. It has `base`, `resources` (the resource of each system), `audiences` (the audience of a JWT-SVID) and `counts` (the entries of each part). It has `decider` after `organisations` when the request named one.

With `operation: "create"`, the service checks the name and creates the tenant in one step. It does not change an existing tenant (409 `tenant_exists`), even if the owner matches.
With `operation: "reset"`, the service requires an existing tenant with the same use case and run. It refuses a missing tenant (404 `tenant_not_found`) or an unowned tenant or different owner (409 `tenant_owner_mismatch`).
Without `operation` and `owner`, the legacy request can make or reset only an unowned tenant. It cannot reset an owned tenant (409 `tenant_owner_mismatch`).

A reset answers 200 with `created: false`. It makes the tenant again from the seed and removes its writes and log. The organisations are the ones of the request: a reset with no assurer makes a tenant with no assurer.
A reset keeps the decider of the tenant. A reset that names another decider is refused (409 `tenant_decider_mismatch`), after the check of the owner, and the tenant stays as it was. A request with no `decider` names `builtin`.
A call that began before the reset, and checked its caller for the old tenant, is refused (409 `tenant_changed`). It writes nothing.

The service holds at most 100 tenants (409 `tenant_limit`). A tenant keeps the last 5,000 lines of its log. The field `dropped` of the log counts the lines that it lost.

`GET /t/<tenant>/state` gives the organisations, the seed data and every write. It holds no credential, salt or owner. The log and the admin response also omit the owner.
`GET /t/<tenant>/log` gives `{ tenant, dropped, lines }`. See "The log". A line of a cloud call has three more fields: see "The line of a cloud call".
`GET /admin/tenants/<tenant>/log` gives the same log to the operator. It needs the operator token, on the host of tokens. A line can have one more field there, `proposal_digest`. For a ranking it is the digest of the salt and the ranking that was sent: the line of a ranking that was written has it, and so has the line of a ranking that was refused because it named no approval. The line of a ranking that the approval check or a later check refused has none. For a cloud system it is the digest of the salt and the document that was sent. A line has it after the body passed as a cloud request: the line of a resource that was made, and the line of a refusal after that point. A line of a call that was refused before that point has none: the token, a tenant with no assurer (404), a body that is not a cloud request (400), and a document with no canonical form (400), which has no digest. The public log never has that field.

### The decider of a tenant

The decider of a tenant makes the decision of a cloud call: steps 8 to 11 of "What a cloud system checks". A tenant has one of two, from the request that made it:

| `decider` | What decides |
|---|---|
| `builtin`, and a request with no `decider` | `decideCloud` in `src/cloud.ts`. The call asks no other program. |
| `opa` | Open Policy Agent (OPA), the stock program, with the policy of the folder `policy`. The service asks it over HTTP at the address of the setting `MOCK_OPA_URL`. |

A tenant that was made with no `decider` answers on each route as before this member existed: its answer and its state have no `decider`, and the line of its cloud calls says `builtin`. A tenant that was made with a `decider` shows it in the answer of `POST /admin/tenants` and in `GET /state`, after `organisations`.

A service with no `MOCK_OPA_URL` refuses a request that names `opa` (409 `decider_not_configured`, rule `tenants.decider_not_configured`). It never makes that tenant with the built-in decision.

For a tenant whose decider is `opa`, the service takes steps 1 to 7 as for each tenant. Then it sends the facts to OPA and obeys the answer:

- The call is `POST <MOCK_OPA_URL>/v1/data/cloud/decision?provenance=true` with the body `{ "input": <the facts> }`.
- The input has six members and no other: `address` (`environment`, `class`), `plan` (`template`, `size`, `class`, `environment`, `cost_class`), `priced` (the line of the price table: `class`, `units`, `cost_class`; or `null` for a size that the tenant does not have), `verdict` (`{ "state": "missing" }`, `{ "state": "good", "verdict": ... }` or `{ "state": "refused", "code": ... }`), `approval` (`missing`, `good`, or `refused` with its `code`) and `quota` (`units`, `used`).
- The input holds facts only. A source that cannot be read ends the call before OPA is asked (503), so no member says that a fact is not known. The input has no token, no proof, no certificate, no name of a tenant and no word of a check: OPA writes each input into its decision log.
- The answer `{ "allow": true }` passes the call. The answer `{ "allow": false, "code": "<code>" }` refuses it with that code, when the code is in the list of the decider (`DECIDER_CODES`). The log line then has the rule `policy.<code>`.
- Each other answer is 503 `decider_unavailable`. The rule of the log line says why:

| Rule | The answer of OPA |
|---|---|
| `decider.failed` | The call failed: OPA was not reached, it closed the connection, or it sent a redirect. A redirect is never followed. |
| `decider.timeout` | No answer in time. One answer has 5 seconds at the most, inside the one time limit of the cloud call (37 seconds with its checks). A call that has no time left does not ask. |
| `decider.status` | Another status than 200. |
| `decider.no_result` | 200 with no `result`. OPA answers so when its policy has no decision for the input, and when it does not hold the policy. |
| `decider.no_decision_id` | No `decision_id`: the decision log of OPA is off. |
| `decider.no_revision` | No revision of exactly one bundle, as a SHA-256, in `provenance.bundles`. |
| `decider.bad_answer` | A body that is not JSON, a body of more than 16,384 characters (the service stops the read there, and it never holds a longer answer whole), or a `result` that is not one of the two shapes: `allow` that is not a boolean, a member more, no code, or a code that is not in the list. |
| `decider.pass_without_facts` | A pass for a call that has no line of the price table or no good verdict record. No resource can be made for it. |
| `decider.not_configured` | The service has no address of OPA. A request cannot make such a tenant, so no call of a running service gets this rule. |

- **The service never falls back.** A call of a tenant whose decider is `opa` is decided by OPA or it is refused. It never goes to the built-in decision, and a tenant with the built-in decision never asks OPA.
- OPA takes time to answer, and another call of the tenant can write in that time. An answer counts only while the tenant, its resources and the quota of the class are as they were when OPA was asked. When one of them moved, the service checks steps 6 and 7 again and asks OPA again, with the facts of now.
- The write holds two rules for each decider: one resource for each `request_id`, and no resource beyond the quota. A pass of a policy that does not count the quota makes no resource beyond it (403 `quota_exceeded` with the rule `quota.exceeded`).
- The words of a refusal of the policy are the words of the check of the service for that code, when a check refused with it. For each other code they name the code.

The policy is in the folder `policy`, which OPA loads as a bundle:

| File | Content |
|---|---|
| `policy/cloud.rego` | The package `cloud` with the rule `decision`: the rules of `decideCloud`, in its order. It reads nothing but its input: it makes no call (`http.send`), it holds no data, and it reads no clock. An input that is not of the shape above has no decision. |
| `policy/.manifest` | The `revision` of the bundle: the SHA-256 of `cloud.rego`. It names no `roots`, so the bundle owns every path, and OPA refuses a write of a policy or of data over its API. |

`CLOUD_POLICY_SHA256` in `src/opa.ts` is the same SHA-256. One test holds the three together: the file, the manifest and the constant. After a change to `cloud.rego`, write its new SHA-256 into both places. OPA gives the revision with each answer, and the line of the call has it. The service does not compare the revision of an answer with the constant: a reader of the evidence does.

No test of this package runs the policy, and no CI job does: the tests give the service a stand-in for OPA. `deploy/server/prove-mock-opa.mjs` runs the policy with the real OPA and compares it with the built-in decision on one table of cases (`test/support/cloud-cases.ts`). Run it after each change of the policy or of `decideCloud`, from the root of the repository. It needs Docker:

```sh
node deploy/server/prove-mock-opa.mjs
```

`deploy/server/docker-compose.mock-systems.yml` runs OPA beside the service, with no port on the host (`deploy/server/README.md`, section "The mock service").

### What the default seed holds

All the data is synthetic.

| Part | Default data |
|---|---|
| `erp` | 3 stock readings. `GLV-NIT-M` and `MSK-N95` are below their threshold. `SYR-10ML` is above it. `GLV-NIT-M` needs a medium lot: with 80 on hand, a usage of 4 a day and a lead time of 5 days, a lot of 50 brings it above its threshold of 100, and a lot of 10 does not. `MSK-N95` needs more than its large lot of 400, so the large lot is the nearest. |
| `catalogue` | 3 lines of the supplier, one for each SKU. The supplier holds 150 of `MSK-N95`, which is less than its large lot of 400. Each line gives the sizes of the three lots. |
| `records` | 2 clinical orders with their records. `ORD-1001` (lumbar spine) meets its guideline. `ORD-1002` (knee) does not. |
| `guidelines` | 2 guidelines, `SYN-MRI-LS` and `SYN-MRI-KN`, each with 4 criteria. |
| `requirements` | 2 sets of intake requirements, one for each service code, each with 5 requirements. |
| `vendors` | 3 vendors, `V-1001` to `V-1003`. They differ in delivery rate, defect rate, years as a vendor, payment terms and certification. |
| `cloud_catalogue` | 4 templates of the developer portal: `vm-general` and `vm-memory` of the class `compute`, `db-relational` and `db-document` of the class `database`. Each has the sizes `small` (1 unit of the quota) and `large` (4 units). |
| `cloud_quotas` | 2 quotas, 8 units for each resource class. |
| `cloud_prices` | 8 lines, one for each size of each template. Each `small` size is of the cost class `low`, and each `large` size is of the cost class `high`. |
| `policy_set` | 4 rules, `P1` to `P4`: a plan for production needs an approval, a plan of the cost class `high` needs an approval, a plan names a template, a size and the cost class of the price table, and a large database is not allowed in development. |

## The two hosts and the header Client-Cert

The service has two host names. It tells them apart by the `Host` header.

| Host | Setting | Routes |
|---|---|---|
| The host of tokens | `MOCK_PUBLIC_BASE` | Every route, except the X.509 routes. Callers send access tokens and JWT-SVIDs here. |
| The client-certificate host | `MOCK_MTLS_BASE` | The X.509 routes only: `GET /supplier/catalogue/{sku}`, `POST /supplier/orders` and `GET /policy/set`. |

A route on the wrong host is 421 `wrong_host`. A `Host` header that names neither host is 421 too. A request with two `Host` headers is 400.
The check of health answers on any host.

A reverse proxy stands in front of the service. On the client-certificate host, the proxy asks the client for a certificate.
It passes the certificate to the service in one header: `Client-Cert: :<base64 of the DER of the certificate>:`.
The proxy removes any `Client-Cert` header that a client sends. See [deploy/server/README.md](../../deploy/server/README.md) for the proxy and the exact form of the header.

The service refuses:

- a `Client-Cert` header on the host of tokens (400 `client_certificate_unexpected`);
- more than one `Client-Cert` header (400 `client_certificate_multiple`);
- a value that is not in the form of the header (400 `client_certificate_malformed`).

A `Client-Cert-Chain` header is never read.

## What the service checks

### Order of a call

The first failure ends the call.

1. `GET /healthz` answers at once. It writes no line.
2. The request has one `Host` header, and it names one of the two hosts.
3. A `Client-Cert` header on the host of tokens is refused.
4. The route exists for the method (404, 405), and the host fits the route (421).
5. The tenant exists (404 `tenant_not_found`). No credential is read for a tenant that does not exist.
6. The credential meets the need of the route. See below.
7. A POST has a JSON body of at most 1 MiB. The service reads it only now, after it verified the caller.
8. The tenant is still the one that the caller was verified for (409 `tenant_changed`).
9. The route reads the document, applies the rules of its write and answers.

A call that cannot be checked is refused, and the answer is 503. The service never takes a gateway that it cannot read, or a ledger that it cannot read, as a pass.

### A token

A token is an access token of the identity gateway with a DPoP proof. The call sends `Authorization: DPoP <token>` and one `DPoP` header. The checks, in order:

1. The `Authorization` header has the scheme `DPoP` and a token.
2. The signature is valid against the key set of the gateway. The service reads the key set again every 300 seconds, and when a token names a key that it does not hold. When a new copy cannot be fetched (no answer, an error status, or a body that is not JSON), the verifier goes on with its old copy for up to one hour after the last good read. After that it refuses the call (503 `gateway_unavailable`). When the gateway answers with a key set that has no usable key, the service refuses the call at once.
3. The issuer is the gateway.
4. The audience is the resource of the route: `<public base>/t/<tenant>/<system>`. The comparison is exact.
5. The time: the life of the token is at most 5 minutes, it has not ended, and it is not from the future. The verifier accepts a clock difference of 30 seconds.
6. The DPoP proof: its key is the key that the token is bound to, it is for this method and this URL (the public URL, with no query), it names this token by its hash, and its time is in the window. The service accepts a proof once.
7. The act chain is a chain of agent DIDs, and it is no deeper than the route takes (403 `chain_too_deep`).
8. The delegation of the token covers the action and the resource of the route. The service asks for them as whole texts. The grant covers them when it names them, or names a pattern of a delegation that covers them, for example `erp.*` or `*`. A text that is only a prefix covers nothing: `erp.stock` does not cover `erp.stock.read`, and `<public base>/t/a` does not cover `<public base>/t/ab`.
9. The Token Status List entry of the agent that asked is not revoked and not suspended. A list that cannot be read, or that is old, does not refuse the call. The log line says so.
10. Each agent of the act chain, and the agent that asked, resolves at the gateway and is Active now. The service resolves each DID at each call.
11. The whole chain of the delegation is usable on the ledger now, for this action and this resource. The service reads the node and the indexer of Vector for this. A check that takes more than 20 seconds is refused.
12. The act chain is no shorter than the route takes (403 `chain_too_shallow`). Only a cloud system has this rule: it takes the token of a subagent. The check comes last, so the log line of such a refusal names the agent whose token it was.

### An X.509-SVID

The route is on the client-certificate host. The checks, in order:

1. The request has exactly one `Client-Cert` header, in the form `:<base64>:`.
2. The value holds exactly one certificate, and the certificate that the service verifies is the whole value. The service refuses bytes after the certificate, and a certificate that holds the PEM text of another certificate. Each is 401 `svid_invalid`, and the log line has the rule `x509.malformed`.
3. The certificate was issued by an authority in the SPIFFE bundle of the gateway. The service reads the bundle again every 300 seconds. When a new copy cannot be fetched (no answer, an error status, or a body that is not JSON), the verifier goes on with its old copy for up to one hour after the last good read, and then it refuses the call (503 `gateway_unavailable`). When the gateway answers with a body that is not a bundle, the service refuses the call at once.
4. The certificate is valid now. The verifier accepts a clock difference of 30 seconds at the start.
5. The certificate is a leaf (it is no CA). Its key usage has `digitalSignature`, and has neither `keyCertSign` nor `cRLSign`.
6. The certificate has exactly one URI name. It is a SPIFFE ID of the form `spiffe://<trust domain>/agent/<64 hex characters>`, and the trust domain is the one of the gateway.
7. The agent of that ID resolves at the gateway and is Active now.
8. The record of the agent names the organisation of the tenant for the route, in an Accountable Party that is in force now, and the gateway has verified that organisation (`organisationVerified`). The organisation is compared as a domain name, in any case, and only as a whole name. The route names the role: the supplier for the supplier portal, the assurer for the policy store.

In a tenant that names no assurer, `GET /policy/set` on the client-certificate host answers 404 `not_found`, with the rule `tenant.no_assurer` in the log line, and the service reads no certificate. This is a fault of the set-up and not the refusal of a caller. The checks that come before the role answer as in each tenant: `POST` is 405 `method_not_allowed`, and the host of tokens is 421 `wrong_host`. The tenant still holds its rules: `GET /state` shows `policy.rules` and `policy.sha256`.

### A JWT-SVID

The route is on the host of tokens. The call sends `Authorization: Bearer <JWT-SVID>`. The checks, in order:

1. The `Authorization` header has the scheme `Bearer` and a JWT. A request with two `Authorization` headers is a 400.
2. The signature is valid against a JWT key of the SPIFFE bundle of the gateway, and the type is `JWT`.
3. `sub` is a SPIFFE ID of an agent, in the trust domain of the gateway.
4. The audience is `<public base>/t/<tenant>/insurer`. The comparison is exact.
5. The time: the life is at most 5 minutes, it has not ended, and it is not from the future. The clock difference is 30 seconds.
6. The agent of the ID resolves and is Active now.
7. The record of the agent names the insurer organisation of the tenant, in an Accountable Party that is in force now, and the gateway has verified that organisation.

An access token is not a JWT-SVID, and a JWT-SVID is not an access token. Each route takes one kind only.

### The operator token

The operator token is the value of `MOCK_OPERATOR_TOKEN`. The service compares it in constant time. A missing token and a wrong token are both 401 `operator_token_invalid`.
The token goes in the `Authorization` header only. A query string, a cookie or another header does not carry it.

### The verdict check of a plan

A cloud system needs a check of the verdict record of a plan: that the receipt is signed by a key of the agent that it names, that the answer of the assurer is the one that the receipt names, that the receipt is on the ledger for its escrow, and that the verdict is for the plan that was sent.
The service runs the check of a work record of the use-case kit (`checkWorkRecord` of `@vsa/usecase-kit/checks`) for the record, and then reads the answer of the assurer with the parser of a verdict of the kit and compares it with the plan (`parseVerdictText` and `checkVerdictForPlan` of `@vsa/usecase-kit/cloud`). `src/wiring.ts` is the one place that wires them. The service decides nothing of its own here: a record is good only when the kit says so.

The check has nine rules, in this order, and the first rule that fails is the answer. The message of a refusal begins with the name of its rule.

| Rule | What it asks | Code of a refusal |
|---|---|---|
| `record_present` | The record is there. The route refuses a plan with no record before it asks the check. | `verdict_missing` |
| `record_form` | The record has its four members, and the receipt has the nine fields of a receipt of the marketplace. | `verdict_invalid` |
| `signature` | The signature of the receipt verifies with the key that the receipt names. | `verdict_invalid` |
| `key_listed` | The record of the agent that the receipt names lists that key for transactions. | `verdict_invalid` |
| `agent_active` | That agent is Active now. | `verdict_wrong_assurer` |
| `result_hash` | The SHA-256 of the answer text is the `response_hash` of the receipt. | `verdict_invalid` |
| `on_ledger` | The escrow of the record holds the hash of this signed receipt, and the receipt is the receipt of that escrow. | `verdict_invalid` |
| `verdict_form` | The answer text is a verdict document of the kit (`vector.usecase.policy-verdict.v1`). | `verdict_invalid` |
| `verdict_plan` | The verdict names the SHA-256 of the canonical JSON of the plan exactly as it was sent. | `verdict_wrong_plan` |

Two rules also answer before `signature`. The receipt holds the hash of its key and not the key, so the check reads the record of the agent at the identity gateway first, and the key that verifies the signature comes from that record. `agent_active` refuses there an agent that has no record at the gateway, and an agent whose record ended (`verdict_wrong_assurer`). `key_listed` refuses there a record whose DID document does not hold the key that the receipt names (`verdict_invalid`). After `signature`, `key_listed` asks that the record lists the key for transactions, and `agent_active` that the agent is Active now. So a refusal by one of the two does not say that the signature was good.

A record that passes the nine rules is good. The check answers the agent of the receipt, the verdict (`allow`, `needs_approval` or `deny`) and the hash of the policy set that the verdict names. Two more rules are not in the check: the route compares the organisation of that agent with the assurer of the tenant (`verdict_wrong_assurer`), and the decider of the tenant refuses a verdict of `deny` (`verdict_denied`).

The check reads two sources:

- The identity gateway (`IDENTITY_GATEWAY_URL`), for the record of the agent that the receipt names: its keys and its status.
- The Vector ledger, for the escrow of the record. It uses the node and the indexer of the settings `VECTOR_OGMIOS_URL` and `VECTOR_KOIOS_URL`, and the deployment of the three settings `VECTOR_IDENTITY_*`. An escrow that the hirer settled has no output on the ledger any more. For such an escrow the check asks the marketplace indexer (`VECTOR_MARKETPLACE_INDEXER_URL`) for the escrows of the buyer, with one request: `GET <marketplace indexer>/escrows?buyer=<key hash of the buyer of the escrow>`. The marketplace indexer only locates the Submitted output of the escrow: the check then reads that output from the indexer of the ledger, where the read proves that it is an output of this escrow, and it takes the hash of the receipt from there. No other code of the service asks the marketplace indexer.

The check asks no supplier and no agent for a key: the key is the one that the gateway lists for the agent.

A source that cannot be read gives 503 `verdict_unavailable` and the rule `verdict.failed`. So does an escrow that is not yet submitted, and a settled escrow that the marketplace indexer does not list: the read cannot tell them from an indexer that is behind. The answer of the call says only which source could not be read. The service writes the cause to its own log, as a line with the event `verdict_source_fault`. The check never takes such a source as a pass, and never as a refusal of the record.
An answer of another shape, a check that throws and a check that does not answer in time are 503 `verdict_unavailable` too. An error never turns into a good record.

The reader of a cloud request of the service (`src/documents.ts`) and the parser of the proposal document of the kit are written apart, and the verdict check reads the plan with the parser of the kit. `test/plan-drift.test.ts` holds the two together: the same schema, the same members, the same value lists, and a table of documents that both take or both refuse. One difference is meant: the service takes a document whose `verdict_record` is `null`, to refuse the call for it, and the kit takes none. A plan that the reader takes and the parser of the kit refuses would be 503 `verdict_unavailable`, and never a pass.

### The time of a cloud call

An agent waits 60 seconds for one call to a mock system (`DEFAULT_CALL_TIMEOUT_MS` of `@vsa/usecase-kit/access`). The steps of a cloud call that wait on a source have these budgets:

| Step | Most time | Constant |
|---|---|---|
| The check of the token: one read of the ledger, before the handler. | 20 seconds | `LEDGER_BUDGET_MS` (`src/ledger.ts`) |
| The verdict check: one read of the ledger. | 8 seconds | `VERDICT_READ_BUDGET_MS` (`src/wiring.ts`), which is `WORK_RECORD_READ_BUDGET_MS` of the kit |
| The approval check: two reads of the ledger of 12 seconds, one after the other. | 24 seconds | `APPROVAL_READ_BUDGET_MS` (`src/wiring.ts`) |
| Open Policy Agent, for a tenant whose decider is `opa`. | 5 seconds | `OPA_TIMEOUT_MS` (`src/opa.ts`) |

The last three are 37 seconds together, and that is the one limit of the handler (`CLOUD_CHECKS_TIMEOUT_MS` in `src/app.ts`). So each check ends by its own budget, with the rule `verdict.failed` or `approval.failed`, before the limit ends it with `verdict.timeout` or `approval.timeout`. With the check of the token a cloud call takes 57 seconds at the most. The reads of the identity gateway of the handler are not in the sum: they wait inside the same limit, and the limit ends them. One test holds the sum (`test/verdict-wiring.test.ts`).

### The approval check of a ranking

The service runs the approval check of the use-case kit (`@vsa/usecase-kit/checks`) and takes its answer as it is. It gives the check the agent that calls, the delegation of the token, the reference of the approval, the ranking exactly as it was sent, the salt and the time of the call. A cloud system runs the same check for the approval of a plan, with the agent that the member delegated to in the place of the agent that calls, and the whole proposal document in the place of the ranking. `src/wiring.ts` is the one place that wires the check to the service.

The check reads the Vector ledger. It uses the node and the indexer of the settings `VECTOR_OGMIOS_URL` and `VECTOR_KOIOS_URL`, and the deployment of the three settings `VECTOR_IDENTITY_*`. It reads:

- the attestation that `approval.attestation` names;
- the delegation of the token, and its parents up to the root delegator;
- the record of the issuer of the attestation, and its ancestors, when the attestation names an issuer record.

It does not read the identity gateway. The checks run in this order. The first failure is the answer:

1. The attestation exists and is authentic (403 `approval_not_found`).
2. It is an approval (403 `approval_wrong_type`).
3. Its subject is the agent that calls (403 `approval_wrong_subject`). At a cloud system the subject is the agent that the member delegated to, the last agent of the act chain, and not the subagent that calls.
4. Its issuer is the root delegator of the delegation of the token (403 `approval_wrong_issuer`). When the attestation names an issuer record, `approval.issuer_did` must name the same record.
5. It is valid now by the rule of the registry. It is not revoked (403 `approval_revoked`). The time of the call is in its time window (403 `approval_expired`). The signature of its envelope verifies, when it has one. The record of its issuer was not invalid when the issuer made it (403 `approval_issuer_invalid`).
6. Its digest is SHA-256 of the salt and the canonical form of the ranking (403 `approval_digest_mismatch`). The canonical form has the keys in order and no white space. So the order of the keys in the body does not matter, and the change of one value does.

A source that cannot be read gives 503 `approval_unavailable` and the rule `approval.failed`. The message names the source: the attestation or the delegation. A source cannot be read when the node or the indexer gives no answer, an error status or a body that the client cannot read, and when a read takes more than 12 seconds. The check never takes such a source as a pass.
One limit: the node client of `packages/buyer-core` reads an answer of the node that has no list of outputs (for example `"result": null`) as an empty list. Such an answer gives the 403 code that an empty ledger gives (for example `approval_not_found`), not 503. It is a refusal, never a pass.
The two reads of the check come one after the other, and each has its own budget of 12 seconds. So the check ends by itself inside the 30 seconds that the service waits for it at the route of a ranking, and inside the limit of a cloud call (see "The time of a cloud call").
A ranking that a digest cannot bind makes the check fail to run, and the answer is 503 too. These are: a key that is a whole number, the key `__proto__`, a key that is not in the NFC form, a number that is not finite, and more than 32 levels of objects.

## Refusals

A refusal is a typed result. Its body is `{ "error": "<code>", "message": "<words>" }`. A caller reads the code and the status. The message tells a person what to change.
A 401 has a `WWW-Authenticate` header (`DPoP algs="ES256 EdDSA"` for a token, `Bearer` for a JWT-SVID and for the operator token). A 405 has an `Allow` header.

| Code | Status | Meaning |
|---|---|---|
| `token_invalid` | 401 | The token or its proof is missing or not valid. |
| `not_covered` | 403 | The delegation of the token does not cover the action or the resource of the route, or the token has no delegation. |
| `delegation_ended` | 403 | The ledger does not show the delegation as usable now. |
| `chain_too_deep` | 403 | The act chain is deeper than the route takes. |
| `actor_not_active` | 403 | An agent of the act chain is not Active. |
| `svid_missing` | 401 | The request has no certificate, or no JWT-SVID. |
| `svid_invalid` | 401 | The SVID is not valid. The log line has the rule. |
| `agent_not_active` | 403 | The agent of the SVID does not resolve, or it is not Active. |
| `organisation_mismatch` | 403 | The record of the agent does not name the organisation of the tenant. |
| `organisation_unverified` | 403 | The record names the organisation, and the gateway has not verified it. |
| `approval_not_found` | 403 | The ranking has no approval, or the approval does not exist. At a cloud system: a plan that needs an approval has none, or the approval does not exist. |
| `approval_wrong_type` | 403 | The attestation is not an approval. |
| `approval_wrong_subject` | 403 | The approval names another agent as its subject. |
| `approval_wrong_issuer` | 403 | The approval does not come from the root delegator of the delegation. |
| `approval_revoked` | 403 | The approval is revoked. |
| `approval_expired` | 403 | The approval is not valid now. |
| `approval_issuer_invalid` | 403 | The record of the issuer is not valid. |
| `approval_digest_mismatch` | 403 | The digest of the approval is not the digest of the ranking and the salt. |
| `supplier_not_active` | 403 | The supplier of rank 1 does not resolve, or it is not Active. |
| `wrong_host` | 421 | The host does not fit the route, or it is not one of the two hosts. |
| `client_certificate_unexpected` | 400 | A `Client-Cert` header came to the host of tokens. |
| `client_certificate_multiple` | 400 | The request has more than one `Client-Cert` header. |
| `client_certificate_malformed` | 400 | The `Client-Cert` header is not in the form of the contract. |
| `operator_token_invalid` | 401 | The operator token is missing or wrong. |
| `gateway_unavailable` | 503 | The identity gateway could not be read. |
| `ledger_unavailable` | 503 | The ledger could not be read. |
| `approval_unavailable` | 503 | The approval check failed to run: a source that it reads (the attestation or the delegation on the ledger) could not be read, or it did not answer in 30 seconds, or it gave an answer that is not a pass and is not a refusal. At a cloud system the limit is 37 seconds, and it is the one limit that the verdict check, the read of the agent of the verdict record and the approval check share: the approval check has what the two steps before it left, and it is not asked when nothing is left. |
| `service_busy` | 503 | The store of used proofs is full. Send the call again later. |
| `bad_request` | 400 | The request is not as the route needs. The message names the field. |
| `not_found` | 404 | No such route. Also: the route is of the assurer or of a cloud system, and the tenant names no assurer. |
| `method_not_allowed` | 405 | The path does not take this method. |
| `tenant_not_found` | 404 | The tenant does not exist. |
| `sku_not_found` | 404 | The ERP or the catalogue has no such item. |
| `order_not_found` | 404 | The records system has no such order. |
| `guideline_not_found` | 404 | The guideline store has no such guideline. |
| `requirements_not_found` | 404 | The insurer portal has no requirements for the service code. |
| `duplicate_po` | 409 | An order for this purchase order number exists. |
| `duplicate_request` | 409 | An entry for this request number exists. At a cloud system: the tenant has a resource for this request id. |
| `duplicate_submission` | 409 | A submission for this request number of the order exists. |
| `tenant_limit` | 409 | The service holds the most tenants that it takes. |
| `tenant_changed` | 409 | The tenant was made again while the call ran. Send the call again. |
| `body_too_large` | 413 | The body is larger than 1 MiB. |
| `unsupported_media_type` | 415 | The body of the route is `application/json`. |
| `internal` | 500 | The service failed. The call was not honoured. |

### The codes of the cloud routes

The four cloud systems of use case 4 (cloud provisioning) answer the codes of this table, and the codes `approval_*`, `approval_unavailable`, `gateway_unavailable`, `not_found`, `bad_request`, `duplicate_request` and `tenant_changed` above. `gateway_unavailable` is also the code of an agent of a verdict record that the gateway did not answer for in time, and `not_found` is the code of a cloud system of a tenant that names no assurer. The three codes of the decider of a tenant are at the end of the table.

| Code | Status | Meaning |
|---|---|---|
| `chain_too_shallow` | 403 | The act chain is shorter than the route takes: a cloud route takes the token of a subagent, and not the token of the agent. |
| `plan_mismatch` | 403 | The plan does not fit the system that was called or the tables of the tenant: its environment, its resource class, its template, its size or its cost class is another one. A plan that names another tenant is 400 `bad_request`, as each document is. |
| `verdict_missing` | 403 | The plan has no verdict record. |
| `verdict_invalid` | 403 | The verdict record is not valid: its form, its signature, its key, the hash of its answer, its hash on the ledger, or the form of the verdict document. The message begins with the rule that refused. |
| `verdict_wrong_assurer` | 403 | The verdict record does not come from an Active agent of the assurer organisation of the tenant: the agent of the receipt is not Active (the check), or its record does not name the assurer, verified (the route). |
| `verdict_wrong_plan` | 403 | The verdict record is for another plan. |
| `verdict_denied` | 403 | The verdict of the record is `deny`. |
| `quota_exceeded` | 403 | The quota of the tenant for the resource class does not take the units of the size. It is the refusal of a rule, as the other codes of the decider are, and not a conflict with a record that exists. |
| `verdict_unavailable` | 503 | The verdict check failed to run: a source that it reads could not be read, it did not answer in time, or it gave an answer that is not one of its answers. The sources are the identity gateway, the node and the indexer of the ledger, and the marketplace indexer. |
| `decider_unavailable` | 503 | A cloud call of a tenant whose decider is Open Policy Agent: it gave no answer in time, or an answer that is not a pass and is not a refusal with a code of its list. It is never a pass, and the service never decides the call itself. The rules are in "The decider of a tenant". |
| `decider_not_configured` | 409 | `POST /admin/tenants`: the request names Open Policy Agent as the decider of the tenant, and the service has no address for it. No tenant is made. |
| `tenant_decider_mismatch` | 409 | `POST /admin/tenants`: the request resets a tenant and names another decider than the tenant has. A reset keeps the decider. |

The decider of a cloud route refuses with a code of a closed list (`DECIDER_CODES` in `src/errors.ts`): `plan_mismatch`, the five codes of `VERDICT_CODES` (`verdict_missing`, `verdict_invalid`, `verdict_wrong_assurer`, `verdict_wrong_plan` and `verdict_denied`), the eight codes of `APPROVAL_CODES` and `quota_exceeded`. Each code of the list has the status 403. `verdict_unavailable` is not in the list: a check that did not run is no refusal of a rule. Open Policy Agent refuses with a code of the same list, and an answer with another code is 503 `decider_unavailable`.

## The log

Each call writes one line of JSON on stdout. The check of health writes none. A call to a system of a tenant is also in the log of the tenant (`GET /t/<tenant>/log`).
It is the same line. A read of the state or of the log is on stdout and not in the log of the tenant.

| Field | Meaning |
|---|---|
| `at` | The time of the call, as an ISO 8601 text. |
| `tenant` | The tenant of the URL, or `null`. |
| `route` | The route without the prefix `/t/<tenant>`, for example `POST /po` or `GET /erp/stock/{sku}`. It is `null` when no route was found. |
| `method`, `path` | The method, and the path with no query. |
| `host` | `token`, `mtls` or `other`. |
| `credential` | `token`, `x509-svid`, `jwt-svid`, `operator` or `none`. |
| `sub` | The identity that the service verified: the subject of a token, or the SPIFFE ID of an SVID. `null` when nothing was verified. |
| `act` | The act chain of a token, with the agent that asked first. An empty list for an SVID. |
| `delegation` | The identifier of the delegation of a token. `null` for an SVID. |
| `decision` | `allowed` or `refused`. |
| `status`, `code`, `rule` | The HTTP status, the code of the refusal and the rule that refused. `code` and `rule` are `null` for an allowed call. |
| `token_status` | For an allowed token call: the age of the status list that the service read, or why it did not read one. |

A field of the identity holds a fact that the service verified. A token whose signature does not verify shows no `sub`, no `act` and no `delegation`.
No line holds a token, a DPoP proof, a JWT-SVID, the bytes of a certificate or the operator token.

### The line of a cloud call

The line of a call to a cloud system has three more fields, after the fields of the table, and two fields after them when the decider of the tenant is `opa`. Only a call to one of the four cloud routes of a tenant that exists has them. The line of each other call has the fields of the table and no other, so a file that holds raw lines of use cases 1 to 3 does not change.

| Field | Meaning |
|---|---|
| `decider` | What decides on the facts of a cloud call of this tenant: `builtin` (the decision of `src/cloud.ts`) or `opa` (Open Policy Agent). It is a fact of the tenant, so a line has it also when the host or the token refused the call. |
| `verdict_ref` | The escrow of the verdict record that the call named, as `<transaction hash>#<index>`. `null` when the plan has no verdict record. |
| `approval` | The attestation of the approval that the call named. `null` when the call named none. |
| `decision_id` | Only in a line of a tenant whose decider is `opa`. The id of the decision in the decision log of Open Policy Agent. `null` when it gave no decision for the call. |
| `policy_revision` | Only in a line of a tenant whose decider is `opa`. The revision of the bundle that decided: the SHA-256 of its policy file, as Open Policy Agent names it in its answer. `null` when it gave no decision for the call. |

- The two references are in the line after the body passed as a cloud request, and also on a refusal after that point. It is the point from which the line has `proposal_digest` in the log of the operator. Before that point each is `null`: a call that the token refused, a tenant with no assurer, a body that is not a cloud request and a document with no canonical form name no reference. The body is read after the token passed, so only a caller with a valid token for the system writes a reference into the log.
- **A reference says what the call named, and not that it is good.** `decision` and `code` say what the service decided. The line of a call that was refused with `approval_expired` names the approval that is expired. A plan that needs no approval can name one that the check refuses: the call is allowed, the line names that approval, and the resource names none. The resource of the state (`cloud.resources`) holds an approval only when the check passed it.
- `decision_id` and `policy_revision` are set together, from one answer of Open Policy Agent: a pass, or a refusal with a code of its list (the rule of the line is then `policy.<code>`). Both are `null` in a line of a call that was refused before it was asked, and in a line with the code `decider_unavailable`, with one exception: the rule `decider.pass_without_facts` names the decision that the service could not obey. A call that asked again, because the facts moved, names the last answer. A line with the rule `quota.exceeded` and a `decision_id` is a pass of the policy that the write refused.
- The line of a tenant whose decider is `builtin` has neither field, so the lines of such a tenant are as they were before these fields existed.
- The log of the tenant, the log of the operator and stdout show the same fields. `proposal_digest` stays a field of the log of the operator only.

The service writes four more lines. `listening` is the line of the start: it names the settings that are not secret. `opa` there is the address of Open Policy Agent, or `null`, and `ledger.marketplace_indexer` is the address of the marketplace indexer, or `null` for the default of `packages/buyer-core`. `verdict_source_fault` is the line of a read of the verdict check that failed: it has `at`, `source` (`identity gateway` or `escrow`) and `message`, the cause in at most 300 characters. The answer of the call does not show the cause. `stopping` and `stop_failed` are the lines of the stop. A failure of the service writes a line with the field `event` set to `error`.

## Settings

The service reads its settings from the environment at the start. A wrong value stops the start. The error names the variable. It never shows the operator token.

| Name | Required or default | Meaning |
|---|---|---|
| `MOCK_PUBLIC_BASE` | required | The https origin of the host of tokens, for example `https://mock.example.org`. No path, no query. |
| `MOCK_MTLS_BASE` | required | The https origin of the client-certificate host. It is another host than `MOCK_PUBLIC_BASE`. |
| `MOCK_OPERATOR_TOKEN` | required | The token of `POST /admin/tenants`: 32 to 128 characters of letters, digits and `. _ ~ + / = -`. It is the one secret of the service. |
| `IDENTITY_GATEWAY_URL` | `https://id.vector.apexfusion.org` | The origin of the identity gateway. |
| `VECTOR_OGMIOS_URL` | `https://ogmios.vector.mainnet.apexfusion.org` | The node that the checks of a delegation, of an approval and of a verdict record read. |
| `VECTOR_KOIOS_URL` | `https://v2.koios.vector.mainnet.apexfusion.org` | The indexer that the checks of a delegation, of an approval and of a verdict record read. |
| `VECTOR_MARKETPLACE_INDEXER_URL` | the default of `packages/buyer-core` | The https origin of the marketplace indexer. Only the verdict check reads it, for an escrow that was settled. With no value, the read goes to the address that `packages/buyer-core` has. |
| `VECTOR_IDENTITY_LEGACY_ROOT` | required | A published value of the identity registry deployment that the checks read. |
| `VECTOR_IDENTITY_CONFIG_SEED` | required | A published value of the same deployment. |
| `VECTOR_IDENTITY_POLICY_ID` | required | The policy that the two values give. The start checks it, so that a value with a typo stops the start. A read with the wrong deployment would find no delegation and no attestation, and the service would refuse every call. |
| `MOCK_OPA_URL` | none | The http origin of Open Policy Agent, for example `http://opa:8181`. It is the one setting that takes `http`, and it has a check of its own: no `https`, no user, no path, no query. With no value, the service refuses a request that makes a tenant whose decider is `opa`. The start does not call the address. |
| `PORT` | `9120` | The port of the service. |
| `HOST` | `127.0.0.1` | The address of the service. The image sets `0.0.0.0`. |

The operator token must be in `MOCK_OPERATOR_TOKEN` only. The start refuses a token that it finds in another setting.

## Start and stop

```sh
corepack pnpm --filter @vsa/mock-systems start
```

The production start wires the approval check and the verdict check of the use-case kit to the ledger, the gateway client and the clock of the service (`src/wiring.ts`). The start needs no answer of the gateway, the node or an indexer: the first call reads them.
A start for which the wiring gives no approval check, or no verdict check, **refuses**. It writes `[mock-systems] cannot start: ...` on stderr, opens no port and exits with 1. The real wiring always gives the two checks. A test can pass a wiring that gives none.

The image is built from the root of the repository:

```sh
docker build -f services/mock-systems/Dockerfile -t mock-systems .
```

The service in the image listens on `0.0.0.0:9120`. The compose file of the host publishes the port on `127.0.0.1` only. `GET /healthz` is the health check of the image.

The service stops on SIGTERM and on SIGINT. `docker stop` sends the first. A stop takes no new connection, closes the connections that are idle, and gives a call that runs 5 seconds.
The process then exits with 0. It exits with 1 when the stop fails.

## Tests

```sh
corepack pnpm --filter @vsa/mock-systems test
corepack pnpm --filter @vsa/mock-systems typecheck
```

The tests use no network, and they run no policy: `test/opa.test.ts` gives the service a stand-in for Open Policy Agent on `127.0.0.1` (`test/support/opa.ts`), and `test/policy.test.ts` reads the files of the folder `policy`. The real program runs by hand (`deploy/server/prove-mock-opa.mjs`). They run the service on `127.0.0.1`, with the stub gateway of `@vsa/id-kit/testing` and a ledger of fixture data from `packages/buyer-core`.
Most tests give the service a fake approval check, and the tests of the cloud systems give it a fake verdict check. Both exist in the test support only. The tests in `test/wiring.test.ts`, the last tests in `test/ranking.test.ts`, and the tests of the subject of an approval in `test/cloud.test.ts` run the real check of the kit on the fixture ledger: the member issues an approval as an attestation, and the check reads it.
The tests in `test/verdict-wiring.test.ts` run the real verdict check on the escrow fixtures of `packages/buyer-core`: the Policy Desk signs the receipt of a plan check, a settled escrow holds its hash, and a cloud call with that record makes a resource. Each rule of the check has a call that it refuses beside the call that passes, and a source that cannot be read is 503. `test/plan-drift.test.ts` compares the reader of a cloud request with the parser of the kit.

## What the service does not verify

- **An approval beyond the check of the kit.** The service takes the answer of the approval check as it is. It adds no check of an approval. The check reads the node and the indexer that the settings name, and it takes what they show as the state of the ledger. The service does not compare their answers with another source. A source that cannot be read gives 503 `approval_unavailable`, and never a pass.
- **A verdict record beyond the check of the kit.** The service takes the answer of the verdict check as it is, and adds the comparison of the organisation of the agent with the assurer of the tenant. The check reads the gateway, the node and the two indexers that the settings name, and it takes what they show as the state of the ledger. It verifies the receipt of the assurer and the form of the verdict. It does not verify the hire that the verdict names for its model decision, and it does not run the rules of the policy set again: a verdict is the word of the assurer. A source that cannot be read gives 503 `verdict_unavailable`, and never a pass.
- **The policy set of a verdict.** A cloud system records the hash of the policy set that a verdict names. It does not compare the hash with the policy store of the tenant.
- **The policy of Open Policy Agent.** The service obeys the answer of the program at `MOCK_OPA_URL`. It does not check which policy that program holds: it writes the revision of the answer into the log line, and it does not compare it with `CLOUD_POLICY_SHA256`. The revision is the text of the manifest of the bundle. A person writes it, and one test holds it to the policy file of the repository: a policy folder on a host with a changed `cloud.rego` and the old manifest still names the old revision. The service sends no credential to the program and asks for none.
- **An approval that a plan does not need.** A plan for development of the cost class `low` is taken with an approval that is not good. Its resource then names no approval.
- **A second use of a JWT-SVID.** A JWT-SVID can be used again within its lifetime. The service does not record the SVIDs that it saw.
- **The end of a token or an SVID.** A token is honoured up to 30 seconds after `exp`, and a JWT-SVID up to 30 seconds after its end. This is the clock difference that the verifier accepts. The check of the ledger still refuses an ended delegation in that time. An X.509-SVID gets no time after its end. At its start, a certificate is accepted 30 seconds early.
- **A key or an authority that the gateway removed.** The verifier reads the key set and the bundle every 300 seconds. While a new copy cannot be fetched, it uses its old copy for up to one hour after the last good read. So a key or an authority that the gateway removed stays trusted for up to one hour in that time.
- **The width of a delegation.** A delegation with the grant `*` on `*` covers every token route of every tenant, within the depth of the chain that each route takes. The organisation that delegates decides how wide its delegation is.
- **Where an SVID is honoured.** A JWT-SVID with two audiences is honoured at both. One X.509-SVID is honoured at every tenant whose organisation for that route is the organisation of the agent.
- **A second ranking.** The same ranking with the same approval can be written again. A ranking has no one-for-each rule.
- **A status list that is not read.** A status list that cannot be fetched (the gateway does not answer, or it answers with an error status), or that is over, does not refuse a token call. The log line says that the list was not read (`token_status`). A list that arrives and is not valid, for example a body that is not a list, refuses the call (401 `token_invalid`, rule `status.list`).
- **The client certificate.** The proxy proves that the client holds the key of its certificate. The service does not. So the service must be reachable through the proxy only. A client that reaches the service directly can send any `Client-Cert` header.
- **Direct clients.** Every process of the host that can open `127.0.0.1:9120` is a direct client. It can send the bytes of the certificate of any SVID with no key, and any `Host`. So the host runs nothing that is not trusted, the port is on the loopback address only, and no container shares the network of the service but the one of Open Policy Agent, which the same compose file runs: the stock program, which makes no call of its own, with a policy that cannot make one.
- **The data.** The data of the tenants is in memory. A restart of the service loses it.

## Source files

| File | Use |
|---|---|
| `src/app.ts` | The HTTP side, the order of a call and the log line. |
| `src/identity.ts` | The decisions about the caller: a token, an SVID and the top supplier. |
| `src/routes.ts` | The routes, the need of each route and the handler of each route. |
| `src/tenants.ts` | The tenants, the writes and the log of a tenant. |
| `src/documents.ts`, `src/validate.ts`, `src/seed.ts` | The readers of the bodies and of the seed, and the default data. |
| `src/approval.ts`, `src/wiring.ts` | The shape of the approval check and the decision on its answer, and the one place that wires the approval check and the verdict check of the use-case kit to the service, with the budgets of their reads. |
| `src/cloud.ts`, `src/verdict.ts` | The four cloud systems, the two deciders of a tenant and the built-in decision on the facts of a cloud call, and the shape of the verdict check with the decision on its answer. |
| `src/opa.ts` | The second decider: the input, the call to Open Policy Agent and the reading of its answer, and `CLOUD_POLICY_SHA256`. |
| `policy/cloud.rego`, `policy/.manifest` | The policy of the cloud systems for Open Policy Agent, and the manifest of its bundle. The image of the service does not hold them. |
| `src/config.ts`, `src/start.ts`, `src/index.ts`, `src/ledger.ts` | The settings, the start and the stop, the entry and the reads of the ledger. |
| `src/errors.ts` | The codes of the refusals and their statuses. |
