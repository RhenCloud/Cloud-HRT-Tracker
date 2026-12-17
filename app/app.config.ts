/**
 * Nuxt UI theme mapping — the bridge between the Hana token system and the
 * component library's colour roles.
 *
 * Each alias points at a palette defined in `assets/css/main.css`: `hana` is
 * the ink-teal signal colour, `hana-rose` the hormone/drug hue (demoted from
 * brand colour to semantic的角色 — it labels the drug, it does not paint the
 * CTAs). `hana-ok` / `hana-amber` / `hana-err` are the semantic scales grown
 * out of the same two hues rather than bolted on from a framework default.
 */
export default defineAppConfig({
    ui: {
        colors: {
            primary: 'hana',
            secondary: 'hana-rose',
            success: 'hana-ok',
            info: 'hana',
            warning: 'hana-amber',
            error: 'hana-err',
            neutral: 'slate',
        },
    },
});
