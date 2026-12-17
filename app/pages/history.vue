<script setup lang="ts">
/**
 * The history timeline: every record the user owns, newest first, grouped by
 * local day. The grouping is display-only — the store's ordering is already
 * correct — and deletion is one tap behind a confirm, because the timeline is
 * where mistakes get noticed and the fix must not be buried.
 */
import type { DoseRecord, HanaRecord } from '../domain/records';
import { ExtraKey, INJECTION_SITE_ORDER } from '../domain/logic';

const { t, locale } = useI18n();
const { doses, labs, journals, settings, remove } = useRecords();

const tz = computed(() => settings.value.timezone);

interface TimelineRow {
    record: HanaRecord;
    kind: 'dose' | 'lab' | 'journal';
}

const rows = computed<TimelineRow[]>(() => {
    const all: TimelineRow[] = [
        ...doses.value.map((r) => ({ record: r as HanaRecord, kind: 'dose' as const })),
        ...labs.value.map((r) => ({ record: r as HanaRecord, kind: 'lab' as const })),
        ...journals.value.map((r) => ({ record: r as HanaRecord, kind: 'journal' as const })),
    ];
    return all.sort((a, b) => b.record.takenAt - a.record.takenAt);
});

interface DayGroup {
    key: string;
    label: string;
    rows: TimelineRow[];
}

const groups = computed<DayGroup[]>(() => {
    const fmt = new Intl.DateTimeFormat(locale.value, {
        timeZone: tz.value, year: 'numeric', month: 'long', day: 'numeric', weekday: 'short',
    });
    const keyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz.value, year: 'numeric', month: '2-digit', day: '2-digit' });
    const byDay = new Map<string, DayGroup>();
    for (const row of rows.value) {
        const ms = row.record.takenAt * 3600000;
        const key = keyFmt.format(new Date(ms));
        let group = byDay.get(key);
        if (!group) {
            group = { key, label: fmt.format(new Date(ms)), rows: [] };
            byDay.set(key, group);
        }
        group.rows.push(row);
    }
    return [...byDay.values()];
});

function timeOf(record: HanaRecord): string {
    return new Intl.DateTimeFormat(locale.value, {
        timeZone: tz.value, hour: '2-digit', minute: '2-digit',
    }).format(new Date(record.takenAt * 3600000));
}

function describe(row: TimelineRow): string {
    if (row.kind === 'dose') {
        const p = (row.record as DoseRecord).payload;
        let base = `${t(`dose.esters.${p.ester}`)} ${p.doseMG} mg · ${t(`dose.routes.${p.route}`)}`;
        if (p.route === 'patchRemove') {
            // A removal has no dose or ester worth showing — what happened
            // is the whole story.
            base = t(`dose.routes.${p.route}`);
        }
        const site = p.extras?.[ExtraKey.injectionSite];
        if (typeof site === 'number' && INJECTION_SITE_ORDER[site]) {
            base += ` · ${t(`dose.injection.sites.${INJECTION_SITE_ORDER[site]}`)}`;
        }
        return base;
    }
    if (row.kind === 'lab') {
        const p = row.record.payload as { concValue: number; unit: string; analyte: string };
        return `${t(`lab.analytes.${p.analyte}`)} ${p.concValue} ${p.unit}`;
    }
    const p = row.record.payload as { note: string };
    return p.note.length > 80 ? p.note.slice(0, 80) + '…' : p.note;
}

const iconFor = (kind: TimelineRow['kind']): string =>
    kind === 'dose' ? 'i-lucide-syringe' : kind === 'lab' ? 'i-lucide-flask-conical' : 'i-lucide-pen-line';

const confirmDelete = ref<string | null>(null);
const zoomedPhoto = ref<string | null>(null);

/**
 * Progressive disclosure: only the first few day-groups mount, and a
 * sentinel at the bottom extends the window as it enters view. The
 * alternative — full virtualization — is machinery for a problem this app
 * does not have: a decade of daily records is a few thousand rows, but each
 * row can carry an inline photo, and it is the photos that make unbounded
 * mounting expensive, not the text. Windowing the groups costs thirty
 * lines; virtualizing the rows costs a library.
 */
const INITIAL_GROUPS = 5;
const visibleGroupCount = ref(INITIAL_GROUPS);
const visibleGroups = computed<DayGroup[]>(() => groups.value.slice(0, visibleGroupCount.value));
const hasMoreGroups = computed(() => visibleGroupCount.value < groups.value.length);

const sentinel = ref<HTMLElement | null>(null);
let observer: IntersectionObserver | null = null;
onMounted(() => {
    observer = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) {
            visibleGroupCount.value += 10;
        }
    }, { rootMargin: '400px' });
    if (sentinel.value) observer.observe(sentinel.value);
});
watch(sentinel, (el, old) => {
    if (old) observer?.unobserve(old);
    if (el) observer?.observe(el);
});
onBeforeUnmount(() => observer?.disconnect());

/** The photo rides inside the lab payload — typed narrow here because the
    timeline row union does not carry the payload type param. */
function photoOf(row: TimelineRow): string | null {
    if (row.kind !== 'lab') return null;
    const p = row.record.payload as { photoDataUrl?: string };
    return p.photoDataUrl ?? null;
}

async function doDelete(id: string): Promise<void> {
    await remove(id);
    confirmDelete.value = null;
}
</script>

<template>
    <div class="flex flex-col gap-8">
        <h1 class="text-2xl font-semibold tracking-tight">{{ t('history.title') }}</h1>

        <p v-if="rows.length === 0" class="text-sm text-hana-soft">{{ t('history.empty') }}</p>

        <section v-for="group in visibleGroups" :key="group.key">
            <h2 class="mb-2 text-sm font-medium text-hana-soft">{{ group.label }}</h2>
            <div class="flex flex-col gap-1">
                <div
                    v-for="row in group.rows"
                    :key="row.record.id"
                    class="flex items-center gap-3 rounded-hana-card border border-hana-soft bg-hana-low px-4 py-3"
                >
                    <UIcon :name="iconFor(row.kind)" class="size-4 shrink-0 text-hana-soft" />
                    <div class="min-w-0 flex-1">
                        <p class="truncate text-sm">
                            {{ describe(row) }}
                            <!-- Provenance badge: records written through the
                                 apikey path are marked in their payload, and
                                 the mark survives sync because it is inside
                                 the ciphertext. Small and neutral — audit
                                 information, not alarm. -->
                            <UBadge
                                v-if="(row.record.payload as { source?: string }).source === 'mcp'"
                                size="sm"
                                variant="subtle"
                                color="neutral"
                                class="ml-1.5 align-middle"
                            >MCP</UBadge>
                        </p>
                        <p class="hana-num text-xs text-hana-soft">{{ timeOf(row.record) }}</p>
                        <img
                            v-if="photoOf(row)"
                            :src="photoOf(row) ?? undefined"
                            alt=""
                            class="mt-2 max-h-40 cursor-zoom-in rounded-md"
                            @click="zoomedPhoto = photoOf(row)"
                        />
                    </div>
                    <UButton
                        icon="i-lucide-trash-2"
                        size="xs"
                        variant="ghost"
                        color="neutral"
                        :aria-label="t('common.delete')"
                        @click="confirmDelete = row.record.id"
                    />
                </div>
            </div>
        </section>

        <!-- The sentinel is the load-more trigger — visible only while
             more groups exist, and observed from mount. -->
        <div v-if="hasMoreGroups" ref="sentinel" class="py-2 text-center text-xs text-hana-soft">
            …
        </div>

        <UModal :open="zoomedPhoto !== null" @update:open="(v: boolean) => !v && (zoomedPhoto = null)">
            <template #body>
                <img v-if="zoomedPhoto" :src="zoomedPhoto" alt="" class="w-full rounded-md" />
            </template>
        </UModal>

        <UModal :open="confirmDelete !== null" :title="t('common.delete')" @update:open="(v: boolean) => !v && (confirmDelete = null)">
            <template #body>
                <p class="text-sm text-hana-soft">{{ t('common.deleteConfirm') }}</p>
            </template>
            <template #footer>
                <div class="flex justify-end gap-2">
                    <UButton variant="ghost" color="neutral" @click="confirmDelete = null">{{ t('common.cancel') }}</UButton>
                    <UButton color="error" @click="confirmDelete && doDelete(confirmDelete)">{{ t('common.delete') }}</UButton>
                </div>
            </template>
        </UModal>
    </div>
</template>
