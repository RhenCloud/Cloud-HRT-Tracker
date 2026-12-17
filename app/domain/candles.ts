/**
 * OHLC aggregation for the candle view.
 *
 * The curve is a continuous estimate, not a sequence of trades: open is the
 * model's value where the bucket begins and close where it ends, so a candle
 * is a range summary of one stretch of the simulation. What it buys the
 * reader is the peak and trough at a glance, which a line hides inside its
 * thickness. Buckets follow the local calendar — a UTC-aligned day would open
 * at 08:00 for a UTC+8 user and every candle would disagree with the date
 * labels underneath it.
 */

export interface Candle {
    t0: number;
    t1: number;
    open: number;
    close: number;
    high: number;
    low: number;
}

export interface CurvePoint {
    t: number;
    v: number;
}

/**
 * Aggregate a sampled curve into candles of `intervalH` hours. The curve must
 * be sorted by t. Buckets are aligned to local midnight in the given timezone
 * when the interval divides a day evenly; otherwise to the epoch — sub-hour
 * alignment matters less than consistency.
 */
export function aggregateCandles(points: readonly CurvePoint[], intervalH: number, tz: string): Candle[] {
    if (points.length === 0) return [];
    const intervalMs = intervalH * 3600000;

    // The offset of local midnight from epoch, computed once per candle instead
    // of once per point: the timezone's offset drifts across DST, so the bucket
    // index is resolved per point below.
    function bucketStart(t: number): number {
        if (intervalH >= 24 && intervalH % 24 === 0) {
            // Whole-day intervals align to local midnight. The probe computes
            // which local calendar day t falls in, then the epoch of that
            // midnight — the same iterate-twice resolution planSchedule uses.
            const dtf = new Intl.DateTimeFormat('en-US', {
                timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
            });
            const parts = dtf.formatToParts(new Date(t));
            const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
            const dayUtc = Date.UTC(get('year'), get('month') - 1, get('day'));
            const days = Math.floor(dayUtc / 86400000);
            const bucketIndex = Math.floor(days / (intervalH / 24));
            const firstDay = bucketIndex * (intervalH / 24);
            const guess = firstDay * 86400000;
            const off1 = tzOffsetMs(tz, guess);
            const first = guess - off1;
            return guess - tzOffsetMs(tz, first);
        }
        return Math.floor(t / intervalMs) * intervalMs;
    }

    const candles: Candle[] = [];
    let current: Candle | null = null;
    for (const p of points) {
        const start = bucketStart(p.t);
        if (!current || current.t0 !== start) {
            if (current) candles.push(current);
            current = { t0: start, t1: start + intervalMs, open: p.v, close: p.v, high: p.v, low: p.v };
        } else {
            current.close = p.v;
            if (p.v > current.high) current.high = p.v;
            if (p.v < current.low) current.low = p.v;
        }
    }
    if (current) candles.push(current);
    return candles;
}

function tzOffsetMs(tz: string, epochMs: number): number {
    const dtf = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        hour12: false,
    });
    const parts = dtf.formatToParts(new Date(epochMs));
    const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
    const asUTC = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
    return asUTC - epochMs;
}
