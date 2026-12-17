/**
 * The reactive records layer.
 *
 * Pages never touch the store directly: they read these refs and call these
 * actions, which write through to IndexedDB and then refresh the in-memory
 * snapshot. A single shared state object (module scope) means every page sees
 * the same data without prop drilling or refetching — the app is small enough
 * that "load everything, keep it current" is the honest design, and record
 * volumes (thousands of rows over years) are far below the memory floor.
 *
 * The snapshot is loaded lazily on first use in the browser. SSR is off, so
 * there is no hydration mismatch to defend against — but the composable still
 * guards `import.meta.client` because vitest imports modules in node.
 */

import type {
    DoseRecord, JournalRecord, LabRecord, PlanRecord, TemplateRecord,
    HanaRecord, SettingsPayload,
} from '../domain/records';
import { makeRecord, nowH, type DosePayload, type JournalPayload, type LabPayload, type PlanPayload, type TemplatePayload } from '../domain/records';
import { recordStore, syncBookkeeping } from '../utils/db';

export const DEFAULT_SETTINGS: SettingsPayload = {
    bodyWeightKG: 60,
    bodyWeightUpdatedAtH: 0,
    hrtMode: 'transfem',
    calibrationMethod: 'off',
    calibrationHistory: 'retrospective',
    timezone: typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC',
    pushEnabled: false,
};

const doses = ref<DoseRecord[]>([]);
const labs = ref<LabRecord[]>([]);
const journals = ref<JournalRecord[]>([]);
const plans = ref<PlanRecord[]>([]);
const templates = ref<TemplateRecord[]>([]);
const settings = ref<SettingsPayload>({ ...DEFAULT_SETTINGS });
const loaded = ref(false);

async function refresh(): Promise<void> {
    const all = await recordStore.all();
    doses.value = all.filter((r) => r.category === 'dose') as DoseRecord[];
    labs.value = all.filter((r) => r.category === 'lab') as LabRecord[];
    journals.value = all.filter((r) => r.category === 'journal') as JournalRecord[];
    plans.value = all.filter((r) => r.category === 'plan') as PlanRecord[];
    templates.value = all.filter((r) => r.category === 'template') as TemplateRecord[];
    const scalar = all.find((r) => r.id === 'scalar:settings');
    if (scalar) settings.value = { ...DEFAULT_SETTINGS, ...(scalar.payload as Partial<SettingsPayload>) };
}

export function useRecords() {
    if (import.meta.client && !loaded.value) {
        loaded.value = true;
        void refresh();
    }

    async function addDose(payload: DosePayload): Promise<DoseRecord> {
        const rec = makeRecord('dose', payload.timeH, payload) as DoseRecord;
        await recordStore.put(rec as HanaRecord);
        await refresh();
        return rec;
    }

    async function updateDose(rec: DoseRecord): Promise<void> {
        rec.updatedAt = Date.now();
        await recordStore.put(rec as HanaRecord);
        await refresh();
    }

    async function addLab(payload: LabPayload): Promise<LabRecord> {
        const rec = makeRecord('lab', payload.timeH, payload) as LabRecord;
        await recordStore.put(rec as HanaRecord);
        await refresh();
        return rec;
    }

    async function addJournal(payload: JournalPayload): Promise<JournalRecord> {
        const rec = makeRecord('journal', payload.timeH, payload) as JournalRecord;
        await recordStore.put(rec as HanaRecord);
        await refresh();
        return rec;
    }

    async function savePlan(payload: PlanPayload, id?: string): Promise<PlanRecord> {
        const rec = makeRecord('plan', nowH(), payload, id) as PlanRecord;
        await recordStore.put(rec as HanaRecord);
        await refresh();
        return rec;
    }

    async function saveTemplate(payload: TemplatePayload, id?: string): Promise<TemplateRecord> {
        const rec = makeRecord('template', nowH(), payload, id) as TemplateRecord;
        await recordStore.put(rec as HanaRecord);
        await refresh();
        return rec;
    }

    async function remove(id: string): Promise<void> {
        await recordStore.remove(id);
        await refresh();
    }

    async function saveSettings(patch: Partial<SettingsPayload>): Promise<void> {
        const next = { ...settings.value, ...patch };
        // The weight carries its own timestamp because calibration replays care
        // when it changed, not when anything else did.
        if (patch.bodyWeightKG !== undefined && patch.bodyWeightKG !== settings.value.bodyWeightKG) {
            next.bodyWeightUpdatedAtH = nowH();
        }
        settings.value = next;
        const rec = makeRecord('scalar', nowH(), next, 'scalar:settings');
        rec.updatedAt = Date.now();
        await recordStore.put(rec as HanaRecord);
        // Stamping the local edit is what lets pullSettings distinguish
        // "server is ahead of us" from "we are ahead of the server". Without
        // it every fresh device would adopt the server's older state over the
        // user's newer local choice.
        await syncBookkeeping.setMeta('settingsLocalEditAt', Date.now());
        // The encrypted pipe stays the sync authority; the plaintext settings
        // columns are a denormalized copy the server's own features (sharing,
        // Phase 4) can read without the key. Fire-and-forget — a missed copy
        // is refreshed by the next settings write, never by a repair pass.
        if (import.meta.client) {
            void import('./useSync').then(({ useSync }) => {
                const sync = useSync();
                if (sync.user.value) sync.pushSettings(next).catch(() => undefined);
            });
        }
    }

    /**
     * Adopt server-side settings during a sync pull. Distinct from
     * saveSettings in exactly one way: it does NOT stamp settingsLocalEditAt,
     * because applying the server's echo must not look like a local choice —
     * if it did, every device would win its own echo and settings would
     * freeze at whichever device wrote first.
     */
    async function applyRemoteSettings(patch: Partial<SettingsPayload>): Promise<void> {
        const next = { ...settings.value, ...patch };
        if (patch.bodyWeightKG !== undefined && patch.bodyWeightUpdatedAtH !== undefined) {
            next.bodyWeightUpdatedAtH = patch.bodyWeightUpdatedAtH;
        }
        settings.value = next;
        const rec = makeRecord('scalar', nowH(), next, 'scalar:settings');
        rec.updatedAt = Date.now();
        await recordStore.put(rec as HanaRecord);
    }

    return {
        doses: readonly(doses),
        labs: readonly(labs),
        journals: readonly(journals),
        plans: readonly(plans),
        applyRemoteSettings,
        templates: readonly(templates),
        settings: readonly(settings),
        loaded: readonly(loaded),
        addDose,
        updateDose,
        addLab,
        addJournal,
        savePlan,
        saveTemplate,
        remove,
        reload: refresh,
        saveSettings,
        refresh,
    };
}
