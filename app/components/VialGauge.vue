<script setup lang="ts">
/**
 * The vial as a gauge: the liquid level IS the reading.
 *
 * This is the product's own instrument — a test tube of blood whose fill
 * height is the estradiol concentration. Ported from the legacy pixel vial's
 * arithmetic (vialLevel.ts): a non-linear fill curve anchored at the app's
 * own band boundaries (100 pg/mL → 70% full, 200 pg/mL → full), so the
 * therapeutic range occupies the upper part of a visibly-working gauge
 * instead of the middle of a linear one.
 *
 * The liquid is rose — the semantic hormone hue, not the signal teal. The
 * curve is the model's story (teal); the vial is the substance in the body
 * (rose). That pairing is the page's whole colour story.
 *
 * Canvas is 18×42 pixel units, `shape-rendering: crispEdges`: it reads as an
 * instrument sprite, not a smooth illustration — a deliberate lab aesthetic.
 */
const props = defineProps<{
    /** Concentration in pg/mL. */
    level: number | null;
}>();

// Anchors from the legacy app's own band boundaries (feminising HRT target
// 100–200 pg/mL): 100 reads 70% full, 200 reads full, past that it overflows.
const P70 = 100;
const FULL = 200;
const FILL_AT_P70 = 0.7;

// Derived so the anchors are hit exactly: f(x) = (x / full) ** gamma,
// gamma = ln(0.7) / ln(p70 / full) ≈ 0.5146.
const GAMMA = Math.log(FILL_AT_P70) / Math.log(P70 / FULL);

// Interior geometry, tube-local: rows y=7..33 are 8 wide (x=5..12),
// row y=34 is the 4-wide taper floor (x=7..10). Total interior height 28.
const INTERIOR_TOP = 7;
const INTERIOR_BOTTOM = 35; // exclusive
const INTERIOR_H = INTERIOR_BOTTOM - INTERIOR_TOP;

const fraction = computed(() => {
    const v = props.level;
    if (v === null || !Number.isFinite(v) || v <= 0) return 0;
    return Math.pow(v / FULL, GAMMA);
});

/** Liquid top y: the interior bottom minus the filled height. Clamped at the rim. */
const liquidY = computed(() => {
    const f = Math.min(1, Math.max(0, fraction.value));
    return INTERIOR_BOTTOM - f * INTERIOR_H;
});

const overflowing = computed(() => fraction.value > 1);

/** Target band hairline positions on the right of the tube (70% and 100%). */
const bandTop = computed(() => INTERIOR_BOTTOM - 1 * INTERIOR_H); // 200 pg/mL → y=7
const bandP70 = computed(() => INTERIOR_BOTTOM - FILL_AT_P70 * INTERIOR_H); // 100 pg/mL
</script>

<template>
    <svg
        viewBox="0 0 18 42"
        class="block shrink-0"
        shape-rendering="crispEdges"
        role="img"
        :aria-label="level === null ? '' : `${level} pg/mL`"
    >
        <defs>
            <!-- Interior: 8-wide hollow plus the 4-wide taper floor. -->
            <clipPath id="vial-interior">
                <rect x="5" y="7" width="8" height="27" />
                <rect x="7" y="34" width="4" height="1" />
            </clipPath>
        </defs>

        <!-- Liquid, clipped to the hollow. -->
        <g clip-path="url(#vial-interior)">
            <rect
                x="5"
                :y="liquidY"
                width="8"
                :height="INTERIOR_BOTTOM - liquidY"
                class="text-hana-rose"
                fill="currentColor"
            />
        </g>

        <!-- Overflow droplet: one pixel above the mouth, the only cue needed. -->
        <rect
            v-if="overflowing"
            x="8"
            y="2"
            width="2"
            height="2"
            class="text-hana-rose"
            fill="currentColor"
        />

        <!-- Glass: rim, walls, U-floor. -->
        <g class="text-hana-ink" fill="currentColor" opacity="0.85">
            <rect x="4" y="6" width="10" height="1" />
            <rect x="4" y="7" width="1" height="27" />
            <rect x="13" y="7" width="1" height="27" />
            <rect x="5" y="34" width="2" height="1" />
            <rect x="11" y="34" width="2" height="1" />
            <rect x="6" y="35" width="6" height="1" />
        </g>

        <!-- Target band bracket, right of the tube: 100 pg/mL tick and the
             200 ceiling. Hairline, so it reads as a scale mark, not a frame. -->
        <g class="text-hana-ink-soft" fill="currentColor" opacity="0.55">
            <rect x="15" :y="bandTop" width="2" height="1" />
            <rect x="16" :y="bandTop" width="1" :height="Math.max(1, bandP70 - bandTop)" />
            <rect x="15" :y="bandP70" width="2" height="1" />
        </g>
    </svg>
</template>
