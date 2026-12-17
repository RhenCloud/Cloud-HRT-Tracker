/**
 * Share sealing — the client half of the dead-drop design.
 *
 * The snapshot is encrypted here, in the browser, under a key that is minted
 * for this one share and never sent to the server: it travels only in the
 * link's URL fragment, which browsers do not transmit. The server stores a
 * ciphertext it cannot unwrap — the same arrangement as sync records, with
 * the difference that the key leaves the device in the link itself, which is
 * the entire point of sharing.
 *
 * The projection is an allow-list, not a deny-list: dose events contribute
 * only the fields a reader needs to understand the curve, and everything
 * else — weight, labs, journal, settings, anything a future version adds —
 * is excluded by construction rather than by enumeration. A blocklist can
 * never keep up with what an account carries.
 */
import type { DoseRecord } from '../domain/records';

export interface ShareSnapshot {
    version: 1;
    mode: 'transfem' | 'transmasc';
    createdAt: number;
    timezone: string;
    events: Array<{
        route: string;
        ester: string;
        doseMG: number;
        timeH: number;
    }>;
    /** The modelled curve, pre-computed: timeH grid and pg/mL concentrations,
        sampled coarsely — a few hundred points draw the same line a few
        thousand would, in a fraction of the ciphertext. */
    curve: { timeH: number[]; concPGmL: number[] };
}

/**
 * Build the publishable projection. The curve points come pre-computed from
 * the caller because the simulation engine is a dynamic import the caller
 * already holds; re-importing here would be a second copy of the decision.
 */
export function buildSnapshot(
    doses: readonly DoseRecord[],
    curve: { timeH: readonly number[]; concPGmL: readonly number[] },
    mode: 'transfem' | 'transmasc',
): ShareSnapshot {
    return {
        version: 1,
        mode,
        createdAt: Date.now(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        events: doses.map((d) => ({
            route: d.payload.route,
            ester: d.payload.ester,
            doseMG: d.payload.doseMG,
            timeH: d.payload.timeH,
        })),
        curve: {
            timeH: Array.from(curve.timeH),
            concPGmL: Array.from(curve.concPGmL),
        },
    };
}

function toBase64Url(bytes: Uint8Array): string {
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array {
    const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

export interface SealedEnvelope {
    v: 1;
    alg: 'AES-256-GCM';
    iv: string;
    ct: string;
}

export interface SealResult {
    envelope: SealedEnvelope;
    /** The fragment half of the share URL: the raw key, base64url. */
    fragmentKey: string;
}

/** Encrypt the snapshot under a fresh single-use key. */
export async function sealSnapshot(snapshot: ShareSnapshot): Promise<SealResult> {
    const keyBytes = crypto.getRandomValues(new Uint8Array(32));
    // SAFETY: Uint8Array is a valid BufferSource at runtime; the cast exists
    // because TS's generic Uint8Array<ArrayBufferLike> no longer narrows to
    // the dom lib's BufferSource union (same friction as cloudCrypto.ts).
    const key = await crypto.subtle.importKey('raw', keyBytes as BufferSource, { name: 'AES-GCM' }, false, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plaintext = new TextEncoder().encode(JSON.stringify(snapshot));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext));
    return {
        envelope: { v: 1, alg: 'AES-256-GCM', iv: toBase64Url(iv), ct: toBase64Url(ct) },
        fragmentKey: toBase64Url(keyBytes),
    };
}

/** Decrypt on the reader's side. Throws — a wrong key or a tampered
    ciphertext are the same GCM authentication failure, indistinguishable by
    design. */
export async function openSnapshot(envelope: SealedEnvelope, fragmentKey: string): Promise<ShareSnapshot> {
    const keyBytes = fromBase64Url(fragmentKey);
    const key = await crypto.subtle.importKey('raw', keyBytes as BufferSource, { name: 'AES-GCM' }, false, ['decrypt']);
    const iv = fromBase64Url(envelope.iv);
    const ct = fromBase64Url(envelope.ct);
    const plaintext = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: iv as BufferSource },
        key,
        ct as BufferSource,
    );
    // GCM authentication passed, so this plaintext is exactly what the
    // sharer wrote — but a parse failure here means the writer was not this
    // app, which is a reader-facing corrupt-link error, not a crash.
    try {
        return JSON.parse(new TextDecoder().decode(plaintext)) as ShareSnapshot;
    } catch {
        throw new Error('share snapshot is not readable');
    }
}
