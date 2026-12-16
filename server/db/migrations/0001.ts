/**
 * Migration 0001 — schema v1. The SQL lives in a template string rather than
 * a `.sql` file because the Workers build cannot read files at runtime and
 * raw-import behaviour differs between nitro's two output presets; a string
 * in the bundle behaves identically on both. Backticks in the prose comments
 * are escaped for the template literal.
 */
export const name = '0001_schema_v1';

export const sql = `-- Hana Tracker schema v1.
--
-- Differences from the legacy Postgres schema, and why:
--
--   - All timestamps are unix hours (REAL). The client payload speaks unix
--     hours end to end; the legacy server converted to timestamptz at the
--     boundary and back, and every conversion was a place to be wrong by an
--     hour when a DST transition or a bad zone lookup got involved.
--   - Ids are TEXT everywhere. Record ids were already client-minted
--     structured strings in the legacy schema; making user ids text too means
--     one id shape across the whole database, and sqlite has no uuid type to
--     lose.
--   - No email, no OAuth, no passkeys, no TOTP — those were all dropped by
--     the legacy server in the end, and the rewrite starts from where the
--     legacy schema finished rather than replaying its history.
--   - supporters/afdian sync is a Phase 5 feature at best; push is Phase 3.
--     Their tables arrive with their features, in their own migrations.

-- One row per account. \`username\` is the login identifier: a self-chosen
-- account name, not an email address. There is no verification mail and no
-- address-recovery flow by design — nothing here should let a mail provider
-- become the gate on someone's medication history.
CREATE TABLE users (
    id                  TEXT PRIMARY KEY,
    username            TEXT NOT NULL UNIQUE
                        CHECK (username = trim(username) AND length(username) BETWEEN 1 AND 64),
    display_name        TEXT,
    password_hash       TEXT,
    password_set_at     REAL,
    -- The account's data key, wrapped by the key derived from the password.
    -- NULL only between account creation and first unlock — and since signup
    -- always sets a password in the rewrite, in practice never. The payload
    -- is a JSON blob the crypto module owns; the schema treats it as opaque.
    wrapped_dek         TEXT,
    failed_unlocks      INTEGER NOT NULL DEFAULT 0,
    locked_until        REAL,
    -- Change cursor for incremental sync: bumped once per write request,
    -- stamped onto every row that request touches.
    sync_version        INTEGER NOT NULL DEFAULT 0,
    created_at          REAL NOT NULL,
    updated_at          REAL NOT NULL
);

-- Browser logins. Durable on purpose: the product promise is that the server
-- does not sign anyone out, and a session held only in process memory dropped
-- every user on every restart. \`token_hash\` is SHA-256 of the bearer token,
-- so a dump of this table is not a set of usable logins.
CREATE TABLE sessions (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash    TEXT NOT NULL UNIQUE,
    persistent    INTEGER NOT NULL DEFAULT 0,
    created_at    REAL NOT NULL,
    last_seen_at  REAL NOT NULL,
    expires_at    REAL,
    user_agent    TEXT,
    ip            TEXT
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

-- Long-lived tokens for the MCP endpoint and other programmatic access.
CREATE TABLE api_tokens (
    id              TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name            TEXT NOT NULL,
    token_hash      TEXT NOT NULL UNIQUE,
    last_used_at    REAL,
    expires_at      REAL,
    created_at      REAL NOT NULL
);
CREATE INDEX idx_api_tokens_user ON api_tokens(user_id);

-- Per-account settings that are not clinical records: calibration choices,
-- the pharmacokinetic parameter overrides, weight with its own update stamp
-- (see the comment on body_weight_updated_at), and one opaque blob for UI
-- conveniences that must survive sync without pretending to be records.
CREATE TABLE user_settings (
    user_id             TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    body_weight_kg      REAL,
    -- Stamped by whichever side wrote the weight, so a weight typed into the
    -- settings screen is not undone by an export taken before it. Not the
    -- row's updated_at — every unrelated settings write bumps that one.
    body_weight_updated_at REAL,
    hrt_mode            TEXT NOT NULL DEFAULT 'transfem'
                        CHECK (hrt_mode IN ('transfem', 'transmasc')),
    calibration_method  TEXT NOT NULL DEFAULT 'mipd'
                        CHECK (calibration_method IN ('off', 'ekf', 'ou_kalman', 'mipd')),
    calibration_history TEXT NOT NULL DEFAULT 'retrospective'
                        CHECK (calibration_history IN ('forward', 'retrospective')),
    pk_params           TEXT,
    pk_params_updated_at REAL,
    timezone            TEXT,
    app_state           TEXT,
    updated_at          REAL NOT NULL
);

-- The record store. The key is (user_id, id), not id alone: the client's
-- scalar records use fixed names (scalar:weight, ...) that are unique per
-- account but not globally, which is exactly the collision the legacy
-- Postgres schema hit in the 2026-09-22 sync-failure report. Payloads are
-- ciphertext the client encrypts before upload — the server never sees
-- plaintext medical data it cannot use anyway.
CREATE TABLE records (
    id                 TEXT NOT NULL,
    user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    taken_at           REAL NOT NULL,
    category           TEXT NOT NULL DEFAULT 'dose',
    payload_encrypted  TEXT NOT NULL,
    sync_version       INTEGER NOT NULL DEFAULT 0,
    created_at         REAL NOT NULL,
    updated_at         REAL NOT NULL,
    PRIMARY KEY (user_id, id)
);
CREATE INDEX idx_records_user_taken_at ON records(user_id, taken_at DESC);
CREATE INDEX idx_records_user_category_taken_at ON records(user_id, category, taken_at DESC);
CREATE INDEX idx_records_user_sync_version ON records(user_id, sync_version, id);

-- Single-use guard rows for destructive operations: the deployment key the
-- first-boot setup consumes, and later anything else that must not be
-- repeatable. \`value\` is free-form per kind.
CREATE TABLE one_time_guards (
    kind        TEXT NOT NULL,
    value       TEXT NOT NULL,
    created_at  REAL NOT NULL,
    PRIMARY KEY (kind, value)
);
`;
