/**
 * Hana Tracker — core domain types and the built-in pharmacokinetic engine.
 *
 * Ported verbatim from the legacy `logic.ts` (see legacy/ for reference), minus
 * the parts that do not belong in a pure domain module: UI advisory helpers, the
 * cloud-sync compression/encryption pair, and settings normalization for features
 * that have their own home in the rewrite. Every numerical expression is
 * byte-identical to the original — the regression fixtures in `test/pk` compare
 * this engine's output against values the legacy engine was frozen on.
 */
import {
    absorbedThenEliminated,
    patchAmount,
    sequentialChainAmount,
    e2VolumeWeightKG,
} from '../pk/kernels';
import { dayKeyIn as dayKeyInZone, isTimeZone } from '../utils/timezone';


export enum Route {
    sublingual = "sublingual",
    injection = "injection",
    patchApply = "patchApply",
    patchRemove = "patchRemove",
    gel = "gel",
    oral = "oral"
}


export enum Ester {
    E2 = "E2",
    EB = "EB",
    EV = "EV",
    EC = "EC",
    EN = "EN",
    EU = "EU",
    CPA = "CPA",
    // Transmasculine HRT (testosterone) esters
    T = "T",    // Unesterified testosterone (gel / patch base)
    TC = "TC",  // Testosterone Cypionate
    TE = "TE",  // Testosterone Enanthate
    TU = "TU",  // Testosterone Undecanoate
    // Anti-androgens that are not estrogens and are not modelled. They live in this
    // enum because a record has to name its drug somehow and "ester" is the field it
    // has; nothing outside the recorder may assume an Ester is a hormone. See
    // UNMODELLED_COMPOUNDS and docs/monitoring-reference.md for why all three are
    // recorded but never simulated.
    SPIRO = "SPIRO", // Spironolactone
    BICAL = "BICAL", // Bicalutamide
    // Progestins, a SERM, the 5α-reductase inhibitors and the GnRH analogues. The
    // dose panel offers these as records, but the PK model has no curve for them:
    // they join UNMODELLED_COMPOUNDS below. They are named here because a DoseEvent
    // has to carry *some* ester value, and "ester" is the field it has.
    P4 = "P4",       // recorded, not modelled — micronised progesterone
    MPA = "MPA",     // recorded, not modelled — medroxyprogesterone acetate
    NET = "NET",     // recorded, not modelled — norethisterone
    RALOX = "RALOX", // recorded, not modelled — raloxifene (SERM)
    FIN = "FIN",     // recorded, not modelled — finasteride
    DUT = "DUT",     // recorded, not modelled — dutasteride
    GNRH = "GNRH"    // recorded, not modelled — GnRH analogue (injection)
}


// Set of testosterone-based esters (used to route simulation into the T curve).
export const T_ESTERS: ReadonlySet<Ester> = new Set<Ester>([Ester.T, Ester.TC, Ester.TE, Ester.TU]);


// Anti-androgens — NOT estrogens and NOT testosterone. Written as a set rather than
// left as `ester === Ester.CPA` at each site, so another anti-androgen is a
// one-line change instead of a hunt. Both facts are true of all three members:
//
//   * None has an **estradiol equivalent**. A 12.5 mg CPA tablet is not 12.5 mg
//     of estradiol, and printing a molar ratio in the same slot where a real one
//     appears for EV implies the drug contributes estrogen. The sources say CPA
//     does not produce estradiol at all (docs/monitoring-reference.md).
//   * None is **simulated**. No source proposes measuring any of the three drugs'
//     plasma level, which is the direct justification for replacing a concentration
//     curve with monitoring and adherence. All get the "recorded, not modelled"
//     treatment that Route.patchRemove already gets.
export const ANTIANDROGENS: ReadonlySet<Ester> = new Set<Ester>([Ester.CPA, Ester.SPIRO, Ester.BICAL]);


// Compounds this model draws no concentration curve for. Today the same three as
// ANTIANDROGENS, but kept a separate set because they are two different claims:
// one is about the class (what the E2/T branches must not claim), the other about
// the model (who gets a curve). A future unmodelled non-antiandrogen would join
// only this one.
export const UNMODELLED_COMPOUNDS: ReadonlySet<Ester> = new Set<Ester>([
    Ester.CPA, Ester.SPIRO, Ester.BICAL,
    // The dose panel's progestins, SERM, hair-loss drugs and GnRH analogues are
    // recorded but never simulated — see the dose panel's peak-bar rule.
    Ester.P4, Ester.MPA, Ester.NET, Ester.RALOX, Ester.FIN, Ester.DUT, Ester.GNRH,
]);


export function isTestosteroneEster(e: Ester): boolean {
    return T_ESTERS.has(e);
}


/**
 * Estradiol and its esters (E2, EB, EV, EC, EN, EU).
 *
 * Defined as "neither a testosterone ester nor an anti-androgen, nor a recorded-
 * only compound" — the same test the E2 dose advisory already used — so a new
 * estrogen ester joins without a second list to keep in sync.
 */
export function isEstradiolEster(e: Ester): boolean {
    return !isTestosteroneEster(e) && !isAntiandrogen(e) && !isUnmodelledCompound(e);
}


/** True for an anti-androgen (CPA, spironolactone, bicalutamide) — the class the E2/T branches must not claim. */
export function isAntiandrogen(e: Ester): boolean {
    return ANTIANDROGENS.has(e);
}


/**
 * True for a compound this model has no curve for (all three anti-androgens today).
 * Callers use it in place of "is this an estrogen?" so a compound that is neither
 * an estrogen nor a testosterone ester cannot be mistaken for one — which is
 * exactly what would put a logged spironolactone dose into the E2 curve, or
 * leave a CPA curve on a chart that is supposed to draw none.
 */
export function isUnmodelledCompound(e: Ester): boolean {
    return UNMODELLED_COMPOUNDS.has(e);
}


// HRT mode used by the UI/storage layer. Not persisted inside DoseEvent.
export type HRTMode = 'transfem' | 'transmasc';


export enum ExtraKey {
    concentrationMGmL = "concentrationMGmL",
    areaCM2 = "areaCM2",
    releaseRateUGPerDay = "releaseRateUGPerDay",
    sublingualTheta = "sublingualTheta",
    sublingualTier = "sublingualTier",
    gelSite = "gelSite",
    // Planned wear duration (hours) for a patch application. When set, the patch
    // is treated as removed `patchWearH` hours after it is applied, so a single
    // "apply" event self-completes without a separate "remove" event. An explicit
    // patchRemove event still takes precedence.
    patchWearH = "patchWearH",
    // --- Gel detail, read only by the Transmtf engine ------------------------
    //
    // The built-in engine models gel from dose and site alone. These four record
    // what the Transmtf engine additionally needs, and they are written whichever
    // engine is selected — a record must not mean different things depending on a
    // setting that can change later. The built-in engine ignores them.
    //
    // All numbers, including the product: the catalogue's ids are numbers (presets
    // 1..5, user products from 1000), which is what keeps `extras` a numeric bag.
    /** Which gel product was applied — an id into the product catalogue below. */
    gelProductId = "gelProductId",
    /** Hours after application the site was washed, when it was. 0/absent = not washed. */
    gelWashAfterH = "gelWashAfterH",
    /** Index into `GEL_COVERAGE_OPTIONS`: how much skin the dose was spread over. */
    gelCoverage = "gelCoverage",
    /** Index into `GEL_COAPPLICATION_OPTIONS`: what else was on the skin. */
    gelCoApplied = "gelCoApplied",
    /**
     * Injection vehicle formulation:
     * 0 = oil (Depo-Estradiol, peanut/cottonseed oil, Tmax ~4d),
     * 1 = aqueous microcrystalline suspension (Cyclofem / Mesigyna, Tmax ~1.5d).
     * Currently applied to Estradiol Cypionate (EC).
     */
    vehicle = "vehicle",
    /**
     * Injection site, as an index into INJECTION_SITE_ORDER. NOT a
     * pharmacokinetic input — the engine never reads it. It exists for
     * rotation hygiene: repeated injections into the same site build scar
     * tissue that degrades absorption, so the record keeps where each dose
     * went and the UI nudges the user off their last site. Being an index,
     * the order of INJECTION_SITE_ORDER is append-only forever.
     */
    injectionSite = "injectionSite"
}

/**
 * Injection sites in the order the form offers them. Append-only: a record
 * stores the index, so reordering silently rewrites history. Covers the
 * common self-injection sites for both intramuscular (glute, thigh,
 * deltoid) and the rare subcutaneous abdomen.
 */
export const INJECTION_SITE_ORDER = [
    'gluteLeft', 'gluteRight', 'thighLeft', 'thighRight', 'deltoidLeft', 'deltoidRight', 'abdomen',
] as const


export enum VehicleType {
    oil = 0,
    aqueous = 1
}


enum GelSite {
    arm = "arm",
    thigh = "thigh",
    scrotal = "scrotal"
}


/**
 * Application sites, in the order the form offers them.
 *
 * `abdomen` is appended LAST on purpose. A record stores the site as an *index*, so
 * inserting it anywhere else would silently reinterpret every existing gel record —
 * a dose on the thigh would come back as one on the abdomen. The Transmtf engine's
 * site factors list is ordered the same way for the same reason.
 */
export const GEL_SITE_ORDER = ["arm", "thigh", "scrotal", "abdomen"] as const


/**
 * The gel products a record may name, for the form's picker.
 *
 * Presentation only — id and a name key. The kinetics for each id live with the
 * engine that uses them (`GEL_PRODUCTS` in the Transmtf engine), and the built-in
 * engine needs none of this. Keeping the catalogue here as bare ids is what lets the
 * form offer the choice without pulling the engine's chunk into the first visit.
 *
 * Ids are the engine's: presets 1..5, and user-created products from 1000. This list
 * is the presets; a custom product is named by `gel.product.custom`.
 */
export const GEL_PRODUCT_OPTIONS: readonly { id: number; nameKey: string }[] = [
    { id: 1, nameKey: 'gel.product.oestrogel' },
    { id: 2, nameKey: 'gel.product.estreva' },
    { id: 3, nameKey: 'gel.product.estrogel' },
    { id: 4, nameKey: 'gel.product.divigel' },
    { id: 5, nameKey: 'gel.product.diy' },
];


export const GEL_DEFAULT_PRODUCT_ID = 1;


/**
 * How much skin the dose was spread over. Index-stored, like the site.
 *
 * The first seven of the engine's coverage templates, in its order. Its eighth,
 * `manual` (a hand-entered area), is deliberately absent: this form has no area field
 * to fill it in, and offering a choice that cannot be given a value would be a control
 * that does nothing. The engine's resolver maps an unknown index to the product's
 * labelled area, so a record carrying no coverage behaves as it should.
 */
export const GEL_COVERAGE_OPTIONS: readonly string[] = [
    'product', 'palm1', 'palm2', 'palm3', 'thigh', 'arm', 'arms2',
];


/** Index 0 means "follow the product's labelled area" — see the engine. */
export const GEL_COVERAGE_DEFAULT_INDEX = 0;


/** What else was on the skin where the gel went. Index-stored. */
export const GEL_COAPPLICATION_OPTIONS: readonly string[] = ['none', 'sunscreen', 'moisturizer'];


export const GEL_COAPPLICATION_DEFAULT_INDEX = 0;;


export interface DoseEvent {
    timestamp_utc_ms?: number;
    recorded_tz?: string;
    medPlanId?: string;
    loggedAtUtcMs?: number;
    id: string;
    route: Route;
    timeH: number; // Hours since 1970
    doseMG: number; // Dose in mg (of the ester/compound), NOT E2-equivalent
    ester: Ester;
    extras: Partial<Record<ExtraKey, number>> & { patchInstanceId?: string; patchRemovalFor?: string };
    // Epoch ms of the last edit, stamped by the app on write. Only cloud sync
    // reads it: when two devices hold the same id with different contents, this
    // is what says which edit came second. Optional because records written
    // before sync existed (and hand-made imports) simply don't have one.
    updatedAt?: number;
}


/**
 * The subset of records a concentration chart may draw.
 *
 * A record of an unmodelled compound still exists and still belongs in the
 * timeline, the export and the counts; it contributes no curve point and no chart
 * marker. The chart is frozen and derives its series from the event list it is
 * handed, so which series exist is decided here, upstream, rather than inside it.
 */
export function modelledEvents(events: DoseEvent[]): DoseEvent[] {
    return events.filter(e => !isUnmodelledCompound(e.ester));
}


export interface SimulationResult {
    timeH: number[];
    concPGmL: number[];
    concPGmL_E2: number[];
    concPGmL_CPA: number[];
    // Transmasculine: total testosterone concentration in ng/dL
    concNGdL_T: number[];
    auc: number;
}

// --- Lab Results & Calibration ---


export interface LabResult {
    timestamp_utc_ms?: number;
    recorded_tz?: string;
    id: string;
    timeH: number;
    concValue: number; // Value in the user's unit
    // E2 units (transfem) or T units (transmasc). Kept in one field for storage simplicity.
    unit: 'pg/ml' | 'pmol/l' | 'ng/dl' | 'nmol/l';
    /**
     * Which hormone this reading measures. `unknown` (and an absent value on
     * legacy rows) means the type cannot be established reliably: the record is
     * kept, but it is excluded from every calibration fit until the user
     * confirms it. No implicit unit→analyte inference is performed.
     */
    analyte?: 'E2' | 'T' | 'unknown';
    // Epoch ms of the last edit — see DoseEvent.updatedAt.
    updatedAt?: number;
    // --- Monitoring bloods carried by the same draw -------------------------
    // Prolactin / ALT / AST / potassium are part of the lab result rather than a
    // parallel store, so they sync, export and survive a new device exactly like an
    // E2 or T reading. Optional: a draw carries any subset (or none) of them.
    prolactin?: number;
    /** The report's ULN for prolactin — the >3x rule is stated against it. */
    prolactinUln?: number;
    alt?: number;
    /** The report's ULN for ALT — the >2x rule is stated against it. */
    altUln?: number;
    ast?: number;
    potassium?: number;
    lh?: number;
    lhUln?: number;
    fsh?: number;
    fshUln?: number;
    /**
     * True when the record holds monitoring bloods only and no estradiol /
     * testosterone reading.
     *
     * `concValue` and `unit` stay required — the frozen chart and
     * `OnboardingCurve` read them unconditionally — so such a record carries a
     * neutral `0` plus an E2 unit placeholder. Every hormone reader must skip
     * these (see `isMonitoringOnlyLab`); without that guard the placeholder
     * would be plotted and calibrated as an E2 level of zero.
     */
    monitoringOnly?: boolean;
}


/** True for a record that holds monitoring bloods only — see `monitoringOnly`. */
export function isMonitoringOnlyLab(lab: LabResult): boolean {
    return lab.monitoringOnly === true;
}


export function convertToPgMl(val: number, unit: 'pg/ml' | 'pmol/l' | 'ng/dl' | 'nmol/l'): number {
    if (unit === 'pg/ml') return val;
    if (unit === 'pmol/l') return val / 3.671;
    return val; // ng/dl / nmol/l are T units, not meaningful as pg/mL — caller should filter
}


// Convert a testosterone lab value to ng/dL (transmasc native unit).
export function convertToNgDl(val: number, unit: 'pg/ml' | 'pmol/l' | 'ng/dl' | 'nmol/l'): number {
    if (unit === 'ng/dl') return val;
    if (unit === 'nmol/l') return val * 28.842; // 1 nmol/L T ≈ 28.842 ng/dL
    return val; // pg/ml / pmol/l are E2 units — not meaningful as ng/dL
}


export function isT_LabUnit(unit: LabResult['unit']): boolean {
    return unit === 'ng/dl' || unit === 'nmol/l';
}


/**
 * Analyte-aware classification.
 *
 * An explicit `E2` / `T` is trusted. `unknown` and legacy rows without the field
 * stay unknown — the unit is NOT used to guess, because a testosterone reading
 * can be mislabelled pg/ml and would otherwise silently enter an E2 fit.
 */
export function labAnalyte(r: Pick<LabResult, 'analyte'>): 'E2' | 'T' | 'unknown' {
    if (r.analyte === 'E2' || r.analyte === 'T') return r.analyte;
    return 'unknown';
}


export function isTestosteroneLab(r: Pick<LabResult, 'analyte'>): boolean {
    return labAnalyte(r) === 'T';
}


export function isEstradiolLab(r: Pick<LabResult, 'analyte'>): boolean {
    return labAnalyte(r) === 'E2';
}


export function isUnknownAnalyteLab(r: Pick<LabResult, 'analyte'>): boolean {
    return labAnalyte(r) === 'unknown';
}

// --- Dose advisory ("you've taken a lot" heads-up) ---
//
// This looks at the *doses the person actually logged*, not the modelled blood
// level. Dose is a hard fact; the concentration curve is only an estimate that can
// be wrong until it's calibrated against labs. So the warning is anchored to how
// much medication is being taken, and the UI separately nudges toward calibration.


/**
 * How lab results are used to calibrate the E2 estimate.
 *  - 'off'      : ignore labs, show the raw model.
 *  - 'average'  : amplitude-only regression — one personal scale (log-space
 *                 least-squares over all labs). Optimal single multiplier, but
 *                 cannot correct curve shape.
 *  - 'adaptive' : self-learning regression — fits a personal amplitude AND
 *                 clearance (half-life) by re-simulating over a clearance grid.
 *                 Needs ≥2 well-spaced labs to move clearance; falls back to
 *                 amplitude-only with sparse data. Bounded so it can't run away.
 */
/**
 * Personal E2 calibration estimators. The three learning methods below mirror
 * the calibration models offered by hrt.transmtf.com; they are reimplemented
 * here over the two parameters this PK engine can actually identify from labs:
 * a personal amplitude (Vd/bioavailability) and a personal clearance (half-life).
 *
 *  - 'off'       : no calibration; raw model.
 *  - 'ekf'       : Extended Kalman Filter. Processes labs in time order, keeping
 *                  a running estimate of (log-amplitude, log-clearance) with a
 *                  covariance. Permanent memory (no forgetting); a Jensen term
 *                  corrects the log→linear mean. Amplitude and clearance update
 *                  through independent innovation channels.
 *  - 'ou_kalman' : Ornstein-Uhlenbeck Kalman smoother. Models the log-correction
 *                  as a mean-reverting process; a forward filter + RTS smoother
 *                  yield a time-varying factor that decays toward the model
 *                  between labs (information is nearly gone after ~3 weeks).
 *  - 'mipd'      : Hybrid model-informed precision dosing. MAP fit of amplitude
 *                  and clearance under a population prior with a Student-t
 *                  (robust) likelihood; shrinks to population when data is
 *                  sparse and resists single outliers.
 */
export type CalibrationMethod = 'off' | 'ekf' | 'ou_kalman' | 'mipd';


export const CALIBRATION_METHODS: readonly CalibrationMethod[] = ['off', 'ekf', 'ou_kalman', 'mipd'];


/**
 * How newly-added labs are allowed to act on the historical curve.
 *  - 'forward'       : causal filtering — each point in time only uses labs up
 *                      to that moment, so past estimates are never rewritten.
 *  - 'retrospective' : smoothing — all labs (and the final personal fit) are
 *                      used to re-estimate the whole history. More accurate in
 *                      hindsight; a new lab can revise older estimates.
 */
export type CalibrationHistoryMode = 'forward' | 'retrospective';


export const CALIBRATION_HISTORY_MODES: readonly CalibrationHistoryMode[] = ['forward', 'retrospective'];


/** Map legacy stored method ids onto the current estimator set. */
export function normalizeCalibrationMethod(raw: string | null | undefined): CalibrationMethod {
    if (raw === 'off' || raw === 'ekf' || raw === 'ou_kalman' || raw === 'mipd') return raw;
    if (raw === 'average') return 'mipd';      // amplitude-only LS → MAP with prior
    if (raw === 'adaptive') return 'ekf';      // amplitude + clearance fit → EKF
    return 'mipd';
}


/**
 * Which pharmacokinetic engine computes the curve.
 *
 *  - `builtin`  : the long-standing model in this file. The default.
 *  - `transmtf` : the Transmtf engine (`src/pk/`), added as an alternative. It models
 *                 estradiol esters and the anti-androgens only — no testosterone — so
 *                 a transmasc account stays on `builtin` whichever value is stored.
 *                 See `src/engine/registry.ts` for that rule and for the lazy load.
 *
 * A union with two real members, both meaningful: this is a choice, not a single
 * valid value. Kept here rather than in the registry because a stored or synced
 * preference has to be normalised before it can be trusted, and every other such
 * normaliser lives in this file.
 */
export type PkEngineId = 'builtin' | 'transmtf';


export const PK_ENGINES: readonly PkEngineId[] = ['builtin', 'transmtf'];


export const DEFAULT_PK_ENGINE: PkEngineId = 'builtin';


/**
 * Coerce a stored or synced engine id.
 *
 * Positive match, like `normalizeOcrModelTier`: anything unrecognised — including a
 * value a future build adds and this one does not know — becomes the default rather
 * than being trusted into the engine selection.
 */
export function normalizePkEngine(raw: string | null | undefined): PkEngineId {
    return raw === 'transmtf' ? 'transmtf' : DEFAULT_PK_ENGINE;
}


/** A single measured-vs-model comparison derived from one E2 lab result. */
export interface CalibrationPoint {
    id: string;
    timeH: number;
    obs: number;   // measured E2, converted to pg/mL
    pred: number;  // raw model-predicted E2 at the lab time (pg/mL)
    ratio: number; // obs / pred (how far the body runs above/below the model)
}


const clampRatio = (r: number) => Math.max(0.01, Math.min(100, r));


/**
 * Compare each E2 lab result against the raw model prediction at the same time.
 * Returned points power both the calibration factor and the per-lab UI insight.
 * Testosterone-unit labs and points where the model predicts ~0 are excluded
 * (a near-zero prediction means the lab doesn't correspond to the simulated PK
 * state — e.g. a baseline draw before any dose — and would yield an absurd ratio).
 */
export function computeCalibrationPoints(sim: SimulationResult | null, results: LabResult[]): CalibrationPoint[] {
    if (!sim || !results.length) return [];

    const getNearestConc_E2 = (timeH: number): number | null => {
        if (!sim.timeH.length) return null;
        let low = 0;
        let high = sim.timeH.length - 1;
        // SAFETY: the binary search keeps low/high/mid strictly inside the grid;
        // the empty-grid case returned above. Assertions restate the invariant.
        while (high - low > 1) {
            const mid = Math.floor((low + high) / 2);
            if (sim.timeH[mid] === timeH) return sim.concPGmL_E2[mid]!;
            if (sim.timeH[mid]! < timeH) low = mid;
            else high = mid;
        }
        const idx = Math.abs(sim.timeH[high]! - timeH) < Math.abs(sim.timeH[low]! - timeH) ? high : low;
        return sim.concPGmL_E2[idx]!;
    };

    return results
        // A monitoring-only record's placeholder 0 would otherwise be converted to
        // an "E2 of 0" and produce a NaN ratio.
        .filter(r => !isMonitoringOnlyLab(r) && isEstradiolLab(r))
        .map(r => {
            const obs = convertToPgMl(r.concValue, r.unit);
            let pred = interpolateConcentration_E2(sim, r.timeH);
            if (pred === null || Number.isNaN(pred)) pred = getNearestConc_E2(r.timeH);
            if (pred === null || pred < 1 || obs <= 0) return null;
            return { id: r.id, timeH: r.timeH, obs, pred, ratio: obs / pred };
        })
        .filter((p): p is CalibrationPoint => !!p)
        .sort((a, b) => a.timeH - b.timeH);
}


/** Geometric mean of the (clamped) lab ratios — the natural average for a multiplicative correction. */
export function geometricMeanRatio(points: CalibrationPoint[]): number {
    if (!points.length) return 1;
    const sumLog = points.reduce((s, p) => s + Math.log(clampRatio(p.ratio)), 0);
    return Math.exp(sumLog / points.length);
}


/** Typical residual of a log-space fit, expressed as a ± percentage (null if undefined). */
function logRmsePct(sse: number, n: number): number | null {
    if (n < 2) return null;
    const rmse = Math.sqrt(sse / n);
    return (Math.exp(rmse) - 1) * 100;
}


/** Outcome of fitting the personal E2 calibration to the user's labs. */
export interface CalibrationResult {
    method: CalibrationMethod;
    /**
     * Scale function r(t). With no additive term: calibrated = model × factorFn.
     * When `offsetFn` is present: calibrated = model × factorFn + offsetFn.
     */
    factorFn: (timeH: number) => number;
    /**
     * Optional additive term in pg/mL (the endogenous baseline). A multiplier
     * alone cannot represent a non-zero concentration before the first dose or
     * at a near-zero trough, so engines that estimate a baseline return it here
     * instead of folding it into `factorFn`.
     */
    offsetFn?: (timeH: number) => number;
    /** Personal amplitude multiplier (bioavailability/Vd correction). */
    scale: number;
    /** Personal clearance multiplier (1 = unchanged; >1 = faster clearance). */
    kMul: number;
    /** Change in elimination half-life vs the model, as a signed percentage. */
    halfLifeDeltaPct: number;
    /** Number of E2 labs used in the fit (post-dose observations). */
    n: number;
    /**
     * Pre-dose labs used only to estimate the additive baseline. They are not
     * part of `n`; the UI reports the two counts separately.
     */
    nBaseline?: number;
    /**
     * Non-monitoring labs whose analyte is `unknown` (or absent on a legacy row).
     * They are deliberately excluded from the fit; the UI asks the user to
     * confirm them instead of guessing from the unit.
     */
    nUnknown?: number;
    /**
     * Estimated background E2 in pg/mL from trusted pre-dose draws (median).
     * `0` when there are none. This is NOT assumed to be a stable long-term
     * endogenous baseline: it may include residual from earlier, unrecorded doses.
     */
    baselinePGmL?: number;
    /**
     * True when a background estimate exists but no post-dose calibration point
     * does. The curve carries the baseline; PK parameters were NOT fitted.
     */
    baselineOnly?: boolean;
    /** Typical fit error as ±% (log-space RMSE), or null when not estimable (<2 labs / off). */
    fitErrPct: number | null;
    /** Per-lab measured-vs-model comparison points. */
    points: CalibrationPoint[];
}


// Clearance search bounds for the personal-clearance fit: personal clearance
// stays within 2× of the model in either direction (half-life within [0.5×, 2×]).
const KMUL_MIN = 0.5;


const KMUL_MAX = 2.0;


const KMUL_STEPS = 21;


// Log-space measurement noise of a single E2 lab (assay + draw-timing scatter),
// as a fractional SD (~13%).
const CAL_MEAS_SD = 0.13;


// Population priors (log-space SD) for the personal parameters. Amplitude varies
// a lot between people; clearance less so, and is only identifiable from several
// well-spaced labs.
const CAL_PRIOR_SD_AMP = 0.50; // ≈ ±65% amplitude


const CAL_PRIOR_SD_K = 0.35;   // ≈ ±42% clearance


// Minimum labs before personal *clearance* (curve shape) is allowed to move.
const MIN_LABS_FOR_CLEARANCE = 3;


// OU mean-reversion timescale for the dynamic (OU-Kalman) correction.
const OU_TAU_H = 336;          // ~2 weeks; ≈63% of info decays per τ


const OU_STAT_SD = 0.5;        // stationary SD of the log-correction


const CAL_STUDENT_NU = 4;      // Student-t dof for the robust MIPD likelihood


const clampLogFactor = (x: number) => Math.max(-4.6, Math.min(4.6, x)); // exp ∈ [0.01, 100]


const clampFactor = (x: number) => Math.max(0.01, Math.min(100, x));


/**
 * Precomputed personal-clearance response. For a grid of clearance multipliers we
 * re-simulate the PK once and record, per lab, the model-predicted log E2. The
 * estimators then evaluate log-pred(amplitude a, log-clearance k) ≈ a + g_i(k),
 * with g_i interpolated across the grid — so fitting needs no further simulation.
 */
interface ClearanceField {
    logK: number[];                       // grid knots (ascending), log clearance-mult
    sims: (SimulationResult | null)[];    // sim per knot (baseline reused at k≈0)
    gLog: number[][];                     // gLog[knot][lab] = log model E2 at lab time
    baselineSim: SimulationResult;
}


function buildClearanceField(
    baselineSim: SimulationResult,
    events: DoseEvent[],
    bodyWeightKG: number,
    labTimes: number[],
): ClearanceField {
    const baseParams = getActivePKParams();
    const logKmin = Math.log(KMUL_MIN);
    const logKmax = Math.log(KMUL_MAX);
    const logK: number[] = [];
    const sims: (SimulationResult | null)[] = [];
    const gLog: number[][] = [];

    for (let j = 0; j < KMUL_STEPS; j++) {
        const lk = logKmin + (logKmax - logKmin) * (j / (KMUL_STEPS - 1));
        const kMul = Math.exp(lk);
        const atUnity = Math.abs(kMul - 1) < 1e-3;
        const sim = atUnity
            ? baselineSim
            : runSimulationWithParams(events, bodyWeightKG, {
                ...baseParams,
                e2_kClear: baseParams.e2_kClear * kMul,
                e2_kClearInj: baseParams.e2_kClearInj * kMul,
            });
        logK.push(lk);
        sims.push(sim);
        const row: number[] = [];
        for (const t of labTimes) {
            let c = sim ? interpolateConcentration_E2(sim, t) : null;
            if (c === null || Number.isNaN(c) || c < 1e-6) {
                const b = interpolateConcentration_E2(baselineSim, t);
                c = (b === null || b < 1e-6) ? 1e-6 : b; // fall back to baseline shape
            }
            row.push(Math.log(c));
        }
        gLog.push(row);
    }
    return { logK, sims, gLog, baselineSim };
}


/** Model log-E2 at lab i for log-clearance k (linear interpolation across grid). */
function fieldG(field: ClearanceField, i: number, k: number): number {
    // SAFETY: the grid is non-empty by construction (buildClearanceField seeds it
    // with the baseline sim), and the branch conditions plus the while loop pin
    // `j` inside [1, n-1], so every index below is in range.
    const { logK, gLog } = field;
    const n = logK.length;
    if (k <= logK[0]!) return gLog[0]![i]!;
    if (k >= logK[n - 1]!) return gLog[n - 1]![i]!;
    let j = 1;
    while (j < n && logK[j]! < k) j++;
    const t = (k - logK[j - 1]!) / (logK[j]! - logK[j - 1]!);
    return gLog[j - 1]![i]! * (1 - t) + gLog[j]![i]! * t;
}


/** dg_i/dk via local grid slope (Jacobian of the clearance channel). */
function fieldGSlope(field: ClearanceField, i: number, k: number): number {
    // SAFETY: `j` is clamped into [1, n-1] by the branches above.
    const { logK, gLog } = field;
    const n = logK.length;
    let j = 1;
    if (k >= logK[n - 1]!) j = n - 1;
    else if (k > logK[0]!) { while (j < n - 1 && logK[j]! < k) j++; }
    return (gLog[j]![i]! - gLog[j - 1]![i]!) / (logK[j]! - logK[j - 1]!);
}


/** Nearest grid sim for a continuous log-clearance (used to build factor curves). */
function fieldSimFor(field: ClearanceField, k: number): SimulationResult {
    const { logK, sims, baselineSim } = field;
    const n = logK.length;
    // SAFETY: non-empty grid by construction — see fieldG.
    const lo = logK[0]!, hi = logK[n - 1]!;
    const frac = (Math.max(lo, Math.min(hi, k)) - lo) / (hi - lo);
    return sims[Math.round(frac * (n - 1))] ?? baselineSim;
}


/** Constant-parameter factor: calibrated = model · scale · (curve_k / baseline). */
function constantFactor(field: ClearanceField, a: number, k: number): (timeH: number) => number {
    const scale = Math.exp(a);
    const calSim = fieldSimFor(field, k);
    const sameAsBaseline = calSim === field.baselineSim;
    return (timeH: number) => {
        const b = interpolateConcentration_E2(field.baselineSim, timeH);
        if (b === null || b < 1 || sameAsBaseline) return clampFactor(scale);
        const c = interpolateConcentration_E2(calSim, timeH);
        if (c === null || Number.isNaN(c)) return clampFactor(scale);
        return clampFactor((scale * c) / b);
    };
}


/**
 * Piecewise factor for forward (causal) mode: the segment after lab i uses only
 * the parameters learned from labs up to i; before the first lab there is no
 * calibration. Past estimates therefore never change when a later lab is added.
 */
function piecewiseFactor(
    field: ClearanceField,
    labTimes: number[],
    params: { a: number; k: number }[],
): (timeH: number) => number {
    const segFns = params.map(p => constantFactor(field, p.a, p.k));
    return (timeH: number) => {
        // SAFETY: segFns is one entry per lab time and idx is bounded by the scan.
        if (!labTimes.length || timeH < labTimes[0]!) return 1;
        let idx = 0;
        for (let i = 0; i < labTimes.length; i++) {
            if (labTimes[i]! <= timeH) idx = i; else break;
        }
        return segFns[idx]!(timeH);
    };
}


interface EstimatorOut {
    factorFn: (timeH: number) => number;
    scale: number;
    kMul: number;
    halfLifeDeltaPct: number;
    fitErrPct: number | null;
}


function sseAt(field: ClearanceField, logObs: number[], a: number, k: number): number {
    let s = 0;
    for (let i = 0; i < logObs.length; i++) {
        // SAFETY: i is loop-bounded by logObs.length.
        const r = logObs[i]! - (a + fieldG(field, i, k));
        s += r * r;
    }
    return s;
}


/**
 * Extended Kalman Filter over state [log-amplitude, log-clearance], processing
 * labs chronologically. Near-zero process noise = permanent memory. Returns the
 * running per-lab snapshots (for forward mode) and the final state + amplitude
 * variance (for the Jensen log→linear mean correction).
 */
function ekfFit(field: ClearanceField, logObs: number[], allowClearance: boolean) {
    let x0 = 0, x1 = 0;                                   // [a, k]
    let p00 = CAL_PRIOR_SD_AMP ** 2;
    let p11 = allowClearance ? CAL_PRIOR_SD_K ** 2 : 1e-8;
    let p01 = 0, p10 = 0;
    const R = CAL_MEAS_SD ** 2;
    const q00 = Math.log(1.01) ** 2;                     // tiny amplitude drift
    const q11 = allowClearance ? Math.log(1.005) ** 2 : 0;
    const snapshots: { a: number; k: number; paa: number }[] = [];

    for (let i = 0; i < logObs.length; i++) {
        p00 += q00; p11 += q11;                          // predict (random walk)
        const H0 = 1;
        const H1 = allowClearance ? fieldGSlope(field, i, x1) : 0;
        // SAFETY: i is loop-bounded by logObs.length.
        const innov = logObs[i]! - (x0 + fieldG(field, i, x1));
        const ph0 = p00 * H0 + p01 * H1;                 // P·Hᵀ
        const ph1 = p10 * H0 + p11 * H1;
        const S = H0 * ph0 + H1 * ph1 + R;
        const kg0 = ph0 / S, kg1 = ph1 / S;              // Kalman gain
        x0 += kg0 * innov;
        x1 = clampLogFactor(x1 + kg1 * innov);
        // P ← (I − K·H)·P
        const a00 = 1 - kg0 * H0, a01 = -kg0 * H1, a10 = -kg1 * H0, a11 = 1 - kg1 * H1;
        const np00 = a00 * p00 + a01 * p10, np01 = a00 * p01 + a01 * p11;
        const np10 = a10 * p00 + a11 * p10, np11 = a10 * p01 + a11 * p11;
        p00 = np00; p01 = np01; p10 = np10; p11 = np11;
        snapshots.push({ a: x0, k: x1, paa: p00 });
    }
    return { snapshots, aFinal: x0, kFinal: x1, paaFinal: p00 };
}


/**
 * Hybrid model-informed MAP fit of [log-amplitude, log-clearance] under a Gaussian
 * population prior with a Student-t (robust) likelihood, by iteratively reweighted
 * Gauss-Newton. Uses the first `count` labs. Shrinks to the population mean (0,0)
 * when labs are scarce and downweights single outliers.
 */
function mipdFit(field: ClearanceField, logObs: number[], count: number, allowClearance: boolean) {
    let a = 0, k = 0;
    const sigma = CAL_MEAS_SD, nu = CAL_STUDENT_NU;
    const precA = 1 / CAL_PRIOR_SD_AMP ** 2;
    const precK = allowClearance ? 1 / CAL_PRIOR_SD_K ** 2 : 1e8;
    let A00 = precA, A01 = 0, A11 = precK, det = 1;

    for (let iter = 0; iter < 16; iter++) {
        A00 = precA; A01 = 0; A11 = precK;
        let b0 = -precA * a, b1 = -precK * k;            // prior pulls toward (0,0)
        for (let i = 0; i < count; i++) {
            // SAFETY: i is loop-bounded by count, which the caller caps at logObs.length.
            const r = logObs[i]! - (a + fieldG(field, i, k));
            const u = r / sigma;
            const w = (nu + 1) / (nu + u * u) / (sigma * sigma); // Student-t IRLS weight
            const J1 = allowClearance ? fieldGSlope(field, i, k) : 0;
            A00 += w; A01 += w * J1; A11 += w * J1 * J1;
            b0 += w * r; b1 += w * J1 * r;
        }
        det = A00 * A11 - A01 * A01;
        if (Math.abs(det) < 1e-12) break;
        const d0 = (A11 * b0 - A01 * b1) / det;
        const d1 = (A00 * b1 - A01 * b0) / det;
        a += d0;
        k = clampLogFactor(k + d1);
        if (Math.abs(d0) + Math.abs(d1) < 1e-5) break;
    }
    const paa = Math.abs(det) > 1e-12 ? A11 / det : CAL_PRIOR_SD_AMP ** 2; // marginal var(a)
    return { a, k, paa };
}


/**
 * Ornstein-Uhlenbeck Kalman calibration: the log-correction z(t) is a mean-
 * reverting process, fit by a forward Kalman filter + RTS smoother over the labs.
 * Produces a time-varying factor that relaxes back to the model between/after
 * labs. Forward mode uses the causal filter; retrospective uses the smoother.
 */
function ouCalibrate(points: CalibrationPoint[], historyMode: CalibrationHistoryMode): EstimatorOut {
    const n = points.length;
    const labTimes = points.map(p => p.timeH);
    const m = points.map(p => Math.log(p.obs) - Math.log(p.pred)); // observed log-correction
    const theta = 1 / OU_TAU_H;
    const Pstat = OU_STAT_SD ** 2;
    const R = CAL_MEAS_SD ** 2;

    // SAFETY: every array in this filter is length n and every index is the loop
    // counter or counter±1 inside its own bounds — the invariant restated below.
    const zf: number[] = new Array(n), Pf: number[] = new Array(n);
    const zPred: number[] = new Array(n), Ppred: number[] = new Array(n);
    for (let i = 0; i < n; i++) {
        if (i === 0) { zPred[i] = 0; Ppred[i] = Pstat; }
        else {
            const phi = Math.exp(-theta * (labTimes[i]! - labTimes[i - 1]!));
            zPred[i] = phi * zf[i - 1]!;
            Ppred[i] = phi * phi * Pf[i - 1]! + Pstat * (1 - phi * phi);
        }
        const S = Ppred[i]! + R;
        const kg = Ppred[i]! / S;
        zf[i] = zPred[i]! + kg * (m[i]! - zPred[i]!);
        Pf[i] = (1 - kg) * Ppred[i]!;
    }
    const zs = zf.slice(), Ps = Pf.slice();
    // SAFETY: same length-n invariant as the forward pass above.
    for (let i = n - 2; i >= 0; i--) {
        const phi = Math.exp(-theta * (labTimes[i + 1]! - labTimes[i]!));
        const C = Pf[i]! * phi / Ppred[i + 1]!;
        zs[i] = zf[i]! + C * (zs[i + 1]! - zPred[i + 1]!);
        Ps[i] = Pf[i]! + C * C * (Ps[i + 1]! - Ppred[i + 1]!);
    }

    const forward = historyMode === 'forward';
    const factorFn = (t: number): number => {
        let z: number;
        // SAFETY: j is a lab index proven in-range by the scan before use, and the
        // endpoint branches only run for non-empty arrays (the estimator is
        // unreachable with zero points).
        if (forward) {
            let j = -1;
            for (let i = 0; i < n; i++) { if (labTimes[i]! <= t) j = i; else break; }
            z = j < 0 ? 0 : Math.exp(-theta * (t - labTimes[j]!)) * zf[j]!;
        } else if (t <= labTimes[0]!) {
            z = Math.exp(-theta * (labTimes[0]! - t)) * zs[0]!;
        } else if (t >= labTimes[n - 1]!) {
            z = Math.exp(-theta * (t - labTimes[n - 1]!)) * zs[n - 1]!;
        } else {
            let j = 0;
            for (let i = 0; i < n - 1; i++) { if (labTimes[i]! <= t) j = i; else break; }
            const D = labTimes[j + 1]! - labTimes[j]!, s = t - labTimes[j]!;
            const sh = Math.sinh(theta * D);
            if (Number.isFinite(sh) && sh !== 0) {
                z = (Math.sinh(theta * (D - s)) * zs[j]! + Math.sinh(theta * s) * zs[j + 1]!) / sh;
            } else {
                // |theta*D| beyond the sinh overflow point (~709.8): the two labs are
                // decades apart and the bridge degenerates to the nearer endpoint's decay.
                z = Math.exp(-theta * Math.min(Math.abs(t - labTimes[j]!), Math.abs(labTimes[j + 1]! - t))) *
                    (t - labTimes[j]! <= labTimes[j + 1]! - t ? zs[j]! : zs[j + 1]!);
            }
        }
        return clampFactor(Math.exp(z));
    };

    const zUse = forward ? zf : zs;
    let sse = 0;
    // SAFETY: m and zUse are both length n; i is loop-bounded.
    for (let i = 0; i < n; i++) { const r = m[i]! - zUse[i]!; sse += r * r; }
    // SAFETY: the estimator is unreachable with zero points, so index n-1 exists.
    const zRep = zUse[n - 1]!;
    return {
        factorFn,
        scale: clampFactor(Math.exp(zRep)),
        kMul: 1,
        halfLifeDeltaPct: 0,
        fitErrPct: logRmsePct(sse, n),
    };
}


/**
 * Fit the personal E2 calibration to lab results.
 *
 * `method` selects the estimator (off / EKF / OU-Kalman / Hybrid-MIPD — the
 * learning models mirror those on hrt.transmtf.com). `historyMode` selects how
 * the result is applied across time: 'forward' is causal (past is never
 * rewritten); 'retrospective' uses all labs to re-estimate the whole history.
 *
 * Lab results measure E2 only, so this never affects CPA/T. The returned factorFn
 * is the time-varying multiplier on the baseline E2 curve, so all downstream
 * consumers keep working unchanged.
 */
/** Median of a non-empty numeric list; even counts average the middle pair. */
function medianNumber(values: readonly number[]): number {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    // SAFETY: mid and mid-1 are valid for any non-empty sorted list, which the
    // length check above establishes.
    return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}


interface BaselineSample { timeH: number; value: number }


/**
 * Trusted pre-dose E2 draws.
 *
 * Trusted means: explicit E2 analyte, not monitoring-only, a finite positive
 * value, and NO recorded estrogen dose at or before the draw. The last condition
 * is what keeps a post-dose trough out of the background estimate. It does NOT
 * prove the value is a stable endogenous baseline — unrecorded earlier dosing
 * can still be present, which is why the UI labels this "estimated background
 * E2" rather than "baseline".
 */
function trustedBaselineSamples(results: LabResult[], events: DoseEvent[]): BaselineSample[] {
    return results
        .filter(r => !isMonitoringOnlyLab(r) && isEstradiolLab(r)
            && Number.isFinite(r.concValue) && r.concValue > 0)
        .filter(r => !events.some(ev =>
            ev.route !== Route.patchRemove
            && isEstradiolEster(ev.ester)
            && ev.timeH <= r.timeH))
        .map(r => ({ timeH: r.timeH, value: convertToPgMl(r.concValue, r.unit) }))
        .sort((a, b) => a.timeH - b.timeH);
}


/** Median of the draws known at `timeH`; 0 before the first one. */
function baselineValueAt(samples: readonly BaselineSample[], timeH: number): number {
    const known = samples.filter(s => s.timeH <= timeH).map(s => s.value);
    return known.length ? medianNumber(known) : 0;
}


/**
 * Background-E2 function. Retrospective is the final median everywhere; forward
 * is a causal step function that only uses draws at or before `timeH`.
 */
function baselineFnFor(
    samples: readonly BaselineSample[],
    historyMode: CalibrationHistoryMode,
): (timeH: number) => number {
    if (samples.length === 0) return () => 0;
    const final = medianNumber(samples.map(s => s.value));
    return historyMode === 'forward'
        ? (timeH: number) => baselineValueAt(samples, timeH)
        : () => final;
}


export function computeCalibration(
    baselineSim: SimulationResult | null,
    events: DoseEvent[],
    bodyWeightKG: number,
    results: LabResult[],
    method: CalibrationMethod = 'mipd',
    historyMode: CalibrationHistoryMode = 'retrospective',
): CalibrationResult {
    const points = computeCalibrationPoints(baselineSim, results);
    const nUnknown = results.filter(r => !isMonitoringOnlyLab(r) && isUnknownAnalyteLab(r)).length;
    // Only trusted pre-dose draws can set the background. All of them precede
    // the first recorded estrogen dose, so using their median for the post-dose
    // fit is causally safe even in forward mode.
    const baselineSamples = trustedBaselineSamples(results, events);
    const baselineValue = baselineSamples.length
        ? medianNumber(baselineSamples.map(s => s.value))
        : 0;
    const nBaseline = baselineSamples.length;
    const offsetFn = baselineFnFor(baselineSamples, historyMode);
    const shared = {
        method,
        n: points.length,
        nUnknown,
        nBaseline,
        baselinePGmL: baselineValue,
        fitErrPct: null as number | null,
        points,
    };

    if (method === 'off' || !baselineSim) {
        // Calibration disabled (or no curve to calibrate): report no background
        // either, so the UI cannot show a value the curve is not applying.
        return {
            ...shared, baselinePGmL: 0, nBaseline: 0, baselineOnly: false,
            factorFn: () => 1, offsetFn: () => 0, scale: 1, kMul: 1, halfLifeDeltaPct: 0,
        };
    }
    if (points.length === 0) {
        // A background can be estimated from pre-dose draws alone; that is not a
        // PK fit, so the result says so explicitly (baselineOnly).
        return { ...shared, factorFn: () => 1, offsetFn, baselineOnly: baselineValue > 0, scale: 1, kMul: 1, halfLifeDeltaPct: 0 };
    }

    const n = points.length;
    // Fit drug-derived E2 only. The background is added back exactly once in the
    // output via offsetFn; leaving it in the observations would let the fit
    // absorb it into amplitude/clearance and then double-count it.
    const fitObs = points.map(p => Math.max(p.obs - baselineValue, 1e-6));
    const logObs = fitObs.map(v => Math.log(v));
    const labTimes = points.map(p => p.timeH);

    // OU-Kalman models a time-varying amplitude correction; no clearance grid needed.
    if (method === 'ou_kalman') {
        // SAFETY: fitObs is built one entry per point just above, so i is in range.
        const fitPoints = points.map((p, i) => ({ ...p, obs: fitObs[i]! }));
        const out = ouCalibrate(fitPoints, historyMode);
        return {
            method, ...out, n, nUnknown, nBaseline,
            baselinePGmL: baselineValue, baselineOnly: false, offsetFn, points,
        };
    }

    // EKF and MIPD identify amplitude + clearance; both share the clearance field.
    const allowClearance = n >= MIN_LABS_FOR_CLEARANCE;
    const field = buildClearanceField(baselineSim, events, bodyWeightKG, labTimes);

    let factorFn: (timeH: number) => number;
    let aRep: number, kRep: number;

    if (method === 'ekf') {
        const fit = ekfFit(field, logObs, allowClearance);
        if (historyMode === 'forward' && allowClearance) {
            // Future labs must not enable clearance learning in earlier snapshots.
            for (let i = 0; i < MIN_LABS_FOR_CLEARANCE - 1; i++) {
                const prefix = ekfFit(field, logObs.slice(0, i + 1), false);
                // SAFETY: the prefix fit over i+1 labs produces exactly i+1 snapshots,
                // so index i always exists.
                fit.snapshots[i] = prefix.snapshots[i]!;
            }
        }
        aRep = fit.aFinal + 0.5 * fit.paaFinal;          // Jensen log→linear mean correction
        kRep = fit.kFinal;
        factorFn = historyMode === 'forward'
            ? piecewiseFactor(field, labTimes, fit.snapshots.map(s => ({ a: s.a + 0.5 * s.paa, k: s.k })))
            : constantFactor(field, aRep, kRep);
    } else {
        // Hybrid-MIPD
        if (historyMode === 'forward') {
            const params: { a: number; k: number }[] = [];
            for (let i = 0; i < n; i++) {
                const f = mipdFit(field, logObs, i + 1, i + 1 >= MIN_LABS_FOR_CLEARANCE);
                params.push({ a: f.a, k: f.k });
            }
            factorFn = piecewiseFactor(field, labTimes, params);
            // SAFETY: the loop above pushed exactly n entries and n ≥ 1 here.
            aRep = params[n - 1]!.a; kRep = params[n - 1]!.k;
        } else {
            const f = mipdFit(field, logObs, n, allowClearance);
            aRep = f.a; kRep = f.k;
            factorFn = constantFactor(field, aRep, kRep);
        }
    }

    const kMul = Math.exp(kRep);
    return {
        method,
        factorFn,
        offsetFn,
        scale: clampFactor(Math.exp(aRep)),
        kMul,
        halfLifeDeltaPct: (1 / kMul - 1) * 100, // half-life ∝ 1/clearance
        n,
        nUnknown,
        nBaseline,
        baselinePGmL: baselineValue,
        baselineOnly: false,
        fitErrPct: logRmsePct(sseAt(field, logObs, aRep, kRep), n),
        points,
    };
}

// --- Compression Utilities ---


const CorePK = {
    vdPerKG: 2.0, // L/kg for E2
    kClear: 0.41,
    kClearInjection: 0.041,
    depotK1Corr: 1.0
};


const EsterInfo: Partial<Record<Ester, { name: string; mw: number }>> = {
    [Ester.E2]: { name: "Estradiol", mw: 272.38 },
    [Ester.EB]: { name: "Estradiol Benzoate", mw: 376.50 },
    [Ester.EV]: { name: "Estradiol Valerate", mw: 356.50 },
    [Ester.EC]: { name: "Estradiol Cypionate", mw: 396.58 },
    [Ester.EN]: { name: "Estradiol Enanthate", mw: 384.56 },
    [Ester.EU]: { name: "Estradiol Undecylate", mw: 440.66 },
    // CPA and spironolactone keep an entry so the record-level lookup stays total,
    // but getToE2Factor refuses every unmodelled compound before looking here: no
    // ratio converts any of them to estradiol. Their molecular weights are genuine
    // (CPA C24H32O4S, 416.94 g/mol; spironolactone C24H32O4S, 416.57 g/mol) and
    // neither is used for a conversion. Bicalutamide has no entry on purpose: no
    // source in docs/monitoring-reference.md states a molecular weight, and the
    // guard above means nothing ever reads it.
    [Ester.CPA]: { name: "Cyproterone Acetate", mw: 416.94 },
    [Ester.SPIRO]: { name: "Spironolactone", mw: 416.57 },
    // Testosterone esters (MW = parent + ester group)
    [Ester.T]:  { name: "Testosterone",           mw: 288.42 },
    [Ester.TC]: { name: "Testosterone Cypionate", mw: 412.60 },
    [Ester.TE]: { name: "Testosterone Enanthate", mw: 400.59 },
    [Ester.TU]: { name: "Testosterone Undecanoate", mw: 456.70 }
};


/**
 * mg of the named compound → mg of estradiol equivalent (or, for a testosterone
 * ester, mg of free testosterone).
 *
 * Returns 0 for every unmodelled compound, CPA included. That zero is load-bearing
 * rather than a placeholder: there is no ratio that converts an anti-androgen to
 * estradiol, and because this factor multiplies straight into the E2 curve, any
 * non-zero answer would be a fabricated number *in the chart*. It also used to be
 * printed as "E2 eq" beside a CPA record, which reads as a claim that the dose
 * contributes estrogen — the sources say CPA does not produce estradiol. The guard
 * sits here, at the one conversion every caller shares, rather than at each call
 * site where one omission is silent.
 *
 * Was `EsterInfo[Ester.E2].mw / EsterInfo[ester].mw` with no guard at all: adding a
 * compound to the enum without adding it to EsterInfo returned NaN, which
 * propagates silently into the displayed concentration.
 */
export function getToE2Factor(ester: Ester): number {
    if (isUnmodelledCompound(ester)) return 0;
    if (ester === Ester.E2) return 1.0;
    if (isTestosteroneEster(ester)) {
        // "to‑T" factor: mg of ester → mg of free testosterone
        return EsterInfo[Ester.T]!.mw / (EsterInfo[ester]?.mw ?? 288.42);
    }
    return EsterInfo[Ester.E2]!.mw / (EsterInfo[ester]?.mw ?? 272.38);
}


// -----------------------------------------------------------------------------
// Transmasculine (testosterone) PK parameters
// -----------------------------------------------------------------------------
//
// These parameters follow the structure described in `docs/transmasc-modeling.md`.
// They are empirically tuned so the simplified 3-compartment analytical solver reproduces
// broadly realistic steady-state total‑T concentrations:
//   - TC 100 mg/week IM  → C_avg ≈ 600 ng/dL
//   - TE 100 mg/week IM  → C_avg ≈ 600 ng/dL
//   - TU 1000 mg / 12 wk → C_avg ≈ 500 ng/dL
//   - Androgel 50 mg/day → C_avg ≈ 500–700 ng/dL
//   - Androderm 5 mg/day patch → C_avg ≈ 500–700 ng/dL
// These are research/teaching estimates; they are NOT for individual dosing decisions.
//
export const T_CorePK = {
    vdPerKG: 1.0,          // L/kg for total testosterone (apparent)
    kClear: 0.5,           // h⁻¹ — fast native T clearance (gel / patch / oral)
    kClearInjection: 0.035 // h⁻¹ — effective clearance used with the flip‑flop depot model
};


// Two-part depot absorption (fast + slow library), analogous to the E2 injection model.
export const T_DepotPK = {
    Frac_fast: { [Ester.TC]: 0.35, [Ester.TE]: 0.40, [Ester.TU]: 0.10 },
    // Fast library k1 (h⁻¹) — controls Tmax/Cmax
    k1_fast:   { [Ester.TC]: 0.025, [Ester.TE]: 0.035, [Ester.TU]: 0.008 },
    // Slow library k1 (h⁻¹) — controls terminal tail (flip‑flop)
    k1_slow:   { [Ester.TC]: 0.005, [Ester.TE]: 0.008, [Ester.TU]: 0.0009 }
};


// Hydrolysis rate (k2) for T esters in the 3-compartment analytical path.
// Kept much larger than the slow‑library k1 so terminal kinetics are flip‑flop.
export const T_EsterPK = {
    k2: { [Ester.TC]: 0.20, [Ester.TE]: 0.20, [Ester.TU]: 0.20 }
};


const T_GelPK = {
    k1: 0.05    // h⁻¹ (Tmax ≈ a few hours after application)
    // Bioavailability (F) is site-dependent — see DEFAULT_PK_PARAMS.t_gel_*.
};


const T_PatchPK = {
    k1: 0.03,   // h⁻¹ — used only if no nominal µg/day release is provided
    F:  1.0     // zero‑order input uses the nominal release rate directly
};


const TwoPartDepotPK: { Frac_fast: Partial<Record<Ester, number>>; k1_fast: Partial<Record<Ester, number>>; k1_slow: Partial<Record<Ester, number>>; } = {
    Frac_fast: { [Ester.EB]: 0.90, [Ester.EV]: 0.40, [Ester.EC]: 0.229164549, [Ester.EN]: 0.05, [Ester.EU]: 0.08, [Ester.E2]: 1.0 },
    k1_fast: { [Ester.EB]: 0.144, [Ester.EV]: 0.0216, [Ester.EC]: 0.005035046, [Ester.EN]: 0.0010, [Ester.EU]: 0.0060, [Ester.E2]: 0.5 }, // Added non-zero k1 for E2
    k1_slow: { [Ester.EB]: 0.114, [Ester.EV]: 0.0138, [Ester.EC]: 0.004510574, [Ester.EN]: 0.0050, [Ester.EU]: 0.0022, [Ester.E2]: 0 }
};


/** Microcrystalline aqueous suspension depot parameters for EC (e.g. Cyclofem / Mesigyna, peaks ~Day 1.5). */
export const EC_AQUEOUS_DEPOT_PK = {
    Frac_fast: 0.15,
    k1_fast: 0.08,
    k1_slow: 0.0035
};


const InjectionPK: { formationFraction: Partial<Record<Ester, number>>; } = {
    formationFraction: { [Ester.EB]: 0.078, [Ester.EV]: 0.078, [Ester.EC]: 0.078, [Ester.EN]: 0.078, [Ester.EU]: 0.040, [Ester.E2]: 1.0 }
};


const EsterPK: { k2: Partial<Record<Ester, number>>; } = {
    k2: { [Ester.EB]: 0.090, [Ester.EV]: 0.070, [Ester.EC]: 0.045, [Ester.EN]: 0.015, [Ester.EU]: 0.012, [Ester.E2]: 0 }
};


const OralPK = {
    kAbsE2: 0.045,
    kAbsEV: 0.045,
    bioavailability: 0.030,
    kAbsSL: 1.8,
    kElimSL: 1.2,
    // No separate hydrolysis compartment on the mucosal branch: kAbsSL is a lumped
    // rate that already carries the observed 41-minute peak, so a second delay
    // would double-count it. Non-zero here only if that evidence changes.
    k2SL: 0,
    sublingualRecyclingShare: 0.004
};


// Define deterministic order for mapping integer tiers (0-3) to keys
export const SL_TIER_ORDER = ["quick", "casual", "standard", "strict"] as const;


// Standard (10-minute hold) is theta = 0.06: the Doll 2022 1 mg Cmax, brought
// back to a 70 kg reference person and to the true 41-minute peak rather than the
// study's first 60-minute sample, is ~195 pg/mL/mg E2 (~150 pg/mL/mg EV). The
// other tiers keep their hold times and scale with it.
export const SublingualTierParams = {
    quick: { theta: 0.0075, hold: 2 },
    casual: { theta: 0.03, hold: 5 },
    standard: { theta: 0.06, hold: 10 },
    strict: { theta: 0.1125, hold: 15 }
};


/**
 * Highest mucosal fraction the tier table supports.
 *
 * The strict tier is the last point with a defined value; beyond it the UI used
 * to extrapolate at 0.014/min with no evidence. A custom theta above this is
 * clamped here so an imported or previously-saved record cannot keep producing
 * the resulting high peak.
 */
const SL_THETA_MAX = SublingualTierParams.strict.theta;

// --- PK Custom Parameters ---


export interface PKCustomParams {
    // E2 elimination rates
    e2_kClear: number;       // non-injection h⁻¹ (default: 0.41)
    e2_kClearInj: number;    // injection h⁻¹ (default: 0.041)
    // E2 injection formation fractions (active E2 per mg ester)
    e2_ff_EB: number;        // Estradiol Benzoate (default: 0.078)
    e2_ff_EV: number;        // Estradiol Valerate (default: 0.078)
    e2_ff_EC: number;        // Estradiol Cypionate (default: 0.078)
    e2_ff_EN: number;        // Estradiol Enanthate (default: 0.078)
    e2_ff_EU: number;        // Estradiol Undecylate (default: 0.040)
    // E2 oral/sublingual
    e2_oral_bio: number;     // oral bioavailability fraction (default: 0.03)
    e2_oral_kAbs: number;    // oral absorption rate h⁻¹ (default: 0.045)
    e2_sl_quick: number;     // SL theta — quick tier (default: 0.0075)
    e2_sl_casual: number;    // SL theta — casual tier (default: 0.03)
    e2_sl_standard: number;  // SL theta — standard tier (default: 0.06)
    e2_sl_strict: number;    // SL theta — strict tier (default: 0.1125)
    e2_sl_kElim: number;     // SL mucosal rapid elimination rate h⁻¹ (default: 1.2)
    // E2 gel bioavailability per site & kinetics
    e2_gel_arm: number;      // Arm (default: 0.05)
    e2_gel_thigh: number;    // Thigh (default: 0.05)
    e2_gel_scrotal: number;  // Scrotal (default: 0.25)
    e2_gel_k1: number;       // Gel absorption rate h⁻¹ (default: 0.04)
    // E2 patch fallback
    e2_patch_fallback_k1: number; // Patch fallback absorption rate h⁻¹ (default: 0.0035)
    // Testosterone elimination rates
    t_kClear: number;        // non-injection h⁻¹ (default: 0.5)
    t_kClearInj: number;     // injection h⁻¹ (default: 0.035)
    // T injection formation fractions
    t_ff_TC: number;         // Testosterone Cypionate (default: 0.025)
    t_ff_TE: number;         // Testosterone Enanthate (default: 0.025)
    t_ff_TU: number;         // Testosterone Undecanoate (default: 0.025)
    // T gel bioavailability per site
    t_gel_arm: number;       // Arm (default: 0.10)
    t_gel_thigh: number;     // Thigh (default: 0.10)
    t_gel_scrotal: number;   // Scrotal (default: 0.50)
}


/**
 * 2026 Literature-anchored calibrated parameters (LC-MS/MS & physical conservation):
 * - Sublingual: separate mucosal rapid elimination (1.2/h), theta=0.06, oral recycling (0.4%)
 * - Oral: flip-flop kinetics (0.045/h, apparent half-life ~15.4h, steady-state accumulation 1.6x)
 * - Injections: EB/EV/EC/EN unified formation fraction 0.078 (physical F <= 1.0 conservation)
 * - Gel: faster skin transit (0.04/h)
 * - Patch: Estrana tape calibrated fallback (0.0035/h)
 */
export const DEFAULT_PK_PARAMS: PKCustomParams = {
    e2_kClear: 0.41,
    e2_kClearInj: 0.041,
    e2_ff_EB: 0.078,
    e2_ff_EV: 0.078,
    e2_ff_EC: 0.078,
    e2_ff_EN: 0.078,
    e2_ff_EU: 0.040,
    e2_oral_bio: 0.030,
    e2_oral_kAbs: 0.045,
    e2_sl_quick: 0.0075,
    e2_sl_casual: 0.03,
    e2_sl_standard: 0.06,
    e2_sl_strict: 0.1125,
    e2_sl_kElim: 1.2,
    e2_gel_arm: 0.05,
    e2_gel_thigh: 0.05,
    e2_gel_scrotal: 0.25,
    e2_gel_k1: 0.04,
    e2_patch_fallback_k1: 0.0035,
    t_kClear: 0.5,
    t_kClearInj: 0.035,
    t_ff_TC: 0.025,
    t_ff_TE: 0.025,
    t_ff_TU: 0.025,
    t_gel_arm: 0.10,
    t_gel_thigh: 0.10,
    t_gel_scrotal: 0.50,
};


export const LITERATURE_2026_PK_PARAMS: PKCustomParams = { ...DEFAULT_PK_PARAMS };


/**
 * Bounds for the user-supplied numbers that feed the simulation.
 *
 * Finiteness alone is not enough. Body weight sets the distribution volume, so
 * `weight: 1e-9` — which passes a bare `> 0` check, whether typed in or
 * imported — divides a normal dose into a reading of ~1.2e13 pg/mL. A dose of
 * 1e12 mg does the same from the other side, and a timestamp far outside the
 * app's lifetime dilutes the simulation grid across geological time.
 */
export const BODY_WEIGHT_KG_MIN = 20;


export const BODY_WEIGHT_KG_MAX = 400;


export const DOSE_MG_MAX = 10000;


/**
 * Highest daily spironolactone dose this app will accept in one record, in mg.
 *
 * 400 mg/day is the conventional maximum for spironolactone (FDA label: 400 mg/day
 * in adults for oedema; 100–200 mg/day is the usual feminizing range and 25–200 mg
 * is the range the dose guide shows). This is a per-record sanity ceiling, not a
 * recommendation, and it is deliberately 2× the top of the range the app suggests:
 * rejecting a real prescription because it is unusual would be worse than accepting
 * a large one, and the record is only ever stored, never simulated.
 */
export const SPIRO_MG_MAX_PER_DAY = 400;


/** Hours since 1970: 1970-01-01 through roughly the year 2140. */
export const EVENT_TIME_H_MIN = 0;


export const EVENT_TIME_H_MAX = 1_500_000;


export function isPlausibleBodyWeightKG(kg: number): boolean {
    return Number.isFinite(kg) && kg >= BODY_WEIGHT_KG_MIN && kg <= BODY_WEIGHT_KG_MAX;
}


/**
 * Accepted range per parameter, mirroring the clamps the settings screen applies
 * as you type. Kept here, next to the defaults, because the settings screen is
 * not the only writer: an imported backup file can carry a `pkParams` block too,
 * and that path had no validation at all.
 */
export const PK_PARAM_RANGES: Record<keyof PKCustomParams, readonly [number, number]> = {
    e2_kClear: [0.001, 5],
    e2_kClearInj: [0.001, 1],
    e2_ff_EB: [0, 1],
    e2_ff_EV: [0, 1],
    e2_ff_EC: [0, 1],
    e2_ff_EN: [0, 1],
    e2_ff_EU: [0, 1],
    e2_oral_bio: [0, 1],
    e2_oral_kAbs: [0.001, 5],
    e2_sl_quick: [0, 1],
    e2_sl_casual: [0, 1],
    e2_sl_standard: [0, 1],
    e2_sl_strict: [0, 1],
    e2_sl_kElim: [0.01, 10],
    e2_gel_arm: [0, 1],
    e2_gel_thigh: [0, 1],
    e2_gel_scrotal: [0, 1],
    e2_gel_k1: [0.001, 1],
    e2_patch_fallback_k1: [0.0001, 1],
    t_kClear: [0.001, 5],
    t_kClearInj: [0.001, 1],
    t_ff_TC: [0, 1],
    t_ff_TE: [0, 1],
    t_ff_TU: [0, 1],
    t_gel_arm: [0, 1],
    t_gel_thigh: [0, 1],
    t_gel_scrotal: [0, 1],
};


/**
 * Clamp an untrusted parameter blob into a usable model.
 *
 * Anything non-numeric, NaN, Infinity or unrecognised is dropped back to the
 * default rather than carried through: an elimination rate of 0 or a negative
 * one turns decay into growth, and a single NaN propagates to every displayed
 * concentration. Returns null when nothing usable was supplied.
 */
export function sanitizePKParams(raw: unknown): PKCustomParams | null {
    if (!raw || typeof raw !== 'object') return null;
    const src = raw as Record<string, unknown>;
    const out: PKCustomParams = { ...DEFAULT_PK_PARAMS };
    let recognised = 0;
    for (const key of Object.keys(PK_PARAM_RANGES) as (keyof PKCustomParams)[]) {
        if (!(key in src)) continue;
        const value = Number(src[key]);
        if (!Number.isFinite(value)) continue;
        const [min, max] = PK_PARAM_RANGES[key];
        out[key] = Math.min(max, Math.max(min, value));
        recognised++;
    }
    return recognised > 0 ? out : null;
}

let _activePKParams: PKCustomParams = { ...DEFAULT_PK_PARAMS };


/**
 * Single choke point for user-supplied parameters — sanitised here so no caller
 * can poison the model, whatever route the blob arrived by.
 */
export function applyPKOverrides(params: PKCustomParams | null): void {
    _activePKParams = sanitizePKParams(params) ?? { ...DEFAULT_PK_PARAMS };
}


/** Snapshot of the currently-active (merged) PK parameters. */
export function getActivePKParams(): PKCustomParams {
    return { ..._activePKParams };
}


/**
 * Run a simulation with an explicit parameter set, restoring the previously
 * active parameters afterwards. Used by the adaptive calibration to evaluate
 * candidate personal-PK fits without disturbing the live simulation's params.
 */
export function runSimulationWithParams(events: DoseEvent[], bodyWeightKG: number, params: PKCustomParams): SimulationResult | null {
    const saved = _activePKParams;
    _activePKParams = { ...DEFAULT_PK_PARAMS, ...params };
    try {
        return runSimulation(events, bodyWeightKG);
    } finally {
        _activePKParams = saved;
    }
}


// Internal helpers
function _getSLTheta(tierKey: string): number {
    const p = _activePKParams;
    if (tierKey === 'quick') return p.e2_sl_quick;
    if (tierKey === 'casual') return p.e2_sl_casual;
    if (tierKey === 'strict') return p.e2_sl_strict;
    return p.e2_sl_standard;
}


function _getE2InjFF(ester: Ester): number {
    const p = _activePKParams;
    if (ester === Ester.EB) return p.e2_ff_EB;
    if (ester === Ester.EV) return p.e2_ff_EV;
    if (ester === Ester.EC) return p.e2_ff_EC;
    if (ester === Ester.EN) return p.e2_ff_EN;
    if (ester === Ester.EU) return p.e2_ff_EU;
    if (ester === Ester.E2) return InjectionPK.formationFraction[Ester.E2] ?? 1.0;
    return 0.08;
}


function _getGelBio(siteKey: string): number {
    const p = _activePKParams;
    if (siteKey === 'arm') return p.e2_gel_arm;
    if (siteKey === 'thigh') return p.e2_gel_thigh;
    if (siteKey === 'scrotal') return p.e2_gel_scrotal;
    return p.e2_gel_arm;
}


function _getTGelBio(siteKey: string): number {
    const p = _activePKParams;
    if (siteKey === 'arm') return p.t_gel_arm;
    if (siteKey === 'thigh') return p.t_gel_thigh;
    if (siteKey === 'scrotal') return p.t_gel_scrotal;
    return p.t_gel_arm;
}


function _getTInjFF(ester: Ester): number {
    const p = _activePKParams;
    if (ester === Ester.TC) return p.t_ff_TC;
    if (ester === Ester.TE) return p.t_ff_TE;
    if (ester === Ester.TU) return p.t_ff_TU;
    return 0.025;
}


export function getBioavailabilityMultiplier(
    route: Route,
    ester: Ester,
    extras: Partial<Record<ExtraKey, number>> = {}
): number {
    // Spironolactone is not absorbed as anything this model tracks, on any route.
    // CPA deliberately does NOT take this branch: it is simulated with its own
    // hand-written parameters in resolveParams, and short-circuiting here would
    // remove the CPA curve. The guard is stated rather than inherited from
    // getToE2Factor returning 0, because two zeros agreeing is not a guarantee.
    if (isUnmodelledCompound(ester)) return 0;

    const mwFactor = getToE2Factor(ester);

    // Transmasculine (testosterone) path
    if (isTestosteroneEster(ester)) {
        switch (route) {
            case Route.injection: {
                if (ester === Ester.T) return 0;
                const formation = _getTInjFF(ester);
                return formation * mwFactor;
            }
            case Route.gel: {
                const siteIdx = Math.min(GEL_SITE_ORDER.length - 1, Math.max(0, Math.round(extras[ExtraKey.gelSite] ?? 0)));
                const siteKey = GEL_SITE_ORDER[siteIdx] as GelSite;
                return _getTGelBio(siteKey) * mwFactor;
            }
            case Route.patchApply:
                return T_PatchPK.F * mwFactor;
            case Route.patchRemove:
            default:
                return 0;
        }
    }

    switch (route) {
        case Route.injection: {
            const formation = _getE2InjFF(ester);
            return formation * mwFactor;
        }
        case Route.oral:
            return _activePKParams.e2_oral_bio * mwFactor;
        case Route.sublingual: {
            let theta = _activePKParams.e2_sl_standard;
            if (extras[ExtraKey.sublingualTheta] !== undefined) {
                const customTheta = extras[ExtraKey.sublingualTheta];
                if (typeof customTheta === 'number' && Number.isFinite(customTheta)) {
                    theta = Math.min(SL_THETA_MAX, Math.max(0, customTheta));
                }
            } else if (extras[ExtraKey.sublingualTier] !== undefined) {
                const tierIdx = Math.min(SL_TIER_ORDER.length - 1, Math.max(0, Math.round(extras[ExtraKey.sublingualTier]!)));
                const tierKey = SL_TIER_ORDER[tierIdx] || 'standard';
                theta = _getSLTheta(tierKey);
            }
            const oralBio = _activePKParams.e2_oral_bio;
            const recycled = theta < 1.0 ? OralPK.sublingualRecyclingShare / (1.0 - theta) : 0;
            return (theta + (1 - theta) * (oralBio + recycled)) * mwFactor;
        }
        case Route.gel: {
            const siteIdx = Math.min(GEL_SITE_ORDER.length - 1, Math.max(0, Math.round(extras[ExtraKey.gelSite] ?? 0)));
            const siteKey = GEL_SITE_ORDER[siteIdx] as GelSite;
            const bio = _getGelBio(siteKey);
            return bio * mwFactor;
        }
        case Route.patchApply:
            return 1.0 * mwFactor;
        case Route.patchRemove:
        default:
            return 0;
    }
}

// --- Math Models ---


interface PKParams {
    Frac_fast: number;
    k1_fast: number;
    k1_slow: number;
    k2: number;
    k3: number;
    k3_fast?: number; // Mucosal rapid clearance rate for sublingual fast branch
    F: number;
    rateMGh: number;
    F_fast: number;
    F_slow: number;
}


function resolveParams(event: DoseEvent): PKParams {
    const defaultK3 = event.route === Route.injection ? _activePKParams.e2_kClearInj : _activePKParams.e2_kClear;
    const toE2 = getToE2Factor(event.ester);
    const extras = event.extras ?? {};

    // A compound with no curve: a real, storable record that contributes to no
    // concentration series on any route. F = 0 zeroes the contribution; the
    // non-zero k3 is what keeps the event from pinning the active window open
    // forever (computeMaxLifetimeH returns Infinity when every rate is 0). This is
    // the same "recorded, not modelled" shape as Route.patchRemove, applied to a
    // drug that does get stored, listed and exported.
    if (isUnmodelledCompound(event.ester)) {
        return { Frac_fast: 0, k1_fast: 0, k1_slow: 0, k2: 0, k3: defaultK3, F: 0, rateMGh: 0, F_fast: 0, F_slow: 0 };
    }

    // Transmasculine (testosterone) path — use the dedicated T PK parameters.
    if (isTestosteroneEster(event.ester)) {
        const tK3 = event.route === Route.injection ? _activePKParams.t_kClearInj : _activePKParams.t_kClear;
        switch (event.route) {
            case Route.injection: {
                if (event.ester === Ester.T) {
                    // Shouldn't happen (bare T is not injected in practice), return zeroed params.
                    return { Frac_fast: 0, k1_fast: 0, k1_slow: 0, k2: 0, k3: tK3, F: 0, rateMGh: 0, F_fast: 0, F_slow: 0 };
                }
                const Frac_fast = (T_DepotPK.Frac_fast as any)[event.ester] ?? 0.35;
                const k1_fast = (T_DepotPK.k1_fast as any)[event.ester] ?? 0.025;
                const k1_slow = (T_DepotPK.k1_slow as any)[event.ester] ?? 0.005;
                const k2 = (T_EsterPK.k2 as any)[event.ester] ?? 0.20;
                const F = getBioavailabilityMultiplier(Route.injection, event.ester, extras);
                return { Frac_fast, k1_fast, k1_slow, k2, k3: tK3, F, rateMGh: 0, F_fast: F, F_slow: F };
            }
            case Route.gel: {
                const F = getBioavailabilityMultiplier(Route.gel, event.ester, extras);
                return { Frac_fast: 1.0, k1_fast: T_GelPK.k1, k1_slow: 0, k2: 0, k3: tK3, F, rateMGh: 0, F_fast: F, F_slow: F };
            }
            case Route.patchApply: {
                const F = getBioavailabilityMultiplier(Route.patchApply, event.ester, extras);
                const releaseRateUGPerDay = extras[ExtraKey.releaseRateUGPerDay];
                const rateMGh = (typeof releaseRateUGPerDay === 'number' && Number.isFinite(releaseRateUGPerDay) && releaseRateUGPerDay > 0)
                    ? (releaseRateUGPerDay / 24 / 1000) * F
                    : 0;
                if (rateMGh > 0) {
                    return { Frac_fast: 1.0, k1_fast: 0, k1_slow: 0, k2: 0, k3: tK3, F, rateMGh, F_fast: F, F_slow: F };
                }
                return { Frac_fast: 1.0, k1_fast: T_PatchPK.k1, k1_slow: 0, k2: 0, k3: tK3, F, rateMGh: 0, F_fast: F, F_slow: F };
            }
            case Route.patchRemove:
                return { Frac_fast: 0, k1_fast: 0, k1_slow: 0, k2: 0, k3: tK3, F: 0, rateMGh: 0, F_fast: 0, F_slow: 0 };
            default:
                // Oral / sublingual T not supported in this MVP — fall through to zeroed params.
                return { Frac_fast: 0, k1_fast: 0, k1_slow: 0, k2: 0, k3: tK3, F: 0, rateMGh: 0, F_fast: 0, F_slow: 0 };
        }
    }

    switch (event.route) {
        case Route.injection: {
            let Frac_fast = TwoPartDepotPK.Frac_fast[event.ester] ?? 0.5;
            let k1_fast = (TwoPartDepotPK.k1_fast[event.ester] ?? 0.1) * CorePK.depotK1Corr;
            let k1_slow = (TwoPartDepotPK.k1_slow[event.ester] ?? 0.01) * CorePK.depotK1Corr;

            // Formulation vehicle override for EC:
            // 0 = oil (standard, peaks ~Day 3.8-4); 1 = aqueous microcrystalline suspension (Cyclofem, peaks ~Day 1.5)
            if (event.ester === Ester.EC && extras[ExtraKey.vehicle] === VehicleType.aqueous) {
                Frac_fast = EC_AQUEOUS_DEPOT_PK.Frac_fast;
                k1_fast = EC_AQUEOUS_DEPOT_PK.k1_fast * CorePK.depotK1Corr;
                k1_slow = EC_AQUEOUS_DEPOT_PK.k1_slow * CorePK.depotK1Corr;
            }

            const k2 = EsterPK.k2[event.ester] ?? 0;
            const F = getBioavailabilityMultiplier(Route.injection, event.ester, extras);
            return { Frac_fast, k1_fast, k1_slow, k2, k3: defaultK3, F, rateMGh: 0, F_fast: F, F_slow: F };
        }

        case Route.sublingual: {
            let theta = _activePKParams.e2_sl_standard;
            if (extras[ExtraKey.sublingualTheta] !== undefined) {
                const customTheta = extras[ExtraKey.sublingualTheta];
                if (typeof customTheta === 'number' && Number.isFinite(customTheta)) {
                    theta = Math.min(SL_THETA_MAX, Math.max(0, customTheta));
                }
            } else if (extras[ExtraKey.sublingualTier] !== undefined) {
                const tierRaw = extras[ExtraKey.sublingualTier];
                if (typeof tierRaw === 'number' && Number.isFinite(tierRaw)) {
                    const tierIdx = Math.min(SL_TIER_ORDER.length - 1, Math.max(0, Math.round(tierRaw)));
                    const tierKey = SL_TIER_ORDER[tierIdx] || 'standard';
                    theta = _getSLTheta(tierKey);
                }
            }
            const k1_fast = OralPK.kAbsSL;
            const k1_slow = _activePKParams.e2_oral_kAbs;
            const k3_fast = _activePKParams.e2_sl_kElim;
            const k2 = OralPK.k2SL;
            const F_fast = toE2;
            const oralBio = _activePKParams.e2_oral_bio;
            const recycled = theta < 1.0 ? OralPK.sublingualRecyclingShare / (1.0 - theta) : 0;
            const F_slow = (oralBio + recycled) * toE2;
            const F = theta * F_fast + (1 - theta) * F_slow;
            return { Frac_fast: theta, k1_fast, k1_slow, k2, k3: defaultK3, k3_fast, F, rateMGh: 0, F_fast, F_slow };
        }

        case Route.gel: {
            const F = getBioavailabilityMultiplier(Route.gel, event.ester, extras);
            const k1 = _activePKParams.e2_gel_k1;
            return { Frac_fast: 1.0, k1_fast: k1, k1_slow: 0, k2: 0, k3: defaultK3, F, rateMGh: 0, F_fast: F, F_slow: F };
        }

        case Route.patchApply: {
            const F = getBioavailabilityMultiplier(Route.patchApply, event.ester, extras);
            const releaseRateUGPerDay = extras[ExtraKey.releaseRateUGPerDay];
            const rateMGh = (typeof releaseRateUGPerDay === 'number' && Number.isFinite(releaseRateUGPerDay) && releaseRateUGPerDay > 0)
                ? (releaseRateUGPerDay / 24 / 1000) * F
                : 0;
            if (rateMGh > 0) {
                return { Frac_fast: 1.0, k1_fast: 0, k1_slow: 0, k2: 0, k3: defaultK3, F, rateMGh, F_fast: F, F_slow: F };
            }
            const k1 = _activePKParams.e2_patch_fallback_k1;
            return { Frac_fast: 1.0, k1_fast: k1, k1_slow: 0, k2: 0, k3: defaultK3, F, rateMGh, F_fast: F, F_slow: F };
        }

        case Route.patchRemove:
            return { Frac_fast: 0, k1_fast: 0, k1_slow: 0, k2: 0, k3: defaultK3, F: 0, rateMGh: 0, F_fast: 0, F_slow: 0 };

        case Route.oral: {
            const k1Value = _activePKParams.e2_oral_kAbs;
            const k2Value = 0; // Oral EV rapidly cleaved in gut/liver, modeled directly via equivalent E2
            const F = _activePKParams.e2_oral_bio * toE2;
            return { Frac_fast: 1.0, k1_fast: k1Value, k1_slow: 0, k2: k2Value, k3: defaultK3, F, rateMGh: 0, F_fast: F, F_slow: F };
        }
    }

    return { Frac_fast: 0, k1_fast: 0, k1_slow: 0, k2: 0, k3: defaultK3, F: 0, rateMGh: 0, F_fast: 0, F_slow: 0 };
}

// The closed-form kernels live in `src/pk/kernels.ts`, shared with the vendored
// engine. They are solved from the compartment ODEs rather than transcribed as a
// partial fraction, so a repeated rate is an exact confluent basis instead of an
// epsilon nudge. Call sites use them directly — no wrapper keeps the old names.


/**
 * Pair each patch application with its own removal.
 *
 * Nothing on a patchRemove event says which application it ends, so the pairing
 * has to come from order: walk the timeline and give each removal the oldest
 * application still on the skin (FIFO). Picking the first removal *after* each
 * application instead — which is what a per-event `find` does — hands the same
 * early removal to every overlapping patch, so on a staggered two-patch
 * regimen the second patch stops delivering the moment the first comes off.
 *
 * Keyed on event identity rather than `id` because imported files can carry
 * duplicate ids. Memoised per event array: the caller builds one array per
 * simulation and asks once per patch event.
 */
const patchRemovalCache = new WeakMap<DoseEvent[], Map<DoseEvent, number>>();


function patchRemovalTimes(allEvents: DoseEvent[]): Map<DoseEvent, number> {
    const cached = patchRemovalCache.get(allEvents);
    if (cached) return cached;
    const pairs = new Map<DoseEvent, number>();
    const onSkin: DoseEvent[] = []; // applications awaiting a removal, oldest first
    const used = new Set<DoseEvent>();
    // First pass: a removal that names its patch (extras.patchRemovalFor, written by
    // the dose form) removes THAT patch, not whoever happens to be oldest.
    for (const e of allEvents) {
        if (e.route !== Route.patchRemove) continue;
        const target = e.extras?.patchRemovalFor;
        if (!target) continue;
        // `<=` so a removal recorded at the same instant as its application
        // pairs as zero wear (the vendored engine already does this). Only a
        // removal strictly earlier than every matching apply is ignored.
        const apply = allEvents.find((a) => a.route === Route.patchApply && a.timeH <= e.timeH && !used.has(a)
            && String(a.extras?.patchInstanceId ?? a.id) === String(target));
        if (apply) { pairs.set(apply, e.timeH); used.add(apply); }
    }
    // Second pass: untargeted removals keep the legacy FIFO pairing, oldest first.
    for (const e of allEvents) {
        if (e.route === Route.patchApply && !used.has(e)) onSkin.push(e);
        else if (e.route === Route.patchRemove) {
            if (e.extras?.patchRemovalFor) continue;
            // A legacy removal ends a patch that was already on the skin. At the
            // same instant the UI's active-patch list and the vendored engine both
            // keep the patch (they require a strictly later removal), so a
            // same-instant legacy record must not zero it. It stays unpaired and a
            // later removal can still claim the application.
            const oldest = onSkin[0];
            const apply = oldest !== undefined && oldest.timeH < e.timeH ? onSkin.shift() : undefined;
            if (apply) pairs.set(apply, e.timeH);
        }
    }
    patchRemovalCache.set(allEvents, pairs);
    return pairs;
}


/**
 * How long (hours after application) a patch stays on the skin delivering drug.
 * Resolution order:
 *   1. The patchRemove event paired with this application wins (the user
 *      removed it at a known time, possibly earlier/later than planned).
 *   2. Otherwise the planned wear duration stored on the apply event is used, so
 *      a single "apply" event self-completes.
 *   3. Otherwise the patch is assumed to be worn indefinitely (legacy behaviour).
 */
function resolvePatchWearH(event: DoseEvent, allEvents: DoseEvent[]): number {
    const removeAt = patchRemovalTimes(allEvents).get(event);
    // `>=` keeps a same-instant pairing as zero wear; `>` would fall through to
    // the planned duration and make an explicit "removed at once" mean "worn
    // for the full plan", which contradicts the removal record.
    if (removeAt !== undefined && removeAt >= event.timeH) return removeAt - event.timeH;
    const planned = event.extras?.[ExtraKey.patchWearH];
    if (typeof planned === 'number' && Number.isFinite(planned) && planned > 0) return planned;
    return Number.MAX_VALUE;
}


// Model Solver
class PrecomputedEventModel {
    private model: (t: number) => number;

    constructor(event: DoseEvent, allEvents: DoseEvent[]) {
        const params = resolveParams(event);
        const startTime = event.timeH;
        const dose = event.doseMG;

        switch (event.route) {
            case Route.injection:
                this.model = (timeH: number) => {
                    const tau = timeH - startTime;
                    if (tau < 0) return 0;
                    const doseFast = dose * params.Frac_fast;
                    const doseSlow = dose * (1.0 - params.Frac_fast);

                    // Unesterified estradiol has k2 = 0 — nothing to hydrolyse —
                    // and the 3C kernel multiplies by k2, so it returned exactly
                    // zero for all time: a logged dose that contributed nothing,
                    // silently. Fall back to the two-compartment form, matching
                    // what the sublingual branch already does for the same case.
                    if (params.k2 > 0) {
                        return sequentialChainAmount(tau, doseFast, params.F, params.k1_fast, params.k2, params.k3) +
                            sequentialChainAmount(tau, doseSlow, params.F, params.k1_slow, params.k2, params.k3);
                    }
                    return absorbedThenEliminated(tau, doseFast, params.F, params.k1_fast, params.k3) +
                        absorbedThenEliminated(tau, doseSlow, params.F, params.k1_slow, params.k3);
                };
                break;
            case Route.gel:
            case Route.oral:
                this.model = (timeH: number) => {
                    const tau = timeH - startTime;
                    if (tau < 0) return 0;
                    return absorbedThenEliminated(tau, dose, params.F, params.k1_fast, params.k3);
                };
                break;
            case Route.sublingual:
                this.model = (timeH: number) => {
                    const tau = timeH - startTime;
                    if (tau < 0) return 0;
                    const doseF = dose * params.Frac_fast;
                    const doseS = dose * (1.0 - params.Frac_fast);

                    // Dual-branch first-order helper:
                    // Mucosal rapid absorption phase clears at k3_fast (kElimSL = 1.2/h)
                    const fastElim = params.k3_fast ?? params.k3;
                    const fastAmount = params.k2 > 0
                        ? sequentialChainAmount(tau, doseF, params.F_fast, params.k1_fast, params.k2, fastElim)
                        : absorbedThenEliminated(tau, doseF, params.F_fast, params.k1_fast, fastElim);

                    // Swallowed (gut) fraction follows oral slow absorption (ka = 0.045/h) and systemic clearance (ke = params.k3)
                    const slowAmount = absorbedThenEliminated(tau, doseS, params.F_slow, params.k1_slow, params.k3);

                    return fastAmount + slowAmount;
                };
                break;
            case Route.patchApply:
                const wearH = resolvePatchWearH(event, allEvents);

                this.model = (timeH: number) => {
                    const tau = timeH - startTime;
                    if (tau < 0) return 0;
                    return patchAmount(tau, dose, params.F, params.rateMGh, params.k1_fast, params.k3, wearH);
                };
                break;
            default:
                this.model = () => 0;
        }
    }

    amount(timeH: number): number {
        return this.model(timeH);
    }
}

// --- Simulation Engine ---


/**
 * Compute the maximum time (hours after dose) for which an event's PK model
 * contribution is non-negligible.  Once tau > maxLifetimeH the exponential
 * decay has reduced the amount to < 1e-6 of its peak, so we can safely skip
 * the evaluation — critical when there are hundreds of events (e.g. daily
 * oral recording for a year).
 */
function computeMaxLifetimeH(params: PKParams, event: DoseEvent, allEvents: DoseEvent[]): number {
    // Preserve instance identity: simultaneous applications can have different wear times.
    if (event.route === Route.patchApply) {
        const wearH = resolvePatchWearH(event, allEvents);
        if (wearH >= Number.MAX_VALUE) return Infinity; // Worn indefinitely, always contributes
        const decayH = params.k3 > 0 ? Math.ceil(13.816 / params.k3) : 10000;
        return wearH + decayH;
    }

    // Collect all non-zero rate constants that govern exponential decay
    const rates: number[] = [];
    if (params.k1_fast > 0) rates.push(params.k1_fast);
    if (params.k1_slow > 0) rates.push(params.k1_slow);
    if (params.k2 > 0) rates.push(params.k2);
    if (params.k3 > 0) rates.push(params.k3);
    if (params.k3_fast && params.k3_fast > 0) rates.push(params.k3_fast);

    if (rates.length === 0) return Infinity;

    // The slowest exponential dominates at large tau.
    // exp(-kMin * tau) < 1e-6  =>  tau > ln(1e6) / kMin ≈ 13.816 / kMin
    const kMin = Math.min(...rates);
    return Math.ceil(13.816 / kMin);
}


export function runSimulation(events: DoseEvent[], bodyWeightKG: number): SimulationResult | null {
    if (events.length === 0 || !Number.isFinite(bodyWeightKG) || bodyWeightKG <= 0) return null;

    const sortedEvents = [...events].sort((a, b) => a.timeH - b.timeH);
    const precomputed = sortedEvents
        .filter(e => e.route !== Route.patchRemove)
        .map(e => {
            const model = new PrecomputedEventModel(e, sortedEvents);
            const params = resolveParams(e);
            const maxLifetimeH = computeMaxLifetimeH(params, e, sortedEvents);
            return { model, ester: e.ester, startTimeH: e.timeH, maxLifetimeH };
        });

    // SAFETY: runSimulation returns early on an empty event list before reaching
    // this point, so the sorted array is non-empty.
    const startTime = sortedEvents[0]!.timeH - 24;
    const nowH = Date.now() / (1000 * 60 * 60);
    const endTime = Math.max(
        sortedEvents[sortedEvents.length - 1]!.timeH + (24 * 14),
        nowH + 24
    );
    // Adaptive step count: at least 1 point per hour, minimum 2000. The cap only
    // guards against a pathological/malformed event time (e.g. a bad timestamp
    // decades away) blowing up memory — at realistic usage spans (even several
    // years of history) it must stay well above the "1 point per hour" floor,
    // otherwise the grid gets diluted across the whole history-to-now range and
    // the curve visibly facets (straight-line segments, no smoothing) even when
    // zoomed into a recent window. See ResultChart's linePath().
    const totalHours = endTime - startTime;
    const steps = Math.min(100000, Math.max(2000, Math.ceil(totalHours)));

    // Different Vd for E2 and T. Anti-androgens are never simulated, so they have
    // no distribution volume here; `concPGmL_CPA` stays in the result shape only
    // because the chart and the share snapshot index it, and it is zeros throughout.
    const plasmaVolumeML_E2 = CorePK.vdPerKG * e2VolumeWeightKG(bodyWeightKG) * 1000; // E2: ~2.0 L/kg
    const plasmaVolumeML_T = T_CorePK.vdPerKG * bodyWeightKG * 1000; // T: ~1.0 L/kg

    const timeH: number[] = [];
    const concPGmL: number[] = [];
    const concPGmL_E2: number[] = [];
    const concPGmL_CPA: number[] = []; // Will store in ng/mL (not pg/mL)
    const concNGdL_T: number[] = []; // Total testosterone in ng/dL
    let auc = 0;

    const stepSize = (endTime - startTime) / (steps - 1);
    const gridTimes = Array.from({ length: steps }, (_, i) => startTime + i * stepSize);

    // Add dense peri-event sampling points around each dose event for better peak/trough capture.
    // Only add for events whose contribution is still active at endTime to avoid O(n) blowup
    // with hundreds of events (e.g. daily recording for a year).
    const periEventOffsets = [0.25, 0.5, 1, 2, 4, 6, 8, 12, 24, 48];
    const periEventTimes: number[] = [];
    for (const pc of precomputed) {
        // Skip peri-event sampling for events whose contribution has fully decayed;
        // their curves are smooth/zero and don't need dense peak capture.
        if (pc.maxLifetimeH !== Infinity && endTime - pc.startTimeH > 2 * pc.maxLifetimeH) continue;
        for (const offset of periEventOffsets) {
            const t = pc.startTimeH + offset;
            if (t >= startTime && t <= endTime) {
                periEventTimes.push(t);
            }
        }
    }

    const eventTimes = sortedEvents.map(e => e.timeH);
    const allTimes = Array.from(new Set([...gridTimes, ...eventTimes, ...periEventTimes])).sort((a, b) => a - b);

    // `precomputed` and `allTimes` are both sorted ascending by time, so which
    // events can contribute at a given t forms a sliding window: events
    // activate (once) as t reaches their startTimeH and drop out (once) once
    // their contribution has decayed past maxLifetimeH. Tracking that window
    // instead of rescanning the full event list at every grid point turns the
    // hot loop from O(steps × events) into O(steps × concurrently-active
    // events) — the same result, since a dropped event's amount() is 0 at t
    // anyway, just without visiting every historical event to find that out.
    let activateIdx = 0;
    const active: typeof precomputed = [];

    for (let i = 0; i < allTimes.length; i++) {
        // SAFETY: `i` is loop-bounded by allTimes.length; activateIdx is only read
        // after the guard proves it below precomputed.length; the swap-remove only
        // runs when the array is non-empty (j < length), so the last element exists.
        const t = allTimes[i]!;

        while (activateIdx < precomputed.length && precomputed[activateIdx]!.startTimeH <= t) {
            active.push(precomputed[activateIdx]!);
            activateIdx++;
        }
        for (let j = 0; j < active.length;) {
            if (t - active[j]!.startTimeH > active[j]!.maxLifetimeH) {
                active[j] = active[active.length - 1]!;
                active.pop();
            } else {
                j++;
            }
        }

        let totalAmountMG_E2 = 0;
        let totalAmountMG_T = 0;

        for (const { model, ester } of active) {
            const amount = model.amount(t);
            // An unmodelled compound is dropped here rather than accumulated into any
            // bucket: its amount() is 0 by construction (F = 0) and it has no
            // concentration series of its own. Naming it explicitly is what stops a
            // future non-zero F from landing in whichever bucket `else` happens to be.
            if (isUnmodelledCompound(ester)) {
                // no bucket: recorded, not modelled
            } else if (T_ESTERS.has(ester)) {
                totalAmountMG_T += amount;
            } else {
                totalAmountMG_E2 += amount;
            }
        }

        // E2: pg/mL (using E2 Vd)
        const currentConc_E2 = (totalAmountMG_E2 * 1e9) / plasmaVolumeML_E2;

        // T: ng/dL (mg → ng: *1e6; mL → dL: /100 → factor 1e8/V_mL)
        const currentConc_T = (totalAmountMG_T * 1e8) / plasmaVolumeML_T;

        // The combined series carries E2 alone now that CPA is not simulated.
        const currentConc = currentConc_E2;

        timeH.push(t);
        concPGmL.push(currentConc);
        concPGmL_E2.push(currentConc_E2); // pg/mL
        concPGmL_CPA.push(0); // ng/mL — anti-androgens are recorded, not modelled
        concNGdL_T.push(currentConc_T); // ng/dL

        if (i > 0) {
            // SAFETY: i-1 is in range inside the i > 0 branch — both allTimes and
            // concPGmL grow one entry per iteration together.
            const dt = t - allTimes[i - 1]!;
            auc += 0.5 * (currentConc + concPGmL[i - 1]!) * dt;
        }
    }

    return { timeH, concPGmL, concPGmL_E2, concPGmL_CPA, concNGdL_T, auc };
}


export function interpolateConcentration(sim: SimulationResult, hour: number): number | null {
    if (!sim.timeH.length) return null;
    // SAFETY: grid emptiness returned above, so index 0 exists.
    if (hour <= sim.timeH[0]!) return sim.concPGmL[0]!;
    if (hour >= sim.timeH[sim.timeH.length - 1]!) return sim.concPGmL[sim.concPGmL.length - 1]!;

    // Binary search for efficiency
    let low = 0;
    let high = sim.timeH.length - 1;

    while (high - low > 1) {
        const mid = Math.floor((low + high) / 2);
        if (sim.timeH[mid] === hour) return sim.concPGmL[mid]!;
        if (sim.timeH[mid]! < hour) low = mid;
        else high = mid;
    }

    // SAFETY: the search keeps low/high strictly inside the grid.
    const t0 = sim.timeH[low]!;
    const t1 = sim.timeH[high]!;
    const c0 = sim.concPGmL[low]!;
    const c1 = sim.concPGmL[high]!;

    if (t1 === t0) return c0;
    const ratio = (hour - t0) / (t1 - t0);
    return c0 + (c1 - c0) * ratio;
}


export function interpolateConcentration_E2(sim: SimulationResult, hour: number): number | null {
    if (!sim.timeH.length) return null;
    // SAFETY: grid emptiness returned above, so index 0 exists.
    if (hour <= sim.timeH[0]!) return sim.concPGmL_E2[0]!;
    if (hour >= sim.timeH[sim.timeH.length - 1]!) return sim.concPGmL_E2[sim.concPGmL_E2.length - 1]!;

    // Binary search for efficiency
    let low = 0;
    let high = sim.timeH.length - 1;

    while (high - low > 1) {
        const mid = Math.floor((low + high) / 2);
        if (sim.timeH[mid] === hour) return sim.concPGmL_E2[mid]!;
        if (sim.timeH[mid]! < hour) low = mid;
        else high = mid;
    }

    // SAFETY: the search keeps low/high strictly inside the grid.
    const t0 = sim.timeH[low]!;
    const t1 = sim.timeH[high]!;
    const c0 = sim.concPGmL_E2[low]!;
    const c1 = sim.concPGmL_E2[high]!;

    if (t1 === t0) return c0;
    const ratio = (hour - t0) / (t1 - t0);
    return c0 + (c1 - c0) * ratio;
}


export function interpolateConcentration_CPA(sim: SimulationResult, hour: number): number | null {
    if (!sim.timeH.length) return null;
    // SAFETY: grid emptiness returned above, so index 0 exists.
    if (hour <= sim.timeH[0]!) return sim.concPGmL_CPA[0]!;
    if (hour >= sim.timeH[sim.timeH.length - 1]!) return sim.concPGmL_CPA[sim.concPGmL_CPA.length - 1]!;

    // Binary search for efficiency
    let low = 0;
    let high = sim.timeH.length - 1;

    while (high - low > 1) {
        const mid = Math.floor((low + high) / 2);
        if (sim.timeH[mid] === hour) return sim.concPGmL_CPA[mid]!;
        if (sim.timeH[mid]! < hour) low = mid;
        else high = mid;
    }

    // SAFETY: the search keeps low/high strictly inside the grid.
    const t0 = sim.timeH[low]!;
    const t1 = sim.timeH[high]!;
    const c0 = sim.concPGmL_CPA[low]!;
    const c1 = sim.concPGmL_CPA[high]!;

    if (t1 === t0) return c0;
    const ratio = (hour - t0) / (t1 - t0);
    return c0 + (c1 - c0) * ratio;
}


// Testosterone (ng/dL) interpolation
export function interpolateConcentration_T(sim: SimulationResult, hour: number): number | null {
    if (!sim.concNGdL_T || !sim.timeH.length) return null;
    // SAFETY: grid emptiness returned above, so index 0 exists.
    if (hour <= sim.timeH[0]!) return sim.concNGdL_T[0]!;
    if (hour >= sim.timeH[sim.timeH.length - 1]!) return sim.concNGdL_T[sim.concNGdL_T.length - 1]!;

    let low = 0;
    let high = sim.timeH.length - 1;
    while (high - low > 1) {
        const mid = Math.floor((low + high) / 2);
        if (sim.timeH[mid] === hour) return sim.concNGdL_T[mid]!;
        if (sim.timeH[mid]! < hour) low = mid;
        else high = mid;
    }

    // SAFETY: the search keeps low/high strictly inside the grid.
    const t0 = sim.timeH[low]!;
    const t1 = sim.timeH[high]!;
    const c0 = sim.concNGdL_T[low]!;
    const c1 = sim.concNGdL_T[high]!;
    if (t1 === t0) return c0;
    const ratio = (hour - t0) / (t1 - t0);
    return c0 + (c1 - c0) * ratio;
}

