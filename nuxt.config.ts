// Hana Tracker — Nuxt 4 in SPA mode.
//
// `ssr: false` is deliberate: the app's targets are a Cloudflare Worker and a
// plain Node server, and every page is behind interactive, client-side state
// (records live in localforage, curves render on canvas). There is no SEO or
// first-paint case for server-rendered HTML here, and SPA output keeps the two
// deployment presets behaviourally identical — the server is an API plus a
// static host, nothing more.
export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  ssr: false,
  modules: ['@nuxt/ui'],
  css: ['~/assets/css/main.css'],
  devtools: { enabled: true },
  typescript: {
    strict: true,
    typeCheck: false, // runs as its own script; in-build checking doubles build time
  },
  nitro: {
    preset: process.env.NITRO_PRESET ?? 'node-server',
  },
  runtimeConfig: {
    // Server-only. The node preset reads HANA_DB_FILE for the sqlite file
    // location; the workers preset ignores it because the database arrives as
    // a D1 binding instead (see server/utils/db.ts).
    hana: {
      dbFile: process.env.HANA_DB_FILE || '.data/hana.db',
    },
  },
  vite: {
    // legacy/ is reference-only source and must never be pulled into the graph.
    server: { watch: { ignored: ['**/legacy/**'] } },
  },
  ui: {
    colorMode: true,
  },
  app: {
    head: {
      title: 'Hana Tracker',
      meta: [
        { name: 'description', content: 'HRT logging, concentration curves and reminders.' },
        { name: 'theme-color', content: '#0c0a09' },
      ],
    },
  },
})
