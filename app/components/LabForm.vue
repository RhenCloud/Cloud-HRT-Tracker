<script setup lang="ts">
/**
 * Lab entry — value, unit, analyte, and the monitoring-only flag. The analyte
 * is explicit from the start because an unstated analyte must never calibrate:
 * the legacy app's migration pain existed precisely because it inferred the
 * analyte from the unit.
 */
const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: []; saved: [] }>();

const { t } = useI18n();
const { addLab } = useRecords();

const value = ref<number | null>(null);
const unit = ref<'pg/ml' | 'pmol/l' | 'ng/dl'>('pg/ml');
const analyte = ref<'E2' | 'T' | 'unknown'>('E2');
const monitoringOnly = ref(false);
const photoDataUrl = ref<string | null>(null);
const when = ref<string>('');
const saving = ref(false);

const valid = computed(() => value.value !== null && value.value > 0);

watch(unit, (u) => {
    // Units imply the analyte in practice — pg/ml and pmol/l measure E2 in this
    // app's world, ng/dl measures testosterone — so the select follows the unit
    // as a default. The user can still override; what they may not do is leave
    // it unstated.
    if (u === 'ng/dl') analyte.value = 'T';
    else if (analyte.value === 'T') analyte.value = 'E2';
});

async function onPhoto(ev: Event): Promise<void> {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const { compressPhoto } = await import('../utils/photoCompress');
    photoDataUrl.value = await compressPhoto(file);
}

async function save(): Promise<void> {
    if (!valid.value || saving.value) return;
    saving.value = true;
    try {
        const timeH = when.value ? new Date(when.value).getTime() / 3600000 : Date.now() / 3600000;
        await addLab({
            timeH,
            concValue: value.value as number,
            unit: unit.value,
            analyte: analyte.value,
            ...(monitoringOnly.value ? { monitoringOnly: true } : {}),
            ...(photoDataUrl.value ? { photoDataUrl: photoDataUrl.value } : {}),
        });
        value.value = null;
        photoDataUrl.value = null;
        when.value = '';
        emit('saved');
        emit('close');
    } finally {
        saving.value = false;
    }
}
</script>

<template>
    <UModal :open="props.open" :title="t('lab.add')" @update:open="(v: boolean) => !v && emit('close')">
        <template #body>
            <div class="flex flex-col gap-4">
                <div class="grid grid-cols-2 gap-3">
                    <UFormField :label="t('lab.value')">
                        <UInput v-model.number="value" type="number" min="0" step="0.1" class="w-full" />
                    </UFormField>
                    <UFormField :label="t('lab.unit')">
                        <USelect
                            v-model="unit"
                            :items="[
                                { value: 'pg/ml', label: 'pg/mL' },
                                { value: 'pmol/l', label: 'pmol/L' },
                                { value: 'ng/dl', label: 'ng/dL' },
                            ]"
                            class="w-full"
                        />
                    </UFormField>
                </div>
                <UFormField :label="t('lab.analyte')">
                    <USelect
                        v-model="analyte"
                        :items="[
                            { value: 'E2', label: t('lab.analytes.e2') },
                            { value: 'T', label: t('lab.analytes.testosterone') },
                            { value: 'unknown', label: t('lab.analytes.unknown') },
                        ]"
                        class="w-full"
                    />
                </UFormField>
                <UFormField :label="t('dose.time')">
                    <UInput v-model="when" type="datetime-local" class="w-full" />
                </UFormField>
                <UFormField :label="t('lab.photo')">
                    <div class="space-y-2">
                        <input
                            type="file"
                            accept="image/*"
                            capture="environment"
                            class="block w-full text-sm text-hana-soft file:mr-3 file:rounded-md file:border-0 file:bg-elevated file:px-3 file:py-1.5 file:text-sm file:text-default"
                            @change="onPhoto"
                        />
                        <img v-if="photoDataUrl" :src="photoDataUrl" alt="" class="max-h-32 rounded-md" />
                    </div>
                </UFormField>
                <label class="flex items-center gap-2 text-sm text-hana-soft">
                    <USwitch v-model="monitoringOnly" />
                    {{ t('lab.monitoringOnly') }}
                </label>
            </div>
        </template>
        <template #footer>
            <div class="flex justify-end gap-2">
                <UButton variant="ghost" color="neutral" @click="emit('close')">{{ t('common.cancel') }}</UButton>
                <UButton :disabled="!valid" :loading="saving" @click="save">{{ t('common.save') }}</UButton>
            </div>
        </template>
    </UModal>
</template>
