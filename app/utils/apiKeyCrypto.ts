/**
 * Client-side api key minting — the mirror of server/utils/keyCrypto.
 *
 * The browser does everything: mint the key, stretch the enc half, wrap the
 * DEK it already holds, and hand the server only the hash-side artifacts.
 * The server learns the full key in the create request — unavoidable and
 * documented — but what persists there is ciphertext and a fast hash, which
 * is the entire point of the separation.
 *
 * WebCrypto, not node:crypto: this module runs where the DEK lives.
 */

function buffToBase64(bytes: Uint8Array): string {
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
}

function base64ToBuff(b64: string): Uint8Array {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

const HKDF_INFO = 'hana-kek-v1';

export interface MintedKey {
    /** The full key string — shown once, never stored anywhere client-side
        either: the owner copies it into whatever client will use it. */
    key: string;
    /** base64(iv||ct||tag) — the DEK wrapped under this key's KEK. */
    wrappedDek: string;
    /** base64(16 random bytes) — the wrap's HKDF salt. */
    wrapSalt: string;
}

/**
 * Mint a key and wrap the given DEK for it.
 *
 * `dekB64` is the raw DEK, base64 — the same shape cloudCrypto uses. HKDF
 * here is the WebCrypto two-step (import as HKDF key material, derive bits),
 * byte-identical to the server's hkdfSync because both are RFC 5869 over
 * SHA-256: the standard is the compatibility contract.
 */
export async function mintApiKeyAndWrap(dekB64: string): Promise<MintedKey> {
    const a = crypto.getRandomValues(new Uint8Array(24));
    const b = crypto.getRandomValues(new Uint8Array(24));
    // Separator is '.', not '_': underscore is itself a base64url character
    // and would shatter the halves under split — the server's parse contract.
    const key = `hrt.${buffToBase64(a).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')}.${buffToBase64(b).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')}`;

    // base64url of exactly 24 bytes is 32 chars with no padding — the shape
    // parseApiKey validates on the server.
    const encHalfB64Url = key.split('.')[2]!;
    // SAFETY: base64url → base64 conversion for decoding key material. The
    // character set translation is total for any string this module minted.
    const encBytes = base64ToBuff(encHalfB64Url.replaceAll('-', '+').replaceAll('_', '/'));

    const salt = crypto.getRandomValues(new Uint8Array(16));
    const hkdfKey = await crypto.subtle.importKey('raw', encBytes as BufferSource, 'HKDF', false, ['deriveBits']);
    const kekBits = await crypto.subtle.deriveBits(
        {
            name: 'HKDF',
            hash: 'SHA-256',
            salt: salt as BufferSource,
            info: new TextEncoder().encode(HKDF_INFO) as BufferSource,
        },
        hkdfKey,
        256,
    );

    const dekBytes = base64ToBuff(dekB64);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const aesKey = await crypto.subtle.importKey('raw', kekBits, { name: 'AES-GCM' }, false, ['encrypt']);
    const ct = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: iv as BufferSource },
        aesKey,
        dekBytes as BufferSource,
    );

    // Layout matches the server's compact form: iv || ciphertext+tag, one
    // base64 blob. WebCrypto appends the tag to the ciphertext, which is
    // exactly the server's expectation.
    const blob = new Uint8Array(iv.length + ct.byteLength);
    blob.set(iv, 0);
    blob.set(new Uint8Array(ct), iv.length);

    return {
        key,
        wrappedDek: buffToBase64(blob),
        wrapSalt: buffToBase64(salt),
    };
}
