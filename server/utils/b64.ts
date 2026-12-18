/**
 * Runtime-agnostic base64url — no Buffer, no atob, because this code runs in
 * both node-server and Cloudflare Workers and neither global is guaranteed in
 * both. Hand-rolled because the alphabet is forty lines of arithmetic, not a
 * dependency.
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function buildLookup(): Int16Array {
    const table = new Int16Array(128).fill(-1);
    for (let i = 0; i < ALPHABET.length; i++) table[ALPHABET.charCodeAt(i)] = i;
    return table;
}
const LOOKUP = buildLookup();

/** Encode bytes as base64url (unpadded, as every RFC 8291/8292 field is). */
export function b64urlEncode(bytes: Uint8Array): string {
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
        const b0 = bytes[i]!;
        const b1 = i + 1 < bytes.length ? bytes[i + 1]! : 0;
        const b2 = i + 2 < bytes.length ? bytes[i + 2]! : 0;
        out += ALPHABET[b0 >> 2]!;
        out += ALPHABET[((b0 & 3) << 4) | (b1 >> 4)]!;
        out += i + 1 < bytes.length ? ALPHABET[((b1 & 15) << 2) | (b2 >> 6)]! : '';
        out += i + 2 < bytes.length ? ALPHABET[b2 & 63]! : '';
    }
    // The arithmetic above is standard base64; the url-safe variant differs
    // in exactly two characters and drops padding.
    return out.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** Decode base64url (padding optional) or throw — malformed input is a bug
    in whoever stored it, and the caller decides the blast radius. */
export function b64urlDecode(text: string): Uint8Array {
    const clean = text.replaceAll('-', '+').replaceAll('_', '/').replace(/=+$/, '');
    const out = new Uint8Array(Math.floor((clean.length * 3) / 4) + 1);
    let acc = 0;
    let bits = 0;
    let written = 0;
    for (let i = 0; i < clean.length; i++) {
        const code = clean.charCodeAt(i);
        const value = code < 128 ? LOOKUP[code]! : -1;
        if (value < 0) throw new Error('invalid base64url input');
        acc = (acc << 6) | value;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out[written++] = (acc >> bits) & 0xff;
        }
    }
    return out.subarray(0, written);
}
