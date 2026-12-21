# SyncFix

> **Monitored Data Synchronization & Repair for Small Teams**

[![CI](https://github.com/shivang-jindal/SyncFix/actions/workflows/ci.yml/badge.svg)](https://github.com/shivang-jindal/SyncFix/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-blue)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-18-61dafb)](https://react.dev/)
[![Express](https://img.shields.io/badge/Express-4-lightgrey)](https://expressjs.com/)
[![Drizzle ORM](https://img.shields.io/badge/Drizzle-ORM-brightgreen)](https://orm.drizzle.team/)

---

## Features

- **One-Way Sync**: Source → Destination with field mapping
- **Transforms**: 17 transform types (trim, concat, hash, template, etc.)
- **Dry-Run Preview**: See changes before committing
- **Mapping Preview**: Apply the saved field mappings to a sample record and inspect the transformed destination payload, with no connection call and no write
- **Idempotent Writes**: Per-record keys, safe retries
- **Conflict Policies**: Source wins / destination wins / latest / manual
- **Conflict Resolution Workspace**: Accept source (forced idempotent write) or keep destination, with the decision recorded
- **Checkpoint Resume**: Crash-safe, resumable runs
- **Per-Record Repair**: Retry / replay / skip / resolve
- **Repair Audit Trail**: Organization-wide history of every attempt with actor, action and outcome
- **Schema Drift Dashboard**: Unknown source fields surfaced per job, with an acknowledge workflow
- **Reconciliation**: Open issues grouped into patterns with a suggested repair, one-click safe repair (stale resolve, drift acknowledge, capped idempotent retry) and per-issue outcomes
- **CSV Export**: Download the filtered issue queue as CSV, with formula-injection protection on every cell
- **Sync Health Metrics**: Success rates with explicit denominators, real recurring-error counts
- **84 Tests**: Connections, sync jobs, run engine, mapping safety and preview, repair, drift, conflicts, reconciliation, reports, notifications, CSV export (all passing)

---

## Quick Start

```bash
git clone https://github.com/shivang-jindal/SyncFix.git
cd SyncFix
npm install
npm run dev
```

Configure `.env` (copy `.env.example`):
```env
PGLITE_DATA_DIR=".data/pgdata"      # or set DATABASE_URL for PostgreSQL
ENCRYPTION_KEY="64-char-hex-key"    # required before credentials can be stored
EMAIL_PROVIDER="disabled"           # disabled | log | smtp
FIREBASE_PROJECT_ID="your-project"  # enables Google sign-in (see below)
```

### Local demo (optional)

`npm run db:seed` creates a demo workspace, one source and one destination connection, and a
paused sync job. To watch a real sync locally, run the fixture source and allow loopback in
development:

```bash
# terminal 1: API + worker + web
npm run dev

# terminal 2: the fixture source/destination on http://127.0.0.1:8080
npm run demo:source

# .env - development only; the loader refuses to start with it in production
SSRF_ALLOW_HOSTS=127.0.0.1
```

After seeding a development database, the smoke script and tests use
`demo@syncfix.test` / `syncfix-demo-1234`; the web app itself signs in with Google only.
Open **Sync jobs**, enable the seeded job, then choose **Run now**. The fixture also exposes
`/flaky` (always 503) and `/slow` (never answers) so failure handling can be exercised on purpose.

---

## Architecture

```
SyncFix/
├── client/          # React 18 + Vite 6 + Tailwind v4
├── server/          # Express 4 + Drizzle ORM + PGlite
├── shared/          # Shared types, Zod schemas, transforms
└── scripts/         # Dev, migration, verification
```

**Stack**: React 18 · Vite 6 · TypeScript · Tailwind v4 · React Router · TanStack Query  
**Backend**: Express 4 · Zod · Drizzle ORM · PGlite (embedded PostgreSQL)  
**Auth**: Google sign-in · server-verified Firebase ID tokens · HTTP-only session cookies  
**Transforms**: 17 types (trim, concat, hash, template, JSON parse/stringify, etc.)  
**Jobs**: DB-backed queue (`FOR UPDATE SKIP LOCKED`) · separate worker

---

## Repair and monitoring

- [Schema drift](docs/schema-drift.md) - how unknown source fields are surfaced, stored and acknowledged.
- [Repair audit trail](docs/repair-audit-trail.md) - every retry/skip/resolve attempt with its actor and outcome.
- [Conflict resolution](docs/conflict-resolution.md) - accepting the source value vs keeping the destination.
- [Reconciliation](docs/reconciliation.md) - drift patterns, suggested repairs, and which bulk repairs are safe.

---

## Configuration

All settings via environment variables (see `.env.example`):

| Variable | Required | Description |
|----------|----------|-------------|
| `DATABASE_URL` | No | PostgreSQL URL (omit for PGlite) |
| `ENCRYPTION_KEY` | Yes | 64-char hex (32 bytes) |
| `SESSION_COOKIE_NAME` | No | Session cookie name (default `syncfix_session`) |
| `EMAIL_PROVIDER` | No | `smtp` \| `disabled` \| `log` |
| `FIREBASE_PROJECT_ID` | For Google sign-in | Firebase project id used to verify Google ID tokens |
| `VITE_FIREBASE_*` | For Google sign-in | Public Firebase web config read by the browser |
| `OUTBOUND_ALLOWED_PORTS` | No | Ports connectors may reach (default `80,443,8080,8443`) |
| `SSRF_ALLOW_HOSTS` | No | Development only; loopback hosts for the local fixture |

### Google sign-in

Google sign-in uses Firebase Authentication in the browser and verifies the
resulting ID token on the server against Google's published keys. No service
account or client secret is stored.

1. In the Firebase console, create a project and enable **Authentication -> Sign-in method -> Google**.
2. Add a web app, then put its public configuration in the repository `.env` (one root file, read by both the client and the server):

   ```bash
   VITE_FIREBASE_API_KEY=...
   VITE_FIREBASE_AUTH_DOMAIN=your-project.firebaseapp.com
   VITE_FIREBASE_PROJECT_ID=your-project
   VITE_FIREBASE_APP_ID=...
   FIREBASE_PROJECT_ID=your-project
   ```

3. Add `http://localhost:5173` and your production origin to **Authentication -> Settings -> Authorized domains**.

Vite reads these values at build time: restart the dev server or rebuild the
client after changing them.

**Google is the only sign-in method in the web app.** There is no registration
form, password form, "forgot password" page or reset link. An account is created
the first time someone signs in with Google and is matched by the verified email
address, so signing in again always reaches the same account.

With no Firebase values the button is disabled with a clear note and the API
refuses Google sign-in. The app does not pretend to offer another way in.

The password endpoints (`/auth/register`, `/auth/login`, `/auth/password/*`) are
kept for local seeding, the smoke script and the automated tests. The server
returns `404 NOT_FOUND` for them when `NODE_ENV=production`, so a deployed
instance has exactly one way in. Seed and run the demo against a development
server (`npm run db:seed && npm run dev`).

---

## Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Start dev servers (client + server) |
| `npm run build` | Production build |
| `npm run verify` | Typecheck + Lint + Test + Build |
| `npm test` | Unit/integration tests (84 passing) |
| `npm run db:generate` | Generate Drizzle migrations |
| `npm run db:migrate` | Run migrations |
| `npm run smoke` | Smoke test against running instance |

---

## Deployment

```bash
npm run build
# Deploy server/ + client/dist/ to your platform
```

Requires: Node 20+, PostgreSQL (or PGlite for embedded).

---

## License

MIT License - see [LICENSE](LICENSE)

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) • [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) • [SECURITY.md](SECURITY.md)

## Firebase

- **Project:** `nexhub-github` (all Nex sites share this project).
- **Hosting site:** https://syncfix-nex.web.app
- **Web app:** `SyncFix` (`1:558198861790:web:d944b46fcb737877c1b74f`).
- **Web config (public by design - the apiKey is not a secret):**
  ```js
  { apiKey: "AIzaSyARiystwHlevMcBQQRtmhn6ABlLz72Dzos", authDomain: "nexhub-github.firebaseapp.com",
    projectId: "nexhub-github", storageBucket: "nexhub-github.firebasestorage.app", messagingSenderId: "558198861790" }
  ```
- **Deploy:** `npm run build`, then `firebase deploy --only hosting:syncfix-nex --project nexhub-github`
  (requires `{ "hosting": { "site": "syncfix-nex", "public": "client/dist" } }` in `firebase.json`).
- **Authorized domains:** Firebase console -> Authentication -> Settings -> Authorized domains -> add `syncfix-nex.web.app`.
- **Project quota:** new Firebase projects cannot be created (the org is at its 9-project limit), so new products get another Hosting site inside an existing project.
