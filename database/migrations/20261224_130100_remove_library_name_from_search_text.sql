-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0
-- classifarr-migration: class=additive
-- Builds the keyword search text of a title from the title itself only: its
-- name, genres and keywords.
--
-- The text also held the name of the library the title was placed in and the
-- classification method. A genre in a search therefore matched every title in a
-- library whose name contains that word, and ordinary title words matched parts
-- of a method name.
--
-- The rule lives in one function, so the trigger and the background refresh
-- cannot disagree about it. New and changed rows use it from now on. Existing
-- rows are not rewritten here: that takes time in proportion to the table and
-- would hold up the start of the app. The app refreshes them in small batches
-- when it is idle, and both forms of the text stay searchable meanwhile.

CREATE OR REPLACE FUNCTION public.classification_search_text(title text, metadata jsonb)
RETURNS tsvector
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT to_tsvector('pg_catalog.english',
        COALESCE(title, '') || ' ' ||
        public.extract_jsonb_name_text(metadata->'genres') || ' ' ||
        public.extract_jsonb_name_text(metadata->'keywords')
    )
$$;

COMMENT ON FUNCTION public.classification_search_text(text, jsonb) IS
    'Keyword search text of a classified title: name, genres and keywords. It never contains a library name or a classification method.';

CREATE OR REPLACE FUNCTION public.update_classification_search_text()
RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    NEW.search_text := public.classification_search_text(NEW.title, NEW.metadata);
    RETURN NEW;
END;
$$;
