/*
 * Classifarr - AI-powered media classification for the *arr ecosystem
 * Copyright (C) 2024-2026 Classifarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
import { verifyToken } from '../services/auth.mjs';
import {
  LOCAL_AI_POLICY_SWEEP_TOKEN_AUDIENCE,
  LOCAL_AI_POLICY_SWEEP_TOKEN_USE,
} from '../services/localAiPolicySweepAccess.mjs';

function requestPath(req) {
  // Router-level middleware sees req.path relative to its mount point. Scope
  // grants are expressed as public API paths, so prefer the original request
  // URL whenever Express provides it.
  const rawPath = typeof req.originalUrl === 'string' && req.originalUrl
    ? req.originalUrl.split(/[?#]/, 1)[0]
    : typeof req.url === 'string' && req.url
      ? req.url.split(/[?#]/, 1)[0]
      : typeof req.path === 'string'
        ? req.path
        : '';
  return rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
}

function matchesSweepRoute(path, route) {
  if (route.match === 'exact') {
    return path === route.path;
  }

  if (route.match === 'prefix') {
    return path === route.path || path.startsWith(`${route.path}/`);
  }

  if (route.match === 'template' && route.path === '/api/queue/tasks/:id/decision-witness') {
    return /^\/api\/queue\/tasks\/[1-9]\d*\/decision-witness$/.test(path);
  }

  return false;
}

/** @public */
export function isAllowedSweepRoute(req, allowedRoutes) {
  if (!Array.isArray(allowedRoutes) || allowedRoutes.length === 0) {
    return false;
  }

  const method = typeof req.method === 'string' ? req.method.toUpperCase() : '';
  const path = requestPath(req);
  return allowedRoutes.some((route) => route && typeof route === 'object' &&
    route.method === method && typeof route.path === 'string' &&
    matchesSweepRoute(path, route));
}

/** @public */
export function extractToken(req) {
  const authHeader = req.headers['authorization'];
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.split(' ')[1];
  }

  if (req.cookies && req.cookies.access_token) {
    return req.cookies.access_token;
  }

  return null;
}

export async function authenticateToken(req, res, next) {
  return authenticateWith(verifyToken, req, res, next);
}

/**
 * The same check with another verifier, e.g. upgrade maintenance's, which uses a signing
 * secret it read earlier while a backup restore holds the database's tables.
 */
export function createTokenAuthenticator(verify) {
  return (req, res, next) => authenticateWith(verify, req, res, next);
}

async function authenticateWith(verify, req, res, next) {
  try {
    const token = extractToken(req);

    if (!token) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const user = await verify(token);

    if (user?.token_use === LOCAL_AI_POLICY_SWEEP_TOKEN_USE) {
      if (user.aud !== LOCAL_AI_POLICY_SWEEP_TOKEN_AUDIENCE) {
        return res.status(403).json({ error: 'Invalid or expired token' });
      }

      if (!isAllowedSweepRoute(req, user.allowed_api_routes)) {
        return res.status(403).json({ error: 'Scoped token cannot access this endpoint' });
      }
    }

    req.user = user;
    next();
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Token expired' });
    }
    return res.status(403).json({ error: 'Invalid or expired token' });
  }
}

export function requireAdmin(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}
