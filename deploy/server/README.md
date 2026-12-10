# The agents host: set-up files

This folder has the files of the agents and the mock systems that `deploy/host` does not hold. They run on a new host that `setup.sh` prepares, or beside the agents of `deploy/host` on the same host, when its proxy runs in a container (section "A host whose proxy runs in a container").
In both ways, the agents of this folder share no container, no folder and no port with the agents of `deploy/host`.
The snippet of the mock service is for Caddy on the host: its upstream is `127.0.0.1:9120`. On a host whose proxy runs in a container, the block of the mock service uses `mock-systems:9120` (section "A host whose proxy runs in a container").

The plan for the host is 28 containers: 11 services, 15 runtimes, 1 mock service and the policy engine of the mock service, which has no port. Two agents have three runtimes in front of one service (the Order Desk and Order Desk B), so there are 15 runtimes. The memory of the host holds the mock service and the six containers of use case 1 at the planning sizes. The four containers of use case 2 do not all pass the gate at the planning sizes. The eight containers of use case 3 do not all pass it either (section "The host"). The four containers of Order Desk B do not all pass it either. The four containers of use case 4 do not all pass it either.
The agents of this folder build no image on the host. CI publishes the images. A compose file names the image by its digest.

The operator's steps are in [RUNBOOK.md](RUNBOOK.md). This note gives the facts.

## The files

| File | Use |
|---|---|
| `setup.sh` | One script. The operator runs it as root on the new host. It can run again with the same result. |
| `Caddyfile` | The main Caddy file. It has the global options and one `import` line. It has no site block. |
| `Caddyfile.mock-systems.snippet` | The two host blocks of the mock systems: one normal HTTPS host and one client-certificate (mTLS) host. |
| `docker-compose.mock-systems.yml` | The compose file of the mock service: the service, with its image by digest and its port on `127.0.0.1:9120`, and its policy engine (Open Policy Agent), a stock image by digest with no port. |
| `.env.mock-systems.example` | The settings of the mock service. Names and placeholders only. The operator copies it to `.env.mock-systems`, which has mode 600. |
| `prove-mock-mtls.mjs` | A local proof of the mock snippet with the real Caddy. It runs on a developer machine, not on the host. |
| `prove-mock-opa.mjs` | A local proof that the policy of the policy engine and the built-in decision of the mock service give the same answers, with the real Open Policy Agent. It runs on a developer machine, not on the host. |
| `RUNBOOK.md` | The operator's steps, the checks and the failure table. |
| `docker-compose.order-desk.yml` | The compose file of the Order Desk: three runtimes (`runtime-small`, `runtime-medium`, `runtime-large`) in front of one service, each image by digest, each port on `127.0.0.1`. |
| `.env.order-desk.example` | The settings of the Order Desk service and the values that its three runtimes share. Names and placeholders only. |
| `.env.order-desk-runtime.example` | The settings of one Order Desk runtime: its supplier key, its advert and its agent. The operator makes one copy for each of the three runtimes. |
| `Caddyfile.order-desk.snippet` | The three host blocks of the Order Desk: `/agent.json` and `/lots.json` go to the service, the rest to the runtime of the host. |
| `RUNBOOK-order-desk.md` | The operator's steps for the Order Desk, its checks and its failure table. |
| `docker-compose.order-desk-b.yml` | The compose file of Order Desk B, a second Order Desk in its own project: three runtimes (`runtime-small`, `runtime-medium`, `runtime-large`) in front of one service, the images of the Order Desk by digest, each port on `127.0.0.1`. It has its own host names, host ports (8111 to 8113 and 9109) and state volume. |
| `.env.order-desk-b.example` | The settings of the Order Desk B service and the values that its three runtimes share. Names and placeholders only. |
| `.env.order-desk-b-runtime.example` | The settings of one Order Desk B runtime: its supplier key, its advert and its agent. The operator makes one copy for each of the three runtimes. |
| `Caddyfile.order-desk-b.snippet` | The three host blocks of Order Desk B, between the markers `order-desk-b vhosts`: `/agent.json` and `/lots.json` go to the service, the rest to the runtime of the host. Order Desk B has no runbook of its own: the steps of `RUNBOOK-order-desk.md` apply, with the names of these four files. |
| `docker-compose.reorder-agent.yml` | The compose file of the Reorder Agent: one runtime in front of one service, each image by digest, each port on `127.0.0.1`. The runtime gets none of the five keys of the service. |
| `.env.reorder-agent.example` | The settings of the Reorder Agent: its service and its runtime read the same file. Names and placeholders only. |
| `Caddyfile.reorder-agent.snippet` | The host block of the Reorder Agent: `/agent.json` and the co-sign route go to the service, the rest to the runtime. |
| `RUNBOOK-reorder-agent.md` | The operator's steps for the Reorder Agent, its checks and its failure table. |
| `docker-compose.prior-authorization-agent.yml` | The compose file of the Prior Authorization Agent: one runtime in front of one service, each image by digest, each port on `127.0.0.1`. The runtime gets none of the seven keys of the service. |
| `.env.prior-authorization-agent.example` | The settings of the Prior Authorization Agent: its service and its runtime read the same file. Names, placeholders and published values only. |
| `Caddyfile.prior-authorization-agent.snippet` | The host block of the Prior Authorization Agent: `/agent.json` and the co-sign route go to the service, the rest to the runtime. |
| `RUNBOOK-prior-authorization-agent.md` | The operator's steps for the Prior Authorization Agent, its checks and its failure table. |
| `docker-compose.insurer-intake-agent.yml` | The compose file of the Insurer Intake Agent: one runtime in front of one service, each image by digest, each port on `127.0.0.1`. The runtime does not get the key of the service. |
| `.env.insurer-intake-agent.example` | The settings of the Insurer Intake Agent: its service and its runtime read the same file. Names, placeholders and published values only. |
| `Caddyfile.insurer-intake-agent.snippet` | The host block of the Insurer Intake Agent: `/agent.json` goes to the service, the rest to the runtime. |
| `RUNBOOK-insurer-intake-agent.md` | The operator's steps for the Insurer Intake Agent, its checks and its failure table. |
| `docker-compose.sourcing-agent.yml` | The compose file of the Sourcing Agent: one runtime in front of one service, each image by digest, each port on `127.0.0.1`. The runtime gets none of the nine keys of the service. |
| `.env.sourcing-agent.example` | The settings of the Sourcing Agent: its service and its runtime read the same file. Names, placeholders and published values only. |
| `Caddyfile.sourcing-agent.snippet` | The host block of the Sourcing Agent: `/agent.json` and the co-sign route go to the service, the rest to the runtime. |
| `RUNBOOK-sourcing-agent.md` | The operator's steps for the Sourcing Agent, its checks and its failure table. |
| `docker-compose.bid-desk-alfa.yml` | The compose file of Bid Desk alfa: one runtime in front of one service, each image by digest, each port on `127.0.0.1`. The runtime does not get the key of the service. |
| `docker-compose.bid-desk-bravo.yml` | The compose file of Bid Desk bravo. It is the file of alfa with the name of the instance, the two host ports, the host name and the organisation changed. |
| `docker-compose.bid-desk-charlie.yml` | The compose file of Bid Desk charlie. It is the file of alfa with the name of the instance, the two host ports, the host name and the organisation changed. |
| `.env.bid-desk.example` | The settings of one Bid Desk: its service and its runtime read the same file. The operator makes one copy for each of the three Bid Desks. Names, placeholders and published values only. |
| `Caddyfile.bid-desk.snippet` | The three host blocks of the Bid Desks, each between its own pair of markers: `/agent.json` and `/price-list.json` go to the service, the rest to the runtime. |
| `RUNBOOK-bid-desk.md` | The operator's steps for the three Bid Desks, their checks and their failure table. |
| `docker-compose.provisioning-agent.yml` | The compose file of the Provisioning Agent: one runtime in front of one service, each image by digest, each port on `127.0.0.1`. The runtime gets none of the nine keys of the service. |
| `.env.provisioning-agent.example` | The settings of the Provisioning Agent: its service and its runtime read the same file. Names, placeholders and published values only. |
| `Caddyfile.provisioning-agent.snippet` | The host block of the Provisioning Agent: `/agent.json` and the co-sign route go to the service, the rest to the runtime. |
| `RUNBOOK-provisioning-agent.md` | The operator's steps for the Provisioning Agent, its checks and its failure table. |
| `docker-compose.policy-desk.yml` | The compose file of the Policy Desk: one runtime in front of one service, each image by digest, each port on `127.0.0.1`. The runtime does not get the key of the service. |
| `.env.policy-desk.example` | The settings of the Policy Desk: its service and its runtime read the same file. Names, placeholders and published values only. |
| `Caddyfile.policy-desk.snippet` | The host block of the Policy Desk: `/agent.json` goes to the service, the rest to the runtime. |
| `RUNBOOK-policy-desk.md` | The operator's steps for the Policy Desk, its checks and its failure table. |

Each agent adds one snippet file, one compose file and one env example later. They go in this folder, with the deploy pack of the agent.

## The host

| Item | Value |
|---|---|
| Memory | 8 GiB |
| CPUs and disk | 4 CPUs and 80 GB of disk, as a guide |
| System | Ubuntu 22.04 or 24.04, or Debian 12. The script uses `apt`. |
| Address | One public IPv4 address. It does not change. |
| Provider and region | The same as the present host |

A runtime uses about 190 MiB. A service takes more than an idle service shows. On 2026-11-23 the mock service showed 169 MiB in `docker stats`, and `MemAvailable` fell by 462 MiB when it started, from 4,074 MiB to 3,612 MiB. So the plan counts 462 MiB for each new service, until the first start of that service is measured. The figures in this section were measured on a host that also runs the agents of `deploy/host`. A new host needs its own measurement.
The mock service keeps its tenants in memory, and its limit is 2 GiB (section "The mock service"). The policy engine of the mock service came after these measurements, so no figure of this section counts it. On a developer machine it showed 21 MiB in `docker stats` after its start, and 60 to 70 MiB after each of four runs of 23,000 decisions. Count 70 MiB for it, and take them from each figure below, until its first start on the host is measured. Its limit is 256 MiB, so that a fault stops this container only. `MemAvailable` already counts Docker, Caddy and the system. The rest of the memory is for jobs, for image pulls and for a container that starts again.
The gate is 1,024 MiB: a container starts only while `MemAvailable` is at least 1,024 MiB. A container that starts again needs the gate too.

The six containers of use case 1 (inventory reorder) have these planning sizes:

| Container | MiB |
|---|---|
| Reorder Agent runtime | 190 |
| Reorder Agent service | 462 |
| Order Desk runtimes (3) | 570 |
| Order Desk service | 462 |
| The six containers | 1,684 |

With the mock service running, `MemAvailable` was 3,612 MiB in the typical case, and 2,963 MiB at its lowest in 2 minutes. This table gives the memory after the six containers run, and compares it with the gate:

| After | Typical (MiB) | Lowest (MiB) | Gate 1,024 |
|---|---|---|---|
| The mock service runs | 3,612 | 2,963 | passes |
| The six containers run | 1,928 | 1,279 | passes, with 255 MiB of margin in the lowest case |

The host builds none of the images of use case 1, so no build of theirs counts here. The agents of `deploy/host` build their runtime on the host: that build takes memory too, and the figures here do not count it. The compose files give each runtime 768 MiB and each service 1,024 MiB (`mem_limit`), so that a fault stops one container only.
A job adds memory while it runs, in the service and in the runtime that holds its escrow: about 100 to 200 MiB in each. One job runs at a time in each service, so the two services add about 800 MiB. The co-sign route of the Reorder Agent runs outside the job slot: up to 4 calls at one time, about 100 MiB for each call. These figures are not measured.
With one job in each service, the six containers leave 1,128 MiB in the typical case and 479 MiB in the lowest case. With 4 calls of the co-sign route as well, they leave 728 MiB and 79 MiB. The gate is for a start, not for a peak. Measure a job and a co-sign call in the first run, and count again.

The four containers of use case 2 (prior authorization) have these planning sizes. They are estimates until the first start of a service is measured.

| Container | MiB |
|---|---|
| Prior Authorization Agent runtime | 190 |
| Prior Authorization Agent service | 462 |
| Insurer Intake Agent runtime | 190 |
| Insurer Intake Agent service | 462 |
| The four containers | 1,304 |

A start needs 1,024 MiB of `MemAvailable` before it. With the six containers of use case 1 running, `MemAvailable` is about 1,928 MiB in the typical case and 1,279 MiB in the lowest case. This table gives the memory before and after each start, in the order of the starts. The service starts first, then the runtime, for each agent:

| Start | Typical before | Typical after | Lowest before | Lowest after |
|---|---|---|---|---|
| Prior Authorization Agent service | 1,928 | 1,466 | 1,279 | 817 |
| Prior Authorization Agent runtime | 1,466 | 1,276 | 817, fails the gate | |
| Insurer Intake Agent service | 1,276 | 814 | | |
| Insurer Intake Agent runtime | 814, fails the gate | | | |

At the planning sizes, the fourth start fails the gate in the typical case (814 MiB before it), and the second start fails it in the lowest case (817 MiB before it). Let S be the size of one service in MiB, with the runtimes at 190 MiB. In the typical case, the fourth start passes only when `2S + 190 <= 904` (1,928 less 1,024), so S is at most 357 MiB. In the lowest case, it needs `2S + 190 <= 255` (1,279 less 1,024), so S is at most 32 MiB: no real service size passes. A start that would fail the gate stops, and the owner of the host decides.

The eight containers of use case 3 (supplier bid evaluation) have these planning sizes. They are estimates until the first start of a service is measured.

| Container | MiB |
|---|---|
| Sourcing Agent runtime | 190 |
| Sourcing Agent service | 462 |
| Bid Desk runtimes (3) | 570 |
| Bid Desk services (3) | 1,386 |
| The eight containers | 2,608 |

The eight containers need 2,608 MiB, and a start needs 1,024 MiB of `MemAvailable` before it. With the six containers of use case 1 running, and none of use case 2, `MemAvailable` is about 1,928 MiB in the typical case and 1,279 MiB in the lowest case. So the eight containers need 680 MiB more than the typical case holds, and 1,329 MiB more than the lowest case holds. The service starts first, then the runtime, for the Sourcing Agent and then for each Bid Desk. At the planning sizes, the fourth start fails the gate in the typical case (814 MiB before it), and the second start fails it in the lowest case (817 MiB before it). So three of the eight containers start in the typical case, and one in the lowest case. A start that the gate refuses is not made.

Order Desk B has four containers: three runtimes and one service. They run the images of the Order Desk of use case 1, so they have its planning sizes: 190 MiB for each runtime (570 MiB for the three) and 462 MiB for the service, which makes 1,032 MiB. These sizes are estimates until the first start of a service is measured. With the six containers of use case 1 running, and none of use case 2 or of use case 3, `MemAvailable` is about 1,928 MiB in the typical case and 1,279 MiB in the lowest case. The service starts first, then the three runtimes. In the typical case all four starts pass the gate (the last start has 1,086 MiB before it). In the lowest case the first start passes, and the second start fails it (817 MiB before it). So all four containers start in the typical case, and one in the lowest case. With the containers of use case 2 or of use case 3 running as well, fewer start. A start that the gate refuses is not made.

The four containers of use case 4 (cloud provisioning) have these planning sizes. They are estimates until the first start of a service is measured.

| Container | MiB |
|---|---|
| Provisioning Agent runtime | 190 |
| Provisioning Agent service | 462 |
| Policy Desk runtime | 190 |
| Policy Desk service | 462 |
| The four containers of use case 4 | 1,304 |

The four containers of use case 4 need 1,304 MiB, and a start needs 1,024 MiB of `MemAvailable` before it. With the six containers of use case 1 running, and none of use case 2, of use case 3 or of Order Desk B, `MemAvailable` is about 1,928 MiB in the typical case and 1,279 MiB in the lowest case. The Policy Desk starts first, because the Provisioning Agent names its record and hires it: the service, then the runtime, for the Policy Desk and then for the Provisioning Agent. At the planning sizes, the fourth start fails the gate in the typical case (814 MiB before it), and the second start fails it in the lowest case (817 MiB before it). So three of the four containers start in the typical case, and one in the lowest case. A job of use case 4 needs all four containers, so use case 4 does not run on this host at the planning sizes, even with no container of use case 2, of use case 3 or of Order Desk B. With one of those containers running as well, fewer start. A start that the gate refuses is not made.

The plan holds no container after these twenty-six, and the mock service with them makes the 27. So the containers of use case 2, of use case 3, of Order Desk B and of use case 4 need more memory, or a real size below the planning size, before all of them start. Measure the real size of each container at its first start.
The policy engine of the mock service is one container more, the 28th. It has no port, so the plan of the ports does not list it.

## The runtime image

Every runtime of the host runs one `linux/amd64` image. CI reads the image by digest and checks its platform and labels. CI does not build it again.

| Item | Value |
|---|---|
| Image | `ghcr.io/apex-fusion/vector-service-agents/agent-runtime` |
| Source | `Apex-Fusion/vector-agent-template` at `AGENT_RUNTIME_TEMPLATE_COMMIT` in `.github/workflows/ci.yml`. |
| Pin | `AGENT_RUNTIME_DIGEST` in `.github/workflows/ci.yml`. Use the digest of the full index. It keeps the image manifest and the provenance. |
| Tags | `:latest` and `:<full git commit sha>` of the service repository. The `publish` job sets both tags to the same digest and checks their digests. |
| Labels | `vector-agent-template.commit` gives the full template commit. `org.opencontainers.image.source` gives `https://github.com/Apex-Fusion/vector-service-agents`. |
| In a compose file | `ghcr.io/apex-fusion/vector-service-agents/agent-runtime@sha256:<digest>`. A tag moves, so a compose file never names the image by a tag. |

On pull requests, CI builds the images of this repository without pushing them. On `main`, CI builds and pushes those images once after the tests pass. It adds the two tags to the pinned runtime in the same job.

A new push to `main` can replace a run that has not started. Use the tag of a reviewed service commit with a successful `publish` job.

The host pulls without a login. Keep the package public. Check that `docker buildx imagetools inspect ghcr.io/apex-fusion/vector-service-agents/agent-runtime:latest` works without a login. If the package is private, ask a package admin to make it public.

### Move the pin

Publish a candidate image before you open the pull request that moves the pin. Use a Buildx builder that supports `linux/amd64` and provenance. Sign in to `ghcr.io` with write access to the `agent-runtime` package.

1. Set `commit` to the full 40-digit SHA of the reviewed template commit. Build from that Git context. Push only the template tag.

   ```sh
   image=ghcr.io/apex-fusion/vector-service-agents/agent-runtime
   commit='<full template commit>'
   metadata=$(mktemp)
   docker buildx build --platform linux/amd64 --provenance=mode=min \
     --file agent/Dockerfile \
     --label org.opencontainers.image.source=https://github.com/Apex-Fusion/vector-service-agents \
     --label "vector-agent-template.commit=$commit" \
     --tag "$image:template-$commit" --push --metadata-file "$metadata" \
     "https://github.com/Apex-Fusion/vector-agent-template.git#$commit"
   ```

2. After the push succeeds, read the digest from the build output file. Inspect the published image by digest. Check the platform and the labels in the table above.

   ```sh
   digest=$(jq -er '."containerimage.digest"' "$metadata")
   rm "$metadata"
   printf '%s\n' "$digest"
   docker buildx imagetools inspect --format '{{json .Image}}' "$image@$digest"
   ```

3. Change `AGENT_RUNTIME_TEMPLATE_COMMIT` and `AGENT_RUNTIME_DIGEST` in `.github/workflows/ci.yml`. Set each runtime build context in `deploy/host` to the same template commit. Set `RUNTIME_COMMIT` in `scripts/operator/usecases/shared.ts` to that commit for all three use cases.

Keep the template tag while the image is in use. Only CI sets `:latest` and the full service commit tag. The compose files of `deploy/host` still build the runtime on their own host from the pinned template commit.

## The operator image

The operator pack (`scripts/operator`) makes the keys, the agent records, the stakes, the env files and the adverts of the agents of this folder. `scripts/operator/README.md` says what each task does. CI builds the pack as one image, and the agents host runs it with `docker run --rm`. No compose file names it.

| Item | Value |
|---|---|
| Image | `ghcr.io/apex-fusion/vector-service-agents/operator` |
| In a command | `ghcr.io/apex-fusion/vector-service-agents/operator@sha256:<digest>`. The agents host runs the image by its digest, never by a tag. |
| Tags | `:latest` and `:<full git commit sha>`, as for every image of this repository. |
| Memory limit | 768 MiB. |
| Gate | The agents host starts a run only while `MemAvailable` is at least 1,792 MiB: the gate of 1,024 MiB plus the 768 MiB of the image. |
| Mounts | `/keys`: the keys folder, read-only, and read-write for the task `keys` only. `/state`: the state folder, read-write. Use a separate state folder for each use case. `/agents/<agent>`: the folders of the agents, for the tasks `env`, `allowlist` and `fault` only. The task `env` plans every agent of the selected use case before it writes. Give it all of their folders and the required records. Run it again after `advert`, to write `ADVERT_REF`. `/mock-env/.env.mock-systems`: one file, read-only, for the tasks `tenant` and `evidence` only. |

The agents host never mounts `/srv/agents` as a whole: that would give a task write access to the keys folder and to the file of the mock operator token. The container has no docker socket. No task prints a key or a token: the screen, the evidence and the machine line hold names, hashes and addresses only.

## What the script does

1. It stops at once, and changes nothing, when the host already runs the agents of the present host.
   It looks for their containers, their volumes and their folders. A test keeps this list equal to the compose files in `deploy/host`.
2. It installs Docker Engine with the compose plugin, and Caddy. It takes the packages from the two vendors.
   It checks each vendor key against a pinned fingerprint.
3. It writes `/etc/docker/daemon.json`. The file sets the log limits: 3 files of 10 MB for each container. It sets `live-restore`. It makes the loopback address the default for a published port.
4. It makes the service user `agents` and the folders (see below).
5. It writes `/etc/caddy/Caddyfile` and the folder `/etc/caddy/agents`. It checks the new file with `caddy validate`, and it reloads Caddy.
6. It sets the firewall: TCP 22, 80 and 443, and no other incoming traffic.
7. It limits the journal to 1 GB and 1 month. Caddy and the Docker daemon log to the journal.
8. It prints what it did. Each line says `changed` or `unchanged`.

## What the script does not do

- It makes no key. It reads no secret. It writes no password.
- It starts no container and builds no image.
- It does not restart Docker or a container while a container runs. A runtime keeps its jobs in memory, and a restart stops them.
- It sets no DNS record. It does not change the SSH configuration.
- It refuses to run when this SSH session uses a port other than 22, because the firewall would end the session.

## Folders and ports

| Path | Owner and mode | Use |
|---|---|---|
| `/srv/agents` | `agents`, 750 | Home of the service user. |
| `/srv/agents/<agent>` | `agents`, 750 | One folder for each agent: the compose file and the env file. The operator gives the names to the script. |
| `/srv/agents/mock-systems` | `agents`, 750 | The folder of the mock service: its compose file, its env file and the policy folder of its policy engine. |
| `/srv/agents/keys` | `agents`, 700 | The folder for keys. It is empty after the set-up. |
| `/etc/caddy/Caddyfile` | `root`, 644 | The main Caddy file, when Caddy runs on the host. |
| `/etc/caddy/agents/*.snippet` | `root`, 644 | One snippet file for each agent, when Caddy runs on the host. |

Caddy runs on the host (the set-up of this folder), or in a container (section "A host whose proxy runs in a container"). In both cases a container publishes its port on `127.0.0.1` only. The plan of the ports:

| Container | Port on 127.0.0.1 |
|---|---|
| Reorder Agent runtime (1) | 8101 |
| Order Desk runtimes (3) | 8102 to 8104 |
| Prior Authorization Agent runtime (1) | 8105 |
| Insurer Intake Agent runtime (1) | 8106 |
| Sourcing Agent runtime (1) | 8107 |
| Bid Desk runtimes (3) | 8108 to 8110 |
| Order Desk B runtimes (3) | 8111 to 8113 |
| Provisioning Agent runtime (1) | 8114 |
| Policy Desk runtime (1) | 8115 |
| Reorder Agent service (1) | 9101 |
| Order Desk service (1) | 9102 |
| Prior Authorization Agent service (1) | 9103 |
| Insurer Intake Agent service (1) | 9104 |
| Sourcing Agent service (1) | 9105 |
| Bid Desk services (3) | 9106 to 9108 |
| Order Desk B service (1) | 9109 |
| Provisioning Agent service (1) | 9110 |
| Policy Desk service (1) | 9111 |
| Mock service (1) | 9120 |

Caddy on the host reaches a container by its port on `127.0.0.1`. Caddy in a container reaches it by its container name and its container port, on the network of the compose project. The port on `127.0.0.1` then serves the checks of the operator.
No container port binds to a public address. The compose files write the address (`127.0.0.1:8101:8080`).
The setting `ip` in `daemon.json` is a second lock. The firewall is a third, but Docker publishes ports around the firewall. So the first two locks matter.

## The snippet of an agent

When Caddy runs on the host, each agent has one snippet file in `/etc/caddy/agents`. The deploy pack of the agent holds it. The snippet has this shape:

```
<agent-host> {
	handle /agent.json {
		reverse_proxy 127.0.0.1:<service-port>
	}
	handle {
		reverse_proxy 127.0.0.1:<runtime-port>
	}
}
```

The route `/agent.json` goes to the service. Every other route goes to the runtime. An agent can add more routes for its service in the same way.
`<agent-host>` is one host name of the agent. An agent with three runtimes has three blocks, one for each host name.
The service port is in the range 9101 to 9111, and the runtime port is in the range 8101 to 8115.
This shape is for Caddy on the host. A host whose proxy runs in a container uses the shape of the next section.

## A host whose proxy runs in a container

On some hosts the proxy is a Caddy container, and no Caddy package is installed on the host. The packs of use case 1 (the Reorder Agent and the Order Desk) are written for such a host, and they fit no other: their upstreams are container names, and Caddy on the host cannot resolve them. The script, the main `Caddyfile` of this folder and the folder `/etc/caddy/agents` are not used there.
The packs of use case 2 (the Prior Authorization Agent and the Insurer Intake Agent) are written for such a host in the same way.
The packs of use case 3 (the Sourcing Agent and the three Bid Desks) are written for such a host in the same way.
The pack of Order Desk B is written for such a host in the same way.
The packs of use case 4 (the Provisioning Agent and the Policy Desk) are written for such a host in the same way.
In this section, `<caddy container>` is the name of the Caddy container. `<caddyfile>` is the one file on the host that the container mounts as `/etc/caddy/Caddyfile`.

| Item | Rule |
|---|---|
| The Caddyfile | One file. The container mounts that file. There is no folder of snippets. |
| The block of an agent | The lines of the snippet of the pack, from `# <agent> vhosts (BEGIN)` to `# <agent> vhosts (END)`. The two markers are exact lines. A command finds them to replace the block or to remove it. |
| The upstreams | Container names and container ports, for example `reorder-service:9101` and `reorder-runtime:8080`. They are not ports on `127.0.0.1`. |
| The network | Compose makes the default network of the project, `<project>_default`, when it starts the service. A pack has no `networks` key. Only the Caddy container joins it. |
| The join | `docker network connect <project>_default <caddy container>`. Do it once for each project. The three Bid Desks are three projects, so the Caddy container joins one network for each of them: `bid-desk-alfa_default`, `bid-desk-bravo_default` and `bid-desk-charlie_default`. Do it again after each new Caddy container, because a new container has none of the joins of the old one. |
| The write | Append the block to the end of `<caddyfile>`, in place. A mounted file does not follow a new file that replaces it. |
| The check | `docker exec <caddy container> caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`. The answer must say `Valid configuration`. |
| The reload | `docker exec <caddy container> caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile`. Never restart Caddy. |
| The way back | Write the file again without the lines from the BEGIN marker to the END marker, in place. Then validate and reload. |
| The mock service | The snippet of the mock service has the upstream `127.0.0.1:9120`, and `127.0.0.1` in a Caddy container is the container itself. So the block of the mock service names the container: `reverse_proxy mock-systems:9120` in each of its three proxy lines, and the Caddy container joins `mock-systems_default`. The compose file still publishes `127.0.0.1:9120` for the checks of the operator. Only the Caddy container joins that network. The network has the two containers of the project: the mock service and its policy engine, which publishes no port. |

The shape of the block:

```
# <agent> vhosts (BEGIN)
<agent-host> {
	handle /agent.json {
		reverse_proxy <service container>:<service port>
	}
	handle {
		reverse_proxy <runtime container>:8080
	}
}
# <agent> vhosts (END)
```

Keep a copy of the Caddyfile before each change. Write it back, in place, when `caddy validate` fails. A new Caddy container reads the file when it starts, and it does not start with a file that fails.
The runbooks of the two packs give the commands with the names of their projects and their markers: `RUNBOOK-reorder-agent.md` and `RUNBOOK-order-desk.md`, in the section "The Caddy block".
The runbooks of the two packs of use case 2 give them in the same way: `RUNBOOK-prior-authorization-agent.md` and `RUNBOOK-insurer-intake-agent.md`.
The runbooks of the packs of use case 3 give them in the same way: `RUNBOOK-sourcing-agent.md` and `RUNBOOK-bid-desk.md`. The second one has one block and one join for each of the three Bid Desks.
Order Desk B has no runbook of its own. `RUNBOOK-order-desk.md` gives the commands, with the project `order-desk-b`, the markers `order-desk-b vhosts` and the network `order-desk-b_default` in place of those of the Order Desk.
The runbooks of the two packs of use case 4 give them in the same way: `RUNBOOK-provisioning-agent.md` and `RUNBOOK-policy-desk.md`.

## DNS

The operator makes these records in the DNS zone of the agents. Every A record points at the public IPv4 address of the host.

| Records | Count | Type | Name |
|---|---|---|---|
| Agent host names | 15 | A, DNS only | `<agent host name>`, one for each runtime |
| Mock host names | 2 | A, DNS only | `<mock host>` and `<mock mtls host>` |
| Organisation checks | 12 | TXT | `_did.<organisation domain>`, the value is an agent DID |

The 12 TXT records are not part of the host set-up. They need the agent DIDs, which exist after the registrations.

DNS only means that no proxy stands in front of the name. Caddy ends TLS and gets its own certificate for each name.
A proxy would end TLS before Caddy. It would also replace the body of an error answer, for example the 502 of a failed job.
The records must exist, and must resolve to the host, before the block of the name goes into Caddy: the snippet in `/etc/caddy/agents`, or the block in the Caddyfile of a container. Caddy asks for the certificate when it loads the block.

## The two mock host names

| Name | Use |
|---|---|
| `<mock host>` | The normal HTTPS host. Callers send access tokens and JWT-SVIDs here. |
| `<mock mtls host>` | The client-certificate host. A caller presents an X.509-SVID as the TLS client certificate. |

Both names go to the mock service on `127.0.0.1:9120`, or on `mock-systems:9120` when the proxy is a container. The operator puts the real names in the snippet (RUNBOOK, step 6).
The operator puts the same two names, as https origins, in the env file of the mock service (RUNBOOK, step 6, "Run the mock service"). Each name must be the same in the snippet and in the env file.

On `<mock mtls host>`, Caddy asks for a client certificate (`client_auth` with `mode request`). Caddy does not require the certificate.
Caddy does not check who issued it. It passes the certificate that the client presented to the mock service, in one request header.

### The header Client-Cert

| Item | Rule |
|---|---|
| Name | `Client-Cert` (the name of RFC 9440) |
| Value | `:` + the standard base64 of the DER bytes of the certificate + `:` |
| Base64 | RFC 4648 section 4: the alphabet `A-Z a-z 0-9 + /`, with `=` padding, and no line break |
| Certificate | The first certificate that the client sent (the end-entity certificate). Not the chain. |
| Form of the value | `^:[A-Za-z0-9+/]+={0,2}:$` |
| When it is present | The client sent a certificate to `<mock mtls host>`. |
| When it is absent | The client sent no certificate, or the request came to `<mock host>`. The header is never empty. |
| Count | One header. A request with two `Client-Cert` headers is a fault. The service refuses it. |
| `Client-Cert-Chain` | Caddy never sets it. Caddy removes it from every request. The service reads it as absent. |

Caddy removes any `Client-Cert` header and any `Client-Cert-Chain` header that a client sends. It does this on both host names, before it sets its own header.
So a client cannot forge a certificate. This is true only while Caddy is the sole way to reach the mock service. For this reason the compose file publishes the port of the service on `127.0.0.1` only, so that only a program on the host reaches it.
Every process of the host that can open `127.0.0.1:9120` is a direct client of the service. It can send the bytes of the certificate of any SVID with no key, and any `Host`. So the host runs nothing that is not trusted, and the port is on the loopback address only. The compose file gives the service the default network of its own project. The policy engine of the mock service is the one other container of the project, and it is on that network: a container there can open the port of the service. So the policy engine is the stock program by digest, it makes no call of its own with the arguments of the compose file, and its policy cannot make one (it has no `http.send`). No container of another project joins the network. When the proxy is a container, only the Caddy container joins it.

The TLS handshake proves that the client holds the private key of the certificate. Nothing else is checked.
The mock service must check these things itself:

1. The value holds exactly one certificate, and the certificate that the service verifies is the whole value. `X509Certificate` reads the first certificate that it finds, drops the bytes after it, and reads a certificate that sits inside another one in place of the outer one. The TLS handshake proves only that the client holds the key of the certificate that it presented, and it does not prove who issued that certificate. So a client can put the SVID of another agent inside a certificate of its own, and a service that keeps the inner certificate takes the client for that agent.
2. The certificate chain, against the SPIFFE bundle of the identity gateway. The service reads the bundle again every 300 seconds. When a new copy cannot be fetched, the service goes on with its old copy for up to one hour after the last good read, and then it refuses the call. So an authority that the gateway removed stays trusted for up to one hour in that time.
3. The validity time of the certificate.
4. The SPIFFE ID in the URI name of the certificate.

A service reads the header in this way (Node 22). The result is `null` when there is no valid certificate:

```js
import { X509Certificate } from 'node:crypto';

const header = req.headers['client-cert']; // A string, or undefined. Node joins two headers with a comma, so the match below fails.
const match = /^:([A-Za-z0-9+/]+={0,2}):$/.exec(header ?? '');
let certificate = null;
try {
  if (match) {
    const bytes = Buffer.from(match[1], 'base64');
    const read = new X509Certificate(bytes);
    // X509Certificate reads the first certificate that it finds in the bytes. Keep the result only when it is the whole value.
    if (read.raw.equals(bytes)) certificate = read;
  }
} catch {
  // The bytes are not a certificate. The request has no certificate.
}
```

`x509Svid` of `@vsa/id-kit` makes this check and the three other checks.

### The local proof

`prove-mock-mtls.mjs` starts the real Caddy (the image `caddy:2`) with the real `Caddyfile` and the real snippet.
It uses high ports on the loopback address and a local CA. It puts a small echo backend behind Caddy.
It calls both host names with curl, over HTTP/1.1 and HTTP/2, and checks the header at the backend:

- A request with a client certificate reaches the backend with that certificate in `Client-Cert`.
- A request without a client certificate reaches the backend with no `Client-Cert` header.
- A forged `Client-Cert` header is removed on both host names. A forged `Client-Cert-Chain` header is removed too.
- The client certificates are self-signed. No CA of Caddy knows them. So Caddy passes a certificate that it did not check.

It needs Node 22, Docker, curl and openssl, and it runs on Linux:

```sh
node deploy/server/prove-mock-mtls.mjs
```

The script removes its container and its temporary folder at the end. The exit code is 0 when every check passes.

## The mock service

The mock service is one container, and its policy engine is a second container of the same compose project. The service serves the mock systems of the tenants. The data of a tenant is synthetic. A caller reads and writes it with a token or an SVID of an agent.
The operator makes a tenant with one call (RUNBOOK, step 6, "Make or reset a tenant").

| Item | Value |
|---|---|
| Image | `ghcr.io/apex-fusion/vector-service-agents/mock-systems`. CI builds it. The compose file names it by digest. |
| Files | `docker-compose.mock-systems.yml` and `.env.mock-systems.example`, and the policy folder `services/mock-systems/policy` of the repository. The operator puts them in `/srv/agents/mock-systems`. |
| Port | `127.0.0.1:9120` on the host, and `0.0.0.0:9120` inside the container. Only Caddy reaches it. |
| Health | `GET /healthz` answers 200 and writes no log line. |
| Memory limit | 2 GiB. A full store (100 tenants with 5000 log lines each) needs about 650 MiB of heap, and Node keeps its heap below half of the container limit. |
| Hardening | A read-only file system, with a small memory file system on `/tmp`. No Linux capability. No new privileges. |
| State | In memory. A restart loses every tenant and its log. There is no volume. |
| Keys | None. The service holds no key and no wallet. Its one secret is the operator token in the env file. |
| Reads | The identity gateway, the node and the indexer of the Vector ledger, and the marketplace indexer. The checks of a token, of an approval and of a verdict record use them, and the marketplace indexer is read by the check of a verdict record only. The start needs none of them. A call whose check cannot read a source gets `503`. |
| Policy engine | Open Policy Agent (OPA) 1.23.2, the stock image of its project by digest, in the container `mock-systems-opa`. It decides the calls to the cloud systems of a tenant whose decider is `opa`. A tenant that names no decider has the built-in decision of the service, and never asks it. |
| Policy engine, the way in | No port on the host. The mock service asks it at `http://opa:8181` on the network of the project, when the line `MOCK_OPA_URL` of the env file has that value. With an empty line the service makes no tenant whose decider is `opa` (`409`, `decider_not_configured`). |
| Policy engine, the policy | The folder `policy` next to the compose file, read-only: `cloud.rego` and `.manifest`. The revision in the manifest is the SHA-256 of `cloud.rego`, and each decision names it. The program refuses a write of a policy or of data over its API, and it does not watch the folder: after a change to the folder, create the container again. |
| Policy engine, the limits | 256 MiB of memory, a read-only file system, no Linux capability, no new privileges, no env file and no setting. It makes no call of its own: the check of its latest release is off. Each decision goes to the log of the container, with its input. The input holds the facts of a call and no token. |
| Policy engine, when it is down | A call to a cloud system of a tenant whose decider is `opa` gets `503` and `decider_unavailable`. The service never decides such a call with its built-in decision. Each other tenant and each other route work as before. |

`.env.mock-systems.example` has a comment for each setting. Four groups need care:

- `MOCK_PUBLIC_BASE` and `MOCK_MTLS_BASE` are the origins of the two mock host names. They must name the same hosts as the snippet. A call that names another host gets `421`.
- `MOCK_OPERATOR_TOKEN` is the one secret. It is empty in the example, and the service does not start without it.
- The three `VECTOR_IDENTITY_*` values are the values that the identity registry deployment on Vector mainnet published on 2026-11-03.
- `MOCK_OPA_URL` is the address of the policy engine. It is empty in the example. Set it to `http://opa:8181` to let the operator make a tenant whose decider is `opa`. It is the one setting that is an http origin: the policy engine is a container on the network of the project.

### The local proof of the policy

`prove-mock-opa.mjs` starts the real Open Policy Agent: the image of the compose file, with the arguments of the compose file and the policy folder of the repository.
It publishes the port of the program on the loopback address of the developer machine only. Then it gives one table of cases to the built-in decision of the mock service and to the policy, and it fails on any difference:

- Each named case of `services/mock-systems/test/support/cloud-cases.ts` gets the answer that the table names, from both.
- The facts of each combination of that file, 23,040 sets of facts, get the same answer from both.
- An input that is not of the shape that the service sends gets no decision.
- Each answer has a decision id, and it names the revision of the policy: the SHA-256 of `cloud.rego`.
- The program refuses a write of a policy or of data over its API.

No CI job runs the policy. Run the script after each change of the policy, of the built-in decision, or of the version of the image. It needs Node 22 and Docker, and the packages of the repository (`pnpm install`):

```sh
node deploy/server/prove-mock-opa.mjs
```

The script removes its container at the end. The exit code is 0 when every check passes.

A call needs the right host. `POST /admin/tenants` and every route of a system that takes an access token or a JWT-SVID go to `<mock host>`. A route that takes an X.509-SVID goes to `<mock mtls host>`.
`GET /healthz` answers on both hosts. The service refuses a `Client-Cert` header on `<mock host>`: Caddy removes that header there, so a call that carries it did not pass through Caddy.

## Rules for the host

- **Jobs stay in memory.** A runtime keeps its jobs in memory. A restart of a runtime, of Docker or of the host stops every job that runs.
  A restart during a run is forbidden. Before any restart, each runtime must say `free` on `/status`.
  Reload Caddy. Do not restart it.
- **The mock service keeps its tenants in memory.** A restart of the mock service, or a reboot of the host, loses every tenant and its log. It holds no job, so the check of the runtimes does not cover it.
  Make each tenant again after such a restart (RUNBOOK, step 6, "Make or reset a tenant").
- **Keys are made on the host and stay on it.** No key is made on another machine. No key leaves the host.
  A key file is in `/srv/agents/keys`, or in an env file with mode 600. See the RUNBOOK, section "Keys".
- **The agents of this folder build no image on the host.** CI publishes the images. A compose file names an image by its digest.
- **No container port is public.** See the section "Folders and ports".
