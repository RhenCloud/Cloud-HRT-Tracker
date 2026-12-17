<script setup lang="ts">
/**
 * A minimal sparkline for the home page: the last 30 days of the simulated
 * curve, no axes, no labels — the shape of the answer, not the answer.
 *
 * SVG rather than canvas: a few hundred points drawn once per record change
 * is not a rendering problem, and a path scales to any width for free.
 */
import type { CurvePoint } from '../domain/candles';

const props = defineProps<{
    points: readonly CurvePoint[];
}>();

const W = 320;
const H = 72;
const PAD = 2;

const geometry = computed(() => {
    const pts = props.points;
    if (pts.length < 2) return null;
    const t0 = pts[0]!.t;
    const t1 = pts[pts.length - 1]!.t;
    let vMax = 0;
    let vMin = Infinity;
    for (const p of pts) {
        if (p.v > vMax) vMax = p.v;
        if (p.v < vMin) vMin = p.v;
    }
    if (vMax <= vMin) vMax = vMin + 1;
    const span = vMax - vMin;
    const x = (t: number) => PAD + ((t - t0) / (t1 - t0 || 1)) * (W - PAD * 2);
    const y = (v: number) => PAD + (1 - (v - vMin) / span) * (H - PAD * 2);
    const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ');
    const area = `${line} L${x(t1).toFixed(1)} ${H} L${x(t0).toFixed(1)} ${H} Z`;
    return { line, area };
});
</script>

<template>
    <svg
        v-if="geometry"
        :viewBox="`0 0 ${W} ${H}`"
        preserveAspectRatio="none"
        class="h-16 w-full"
        role="img"
        aria-hidden="true"
    >
        <path :d="geometry.area" fill="currentColor" opacity="0.12" />
        <path :d="geometry.line" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke" />
    </svg>
</template>
