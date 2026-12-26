# Routing from library contents: approved plan

Approved by the owner on 2026-12-24. This document governs; where it and one of
the three designs disagree, follow this one.

| Design | Covers |
|---|---|
| [library-contents-routing-design.md](library-contents-routing-design.md) | The score, what counts as a strong match, the check each installation runs on itself |
| [content-category-detection-design.md](content-category-detection-design.md) | Recognising content categories, stored category data, retiring the older confidence calculation |
| [operator-question-flow-design.md](operator-question-flow-design.md) | Questions, answers, learning from answers, reviewing automatic placements |

## Goal

Classifarr knows what each library already holds. When Overseerr or Jellyseerr
sends a request, it uses that to work out which library the title belongs in. It
places strong matches automatically and asks the operator about the rest.

Every rule must work on any installation. Library names, the mix of libraries,
metadata language, country, media server and AI provider must never be assumed.

## Decisions

| # | Subject | Decision |
|---|---|---|
| 1 | Strictness of "strong" | The proposed level in section 6.2 of the routing design. |
| 2 | Turning on automatic placement | The operator does it in the app, per library or for every library that passes. An update never does it. |
| 3 | Only one possible library | Place automatically. Hard limits and "ask before every placement" still apply. |
| 4 | A title already placed is requested again | Send it to the same library. |
| 5 | A declared rule and the contents disagree | Ask. |
| 6 | Libraries that content cannot tell apart | Never place automatically between them. Use the request's quality flag, or a tie rule the operator sets. |
| 7 | Favouring larger libraries | No. A preference learned from the operator's own answers is measured only. |
| 8 | Repeated answers | After five agreeing answers on different titles, suggest a rule for approval. Discord answers count only from linked operator accounts. Not built for now, see "Settled after stage 4". |
| 9 | Automatic placements as examples | Only once marked right, or after 14 days without a correction. |
| 10 | Unanswered questions | Keep waiting, with a daily reminder. Never place on a timeout. |
| 11 | Matching evidence | TMDB genre IDs, regional age ratings, language, decade and content categories. Operator-defined categories are deferred. |
| 12 | Similar-title data | Rebuild in the background without library names. |
| 13 | Older logic | Remove the automatic routes that need Ollama now: the database never accepted their results, so they could not place anything. Remove library-name guessing once the new score is accepted. Keep the old stored data for now. |

Settled earlier: evidence rules replace the point-based category scores; the
category line in AI prompts is off after an update, with a switch in the app; the
older confidence calculation is retired in two steps; there is one shared set of
category definitions.

## Corrections to the designs

- **Default for automatic placement.** The question-flow design proposes "per
  library, default on". Decision 2 overrides it: off until the operator turns it on.
- **An extra reason to ask.** Add `not_strong_enough`: a clear leader whose
  library has not reached its verified level. It comes after `close_candidates`.
- **Score wording.** Contents scores are shares of 100 across the candidates, so
  two close candidates read about 52 and 41, not 71 and 66.
- **Similar titles** are counted out of five, not twenty.
- **Telling two libraries apart** (section 6.4 of the routing design): the two
  libraries weigh the same. Adding their titles together let a much larger library
  pass by being ahead most of the time: libraries with the same contents, split
  97 to 3, counted as different and received strong matches. A title in both
  libraries counts against both. While one of the two has fewer than 30 titles,
  the established library decides alone (approved 2026-12-25): otherwise a single
  empty library left every other library of its media type without strong matches.
  The cost is that a title meant for a new library can go to an established one
  until the new library has titles of its own.
- **"Close"** means the runner-up holds at least half the leader's score. The
  20-point margin in the question-flow design is withdrawn.
- **The "ask before every placement" setting** is off on the production
  installation and on in the local copy, so it does not explain why production
  has never placed a request automatically. The evidence cap does (section 2.4 of
  the routing design).

## Checks made before approval

The recommended formula was written a second time, independently, and run against
the same library with no shared code:

| Measure | Design | Second implementation |
|---|---|---|
| Right library, 7,602 titles | 94.1 % | 94.0 % |
| Right library without similar titles | 89.1 % | 88.8 % |
| Strong matches: share / right | 75.3 % / 98.3 % | 78.4 % / 98.3 % |
| 47 operator placements | 43 | 42 |
| Strong among those / wrong | 33 / 0 | 26 / 0 |

Choosing the largest library of the media type also matches 42 of the 47, because
42 went to the two largest libraries. All five placements elsewhere were matched
by the formula and none by that rule. All figures come from one installation and
are supporting evidence, not acceptance criteria.

## Stages

1. **Foundations.** Shared text matching and category detection with its own stored
   key; TMDB genre IDs and regional age ratings; similar-title data without library
   names; remembered titles sent on; a visible "ask before every placement" switch;
   the older confidence calculation bypassed and counted; the Ollama-only automatic
   routes removed.
2. **The new score beside the current one.** Computed and saved but not used for
   routing. Each installation tests itself and shows the result in the app.
3. **Questions and safety.** One specific reason per question; a "Placed
   automatically" list; one-step "wrong library"; unreviewed automatic placements
   kept out of the examples; a library pauses itself after more than 2 corrections
   in its last 20 placements; reminders.
4. **The switch for automatic placement,** then removal of the older logic.
5. **Suggested rules** from repeated answers, with Discord users linked to operator
   accounts. Not built for now, see "Settled after stage 4".

Found while building stage 1, to settle in stage 3: a library whose own hard limit
cannot be checked for a title (no readable rating, for example) stops being a
candidate. Another library can then be chosen without a word about it. If the
skipped library would otherwise have led or come close, the title should become a
question that names the unreadable limit.

Settled with the owner on 2026-12-25, before building stage 3:

- **Unreadable limits until stage 4.** Whether the skipped library would have led can
  only be tested once the contents score is available at decision time. Until then,
  ask whenever current scoring would place a title while a library was skipped for an
  unreadable limit.
- **Moving from Discord.** Anyone who can press the button on a delivered message may
  move the title. It records the correction and never remembers it for the title.
- **Reminder.** One notice in the app, and one Discord message a day when
  notifications for waiting titles are on.
- **Units without a stage.** One possible library (decision 3), the request's quality
  flag, tie rules and a single source for thresholds belong to stage 4. Suggested
  rules (decision 8) and linking Discord users to operator accounts are a fifth stage.
- **An extra reason to ask.** `automatic_placement_off`: the contents match is strong
  and current scoring asked. It disappears once the operator turns automatic placement on.
- **Requests on installations without an AI provider.** They waited in the queue forever,
  because it waits for AI. The queue now runs there, also for requests that waited
  before the update, with a warning in the release notes. A title is placed without
  asking only when its confidence reaches both its policy's threshold and the
  Auto-Classify Threshold in Settings → Confidence. The server had never read that
  setting. For every other installation it takes effect with the single source for
  thresholds in stage 4.

Settled with the owner on 2026-12-26, before building stage 4:

- **Threshold.** A title is placed without asking only when its score reaches both the
  Auto-Classify Threshold in Settings and its library policy's own threshold, on every
  path. The policy's threshold becomes visible and editable in the app.
- **Weak or missing contents match.** While placement from contents is on for a library,
  the current scoring no longer places titles there. A match that is not strong, or a check
  that did not finish in time, becomes a question.
- **One possible library** (decision 3) is part of the switch: it places only where the
  operator turned it on. Such a library needs no test result, because there is no choice.
- **4K requests.** Overseerr and Seerr name 4K only in the text of the event. A rule for two
  libraries with the same contents may use it. When the text is missing or unfamiliar,
  Classifarr asks.

These follow from earlier decisions:

- An update never turns anything on, so the current scoring stays for libraries whose
  switch is off. Stage 4 removes the library-name guessing and the parts that do nothing;
  the rest goes in a later release.
- "Every library that passes" is one action, not a standing mode.
- After an update that changes the score, the operator confirms each library once before
  it places again. Ordinary new test results need no confirmation.
- Placement from contents is available up to 50,000 titles per media type. The limit of
  10,000 descriptions is lifted first.

A version without stage 4 does not start on a database that has its migrations. Going back
means restoring the backup made before the update; the release notes say so.

Settled after stage 4, with the owner on 2026-12-26: stage 5 is not built for now.

- **What a suggestion could do.** The only operator rule that places a title is the rule
  for two libraries whose contents cannot be told apart, such as a standard and a 4K
  library. A suggestion would therefore appear about once for each such pair, and never on
  an installation whose libraries all differ. On the installation that was checked, every
  pair can be told apart.
- **What exists already.** The question about two such libraries links to their rule, so an
  administrator can set it at the first question instead of after five answers.
- **Linking Discord users** would only decide which answers count towards a suggestion. It
  waits with the suggestions. Discord answers keep working as they do now.
- **Rules for libraries that differ,** by a fact of the title, were considered. They would
  need a new kind of rule that may place a title on a weak contents match.
- **When to look again.** After placement from contents has been on for a few weeks on a real
  installation. History keeps the two libraries, the reason for the question and the
  library that the operator chose, so it can show which questions repeat.

Left for stage 4 after stage 3:

- A title that is held although current scoring had chosen a library, for example because
  that library is paused, can still say "No destination is recommended yet". Offer the held
  library for one-step confirmation once the contents score decides what is recommended.

Left for later stages after stage 1:

- `librariesRouteRuleSuggestSmart.mjs` also guesses from a library's name. Remove
  it in stage 4 with the other library-name guesses.

No stage needs a command line. Nothing is released before the production
observation period ends on 2026-12-31.
