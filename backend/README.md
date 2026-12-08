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
send the session cookie with the request. Covered HTTP routes share 100
admissions per authenticated account in each fixed UTC hour. Successful covered
responses include `x-count` with the remaining quota from that admission,
including `0` on the last slot. Exhaustion returns `429` with a UTC `retryAt`
and a whole-second `Retry-After` rounded up to the boundary. An admitted
request consumes a slot before validation or handler execution.

`@RateLimitExempt()` marks auth, liveness, readiness, and admin routes.
Authentication and authorization still run for routes that require them.
Quota Redis uses `REDIS_URL` (defaults to `redis://127.0.0.1:6379`). Compose
uses its private Redis service. Redis determines the UTC window and atomically
checks and charges usage. Connection and command time share a 500 ms deadline.
A missing or uncertain admission decision returns `503` without executing
the handler. After a connection failure, a later request can reconnect after
a one-second cooldown. Ambiguous writes are never replayed.

Known Redis state-loss detection and recovery are a later slice under Q5c/Q5d
in [DECISIONS.md](../DECISIONS.md). That contract requires affected covered
traffic to receive `503` until state is verified or the affected hour ends
and surviving policy is recovered. Quota overrides, pause and other admin
mutations, activity history, analytics, sockets, and frontend work are later
slices.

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
revision to every API replica before enabling grants. The existing usage keys
and reset receipts remain readable. Older replicas do not enforce bonuses, so
mixed-version traffic is unsupported.

The `admin_operations` table records the globally unique operation ID, actor,
target, action, original UTC window end, outcome, and creation and resolution
times. Grants also record their amount. Foreign keys preserve audit references.
Audit rows have no automatic retention cutoff. The grant migration can be
reverted only while there are no grant rows. Its down migration fails if any
grant rows exist, including pending and expired ones. If grants have been
recorded, keep the expanded schema and roll forward with a compatible build
that understands existing grants and their audit rows.

### HTTP contract

These five endpoints require an authenticated admin session, are quota-exempt,
and return `Cache-Control: no-store`, including on authorization and validation
errors. The accounts GET, both POSTs, and operation-status GET require
`X-Expected-Admin-Id` with the UUID of the admin the client expects to be signed
in. Missing or invalid values return `400`. If the authenticated admin differs
from the expected admin, the server returns `403` with
`code: "ADMIN_ID_MISMATCH"` before calling the account or operation service.
The authenticated principal supplies the audit actor ID.

- `GET /admin/accounts` returns `200` with `accounts`, `nextCursor`, `windowEnd`,
  and `sampledAt` (Unix milliseconds sampled by Redis in the same read).
  It pages by ascending UUID, with optional `after` and `limit` (1–50,
  default 20). Each account has `used`, `bonus`, `effectiveQuota` (100 plus
  the active bonus), and `remaining` (effective quota less usage, floored
  at zero). A quota snapshot failure returns `503`.

- `GET /admin/quota-window` returns `200` with
  `{"windowEnd":"2026-12-07T18:00:00.000Z"}`, using Redis time. It reads
  no audit records and changes no Redis or PostgreSQL state. Call it when
  starting a new quota action outside the dashboard.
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
  account's combined bonus is capped at 1,000,000 for the window, keeping the
  effective quota at or below 1,000,100. A grant adds capacity to the original
  window without changing charged usage. A reset clears usage and preserves
  active extras. Redis expires the bonus at the same UTC boundary as usage.
  Repeating a grant requires the original actor, target, window, action,
  operation ID and amount.
- `GET /admin/operations/{operationId}` lets the originating admin inspect the
  PostgreSQL record without a Redis call. It returns `200` with the stored
  record or `404` if no record is visible to that actor.

Both POSTs and the operation-status GET return the same discriminated operation
shape. Reset uses `action: "reset_usage"` and omits `amount`. Grant uses
`action: "add_extra_requests"` and includes the integer `amount` for every outcome.
The window runs from one hour before `windowEnd` up to that timestamp, exclusive.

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

| POST status                | Meaning                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `200`                      | `applied`. Redis confirmed the action and PostgreSQL recorded the outcome. Zero prior charges count as a successful reset.                                                                                                                                                                                                                                                |
| `202`                      | `pending`. PostgreSQL confirmed a pending row and the outcome could not yet be verified in both stores.                                                                                                                                                                                                                                                                   |
| `409` with an operation    | `expired` means Redis proved the original window elapsed before dispatch could apply. `not_applied` means dispatch stopped before handing off the Redis command, or Redis rejected a grant for a future window. `cap_exceeded` means the grant would exceed the combined bonus cap and Redis left the bonus unchanged. Exact retries return that same recorded rejection. |
| `409` with a Nest error    | The ID is already bound to a different intent, or the requested window is invalid for a new operation. Fresh resets require the current window at preflight. Grants reserve in PostgreSQL before calling Redis. Redis then records `expired` for a past window or `not_applied` for a future window.                                                                      |
| `400`, `401`, `403`, `404` | Invalid input, missing or ignored session credentials, denied role or write headers, or missing target, respectively.                                                                                                                                                                                                                                                     |
| `503`                      | `Unable to verify admin operation`. The service could not verify the operation or prepare a confirmed pending record for dispatch. Inspect or retry the exact original intent.                                                                                                                                                                                            |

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

Base-limit editing, pause/resume, background reconciliation, request history,
analytics, WebSockets, and Redis state-loss detection and recovery are deferred.
