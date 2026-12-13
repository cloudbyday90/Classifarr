-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0
-- classifarr-migration: class=additive
-- Saved state of upgrade preparation work: background key backfills and
-- reference reconciliation, later the pre-contract dump mirror, the contract
-- gate record, the upgrade readiness checks and backup rehearsal, and the pre-update backup restore. One row per unit of work, keyed by kind and a stable work key (a
-- reference manifest id or a contract file name). The natural composite key adds
-- no sequence, so the table never joins the key replacement set. It is
-- operational state, not configuration, and is not part of the configuration
-- backup. See docs/architecture/uuidv7-reconciler-design.md.
--
-- backfill_ceiling is written once, by the expand file that adds a table's uid
-- (now() - 1 ms in that transaction), and is never changed afterwards. The
-- reconciler reuses it for every backfilled row and never reads its own clock
-- for it. A key backfill row therefore cannot exist without one.
--
-- resume_after is the reconciler's own keyset position over the enrolled table,
-- written in the same transaction as the batch it describes. revision changes on
-- every status transition, so an administrator action names the attempt it saw.

CREATE TABLE IF NOT EXISTS public.schema_upgrade_work (
    work_kind text NOT NULL,
    work_key text NOT NULL,
    domain text NOT NULL,
    status text NOT NULL DEFAULT 'pending',
    rows_total bigint,
    rows_done bigint NOT NULL DEFAULT 0,
    rows_unresolved bigint NOT NULL DEFAULT 0,
    resume_after jsonb,
    backfill_ceiling timestamptz,
    reason_id text,
    attempts integer NOT NULL DEFAULT 0,
    revision bigint NOT NULL DEFAULT 0,
    last_fill_at timestamptz,
    verified_at timestamptz,
    started_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    CONSTRAINT schema_upgrade_work_pkey PRIMARY KEY (work_kind, work_key),
    CONSTRAINT schema_upgrade_work_kind_check CHECK (
        work_kind IN ('key_backfill', 'reference_reconcile', 'pre_contract_dump', 'contract_gate', 'upgrade_readiness',
            'pre_contract_restore')),
    CONSTRAINT schema_upgrade_work_status_check CHECK (
        status IN ('pending', 'running', 'paused', 'complete', 'failed', 'cancelled')),
    CONSTRAINT schema_upgrade_work_key_check CHECK (work_key ~ '^[A-Za-z0-9_.+:-]{1,200}$'),
    CONSTRAINT schema_upgrade_work_domain_check CHECK (domain ~ '^[a-z][a-z0-9_]{0,62}$'),
    CONSTRAINT schema_upgrade_work_reason_check CHECK (reason_id IS NULL OR reason_id ~ '^[a-z][a-z0-9_]{1,63}$'),
    CONSTRAINT schema_upgrade_work_counts_check CHECK (
        rows_done >= 0 AND rows_unresolved >= 0 AND attempts >= 0 AND revision >= 0
        AND (rows_total IS NULL OR rows_total >= 0)),
    CONSTRAINT schema_upgrade_work_ceiling_check CHECK ((work_kind = 'key_backfill') = (backfill_ceiling IS NOT NULL)),
    CONSTRAINT schema_upgrade_work_resume_check CHECK (
        resume_after IS NULL OR (jsonb_typeof(resume_after) = 'object' AND pg_column_size(resume_after) <= 2048)),
    -- Complete means a verification that started after the last fill batch.
    CONSTRAINT schema_upgrade_work_complete_check CHECK (
        status <> 'complete' OR (verified_at IS NOT NULL AND completed_at IS NOT NULL
            AND (last_fill_at IS NULL OR verified_at > last_fill_at)))
);

COMMENT ON TABLE public.schema_upgrade_work IS
    'Saved upgrade preparation state (key backfill, reference reconcile, dump mirror, contract gate, upgrade readiness, pre-update backup restore). Operational; not in the configuration backup and never a key replacement target.';
COMMENT ON COLUMN public.schema_upgrade_work.backfill_ceiling IS
    'Key backfill only: the expand transaction''s now() - 1 ms, written once by the expand file. Every backfilled uid is clamped to it; the reconciler never substitutes its own clock.';
COMMENT ON COLUMN public.schema_upgrade_work.resume_after IS
    'Reconciler keyset position over the enrolled table, saved with each committed batch. Not a link; never resolved after contract.';
COMMENT ON COLUMN public.schema_upgrade_work.revision IS
    'Changes on every status transition. Pause and resume name the revision they saw, so a late or repeated request cannot act on a newer attempt.';
