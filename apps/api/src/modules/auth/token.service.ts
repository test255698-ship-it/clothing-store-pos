import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Response } from 'express';
import jwt from 'jsonwebtoken';
import type { Env } from '../../config/env.js';
import { RefreshToken } from './refresh-token.model.js';

export const ACCESS_COOKIE = 'access_token';
export const REFRESH_COOKIE = 'refresh_token';

function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

export function signAccessToken(env: Env, userId: string): string {
  return jwt.sign({ sub: userId, type: 'access' }, env.JWT_ACCESS_SECRET, {
    expiresIn: env.ACCESS_TOKEN_TTL_MINUTES * 60,
    algorithm: 'HS256',
  });
}

export function verifyAccessToken(env: Env, token: string): string | null {
  try {
    const payload = jwt.verify(token, env.JWT_ACCESS_SECRET, { algorithms: ['HS256'] });
    if (typeof payload === 'string' || payload.type !== 'access' || !payload.sub) return null;
    return String(payload.sub);
  } catch {
    return null;
  }
}

async function issueRefreshToken(
  env: Env,
  userId: string,
  familyId: string,
  meta: { userAgent: string; ip: string },
): Promise<string> {
  const raw = randomBytes(48).toString('base64url');
  await RefreshToken.create({
    userId,
    tokenHash: hashToken(raw),
    familyId,
    expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000),
    userAgent: meta.userAgent,
    ip: meta.ip,
  });
  return raw;
}

export async function startSession(
  env: Env,
  userId: string,
  meta: { userAgent: string; ip: string },
): Promise<{ accessToken: string; refreshToken: string }> {
  const refreshToken = await issueRefreshToken(env, userId, randomUUID(), meta);
  return { accessToken: signAccessToken(env, userId), refreshToken };
}

/**
 * Rotate a refresh token. Returns null when invalid/expired/revoked.
 * Reusing an already-rotated token revokes the entire family.
 */
export async function rotateSession(
  env: Env,
  rawToken: string,
  meta: { userAgent: string; ip: string },
): Promise<{ userId: string; accessToken: string; refreshToken: string } | null> {
  const existing = await RefreshToken.findOne({ tokenHash: hashToken(rawToken) });
  if (!existing) return null;

  if (existing.revokedAt) {
    // Token reuse after rotation = possible theft. Kill the family.
    await RefreshToken.updateMany(
      { familyId: existing.familyId, revokedAt: null },
      { revokedAt: new Date() },
    );
    return null;
  }
  if (existing.expiresAt.getTime() < Date.now()) return null;

  // Atomic claim: only one concurrent rotation of this token can win.
  const claimed = await RefreshToken.findOneAndUpdate(
    { _id: existing._id, revokedAt: null },
    { revokedAt: new Date() },
    { new: true },
  );
  if (!claimed) {
    // Lost the race = token already rotated by a concurrent request; treat as reuse.
    await RefreshToken.updateMany(
      { familyId: existing.familyId, revokedAt: null },
      { revokedAt: new Date() },
    );
    return null;
  }

  const userId = String(existing.userId);
  const refreshToken = await issueRefreshToken(env, userId, existing.familyId, meta);
  return { userId, accessToken: signAccessToken(env, userId), refreshToken };
}

export async function revokeSession(rawToken: string | undefined): Promise<void> {
  if (!rawToken) return;
  const existing = await RefreshToken.findOne({ tokenHash: hashToken(rawToken) });
  if (existing) {
    await RefreshToken.updateMany(
      { familyId: existing.familyId, revokedAt: null },
      { revokedAt: new Date() },
    );
  }
}

export async function revokeAllUserSessions(userId: string): Promise<void> {
  await RefreshToken.updateMany({ userId, revokedAt: null }, { revokedAt: new Date() });
}

export function setAuthCookies(
  res: Response,
  env: Env,
  tokens: { accessToken: string; refreshToken: string },
): void {
  const secure = env.NODE_ENV === 'production';
  res.cookie(ACCESS_COOKIE, tokens.accessToken, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/api',
    maxAge: env.ACCESS_TOKEN_TTL_MINUTES * 60 * 1000,
  });
  res.cookie(REFRESH_COOKIE, tokens.refreshToken, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/api/v1/auth',
    maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
  });
}

export function clearAuthCookies(res: Response, env?: Env): void {
  const secure = env?.NODE_ENV === 'production';
  res.clearCookie(ACCESS_COOKIE, { path: '/api', httpOnly: true, secure, sameSite: 'lax' });
  res.clearCookie(REFRESH_COOKIE, { path: '/api/v1/auth', httpOnly: true, secure, sameSite: 'lax' });
}
