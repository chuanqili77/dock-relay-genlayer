# Dock Relay

Dock Relay is a dispatch and handoff tool for riding groups using Citi Bike in New York. A meetup owner ranks two to four stations, sets a bike threshold, and nominates a ride lead. Independent GenLayer validators read Citi Bike's public station-status feed and agree on per-station readiness. The contract assigns the first qualifying station or holds the dispatch. Only the nominated wallet can accept an assigned meetup.

## Use the dispatch desk

The [public dispatch desk](https://chuanqili77.github.io/dock-relay-genlayer/) provides a read-only field log for visitors. Open a numbered record to inspect the order, station findings, participants, and available Explorer links. For writes, use MetaMask or OKX Wallet on Stable Studionet (61999). Create a dispatch as the owner, then verify its route. The nominated ride lead can accept the result. Writes require test GEN for the current consensus protocol fee.

## Contract and evidence

`contracts/dock_relay.py` records immutable station priorities and a per-owner creation reference. The owner can move a dispatch from `PENDING` to `ASSIGNED` or `HELD`. The nominee can move `ASSIGNED` to `ACCEPTED`. Both terminal states are preserved. The network compares normalized eligibility, rather than raw bike counts, because the operator feed changes during a consensus round. Missing or invalid station data leaves the dispatch pending. A mismatch in observations can prevent agreement, so consumers should use finalized state.

- [Deployment evidence](evidence/deployment.json)
- [GenVM lint and source fingerprint](evidence/lint.txt)
- [Citi Bike station status](https://gbfs.citibikenyc.com/gbfs/en/station_status.json)
- [Citi Bike station directory](https://gbfs.citibikenyc.com/gbfs/en/station_information.json)

The record represents the observations used for that dispatch. It is not a reservation, guarantee of availability at arrival, or identity verification. The operator remains the source of station data. A held dispatch is terminal. Create a new dispatch to try updated stations or a revised threshold.

## Development

Node.js 22+ and Python 3.11+ are required.

```sh
npm ci
npm test
npm run dev
npm run build
GENVM_VERSION=v0.2.16 uvx --from genvm-linter==0.11.0 -- genvm-lint check contracts/dock_relay.py
```

The deployment script uses the pinned GenLayer SDK and the Stable Studionet faucet for an ephemeral account. It checks the chain ID and protocol fee quote. Run `node scripts/deploy.mjs` to deploy when the deployment record is empty or to verify the recorded deployment once a hash exists. The script checks finalized execution and exact deployed source. Run `node scripts/acceptance.mjs` for a new live acceptance run in a separate working copy because it submits real test transactions and regenerates the sample evidence files.

Use `VITE_BROWSER_ACCEPTANCE=1 npm run dev` to exercise the browser acceptance build with separate ephemeral test signers. Do not publish this build. The default production build excludes the test wallet.

## Acceptance records

- [Independent role and receipt evidence](evidence/script.json) records a completed handoff and a held route, plus unauthorized and duplicate handoff rejections.
- `npm run verify:live` rechecks finalized receipts, exact deployed source, and current latest-final dispatch state without signing or broadcasting transactions.
- [Legacy envelope rejection](evidence/legacy-submission-receipt.json) and [invalid fee sizing rejection](evidence/fee-sizing-receipt.json) remain available as transport diagnostics. Neither created a contract.
- `public/stations.json` is a fallback station directory derived from the operator feed. It is used for names and candidate selection. Validators fetch live station status directly and do not use this snapshot.
- [Browser acceptance](evidence/browser.json) records an independent owner and nominee completing the full handoff through the browser UI. The browser used in-memory SDK signers and forwarded unmodified RPC requests to Stable Studionet through the test runner's network transport. Hardware and real-extension signing were not exercised.
