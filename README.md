# Hana Tracker

HRT logging, concentration curves and reminders — a full rewrite of the
Kira HRT Tracker as a Nuxt 4 single-page application with a thin API
server, deployable to Cloudflare Workers or a plain VPS with zero
infrastructure beyond one SQLite file.

> **Status: Phase 1 (foundations) complete.** The pharmacokinetic engine
> is fully ported with regression coverage, the database layer and dual
> deployment presets build and pass smoke tests. The user-facing app
> shell arrives in Phase 2. The legacy codebase is preserved in
> [`legacy/`](legacy/) for reference; for the old README see git history.

## Stack

- **Nuxt 4** in SPA mode (`ssr: false` — every page is interactive
  client-side state; there is no SEO case for server rendering here)
- **Tailwind CSS 4 + Nuxt UI** for the design system
- **Nitro server routes** as the entire backend — no separate server
  process, no framework beyond what the deployment target already runs
- **SQLite everywhere**: `node:sqlite` on the VPS build, Cloudflare D1 on
  the Workers build, behind a deliberately thin abstraction
  (`server/db/`) — positional `?` parameters, rows as plain objects,
  migrations in list order

## Development

```bash
npm install
npm run dev          # SPA + API dev server
npm test             # vitest: PK engine regression + db layer
npm run typecheck    # vue-tsc against the nuxt-generated tsconfig
```

## Deployment

```bash
# VPS / self-hosted (no database server needed — one file at .data/hana.db)
npm run build:node
node .output/server/index.mjs

# Cloudflare Workers
cp wrangler.example.toml wrangler.toml   # fill in your D1 database id
npx wrangler d1 create hana-tracker
npm run build:workers
npx wrangler deploy
```

Both builds answer `GET /api/health` with the applied migration list —
that endpoint is the deployment smoke test: process up, database open,
schema current, in one response.

## The pharmacokinetic engine

The two engines (the built-in domain engine in `app/domain/logic.ts` and
the vendored adapter stack in `app/pk/`) are ported from the legacy
application with every numerical expression byte-identical. Regression
fixtures in `tests/pk-regression.test.ts` pin them against the
pharmacological references they were tuned to (Doll 2022 sublingual
peaks, Oriowo/Zhou EC Tmax, Estrana steady-state, oral flip-flop troughs)
plus the adapter properties that would fail silently in a bad port.
32 regression tests + 7 db tests run in CI on every push, beside
typecheck and both deployment builds.

## Encryption model — honest disclaimer

Records are encrypted client-side before upload with a key derived from
your password, and the server stores ciphertext it cannot usefully read.
This is **not end-to-end encryption** in the strong sense: the key
derivation happens where the server could in principle observe it, and a
compromised or malicious server deployment could capture passwords at
login. It protects your data at rest against database dumps and casual
access — not against a hostile operator of the server itself. Self-host
if that distinction matters to you.

## License

GPL-3.0-or-later. Vendored components under `app/pk/vendor/` are MIT —
see `THIRD-PARTY-LICENSES.md` (migrated in Phase 2).
