// Вход по логину и паролю. Сессия — подписанный JWT в httpOnly-cookie на 30 дней.
import { Router, Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import argon2 from 'argon2';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import prisma from './prisma';
import { env } from './env';

const COOKIE = 'an_session';
const MAX_AGE = 30 * 86_400_000;

export interface AuthedRequest extends Request { user?: { id: string; login: string } }

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const token = req.cookies?.[COOKIE];
  if (!token) { res.status(401).json({ error: 'Нужно войти' }); return; }
  try {
    const p = jwt.verify(token, env.jwtSecret) as { id: string; login: string };
    req.user = { id: p.id, login: p.login };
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

// За роутером с TLS passthrough адрес клиента не виден — лимит общий на всех: 20 неудачных попыток за 15 минут
authRouter.post('/login', rateLimit({ windowMs: 15 * 60_000, limit: 20, skipSuccessfulRequests: true, standardHeaders: true, legacyHeaders: false, message: { error: 'Слишком много попыток входа — подождите 15 минут' } }), async (req, res) => {
  const d = z.object({ login: z.string().min(1).max(200), password: z.string().min(1).max(200) }).safeParse(req.body);
  if (!d.success) { res.status(400).json({ error: 'Укажите логин и пароль' }); return; }
  const user = await prisma.anUser.findUnique({ where: { login: d.data.login.trim().toLowerCase() } });
  if (!user || !(await argon2.verify(user.passwordHash, d.data.password))) { res.status(401).json({ error: 'Неверный логин или пароль' }); return; }
  const token = jwt.sign({ id: user.id, login: user.login }, env.jwtSecret, { expiresIn: '30d' });
  res.cookie(COOKIE, token, { httpOnly: true, secure: env.cookieSecure, sameSite: 'lax', maxAge: MAX_AGE, path: '/' });
  res.json({ login: user.login });
});

authRouter.post('/logout', (_req, res) => {
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});
