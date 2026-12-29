import cors from 'cors';
import dotenv from 'dotenv';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import * as helmetModule from 'helmet';
import { analyticsMiddleware } from './analytics.js';
import { accountDeletionPage, privacyPolicyPage } from './publicPages.js';

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH ?? '.env.local' });

const [{ db, ensureSchema }, { router }] = await Promise.all([
  import('./db.js'),
  import('./routes.js'),
]);

const app = express();
// Helmet's default export is callable at runtime, but some NodeNext builds
// resolve its declaration as a module namespace. Narrow the known runtime
// export shape so Vercel and local TypeScript builds agree.
const helmet = helmetModule.default as unknown as () => express.RequestHandler;
const port = Number(process.env.PORT ?? 3001);
const allowedOrigins = new Set(
  (process.env.APP_CORS_ORIGINS ?? '')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean),
);

// Vercel forwards the public client IP in X-Forwarded-For/Forwarded. Trust
// exactly the platform proxy hop there so express-rate-limit can identify
// callers; self-hosted deployments can opt in when they sit behind one proxy.
if (process.env.VERCEL_ENV || process.env.TRUST_PROXY === 'true') {
  app.set('trust proxy', 1);
}
app.disable('x-powered-by');
app.use(helmet());
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) return callback(null, true);
    return callback(new Error('This origin is not allowed.'));
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type'],
}));
app.use(express.json({ limit: '256kb', type: 'application/json' }));
app.use(analyticsMiddleware);
app.get(['/privacy', '/privacy-policy'], (_request, response) => {
  response.set('Cache-Control', 'public, max-age=300').type('html').send(privacyPolicyPage);
});
app.get('/account-deletion', (_request, response) => {
  response.set('Cache-Control', 'public, max-age=300').type('html').send(accountDeletionPage);
});
app.use('/v1/auth', rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many account requests. Try again in 15 minutes.' },
}));
app.use(router);
app.use((_request, response) => response.status(404).json({ error: 'Endpoint not found.' }));
app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
  if (error instanceof SyntaxError) return response.status(400).json({ error: 'Invalid request body.' });
  if (error instanceof Error && error.message === 'This origin is not allowed.') return response.status(403).json({ error: 'This origin is not allowed.' });
  return response.status(500).json({ error: 'The service could not complete this request.' });
});

try {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
  if (!process.env.APP_AUTH_SECRET || process.env.APP_AUTH_SECRET.length < 32) throw new Error('APP_AUTH_SECRET must contain at least 32 characters.');
  await ensureSchema();
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`Duroflex app backend listening on port ${port}`);
  });
  const stop = () => server.close(() => { void db.end().finally(() => process.exit(0)); });
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Backend startup failed.');
  process.exit(1);
}
