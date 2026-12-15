# Waiter lifecycle model

Version 1.3.0 separates a GET starting from its response arriving. The previous model could not show that a terminal response lost to expiry. Keep the 1.2.0 files for historical checks. Use these byte-identical copies from `evidence/model/SHA256SUMS.v3` for current verification:

| File | SHA-256 |
| --- | --- |
| `waiter_model_check_v3.py` | `8133d72c7fd3620dca6a010eee52a514a2fbefad4ee10a9d61067d596a410b58` |
| `waiter-model.v3.json` | `20def64d01fa96113695c3ea83fbbb6eb1b7ac7a4d2e31db09bb525f59c93c1a` |
| `checker-report.v3.json` | `c13c710a58efd64b2a281b1c27c70abf5f25429193341c166461b1eb4c4cccb0` |

## Reproduce the checks

Run from the TypeScript repository root with Python 3 (standard library only), Node.js 22 or 24 and the locked development dependencies:

```bash
python3 tools/waiter-model/waiter_model_check_v3.py --model tools/waiter-model/waiter-model.v3.json --check --negative
npm run build
node --test tests/waiter-model.test.mjs tests/sdk-parity.test.mjs tests/independent-jobs.test.mjs
node --test --test-name-pattern='^SSE (delegateAndWait|waitForDelegatedJob):' tests/sdk-parity.test.mjs
node --test --test-name-pattern='^delegated waiter keeps target stream' tests/background.test.mjs
```

Expect exit 0, 992 states, 1,048 edges, depth 10, 24 replayed witnesses and 18 mutants with exactly their declared violations. The distribution test checks the hashes. A model or checker change requires a new shared version and digests.

## Bounds and assumptions

The eight initial states combine waiter mode, capability availability and whether the caller retained the request. One GET can be pending. Three polls allow two running snapshots and a terminal one. The budget starts fresh, can become partly spent, and expires independently of poll count. At the boundary, expiry precedes delivery. Cancellation or expiry can stop negotiation, a pending read or the interval between reads. A pending response may still arrive but cannot change that local outcome.

The checker stops incomplete searches beyond 60,000 states or depth 16. It checks finite safety, not liveness, real clock scheduling, interruption latency or every malformed payload. The pinned server is `digitalygo/envai-teams@942e61b745914617d2c146ace2a4b311850729f7`.

## Production mapping

`tests/sdk-parity.test.mjs` runs all 53 frozen revision 3 cases through the public client over loopback HTTP. Its supplemental `resumeDelegatedJob` tests check that `independent_jobs` alone produces a `CompatibilityError` after one capability GET and no task reads (P3), and that a completed snapshot differing only in `task_id` produces a `ProtocolError` after one capability GET and one task GET (P5). Neither case allows mutations. `tests/independent-jobs.test.mjs` exercises the same public waiters with a local fetch that can deliver success despite a stop.

| Properties | Production code in `src/client.ts` | Conformance checks |
| --- | --- | --- |
| P1, P2, P3, P8 | `waitForIndependentJob` and `resumeDelegatedJob` negotiate their own feature and issue only `readJobSnapshot` GETs. Failure leaves the loop. | `independent.capability.*`, `delegated.capability.*`, exact operation and GET sequences on local stops |
| P4, P7 | `jobSnapshot` distinguishes running and the three terminal statuses. `readJobSnapshot` propagates API errors. | `independent.poll.running_to_*`, `independent.status_outside_production`, `independent.task_unknown` |
| P5, P9, P10, `D.origin_required`, `D.origin_comparison` | Independent identity requires the execution target and explicit empty origin. Delegated identity uses the receipt target, requires nonempty origin and compares it with a retained request. | `independent.mismatch.*`, `delegated.poll.*`, receipt-only empty, missing and valid origins with both capabilities, including omitted target |
| P5, P9, `D.origin_required`, `D.origin_comparison` (SSE) | `delegateAndWait` passes the request origin to `pollDelegatedJob`. `waitForDelegatedJob` passes only the receipt. Both poll the origin chat with `getDetachedTask` while the target stream stays open. | The `SSE` tests in `tests/sdk-parity.test.mjs` accept an omitted target and reject a conflicting target or empty origin. Only `delegateAndWait` rejects a different nonempty origin. |
| P6, both modes’ `whole_wait`, `live_start`, `stop_wins`, `timely_terminal` | `waitForJob` owns one deadline and signal. `assertLive` checks them after negotiation, reads and delays, and before returning. | `*.timeout`, `*.caller_cancellation`, `independent.timeout.terminal_after_deadline` (running, second GET pending, expiry, attempted completed write), plus negotiation and poll stops and timely terminal controls in both modes |

The eight SSE checks cover identity, not the durable waiters’ GET-only contract. They assert the target subscription, capability reads and one origin task GET. Only `delegateAndWait` sends a delegation POST, exactly once. The server advertises `independent_jobs` so an empty origin reaches `pollDelegatedJob` rather than failing the generic task reader’s capability check. The background test also follows a running job to completion with target events.

The local clock tests spend 60 of 100 ms negotiating. A terminal response at 90 ms succeeds. At 110 ms it must fail even though a timeout restarted after negotiation would still allow it. The HTTP test uses the fixture’s actual 10 ms interval and 120 ms timeout. A server write attempt does not imply delivery to a socket that fetch already closed.
