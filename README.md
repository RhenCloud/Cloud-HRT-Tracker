# Hana Tracker

HRT logging, concentration curves and reminders — a full rewrite of the
Kira HRT Tracker as a Nuxt 4 single-page application with a thin API
server, deployable to Cloudflare Workers or a plain VPS with zero
infrastructure beyond one SQLite file.

> **Status: Phase 5 complete.** Recording, curves, calibration, plans,
> reminders, encrypted cloud sync, share links, export, API keys, and an
> MCP server all work end to end. The legacy codebase is preserved in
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

Records are encrypted client-side before upload. The account key (DEK)
is a random 256-bit value wrapped independently for each credential —
your password, and every API key you mint. The database therefore
contains zero decryption material: ciphertext, wrapped ciphertext, and
fast hashes of strong keys. A stolen database file yields nothing.

This is **not end-to-end encryption** in the strong sense. The client
code itself is served by the server, so a hostile operator could serve
a build that captures your password at login. And any API key minted
with the `decrypt` scope lets the *server* decrypt your records for the
duration of requests bearing that key — that is the deliberate mechanism
that makes MCP possible, and it exists only inside memory, only while
the key is presented. Revoking a key deletes its wrapped copy of the DEK
and its decryption path dies with it.

**Do not deploy this where you do not control the server.** The threat
model assumes operator and user are the same person — self-hosting.
The full reasoning, including what is *not* protected, is in
[`docs/encryption-architecture.md`](docs/encryption-architecture.md).

## MCP server

`POST /api/mcp` speaks the Model Context Protocol (Streamable HTTP,
stateless). Point a client like Claude Desktop at it with a Bearer API
key minted in the account page:

```json
{
  "mcpServers": {
    "hana": {
      "url": "https://your-instance/api/mcp",
      "headers": { "Authorization": "Bearer hrt.<your key>" }
    }
  }
}
```

The key needs `mcp`, `decrypt`, and whichever `read:*` scopes you want
the model to reach. Every data-bearing answer carries the safety note:
figures derived from records are population-model estimates, not
measurements, and never dosing advice.

## Push reminders — the server-tickle design

Reminders work even when the app is closed, without the server ever
knowing what a reminder is about. The design is dictated by the
encryption model: plans are ciphertext server-side, so a content-aware
push scheduler is architecturally impossible. Instead:

1. The client uploads **bare trigger timestamps** (`PUT /api/push/ticks`)
   — never what they are for.
2. When a timestamp arrives, the server sends a **contentless ping** to
   every subscribed device (Web Push, VAPID; the server's push identity
   is generated once into `server_kv`).
3. The device-side service worker (`public/sw.js`) reads the local
   plaintext record store, decides what the notification says, and
   deduplicates against the in-tab reminder engine through a shared
   IndexedDB ledger.

What the server learns: that you have reminders at all, their times,
and your push endpoint — never compounds, doses, or cadences. The
toggle in settings states this price before anyone pays it.

The node-server preset scans due ticks on a 60s interval
(`server/plugins/pushScan.ts`) plus lazily on incoming traffic. On
Cloudflare Workers scanning is lazy-only — with zero traffic, ticks wait
for the next request; a Workers cron trigger hitting any route is the
deployment-level upgrade.

## License

GPL-3.0-or-later. Vendored components under `app/pk/vendor/` are MIT —
see `THIRD-PARTY-LICENSES.md` (migrated in Phase 2).
