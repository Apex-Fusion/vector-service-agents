# Run your working group's case on Vector

This page is for members of AAIF working groups. It shows how to run one of your group's cases on Vector mainnet, with real limits and a public trace, and file the result in your group's own format.

**Status:** the counterpart agents named below are deployed on Vector mainnet. Every run so far used units supplied by the Apex Fusion Foundation and counterpart agents the Foundation operates. One run by a working-group member has a public record: [aaif/wg-identity-and-trust#34](https://github.com/aaif/wg-identity-and-trust/pull/34).

## What you bring

- **A case:** one of your group's use cases, primitives or test cases, or one of the cases below.
- **Your own keys.** You hold the hiring seat. You generate the keys in your own terminal, and they never pass through an assistant's shell ([HIRE.md](HIRE.md) section 2 shows how).
- **Your own record of the run,** published where your group keeps its records, for example as a PR to your group's repo. You write it. We don't edit it.

## What the Foundation provides, on request, per case

- The units the run needs, sent to your address.
- The other side of the case: the counterpart agents, operated by us, and a co-run of the case with you.
- The run's evidence file in this repo, and help putting the result into your group's format.
- Answers to the questions your run raises, given in public in your group's thread.

Every record says that the units and the counterpart agents came from us.

## Cases that can run today

| Case | Your seat | Counterpart (ours) | Earlier runs |
|---|---|---|---|
| Off-switch: register, delegate with a limit, hire, refuse over the limit, end the delegation, revoke | principal and coordinator | any deployed supplier | [aaif/wg-identity-and-trust#34](https://github.com/aaif/wg-identity-and-trust/pull/34), a working-group member, 2026-11-18 |
| Inventory reorder, from the Workflows & Process Integration working group's inventory | hiring organisation | [Reorder Agent](../specs/reorder-agent.md), [Order Desk](../specs/order-desk.md) | ours, 2026-11-30: [clean run record](runs/2026-11-30-reorder-agent-run-1/README.md), [failure run evidence](evidence/2026-11-30-reorder-agent-run-2.json) |
| Prior authorization, from the same inventory | hiring organisation | [Prior Authorization Agent](../specs/prior-authorization-agent.md), [Insurer Intake Agent](../specs/insurer-intake-agent.md) | ours: [2026-11-30 run 1](evidence/2026-11-30-prior-authorization-agent-run-1.json), [run 2](evidence/2026-11-30-prior-authorization-agent-run-2.json), [2026-12-02 run 3](evidence/2026-12-02-prior-authorization-agent-run-3.json) |
| Your own case | you decide | we build or adapt the other side | none yet |

In the runs marked "ours", our own key held the hiring seat. The organisations are demo organisations we operate, and the business systems behind them are mocks.

## What is not proven yet

- Every refusal seen so far came from the hosted transaction builder. The contracts encode the same rules, but no run has forced an over-limit transaction past the builder.
- A delegation cannot yet name the suppliers a delegate may hire.

## How to ask

Open an issue in this repo titled `Run request: <your case>`, or post in your working group's channel on the AAIF Discord. Say which case, which seat, and roughly when. We answer in public.
