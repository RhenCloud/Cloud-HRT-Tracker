<script setup lang="ts">
/**
 * The home page: what your level is doing right now, what the plans want
 * next, and the fastest path to logging a dose. It answers three questions
 * in one glance — am I in range, what do I owe, and how do I record — and
 * everything else is a link elsewhere.
 *
 * The level is the one number the whole app exists to answer, so it is the
 * one element on the page that gets real scale: 56px mono with a 30-day
 * sparkline beside it, answering "how much" and "which way" together.
 */
import { planStatus, type PlanStatus } from '../domain/planSchedule';
import { computeStreak, computeMilestone } from '../domain/milestones';
import type { CurvePoint } from '../domain/candles';

const { t } = useI18n();
const { doses, labs, journals, plans, templates, settings, addDose } = useRecords();
const { currentE2, e2At } = useSimulation();

const doseFormOpen = ref(false);
const labFormOpen = ref(false);
const journalFormOpen = ref(false);

// A ticking clock so due/overdue states update without a reload. 30s is fine-
// grained enough for a human glance and cheap enough to run forever.
const nowMs = ref(Date.now());
let clock: ReturnType<typeof setInterval> | null = null;
onMounted(() => {
    clock = setInterval(() => { nowMs.value = Date.now(); }, 30000);
});
onUnmounted(() => {
    if (clock) clearInterval(clock);
});

const tz = computed(() => settings.value.timezone);

/* — Streak & milestone —
   Quiet encouragement, derived not stored: a streak is a fact ABOUT the
   data, and stored derived facts are how they go stale. Any record counts
   toward the streak, because the habit being reinforced is engaging with
   tracking itself, not any one kind of entry. */
const streak = computed(() => {
    const times = [
        ...doses.value.map((r) => r.takenAt * 3600000),
        ...labs.value.map((r) => r.takenAt * 3600000),
        ...journals.value.map((r) => r.takenAt * 3600000),
    ];
    return computeStreak(times, nowMs.value);
});

const milestone = computed(() =>
    computeMilestone(doses.value.length + labs.value.length + journals.value.length));

/** Plan statuses, most urgent first: overdue, then due, then upcoming. */
const statuses = computed<PlanStatus[]>(() => {
    const out: PlanStatus[] = [];
    for (const plan of plans.value) {
        // A dose counts toward a plan when the ester matches, and the route
        // when the plan pins one — the same identity rule the legacy app used,
        // so a CPA tablet never satisfies the EV injection plan.
        const relevant = doses.value
            .filter((d) =>
                d.payload.ester === plan.payload.ester
                && (!plan.payload.route || d.payload.route === plan.payload.route))
            .map((d) => d.payload.timeH * 3600000);
        const status = planStatus({ id: plan.id, ...plan.payload }, tz.value, relevant, nowMs.value);
        if (status) out.push(status);
    }
    const rank = { overdue: 0, due: 1, upcoming: 2, done: 3 } as const;
    return out.sort((a, b) => rank[a.status] - rank[b.status] || a.instant - b.instant);
});

const statusPlan = (planId: string) => plans.value.find((p) => p.id === planId);

function formatInstant(ms: number): string {
    return new Intl.DateTimeFormat(undefined, {
        hour: '2-digit', minute: '2-digit', timeZone: tz.value,
        month: 'short', day: 'numeric',
    }).format(new Date(ms));
}

async function quickDose(templateId: string): Promise<void> {
    const template = templates.value.find((x) => x.id === templateId);
    if (!template) return;
    const timeH = Date.now() / 3600000;
    await addDose({
        route: template.payload.route,
        timeH,
        doseMG: template.payload.doseMG,
        ester: template.payload.ester,
        weightKG: settings.value.bodyWeightKG,
        extras: { ...template.payload.extras },
    });
}

const levelDisplay = computed(() => {
    const v = currentE2.value;
    if (v === null) return null;
    return v >= 100 ? Math.round(v).toString() : v.toFixed(1);
});

/** The last 30 days, sampled for the sparkline. */
const sparkPoints = computed<CurvePoint[]>(() => {
    if (doses.value.length === 0) return [];
    const nowH = Date.now() / 3600000;
    const startH = nowH - 30 * 24;
    const step = (30 * 24) / 120;
    const out: CurvePoint[] = [];
    for (let h = startH; h <= nowH; h += step) {
        const v = e2At(h);
        if (v !== null) out.push({ t: h * 3600000, v });
    }
    return out;
});
</script>

<template>
    <div class="flex flex-col gap-10">
        <h1 class="text-2xl font-semibold tracking-tight">{{ t('nav.home') }}</h1>

        <!-- Current level: the one number the whole app exists to answer. -->
        <section class="flex flex-col gap-2">
            <p class="text-sm text-hana-soft">{{ t('home.currentLevel') }}</p>
            <div
                v-if="levelDisplay !== null"
                class="flex flex-wrap items-end gap-x-8 gap-y-4"
            >
                <!-- The gauge: liquid level IS the reading. 18:42 canvas,
                     rendered at 4× on phones (72×168), taller on wide screens. -->
                <VialGauge
                    :level="currentE2"
                    class="h-40 w-auto text-hana-ink md:h-44"
                />

                <div class="flex min-w-0 flex-1 flex-col gap-3">
                    <p class="hana-num text-6xl leading-none font-semibold">
                        {{ levelDisplay }}
                        <span class="text-base font-normal text-hana-soft">pg/mL</span>
                    </p>
                    <div
                        v-if="sparkPoints.length > 1"
                        class="w-full max-w-md text-hana-signal"
                        :title="t('home.last30d')"
                    >
                        <Sparkline :points="sparkPoints" />
                    </div>
                </div>
            </div>
            <p v-else class="text-sm text-hana-soft">{{ t('home.noRecords') }}</p>

            <!-- Quiet encouragement: visible when earned, invisible when not.
                 A streak under two days is noise, so the strip waits for the
                 second day before it says anything at all. -->
            <div
                v-if="streak.days >= 2 || (milestone && milestone.total >= 10)"
                class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-hana-muted"
            >
                <span v-if="streak.days >= 2">
                    {{ t('home.streak', { days: streak.days }) }}
                </span>
                <span v-if="milestone && milestone.total >= 10">
                    <template v-if="milestone.next">
                        {{ t('home.milestone', { reached: milestone.reached, next: milestone.next }) }}
                    </template>
                    <template v-else>
                        {{ t('home.milestoneTop', { reached: milestone.reached }) }}
                    </template>
                </span>
            </div>
        </section>

        <!-- Plan obligations. -->
        <section v-if="statuses.length > 0" class="flex flex-col gap-2">
            <h2 class="text-sm font-medium text-hana-soft">{{ t('home.nextDose') }}</h2>
            <div
                v-for="s in statuses"
                :key="s.planId"
                class="flex items-center justify-between gap-4 rounded-hana-card border p-4"
                :class="{
                    'border-hana-line bg-hana-high': s.status === 'overdue',
                    'border-hana-soft bg-hana-low': s.status !== 'overdue',
                }"
            >
                <div class="min-w-0">
                    <p class="font-medium">
                        {{ statusPlan(s.planId)?.payload.alias || statusPlan(s.planId)?.payload.dose }}
                    </p>
                    <p class="hana-num text-sm text-hana-soft">
                        {{ formatInstant(s.instant) }}
                    </p>
                </div>
                <UBadge
                    :color="s.status === 'overdue' ? 'error' : s.status === 'due' ? 'warning' : 'neutral'"
                    variant="subtle"
                >
                    {{ t(`plans.status.${s.status}`) }}
                </UBadge>
            </div>
        </section>
        <section v-else-if="plans.length === 0" class="rounded-hana-card border border-hana-soft bg-hana-low p-4 text-sm text-hana-soft">
            {{ t('home.noPlan') }}
        </section>

        <!-- Quick templates: one tap repeats a usual dose. -->
        <section v-if="templates.length > 0" class="flex flex-col gap-2">
            <h2 class="text-sm font-medium text-hana-soft">{{ t('home.quickDose') }}</h2>
            <div class="flex flex-wrap gap-2">
                <UButton
                    v-for="tpl in templates"
                    :key="tpl.id"
                    variant="soft"
                    color="neutral"
                    @click="quickDose(tpl.id)"
                >
                    {{ tpl.payload.name }}
                </UButton>
            </div>
        </section>

        <!-- Entry points. -->
        <div class="flex flex-wrap gap-2">
            <UButton icon="i-lucide-plus" @click="doseFormOpen = true">{{ t('dose.add') }}</UButton>
            <UButton variant="soft" color="neutral" icon="i-lucide-flask-conical" @click="labFormOpen = true">
                {{ t('lab.add') }}
            </UButton>
            <UButton variant="soft" color="neutral" icon="i-lucide-pen-line" @click="journalFormOpen = true">
                {{ t('journal.add') }}
            </UButton>
        </div>

        <DoseForm :open="doseFormOpen" @close="doseFormOpen = false" />
        <LabForm :open="labFormOpen" @close="labFormOpen = false" />
        <JournalForm :open="journalFormOpen" @close="journalFormOpen = false" />
    </div>
</template>
