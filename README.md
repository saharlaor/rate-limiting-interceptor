# Rate Limiting Interceptor

- `backend/` — NestJS API with PostgreSQL accounts, password sign-in, and shared cookie sessions.
- `frontend/` — React, TypeScript, Vite, and Mantine app shell.

## Local development

Use Docker with the Compose plugin. From the repository root, create a local `.env` once:

```sh
(umask 077; set -C; printf 'POSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 24)" > .env)
```

This generates a password without printing it or overwriting an existing `.env`. If `.env` already exists, add a `POSTGRES_PASSWORD` entry to it instead. Keep the same password when reusing an initialized PostgreSQL volume. The file is git-ignored.

Initialize the schema explicitly, then start the development stack:

```sh
docker compose up -d --wait postgres
docker compose run --build --rm --no-deps db-tools db:migrate
docker compose -f compose.yaml -f compose.dev.yaml up --build --wait
```

The migration and demo seed commands use the dedicated production-build `db-tools` service. Run them with PostgreSQL healthy, either before or after starting the development stack. Schema synchronization and automatic migrations are disabled.

Open `http://localhost:8080` for the React scaffold or `http://localhost:8080/api/` for the NestJS `Hello World!` response. Source edits under `backend/src/` and `frontend/src/` reload in development. Rebuild after changing dependencies or build configuration. Set `WEB_PORT` if port 8080 is occupied.

To run the built React app behind NGINX instead, stop the development stack and start the base configuration:

```sh
docker compose -f compose.yaml -f compose.dev.yaml down
docker compose up --build --wait
```

Both modes use one loopback-bound public port by default and mount named volumes for PostgreSQL and Redis. `docker compose down` keeps those volumes; `down --volumes` deletes the stored data. In deployment, the hosting platform terminates HTTPS and proxies to NGINX; the Compose demo itself serves HTTP. Identity uses PostgreSQL. Both Compose modes default to HTTP at `http://localhost:$WEB_PORT` (`8080` by default). Set `WEB_ORIGIN` to the exact browser origin if you use a different hostname. For HTTPS, set `WEB_ORIGIN=https://your-host` and `SESSION_ALLOW_HTTP=false`.

### Optional PostgreSQL access from an IDE

From the repository root, add the database access overlay to the existing development project. If you started the project with a custom `-p` or `COMPOSE_PROJECT_NAME`, reuse that project name. To apply the overlay to the full dev stack, run:

```sh
docker compose -f compose.yaml -f compose.dev.yaml -f compose.db-access.yaml up --build --wait
```

If the stack is already running and all you need is IDE access, apply the change to PostgreSQL alone:

```sh
docker compose -f compose.yaml -f compose.dev.yaml -f compose.db-access.yaml up -d --no-deps --wait postgres
```

Compose may recreate PostgreSQL to apply the port mapping, briefly disconnecting database clients. The existing `postgres-data` named volume is reused. PostgreSQL stays on the internal `data` network and also joins a dedicated bridge for publishing the loopback port. Keep including the overlay in subsequent dev stack `up` commands while you want IDE access.

| IDE setting | Value                                                  |
| ----------- | ------------------------------------------------------ |
| Host        | `127.0.0.1`                                            |
| Port        | `55433`                                                |
| Database    | `rate_limiter`                                         |
| User        | `rate_limiter`                                         |
| Password    | Your existing `POSTGRES_PASSWORD` for the dev database |

### Optional demo accounts

With PostgreSQL running and migrations applied, export `DEMO_ADMIN_PASSWORD`, `DEMO_USER1_PASSWORD`, and `DEMO_USER2_PASSWORD` using your shell or secret manager. Run the seed explicitly:

```sh
docker compose run --build --rm --no-deps \
  -e DEMO_ADMIN_PASSWORD -e DEMO_USER1_PASSWORD -e DEMO_USER2_PASSWORD \
  db-tools db:seed:demo
```

The accounts are `admin@example.test` (admin), `user1@example.test` (user), and `user2@example.test` (user). Each gets the password from the corresponding variable. Rerunning the seed preserves existing accounts, roles, and passwords.

| Method and public path    | Behavior                                                                                                                                                                                                                                 |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/`               | Public liveness. Returns the starter response independently of database availability.                                                                                                                                                    |
| `GET /api/ready`          | Public readiness. Returns 200 with `{"status":"ok"}` or 503 with `{"status":"unavailable"}`.                                                                                                                                             |
| `POST /api/auth/sign-in`  | Accepts JSON with `email` and `password`. Returns `id`, `email`, and `role` and sets an opaque HttpOnly cookie.                                                                                                                          |
| `POST /api/auth/sign-out` | Returns 204 after sign-out or when no session cookie was sent. If revocation cannot be confirmed, returns 503 and preserves the cookie for a retry.                                                                                      |
| `GET /api/auth/me`        | Returns the current account.                                                                                                                                                                                                             |
| `GET /api/limited`        | Charges one admission against the account’s UTC-hour quota (base plus active bonus), except during a per-user pause. Returns `userId` and the remaining quota in `x-count`, or 429 on exhaustion and 503 when quota cannot be confirmed. |
| `GET /api/admin/check`    | Returns the admin role after a server-side policy check.                                                                                                                                                                                 |

Compose probes `GET /ready` directly on the backend. It tests PostgreSQL access to the identity tables and waits at most one second for the probe. Apply the migration before starting the stack so the backend can become healthy and Compose can start the frontend. PostgreSQL is required for API startup. Quota Redis is independent of identity readiness and startup.

With the stack running, check liveness and readiness from the host:

```sh
curl -i "http://localhost:${WEB_PORT:-8080}/api/"
curl -i "http://localhost:${WEB_PORT:-8080}/api/ready"
```

Protected routes return 401 for missing or expired sessions. The admin route returns 403 for a signed-in user without the admin role. Sessions expire after 24 hours. Browser cookie writes require the configured origin. Scripts can send requests without an Origin header and reuse the cookie from sign-in.

### Without Docker

The scaffold was verified with Node.js 26.12.1. From the repository root:

```sh
npm --prefix backend ci
npm --prefix frontend ci
```

Use a local PostgreSQL 18 database. Export `POSTGRES_PASSWORD` and set `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_USER`, and `POSTGRES_DB` as needed. Defaults are `127.0.0.1`, `5432`, and `rate_limiter` for both user and database. Build and migrate with:

```sh
npm --prefix backend run build
npm --prefix backend run db:migrate
```

To seed demo accounts here, export the same three demo password variables and run `npm --prefix backend run db:seed:demo`. For `GET /api/limited`, run Redis locally or set `REDIS_URL` to a reachable Redis instance. The default is `redis://127.0.0.1:6379`. API startup and quota-exempt routes work without Redis.

Run each app in its own terminal:

```sh
SESSION_ALLOW_HTTP=true SESSION_ORIGIN=http://localhost:5173 npm --prefix backend run start:dev
npm --prefix frontend run dev      # http://localhost:5173
```

## Checks

```sh
npm --prefix backend test
npm --prefix backend run test:e2e
npm --prefix backend run lint
npm --prefix backend run format:check
npm --prefix backend run build
npm --prefix frontend test
npm --prefix frontend run lint
npm --prefix frontend run format:check
npm --prefix frontend run build
```

### Isolated PostgreSQL integration

Run from the repository root on a machine with Docker and loopback socket access. This uses a separate Compose project and a PostgreSQL service backed by temporary storage. Choose an unused loopback port. The filtered identity suite verifies readiness against the migrated database and expects 503 while a required session column is missing.

```sh
export TEST_POSTGRES_PORT=55432
docker compose --env-file /dev/null -p identity-m2-test -f compose.identity-test.yaml up -d --wait
npm --prefix backend run test:integration -- test/integration/identity.integration-spec.ts
docker compose --env-file /dev/null -p identity-m2-test -f compose.identity-test.yaml down
```

For the combined PostgreSQL and Redis integration suites and the two-app quota HTTP test, see [Quota supervisor verification](backend/README.md#supervisor-verification).

## Extending the frontend

`frontend/src/main.tsx` owns the React entry point. `frontend/src/App.tsx` is the app shell and hosts the Mantine provider. As features are added, keep each feature's components, hooks, and tests together under `frontend/src/features/`. Add shared UI or transport modules once multiple features need them. The auth and admin quota features use same-origin API clients.

### Admin quota page

In a disposable app environment with provisioned accounts, sign in through the
browser as an admin. **Account quotas** shows the current UTC window and remaining
quota, base limit, active extras, pause status and percentage used for each account. Use **Next page** and **Previous page** to browse or
**Refresh quotas** to fetch a new snapshot. The page also requests a new snapshot
when the displayed window closes, a visible finite pause expires, or
connectivity returns. An open reset or grant dialog keeps its input and
focus during a same-window refresh and temporarily disables confirmation.
A UTC window change or session mismatch dismisses it. The dashboard uses Redis's sampled time
and subtracts elapsed request time, so a slow response can hide the previous
window early. It checks up to three times with increasing delays before asking
you to refresh manually. A regular account sees the regular signed-in screen.

Make a covered request as a test user, then refresh the admin view. Choose
**Add extra requests** on that account and enter **25**. Verify the target email
and the UTC start and expiry, then confirm. After **Extra requests applied**,
the refreshed card shows 25 extra requests and 124 / 125 remaining if the
account has one charged request. The grant leaves usage unchanged. The card
returns to the base quota at the next UTC hour. Grant amounts are whole numbers
from 1 to 1,000,000 and each account can have at most 1,000,000 extras per window.

Choose **Reset usage** on the same account before the window ends and verify the
email and window. After **Usage reset applied**, the account shows 125 / 125
remaining if no new requests have been admitted. The active extras retain
their original expiry.

Choose **Adjust limit** to set the account’s persistent base to a whole number
from 1 to 1,000,000. A lower base takes effect immediately and keeps charged
usage and extras. If charged usage meets or exceeds the new effective limit,
remaining quota shows zero and covered requests receive `429`.

Choose **Pause throttling** and select 5, 15 or 60 minutes, custom minutes, a
date and time in UTC, or **Until resumed**. Review the targeted account and
confirm. Duration starts at the Redis time sampled for the displayed
snapshot. The server validates the fixed deadline and the original field
version at dispatch. Finite pauses can span UTC hours. The card shows **Paused** with the
expiry or **Paused until resumed**, alongside the remaining and effective
quota and percentage used. A signed-in test user still receives `x-count` and
now gets `x-rate-limit-status: paused` on successful covered requests. Those
requests leave usage unchanged. Choose **Resume throttling** to restore
enforcement with the existing limit and charged usage.

For a pending or unknown result, **Check status** looks up the saved operation.
For policy changes, it can confirm the original receipt and independently
refreshes the live quotas while the outcome is missing, pending or unknown.
**Close if not received** records a durable close when the original write
hasn't reserved its ID. If it already reserved, it remains recoverable by
status and matching proof.
**Retry same grant** or **Retry same reset** submits the original action, ID,
account, window and grant amount. The tab keeps the unresolved action in
session storage across reloads and blocks new changes, including after an
admin switch. Policy recovery stores exactly the ID, action, target account
ID and email, expected field version, and the original action-specific
payload. A duration keeps the original Redis sample and minute count. A
five-second deadline or a missing status keeps the action
available for recovery. If the authenticated admin changes, the dashboard
hides quotas and requires a session refresh. Record the displayed operation ID
before closing the tab if manual reconciliation is needed. The server never
applies a reset or grant to a later window. See the
[manual reconciliation procedure](backend/README.md#operator-reconciliation).

The page reads `GET /api/admin/accounts` through the same-origin proxy. The
endpoint is admin-only, requires the expected-admin header, and pages in ascending account ID order. It defaults to 20
accounts, accepts a `limit` from 1 to 50, and accepts the previous page's
`nextCursor` as `after`. Each page is one Redis quota snapshot with one UTC
window end. After known Redis loss, use the
[offline policy restore procedure](backend/README.md#offline-policy-restore-after-known-redis-loss)
while the API is out of service.

### Stage 2 dashboard demo

After applying migrations in the disposable demo environment, make a covered
request as a test user. In the admin view, refresh quotas and find that account
using its full ID. Check the latest recorded request and try the status and
last-active filters. Filtered pages can be empty and still offer **Next page**.

Open **View activity** and switch between **Past hour**, **Past day**, and
**Past 7 days**. Compare the current quota window end with the latest
confirmed manual reset. Use **Show analytics** to view total registered
accounts, near-limit percentage, recorded UTC-day 429s, and current-hour
top users. After a manual reset, refreshed charged usage can fall while
the recorded activity and ranking still include earlier decisions.
REST is authoritative for current quota. Activity can have gaps and the cards
show unavailable when the documented reporting caps are exceeded.
See [dashboard contract and activity retention](backend/README.md#quota-activity-and-dashboard-reads).

### Stage 3 live dashboard demo

1. Sign in as a demo admin. In **Account quotas**, find a disposable demo user
   by ID and open **View activity**. Wait for **Live**.
2. Sign in as that demo user in a separate browser profile, or use a normal
   window for the admin and a private window for the user. On the regular
   signed-in screen, click **Send test request** a few times and observe the
   live decisions, remaining quota, and recorded activity in the admin view.
3. To see a limiter rejection, use a disposable user with no active bonus or
   pause. In the admin view, choose **Adjust limit** to set that user's base
   limit to 1, then choose **Reset usage**. On the user's signed-in screen,
   click **Send test request** twice within the same UTC quota window. The
   first request is admitted and the second returns a limiter `429`. Restore
   the original demo policy afterward.
4. After an established live connection drops, the dashboard hides quota data
   until a fresh REST read succeeds. The table can recover while live updates
   are still down. If the REST read fails, use **Refresh quotas**.

Live delivery is best effort on one API replica, with no replay. The live
decision list and recorded history can each have gaps. REST snapshots are
authoritative for current quota. See the [backend live delivery contract](backend/README.md#live-admin-dashboard).
