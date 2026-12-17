<script setup lang="ts">
/**
 * The plans page: the user's medication schedules, plus the templates that
 * make repeat logging one tap. Creating a plan is the highest-friction form
 * in the app — cadence modes, anchor dates, clock times — so it lives in a
 * modal here rather than competing for attention on the home page.
 */
import { Ester, Route } from '../domain/logic';
import { makeRecord, type PlanPayload, type PlanRecord, type TemplatePayload } from '../domain/records';
import { planStatus, type PlanStatus } from '../domain/planSchedule';

const { t } = useI18n();
const { plans, templates, doses, settings, savePlan, saveTemplate, remove } = useRecords();

const tz = computed(() => settings.value.timezone);
const nowMs = ref(Date.now());
let clock: ReturnType<typeof setInterval> | null = null;
onMounted(() => { clock = setInterval(() => { nowMs.value = Date.now(); }, 30000); });
onUnmounted(() => { if (clock) clearInterval(clock); });

const formOpen = ref(false);
const editing = ref<PlanRecord | null>(null);

// --- form state ---
const alias = ref('');
const ester = ref<Ester>(Ester.EV);
const route = ref<Route | 'any'>('any');
const doseText = ref('');
const mode = ref<'times' | 'hours' | 'days'>('times');
const firstHour = ref(9);
const firstMinute = ref(0);
const doseTimesText = ref('');
const intervalHours = ref(12);
const everyDays = ref(3);
const anchorDate = ref('');
const enabled = ref(true);
const saving = ref(false);

const esterOptions = [
    Ester.E2, Ester.EB, Ester.EV, Ester.EC, Ester.EN, Ester.EU, Ester.CPA, Ester.BICAL,
].map((e) => ({ value: e, label: t(`dose.esters.${e}`) }));

const routeOptions = [
    { value: 'any', label: t('plans.anyRoute') },
    ...[Route.injection, Route.gel, Route.patchApply, Route.oral, Route.sublingual]
        .map((r) => ({ value: r as string, label: t(`dose.routes.${r}`) })),
];

const cadenceOptions = computed(() => [
    { value: 'times', label: t('plans.cadences.times') },
    { value: 'hours', label: t('plans.cadences.hours') },
    { value: 'days', label: t('plans.cadences.days') },
]);

function openCreate(): void {
    editing.value = null;
    alias.value = '';
    ester.value = Ester.EV;
    route.value = 'any';
    doseText.value = '';
    mode.value = 'times';
    firstHour.value = 9;
    firstMinute.value = 0;
    doseTimesText.value = '';
    intervalHours.value = 12;
    everyDays.value = 3;
    anchorDate.value = '';
    enabled.value = true;
    formOpen.value = true;
}

function openEdit(plan: PlanRecord): void {
    editing.value = plan;
    const p = plan.payload;
    alias.value = p.alias ?? '';
    ester.value = p.ester;
    route.value = p.route ?? 'any';
    doseText.value = p.dose;
    mode.value = p.mode;
    firstHour.value = p.firstHour;
    firstMinute.value = p.firstMinute;
    doseTimesText.value = (p.doseTimes ?? []).map((x) => `${x.hour}:${String(x.minute).padStart(2, '0')}`).join(', ');
    intervalHours.value = p.intervalHours ?? 12;
    everyDays.value = p.everyDays ?? 3;
    anchorDate.value = p.anchorDate ?? '';
    enabled.value = p.enabled;
    formOpen.value = true;
}

const valid = computed(() => {
    if (!doseText.value.trim()) return false;
    if (mode.value === 'days' && !anchorDate.value) return false; // no anchor, no phase
    return true;
});

async function save(): Promise<void> {
    if (!valid.value || saving.value) return;
    saving.value = true;
    try {
        const doseTimes = doseTimesText.value
            .split(/[,，\s]+/)
            .map((piece) => piece.trim())
            .filter(Boolean)
            .map((piece) => {
                const m = /^(\d{1,2})[:：](\d{1,2})$/.exec(piece);
                return m ? { hour: Math.min(23, Number(m[1])), minute: Math.min(59, Number(m[2])) } : null;
            })
            .filter((x): x is { hour: number; minute: number } => x !== null);
        const payload: PlanPayload = {
            ester: ester.value,
            ...(route.value !== 'any' ? { route: route.value } : {}),
            ...(alias.value.trim() ? { alias: alias.value.trim() } : {}),
            dose: doseText.value.trim(),
            mode: mode.value,
            firstHour: firstHour.value,
            firstMinute: firstMinute.value,
            ...(mode.value === 'times' && doseTimes.length > 0 ? { doseTimes } : {}),
            ...(mode.value === 'hours' ? { intervalHours: intervalHours.value } : {}),
            ...(mode.value === 'days' ? { everyDays: everyDays.value, anchorDate: anchorDate.value } : {}),
            ...(anchorDate.value && mode.value !== 'days' ? { anchorDate: anchorDate.value } : {}),
            enabled: enabled.value,
            ...(editing.value?.payload.ignoredDue?.length ? { ignoredDue: [...editing.value.payload.ignoredDue] } : {}),
        };
        await savePlan(payload, editing.value?.id);
        formOpen.value = false;
    } finally {
        saving.value = false;
    }
}

function statusOf(plan: PlanRecord): PlanStatus | null {
    const relevant = doses.value
        .filter((d) =>
            d.payload.ester === plan.payload.ester
            && (!plan.payload.route || d.payload.route === plan.payload.route))
        .map((d) => d.payload.timeH * 3600000);
    return planStatus({ id: plan.id, ...plan.payload }, tz.value, relevant, nowMs.value);
}

// --- templates ---
const tplName = ref('');
const tplOpen = ref(false);
async function addTemplateFromDose(): Promise<void> {
    // The simplest honest template creation: copy the most recent dose. The
    // things people repeat are the things they just did.
    const last = doses.value[0];
    if (!last || !tplName.value.trim()) return;
    const payload: TemplatePayload = {
        name: tplName.value.trim(),
        route: last.payload.route,
        doseMG: last.payload.doseMG,
        ester: last.payload.ester,
        extras: { ...last.payload.extras },
    };
    await saveTemplate(payload);
    tplName.value = '';
    tplOpen.value = false;
}
</script>

<template>
    <div class="flex flex-col gap-8">
        <div class="flex items-center justify-between gap-3">
            <h1 class="text-2xl font-semibold tracking-tight">{{ t('plans.title') }}</h1>
            <UButton size="sm" icon="i-lucide-plus" @click="openCreate">{{ t('plans.add') }}</UButton>
        </div>

        <p v-if="plans.length === 0" class="text-sm text-hana-soft">{{ t('plans.empty') }}</p>

        <div v-for="plan in plans" :key="plan.id" class="rounded-hana-card border border-hana-soft bg-hana-low p-4">
            <div class="flex items-start justify-between gap-3">
                <div>
                    <p class="font-medium">
                        {{ plan.payload.alias || plan.payload.dose }}
                        <span v-if="plan.payload.alias" class="ml-2 text-sm font-normal text-hana-soft">{{ plan.payload.dose }}</span>
                    </p>
                    <p class="mt-0.5 text-sm text-hana-soft">
                        {{ t(`dose.esters.${plan.payload.ester}`) }}
                        <template v-if="plan.payload.route"> · {{ t(`dose.routes.${plan.payload.route}`) }}</template>
                        · {{ t(`plans.cadences.${plan.payload.mode}`) }}
                        <template v-if="!plan.payload.enabled"> · {{ t('plans.disabled') }}</template>
                    </p>
                    <p v-if="statusOf(plan)" class="mt-1 text-sm">
                        <UBadge
                            :color="statusOf(plan)!.status === 'overdue' ? 'error' : statusOf(plan)!.status === 'due' ? 'warning' : 'neutral'"
                            variant="subtle"
                        >
                            {{ t(`plans.status.${statusOf(plan)!.status}`) }}
                        </UBadge>
                    </p>
                </div>
                <div class="flex gap-1">
                    <UButton icon="i-lucide-pencil" size="xs" variant="ghost" color="neutral" :aria-label="t('common.edit')" @click="openEdit(plan)" />
                    <UButton icon="i-lucide-trash-2" size="xs" variant="ghost" color="neutral" :aria-label="t('common.delete')" @click="remove(plan.id)" />
                </div>
            </div>
        </div>

        <!-- Templates -->
        <section>
            <div class="mb-2 flex items-center justify-between">
                <h2 class="text-sm font-medium text-hana-soft">{{ t('templates.title') }}</h2>
                <UButton v-if="doses.length > 0" size="xs" variant="soft" color="neutral" icon="i-lucide-plus" @click="tplOpen = true">
                    {{ t('templates.add') }}
                </UButton>
            </div>
            <p v-if="templates.length === 0" class="text-sm text-hana-soft">{{ t('templates.empty') }}</p>
            <div v-else class="flex flex-wrap gap-2">
                <div
                    v-for="tpl in templates"
                    :key="tpl.id"
                    class="flex items-center gap-2 rounded-hana-card border border-hana-soft bg-hana-low px-3 py-2 text-sm"
                >
                    <span>{{ tpl.payload.name }}</span>
                    <span class="text-hana-soft">{{ tpl.payload.doseMG }} mg</span>
                    <UButton icon="i-lucide-x" size="xs" variant="ghost" color="neutral" :aria-label="t('common.delete')" @click="remove(tpl.id)" />
                </div>
            </div>
        </section>

        <!-- Plan form -->
        <UModal :open="formOpen" :title="editing ? t('plans.edit') : t('plans.add')" @update:open="(v: boolean) => !v && (formOpen = false)">
            <template #body>
                <div class="flex flex-col gap-4">
                    <UFormField :label="t('plans.alias')">
                        <UInput v-model="alias" :placeholder="t('plans.aliasHint')" class="w-full" />
                    </UFormField>
                    <div class="grid grid-cols-2 gap-3">
                        <UFormField :label="t('dose.ester')">
                            <USelect v-model="ester" :items="esterOptions" value-key="value" class="w-full" />
                        </UFormField>
                        <UFormField :label="t('dose.route')">
                            <USelect v-model="route" :items="routeOptions" value-key="value" class="w-full" />
                        </UFormField>
                    </div>
                    <UFormField :label="t('plans.dose')" required>
                        <UInput v-model="doseText" placeholder="2mg / 1.5 pump / 50μg贴片" class="w-full" />
                    </UFormField>
                    <UFormField :label="t('plans.cadence')">
                        <USelect v-model="mode" :items="cadenceOptions" value-key="value" class="w-full" />
                    </UFormField>
                    <div class="grid grid-cols-2 gap-3">
                        <UFormField :label="t('plans.firstDose')">
                            <div class="flex gap-1">
                                <UInput v-model.number="firstHour" type="number" min="0" max="23" class="w-full" />
                                <UInput v-model.number="firstMinute" type="number" min="0" max="59" class="w-full" />
                            </div>
                        </UFormField>
                        <UFormField v-if="mode === 'hours'" :label="t('plans.intervalHours')">
                            <UInput v-model.number="intervalHours" type="number" min="1" class="w-full" />
                        </UFormField>
                        <UFormField v-if="mode === 'days'" :label="t('plans.everyDays')">
                            <UInput v-model.number="everyDays" type="number" min="1" class="w-full" />
                        </UFormField>
                    </div>
                    <UFormField v-if="mode === 'times'" :label="t('plans.moreTimes')">
                        <UInput v-model="doseTimesText" :placeholder="t('plans.moreTimesHint')" class="w-full" />
                    </UFormField>
                    <UFormField v-if="mode !== 'times'" :label="t('plans.anchorDate')" :required="mode === 'days'">
                        <UInput v-model="anchorDate" type="date" class="w-full" />
                    </UFormField>
                    <label class="flex items-center gap-2 text-sm">
                        <UCheckbox v-model="enabled" />
                        {{ t('plans.enabled') }}
                    </label>
                </div>
            </template>
            <template #footer>
                <div class="flex justify-end gap-2">
                    <UButton variant="ghost" color="neutral" @click="formOpen = false">{{ t('common.cancel') }}</UButton>
                    <UButton :disabled="!valid" :loading="saving" @click="save">{{ t('common.save') }}</UButton>
                </div>
            </template>
        </UModal>

        <!-- Template form: name + copy-last-dose. -->
        <UModal :open="tplOpen" :title="t('templates.add')" @update:open="(v: boolean) => !v && (tplOpen = false)">
            <template #body>
                <p class="mb-3 text-sm text-hana-soft">{{ t('templates.fromLast') }}</p>
                <UInput v-model="tplName" :placeholder="t('templates.namePlaceholder')" class="w-full" />
            </template>
            <template #footer>
                <div class="flex justify-end gap-2">
                    <UButton variant="ghost" color="neutral" @click="tplOpen = false">{{ t('common.cancel') }}</UButton>
                    <UButton :disabled="!tplName.trim()" @click="addTemplateFromDose">{{ t('common.save') }}</UButton>
                </div>
            </template>
        </UModal>
    </div>
</template>
