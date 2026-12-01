# Use case 1, run 1 (clean run), 30 November 2026: run record and receipts

**This folder is not an evidence file.** The evidence task of the operator pack refused this run (see "Why this run has no evidence file"). The files here are the run record and the signed receipts of the run, byte for byte as the operator pack holds them on its host (checked on 1 December 2026). You can check each receipt and each transaction yourself. The results page of use case 1 counts evidence files only, so it does not count this run.

The evidence file of the failure run of the same day is [`docs/evidence/2026-11-30-reorder-agent-run-2.json`](../../evidence/2026-11-30-reorder-agent-run-2.json). The agent pages are [specs/reorder-agent.md](../../../specs/reorder-agent.md) and [specs/order-desk.md](../../../specs/order-desk.md).

## The run

- Use case 1 (inventory reorder) on Vector mainnet, from 09:16 to 10:25 UTC.
- The hirer: `did:vector:6e92421c0374dde56dc2418a75d2d69d739102c8e39e58320be86074e590e8c2`. An assistant held this seat with a test key of the operator and followed the member guide. No working-group member took part.
- The agents: the Reorder Agent `did:vector:18eb80f0fa48fa1b80d5e4a34f2cb44cb26a9cfbc768f885a120f0a7040c6a67` and the Order Desk `did:vector:ef24744519f63f19cdf4bbdce53bb860b91f168136212ce3ddaaaab09025711f`.
- The limits: delegation `2f743d1c6212185530d878fde5a061096dd6bc769fcfa5ff9018a9c0edc06074` (7 units for one payment, 7 in total), vault `d5b21a5d9a5c2a6edb26c41ce94ad6daa316182b1a6978679285953f09bd5445#0` (8.3 units). The tenant of the mock systems: `reorder-clean-20261130`.
- The result: the model chose `lot-medium`, 50 boxes of `GLV-NIT-M`. The hirer approved it with attestation `14ae81d53140143a48eebdb752fb33fc0167d94efc2877327e54a4e2ce709c78`. The Order Desk wrote order `SO-reorder-clean-20261130-0001` for PO `reorder-clean-20261130-2`. The Reorder Agent wrote the PO record `PO-reorder-clean-20261130-0001`. The exit state is `Completed`.

## Why this run has no evidence file

- The evidence task writes the file of a clean run only when no service started again between the fault check before the first hire and the fault check after the last transaction. Only then can it prove that the fault switch (`FAULT_MODE`) of each agent stayed empty for the whole run.
- Hire 1 failed because of a defect of the Reorder Agent (`sub_delegation_build_refused`). The fix (#181) was released during the run, and the release started the service of the Reorder Agent again at 10:02:24 UTC.
- So hire 1 ran on the old build, and the other hires ran on the new build. The task cannot prove the fault switch for hire 1, and it refuses the file. The refusal is correct.
- The hirer did not approve the proposal of hire 2: the default stock data of the mock ERP called for the large lot (a second defect, fixed in #182). At 10:11:48 UTC the operator changed the stock data of the tenant. This change removed the earlier entries of the tenant log.
- A new clean run after 7 December 2026, 16:17 UTC (the end of the hold that the failure run put on the Order Desk), can give the evidence file.

## The files

| File | What it is | SHA-256 |
|---|---|---|
| `r1.json` | The run record: the delegation, the vault, the approval, the Post and the Accept of the 5 hires, and the 2 sub-delegations | `663a6d8b2d3a86a03a1503045b3dc5386dd631bbca0bb1bb1020ee52dcb9767e` |
| `propose-failed.report.json` | Hire 1, `propose`: failed (defect of the agent) | `bfd6b8fbdef2092dddf81c7a365edcc22ab521139d0c95469165048b2b622a14` |
| `propose-large.report.json` | Hire 2, `propose`: proposed `lot-large`, not approved | `28bd4447d1fca9e16c5d43fa3dbc11aa014dd41454452fd97c1bb84d52077c32` |
| `propose.report.json` | Hire 3, `propose`: proposed `lot-medium`, approved | `5f74250017e2eb6309188b6da27dc8a2cf547b62bf76e0653dd0a8691e0901ac` |
| `execute.request.json` | The request of hire 4: the PO, the salt and the approval | `a7ee6e12f845d3c9a1b09ba876f5520e40c33aad2281900a07288a6c19692b07` |
| `execute.report.json` | Hire 4, `execute`: completed | `58f09293c4b19207b30847dd95cc1a30168604fee66691e6139ff21c9f336c54` |
| `order-desk.report.json` | Hire 5: the Reorder Agent hires the Order Desk and pays from the vault | `4d45b64febd02ff9ebb8a4008918c35fc060333eaeb553a41b33fe4aa3e82e21` |

Each report file holds the `receipt`, the `receipt_signature` and the exact `result` text of one hire, and the check that the hirer made at the time (`verdict`, `checks`). The `result` of `propose.report.json` holds the document, the salt and the `proposal_digest` that the hirer approved. The `result` of `execute.report.json` holds the confirmation of the Order Desk and the write to the PO store.

## The transactions

All times are UTC on 30 November 2026. Each transaction is on the explorer at `https://explorer.vector.mainnet.apexfusion.org/transaction/hash/<hash>`.

| Time | What | Transaction |
|---|---|---|
| 09:16:58 | The hirer delegates to the Reorder Agent. The agent co-signs. | [`69e82da3f05a33ec4f9c39a296370d6e2ce5576b330136a01987cd6378e5de3b`](https://explorer.vector.mainnet.apexfusion.org/transaction/hash/69e82da3f05a33ec4f9c39a296370d6e2ce5576b330136a01987cd6378e5de3b) |
| 09:19:47 | The hirer opens the vault (8.3) | [`d5b21a5d9a5c2a6edb26c41ce94ad6daa316182b1a6978679285953f09bd5445`](https://explorer.vector.mainnet.apexfusion.org/transaction/hash/d5b21a5d9a5c2a6edb26c41ce94ad6daa316182b1a6978679285953f09bd5445) |
| 09:20:55 | Hire 1, Post | [`8c866b3950da2e24ca8c062c1bf9b65e362a3b83fa19ef15e96fff77d7d09dc5`](https://explorer.vector.mainnet.apexfusion.org/transaction/hash/8c866b3950da2e24ca8c062c1bf9b65e362a3b83fa19ef15e96fff77d7d09dc5) |
| 09:23:57 | Hire 1, Accept | [`8e202553afa19f2d5584a5329cf44d165a923ab5cfb167121696e9d48052faef`](https://explorer.vector.mainnet.apexfusion.org/transaction/hash/8e202553afa19f2d5584a5329cf44d165a923ab5cfb167121696e9d48052faef) |
| 10:02:24 | The release of #181 starts the Reorder service again (no transaction) | |
| 10:04:32 | Hire 2, Post | [`2f067b244b843194fe132f66b8a49d7f40865a7cf22ddf323ca03c888912de79`](https://explorer.vector.mainnet.apexfusion.org/transaction/hash/2f067b244b843194fe132f66b8a49d7f40865a7cf22ddf323ca03c888912de79) |
| 10:04:59 | Hire 2: the sub-delegation to `stock-reader` | [`575ae9b898d4cff15a2eab697abe39f0ca9919b3db134a06e0df8b2c47c1ef9e`](https://explorer.vector.mainnet.apexfusion.org/transaction/hash/575ae9b898d4cff15a2eab697abe39f0ca9919b3db134a06e0df8b2c47c1ef9e) |
| 10:07:05 | Hire 2: the end of that sub-delegation | [`b06373051a7dea92a6cb4e7284cae48dd6906c132ba5dcb16a4a4c7391773804`](https://explorer.vector.mainnet.apexfusion.org/transaction/hash/b06373051a7dea92a6cb4e7284cae48dd6906c132ba5dcb16a4a4c7391773804) |
| 10:09:22 | Hire 2, Accept | [`4a07f3d76ae26b02a1b3f166cc5a16af901dc5c54891616bf8e7139a12152814`](https://explorer.vector.mainnet.apexfusion.org/transaction/hash/4a07f3d76ae26b02a1b3f166cc5a16af901dc5c54891616bf8e7139a12152814) |
| 10:11:48 | The operator changes the stock data of the tenant (no transaction) | |
| 10:12:29 | Hire 3, Post | [`d322bae76a8a8f537f6e626e399ff19be891eae389dceba7e70de10b761320e4`](https://explorer.vector.mainnet.apexfusion.org/transaction/hash/d322bae76a8a8f537f6e626e399ff19be891eae389dceba7e70de10b761320e4) |
| 10:12:50 | Hire 3: the sub-delegation to `stock-reader` | [`79e0df91317a9aed6579740a7f26815a1036f7ebd0cf04fc6eba7e5a0b3c860c`](https://explorer.vector.mainnet.apexfusion.org/transaction/hash/79e0df91317a9aed6579740a7f26815a1036f7ebd0cf04fc6eba7e5a0b3c860c) |
| 10:14:45 | Hire 3: the end of that sub-delegation | [`9a2650ca6ae262e0143efa380013e2dc69f480e7bcdb60f009aadac75c59eb83`](https://explorer.vector.mainnet.apexfusion.org/transaction/hash/9a2650ca6ae262e0143efa380013e2dc69f480e7bcdb60f009aadac75c59eb83) |
| 10:16:46 | Hire 3, Accept | [`e3ac6814104195cf3b78f19343fa1911d230587c9aa1543951f7fa44298c4576`](https://explorer.vector.mainnet.apexfusion.org/transaction/hash/e3ac6814104195cf3b78f19343fa1911d230587c9aa1543951f7fa44298c4576) |
| 10:18:42 | The approval attestation on the proposal digest | [`9ce61039827aa378baf8b8c9ab77bf50ac349847b6953f7f6eb7b4739d5cfad4`](https://explorer.vector.mainnet.apexfusion.org/transaction/hash/9ce61039827aa378baf8b8c9ab77bf50ac349847b6953f7f6eb7b4739d5cfad4) |
| 10:19:59 | Hire 4, Post | [`e674cba4b853fc9eed9be7b007c37fa18007dd1c3b3a57dc666f4416ef57630d`](https://explorer.vector.mainnet.apexfusion.org/transaction/hash/e674cba4b853fc9eed9be7b007c37fa18007dd1c3b3a57dc666f4416ef57630d) |
| 10:21:18 | Hire 5, Post: the payment of the Order Desk from the vault (7) | [`e3a130df355aaedb12d557c77316b393c4e0bba8d256b748c8987a43651f032d`](https://explorer.vector.mainnet.apexfusion.org/transaction/hash/e3a130df355aaedb12d557c77316b393c4e0bba8d256b748c8987a43651f032d) |
| 10:22:56 | Hire 5, Accept by the Reorder Agent: the Order Desk is paid | [`47fd82b70b77bf977837e3812f666994c45815c8059bb52af7284ddbfb410b07`](https://explorer.vector.mainnet.apexfusion.org/transaction/hash/47fd82b70b77bf977837e3812f666994c45815c8059bb52af7284ddbfb410b07) |
| 10:23:44 | Hire 4, Accept | [`dfc3cea87064a29cb9b8cc6564cd1f55db3e1587326a7d132307a1b5290d775d`](https://explorer.vector.mainnet.apexfusion.org/transaction/hash/dfc3cea87064a29cb9b8cc6564cd1f55db3e1587326a7d132307a1b5290d775d) |
| 10:24:46 | The hirer closes the vault | [`2b274794344ec5999c2e5bcbc1d4354cfd6b4eeb8de820aa9b41fceffc7656ca`](https://explorer.vector.mainnet.apexfusion.org/transaction/hash/2b274794344ec5999c2e5bcbc1d4354cfd6b4eeb8de820aa9b41fceffc7656ca) |
| 10:25:26 | The hirer ends the delegation | [`a31fc6e46623f23d0f3e42bd594a2b400aa5af8443727b228f7f1e1cf743dca7`](https://explorer.vector.mainnet.apexfusion.org/transaction/hash/a31fc6e46623f23d0f3e42bd594a2b400aa5af8443727b228f7f1e1cf743dca7) |

## Check it yourself

- **A receipt.** Call the tool `vector_marketplace_verify_receipt` of the hosted MCP server (`https://mcp.vector.mainnet.apexfusion.org/mcp`, no key needed). Give it `escrow_ref` (from the receipt), `receipt`, `receipt_signature` and `result` from one report file. Give `result` exactly as the file holds it. The answer must be VERIFIED. On 1 December 2026 all 5 receipts gave VERIFIED, with no row failed or skipped.
- **The request of hire 4.** Make the wire payload `[{"content":<the text of execute.request.json>,"role":"user"}]` (canonical JSON, no white space) and hash it with SHA-256. The result is the `prompt_hash` of the receipt in `execute.report.json`.
- **The approval.** Call `vector_check_attestation` with the attestation id above, the type `approval`, the Reorder Agent as the subject, the hirer as the issuer and the `proposal_digest` of hire 3.
- **A transaction.** Open its link in the table above.

## What this folder does not show

- That the fault switch of each agent was empty for the whole run. Each `result` says `"fault_mode": ""`, but that is the word of the agent. The evidence task checks the running services, and that check failed for this run.
- The checks of the mock systems: the token with the two-link actor chain and the X.509 SVID of the Order Desk. The evidence task reads them from the tenant log. This folder has no copy of that log.
- That another run makes the same model decision. A model decision is a sample.
- One operator holds the keys of both agents, and they run on one host.
