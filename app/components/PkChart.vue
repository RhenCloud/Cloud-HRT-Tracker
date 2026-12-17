<script setup lang="ts">
/**
 * The concentration chart, drawn on a canvas rather than pulled in as a chart
 * library. Chart.js/ECharts would cost hundreds of kilobytes for what is, at
 * bottom, a polyline and some rectangles; drawing it by hand keeps the bundle
 * honest and the rendering exact — the curve IS the product here, so its
 * fidelity is worth owning.
 *
 * Two modes: a continuous line, or candles aggregating the curve into OHLC
 * buckets. Lab results overlay as points so the reader can see at a glance
 * how the model's story agrees or argues with the measurements.
 */
import { aggregateCandles, type Candle, type CurvePoint } from '../domain/candles';
import type { LabRecord } from '../domain/records';
import { convertToPgMl, labAnalyte, isMonitoringOnlyLab } from '../domain/logic';

const props = defineProps<{
    /** Sampled curve points, sorted by time. */
    points: readonly CurvePoint[];
    labs: readonly LabRecord[];
    mode: 'line' | 'candle';
    candleIntervalH: number;
    tz: string;
}>();

const { t } = useI18n();
const canvas = ref<HTMLCanvasElement | null>(null);
const wrap = ref<HTMLDivElement | null>(null);

const HUE_E2 = 330;
const HUE_LAB = 200;

function draw(): void {
    const cv = canvas.value;
    const el = wrap.value;
    if (!cv || !el || props.points.length === 0) return;

    const dpr = window.devicePixelRatio || 1;
    const width = el.clientWidth;
    const height = 320;
    cv.width = width * dpr;
    cv.height = height * dpr;
    cv.style.width = `${width}px`;
    cv.style.height = `${height}px`;

    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    const css = getComputedStyle(cv);
    const ink = css.getPropertyValue('--hana-ink').trim() || '#e8e0e6';
    const soft = css.getPropertyValue('--hana-soft').trim() || '#9c8f98';
    const line = css.getPropertyValue('--hana-line').trim() || '#3a3340';

    const padL = 48;
    const padR = 12;
    const padT = 12;
    const padB = 24;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;

    const t0 = props.points[0]!.t;
    const t1 = props.points[props.points.length - 1]!.t;
    let vMax = Math.max(...props.points.map((p) => p.v));
    let vMin = Math.min(...props.points.map((p) => p.v));

    // Labs inside the window participate in the scale so they never clip.
    const labPoints = props.labs
        .filter((r) => labAnalyte(r.payload) === 'E2' && !isMonitoringOnlyLab(r.payload as never))
        .map((r) => ({
            t: r.payload.timeH * 3600000,
            v: convertToPgMl(r.payload.concValue, r.payload.unit),
        }))
        .filter((p) => p.t >= t0 && p.t <= t1 && p.v !== null)
        .map((p) => ({ t: p.t, v: p.v as number }));
    for (const lp of labPoints) {
        vMax = Math.max(vMax, lp.v);
        vMin = Math.min(vMin, lp.v);
    }
    if (vMax <= vMin) vMax = vMin + 1;
    // Ten percent of headroom — a curve touching the frame reads as clipped
    // even when it is not.
    const headroom = (vMax - vMin) * 0.1;
    vMax += headroom;
    vMin = Math.max(0, vMin - headroom);

    const x = (t: number): number => padL + ((t - t0) / (t1 - t0 || 1)) * plotW;
    const y = (v: number): number => padT + plotH - ((v - vMin) / (vMax - vMin)) * plotH;

    // Horizontal gridlines with y labels — concentration units in pg/mL.
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'right';
    const gridLines = 4;
    for (let i = 0; i <= gridLines; i++) {
        const v = vMin + ((vMax - vMin) * i) / gridLines;
        const gy = y(v);
        ctx.strokeStyle = line;
        ctx.lineWidth = 0.5;
        ctx.beginPath();
        ctx.moveTo(padL, gy);
        ctx.lineTo(width - padR, gy);
        ctx.stroke();
        ctx.fillStyle = soft;
        ctx.fillText(v >= 100 ? Math.round(v).toString() : v.toFixed(0), padL - 6, gy + 3);
    }

    // Date ticks: one per day at most, and fewer when crowded.
    ctx.textAlign = 'center';
    const days = (t1 - t0) / 86400000;
    const step = Math.max(1, Math.ceil(days / 7));
    const startDay = new Date(t0);
    startDay.setHours(0, 0, 0, 0);
    ctx.fillStyle = soft;
    for (let d = startDay.getTime(); d < t1; d += step * 86400000) {
        if (d < t0) continue;
        const label = new Intl.DateTimeFormat(undefined, { month: 'numeric', day: 'numeric', timeZone: props.tz }).format(new Date(d));
        ctx.fillText(label, x(d), height - 6);
    }

    const hueStroke = `hsl(${HUE_E2} 70% 72%)`;
    const hueFill = `hsl(${HUE_E2} 70% 72% / 0.12)`;

    if (props.mode === 'line') {
        // Area under the curve, then the curve itself.
        ctx.beginPath();
        ctx.moveTo(x(props.points[0]!.t), y(props.points[0]!.v));
        for (const p of props.points) ctx.lineTo(x(p.t), y(p.v));
        ctx.lineTo(x(props.points[props.points.length - 1]!.t), y(vMin));
        ctx.lineTo(x(props.points[0]!.t), y(vMin));
        ctx.closePath();
        ctx.fillStyle = hueFill;
        ctx.fill();

        ctx.beginPath();
        ctx.moveTo(x(props.points[0]!.t), y(props.points[0]!.v));
        for (const p of props.points) ctx.lineTo(x(p.t), y(p.v));
        ctx.strokeStyle = hueStroke;
        ctx.lineWidth = 1.5;
        ctx.stroke();
    } else {
        const candles = aggregateCandles(props.points, props.candleIntervalH, props.tz);
        const candleWidthPx = Math.max(2, (plotW / Math.max(1, (t1 - t0) / (props.candleIntervalH * 3600000))) * 0.6);
        for (const c of candles) {
            const cx = x(c.t0) + candleWidthPx / 2;
            const rising = c.close >= c.open;
            // Rising candles draw filled, falling ones hollow — the direction
            // cue survives without red/green, which this palette does not have.
            ctx.strokeStyle = hueStroke;
            ctx.lineWidth = 1;
            // Wick
            ctx.beginPath();
            ctx.moveTo(cx, y(c.high));
            ctx.lineTo(cx, y(c.low));
            ctx.stroke();
            // Body
            const bodyTop = y(Math.max(c.open, c.close));
            const bodyBottom = y(Math.min(c.open, c.close));
            const bodyH = Math.max(1, bodyBottom - bodyTop);
            if (rising) {
                ctx.fillStyle = hueStroke;
                ctx.fillRect(cx - candleWidthPx / 2, bodyTop, candleWidthPx, bodyH);
            } else {
                ctx.strokeRect(cx - candleWidthPx / 2, bodyTop, candleWidthPx, bodyH);
            }
        }
    }

    // Lab points over everything — the measurements argue with the model, and
    // the reader should see the argument, not have it smoothed away.
    for (const lp of labPoints) {
        ctx.beginPath();
        ctx.arc(x(lp.t), y(lp.v), 3.5, 0, Math.PI * 2);
        ctx.fillStyle = `hsl(${HUE_LAB} 80% 65%)`;
        ctx.fill();
        ctx.strokeStyle = ink;
        ctx.lineWidth = 1;
        ctx.stroke();
    }

    // "Now" marker.
    const nowMs = Date.now();
    if (nowMs >= t0 && nowMs <= t1) {
        ctx.beginPath();
        ctx.moveTo(x(nowMs), padT);
        ctx.lineTo(x(nowMs), padT + plotH);
        ctx.strokeStyle = `hsl(${HUE_LAB} 80% 65% / 0.6)`;
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.setLineDash([]);
    }
}

let observer: ResizeObserver | null = null;
onMounted(() => {
    observer = new ResizeObserver(() => draw());
    if (wrap.value) observer.observe(wrap.value);
    draw();
});
onUnmounted(() => observer?.disconnect());
watch(() => [props.points, props.mode, props.candleIntervalH, props.labs], draw, { deep: true });
</script>

<template>
    <div ref="wrap" class="w-full">
        <canvas v-if="points.length > 0" ref="canvas" class="block w-full" role="img" :aria-label="t('curves.title')" />
        <p v-else class="py-12 text-center text-sm text-hana-soft">{{ t('curves.empty') }}</p>
    </div>
</template>
