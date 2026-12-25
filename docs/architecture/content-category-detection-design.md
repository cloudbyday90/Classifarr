# Content-type detection and the legacy confidence path: evaluation and specification

> Approved 2026-12-24 as part of [the plan](library-contents-routing-plan.md), which governs where the two disagree.
> Figures are from one installation and are supporting evidence only. Study scripts were temporary and are not in the repository.
> The code described here is commit 755a490aa. The automatic routes that needed a local Ollama model were removed later that day.

Date: 2026-12-24, revised the same day after the owner's review. Author: evaluator agent.
Status: direction settled (section 14); decisions 5, 6, 7 and 9-12 are open. Section 15 (installation independence)
was added in the revision and changed sections 5.3, 11 and 14; where an older passage and section 15 disagree,
section 15 governs.
Scope: `server/src/services/contentTypeAnalyzer.mjs` and its consumers; `confidenceCalculationEngine.mjs`,
`confidenceCalculator.mjs`, their defaults, stored settings and the legacy signal path.
Out of scope (sibling spec): `policyEngineEvaluation.mjs`, `policyEngineSignalScoring.mjs`, `policyEngineSourceScoring.mjs`.
Dependencies on that spec are listed in section 12.

Every claim is marked **[measured]** (a script or query was run; numbers are from the local container's 7,628 items),
**[code]** (read in the repository at commit `755a490aa`, with file:line), or **[judgment]**.
Evaluation scripts: a temporary folder (see its `README.md`).
The private extract was deleted after the run; the scripts regenerate it with a read-only query.

Per `CLAUDE.md`, behaviour changes go through the repository's planning workflow and the owner's confirmation before
implementation. This document is the input to that step. Production runs v0.50.0-beta under observation until
2026-12-31; no unit below needs a release before then, and none should ship before the observation closes.

---

## 1. Summary

1. **The detector almost never reports anything.** At the default minimum of 75 it reports a best match for 73 of
   7,628 items (1.0%) when given full catalogue metadata, and for 3 of 7,628 (0.04%) with the input the media sync
   actually passes. Three of nine detectors (holiday, halloween, documentary) cannot reach 75 at all. **[measured]**
2. **Its output does not route anything.** No policy-engine module reads it. It adds one line to AI prompts, one
   Discord field, a log field, an undocumented API field, and a rule-condition value that only the legacy signal path
   evaluates. **[code]**
3. **Its stored label is overwritten.** `metadata.content_analysis` on library items is also used as the "enrichment
   finished" marker; 7,625 of 7,628 rows hold `type: movie|tv` from enrichment, not a detected category. **[measured]**
4. **The legacy confidence path decides nothing in current code.** It runs only when the policy engine returns no
   candidates, and in that case the AI is not invoked and the result is always "operator decision required" with
   confidence 0. The weighted sum is computed, stored and discarded. **[code, executed]**
5. **Recommendation.** Replace the additive score with evidence rules expressed as data, evaluated by one shared,
   script-aware whole-term matcher; report strength and evidence instead of a percentage; give the stored label its own
   key; keep detection advisory, and deliver routing value through operator-declared policy purpose (in-app purpose
   suggestions), which is where the policy engine already takes destination identity from. Retire the legacy
   confidence calculation in two steps. On held-out items the evidence rules identify the owner's specialised
   libraries with 94-99% precision for stand-up, holiday and reality content (current detector: 0-1% recall).
   **[measured + judgment]**

---

## 2. Goal and non-goals

### Goal

Tell the rest of the system, reliably and explainably, that a title belongs to a recognisable content category
(anime, stand-up, concert, holiday, halloween, documentary, reality, adult animation, Korean drama) so that:

- an operator can see it and build routing intent from it (library purpose, rule conditions);
- prompts, notifications and review screens can state it with the evidence behind it;
- a wrong or missing detection is visible and distinguishable from a failure.

The repository states no goal for this feature: `README.md`, `docs/architecture/policy-engine.md` and `docs/api/` do
not mention content analysis. **[measured: grep]** The goal above is inferred from the code and from the product goal
in `README.md:3` ("Route every request to the right library with policy-driven decisions you can trust"). **[judgment]**

### Non-goals

- Changing how the policy engine combines scores, thresholds, or picks a destination (sibling spec).
- Making a detection route a title by itself. Destination identity comes from declared, matched, content-bearing
  purpose rules (`docs/architecture/specialized-destination-identity-evidence-calibration.md:53-57`). A global
  heuristic that knows nothing about the operator's libraries must not become route authority. **[code + judgment]**
- Machine-learned classifiers, embeddings, or any remote/paid provider call for detection.
- New categories. The nine identifiers stay as they are (stored rules and rows reference them).
- Any CLI step for operators.

---

## 3. Findings

### 3.1 Reference labels and their limits

No ground truth exists. Two proxy labels were used per category (`detector-eval/common.mjs`):

| Label | Definition | Limits |
| --- | --- | --- |
| Library | The library the owner filed the item in (Anime, Anime movie library, Comedy movie library, Seasonal movie library, Factual TV library, Live and game TV library) | Independent of all detector inputs. Libraries are supersets: Comedy movie library holds comedy films, Seasonal movie library holds non-seasonal titles, so recall against this label has a ceiling well below 100%. No library exists for concert, halloween, documentary-only, adult animation or Korean drama. One owner's filing habits. |
| Catalogue | TMDB keyword such as `stand-up comedy`, `christmas`, `halloween`, `anime`, `concert`; OMDb genre for documentary and reality; language + genre for anime | Shares evidence with any detector that reads keywords, so precision/recall against it is optimistic for keyword-reading designs (circular). OMDb genres are independent of the media-server genres the detectors read. Keywords are missing for 704 of 7,628 items. |

Other limits: genres in the extract are the media server's (a mix of TMDB and TVDB vocabulary); live requests carry
TMDB genres. A run with OMDb genres substituted (`omdbg` mode) changed results by under 3 points on every aggregate.
The library holds no title or summary in a script without word spacing (0 of 7,628), so non-Latin matching was
checked only with synthetic strings. Korean drama has 5 reference items; its numbers are not meaningful. **[measured]**

Tune/held-out split: deterministic by item id, 4,577 tune / 3,051 held-out. Thresholds for options A1 and B were
chosen on the tune split only. The evidence rules (option D) were written after looking at keyword frequency counts
over the whole extract, which is a mild leak; they have no tuned numeric parameter. **[measured]**

### 3.2 The scoring formula

`contentTypeAnalyzer.mjs:151-212` **[code]**: keyword hits `min(n*15, 50)` + 30 if **all** `requiredGenres` are present
(10 if some) + 20 for a listed rating + 40 for a listed language; then `0.7 * sum + 0.3 * pattern.confidence`;
internally "detected" at 40 (`:202`), reported only at the setting minimum, default 75 (`:122`, `:251`).

Ceilings, computed by feeding each pattern everything it lists **[measured, `baseline.mjs`]** (the starting facts were reproduced exactly):

| Detector | Maximum | Maximum with sync input (no language, no keyword list) | What it takes to reach 75 |
| --- | --- | --- | --- |
| standup | 82 | 82 | Documentary **and** Comedy genres plus 3 keyword hits; with Comedy alone the ceiling is 68 |
| concert | 82 | 82 | Documentary **and** Music plus 3 keyword hits; one genre alone: 68 |
| realityTV | 80 | 80 | Documentary **and** Reality plus 3 keyword hits |
| adultAnimation | 94 | 94 | Animation + adult rating + 2 keyword hits (rating and genre alone give 59) |
| anime | 90 | 62 | Japanese language + 2 keyword hits (language alone gives 55) |
| kdrama | 90 | 62 | Korean language + 2 of four near-synonymous phrases |
| holiday | 58 | 58 | unreachable |
| halloween | 58 | 58 | unreachable |
| documentary | 69 | 69 | unreachable (Documentary genre alone scores 48; with the word "documentary" in the text, 59) |

Consequences **[measured]**:

| | Sync input (what `mediaSyncItemPersistence.mjs:19-21` passes) | Full metadata |
| --- | --- | --- |
| Items with a reported best match | 3 (0.04%) | 73 (1.0%) |
| of which anime | 0 | 56 |
| Detector results scoring 40 or more but below the minimum (computed, then dropped) | 1,441 | 2,004 |
| Recall vs catalogue label, held-out, all detectors pooled | 0.0% | 3.1% (95% interval 2.2-4.5) |
| Precision vs catalogue label, held-out, pooled | n/a | 90.0% (27 of 30) |

The 3 sync-time detections match the database exactly: the only rows whose stored label is a category are
2 `standup` and 1 `realityTV`, written by a sync on 2026-12-24. **[measured]**

Per detector, full metadata, all items **[measured]**: anime 56 reported (precision 98% catalogue / 82% library,
recall 60%); standup 7 (recall 2.0% of 201 catalogue-labelled, 1.7% of the 407-item library); concert 2 of 26;
adult animation 7 of 111; realityTV 1 of 228; holiday 0 of 1,013; halloween 0 of 126; documentary 0 of 360; kdrama 0 of 5.

`requiredGenres` is a conjunction of genres that catalogues rarely assign together (stand-up needs Documentary and
Comedy; reality needs Documentary and Reality). `server/src/__tests__/contentTypeAnalyzer.test.mjs:86-164,221-273`
pins this conjunction as intended behaviour. **[code]**

### 3.3 Substring matching

`contentTypeAnalyzer.mjs:166-169` uses `String.includes` on title and overview (exact comparison on the keyword
list). **[code]** Over the library **[measured, `substring.mjs`]**:

- 2,149 keyword hits in title/overview; 234 (10.9%) are not whole-word hits.
- 141 of the 234 are inflections a correct matcher should keep (`holidays` 99, `comedians` 21, `tours`, `auditions`).
- 93 (4.3% of all hits) are unrelated words: `tour` inside tourist/detour/tournament 41 of 109 hits; `vote` inside
  devoted 20 of 24; `mecha` inside mechanic/mechanical 17 of 18; `compete` 5; `christmas`/`xmas` 6; `audition` 3.
- Effect on output today: 3 of the 73 reported detections disappear under whole-word matching. The bug is real but
  mostly hidden by the fact that almost nothing is reported.

A plain word-boundary fix would lose the 141 inflected hits; a boundary-aware matcher must accept plural and
possessive endings. The policy engine's matcher (`policyEngineUtils.mjs:58-97`) has Unicode boundaries but no
inflection handling, does not match a term inside a multi-word catalogue keyword (`stand-up` does not match the
keyword `stand-up comedy`), and would never match a term inside unspaced Japanese, Chinese or Thai text. **[code]**

### 3.4 What each consumer does with the result

| Consumer | file:line | Effect | Changes routing? |
| --- | --- | --- | --- |
| Request classification, before the policy engine | `classificationAuthoritativeSignalShared.mjs:100-107` | Sets `metadata.contentAnalysis`; logs | No |
| AI prompt | `aiPromptBuilderFormatters.mjs:90-92` | Adds `Content Type: X (N% confidence)` to the item block | Indirectly: it is model input in classify/verify/adjudicate modes. Expected on about 1% of items (73 of 7,628 library items would qualify); observed on 0 of the 113 local request classifications |
| Discord embed | `discordTieredEmbedBuilder.mjs:166-173` | Field "Content Type Detected" | No |
| Classify API response | `classificationServiceCore.mjs:582` | `bestMatch` field (not in `docs/api/`) | No |
| Completion log | `classificationServiceCore.mjs:543` | `contentType` | No |
| Persistence | `classificationPersistenceService.mjs:582-584` | Calls `analyze()` a second time only to insert into `content_analysis_log` | No |
| Shortlist replay | `policyShortlistReplayRuntime.mjs:43-44` | Carries stored `bestMatch` into the replayed item | Same as prompt |
| Rule condition `content_type` | `shared/libraryRuleEvaluation.mjs:106-109,148` via `libraryRulesService`, `libraryLabelsService` | Value for rule conditions | No: both services are called only from `signalCollector.mjs:176,251`, i.e. the legacy path (3.6) |
| Legacy signal `content_analysis` | `signalCollector.mjs:198-208` | Signal with `library: null`; `allMatches` reads a property that does not exist (`analysis.matches`) | No: a signal without a library is skipped by the sum (`confidenceCalculationEngine.mjs:161-162`); weight 15 has no effect. Executed: confidence 0 |
| Media sync, identity recovery, source mapping | `mediaSyncUpsert.mjs:40`, `mediaSyncIdentityRecoveryPersistence.mjs:56`, `sourceMappingPersistence.mjs:8` -> `mediaSyncItemPersistence.mjs:19-24` | Writes `metadata.content_analysis = {type, confidence, detected_at}` when something is reported | No |
| Rule preview filter, smart rule suggestion, pattern group | `librariesRouteRules.mjs:150-160`, `librariesRouteRuleSuggestSmart.mjs:22-36`, `mediaPatternAnalyzer.mjs:99-121` | Read the stored `content_analysis.type` | No. No client code calls these three routes or mentions `content_type` (grep of `client/src`) |
| `overridesGenre` | `contentTypeAnalyzer.mjs:143,214-217` | Returned and logged | No reader anywhere |

No file matching `policyEngine*.mjs` references the detector or its output. **[measured: grep]**

Local history agrees: 0 of 7,821 `classification_history` rows carry `metadata.contentAnalysis`, and
`content_analysis_log` has 0 rows locally (and, per the coordinator, in production). **[measured]**

### 3.5 The stored label collides with the enrichment marker

`metadata.content_analysis` has two writers with different meanings:

- sync writes `{type: <category>, confidence, detected_at}` when a category is reported (`mediaSyncItemPersistence.mjs:22-24`);
- enrichment writes `{type: 'source_library', ...}` then `{type: <media type>, confidence: 100, method: 'source_library', source: 'metadata_enrichment'}` (`queueTaskProcessorEnrichment.mjs:86-93,111-118`; also `queueTaskProcessorService.mjs:171`, `queueOmdbEnrichmentService.mjs:270`).

Readers of the marker: `queueMetadataRefillPolicy.mjs:11-15`, `enrichmentItemStateService.mjs:55`,
`ingestionRecoveryMetadata.mjs:8-11`, `enrichmentRetryService.mjs:270`, `queueReadModel.mjs:92`. **[code]**

Stored state: `type = movie` 5,952 rows, `tv` 1,673, `standup` 2, `realityTV` 1. **[measured]** So the three "content
type" readers in 3.4 see `movie`/`tv` for 99.96% of rows; the smart-suggest prompt is told the library's content
types are "movie". Every sync that reports a category replaces the enrichment marker (the merge at
`mediaSourceIdentity.mjs:80` is by top-level key), dropping `source: 'metadata_enrichment'`. For a row without OMDb
data that makes the item look un-enriched again to the refill policy and the item-state service. **[code]**

**This is why a better detector must not be shipped before the keys are separated:** the evidence rules report a
category for 1,479 items from sync input (today: 3). Each would lose its marker on the next sync. **[measured + code]**

### 3.6 The legacy confidence path

Reachability **[code]**: `classificationServiceCore.mjs:723-744` runs authoritative checks, then the policy path, and
falls through to `classificationLegacySignalPathService.execute` only when the policy path returns `handled: false`,
which happens only when the policy result has no ranked candidates (`classificationPolicyPathService.mjs:232-234`).
All three such returns carry `action: 'manual'`, `confidence: 0` (`policyEngineEvaluation.mjs:70-74,107-111,181-187`):
no active policies, none for the media type, or none qualifying.

What it then does **[code; executed in `legacy-path-check.mjs`]**:

1. Collects signals: per-library profile scores, learned correction, legacy rules, existing media, content analysis
   (third `analyze()` call of the request), exact match, franchise lookup, legacy label rules
   (`signalCollector.mjs:115-267`); then a semantic search (`classificationLegacySignalPathService.mjs:96`), which
   embeds the item and may call the embedding provider; then loads weights from the database (`:131`).
2. Computes the confidence (`confidenceCalculationEngine.mjs:159-195`): per library, sum of `weight/100 * score`,
   capped at 100.
3. Calls `resolveDeterministicOutcomeAiMode` (`:149`). For `action: 'manual'` with no candidates this returns
   `abstain`, `shouldInvoke: false` (`classificationDeterministicAiMode.mjs:125-133`). The path returns
   `buildDeterministicOutcomeAiAbstentionResult`: `library: null`, `confidence: 0` (the policy result's),
   `needs_clarification: true` (`:232-257`).

So the computed confidence, suggested library, conflict flag and threshold reach only `signalContext`, which is
stored as `signals_json` (`classificationPersistenceService.mjs:335-336`) and summarised for the decision question
(`classificationRoutingServiceShared.mjs:126`). The AI-verify branch, where an AI "CONFIRM" adopts the legacy
confidence as the final confidence (`aiResponseParser.mjs:215-222`), and the AI-failure branch that routes at
confidence >= 50 as `signal_calculation` (`classificationPathServiceShared.mjs:141-150`) are reachable only if
`policyEngine.evaluateItem` returned a null or action-less result, which no current return statement does.

How often **[measured, local only]**: of 113 non-source classifications, 5 carry legacy signals in `signals_json`
(profile scores and semantic similarity); all are from 2026-06-17 to 2026-07-21, before the abstention rule, and 4 of
them have the legacy number (53) as their stored confidence. None since. No row has method `signal_calculation`.
Production frequency could not be measured (out of bounds for this evaluation).

Defects in the calculation, all currently harmless because of the above **[code, executed]**:

- Sum, not average, capped at 100: semantic 90 + profile 80 already gives 100; adding a rule and a collection match
  gives 156 before the cap. The policy engine averages and caps at 95 (`policyEngineUtils.mjs:11`). The two numbers
  are not comparable but both are called "confidence" and both are compared with thresholds near 80-85.
- `DEFAULT_WEIGHTS` contains a key literally named `undefined` (`confidenceCalculationEngineDefaults.mjs:12`:
  `SIGNAL_TYPES.LEARNED_PATTERN` does not exist) and weights for `keyword_match` and `genre_match`, which nothing
  emits. The four `pattern_*` signal types have no weight.
- `content_analysis` (weight 15) can never contribute: its signal has no library.
- The threshold (80, `confidence_threshold` row) only sets `meetsThreshold`, which is printed in AI context text.
- Disagreeing signals still produce a confident-looking number (semantic 70 -> A, profile 100 -> B gives 60 for B).

Stored settings and surfaces **[measured + code]**:

- `confidence_settings` holds 12 `weight_*` rows (two of them, `weight_event_detection` and `weight_learned_pattern`,
  correspond to no signal) and `confidence_threshold`. `confidence_settings_audit` has 0 rows locally.
- `GET/PUT /api/confidence/weights`, `PUT /api/confidence/threshold`, `POST /api/confidence/reset`
  (`routes/confidenceRouteShared.mjs:30-77`, admin only). No client code calls them (grep of `client/src`).
- The Settings > Confidence page (`client/src/views/settings/Confidence.vue`) edits policy and learning thresholds
  through `/api/settings/confidence`; it does not display `weight_*` rows. Those rows are still accepted by that
  endpoint's update, export and import because validation is "any existing key" (`confidenceSettingsHandlers.mjs:68-69,209-214`).
- `settings.content_analysis_enabled` / `content_analysis_min_confidence` are seeded by migration 003 but absent
  locally; no UI edits them; the code defaults apply.
- `policyRuntimeDecisionInventory.mjs:213-224` already classifies the legacy path as `DELETE_AFTER_MIGRATION`,
  `normalRuntimeAuthorityAllowed: false`.

### 3.7 Duplication

The same categories are defined in five places with different lists and matchers **[code; counts measured, `duplicates.mjs`]**:

| Definition | Location | Matcher | Notes |
| --- | --- | --- | --- |
| Content-type patterns | `contentTypeAnalyzer.mjs:18-96` | substring | this document |
| Content presets | `content_presets` table, 175 rows; e.g. `anime`, `tv_anime`, `standup`, `concert`, `christmas_holiday`, `halloween`, `documentary`, `tv_documentary`, `tv_reality`, `korean`, plus `event_*` | whole word (`policyEngineUtils.mjs:66-97`) | 8 of the 9 detector categories have a preset; adult animation does not |
| Event types | `classificationMetadataServiceShared.mjs:53-79` | substring over title+overview+keywords+genres joined | Used as rule field `event_type` (legacy path only). Reports 141 holiday, 96 stand-up and 50 concert items that the evidence rules do not |
| Anime check | `classificationMetadataServiceShared.mjs:41-51` | exact keyword, or Japanese language alone | Gates an extra web search (`classificationMetadataEnrichmentService.mjs:115-124`). True for 116 items; 23 (20%) are not anime by genre or keyword |
| Rule-suggestion counts | `librariesRouteRuleSuggestBasic.mjs:84-86` | SQL `LIKE '%christmas%'` | title only |

Local policies are not built from presets: each of the 10 libraries has one purpose rule on genres (the library
profile's top five) and one on media type, plus preferred studios; `policy_intent_template_applications` is empty.
**[measured]** "Seasonal movie library" is described to the engine as Romance/Drama/Comedy/Family/Animation, which
is also true of the general and family movie libraries. The information that would separate the specialised libraries exists (3.8)
but is not in any policy.

### 3.8 What detection could be worth

With the evidence rules of section 5, full metadata, a strong detection identifies the owner's specialised libraries
as follows (share of same-media-type detections that sit in that library; coverage = share of the library detected)
**[measured, `library-fit.mjs`; held-out figures in brackets]**:

| Library (items) | Detector | Share in this library | Coverage of library | Base rate |
| --- | --- | --- | --- | --- |
| Comedy movie library (407) | standup | 99% (259/262) [100%] | 64% [63%] | 6.8% |
| Seasonal movie library (1,466) | holiday | 96% (1,012/1,059) [95%] | 69% [71%] | 24.6% |
| Factual TV library (310) | documentary | 96% (175/183) [98%] | 56% [55%] | 18.5% |
| Factual TV library (310) | realityTV | 75% (191/254) [75%] | 62% [62%] | 18.5% |
| Anime TV library (46, TV) | anime | 91% (43/47) [95%] | 93% [90%] | 2.7% |
| Anime movie library (32) | anime | 52% (24/46) [47%] | 75% [70%] | 0.5% |

The family, children's and general libraries have a strong detection on 3-8% of items: no detector describes them.
190 items have two or more strong detections (documentary+standup 82, documentary+realityTV 72, adult animation+anime 19);
a single `bestMatch` drops that. **[measured]**

---

## 4. Options compared

Same items, same split; "library" columns are the independent label. Held-out split unless noted. **[measured, `candidates.mjs full`]**

| Option | Items with a detection (all 7,628) | Pooled precision / recall vs catalogue | standup vs library P / R | holiday vs library P / R | realityTV vs library P / R | anime vs library P / R | Detectors that never fire |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A0 Current | 73 | 90.0 / 3.1 | 100 / 1.2 | n/a / 0 | 100 / 0.7 | 83.3 / 64.5 | holiday, halloween, documentary, kdrama |
| A1 Repaired additive score: whole-term matching with inflections, any-of genres, score as share of the detector's own maximum, one minimum tuned to 40 | 1,944 | 79.6 / 75.5 | 93.3 / 67.3 | 91.5 / 73.6 | 80.0 / 20.0 | 72.2 / 83.9 | none |
| B Seeded presets through the existing `evaluatePresetSignals`, one minimum tuned to 55 | 2,118 | 80.3 / 86.1 | 97.3 / 43.0 | 91.8 / 73.4 | 99.0 / 67.9 | 72.2 / 83.9 | adult animation (no preset), kdrama |
| D Evidence rules, strong only (section 5) | 2,145 | 88.3 / 96.5 | 96.3 / 63.0 | 94.3 / 71.0 | 99.0 / 67.9 | 74.3 / 83.9 | none |
| D+ Evidence rules, strong + supporting | 2,234 | 85.3 / 97.7 | 96.6 / 67.9 | 91.8 / 73.4 | 99.0 / 67.9 | 72.2 / 83.9 | none |
| C Remove detection | 0 | - | - | - | - | - | all |

Notes **[measured unless marked]**:

- Catalogue-label figures favour B and D (they read the keywords the labels are made from). The library columns are
  the fair comparison: A1, B and D are within a few points of each other and all are far above A0. Macro F0.5 against
  library labels: A0 22.0, A1 74.5, B 82.5, D 85.6.
- Low anime precision against the library label is a filing choice, not a detector error: anime films also sit in
  the family and general libraries.
- B's weak spots: concert precision 11.6% (the seeded `concert` preset requires any of `concert`, `live performance`,
  `tour`); stand-up recall 47% against the catalogue label because `stand-up` does not match the catalogue keyword
  `stand-up comedy`; tuned minimum is fragile (the same presets need 40 with sync input and then report 272 anime
  items at 10% precision).
- A1 keeps an arbitrary number and a tuned global minimum; realityTV recall stays at 20% because its keyword list is
  generic vocabulary.
- With sync input only (no keyword list, no language), D strong reports 1,479 items; anime 7 and concert 1, because
  their evidence lives in keywords and language. Library-label precision stays 96-99% for standup, holiday, reality.
- C costs nothing measurable in routing (3.4) and removes the prompt line on about 1% of items; it also discards
  the value shown in 3.8.

Better option found: **D delivered through the policy system's own vocabulary.** The rules in section 5 use only
conditions the preset/purpose schema already has (required genres, required keywords, language, certification,
media type), plus two things it lacks: "either this group of conditions or that group" and "a catalogue keyword
containing a word". If the shared matcher (5.2) is adopted by `policyEngineUtils.keywordMatchesTerm`, most category
definitions can be offered to operators as purpose rules without a second scoring system. **[judgment]**

### Recommendation

1. Adopt option D as the detector, as pure data + a pure function, with the shared matcher.
2. Separate the stored label from the enrichment marker first.
3. Keep detection advisory. Give it routing value only through purpose suggestions the operator accepts (unit G,
   separate design, depends on the sibling spec).
4. Retire the legacy confidence calculation in two steps (unit H).
5. Remove the duplicate definitions (unit F).

Why not A1: it keeps a percentage that means nothing, needs a tuned minimum, and is no simpler to implement than D.
Why not B alone: presets are scored as weighted averages with a tuned cut-off and cannot express either/or evidence;
their defects (above) would need the same matcher work anyway.
Why not C: it is the honest description of today's behaviour and is the fallback if the owner does not want unit G;
see decision 1.

---

## 5. Specification of the detector

### 5.1 Output contract

`detectContentCategories(metadata, { definitions = CONTENT_CATEGORY_DEFINITIONS } = {})` is synchronous, pure, and
does no I/O. It returns:

```js
{
  status: 'detected' | 'none',
  detections: [{ type, strength: 'strong' | 'supporting', evidence: [{ kind, value }], suggestedLabels }],
  bestMatch: { type, strength, confidence, reasoning, suggestedLabels } | null,
  definitionsVersion: 1,
}
```

The service wrapper `contentTypeAnalyzer.analyze(metadata, { force })` adds the envelope:

```js
{ analyzed: true,  status: 'detected' | 'none', detections, bestMatch, definitionsVersion }
{ analyzed: false, status: 'disabled' }
{ analyzed: false, status: 'error', error: <message> }
```

- `type` values are unchanged: `standup`, `concert`, `adultAnimation`, `realityTV`, `anime`, `kdrama`, `holiday`,
  `halloween`, `documentary`.
- `evidence.kind` is one of `keyword`, `genre`, `title`, `text`, `language+genre`, `language+media_type`,
  `genre+certification`. `value` is the matched definition term (never the item's text).
- `bestMatch` exists for existing readers. It is the first detection after sorting by strength (strong first), then
  by the fixed order `standup, concert, kdrama, anime, adultAnimation, halloween, holiday, realityTV, documentary`
  (narrow before broad).
- `bestMatch.confidence` is a compatibility constant: 90 for strong, 60 for supporting. It is not a probability and
  product text must not present it as one (see 5.6).
- `bestMatch.reasoning` is an array of strings built from evidence (`'keyword: stand-up comedy'`).
- `overridesGenre` is removed (no reader).
- `status: 'none'` means the definitions were evaluated and nothing matched. `status: 'error'` means evaluation
  did not complete. Consumers must not treat them alike (5.5).

### 5.2 Matching rules (shared module)

New module `server/src/utils/evidenceTextMatch.mjs`, the only place text evidence is matched:

- `normalizeText(value)`: `String(value ?? '')`, Unicode NFKC, lower case, typographic apostrophes to `'`,
  Unicode hyphens/dashes (U+2010-U+2015) to `-`.
- `matchText(normalizedText, term)`, whole-term match:
  1. The character before the match is absent or is not a Unicode letter, number or combining mark
     (`\p{L}`, `\p{N}`, `\p{M}`).
  2. After the term, an optional ending `'s`, `s` or `es` is accepted; the character after that is absent or not a
     letter, number or mark.
  3. If the term contains a character from a script written without word spacing (Han, Hiragana, Katakana, Thai,
     Lao, Khmer, Myanmar), rules 1-2 do not apply and a plain substring match is used.
  4. An empty term never matches.
- `matchCatalogueKeyword(keywordSet, term)`: exact equality with a normalised catalogue keyword.
- `catalogueKeywordContaining(keywordSet, word)`: some catalogue keyword for which `matchText(keyword, word)` holds
  (`christmas` matches the keyword `christmas romance`, not `christmastime`, which is listed explicitly).
- Languages and media types are compared whole after trimming and case folding. Genres are compared as TMDB genre
  IDs, with names resolved through an alias list; certificates as age bands (5.3, 15). Lists go through
  `normalizeMetadataListLower` (`README.md:147` rule).

Checked examples **[measured, synthetic, `substring.mjs`]**: `detour`/`tour` no; `world tours`/`tour` yes;
`devoted`/`vote` no; `mechanic`/`mecha` no; `holidays`/`holiday` yes; `the comedian's tour`/`comedian` yes (typographic
apostrophe too); `café-concert`/`concert` yes; a Japanese sentence containing the katakana word for anime: yes;
a Korean phrase containing the hangul word for drama: yes; Cyrillic word with a prefix letter attached: no.

### 5.3 Category definitions (version 1)

Stored as data in `server/src/services/contentCategoryDefinitions.mjs`. Each definition has `strong` rules (any one
suffices), `supporting` rules (reported at lower strength when no strong rule holds), an optional `veto`, and
`suggestedLabels`.

**Evidence classes (see section 15 for why).** Every condition belongs to one class, and the class decides what the
condition may do:

| Class | Fields | Depends on installation language or country? | May be strong | May veto |
| --- | --- | --- | --- | --- |
| Catalogue | TMDB genre **ID**, TMDB keyword, original language, media type, certificate **age band** | No | yes | yes |
| Localised name | genre **name** from the media server or any other source, matched through the alias list of a genre ID | Yes | only by resolving to a genre ID through the alias list | no |
| Free text | title and overview | Yes | only in the two title rules below, and only as listed terms | no |

Rules for the classes:

- A genre condition is written against a TMDB genre ID. An item satisfies it if `metadata.genre_ids` contains the ID,
  or, when IDs are absent, if a genre name resolves to that ID through the alias list (`genreAliases`, data, shipped
  with English TMDB names plus the media-server names observed so far: `anime` -> anime marker, `game show`,
  `reality-tv`, `sci-fi`; further languages are data additions).
- A certificate condition is written against an age band, never a certificate string. `certificateBand(value, country)`
  maps a certificate to `child` (suitable under 8), `general`, `teen`, `mature` (16/17/18 and over) or `unknown`.
  The table is data (US film and TV, plus `country/rating` and `COUNTRY-rating` forms for the countries added). An
  unrecognised or missing certificate is `unknown`.
- **Unknown never counts.** A missing field, an unresolved genre name, or an `unknown` band neither supports nor
  vetoes. Measured reason: with name-based vetoes, foreign genre names produced 2 Korean-drama detections for
  animated series and a foreign certificate produced 1 adult-animation detection for a children's title (section 15.2).
- Terms are lower case. "kw" = exact catalogue keyword; "kw~word" = catalogue keyword containing the word;
  "title"/"text" = `matchText` on title / on title or overview. G:n = genre ID n resolved as above
  (16 Animation, 35 Comedy, 99 Documentary, 10402 Music, 10764 Reality, 10763 News, 10767 Talk; IDs recalled from
  the TMDB genre lists and to be verified against `/genre/movie/list` and `/genre/tv/list` during implementation).

| Type | Veto (catalogue class only) | Strong (any) | Supporting (any) |
| --- | --- | --- | --- |
| anime | - | kw `anime`; language `ja` with G:16; G:16 with kw in {`based on manga`, `based on anime`, `shounen`, `shoujo`, `seinen`, `josei`, `isekai`}; genre alias `anime` (media-server genre) | G:16 with text {`anime`, `manga`} |
| kdrama | media type `movie`; G:16, G:10764, G:99, G:10763, G:10767 | language `ko` with media type `tv`; kw in {`korean drama`, `k-drama`, `kdrama`} | text {`korean drama`, `k-drama`, `kdrama`} |
| standup | - | kw in {`stand-up comedy`, `stand-up comedian`, `stand-up`, `standup comedy`, `stand up comedy`, `comedy special`}; G:35 with text {`stand-up comedy`, `stand-up special`, `stand-up comedian`, `standup comedy`, `standup special`, `comedy special`, `stand-up set`, `hour of stand-up`} | text {`stand-up`, `standup`, `comedy special`} |
| concert | - | kw in {`concert`, `concert film`, `live concert`, `rock concert`, `concert tour`}; G:10402 with text {`concert film`, `in concert`, `live in concert`, `concert tour`, `world tour`} | G:10402 or G:99 with text {`concert`, `live performance`, `music festival`} |
| holiday | - | kw~`christmas`; kw in {`xmas`, `santa claus`, `christmastime`, `christmastide`, `hanukkah`, `holiday season`, `holiday special`, `holiday romance`}; title {`christmas`, `xmas`, `santa claus`, `hanukkah`, `noel`} | text {`christmas`, `xmas`, `santa claus`, `santa`, `hanukkah`, `holiday season`}; kw `holiday` |
| halloween | - | kw~`halloween`; title `halloween` | text {`halloween`, `trick or treat`, `trick-or-treat`} |
| documentary | no G:99 and kw in {`mockumentary`, `fake documentary`, `pseudo-documentary`, `faux documentary`, `fictional documentary`} | G:99 | kw~`documentary`; text {`documentary`, `docuseries`, `docu-series`} |
| realityTV | media type `movie` | G:10764; genre alias `game show`; kw in {`reality tv`, `reality show`, `reality competition`, `reality television`, `game show`, `dating show`} | kw ending in ` competition`; text {`reality series`, `reality show`, `reality competition`, `contestant`, `game show`} |
| adultAnimation | certificate band `child` | kw in {`adult animation`, `adult cartoon`}; G:16 with certificate band `mature` | G:16 with text {`adult animation`, `adult cartoon`, `animated sitcom`, `adult animated`} |

Every category has at least one strong rule made only of catalogue-class evidence, so every category is detectable
on an installation whose media server supplies no English text at all, provided the item has been matched to TMDB.

`detector-eval/rules.mjs` is the measured reference for the term lists and the matcher. It predates this table in
three respects that the implementation must follow the table on: it compares genre names instead of IDs, it lists US
certificate strings instead of bands, and its vetoes read genre names. The proxy measurement in section 15.2
(TMDB-vocabulary genres only) shows the ID form keeps 99.9% of this library's strong detections.

Deliberately dropped from the old lists because they are ordinary vocabulary: `tour`, `live at`, `comedian`, `vote`,
`judges`, `audition`, `compete`, `elimination`, `mecha` (as free text), `parody`, `satire`, `festive`, `spooky`,
`haunted house`, bare `holiday` in text (kept only as a supporting catalogue keyword: it also means a vacation).

Media type: a veto on media type applies only when `metadata.media_type` is present.

The text terms are English. They are supporting evidence and two title rules; an installation with metadata in
another language loses them and nothing else (section 15.2: 93% of strong detections survive). Adding terms in other
languages is a data change to this file.

### 5.4 Worked examples (synthetic items)

| # | Input | Current result | New result |
| --- | --- | --- | --- |
| 1 | Animated film, genres `Animation, Fantasy`, language `ja`, no keywords | anime: 40 -> 0.7*40 + 0.3*90 = 55, not reported | anime, strong, evidence `language+genre: ja+animation` |
| 2 | Genres `Comedy`; keywords `stand-up comedy`; overview "... performs a new hour ..." | standup: 15 + 10 (one of two genres) = 25 -> 17.5 + 25.5 = 43, not reported; best possible with Comedy alone is 68 | standup, strong, `keyword: stand-up comedy` |
| 3 | Genres `Documentary`; overview "A devoted father takes a detour through the mechanic's hometown." | documentary 48, concert 43 (`tour` in detour), realityTV 42 (`vote` in devoted), anime 38 (`mecha` in mechanic); none reported; the last three come only from substrings | documentary, strong, `genre: documentary`; nothing else |
| 4 | Title "A Christmas Wish"; keywords `christmas`, `holiday`, `santa claus` | holiday: 45 -> 31.5 + 22.5 = 54, not reported; ceiling 58 | holiday, strong, `keyword: christmas`, `title: christmas`, plus supporting evidence |
| 5 | Animated series, genres `Animation, Comedy`, certification `TV-MA`, language `ja`, keyword `anime` | anime 66 (language 40 + one keyword 15), adultAnimation 59 (genre 30 + rating 20); neither reported | anime strong and adultAnimation strong; `bestMatch` anime (fixed order) |
| 6 | TV series, language `ko`, genres `Drama, Romance` | kdrama 55, not reported | kdrama, strong, `language+media_type: ko+tv` |
| 7 | Film, language `ko`, genres `Thriller` | nothing | nothing (vetoed for films) |
| 8 | Overview only: "The contestants return for another season"; media type `tv`; no genres | realityTV 15 -> 34.5, nothing | realityTV, supporting, `text: contestant` |
| 9 | Database unavailable while reading settings | `getSettings` swallows the error and uses defaults (`:263-266`); any other throw gives `{analyzed:false, error}` which every caller treats as "no category" | `status: 'error'`; sync leaves the stored label untouched; the classification records that categories were not evaluated |

### 5.5 Required properties

Each is a test (section 10).

1. **Reachability.** For every definition there is an input for which it is reported at the default setting, and one
   for each strong rule individually.
2. **Whole terms.** No definition term matches inside a longer word in a spaced script; plural and possessive forms
   match; terms in unspaced scripts match as substrings.
3. **Monotonic evidence.** Adding a keyword, genre, or text to an item never removes a detection or lowers its
   strength. Exception by design: vetoes, which depend only on certification, media type, and (for documentary and
   kdrama) listed genres/keywords; the test enumerates them. Measured on the reference rules: 0 violations in 78,480
   checks. **[measured]**
4. **Order independence.** Result does not depend on the order of keywords, genres or definitions.
5. **Determinism and purity.** Same input, same output; no clock, database, or logger call in the pure function.
6. **Errors are distinguishable.** `status` is one of four values; `'error'` never collapses to `'none'`.
7. **No item text in evidence.** Evidence values come from definitions only (privacy in logs and prompts).
8. **One matcher.** No `String.includes` on title/overview for category evidence anywhere in `server/src` outside
   `evidenceTextMatch.mjs` (lint-style test over the source tree for the migrated call sites).
9. **Stable identifiers.** The nine type strings and `suggestedLabels` values are pinned by a test.

### 5.6 Settings

- `content_analysis_enabled` (default true): unchanged meaning. Read once per sync batch or per request and passed
  in, not once per item (today: one query per synced item, `contentTypeAnalyzer.mjs:101,242-247`).
- `content_analysis_min_confidence` (default 75): kept for compatibility, reinterpreted: 61-100 report strong only;
  0-60 report strong and supporting. Default behaviour is therefore "strong only".
- New `content_categories_in_ai_prompts` (default false on upgrade and on new installs; settled by the owner):
  whether the prompt line is emitted (6, unit E).
- All three are shown and editable in the app (unit E). No environment variable, no CLI.

Product wording: say "Detected category: Stand-up (strong evidence: catalogue keyword)" rather than a percentage.
Do not use internal unit letters or the words "legacy", "phase" or "version 1" in the UI.

---

## 6. Module-by-module changes

| Module | Change | Unit |
| --- | --- | --- |
| `server/src/utils/evidenceTextMatch.mjs` (new) | 5.2 | A |
| `server/src/services/contentCategoryDefinitions.mjs` (new) | 5.3 data, genre alias list, certificate band table, version constant, fixed order | C |
| `inventoryTmdbObservation.mjs:27-49`, `classificationMetadataEnrichmentService.mjs:53` | Keep TMDB `genre_ids` (stored observation gets a version step; request metadata gains `genre_ids` beside `genres`). Decision 9 | C |
| `tmdb.mjs:224-253` | Return the certificate with its country; prefer the installation's country, then US. Decision 10 | C |
| `routes/librariesRouteRuleHelpers.mjs:30-137`, `routes/librariesRouteRuleSuggestBasic.mjs:68,75,137-149` | Remove library-name and English-default heuristics. Decision 12 | F |
| `server/src/services/contentTypeAnalyzer.mjs` | Pure `detectContentCategories`; thin `analyze` wrapper with injected settings; remove `checkPattern`, `shouldOverrideGenre`, `logAnalysis` | C |
| `mediaSyncItemPersistence.mjs:19-24` | Pass `media_type`; write `metadata.content_categories` (7.1); never write `content_analysis`; on `status: 'error'` keep the previous value | B (key), C (new output) |
| `mediaSyncUpsert.mjs`, `mediaSyncIdentityRecoveryPersistence.mjs`, `sourceMappingPersistence.mjs` | Resolve settings once per batch and pass an `analyze` bound to them | C |
| `mediaSourceIdentity.mjs:56-64` | No change; `content_categories` is ordinary source metadata and is recomputed at each sync | - |
| `queueInventoryTmdbEnrichmentService` (called at `queueTaskProcessorEnrichment.mjs:127`; confirm it is the only writer of `metadata.inventory_tmdb`) | After keywords and language are stored, recompute `content_categories` from the richer input (sync input alone finds 7 of 93 anime items) | C |
| `classificationAuthoritativeSignalShared.mjs:100-107` | Keep; attach the full result; log status and types only | D |
| `classificationPersistenceService.mjs:582-584` | Delete the second `analyze()` call. If the log table is kept (decision 6) insert from the result already on the metadata | D |
| `aiPromptBuilderFormatters.mjs:90-92` | Emit only when `content_categories_in_ai_prompts` is on; text `Detected categories: stand-up (strong: catalogue keyword), documentary (strong: genre)`; no percentage | D |
| `discordTieredEmbedBuilder.mjs:166-173` | Same wording, all strong detections | D |
| `classificationServiceCore.mjs:543,582` | Keep `contentType` log field and `bestMatch` response field; add `contentCategories` (types and strengths) to the response; document both in `docs/api/classification.md` | D |
| `shared/libraryRuleEvaluation.mjs:106-109,148` | `content_type` becomes the list of detected types at the reporting level, so `equals`/`includes` conditions match any of them (today: only the best) | D |
| `signalCollector.mjs:198-208` | Fix `allMatches` to `detections`; removed with unit H2 | D / H |
| `policyShortlistReplayRuntime.mjs:43-44` | Keep reading `bestMatch`; also carry `detections` when present | D |
| `librariesRouteRules.mjs:150-160`, `librariesRouteRuleSuggestSmart.mjs:22-36,95`, `mediaPatternAnalyzer.mjs:99-121` | Read `metadata->'content_categories'->'types'` instead of `content_analysis.type` | B |
| `classificationMetadataServiceShared.mjs:41-79` | `mightBeAnime` = anime detection at any strength; `detectEventTypesFromMetadata` keeps its six event names but uses the shared matcher and the definitions for holiday/concert/standup | F |
| `librariesRouteRuleSuggestBasic.mjs:84-86` | Count from `content_categories` instead of `LIKE` | F |
| `policyEngineUtils.mjs:58-97` | Delegate to `evidenceTextMatch` (sibling-owned file; see section 12) | A2 |
| Client | Settings card (unit E); category shown on the item/review detail where the classification is shown | E |
| `classificationLegacySignalPathService.mjs`, `signalCollector.mjs`, `confidenceCalculator*.mjs`, `confidenceSettingsPersistence.mjs`, `routes/confidence*.mjs` | Section 8 | H |
| `database/migrations/` | Only if decision 5 or 6 removes rows/tables; none required by units A-F | H3 |

---

## 7. Stored data

### 7.1 New key on library items

`media_server_items.metadata.content_categories`:

```json
{ "version": 1, "status": "detected", "types": ["standup", "documentary"],
  "detections": [{ "type": "standup", "strength": "strong", "evidence": ["keyword"] }],
  "input": "media_server", "detected_at": "2026-..." }
```

- `input` is `media_server` (sync) or `catalogue` (after TMDB keywords/language are available). The `media_server`
  pass is best-effort: on a non-English media server it finds almost nothing (15.2), so the `catalogue` pass is the
  one that counts.
- `evidence_available` records which catalogue fields were present (`genre_ids`, `keywords`, `original_language`,
  `certificate_band`), so the app can tell "nothing found" from "not enough catalogue data".
- `status: 'none'` is stored too (so "evaluated, nothing found" differs from "never evaluated").
- No schema migration: it is a JSON key. A GIN or expression index is not needed at this size.
- `metadata.content_analysis` becomes exclusively the enrichment marker. Its name is misleading; renaming it touches
  five readers and about twenty integration tests and is not proposed here.

### 7.2 Existing rows

- 7,625 rows hold the enrichment marker: untouched.
- Rows whose `content_analysis` has no `source` (3 locally; production count unknown) hold an old category label.
  A bounded automatic post-upgrade task (the existing `post_upgrade_tasks` mechanism) rewrites each: if the row has
  provider data (`metadata.omdb` or another enrichment key), set the marker shape
  `{type: <media type>, confidence: 100, method: 'source_library', source: 'metadata_enrichment', detected_at}`;
  otherwise delete the key so the normal refill handles it. The task reports the number of rows examined and changed
  in the app. It must not delete the key from rows that have provider data, because
  `queueMetadataRefillPolicy.mjs:11` treats a missing key as "refill", which would trigger provider calls.
- `content_categories` is filled by the next library sync, which already runs on schedule; no backfill job. Until
  then the three stored-type readers return nothing, as they effectively do today.
- `classification_history.metadata.contentAnalysis`: 0 rows locally. Old rows keep their shape; replay tolerates both.
- `content_analysis_log`: 0 rows. See decision 6.
- Rule rows with a `content_type` condition: 0 locally in `library_rules`, `library_rules_v2`, `library_custom_rules`,
  `library_labels`; production unknown. Type identifiers are unchanged, so stored conditions keep their meaning; they
  can only start matching more often, and only the legacy path evaluates them.

---

## 8. Legacy confidence path

Options:

| Option | What changes | Assessment |
| --- | --- | --- |
| Align its arithmetic with the policy engine (average, cap 95) | Numbers that nothing reads become comparable | Work on dead output; keeps two calculators |
| Rename only ("signal score") | Removes the misleading word | Keeps the wasted work and the unused endpoints |
| **Retire in two steps** (recommended) | Below | Matches `policyRuntimeDecisionInventory.mjs:217` (`DELETE_AFTER_MIGRATION`) |

**H1: make the fallback explicit (no outcome change).** When the policy result has no candidates, return the
operator-decision result directly: same `library: null`, `confidence: 0`, `method: 'policy_engine'`,
`needs_clarification: true`, same reason text and question. Skip signal collection, the semantic search and the
weight load. Keep the branch for a null/action-less policy result as an explicit error (operator decision,
reason "policy evaluation returned no result") instead of the old AI-classify flow. Differences: `signals_json` is
null for these rows; `relatedEvidenceSummary` is still built (it comes from `relatedEvidence`, not from the
collector); one embedding call and N profile queries fewer per such request.
Add to the existing classification statistics a count of requests that ended this way, by reason
(`no_active_policies`, `no_compatible_policies`, `no_qualifying_evaluations`), visible in the app. That number is
what an operator needs ("N requests had no policy candidate") and is the usage evidence for H2.

**H2: remove the calculation.** Delete `confidenceCalculationEngine.mjs`, `confidenceCalculationEngineDefaults.mjs`,
`confidenceCalculator.mjs`, `confidenceSettingsPersistence.mjs`, `confidenceCalculationUtils.mjs` if unused elsewhere,
the collector's weighting-only code, `routes/confidence.mjs`, `routes/confidenceRouteShared.mjs` and the `/confidence`
mount (`routes/api.mjs:72`), and their tests. `SIGNAL_TYPES` stays if other modules import it (prompt formatting,
history presentation); check importers first.

**H3: stored rows (decision 5).** Either leave the 12 `weight_*` rows and `confidence_threshold` in place (inert,
still exported/imported), or remove them in a migration and make restore ignore them in older backups
(`backupRestoreTables.mjs`, `backupExportCatalog.mjs` reference the table). `confidence_settings` itself stays: it
holds the live policy, Discord and learning thresholds.

What breaks if it goes away **[code]**: admin API clients of `/api/confidence/*` (none in this repo); AI context text
"CONFIDENCE CALCULATION" (only produced on the unreachable branch); `signals_json` for no-candidate requests;
tests `confidenceCalculator.test.mjs`, `classificationLegacySignalPathService.test.mjs`, `confidence-routes.test.mjs`,
parts of `classification.test.mjs`, `signalCollector.test.mjs`, `ragLoopAiRerun.test.mjs`,
`categoryNeutralClassifyHttp.test.mjs`, `integration/confidence-lifecycle.test.mjs`. The Settings > Confidence page is
unaffected (it does not read weights). Old history rows keep their stored numbers.

Naming: after H2 the only number called confidence on a classification is the policy engine's (or the authoritative
100). The detector no longer produces one for display (5.1).

---

## 9. Rollout

No step needs a CLI action. Nothing ships before 2026-12-31.

1. **Units A and B first, in one release.** A is unused code plus tests. B changes only where the label is stored
   and repairs the marker collision. Routing, prompts and enrichment state for correctly marked rows are unchanged.
   The post-upgrade task reports its counts in the app.
2. **Unit C + D + E together.** New detections are stored and shown. The only routing-adjacent consumer, the AI
   prompt line, is governed by `content_categories_in_ai_prompts`:
   - On upgrade it is **off**. Today the line appears on about 1% of items; with the new detector it would appear on
     about 28% (2,145 of 7,628). Off differs from today's prompts on 1% of items; on differs on about 27%. Off is the
     smaller change. **[measured + judgment]**
   - The settings card shows, from stored data: items per category per library, how many recent requests would have
     carried the line, the status of the last evaluation (including errors), and the switch. Turning it on is an
     intentional operator action in the UI, recorded in the settings audit.
   - The upgrade notes and the card state plainly that the previous detector's line is no longer sent while the
     switch is off.
3. **Unit F** after C. `mightBeAnime` narrowing reduces anime web searches (23 of 116 library items would no longer
   qualify); it affects optional provider calls, not routing. Announce in release notes.
4. **Unit H1** any time (independent). **H2/H3** one release after H1, once the in-app count has been observed.
5. **Unit G** (purpose suggestions) only after its own planning round and the sibling spec; every suggestion is
   applied by an explicit operator action through the existing policy authoring flow, with the evidence shown, so it
   cannot change routing silently.

Rollback: A-F are code-only; reverting restores the old behaviour, and `content_categories` is ignored by old code.
The B post-upgrade task is the one data change; it only writes the shape enrichment itself writes.

---

## 10. Test plan

Unit (new `evidenceTextMatch.test.mjs`): the synthetic cases in 5.2; NFKC and dash/apostrophe normalisation;
unspaced scripts; empty and non-string input; property 2 as a table test over every definition term against a list of
known containing words (`detour`, `tourist`, `tournament`, `devoted`, `mechanic`, `mechanical`, `competent`, ...).

Unit (rewrite `contentTypeAnalyzer.test.mjs`, 52 tests today): one positive per strong rule and per supporting rule
(property 1); each veto; worked examples 1-9; multi-detection ordering; property 3 as a generated test (for a seeded
set of synthetic items, add each definition term as keyword/genre/text and assert no detection weakens); property 4
by shuffling; property 9 pins identifiers; envelope statuses including injected failure; settings mapping 60/61.
The tests at `:86-164`, `:221-273`, `:938-1082` pin the old arithmetic and genre conjunction and are deleted, not adapted.

Unit (existing, to update): `mediaSyncItemPersistence.test.mjs` (new key, marker untouched, error keeps previous);
`classificationAuthoritativeSignalService.test.mjs`; `services/aiPromptBuilder.test.mjs` (line absent when the
setting is off; wording when on); `libraryLabelsService.test.mjs` and rule evaluation (list-valued `content_type`);
`libraries-routes.coverage.test.mjs` (stored-type readers); `queueTaskProcessorService.test.mjs` and enrichment tests
(marker shape unchanged); `signalCollector.test.mjs`; `classification.test.mjs`.

Integration (targeted, existing harness): a sync of an item that has the enrichment marker keeps the marker and gains
`content_categories`; the refill query does not select it afterwards; the post-upgrade task on rows with and without
provider data; the about-twenty integration tests that seed `metadata.content_analysis` keep passing unchanged
(they seed the marker).

Legacy path (H1): for each of the three no-candidate reasons, the result object equals today's apart from
`signalContext.signals`; no call to the collector, the retriever or the weight loader (spies); a null policy result
yields the explicit operator-decision error.

Measurement check (developer, optional, local container, read-only): rerun `detector-eval/*.mjs` against the
implemented module instead of `rules.mjs` and compare with section 11. The scripts live in a temporary folder; if
the owner wants them kept they should be copied into `server/src/scripts/` in unit C with synthetic fixtures only.

Do not run the full suites for this work beyond the normal handoff.

---

## 11. Acceptance criteria

The gate is synthetic fixtures and properties, which hold on any installation. Figures from the owner's library
(section 11.3) are supporting evidence: they are reported, not required, and no test may contain a library name,
a library count, or a number taken from one installation.

### 11.1 Gate: fixtures and properties

Detector (units A, C). Fixtures are hand-written items with invented titles.

1. **Reachability.** Each of the nine categories is reported at the default setting by a fixture for each of its
   strong rules (today 6 of 9 categories can be reported at all).
2. **Catalogue-only reachability.** Each category is reported strong from a fixture that has only catalogue-class
   evidence: genre IDs, keywords, original language, media type, certificate band; empty title and overview; no
   genre names.
3. **Name and text invariance.** For every fixture that is strong through catalogue-class evidence, replacing all
   genre names, the title and the overview with arbitrary strings (including strings in Cyrillic, Japanese and
   Arabic script) leaves the set of strong detections unchanged.
4. **Unknown never counts.** For every fixture, replacing the certificate with an unrecognised string, or genre
   names with unrecognised strings when IDs are absent, never adds a detection. (Removing evidence may remove one.)
5. **Certificate equivalence.** Fixtures that differ only in carrying an equivalent certificate from another listed
   country (for example US `TV-MA`, German 16 and 18, British 18) give identical results; so do the `country/rating`
   and `COUNTRY-rating` spellings of the same certificate.
6. **Whole terms.** A table of each definition term against known containing words (`detour`, `tourist`,
   `tournament`, `devoted`, `mechanic`, `mechanical`, `competent`, ...) yields no match; plural and possessive forms
   match; terms in unspaced scripts match as substrings.
7. **Monotonic evidence.** In a generated test, adding any definition term as keyword, genre ID or text to any
   fixture never removes a detection or lowers its strength, except through the enumerated vetoes.
8. **Order independence, determinism, purity.** Shuffled inputs give the same result; the pure function performs no
   I/O (it receives no database handle and its module imports none).
9. **Statuses.** `detected`, `none`, `disabled` and `error` are each produced by a test, and an injected failure
   never yields `none`.
10. **No per-item query.** A sync of N fixture items performs a number of settings reads that does not grow with N.

Installation independence (all units):

11. **No library in detection.** `detectContentCategories` has no library parameter; the definitions module contains
    no library identifier or name; a source test asserts that no module touched by this work compares a library
    name with a literal or a pattern (the existing ones in section 15.1 are removed or listed as exceptions with an
    owner-approved reason).
12. **Two-installation invariance.** The same set of fixture items placed into two different library layouts (for
    example by category, and by video quality) produces identical stored categories for every item.
13. **Coverage is stated.** The stored result and the app show which evidence was available (genre IDs, keywords,
    original language, certificate band) so "nothing found" is distinguishable from "not enough catalogue data".

Storage (unit B), on fixtures:

14. After a sync and an enrichment pass, no fixture row has a `content_analysis` object without
    `source = 'metadata_enrichment'`, and a second, unchanged sync selects no additional row for refill.
15. The stored-category readers return category identifiers, never a media type.

Consumers (units D, E):

16. With the prompt switch off, no prompt contains a category line.
17. A failed evaluation is shown in the app as a failure.

Legacy path (unit H):

18. H1: for a request with no policy candidate, no embedding call and no profile-score query is made, and the
    persisted result equals today's except `signals_json`.
19. H2: no source file references the removed calculator; `GET /api/confidence/weights` returns 404; the
    Settings > Confidence page loads and saves as before.

### 11.2 What is deliberately not a gate

Precision and recall against any real library; counts of detections; any figure in sections 3, 4 or 15. A release
is not blocked or approved by them.

### 11.3 Supporting evidence from the owner's library (not required to hold elsewhere)

Reported so reviewers can see the rules are not merely self-consistent. Measured on 7,628 items, held-out split
where a split applies (sections 3.8, 4, 15.2):

- Unrelated-word matches removed: 93 of 93; inflected forms kept: 141.
- Strong detections: 2,341 over 2,145 items (shipped detector: 73).
- Against the owner's own filing, a strong detection sat in the matching specialised library 94-99% of the time for
  stand-up, holiday and reality content.
- Monotonicity: 0 violations in 78,480 checks.
- Portability: see the table in 15.2.

A developer may rerun `detector-eval/*.mjs` against the implemented module on a local library as a sanity check.

---

## 12. Work units and dependencies

| Unit | Content | Depends on | Ships alone? | Behaviour change |
| --- | --- | --- | --- | --- |
| A | Shared matcher + tests | - | yes | none (unused) |
| A2 | Policy engine's `keywordMatchesTerm` delegates to the shared matcher | A, sibling spec agreement | yes | policy scores: keyword rules start matching plurals and terms inside catalogue keywords. Must be evaluated by the sibling spec's harness; not part of this spec's acceptance |
| B | `content_categories` key, readers moved, post-upgrade repair | - | yes | stored labels only |
| C | Definitions + pure detector + analyzer wrapper + sync/enrichment writers | A, B | with D | more stored labels |
| D | Consumers (prompt gate, Discord, API, rule field, replay, persistence clean-up) | C | with C | prompt line off by default |
| E | Settings card, category display, three settings | C | with C/D | UI |
| F | Remove duplicate definitions (`mightBeAnime`, event types, SQL `LIKE`) | C | yes | fewer anime web searches; event-type rule field narrows |
| G | Purpose suggestions from categories (separate design, under the rules of 15.3; open, decision 7) | C, sibling spec | yes | none until an operator accepts |
| H1 | Explicit no-candidate fallback + in-app count | - | yes | none in outcome; fewer calls |
| H2 | Delete legacy confidence calculation and endpoints | H1, decision 4 | yes | API removal |
| H3 | Remove stored weights | H2, decision 5 | yes | data |

Dependencies on the sibling (policy engine) spec:

- A2 changes inputs to preset and purpose scoring; that spec owns the decision and the measurement.
- G needs a stable answer on how a matched required keyword/genre purpose rule becomes specialised identity evidence
  (`policySpecializedDestinationIdentityEvidence.mjs`) and how preset weights combine, because a suggested purpose is
  only useful if a matched identity rule actually separates the specialised library from the broad one.
- If that spec changes the confidence scale or cap, 5.1's compatibility constants (90/60) are unaffected, but any UI
  that shows both must keep them visually distinct.
- Generated policies use the media server's genre names, while new requests carry TMDB's. Locally 4 of 10 policies
  require a genre TMDB cannot supply; on a non-English media server every generated genre rule would be unmatched
  (15.1). The genre ID and alias list of 5.3 are offered to that work as the shared vocabulary.
- `policyEngineUtils.mjs:12-13` orders US certificates only; the age-band table of 5.3 is the same need.
- `policyStarterTemplateSuggestions.mjs:108-109` matches presets to libraries by name (decision 12).
- This spec does not need the sibling's work for units A, B, C, D, E, F, H.

---

## 13. Risks

| Risk | Mitigation |
| --- | --- |
| Labels are proxies; catalogue labels are circular for keyword rules | Library label used as the independent check; acceptance uses both; numbers are from one library |
| One owner's library; other operators have different catalogues, languages, media servers | Section 15: strong rules on catalogue evidence, gate on synthetic fixtures and invariance properties, no library input; the settings card shows per-library counts and which evidence was available; no routing effect without operator action |
| Portability was simulated (names made unrecognisable), not measured on real foreign-language installations | Stated in 15.2; the invariance properties in 11.1 do not depend on the simulation |
| Existing library items have no stored genre IDs until re-observed | Alias list resolves names meanwhile; coverage shown in the app |
| Live requests carry TMDB genres, the extract has media-server genres | OMDb-genre rerun moved aggregates < 3 points; TMDB has no `Game Show` or `Anime` genre, so those two strong rules fire only on media-server input (TMDB genre lists recalled, not re-fetched) |
| Non-Latin matching unmeasured on real data (0 such items) | Synthetic tests; substring rule for unspaced scripts can over-match short terms, so definitions should avoid terms shorter than two characters in those scripts |
| Plural rule accepts `s`/`es` only; other languages and irregular forms are missed; `es` can over-accept (`concertes`) | Accepted: misses are recall loss on supporting text evidence only; strong evidence is mostly catalogue keywords and genres |
| More detections in prompts could change AI adjudication | Off by default; operator-visible switch with counts |
| Marker repair task misjudges a row | Writes only the shape enrichment writes; never deletes the key on rows with provider data; counts shown |
| `content_type` rule conditions start matching more items | Only the legacy path evaluates them, and it cannot route (3.6); disappears with H2 |
| Removing the legacy calculation hides a production path not seen locally | H1 keeps the outcome and adds an in-app count before H2 removes code; production usage was not measurable here |
| Event-type narrowing (unit F) changes stored rule matches for `event_type` | Same containment as above; sports/ppv/awards lists are kept as they are |
| `holiday` covers Christmas and Hanukkah only; other holidays are in the `event_holiday` preset | Category meaning documented in the card; extending definitions is a data change with its own measurement |
| Definitions drift from presets again | Unit G should derive suggestions from definitions, and a test should assert that a preset sharing a category name does not list a term the definition dropped as noise (`tour`) |

---

## 14. Decisions

### Settled by the owner (2026-12-24)

- **Direction (was 1).** Evidence rules replace the point score. Results get their own stored key. Whether
  categories influence routing is **not** settled; the scoring evaluation is measuring it.
- **AI prompts (was 2).** The category line is not sent after upgrade; the app has a switch.
- **Category list (was 3).** The nine identifiers stay.
- **Older confidence calculation (was 4, and the endpoint part of 5).** Retired in two steps: an in-app count first,
  then the code and `/api/confidence/*` removed one release later.
- **One shared set of category definitions (was 8).**
- **New requirement.** The design must not depend on this installation's library names, library mix, language,
  country or media server. Section 15 applies it; section 11 gates on it.

### Still open

5. **Stored `weight_*` rows and `confidence_threshold`.** Recommended: leave them for one release after the code is
   removed, then delete them and make restore ignore them in older backups. Alternative: keep them (inert, still
   exported and imported).
6. **`content_analysis_log`.** Recommended: stop writing to it (it has never held a row) and drop it under the
   existing table-rebuild programme. Alternative: write every detection to it, duplicating other stores.
7. **Purpose suggestions (unit G).** Recommended: plan next, with the policy-scoring work, under the rules of 15.3.
   Without it detection stays informational.

### New, raised by the installation-independence review

9. **Store TMDB genre IDs.** Recommended: yes. Add `genre_ids` to the stored catalogue observation for library items
   and keep them on request metadata (they are in responses the app already fetches; no additional request per
   item). Existing library items gain them as the existing background observation revisits them; until then genre
   names are resolved through the alias list. Cost: a version step in the observation record
   (`inventoryTmdbObservation.mjs:27-49`) and one TMDB details request per already-observed item, spread by the
   existing schedule. Alternative: resolve names only; then documentary, reality and adult animation are not
   detectable on a non-English media server (15.2: 0%, 20%, 66%).
10. **Certificates.** Recommended: compare age bands, keep the certificate's country with it, and when asking TMDB
    prefer the installation's configured country before falling back to US (today US only, `tmdb.mjs:233,241`).
    Which country an installation uses needs a setting in the app. Alternative: bands for media-server certificates
    only, TMDB stays US-only; simpler, and adult animation then depends on a US certificate existing.
11. **Operator-defined categories.** Recommended: not now (15.4). Alternative: build an editor in this work, at
    roughly the cost of the rest of units C-E together.
12. **Existing library-name heuristics** (`librariesRouteRuleHelpers.mjs:30-137`,
    `librariesRouteRuleSuggestBasic.mjs:137-149`, `policyStarterTemplateSuggestions.mjs:108-109`). Recommended: remove
    the first two with unit F (no client code calls those routes) and hand the third to the policy-scoring work,
    since starter templates are its area. Alternative: leave them; they then remain the only place where a library's
    name decides what is suggested for it.

---

## 15. Installation independence

Added after the owner's review: other installations have different library names, a different mix of libraries,
other languages and countries, and other media servers. This section audits the existing code and the proposed
rules for assumptions about this installation, measures what survives elsewhere, and states the rules that keep
the design neutral. Script: `detector-eval/agnostic.mjs`.

### 15.1 Audit

**How each source supplies the fields [code]**

| Source | Genres | Certificate | Title / overview | Language requested |
| --- | --- | --- | --- | --- |
| Plex | `Genre[].tag` names (`mediaServers/plex.mjs:123`) | `contentRating` string (`:127`) | `title`, `summary` (`:119,137`) | none; the request carries only paging and `includeGuids` (`:95-107`) |
| Emby and Jellyfin (one shared implementation) | `Genres` names (`mediaServers/shared/createEmbyLikeService.mjs:107`) | `OfficialRating` string (`:111`) | `Name`, `Overview` (`:103,116`) | none (`:83-91`) |
| TMDB, request path | `details.genres[].name`; the IDs are discarded (`classificationMetadataEnrichmentService.mjs:53`) | US only, `'NR'` otherwise (`tmdb.mjs:233-234,241-242`) | TMDB default language; no `language` parameter is sent (`tmdb.mjs:151-157,169-175`) | - |
| TMDB, stored for library items | not stored: the observation keeps keywords, original language and production companies only (`inventoryTmdbObservation.mjs:41-49`) | not stored | - | - |

Consequences:

- The sync stores whatever names and text the media server returns. Nothing in the code asks for, records or checks
  their language. These servers keep metadata in the language and certificate country configured per library, so a
  German, French or Japanese library delivers genre names, titles, summaries and certificates in that convention
  (product behaviour, recalled; the repository neither confirms nor prevents it). **[code + recalled]**
- Genre names from the media server are a different vocabulary from TMDB's even in English. In this library 248
  items carry one of 13 genre names TMDB never emits (`Game Show`, `Home and Garden`, `Anime`, `Children`,
  `Biography`, ...). **[measured]**
- Certificates are already mixed here: 64 items carry a non-US certificate (bare ages such as 15 and 16) and 636
  have none, `NR` or unrated. **[measured]**
- 704 of 7,628 items have no catalogue keywords; 24 have no original language; 25 have no genre. **[measured]**
- TMDB genre IDs are stable across languages, and TMDB keywords are a single English vocabulary (recalled, to be
  confirmed during implementation). Neither is kept today in a form a rule can use for library items: IDs are
  dropped everywhere. **[code]**

**Assumptions in the existing code [code]**

| Assumption | Where |
| --- | --- |
| English genre names | `contentTypeAnalyzer.mjs:24,33,42,53,92` (`requiredGenres`); seeded presets (`content_presets.signals`, e.g. `documentary`, `tv_reality`); `classificationMetadataServiceShared.mjs:43-48` |
| English title/overview terms | `contentTypeAnalyzer.mjs:20-91`; `classificationMetadataServiceShared.mjs:63-70`; `librariesRouteRuleSuggestBasic.mjs:84-86` |
| US certificates | `contentTypeAnalyzer.mjs:43-44`; `policyEngineUtils.mjs:12-13` (certificate order, sibling's file); `tmdb.mjs:233,241` |
| English is the normal language | `librariesRouteRuleSuggestBasic.mjs:68` (suggests a language rule only when the single language is not `en`), `:75` (`ja` labelled "Anime") |
| A library's name says what it holds | `librariesRouteRuleHelpers.mjs:30-137` (name contains `kid`, `family`, `christmas`, `hallmark`, `anime`, `comedy`, `standup`, `horror`, `doc`, `action`, `sci-fi` -> rules); `librariesRouteRuleSuggestBasic.mjs:137-149` (name contains `anime`); `policyStarterTemplateSuggestions.mjs:108-109` (preset key or name contained in the library name) |
| One studio brand is a category | `librariesRouteRuleSuggestBasic.mjs:86,124-135` (`hallmark`) |
| Media-server genre names are usable in policies | Local policies are generated from library profiles: 4 of 10 have a required genre that TMDB cannot supply for a new request (`Anime`, `Game Show`, `Home and Garden`, `Biography`). **[measured]** On a non-English media server every generated genre rule would be in that position. This is the policy-scoring work's area; reported there as a dependency (section 12). |

**Assumptions in the rules as first proposed (`rules.mjs`)**

| Assumption | Status |
| --- | --- |
| Library names | None. The detector takes no library input. Library names appear only in the evaluation's reference labels (`common.mjs`) and in the findings tables of 3.8 and 4. |
| Which categories have a library | None in the rules. The fixed `bestMatch` order (narrow before broad) is a property of the categories, not of any library layout. |
| English genre names | Yes, in every genre condition and in three vetoes. Replaced by genre IDs with an alias list (5.3). |
| US certificate strings | Yes, in adult animation's rule and veto. Replaced by age bands (5.3). |
| Media-server-only genre names (`anime`, `game show`) | Yes, as two strong rules. Kept, but as named aliases, and no category depends on them alone. |
| TMDB keywords present | Yes: concert and halloween have almost no other strong evidence (15.2). Stated as a limit, shown in the app (acceptance 13). |
| English title/overview terms | Yes, as supporting evidence and two title rules. Kept as such; never required. |
| Western seasonal calendar | `holiday` means Christmas and Hanukkah; `halloween` is its own category. Identifiers are settled; the meaning is documented in the app. Other observances are for operators to express as purpose rules (15.4). |

### 15.2 What survives on a different installation [measured]

Evidence rules, strong detections only; 2,341 detections on the unmodified input. Each row degrades the input the
way another setup would and counts how many of those detections remain. "Another language" is simulated by making
names unrecognisable (genres) or absent (title, overview); no translation was done.

| Condition | Survive | Lost almost entirely | Shipped detector (73 unmodified) |
| --- | --- | --- | --- |
| Genre names in another language | 69.6% | documentary 0%, reality 20%; adult animation 66%, stand-up 75% | 56 |
| Title and overview in another language | 93.4% | none (stand-up 75%, holiday 92%) | 63 |
| Genres, title and overview in another language | 65.9% | documentary 0%, reality 20% | 55 |
| No catalogue keywords | 70.6% | concert 4%, halloween 14%; stand-up 50%, anime 57%, holiday 67% | 4 |
| No keywords and no original language (what the sync has before TMDB data arrives) | 68.4% | anime 8%, Korean drama 0%, concert 4%, halloween 14% | 3 |
| No keywords, and genres/title/overview in another language | 0.2% | everything except Korean drama | 0 |
| Non-US certificates | 98.6% | adult animation 66% | 69 |
| Genres limited to TMDB's vocabulary (stand-in for genre IDs) | 99.9% | none | 73 |
| TMDB-vocabulary genres, title and overview in another language | 93.3% | none (stand-up 75%, holiday 92%) | 63 |

Reading:

- **Genre names are the weakest link.** A consistent foreign genre vocabulary removes 30% of detections and all of
  documentary. The same input with genres expressed in TMDB's vocabulary keeps 99.9%. Strong genre rules must use
  TMDB genre IDs.
- **Catalogue keywords carry most of the narrow categories.** Without them concert and halloween nearly vanish.
  Keywords come from TMDB, are the same for every installation, and exist for 91% of this library.
- **A media server alone is not enough outside English.** With no TMDB data and non-English names and text, 0.2%
  survives. Detection therefore has to run on catalogue evidence fetched by TMDB ID; the pass over raw sync input is
  best-effort and must be labelled as such (`input: 'media_server'`, 7.1).
- **Text matters least.** Losing English titles and overviews costs 7%.
- **Name-based vetoes fail open.** Foreign genre names produced 2 Korean-drama detections on animated series, and
  foreign certificates 1 adult-animation detection on a children's title. Hence "unknown never counts" and
  catalogue-only vetoes (5.3).
- The shipped detector degrades the same way from a far lower start.

Limits: simulated, not real foreign metadata; one library; "TMDB-vocabulary genres" stands in for genre IDs, which
are not stored today; certificate mapping was one synthetic US-to-German table.

### 15.3 Categories and libraries

A category is a fact about a title. A library is a decision of one installation. The link between them is never
built in.

**Rules**

1. No definition, rule, suggestion, default, test or screen names a library or matches on a library's name.
   Detection receives no library input and returns the same result for a title on every installation.
2. A link between a category and a library exists only in two forms: (a) a statistic computed from that
   installation's own contents ("N% of this library's titles are in this category; M% of this category's titles of
   the same media type are in this library"), shown as evidence; (b) a purpose rule the operator saved. Only (b) can
   affect routing, and only through the policy engine's existing handling of declared purpose.
3. Statistics are descriptive. They are recomputed from current contents, carry their counts, and are never stored
   as a mapping from category to library.

**Cases**

| Situation | Behaviour |
| --- | --- |
| A category fits no library (its titles are spread roughly in proportion to library sizes, or there are too few) | No suggestion. The category remains visible on titles and usable in a purpose rule if the operator writes one. The app does not propose creating a library. |
| A category is concentrated in exactly one library of its media type | Unit G may show the evidence and offer the category as a purpose rule for that library. Nothing changes until the operator accepts. |
| A category is concentrated in several libraries (for example an HD and a UHD copy, or the same content per household member) | It cannot choose between them and is not offered as identifying purpose for any of them. It may be shown as a shared trait. If an operator declares it on more than one library, the policy engine already treats a match shared between candidates as overlap rather than identity (`policySpecializedDestinationIdentityEvidence.mjs:176-180,264-266`), so the decision falls to whatever else separates those libraries, or to the operator. |
| Libraries are divided on something else entirely (quality, person, source, age of release) | Every category spreads across them; no suggestion is made; the settings card says that categories do not distinguish this installation's libraries. Categories then serve as labels only. Detection must not try to infer the other axis. |
| A library mixes several categories (for example reality and documentary series) | Each category is reported with its own statistic; the operator may accept any, all or none. |
| A library is new or nearly empty | No statistic below a minimum count; no suggestion. |
| One library only per media type | Nothing to separate; no suggestion. |

Concentration needs two thresholds (share of the category inside the library, share of the library covered) and a
minimum count. Their values are for unit G's design and must be justified on synthetic layouts, including the
"divided by quality" and "divided by person" layouts above, not on this library. Tables 3.8 and 4 show what such
statistics look like on one installation and are not targets.

Existing code that breaks rule 1 is listed in 15.1 and in decision 12.

### 15.4 Should operators add or adjust categories in the app?

**Recommendation: not in this work.** Keep the nine built-in categories as shipped data, the same on every
installation, and let operators express anything installation-specific where they already can: purpose rules and
presets on a policy (keywords, genres, language, certificates per library). That surface already exists, is already
the only thing that can route, and is already per installation.

Reasons **[judgment]**:

- A category is only useful if it means the same thing everywhere (prompts, exports, shared presets, support).
  Per-installation edits to built-in categories remove that.
- What an operator actually needs ("Bollywood", "K-pop concerts", "Hallmark", a local holiday) is a routing wish
  for one library, which is a purpose rule, not a new global label.
- The language gap is handled without operator work by putting strong rules on catalogue evidence (15.2).

Cost of doing it now: a store for operator definitions with validation and versioning against shipped updates, an
editor with a live preview over the library, backup/restore and import/export, handling of rule conditions and
history that reference a category later edited or deleted, and tests for rules written by users. That is about as
much work as units C to E together, and it would delay them.

Cost of deferring: an operator whose media server and catalogue data are both sparse for a category cannot improve
detection of it themselves; they can still route with a purpose rule. Two cheap provisions keep the door open and
are part of unit C: definitions are plain versioned data with a documented shape, and every stored result records
the definitions version.

Later, if wanted, the smallest useful step is letting an operator add terms to a built-in category (never remove or
redefine), which avoids most of the cost above. Decision 11.
