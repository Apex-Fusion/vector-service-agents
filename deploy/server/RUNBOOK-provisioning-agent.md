# Runbook: the Provisioning Agent on the agents host

This runbook tells the operator what to do, in order, to run the Provisioning Agent on the agents host. [README.md](README.md) gives the facts of the host: the folders, the ports and the DNS records. [RUNBOOK.md](RUNBOOK.md) gives the steps that every agent of the host shares. This runbook gives the steps of the Provisioning Agent.

Three rules hold for every step:

- A runtime keeps its jobs in memory, and the service keeps the slot of its job in memory. Never restart a container of the Provisioning Agent while a job runs (section "The restart rule").
- No command in this runbook prints a key or the token. Never add one that does.
- The host builds no image. CI publishes the images. The compose file names each one by its digest.

## What it is

The Provisioning Agent is the provider-side agent of use case 4 (cloud provisioning). A hirer sends it a request for one cloud resource, in plain words. The agent reads the catalogue and the quotas of the organisation at the developer portal, and its model chooses a template, a size and an environment. The agent writes the plan, hires the Policy Desk for a signed verdict on it, and returns the plan with the verdict. When the organisation has approved the plan, a specialist of the resource class sends it to the cloud system, and the answer of the cloud system is the result. Its capability is `platform.provision.plan.v1`.

It runs as two containers in one compose project, `provisioning-agent`: a runtime in front of a service. The runtime holds the supplier key, serves the advert, claims the escrow of the hirer and calls the service. The service holds the nine keys of the agent and does the work. It does one job at a time. It also serves the co-sign route, `POST /cosign/delegate`, outside the job slot. The three subagents, `catalog-reader`, `compute-provisioner` and `database-provisioner`, have no container and no endpoint: the service signs for each of them with its own two keys.

| Runtime | Container | Port on 127.0.0.1 | Host name | Advert model | Price (units) | Bonds (units) | Lock (units) |
|---|---|---|---|---|---|---|---|
| Provisioning | `provisioning-runtime` | 8114 | `mp-suppliers-provisioning.vector.apexfusion.org` | `provisioning-agent-v1` | 3 | 1 and 1 | 5 |

The service is the container `provisioning-service`, on `127.0.0.1:9110`. The lock of an advert is its price plus both bonds.

| Time | Value | Where |
|---|---|---|
| Window of the advert | 2,580,000 ms | `ADVERT_MAX_PROCESSING_MS` |
| Timeout of the runtime for the service | 2,460,000 ms | `SERVICE_TIMEOUT_MS` in the compose file |
| Deadline of a job in the service | 2,400,000 ms | the code of the service |

The deadline of a job is inside the timeout of the runtime with 60 seconds to spare, and the timeout is inside the window with 120 seconds to spare. The runtime refuses to boot with less than 60 seconds to spare. The escrow and the vault payment of a hirer stay locked up to the window, 43 minutes, when a job runs to its end. A job runs up to 2,400,000 ms. So every restart, every container that you create again and the back out wait until the runtime says `free` (section "The restart rule").

The operator pack (`scripts/operator`) makes the keys, the records, the stakes, the env files and the advert. It is not part of this deploy pack. Use its tasks in this order:

| Task | Result | When |
|---|---|---|
| `keys` | The keys of the use case. | First. |
| `fund` | Collateral and float for the wallets of the use case. | After key setup. |
| `register` | The agent record and the three subagent records, `catalog-reader`, `compute-provisioner` and `database-provisioner`. Register the other subjects of the use case in the same task. | Before the first start. Publish the required organisation TXT first. |
| `stake` | The Module-3 stake of the agent. | After registration. |
| `env` | The env files of the Provisioning Agent and the Policy Desk. It uses the configured folders and records of the whole use case. | Before service start and after advert posting. |
| `advert` | One advert for the Provisioning Agent. | When the service serves its final manifest and before the runtime starts. |

The service does not start without its nine keys, `AGENT_DID`, the three subagent DIDs and `POLICY_DESK_DID`. So the record of the Policy Desk exists before this service starts ([RUNBOOK-policy-desk.md](RUNBOOK-policy-desk.md)). The runtime needs its confirmed advert reference. See the [operator pack guide](../../scripts/operator/README.md) for the tasks.

This service makes no stake and no claim, and it files no challenge: it reads no Module-1 manifest, and it has no dispute code. A claim for a run is the work of the task `claim` of the operator pack.

A job needs the Policy Desk. A `propose` job hires it for the plan check, and the vault of the delegation of the hirer pays that hire. So a first run needs the Policy Desk with an active advert, and a mock tenant with its organisations and its policy set. Use the task `tenant` of the operator pack. For a manual tenant setup, use RUNBOOK.md, step 6, "Make or reset a tenant".

The status word of the agent is `proposed`, in lower case. It stays `proposed` until the first live run. `AGENT_STATUS_CHIP` in the env file holds it.

The order of the work:

1. Make the DNS record.
2. Put the files in the folder, and make the env file.
3. Pull the images, and pin them in the compose file.
4. Check the compose file.
5. Start the service.
6. Add the Caddy block, and check the public name.
7. Post the advert.
8. Start the runtime.

Section "The start order" gives the steps 5 to 8.

## The files

| File | Use |
|---|---|
| `docker-compose.provisioning-agent.yml` | The compose project: a runtime and a service, the images by digest, the ports on `127.0.0.1`, and the keys that each container must not hold. |
| `.env.provisioning-agent.example` | The settings of both containers: the supplier lines, the nine keys of the service, the token and the published values. Names, placeholders and published values only. |
| `Caddyfile.provisioning-agent.snippet` | The host block, between two markers. |
| `RUNBOOK-provisioning-agent.md` | This runbook. |
| `.env.provisioning-agent` | Made on the host from the example. The service and the runtime both read it. |

The four files of the pack are in `deploy/server`. The env file holds ten keys and a token. It never enters git, and it has mode 600.

## The memory gate

Before each container start, `MemAvailable` must be at least 1,024 MiB. The gate holds for each of the two containers, and for each container that you create again. Check it with this command:

```sh
awk '/^MemAvailable:/ { mib = int($2 / 1024); word = (mib >= 1024) ? "ok" : "stop"; print word, mib, "MiB available" }' /proc/meminfo
```

Start no container while it prints `stop`. When it prints `stop`, no container starts: report the line that it printed, and stop the work here. Do not stop a container of another agent to make room, and do not lower a limit in the compose file. The section "The host" of [README.md](README.md) gives the planning sizes of a runtime and of a service, and what the other agents of the host leave free.

Read the real size of each container of the Provisioning Agent after its first start (section "The checks"), and write it down. Read it again with `docker stats` during the first `propose` job: the service builds a sub-delegation, hires a model two times and hires the Policy Desk. Write that figure down too.

## The DNS record

Make one A record in the DNS zone of the agents. The record is DNS only, and it points at the public IPv4 address of the host:

- `mp-suppliers-provisioning.vector.apexfusion.org`

Check the name against a public resolver:

```sh
dig +short mp-suppliers-provisioning.vector.apexfusion.org A @1.1.1.1
```

The answer must be the address of the host and nothing else. The address of a proxy means that the record is proxied: change it to DNS only. A proxy ends TLS before Caddy, and it replaces the body of an error answer. A job that the service ends answers 200 with its `reason`. When the runtime cannot finish a job, it answers 502 with a JSON body, and the buyer needs that body. Caddy gets the certificate of a name when it loads the block of the name, so the record must resolve first.

## The folder

The folder of the Provisioning Agent is `/srv/agents/provisioning-agent`. It belongs to the service user, `agents`, with mode 750. Make it with `install -d`. Do not use the set-up script of the host: it refuses to run on a host that already runs agents. The first command makes the folder. Run the third command in the folder that holds the files of `deploy/server` (the folder `agents-server` of RUNBOOK.md, step 2):

```sh
sudo install -d -m 750 -o agents -g agents /srv/agents/provisioning-agent
sudo stat -c '%a %U:%G %n' /srv/agents/provisioning-agent
sudo install -m 644 -o agents -g agents docker-compose.provisioning-agent.yml .env.provisioning-agent.example /srv/agents/provisioning-agent/
```

The output of `stat` must be `750 agents:agents /srv/agents/provisioning-agent`.

## The env file

Make the env file as the service user, with mode 600. The service and the runtime both read it:

```sh
sudo -u agents -H bash
cd /srv/agents/provisioning-agent
umask 077
cp .env.provisioning-agent.example .env.provisioning-agent
```

The task `env` makes this file from its example and fills the managed lines. The commands of this section are the manual way.

The keys come from the operator pack, and the key rules of RUNBOOK.md (section "Keys") hold for them. A key is never typed in a shell, and no command here prints one. There are ten keys, and all ten are different:

- The supplier key goes in the four `SUPPLIER_` lines. It is the key of the runtime. The service reads only the two public lines, `SUPPLIER_PKH` and `SUPPLIER_PUB_KEY_HEX`: the compose file blanks `SUPPLIER_PRIV_KEY_HEX` for the service.
- The nine keys of the service go in nine lines. `PROVISIONING_SERVICE_PRIV_KEY_HEX` is the service key. It pays the model hires. `PROVISIONING_DELEGATION_1_PRIV_KEY_HEX` and `PROVISIONING_DELEGATION_2_PRIV_KEY_HEX` are the keys that a delegation of a hirer names. Each one pays the plan check from the vault of that delegation, and signs the Delegate and the Undelegate of each sub-delegation of a job. Each subagent has two keys, an authentication key and a delegation key: `CATALOG_READER_AUTH_PRIV_KEY_HEX` and `CATALOG_READER_DELEGATION_PRIV_KEY_HEX`, the same two lines for `COMPUTE_PROVISIONER` and for `DATABASE_PROVISIONER`. A subagent holds no funds of its own. The compose file blanks all nine lines for the runtime.
- Each key has a line for its key hash after it, `PROVISIONING_SERVICE_PKH` and so on. The line is public and optional. When it has a value, the service checks it against the key at start.

The service pays from three of its keys: the service key and the two delegation keys. The six keys of the three subagents pay nothing: the wallet of the delegation key of the job pays the Delegate and the Undelegate of each subagent. So the four paying keys have four wallets: the supplier key of the runtime and those three. Each wallet needs two transfers. The first is one pure output of 5 units, alone, as collateral. The second is a float for the fees of its jobs. A wallet that gets both in one transfer can have its collateral merged into change by an ordinary transaction. The price and the bonds of the plan check come from the vault of the hirer, and not from a wallet of the agent.

Make the token, and write it into the file. The command prints nothing:

```sh
sed -i "s|^SERVICE_AUTH_HEADER=.*|SERVICE_AUTH_HEADER=\"Bearer $(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')\"|" .env.provisioning-agent
```

Fill the other lines with an editor:

- `OPERATOR_CONTACT` (the contact address that the live agents publish; the operator types it, and no file of the repository holds it), `AGENT_DID`, `CATALOG_READER_DID`, `COMPUTE_PROVISIONER_DID`, `DATABASE_PROVISIONER_DID`, `POLICY_DESK_DID`, `MOCK_PUBLIC_BASE` and `MOCK_MTLS_BASE`. The task `env` takes the contact from the setting `OPERATOR_CONTACT`. Use the four different DIDs of the agent and its subagents. `POLICY_DESK_DID` is the DID of the record of the Policy Desk, `AGENT_DID` in `.env.policy-desk`. It is a fifth DID, and the manifest publishes it.
- `AGENT_ID`: the 64 hex characters of the agent record, the part of `AGENT_DID` after `did:vector:`. `ADVERT_REF` stays empty until the advert exists (section "The start order", step 5).
- `COSIGN_ALLOWLIST`: the key hashes of the principals whose delegation the co-sign route may co-sign, separated by commas. The empty line holds nobody, and the route then signs for nobody. A change to this line needs the service created again (section "The restart rule").
- `AGENT_STATUS_CHIP` stays `proposed` until the first live run. `FAULT_MODE` and `PAUSE_BEFORE_PROVISION_MS` stay empty (section "The fault switch").
- Leave every other line as it is. The comments in the example say what each line does.

The service reads the settings in this table, and the runtime reads the lines of the supplier key and of the chain. Each setting has a line in the example, or the compose file sets it:

| Settings | What to do |
|---|---|
| The nine key lines `PROVISIONING_SERVICE_PRIV_KEY_HEX`, `PROVISIONING_DELEGATION_1_PRIV_KEY_HEX`, `PROVISIONING_DELEGATION_2_PRIV_KEY_HEX`, `CATALOG_READER_AUTH_PRIV_KEY_HEX`, `CATALOG_READER_DELEGATION_PRIV_KEY_HEX`, `COMPUTE_PROVISIONER_AUTH_PRIV_KEY_HEX`, `COMPUTE_PROVISIONER_DELEGATION_PRIV_KEY_HEX`, `DATABASE_PROVISIONER_AUTH_PRIV_KEY_HEX` and `DATABASE_PROVISIONER_DELEGATION_PRIV_KEY_HEX` | Write each key with a command that prints nothing. |
| The nine key hash lines `PROVISIONING_SERVICE_PKH`, `PROVISIONING_DELEGATION_1_PKH`, `PROVISIONING_DELEGATION_2_PKH`, `CATALOG_READER_AUTH_PKH`, `CATALOG_READER_DELEGATION_PKH`, `COMPUTE_PROVISIONER_AUTH_PKH`, `COMPUTE_PROVISIONER_DELEGATION_PKH`, `DATABASE_PROVISIONER_AUTH_PKH` and `DATABASE_PROVISIONER_DELEGATION_PKH` | Optional. Write the key hash of the key before it, or leave the line empty. |
| `SERVICE_AUTH_HEADER` | The token: make it with the command above. |
| `SUPPLIER_PRIV_KEY_HEX`, `SUPPLIER_PUB_KEY_HEX`, `SUPPLIER_PKH`, `SUPPLIER_ADDRESS` | The supplier key of the runtime: write all four. |
| `OPERATOR_CONTACT`, `AGENT_DID`, `CATALOG_READER_DID`, `COMPUTE_PROVISIONER_DID`, `DATABASE_PROVISIONER_DID`, `POLICY_DESK_DID`, `AGENT_ID` | Fill each one, as above. |
| `MOCK_PUBLIC_BASE`, `MOCK_MTLS_BASE` | Fill each one, as above. |
| `COSIGN_ALLOWLIST` | Fill it with the principals, or leave it empty. |
| `ADVERT_REF` | Empty until the advert exists. |
| `IDENTITY_POLICY_ID`, `IDENTITY_ADDRESS`, `VECTOR_IDENTITY_LEGACY_ROOT`, `VECTOR_IDENTITY_CONFIG_SEED`, `VECTOR_IDENTITY_ESCROW_REF_UTXO`, `VECTOR_IDENTITY_VAULT_REF_UTXO`, `VECTOR_IDENTITY_DELEGATION_REF_UTXO`, `IDENTITY_ESCROW_REF_UTXO`, `IDENTITY_ADVERT_REF_UTXO` | The identity registry: leave them as the example has them. |
| `NETWORK_ID`, `OGMIOS_URL`, `VECTOR_ZERO_TIME_MS`, `LIVE_CHAIN`, `ESCROW_REF_UTXO`, `ADVERT_REF_UTXO` | The chain, for the runtime: leave them as the example has them. |
| `VECTOR_OGMIOS_URL`, `VECTOR_KOIOS_URL`, `VECTOR_SUBMIT_URL`, `VECTOR_MARKETPLACE_INDEXER_URL`, `IDENTITY_GATEWAY_URL` | Leave them empty: the code has the defaults of Vector mainnet. |
| `ADVERT_PRICE_LOVELACE`, `ADVERT_MAX_PROCESSING_MS` | The terms of the advert: leave them as the example has them. |
| `AGENT_VERSION`, `AGENT_STATUS_CHIP`, `AGENT_STATUS_SINCE`, `ADVERT_EXPLORER_URL` | The manifest: leave them as the example has them. |
| `LLM_MODEL_ALLOWLIST`, `LLM_MAX_PRICE_LOVELACE`, `LLM_MAX_SUPPLIER_BOND_LOVELACE`, `LLM_MAX_BUYER_BOND_LOVELACE`, `CHECK_MAX_PRICE_LOVELACE`, `CHECK_MAX_SUPPLIER_BOND_LOVELACE`, `CHECK_MAX_BUYER_BOND_LOVELACE` | The limits of the hires: leave them as the example has them. |
| `COSIGN_MAX_CONCURRENT`, `COSIGN_MAX_FUTURE_MS`, `COSIGN_LEDGER_TIMEOUT_MS` | The limits of the co-sign route: leave them empty. |
| `FAULT_MODE`, `PAUSE_BEFORE_PROVISION_MS` | The fault switch and the wait of one of its values: empty (section "The fault switch"). |
| `PORT`, `HOST`, `PROVISIONING_STATE_DIR` | The compose file sets them. Do not write them in the env file. |

Then check the file. No command here prints a secret. The first prints the mode and the owner:

```sh
stat -c '%a %U:%G %n' .env.provisioning-agent
```

It must print `600 agents:agents .env.provisioning-agent`. The next command lists the lines of the file that still hold a placeholder. It prints the line number and the name, never the value. It must print nothing:

```sh
grep -nE '^[A-Z0-9_]+=.*<[^>]*>' .env.provisioning-agent | cut -d= -f1
```

This command prints the name of each required line that is empty. It must print nothing:

```sh
for name in SUPPLIER_PRIV_KEY_HEX SUPPLIER_PUB_KEY_HEX SUPPLIER_PKH SUPPLIER_ADDRESS PROVISIONING_SERVICE_PRIV_KEY_HEX PROVISIONING_DELEGATION_1_PRIV_KEY_HEX PROVISIONING_DELEGATION_2_PRIV_KEY_HEX CATALOG_READER_AUTH_PRIV_KEY_HEX CATALOG_READER_DELEGATION_PRIV_KEY_HEX COMPUTE_PROVISIONER_AUTH_PRIV_KEY_HEX COMPUTE_PROVISIONER_DELEGATION_PRIV_KEY_HEX DATABASE_PROVISIONER_AUTH_PRIV_KEY_HEX DATABASE_PROVISIONER_DELEGATION_PRIV_KEY_HEX SERVICE_AUTH_HEADER OPERATOR_CONTACT AGENT_DID CATALOG_READER_DID COMPUTE_PROVISIONER_DID DATABASE_PROVISIONER_DID POLICY_DESK_DID AGENT_ID MOCK_PUBLIC_BASE MOCK_MTLS_BASE; do
  [ -n "$(sed -n "s/^$name=//p" .env.provisioning-agent | tr -d '"')" ] || echo "empty: $name"
done
```

These commands print the length of the value of each key line and of some other lines, never the value:

```sh
awk -F= '/^(SUPPLIER_PRIV_KEY_HEX|SUPPLIER_PUB_KEY_HEX|SUPPLIER_PKH|SUPPLIER_ADDRESS|ADVERT_REF|AGENT_ID)=/ { printf "%s=%d ", $1, length($2) }' .env.provisioning-agent; printf '\n'
awk -F= '/^(PROVISIONING_SERVICE|PROVISIONING_DELEGATION_1|PROVISIONING_DELEGATION_2|CATALOG_READER_AUTH|CATALOG_READER_DELEGATION|COMPUTE_PROVISIONER_AUTH|COMPUTE_PROVISIONER_DELEGATION|DATABASE_PROVISIONER_AUTH|DATABASE_PROVISIONER_DELEGATION)_(PRIV_KEY_HEX|PKH)=/ { printf "%s=%d\n", $1, length($2) }' .env.provisioning-agent
```

The first line must say `SUPPLIER_PRIV_KEY_HEX=64 SUPPLIER_PUB_KEY_HEX=64 SUPPLIER_PKH=56 SUPPLIER_ADDRESS=58 AGENT_ID=64 ADVERT_REF=0`. After step 5 of "The start order", `ADVERT_REF` has 66 characters. Each key line of the service must say 64. Each key hash line says 56, or 0 when you leave it empty.

No two keys may be one key. The service stops at start when two keys are equal, or when a key of the service is the supplier key. This command prints a key hash that stands twice among the key hash lines. It must print nothing:

```sh
sed -n 's/^\(SUPPLIER\|PROVISIONING_SERVICE\|PROVISIONING_DELEGATION_1\|PROVISIONING_DELEGATION_2\|CATALOG_READER_AUTH\|CATALOG_READER_DELEGATION\|COMPUTE_PROVISIONER_AUTH\|COMPUTE_PROVISIONER_DELEGATION\|DATABASE_PROVISIONER_AUTH\|DATABASE_PROVISIONER_DELEGATION\)_PKH=\(..*\)$/\2/p' .env.provisioning-agent | sort | uniq -d
```

## The images

CI builds the service image and reuses [the pinned runtime image](README.md#the-runtime-image). CI publishes both under `:latest` and `:<full git commit sha>`. Use the tag of a reviewed commit with a successful `publish` job. The service image is `ghcr.io/apex-fusion/vector-service-agents/provisioning-agent`. The runtime image is `ghcr.io/apex-fusion/vector-service-agents/agent-runtime`.

The pull needs no login when the package is public. If the answer says `denied`, the package is private: make it public in the settings of the package, or log in to `ghcr.io` with a token that has the scope `read:packages`. RUNBOOK.md (step 6, "Run the mock service") does the same for the mock service.

Pull both images. Put each digest in `docker-compose.provisioning-agent.yml`. The `sed` command changes the file only when the digest has 64 characters:

```sh
cd /srv/agents/provisioning-agent
REPO=ghcr.io/apex-fusion/vector-service-agents
COMMIT=<full git commit sha>
for image in provisioning-agent agent-runtime; do
  docker pull "$REPO/$image:$COMMIT"
  DIGEST=$(docker image inspect --format '{{index .RepoDigests 0}}' "$REPO/$image:$COMMIT" | sed 's/^.*@sha256://')
  if [ "${#DIGEST}" = 64 ]; then sed -i -E "s#($image@sha256:)(<digest>|[0-9a-f]{64})#\1$DIGEST#" docker-compose.provisioning-agent.yml; else echo "no digest for $image: the compose file is not changed"; fi
done
grep -E '^    image: ' docker-compose.provisioning-agent.yml
```

The last command must print two `image:` lines with 64 hex digits. If a line still holds `<digest>`, compose refuses to start (`invalid reference format`).

## Check the compose file

First look at the file as compose renders it. Do it in a scratch folder with a stand-in env file, never in the folder of the real env file: the real file holds keys, and `docker compose config` prints the values of the env file into its output.

```sh
scratch=$(mktemp -d)
cp docker-compose.provisioning-agent.yml "$scratch/"
cp .env.provisioning-agent.example "$scratch/.env.provisioning-agent"
(cd "$scratch" && docker compose -f docker-compose.provisioning-agent.yml config | grep -E '^name:|image:|container_name:|host_ip:|published:|target:')
rm -r "$scratch"
```

The output must show the project `provisioning-agent`, two containers, and each port with `host_ip: 127.0.0.1`. The published ports are 8114 and 9110. The `target: /data` is the volume `provisioning-state` of the service. No network or build is in the file.

Then check the file with the real env file. This command prints nothing when the file is right. It stops with a message when the env file is missing:

```sh
docker compose -f docker-compose.provisioning-agent.yml config --quiet
```

The command does not look at the digests. This one does. It must print `0`:

```sh
grep -c '@sha256:<digest>' docker-compose.provisioning-agent.yml
```

## The start order

Run each `docker compose` command as the service user, in `/srv/agents/provisioning-agent`. Each start follows the memory gate. When the gate prints `stop`, start nothing, and stop the work at that step.

1. Pass the memory gate (section "The memory gate"). Start the service. This command also makes the network `provisioning-agent_default` and the volume `provisioning-state`:

   ```sh
   docker compose -f docker-compose.provisioning-agent.yml up -d service
   ```

2. Wait 30 seconds. Check the service:

   ```sh
   curl -fsS http://127.0.0.1:9110/healthz
   docker logs --tail 20 provisioning-service
   ```

   The first command prints `{"ok":true}`. The log has the line `[provisioning-agent] listening on 0.0.0.0:9110; manifest <hash>; wallets (service, delegation 1, delegation 2) <three addresses>; state directory /data`. The service asks the node for the start time of the chain at start, so the start takes some seconds. If the container starts again and again, the log says why: read the failure table.

3. Join the Caddy container to the network, and add the block of the host name (section "The Caddy block"). The DNS record must resolve to the host first.
4. Check the public name, and take the hash of the manifest (section "The checks"). It is the `manifest` value of the line of step 2, and it is the `detail_hash` of the advert.
5. Post the advert with the task `advert` of the operator pack. It uses the served manifest and the supplier key of the runtime, with the `AGENT_ID` of the agent record. The manual way is the hosted tools of the Vector marketplace. The terms of the advert are:
   - the capability `platform.provision.plan.v1`;
   - the model `provisioning-agent-v1`;
   - the price 3 units, with a supplier bond of 1 unit and a buyer bond of 1 unit;
   - the window 2,580,000 ms;
   - `endpoint_url`: the origin of the host name, `https://mp-suppliers-provisioning.vector.apexfusion.org`;
   - `detail_uri`: that origin and `/agent.json`;
   - `detail_hash`: the hash of step 4.

   The task `advert` posts the adverts of the use case in the order of its data, the Provisioning Agent first. In the manual flow the operator chooses the order. Both adverts must be active before the first hire: a hirer can post an escrow as soon as this advert is active, and a `propose` job fails with `policy_desk_not_listed` while the Policy Desk has no active advert ([RUNBOOK-policy-desk.md](RUNBOOK-policy-desk.md)).

   Keep the Post transaction hash in the deployment record before waiting for confirmation. Verify its output on the ledger. If confirmation is unknown, stop here and check the same hash. Do not post another advert.
   After a confirmed pack post, run `env` again to set `ADVERT_REF`. In the manual flow, set the existing `ADVERT_REF` in `.env.provisioning-agent` to the confirmed `<transaction hash>#<output index>`. Do not append a second `ADVERT_REF` or print the rest of the file.

   A change to the manifest needs retirement and a new advert. The pack does not replace one selected listing. `env --replace-advert` copies only the reference that `advert` already recorded in the facts after a confirmed post. See [Advert replacement](../../scripts/operator/README.md#advert-replacement) for the limits of the default stream and a new run label.

   To replace this listing manually, confirm retirement of the old advert before you post again. Post with the new manifest hash. Verify the new output on the ledger. Set the confirmed reference in the existing `ADVERT_REF` line. Create the runtime again with `up -d --no-deps --force-recreate runtime` under the restart rule. A runtime with a retired reference refuses with 503 `advert_not_active`.
6. Start the runtime. Pass the memory gate first. After the start, wait 30 seconds, and check that the runtime is up and says `free`:

   ```sh
   docker compose -f docker-compose.provisioning-agent.yml up -d --no-deps runtime
   curl -fsS http://127.0.0.1:8114/healthz
   curl -s http://127.0.0.1:8114/status
   ```

   The option `--no-deps` keeps compose from touching the service: a start of the runtime never creates the service again.
   Read `GET /capability` on port 8114. Require HTTP 200 and an `advert_ref` equal to the confirmed output reference from step 5. A different reference or no answer is not ready for a hire.
7. Run the other checks of section "The checks".

## The checks

Each command only reads. None prints a secret.

1. The two containers answer on the loopback address. Each command prints `{"ok":true}`:

   ```sh
   for port in 8114 9110; do printf '%s: ' "$port"; curl -fsS --max-time 5 "http://127.0.0.1:$port/healthz"; printf '\n'; done
   ```

2. The runtime says `free`. The word `working` means that a job runs:

   ```sh
   curl -s --max-time 5 http://127.0.0.1:8114/status || printf 'no answer'
   ```

3. No container of the Provisioning Agent has a public port. The command must print `ok: no public port of the Provisioning Agent`:

   ```sh
   docker ps --filter name='^provisioning-' --format '{{.Names}} {{.Ports}}' | grep -E '0\.0\.0\.0:|\[::\]:' && echo 'PUBLIC PORT FOUND' || echo 'ok: no public port of the Provisioning Agent'
   ```

   If a port is public, stop the container. Write `127.0.0.1:` before the port in the compose file, and start the container again.

4. The runtime holds no key of the service, and the service holds no supplier key. Each command prints `blank`:

   ```sh
   docker exec provisioning-runtime sh -c 'test -z "$PROVISIONING_SERVICE_PRIV_KEY_HEX$PROVISIONING_DELEGATION_1_PRIV_KEY_HEX$PROVISIONING_DELEGATION_2_PRIV_KEY_HEX$CATALOG_READER_AUTH_PRIV_KEY_HEX$CATALOG_READER_DELEGATION_PRIV_KEY_HEX$COMPUTE_PROVISIONER_AUTH_PRIV_KEY_HEX$COMPUTE_PROVISIONER_DELEGATION_PRIV_KEY_HEX$DATABASE_PROVISIONER_AUTH_PRIV_KEY_HEX$DATABASE_PROVISIONER_DELEGATION_PRIV_KEY_HEX" && echo blank || echo NOT BLANK'
   docker exec provisioning-service sh -c 'test -z "$SUPPLIER_PRIV_KEY_HEX" && echo blank || echo NOT BLANK'
   ```

5. The advert has the hash of the manifest. Run this command from a checkout of this repository, on any machine. It needs no key. It prints one line of JSON with the `detail_uri`, the `detail_hash` and the number of bytes:

   ```sh
   node scripts/manifest-hash.mjs https://mp-suppliers-provisioning.vector.apexfusion.org
   ```

   The `detail_hash` must be the `manifest` value in the line `listening on` of the service. After the advert exists, the `detail_hash` of the advert must be this value. If it is not, retire the advert and post a new one with this hash. Then write the new reference into `ADVERT_REF` of `.env.provisioning-agent`, and create the runtime again with `up -d --no-deps --force-recreate runtime` (section "The restart rule"). A runtime that keeps the reference of the retired advert refuses every job with 503 `advert_not_active`.

6. The runtime serves its card. The first command prints one JSON document with the interface `https://mp-suppliers-provisioning.vector.apexfusion.org/v1/job`. The second prints `200`:

   ```sh
   curl -fsS https://mp-suppliers-provisioning.vector.apexfusion.org/.well-known/agent-card.json
   curl -fsS -o /dev/null -w '%{http_code}\n' https://mp-suppliers-provisioning.vector.apexfusion.org/
   ```

7. The co-sign route reaches the service. The call holds no transaction, so it signs nothing. The answer is `400` with the code `bad_shape`. Another answer means that Caddy does not send the path to the service (section "The Caddy block"):

   ```sh
   curl -sS -w '\n%{http_code}\n' -X POST -H 'Content-Type: application/json' --data '{}' https://mp-suppliers-provisioning.vector.apexfusion.org/cosign/delegate
   ```

8. Read the size of each container, and the memory that is left. Write the figures down:

   ```sh
   docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' provisioning-runtime provisioning-service
   awk '/^MemAvailable:/ { print int($2 / 1024), "MiB available" }' /proc/meminfo
   ```

## The Caddy block

Caddy runs in a container on the host. `<caddy container>` is the name of that container. `<caddyfile>` is the one file on the host that the container mounts as `/etc/caddy/Caddyfile`. The block is in `Caddyfile.provisioning-agent.snippet`, between the two lines `# provisioning-agent vhosts (BEGIN)` and `# provisioning-agent vhosts (END)`. It holds one host block. It sends `/agent.json` and `/cosign/delegate` to `provisioning-service:9110`, and every other path to `provisioning-runtime:8080`. The name must be a DNS only record that resolves to the host (section "The DNS record").

Only this way works for this pack. Its upstreams are container names, so only a Caddy container on the network of the project resolves them. A folder of snippets does not fit, and Caddy on the host cannot resolve the names.

1. Join the Caddy container to the network of the project. Compose makes the network when it starts the service. Do it once, and again after each new Caddy container. The second command must list `<caddy container>` and `provisioning-service`, and also `provisioning-runtime` after step 6 of "The start order". The network lists the runtime only after that step:

   ```sh
   docker network connect provisioning-agent_default <caddy container>
   docker network inspect provisioning-agent_default --format '{{range .Containers}}{{.Name}} {{end}}'
   ```

2. Keep a copy of the file, and check that it has no block of the Provisioning Agent yet. The second command must print `0`:

   ```sh
   cp -p <caddyfile> <caddyfile>.before-provisioning-agent
   grep -c '^# provisioning-agent vhosts (BEGIN)$' <caddyfile>
   ```

3. Add the block to the end of the file, in place. Append to the file: do not replace it. The container mounts one file, and a mount follows the inode of that file. A new file that takes its place has another inode, and the container does not see it. Run this in the folder that holds `Caddyfile.provisioning-agent.snippet`:

   ```sh
   sed -n '/^# provisioning-agent vhosts (BEGIN)$/,/^# provisioning-agent vhosts (END)$/p' Caddyfile.provisioning-agent.snippet >> <caddyfile>
   ```

4. Validate the whole file in the Caddy container. The answer must say `Valid configuration`. Then reload Caddy:

   ```sh
   docker exec <caddy container> caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
   docker exec <caddy container> caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
   ```

   If the validation fails, write the old file back, in place, and read the error:

   ```sh
   cat <caddyfile>.before-provisioning-agent > <caddyfile>
   ```

   Do not leave a file that fails to validate on the host. A new Caddy container reads that file, and it does not start with it. Never restart Caddy: a restart cuts the connections that are open. A reload keeps them.
5. Watch the certificate. The log must say `certificate obtained successfully` for the name:

   ```sh
   docker logs --since 5m <caddy container> 2>&1 | grep -E 'certificate obtained|error'
   ```

To replace the block after a change, remove it, and then add it again. To remove it, write the file without the lines from `# provisioning-agent vhosts (BEGIN)` to `# provisioning-agent vhosts (END)`, in place. Then validate and reload as in step 4:

```sh
sed '/^# provisioning-agent vhosts (BEGIN)$/,/^# provisioning-agent vhosts (END)$/d' <caddyfile> > caddyfile.new
cat caddyfile.new > <caddyfile>
```

## The restart rule

A runtime keeps its jobs in memory. The service keeps the slot of its job, and the slot that a go of the check before the Claim reserves for 120 seconds, in memory too. A restart of a container of the Provisioning Agent cuts the job that runs, and a job under escrow can then fail for the buyer. The escrow and the vault payment of the hirer then stay locked up to the window of the advert, 2,580,000 ms (43 minutes). The records on the volume stay: the janitors of the next start reclaim the escrows that a cut job left, and end its sub-delegations. A restart during a run is forbidden.

These actions are restarts of a container: `docker restart`, `docker compose restart`, `docker compose up -d --force-recreate`, `docker compose up -d` after a change of an image or of the env file, a reboot of the host and a power-off. These are not restarts: a reload of Caddy, a change of the Caddy block, and the first start of a container.

The service does not say anything about its slot, and a job can start at any time. So every restart has three steps, in this order, and the third follows the second with no pause:

1. Wait 2 minutes after the last job. A go of the check before the Claim keeps the slot for 120 seconds. After the wait, no slot is held for a job that has not started.
2. Check that the runtime says `free`. The word `working` means that a job runs: do not restart, wait for the job to end, and begin again at step 1.
3. Run the `up` command at once. Never check first and then wait: a job that starts in a wait after the check is cut.

This command does the three steps without a gap. It waits 2 minutes, checks `/status`, and creates the container only when the runtime says `free`. A container reads its env file when it is created, so use the command after each change of the env file. Use the name of the compose service: `service` or `runtime`:

```sh
sleep 120; if curl -s --max-time 5 http://127.0.0.1:8114/status | grep -q '"status":"free"'; then docker compose -f docker-compose.provisioning-agent.yml up -d --no-deps --force-recreate service; else echo 'the runtime does not say free: nothing was restarted'; fi
```

When the command prints the last words, nothing was restarted. Run it again after the job ends. The stop of section "Back out" follows the same three steps.

The runtime says `free` when it holds no job of its own. When the runtime hangs up on a job, the service stops that job at its next step, and a step that has started runs to its end. Such a step is a plan check that has paid, which runs up to its reserve of 1,260,000 ms (21 minutes), or the end of a sub-delegation. So the service can still work after the runtime says `free`. Before a restart of the service:

1. Read the log: `docker logs --tail 20 provisioning-service`. The service logs the end of each job with the line `<operation> done in <ms> ms`.
2. When a job is still open, wait for that line.
3. Then run the command above.

The allowlist of the co-sign route is an env line: `COSIGN_ALLOWLIST` in `.env.provisioning-agent`. The service reads it at start, so a new principal needs the service created again, with the command above. The register of the keys that a co-signed delegation uses is on the volume, so a restart does not free a key that was used. A call to the route that arrives while the service stops gets no answer: the caller asks again.

A change to `SERVICE_AUTH_HEADER` needs the service and the runtime created again, so that the two hold one value. Write `service runtime` in place of `service` in the command: one command creates both. A new image is a restart too: pin it as in section "The images", and create only the containers that use it, with the same command.

A stop of the service waits up to 300 seconds for the job that runs. Compose waits 330 seconds before it kills the container: the 30 seconds more are for the service to log a job that it abandoned, and to exit. The 330 seconds cover that wait only. A job runs up to 2,400,000 ms, so never stop the service while the runtime says `working`. A runtime has the default grace period of 10 seconds, so never stop a runtime that says `working`.

Never restart Caddy. Reload it (section "The Caddy block").

## The fault switch

The service reads `FAULT_MODE` one time, when it starts. The line is empty for a clean run. The three other values are `route_wrong_class`, `swap_plan_after_approval` and `pause_before_provision`. Any other value stops the start (section "The failure table").

Each value is for a failure run only, and each acts in `execute` only. The switch changes what the job sends and never a check, and each value shows a refusal of a cloud system:

| Value | What the agent does | What the run sees |
|---|---|---|
| `route_wrong_class` | The specialist of the other resource class sends the plan. Its token covers only the cloud system of its own class. | `refused_by_system` with the reason `not_covered`, exit state `Rejected`. |
| `swap_plan_after_approval` | The agent replaces the approved plan by a larger one and keeps the approval. It hires the Policy Desk a second time for the larger plan, from the vault of the delegation. | `refused_by_system` with the reason `approval_digest_mismatch`, exit state `Rejected`. |
| `pause_before_provision` | The specialist waits between its token and its call to the cloud system, for the time of `PAUSE_BEFORE_PROVISION_MS`. The hirer ends the delegation in that time. | `refused_by_system` with the reason `delegation_ended`, exit state `Cancelled`. |

A run of `swap_plan_after_approval` needs a request with an approval, for a plan that has a larger size, and the vault must hold the lock of a second plan check. Without these the job ends `failed` with a reason that starts with `swap_`, and the agent makes no call to the cloud system. `PAUSE_BEFORE_PROVISION_MS` is a whole number of milliseconds from 1000 to 240000. An empty line keeps 120000.

1. Create the service again only when the runtime says `free`, and never during a run. Write the value in the line `FAULT_MODE=` of `.env.provisioning-agent` first. After the run, write `FAULT_MODE=` again, and create the service again once more.
2. Create the service again with the command of section "The restart rule". An env change needs a new container: a restart does not read the file. The runtime does not read the switch, so the service is the one container to create again.
3. Read the switch from the running container, never from the file. The command prints the value between brackets and prints nothing else:

   ```sh
   docker exec provisioning-service sh -c 'printf "FAULT_MODE=[%s]\n" "$FAULT_MODE"'
   ```

   A clean run needs `FAULT_MODE=[]`. A failure run needs the value of the run between the brackets. Do this check before each run.

The manifest does not hold the value of the switch, so a change of the switch never changes the hash of the manifest, and the advert stays as it is. The result of every job carries the member `fault_mode`. It is the empty text in a clean run, and it is the value of the switch in a failure run, so a result says which kind of run it belongs to.

## The failure table

A failed start of the service or of the runtime shows in `docker ps` as `Restarting`. Read `docker logs --tail 20 provisioning-service` or `docker logs --tail 20 provisioning-runtime`. The service prints `[provisioning-agent] cannot start:` and a message. The message names the variable and never shows its value.

A job that fails is no failed start. A failed job answers 200 with its `reason`, and 502 only when the runtime cannot finish it. The log line of a job is `<operation> done in <ms> ms: outcome <outcome>, reason <reason>, exit <state>, decisions <count>`. A `propose` line adds `, plan check none` or `, plan check recorded`, and an `execute` line adds the number of its writes: `, writes <count>`. The last rows of the table give the reasons that an operator sees in a result.

| Symptom | Cause | Action |
|---|---|---|
| `invalid reference format` for an image | A placeholder `<digest>` is still in the compose file. | Pin the images (section "The images"). |
| `denied` on `docker pull` | The package is private. | Make the package public, or log in to `ghcr.io` with a token that has the scope `read:packages`. |
| Compose says that the env file is not found | The env file is missing, or compose runs in another folder. | Make the file from its example (section "The env file"). Run compose in `/srv/agents/provisioning-agent`. |
| A start fails with a port that is allocated or in use (8114 or 9110) | Another program holds the port. | Find it with `ss -ltnp`. Do not change a port: the Caddy block, the runbook and the guard test name these ports. |
| `[provisioning-agent] cannot start: environment variable PROVISIONING_SERVICE_PRIV_KEY_HEX is required`, or `must be 64 hex characters` | A key line of the service is empty or wrong. The message names the line. | Write the key with a command that prints nothing (section "The env file"). The nine lines are `PROVISIONING_SERVICE_PRIV_KEY_HEX`, `PROVISIONING_DELEGATION_1_PRIV_KEY_HEX`, `PROVISIONING_DELEGATION_2_PRIV_KEY_HEX`, `CATALOG_READER_AUTH_PRIV_KEY_HEX`, `CATALOG_READER_DELEGATION_PRIV_KEY_HEX`, `COMPUTE_PROVISIONER_AUTH_PRIV_KEY_HEX`, `COMPUTE_PROVISIONER_DELEGATION_PRIV_KEY_HEX`, `DATABASE_PROVISIONER_AUTH_PRIV_KEY_HEX` and `DATABASE_PROVISIONER_DELEGATION_PRIV_KEY_HEX`. |
| `... holds the same key as ...: each key of the service must be a key of its own` | Two key lines of the service hold one key. | Make a key for each line. |
| `... holds the key of SUPPLIER_PKH: the supplier key is the runtime's` | A key of the service is the supplier key. | Make a key of its own for the service. The supplier key belongs to the runtime. |
| `... holds the service key, which belongs in PROVISIONING_SERVICE_PRIV_KEY_HEX alone`, or `... holds the service token, which belongs in SERVICE_AUTH_HEADER alone` | A key or the token stands in another line too. The words before "which" name the key (`the first delegation key`, `the authentication key of catalog-reader` and so on). The message names that line and does not show the value. | Take it out of the line that the message names. |
| `... PROVISIONING_SERVICE_PKH (56 characters) is not the key hash of the key in PROVISIONING_SERVICE_PRIV_KEY_HEX` | A key hash line does not belong to the key before it. The same message holds for each of the other eight. | Correct the line, or leave it empty. |
| `... SERVICE_AUTH_HEADER is required`, or `must be printable ASCII` | The token line is empty, or it holds a character that a header cannot carry. | Make the token again (section "The env file"). Create the service and the runtime again with the command of section "The restart rule". |
| `... SUPPLIER_PUB_KEY_HEX is not the public key of SUPPLIER_PKH` | The two lines come from two keys, or a private key is in the line of the public key. | Copy both values from the key of the runtime. |
| `... AGENT_DID is required`, or `... must be did:vector: and 64 lowercase hex characters` (the same for `CATALOG_READER_DID`, `COMPUTE_PROVISIONER_DID`, `DATABASE_PROVISIONER_DID` and `POLICY_DESK_DID`) | A DID line is empty or has the wrong form. | Write `did:vector:` and the 64 hex characters of the agent record. |
| `... CATALOG_READER_DID holds the DID of AGENT_DID`, or `... COMPUTE_PROVISIONER_DID holds the same DID as CATALOG_READER_DID` (the same for the third subagent, and for each pair) | A subagent has the DID of the agent or of another subagent. The agent and its three subagents are four agents. | Write the DID of the record of each subagent. |
| `... POLICY_DESK_DID holds the DID of AGENT_DID`, or `... POLICY_DESK_DID holds the same DID as CATALOG_READER_DID` (the same for the other two subagents) | The line of the Policy Desk holds the DID of this agent or of a subagent. The Policy Desk is another agent, and an agent does not check its own plan. | Write the DID of the record of the Policy Desk, `AGENT_DID` in `.env.policy-desk`. |
| `... MOCK_PUBLIC_BASE must be an https origin`, or `... MOCK_MTLS_BASE must name another host than MOCK_PUBLIC_BASE` | A placeholder is still in the line, or the two origins name one host. | Write the origin of the mock host and the origin of the mock mtls host. |
| `... IDENTITY_POLICY_ID is not the identity policy that VECTOR_IDENTITY_LEGACY_ROOT and VECTOR_IDENTITY_CONFIG_SEED give` | One of the three published values is wrong. | Copy the three values from the example. |
| `... VECTOR_OGMIOS_URL must be an https address` | The line holds an http address. The janitors read the tip of the node with an https address only. | Empty the line, or write an https address. |
| `the node gave no start time of the chain` | The host does not reach the node (`VECTOR_OGMIOS_URL`), or the node gives no answer in time. The co-sign route needs that time. | Check that the host reaches the node. Start the service again when it answers. |
| `... PROVISIONING_STATE_DIR names /data, which cannot be written` | The volume is not writable for the user `node`. | Run `docker volume inspect provisioning-state`. A new volume that is empty can be removed. A volume that holds records is not removed: make its data belong to `node`. |
| `... FAULT_MODE must be` and the values that it takes, `for provisioning-agent` | The switch holds another value. | Empty the line, or write one of the three values of this agent (section "The fault switch"). |
| `... PAUSE_BEFORE_PROVISION_MS must be a whole number of milliseconds from 1000 to 240000` | The wait of the fault `pause_before_provision` is out of its range. The service reads the line with every value of the switch. | Empty the line, or write a value of the range. |
| `... ADVERT_MAX_PROCESSING_MS must be at least 2580000` | The window line is under the window that the deadline of a job assumes. | Write 2580000, as the example has it. |
| `... ADVERT_MAX_PROCESSING_MS must be at most 86400000` | The window line is above 24 hours, the longest window that a Post accepts. | Write 2580000, as the example has it. |
| `... LLM_MODEL_ALLOWLIST is required`, or `... must be a whole number of lovelace of more than 0` (the same for each line of `LLM_MAX_` and `CHECK_MAX_`, and for `ADVERT_PRICE_LOVELACE`) | A limit line is empty or wrong. The service never fills in a limit. | Write the value of the example. |
| `the settings of the co-sign route are refused: COSIGN_ALLOWLIST is not set` | The line of the allowlist is missing, or an entry on it is no key hash of 56 lowercase hex characters. | Keep the line: empty, or with key hashes separated by commas. |
| A runtime starts again and again, and its log says `loadConfig: missing required env var ADVERT_REF` | The runtime started before its advert existed. It never boots, so it holds no job. | Stop it with `docker compose -f docker-compose.provisioning-agent.yml stop runtime`. Finish step 5 of "The start order". |
| A runtime log says `loadConfig: PUBLIC_ORIGIN must be an https origin` | The compose file was changed. | Write the origin of the host name, as the compose file has it. |
| Caddy answers 502 for the host name | The Caddy container is not on the network, or a container of the Provisioning Agent is down. | Check with `docker network inspect provisioning-agent_default ...` (section "The Caddy block") and `docker ps`. Join the network again. |
| Caddy gets no certificate for the name | The name does not resolve to the host, the record is proxied, or TCP 80 is closed. | Check the record (section "The DNS record"). Read the log of the Caddy container. |
| The hash of `/agent.json` is not the `detail_hash` of the advert | A setting of the manifest changed after the advert was posted: an env line of the service, the image or the status word. | Retire the advert. Post a new advert with the hash that is served now. Write its reference into `ADVERT_REF` of `.env.provisioning-agent`. Create the runtime again with `up -d --no-deps --force-recreate runtime` (section "The restart rule"). |
| `advert_not_active` (503) | The runtime holds the reference of an advert that is retired or not active, so it refuses every job. | Post a new advert when none is active. Write the reference of the active advert into `ADVERT_REF` of `.env.provisioning-agent`. Create the runtime again with `up -d --no-deps --force-recreate runtime` (section "The restart rule"). |
| `precheck_failed` (503) | The service answered the runtime with 401 `unauthorized`: the two containers were created from two versions of `SERVICE_AUTH_HEADER`. The log of the runtime says that the service refused the token. | Create the service and the runtime again with the command of section "The restart rule", with `service runtime` as the names. |
| `busy` (409) | The service works on a job, or it keeps its slot for another escrow for up to 120 seconds, or the co-sign route works on as many calls as `COSIGN_MAX_CONCURRENT` allows. | Wait. Nothing to fix. The caller sends the call again. |
| `supplier_busy` (409) | The runtime works on a job itself. | Wait. Nothing to fix. |
| `precheck_timeout` or `precheck_unreachable` (503) | The service gave no answer in 10 seconds, or the runtime could not connect to `provisioning-service:9110`. | Check `docker ps`, `docker logs --tail 20 provisioning-service` and `/healthz` on port 9110. |
| `precheck_bad_status` (502) | The service answered with a redirect, or with a status that the runtime does not read. | Read the log of the service. |
| `shutting_down` (503) | The service is stopping: it takes no new job. | Wait for the start. Check `docker ps` and the log of the service. |
| `bad_context` (400) | The call has none, some, or a bad one of the six context headers. A runtime that runs the image of CI sends all six. | Check that the runtime runs the runtime image of the compose file, and not an older build. |
| `bad_wire`, `request_too_large` or `bad_shape` (400) | The request is not the wire message, it is over 900,000 bytes, or it is no request of use case 4 for this agent (the tenant has 1 to 48 characters). | Nothing on the host. The buyer fixes its request. |
| `delegation_not_mine` (400) | The delegation of the hirer names another agent as its delegate. | Nothing on the host, unless every job gets it: check `AGENT_DID`. |
| `internal` (500) | A fault in the service, or a setting of the agent that the job refuses. The buyer gets fixed words. | Read the log line of the job. Report it. |
| `principal_not_allowed` or `spends_agent_funds` (403) from `/cosign/delegate` | The principal is not on `COSIGN_ALLOWLIST`, the delegator did not sign first, or the transaction spends funds of the agent. | Nothing on the host for a transaction that spends funds. Add the key hash of the principal to the allowlist only when the principal may use the agent (section "The restart rule"). |
| `not_a_delegation`, `not_for_this_agent` or `expired` (400) from `/cosign/delegate` | The transaction is no Delegate of this agent, or its validity window ended or is too far ahead. | Nothing on the host. The caller builds the transaction again. |
| `key_in_use` (409) from `/cosign/delegate` | A delegation key that the transaction names is in use by another co-signed delegation. The register on the volume keeps that after a restart. | Nothing on the host. The caller asks for the other delegation key. |
| `check_unavailable` (503) from `/cosign/delegate` | The route could not read the ledger or the register in `COSIGN_LEDGER_TIMEOUT_MS`. | Check that the host reaches the node and that `cosign-register.json` is on the volume. The caller asks again. |
| `ledger_unavailable`, `delegation_not_found` or `delegation_key_unknown` as the `reason` of a failed job | A read of the ledger gave no answer in time, the ledger shows no such delegation, or the delegation of the hirer names a key that the service does not hold. | Check that the host reaches the node and the indexer. For `delegation_key_unknown`, nothing on the host unless every job gets it: check the two delegation key lines. |
| `catalogue_read_timeout` or `catalogue_invalid`, or `token_invalid`, `not_covered`, `delegation_ended`, `chain_too_deep` or `actor_not_active`, as the `reason` of a failed `propose` | The job of `catalog-reader` under its sub-delegation (its token and its call of the developer portal) took more than its 240,000 ms, the developer portal gave a catalogue that is not valid, or the portal refused the token of `catalog-reader`. | Read the log line. Check `MOCK_PUBLIC_BASE`, the tenant and the mock service. For a refusal of the token, check the record, the keys and the purposes of `catalog-reader`, and the delegation of the hirer. |
| A `reason` that starts with `sub_delegation_` or with `token_` as the `reason` of a failed job | The sub-delegation of a subagent failed, or the identity gateway gave it no token. A sub-delegation that a job leaves keeps the key of its subagent busy until the janitor of the service ends it. | Read the log line. Check the wallet of the delegation key of the job: it needs its collateral and a float, because it pays the Delegate and the Undelegate. Check that the host reaches the identity gateway. Wait for the janitor before the next job. |
| `route_invalid`, `route_not_in_catalogue`, `route_specialist_mismatch` or `decision_mismatch` as the `reason` of a failed `propose` | The model gave no choice that the job can read, or it named a template or a size that the catalogue does not hold, or another specialist than the one of the class of the template. No code corrects the choice. | Read the log line. Nothing to fix when it happens once. The decisions that the model made stay in the result. |
| `model_output_invalid`, or the code of a hire that failed, as the `reason` of a failed job | The model gave no valid choice, or the hire of the model failed. | Read the log line. Check the wallet of the service key: it needs its collateral and a float. |
| `policy_desk_not_listed` or `policy_desk_unavailable` as the `reason` of a failed job | The indexer lists no advert of the Policy Desk of `POLICY_DESK_DID` that the agent may hire: none is active, or its price or a bond is above a `CHECK_MAX_` line. Or the Policy Desk gave no answer. | Check that the Policy Desk runs and has an active advert ([RUNBOOK-policy-desk.md](RUNBOOK-policy-desk.md)). Check `POLICY_DESK_DID` and the three `CHECK_MAX_` lines. Check that the host reaches the indexer. |
| `no_live_vault` or `several_live_vaults` as the `reason` of a failed job | The delegation of the hirer has no vault that can pay the plan check, or it has more than one. | Nothing on the host. The hirer funds one vault for the delegation. |
| `verdict_wrong_plan`, `verdict_denied` or `verdict_not_accepted` as the `reason` of a failed job | The verdict does not name the hash of the plan, the Policy Desk denied the plan, or the model of the agent did not accept the verdict. | Nothing on the host. A denied plan is an answer of the policy set of the tenant. |
| `bad_document`, `plan_not_for_tenant` or `digest_mismatch` as the `reason` of a failed `execute` | The document of the proposal cannot be read, its plan is for another tenant than the request, or its digest is not the digest of the request. | Nothing on the host. The hirer sends the proposal as the agent gave it. |
| A `reason` that starts with `swap_` as the `reason` of a failed `execute` | The fault value `swap_plan_after_approval` is set, and the request does not fit it: it has no approval, the template has no larger size, the larger plan needs no approval, or the Policy Desk denied the larger plan. | Read section "The fault switch". Use the request that the fault needs, or empty the switch. |
| `mock_system_failed` as the `reason` of a failed `execute` | The call to the cloud system gave another answer than 201, 401 or 403, or no answer. The resource may exist. | Check `MOCK_PUBLIC_BASE`, the tenant, and the mock service. Read the state of the tenant before the hirer sends `execute` again: the service makes the call one time. |
| The log line of an `execute` says `outcome refused_by_system` | The cloud system refused the call, and the `reason` is its code, for example `approval_not_found`, `approval_digest_mismatch`, `verdict_missing`, `quota_exceeded`, `not_covered` or `delegation_ended`. | Nothing on the host: the cloud system decides. Check the switch when a clean run gets `not_covered` or `approval_digest_mismatch` (section "The fault switch"). |
| `deadline` or `aborted` as the `reason` of a failed job | The job ran out of its 2,400,000 ms, or a step could not start in the time that was left, or the runtime hung up before the job ended. The plan check starts only while 1,260,000 ms or more are left, and the call of a specialist only while 630,000 ms or more are left. | Read the log line of the job. Nothing to fix when it happens once. |

## Back out

To take the Provisioning Agent out of service, retire its listing first. An escrow that already exists can still need work.

1. Check each recorded Post and the current advert outputs for this agent ID, supplier and model. An empty `ADVERT_REF` does not prove that no Post landed. If a Post may still land, or the ledger read fails, stop here. Retire every matching active advert with `vector_build_marketplace_advert_retire` and the supplier key of the runtime. Confirm each Retire with `vector_await_transaction`. Skip retirement only when no matching advert is active and no Post can still land.
2. If the runtime started, let its last job end and then wait 2 minutes. If the runtime never started, verify that fact with the deployment record and container history. A missing container or a failed `/status` request is not proof.

   For either path, complete [the ledger check](RUNBOOK.md#check-the-ledger-before-a-use-case-3-stop) before you stop anything. The check is written for use case 3, and it is the same for this pack. Leave the runtime, service and Caddy block in place if work is outstanding or proof is unavailable.

   If the runtime started, require `free` and zero active sessions at the stop. Compose waits up to 330 seconds for the service:

   ```sh
   status=$(curl -fsS --max-time 5 http://127.0.0.1:8114/status) &&
     printf '%s\n' "$status" | grep -q '"status":"free"' &&
     printf '%s\n' "$status" | grep -Eq '"active_sessions":0[,}]' &&
     docker compose -f docker-compose.provisioning-agent.yml stop
   ```

   If the runtime never started, stop the service alone with `docker compose -f docker-compose.provisioning-agent.yml stop service`. Continue only after the applicable stop succeeds.

3. Remove the Caddy block, as section "The Caddy block" says. Validate and reload Caddy.
4. Leave the network of the project before the `down` command, because the Caddy container is on it. Do not use `-v`:

   ```sh
   docker network disconnect provisioning-agent_default <caddy container>
   docker compose -f docker-compose.provisioning-agent.yml down
   ```

5. Keep the volume `provisioning-state`: it holds the escrows of each of the three paying keys, the sub-delegations that a job left and the register of the co-signed transactions. Keep the env file too. Delete a key file only when its wallet is empty: a key that is deleted cannot be made again.
6. Remove the DNS record when nobody uses the name again.
