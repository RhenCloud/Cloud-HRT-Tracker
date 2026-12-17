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
const analyte = ref<'e2' | 'testosterone' | 'unknown'>('e2');
const monitoringOnly = ref(false);
const when = ref<string>('');
const saving = ref(false);

const valid = computed(() => value.value !== null && value.value > 0);

watch(unit, (u) => {
    // Units imply the analyte in practice — pg/ml and pmol/l measure E2 in this
    // app's world, ng/dl measures testosterone — so the select follows the unit
    // as a default. The user can still override; what they may not do is leave
    // it unstated.
    if (u === 'ng/dl') analyte.value = 'testosterone';
    else if (analyte.value === 'testosterone') analyte.value = 'e2';
});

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
        });
        value.value = null;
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
                            { value: 'e2', label: t('lab.analytes.e2') },
                            { value: 'testosterone', label: t('lab.analytes.testosterone') },
                            { value: 'unknown', label: t('lab.analytes.unknown') },
                        ]"
                        class="w-full"
                    />
                </UFormField>
                <UFormField :label="t('dose.time')">
                    <UInput v-model="when" type="datetime-local" class="w-full" />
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
