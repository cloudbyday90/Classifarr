-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0
-- classifarr-migration: class=additive
-- Three more ways in which a title can be placed. All of them use what the libraries already hold, and only for a
-- library that an administrator turned this on for. The list of allowed methods only grows.
ALTER TABLE classification_history
    DROP CONSTRAINT IF EXISTS classification_history_method_check;

ALTER TABLE classification_history
    ADD CONSTRAINT classification_history_method_check CHECK (
        method IN (
            'existing_media',
            'manual_correction',
            'manual_classification',
            'exact_match',
            'learned_pattern',
            'source_library',
            'policy_auto',
            'policy_prompt',
            'policy_recheck',
            'ai_verified',
            'ai_analysis',
            'ai_rerun',
            'signal_calculation',
            'fallback',
            'queued_for_retry',
            'custom_rule',
            'rule_match',
            'ai_fallback',
            'holiday_detection',
            'library_rule',
            'rag_improved',
            'authoritative_source_library',
            'policy_engine',
            'policy_candidate_adjudication',
            'library_contents',
            'only_possible_library',
            'library_tie_rule'
        )
    );
