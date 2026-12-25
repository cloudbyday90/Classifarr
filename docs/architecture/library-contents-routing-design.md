# Routing score: evaluation and change specification (revision 2)

> Approved 2026-12-24 as part of [the plan](library-contents-routing-plan.md), which governs where the two disagree.
> Figures are from one installation and are supporting evidence only. Study scripts were temporary and are not in the repository.
> The code described here is commit 755a490aa. The automatic routes that needed a local Ollama model were removed later that day.

Status: approved; not yet implemented. Revised 2026-12-24.
Every claim is tagged **[measured]** (run on the local instance; scripts in
a temporary folder),
**[code]** (read in the repository at commit 755a490aa) or **[judgment]**.
Paths are relative to `server/src/services/` unless they start with another folder.
Library names appear only in evidence tables for this one installation; no rule,
constant, gate or criterion below refers to a name, a category, a language, a
media server or a library count.

## 0. Correction to revision 1

Revision 1 measured "similar titles" with the stored `classification_embeddings`
vectors. Their text ends with `Classified: <library name>`
(`embeddingServiceFormatters.mjs:51`, `:117-118`) **[code]**, so the label was
inside the evidence. The repository's own documents had already flagged this
(`docs/architecture/inventory-semantic-sampler-design.md:67`,
`inventory-description-comparison-outcome.md:41-42`); revision 1 missed it.

Everything was re-measured with description-only vectors
(`inventory_description_vector_cache`; text is the synopsis only, hash of that
text: `inventoryDescriptionProjection.mjs:4-12`, `inventoryDescriptionCorpus.mjs:42-48, 95-106`
**[code]**), excluding the same identity and identical descriptions.
Coverage: 7,595 of 7,600 items have such a vector **[measured]**.

| Same items | Stored vectors (leaky) | Description only |
|---|---|---|
| Nearest neighbour is in the item's library | 85.1 % | 77.8 % |
| Majority of five | 88.0 % | 82.1 % |
| Has a neighbour at similarity >= 0.70 | 88.1 % | 66.3 % |
| Current rule, top-1 | 77.8 % | 72.5 % (difference -5.3 [-5.9, -4.7]) |
| Fixed-denominator rule, top-1 | 88.0 % | 79.6 % |
| Recommended rule, top-1 | 94.9 % | 94.1 % |

The stored text also holds title, genres and keywords, so the gap is not the
label alone; a label-free copy of the live text cannot be produced without
calling an embedding provider, which was not allowed.

What changed because of it and the later owner statements:

- All figures replaced. The recommended rule loses under one point; the current
  rule and the "fixed denominator" repair lose 5-8, because they lean on the
  single best neighbour.
- Headline is now request-shaped and time-ordered, plus 47 real operator placements.
- "Observed contents may never route automatically at adoption" is withdrawn
  (owner decision). It is replaced by a definition of a strong match.
- Fixed thresholds from revision 1 (100-item hold, 20-point margin, "score >= 90")
  are withdrawn: they fail on simulated installations (section 5).
- "No size prior" is kept, now with evidence from seven setups, and an
  answer-based prior is proposed for measurement only.

## 1. Goal and non-goals

### Goal

**Given a new request from Overseerr or Jellyseerr and what each library
already contains, name the library this operator would put it in.** What is
already in the libraries (as reported by the media server: Plex, Emby or
Jellyfin) is the intended basis of the answer. When the match is strong, route
automatically; otherwise ask, and hand the question side enough to ask well.

Guarantees:

1. **Ranking.** More supporting evidence never lowers a candidate. A source
   that could not run, or a value the installation has never seen, is not
   evidence against anyone.
2. **Honest strength.** "Strong" is something each installation has shown on
   its own contents, not a number that happened to work on one library.
3. **Operator authority stays above the score.** Hard limits, avoid rules, the
   safety gate, confirm-everything and declared purposes keep their force.

### Non-goals

- The question and answer side (see `operator-question-flow-design.md`); section 9 defines only
  what the score hands over.
- Content-category detection rules (sibling spec). Categories are consumed as
  one more field.
- A trained text model. Fixed constants did as well as fitted ones (section 4).
- Any release before 2026-12-31, and any change to live routing without an
  operator action in the app.

## 2. What happens today

### 2.1 Path of a request **[code]**

`classificationServiceCore.mjs:377-460`: webhook payload is parsed, then
`enrichWithTMDB` (`classificationMetadataEnrichmentService.mjs:30-69`) fills the
item; failure throws and nothing is scored. Fields present at scoring: title,
original title, year, overview, genres (TMDB names, English), keywords,
certification (US only, `tmdb.mjs:233, 241`; `NR` when there is no US value),
rating, popularity, original language, collection, production companies, top
cast, director. Not present: anything from the media server (the title is not
there yet), OMDb fields, the library-side genre names.

Library side: `libraryProfileObservation.mjs:27-43` reads genres, studio and
content rating from the media server item, and keywords, original language and
production companies from a TMDB lookup per item (`inventoryTmdbObservation.mjs`).
TMDB genres and certification are **not** stored for library items. So genres
and ratings are compared across two vocabularies by exact string
(`libraryProfileComputations.mjs:89-90`).

Missing at scoring time **[measured]**: on library items shaped like requests,
keywords 8.9 %, studio 4.4 %, rating 13.2 %, genres 0.9 %, overview 1.1 %. On
the 47 real requests: keywords 1, production company 14, certification 9
(`NR`), genres 0.

### 2.2 The rule **[code]**

`policyEngineEvaluation.mjs:304-362`: weighted average over sources with a score
above 0 (main 0.35, profile 0.25, pattern 0.15, similar titles 0.15, history
0.10), times an agreement multiplier `[1, 1, 1.05, 1.12, 1.20, 1.30]`
(`policyEngineSourceScoring.mjs:26-40`), cap 95; then discounts by evidence kind
(`policyCandidateCalibration.mjs`: x0.60 cap 55, x0.65 cap 60, x0.70 cap 60);
thresholds 85 / 60 / 40, close margin 1, a literal 70 in
`classificationRouteSafetyGate.mjs:268` and `classificationPersistenceService.mjs:289`.
`docs/architecture/policy-engine.md` describes a different rule (fixed sum,
0.40 / 0.25 / 0.20 / 0.15).

### 2.3 Defects in the rule **[measured on the real functions]**

| Evidence for one candidate | Score |
|---|---|
| main 80 only | 80.00 |
| main 80 + profile 1 | 49.44 |
| main 80 + profile 40 + pattern 40 | 65.71 |
| history 95 only | 95.00 |
| main 90 + similar 60 | 85.05 (automatic band) |
| main 90 + similar 60 + profile 60 | 82.88 (leaves the automatic band) |

In 20,000 random trials the rule lowered a candidate when evidence was added
2,511 times and scored a weak positive below a missing source 19,684 times.
83.9 % of real candidates with two or more sources score below their strongest
source. Input defects I1-I10 of revision 1 stand (preference dilution
`50 + 30 * matched / listed`, errors returned as 0, the profile cliff at 50, a
percent-sum profile fit, no media-type filter in similar-title search, best
single neighbour only, history as an exact lookup that can reach 95 alone, two
definitions of "close", the multiplier table duplicated).

### 2.4 Contents are not allowed to count **[code + measured]**

Purposes derived from the library profile admit candidates but score zero, and
`policySpecializedDestinationIdentityEvidence.mjs:100-147, 195-214` then classes
every leader as weak, capping it at 55. Result: **0 automatic** in every
condition measured locally, and none among production's stored decisions
(prompt_select 45, manual 26, prompt_confirm 12, supplied by the coordinator).

Why the rule exists **[code, docs]**:
`docs/architecture/specialized-destination-identity-evidence-calibration.md`
(2026-08-16) states "Library names, observed library contents, historical
placement, RAG, and AI must not resolve that ambiguity. Those inputs are not
policy authority"; the harm it prevented was a broad library looking like a
strong match for anything. `policy-provenance-scoring-outcome.md` (2026-11-08)
removed profile-derived purposes from the score because they were counted
twice (purpose channel, profile channel, agreement bonus: 62.13 became 30).

Verdict on the corrected evidence **[judgment on measurements]**:

- **Supported, keep:** do not count a profile-derived purpose in the legacy
  blend, and do not promote such drafts to declarations (measured in revision
  1 and unaffected by the leak: family movies 0 of 18, general movies 29 %
  agreement among would-be automatic placements).
- **Contradicted, replace:** "contents are never authority". Measured
  contrastively (each library against the others), cross-fitted and verified
  per destination, contents agree with the operator 98.3 % on the 75 % of items
  called strong, and 33 of 33 on real requests (section 6). The harm the rule
  guarded against (a broad library matching everything) is real for the
  percent-sum profile fit and does not occur with contrastive evidence, where a
  broad library gains nothing from traits every library shares.
- That document sentence conflicts with the owner's stated purpose and must be
  superseded when this work ships.

## 3. Method

- **Population [measured]:** 7,600 items in exactly one of ten local libraries
  (movie libraries of 32 to 2,820 items, TV of 46 to 975).
- **Shapes:** *request-shaped* (only fields a request carries; genres limited to
  names TMDB can emit; this is the headline), *second-provider* (genres from
  OMDb mapped to TMDB names), *library-shaped* (secondary).
  Real TMDB genres per library item are not stored and could not be fetched, so
  the request shape is a proxy.
- **Leak controls:** profiles rebuilt on ten folds; neighbours from
  description-only vectors, same identity and identical descriptions excluded;
  history dropped. Checked for the same class of leak elsewhere: no feature
  used reads `source_library_name` or `content_analysis`; genre and rating
  values concentrated in one library are content traits, not library-specific
  formats **[measured]**.
- **Harness check:** the scenario runner picks the same leader as the real
  `evaluateItem` on 99.1 % of items (current rule 72.3 vs 72.7 top-1).
- **Time-ordered:** eight later tenths scored from everything added earlier.
  **Stored dates are not reliable:** 53.8 % of items share one added day and
  79.8 % fall on twenty days (bulk import), so this is a weak stand-in for
  real arrival order **[measured]**.
- **Simulated installations:** the same items re-partitioned by rules that use
  no library name (section 5).
- **Operator answers:** 47 production placements made by hand, June to December
  2026, scored from local contents with the requested title removed. Nothing
  was tuned on them.
- Intervals are 95 % bootstrap (Wilson for counts).

Script run times exceeded the one-minute guideline in five runs (99 to about
190 s, at most six worker threads).

## 4. Results on this installation **[measured]**

### 4.1 Comparison of rules (request-shaped, description neighbours)

"Cov@98" is the share of items clearing a gate tuned on other folds to 98 %
agreement.

| Rule | Top-1 | Macro | Weakest library | Cov@98 | Cov@99 | Score >= 85: share / agree | Score >= 90: share / agree |
|---|---|---|---|---|---|---|---|
| Current | 72.7 [71.8, 73.8] | 81.3 | 51.2 | 8.3 | 7.1 | 33.6 / 73.2 | 21.5 / 88.0 |
| Current, no embeddings | 64.8 | 77.9 | 32.8 | 7.9 | - | - | - |
| Fixed denominator | 79.6 [78.7, 80.6] | 82.8 | 54.8 | 24.3 | 15.5 | - | - |
| Additive on existing source scores | 79.6 | 82.8 | 54.8 | 33.6 | 22.5 | 55.1 / 94.0 | 46.9 / 96.2 |
| Contents evidence, fitted constants | 93.9 | 88.2 | 51.6 | 82.7 | 60.6 | 86.5 / 97.5 | 81.6 / 98.1 |
| **Contents evidence, fixed constants (recommended)** | **94.1 [93.5, 94.6]** | **90.0** | **61.3** | **82.9 [82.1, 83.7]** | **57.6** | **79.7 / 98.3** | **72.4 / 98.7** |
| ... with category field | 94.5 | 90.7 | 64.5 | 86.0 | 69.5 | - | - |
| ... no embeddings | 89.1 [88.4, 89.8] | 89.4 | 80.6 | 66.4 | 38.6 | 38.5 / 99.0 | 27.8 / 99.3 |
| ... second-provider genres | 93.7 [93.1, 94.2] | 88.3 | 54.8 | 81.8 | 54.4 | 77.9 / 98.2 | 70.5 / 98.7 |
| ... library-shaped | 94.1 | 89.4 | 54.8 | 82.9 | 58.0 | 80.1 / 98.3 | 72.8 / 98.7 |
| Largest library of the media type | 49.9 | 20.0 | 0 | - | - | - | - |

Paired differences: recommended minus current +21.3 [20.3, 22.2] top-1 and +74.6
[73.7, 75.6] Cov@98; without embeddings +24.3; fixed denominator minus current
+6.8 [6.2, 7.4]; neighbours add +5.0 [4.4, 5.6]; fitted minus fixed constants
-0.1 [-0.3, 0.1]; category field +0.5 [0.3, 0.8] top-1 and +3.3 [2.8, 3.8] Cov@98.

The constants were refitted only to check the round values: fit
`[0.60, 0.38, 0.60, 0.92, 2.93, 1.14]` against round `[0.5, 0.5, 0.5, 1, 3, 1]`
(the neighbour-closeness constant moves from 2 to 3 against revision 1).

Score bands, recommended: 0-40 40 % agree (n = 67), 40-60 62 %, 60-85 85 %,
85-95 97 %, 95+ 99 % (n = 4,401). Current rule: not ordered (85-95: 70 %).

### 4.2 Per library, top-1

| Library (items) | Current | Recommended | + category |
|---|---|---|---|
| Anime movie library (32) | 61.3 | 61.3 | 67.7 |
| Seasonal movie library (1,466) | 81.3 | 92.5 | 95.8 |
| Comedy movie library (407) | 98.0 | 99.3 | 99.3 |
| Family movie library (1,229) | 85.2 | 90.9 | 90.0 |
| General movie library (2,820) | 51.2 | 95.4 | 94.8 |
| Anime TV library (46) | 91.3 | 91.3 | 95.7 |
| Live and game TV library (68) | 86.6 | 88.1 | 89.6 |
| Children's TV library (275) | 89.7 | 93.4 | 92.6 |
| Factual TV library (310) | 81.3 | 90.8 | 93.4 |
| General TV library (975) | 87.3 | 97.2 | 97.1 |

No library is below its current value. Category as one more contrastive term
(fitted run, without and with): Anime movie library 51.6 to 64.5, Anime TV library 84.8 to 91.3,
Seasonal movie library 92.9 to 95.2, Factual TV library 90.5 to 93.1,
Comedy movie library 99.3 to 99.0 (no gain). About 28 % of items carry a strong
category. Own items sent elsewhere at score >= 90: Anime movie library 1 of 31, Anime
TV library 1 of 46, Live and game TV library 0 of 67, Seasonal movie library 35 of 1,463,
Family movie library 12 of 1,221, General movie library 14 of 2,816.

### 4.3 Time-ordered (6,080 items; dates unreliable)

Current 56.8 [55.4, 58.1], by slice from 30.8 to 86.7. Recommended 82.5
[81.6, 83.5] (difference +25.7 [24.5, 27.0]); macro 57.3; score >= 90 on 65.8 %
at 94.4 %. "Largest library so far" 33.8. For 7.5 % of items the true library
did not exist yet in the earlier contents. Fixed score levels are **not**
reliable here (94.4 %, not 98.7 %); section 6 is the answer to that.

### 4.4 The 47 operator placements (held out)

36 of the 47 titles are in the local inventory, 35 of them in the library the
operator chose (confirms the id mapping); 11 have no local description vector
and were scored without neighbours.

| Rule | Same as operator | Per library (chosen: general movie 32, general TV 10, family movie 4, factual TV 1) |
|---|---|---|
| Production's stored first choice | 24 / 36 = 67 % [50, 80] | - |
| Current rule on local contents | 28 / 47 = 60 % [45, 72] | 15, 10, 2, 1 |
| **Recommended** | **43 / 47 = 91 % [80, 97]** | 28, 10, 4, 1 |
| Recommended + language, decade, category | 42 / 47 = 89 % [77, 95] | - |
| Recommended + prior from earlier answers | 46 / 47 = 98 % [89, 100] | family movie 3 of 4 |
| Recommended + library-size prior | 45 / 47 = 96 % [86, 99] | family movie 3 of 4 |
| Largest library of the media type | 42 / 47 = 89 % [77, 95] | 32, 10, 0, 0 |
| Most often chosen in earlier answers | 42 / 47 = 89 % [77, 95] | 32, 10, 0, 0 |

On the 21 rows where production captured the existing in-product shadow
ranking: its combined pick 16, its policy leader 18, recommended 20, largest
library 19.

Read this honestly: 47 is small and one-sided (42 went to the two biggest
libraries), so "always the biggest library" ties the recommended rule overall.
The recommended rule is the only one that gets the five non-default placements
right (5 of 5 against 0 of 5) and it gives up four of 32 in the biggest library
(three to one specialised library, one to another). The operator had seen the
system's suggestion, the local contents are a later snapshot, and dates do not
allow removing items added after each decision.

### 4.5 Prior **[measured]**

Library-size prior at coefficient 0 / 0.5 / 1:

| Setup | Top-1 | Macro | Weakest library |
|---|---|---|---|
| Real libraries | 93.8 / 93.7 / 93.0 | 88.0 / 82.4 / 75.2 | 54.8 / 25.8 / 6.5 |
| One dominant, four tiny | 81.8 / 92.9 / 94.5 | 70.0 / 52.2 / 35.1 | 30.4 / 4.3 / 0 |
| Split by original language | 90.9 / 96.3 / 97.6 | 76.4 / 71.4 / 66.1 | 59.6 / 43.6 / 32.4 |
| Same content split 80 / 20 | 64.7 / 75.1 / 78.3 | 50.4 / 49.8 / 49.8 | 28.1 / 7.7 / 1.1 |
| Time-ordered | 82.5 / 81.2 / 79.3 | 57.3 / 53.6 / 51.5 | - |

A size prior buys overall accuracy where one library dominates and removes
small libraries from consideration (items of libraries under 100 items
automatically sent elsewhere: 4, 8, 13 of 144 here). It also lowers time-ordered
accuracy and strong-match agreement (97.0 to 94.1 %). **Recommendation: no size
prior.** A prior learned from the installation's own answers did better on the
47 than the size prior but lost one of four family-movie placements and is measured
on the same 47 it learns from in sequence; it is specified as a shadow
measurement only (section 8, unit 6), never part of the strong test.

## 5. Does it hold on other setups? **[measured on re-partitions of the same items]**

Same fixed constants everywhere. "Rec" = recommended with the four base fields
and neighbours; "+fields" adds language, decade and category.

| Simulated installation | Libraries (sizes) | Current top-1 | Rec top-1 (macro) | Rec, score >= 90: share / agree | Largest-library baseline |
|---|---|---|---|---|---|
| Real libraries | 10 (31..2,816) | 72.3 | 93.8 (88.0); +fields 94.4 (91.2) | 78.9 / 98.3 | 49.9 |
| One library per media type | 2 | 99.9 | 100 | single candidate | 100 |
| Split by certification | 4 (594..2,983) | 97.7 | 99.2 (98.8) | 97.6 / 99.7 | 57.4 |
| Split by original language | 4 (94..5,792) | 86.2 | 90.9 (76.4); +fields 99.5 (94.3) | 54.1 / 97.7 | 96.9 |
| Split by decade | 10 (34..2,245) | 34.4 | 46.6 (44.0); +fields 99.4 (94.6) | 6.1 / **79.7** | 38.3 |
| One library per primary genre | 31 (10..2,009) | 44.5 (30 % confidently wrong) | 63.5 (47.5) | 13.1 / **87.9** | 32.4 |
| One dominant, four tiny | 10 (23..5,792) | 48.3 (18 % confidently wrong) | 81.8 (70.0) | 18.2 / 94.7 | 93.8 |
| Same content, random 50 / 50 | 4 | 50.6 | 49.8 | 9.5 / **51.0** | 50.6 |
| Same content, random 80 / 20 | 4 | 57.3 | 64.7 | 31.6 / **79.2** | 79.4 |
| Real libraries each split in two at random | 20 | 34.7 (23 % confidently wrong) | 46.1 | 3.2 / **53.9** | 25.2 |
| New installation, 5 items per library | 10 | 67.9 (macro 58.0) | 58.4 (62.8) | 0.1 / - | - |
| New installation, 20 per library | 10 | 59.9 (73.7) | 74.4 (80.5) | 11.9 / 96.6 | - |
| New installation, 50 per library | 10 | 76.4 (84.2) | 82.8 (89.6) | 21.9 / 97.6 | - |

Degraded inputs, real libraries (current top-1 / rec top-1 / rec macro):

| Input | Current | Rec | Rec macro |
|---|---|---|---|
| Baseline | 72.3 | 93.8 | 88.0 |
| No keywords (anywhere, or request only) | 69.8 | 92.4 | 82.1 |
| No embeddings | 64.0 | 89.1 | 88.2 |
| No studio | 72.3 | 93.2 | 85.5 |
| No certification | 74.4 | 91.0 | 86.8 |
| Genres in another vocabulary on both sides | 72.3 | 93.8 | 88.0 |
| Genres in another vocabulary on one side only | **53.6** | 92.7 | 86.9 |
| No keywords, studio, certification or embeddings | 61.0 | 73.2 | 60.8 |
| Genres only, mismatched vocabulary, no embeddings | 41.1 | 81.3 | 80.1 |

Conclusions:

1. **A fixed score level is not safe across installations.** Where contents do
   not separate the libraries the normalised score is still sometimes high and
   wrong half the time. Revision 1's "score >= 90" and 20-point margin are
   withdrawn.
2. **A per-installation scale does not fix it.** It removed the false
   confidence in the random splits (scale 0.3) and made the dominant-library
   and language setups worse (89 % and 97 % agreement at >= 90).
3. **The ranking is at least as good as the current rule everywhere except a
   five-item-per-library installation**, where neither is usable.
4. **Without a prior the rule loses to "largest library" when one library
   dominates or content cannot separate.** That is the price of protecting
   small libraries and is why strong must be verified, not assumed.
5. **A vocabulary mismatch on one side costs the current rule 19 points and
   the recommended rule 1**, because a value the installation has never seen
   is dropped as unknown (`inventoryProfileScoring.mjs:13`) rather than counted
   as a miss.
6. **Language and decade fields** turn two failing setups into 99 % ones and
   cost nothing here.

## 6. Recommended design

### 6.1 Contents match score

For an item and its eligible candidates C (same media type; hard limits, avoid
rules and safety exclusions applied first, unchanged):

```
E_c = 0.5*genres_c + 0.5*studio_c + 0.5*rating_c + 1*keywords_c
    + 0.5*language_c + 0.5*decade_c + 0.75*category_c
    + 3*neighbourMax_c + 1*neighbourShare_c

p_c     = exp(E_c) / sum over c' in C of exp(E_c')
score_c = 100 * p_c      (0 when the minimum-evidence rule fails)
```

- Field terms are `scoreInventoryProfileFields` (`inventoryProfileScoring.mjs:3-23`)
  unchanged: for each value v of the item that the installation has seen and
  that is not universal,
  `ln( ((n_cv + 1)/(N_c + 2)) / ((n_v - n_cv + 1)/(N - N_c + 2)) ) * n_v/(n_v + 3)`,
  averaged over the item's values, times `N_c/(N_c + 20)`. N counts items of the
  media type with that field, N_c those in library c. A field with no usable
  value is `null`: it adds 0 to every candidate and is reported as unavailable.
- `decade` is the release decade; `language` the original language; `category`
  the strong content categories from the detector. All three are ordinary
  values in the same formula; nothing is special-cased.
- `neighbourMax_c`: highest cosine similarity among the item's five nearest
  same-media-type library items (description-only vectors, the item itself and
  identical descriptions excluded) that are in c; 0 if none.
  `neighbourShare_c`: how many of those five are in c, divided by 5. There is
  no similarity cut-off.
- **Minimum evidence:** the leader needs `E > 0`; with a single candidate it
  needs `E >= 1`. Otherwise score 0 and the reason is too little evidence.
- The score is measured **without** the 95 cap; a cap would remove the 98 and
  99 levels used below. It is stored in its own field and does not overwrite
  the legacy score until the operator adopts it (section 10).
- No size prior. History is not a term (exact-title memory is handled before
  scoring; see section 9).

Worked examples:

| | genres | rating | keywords | neighbourMax | share | E | score |
|---|---|---|---|---|---|---|---|
| A | 0.8 | 0.4 | 0.6 | 0.81 | 4/5 | 0.40+0.20+0.60+2.43+0.80 = 4.43 | 93.9 |
| B | -0.5 | -0.3 | -0.2 | 0.70 | 1/5 | -0.25-0.15-0.20+2.10+0.20 = 1.70 | 6.1 |

Same item with no embedding provider: E = 1.20 and -0.60, scores 85.8 and 14.2.
Three candidates at E = 3.1, 2.9, 1.0: scores 51.5, 42.2, 6.3 (close; ask).
Two candidates with nothing known: 50 / 50, minimum evidence fails, score 0.

### 6.2 Strong match

A request is routed automatically on contents evidence only when **all** hold:

1. **More than one eligible candidate**, minimum evidence passed, no source the
   decision used is in a failed state.
2. **Score at or above the floor** (proposed 85) and at or above the
   operator's own automatic threshold for that library.
3. **Enough contents:** the leading library holds at least 30 items of the
   media type, and no library under 30 items holds 5 % or more of the score.
4. **Independent agreement:** the field terms together and the neighbour terms
   together each favour the leader over the runner-up. With no neighbours
   available, at least two separate fields must favour the leader.
5. **This installation has shown it for this destination:** the leader's score
   is at or above that library's *verified level*: the lowest of
   85, 90, 95, 98, 99 at which the installation's own replay (section 7) has at
   least 30 qualifying items sent to that library and a one-sided 95 % Wilson
   lower bound on agreement of at least 0.95. (With no disagreement that needs
   52 items.) A library with no verified level never receives automatic
   placements.
6. **The pair is separable** (section 6.4) and no declared purpose points
   elsewhere (section 6.3).

Items 3 and 5 make the definition relative to the installation: nothing is
routed on an installation, a library or a pair that has not shown separation,
whatever the score.

Accuracy and coverage, three strictness levels (automatic share / agreement
with the operator's placement) **[measured]**:

Looser: floor 80, bound 0.93, 20 items, either evidence family. Proposed: 85,
0.95, 30, both families. Stricter: 90, 0.97, 50, both families and neighbours
required.

| Test | Looser | Proposed | Stricter |
|---|---|---|---|
| Request-shaped, this installation | 86.9 / 97.3 | **75.3 / 98.3 [98.0, 98.6]** | 61.2 / 98.9 |
| Second-provider genres | 85.6 / 97.4 | 74.6 / 98.4 | 58.6 / 99.0 |
| No embeddings | 47.0 / 98.9 | 23.7 / 99.4 | 0 |
| No certification | 76.6 / 97.0 | 63.3 / 98.2 | 45.1 / 99.0 |
| Time-ordered (levels from earlier slices only) | 39.8 / 96.0 | **27.0 / 97.0 [96.2, 97.7]** | 11.4 / 96.2 |
| 47 operator placements (levels from library replay only) | 37, 0 wrong | **33, 0 wrong** | 23, 0 wrong |
| Split by certification | 98.6 / 99.6 | 81.4 / 99.7 | 80.4 / 99.7 |
| Split by language (+fields) | 70.1 / 99.2 (98.2 / 99.8) | 32.7 / 99.7 (95.8 / 99.9) | 32.6 / 99.7 |
| Split by decade (+fields) | 0.6 / 100 (98.9 / 99.8) | 0 (52.6 / 100) | 0 (50.6 / 100) |
| One library per primary genre (31) | 7.5 / 96.6 | 5.9 / 98.2 | 0.6 / 93.9 |
| One dominant, four tiny | 27.6 / 99.7 | 17.3 / 99.9 | 9.3 / 99.9 |
| Same content, random 50 / 50 and 80 / 20 | 0 | 0 | 0 |
| Real libraries each split in two | 0 | 0 | 0 |
| New installation, 5 / 20 / 50 items per library | - | 0 / 0 / 0 | - |

Reading: where contents cannot separate libraries nothing is routed, and where
something is routed agreement is 97-100 %. Zero wrong of 33 on real requests
bounds the error rate only below about 9 %. The time-ordered figure (97.0 %) is
below the random-fold one (98.3 %): either strong matches are somewhat less
reliable for genuinely new arrivals or the dates are too poor to say. That gap
is why section 10 adds a running check on corrections.

### 6.3 Declared purpose and contents together

- Hard limits, avoid rules and the safety gate remove candidates before
  scoring. Unchanged.
- A declared (operator-written) purpose that matches the contents leader is
  shown as a supporting fact. It does not lower the verified level.
- A declared purpose that points to a different eligible library than a strong
  contents leader: **ask**, reason `declared_vs_observed`, no recommendation.
- An installation or library with too little content keeps today's
  declared-purpose path exactly as it is; contents add nothing there.
- Profile-derived purposes keep scoring zero in the legacy blend (2.4).

### 6.4 Libraries that differ by something other than content

Quality (standard and 4K twins), owner, household member, storage location.
The replay computes, for every pair of libraries of a media type, how often
the score orders the pair correctly for items of either library. A pair is
**not separable** when the lower bound of that share is below 0.65
**[judgment; the one measured anchor is about 50 % for random splits; pairwise
figures for real libraries were not computed]**. Consequences:

- No automatic placement between the members of such a pair, at any score.
- The two are scored as one group first, so "one of these two" can still be
  recognised strongly, and the question is then only which of the two
  **[judgment, not measured]**.
- The reason handed to the question side is `not_separable`; the separator must
  come from the request (quality flag, requester) or an operator tie rule,
  both owned by `operator-question-flow-design.md`.
- The operator sees it before any request arrives: the Libraries page and the
  evaluation panel list the pair as "Classifarr can't tell these apart from
  what's in them", with the action to add a rule.

### 6.5 Vocabulary

- **Genres:** store TMDB genre ids for library items (extend
  `inventoryTmdbObservation.mjs`, whose bounded backfill already fetches
  keywords, language and companies) and for requests; compare by id. Media
  server names stay as a second field. This makes both sides one provider in
  any language. Measured cost of not doing it under the recommended rule is
  about one point; under the current rule 19.
- **Unknown is never a mismatch.** Already true of the contents fields; make it
  true of declared rules: a required genre or certificate that cannot be
  resolved is `unknown`, not failed.
- **Unreachable required terms:** 5 of 10 local policies list at least one
  genre TMDB cannot emit for that media type; none is fully blocked because
  each list also has reachable terms **[measured]**. When every term of a
  required list is unreachable the rule must be reported as "cannot be
  checked" in the policy editor and must not exclude the library.
- **Certificates:** request the certification for the installation's region
  instead of US only, and treat it in the contents score as a plain value
  (country + rating). Ordering (`policyEngineUtils.mjs:12-13`,
  `utils/ratingNormalizer.mjs:10-58`) is needed only for declared limits; an
  unmapped certificate there is `unknown`.

### 6.6 Stored embeddings without the label (separate unit)

- Queries carry no library name: request metadata has `source_library_name`, not
  `library_name`, and 0 of 7,821 history rows has that key **[measured]**;
  reclassification is the same path. So the label is in stored vectors only.
- It still harms live retrieval **[judgment]**: stored vectors are pulled toward
  the words of the library's name, which helps only when the name happens to
  describe the content and is noise otherwise; and live vector search has no
  same-identity exclusion and no media-type filter
  (`ragRetrieverQuery.mjs:40-52`), so reclassifying a placed title can retrieve
  its own labelled row.
- Change: stop appending the label on new writes
  (`includeClassificationLabel` default at `embeddingServiceFormatters.mjs:51`;
  eight callers pass `library_name`), exclude the same identity, filter by media
  type, and re-embed existing rows in bounded background work with progress in
  the UI. The contents score itself reads the description cache, so it does not
  wait on this.

### 6.7 Absolute choices from revision 1, reconsidered

| Choice | Verdict |
|---|---|
| 100-item small-library hold | Replaced by the 30-item floor plus the verified level (in practice 52 or more agreeing replay items). Generalises as a floor: measured 0 automatic at 5, 20 and 50 items per library. |
| 5 % hold for a small competing library | Kept inside the strong test; only measured as part of it, not on its own. |
| Similarity cut-off 0.70 | Removed. It depends on the embedding model (median best similarity here 0.72). |
| Neighbour closeness as raw cosine | Must be verified per installation. Raw cosine depends on the embedding model; only one model was available. The verified level protects automatic placement; ranking quality with another model is unmeasured. A relative form (rank of the similarity within the library's own distribution, as `libraryMatchBaseline.mjs` already computes) is the fallback if replay shows poor ordering. |
| Five neighbours | Not varied. Verify per installation through the replay. |
| 20-point margin, score >= 90 | Withdrawn (section 5). Closeness is relative: the runner-up holds at least half the leader's score. |
| Fixed constants | Generalise for ranking in every setup tried except five items per library. Not evidence for other collections. |

## 7. Evaluation each installation runs on itself

A bounded background job, no command line:

- **Replay:** every library item with an identity is scored from the fields a
  request carries, with profiles built without its fold and neighbours without
  itself. Items whose only provenance is an unreviewed automatic placement are
  left out of profiles, neighbours and the replay set (the dependency named in
  `operator-question-flow-design.md` 2.5).
- **Saved, aggregates only:** verified level per destination; separable or not
  per pair; agreement by score band; top-1 and macro for the contents score,
  the legacy score, "largest library" and "most often chosen in earlier
  answers"; counts of missing fields and failed sources; libraries too small.
- **Operator answers** are scored the same way as they accumulate and reported
  beside the replay, never mixed into it.
- **When:** after inventory sync settles and daily; resumable; cancellable;
  admitted through the existing resource admission.
- **Where it shows:** the existing evaluation summary in the Command Center
  (`client/src/components/command-center/EvaluationActivitySummary.vue`) and a
  per-library line on the Libraries page: "Automatic placement available",
  "Not enough titles yet (n of 30)", "Can't be told apart from <library>", or
  "Not reliable enough yet (agreement x % on n titles)".

Stale results: a verified level belongs to a formula version and a set of
libraries. Adding or removing a library, or a formula version change, clears
the levels for that media type until the next run.

## 8. Reuse before new modules

| Need | Existing module considered | Decision |
|---|---|---|
| Field evidence | `inventoryLearnedProfiles.mjs`, `inventoryProfileScoring.mjs` | **Reuse as is.** Default fields become genres, studio, rating, keywords, language, decade, category. |
| Combined contents score | `inventoryRankingShadow.mjs` (`descriptionMean + 0.25*tanh(metadataFit)`) | **Change in place** under a new version. It is already the per-request shadow capture; its present formula agreed with the operator on 16 of 21 production rows against 20 for the recommended one **[measured, tiny]**. No new score module. |
| Neighbours at request time | `policyInventoryEvidenceService.mjs` with the live description retriever | **Extend**: return the five nearest same-media-type items with library ids across the whole eligible pool (today: per-candidate neighbours for a separation check). Keep its "one bounded comparison, never fail the request" behaviour. |
| Replay on the installation | `automaticPolicyReplay.mjs` (fold-inferred purposes, training exclusions), `automaticEvaluationWorker.mjs` (lock, fingerprint, saved report, schedule) | **Reuse the worker and scheduler; add one report.** Its internals (`freshInventoryPolicyEvidence.mjs`) were read only in part: the implementer must confirm it can score request-shaped inputs before extending it. |
| Outcomes of saved decisions | `automaticDestinationEvaluation.mjs`, `destinationOutcomeEvaluation.mjs` | **Reuse** for the running check on corrections and for scoring operator answers. |
| Decision and reasons | `policyCandidateDecisionProjection.mjs`, `policyCandidateDecisionBand.mjs` | **Extend** the projection with the strong test and the hand-off (section 9). The band module keeps mapping thresholds to actions. |
| Model-independent closeness | `libraryMatchBaseline.mjs`, `inventoryNeighborCalibration.mjs` | Not needed now; the named fallback in 6.7. |
| Outcome metrics store | `policyCandidateContrastive*` (retrieval contract, outcome metrics, attribution) | **Not read in detail.** Check before adding any table; it may already hold what the running check needs. |
| Trained ranker | `inventoryLinearRanker*` | Not used: fitted constants gained nothing (-0.1 [-0.3, 0.1]). |

Can be retired once the strong test is live and accepted on an installation
(each is an owner decision, R8):

- `policyCandidateConsensus*` and `learnedEvidenceRouting*` as authorisers:
  they need a local Ollama model, which is installation-specific.
- `policyInventoryEvidenceScoring.mjs` / `inventoryDescriptionSeparation.mjs`
  (lifts the weak-evidence discount at fixed cosines 0.80, 0.75 and margin
  0.05: model-dependent constants).
- The weak-evidence cap as a blocker of contents evidence
  (`policyCandidateCalibration.mjs`), kept only for the legacy blend.
- `inventoryLinearRanker*`, `inventoryLeaderChallenge*`, `inventoryOutcomeCalibration.mjs`
  and the description benchmark family, if the owner no longer wants those studies.
- History as a score source (`policyHistoryScoring.mjs`); the similar-titles
  source that reads labelled embeddings (`ragEvidenceQualityGate.mjs`) after 6.6.
- Name matching: `routes/librariesRouteRuleHelpers.mjs:18-147` and
  `policyStarterTemplateSuggestions.mjs:49-63, 71-131` (below).

### Installation-specific assumptions found in the live path **[code]**

| Where | Assumption |
|---|---|
| `routes/librariesRouteRuleHelpers.mjs:18-147` | English substrings of the library name (kid, family, christmas, hallmark, anime, standup, horror, doc, ...) produce hard-coded rules and US ratings |
| `policyStarterTemplateSuggestions.mjs:49-63, 152-164` | ASCII-only tokens of the library name matched to template names; nothing for a non-Latin or empty name |
| `libraryProfileComputations.mjs:57-66, 89-90` | TV inferred from a `TV-` rating prefix; genres matched by exact string |
| `utils/ratingNormalizer.mjs:10-58`, `policyEngineUtils.mjs:12-13`, `contentTypeAnalyzer.mjs:44`, `tmdb.mjs:233, 241` | US certification system only |
| `classificationMetadataServiceShared.mjs:46-48`, `classificationRoutingServiceShared.mjs:62-66` | 'anime' and `ja` heuristics |
| `policySpecializedDestinationIdentityEvidence.mjs:37` | Only genres, keywords and studios count as content-bearing; language, decade, certification never can |
| `policyCandidateConsensus.mjs`, `learnedEvidenceRoutingService.mjs` | Local Ollama as primary provider; consensus needs two or three candidates |
| `embeddingServiceFormatters.mjs:117-118` | Library name inside the embedded text |
| `inventoryDescriptionSeparation.mjs:10-13` | Absolute cosine levels of one embedding model |
| `inventoryLearnedProfiles.mjs:28, 30` | At most 64 libraries; media types movie and tv only |
| tmdb service | No language or region parameter: English genre names, US certificates |

No media-server-specific field is read by the recommended score: it uses
genres, studio and rating as the media server adapter already normalises them,
plus TMDB-sourced fields. Emby and Jellyfin inputs were not available to test.

**Starter templates:** for a library that has contents, the contrastive profile
already names its most distinctive values, which is what the profile-derived
draft purposes are; that can replace name matching for suggestions. Suggestions
must stay drafts the operator edits (promoting them measured badly, 2.4). For
an empty library nothing can be inferred without the name; show the template
list and let the operator pick rather than guess from the name **[judgment]**.

## 9. What the score hands to the question side

Aligned with the `ask` object in `operator-question-flow-design.md` 2.2. The score supplies:

- `candidates`: ranked, at most four, each with `library_id`, `score`,
  `evidence_kind` (`contents`, `declared`, `both`, `none`), `supports` and
  `against` facts.
- `separating`: the terms whose contribution differs most between the first
  two candidates, or empty.
- `missing` (fields the item lacks) and `failed` (sources in error).
- `reason`, exactly one.

Fact codes the score can emit, all from numbers and the item's own values:
`similar_titles_share` (count, of k), `similar_title_closeness`,
`value_typical` / `value_atypical` (field, the item's value, share inside the
library, share elsewhere), `declared_rule_match`, `declared_rule_conflict`,
`library_size`, `pair_not_separable`.

Reason selection from score outputs:

| Reason | Condition |
|---|---|
| `source_failed` | a source used by the decision is failed (not merely absent) |
| `declared_vs_observed` | 6.3 |
| `new_library` | leader, or a competitor with 5 % or more of the score, has under 30 items; or the leader has no verified level because the replay has too few items for it |
| `not_separable` | first two form a non-separable pair (6.4), or `separating` is empty |
| `close_candidates` | runner-up holds at least half the leader's score and `separating` is non-empty |
| `too_little_evidence` | minimum evidence failed, or leader below the operator's confirm threshold |
| `confirmation_required` | strong, and the operator's own setting requires confirmation |

What must change in the ask-flow draft:

1. **One reason is missing.** A clear leader (not close, enough contents) whose
   score is below the verified level, or whose library has a replay that does
   not reach the bound, fits none of the eight. Add `not_strong_enough`
   ("probably X; Classifarr is not yet reliable enough for this library to
   place it alone"), recommended = yes, precedence after `close_candidates`.
2. **Scores are shares of 100 across candidates.** Example text such as
   "71 and 66" cannot occur; two close candidates read about 52 and 41.
3. **Neighbour counts are out of 5**, not 20; templates should take k from the
   fact.
4. Its "scoring margin (>= 20 proposed)" reference is superseded by the
   relative rule above; its `new_library` text ("too few to judge by") matches
   the 30-item floor.
5. Exact-title results (remembered title, earlier correction) never reach the
   score; the missing branch in `buildAutoRouteDecision` is the ask-flow's unit
   Q1 and this spec depends on it only in that history stops being a score term.

## 10. Rollout

1. **Shadow only.** The contents score is computed and captured beside the
   live decision (existing shadow capture). Nothing reads it for routing.
2. **Self-evaluation runs** (section 7) and its results are visible.
3. **Ranking adoption** (operator action in the app): candidates in questions
   are ordered and described by the contents score. Available when the
   installation's replay shows the contents score at least as good as the
   legacy score on top-1 and macro.
4. **Automatic placement from contents** (operator action, per library or for
   all verified libraries): takes effect only for libraries with a verified
   level, and only after the ask-flow units for reviewing and correcting
   automatic placements exist (its Q4 and Q5). **An upgrade alone never turns
   it on** (decision R2). The existing confirm-everything setting still wins.
5. **Running check.** After enabling, corrections of automatic placements are
   counted per destination; more than 2 of the last 20 pauses that destination
   and says so (same rule as ask-flow 2.5). The replay keeps running, and a
   destination whose verified level disappears stops receiving automatic
   placements on the next request.

Effect on thresholds: per-library automatic and confirm thresholds stay
operator settings; automatic needs the score at or above both the operator's
threshold and the verified level. The literal 70s go (ask-flow Q7). Legacy
per-source weights do not affect the contents score; the settings page should
say which method each control belongs to. Product text says "current scoring"
and "scoring from library contents"; no phase or unit labels.

Everything downstream that reads the score or its breakdown (unchanged list
from revision 1, still required): client `policyScoreExplanationComparison.js`,
`PolicyScoreExplanationComparison.vue`, `PendingQuestionRecommendationActions.vue`,
`policyQuestionDecisionPresentation.js`, `PolicyStatsModal.vue`, `History.vue`,
`PolicyCard.vue`, `usePolicyBuilderState.js`, `views/settings/Confidence.vue`,
`views/rag/AdvancedTab.vue`; server `policyEvaluationCapture*`,
`currentPolicyReviewFrame*`, frozen-policy replay
(`isolatedFrozenPolicyScoring.mjs`, `automaticPolicyReplay.mjs`,
`freshInventoryPolicy*.mjs`, which must pin the formula version), prompt
builders that quote bands, `classificationRouteSafetyGate.mjs:268`,
`classificationPersistenceService.mjs:289`, and stored `classification_history`
confidence (needs a formula-version column so statistics do not blend scales).
Number-pinning tests to split by version: `agreementMultiplier.test.mjs`,
`policyEngine.combinationModes.test.mjs`, `policyEngine.scoringFunctions.test.mjs`,
`policyEngine.resultContract.test.mjs`, `integration/policyEngine.test.mjs`,
both `policyNativeIntentContribution` tests,
`policyRuntimeQuestionScoreExplanation.test.mjs`, `policyCandidateCalibration.test.mjs`,
`policyCandidateRanker.test.mjs`, `policyDecisionBuilder.test.mjs`, client
`policyScoreExplanationComparison.test.js`, `policyQuestionDecisionPresentation.test.js`.

## 11. Properties, tests and acceptance

Properties (random-vector tests through the score function and through
`evaluateItem` with stub sources; zero violations required):

| # | Property | Current | Contents score |
|---|---|---|---|
| P1 | More evidence never lowers a candidate | fails 2,511 / 20,000 | holds, 0 / 20,000 |
| P2 | Weak positive never below missing | fails 19,684 / 20,000 | holds |
| P3 | An unavailable field or source changes no ranking | fails | holds (cancels) |
| P4 | Failed is distinguishable from absent | fails | holds (status) |
| P5 | An unseen value is unknown, not a miss | fails (exact string) | holds |
| P6 | Removing a trailing candidate keeps the order of the rest | holds | holds |
| P7 | Order does not depend on library size alone | n/a | holds |
| P8 | Scores across candidates sum to at most 100 | no | yes |
| P9 | Renaming every library, genre and rating consistently changes nothing | fails (name matching, US ratings) | must hold |

Simulated-installation suite in CI, on **generated** libraries (never the
private data): same content split at random; twins; one library per media
type; one dominant and several tiny; 5, 20 and 50 items per library; split by
language, by decade, by certification; 30+ small libraries; request genres in
a vocabulary the libraries never saw; each source missing or failing.

Acceptance, universal (must hold in every simulated setup):

| # | Criterion | Measured here |
|---|---|---|
| U1 | Properties P1-P9: no violations | P1-P8 0 violations; P9 not run |
| U2 | Same content split at random: no strong match, reason `not_separable` | 0 of 7,600 in three random setups |
| U3 | Under 30 items in the leading library: no strong match | 0 at 5, 20, 50 per library |
| U4 | Where strong matches occur, agreement on held-out folds is at least 0.95 | proposed level: 98.2 % or more in every setup; 97.0 % time-ordered |
| U5 | A missing or failing source never throws and never counts against a candidate | no exception in 15 degraded runs; the second half follows from the formula and was not separately tested |
| U6 | One-sided vocabulary mismatch costs at most 3 points of top-1 | 1.1 |

Acceptance, per installation (evaluated by the job in section 7, shown as pass,
fail or "not enough titles"):

| # | Criterion | Local value |
|---|---|---|
| I1 | Ranking adoption: contents top-1 and macro not below the legacy score (interval) | 93.8 vs 72.3; 88.0 vs 80.8 |
| I2 | No library with 100+ items more than 3 points below its legacy top-1; smaller ones listed, not gated | none below |
| I3 | Agreement does not fall from one score band to the next | holds; fails for legacy |
| I4 | A library receives automatic placements only with a verified level | 7 of 10 libraries have one |
| I5 | Contents top-1 and macro reported beside both trivial baselines; if contents do not beat them on macro the panel says contents do not distinguish these libraries | 88.0 vs 20.0 macro |
| I6 | After enabling: at most 2 corrections in the last 20 automatic placements per destination, else paused | no data yet |
| I7 | Operator answers, once 30 or more exist: agreement of strong matches reported with its interval; below 0.90 lower bound pauses automatic placement and says why | 33 of 33 on 47 answers |

## 12. Units of work

| # | Unit | Depends on | Changes routing? |
|---|---|---|---|
| 1 | Label-free stored embeddings; same-identity exclusion; media-type filter; background re-embed with visible progress (6.6) | - | Slightly (similar-titles source); ship with a before/after shadow count |
| 2 | Vocabulary: TMDB genre ids and regional certificates on both sides; unknown is not a mismatch; unreachable-term warning (6.5; shared with the detector spec) | - | Only where a rule was failing on an unknown value |
| 3 | Contents score in shadow: extra fields, neighbour evidence from the description retriever, score in the existing shadow capture, statuses for missing and failed (6.1) | - | No |
| 4 | Self-evaluation job, saved report, panel and per-library status (7) | 3 | No |
| 5 | Hand-off: `ask` fields and reasons from the projection (9) | 3; ask-flow Q6 | No (wording only) |
| 6 | Shadow measurement of a prior learned from operator answers (4.5) | 4 | No |
| 7 | Ranking adoption switch (10.3) | 4 | Order and text of questions, by operator action |
| 8 | Strong match and automatic placement per library (6.2, 10.4, 10.5) | 4, 5; ask-flow Q4, Q5 | Yes, by operator action |
| 9 | Suggestions from contents instead of library names (8) | 3 | No |
| 10 | Retirements (8) | 8 accepted on the installation | Removes side routes |
| 11 | Optional: repair the legacy blend (fixed denominator, +6.8 top-1) | - | Yes; only worth doing if 7 and 8 are delayed |

Units 1, 2, 3 and 9 are independent and can be built in parallel; none needs a
release before 2026-12-31.

## 13. What is supported beyond this one installation, and what is not

Supported generally (follows from the mathematics or the code, or held in
every re-partition):

- The current rule's defects (2.3) and the label inside stored vectors.
- The contents score never lowers a candidate for added evidence and treats
  unknown values as unknown.
- A fixed score threshold is unsafe; a verified level per destination routed
  nothing wherever contents could not separate libraries.
- A size prior trades small libraries for overall accuracy.

Supported only for this collection (one owner's 7,600 items, one media server,
English TMDB metadata, one embedding model):

- Every absolute accuracy and coverage figure.
- That the round constants are good ones; that five neighbours and raw cosine
  work; the 0.65 separability line; the benefit of the category field.
- Behaviour with Emby or Jellyfin metadata, non-English metadata, another
  embedding model, more than 31 libraries, or a different kind of collection.

The re-partitions change how libraries are cut, not what is in them. They are
evidence about mechanism, not about other people's collections. That is the
reason every per-installation number is computed by the installation itself.

## 14. Could not be measured

- Real request metadata for library items (TMDB genres and certificates are
  not stored; no external requests were made with private titles).
- A label-free copy of the live similar-titles text (needs an embedding provider).
- Other embedding models, other media servers, other metadata languages.
- True arrival order (dates are bulk-import dates).
- Declared purposes written by an operator (none exist locally), patterns and
  related evidence (no rows), history as a source.
- The pair-separability rule and group scoring of 6.4, the answer-based prior
  beyond 47 rows, property P9.
- Production configuration and contents (not contacted); AI, consensus and
  Ollama routes (not called).
- Self-reinforcement from automatic placements (none exist).

## 15. Risks

- **New arrivals differ from the library.** Time-ordered agreement of strong
  matches was 97.0 %, not 98.3 %. Mitigation: running check on corrections,
  per-destination pause, operator answers reported separately.
- **Labels are placements.** The replay rewards reproducing existing
  misplacements; about 1-2 % of local items look misplaced.
- **Self-reinforcement.** Automatic placements become contents. Mitigation:
  exclude unreviewed automatic placements from profiles, neighbours and replay.
- **Biggest-library requests sent to a specialised library** (4 of 47 real
  requests, none of them called strong). Watch this in unit 6 before deciding
  on any prior.
- **Embedding provider absent or changed.** The score works without neighbours
  (89.1 % top-1) and verified levels are recomputed; coverage falls to about a
  quarter.
- **Request-path cost.** One profile lookup per candidate and one description
  embedding per request; profiles cached per inventory revision.
- **Two scores visible during shadow and adoption.** Formula version stored
  with every score; statistics never mix versions.
- **Replay cost on large installations.** Bounded slices, resumable; the local
  replay of 7,600 items took one to three minutes in the study scripts.

## 16. Decisions for the owner

Settled: contents may route automatically when the match is strong, otherwise
ask (owner, 2026-12-24).

| # | Decision | Recommendation | If the alternative is chosen |
|---|---|---|---|
| R1 | How strict is "strong"? | Proposed level: 75 % automatic at 98.3 % here; 33 of 47 real requests, none wrong. | Looser: 87 % automatic, about 1 in 37 placed differently (2.3 % of all requests). Stricter: 61 % automatic at 98.9 %, and nothing automatic without an embedding provider. |
| R2 | May an upgrade start automatic placement by itself? | No. The upgrade starts measuring and shows results; the operator turns it on, per library or for all verified libraries. | Automatic when verified: routing changes on installations whose operators never looked, before the review and correction screens exist. Evidence does not contradict the cautious choice: time-ordered agreement is lower than replay agreement. |
| R3 | Prior | None in the score. Measure an answer-based prior in shadow. | Size prior: +1 to +13 points top-1 where one library dominates, small libraries effectively stop receiving anything (weakest library 6.5 % here). Answer prior now: 46 of 47 here, untested elsewhere, and it teaches the system to repeat the default. |
| R4 | Only one eligible library | Route automatically (existing limits and confirm-everything still apply); it is not a strength judgment. | Ask: an installation with one library per media type would be asked about every request. |
| R5 | Language, decade and category fields | Include all three. | Without language and decade, libraries cut that way are not recognised (46.6 % and 90.9 % instead of 99 %). Category: +0.5 top-1 here, clearer gains for four specialised libraries, none on the 47 answers. |
| R6 | The "contents are not authority" rule | Narrow it: keep zero score for profile-derived purposes in the legacy blend; allow contents through the strong test; supersede the 2026-08-16 document. | Keep as written: no automatic placement without hand-written purposes, which contradicts the stated purpose. |
| R7 | Re-embed stored rows without the library name | Yes, in background, after new writes stop adding it. | New writes only: old and new rows are not comparable for months. Leave as is: similar-title evidence keeps depending on what libraries are called. |
| R8 | Retire the Ollama-only side routes and the fixed-cosine lift | Yes, per installation, once the strong test is accepted there (same as ask-flow O8). | Keep: behaviour depends on the AI provider and on one embedding model's similarity scale. |
| R9 | Repair the legacy blend now (unit 11) | No, unless units 7-8 slip. | Repair: +6.8 points top-1 with today's evidence, at the cost of changing live numbers twice. |
| R10 | Compare genres and certificates by provider id, regional certificates | Yes, shared with the detector work. | Names only: correct for English, US, one media server; a required genre the request can never carry keeps silently failing rules elsewhere. |
| R11 | Libraries that content cannot separate | Detect, never place automatically between them, show the pair to the operator, let the request's quality flag or a tie rule decide. | Guess by size or name: confidently wrong about half the time in the measured random splits. |
