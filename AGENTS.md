# Agent Instructions

> This file is mirrored across AGENTS.md, CLAUDE.md, GEMINI.md, and OPENAI.md so the same instructions load in any AI environment.

## Project Overview

Classifarr is a Node/Express backend with a Vue 3 + Vite frontend. The server exposes REST APIs (and serves the built UI), while the client provides the web interface for policy-driven media classification.

## Operator workflows and automation

Design operator-facing processes for automatic execution or direct use in the
application. Recurring checks and diagnostics should run through bounded
background work, with saved status and useful results visible in the UI.
Intentional operator actions should be available in the UI. Do not require users
to run or paste CLI commands to trigger routine workflows. CLI tools may remain
optional developer/test/diagnostic interfaces. Automated execution must preserve
the application's authorization, resource admission, cancellation and replay
boundaries.

## Local artifact maintenance

Before disk-heavy builds and at substantial build/test handoffs, use
`.agents/skills/classifarr-artifact-maintenance/SKILL.md` to inspect local growth
and clean verified stale Classifarr development artifacts within the agreed
policy. The agent performs housekeeping; do not require operator CLI commands.
Preserve recovery assets, current evidence and other projects. Read-only tasks
remain read-only; shared cache or backup retirement needs its own scope.

## Repo Layout

- `client/` - Vue 3 + Vite frontend
  - `src/components`, `src/views`, `src/router`, `src/stores`, `src/api`, `src/composables`, `src/utils`
  - Tests live in `client/src/__tests__`
- `server/` - Express backend
  - Entry point: `server/src/index.mjs`
  - Routes: `server/src/routes`
  - Services: `server/src/services`
  - Middleware/config/utils: `server/src/middleware`, `server/src/config`, `server/src/utils`
  - Tests live in `server/src/__tests__`
- `database/migrations/` - SQL migrations
- `scripts/` - local maintenance/debug utilities
- `docker-compose*.yml`, `Dockerfile` - containerized setup
- `docs/` - project documentation

## Client API Layer Architecture

The client API layer (`client/src/api/`) follows a strict pattern to keep all HTTP calls centralized and testable.

### Structure

```
index.js (barrel)           — 4 inline auth/setup methods + domain spreads
├── aggregator files (10)   — domain-grouped spreads of leaf modules (settings.js, admin.js, etc.)
│   └── leaf modules (~30)  — named exports, one function per endpoint
├── standalone leaf modules (7) — imported directly by index.js (logsApi, policiesApi, etc.)
├── presets.js              — standalone aggregator (imported directly by 3 Vue components, NOT via index.js)
└── infrastructure          — core.js (re-exports), apiTransport.js (axios instance), apiRequestHelpers.js (helpers)
```

### Key Conventions

- **GET data fetching** → use `getDataRequest` from `./core` (returns unwrapped `response.data`)
- **POST/PUT/DELETE** → return raw Axios response with `.data`
- **No raw HTTP passthroughs** — Vue components and stores never call `api.get/post/put/patch/delete` directly; they call named leaf functions
- **Factory pattern** — `settingsProviders.js` and `mediaServerAuthFactory.js` for structurally identical CRUD
- **ESM throughout** — named exports, no default exports from leaf modules (each leaf module exports an object of named functions as default)

### Adding a New Endpoint

1. Add the function to the appropriate leaf module (or create a new one)
2. If new leaf module: wire it into its domain aggregator (or directly into `index.js` if standalone)
3. Add a test in `client/src/__tests__/api/` following the existing mock pattern (`vi.mock('./core')`)
4. Run `cd client && node scripts/run-vitest.mjs run --coverage`, then run `node scripts/check-coverage-ratchet.mjs` from the repository root. The ratchet also requires a current backend coverage report.

## The 3-Layer Architecture (Best Practice)

You operate within a 3-layer architecture that separates concerns to maximize reliability. LLMs are probabilistic, whereas most business logic is deterministic and requires consistency. This system fixes that mismatch.

**Layer 1: Directive (What to do)**
- SOPs written in Markdown, live in `directives/`
- Define goals, inputs, tools/scripts to use, outputs, and edge cases
- Natural language instructions, like you'd give a mid-level employee

**Layer 2: Orchestration (Decision making)**
- This is you. Your job: intelligent routing.
- Read directives, call execution tools in the right order, handle errors, ask for clarification, update directives with learnings
- You're the glue between intent and execution. Example: you don't scrape websites manually—you read `directives/scrape_website.md`, then run `execution/scrape_single_site.py`

**Layer 3: Execution (Doing the work)**
- Deterministic scripts in `execution/` (prefer Python for automation)
- Environment variables, API tokens, etc. are stored in `.env`
- Handle API calls, data processing, file operations, database interactions
- Reliable, testable, fast. Use scripts instead of manual work.

**Why this works:** if you do everything yourself, errors compound. 90% accuracy per step = 59% success over 5 steps. The solution is to push complexity into deterministic code so you focus on decision-making.

## Working Rules

- Follow existing patterns in each area (client vs server). Avoid cross-cutting refactors unless requested.
- If you change API contracts, update both `server/src/routes` (and services) and the client API layer in `client/src/api`, plus any affected views/stores.
- If you change the database schema, add a new migration in `database/migrations/` and adjust server queries accordingly.
- Use `.env.example` as the reference for configuration; never commit real secrets.
- Keep changes scoped and document behavior changes in `README.md` or `docs/` when needed.

## Feature and Change Planning

For future features, behavior changes, refactors, and enhancements, use the
repository's `grill-me` workflow before implementation unless the user explicitly
asks to skip it. Read `.agents/skills/grill-me/SKILL.md` and its dependency,
`.agents/skills/grilling/SKILL.md`, completely. The upstream `grill-me` entry point
is explicit-only; this standing repository request selects its `grilling`
workflow for change planning. If no Skill tool exists, load those files directly.

Investigate facts in the repository first. Ask the user about unresolved design
decisions in dependency-ordered rounds, with recommendations. Reuse decisions
already settled in the conversation; do not manufacture questions for a fully
specified change. Summarize the agreed scope, safeguards, and verification, then
wait for confirmation of shared understanding before implementing. This is a
planning agreement, not permission to deploy, purge data, or affect production.
Continue to use any applicable recovery, dependency, or release skills afterward.

See [the workflow design](docs/architecture/grill-me-workflow-design.md) for source,
scope, and update guidance.

## Operating Principles

**1. Check for tools first**
Before writing a new script, check `execution/` per your directive. Only create new scripts if none exist.

**2. Self-anneal when things break**
- Read the error message and stack trace
- Fix the script and test it again (unless it uses paid tokens/credits/etc.—in that case, check with the user first)
- Update the directive with what you learned (API limits, timing, edge cases)
- Example: you hit an API rate limit → find a batch endpoint → rewrite script → test → update directive

**3. Update directives as you learn**
Directives are living documents. When you discover API constraints, better approaches, common errors, or timing expectations—update the directive. Don’t create or overwrite directives without asking unless explicitly told to.

## Self-annealing Loop

Errors are learning opportunities. When something breaks:
1. Fix it
2. Update the tool
3. Test the tool, make sure it works
4. Update the directive to include the new flow
5. The system is now stronger

## File Organization

**Deliverables vs Intermediates:**
- **Deliverables:** Google Sheets, Google Slides, or other cloud-based outputs the user can access
- **Intermediates:** Temporary files needed during processing

**Directory structure:**
- `.tmp/` - All intermediate files (dossiers, scraped data, temp exports). Never commit; always regenerated.
- `execution/` - Deterministic scripts
- `directives/` - SOPs in Markdown (the instruction set)
- `.env` - Environment variables and API keys
- `credentials.json`, `token.json` - Google OAuth credentials (required files; keep in `.gitignore`)

**Key principle:** Local files are only for processing. Deliverables live in cloud services where the user can access them. Everything in `.tmp/` can be deleted and regenerated.

## Common Commands

- Backend dev: `npm --prefix server run dev`
- Backend tests: `npm --prefix server test`
- Backend tests (unit only): `npm --prefix server run test:unit`
- Backend tests (targeted): `cd server && node ./scripts/run-jest.mjs --no-coverage --testPathPatterns="<pattern>"`
- Backend integration tests (targeted): `cd server && node ./scripts/run-jest.mjs -c jest.integration.config.mjs --runInBand --testPathPatterns="<pattern>"`
- Frontend dev: `npm --prefix client run dev`
- Frontend tests: `npm --prefix client test`
- Frontend build: `npm --prefix client run build`

> **Jest note:** Run server suites through `server/scripts/run-jest.mjs`, which loads the ESM test setup. Plain `npx jest` fails every suite with "Must use import to load ES Module". Use `--testPathPatterns` (plural); the singular form is deprecated in Jest 30+. Always `cd server` first.

## Notes

- This repo is primarily JavaScript; keep code consistent with existing style.
- Prefer updating existing scripts in `scripts/` or `server/src/scripts/` before adding new ones.

## Summary

You sit between human intent (directives) and deterministic execution (scripts). Read instructions, make decisions, call tools, handle errors, and continuously improve the system.

Be pragmatic. Be reliable. Self-anneal.
