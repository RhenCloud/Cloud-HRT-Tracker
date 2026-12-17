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
import { ExtraKey, INJECTION_SITE_ORDER } from '../domain/logic';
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
    Route.injection, Route.gel, Route.patchApply, Route.patchRemove, Route.oral, Route.sublingual,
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
const patchRemovalFor = ref<string>('');
const injectionSite = ref<number | null>(null);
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
    // Entering the injection form seeds the rotation suggestion as the
    // default — the user can override, but the zero-effort path rotates.
    if (r === Route.injection && injectionSite.value === null && suggestedSite.value !== null) {
        injectionSite.value = suggestedSite.value;
    }
    if (r === Route.patchRemove && !patchRemovalFor.value && openPatches.value.length > 0) {
        patchRemovalFor.value = String(openPatches.value[0]!.payload.extras?.patchInstanceId ?? openPatches.value[0]!.id);
    }
});

const { doses } = useRecords();

/**
 * Rotation suggestion: the site after the one the most recent injection
 * used, walking the fixed order. The point is not enforcement — the user
 * may have good reasons — but making the rotation-free choice the default,
 * because scar tissue builds silently and nobody keeps the count in their
 * head. Records without a site simply don't participate.
 */
const suggestedSite = computed<number | null>(() => {
    const last = doses.value
        .filter((d) => d.payload.route === Route.injection)
        .sort((a, b) => b.takenAt - a.takenAt)[0];
    const prev = last?.payload.extras?.[ExtraKey.injectionSite];
    if (typeof prev !== 'number') return null;
    return (prev + 1) % INJECTION_SITE_ORDER.length;
});

/** Patches currently on the skin: applies not yet terminated by a removal. */
const openPatches = computed(() => {
    const applies = doses.value
        .filter((d) => d.payload.route === Route.patchApply)
        .sort((a, b) => b.takenAt - a.takenAt);
    const removedFor = new Set(
        doses.value
            .filter((d) => d.payload.route === Route.patchRemove)
            .map((d) => String(d.payload.extras?.patchRemovalFor ?? ''))
            .filter(Boolean),
    );
    const nowH = Date.now() / 3600000;
    return applies.filter((d) => {
        const instanceId = String(d.payload.extras?.patchInstanceId ?? d.id);
        if (removedFor.has(instanceId)) return false;
        // A patch past its planned wear is already ended in the engine's
        // eyes; offering it for removal would resurrect it.
        const wearH = d.payload.extras?.[ExtraKey.patchWearH];
        if (typeof wearH === 'number' && wearH > 0 && d.payload.timeH + wearH <= nowH) return false;
        return true;
    });
});

// A removal has no dose — doseValid would lock the form forever otherwise.
const doseValid = computed(() =>
    route.value === Route.patchRemove
        ? patchRemovalFor.value !== ''
        : doseMG.value !== null && doseMG.value > 0);

// GelSite is a string enum upstream; the extras bag is numeric, so the form
// maps the user's pick onto the same index order the engine resolves.
const GEL_SITE_INDEX: Record<string, number> = { arm: 0, thigh: 1, scrotal: 2, abdomen: 3 };

function buildExtras(): DosePayload['extras'] {
    const extras: DosePayload['extras'] = {};
    if (route.value === Route.injection) {
        if (concentration.value) extras[ExtraKey.concentrationMGmL] = concentration.value;
        extras[ExtraKey.vehicle] = vehicle.value;
        if (injectionSite.value !== null) extras[ExtraKey.injectionSite] = injectionSite.value;
    } else if (route.value === Route.gel) {
        extras[ExtraKey.gelProductId] = gelProductId.value;
        if (gelArea.value) extras[ExtraKey.areaCM2] = gelArea.value;
        if (gelWashAfter.value) extras[ExtraKey.gelWashAfterH] = gelWashAfter.value;
        if (gelCoApplied.value) extras[ExtraKey.gelCoApplied] = gelCoApplied.value;
        extras[ExtraKey.gelSite] = GEL_SITE_INDEX[gelSite.value] ?? 0;
    } else if (route.value === Route.patchApply) {
        if (patchReleaseRate.value) extras[ExtraKey.releaseRateUGPerDay] = patchReleaseRate.value;
        if (patchWearH.value) extras[ExtraKey.patchWearH] = patchWearH.value;
    } else if (route.value === Route.patchRemove) {
        if (patchRemovalFor.value) extras.patchRemovalFor = patchRemovalFor.value;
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
            // A removal carries no dose and no meaningful ester — the engine
            // records-not-models it regardless. E2/doseMG 0 are the neutral
            // values, and dose input is hidden for this route.
            doseMG: route.value === Route.patchRemove ? 0 : doseMG.value as number,
            ester: route.value === Route.patchRemove ? Ester.E2 : ester.value,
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

                <!-- Ester is meaningless for a removal; offering it would
                     record noise. -->
                <UFormField v-if="route !== 'patchRemove'" :label="t('dose.ester')">
                    <USelect
                        v-model="ester"
                        :items="esterOptions.map(e => ({ value: e, label: t(`dose.esters.${e}`) }))"
                        class="w-full"
                    />
                </UFormField>

                <!-- A removal carries no dose; the input would invite a
                     meaningless number. -->
                <UFormField v-if="route !== 'patchRemove'" :label="t('dose.amount') + ' (mg)'" :hint="t('dose.amountHint')">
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
                    <!-- Rotation aid, not a PK input: the engine never reads
                         injectionSite. The default follows the suggestion so
                         the rotation-free choice is also the zero-effort one. -->
                    <UFormField :label="t('dose.injection.site')" :hint="t('dose.injection.siteHint')">
                        <USelect
                            v-model="injectionSite"
                            :items="[
                                { value: null, label: t('dose.injection.siteUnset') },
                                ...INJECTION_SITE_ORDER.map((s, i) => ({
                                    value: i,
                                    label: t(`dose.injection.sites.${s}`) + (suggestedSite === i ? ' · ' + t('dose.injection.siteSuggested') : ''),
                                })),
                            ]"
                            class="w-full"
                        />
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

                <!-- Patch removal: pick which of the still-open patches comes
                     off. An explicit removal ends the release early — the
                     engine pairs it to the apply, and it wins over the
                     planned wear duration. -->
                <template v-if="route === 'patchRemove'">
                    <UFormField :label="t('dose.patch.whichRemove')">
                        <USelect
                            v-model="patchRemovalFor"
                            :items="openPatches.map(d => ({
                                value: String(d.payload.extras?.patchInstanceId ?? d.id),
                                label: new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(d.payload.timeH * 3600000)),
                            }))"
                            :placeholder="t('dose.patch.noneOpen')"
                            class="w-full"
                        />
                    </UFormField>
                    <p v-if="openPatches.length === 0" class="text-sm text-hana-soft">{{ t('dose.patch.noneOpen') }}</p>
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
