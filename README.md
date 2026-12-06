# Rate Limiting Interceptor

- `backend/` — NestJS API starter. The existing routes and tests are unchanged.
- `frontend/` — React, TypeScript, Vite, and Mantine. The app shell is ready for the dashboard; no assignment features are implemented yet.

## Local development

Use Docker with the Compose plugin. From the repository root, create a local `.env` once:

```sh
(umask 077; set -C; printf 'POSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 24)" > .env)
```

This generates a password without printing it or overwriting an existing `.env`. If `.env` already exists, add a `POSTGRES_PASSWORD` entry to it instead. Keep the same password when reusing an initialized PostgreSQL volume. The file is git-ignored.

Then run:

```sh
docker compose -f compose.yaml -f compose.dev.yaml up --build --wait
```

Open `http://localhost:8080` for the React scaffold or `http://localhost:8080/api/` for the NestJS `Hello World!` response. Source edits under `backend/src/` and `frontend/src/` reload in development. Rebuild after changing dependencies or build configuration. Set `WEB_PORT` if port 8080 is occupied.

To run the built React app behind NGINX instead, stop the development stack and start the base configuration:

```sh
docker compose -f compose.yaml -f compose.dev.yaml down
docker compose up --build --wait
```

Both modes use one loopback-bound public port by default and mount named volumes for PostgreSQL and Redis. `docker compose down` keeps those volumes; `down --volumes` deletes the stored data. In deployment, the hosting platform terminates HTTPS and proxies to NGINX; the Compose demo itself serves HTTP. The current scaffold does not yet use either data store from NestJS or expose a Socket.IO endpoint.

### Without Docker

The scaffold was verified with Node.js 26.12.1. From the repository root:

```sh
npm --prefix backend ci
npm --prefix frontend ci
```

Run each app in its own terminal:

```sh
npm --prefix backend run start:dev  # http://localhost:3000
npm --prefix frontend run dev      # http://localhost:5173
```

## Checks

```sh
npm --prefix backend test
npm --prefix backend run test:e2e
npm --prefix backend run lint
npm --prefix backend run build
npm --prefix frontend test
npm --prefix frontend run lint
npm --prefix frontend run format:check
npm --prefix frontend run build
```

## Extending the frontend

`frontend/src/main.tsx` owns the React entry point. `frontend/src/App.tsx` is the app shell and hosts the Mantine provider. As features are added, keep each feature's components, hooks, and tests together under `frontend/src/features/`. Add shared UI or transport modules once multiple features need them. No routes, API clients, or WebSocket connections are wired yet.
