// Вход по email и паролю. Сессия — подписанный JWT в httpOnly-cookie на 30 дней.
import { Router, Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import argon2 from 'argon2';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import prisma from './prisma';
import { env } from './env';

const COOKIE = 'an_session';
const MAX_AGE = 30 * 86_400_000;

export interface AuthedRequest extends Request { user?: { id: string; email: string } }

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const token = req.cookies?.[COOKIE];
  if (!token) { res.status(401).json({ error: 'Нужно войти' }); return; }
  try {
    const p = jwt.verify(token, env.jwtSecret) as { id: string; email: string };
    req.user = { id: p.id, email: p.email };
    next();
  } catch {
    res.status(401).json({ error: 'Сессия истекла — войдите снова' });
  }
}

// Изменения — только с заголовком X-Requested-With: чужой сайт без CORS его не поставит (вместе с SameSite=Lax — защита от CSRF)
export function csrfGuard(req: Request, res: Response, next: NextFunction): void {
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['x-requested-with'] !== 'fetch') {
    res.status(403).json({ error: 'Запрос отклонён' }); return;
  }
  next();
}

export const authRouter = Router();

authRouter.post('/login', rateLimit({ windowMs: 15 * 60_000, limit: 20, standardHeaders: true, legacyHeaders: false }), async (req, res) => {
  const d = z.object({ email: z.string().min(1), password: z.string().min(1) }).safeParse(req.body);
  if (!d.success) { res.status(400).json({ error: 'Укажите email и пароль' }); return; }
  const user = await prisma.anUser.findUnique({ where: { email: d.data.email.trim().toLowerCase() } });
  if (!user || !(await argon2.verify(user.passwordHash, d.data.password))) { res.status(401).json({ error: 'Неверный email или пароль' }); return; }
  const token = jwt.sign({ id: user.id, email: user.email }, env.jwtSecret, { expiresIn: '30d' });
  res.cookie(COOKIE, token, { httpOnly: true, secure: env.cookieSecure, sameSite: 'lax', maxAge: MAX_AGE, path: '/' });
  res.json({ email: user.email });
});

authRouter.post('/logout', (_req, res) => {
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});

authRouter.get('/me', requireAuth, (req: AuthedRequest, res) => {
  res.json({ email: req.user!.email, shop: env.shopName, version: env.version });
});
