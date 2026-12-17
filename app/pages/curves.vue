<script setup lang="ts">
/**
 * The curves page: the simulated concentration story. Line or candle view,
 * labs overlaid, calibration estimator selection. The vendor-engine
 * calibration path lands in Phase 2 scope per the plan — this page provides
 * the selector and the built-in-engine curve now; calibration computation is
 * wired once its UI is meaningful (the estimator needs labs to calibrate
 * against, and the honest empty state is the uncalibrated curve).
 */
import { interpolateConcentration_E2 } from '../domain/logic';
import type { CurvePoint } from '../domain/candles';

const { t } = useI18n();
const { labs, settings } = useRecords();
const { simulation, e2At, calibration: calibrationState } = useSimulation();

const mode = ref<'line' | 'candle'>('line');
const candleIntervalH = ref(24);

const viewOptions = computed(() => [
    { value: 'line', label: t('curves.line') },
    { value: 'candle', label: t('curves.candles') },
]);

const calibrationOptions = computed(() => [
    { value: 'off', label: t('curves.estimators.off') },
    { value: 'mipd', label: t('curves.estimators.mipd') },
    { value: 'ekf', label: t('curves.estimators.ekf') },
    { value: 'ou_kalman', label: t('curves.estimators.ou') },
]);

const calibration = computed({
    get: () => settings.value.calibrationMethod,
    set: (v: 'off' | 'mipd' | 'ekf' | 'ou_kalman') => saveCalibration(v),
});

const { saveSettings } = useRecords();
async function saveCalibration(v: 'off' | 'mipd' | 'ekf' | 'ou_kalman'): Promise<void> {
    await saveSettings({ calibrationMethod: v });
}

/**
 * Sample the simulated curve densely enough for the chosen view. One sample
 * per hour over the full simulated range is smooth at every zoom this page
 * offers, and the array stays in the low thousands even across months.
 */
const points = computed<CurvePoint[]>(() => {
    const sim = simulation.value;
    if (!sim || sim.timeH.length === 0) return [];
    // Sample on the engine's own grid, thinning to ~2000 points when long
    // histories make it dense — drawing fidelity is set by the display's
    // pixel width, not by the grid's resolution.
    const stride = Math.max(1, Math.floor(sim.timeH.length / 2000));
    const out: CurvePoint[] = [];
    for (let i = 0; i < sim.timeH.length; i += stride) {
        const h = sim.timeH[i]!;
        const v = e2At(h);
        if (v !== null) out.push({ t: h * 3600000, v });
    }
    return out;
});
</script>

<template>
    <div class="flex flex-col gap-8">
        <div class="flex flex-wrap items-center justify-between gap-3">
            <h1 class="text-2xl font-semibold tracking-tight">{{ t('curves.title') }}</h1>
            <div class="flex items-center gap-2">
                <!-- aria-labels, not visible labels: three selects in a row
                     would be a wall of text, but an unlabeled control whose
                     value reads '关闭' is meaningless to a screen reader and
                     cryptic to everyone else. -->
                <USelect
                    v-model="mode"
                    :items="viewOptions"
                    value-key="value"
                    class="w-28"
                    size="sm"
                    :aria-label="t('curves.viewMode')"
                />
                <USelect
                    v-if="mode === 'candle'"
                    v-model="candleIntervalH"
                    :items="[{ value: 4, label: '4h' }, { value: 24, label: '1d' }, { value: 168, label: '1w' }]"
                    value-key="value"
                    class="w-20"
                    size="sm"
                    :aria-label="t('curves.candleInterval')"
                />
                <USelect
                    v-model="calibration"
                    :items="calibrationOptions"
                    value-key="value"
                    class="w-36"
                    size="sm"
                    :aria-label="t('curves.calibration')"
                />
            </div>
        </div>

        <p v-if="calibration !== 'off'" class="rounded-hana-card border border-hana-soft bg-hana-low px-4 py-3 text-sm text-hana-soft">
            {{ calibrationState ? t('curves.calibrated') : t('curves.uncalibrated') }}
        </p>

        <div class="rounded-hana-card border border-hana-soft bg-hana-low p-4">
            <PkChart
                :points="points"
                :labs="labs"
                :mode="mode"
                :candle-interval-h="candleIntervalH"
                :tz="settings.timezone"
            />
        </div>
    </div>
</template>
