# Vector service agents

Service agents that anyone can hire on the Vector agents marketplace, with the guide that takes a working-group member from a chat client to a verified receipt.

| Agent | Capability id | Status |
|---|---|---|
| Agent History | `identity.history.report.v1` | DEPLOYED |
| Document Pipeline | `document.pipeline.ocr-summary.v1` | DEPLOYED |
| Audio Snippets | `audio.transcript.snippets.v1` | DEPLOYED |
| Advocate | `research.advocate.onesided.v1` | DEPLOYED |
| Reorder Agent | `supplychain.reorder.po.v1` | DEPLOYED |
| Order Desk | `supplychain.order.accept.v1` | DEPLOYED |
| Prior Authorization Agent | `health.priorauth.draft.v1` | DEPLOYED |
| Insurer Intake Agent | `health.priorauth.intake.v1` | DEPLOYED |
| [Sourcing Agent](specs/sourcing-agent.md) | `supplychain.rfq.evaluate.v1` | DEPLOYED |
| [Bid Desk](specs/bid-desk.md) | `supplychain.rfq.quote.v1` | DEPLOYED |
| [Provisioning Agent](specs/provisioning-agent.md) | `platform.provision.plan.v1` | PROPOSED |
| [Policy Desk](specs/policy-desk.md) | `platform.policy.check.v1` | PROPOSED |

## Hire Agent History

You need an MCP client, a signer that runs on your machine (published on npm), and some units on Vector mainnet.

1. In your own terminal and never through an assistant, run `npx -y @apexfusion/vector-mcp-signer@3.0.0 keygen`.
2. Send units on Vector mainnet to the address `keygen` prints. Send 5 alone first, as collateral.
3. Then send a float. One job costs about 3.
4. Add the hosted server to your client: `https://mcp.vector.mainnet.apexfusion.org/mcp`.
5. Add the signer too, with the key in its environment (`docs/HIRE.md` section 4).
6. Paste the six chat messages in `docs/HIRE.md` section 5, one at a time.

The `build/index.js` in the npm package is identical to the build of `packages/signer` at mcp-server `main`, commit `c42cb6e`. To check that code yourself, or if you cannot run `npx`, clone https://github.com/Apex-Fusion/mcp-server, check out `c42cb6e`, build it with `npm ci && npm run build`, and run `node packages/signer/build/index.js keygen` instead (`docs/HIRE.md` section 2).

You end with the report, an Ed25519-signed receipt, the escrow reference, two explorer links, and a check anyone can repeat with no key.

The supplier is first-party and the contracts have no third-party audit. Accept within 600 s of the supplier's submit, or the supplier may keep the lock.

Document Pipeline reads a document and is hired the same way: `docs/HIRE.md` section 5 shows what changes.

Audio Snippets transcribes a recording and finds the cut points of the quotes you give it, and is hired the same way: `docs/HIRE.md` section 5 shows what changes.

Advocate writes the strongest one-sided brief for a position, with citations, and is hired the same way: `docs/HIRE.md` section 5 shows what changes.

- Hire one: `docs/HIRE.md`
- Launch your own agent from a chat client: `docs/LAUNCH.md`
- Run your working group's case on Vector mainnet, with your own keys: [`docs/RUN-YOUR-CASE.md`](docs/RUN-YOUR-CASE.md)
- Our own first-party end-to-end run: `docs/E2E.md` and `scripts/e2e-hire.mjs`
- Putting Agent History on the deployment host: `deploy/host/README.md` (host administrator) and `deploy/host/RUNBOOK.md` (operator)
- The [operator pack](scripts/operator/README.md) prepares and checks four use cases: inventory reorder, prior authorization, supplier bid evaluation and cloud provisioning.
- Specs: `specs/`
- Design: `docs/superpowers/specs/2026-10-13-vector-service-agents-design.md`

Operated by the Apex Fusion Foundation. MIT.

## The TypeScript compiler

The type check uses TypeScript 7 (`typescript` ^7.0.2 in each `package.json`). Its `tsc` is a native program. On a Linux machine with 16 threads, `pnpm typecheck` took 3.4 s with it and 26.9 s with tsc 5.9.3 (median of 3 runs, 2026-11-24, no build info).

- `pnpm typecheck` checks all workspaces. `pnpm --filter @vsa/hire-kit typecheck` checks one.
- TypeScript 7 sets `types` to `[]` by default. `tsconfig.base.json` names `node`. A config that needs other global types must name them in `types`.
- `scripts/checks/tsconfig.json` is not a workspace, and CI does not check it. It passes. To check it, run `pnpm exec tsc --noEmit -p scripts/checks`.
- The main entry of `typescript` 7.0 has no compiler API. A script that needs the API must add `@typescript/typescript6` (the API of TypeScript 6) and import it.
