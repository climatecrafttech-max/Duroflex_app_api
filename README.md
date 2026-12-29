# Duroflex App Backend

Standalone API service for Duroflex Recliner app accounts and customer data.
This service has its own Node project, PostgreSQL database, port, and secrets.
It does not run inside or share the database used by `qr-web`, which remains
the manufacturing QR and device identity workbench.

## Database setup

The API uses PostgreSQL through `DATABASE_URL`. For deployment, Neon is
supported with the existing `pg` driver. In the Neon Console, open **Connect**,
select the intended branch, database, and role, and keep **Connection pooling**
enabled. Put the copied pooled connection string in the backend host's secret
manager as `DATABASE_URL`. The hostname should include `-pooler`, and keep the
Neon-provided `sslmode` and `channel_binding` query parameters. Do not put this
credential in the mobile app or commit it to source control.

Neon requires TLS. Current `node-postgres` versions honor the TLS and channel
binding options in Neon's connection string, so the backend does not add a
separate `ssl` option. The API initializes its tables and indexes at startup.
Use a separate Neon branch for development or preview environments when you
want those environments isolated from production data.

## Run locally

```sh
cp .env.example .env.local
```

Replace `APP_AUTH_SECRET` with a random value of at least 32 characters. For
example, generate one with `openssl rand -base64 48`. Then start this service's
own database and API:

```sh
docker compose up -d postgres
npm install
npm run dev
```

The checked-in example uses a local Postgres container, so development does not
need Neon credentials. To run locally against Neon instead, replace only the
backend's `DATABASE_URL` in `backend/.env.local` with the pooled URL described
above in this service's `.env.local`. Keep the local container as an optional
isolated development database.

The API listens on port 3001 and initializes its schema on startup. For the
Android app over USB, `../app/.env.local` should contain
`EXPO_PUBLIC_API_URL=http://127.0.0.1:3001`; `npm run android` forwards port
3001 to the phone. Use an HTTPS origin for any deployed app build.

Email codes are sent through Gmail SMTP. In `backend/.env.local` and the
backend deployment's secret settings, set `SMTP_HOST=smtp.gmail.com`,
`SMTP_PORT=465`, `SMTP_SECURE=true`, `SMTP_USER` to the Gmail address, and
`SMTP_APP_PASSWORD` to a Google App Password. Set `AUTH_EMAIL_FROM` to that
same Gmail address (optionally formatted as `Duroflex <address@gmail.com>`).
Use a Google App Password rather than your regular Google password; Google
requires 2-Step Verification to create one. Port 587 can also be used with
`SMTP_SECURE=false` for STARTTLS. Never put SMTP credentials in the mobile app
or commit them to source control. The API stores only keyed hashes of codes,
limits each code to five attempts, expires codes after ten minutes, and
rate-limits requests by email and source IP.
On Vercel, the API automatically trusts one proxy hop for forwarded client IPs.
For a self-hosted deployment behind one reverse proxy, set `TRUST_PROXY=true`.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/v1/auth/request-otp` | Send a one-time code for sign-in or account creation |
| `POST` | `/v1/auth/verify-otp` | Verify the code and issue account tokens |
| `POST` | `/v1/auth/refresh` | Rotate a refresh token and issue a short access token |
| `POST` | `/v1/auth/logout` | Revoke the active session |
| `DELETE` | `/v1/me` | Delete account and linked records |
| `GET`, `PUT` | `/v1/me/data` | Read or sync personal profile and saved recliners |
| `GET` | `/v1/me/export` | Export account, profile, recliner and device-health data as JSON |
| `DELETE` | `/v1/me/recliners/:deviceId` | Remove a recliner from the account |
| `POST` | `/v1/device-health` | Save an authorized recliner controller status snapshot |
| `GET` | `/v1/device-health/:deviceId` | Read latest status and up to 100 recorded state events |
| `POST` | `/v1/shares` | Create a one-time, seven-day invite for owned recliners |
| `POST` | `/v1/shares/claim` | Claim an invite once and receive its recliner profiles |
| `GET` | `/privacy` | Public privacy policy for the app and Play listing |
| `GET` | `/account-deletion` | Public account deletion instructions for users without the app |

Authenticated routes require `Authorization: Bearer <accessToken>`.
Sign-in and account creation use a six-digit email code. New accounts still
require the app's data notice consent before verification. Access tokens
expire after 15 minutes; refresh tokens are stored as keyed hashes and rotate
on refresh. Codes expire after ten minutes and are limited to five attempts.
The schema migration removes the old password hash column and password-attempt
table. Existing signed-in sessions continue until revoked or expired; users
on older app builds must update because password endpoints are removed.

## Stored data boundaries

- `app_users` and `app_sessions`: account identity and authentication only.
- `personal_health_profiles`: name, gender, optional age, height, weight and
  comfort concern areas collected by the app.
- `user_recliners`: each account's saved QR/BLE profile, display name and room.
- `device_health_latest` and `device_health_events`: controller status only,
  kept separate from personal health. This uses the fields already reported by
  the 14-byte BLE protocol. The app reports on connection, meaningful state
  changes and a one-minute heartbeat while connected; the hardware does not
  connect directly to this API.
- `recliner_share_invites`: hashed one-time codes and the selected recliner
  profiles. A code can be claimed by one signed-in account and expires in seven
  days. Retries from the same account and phone are idempotent.

Deleting an account removes its personal profile, saved recliners, sessions,
and status reports from this database. Household invite profiles created by
that account are also removed.

The app's registration notice uses consent version `account-data-v2`. The
account export endpoint is authenticated, returns `Cache-Control: no-store`,
and includes the account record, separate personal profile record, saved
recliners, and up to 10,000 health events reported by that account.

## Current account limitations

Email OTP requires configured Gmail SMTP credentials in the deployment secrets.
Deploy behind HTTPS and a persistent rate limiter before public rollout; the built-in request
limiter uses process memory. Store `APP_AUTH_SECRET` and database credentials
in the deployment secret manager, never in the app bundle.

The mobile onboarding accepts ages 0–120, but does not implement verifiable
parent/guardian consent for users under 18. Do not claim child-consent
compliance until an age and guardian-consent verification flow is selected and
implemented. The published temporary privacy/grievance contact is
`climatecrafttech@gmail.com` and should be replaced when the permanent contact
is available.
