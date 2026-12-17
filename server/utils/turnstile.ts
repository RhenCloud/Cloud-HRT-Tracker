/**
 * Cloudflare Turnstile verification for account creation.
 *
 * Three checks, and the third is the one people forget — the design is
 * carried over from the legacy audit verbatim:
 *
 *   1. `success` is true — the token is genuine and unused.
 *   2. `action` matches, so a token minted for one form cannot be replayed
 *      against another.
 *   3. `hostname` is on the allowlist, so a token solved on an attacker's
 *      page embedding the same site key is refused.
 *
 * A failure is one flat 403 with no detail: telling a caller which check
 * failed tells them how to defeat it.
 *
 * Unconfigured means skipped, not faked — a self-hosted instance with no
 * widget simply does not enforce the gate, and the test suite runs that way.
 */
import type { H3Event } from 'h3';
import { createError } from 'h3';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const VERIFY_TIMEOUT_MS = 10_000;

interface TurnstileConfig {
    secretKey: string;
    hostnames: string[];
}

function turnstileConfig(event: H3Event): TurnstileConfig | null {
    const config = useRuntimeConfig(event);
    const ts = (config.hana as { turnstileSecretKey?: string; turnstileHostnames?: string } | undefined);
    if (!ts?.turnstileSecretKey) return null;
    return {
        secretKey: ts.turnstileSecretKey,
        hostnames: (ts.turnstileHostnames ?? '').split(',').map((h) => h.trim()).filter(Boolean),
    };
}

export async function verifyTurnstile(
    event: H3Event,
    token: string | undefined,
    action: string,
): Promise<void> {
    const config = turnstileConfig(event);
    if (!config) return; // unconfigured: the gate does not exist, by design
    const denied = createError({ statusCode: 403, statusMessage: 'verification failed' });
    if (!token) throw denied;

    interface SiteverifyResponse {
        success?: boolean;
        action?: string;
        hostname?: string;
    }
    let body: SiteverifyResponse;
    try {
        body = await $fetch<SiteverifyResponse>(SITEVERIFY_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                secret: config.secretKey,
                response: token,
            }).toString(),
            signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
        });
    } catch {
        throw denied;
    }
    if (body.success !== true) throw denied;
    if (body.action !== action) throw denied;
    if (config.hostnames.length > 0 && !config.hostnames.includes(body.hostname ?? '')) throw denied;
}
