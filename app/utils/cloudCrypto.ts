/**
 * Client-side cloud encryption — the byte-for-byte format of the legacy
 * app's `encryptCloudPayload`/`deriveCloudKey` pair.
 *
 * ── What this is, and what it is not ─────────────────────────────────────
 *
 * Records are encrypted on this device before sync ever sees them, under a
 * data key (DEK) the server stores only as a ciphertext wrapped by a key
 * (KEK) derived from the user's password. The server never holds the DEK in
 * the clear in the rewrite's Phase 3 design — the legacy "server wrapper"
 * existed for server-side features (sharing, MCP) that re-encrypt on demand,
 * and it arrives only when those features do. Until then the honest claim is
 * the strong one: **the operator cannot read record payloads from the
 * database**. It is still not end-to-end encryption in the formal sense —
 * the key derivation happens in served JavaScript, so a malicious deploy
 * could capture the password at login. That distinction is exactly why the
 * README's honesty clause stays.
 *
 * ── Format ───────────────────────────────────────────────────────────────
 *
 * PBKDF2-SHA256, 600 000 iterations, salt `hrt-cloud-v1:<userId>` — these
 * numbers are not a choice, they are the compatibility contract with every
 * wrapped DEK the legacy service ever minted. AES-256-GCM with a 96-bit
 * random IV; the bundle is `{cloud: 1, iv, data}`, both base64.
 *
 * WebCrypto is available in both the browser and the nitro server runtime
 * (node ≥ 20 and workers both expose globalThis.crypto.subtle), so this one
 * module serves the client and any future server-side re-wrap.
 */

export interface CloudBundle {
    cloud: 1;
    iv: string;
    data: string;
}

function buffToBase64(bytes: Uint8Array): string {
    // btoa exists in browsers and workers but not plain node; Buffer exists in
    // node and (through nitro's nodejs_compat) in workers. Use whichever the
    // runtime provides — the output is the same alphabet either way.
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);
    return btoa(binary);
}

function base64ToBuff(b64: string): Uint8Array {
    if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

async function importRawAesKey(rawKeyB64: string): Promise<CryptoKey> {
    return crypto.subtle.importKey(
        'raw',
        base64ToBuff(rawKeyB64) as BufferSource,
        { name: 'AES-GCM' },
        false,
        ['encrypt', 'decrypt'],
    );
}

/**
 * Derive the key-encryption key from the password. The salt is the user's
 * stable id, so the key is consistent across devices and survives username
 * changes; a password change re-derives a different key, which is exactly
 * why the DEK is wrapped rather than derived — re-wrapping one row beats
 * re-encrypting a history.
 */
export async function deriveCloudKey(password: string, userId: string, salt?: string): Promise<string> {
    const enc = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey(
        'raw',
        enc.encode(password),
        { name: 'PBKDF2' },
        false,
        ['deriveKey'],
    );
    const key = await crypto.subtle.deriveKey(
        {
            name: 'PBKDF2',
            salt: enc.encode(salt ?? `hrt-cloud-v1:${userId}`) as BufferSource,
            iterations: 600000,
            hash: 'SHA-256',
        },
        keyMaterial,
        { name: 'AES-GCM', length: 256 },
        true,
        ['encrypt', 'decrypt'],
    );
    const raw = await crypto.subtle.exportKey('raw', key);
    return buffToBase64(new Uint8Array(raw));
}

export function isCloudEncrypted(obj: unknown): obj is CloudBundle {
    return !!obj
        && typeof obj === 'object'
        && (obj as CloudBundle).cloud === 1
        && typeof (obj as CloudBundle).iv === 'string'
        && typeof (obj as CloudBundle).data === 'string';
}

export async function encryptCloudPayload(plaintext: string, rawKeyB64: string): Promise<CloudBundle> {
    const key = await importRawAesKey(rawKeyB64);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: iv as BufferSource },
        key,
        new TextEncoder().encode(plaintext),
    );
    return {
        cloud: 1,
        iv: buffToBase64(iv),
        data: buffToBase64(new Uint8Array(encrypted)),
    };
}

export async function decryptCloudPayload(bundle: unknown, rawKeyB64: string): Promise<string | null> {
    try {
        if (!isCloudEncrypted(bundle)) return null;
        const key = await importRawAesKey(rawKeyB64);
        const decrypted = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: base64ToBuff(bundle.iv) as BufferSource },
            key,
            base64ToBuff(bundle.data) as BufferSource,
        );
        return new TextDecoder().decode(decrypted);
    } catch {
        // A wrong key must not throw through the sync path — it means the row
        // belongs to a different wrapping, and the honest answer is "cannot
        // read", not a crash mid-sync.
        return null;
    }
}

/** Mint a fresh DEK. Random, 256-bit, base64 — same shape deriveCloudKey returns. */
export function mintDek(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    return buffToBase64(bytes);
}
