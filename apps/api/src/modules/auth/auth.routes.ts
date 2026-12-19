import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { asyncHandler } from '../../common/async-handler.js';
import { ApiError } from '../../common/errors.js';
import { requireAuth } from '../../common/middleware/auth.js';
import { envFromRequest } from '../../config/env.js';
import { writeAudit } from '../audit/audit.model.js';
import { Branch } from '../branches/branch.model.js';
import { User } from '../users/user.model.js';
import {
  REFRESH_COOKIE,
  clearAuthCookies,
  revokeAllUserSessions,
  revokeSession,
  rotateSession,
  setAuthCookies,
  startSession,
} from './token.service.js';

export const authRouter = Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: { code: 'RATE_LIMITED', message: 'محاولات دخول كثيرة، حاول بعد قليل' } },
});

const loginSchema = z.object({
  username: z.string().trim().min(1, 'اسم المستخدم مطلوب'),
  password: z.string().min(1, 'كلمة المرور مطلوبة'),
});

function sessionMeta(req: { headers: Record<string, unknown>; ip?: string }) {
  return { userAgent: String(req.headers['user-agent'] ?? ''), ip: req.ip ?? '' };
}

async function publicProfile(userId: string) {
  const user = await User.findById(userId).lean();
  if (!user) throw ApiError.unauthorized();
  const branches = user.isSuperAdmin
    ? await Branch.find({ isActive: true }).sort({ isMain: -1, name: 1 }).lean()
    : await Branch.find({ _id: { $in: user.branchIds ?? [] }, isActive: true }).lean();
  return { user, branches };
}

authRouter.post(
  '/login',
  loginLimiter,
  asyncHandler(async (req, res) => {
    const { username, password } = loginSchema.parse(req.body);
    const user = await User.findOne({ username: username.toLowerCase() }).select('+passwordHash');
    // Same error for unknown user / wrong password / inactive: no enumeration.
    const ok = user && user.isActive && (await bcrypt.compare(password, user.passwordHash));
    if (!ok) {
      await writeAudit({
        action: 'auth.login_failed',
        entityType: 'User',
        details: { username: username.toLowerCase() },
        ip: req.ip ?? '',
      });
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'اسم المستخدم أو كلمة المرور غير صحيحة');
    }

    user.lastLoginAt = new Date();
    await user.save();

    const env = envFromRequest(req);
    const tokens = await startSession(env, String(user._id), sessionMeta(req));
    setAuthCookies(res, env, tokens);
    await writeAudit({ userId: String(user._id), action: 'auth.login', entityType: 'User', entityId: String(user._id), ip: req.ip ?? '' });

    res.json({ success: true, data: { mustChangePassword: user.mustChangePassword } });
  }),
);

authRouter.post(
  '/refresh',
  asyncHandler(async (req, res) => {
    const raw = (req.cookies as Record<string, string> | undefined)?.[REFRESH_COOKIE];
    if (!raw) throw ApiError.unauthorized('انتهت الجلسة، سجّل الدخول من جديد');
    const env = envFromRequest(req);
    const rotated = await rotateSession(env, raw, sessionMeta(req));
    if (!rotated) {
      clearAuthCookies(res, env);
      throw ApiError.unauthorized('انتهت الجلسة، سجّل الدخول من جديد');
    }
    const user = await User.findById(rotated.userId).lean();
    if (!user || !user.isActive) {
      await revokeAllUserSessions(rotated.userId);
      clearAuthCookies(res, env);
      throw ApiError.unauthorized('الحساب غير مفعّل');
    }
    setAuthCookies(res, env, rotated);
    res.json({ success: true, data: { refreshed: true } });
  }),
);

authRouter.post(
  '/logout',
  asyncHandler(async (req, res) => {
    const raw = (req.cookies as Record<string, string> | undefined)?.[REFRESH_COOKIE];
    await revokeSession(raw);
    clearAuthCookies(res, envFromRequest(req));
    res.json({ success: true, data: { loggedOut: true } });
  }),
);

authRouter.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { branches } = await publicProfile(req.user!.id);
    res.json({
      success: true,
      data: {
        user: req.user,
        branches: branches.map((b) => ({ id: String(b._id), name: b.name, code: b.code, isMain: b.isMain })),
      },
    });
  }),
);

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8, 'كلمة المرور الجديدة 8 أحرف على الأقل'),
});

authRouter.post(
  '/change-password',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { currentPassword, newPassword } = changePasswordSchema.parse(req.body);
    const user = await User.findById(req.user!.id).select('+passwordHash');
    if (!user) throw ApiError.unauthorized();
    const ok = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!ok) throw new ApiError(401, 'INVALID_CREDENTIALS', 'كلمة المرور الحالية غير صحيحة');

    user.passwordHash = await bcrypt.hash(newPassword, 12);
    user.mustChangePassword = false;
    await user.save();
    // Changing the password kills every other session.
    await revokeAllUserSessions(String(user._id));
    const env = envFromRequest(req);
    const tokens = await startSession(env, String(user._id), sessionMeta(req));
    setAuthCookies(res, env, tokens);
    await writeAudit({ userId: String(user._id), action: 'auth.change_password', entityType: 'User', entityId: String(user._id), ip: req.ip ?? '' });
    res.json({ success: true, data: { changed: true } });
  }),
);
