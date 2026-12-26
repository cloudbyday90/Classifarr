# Ask-the-operator flow: evaluation and specification

> Approved 2026-12-24 as part of [the plan](library-contents-routing-plan.md), which governs where the two disagree.
> Figures are from one installation and are supporting evidence only. Study scripts were temporary and are not in the repository.
> The code described here is commit 755a490aa. The automatic routes that needed a local Ollama model were removed later that day.

Date: 2026-12-24. Scope: the half of routing that runs when Classifarr does not place a request on its own.
Companion drafts (not edited here): `library-contents-routing-design.md` (score redesign, units A–H, decisions D1–D8) and `content-category-detection-design.md` (content categories), same folder.

Claim tags used throughout: **[M]** measured (local read-only database aggregates, or real functions run on synthetic input), **[C]** read in code, **[J]** judgment.
Paths are relative to `server/src/` unless they start with `client/`.
Evidence files: `ask-flow-eval\probe.mjs`, `probe-output.json`, `probe-route.mjs`, `probe-route-output.txt` (synthetic input only; no private data on disk).

---

## Part 1 — What exists today

### 1.1 The path of one request

| Step | Where | Notes |
|---|---|---|
| Request arrives | `routes/webhookRouteShared.mjs:184–185` (`POST /request`, `POST /overseerr`), enqueue at `:149` | Config lookup hard-codes `webhook_type='overseerr'` (`services/webhook.mjs:42`). The request's 4K flag is parsed (`services/webhookServiceShared.mjs:207`) and logged, then never read again. [C] |
| Queue worker | `services/queueWorkerLoopService.mjs:208` → `classificationServiceCore.mjs` `classifyQueueTask` 355–375, `classify` 377–585 | |
| Certain answers first | `classificationAuthoritativeSignalShared.mjs` — already in a library (`source_library` :57, `existing_media` :95), earlier correction (`manual_correction` :79), remembered title (`exact_match` :117) | All return confidence 100 and skip question building. [C] |
| Score the libraries | `policyEngineEvaluation.mjs` 26–231 → `policyCandidateDecisionProjection.mjs` 44–112 → `policyCandidateDecisionBand.mjs` 72–94 | Yields one of: place automatically / confirm one / choose one / manual. |
| AI role | `classificationDeterministicAiMode.mjs` 75–230 | automatic → AI skipped; choose → AI ranks shortlist; confirm → AI verifies; manual → AI abstains. AI can never authorise a placement (`classificationRouteSafetyGate.mjs:127–135`). [C] |
| Side routes | consensus (`policyCandidateConsensusService.mjs`, `policyCandidateConsensus.mjs`), learned evidence (`learnedEvidenceRoutingService.mjs`) | Both require a local Ollama model as primary provider. [C] |
| Build the question | `classificationRoutingServiceShared.mjs` `ensureDecisionQuestion` 78–143 → `policyQuestionBuilder.build` (:119) → `normalizePolicyRuntimeQuestion` (:129) | Second format ("native envelope") via `policyNativeClassificationQuestionHandoff.mjs` / `policyRuntimeQuestionPersistenceAdmission.mjs`, only when no question exists yet. |
| Save | `classificationPersistenceService.mjs` 281–324 | Waiting if a question exists, or confidence < 70 (literal, :289). Library is blanked while waiting. |
| Place or hold | `classificationServiceCore.mjs` `buildAutoRouteDecision` 156–200, `routeClassificationResult` 202–279 | |
| Tell the operator | Web: `routes/classificationRoutePending.mjs` GET `/pending` 45–86 → `client/src/components/command-center/NeedsAttentionPanel.vue`, `PendingQuestionRecommendationActions.vue`. Discord: `discordPendingNotification.mjs` (up to 5 "Resolve in …" buttons). | |
| Operator answers | Web: POST `/pending/:id/resolve` (`classificationRoutePending.mjs` 96–223). Discord: `discordPolicyQuestionAnswerHandler.mjs`. Both → `clarificationService.mjs:94` → `clarificationPolicyResolution.mjs` 78–494 | Stale-question check 211–237; marks completed, 100, `manual_classification` (355–372); then sends to Radarr/Sonarr and marks `routed`. |
| What is learned | `policyRuntimeExactItemMemoryAutoLearningService.mjs` 83–148 → `classification_evidence` scope `item_exact` | This title only. `policyRuntimeResolutionLearning.mjs` forces "outcome only" for everything else. [C] |
| Retry | `routes/classificationRouteShared.mjs:135`, `classificationRetryService.mjs:86`; UI button in Needs Attention | A new pending decision for the same title supersedes the old one (`classificationPendingDecisionLifecycleService.mjs`). |
| Nobody answers | `constants/classificationFlow.mjs:6` (7 days), `classificationMaintenanceService.mjs:37`, `staleClassificationHandoffRepository.mjs:11` | One automatic re-run, once ever per item, then it waits indefinitely. No reminder, no expiry found. [C] |

Measured locally [M]: 7,821 history rows; 7,708 are library imports. Of the 113 real decisions, none was placed automatically and none was answered by an operator (108 superseded/re-run, 5 failed). The answer path is complete in code but has never run on this instance. Learning tables are empty (`classification_evidence` 0, `learning_patterns` 0, `classification_corrections` 0, `clarification_responses` 0).

### 1.2 Which condition produces which question, and what the operator sees

Conditions (decision projection, run on synthetic input) [M]:

| Situation | Outcome |
|---|---|
| leader 90, runner-up 40 | automatic |
| leader 90, runner-up 88 | automatic (only a 1-point gap counts as close: `utils/policyThresholds.mjs:14`) |
| leader 90, runner-up 89.5 | choose one |
| leader 90 but evidence kind is weak, or rests on learned inventory support | choose one |
| 70 | confirm one |
| 45 | choose one |
| 30 or 0, or no active policies | manual |

What is stored and shown [M, C]:

- `policyQuestionBuilder` composes specific wording ("Which library fits best: A or B?", "Top candidates are close (62% vs 59%)") and runs a database query for presets. `policyRuntimeQuestionNormalizer.mjs` (`buildRuntimeQuestion` :299) then **discards all of it** and keeps only up to four library ids with scores. The stored text is one of two fixed frames: "Does this item belong in one of these destinations?" or "Is there enough evidence to treat this as a match?", with the reason "Current evidence is not strong enough to establish destination identity automatically."
- The second frame is a yes/no sentence shown with library-name buttons.
- "No candidates at all" produces the same "missing evidence" frame with three score-less options (the first three libraries, whichever they are).
- Any question whose text or metadata differs from the fixed frames is rejected at answer time as "Question refresh required" (`getRuntimeQuestionNormalizationStatus` :333; allowed keys :360).
- At read time the web UI adds a leading recommendation, its score, up to four facts **about the leader only** (`policyRuntimeQuestionDecisionPresentation.mjs:41, :94`), and a "why not automatic" line in internal vocabulary ("A score alone does not establish destination identity automatically.").
- Locally stored questions [M]: 22 — 13 "Destination fit", 6 "Missing evidence", 3 older formats, 0 native envelopes. Recorded stop reasons (45 rows): weak-evidence review 32, score below automatic threshold 12, confirmation required 1.

Assessment against "helps the operator decide quickly" [J]:

| Requirement | Today |
|---|---|
| Names the best candidates | Yes (ids, names, scores). |
| Says why each fits | Leader only, web only. Discord shows none. Nothing for the runner-up. |
| Says what is uncertain | No. One generic sentence for every case. |
| Says what would separate the candidates | No. |
| Avoids repeats | No. A 4K library and its standard twin will draw the same question for every title, because the answer teaches this title only and the request's 4K flag is ignored. |
| Answer can change the outcome | Yes, always (confirm / change / do not route). |

Three different definitions of "close" exist: 1 point in decisions, 10 points in the builder (`policyQuestionBuilderQuestions.mjs:191`), 10 in the context builder (per `library-contents-routing-design.md`). Four threshold systems exist: per-policy 85/60/40, a literal 70 in two places (`classificationRouteSafetyGate.mjs:268`, `classificationPersistenceService.mjs:289`), the `confidence_thresholds` table (90/70/50, used for Discord tiering via `clarificationThresholdManager.mjs` 31–84), and an unread `clarification_threshold` setting (75). [C, M]

### 1.3 What happens with the answer

- **This title only.** Confirm or change, by a signed-in operator, writes exact-item memory. A later request for the same title is recognised (`findExactMatch`, `classificationEvidenceService.mjs` 28–44). [C]
- **Nothing generalises.** `policyLearningWriterInventory.mjs` lists only two authorised runtime writers (exact item; compatibility/identity). Genre and pattern reinforcement writers are removed from runtime. `collectRelatedEvidence` (53–70) reads only the legacy `learning_patterns` table, which has 0 rows locally. [C, M]
- **Stored, never read:** `clarification_responses`, `policy_feedback_log`, `discovered_patterns`, review-corpus capture (415–422, used by offline study only), `clarification_threshold`, `enable_clarification`. `learned_corrections` is read (`classificationLearnedCorrectionsService.mjs:25`) but has no runtime writer. [C]
- **Text that misstates this:** `client/src/views/History.vue:1114` says a correction "will teach the system to classify similar items correctly in the future." It does not. The pending card and Discord say the opposite ("resolves this item only"), which is accurate. [C]
- **Wrong generalisation path today:** none is live. The dormant genre design (`classificationEvidenceService.mjs` 154–190, confidence 85 after one answer; 0 importers of its only caller) would over-generalise if reconnected. [C]
- **Defect — remembered titles are not sent on.** A result from a remembered title, an earlier correction, or existing media comes back at 100 with a library and no question. `buildAutoRouteDecision` has no branch for these methods and no policy threshold applies, so it returns `threshold_not_met` (:199). The record is saved as completed, never appears in Needs Attention (which lists only waiting items), and is not sent to Radarr/Sonarr. [M at function level via `probe-route.mjs`; a repo fixture records the same combination, `scripts/embeddedIsolationDrill/classificationFixture.mjs:44`. End-to-end not exercised.] The route-safety gate reports the same case as `policy_threshold_unavailable`. So the one thing that is learned cannot currently act.

### 1.4 What can stop a strong match

In evaluation order [C unless marked]:

| # | Lock | Where | Verdict |
|---|---|---|---|
| 1 | Score cap and weak-evidence rule | scoring-spec | Owned by the scoring redesign. |
| 2 | Close margin of 1 point | `policyThresholds.mjs:14` | Too narrow to protect; replaced by scoring margin (≥ 20 proposed). |
| 3 | Learned-inventory downgrade | `policyCandidateDecisionProjection.mjs:106` | Fold into the evidence-kind label. |
| 4 | Confirm-everything setting | `buildAutoRouteDecision:165`; read at `clarificationThresholdManager.mjs:127` | **Keep**, but it has no control in the UI (no client reference; only the generic settings API). It is `true` locally [M]; production value not verified. While on, nothing can ever place automatically, whatever the score. |
| 5 | AI may not authorise | `classificationRouteSafetyGate.mjs:127–135` | **Keep.** |
| 6 | Policy marked for review | `:183` | Keep. |
| 7 | Provenance check on automatic results | `isCurrentDeterministicPolicyAuto` 108–121 | **Keep** (stops stale or forged automatic results). |
| 8 | Literal 70 floor | gate `:268`, persistence `:289` | Duplicate of the policy threshold; retire in favour of one source. |
| 9 | Route-safety gate as a whole | 13 gate ids, reports at most 4 | Mostly restates 1–8 after the fact. Keep as the audit record; it should not make an independent decision. |
| 10 | Native handoff recheck | `classificationServiceCore.mjs` 474–502 | **Keep** (destination no longer valid). It is a different reason and deserves its own wording. |
| 11 | Consensus and learned-evidence routes | need local Ollama primary provider | Installation-specific side doors. The scoring redesign should make them unnecessary; retire as authorisers once it does. |
| 12 | Discord tier table | `confidence_thresholds` 90/70/50 | Contradicts 85/60. Derive tiers from the decision, not from a second table. |

Contradictions [M]: an AI-verified, agreeing result at 78 trips three gates at once; a "choose" at 55 trips four. A remembered title at 100 trips "threshold unavailable".

Must stay [J]: confirm-everything (with a visible switch), AI-cannot-authorise, provenance check, destination validity recheck, stale-answer fingerprint check.

### 1.5 Noticing and correcting a wrong automatic placement

- Discord's automatic-tier message offers only "Acknowledged" (`discordNotificationComponents.mjs`). [C]
- History has "Correct" (records a correction and exact-item memory; does not move the item) and "Reclassify" (moves; hidden unless an AI provider is configured, `History.vue:1162`). [C]
- History's method filter (1194–1208) omits `library_consensus_auto`, `existing_media`, `policy_candidate_adjudication` and lists one value no server code produces. There is no "placed automatically, not yet reviewed" view. [C]
- Automatic placements are treated as trusted examples: `ragEvidenceQualityGate.mjs` trusts `policy_auto`; `policyHistoryScoringQuery.mjs` excludes only consensus placements. Once imported by the media server they also become library contents. A wrong automatic placement therefore strengthens the case for the next similar one. [C; the size of the effect is J]
- Corrections feed back to this title only (1.3).

### 1.6 Dead or unreachable (non-test importers checked by grep)

| Item | Status |
|---|---|
| Wording and metadata produced by `policyQuestionBuilder*` (incl. preset query, language questions) | Runs, output discarded. |
| `routes/clarificationRouteShared.mjs` seeded-question CRUD and `/:id/respond` | No client caller; respond is a retired stub. |
| `classificationEvidenceReinforcementService.mjs`, `reinforceGenrePatterns` | 0 importers. |
| `policyMigrationService` | 0 importers. |
| `learned_corrections` writers | Removed; reader remains. |
| Settings `clarification_threshold`, `enable_clarification` | No reader. |
| Old Discord `clarify` buttons | Retired in handler. |
| History filter value `policy_supported_by_related_evidence` | Never produced. |
| Request 4K flag | Parsed, unused. |
| `autoLearningService` | 0 static importers; referenced from settings helpers — reachability not fully verified. |
| `legacyMigration` | Reachable (client calls `/migration/*`). Not dead. |

Installation-specific logic found [C]: `originalLanguage !== 'en'` and "non-English" default wording (`policyQuestionBuilderQuestions.mjs:99`, `policyQuestionBuilderUtils.mjs`); Ollama-only side routes; title matching for Christmas/Hallmark (`schedulerAutoLearnRules.mjs:52–119`, removed in December 2026); `'ja'` anime heuristic (`classificationRoutingServiceShared.mjs` 62–74); `webhook_type='overseerr'`.

---

## Part 2 — Specification

### 2.1 Principle

One decision, one reason, one question. Scoring decides *whether* to ask and *why*; the question layer only renders that reason. No later layer re-derives or overrides the reason.

### 2.2 The question contract (what scoring hands over)

Produced by the scoring decision (scoring-spec units B/C/F) and attached to the result as `ask`:

```
ask: {
  contract_version,            // bump invalidates open questions as "refresh required" (existing mechanism)
  score_formula_version,       // from scoring-spec
  reason,                      // exactly one, see table
  candidates: [                // ranked, max 4, only active libraries of the right media type
    { library_id, score, evidence_kind,
      supports:  [ fact ],     // up to 3, strongest first
      against:   [ fact ] }    // up to 2
  ],
  separating: [ fact ],        // facts that differ between #1 and #2 (may be empty)
  missing:    [ source_key ],  // sources with status no_evidence
  failed:     [ source_key ],  // sources with status unavailable / error
  recommended_library_id | null
}
fact: { source_key, code, values{} }   // code from a closed list; values are counts, shares, or
                                       // metadata terms taken from the item itself
```

Rules:
- `fact.code` comes from a closed vocabulary mapped from scoring `contributions[]` (for example `similar_titles_share`, `declared_rule_match`, `declared_rule_conflict`, `same_collection_present`, `request_quality_flag`). Text is rendered from code + values by fixed templates. No free text, no AI text, no titles of other items in stored questions (keeps the existing safety property of the fixed frames).
- Library names are resolved at read time from ids, never stored in templates.

Reasons (closed list):

| `reason` | Set when | Recommended? |
|---|---|---|
| `close_candidates` | top two within the scoring margin and `separating` is non-empty | yes if leader ≥ confirm threshold |
| `not_separable` | top two within margin and no content source separates them | no — unless a declared preference or the request quality flag decides it |
| `too_little_evidence` | no candidate reaches the choose threshold; sources answered but found little | no |
| `declared_vs_observed` | the operator's declared rule points to one library, library contents to another | no |
| `new_library` | leader or a competitor is below the small-library hold (scoring-spec) | declared rule match if any |
| `source_failed` | a source needed for the decision is in `failed` | no |
| `confirmation_required` | match is strong; operator has confirm-everything (or per-library confirm) on | yes |
| `destination_unavailable` | chosen library could not be verified at hand-off | no |

Precedence when several apply: `destination_unavailable` > `source_failed` > `declared_vs_observed` > `new_library` > `not_separable` > `close_candidates` > `too_little_evidence` > `confirmation_required`.

`source_failed` is not answered by guessing: the card offers "Try again" first and manual choice second, and the item is re-run automatically when the source recovers (bounded background work, existing retry service).

### 2.3 How the existing builder uses it

- `policyRuntimeQuestionNormalizer.mjs` becomes the single renderer: `reason` selects the frame; facts fill the fixed templates; options are the validated candidate ids. Its fingerprint, staleness check and allowed-key check stay and are extended with `ask.reason`, `supports`, `against`, `separating`, `missing`, `failed`.
- `policyQuestionLearningVocabulary.mjs` gains one frame per reason (replacing the two generic frames).
- `policyQuestionBuilder.mjs` shrinks to candidate assembly only; `policyQuestionBuilderQuestions.mjs` wording and the preset query are retired.
- `policyRuntimeQuestionRecommendationPresentation.mjs` / `…DecisionPresentation.mjs` read `ask` instead of inferring "why not automatic" from uncertainty type; they show facts for **each** candidate, not only the leader.
- Discord (`discordPendingNotification.mjs`) renders the same reason line and one fact per candidate, so web and Discord say the same thing.
- No new module is required for the contract itself. Considered: a new "ask reason" service — rejected; `policyCandidateDecisionProjection.mjs` already decides the action and holds the diagnostics, so the reason belongs there.

### 2.4 Example questions

Placeholders: ‹Title›, ‹Library A›, ‹Library B› are filled from the installation. Nothing in the templates names a category, language, or media server.

1. **Two close candidates** (`close_candidates`)
   > **Where should ‹Title› go?**
   > Two libraries fit almost equally.
   > • ‹Library A› — 71. 14 of the 20 most similar titles you own are here.
   > • ‹Library B› — 66. 5 of the 20 most similar titles are here; your rule for this library matches the genre.
   > What separates them: age rating. ‹Library A› mostly holds titles rated like this one; ‹Library B› mostly does not.
   > [‹Library A›] [‹Library B›] [Another library…] [Don't place it]

2. **Too little evidence** (`too_little_evidence`)
   > **Classifarr can't tell where ‹Title› belongs.**
   > Nothing you own is close to it, and no library rule matches. Best guesses are weak: ‹Library A› 38, ‹Library B› 31.
   > Missing: plot description, keywords.
   > [‹Library A›] [‹Library B›] [Another library…] [Don't place it]

3. **Content cannot separate (for example standard and 4K twins)** (`not_separable`)
   > **‹Library A› and ‹Library B› hold the same kind of titles.**
   > Classifarr can't tell them apart from what's in them, so it needs a rule from you.
   > [‹Library A›] [‹Library B›]
   > ☐ Always use this choice when these two tie  (shown only here; see 2.5)
   > If the request carried a quality flag: "This request asked for 4K. ‹Library B› is your only one of the two set up for 4K downloads." with ‹Library B› recommended.

4. **Declared purpose disagrees with contents** (`declared_vs_observed`)
   > **Your rule and your library disagree about ‹Title›.**
   > • Your rule sends titles like this to ‹Library A›.
   > • But 17 of the 20 most similar titles you own are in ‹Library B›.
   > [Follow my rule → ‹Library A›] [Follow my library → ‹Library B›] [Review the rule]

5. **New installation or new library** (`new_library`)
   > **Classifarr is still learning ‹Library A›.**
   > It has 6 titles so far — too few to judge by. Until there are more, Classifarr will ask before placing anything here or in libraries competing with it.
   > Best fit from your rules: ‹Library B›.
   > [‹Library B›] [‹Library A›] [Another library…]

6. **A source failed** (`source_failed`)
   > **Classifarr couldn't finish checking ‹Title›.**
   > The similar-titles search didn't respond, so the scores below are incomplete. Classifarr will try again automatically.
   > [Try again now] [Choose anyway…]

Strong match held by the operator's own setting (`confirmation_required`):
   > **Place ‹Title› in ‹Library A›?** Strong match (92; next best 41). You've asked to confirm every placement.
   > [Yes] [Somewhere else…]

### 2.5 How answers feed back

Three levels, each with its own safeguard:

1. **This title** (exists; keep). Exact-item memory from confirm/change/correction by a signed-in operator.
   Fix: add an explicit branch so results from a remembered title or an earlier correction are sent on (subject to confirm-everything and destination validity). `existing_media` and `source_library` remain "nothing to do" but get a truthful routing label instead of `threshold_not_met`.
   Safeguard: memory is tied to library id; if the library is gone or inactive, fall through to normal scoring.

2. **Operator-confirmed placements as examples** (new, small). An answered question is the most reliable example there is. Scoring's similar-titles source may count it at full weight (it will arrive in the library anyway once downloaded). No new table: `classification_evidence` already stores it with provenance `human_confirmed`.

3. **Rules** (new; suggestion only, never silent).
   - *Tie rule* — only from a `not_separable` question, only when the operator ticks the box. Stored as a declared preference between two specific library ids. Applies only when those two are again within margin and inseparable. Listed and removable in Settings.
   - *Suggested rule* — after ≥ 5 answers for different titles, by a signed-in operator, all choosing the same library over the same competitor on the same separating fact code, with no contradicting answer in between, Classifarr shows a suggestion ("You've sent 5 titles like this to ‹Library A› rather than ‹Library B›. Make it a rule?"). Accepting creates an ordinary library rule the operator can see and edit. Declining suppresses the suggestion until 5 further answers.
   - Existing module considered: `classificationEvidenceService.reinforceGenrePatterns` / `learningPatternEvidenceAdapter` — rejected: writes a hidden pattern at 85 after one answer, keyed on genre only, no operator approval, no contradiction handling. Retire.

Safeguards against self-reinforcement:
- Every placement carries a provenance: `operator` (answered or corrected), `automatic`, `imported` (already in the media server).
- `automatic` placements **never** count toward suggested rules, exact-item memory, or tie rules.
- `automatic` placements are excluded from the trusted-example set (`ragEvidenceQualityGate.mjs`, `policyHistoryScoringQuery.mjs`) until either the operator marks them reviewed or a quarantine period passes without correction (default 14 days; decision O5). Today only consensus placements are excluded.
- Because media-server imports turn automatic placements into library contents regardless, the scoring-side similar-titles source must be able to subtract items whose only provenance is an unreviewed automatic placement (dependency on scoring unit handling source inputs).
- A correction of an automatic placement immediately removes it from examples, writes exact-item memory, and counts as one `operator` answer.
- Per-library automatic-placement counter: if corrections exceed 2 of the last 20 automatic placements into a library, automatic placement into that library pauses and the Command Center says so, with a one-click resume.

### 2.6 Seeing, undoing and correcting automatic placements

- **Command Center: "Placed automatically"** — a list of recent automatic placements (title, library, score, runner-up, one-line reason) with [Looks right] and [Move to…]. Reuses `/classification` history query plus a provenance filter; no new store.
- **[Move to…]** performs what "Reclassify" does today (move in Radarr/Sonarr via `routes/classificationRouteCorrections.mjs`) *and* records the correction in one step. Remove the AI-provider requirement from this action (`History.vue:1162`): moving an item needs no AI.
- **History** — filter list generated from the server's method list; add a "Placed automatically" filter; replace the line at `History.vue:1114` with "Classifarr will remember this for this title."
- **Discord** — the automatic-placement message gains a "Wrong library" control alongside "Acknowledged" (components already exist: `discordNotificationComponents.mjs`, used by `discordClassificationNotification.mjs:49`); it opens the same move action. `discordCorrectionPersistence.mjs` currently records without moving; route it through the same service as the web action.
- **Settings → Automation** — a visible switch for "Ask me before every placement" (the existing `require_all_confirmations`), showing its current state and the count of placements it held back in the last 30 days. Optional per-library switch (decision O2).
- **Unanswered questions** — a single daily reminder (web badge already exists; Discord digest optional), and a per-item "waiting since" age. No automatic placement on timeout (decision O4).

### 2.7 Module-by-module changes

| Module | Change |
|---|---|
| `policyCandidateDecisionProjection.mjs` | Emit `ask` (2.2). Remove local close-margin and learned-inventory special cases in favour of scoring outputs. |
| `policyRuntimeQuestionNormalizer.mjs`, `policyQuestionLearningVocabulary.mjs` | One frame per reason; render facts; extend allowed keys and fingerprint. |
| `policyQuestionBuilder*.mjs` | Reduce to candidate assembly. Retire wording, language questions, preset query. |
| `policyRuntimeQuestionRecommendationPresentation.mjs`, `…DecisionPresentation.mjs` | Read `ask`; facts per candidate; plain-language "why Classifarr is asking". |
| `classificationServiceCore.mjs` `buildAutoRouteDecision` | Add branches: remembered title / earlier correction → send on; already present → `already_in_library`. Thresholds from one source. |
| `classificationRouteSafetyGate.mjs` | Becomes the record of the single decision; drop the literal 70; add a gate id for each new reason only where missing. |
| `classificationPersistenceService.mjs:289` | Drop the literal 70; waiting state follows the decision. |
| `clarificationThresholdManager.mjs`, `discordConfidenceNotification.mjs` | Tier from the decision (automatic / confirm / choose / manual). `confidence_thresholds` table no longer consulted. |
| `clarificationPolicyResolution.mjs`, `policyRuntimeExactItemMemoryAutoLearningService.mjs` | Unchanged core. Add: tie-rule write when ticked; answer tally for suggestions. |
| `ragEvidenceQualityGate.mjs`, `policyHistoryScoringQuery.mjs` | Treat unreviewed automatic placements like consensus placements are treated today. |
| `routes/classificationRouteCorrections.mjs`, `discordCorrectionPersistence.mjs` | One "move and record" action for web and Discord. |
| `routes/helpers/generalSettingsHandlers.mjs` + client Settings | Surface confirm-everything; tie rules list. |
| `webhookServiceShared.mjs` → metadata | Pass the request quality flag through to scoring as a fact (`request_quality_flag`); matched against the library's download-client quality profile, not its name. |
| `client/…/NeedsAttentionPanel.vue`, `PendingQuestionRecommendationActions.vue` | Render per-reason card; "Try again" first for `source_failed`; tie-rule checkbox for `not_separable`. |
| `client/src/views/History.vue` | Filters from server; text fix; move action without AI requirement. |
| New: Command Center "Placed automatically" panel | Existing panel considered: Needs Attention — insufficient because it lists only waiting items and its actions assume an open question. |

Retire (after the above ships): builder wording files' question text; `routes/clarificationRouteShared.mjs` CRUD/respond; `classificationEvidenceReinforcementService.mjs` and `reinforceGenrePatterns`; `policyMigrationService` (0 importers); settings `clarification_threshold`, `enable_clarification`; `confidence_thresholds` as a decision input; literal 70s; `learned_corrections` reader once exact-item memory covers it (1 local row — migrate first); Christmas/Hallmark title rules in `schedulerAutoLearnRules.mjs` (done); `'ja'`/`!== 'en'` special cases; Ollama-only consensus and learned-evidence routes as authorisers (only after scoring unit acceptance shows they add nothing).

### 2.8 Installation-agnostic rules

1. No template, threshold or branch may contain a library name, category name, language code, provider name or media-server name.
2. Every count-dependent rule must hold for 1, 2 and 50 libraries per media type. With one library of a type the question is never "which"; with zero, the card says so and links to setup.
3. Reasons are computed from statuses and numbers, never from what a library "is".
4. Standard/4K and similar twins are handled by the request's quality flag, the download client's quality profile, or an operator tie rule — never by learning from content.
5. Request sources (Overseerr, Jellyseerr, others) and media servers (Plex, Emby, Jellyfin) differ only in adapters; `webhook_type` lookup must not assume one.
6. No decision step may require a specific AI provider. With no AI configured, every reason and every question still works.
7. Question text is plain language; internal phase names, gate ids and method names never appear in product text.
8. All operator actions are in the app. Nothing requires a command line.

### 2.9 Test plan

Unit (synthetic fixtures, generated library sets — never this installation's data):
- Reason selection: one fixture per reason plus precedence pairs; property test that exactly one reason is set whenever action ≠ automatic, and none when automatic.
- Rendering: each reason × {1, 2, 4 candidates} × {with/without recommendation}; snapshot contains no library name literals, no gate ids; a stored question passes `getRuntimeQuestionNormalizationStatus`.
- Parity: web presentation and Discord embed derive the same reason line from the same `ask`.
- `buildAutoRouteDecision`: remembered title, earlier correction, existing media, with and without confirm-everything, with inactive library.
- Feedback: suggestion appears at exactly 5 agreeing operator answers; a contradiction resets; automatic placements never increment; tie rule applies only to the stored pair and only when inseparable.
- Self-reinforcement: simulated loop of 200 requests with a 10 % wrong automatic rate — trusted-example set contains no unreviewed automatic placements; per-library pause triggers.

Simulated installations (matrix run): {1 library; standard+4K twins; 5 thematic; 12 mixed with non-English names; brand-new empty} × {movie, TV} × {AI on, AI off}. Assert: no exception, exactly one reason per question, twins yield `not_separable` (or automatic when the quality flag is present and one twin matches), empty yields `new_library`.

Existing focused suites to keep green: normalizer, pending route, clarification resolution, safety gate, Discord pending notification.

Integration (existing harness): request → question → web answer → routed; same via Discord; stale answer rejected; re-request of answered title is sent on without a question.

### 2.10 Acceptance criteria (not tied to this installation)

1. For every non-automatic decision, the stored question has exactly one reason and at least one fact per listed candidate, or an explicit "nothing found" line.
2. In the simulated matrix, no two distinct reasons render identical text.
3. A title answered once is, on re-request, sent on with no question (confirm-everything off) or one confirm question (on).
4. With confirm-everything on, zero automatic placements; the setting and its effect are visible in the UI.
5. An automatic placement can be moved and recorded from Command Center, History and Discord in one action each, with no AI provider configured.
6. No unreviewed automatic placement is counted as a trusted example or toward a suggested rule.
7. Twin libraries: after one tie rule, no further `not_separable` question for that pair in the simulation.
8. Grep gates: no language-code, provider-name or category-name literals in question, decision or routing modules.
9. Open questions created before the change are still answerable or clearly marked "refresh required" with a working Retry.

### 2.11 Work units

Each ships independently behind existing behaviour; none needs a release before 2026-12-31 (production stays under observation; all units can land on main and wait).

| Unit | Content | Depends on |
|---|---|---|
| Q1 | Remembered-title / earlier-correction results are sent on; truthful routing labels | none |
| Q2 | Text fixes (History teach line; plain "why asking" line); History filters from server | none |
| Q3 | Confirm-everything switch and held-back count in Settings | none |
| Q4 | "Placed automatically" panel; one-step move-and-record; remove AI requirement; Discord "Wrong library" | none |
| Q5 | Provenance on placements; exclude unreviewed automatic placements from trusted examples; per-library pause | none for exclusion; scoring source-input unit for subtracting from library contents |
| Q6 | `ask` contract emitted; per-reason frames; web + Discord rendering | scoring units delivering source statuses and signed contributions (scoring-spec A–C); can ship first with reasons derived from today's diagnostics (`weak_evidence_*`, `compatibility_only`) and no facts |
| Q7 | Single threshold source; retire literal 70s and `confidence_thresholds` as input; single close margin | scoring unit that defines margin and thresholds |
| Q8 | Request quality flag as a fact; tie rules | Q6 |
| Q9 | Suggested rules from repeated answers | Q5, Q6 |
| Q10 | Unanswered-question reminder and age | none |
| Q11 | Retirements listed in 2.7 | Q6, Q7; Ollama-only routes only after scoring acceptance |

Suggested order: Q1, Q2, Q3 (small, fix real defects) → Q4, Q5 (must exist before any automatic placement is switched on) → Q6, Q7 with scoring → Q8–Q11.

### 2.12 Risks

- Turning on automatic placement before Q4/Q5 exist would let mistakes accumulate unseen. Mitigation: order above; per-library pause.
- Fact vocabulary drift between scoring and questions. Mitigation: one shared closed list with a contract version; unknown codes render as nothing, never as raw text.
- Open questions invalidated by the contract bump. Mitigation: existing "refresh required" + Retry; background re-run of open items on upgrade (bounded).
- Q1 changes behaviour for re-requests (they will now be sent to Radarr/Sonarr). That is the intended behaviour but it is a visible change; ship with confirm-everything respected.
- Suggested rules could still encode an operator's habit that is wrong for some titles. Mitigation: rules are visible, editable, and corrections against a suggested rule prompt "review this rule".
- Quarantine relies on operators looking at the "Placed automatically" list; if they never do, placements become trusted after the period. Decision O5.

---

## Part 3 — Not verified

- Production values: confirm-everything setting, question mix, answer rate. (Production not contacted, by instruction.)
- End-to-end behaviour of the remembered-title defect through the queue (verified at function level and by a matching repo fixture only).
- The native-envelope question path in practice (0 instances locally).
- Whether `autoLearningService` is reachable through settings routes.
- Discord configuration state locally (table name differed; not pursued).
- What the requester sees in Overseerr/Jellyseerr while an item waits.
- No existing test suites were run; `content-category-detection-design.md`, `README.md`, `docs/api/classification.md` were not read.
- The strength of the self-reinforcement effect is argued from code, not measured (no automatic placements exist locally to measure).

## Part 4 — Decisions for the owner

| # | Decision | Recommendation | If the alternative is chosen |
|---|---|---|---|
| O1 | Keep "ask me before every placement" on, or turn it off once scoring is accepted? | Keep on until Q4+Q5 ship and the scoring replay passes; then turn off. Add the visible switch now. | Off earlier: automatic placements start with no review list and no protection against self-reinforcement. On forever: the product never routes on its own, which contradicts the stated purpose. |
| O2 | Automatic placement per library, or all-or-nothing? | Per library, default on; small/new libraries held by scoring. | All-or-nothing: one unreliable library forces every library back to asking. |
| O3 | May Classifarr propose rules from repeated answers? | Yes, as suggestions the operator accepts; threshold 5 distinct titles. | No: twin and habitual cases keep asking forever except where a tie rule exists. Silent learning instead: fast, but wrong generalisations are invisible. |
| O4 | What happens to a question nobody answers? | Keep waiting, remind daily, show age; never place on timeout. | Place the recommendation after N days: fewer stuck requests, but unreviewed placements enter the library. Expire: requests silently dropped. |
| O5 | When does an automatic placement become a trusted example? | After the operator marks it right, or 14 days without correction. | Immediately (today's behaviour): errors reinforce themselves. Only on explicit review: safest, but learning stalls if the list is ignored. |
| O6 | Twin libraries (standard/4K): decide by request quality flag, tie rule, or always ask? | Quality flag when present and unambiguous; otherwise tie rule offered once. | Always ask: one question per title for that pair, indefinitely. |
| O7 | Re-requested remembered title: send on automatically? | Yes (respecting O1). | Ask each time: the only learning that exists has no effect. |
| O8 | Retire the Ollama-only consensus and learned-evidence routes as authorisers? | Yes, after scoring acceptance shows the new score covers their cases. | Keep: behaviour differs by AI provider, against the installation-agnostic rule. |
| O9 | Should a Discord answer count the same as a web answer for memory and suggestions? | Yes, when the Discord user is linked to an operator account; otherwise this title only. | Count all: anyone in the channel shapes rules. Count none: Discord-first operators never accumulate suggestions. |
