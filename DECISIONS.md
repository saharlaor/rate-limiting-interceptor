# Design decisions

**Accepted** records choices we've made. **Proposed** records defaults for discussion, not implementation commitments. **Deferred** records future options outside this submission. Update this file when a decision is made or changed.

## Accepted: stack and boundaries

- **Runtime:** Docker Compose for local development and the production deployment baseline. Use the same Dockerfiles, with a development override for hot reload. The frontend development server is not the production server.
- **Backend:** NestJS and TypeScript. Implement quota enforcement as an interceptor, as required by the assignment.
- **Frontend:** React, TypeScript, Vite, and Mantine. Use SCSS modules for custom component styles.
- **Durable storage:** PostgreSQL with TypeORM. Keep schema changes in checked-in migrations; don't rely on automatic schema synchronization in production. PostgreSQL owns user records, durable quota settings and pause/resume records, admin audit records, and retained request activity.
- **Live quota state:** Redis holds usage, current-window bonuses, and the live pause state used for enforcement. Treat it as enforcement state, not as a cache that can be discarded without consequence. PostgreSQL history is not the live counter.
- **Dashboard data:** REST for snapshots, history, and admin actions; NestJS WebSockets with Socket.IO for live notifications. Re-fetch a snapshot on reconnect. Introduce TanStack Query when the dashboard needs shared server state and mutation invalidation; it doesn't replace Socket.IO.
- **Verification:** Vitest with mocked storage for policy and interceptor unit tests, plus real Redis integration tests for concurrent admission across two backend instances. Use Docker Compose for integration dependencies before adding another container orchestration tool.

## Quota contract

The _Spikerz Fullstack Task_ brief requires a per-user limit of 100 requests per hour, an hourly reset, `x-count` on success, and a `429` with retry timing (p. 1). It also requires reset, custom limits, temporary suspend/unlock, and current-window extras (p. 2). The following rules resolve the ambiguities in those requirements.

### Q1. Window — Accepted

Use fixed UTC clock hours: `[hour start, next hour start)`. All users share the same boundaries; there is no per-user start time to track. This is simpler to implement and gives everyone a predictable reset time. A request at exactly the boundary belongs to the new window. Use one authoritative clock for admission decisions across replicas. The reset is a change of window, not a scheduled job. A fixed window can admit one full quota on either side of the boundary; it does not guarantee a cap in every rolling 60-minute interval.

### Q2. Charging — Accepted

Charge one unit when the limiter admits a request, before the handler runs, even if validation or the handler later fails. An admitted retry counts as another request; limiter rejections don't consume quota.

### Q2a. Rejection tracking — Accepted

Track actual limiter-generated `429`s separately from charged usage. Record user ID, timestamp, and outcome in the same bounded activity history as admitted requests, without storing request bodies or headers. This supports the daily `429` count (p. 3) and recent per-user activity (p. 2) without a separate rejection log. Retain request activity for seven days (Q6a).

### Q2b. Route scope — Accepted

The brief specifies a per-user quota but does not name covered routes or exemptions (p. 1). Apply one shared quota per authenticated user ID to user-facing HTTP routes by default. Explicitly exempt health checks, authentication, and admin/dashboard HTTP routes using controller or handler metadata, not URL matching or a caller's admin role. This makes new user routes count without extra setup and keeps quota management accessible when a user is out of quota. WebSocket traffic is outside this HTTP quota. A quota exemption does not bypass authentication or authorization.

### Q3. Limits and admin actions

#### Q3a. Base-limit changes — Accepted

Apply a persistent base-limit change immediately, without clearing usage or existing bonuses. If the new effective limit is at or below charged usage, deny further requests while enforcement is active and until capacity becomes available. Do not retroactively change earlier decisions.

#### Q3b. Bonus storage — Accepted

Keep a per-user, per-window bonus total in Redis, separate from charged usage. Record grants in the PostgreSQL admin audit log with the operation ID, actor, target user, amount, and window. No dedicated PostgreSQL grants table or per-request bonus attribution is needed.

#### Q3c. Bonus grant recovery — Accepted

Record a pending audit entry in PostgreSQL before changing Redis. If the pending write cannot be confirmed, do not apply the grant. Use a stable operation ID across retries; atomically check the target window, deduplicate, and apply the bonus in Redis. Mark the audit entry applied only after confirmation. Retry transient failures with bounded backoff. If retries are exhausted, log the operation ID and keep the record for reconciliation; a timeout is not proof that the grant failed. Never apply a grant to a later window. Defer a separate dead-letter queue; the durable pending entry makes recovery possible without one.

#### Q3d. Manual reset — Accepted

Clear charged usage in the current window. Preserve the scheduled window end, base limit, existing bonus, and activity history. Reset changes usage only; it does not undo other admin actions. Label the control **Reset usage** to make that clear.

#### Q3e. Pause and resume — Accepted

Support pause and resume for individual users. Pausing temporarily bypasses quota enforcement; it does not suspend the user's access. Resuming removes the user's bypass without resetting usage. Use **Pause throttling** and **Resume throttling** as the control labels.

#### Q3f. Pause duration — Accepted

Offer duration presets (5, 15, or 60 minutes), a **Custom** option with minutes or a calendar plus time picker, and an explicit **Until resumed** option. Show the time zone when choosing or displaying a date and time. Warn before confirming an indefinite pause. Every pause can be resumed manually.

Use explicit `duration`, `until`, and `indefinite` modes; a preset is a duration. The server validates positive whole minutes or a future timestamp with a time zone and normalizes finite pauses to an absolute UTC `pausedUntil`. Cap custom finite pauses at 7 days for either input mode; longer pauses require deliberately choosing **Until resumed**. Store pauses in a separate Redis key per user so they can cross hourly quota boundaries: set the expiry atomically for finite pauses, and write without an expiry for indefinite pauses. Check the pause as part of the atomic admission decision. Resume deletes only the pause key. PostgreSQL audits admin pause and resume actions; the dashboard reads current pause state from Redis, not from the audit history. No background timer enforces expiry.

#### Q3g. Global pause — Deferred

The brief asks for temporary suspend/unlock but does not specify its scope (p. 2). Ship per-user pause for the assignment. Keep a global pause/resume toggle as a future emergency control, not part of this submission. It would disable the application quota for every user. If added, use one shared expiring Redis key, restrict and audit the action, and ensure resuming globally does not cancel active per-user pauses.

#### Q3h. Charging during a pause — Accepted

Admit paused requests without charging quota and record them as `bypassed` in activity history. Hourly windows still roll over normally. Keep the charging choice in the paused branch of the admission policy so it can be changed without changing pause storage or API behavior.

#### Remaining admin rules — Proposed

Effective limit = base limit (default 100) + bonus for the current window. Remaining = effective limit minus charged usage, floored at zero. Base limits and bonus amounts must be positive integers; a zero limit is not an account-suspension feature.

- **Add extra requests:** Increase the current window's bonus without clearing usage. The bonus expires at the UTC hour boundary and doesn't change the base limit.

### Q4. HTTP and dashboard behavior

#### Q4a. Successful-response quota headers — Accepted

On a successful covered request, return numeric `x-count` from the admission decision, not a live read at response time. While bypassed, it is the remaining quota that would apply if enforcement resumed. Add `x-rate-limit-status: paused` only when the request bypassed enforcement. This makes `x-count: 0` understandable on a successful paused request. Keep the pause end time and audit details in the admin dashboard, not in the API response headers.

#### Q4b. Retry timing — Accepted

If quota is exhausted and enforcement is active, do not call the handler. Return `429` with an explanatory message and UTC `retryAt` in the response body, plus `Retry-After` in whole seconds rounded up. Both point to the next scheduled UTC window boundary; an admin change may restore capacity sooner, and the next request is still subject to admission. Rejections don't consume quota or move the boundary. See RFC 6585 §4 and RFC 9110 §10.2.3.

#### Q4c. Dashboard usage status — Accepted

Derive the dashboard badge from charged usage divided by the effective limit: OK below 90%, Warning from 90% up to but not including 100%, and Exceeded at or above 100%. Do not persist the derived status. The frontend derives it from the latest quota snapshot or live update. A scheduled reset or bonus expiry can change status without a request; refresh the authoritative snapshot at the relevant boundary if no update arrives, and on reconnect. The last slot is still admitted; `rate:limit_exceeded` is for actual limiter rejections, not transitions in the badge. If server-side filtering or analytics need this classification, derive it on demand rather than storing a second source of truth.

#### Q4d. Paused users in the dashboard — Accepted

Show **Paused** as the primary badge while enforcement is bypassed. Keep the underlying remaining/effective quota and the percentage of effective quota used visible (for example, **Paused · 0 / 100 remaining · 100% used**). Display the quota numbers and percentage for active users as well. Keep pause state separate from the derived usage status; paused traffic does not increase the percentage.

### Q5. Concurrency and failure

#### Q5a. Redis admission failure — Accepted

If Redis cannot return a trustworthy admission decision, return `503` for the quota-covered request without invoking its handler. Do not report a `429`, bypass enforcement, or use a local fallback counter. Do not blindly repeat a timed-out admission operation; it may already have charged quota. Exempt routes are outside this limiter policy.

#### Q5b. Shared Redis and persistence — Accepted

Run one Redis service in Docker Compose and point all API replicas at it. Use an atomic Lua operation to check quota and charge admitted requests; the named volume is for persistence, not concurrency. Mount the volume at `/data`, enable AOF (`appendonly yes`), and use `appendfsync everysec`. This preserves state across ordinary container replacement when the volume is retained, but an abrupt failure can still lose recent writes. An ordinary restart with intact state does not require waiting for the next window. Known data loss is a separate decision.

#### Q5c. Known quota-counter loss — Accepted

Prioritize preserving Redis state. If current-window counters are known to be lost or untrustworthy, return `503` for affected quota-covered requests until the counters are restored and verified or the affected UTC window ends. Do not grant a fresh allowance mid-window or reconstruct counters from the activity log, which is not authoritative. Before reopening, verify that policy state which survives the hourly reset is available. A missing counter alone is not proof of loss: a user who has made no requests in the window also has no counter. The detection and operational procedure are separate implementation work.

#### Q5d. Pause recovery — Accepted

Back per-user pauses with durable PostgreSQL records while keeping Redis on the admission path. After Redis state loss, restore active pauses from confirmed pause/resume records before reopening quota-covered routes. Preserve the original absolute expiry for timed pauses and leave indefinite pauses active until resumed. Do not restore expired or explicitly resumed pauses. Unconfirmed operations require reconciliation; do not treat them as applied. Do not query PostgreSQL for pause state on every request.

#### Q5e. Pause and resume confirmation — Accepted

Report success only after PostgreSQL has durably recorded the operation, Redis has confirmed the live change, and PostgreSQL has recorded that confirmation for recovery. Reuse the bonus-grant pattern: stable operation ID, bounded retries, and a pending record for reconciliation if confirmation is uncertain. A stale retry must not overwrite a newer pause or resume. Show **Pending confirmation** separately from the live pause state while the result is uncertain. If the initial PostgreSQL record is known not to have been written, do not change Redis or report the action as pending.

#### Q5f. Base-limit change confirmation — Accepted

Use the same confirmation rule for base-limit changes: durably record the change in PostgreSQL, apply it to live Redis policy, and record confirmation in PostgreSQL before reporting success. Until confirmation, show an uncertain change as **Pending confirmation**, not as a confirmed live limit. Use stable operation IDs and bounded retries; do not let a stale retry overwrite a newer change. Preserve current usage and bonuses.

#### Q5g. Manual reset confirmation — Accepted

Record the pending reset in PostgreSQL before changing Redis and record confirmation after Redis applies it. Report success only after both stores confirm. Bind each reset to the intended UTC window. In Redis, deduplicate by operation ID in the same atomic operation that clears usage so retrying after a lost response cannot clear requests admitted since the original reset. Do not replay a reset in a later window. An uncertain outcome remains pending for reconciliation.

#### Q5h. Pending admin operations — Accepted

After bounded retries are exhausted, retain the pending operation in PostgreSQL and log its operation ID. For the initial submission, use a documented manual reconciliation procedure: verify the live outcome or safely retry the same operation ID, honoring its original target window and any newer changes. Never replay into a later window or mark an unverified operation as applied.

When implementing the exhausted-retry path, add a TODO next to it to move reconciliation to a background worker that reads the same pending PostgreSQL records and reuses the same safe reconciliation logic. Revisit before submission if time allows. A separate queue or dead-letter queue is not needed for the initial worker.

#### Q5i. Request history delivery — Accepted

Keep request history and live dashboard delivery off the admission path. The Redis decision determines whether the handler runs and whether the limiter returns `429` or `503`; do not wait for a PostgreSQL activity write or WebSocket delivery. Handle and log activity write failures separately. History may have gaps during a failure, so do not use it for enforcement or to reconstruct lost counters. This best-effort rule does not change the durable confirmation requirements for admin mutations.

### Contract checks

- With no overrides, a concurrent batch of 150 requests for one user in a single window yields 100 admissions, 50 `429`s, and 100 handler calls, including when requests are split across two API instances.
- The last admitted request reports `x-count: 0`. An independent user still has their own quota, and the next window starts fresh without changing the previous window's activity history.
- At an admin change, each concurrent admission sees either the complete old or the complete new live policy. Test lowering a limit below already-used quota, bonus expiry, reset preserving the bonuses/history, and bypass expiry or early resume.
- Retrying a reset after losing its response does not clear usage charged after the original reset, and a retry cannot reset a later window.
- A paused request reaches the handler and is recorded as bypassed without increasing charged usage. Resuming restores enforcement in the current window.
- If Redis cannot confirm an admission decision, the covered request returns `503` without reaching the handler and is not counted as a quota rejection.
- Replacing the Redis container while retaining its volume preserves the active quota; continue the same window rather than starting with a fresh allowance.
- When the current window is known to have untrustworthy counters and they cannot be restored, affected requests return `503` until the next UTC hour and policy recovery, not a fresh allowance mid-window.
- After Redis state loss, recovery restores indefinite and still-active timed pauses without extending their expiry or restoring expired or resumed pauses.
- A failed request-history write does not change an admission or rejection decision.

## Dashboard data

### Q6a. Request history retention — Accepted

Retain seven rolling days of request activity in PostgreSQL. This gives admins more context for recurring quota issues while supporting the required past-hour and past-day views. This retention period does not apply to admin audit or recovery records.

### Q6b. Request history views — Accepted

Offer **Past hour**, **Past day**, and **Past 7 days** in the per-user activity view. Paginate results; selecting a range does not fetch all of its history at once.

### Q6c. Total users metric — Accepted

Count all registered users in PostgreSQL, including those who have never made a request. Request-activity retention does not affect the total.

### Q6d. Near-limit percentage — Accepted

The denominator is unpaused users who made at least one quota-covered request in the current UTC window. The numerator is users in that group in the **Warning** band (at least 90% and below 100% of their effective quota used). Paused and inactive users do not dilute the percentage; users who are already exhausted are not counted as near limit.

### Q6e. Top users metric — Accepted

Rank users by quota-covered requests admitted in the current UTC window, including bypassed requests. Exclude rejections and use request activity rather than the live usage counter so a manual reset does not erase activity from the ranking.

### Q6f. Daily 429 metric — Accepted

Count recorded limiter-generated `429` responses since midnight UTC. Label the card **429s today (UTC)** so the reporting boundary is explicit and consistent across admins. The activity source is best-effort (Q5i).

**Discuss with the assigner:** The brief says “429 count today” (p. 3) without specifying the reporting time zone. Use UTC for this submission unless the assigner prefers an admin-local or business time zone. The reporting boundary is independent of the fixed UTC quota windows.

### Q6g. Admin audit retention — Accepted

Retain all admin audit and recovery records for the assignment; do not apply automatic cleanup or the seven-day request-activity retention to them. Any future retention policy must preserve pending operations and the records needed to restore current policy.

## Identity and access

### Q7a. Account provisioning — Accepted

Seed one admin and a few regular demo users in PostgreSQL for the reviewer to exercise admin functions and independent per-user quotas. Make seeding an explicit demo setup step; do not provision demo accounts in production by default. Self-service signup is outside the initial scope.

### Q7b. Sign-in — Accepted

Use password sign-in with a server-managed session cookie for both admins and regular users. Browser users sign in through the app; test scripts can sign in and reuse their own cookie. Store passwords as hashes, not plaintext. Use an `HttpOnly` cookie and require `Secure` in HTTPS deployments. Resolve the rate-limit identity from the authenticated session, not from a caller-supplied user ID.

### Q7c. Session storage — Accepted

Store server-side sessions in PostgreSQL, shared across all API replicas. Store only an opaque session identifier in the cookie. Authentication does not depend on quota Redis; quota-covered routes still return `503` if Redis cannot confirm admission. Exempt admin routes can authenticate during a Redis outage even if individual operations that need Redis remain unavailable.

### Q7d. Admin authorization — Accepted

Use two roles: `admin` and `user`. Only admins can read dashboard snapshots and per-user activity, subscribe to dashboard WebSocket events, or change quota policy. Enforce these checks server-side using the authenticated session and account role for both HTTP and WebSocket access. Regular users can use the user-facing API but cannot access the admin surface. A quota exemption is not an authorization exemption.

## Deployment

### Q8a. Public origin — Accepted

Expose one public origin for the React app, REST API, and Socket.IO. Route API and WebSocket traffic to NestJS through the frontend server or reverse proxy, and keep PostgreSQL and Redis on the internal network. Use HTTPS for the deployed public origin. Preserve the same-origin request model in local development through the frontend dev proxy.

### Q8b. Default API instance count — Accepted

Run one NestJS API instance by default for the demo. Use two API instances in the shared-quota integration test to prove cross-instance admission correctness. Multi-instance dashboard WebSocket fan-out is outside the initial deployment scope.

### Q8c. Production web server — Accepted

Use NGINX to serve the compiled React app and proxy `/api` and `/socket.io` to NestJS under the same public origin. Keep frontend and backend images separate. Route client-side page URLs to the React entry point without applying that fallback to API or WebSocket traffic. Use the Vite dev proxy for local hot reload.

### Q8d. Container image pinning — Accepted

Pin Node.js, PostgreSQL, Redis, and NGINX images by exact version tag and digest. Verify the selected images and compatibility when implementing Docker Compose and the Dockerfiles. Update the pins explicitly for security and dependency upgrades.

The Dockerfiles and `compose.yaml` record the verified image pins: Node.js 26.12.1 (Bookworm slim), PostgreSQL 18.7 (Bookworm), Redis 8.12.1 (Alpine), and NGINX 1.30.8 (Alpine).

### Q8e. HTTPS termination — Accepted

Terminate public HTTPS at the hosting platform or load balancer and forward traffic to NGINX over a private connection. The platform manages certificates; the local Compose demo uses HTTP on localhost and needs no domain or certificate. Configure forwarded scheme and trusted proxies so the deployed app handles `Secure` session cookies correctly.

## Testing

### Q9a. Frontend test layout — Accepted

Use a hybrid layout: colocate Vitest unit, component, and feature tests with the code they cover in `frontend/src/`, using `*.spec.ts` and `*.spec.tsx`. Keep browser end-to-end tests separate in `frontend/e2e/`. Create that directory and set up Playwright when adding the first browser flow, not before. The existing `frontend/src/App.spec.tsx` remains a colocated smoke test.

### Q9b. Backend test layout — Accepted

Use a hybrid layout: colocate fast Vitest unit tests in `backend/src/` as `*.spec.ts` and run them with `npm test` without Docker. Keep HTTP end-to-end tests under `backend/test/` as `*.e2e-spec.ts`, using Supertest and `npm run test:e2e`. Put real-store integration tests under `backend/test/integration/` with isolated PostgreSQL and Redis dependencies via Compose. Add that directory and `npm run test:integration` with the first real-store suite. Keep the shared-quota test across two API instances in the HTTP suite. Leave the existing scaffold tests in place.

## Database migrations

### Q10a. Migration SQL layout — Accepted

Keep SQL inline in TypeORM migration classes for now. This keeps each migration self-contained and avoids a separate SQL asset-copy step for the compiled `db-tools` image. Reconsider standalone SQL files if a later migration becomes difficult to review inline.
