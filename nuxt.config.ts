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
  modules: ['@nuxt/ui', '@nuxtjs/i18n'],

  i18n: {
    // No route prefixing: this is a personal SPA, not a multi-locale site —
    // the language is a user preference stored locally, and URLs stay stable.
    strategy: 'no_prefix',
    defaultLocale: 'zh-CN',
    locales: [
      { code: 'zh-CN', name: '简体中文', file: 'zh-CN.json' },
      { code: 'en', name: 'English', file: 'en.json' },
    ],
  },

  colorMode: {
    // Follows the OS: the app is read at night on a phone and in daylight at a
    // desk, and the system preference is the only signal that knows which.
    // Dark is still the reference theme — the token file is authored dark-first
    // and light is derived from it.
    preference: 'system',
    fallback: 'dark',
    classSuffix: '',
  },
  css: ['~/assets/css/main.css'],
  devtools: { enabled: true },
  typescript: {
    strict: true,
    typeCheck: false, // runs as its own script; in-build checking doubles build time
  },
  nitro: {
    preset: process.env.NITRO_PRESET ?? 'node-server',
    // Pre-compressed .br/.gz siblings for every public asset at build time.
    // The main entry chunk is ~390 KiB of JavaScript — at brotli ratios that
    // is ~110 KiB on the wire, and on a self-hosted instance the first visit
    // is the whole first impression. Serving is automatic: nitro's asset
    // handler negotiates Content-Encoding when the sibling files exist.
    compressPublicAssets: true,
  },
  runtimeConfig: {
    // Server-only. The node preset reads HANA_DB_FILE for the sqlite file
    // location; the workers preset ignores it because the database arrives as
    // a D1 binding instead (see server/utils/db.ts).
    hana: {
      dbFile: process.env.HANA_DB_FILE || '.data/hana.db',
    },
    // VAPID "sub" claim — the push service's way to reach the operator when
    // the server misbehaves. RFC 8292 wants a mailto: or https: contact.
    vapidSubject: process.env.VAPID_SUBJECT || 'mailto:admin@localhost',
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
      title: '',
      meta: [
        { name: 'description', content: 'HRT logging, concentration curves and reminders.' },
        // The dark surface token, so browser chrome matches the app ground.
        { name: 'theme-color', content: '#0b0c0e' },
      ],
    },
  },
})
