import { createHash, randomBytes } from 'node:crypto';
import { Router } from 'express';
import QRCode from 'qrcode';
import { z } from 'zod';
import { db } from './db.js';
import { deleteEmailCodeData, requestEmailCode, requireAccount, revokeSession, rotateRefreshToken, verifyEmailCode } from './auth.js';
import { climateStateSchema, parseRecliners, personalProfileSchema, requestEmailCodeSchema, stateSignature, verifyEmailCodeSchema } from './schemas.js';

export const router = Router();

router.get('/healthz', async (_request, response) => {
  try {
    await db.query('SELECT 1');
    response.json({ ok: true });
  } catch {
    response.status(503).json({ ok: false });
  }
});

router.post('/v1/auth/request-otp', async (request, response) => {
  const parsed = requestEmailCodeSchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: 'Enter a valid email address.' });
  try {
    const result = await requestEmailCode(parsed.data.email, parsed.data.purpose, request.ip ?? 'unknown');
    if (result.kind === 'rate-limited') return response.status(429).json({ error: 'Too many code requests. Wait a little and try again.' });
    if (result.kind === 'not-found') return response.status(404).json({ error: 'No account uses this email. Choose Create account instead.' });
    if (result.kind === 'already-exists') return response.status(409).json({ error: 'An account already uses this email. Choose Sign in instead.' });
    return response.set('Cache-Control', 'no-store').json({ ok: true, message: 'A sign-in code has been sent to your email.' });
  } catch {
    return response.status(503).json({ error: 'Could not send a sign-in code. Try again shortly.' });
  }
});

router.post('/v1/auth/verify-otp', async (request, response) => {
  const parsed = verifyEmailCodeSchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: 'Enter the six-digit code sent to your email.' });
  try {
    const result = await verifyEmailCode(
      parsed.data.email,
      parsed.data.purpose,
      parsed.data.code,
      parsed.data.dataConsent,
    );
    if (result.kind === 'invalid') return response.status(401).json({ error: 'That code is invalid, expired, or cannot sign in to this account.' });
    if (result.kind === 'already-exists') return response.status(409).json({ error: 'An account already uses this email. Choose Sign in instead.' });
    if (result.kind === 'consent-required') return response.status(400).json({ error: 'Accept the account data notice before creating an account.' });
    return response.set('Cache-Control', 'no-store').json(result.tokens);
  } catch {
    return response.status(503).json({ error: 'Could not sign in. Check the service connection and try again.' });
  }
});

router.post('/v1/auth/refresh', async (request, response) => {
  const parsed = z.object({ refreshToken: z.string().min(40).max(100) }).safeParse(request.body);
  if (!parsed.success) return response.status(401).json({ error: 'Sign in again to continue.' });
  try {
    const tokens = await rotateRefreshToken(parsed.data.refreshToken);
    if (!tokens) return response.status(401).json({ error: 'Your session expired. Sign in again.' });
    return response.set('Cache-Control', 'no-store').json(tokens);
  } catch {
    return response.status(503).json({ error: 'Could not refresh your session. Check the service connection.' });
  }
});

router.post('/v1/auth/logout', requireAccount, async (request, response) => {
  try {
    await revokeSession(request.account!.sessionId);
    return response.set('Cache-Control', 'no-store').json({ ok: true });
  } catch {
    return response.status(503).json({ error: 'Could not sign out from the server. Try again.' });
  }
});

router.delete('/v1/me', requireAccount, async (request, response) => {
  const client = await db.connect();
  try {
    await deleteEmailCodeData(request.account!.email);
    await client.query('BEGIN');
    await client.query(`DELETE FROM recliner_share_invites WHERE owner_user_id = $1`, [request.account!.userId]);
    await client.query(`DELETE FROM app_users WHERE user_id = $1`, [request.account!.userId]);
    await client.query('COMMIT');
    return response.set('Cache-Control', 'no-store').json({ ok: true });
  } catch {
    await client.query('ROLLBACK').catch(() => {});
    return response.status(503).json({ error: 'Could not delete this account. Try again.' });
  } finally { client.release(); }
});

router.get('/v1/me/data', requireAccount, async (request, response) => {
  try {
    const [profile, recliners] = await Promise.all([
      db.query<{ profile: unknown }>(`SELECT profile FROM personal_health_profiles WHERE user_id = $1`, [request.account!.userId]),
      db.query<{ recliner: unknown }>(`SELECT recliner FROM user_recliners WHERE user_id = $1 ORDER BY created_at`, [request.account!.userId]),
    ]);
    return response.set('Cache-Control', 'no-store').json({
      personalProfile: profile.rows[0]?.profile ?? null,
      recliners: recliners.rows.map(row => row.recliner),
    });
  } catch {
    return response.status(503).json({ error: 'Could not load account data.' });
  }
});

router.get('/v1/me/export', requireAccount, async (request, response) => {
  const userId = request.account!.userId;
  try {
    const [account, profile, recliners, healthLatest, healthEvents] = await Promise.all([
      db.query<{ email: string; data_consent_version: string; data_consent_at: Date; created_at: Date }>(
        `SELECT email, data_consent_version, data_consent_at, created_at FROM app_users WHERE user_id = $1`, [userId]),
      db.query<{ profile: unknown; updated_at: Date }>(
        `SELECT profile, updated_at FROM personal_health_profiles WHERE user_id = $1`, [userId]),
      db.query<{ recliner: unknown; created_at: Date; updated_at: Date }>(
        `SELECT recliner, created_at, updated_at FROM user_recliners WHERE user_id = $1 ORDER BY created_at`, [userId]),
      db.query(
        `SELECT device_id, state, observed_at FROM device_health_latest WHERE reported_by = $1 ORDER BY observed_at DESC`, [userId]),
      db.query(
        `SELECT device_id, state, observed_at FROM device_health_events WHERE reported_by = $1 ORDER BY observed_at DESC LIMIT 10000`, [userId]),
    ]);
    return response.set('Cache-Control', 'no-store').json({
      exportedAt: new Date().toISOString(),
      account: account.rows[0] ?? null,
      personalProfile: profile.rows[0] ?? null,
      recliners: recliners.rows,
      deviceHealth: { latest: healthLatest.rows, events: healthEvents.rows },
    });
  } catch {
    return response.status(503).json({ error: 'Could not export account data.' });
  }
});

router.put('/v1/me/data', requireAccount, async (request, response) => {
  const body = request.body as { personalProfile?: unknown; recliners?: unknown } | null;
  if (!body || !('personalProfile' in body) || !('recliners' in body)) return response.status(400).json({ error: 'Invalid account data.' });
  const profile = body.personalProfile === null ? null : personalProfileSchema.safeParse(body.personalProfile);
  const recliners = parseRecliners(body.recliners);
  if ((profile !== null && !profile.success) || !recliners) return response.status(400).json({ error: 'The profile or recliner data is invalid.' });
  const normalizedProfile = profile === null ? null : profile.data;
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    if (normalizedProfile) {
      await client.query(
        `INSERT INTO personal_health_profiles (user_id, profile, updated_at) VALUES ($1, $2::jsonb, now())
         ON CONFLICT (user_id) DO UPDATE SET profile = EXCLUDED.profile, updated_at = now()`,
        [request.account!.userId, JSON.stringify(normalizedProfile)],
      );
    } else {
      await client.query(`DELETE FROM personal_health_profiles WHERE user_id = $1`, [request.account!.userId]);
    }
    for (const recliner of recliners) {
      await client.query(
        `INSERT INTO user_recliners (user_id, device_id, recliner) VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (user_id, device_id) DO UPDATE SET recliner = EXCLUDED.recliner, updated_at = now()`,
        [request.account!.userId, recliner.id, JSON.stringify(recliner)],
      );
    }
    await client.query('COMMIT');
    return response.set('Cache-Control', 'no-store').json({ ok: true, reclinerCount: recliners.length });
  } catch {
    await client.query('ROLLBACK').catch(() => {});
    return response.status(503).json({ error: 'Could not save account data.' });
  } finally { client.release(); }
});

router.delete('/v1/me/recliners/:deviceId', requireAccount, async (request, response) => {
  const deviceId = request.params.deviceId;
  try {
    await db.query(`DELETE FROM user_recliners WHERE user_id = $1 AND device_id = $2`, [request.account!.userId, deviceId]);
    return response.set('Cache-Control', 'no-store').json({ ok: true });
  } catch {
    return response.status(503).json({ error: 'Could not remove this recliner from your account.' });
  }
});

router.post('/v1/device-health', requireAccount, async (request, response) => {
  const parsed = z.object({ deviceId: z.string().trim().min(1).max(64), state: climateStateSchema }).safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: 'The controller status is invalid.' });
  try {
    const belongs = await db.query(`SELECT 1 FROM user_recliners WHERE user_id = $1 AND device_id = $2`, [request.account!.userId, parsed.data.deviceId]);
    if (!belongs.rowCount) return response.status(403).json({ error: 'This recliner is not saved to your account.' });
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [parsed.data.deviceId]);
      const previous = await client.query<{ event_signature: string; last_event_at: Date }>(
        `SELECT event_signature, last_event_at FROM device_health_latest WHERE device_id = $1 FOR UPDATE`,
        [parsed.data.deviceId],
      );
      const signature = stateSignature(parsed.data.state);
      const prior = previous.rows[0];
      const eventRecorded = !prior || prior.event_signature !== signature || Date.now() - new Date(prior.last_event_at).getTime() >= 60_000;
      await client.query(
        `INSERT INTO device_health_latest (device_id, reported_by, state, event_signature, observed_at, last_event_at)
         VALUES ($1, $2, $3::jsonb, $4, now(), now())
         ON CONFLICT (device_id) DO UPDATE SET reported_by = EXCLUDED.reported_by, state = EXCLUDED.state,
           observed_at = now(),
           event_signature = CASE WHEN $5 THEN EXCLUDED.event_signature ELSE device_health_latest.event_signature END,
           last_event_at = CASE WHEN $5 THEN now() ELSE device_health_latest.last_event_at END`,
        [parsed.data.deviceId, request.account!.userId, JSON.stringify(parsed.data.state), signature, eventRecorded],
      );
      if (eventRecorded) await client.query(
        `INSERT INTO device_health_events (device_id, reported_by, state) VALUES ($1, $2, $3::jsonb)`,
        [parsed.data.deviceId, request.account!.userId, JSON.stringify(parsed.data.state)],
      );
      await client.query('COMMIT');
      return response.set('Cache-Control', 'no-store').json({ ok: true, eventRecorded });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
  } catch {
    return response.status(503).json({ error: 'Could not record device health.' });
  }
});

router.get('/v1/device-health/:deviceId', requireAccount, async (request, response) => {
  const deviceId = request.params.deviceId;
  try {
    const belongs = await db.query(`SELECT 1 FROM user_recliners WHERE user_id = $1 AND device_id = $2`, [request.account!.userId, deviceId]);
    if (!belongs.rowCount) return response.status(403).json({ error: 'This recliner is not saved to your account.' });
    const [latest, events] = await Promise.all([
      db.query(`SELECT state, observed_at FROM device_health_latest WHERE device_id = $1`, [deviceId]),
      db.query(`SELECT state, observed_at FROM device_health_events WHERE device_id = $1 ORDER BY observed_at DESC LIMIT 100`, [deviceId]),
    ]);
    return response.set('Cache-Control', 'no-store').json({ latest: latest.rows[0] ?? null, events: events.rows });
  } catch {
    return response.status(503).json({ error: 'Could not load device health.' });
  }
});

const SHARE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SHARE_CODE = /^[A-HJ-NP-Z2-9]{12}$/;
const SHARE_TTL_DAYS = 7;
const createShareCode = () => Array.from(randomBytes(12), value => SHARE_ALPHABET[value & 31]).join('');
const hashShareCode = (code: string) => createHash('sha256').update(code).digest('hex');

router.post('/v1/shares', requireAccount, async (request, response) => {
  const parsed = z.object({ recliners: z.array(z.unknown()).min(1).max(100) }).safeParse(request.body);
  const recliners = parsed.success ? parseRecliners(parsed.data.recliners) : undefined;
  if (!recliners) return response.status(400).json({ error: 'Choose valid saved recliners to share.' });
  const owned = await db.query<{ device_id: string }>(
    `SELECT device_id FROM user_recliners WHERE user_id = $1 AND device_id = ANY($2::text[])`,
    [request.account!.userId, recliners.map(item => item.id)],
  );
  if (owned.rowCount !== recliners.length) return response.status(403).json({ error: 'Only recliners saved to your account can be shared.' });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const code = createShareCode();
    const expiresAt = new Date(Date.now() + SHARE_TTL_DAYS * 24 * 60 * 60 * 1000);
    try {
      await db.query(`DELETE FROM recliner_share_invites WHERE expires_at < now() - interval '1 day'`);
      await db.query(
        `INSERT INTO recliner_share_invites (code_hash, recliners, owner_user_id, expires_at)
         VALUES ($1, $2::jsonb, $3, $4)`,
        [hashShareCode(code), JSON.stringify(recliners), request.account!.userId, expiresAt],
      );
      const qrText = `duroflex-share:${code}`;
      const qrDataUrl = await QRCode.toDataURL(qrText, { width: 420, margin: 2, errorCorrectionLevel: 'M', color: { dark: '#292929', light: '#FFFFFF' } });
      return response.status(201).set('Cache-Control', 'no-store').json({ code, qrText, qrDataUrl, profileCount: recliners.length, expiresAt });
    } catch (error) {
      if ((error as { code?: string }).code === '23505' && attempt < 2) continue;
      return response.status(503).json({ error: 'Could not create the invite. Try again.' });
    }
  }
  return response.status(503).json({ error: 'Could not create the invite. Try again.' });
});

router.post('/v1/shares/claim', requireAccount, async (request, response) => {
  const parsed = z.object({ code: z.string().min(12).max(20), claimId: z.string().regex(/^[A-Za-z0-9_-]{24,80}$/) }).safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: 'Enter the invite code shared with you.' });
  const code = parsed.data.code.toUpperCase().replace(/[\s-]/g, '');
  if (!SHARE_CODE.test(code)) return response.status(400).json({ error: 'Enter the 12-character invite code shared with you.' });
  try {
    const claimed = await db.query<{ recliners: unknown }>(
      `UPDATE recliner_share_invites
       SET claim_id_hash = COALESCE(claim_id_hash, $2), claimed_at = COALESCE(claimed_at, now()),
           claimed_by_user_id = COALESCE(claimed_by_user_id, $3)
       WHERE code_hash = $1 AND expires_at > now()
         AND (claim_id_hash IS NULL OR claim_id_hash = $2)
         AND (claimed_by_user_id IS NULL OR claimed_by_user_id = $3)
       RETURNING recliners`,
      [hashShareCode(code), createHash('sha256').update(parsed.data.claimId).digest('hex'), request.account!.userId],
    );
    if (!claimed.rows[0]) return response.status(410).set('Cache-Control', 'no-store').json({ error: 'This invite is invalid, expired, or has already been used.' });
    return response.set('Cache-Control', 'no-store').json({ recliners: claimed.rows[0].recliners });
  } catch {
    return response.status(503).json({ error: 'Could not claim the invite. Check your connection and try again.' });
  }
});
