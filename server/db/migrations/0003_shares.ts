/**
 * Migration 0003 — the shares table.
 *
 * A share is a bearer credential in a URL, which is what shapes the columns:
 *
 *   - `token_hash`, not the token. The token is 256 bits of entropy, so plain
 *     SHA-256 is the right hash (slow KDFs exist to protect weak secrets, not
 *     strong ones). A database dump must not hand over working links.
 *   - `sealed` is opaque ciphertext: AES-256-GCM under a key that travels
 *     only in the link's URL fragment, which browsers never send to servers.
 *     The server is a dead drop, exactly as with the sync records.
 *   - `expires_at` is NOT NULL — a share that cannot lapse is a disclosure
 *     waiting to happen. Expiry is checked on read, not swept in the
 *     background, so a lapsed link is refused even if nothing ever cleans up.
 *   - `failed_attempts`/`locked_until` are the password-guessing brake: the
 *     share password is the one low-entropy secret in the system, so wrong
 *     answers must cost time, and the cost lives server-side where the client
 *     cannot talk it out of enforcing it.
 */
export const name = '0003_shares';

export const sql = `
CREATE TABLE shares (
    id             TEXT PRIMARY KEY,
    user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash     TEXT NOT NULL UNIQUE,
    password_hash  TEXT,
    sealed         TEXT NOT NULL,
    mode           TEXT,
    created_at     INTEGER NOT NULL,
    updated_at     INTEGER NOT NULL,
    expires_at     INTEGER NOT NULL,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until   INTEGER
);
CREATE INDEX idx_shares_user ON shares(user_id);
`;
