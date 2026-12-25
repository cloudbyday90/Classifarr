-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0
-- classifarr-migration: class=additive
-- Records which version of the embedding text a stored vector was built from.
--
-- Older rows were built from text that ended with the name of the library the
-- title was placed in. They keep NULL here, which means "built before versions
-- were recorded", and stay searchable until the background rebuild replaces
-- each one with a vector built from the current text.
--
-- A nullable column without a default changes only the catalog, so existing rows
-- are neither rewritten nor scanned. There is no index: the rebuild reads the
-- table in small batches and the vectors themselves are stored out of line.

ALTER TABLE public.classification_embeddings
    ADD COLUMN IF NOT EXISTS text_format_version smallint;

COMMENT ON COLUMN public.classification_embeddings.text_format_version IS
    'Version of the embedding text this vector was built from. NULL means the row predates recorded versions and is rebuilt in the background.';
