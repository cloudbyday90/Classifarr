/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

import bcrypt from 'bcrypt';
import { ValidationError } from '../utils/appError.mjs';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import * as db from '../config/database.mjs';
import { createLogger } from '../utils/logger.mjs';
import {
  ACCESS_TOKEN_EXPIRY,
  MAX_FAILED_LOGINS,
  LOCKOUT_DURATION_MINUTES,
} from './authShared.mjs';
import {
  buildRefreshTokenInsertParams,
  buildRefreshTokenLookupQuery,
  generateRefreshTokenString,
  hashToken,
  resolveValidatedRefreshTokenRow,
  resolveRefreshTokenExpiry,
} from './authTokenShared.mjs';
import {
  LOCAL_AI_POLICY_SWEEP_ALLOWED_API_ROUTES,
  LOCAL_AI_POLICY_SWEEP_TOKEN_AUDIENCE,
  LOCAL_AI_POLICY_SWEEP_TOKEN_USE,
} from './localAiPolicySweepAccess.mjs';

export {
  ACCESS_TOKEN_EXPIRY,
  SESSION_EXPIRY_HOURS,
  REMEMBER_ME_EXPIRY_DAYS,
  MAX_FAILED_LOGINS,
  LOCKOUT_DURATION_MINUTES,
  validatePasswordStrength,
  getCookieOptions,
  getRefreshTokenCookieOptions,
} from './authShared.mjs';
export { hashToken } from './authTokenShared.mjs';

const logger = createLogger('auth');

const SALT_ROUNDS = 12;
const ACCESS_TOKEN_JWT_ALGORITHMS = Object.freeze(['HS256']);
const ACCESS_TOKEN_JWT_ISSUER = 'classifarr';
let nonPersistentAccessInvalidBeforeMs = Date.now();

const DUMMY_HASH = bcrypt.hashSync('dummy-timing-placeholder', SALT_ROUNDS);

export async function hashPassword(password) {
  return bcrypt.hash(password, SALT_ROUNDS);
}

export async function verifyPassword(password, hash) {
  return bcrypt.compare(password, hash);
}

export async function getJWTSecret() {
  try {
    const result = await db.query(
      'SELECT secret FROM jwt_secrets WHERE is_active = true ORDER BY created_at DESC LIMIT 1'
    );

    if (result.rows.length > 0) {
      return result.rows[0].secret;
    }

    const secret = crypto.randomBytes(64).toString('hex');
    await db.query(
      'INSERT INTO jwt_secrets (secret, is_active) VALUES ($1, true)',
      [secret]
    );

    return secret;
  } catch (error) {
    logger.error('Error getting JWT secret:', { error: error.message });
    return process.env.JWT_SECRET || crypto.randomBytes(64).toString('hex');
  }
}

export async function generateAccessToken(user, rememberMe = false) {
  const secret = await getJWTSecret();
  const issuedAtMs = Date.now();

  const payload = {
    id: user.id,
    username: user.username,
    role: user.role,
    type: 'access',
    persistent_session: rememberMe,
    issued_at_ms: issuedAtMs
  };

  return jwt.sign(payload, secret, {
    expiresIn: ACCESS_TOKEN_EXPIRY,
    issuer: 'classifarr'
  });
}

export async function generateScopedAccessToken(user, options = {}) {
  const secret = await getJWTSecret();
  const issuedAtMs = Date.now();
  const ttlSeconds = Number.isInteger(options.ttlSeconds) ? options.ttlSeconds : 300;
  const boundedTtlSeconds = Math.max(60, Math.min(ttlSeconds, 900));

  const payload = {
    id: user.id,
    username: user.username,
    role: user.role,
    type: 'access',
    persistent_session: false,
    issued_at_ms: issuedAtMs,
    token_use: LOCAL_AI_POLICY_SWEEP_TOKEN_USE,
    allowed_api_routes: LOCAL_AI_POLICY_SWEEP_ALLOWED_API_ROUTES,
    jti: crypto.randomUUID(),
  };

  return jwt.sign(payload, secret, {
    algorithm: ACCESS_TOKEN_JWT_ALGORITHMS[0],
    expiresIn: `${boundedTtlSeconds}s`,
    issuer: ACCESS_TOKEN_JWT_ISSUER,
    audience: LOCAL_AI_POLICY_SWEEP_TOKEN_AUDIENCE,
  });
}

export async function generateRefreshToken(userId, userAgent = null, deviceInfo = null, rememberMe = false, slideFromDate = null) {
  const tokenString = generateRefreshTokenString();
  const tokenHash = await hashToken(tokenString);
  const expiresAt = resolveRefreshTokenExpiry(rememberMe, slideFromDate);
  const insertParams = buildRefreshTokenInsertParams({
    userId,
    tokenHash,
    expiresAt,
    userAgent,
    deviceInfo,
    rememberMe,
  });

  await db.query(
    `INSERT INTO refresh_tokens (user_id, token_hash, expires_at, user_agent, device_info, remember_me)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    insertParams
  );

  return tokenString;
}

export async function validateRefreshToken(tokenString, userId = null) {
  const tokenHash = await hashToken(tokenString);

  const { query, params } = buildRefreshTokenLookupQuery(tokenHash, userId);

  const lookupResult = await db.query(query, params);
  return resolveValidatedRefreshTokenRow(lookupResult.rows[0]);
}

export async function revokeRefreshToken(tokenString, revokedByIp = null) {
  const tokenHash = await hashToken(tokenString);

  const result = await db.query(
    `UPDATE refresh_tokens 
     SET revoked_at = NOW(), revoked_by_ip = $1
     WHERE token_hash = $2 AND revoked_at IS NULL`,
    [revokedByIp, tokenHash]
  );

  return result.rowCount > 0;
}

export async function revokeAllUserTokens(userId, exceptTokenHash = null) {
  let query = `UPDATE refresh_tokens 
               SET revoked_at = NOW() 
               WHERE user_id = $1 AND revoked_at IS NULL`;
  const params = [userId];

  if (exceptTokenHash) {
    query += ' AND token_hash != $2';
    params.push(exceptTokenHash);
  }

  const result = await db.query(query, params);
  return result.rowCount;
}

/** @internal */
export async function cleanupExpiredTokens() {
  const result = await db.query(
    `DELETE FROM refresh_tokens WHERE expires_at < NOW() AND revoked_at IS NULL`
  );
  return result.rowCount;
}

/**
 * The active signing secret, read only (never created). Upgrade maintenance keeps it while a
 * backup restore holds the database's tables, so its own sign-in checks do not wait on them.
 */
export async function readActiveJwtSecret(queryable) {
  const result = await queryable.query('SELECT secret FROM jwt_secrets WHERE is_active = true ORDER BY created_at DESC LIMIT 1');
  return typeof result.rows[0]?.secret === 'string' ? result.rows[0].secret : null;
}

/** `secret` (optional) is a secret read earlier with readActiveJwtSecret; otherwise the active one is read now. */
export async function verifyToken(token, { secret: knownSecret = null } = {}) {
  const secret = knownSecret ?? await getJWTSecret();
  const decoded = jwt.verify(token, secret, {
    algorithms: ACCESS_TOKEN_JWT_ALGORITHMS,
    issuer: ACCESS_TOKEN_JWT_ISSUER,
  });

  if (
    decoded?.token_use === LOCAL_AI_POLICY_SWEEP_TOKEN_USE &&
    decoded.aud !== LOCAL_AI_POLICY_SWEEP_TOKEN_AUDIENCE
  ) {
    throw new jwt.JsonWebTokenError('Invalid local AI policy sweep token audience');
  }

  if (
    decoded?.type === 'access' &&
    decoded.persistent_session !== true &&
    typeof decoded.issued_at_ms === 'number' &&
    decoded.issued_at_ms < nonPersistentAccessInvalidBeforeMs
  ) {
    throw new jwt.TokenExpiredError('jwt expired', new Date(nonPersistentAccessInvalidBeforeMs));
  }

  return decoded;
}

export async function auditLog(userId, action, ipAddress, userAgent, metadata = {}) {
  try {
    await db.query(
      `INSERT INTO audit_log (user_id, action, ip_address, user_agent, metadata)
       VALUES ($1, $2, $3, $4, $5)`,
      [userId, action, ipAddress, userAgent, JSON.stringify(metadata)]
    );
  } catch (error) {
    logger.error('AUDIT LOG FAILURE:', {
      userId,
      action,
      ipAddress,
      timestamp: new Date().toISOString(),
      error: error.message
    });
  }
}

export async function authenticate(identifier, password) {
  const result = await db.query(
    'SELECT * FROM users WHERE username = $1 AND is_active = true',
    [identifier]
  );

  if (result.rows.length === 0) {
    await bcrypt.compare(password, DUMMY_HASH);
    throw new ValidationError('Invalid credentials');
  }

  const user = result.rows[0];

  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    const remainingMs = new Date(user.locked_until) - Date.now();
    const remainingMin = Math.ceil(remainingMs / 60000);
    throw new ValidationError(
      `Account temporarily locked due to too many failed login attempts. ` +
      `Try again in ${remainingMin} minute${remainingMin !== 1 ? 's' : ''}.`
    );
  }

  const valid = await verifyPassword(password, user.password_hash);
  if (!valid) {
    await db.query(
      `UPDATE users
       SET failed_login_count = failed_login_count + 1,
           locked_until = CASE
             WHEN failed_login_count + 1 >= $2
               THEN NOW() + ($3 || ' minutes')::INTERVAL
             ELSE locked_until
           END
       WHERE id = $1`,
      [user.id, MAX_FAILED_LOGINS, LOCKOUT_DURATION_MINUTES]
    );
    throw new ValidationError('Invalid credentials');
  }

  await db.query(
    'UPDATE users SET last_login = NOW(), failed_login_count = 0, locked_until = NULL WHERE id = $1',
    [user.id]
  );

  delete user.password_hash;

  return user;
}

/** @internal */
export async function revokeAllRefreshTokensOnStartup() {
  nonPersistentAccessInvalidBeforeMs = Date.now();
  const result = await db.query(
    `UPDATE refresh_tokens SET revoked_at = NOW() WHERE revoked_at IS NULL AND remember_me = false`
  );
  return result.rowCount;
}

/** @internal */
export function getNonPersistentAccessInvalidBeforeMs() {
  return nonPersistentAccessInvalidBeforeMs;
}
