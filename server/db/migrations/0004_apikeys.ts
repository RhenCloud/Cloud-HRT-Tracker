/**
 * Migration 0004 — api keys and the multi-wrapped DEK.
 *
 * The shape follows the encryption architecture document: the database must
 * contain zero decryption material, so the api_keys table holds only the
 * hash of the auth half, and the wrapped_deks table holds only ciphertext.
 * The password wrapper of the existing model moves into wrapped_deks as
 * kind='password' — one mechanism, two kinds of wrapping key, instead of a
 * column for one and a table for the other.
 */
export const name = '0004_apikeys';

export const sql = `
CREATE TABLE api_keys (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    -- First characters of the full key, plaintext, so the owner can tell
    -- "the Claude Desktop key" from "the phone key" in the list. A prefix
    -- of a 256-bit secret is not a weakness — the remaining entropy is
    -- what does the work.
    key_prefix TEXT NOT NULL,
    -- SHA-256 of the AUTH half only. Fast hash because the key is strong;
    -- the enc half is never stored in any form.
    auth_hash TEXT NOT NULL UNIQUE,
    scopes TEXT NOT NULL,           -- JSON array of scope strings
    expires_at INTEGER,             -- epoch ms, NULL = no expiry
    last_used_at INTEGER,           -- epoch ms, audit surface for the owner
    created_at INTEGER NOT NULL,    -- epoch ms — a wall clock, not a sequence
    revoked_at INTEGER              -- epoch ms, NULL = active
);
CREATE INDEX idx_api_keys_user ON api_keys(user_id);

CREATE TABLE wrapped_deks (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,             -- 'password' | 'apikey'
    ref_id TEXT,                    -- api_keys.id when kind='apikey'
    salt TEXT NOT NULL,             -- base64 — per-wrap salt, because two
                                    -- keys coincidentally equal must not
                                    -- produce equal wrapped copies
    wrapped_dek TEXT NOT NULL,      -- base64: iv || AES-GCM(DEK)
    created_at INTEGER NOT NULL     -- epoch ms
);
CREATE INDEX idx_wrapped_deks_user ON wrapped_deks(user_id);
`;
