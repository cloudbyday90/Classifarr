# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Archived changelogs: [December 2026 v0.50.0 Development](docs/changelog/CHANGELOG-2026-12-pre-release-0.50.0.md) | [December 2026 v0.49.7 Development](docs/changelog/CHANGELOG-2026-12-pre-release-0.49.7.md) | [December 2026 v0.49.6 Development](docs/changelog/CHANGELOG-2026-12-pre-release-0.49.6.md) | [November 2026 v0.49.5 Release](docs/changelog/CHANGELOG-2026-11-release-0.49.5.md) | [November 2026 v0.49.4 Release](docs/changelog/CHANGELOG-2026-11-release-0.49.4.md) | [November 2026 v0.49.5 Development](docs/changelog/CHANGELOG-2026-11-pre-release-0.49.5.md) | [November 2026 v0.49.4 Development](docs/changelog/CHANGELOG-2026-11-pre-release-0.49.4.md) | [October 2026 v0.49.1–v0.49.2 Releases](docs/changelog/CHANGELOG-2026-10-releases-0.49.1-through-0.49.2.md) | [October 2026 v0.49.3 Release](docs/changelog/CHANGELOG-2026-10-release-0.49.3.md) | [October 2026 v0.49.3 Development](docs/changelog/CHANGELOG-2026-10-pre-release-0.49.3.md) | [October 2026 v0.49.2 Development](docs/changelog/CHANGELOG-2026-10-pre-release-0.49.2.md) | [October 2026 through v0.49.0](docs/changelog/CHANGELOG-2026-10-releases-through-0.49.0.md) | [October 2026 v0.49.1 Development](docs/changelog/CHANGELOG-2026-10-pre-release-0.49.1.md) | [October 2026 Pre-release Details](docs/changelog/CHANGELOG-2026-10-pre-release.md) | [August 2026 Release Details](docs/changelog/CHANGELOG-2026-08-releases.md) | [August 2026 Pre-release Details](docs/changelog/CHANGELOG-2026-08-pre-release.md) | [June 2026](docs/changelog/CHANGELOG-2026-06.md) | [May 2026 Late](docs/changelog/CHANGELOG-2026-05-late.md) | [May 2026 Early](docs/changelog/CHANGELOG-2026-05-early.md) | [April 2026](docs/changelog/CHANGELOG-2026-04.md) | [March 2026](docs/changelog/CHANGELOG-2026-03.md)

## [Unreleased]

**TL;DR** — Classifarr can place titles by what is already in your libraries, once an administrator turns this on
for a library. The update itself does not turn it on. The Auto-Classify Threshold in Settings now counts for every
request, so Classifarr may ask about more titles. Without an AI provider, waiting requests now run.

### Before you update

- **Make a backup** — Stop Classifarr and copy its data folder, the one that is mounted at `/app/data`. If you
  run your own PostgreSQL server for Classifarr, back up that database too. An older version refuses a database
  that this version has updated, so to go back you have to restore this backup.
- **Classifarr may ask about more titles** — The Auto-Classify Threshold in Settings → Classification →
  Confidence now counts for every request, together with the threshold of the library's policy. The higher one
  decides. If you want only the policies to decide, as before, set the value in Settings no higher than the lowest
  threshold of your policies. New policies start at 85, and so does the value in Settings.
- **Read this if you use Classifarr without an AI provider** — Until now, requests in the queue waited forever
  when no AI provider was set up. After this update they run, **however old they are**. Classifarr sends clear
  matches to Radarr or Sonarr without asking, and asks you about the rest. A match is clear when its confidence
  reaches both the threshold of the library's policy and the Auto-Classify Threshold in Settings →
  Classification → Confidence.
  - **If you do not want old requests to be sent**, open Settings → General → Queue and choose **Cancel All
    Pending** before you update. This also cancels other pending tasks, and you have to request the cancelled
    titles again.
  - To let only the clearest matches through, set the Auto-Classify Threshold to 95 before you update.
  - The switch "Ask me before every placement" is new in this version. When you turn it on after updating,
    waiting requests may already have been sent.
  - If an AI provider is set up, waiting requests run as before, except that both thresholds count.

### Added

- **Placement from library contents** — Classifarr can place a requested title without asking when the title
  clearly belongs in a library by what is already in your libraries. **It is off after the update, and nothing is
  placed this way until an administrator turns it on.** You turn it on for each library under **Libraries**, or
  in the Command Center for every library that passes.
  - Classifarr first tests this on your own libraries, by itself. Only a library that passes can be turned on, and
    before you confirm you see what the test found at your threshold. For the others you see what is missing.
  - Where it is on, Classifarr also asks about a title that it would have placed before, if what your libraries
    hold does not confirm the library.
  - When only one of your libraries can take a title, the title is placed there without asking. Your only library
    for movies, or for TV, needs no test.
  - The hard limits of your policies, "Ask me before every placement" and the pause after corrections still apply.
    A TV title without a TVDB ID is asked about, because it may not be possible to move it afterwards.
  - It pauses by itself when the last test is more than a week old, or when a library no longer passes. After an
    update that changes the scoring, you confirm the new test result once for each library.
  - It works with up to 64 libraries and 50,000 titles of one kind, movies or TV.
  - Restoring a backup under Settings turns it off for every library.
- **Rules for two libraries with the same contents** — From their contents, Classifarr cannot tell which of two
  such libraries a title belongs to, for example a standard and a 4K library, so it asks. In Settings →
  Classification → Libraries an administrator can now choose: 4K requests to one and standard requests to the
  other, always the same one, or keep asking.
  - A rule is used only while placement from library contents is on for the library that receives the title.
  - With a rule for 4K, a 4K request for a title that only the standard library has goes to the 4K library. Before,
    such a request ended as already in a library. If the policy of the 4K library keeps the title out, Classifarr asks.
  - Classifarr reads whether a request is for 4K from the `event` line that Overseerr, Jellyseerr and Seerr send.
    Keep that line in the JSON payload of your webhook. If a request does not say it, Classifarr asks.
- **The threshold of each policy** — The policies page shows from which score each library's policy places titles
  without asking. An administrator can set it from 70 to 95.
- **Held titles name their library** — When Classifarr was going to place a title but asks you first, for example
  because the library is paused or the score is below your threshold, the question names that library. You can
  confirm it in one step.
- **Ask me before every placement** — This existing setting now has a switch in Settings →
  Classification → Confidence. It shows how many placements it held back in the last 30 days.
- **Content categories** — Settings → Classification → Confidence shows how many titles in each
  library were recognized as anime, holiday, stand-up and other categories, which data was
  available, and whether the last check failed. History, Needs Attention and the classify response
  list the categories of a request. They help to decide where a title goes only where placement from library
  contents is on.
- **A test of your libraries** — Once a day and after library syncs, Classifarr tests in the background how often
  what your libraries hold points to the right library. The Command Center shows the result beside the
  current scoring. Libraries shows for each library whether it is reliable enough, or what is missing.
  Settings → Classification → Confidence says whether content categories help to tell your libraries apart.
  Requests also get this score, which is kept for 30 days, or for as long as its question waits, and
  compared only with a local embedding model.
- **Why Classifarr asks** — Each waiting question now has one sentence that says why Classifarr is asking,
  and what speaks for and against each library. The reason can become more precise shortly after the
  request, once Classifarr has compared the title with your libraries. Your answer stays valid when that
  happens. Discord messages show the same reason.
- **Review automatic placements** — Classifarr lists what it placed on its own in the last 90 days. You can
  mark a placement as right or move the title to another library. The list is in the Command Center under
  **Placed automatically**. If the files cannot be moved, you can often still record the right library
  without moving them.
- **Unfinished moves** — The Command Center now lists every move to another library that did not finish, with the
  reason. You can let Classifarr check a move again, or give it up. When you give a move up, nothing is moved or
  deleted. Classifarr stops trying, shows what it saw in the two folders and in Radarr or Sonarr at that moment, and
  records that it did not confirm where the files are. After that you can correct the title or move it again.
- **Automatic placement pauses after corrections** — When you corrected more than 2 of a library's last 20
  automatic placements, Classifarr stops placing titles there on its own and asks you instead. An
  administrator can resume it in Libraries, or in the Command Center under **Placed automatically**.
  Corrections from before this version count too, so a library can be paused right after the update.
- **Classifarr asks when a limit could not be checked** — If a library was skipped because a title has no
  value for one of its limits, such as an age rating, the title is no longer placed in another library
  automatically. It comes to you as a question. Where placement from library contents is on, the title can still
  be placed when what your libraries hold shows that the skipped library is far behind.
- **Correct automatic placements from Discord** — The message about a title that Classifarr placed on its own
  has "Looks right" and "Wrong library". "Wrong library" moves the title and its files and records the
  correction. Anyone who can press the buttons in your Discord channel can do this.
- **Daily reminder of waiting titles** — Once a day, from 9:00 in the time zone Classifarr runs in, a notice
  in the app says how many titles wait for your answer and how long the oldest has waited. It goes when
  nothing waits. If Discord notifies about pending items, one message a day says the same. Checking a title
  again, automatically or with Retry, does not restart its waiting time.
- **Age ratings from** — Settings → Metadata → TMDB has a country for age ratings. It stays the
  United States until you change it.
- **Genre names in policies** — The policy editor warns when Classifarr does not recognize a genre
  name, or when TMDB does not use that genre for movies or for TV.

### Changed

- **Two thresholds count for every request** — Classifarr places a title by its score only when the score reaches
  both the threshold of the library's policy and the Auto-Classify Threshold in Settings → Classification →
  Confidence. In v0.50.0-beta the value in Settings had no effect on placements. A value in Settings that is lower
  than a policy's threshold changes nothing for that library. Below 70, Classifarr always asks.
- **Titles you already placed** — When a title you confirmed or corrected is requested again, it goes
  to the same library. If that library was deleted or is inactive, the title is classified normally.
- **Moving a title also remembers it** — After an administrator moves a title to another library, Classifarr
  remembers that library for the title, as it does for a correction. Corrections from Discord are recorded
  but not remembered.
- **Reclassify in History works without an AI provider** — Moving titles to another library never used one.
- **Unreviewed placements count less** — For 14 days, a title that Classifarr placed on its own counts less
  when similar titles are compared, until you mark it right. There it can only lead to more questions, never to
  more automatic placements. Placement from library contents does not use such a title as an example.
- **When the AI's answer cannot be read** — Classifarr asks you and no longer suggests a library because of its
  name. It lists the libraries by their priority.
- **A second look shows its own confidence** — When Classifarr checks a title a second time and finds another
  library, it shows how sure it is of that library, and no longer how sure it was of the first one.
- **Similar titles in larger collections** — With a local embedding model, the AI now also gets similar titles
  from your libraries when they hold more than 10,000 different descriptions of movies or of TV titles. The new
  limit is 100,000.
- **What a library has in common counts in larger collections** — Scoring also uses which genres, studios, companies
  and age ratings are typical of each library. This stopped without a word above 10,000 movies or 10,000 TV shows.
  It now works up to 50,000 of each, in up to 64 libraries.
- **Discord says "Automatically routed" only for titles that were placed** — High confidence alone now asks
  you to confirm. "Looks right" also works for titles that were already sent to Radarr or Sonarr, and does
  not send them again.
- **Recovered problems close in the logs** — An entry in Settings → Logs now closes by itself when a later run
  proves that its problem is over. This covers the background tasks that analyse your libraries, items skipped
  by a library sync, and scheduled Ollama checks. A note in the entry says why it
  closed, and its details stay. All other entries stay open until you resolve them.
  - Entries that were open before the update close after the next successful run.
  - Of the repeated warnings about items that a library sync skipped, only the newest stays open for each library.
    It closes after a full sync that skips nothing.
  - If a background task or an Ollama check failed three or more times within a day, its newest entry stays open
    until the failures become rarer.
- **Logs opens on Unresolved** — Choose **All Status** to see resolved entries too. The details of a resolved entry
  show when it was resolved, and the note.
- **Genres and age ratings are compared by meaning** — Policies work with genre names and ratings from
  other countries and languages. A genre rule that cannot be checked counts as neutral, and Classifarr
  asks you instead of placing the title automatically when a library was only considered because of it.
- **Category detection uses clear evidence** — A TMDB genre or keyword counts, a matching part of a word
  does not. Japanese language alone no longer marks a title as possible anime, so fewer web searches
  are made.
- **The AI is told about content categories only when an administrator turns this on** — Earlier
  versions always included them.
- **Similar titles ignore library names** — Library names no longer influence which titles are found as
  similar, the title being classified is left out, and only titles of the same media type are compared.
  Stored data is updated in the background while the app is idle. The RAG page's Backfill tab shows
  progress and can pause it. A remote embedding provider receives one request per stored title.
- **Server dependencies** — Updated `node-cron` to 4.6.2 to handle daylight saving time changes and
  cancel delayed runs when a task stops. Updated `discord.js` to 14.29.0 and `js-yaml` to 5.6.1.
- **No terminal commands on the screens** — What three screens asked you to run in the container is now in the app.
  - The Command Center shows when the next AI-response capture check can run.
  - Under **Background AI settings**, administrators can choose **Check AI model** to see whether the configured model
    is suitable. The check reads only the details of the model. It starts no AI work and changes no setting.
  - When the report about a failed database update cannot be read, you can try again or open a GitHub issue.
  - The Graph page no longer shows a command, which never worked. It says where its details come from.
- **Less work when nothing is due** — Every five minutes, Classifarr looks for titles whose TMDB details need a
  refresh. It used to load up to 5,000 titles with all their details for this. Now the database skips titles that are
  still current. A complete check runs after each start and then every six hours.
- **Development tooling** — Updated `globals` to 17.15.1 for ESLint and Knip to 6.58.0 for dependency checks.
  Database tests use Testcontainers and its PostgreSQL module at 12.2.4. CI scans dependencies with
  OSV-Scanner 2.8.1.
- **Database test tooling** — Updated `@grpc/grpc-js` to 1.14.7. GHSA-f596-whhp-79r4 now also covers 1.14.5, which
  could still send the text of some errors to a caller. Only database tests use the package; the application does not.
- **Discord connection** — Updated `ws` to 8.23.4. With older versions, a harmful server at the other end of the
  connection could use up memory, block Classifarr for seconds or stop it (GHSA-rx28-c24h-x234,
  GHSA-w7p6-25gg-jppr, GHSA-8862-65x6-997w, GHSA-25qv-j4h4-x525). Classifarr opens this connection only to Discord.
- **Code check tooling** — Updated `glob` to 15.0.20, `minimatch` to 11.0.31 and `brace-expansion` to 5.1.6. With
  older versions a crafted file pattern could keep a process busy for seconds (GHSA-p9q2-3w37-w9wr), and some
  exclusions were ignored (GHSA-c2rc-mfgr-7g6v, GHSA-hp5p-9wvv-f553, GHSA-ph72-6qx5-m2gq, GHSA-w4g8-mp59-hhc3).
  Only linting and tests use these packages; the application does not.
- **Heavy tests can run on another machine** — For developers: `npm run check:remote` runs the tests and code checks on
  a private Linux machine, also for changes that are not committed. Nobody has to use it, and the application is
  unchanged.

### Removed

- **Suggestions based on library names** — The policy workflow no longer suggests rules from a starter template
  whose name resembles the name of the library. Five API endpoints that no screen used are gone:
  `GET /api/libraries/:id/rules/suggest`, `GET /api/libraries/:id/rules/smart-suggest`,
  `GET /api/libraries/:id/rules/debug-insert`, `POST /api/libraries/:id/rules/auto-generate` and
  `POST /api/libraries/auto-generate-all`. The automatic rule learning, which was already switched off, is gone too.
- **Two automatic routes that needed a local Ollama model** — They were unfinished and could never save
  a result. Close calls come to you as a question.
- **The Library learning card and its background check** — The check compared two ways to match a title and never
  changed where a title goes. It could not handle more than about 7,800 titles with common embedding models, and
  then failed again and again. The three additional examples that a local AI got from similar data are gone as
  well, because they showed no benefit. The AI still gets the most similar titles of each library. Open log entries
  of these checks close by themselves at the first start.
- **Filling old history entries for the Graph page at every start** — Classifarr rewrote nearly every history entry each
  time it started and could not add anything, because titles that it only read from a library come without a
  director, studio or cast. With a TMDB key in the container settings, a part of this could go on without end.
  Classifarr still saves these details when it classifies a request. If you update directly from v0.43.7-beta or
  older, history entries from before the update stay without them. Only graph retrieval, which is off by default,
  and the fill rates on the Graph page use them.
- **Unused code and one server dependency** — Screens, maintenance scripts and internal policy records that
  nothing in the app used are gone, along with the Socket.IO package. This changes nothing that you can open
  or call, and no stored data is removed.

### Fixed

- **Slow storage no longer stops Classifarr** — When the storage of the data folder did not answer for about four
  seconds, Classifarr stopped itself, although the database was healthy. On a system that does not start containers
  again, for example Unraid by default, it stayed off. Classifarr now keeps running and continues when the storage
  answers.
  - It stops only when the database process has ended, or when the database's lock file is gone or belongs to
    another process.
  - The Logs page shows a warning when the storage was silent for more than three seconds, at most one an hour. The
    warning closes itself. When the database or Classifarr's main process ended unexpectedly, the next start shows
    the reason there.
  - During the start, Classifarr waits up to 60 seconds for slow storage instead of 5.
  - After an error, the container no longer waits for an unfinished read of the storage before it ends. Before, a
    restart policy could not start it again as long as the storage was silent.
  - After a crash of the database, the next start could fail with "lock file postmaster.pid already exists". That
    no longer happens when the old process number belongs to a part of Classifarr's own start.
  - For Unraid, the guide explains [how to start again after an error](unraid/README.md#start-again-after-an-error).
- **Age ratings disappeared after a library sync** — When your media server has no age rating for a title, Classifarr
  uses the one from OMDb or TMDB. The next library sync removed it again, and it came back only at night or after a
  restart. In between, Classifarr compared requests with this title as if it had no rating. The rating now stays.
- **Some titles were looked up at TMDB every six hours** — TMDB lists some companies twice for one title, under two
  numbers. Classifarr then discarded all companies of that title and asked again, without end. It now keeps them. When
  a list really cannot be used, Classifarr asks again after 30 days, as for every other title.
- A library sync no longer replaces categories that were found with TMDB data.
- If a category check fails, Classifarr keeps the earlier result and shows the failure.
- **A size limit no longer fills the logs** — A background check that finds more data than it can read used to fail
  again every hour. Settings → Logs now has one entry that says what the limit is, what is paused and what still
  works. The check looks again once a day, and the entry closes by itself when the size is back under the limit.
- Titles that are already in a library are recorded in History as **Already in a Library** instead of
  **Threshold Not Met**.
- A request whose confidence is below 70, although the policy of a library accepts it, no longer fails and
  starts again in the queue. It comes to you once, as a question. If you still see such a title without a
  question, choose **Retry Classification**.
- Classifarr also asks about such a title when it does not come through the queue. Before, the title was sent to
  Radarr or Sonarr and still shown as waiting for an answer.
- A title that Classifarr neither placed nor asked about, shown in History as **Threshold Not Met**, now comes to
  you as a question.
- A title that Radarr or Sonarr has not downloaded yet can be moved to another library.
- Correcting a sent title in Discord moves it instead of sending it to the new library a second time.
- A correction is refused while a move of the same title is unfinished. A title whose move stopped because
  the title changed can be corrected again.
- **TV shows without a saved TVDB ID can be moved** — Some requests arrive without a TVDB ID. Classifarr could send
  such a show to Sonarr but not move it later. It now looks the ID up at TMDB and moves the show when Sonarr
  confirms that it is the same show.
- A batch no longer has to stay paused for a move that cannot finish: give the move up, then skip the item.
- Changes to a policy that Classifarr created for a new library are saved again. They were refused with
  "Weights must sum to 1.0", although no weight was changed.
- Pressing **Resolve** twice no longer sends the answer twice.
- Connecting to the same Emby or Jellyfin server again works, so you can replace its key. It failed with
  "Failed to save server configuration".
- Without an AI provider, a title that needs a decision comes to you as a question right away instead of
  waiting for retries.
- If the setting "Ask me before every placement" cannot be read, Classifarr asks instead of placing the title.
- Discord messages work with more than 25 libraries of one type, and with very long or repeated library names.
- **Developer documentation** — The guides now show how to run the server security check and tests from
  the repository root and identify retired migration commands. CI checks examples for missing npm scripts,
  incorrect working directories and incompatible Jest options.
- **Database tests** — Migration tests now let the last connection close before removing the test database.
  Forcing it to close could make a successful rollback look like a test failure.

### Security

- **Media server access key** — Classifarr saved the access key of your Plex, Emby or Jellyfin server as part of the
  artwork address of every title, also in History, in the queue and with corrections. It no longer does, and the
  first start after the update removes the key from everything saved so far. With very large libraries this start
  takes longer. If a key was found, a notice in the app tells you what to do.
  - Every signed-in user and every API key of this Classifarr, also a read-only one, could read the key. If you used
    Voyage for image embeddings, Voyage received it too.
  - **If other people have an account or an API key, or if you used Voyage for image embeddings, replace the key.**
    Remove the old one at your media server, by deleting the API key or the sign-in that Classifarr uses there. Then
    connect Classifarr again, with the same address, under Settings → Media Server. A new key alone is not enough,
    because the old one stays valid until you remove it. Otherwise you do not have to do anything.
  - Backups made before the update still contain the key. If you restore a full copy of an older database, the next
    start cleans it again.
  - Image embeddings now leave out titles whose only picture is on a Plex server, because Plex gives it out only with
    the key. Titles with a TMDB picture are not affected.

## [v0.50.0-beta] - 2026-12-24

[Original development record](docs/changelog/CHANGELOG-2026-12-pre-release-0.50.0.md) preserved on 2026-12-23.

**TL;DR** — PostgreSQL 18 is now required. A database update that cannot be applied yet opens
an upgrade page instead of stopping Classifarr. Future updates that change existing data get a
verified backup first and can be undone from the web interface. No existing record changes in
this release.

### Added

- **Upgrade maintenance mode** — When a database update has to wait, for example for PostgreSQL 18,
  Classifarr applies every update before it and opens `/upgrade` with the reason, instead of
  exiting. Health reports `maintenance` with HTTP 200. Only sign-in and the upgrade page work;
  background work, Discord and webhooks stay off. It checks again every 30 seconds and continues
  on its own. See [upgrade maintenance mode](docs/migrations.md#upgrade-maintenance-mode) and
  the [API](docs/api/system.md#get-apiupgradestatus).
- **Backup before an update** — An update marked as changing existing data waits for a verified
  full database backup that finished within the last hour. Administrators can cancel, retry,
  delete the oldest of at most two kept backups, or confirm their own backup when Classifarr
  cannot complete one. Backups are not encrypted. `SCHEMA_UPGRADE_BACKUP_DIR` moves their
  folder. See [backup before an update](docs/migrations.md#database-backup-before-an-update).
- **Applying such an update** — Its records and backup are checked again before every attempt. A
  failed attempt is rolled back and held, then retried after 1 and 2 minutes before it waits for
  an administrator to retry or cancel it.
- **Restore the pre-update backup** — For 14 days after such an update, an administrator can put
  the whole database back in one transaction from the System or upgrade page, by typing the
  backup's short ID. It needs a superuser database account, as in the default image, and enough
  free disk space. A failure leaves the database unchanged. Installations with separately run
  database maintenance cannot use it. See
  [restoring the backup](docs/migrations.md#restoring-the-backup-taken-before-an-update).
- **Upgrade readiness** — A System page card checks every six hours whether a future update could
  take its backup and apply. Command Center shows one alert when it could not. Administrators can
  rehearse the backup, which is then deleted. See [upgrade readiness](docs/migrations.md#upgrade-readiness).
- **Upgrade preparation** — Existing records can be prepared for an update in small background
  batches, with progress, pause and resume. No table uses it yet.
- **Administrator routes** — The new status and action routes accept administrator sessions only,
  not API keys, and are rate limited. Actions need the CSRF token and the revision shown.
- **Record ID groundwork** — Add the foundations for replacing numeric record keys with UUIDv7: a
  [program record](docs/architecture/uuidv7-key-replacement-program-design.md), an inventory of
  every key and reference, server and client ID codecs, a database function for existing rows,
  guarded rebuilds of disposable tables, and a rehearsal tool that tests an update on ten copies
  of a database. Record IDs and their use in the API are unchanged.

### Changed

- **PostgreSQL 18 required** — This release holds the first update that needs it. The default image
  upgrades a PostgreSQL 17 data folder by itself. Upgrade an external server first; otherwise
  Classifarr stays in upgrade maintenance mode. System Information, Command Center and
  `GET /api/system/status` report an older server. See the
  [version guide](docs/POSTGRESQL.md#minimum-postgresql-version).
- **Database upgrade** — Back up appdata, the database and encryption keys first. Two startup
  migrations add one function and one table and change no existing record. An older image refuses
  a database this release has updated, so going back needs that backup.
- **Migration rules** — Starting the server directly also refuses a database updated by a newer
  build. New migration files declare what they do and run under a time limit, and a check refuses
  unsafe ones. Images list which release each database version belongs to.
- **Automatic comparison** — The first run after upgrading evaluates the current sample again and
  restarts its pass through the titles. Saved AI answers and earlier history remain. An active
  quality study ends and must be started again.
- **Selected deployment** — This internal deployment also starts upgrade maintenance mode and keeps
  pre-update backups. It cannot restore them yet.
- **Configuration example** — Remove the unused `DATABASE_URL` line from `.env.example`.
- **Development tooling** — Update TypeScript, ESLint, Knip, testcontainers and vue-tsc, and retire
  the local compiler patch. Automatic client dependency updates work again. Update the OSV
  scanner action to `2.8.0`.

### Fixed

- **Responsiveness** — Automatic comparison runs no longer hold up the application for a second or
  more on large libraries. Requests and queued tasks continue while a run prepares and re-checks.
- **Upgrade validation** — The published-upgrade check no longer fails across a scheduled library
  sync. Timeouts report library and task counts.

### Security

- **Web client requests** — Update axios to `1.22.0` for GHSA-26pv-57r2-4g6r. The advisory needs a
  base address of only `/`; the client uses `/api`.
- **Client tooling** — Update postcss-selector-parser to `7.1.8` for GHSA-67xj-gfww-g738. Only
  development tooling uses it; the built client is unaffected.

## [v0.49.7-beta] - 2026-12-20

[Original development record](docs/changelog/CHANGELOG-2026-12-pre-release-0.49.7.md) preserved on 2026-12-20.

**TL;DR** — Upgrades repair waiting History rows. History now shows where each retry led,
and the Command Center reports both daily checks. Three legacy prompt routes return
HTTP 410. A zero slow-query threshold disables warnings.

### Changed

- **Database upgrade** — Back up appdata, the database and encryption keys before upgrading.
  Four startup migrations link tasks to History, retire the waiting status and save counts
  for automatic re-runs and result checks. Stop older writers before applying the new constraints.
- **History** — The Status column and record details show the reason, retry task or replacement
  record. Only final results say “Final Outcome”. The [API](docs/api/classification.md) exposes
  the same status and manual retry options.
- **Needs Attention** — The count matches the list of unanswered decisions and scheduled retries
  of any age. The panel shows when each daily check ran and how many items it handled or deferred.
- **Slow-query warnings** — Warnings identify the scheduled task, queue task type or HTTP route
  pattern without request values. Set `POSTGRES_SLOW_QUERY_THRESHOLD_MS` to `0` to disable warnings
  instead of logging every query. Non-integer values keep the 500 ms default.
- **Server dependencies** — Update Helmet, express-rate-limit and js-yaml. Application and restore
  headers, request limits and responses stay the same. Lint enforces the named rate limiter import.
- **Test tooling** — Server and client tests stop hung Node process trees after 60 seconds
  and report diagnostics. Update Knip and Node types.
- **Release checks** — Update CodeQL actions for analysis and Trivy uploads. The release guide
  adds schema stability checks and per-release publication decisions.

### Removed

- **Legacy prompts** — `GET /api/prompts/pending`, `GET /api/prompts/batch` and
  `POST /api/prompts/:id/respond` return `410 Gone` after authorization. The POST still requires
  an administrator. Use the Command Center or the [pending classification API](docs/api/classification.md#pending-classification-answers).
  Authenticated `GET /api/prompts/:id` remains available.

### Fixed

- **Waiting History rows** — Upgrade preserves every `pending` row, records the repair and marks
  matching notifications read. It links a newer record or active task where possible. Otherwise,
  the row becomes failed and offers manual **Retry Classification** without automatic recovery.
- **Unanswered decisions** — The daily job retries eligible week-old decisions once per item,
  counting retries by earlier versions. It links the task, avoids duplicates and clears the notification.
- **Retry results** — History links the saved record even after a late failure. Queue cleanup updates
  History before discarding evidence. A bounded daily check catches older retries using exact matches
  only. History distinguishes a task that saved nothing from a result it can no longer link.
- **Failed retries** — Failure, cancellation or dismissal without a result reopens the row for
  manual retry. Reviving the queue task restores its link.
- **Metadata refill** — Read each page once and check active tasks in one pass, preserving item
  selection while avoiding repeated library scans.

### Security

- **Version parsing** — Update semver to 7.8.6 in both workspaces and 6.3.2 in the remaining
  server tooling that uses 6.x for GHSA-rfgr-cjwv-66j6.
- **Client build** — Pin Vite 8.3.7 for GHSA-p4f5-76q4-ffq7.

## [v0.49.6-beta] - 2026-12-13

Development entries were consolidated on 2026-12-13. The
[complete original record](docs/changelog/CHANGELOG-2026-12-pre-release-0.49.6.md)
preserves per-change entries, intermediate rehearsals and dependency reviews.

**TL;DR** — Scheduled tasks no longer exhaust the database pool at five-minute
boundaries, enrichment retries proceed between minute ticks, and errors raised
after a lock scope closes reach the Logs view with fixed cause IDs. Queue,
History, Discord, backup and policy-lifecycle paths keep exact BIGINT IDs above
the JavaScript safe-integer limit. Server HTTP, WebSocket and development
dependencies receive security updates. No database migration is added.
Release-publisher and registry custody work remains rehearsal only; production
publishing is unchanged.

### Added

- **Release publisher and receipt rehearsals** — Qualify, locally and offline,
  a proposed single release publisher: signed receipt v1 checks and a
  provider-neutral v2 format with shared Node and Python fixtures, synthetic
  hosted receipt storage, durable paired Docker Hub and GHCR alias admission,
  dispatch journal, authenticated manifest transport and reconciliation,
  PostgreSQL custody with fenced standby promotion, read-only legacy cutover,
  provider-export and archived-receipt assessments, and a paused-by-default
  single-target publisher with repository-scoped enrollment and a draft request
  schema. The design remains proposed and disabled by default. See the
  [cutover plan](docs/architecture/classifarr-single-publisher-cutover.md) and
  [release evidence baseline](docs/operations/release-promotion-evidence.md).
- **OCI registry custody rehearsals** — Disposable Distribution, PostgreSQL and
  SQLite fixtures exercise a credential gateway that forwards an alias PUT only
  with fresh admission authority, an exact local projection and a one-shot
  permit. Writer crash, lost acknowledgement, one-sided restore, rollback,
  observer and supervisor loss, gateway replacement, coordinator restart,
  credential rotation, custody pause, permit withdrawal, overlapping and
  disconnected PUTs, and referrer and compatibility index writes keep
  unresolved writes held without replay. The rehearsals run from local
  scripts; CI runs offline checks.
- **Registry provenance and GHCR rehearsals** — Verify registry-local
  GitHub-signed provenance bundles, including both Docker Hub hostnames,
  destination-bound staged-copy attestations, exact copies between local
  registries and an offline grant review. A separate private rehearsal
  repository published one synthetic image to an unlinked private GHCR fixture
  under a fixture-only grant; read-only jobs verified readback and upload
  denial. The production package, its grants and image promotion are unchanged.

### Changed

- **Server dependencies and tooling** — js-yaml 5.5.1 rejects content after a
  same-line document end marker and quotes ambiguous keys and date-like strings
  when dumping. Root axios 1.22.0 reads proxy settings itself; proxy and
  `NO_PROXY` routing were verified and the `follow-redirects` pin is kept.
  ESLint 10.16.0, eslint-plugin-n 18.6.0, Knip 6.53.0 (new `globster`
  dependency reviewed), globals 17.15.0 and Node 24 types pass lint and analysis.
- **CI and workflow supply chain** — Every workflow uses `actions/setup-node`
  7.2.0 and all four CodeQL Action pins use 4.39.5, with exact revisions
  asserted by workflow contract checks. Copyright Compliance verifies its two
  locked actions' owner and repository identities and no longer persists
  checkout credentials. The Trivy lockfile pilot is recorded; hosted adoption
  still needs repository and owner checks. Source ownership review covers the
  isolated alias custody store.
- **Retry refusal assessment** — A bounded, read-only, aggregate-only snapshot
  counts exact source links, retained proofs, ownership and completion evidence
  against an exact retained denominator, with samples ordered numerically. It
  was profiled on disposable PostgreSQL and run once on the approved local
  instance. Retry behavior is unchanged.
- **Regression coverage and developer notes** — PostgreSQL tests cover restores
  with colliding History IDs, repeated initial-establishment restores,
  observed-evidence markers and queue evidence fingerprints. The bulk-intent
  fixture follows the real clock, so it no longer fails once its seed date
  leaves the rollback window. History ID consumers, the working server Jest
  runner, December artifact cleanup and the v0.49.5-beta outcome are documented.

### Fixed

- **Scheduler database contention** — Scheduled tasks start through a bounded
  admission gate sized from the database pool, so tasks holding advisory-lock
  connections can no longer exhaust the pool at five-minute boundaries and stall
  other tasks, the queue worker and web requests for about 16 seconds. A task
  that cannot start within 15 seconds skips that tick with a logged reason.
  Failure logs carry fixed cause IDs instead of raw driver text. Pool size,
  timeouts and retries are unchanged.
- **Enrichment retry wake-ups** — Follow-up wake-ups requested during the retry
  pass now run outside its released lock context, so backlogs, provider-wait
  hints and maintenance continuations proceed between minute ticks. The
  repeated `Error processing enrichment retry queue` entry is gone, and
  scheduler shutdown cancels a pending wake-up.
- **Error log persistence** — Errors and warnings raised after an advisory-lock
  scope closes, or after its connection is lost, appear in the Logs view
  instead of only on stderr. RAG log write failures carry a fixed cause ID such
  as `database_lock_scope_closed` or `database_connection`, without driver
  text, SQL or stacks. `Library comparison incident persistence deferred` is
  saved as a warning with its step and cause, at most hourly per step and
  cause; a lost lock connection there is still reported by the scheduled task
  failure. The stderr fallback remains for real database outages, and
  lock-ownership checks are unchanged.
- **Native-intent reconciliation failures** — A pass without a database
  connection, including a loss without a driver error, is a transient failure
  with a fixed cause. Control state saves again, so failures reach the circuit
  breaker and emergency stop. The ten-minute pass now runs at minutes 3, 13,
  23, 33, 43 and 53, away from the shared five-minute task burst.
- **Native-intent change receipt cleanup** — Cleanup selects expired receipts
  by the earlier of its own 30-day cutoff and the database clock's. An
  application clock running ahead of an external database can no longer select
  a receipt the database still protects and roll back the whole cleanup. The
  30-day window and the database guard are unchanged.
- **Exact queue task IDs** — Task actions, decision witnesses, queued-evaluation
  reports, identity checks and repair, metadata-failure diagnostics, intake and
  historic refresh receipts, and retry ownership transfer keep exact BIGINT task
  IDs and refuse invalid selectors.
- **Exact History IDs** — History detail and profile reads reject malformed or
  out-of-range IDs with 400 and send `no-store`. Timeline events, replacement
  references, Retry Task IDs, locked outcome edits, Discord delivery and
  pending answers, request-import outcomes, manual corrections, pgvector recall
  audits and web-search provider records keep exact IDs. Safe IDs remain
  numbers; larger IDs are decimal strings. The
  [History API](docs/api/classification.md) documents the administrator
  requirement, `data` key and 200-item limit.
- **Exact policy lifecycle IDs** — Native-intent reversion and rollback, initial
  establishment, library rebuild snapshots, gates, events, runs and intents,
  bulk policy reads, retention, policy-change observations, change receipts and
  the integrity report keep exact BIGINT IDs and verify saved links before
  commit or replay. Purpose reports count lifecycle changes only with saved proof.
- **Rollback and backup provenance** — Establishment reversion and rollback
  readiness require the exact saved receipt and creation event, and report
  maintenance review when restored evidence is missing or belongs to other
  policy or library IDs. Retention attributes expired snapshots to their
  verified creation event, and conversion rollback records the exact snapshot
  ID. Configuration restore rejects inexact History IDs and ambiguous
  references before writing, and keeps exact references and redaction
  provenance when IDs are remapped.

### Security

- **Server HTTP transport** — undici 8.14.1 addresses high-severity advisories
  including GHSA-fgj4-8x8v-fqhm, GHSA-5p8q-mfqp-v63m and GHSA-v75p-g438-v7rr.
  Redirect and cache composition, header, TLS identity and content-encoding
  guards are unchanged.
- **Server WebSocket transport** — Engine.IO 6.6.13, ws 8.23.1 and Socket.IO
  adapter 2.5.9 address GHSA-v775-f652-7rv6 and GHSA-37g9-w4hg-h9qr. Socket.IO
  stays at 4.8.4, and the Discord gateway shares the patched ws.
- **Development dependency advisories** — Both workspaces resolve cross-spawn
  7.1.2, glob 14.0.7 and minimatch 11.0.10 (GHSA-ghv9-86vm-4v8m,
  GHSA-qxr8-q827-836c, GHSA-3924-r96c-gp9w). Server development protobufjs
  7.6.6 addresses GHSA-vr58-973w-rrxh and GHSA-85hq-9rm8-3w8q; its install
  script stays denied.
