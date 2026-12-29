import { Pool } from 'pg';

export const db = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
});

let schemaPromise: Promise<void> | undefined;

export function ensureSchema() {
  if (!schemaPromise) {
    schemaPromise = db.query(`
      CREATE TABLE IF NOT EXISTS app_users (
        user_id uuid PRIMARY KEY,
        email text NOT NULL UNIQUE,
        data_consent_version text NOT NULL,
        data_consent_at timestamptz NOT NULL DEFAULT now(),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        disabled_at timestamptz
      );
      ALTER TABLE app_users DROP COLUMN IF EXISTS password_hash;
      CREATE TABLE IF NOT EXISTS app_sessions (
        session_id uuid PRIMARY KEY,
        user_id uuid NOT NULL REFERENCES app_users(user_id) ON DELETE CASCADE,
        refresh_token_hash char(64) NOT NULL UNIQUE,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL,
        revoked_at timestamptz
      );
      CREATE INDEX IF NOT EXISTS app_sessions_user_idx ON app_sessions (user_id);
      CREATE TABLE IF NOT EXISTS app_email_codes (
        email_hash char(64) NOT NULL,
        purpose text NOT NULL CHECK (purpose IN ('login', 'register')),
        code_hash char(64) NOT NULL,
        attempts integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL,
        consumed_at timestamptz
      );
      CREATE INDEX IF NOT EXISTS app_email_codes_lookup_idx
        ON app_email_codes (email_hash, purpose, created_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS app_email_codes_one_active_idx
        ON app_email_codes (email_hash, purpose) WHERE consumed_at IS NULL;
      CREATE TABLE IF NOT EXISTS app_auth_code_requests (
        email_hash char(64) NOT NULL,
        ip_hash char(64) NOT NULL,
        requested_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS app_auth_code_requests_email_idx
        ON app_auth_code_requests (email_hash, requested_at DESC);
      CREATE INDEX IF NOT EXISTS app_auth_code_requests_ip_idx
        ON app_auth_code_requests (ip_hash, requested_at DESC);
      DROP TABLE IF EXISTS app_auth_attempts;
      CREATE TABLE IF NOT EXISTS personal_health_profiles (
        user_id uuid PRIMARY KEY REFERENCES app_users(user_id) ON DELETE CASCADE,
        profile jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS user_recliners (
        user_id uuid NOT NULL REFERENCES app_users(user_id) ON DELETE CASCADE,
        device_id text NOT NULL,
        recliner jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, device_id)
      );
      CREATE INDEX IF NOT EXISTS user_recliners_device_idx ON user_recliners (device_id);
      CREATE TABLE IF NOT EXISTS device_health_latest (
        device_id text PRIMARY KEY,
        reported_by uuid NOT NULL REFERENCES app_users(user_id) ON DELETE CASCADE,
        state jsonb NOT NULL,
        event_signature text NOT NULL,
        observed_at timestamptz NOT NULL DEFAULT now(),
        last_event_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS device_health_events (
        event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        device_id text NOT NULL,
        reported_by uuid NOT NULL REFERENCES app_users(user_id) ON DELETE CASCADE,
        state jsonb NOT NULL,
        observed_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS device_health_history_idx
        ON device_health_events (device_id, observed_at DESC);
      CREATE TABLE IF NOT EXISTS recliner_share_invites (
        code_hash char(64) PRIMARY KEY,
        recliners jsonb NOT NULL,
        owner_user_id uuid REFERENCES app_users(user_id) ON DELETE SET NULL,
        claimed_by_user_id uuid REFERENCES app_users(user_id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL,
        claim_id_hash char(64),
        claimed_at timestamptz,
        CHECK (expires_at > created_at)
      );
      CREATE INDEX IF NOT EXISTS recliner_share_invites_expires_idx
        ON recliner_share_invites (expires_at);
    `).then(() => undefined).catch(error => {
      schemaPromise = undefined;
      throw error;
    });
  }
  return schemaPromise;
}
