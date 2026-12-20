/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Diagnostic label for the operation that issues database queries: a scheduled
 * task, a queue task type or an HTTP route pattern. Labels carry no parameters,
 * identifiers, payload fields or URLs, and reading one never throws.
 */
export const UNKNOWN_DATABASE_OPERATION = 'unknown';

const MAX_LABEL_LENGTH = 120;
const storage = new AsyncLocalStorage();

function cleanLabel(value) {
  if (typeof value !== 'string') return null;
  const label = value.replace(/[^\x20-\x7E]/g, '').trim().slice(0, MAX_LABEL_LENGTH);
  return label || null;
}

// Work that outlives its operation (timers, lazily started workers) falls back
// to the enclosing active operation instead of keeping a finished label.
function openScope(describe) {
  return { describe, active: true, parent: storage.getStore() ?? null };
}

// Continuations may keep a scope reachable long after it ends; dropping the
// closure lets the request (or label) it captured be collected.
function closeScope(scope) {
  scope.active = false;
  scope.describe = null;
}

export function currentDatabaseOperation() {
  try {
    for (let scope = storage.getStore(); scope; scope = scope.parent) {
      if (scope.active && scope.describe) return cleanLabel(scope.describe()) ?? UNKNOWN_DATABASE_OPERATION;
    }
  } catch {
    // Diagnostics must never fail the query that asked for them.
  }
  return UNKNOWN_DATABASE_OPERATION;
}

export async function runDatabaseOperation(label, callback) {
  const scope = openScope(() => label);
  try {
    return await storage.run(scope, callback);
  } finally {
    closeScope(scope);
  }
}

function routeLabel(req) {
  // Route patterns only: baseUrl is a fixed mount path, never the request URL.
  const route = req.route?.path;
  const pattern = typeof route === 'string' ? `${req.baseUrl ?? ''}${route}` : `${req.baseUrl || '/'} (middleware)`;
  return `http:${req.method} ${pattern}`;
}

/** Mount after the body parsers: their stream callbacks do not keep this context. */
export function databaseOperationMiddleware(req, res, next) {
  const scope = openScope(() => routeLabel(req));
  if (typeof res?.once === 'function') res.once('close', () => closeScope(scope));
  storage.run(scope, next);
}
