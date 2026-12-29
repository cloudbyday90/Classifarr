# Test Coverage Guide

## Running Tests

Run each example from the repository root. Choose the checks you need.
The full test suite includes the server integration tests.

### All Tests
```bash
# Root (runs both server + client)
npm test

# Server only
npm --prefix server test

# Client only
npm --prefix client test
```

### With Coverage
```bash
# Full coverage report
npm run test:coverage

# Server coverage
npm --prefix server run test:coverage

# Client coverage
npm --prefix client run test:coverage
```

### Unit vs Integration
```bash
# Server unit tests
npm --prefix server run test:unit

# Server integration tests
npm --prefix server run test:integration

# With coverage
npm --prefix server run test:coverage:unit
npm --prefix server run test:coverage:integration
```

Integration log interpretation:
- See `docs/testing/integration-log-inventory.md` for the current baseline of
  expected warning/error output from a passing server integration run.
- Do not suppress warning/error lines by default just to make output quieter;
  some of them are the evidence that negative-path integration coverage is
  executing as intended.

### Dropped Database Connections In Integration Tests

On a busy machine, the published port of the test database container sometimes drops a connection while it opens.
The shared pools (`integration/helpers/reconnectingPool.mjs`) open it again, up to five times in about nine
seconds, and write a line starting with `[integration-test]` each time. A statement is never repeated, so a query
that fails still fails its test. A test file that does not give back its connections fails, and says how many.

The template database is built from `init.sql` and every migration. Any error in them stops the run.

### ESM Mock Ordering In Integration Tests

Some database-backed integration suites import live services only after the
shared `integration/setup.mjs` helper has registered its Jest ESM database
facade. This is deliberate: Jest requires dynamic `import()` after an ESM mock
registration, while static imports evaluate before that registration can take
effect. The facade targets a fresh Testcontainers PostgreSQL database for the
test run; it does not use a developer's Classifarr database, media server, or
Docker Compose configuration.

This follows the [Jest ESM mocking guidance](https://jestjs.io/docs/ecmascript-modules),
which requires loading mocked ESM modules after mock registration, and Node's
[ESM module behavior](https://nodejs.org/api/esm.html).

`npm run esm:check-static-imports` recognizes this local imported mock boundary
and continues to flag dynamic imports that have no direct or imported mock
setup. Do not replace the required dynamic imports in such suites with static
imports merely to satisfy the guardrail.

## Coverage Thresholds

**Server Jest thresholds (enforced in `server/jest.config.mjs`):**

| Metric | Threshold |
|--------|-----------|
| Lines | 40% |
| Functions | 58% |
| Branches | 70% |
| Statements | 40% |

These values are intentionally aligned to current reality so CI remains stable.
Coverage improvement is enforced by the ratchet described below.

## CI Integration

Tests run automatically on:
- Pull requests
- Pushes to `main`
- Manual workflow dispatch

**CI Commands:**
```bash
npm run test:ci
```

This now runs:
1. `npm run test:ci:server`
2. `npm run test:ci:client`
3. `npm run coverage:ratchet:check` (fails only on regression)

**Test Guardrails:**
```bash
node scripts/check-test-console-spies.mjs
```

**Coverage Reports:**
- HTML: `server/coverage/index.html`
- LCOV: `server/coverage/lcov.info`
- JSON Summary: `server/coverage/coverage-summary.json`

## Coverage Ratchet (No Regression Guard)

Baseline file:
- `docs/testing/coverage-baseline.json`

Commands:
```bash
# Verify coverage has not regressed vs baseline
npm run coverage:ratchet:check

# Intentionally refresh baseline after approved coverage changes
npm run coverage:ratchet:update
```

If `coverage:ratchet:check` fails and the drop is expected, run
`npm run coverage:ratchet:update` and commit the updated baseline.

In GitHub Actions, the ratchet emits `::error` annotations and writes a
markdown summary table to the workflow step summary.

## Viewing Coverage Locally

```bash
# Generate coverage
npm --prefix server run test:coverage
```

Open `server/coverage/index.html` in a browser.

## Coverage Delta Check

```bash
# Run before changes
npm run test:coverage
cp server/coverage/coverage-summary.json baseline.json

# Make changes, run again
npm run test:coverage

# Compare
diff baseline.json server/coverage/coverage-summary.json
```

## Writing Tests

### Test Location
- **Unit tests:** `server/src/__tests__/unit/<module>.test.js`
- **Integration tests:** `server/src/__tests__/integration/<feature>.test.js`
- **Frontend tests:** `client/src/__tests__/<component>.test.js`

### Best Practices
1. Mock external dependencies (database, APIs)
2. Use descriptive test names: `it('should return 404 when library not found')`
3. Test happy path + error cases
4. For expected console output, use `consoleHelpers` and assert on messages
5. Only suppress console output when it is not part of test intent
6. Clean up mocks in `afterEach()`

### Example Test Template
```javascript
const { mockLogger, clearLoggerMocks } = require('../setup/mockLogger');
const { withConsoleSpy } = require('../setup/consoleHelpers');

describe('Feature Name', () => {
  beforeEach(() => {
    clearLoggerMocks();
  });
  
  afterEach(() => {
    jest.clearAllMocks();
  });
  
  it('should handle success case', async () => {
    // Arrange
    const input = { /* ... */ };
    
    // Act
    const result = await myFunction(input);
    
    // Assert
    expect(result).toEqual(expectedOutput);
  });
  
  it('should handle error case gracefully', async () => {
    // Test error handling
  });

  it('should log expected warning', async () => {
    await withConsoleSpy('warn', async ({ getMessages }) => {
      // Act
      await myFunctionThatWarns();

      // Assert
      expect(getMessages()).toContain('Expected warning');
    });
  });
});
```

## Troubleshooting

### Tests Timing Out
```bash
# Raise the server unit test timeout from 10 to 30 seconds for this run
npm --prefix server run test:unit -- --testTimeout=30000
```

### Coverage Not Updating
```bash
# Clear Jest cache
npm --prefix server run test:unit -- --clearCache
```

### Logger Noise in Tests
```javascript
// Use mockLogger from setup
const { mockLogger } = require('../setup/mockLogger');
```

If the log output is part of the behavior under test, use:
```javascript
const { withConsoleSpy } = require('../setup/consoleHelpers');
```

### Expected Logs (Integration Tests)
- `LegacyMigration` emits error logs when preset validation fails (missing or unauthorized presets). These are asserted in integration tests and are expected.
- `MigrationRoute` emits error logs for the same preset validation failures (404/403 paths).
- `mediaSync` emits a warning when a library sync is attempted for a missing library ID in negative-path tests.

## References
- Jest Documentation: https://jestjs.io/
- Vitest Documentation: https://vitest.dev/
- Coverage Thresholds: `server/jest.config.mjs` → `coverageThreshold`
