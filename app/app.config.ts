/**
 * Nuxt UI theme mapping — the bridge between the Hana token system and the
 * component library's color roles.
 *
 * Without this file, Nuxt UI falls back to its default palette, whose
 * primary is green — which is why the record buttons rendered in a color
 * that belongs to no part of this app's identity. The design system's rose
 * (`--color-hana-primary`, #f5a9b8) is a light-theme tint; for component
 * fills we take Tailwind's rose scale, whose 300–400 range sits in the same
 * family, because Nuxt UI consumes palette *names* and derives the shades
 * itself. The hand-tuned tokens keep their job in the custom components
 * (charts, surfaces) that reference them directly.
 */
export default defineAppConfig({
    ui: {
        colors: {
            primary: 'rose',
            secondary: 'sky',
            neutral: 'slate',
        },
    },
});
