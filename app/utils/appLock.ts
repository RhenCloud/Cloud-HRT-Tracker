/**
 * App lock — a screen privacy boundary, and honest about exactly that.
 *
 * WHAT THIS IS: protection against casual physical access — a family member
 * picking up an unlocked laptop, a coworker glancing at a screen. The lock
 * covers the UI and nothing else.
 *
 * WHAT THIS IS NOT: an encryption boundary. The local IndexedDB is plaintext
 * by architectural decision (see docs/encryption-architecture.md), and anyone
 * with DevTools can read it regardless of this lock. The legacy app's lock
 * was a real cryptographic gate (Android Keystore + biometrics); the web has
 * no equivalent hardware primitive, so this module does not pretend. The
 * settings UI states this distinction next to the toggle, because a lock
 * screen that implies encryption is worse than no lock screen.
 *
 * DESIGN:
 * - The PIN is never stored. A PBKDF2-HMAC-SHA256 hash with a random salt
 *   is stored in localStorage — plaintext storage for a verifier is fine
 *   because the verifier protects the screen, not the data.
 * - Locking is manual (lock now) or automatic after a timeout with no
 *   interaction. The deadline lives in localStorage so a reload does not
 *   reset the clock — a lock that forgets itself on refresh is not a lock.
 * - Forgotten PIN: there is no recovery, because there is nothing TO recover
 *   — the PIN gates nothing of value. The escape hatch wipes local data and
 *   re-syncs from the server. This is stated on the lock screen itself.
 */

const HASH_KEY = 'hana-lock-hash';
const SALT_KEY = 'hana-lock-salt';
const DEADLINE_KEY = 'hana-lock-deadline';
const ENABLED_KEY = 'hana-lock-enabled';

const PBKDF2_ITERATIONS = 120000;

async function derivePinHash(pin: string, salt: Uint8Array): Promise<string> {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
        { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: PBKDF2_ITERATIONS },
        key,
        256,
    );
    return btoa(String.fromCharCode(...new Uint8Array(bits)));
}

export const appLock = {
    isEnabled(): boolean {
        return localStorage.getItem(ENABLED_KEY) === '1';
    },

    /** Whether the lock screen must be up right now: enabled and either the
        deadline passed or a manual lock was requested (deadline in the past). */
    isLocked(): boolean {
        if (!this.isEnabled()) return false;
        const deadline = Number(localStorage.getItem(DEADLINE_KEY) ?? '0');
        return deadline <= Date.now();
    },

    async setPin(pin: string): Promise<void> {
        const salt = crypto.getRandomValues(new Uint8Array(16));
        const hash = await derivePinHash(pin, salt);
        localStorage.setItem(SALT_KEY, btoa(String.fromCharCode(...salt)));
        localStorage.setItem(HASH_KEY, hash);
        localStorage.setItem(ENABLED_KEY, '1');
        this.touch(0); // locked until first successful unlock
    },

    async verifyPin(pin: string): Promise<boolean> {
        const saltB64 = localStorage.getItem(SALT_KEY);
        const expected = localStorage.getItem(HASH_KEY);
        if (!saltB64 || !expected) return false;
        const salt = Uint8Array.from(atob(saltB64), (c) => c.charCodeAt(0));
        const actual = await derivePinHash(pin, salt);
        return actual === expected;
    },

    /** Arm the automatic lock: lock after `minutes` of wall time. Called on
        user activity and on unlock. minutes=0 means locked NOW. */
    touch(minutes: number): void {
        localStorage.setItem(DEADLINE_KEY, String(Date.now() + minutes * 60000));
    },

    lockNow(): void {
        localStorage.setItem(DEADLINE_KEY, '0');
    },

    disable(): void {
        localStorage.removeItem(ENABLED_KEY);
        localStorage.removeItem(HASH_KEY);
        localStorage.removeItem(SALT_KEY);
        localStorage.removeItem(DEADLINE_KEY);
    },
};
