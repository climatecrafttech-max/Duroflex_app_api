import {
  createHmac,
  randomBytes,
  randomUUID,
  scrypt as scryptCallback,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { db } from './db.js';

const ACCESS_SECONDS = 15 * 60;
const REFRESH_DAYS = 30;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_LENGTH = 64;
const DUMMY_SALT = Buffer.alloc(16);
const DUMMY_HASH = `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${DUMMY_SALT.toString('base64url')}$${scryptSync('invalid-account', DUMMY_SALT, SCRYPT_LENGTH, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: 64 * 1024 * 1024 }).toString('base64url')}`;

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

function derive(password: string, salt: Buffer, length: number, n: number, r: number, p: number) {
  return new Promise<Buffer>((resolve, reject) => {
    scryptCallback(password, salt, length, { N: n, r, p, maxmem: 64 * 1024 * 1024 }, (error, value) => {
      if (error) reject(error);
      else resolve(value as Buffer);
    });
  });
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const value = await derive(password, salt, SCRYPT_LENGTH, SCRYPT_N, SCRYPT_R, SCRYPT_P);
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64url')}$${value.toString('base64url')}`;
}

async function passwordMatches(password: string, encoded = DUMMY_HASH) {
  const [algorithm, n, r, p, saltText, valueText] = encoded.split('$');
  if (algorithm !== 'scrypt' || !n || !r || !p || !saltText || !valueText) return false;
  try {
    const expected = Buffer.from(valueText, 'base64url');
    const actual = await derive(password, Buffer.from(saltText, 'base64url'), expected.length, Number(n), Number(r), Number(p));
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

type AccountRow = { user_id: string; email: string; password_hash: string };
export type IssuedTokens = { accessToken: string; accessExpiresAt: string; refreshToken: string; user: { id: string; email: string } };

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
     VALUES ($1, $2, $3, now() + interval '30 days')`,
    [sessionId, userId, tokenHash(refreshToken)],
  );
  return { ...createAccessToken(userId, sessionId), refreshToken, user: { id: userId, email } } satisfies IssuedTokens;
}

export async function registerAccount(email: string, password: string, consentVersion: string) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const userId = randomUUID();
    const passwordHash = await hashPassword(password);
    await client.query(
      `INSERT INTO app_users (user_id, email, password_hash, data_consent_version)
       VALUES ($1, $2, $3, $4)`,
      [userId, email, passwordHash, consentVersion],
    );
    const tokens = await issueTokens(userId, email, client);
    await client.query('COMMIT');
    return tokens;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function loginAccount(email: string, password: string) {
  const emailHash = createHmac('sha256', secret()).update(email).digest('hex');
  await db.query(`DELETE FROM app_auth_attempts WHERE attempted_at < now() - interval '1 day'`);
  const attempts = await db.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM app_auth_attempts WHERE email_hash = $1 AND attempted_at > now() - interval '15 minutes'`,
    [emailHash],
  );
  if (Number(attempts.rows[0]?.count ?? 0) >= 10) return { kind: 'rate-limited' as const };

  const result = await db.query<AccountRow>(
    `SELECT user_id, email, password_hash FROM app_users WHERE email = $1 AND disabled_at IS NULL`,
    [email],
  );
  const account = result.rows[0];
  const matches = await passwordMatches(password, account?.password_hash ?? DUMMY_HASH);
  if (!account || !matches) {
    await db.query(`INSERT INTO app_auth_attempts (email_hash) VALUES ($1)`, [emailHash]);
    return { kind: 'invalid' as const };
  }
  await db.query(`DELETE FROM app_auth_attempts WHERE email_hash = $1`, [emailHash]);
  const client = await db.connect();
  try { return { kind: 'ok' as const, tokens: await issueTokens(account.user_id, account.email, client) }; }
  finally { client.release(); }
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
