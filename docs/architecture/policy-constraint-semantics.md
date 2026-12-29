# Policy Constraint Semantics

Status: implemented for the next release line.

## Problem

Classifarr policies historically mixed two different ideas inside the same preset signal:

- scoring evidence: a signal boosts or lowers confidence,
- runtime constraints: a signal makes a destination incompatible.

That ambiguity is risky for broad libraries. A generic signal such as `Comedy` should help a comedy-related candidate, but it should not become deterministic proof of a specialized destination. Conversely, explicit constraints such as a strict family-safe rating boundary should block a candidate instead of merely reducing confidence.

The design goal is to keep policies advisory by default while giving operators an explicit, auditable way to declare hard compatibility constraints.

## Official Source Research

Research date: June 12, 2026.

- [NIST AI Risk Management Framework](https://www.nist.gov/itl/ai-risk-management-framework) recommends managing AI risks through validity, reliability, accountability, transparency, explainability, and secure operation. For Classifarr, deterministic constraints should be separated from probabilistic scoring so high-risk incompatibilities are explainable and repeatable.
- [NIST AI RMF 1.0 PDF](https://nvlpubs.nist.gov/nistpubs/ai/nist.ai.100-1.pdf) describes trustworthy AI characteristics such as valid, reliable, safe, secure, accountable, transparent, explainable, and interpretable. Policy constraint diagnostics directly support these properties for automated classification.
- [OWASP Top 10 for Large Language Model Applications](https://owasp.org/www-project-top-10-for-large-language-model-applications/) identifies risks around prompt injection, insecure output handling, training data poisoning, excessive agency, and overreliance. Classifarr should not let model or retrieval outputs override deterministic compatibility gates.
- [Open Policy Agent documentation](https://openpolicyagent.org/docs) describes offloading policy decision-making into a policy engine using structured data. Classifarr keeps this principle locally by evaluating explicit policy constraints outside weighted confidence scoring.
- [PostgreSQL JSON Types](https://www.postgresql.org/docs/current/datatype-json.html) documents JSONB support for structured configuration storage. Current policy signal JSON can carry explicit `strict`, `constraint`, `constraint_mode`, `runtime`, or `runtime_mode` semantics without a schema migration.
- [PostgreSQL Check Constraints](https://www.postgresql.org/docs/current/ddl-constraints.html) documents database-level boolean constraints. For this feature, runtime policy constraints remain application-level because they depend on media metadata and user policy JSON, not a single table row invariant.

## Recommendations

### 1. Keep Default Policy Signals Advisory

Signals should continue to score confidence unless an operator explicitly marks them as strict.

Pros:

- Avoids changing existing user policy behavior unexpectedly.
- Keeps broad genre signals useful as confidence contributors.
- Preserves current presets that are intentionally fuzzy.

Cons:

- Users must opt in when they want deterministic blocking behavior.

### 2. Add Explicit Strict Runtime Constraint Semantics

Support strict intent through existing `strict: true` and forward-compatible aliases: `constraint`, `constraint_mode`, `runtime`, or `runtime_mode` set to `strict`, `hard`, `required`, `exclude`, or `block`.

Pros:

- Preserves existing language strict behavior.
- Gives future UI/API work a clear vocabulary.
- Avoids database migration churn because signals are already JSONB.

Cons:

- The UI still needs a dedicated editor affordance so users do not hand-edit JSON.

### 3. Evaluate Constraints Separately From Score Math

Strict constraints should produce a bounded report with pass, fail, unknown, and not-applicable outcomes. Failures suppress candidates from ranking; unknown metadata does not hard-block.

Pros:

- Prevents deterministic incompatibilities from being hidden inside a weighted score.
- Avoids over-blocking when metadata is incomplete.
- Produces diagnostics that History and future replay tools can inspect.

Cons:

- A candidate with missing metadata may still require manual review instead of being automatically rejected.

### 4. Cover Multiple Signal Families

Strict constraints should work across genres, keywords, studios, language, media type, certifications, release year, vote average, and runtime.

Pros:

- Handles the real Family/R-rated failure shape.
- Lets niche libraries express real boundaries without relying on library names.
- Keeps constraints deterministic and testable.

Cons:

- More signal types require more targeted unit coverage.

## Final Stack

- Added `policyConstraintSemantics.mjs` as a pure ES module for deterministic constraint evaluation.
- Added `POLICY_CONSTRAINT_MODES` and `POLICY_CONSTRAINT_OUTCOMES` for bounded result vocabulary.
- Preserved advisory defaults; only explicit strict semantics are treated as runtime constraints.
- Evaluated strict constraints during policy evaluation and policy exclusion filtering.
- Added `policy_constraints` diagnostics to policy candidate diagnostics.
- Returned generic `constraintConflicts` alongside legacy `languageConflicts`.
- Kept unknown metadata non-blocking to avoid false negatives during sparse enrichment.
  See [Genres And Age Ratings](#genres-and-age-ratings) for what an unknown rating
  or genre does to a hard limit.

## Implemented Outcome

For a strict Family policy with `certifications: { mode: "max", max: "PG-13", strict: true }`, an `R` rated movie now produces:

- a deterministic `certification_above_max` conflict,
- `policy_constraint_conflict` in candidate suppression reasons,
- `negative_conflict` evidence class,
- exclusion from final ranking.

For a broad comedy signal with no strict semantics, the policy remains advisory. It can boost confidence, but it does not become a hard route.

## Genres And Age Ratings

Genres are compared by TMDB ID and age ratings by the age they stand for. The
tables are plain data in `server/src/utils/tmdbGenres.mjs` and
`server/src/utils/ageRatings.mjs`. A name or rating that is not in them is
**unknown**; it is never guessed.

**What cannot be compared:**

| Situation | Hard limit | Preference or avoid rule |
|-----------|------------|--------------------------|
| The rating is missing, is `NR`, or is not in the table | Unknown | Neutral score, no penalty |
| Ratings of two countries fall in the same age band, but not at the same age | Unknown | Neutral score, no penalty |
| The title's genres are missing, or one of them is not recognized | Unknown when the rule depends on it | Neutral score |
| TMDB has none of the required genres for the media type (for example Horror for TV) | The rule does not apply | Neutral score; does not rule the library out |
| TMDB has only some of the genres in a list that needs them all | Unknown, or broken when an available genre is missing | Neutral score, or no match when an available genre is missing |
| The rule names a genre nobody recognizes (a typo, or a media server's own genre) | A required name is unknown when nothing else in the list decides; an excluded name does not match, unless the title's genres are not all known, then it is unknown | No match, unless the title carries the same name |
| A TV genre is wider than the rule (Fantasy, and TMDB says Sci-Fi & Fantasy) | A required genre is met; an excluded genre is unknown | A wanted genre matches; an avoided genre has no effect |

**What an unknown hard limit does:** the title is not placed in that library
automatically. A library with a stored native intent stops being a candidate. A
library that uses presets stays visible for a person to choose, with the reason
`policy_constraint_unknown`. An unknown limit is therefore never read as passed,
and never reported as broken. To let unrated titles into a library with a hard
rating limit, list `NR` among the allowed ratings.

**What a purpose rule that cannot be checked does:** it counts as a neutral 50
when the scores of the rules are combined. It is never left out, because that
would raise the score of the rules that remain. A neutral score does not admit a
title, with one exception: a required list (`require_all`, `require_any` or
`include`) of recognized genres that TMDB never gives the media type. Such a rule
does not rule the library out, also not when every rule must match. The other
rules decide. Preferences and unrecognized names have no exception.

A library that is only considered because of that exception, or because a hard
genre limit did not apply, carries the reason `policy_rule_not_checkable`. A
title is never placed there automatically, however low the automatic threshold
is: a person chooses. The policy editor names the genres that cannot be checked.

**Rating country:** TMDB ratings are read for the country chosen in
**Settings → Metadata → TMDB**, then for the United States. The country is
stored with the rating. A rating without a country is read as a US rating
first, then as a plain age, then as a rating on which all listed countries agree.

## Security and Privacy Boundaries

- Constraint diagnostics store bounded scalar values only.
- No prompts, raw provider responses, API keys, headers, embeddings, or full metadata payloads are persisted.
- Strict constraints are local deterministic checks and do not invoke AI providers.
- Missing metadata is reported as `unknown`, not treated as a hard failure.

## Validation

Start each check from the repository root.

Focused validation:

```bash
node scripts/run-jest.mjs --testPathPatterns="policyConstraintSemantics|policyExclusionService|policyCandidateDiagnostics|policyEngine.presetSemantics|policyEngine.scoringFunctions" --runInBand --no-coverage
```

## Follow-Up Design Items

1. Policy constraint UI editor

   Intent: expose strict/advisory runtime behavior in policy and preset editors without requiring JSON edits.

   Platform improvement: fewer misconfigured policies, safer library boundaries, and clearer operator intent.

2. Policy replay harness

   Intent: replay saved classification incidents against current deterministic policy/profile/RAG logic without AI calls.

   Platform improvement: verifies that new scoring and constraint rules keep historical incidents fixed.

3. Constraint conflict observability in History

   Intent: render `policy_constraints` and `constraintConflicts` in the History detail modal.

   Platform improvement: makes strict candidate suppression understandable from the UI without PostgreSQL queries.
