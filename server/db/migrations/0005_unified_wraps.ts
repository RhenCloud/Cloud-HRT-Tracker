/**
 * Migration 0005 — move the password wrap into wrapped_deks.
 *
 * The v2 architecture has one wrapping mechanism with two kinds of key, and
 * a schema that keeps the password copy in a users column while api key
 * copies live in a table is exactly the "a column for one and a table for
 * the other" asymmetry the design document rules out. The move is a copy,
 * not a re-wrap: the wrapped blob itself is untouched because the KEK that
 * produced it is unchanged.
 *
 * Two format notes that live here because this is where they become true:
 *
 *   - The salt for a password wrap is not random — the client derives the
 *     KEK with PBKDF2 against `hrt-cloud-v1:<userId>`, and cannot ask the
 *     server for a salt it has never seen. The row stores base64 of that
 *     deterministic salt string, so the column stays honest (it is the salt)
 *     while remaining meaningless without the password.
 *   - The blob formats differ by kind, deliberately: password wraps are the
 *     client's JSON CloudBundle ({cloud, iv, data}) because the browser
 *     produced them; apikey wraps are the server's compact base64(iv||ct||tag)
 *     because keyCrypto produced them. Both are opaque to the schema, and the
 *     kind column says which reader applies.
 *
 * sqlite cannot drop a column before 3.35 without a table rebuild, and both
 * drivers speak a recent enough sqlite for DROP COLUMN — D1 tracks sqlite
 * upstream, node:sqlite is the system library. The destructive half of this
 * migration is acceptable because the rewrite has no migration obligations
 * beyond itself: the column's content has just been copied.
 */
export const name = '0005_unified_wraps';

export const sql = `
INSERT INTO wrapped_deks (id, user_id, kind, ref_id, salt, wrapped_dek, created_at)
SELECT
    'wrap-pw-' || id,
    id,
    'password',
    NULL,
    -- The deterministic PBKDF2 salt string itself. The client never reads
    -- this column — its derivation is hardcoded — but the schema stays
    -- honest: what is stored is the actual salt, not a marker. Format
    -- differs from apikey rows (random base64) and the kind column says
    -- which reader applies.
    'hrt-cloud-v1:' || id,
    wrapped_dek,
    unixepoch() * 1000
FROM users
WHERE wrapped_dek IS NOT NULL;

ALTER TABLE users DROP COLUMN wrapped_dek;
`;
