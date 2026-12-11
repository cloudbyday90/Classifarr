-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0
-- classifarr-migration: class=additive
-- Deterministic UUIDv7 constructor for backfilling existing rows. Expand files
-- and the background reconciler call it; it is never a column default. New rows
-- use uuidv7(). See docs/architecture/uuidv7-backfill-constructor-design.md for
-- the caller pattern: callers clamp the instant to the backfill ceiling, number
-- rows from 0 within each clamped millisecond by legacy id, and pass 6 random
-- bytes. The resulting order is display convenience only, never commit or
-- replay authority.
--
-- Layout (RFC 9562): 48-bit Unix milliseconds | version 7 | ordinal bits 31..20
-- (rand_a) | variant 10 | ordinal bits 19..0 | low 42 bits of the entropy.
-- The function reads no clock and no setting, so IMMUTABLE is honest: the
-- instant is read in UTC explicitly, never in the session time zone.

CREATE OR REPLACE FUNCTION public.classifarr_backfill_uuidv7(created_at timestamptz, ordinal bigint, entropy bytea)
RETURNS uuid
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
DECLARE
    unix_ms bigint;
    random_bits bigint;
BEGIN
    IF created_at IS NULL OR ordinal IS NULL OR entropy IS NULL THEN
        RAISE EXCEPTION 'classifarr_backfill_uuidv7 arguments must not be NULL; pass the backfill ceiling for a missing creation time'
            USING ERRCODE = '22004';
    END IF;
    IF NOT isfinite(created_at) THEN
        RAISE EXCEPTION 'classifarr_backfill_uuidv7 created_at must be finite'
            USING ERRCODE = '22008';
    END IF;
    unix_ms := floor(extract(epoch FROM created_at AT TIME ZONE 'UTC') * 1000)::bigint;
    IF unix_ms < 0 OR unix_ms > 281474976710655 THEN
        RAISE EXCEPTION 'classifarr_backfill_uuidv7 created_at % is outside the 48-bit Unix millisecond range', created_at
            USING ERRCODE = '22008';
    END IF;
    IF ordinal < 0 OR ordinal > 4294967295 THEN
        RAISE EXCEPTION 'classifarr_backfill_uuidv7 ordinal % is outside 0 to 4294967295; it never wraps into the next millisecond', ordinal
            USING ERRCODE = '22003';
    END IF;
    IF octet_length(entropy) <> 6 THEN
        RAISE EXCEPTION 'classifarr_backfill_uuidv7 entropy must be exactly 6 bytes, got %', octet_length(entropy)
            USING ERRCODE = '22023';
    END IF;
    random_bits := ('x' || encode(entropy, 'hex'))::bit(48)::bigint & 4398046511103;
    RETURN (
        lpad(to_hex(unix_ms), 12, '0')
        || to_hex(28672 | (ordinal >> 20))
        || to_hex(32768 | ((ordinal >> 6) & 16383))
        || lpad(to_hex(((ordinal & 63) << 42) | random_bits), 12, '0')
    )::uuid;
END;
$$;

COMMENT ON FUNCTION public.classifarr_backfill_uuidv7(timestamptz, bigint, bytea) IS
    'Backfill-only UUIDv7: Unix millisecond of created_at (UTC), a 0-based per-millisecond ordinal (0 to 4294967295, never wraps) and 6 entropy bytes. Never a column default. Its order is display convenience only, not commit or replay authority.';
