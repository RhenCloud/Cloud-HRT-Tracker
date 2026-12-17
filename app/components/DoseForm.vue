<script setup lang="ts">
/**
 * The dose entry form — one panel covering every administration route, with
 * route-specific fields appearing under the shared ones. This is the most
 * complex input surface in the app because the extras bag differs per route
 * and the PK engine reads exactly these keys; the form's job is to produce a
 * DosePayload whose extras mean what the engine expects, nothing more.
 */
import { Ester, Route, type DosePayload } from '../domain/records';
// The domain ExtraKey — not the vendor one — because it is the superset the
// dose records actually carry (patchWearH exists only here). The vendor
// adapter resolves the same string keys at simulation time.
import { ExtraKey } from '../domain/logic';
import { GEL_PRODUCTS } from '../pk/vendor/pk';

const props = defineProps<{
    open: boolean;
}>();
const emit = defineEmits<{
    close: [];
    saved: [];
}>();

const { t } = useI18n();
const { addDose, settings } = useRecords();

const routeOptions = [
    Route.injection, Route.gel, Route.patchApply, Route.oral, Route.sublingual,
] as const;

// Typed as the full enum — USelect infers its model type from the items, and a
// narrowed union here would reject values the enum legitimately carries later.
const esterOptions: Ester[] = [
    Ester.E2, Ester.EB, Ester.EV, Ester.EC, Ester.EN, Ester.EU, Ester.CPA, Ester.BICAL,
];

// Form state — route drives which extras fields render.
const route = ref<Route>(Route.injection);
const ester = ref<Ester>(Ester.EV);
const doseMG = ref<number | null>(null);
const when = ref<string>(''); // datetime-local value; empty = now
const concentration = ref<number | null>(null);
const vehicle = ref<number>(0);
const gelProductId = ref<number>(1);
const gelArea = ref<number | null>(null);
const gelWashAfter = ref<number | null>(null);
const gelCoApplied = ref<number>(0);
const gelSite = ref<string>('arm');
const patchReleaseRate = ref<number | null>(null);
const patchWearH = ref<number | null>(null);
const sublingualTheta = ref<number | null>(null);
const saving = ref(false);
const error = ref<string>('');

const defaultEster: Partial<Record<Route, Ester>> = {
    [Route.injection]: Ester.EV,
    [Route.gel]: Ester.E2,
    [Route.patchApply]: Ester.E2,
    [Route.oral]: Ester.EV,
    [Route.sublingual]: Ester.EV,
};

watch(route, (r) => {
    const d = defaultEster[r];
    if (d) ester.value = d;
});

const doseValid = computed(() => doseMG.value !== null && doseMG.value > 0);

// GelSite is a string enum upstream; the extras bag is numeric, so the form
// maps the user's pick onto the same index order the engine resolves.
const GEL_SITE_INDEX: Record<string, number> = { arm: 0, thigh: 1, scrotal: 2, abdomen: 3 };

function buildExtras(): DosePayload['extras'] {
    const extras: DosePayload['extras'] = {};
    if (route.value === Route.injection) {
        if (concentration.value) extras[ExtraKey.concentrationMGmL] = concentration.value;
        extras[ExtraKey.vehicle] = vehicle.value;
    } else if (route.value === Route.gel) {
        extras[ExtraKey.gelProductId] = gelProductId.value;
        if (gelArea.value) extras[ExtraKey.areaCM2] = gelArea.value;
        if (gelWashAfter.value) extras[ExtraKey.gelWashAfterH] = gelWashAfter.value;
        if (gelCoApplied.value) extras[ExtraKey.gelCoApplied] = gelCoApplied.value;
        extras[ExtraKey.gelSite] = GEL_SITE_INDEX[gelSite.value] ?? 0;
    } else if (route.value === Route.patchApply) {
        if (patchReleaseRate.value) extras[ExtraKey.releaseRateUGPerDay] = patchReleaseRate.value;
        if (patchWearH.value) extras[ExtraKey.patchWearH] = patchWearH.value;
    } else if (route.value === Route.sublingual) {
        if (sublingualTheta.value) extras[ExtraKey.sublingualTheta] = sublingualTheta.value;
    }
    return extras;
}

async function save(): Promise<void> {
    if (!doseValid.value || saving.value) return;
    saving.value = true;
    error.value = '';
    try {
        const timeH = when.value
            ? new Date(when.value).getTime() / 3600000
            : Date.now() / 3600000;
        await addDose({
            route: route.value,
            timeH,
            doseMG: doseMG.value as number,
            ester: ester.value,
            weightKG: settings.value.bodyWeightKG,
            extras: buildExtras(),
        });
        doseMG.value = null;
        when.value = '';
        emit('saved');
        emit('close');
    } catch {
        error.value = 'save failed';
    } finally {
        saving.value = false;
    }
}
</script>

<template>
    <UModal :open="props.open" :title="t('dose.add')" @update:open="(v: boolean) => !v && emit('close')">
        <template #body>
            <div class="flex flex-col gap-4">
                <!-- Route picker: the segmented control the whole form keys off.
                     Capsule track + capsule thumb — the one place pills survive
                     in this system, because the thumb is a track selector. -->
                <div class="flex flex-wrap gap-1 rounded-full bg-hana-high p-1">
                    <button
                        v-for="r in routeOptions"
                        :key="r"
                        type="button"
                        class="rounded-full px-3 py-1.5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-hana-signal focus-visible:-outline-offset-2"
                        :class="route === r ? 'bg-hana-signal font-medium text-hana-surface' : 'text-hana-soft hover:text-hana-ink'"
                        :aria-pressed="route === r"
                        @click="route = r"
                    >
                        {{ t(`dose.routes.${r}`) }}
                    </button>
                </div>

                <UFormField :label="t('dose.ester')">
                    <USelect
                        v-model="ester"
                        :items="esterOptions.map(e => ({ value: e, label: t(`dose.esters.${e}`) }))"
                        class="w-full"
                    />
                </UFormField>

                <UFormField :label="t('dose.amount') + ' (mg)'" :hint="t('dose.amountHint')">
                    <UInput v-model.number="doseMG" type="number" min="0" step="0.1" class="w-full" />
                </UFormField>

                <UFormField :label="t('dose.time')">
                    <UInput v-model="when" type="datetime-local" class="w-full" :placeholder="t('dose.now')" />
                </UFormField>

                <!-- Injection extras -->
                <template v-if="route === 'injection'">
                    <UFormField :label="t('dose.injection.concentration')">
                        <UInput v-model.number="concentration" type="number" min="0" step="0.5" class="w-full" />
                    </UFormField>
                    <UFormField v-if="ester === 'EC'" :label="t('dose.injection.vehicle')">
                        <USelect
                            v-model="vehicle"
                            :items="[
                                { value: 0, label: t('dose.injection.vehicleOil') },
                                { value: 1, label: t('dose.injection.vehicleAqueous') },
                            ]"
                            class="w-full"
                        />
                    </UFormField>
                </template>

                <!-- Gel extras -->
                <template v-if="route === 'gel'">
                    <UFormField :label="t('dose.gel.product')">
                        <USelect
                            v-model="gelProductId"
                            :items="GEL_PRODUCTS.map(p => ({ value: p.id, label: p.name ?? p.nameKey }))"
                            class="w-full"
                        />
                    </UFormField>
                    <div class="grid grid-cols-2 gap-3">
                        <UFormField :label="t('dose.gel.area')">
                            <UInput v-model.number="gelArea" type="number" min="0" class="w-full" />
                        </UFormField>
                        <UFormField :label="t('dose.gel.washAfter')" :hint="t('dose.gel.noWash')">
                            <UInput v-model.number="gelWashAfter" type="number" min="0" step="0.5" class="w-full" />
                        </UFormField>
                    </div>
                    <UFormField :label="t('dose.gel.coapplied')">
                        <USelect
                            v-model="gelCoApplied"
                            :items="[
                                { value: 0, label: t('dose.gel.coappliedNone') },
                                { value: 1, label: t('dose.gel.coappliedSunscreen') },
                                { value: 2, label: t('dose.gel.coappliedMoisturizer') },
                            ]"
                            class="w-full"
                        />
                    </UFormField>
                </template>

                <!-- Patch extras -->
                <template v-if="route === 'patchApply'">
                    <div class="grid grid-cols-2 gap-3">
                        <UFormField :label="t('dose.patch.releaseRate')">
                            <UInput v-model.number="patchReleaseRate" type="number" min="0" class="w-full" />
                        </UFormField>
                        <UFormField :label="t('dose.patch.wearHours')">
                            <UInput v-model.number="patchWearH" type="number" min="0" class="w-full" />
                        </UFormField>
                    </div>
                </template>

                <!-- Sublingual extras -->
                <template v-if="route === 'sublingual'">
                    <UFormField :label="t('dose.sublingual.theta')">
                        <UInput v-model.number="sublingualTheta" type="number" min="0" max="1" step="0.05" class="w-full" />
                    </UFormField>
                </template>

                <p v-if="error" class="text-sm text-hana-error">{{ error }}</p>
            </div>
        </template>
        <template #footer>
            <div class="flex justify-end gap-2">
                <UButton variant="ghost" color="neutral" @click="emit('close')">{{ t('common.cancel') }}</UButton>
                <UButton :disabled="!doseValid" :loading="saving" @click="save">{{ t('dose.save') }}</UButton>
            </div>
        </template>
    </UModal>
</template>
