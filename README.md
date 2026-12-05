# Rate Limiting Interceptor

- `backend/` — NestJS API starter. The existing routes and tests are unchanged.
- `frontend/` — React, TypeScript, Vite, and Mantine. The app shell is ready for the dashboard; no assignment features are implemented yet.

## Local development

This scaffold was verified with Node.js 26.12.1. From the repository root:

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
