import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { installGoogleCreditRoutes } from './google.js';

const sessionCookie = 'manytool_credit_session';
const sessionToken = req => /(?:^|;\s*)manytool_credit_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
const hash = value => createHash('sha256').update(String(value)).digest('hex');
const failure = (message, status) => Object.assign(new Error(message), { status });

export class PostgresCreditLoginStore {
  constructor(database) {
    this.database = database;
  }

  async query(sql, values) {
    try {
      return await this.database.query(sql, values);
    } catch (error) {
      const code = /^[A-Z0-9_]{2,80}$/.test(error.code ?? '') ? error.code : error.name;
      console.error('[credits/login] database request failed', code);
      throw failure('로그인 저장소에 연결하지 못했습니다.', 503);
    }
  }

  async rateLimit(key, maximum, duration) {
    const now = Date.now();
    const { rows } = await this.query(
      `INSERT INTO manytool_credits.limits AS limits (key, count, expires) VALUES ($1, 1, $2)
       ON CONFLICT (key) DO UPDATE SET
         count = CASE WHEN limits.expires <= $3 THEN 1 ELSE limits.count + 1 END,
         expires = CASE WHEN limits.expires <= $3 THEN EXCLUDED.expires ELSE limits.expires END
       WHERE limits.expires <= $3 OR limits.count < $4 RETURNING count`,
      [key, now + duration, now, maximum]
    );
    if (!rows.length) throw failure('잠시 후 다시 시도해주세요.', 429);
  }

  async token(email, kind, ttl) {
    const raw = randomBytes(32).toString('hex');
    const now = Date.now();
    await this.query('DELETE FROM manytool_credits.tokens WHERE expires <= $1', [now]);
    await this.query('INSERT INTO manytool_credits.tokens (hash, email, kind, expires) VALUES ($1, $2, $3, $4)', [hash(raw), email, kind, now + ttl]);
    return raw;
  }

  async authenticate(raw, kind = 'session', consume = false) {
    const { rows } = await this.query(consume
      ? 'DELETE FROM manytool_credits.tokens WHERE hash=$1 AND kind=$2 AND expires>$3 RETURNING email'
      : 'SELECT email FROM manytool_credits.tokens WHERE hash=$1 AND kind=$2 AND expires>$3',
    [hash(raw), kind, Date.now()]);
    if (!rows.length) throw failure('로그인이 필요합니다.', 401);
    return rows[0].email;
  }

  async logout(raw) {
    await this.query('DELETE FROM manytool_credits.tokens WHERE hash=$1', [hash(raw)]);
  }

  async balance(email) {
    const { rows } = await this.query('SELECT balance FROM manytool_credits.wallets WHERE email = $1', [email]);
    return rows[0]?.balance ?? 0;
  }
}

export function installPostgresCreditLogin(app, env = process.env) {
  const url = new URL(env.CREDITS_LOGIN_DATABASE_URL);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('Invalid credit login database URL');
  for (const key of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'ssl']) url.searchParams.delete(key);
  const ssl = { rejectUnauthorized: true };
  if (url.hostname.endsWith('.pooler.supabase.com') || /^db\.[a-z0-9]+\.supabase\.co$/.test(url.hostname)) {
    ssl.ca = readFileSync(new URL('./supabase-postgres-ca.crt', import.meta.url));
  }
  const pool = new pg.Pool({ connectionString: url.href, ssl, max: 3, connectionTimeoutMillis: 5000, statement_timeout: 7000 });
  pool.on('error', () => console.error('[credits/login] idle database connection failed'));
  const store = new PostgresCreditLoginStore(pool);
  const origin = new URL(env.PUBLIC_WEB_BASE_URL || 'https://manytool.net').origin;
  const cookie = (value, age) => `${sessionCookie}=${value}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=${age}`;
  installGoogleCreditRoutes(app, { store, env, origin, cookie });
  app.get('/credits/play/catalog', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (req.headers.origin !== origin) return res.status(403).json({ error: '허용되지 않은 요청입니다.' });
    try {
      const email = await store.authenticate(sessionToken(req));
      const balance = await store.balance(email);
      res.json({ enabled: false, recoveryAvailable: false, accountBinding: '', products: [], balance });
    } catch (error) {
      res.status(error.status ?? 503).json({ error: error.status ? error.message : '크레딧 잔액을 조회하지 못했습니다.' });
    }
  });
  app.post('/credits/logout', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (req.headers.origin !== origin) return res.status(403).json({ error: '허용되지 않은 요청입니다.' });
    try {
      const raw = sessionToken(req);
      if (raw) await store.logout(raw);
      res.setHeader('Set-Cookie', cookie('', 0));
      res.json({ ok: true });
    } catch {
      res.status(503).json({ error: '로그아웃을 처리하지 못했습니다.' });
    }
  });
}
