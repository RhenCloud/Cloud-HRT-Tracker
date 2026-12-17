<script setup lang="ts">
/**
 * Journal entry — one piece of free text and when. The legacy app's five
 * self-rating scales and symptom checklist are deliberately gone: nothing
 * derived from them, and the checklist made people choose from someone else's
 * words before writing their own. What is left is what the log was always for.
 */
const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: []; saved: [] }>();

const { t } = useI18n();
const { addJournal } = useRecords();

const note = ref('');
const when = ref<string>('');
const saving = ref(false);

const valid = computed(() => note.value.trim().length > 0);

async function save(): Promise<void> {
    if (!valid.value || saving.value) return;
    saving.value = true;
    try {
        const timeH = when.value ? new Date(when.value).getTime() / 3600000 : Date.now() / 3600000;
        await addJournal({ timeH, note: note.value.slice(0, 2000) });
        note.value = '';
        when.value = '';
        emit('saved');
        emit('close');
    } finally {
        saving.value = false;
    }
}
</script>

<template>
    <UModal :open="props.open" :title="t('journal.add')" @update:open="(v: boolean) => !v && emit('close')">
        <template #body>
            <div class="flex flex-col gap-4">
                <UTextarea
                    v-model="note"
                    :placeholder="t('journal.placeholder')"
                    :rows="5"
                    autoresize
                    class="w-full"
                />
                <UFormField :label="t('dose.time')">
                    <UInput v-model="when" type="datetime-local" class="w-full" />
                </UFormField>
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
