import {
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import nodemailer from 'nodemailer';
import { db } from './db.js';

const ACCESS_SECONDS = 15 * 60;
const REFRESH_DAYS = 30;
const OTP_SECONDS = 10 * 60;
const OTP_MAX_ATTEMPTS = 5;
const OTP_EMAIL_LIMIT = 4;
const OTP_IP_LIMIT = 20;

declare global {
  namespace Express {
    interface Request {
      account?: { userId: string; sessionId: string; email: string };
    }
  }
}

function secret() {
  const value = process.env.APP_AUTH_SECRET;
  if (!value || value.length < 32) throw new Error('APP_AUTH_SECRET must be at least 32 characters.');
  return value;
}

function tokenHash(token: string) {
  return createHmac('sha256', secret()).update(token).digest('hex');
}

export type IssuedTokens = {
  accessToken: string;
  accessExpiresAt: string;
  refreshToken: string;
  user: { id: string; email: string };
};

function createAccessToken(userId: string, sessionId: string) {
  const exp = Math.floor(Date.now() / 1000) + ACCESS_SECONDS;
  const payload = Buffer.from(JSON.stringify({ v: 1, sub: userId, sid: sessionId, exp })).toString('base64url');
  const signature = createHmac('sha256', secret()).update(payload).digest('base64url');
  return { accessToken: `cc1.${payload}.${signature}`, accessExpiresAt: new Date(exp * 1000).toISOString() };
}

async function issueTokens(userId: string, email: string, client: { query: typeof db.query }) {
  const sessionId = randomUUID();
  const refreshToken = randomBytes(32).toString('base64url');
  await client.query(
    `INSERT INTO app_sessions (session_id, user_id, refresh_token_hash, expires_at)
     VALUES ($1, $2, $3, now() + interval '${REFRESH_DAYS} days')`,
    [sessionId, userId, tokenHash(refreshToken)],
  );
  return { ...createAccessToken(userId, sessionId), refreshToken, user: { id: userId, email } } satisfies IssuedTokens;
}

export type EmailCodePurpose = 'login' | 'register';

export async function requestEmailCode(email: string, purpose: EmailCodePurpose, ip: string) {
  const emailHash = tokenHash(`email:${email}`);
  const ipHash = tokenHash(`ip:${ip || 'unknown'}`);
  await db.query(`DELETE FROM app_auth_code_requests WHERE requested_at < now() - interval '1 day'`);
  const limits = await db.query<{ email_count: string; ip_count: string }>(
    `SELECT
       count(*) FILTER (WHERE email_hash = $1)::text AS email_count,
       count(*) FILTER (WHERE ip_hash = $2)::text AS ip_count
     FROM app_auth_code_requests WHERE requested_at > now() - interval '15 minutes'`,
    [emailHash, ipHash],
  );
  const counts = limits.rows[0];
  if (Number(counts?.email_count ?? 0) >= OTP_EMAIL_LIMIT || Number(counts?.ip_count ?? 0) >= OTP_IP_LIMIT) {
    return { kind: 'rate-limited' as const };
  }

  await db.query(
    `INSERT INTO app_auth_code_requests (email_hash, ip_hash) VALUES ($1, $2)`,
    [emailHash, ipHash],
  );
  if (purpose === 'login') {
    const existing = await db.query(
      `SELECT 1 FROM app_users WHERE email = $1 AND disabled_at IS NULL`,
      [email],
    );
    if (!existing.rows[0]) return { kind: 'not-found' as const };
  } else {
    const existing = await db.query(`SELECT 1 FROM app_users WHERE email = $1`, [email]);
    if (existing.rows[0]) return { kind: 'already-exists' as const };
  }
  const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`${emailHash}:${purpose}`]);
    await client.query(
      `UPDATE app_email_codes SET consumed_at = now()
       WHERE email_hash = $1 AND purpose = $2 AND consumed_at IS NULL`,
      [emailHash, purpose],
    );
    await client.query(
      `INSERT INTO app_email_codes (email_hash, purpose, code_hash, expires_at)
       VALUES ($1, $2, $3, now() + interval '${OTP_SECONDS} seconds')`,
      [emailHash, purpose, tokenHash(`otp:${email}:${purpose}:${code}`)],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  const host = process.env.SMTP_HOST || 'smtp.gmail.com';
  const port = Number(process.env.SMTP_PORT || 465);
  const secure = (process.env.SMTP_SECURE || 'true').toLowerCase() === 'true';
  const user = process.env.SMTP_USER;
  const password = process.env.SMTP_APP_PASSWORD?.replace(/\s/g, '');
  const from = process.env.AUTH_EMAIL_FROM || user;
  if (!user || !password || !from || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Email code delivery is not configured.');
  }

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass: password },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 10_000,
  });
  try {
    await transporter.sendMail({
      from,
      to: email,
      subject: 'Your Duroflex sign-in code',
      text: `Your Duroflex ${purpose === 'register' ? 'account setup' : 'sign-in'} code is ${code}. It expires in 10 minutes. If you did not request it, you can ignore this email.`,
      html: `<div style="font-family:Arial,sans-serif;color:#242628"><p>Your Duroflex ${purpose === 'register' ? 'account setup' : 'sign-in'} code is:</p><p style="font-size:30px;font-weight:700;letter-spacing:8px">${code}</p><p>This code expires in 10 minutes. If you did not request it, you can ignore this email.</p></div>`,
    });
  } catch (error) {
    const smtpError = error as { code?: string; responseCode?: number };
    console.error('SMTP OTP delivery failed', {
      code: smtpError.code,
      responseCode: smtpError.responseCode,
    });
    throw new Error('Email code delivery failed.');
  } finally {
    transporter.close();
  }
  return { kind: 'sent' as const };
}

async function consumeEmailCode(email: string, purpose: EmailCodePurpose, code: string) {
  const emailHash = tokenHash(`email:${email}`);
  const suppliedHash = tokenHash(`otp:${email}:${purpose}:${code}`);
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query<{ code_hash: string; attempts: number }>(
      `SELECT code_hash, attempts FROM app_email_codes
       WHERE email_hash = $1 AND purpose = $2 AND consumed_at IS NULL AND expires_at > now()
       ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [emailHash, purpose],
    );
    const row = result.rows[0];
    if (!row || row.attempts >= OTP_MAX_ATTEMPTS) {
      await client.query('ROLLBACK');
      return false;
    }
    const expected = Buffer.from(row.code_hash, 'hex');
    const actual = Buffer.from(suppliedHash, 'hex');
    const matches = expected.length === actual.length && timingSafeEqual(expected, actual);
    if (!matches) {
      await client.query(
        `UPDATE app_email_codes SET attempts = attempts + 1 WHERE email_hash = $1 AND purpose = $2 AND consumed_at IS NULL`,
        [emailHash, purpose],
      );
      await client.query('COMMIT');
      return false;
    }
    await client.query(
      `UPDATE app_email_codes SET consumed_at = now() WHERE email_hash = $1 AND purpose = $2 AND consumed_at IS NULL`,
      [emailHash, purpose],
    );
    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function verifyEmailCode(
  email: string,
  purpose: EmailCodePurpose,
  code: string,
  consentVersion?: string,
) {
  if (!(await consumeEmailCode(email, purpose, code))) return { kind: 'invalid' as const };
  if (purpose === 'login') {
    const result = await db.query<{ user_id: string; email: string }>(
      `SELECT user_id, email FROM app_users WHERE email = $1 AND disabled_at IS NULL`,
      [email],
    );
    const user = result.rows[0];
    if (!user) return { kind: 'invalid' as const };
    const client = await db.connect();
    try {
      return { kind: 'ok' as const, tokens: await issueTokens(user.user_id, user.email, client) };
    } finally {
      client.release();
    }
  }

  if (!consentVersion) return { kind: 'consent-required' as const };
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const userId = randomUUID();
    await client.query(
      `INSERT INTO app_users (user_id, email, data_consent_version)
       VALUES ($1, $2, $3)`,
      [userId, email, consentVersion],
    );
    const tokens = await issueTokens(userId, email, client);
    await client.query('COMMIT');
    return { kind: 'ok' as const, tokens };
  } catch (error) {
    await client.query('ROLLBACK');
    if ((error as { code?: string }).code === '23505') return { kind: 'already-exists' as const };
    throw error;
  } finally {
    client.release();
  }
}

export async function deleteEmailCodeData(email: string) {
  const emailHash = tokenHash(`email:${email}`);
  await db.query(`DELETE FROM app_email_codes WHERE email_hash = $1`, [emailHash]);
  await db.query(`DELETE FROM app_auth_code_requests WHERE email_hash = $1`, [emailHash]);
}

export async function rotateRefreshToken(refreshToken: string) {
  const currentHash = tokenHash(refreshToken);
  const nextToken = randomBytes(32).toString('base64url');
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query<{ user_id: string; email: string; session_id: string }>(
      `UPDATE app_sessions s
       SET refresh_token_hash = $2, expires_at = now() + interval '30 days'
       FROM app_users u
       WHERE s.refresh_token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
         AND u.user_id = s.user_id AND u.disabled_at IS NULL
       RETURNING s.user_id, u.email, s.session_id`,
      [currentHash, tokenHash(nextToken)],
    );
    const row = updated.rows[0];
    if (!row) { await client.query('ROLLBACK'); return undefined; }
    await client.query('COMMIT');
    return { ...createAccessToken(row.user_id, row.session_id), refreshToken: nextToken, user: { id: row.user_id, email: row.email } } satisfies IssuedTokens;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

function parseAccessToken(value: string) {
  const [version, encoded, supplied, extra] = value.split('.');
  if (version !== 'cc1' || !encoded || !supplied || extra !== undefined) return undefined;
  const expected = Buffer.from(createHmac('sha256', secret()).update(encoded).digest('base64url'));
  const actual = Buffer.from(supplied);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return undefined;
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as { v?: number; sub?: string; sid?: string; exp?: number };
    if (payload.v !== 1 || !payload.sub || !payload.sid || !payload.exp || payload.exp <= Math.floor(Date.now() / 1000)) return undefined;
    return { userId: payload.sub, sessionId: payload.sid };
  } catch { return undefined; }
}

export async function requireAccount(request: Request, response: Response, next: NextFunction) {
  const match = /^Bearer\s+([^\s]+)$/i.exec(request.header('authorization') ?? '');
  if (!match) return response.status(401).json({ error: 'Sign in to continue.' });
  let payload: ReturnType<typeof parseAccessToken>;
  try { payload = parseAccessToken(match[1]); }
  catch { return response.status(503).json({ error: 'Account authentication is not configured.' }); }
  if (!payload) return response.status(401).json({ error: 'Sign in to continue.' });
  try {
    const result = await db.query<{ email: string }>(
      `SELECT u.email FROM app_sessions s JOIN app_users u ON u.user_id = s.user_id
       WHERE s.session_id = $1 AND s.user_id = $2 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.disabled_at IS NULL`,
      [payload.sessionId, payload.userId],
    );
    if (!result.rows[0]) return response.status(401).json({ error: 'Your session expired. Sign in again.' });
    request.account = { ...payload, email: result.rows[0].email };
    return next();
  } catch {
    return response.status(503).json({ error: 'Could not verify your account session.' });
  }
}

export async function revokeSession(sessionId: string) {
  await db.query(`UPDATE app_sessions SET revoked_at = now() WHERE session_id = $1 AND revoked_at IS NULL`, [sessionId]);
}
