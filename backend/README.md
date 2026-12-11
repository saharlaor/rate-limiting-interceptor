<p align="center">
  <a href="http://nestjs.com/" target="blank"><img src="https://nestjs.com/img/logo-small.svg" width="120" alt="Nest Logo" /></a>
</p>

[circleci-image]: https://img.shields.io/circleci/build/github/nestjs/nest/master?token=abc123def456
[circleci-url]: https://circleci.com/gh/nestjs/nest

  <p align="center">A progressive <a href="http://nodejs.org" target="_blank">Node.js</a> framework for building efficient and scalable server-side applications.</p>
    <p align="center">
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/v/@nestjs/core.svg" alt="NPM Version" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/l/@nestjs/core.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/dm/@nestjs/common.svg" alt="NPM Downloads" /></a>
<a href="https://circleci.com/gh/nestjs/nest" target="_blank"><img src="https://img.shields.io/circleci/build/github/nestjs/nest/master" alt="CircleCI" /></a>
<a href="https://discord.gg/G7Qnnhy" target="_blank"><img src="https://img.shields.io/badge/discord-online-brightgreen.svg" alt="Discord"/></a>
<a href="https://opencollective.com/nest#backer" target="_blank"><img src="https://opencollective.com/nest/backers/badge.svg" alt="Backers on Open Collective" /></a>
<a href="https://opencollective.com/nest#sponsor" target="_blank"><img src="https://opencollective.com/nest/sponsors/badge.svg" alt="Sponsors on Open Collective" /></a>
  <a href="https://paypal.me/kamilmysliwiec" target="_blank"><img src="https://img.shields.io/badge/Donate-PayPal-ff3f59.svg" alt="Donate us"/></a>
    <a href="https://opencollective.com/nest#sponsor"  target="_blank"><img src="https://img.shields.io/badge/Support%20us-Open%20Collective-41B883.svg" alt="Support us"></a>
  <a href="https://twitter.com/nestframework" target="_blank"><img src="https://img.shields.io/twitter/follow/nestframework.svg?style=social&label=Follow" alt="Follow us on Twitter"></a>
</p>
  <!--[![Backers on Open Collective](https://opencollective.com/nest/backers/badge.svg)](https://opencollective.com/nest#backer)
  [![Sponsors on Open Collective](https://opencollective.com/nest/sponsors/badge.svg)](https://opencollective.com/nest#sponsor)-->

## Description

[Nest](https://github.com/nestjs/nest) framework TypeScript starter repository.

## Project setup

```bash
$ npm install
```

## Compile and run the project

```bash
# development
$ npm run start

# watch mode
$ npm run start:dev

# production mode
$ npm run start:prod
```

## Run tests

```bash
# unit tests
$ npm run test

# e2e tests
$ npm run test:e2e

# test coverage
$ npm run test:cov
```

## Deployment

When you're ready to deploy your NestJS application to production, there are some key steps you can take to ensure it runs as efficiently as possible. Check out the [deployment documentation](https://docs.nestjs.com/deployment) for more information.

If you are looking for a cloud-based platform to deploy your NestJS application, check out [Mau](https://mau.nestjs.com), our official platform for deploying NestJS applications on AWS. Mau makes deployment straightforward and fast, requiring just a few simple steps:

```bash
$ npm install -g @nestjs/mau
$ mau deploy
```

With Mau, you can deploy your application in just a few clicks, allowing you to focus on building features rather than managing infrastructure.

## Observability

In production applications, observability is essential for understanding how your system behaves, detecting issues early, and maintaining reliable performance.

[NestJS Observe](https://observe.nestjs.com) automatically instruments your NestJS application, giving you deep visibility into your system with minimal setup:

- **Distributed tracing:** Follow requests across services and understand how they flow through your system.
- **Waterfall analysis:** Visualize request execution and identify slow operations, bottlenecks, and unexpected delays.
- **Performance analysis:** Analyze application performance in real time and quickly pinpoint areas that need optimization.
- **Metrics:** Track key application and infrastructure metrics to understand system health and performance trends.
- **Logging:** Centralize and correlate logs with traces and other telemetry to make debugging easier.
- **Error tracking:** Detect errors quickly and investigate their root causes with the surrounding context.
- **SLA monitoring:** Track service-level objectives and identify when your application is approaching or exceeding defined thresholds.
- **Alarms and alerts:** Set up alerts for critical errors, performance degradation, SLA violations, and other anomalies so your team can react quickly.

To add it to this project, run this and approve the code it prints at [observe.nestjs.com/link](https://observe.nestjs.com/link) - signing up for free if you have no account:

```bash
$ npx @nestjs/observe link
```

It installs `@nestjs/observe`, wires it into `AppModule` and `main.ts`, and writes the app key and secret into `.env`, which every `nest start` script (`start`, `start:dev`, `start:debug`) then loads. In production, set `OBSERVE_APP_KEY` and `OBSERVE_APP_SECRET` in the environment instead.

Or do it by hand:

```bash
$ npm install @nestjs/observe
```

Then follow the [setup guide](https://docs.nestjs.com/observability/sdk) - it takes a single import and an app key.

The free plan needs no payment details and covers 300,000 events a month. You can also browse the [live demo](https://www.observe-demo.nestjs.com/dashboard) first - the whole dashboard over a busy service's data, with nothing to install.

## Resources

Check out a few resources that may come in handy when working with NestJS:

- Visit the [NestJS Documentation](https://docs.nestjs.com) to learn more about the framework.
- For questions and support, please visit our [Discord channel](https://discord.gg/G7Qnnhy).
- To dive deeper and get more hands-on experience, check out our official video [courses](https://courses.nestjs.com/).
- Deploy your application to AWS with the help of [NestJS Mau](https://mau.nestjs.com) in just a few clicks.
- Auto-instrument your application with [NestJS Observe](https://observe.nestjs.com). Distributed tracing, metrics, and logging made easy. Error tracking and performance monitoring for your NestJS applications.
- Visualize your application graph and interact with the NestJS application in real-time using [NestJS Devtools](https://devtools.nestjs.com).
- Need help with your project (part-time to full-time)? Check out our official [enterprise support](https://enterprise.nestjs.com).
- To stay in the loop and get updates, follow us on [X](https://x.com/nestframework) and [LinkedIn](https://linkedin.com/company/nestjs).
- Looking for a job, or have a job to offer? Check out our official [Jobs board](https://jobs.nestjs.com).

## Support

Nest is an MIT-licensed open source project. It can grow thanks to the sponsors and support by the amazing backers. If you'd like to join them, please [read more here](https://docs.nestjs.com/support).

## Stay in touch

- Author - [Kamil Myśliwiec](https://twitter.com/kammysliwiec)
- Website - [https://nestjs.com](https://nestjs.com/)
- Twitter - [@nestframework](https://twitter.com/nestframework)

## License

Nest is [MIT licensed](https://github.com/nestjs/nest/blob/master/LICENSE).

## Hourly account quota

`GET /limited` is the demo route. Sign in through `POST /auth/sign-in` and
send the session cookie with the request. Covered HTTP routes share the account’s
effective quota in each fixed UTC hour. The base defaults to 100 and any
active window bonus adds to it. Successful covered
responses include `x-count` with the remaining quota from that admission,
including `0` on the last slot. Exhaustion returns `429` with a UTC `retryAt`
and a whole-second `Retry-After` rounded up to the boundary. An admitted
request consumes a slot before validation or handler execution. An active
per-account pause bypasses quota charging and enforcement. Successful bypasses
also return `x-rate-limit-status: paused`; their `x-count` reflects the unchanged
quota balance, which can be zero. The session is still required.

`@RateLimitExempt()` marks auth, liveness, readiness, and admin routes.
Authentication and authorization still run for routes that require them.
Quota Redis uses `REDIS_URL` (defaults to `redis://127.0.0.1:6379`). Compose
uses its private Redis service. Redis determines the UTC window and atomically
checks and charges usage. Connection and command time share a 500 ms deadline.
A missing or uncertain admission decision returns `503` without executing
the handler. After a connection failure, a later request can reconnect after
a one-second cooldown. Ambiguous writes are never replayed.

Known Redis loss requires the [offline recovery procedure](#offline-policy-restore-after-known-redis-loss)
before covered traffic can resume.

### Supervisor verification

From the repository root, install locked dependencies and run the Docker-free
checks. The HTTP suite needs permission to bind a loopback socket.

```sh
npm --prefix backend ci
npm --prefix backend test
npm --prefix backend run test:e2e
npm --prefix backend run lint
npm --prefix backend run format:check
npm --prefix backend run build
(cd backend && npm exec -- tsc --noEmit --incremental false)
```

Run the opt-in suites against the isolated Compose project. The explicit empty
env file prevents Compose from reading the repository's local environment
file. Only synthetic PostgreSQL credentials are used. The HTTP suite starts two
local API instances and checks the full batch within one Redis UTC hour. Start
it with more than 30 seconds left in the hour.

```sh
export TEST_POSTGRES_PORT=55432 TEST_REDIS_PORT=56379
docker compose --env-file /dev/null -p rate-limiter-quota-test -f compose.identity-test.yaml -f compose.quota-test.yaml up -d --wait
npm --prefix backend run test:integration
npm --prefix backend run test:e2e:quota
docker compose --env-file /dev/null -p rate-limiter-quota-test -f compose.identity-test.yaml -f compose.quota-test.yaml down
```

For Redis-only integration verification, use
`npm --prefix backend run test:integration:quota` with the isolated Redis
service running and `TEST_REDIS_PORT` exported.

## Admin quota controls

Apply the backend migrations before serving admin traffic. Deploy the same
revision to every API replica before enabling policy changes. Existing usage,
bonuses, and reset and grant receipts remain readable. Mixed versions enforce
different policy, so deploy while covered traffic is stopped.

The `admin_operations` table records the globally unique operation ID, actor,
target, action, outcome, and creation and resolution times. Resets and grants
record their original UTC window end. Grants also record their amount. Policy
operations record a version and the original action payload, plus the normalized
UTC expiry for a finite pause. Foreign keys preserve audit references.
Audit rows have no automatic retention cutoff. The grant migration can be
reverted only while there are no grant rows. Its down migration fails if any
grant rows exist, including pending and expired ones. If grants have been
recorded, keep the expanded schema and roll forward with a compatible build
that understands existing grants and their audit rows. The policy migration
also refuses rollback while any policy audit row exists.

### HTTP contract

These endpoints require an authenticated admin session, are quota-exempt,
and return `Cache-Control: no-store`, including on authorization and validation
errors. The accounts GET, all mutation POSTs, and operation-status GET require
`X-Expected-Admin-Id` with the UUID of the admin the client expects to be signed
in. Missing or invalid values return `400`. If the authenticated admin differs
from the expected admin, the server returns `403` with
`code: "ADMIN_ID_MISMATCH"` before calling the account or operation service.
The authenticated principal supplies the audit actor ID.

- `GET /admin/accounts` returns `200` with `accounts`, `nextCursor`, `windowEnd`,
  `sampledAt` (Unix milliseconds sampled by Redis in the same read), and
  `nextBoundary` (Unix milliseconds when the page next needs a fresh sample).
  It pages by ascending UUID, with optional `after` and `limit` (1–50,
  default 20). Each account has `used`, `baseLimit`, `bonus`, `effectiveQuota`
  (base plus active bonus), `remaining` (effective quota less usage, floored at
  zero), `paused`, and `pausedUntil` (ISO UTC for a finite active pause, otherwise
  null), and independent `baseVersion` and `pauseVersion` fences. Versions
  are 19-digit decimal strings, with all zeroes for a field without a decision.
  See [quota activity and dashboard reads](#quota-activity-and-dashboard-reads)
  for filtering and last activity. A dashboard data failure returns `503`.

- `GET /admin/quota-window` returns `200` with
  `{"windowEnd":"2026-12-07T18:00:00.000Z"}`, using Redis time. It reads
  no audit records and changes no Redis or PostgreSQL state. Call it when
  starting a new window-bound action outside the dashboard.
- `POST /admin/accounts/{targetId}/reset-usage` accepts a JSON body containing
  exactly `operationId` (UUID) and `windowEnd` (canonical UTC hour-end in
  `YYYY-MM-DDTHH:00:00.000Z` form). The target must be an existing account.
  Generate one UUID per intended action and copy the window end from the accounts
  or quota-window GET.
  Preserve both fields on every retry. A reserved ID may only be reused by
  the original actor for the original target, action, and window end. UUIDs
  are normalized to lowercase. Cookie
  writes use the existing Origin and Sec-Fetch-Site checks. Nest
  authentication may ignore the session cookie for a cross-origin write,
  yielding `401` before the route's same-origin guard runs. If authentication
  succeeds and the route guard rejects the headers, the response is `403`.
  Both denials occur before any admin audit or quota changes.
- `POST /admin/accounts/{targetId}/add-extra-requests` accepts exactly
  `operationId` (canonical lowercase UUID), `windowEnd` (canonical UTC hour-end
  with a four-digit year from 0001 onwards), and `amount` (JSON integer from
  1 to 1,000,000). The same origin, session and target rules apply. Each
  account's combined bonus is capped at 1,000,000 for the window. A grant adds capacity to the original
  window without changing charged usage. A reset clears usage and preserves
  active extras. Redis expires the bonus at the same UTC boundary as usage.
  Repeating a grant requires the original actor, target, window, action,
  operation ID and amount.
- Policy writes use a canonical lowercase UUID as `operationId` and the
  account snapshot's matching field fence as `expectedVersion`. Copy
  `baseVersion` for base changes or `pauseVersion` for either throttling
  action. Redis compares the fence and applies the write in one evaluation.
- `POST /admin/accounts/{targetId}/set-base-limit` accepts `operationId`,
  `expectedVersion` and integer `baseLimit` (1 to 1,000,000). The change
  applies across windows, preserving usage and bonus. If usage already reaches
  the new effective limit, further charged requests receive `429`.
- `POST /admin/accounts/{targetId}/pause-throttling` accepts `operationId`,
  `expectedVersion` and exactly one of these `pause` objects.
  - `{ "mode": "duration", "minutes": 15, "sampledAt": 1796664500000 }` uses
    whole minutes from 1 to 10,080 and the original Redis `sampledAt` from
    the account snapshot. Expiry is that sample plus the requested minutes.
  - `{ "mode": "until", "until": "2026-12-07T18:30:00.000Z" }` uses a
    canonical UTC timestamp from `1970-01-01T00:00:00.002Z` through
    `9999-12-31T23:59:59.999Z` with exactly three millisecond digits.
  - `{ "mode": "indefinite" }` stays active until superseded by a new decision.
  - Redis validates finite deadlines at dispatch. An elapsed deadline yields
    `expired`. A future duration anchor or a deadline more than seven days
    ahead yields `not_applied`.
- `POST /admin/accounts/{targetId}/resume-throttling` accepts only
  `operationId` and `expectedVersion`. Resume preserves usage, base and
  bonus and can also establish the inactive state for an enforcing account.
- `POST /admin/accounts/{targetId}/close-policy` accepts the exact original
  policy POST body plus its `action`. It uses the same actor, target and
  same-origin requirements. A successful close inserts a terminal `closed`
  row and returns `409` with the operation. A racing reservation and the
  close contend for the same unique ID. If the policy reserved first, close
  returns that operation and can reconcile a matching receipt. Any differing
  actor, target, action, fence or payload returns a conflict. An exact later
  policy POST sees the tombstone and cannot dispatch.
- `GET /admin/operations/{operationId}` returns `200` with the originating
  admin’s operation or `404` if it is invisible to that actor. For a pending
  policy operation it can confirm a matching Redis receipt and record the
  result in PostgreSQL. Status never dispatches a quota mutation. Window
  operation status continues to read PostgreSQL only.

All mutations and the operation-status GET return a discriminated operation
shape. Reset uses `action: "reset_usage"` and omits `amount`. Grant uses
`action: "add_extra_requests"` and includes the integer `amount` for every outcome.
The window runs from one hour before `windowEnd` up to that timestamp, exclusive.
Policy operations omit `windowEnd` and `amount`. They use
`set_base_limit`, `pause_throttling`, or `resume_throttling`, include a
19-digit `policyVersion` and `expectedVersion` strings and nullable
`pausedUntil`, and echo the action-specific `baseLimit` or `pause`.
PostgreSQL keeps the original intent and its fixed absolute expiry. Preserve
every original field across recovery, including the Redis sample for durations.

```json
{
  "operationId": "cccededc-4246-413f-a42a-30053dbe061d",
  "actorId": "874abd1a-0bae-4d7e-9f64-a0e5060c60ef",
  "targetId": "c0d486fb-568f-4783-8448-34dd9cea0a23",
  "action": "reset_usage",
  "windowEnd": "2026-12-07T18:00:00.000Z",
  "outcome": "pending",
  "createdAt": "2026-12-07T17:28:52.902Z",
  "resolvedAt": null
}
```

| POST status                | Meaning                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `200`                      | `applied`. Redis confirmed the action and PostgreSQL recorded the outcome. Zero prior charges count as a successful reset.                                                                                                                                                                                                                                                                         |
| `202`                      | `pending`. PostgreSQL confirmed a pending row and the outcome could not yet be verified in both stores.                                                                                                                                                                                                                                                                                            |
| `409` with an operation    | `expired` means Redis observed the original window or finite pause deadline had elapsed. `not_applied` means confirmed non-dispatch or failed Redis time validation. `cap_exceeded` means the grant would exceed the combined bonus cap. `superseded` means the original policy fence no longer matched the live field. `closed` means a close won the reservation and the policy cannot dispatch. |
| `409` with a Nest error    | The ID is already bound to a different intent, or the requested window is invalid for a new operation. Fresh resets require the current window at preflight. Grants reserve in PostgreSQL before calling Redis. Redis then records `expired` for a past window or `not_applied` for a future window.                                                                                               |
| `400`, `401`, `403`, `404` | Invalid input, missing or ignored session credentials, denied role or write headers, or missing target, respectively.                                                                                                                                                                                                                                                                              |
| `503`                      | `Unable to verify admin operation`. The service could not verify the operation or prepare a confirmed pending record for dispatch. Inspect or retry the exact original intent.                                                                                                                                                                                                                     |

All GETs return `401` for missing credentials and `403` for a denied role.
The status GET also returns `400` for invalid IDs and `503` when PostgreSQL
status cannot be verified. The window GET returns `503` with
`Unable to verify current quota window` when Redis time cannot be verified.

For example, after the window GET above, send the following JSON to
`POST /admin/accounts/c0d486fb-568f-4783-8448-34dd9cea0a23/reset-usage`
with `X-Expected-Admin-Id: 874abd1a-0bae-4d7e-9f64-a0e5060c60ef`.
After a timeout, `503`, or `202`, any repeat POST uses the same URL, actor,
and exact body, even if the current hour has changed. For a grant, use
`add-extra-requests` in the URL and include the original `amount` in the body.

```json
{
  "operationId": "cccededc-4246-413f-a42a-30053dbe061d",
  "windowEnd": "2026-12-07T18:00:00.000Z"
}
```

### Operator reconciliation

For reset and grant operations:

1. Retrieve the operation by ID using the originating admin's active session
   and that admin's ID in `X-Expected-Admin-Id`. Investigate under any other
   actor through the logs and the existing authorized PostgreSQL audit access.
   Logs named
   `admin_operation_unconfirmed` and `admin_operation_unavailable` carry the
   operation ID and phase. A missing row following a failed POST is a
   point-in-time read. Keep the same ID and exact payload for that intent.
2. For a pending row, repeat the original POST using the original actor's
   active admin session, expected-admin header, and exact original path and body.
   This inspects the bound Redis receipt and attempts to record its outcome in
   PostgreSQL without changing live quota. A duplicate
   racing the first request can return `202` while it finishes. Terminal
   duplicates return the stored result.
3. Redis keeps the receipt for 24 hours from dispatch, so it can resolve a
   pending operation across an hour boundary without modifying that later
   window. An absent receipt leaves the row pending, including after the
   hour ends. The same applies after receipt expiry or Redis data loss.
   Preserve the audit row and investigate with the operation ID. A new
   operation ID requests a new change and may add further bonus to the same
   window or clear newly charged usage.

Only a request that receives confirmation of its own new SQL insert hands off
a live command. The service retries result recording and receipt reads up to
three attempts with bounded backoff and shares the limiter's Redis deadlines and reconnect
behavior. Dashboard snapshots have their own lazy connection, deadline, and
reconnect cooldown to the same Redis service. A service-wide outage can affect
both connections. Existing pending rows are reconciled by evidence alone. If the
process stops after the SQL insert, receives an ambiguous insert response, or
loses the receipt before confirmation, the operation can remain pending
indefinitely. Successful confirmation attests to the observed Redis result
and PostgreSQL record. Redis persistence and the existing Redis state-loss
limits still apply.

Grants use a separate Redis bonus key and a receipt bound to operation ID
(the key), action, actor, target, window and amount. The grant script checks the
Redis clock and cap within one evaluation. It writes the receipt before the
bonus and removes the receipt if Redis rejects the bonus write. This requires
the quota client's receipt cleanup permissions and the deployment's
`noeviction` policy. Admission and the batched snapshot validate the same
bonus encoding, including the absolute expiry of an active key.

For a pending or unknown policy, start with **Check status** in the
original admin session. Status reads the audit and can record a matching
Redis receipt. A missing row or receipt leaves the outcome unknown.
**Close if not received** submits only the close request. If the close
response is lost, check the same ID or repeat the close with the saved intent.
A subsequent lookup can confirm a tombstone, a reservation, or its proven
outcome.

Redis stores independent base and pause fences in a per-user hash. A finite
pause's version-qualified marker uses Redis 8 `HSETEX PXAT` with the original
deadline. Admission and snapshots recognize only the committed fence's
marker. The marker is written first, then one `HSET` commits the fence and
receipt together. A command error before the commit can leave an inert
marker that expires on its own. Redis field expiry removes the live bypass
while retaining the fence and nonexpiring receipt. An admission or snapshot
that samples a time at or after expiry also removes the matching marker.
[Redis HSETEX](https://redis.io/docs/latest/commands/hsetex/) · [Redis HPEXPIRETIME](https://redis.io/docs/latest/commands/hpexpiretime/)

### Offline policy restore after known Redis loss

1. Route covered traffic to a maintenance response (`503`) or stop access
   altogether. Stop and drain **every API replica** and prevent the service
   manager or orchestrator from restarting them. Block direct API access too.
   Keep PostgreSQL and the intended Redis instance available only to the
   authorized operator and stop other writers to them. The CLI flag acknowledges
   this procedure; it cannot detect replicas or close ingress.
2. If current-hour counters or bonuses were lost or cannot be verified,
   keep covered traffic closed until they are restored and verified or the
   affected UTC hour has ended according to Redis. Policy restore does not
   rebuild or clear either hourly key. Restore a verified Redis backup first
   if one is available.
3. Apply the migrations and run the tool using the intended stores. From
   the repository root with the default private Compose services running,
   use the `db-tools` service on the data network. Keep API replicas stopped.

   ```sh
   docker compose run --rm --no-deps --build -e REDIS_URL=redis://redis:6379 \
     db-tools db:restore-policy -- --all-api-replicas-stopped
   ```

   Outside Compose, set `REDIS_URL` explicitly and supply the intended
   PostgreSQL settings, then run
   `npm --prefix backend run db:restore-policy -- --all-api-replicas-stopped`.
   The tool verifies the Redis connection even on an empty policy audit. It
   restores the latest proven decision per field in bounded batches. Expired
   pauses restore as fences. For an active finite pause, an existing matching
   fence must have a version-qualified marker expiring at the exact recorded
   deadline, checked with Redis field expiry. Restore creates an active marker
   only when the pause fence is missing. If restore reports a mismatch, keep
   traffic closed and investigate the surviving Redis state or recover from a
   trusted backup before rerunning.
   An error can leave earlier fields restored.

4. The tool reconciles a pending row only with a matching Redis receipt.
   If it reports an unresolved ID, inspect surviving evidence or recover
   from a trusted backup. If there is no proof and an authorized operator
   makes a new decision for that same target and field, run the override
   command while still quiesced. Use the reported ID, an existing admin
   account, the target account and a fresh operation UUID. For example, a
   new decision to resume throttling uses the pause field.

   ```sh
   docker compose run --rm --no-deps -e REDIS_URL=redis://redis:6379 \
     db-tools db:restore-policy -- --all-api-replicas-stopped \
     --override-unresolved "$OLD_ID" "$ADMIN_ID" "$TARGET_ID" \
     '{"operationId":"62dbcb2b-b1ac-450f-8db4-5cf9f2121cf2","action":"resume_throttling"}'
   ```

   Substitute a fresh UUID. For a base decision use `set_base_limit` and
   `baseLimit`. For a pause use `pause_throttling` and an indefinite or
   canonical UTC `until` pause (duration input requires a Redis time sample).
   The tool reads the current fence and dispatches a new, higher-version
   audited operation. The historical row stays pending. If proof is present,
   run normal restore to reconcile it. If the override is unconfirmed or
   any command reports a conflict or fails, keep traffic closed. Inspect
   the reported operation and rerun normal restore to check for proof.

5. Confirm recovery only after a full restore completes successfully,
   including after an override, and the independent hourly usage and bonus
   requirement in step 2 is satisfied. Reopen traffic only then. Normal
   healthy restarts use persisted Redis state.

### Quota activity and dashboard reads

The REST paths below use the admin session and `X-Expected-Admin-Id` from
the account quota API and set `Cache-Control: no-store`. Reads do not charge
quota. Unavailable PostgreSQL or Redis reads return 503. The NGINX paths
have an additional `/api` prefix.

| GET path                    | Contract                                                                                                                                                                                                                                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/admin/accounts`           | Adds `status` and `lastRequestAt` to each account. Optional `id` matches a full UUID, `status` accepts `OK`, `Warning`, `Exceeded`, or `Paused`, and `lastActive` accepts `hour`, `day`, or `week`. Filters combine with AND.                                                               |
| `/admin/accounts/:targetId` | Returns `account`, `windowEnd`, `sampledAt`, `lastReset`, `events`, and `nextCursor`. `lastReset` is null or contains `confirmedAt` (when the applied outcome was recorded) and the reset's original `windowEnd`. Use `range=hour\|day\|week`, default `hour`. Unknown accounts return 404. |
| `/admin/analytics`          | Returns `totalRegistered`, `nearLimit`, `rejectedTodayUtc`, `topUsers`, `sampledAt`, `windowEnd`, and `nextBoundary` (epoch milliseconds when live data next expires).                                                                                                                      |

Both paginated endpoints accept `limit` from 1 to 50, default 20, and
an optional `after` taken from the previous response's `nextCursor`.
Accounts are ordered by ascending ID. With a status or last-active filter,
each request evaluates up to 100 candidate accounts from that cursor in a
single Redis snapshot. A sparse or empty page can have a next cursor. Follow
it until it is null and restart at the first page when filters change. Live
filters may change between pages. The page boundary is the earliest of the
quota window end, an evaluated account's finite pause expiry (including
accounts excluded by filters), and a displayed account's
last-active filter cutoff. History uses descending decision time and
descending event ID as a tie-break, with a rolling cutoff at each read.
`lastRequestAt` is the most recent retained event at the Redis sample time,
including bypassed decisions and limiter 429s. It is null when no event was
recorded in the past seven days.

The effective quota is the base plus active window bonus. OK is below 90%,
Warning is 90% to below 100%, and Exceeded is at least 100%. Paused takes
precedence. Analytics counts all registered accounts, including inactive
accounts. `nearLimit` contains `warning`, `unpaused`, and `percent`. Its
denominator is the currently unpaused accounts with any recorded decision
in the current UTC hour, including 429s. The numerator is only those in the
Warning band. An empty denominator yields 0%. The ranking includes the top
10 accounts by current-hour admitted plus bypassed decisions, with ID
ascending for ties. A reset leaves these counts intact. `rejectedTodayUtc`
counts limiter 429s since midnight UTC.

Activity-based metrics are best effort. Each activity aggregate samples
events through its Redis clock read. The near-limit calculation samples
live quota in a second Redis call and returns 503 if that call crosses the
hour. The near-limit field is null if more than 200 accounts have recorded
activity in the hour. If the hour contains more than 100,000 events, both
`nearLimit` and `topUsers` are null. If today contains more than 100,000
recorded 429s, `rejectedTodayUtc` is null. These fields report unavailable
instead of exposing partial totals. An empty ranking is an empty array.

### Activity delivery, retention, and rollback

Migration `1796860800000` creates `quota_request_activity` with an event ID,
account ID, Redis decision timestamp, outcome, a standard HTTP method
(or `OTHER`), and an optional registered route template such as `/limited`.
The timestamp identifies the UTC quota hour. Raw URLs, request payloads,
headers, tokens, and query parameters are absent. The recorder schedules
the write before downstream handling, so an admitted request may still
fail downstream. Exempt calls, failed authentication, and unconfirmed
Redis decisions produce no event. The application schedules PostgreSQL
inserts off the decision path with at most four pending or in-flight
writes per process. It drops new events at capacity and drops failed
writes without retry. Warnings are rate-limited and contain no event
payload or database error text. Gaps are possible during storage failure,
overload, and process shutdown. The API sets a 2-second PostgreSQL statement
timeout and a 2-second timeout for pool checkout or establishing a connection.
Activity and authentication share the API pool, so these limits bound common
lock and pool waits while a broader database outage can still affect both.
Maintenance commands use their own connection settings.

The account/time index supports last activity and history. The time index
supports cutoff deletion and hourly aggregates, and the partial 429 index
supports the UTC day count. The migration also adds a partial audit index
for confirmed reset lookup. Apply it using the existing `db:migrate`
command before deploying stage 2.

All rolling history reads exclude events strictly older than seven days.
Schedule the built cleanup command using the existing database maintenance
connection and a synchronized host clock:

```sh
npm --prefix backend run db:prune-activity
```

Each invocation deletes at most 5,000 events strictly before its
start-time cutoff, oldest first, skipping rows locked by another cleaner.
Run it at least hourly. Repeat when a batch removes 5,000 rows, since
expired rows may remain. Run it more frequently if the volume
requires it. The cleanup role needs SELECT and DELETE on
`quota_request_activity`. The application uses INSERT and SELECT for
activity. Admin audit and recovery rows are outside the cleanup query.

The migration's TypeORM `down` drops the new partial audit index and
the activity table, including all events. Revert to the stage 1 app
before running that rollback through `DataSource.undoLastMigration()`
with the migration role and `databaseOptions()`. The rollback preserves
admin audit rows.

### Live admin dashboard

The same-origin `/socket.io` WebSocket upgrade requires the exact configured
`SESSION_ORIGIN`. The app checks the opaque session cookie, the current admin
role, and the expected actor from the dashboard. The optional account ID in the
Socket.IO handshake selects one account's stream. The dashboard opens a new
connection when that selection changes. The socket has no mutation handlers.

Per API process, up to 16 transports may wait for Socket.IO CONNECT and
authorization, separate from the 64 admitted admin connections. The upgrade
checks origin before opening the transport. Cookie, role and actor checks run
once at CONNECT so browsers receive the explicit session-denial message.
Transports that fail to join within three seconds close. When the waiting pool
fills, new upgrades are refused and can retry while admitted streams continue.

The same two concurrent lookup permits cover CONNECT and lease renewals on the
shared PostgreSQL pool, which defaults to ten connections. The two-second
response deadline leaves each permit held until the underlying work settles.
Renewals start at a random point 1.5–3 seconds into a five-second lease, with
jittered 150–350 ms retries for temporary failures within the lease. Delivery
stops at lease or session expiry. Sustained DB contention can interrupt live
delivery. A temporary failure uses transport fallback, while confirmed session
denial requires a session refresh. Local sign-out immediately fences the exact
session, or all sessions for the actor on sign-out everywhere. Other processes
detect revocation at renewal.

`rate:update` without a payload tells authorized dashboards to refresh their
REST reads. Selected connections also receive `rate:update` for admitted or
bypassed decisions and `rate:limit_exceeded` for actual limiter-generated
`429` decisions. Decision payloads carry only the outcome and UTC time. A
confirmed applied admin operation and a completed activity insert each
schedule a refresh hint. An immediate decision can arrive before activity
persists, so the live decision list is separate from recorded history.

Notifications use a bounded in-process batch and skip slow connections.
Delivery is best effort with no replay, and events can be missed even on a
connected socket. After an established transport drops, the dashboard hides
protected data until a fresh actor-bound REST snapshot succeeds, even if the
transport remains down. This
live stream covers one API replica. HTTP quota enforcement continues to use
shared Redis across replicas. For a repeatable demo using ordinary
`GET /api/limited` requests, see [Stage 3 in the root README](../README.md#stage-3-live-dashboard-demo).
