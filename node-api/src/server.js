import 'dotenv/config';
import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import { v4 as uuidv4 } from 'uuid';
import sharp from 'sharp';
import { createAiImageLimits } from './commerce/aiImageLimits.js';
import { Webhook } from 'standardwebhooks';
import { db } from './store.js';
import { generateCommerceDetailPage } from './commerce/detailPage.js';
import { generateAiImage, getModeOptions, getProviderOptions, sanitizeUserInput } from './commerce/aiImageGenerator.js';
import { analyzeMealCalories } from './commerce/calorieAnalyzer.js';
import { analyzePersonalColor } from './commerce/personalColorAnalyzer.js';
import { analyzeSaju } from './commerce/sajuAnalyzer.js';
import { analyzePetAudio, parsePetAudioPayload } from './commerce/petTranslator.js';
import { normalizeHeadshotOptions, HEADSHOT_VERSION, HEADSHOT_CHOICES } from './providers/headshotOptions.js';
import { normalizeIdPhotoStyling, GROOMING_MODES } from './providers/idPhotoStyling.js';
import { generateCandidatesWithProvider, getImageProvider, getResolvedImageProvider, isIdPhotoEnabled, isHeadshotEnabled, isExternalAiEnabled, normalizeRequestedProvider, resolveImageProvider } from './providers/providerRouter.js';
import { getNamingDataset } from './naming/repository.js';
import { validateNamingInput, validateRecommendInput } from './naming/validate.js';
import { calculateFiveGrid } from './naming/fiveGrid.js';
import { scoreFiveGrid } from './naming/score.js';
import { recommendNames } from './naming/recommend.js';
import { buildFallback, getMissingStrokeSuggestion } from './naming/fallback.js';
import { buildNameExplanation } from './naming/description.js';
import { PACKS as CREDIT_PACKS } from './credits/pricing.js';
import { installCreditRoutes } from './credits/routes.js';
import { installPlayCreditRoutes } from './credits/play.js';
import {
  NICEPAY_SUCCESS_CODES,
  approveNicepayPayment,
  buildNicepayWindowFields,
  cancelNicepayPayment,
  createNicepayOrderStore,
  getNicepayConfig,
  isAllowedNicepayUrl,
  netCancelNicepayPayment,
  nicepayMoidForOrder,
  renderNicepayPayPage,
  resolveNicepayPriceKrw,
  verifyNicepayAuthSignature,
  verifyNicepayResultSignature
} from './payments/nicepay.js';
import { sendPaymentNotifyEmail } from './payments/notify.js';

const app = express();
const port = Number(process.env.PORT ?? 8787);
const IMAGE_MAX_BYTES = 12 * 1024 * 1024;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: IMAGE_MAX_BYTES } });
const paymentMode = process.env.PAYMENT_MODE ?? 'mock';
const isProduction = process.env.NODE_ENV === 'production';
const polarServer = process.env.POLAR_SERVER === 'sandbox' ? 'https://sandbox-api.polar.sh' : 'https://api.polar.sh';
const polarCheckoutUrl = `${polarServer}/v1/checkouts`;
const resendApiUrl = 'https://api.resend.com/emails';
const ffmpegBinary = (process.env.FFMPEG_PATH ?? 'ffmpeg').trim() || 'ffmpeg';
const VIDEO_MAX_BYTES = Math.floor(1.5 * 1024 * 1024 * 1024);
const PET_ACCESS_LINK_TTL_MS = 20 * 60 * 1000;
const PET_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PET_SESSION_COOKIE = 'manytool_pet_session';
const ffmpegReady = (() => {
  try {
    const result = spawnSync(ffmpegBinary, ['-version'], { stdio: 'ignore' });
    return result.status === 0;
  } catch {
    return false;
  }
})();

const logSecurityEvent = (event, details = {}) => {
  console.warn('[manytool-security]', JSON.stringify({
    event,
    at: new Date().toISOString(),
    paymentMode,
    environment: isProduction ? 'production' : 'non-production',
    ...details
  }));
};

const thisFile = fileURLToPath(import.meta.url);
const thisDir = path.dirname(thisFile);
const rootDir = path.resolve(thisDir, '..', 'node-api-storage');
const aiImageLimits = createAiImageLimits({
  journal: path.join(rootDir, '.ai-image-budget.jsonl'),
  dailyBudgetCents: Number(process.env.AI_IMAGE_DAILY_BUDGET_CENTS ?? 2500),
  callReserveCents: Number(process.env.AI_IMAGE_CALL_RESERVE_CENTS ?? 100)
});
const originalDir = path.join(rootDir, 'originals');
const generatedDir = path.join(rootDir, 'generated');
const reportsDir = path.join(rootDir, 'reports');
const jobSnapshotDir = path.join(reportsDir, 'jobs');
const aiManseryeokJobDir = path.join(reportsDir, 'ai-manseryeok');
const videoDir = path.join(rootDir, 'video');
const videoIncomingDir = path.join(videoDir, 'incoming');
const videoOutputDir = path.join(videoDir, 'output');

await fs.mkdir(originalDir, { recursive: true });
await fs.mkdir(generatedDir, { recursive: true });
await fs.mkdir(jobSnapshotDir, { recursive: true });
await fs.mkdir(aiManseryeokJobDir, { recursive: true });
await fs.mkdir(videoIncomingDir, { recursive: true });
await fs.mkdir(videoOutputDir, { recursive: true });

const AI_MANSERYEOK_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

const largeVideoUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, videoIncomingDir),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase() || '.mkv';
      cb(null, `${Date.now()}-${uuidv4()}${ext}`);
    }
  }),
  limits: { fileSize: VIDEO_MAX_BYTES }
});

const allowedOrigins = new Set([
  'https://manytool.net',
  'http://127.0.0.1:4321',
  'http://localhost:4321'
]);

const corsOptions = {
  origin(origin, callback) {
    // Any localhost port is allowed so every local Astro dev server (4321, 4331~4338, 3001...) can reach the API.
    if (!origin || allowedOrigins.has(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
      callback(null, true);
      return;
    }
    callback(new Error(`CORS blocked for origin: ${origin}`));
  },
  credentials: true,
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type']
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));
app.use(express.json({
  limit: '50mb',
  verify: (req, _res, buffer) => {
    req.rawBody = Buffer.from(buffer);
  }
}));
app.use(express.urlencoded({ extended: false, limit: '64kb' }));
app.use('/files', express.static(rootDir));

// Credit money and login tokens must never live under the public /files mount.
let creditStore = null;
let creditProducts = {};
let playTestImageCredits = null;
if (process.env.CREDITS_ENABLED === 'true' || process.env.CREDITS_DB_PATH) {
  const { CreditStore } = await import('./credits/store.js');
  const filename = path.resolve(process.env.CREDITS_DB_PATH || path.join(thisDir, '..', 'private-credit-data', 'wallets.sqlite'));
  const relativeToPublic = path.relative(rootDir, filename);
  if (!relativeToPublic.startsWith('..') && !path.isAbsolute(relativeToPublic)) throw new Error('CREDITS_DB_PATH must be outside public storage');
  await fs.mkdir(path.dirname(filename), { recursive: true });
  creditStore = new CreditStore(filename);
  for (const order of creditStore.allOrders()) db.orders.set(order.id, order);
  const originalGet = db.orders.get.bind(db.orders);
  const originalSet = db.orders.set.bind(db.orders);
  db.orders.get = id => creditStore.order(id) ?? originalGet(id);
  db.orders.set = (id, value) => {
    if (value.paymentMode === 'credits') creditStore.saveOrder(value);
    return originalSet(id, value);
  };
  // Definitions below are initialized before the server starts accepting requests.
  creditProducts = installCreditRoutes(app, { store: creditStore, orders: db.orders, verifyWebhook: req => verifyPolarWebhook(req) });
  installPlayCreditRoutes(app, { store: creditStore });
  app.use((req, res, next) => {
    const json = res.json.bind(res);
    res.json = body => {
      const id = req.body?.orderId || /^\/order\/([^/]+)\/detail-page$/.exec(req.path)?.[1];
      const isGeneration = ['/generate', '/ai-calorie-calculator/analyze', '/ai-personal-color/analyze', '/ai-manseryeok/analyze', '/name-premium/analyze', '/name-premium/recommend'].includes(req.path) || /^\/order\/[^/]+\/detail-page$/.test(req.path);
      if (req.method === 'POST' && isGeneration && id && req.creditClaimed === id && !req.creditAsync) {
        const order = creditStore.order(id);
        const success = Boolean(order?.detailPageResult) || (res.statusCode < 400 && body?.analysis?.isFood !== false);
        creditStore.finish(id, success);
        if (!success && body && typeof body === 'object') body.creditRestored = true;
      }
      return json(body);
    };
    next();
  });
} else {
  if (process.env.CREDITS_LOGIN_DATABASE_URL) {
    const { installPostgresCreditLogin } = await import('./credits/postgres-login.js');
    playTestImageCredits = installPostgresCreditLogin(app);
  }
  app.get('/credits/config', (_req, res) => res.json({ enabled: false, valueKrw: 1000, packs: CREDIT_PACKS.map(p => ({ ...p, available: false })), tools: {} }));
}

const claimCreditExecution = (req, order) => {
  if (order?.paymentMode !== 'credits') return;
  // A name purchase grants the existing input-locked report/recommendation bundle.
  if (order.productType === 'ai_name_premium' && creditStore.state(order.id) === 'done') return;
  creditStore.claim(order.id);
  req.creditClaimed = order.id;
};

const maybeAudioUpload = (req, res, next) => {
  if (req.is('multipart/form-data')) {
    return upload.single('audio')(req, res, next);
  }
  return next();
};

const getFirstEnv = (...keys) => {
  for (const key of keys) {
    const value = process.env[key];
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return null;
};

const getResendConfig = () => ({
  apiKey: getFirstEnv('RESEND_API_KEY'),
  fromEmail: getFirstEnv('RESEND_FROM_EMAIL')
});

const normalizeEmail = (value) => {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return normalized && normalized.includes('@') ? normalized : '';
};

const getPublicWebBaseUrl = () => getFirstEnv('PUBLIC_WEB_BASE_URL') ?? 'https://manytool.net';
const getPublicApiBaseUrl = () => getFirstEnv('PUBLIC_NODE_API_BASE', 'PUBLIC_API_BASE_URL') ?? 'https://api.manytool.net';

const getPetSessionCookieDomain = () => {
  const configured = getFirstEnv('COOKIE_DOMAIN');
  if (configured) return configured;
  const base = getPublicWebBaseUrl();
  try {
    const hostname = new URL(base).hostname;
    if (hostname === 'manytool.net' || hostname.endsWith('.manytool.net')) return '.manytool.net';
  } catch {
  }
  return null;
};

const parseCookies = (headerValue) => Object.fromEntries(
  String(headerValue ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const index = part.indexOf('=');
      return index >= 0
        ? [part.slice(0, index), decodeURIComponent(part.slice(index + 1))]
        : [part, ''];
    })
);

const buildCookieHeader = (name, value, options = {}) => {
  const segments = [`${name}=${encodeURIComponent(value)}`];
  if (options.maxAge !== undefined) segments.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge))}`);
  if (options.domain) segments.push(`Domain=${options.domain}`);
  segments.push(`Path=${options.path ?? '/'}`);
  if (options.httpOnly !== false) segments.push('HttpOnly');
  if (options.sameSite) segments.push(`SameSite=${options.sameSite}`);
  if (options.secure !== false) segments.push('Secure');
  return segments.join('; ');
};

const PET_DAILY_LIMIT = 5;
const PET_COOLDOWN_MS = 5000;

const getTodayDateKey = () => new Date().toISOString().slice(0, 10);

const seedPetTranslatorTokens = () => {
  if (db.petTranslatorTokens.size > 0) return;

  const raw = getFirstEnv('PET_TRANSLATOR_TOKENS_JSON');
  if (!raw) return;

  try {
    const parsed = JSON.parse(raw);
    const rows = Array.isArray(parsed)
      ? parsed
      : Object.entries(parsed).map(([token, value]) => ({ token, ...(value ?? {}) }));

    for (const row of rows) {
      const token = typeof row?.token === 'string' ? row.token.trim() : '';
      if (!token) continue;
      db.petTranslatorTokens.set(token, {
        token,
        usage_count: Number(row?.usage_count ?? 0),
        last_used_date: typeof row?.last_used_date === 'string' ? row.last_used_date : null,
        expires_at: typeof row?.expires_at === 'string' ? row.expires_at : null,
        last_request_at: typeof row?.last_request_at === 'string' ? row.last_request_at : null
      });
    }
  } catch (error) {
    console.error('Failed to parse PET_TRANSLATOR_TOKENS_JSON', error);
  }
};

const getPetTranslatorTokenState = (token) => {
  seedPetTranslatorTokens();

  const normalized = typeof token === 'string' ? token.trim() : '';
  if (!normalized) {
    const error = new Error('token is required');
    error.statusCode = 400;
    throw error;
  }

  const record = db.petTranslatorTokens.get(normalized);
  if (!record) {
    const error = new Error('invalid token');
    error.statusCode = 401;
    throw error;
  }

  const now = new Date();
  if (record.expires_at && Number.isFinite(Date.parse(record.expires_at)) && Date.parse(record.expires_at) < now.getTime()) {
    const error = new Error('token expired');
    error.statusCode = 403;
    throw error;
  }

  const todayKey = getTodayDateKey();
  const baseRecord = record.last_used_date !== todayKey
    ? { ...record, usage_count: 0, last_used_date: todayKey }
    : { ...record };

  const lastRequestAt = baseRecord.last_request_at ? Date.parse(baseRecord.last_request_at) : NaN;
  if (Number.isFinite(lastRequestAt)) {
    const elapsed = now.getTime() - lastRequestAt;
    if (elapsed < PET_COOLDOWN_MS) {
      const retryAfterMs = PET_COOLDOWN_MS - elapsed;
      const error = new Error('cooldown active');
      error.statusCode = 429;
      error.retryAfterSeconds = Math.ceil(retryAfterMs / 1000);
      throw error;
    }
  }

  if (baseRecord.usage_count >= PET_DAILY_LIMIT) {
    const error = new Error('daily usage exceeded');
    error.statusCode = 429;
    throw error;
  }

  return baseRecord;
};

const commitPetTranslatorUsage = (record) => {
  const next = {
    ...record,
    usage_count: Number(record.usage_count ?? 0) + 1,
    last_used_date: getTodayDateKey(),
    last_request_at: new Date().toISOString()
  };

  db.petTranslatorTokens.set(next.token, next);
  return next;
};

const getPolarProductMap = () => ({
  base: getFirstEnv('POLAR_PRODUCT_BASE', 'POLAR_PRODUCT_ID'),
  calorie: getFirstEnv('POLAR_PRODUCT_CALORIE'),
  donation: getFirstEnv('POLAR_PRODUCT_DONATION'),
  ai_pet_translator: getFirstEnv('POLAR_PRODUCT_AI_PET_TRANSLATOR'),
  ai_personal_color: getFirstEnv('POLAR_PRODUCT_AI_PERSONAL_COLOR'),
  ai_manseryeok: getFirstEnv('POLAR_PRODUCT_AI_MANSERYEOK'),
  ai_name_premium: getFirstEnv('POLAR_PRODUCT_AI_NAME_PREMIUM'),
  video_mkv_mp4: getFirstEnv('POLAR_PRODUCT_VIDEO_MKV_MP4'),
  add2: getFirstEnv('POLAR_PRODUCT_ADD2'),
  add3: getFirstEnv('POLAR_PRODUCT_ADD3'),
  add7: getFirstEnv('POLAR_PRODUCT_ADD7'),
  passport_addon: getFirstEnv('POLAR_PRODUCT_PASSPORT_ADDON'),
  headshot_addon: getFirstEnv('POLAR_PRODUCT_HEADSHOT_ADDON')
});

const getPolarDetailPageTierMap = () => ({
  5: getFirstEnv('POLAR_PRODUCT_DETAIL_PAGE_5'),
  7: getFirstEnv('POLAR_PRODUCT_DETAIL_PAGE_7'),
  10: getFirstEnv('POLAR_PRODUCT_DETAIL_PAGE_10'),
  15: getFirstEnv('POLAR_PRODUCT_DETAIL_PAGE_15'),
  20: getFirstEnv('POLAR_PRODUCT_DETAIL_PAGE_20')
});

const resolveCustomerEmail = (payload) => (
  payload?.customerEmail
  ?? payload?.customer_email
  ?? payload?.customer?.email
  ?? payload?.data?.customerEmail
  ?? payload?.data?.customer_email
  ?? payload?.data?.customer?.email
  ?? payload?.data?.checkout?.customerEmail
  ?? payload?.data?.checkout?.customer_email
  ?? payload?.data?.checkout?.customer?.email
  ?? payload?.data?.order?.customerEmail
  ?? payload?.data?.order?.customer_email
  ?? payload?.data?.order?.customer?.email
  ?? payload?.order?.customerEmail
  ?? payload?.order?.customer_email
  ?? payload?.order?.customer?.email
  ?? null
);

const findPetTranslatorSubscriptionByEmail = (email) => {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;

  const now = Date.now();
  let matchedOrder = null;
  for (const order of db.orders.values()) {
    if (order?.productType !== 'ai_pet_translator') continue;
    if (order?.status !== 'paid') continue;
    if (normalizeEmail(order?.customerEmail) !== normalized) continue;
    const paidAt = Date.parse(order?.paidAt ?? order?.createdAt ?? '');
    if (!Number.isFinite(paidAt)) continue;
    if (now - paidAt > PET_SESSION_TTL_MS) continue;
    if (!matchedOrder || paidAt > Date.parse(matchedOrder?.paidAt ?? matchedOrder?.createdAt ?? '')) {
      matchedOrder = order;
    }
  }
  return matchedOrder;
};

const cleanupExpiredPetAccessState = () => {
  const now = Date.now();
  for (const [token, link] of db.petTranslatorAccessLinks.entries()) {
    const expiresAt = Date.parse(link?.expiresAt ?? '');
    if (!Number.isFinite(expiresAt) || expiresAt <= now || link?.usedAt) {
      db.petTranslatorAccessLinks.delete(token);
    }
  }
  for (const [token, session] of db.petTranslatorSessions.entries()) {
    const expiresAt = Date.parse(session?.expiresAt ?? '');
    if (!Number.isFinite(expiresAt) || expiresAt <= now) {
      db.petTranslatorSessions.delete(token);
    }
  }
};

const createPetTranslatorSession = (email) => {
  cleanupExpiredPetAccessState();
  const token = uuidv4();
  const expiresAt = new Date(Date.now() + PET_SESSION_TTL_MS).toISOString();
  const session = {
    token,
    email: normalizeEmail(email),
    createdAt: new Date().toISOString(),
    expiresAt
  };
  db.petTranslatorSessions.set(token, session);
  return session;
};

const getPetTranslatorSession = (req) => {
  cleanupExpiredPetAccessState();
  const token = parseCookies(req.headers.cookie ?? '')[PET_SESSION_COOKIE] ?? '';
  if (!token) return null;
  const session = db.petTranslatorSessions.get(token);
  if (!session) return null;
  const expiresAt = Date.parse(session.expiresAt ?? '');
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    db.petTranslatorSessions.delete(token);
    return null;
  }
  const subscriptionOrder = findPetTranslatorSubscriptionByEmail(session.email);
  if (!subscriptionOrder) return null;
  return { ...session, subscriptionOrder };
};

const getProviderDiagnostics = () => {
  const externalAiEnabled = isExternalAiEnabled();
  const removeBgMissing = ['REMOVE_BG_API_KEY'].filter((key) => !getFirstEnv(key));
  const photoroomMissing = ['PHOTOROOM_API_KEY', 'PHOTOROOM_REMOVE_BG_URL'].filter((key) => !getFirstEnv(key));

  return {
    auto: {
      requested: 'auto',
      resolved: resolveImageProvider('auto'),
      available: true,
      externalCapable: externalAiEnabled && (removeBgMissing.length === 0 || photoroomMissing.length === 0),
      missingEnv: []
    },
    local_sharp: {
      requested: 'local_sharp',
      resolved: 'local_sharp',
      available: true,
      externalCapable: false,
      missingEnv: []
    },
    remove_bg: {
      requested: 'remove_bg',
      resolved: resolveImageProvider('remove_bg'),
      available: externalAiEnabled && removeBgMissing.length === 0,
      externalCapable: externalAiEnabled,
      missingEnv: removeBgMissing
    },
    photoroom: {
      requested: 'photoroom',
      resolved: resolveImageProvider('photoroom'),
      available: externalAiEnabled && photoroomMissing.length === 0,
      externalCapable: externalAiEnabled,
      missingEnv: photoroomMissing
    },
    openai_image: {
      requested: 'openai_image',
      resolved: resolveImageProvider('openai_image'),
      available: externalAiEnabled && Boolean(process.env.OPENAI_API_KEY?.trim()),
      externalCapable: externalAiEnabled,
      missingEnv: process.env.OPENAI_API_KEY?.trim() ? [] : ['OPENAI_API_KEY']
    }
  };
};

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'manytool-node-api' });
});

app.get('/config', (_req, res) => {
  const openAiReady = Boolean(process.env.OPENAI_API_KEY?.trim());
  const xaiReady = Boolean(process.env.XAI_API_KEY?.trim());
  const removeBgReady = Boolean(process.env.REMOVE_BG_API_KEY);
  const photoroomReady = Boolean(process.env.PHOTOROOM_API_KEY && process.env.PHOTOROOM_REMOVE_BG_URL);
  const polarProducts = getPolarProductMap();
  const detailPageTierMap = getPolarDetailPageTierMap();
  const detailPageTiersReady = Object.values(detailPageTierMap).every(Boolean);
  const polarBaseReady = Boolean(process.env.POLAR_ACCESS_TOKEN && polarProducts.base);
  const polarAddonReady = Boolean(
    process.env.POLAR_ACCESS_TOKEN
    && polarProducts.add2
    && polarProducts.add3
    && polarProducts.add7
  );
  const providerDiagnostics = getProviderDiagnostics();
  const resend = getResendConfig();

  res.json({
    headshotOptionsVersion: HEADSHOT_VERSION,
    headshotChoices: HEADSHOT_CHOICES,
    idPhotoGroomingModes: GROOMING_MODES,
    idPhotoBeautyOptions: ['skin', 'contour', 'vitality', 'makeup'],
    imageProvider: getResolvedImageProvider(),
    configuredImageProvider: getImageProvider(),
    externalAiEnabled: isExternalAiEnabled(),
    paymentMode,
    supportedImageProviders: ['auto', 'openai_image', 'local_sharp', 'remove_bg', 'photoroom'],
    creditProducts,
    paymentProducts: {
      ...Object.fromEntries(
        Object.entries(polarProducts).map(([key, value]) => [key, Boolean(value)])
      ),
      detail_page: detailPageTiersReady,
      detail_page_tiers: Object.fromEntries(
        Object.entries(detailPageTierMap).map(([key, value]) => [key, Boolean(value)])
      )
    },
    readiness: {
      openAiReady,
      idPhotoReady: isIdPhotoEnabled(),
      headshotReady: isHeadshotEnabled(),
      xaiReady,
      aiImageGeneratorReady: openAiReady || xaiReady,
      aiPersonalColorReady: openAiReady,
      aiManseryeokReady: openAiReady,
      petTranslatorReady: openAiReady,
      resendReady: Boolean(resend.apiKey && resend.fromEmail),
      removeBgReady,
      photoroomReady,
      polarReady: Boolean(process.env.POLAR_ACCESS_TOKEN) && (polarBaseReady || detailPageTiersReady),
      nicepayReady: getNicepayConfig().ready,
      polarAddonReady,
      ffmpegReady,
      videoConverterReady: ffmpegReady
    },
    providerAvailability: {
      auto: true,
      local_sharp: true,
      remove_bg: removeBgReady && isExternalAiEnabled(),
      photoroom: photoroomReady && isExternalAiEnabled(),
      openai_image: openAiReady && isExternalAiEnabled()
    },
    aiImageModes: getModeOptions(),
    aiImageProviders: getProviderOptions(),
    providerResolutionMap: providerDiagnostics,
    providerDiagnostics
  });
});

const handlePetTranslator = async (req, res) => {
  try {
    const mode = typeof req.body?.mode === 'string' ? req.body.mode.trim() : 'analyze';
    const animal = typeof req.body?.animal === 'string' ? req.body.animal.trim() : 'dog';
    const textInput = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    const locale = typeof req.body?.locale === 'string' ? req.body.locale.trim().toLowerCase().slice(0, 2) : 'en';
    const orderId = typeof req.body?.orderId === 'string' ? req.body.orderId.trim() : '';
    const audioInput = parsePetAudioPayload({
      file: req.file,
      audio: req.body?.audio,
      audioMimeType: req.body?.audioMimeType
    });
    const petSession = getPetTranslatorSession(req);

    let tokenState = null;
    let paidOrder = null;
    if (orderId) {
      paidOrder = await ensurePetTranslatorOrder(orderId);
    } else if (petSession?.subscriptionOrder) {
      paidOrder = petSession.subscriptionOrder;
    } else {
      tokenState = getPetTranslatorTokenState(req.body?.token);
    }

    const result = await analyzePetAudio({
      audioInput,
      mode,
      animal,
      textInput,
      locale
    });

    const usage = tokenState ? commitPetTranslatorUsage(tokenState) : null;
    if (paidOrder) {
      db.orders.set(paidOrder.id, {
        ...paidOrder,
        petTranslatorUsedAt: new Date().toISOString(),
        petTranslatorMode: mode,
        petTranslatorAnimal: animal
      });
    }

    if (mode === 'command') {
      return res.json({
        ok: true,
        mode,
        animal,
        audio: result.audio,
        mimeType: result.mimeType,
        meta: {
          text: result.text,
          emotion: result.emotion,
          description: result.description,
          transcript: result.transcript,
          durationSeconds: result.durationSeconds
        },
        usage: usage
          ? {
              usageCount: usage.usage_count,
              dailyLimit: PET_DAILY_LIMIT,
              lastUsedDate: usage.last_used_date
            }
          : {
              paymentMode: paidOrder?.paymentMode ?? paymentMode,
              orderId: paidOrder?.id ?? orderId
            }
      });
    }

    return res.json({
      ok: true,
      mode,
      animal,
      text: result.text,
      emotion: result.emotion,
      description: result.description,
      transcript: result.transcript,
      durationSeconds: result.durationSeconds,
      usage: usage
        ? {
            usageCount: usage.usage_count,
            dailyLimit: PET_DAILY_LIMIT,
            lastUsedDate: usage.last_used_date
          }
        : {
            paymentMode: paidOrder?.paymentMode ?? paymentMode,
            orderId: paidOrder?.id ?? orderId
          }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'pet translator failed';
    const statusCode = Number.isFinite(error?.statusCode) ? error.statusCode : 500;
    const retryAfterSeconds = Number.isFinite(error?.retryAfterSeconds) ? error.retryAfterSeconds : null;

    return res.status(statusCode).json({
      ok: false,
      error: message,
      ...(retryAfterSeconds ? { retryAfterSeconds } : {})
    });
  }
};

app.post('/pet', maybeAudioUpload, handlePetTranslator);
app.post('/api/pet', maybeAudioUpload, handlePetTranslator);

app.get('/pet-access/status', (req, res) => {
  const session = getPetTranslatorSession(req);
  res.json({
    ok: true,
    authenticated: Boolean(session),
    email: session?.email ?? null,
    expiresAt: session?.expiresAt ?? null
  });
});

app.post('/pet-access/request-link', async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    if (!email) return res.status(400).json({ error: 'valid email is required' });
    const subscriptionOrder = findPetTranslatorSubscriptionByEmail(email);
    if (!subscriptionOrder) return res.status(404).json({ error: 'active subscription not found for this email' });

    cleanupExpiredPetAccessState();
    const accessToken = uuidv4();
    db.petTranslatorAccessLinks.set(accessToken, {
      token: accessToken,
      email,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + PET_ACCESS_LINK_TTL_MS).toISOString(),
      orderId: subscriptionOrder.id,
      usedAt: null
    });

    await sendPetTranslatorAccessLinkEmail({ email, accessToken });
    return res.json({ ok: true });
  } catch (error) {
    return res.status(500).json({ error: error instanceof Error ? error.message : 'failed to send access link' });
  }
});

app.get('/pet-access/verify', (req, res) => {
  cleanupExpiredPetAccessState();
  const token = typeof req.query?.token === 'string' ? req.query.token.trim() : '';
  const record = db.petTranslatorAccessLinks.get(token);
  const redirectUrl = `${getPublicWebBaseUrl()}/ai-pet-translator/`;

  if (!record) {
    return res.redirect(`${redirectUrl}?petLogin=invalid`);
  }

  const expiresAt = Date.parse(record.expiresAt ?? '');
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    db.petTranslatorAccessLinks.delete(token);
    return res.redirect(`${redirectUrl}?petLogin=expired`);
  }

  const subscriptionOrder = findPetTranslatorSubscriptionByEmail(record.email);
  if (!subscriptionOrder) {
    db.petTranslatorAccessLinks.delete(token);
    return res.redirect(`${redirectUrl}?petLogin=inactive`);
  }

  record.usedAt = new Date().toISOString();
  db.petTranslatorAccessLinks.set(token, record);

  const session = createPetTranslatorSession(record.email);
  res.setHeader('Set-Cookie', buildCookieHeader(PET_SESSION_COOKIE, session.token, {
    maxAge: PET_SESSION_TTL_MS / 1000,
    domain: getPetSessionCookieDomain(),
    path: '/',
    sameSite: 'Lax',
    secure: true
  }));
  return res.redirect(`${redirectUrl}?petLogin=success`);
});

app.post('/pet-access/logout', (req, res) => {
  const cookies = parseCookies(req.headers.cookie ?? '');
  const token = cookies[PET_SESSION_COOKIE];
  if (token) db.petTranslatorSessions.delete(token);
  res.setHeader('Set-Cookie', buildCookieHeader(PET_SESSION_COOKIE, '', {
    maxAge: 0,
    domain: getPetSessionCookieDomain(),
    path: '/',
    sameSite: 'Lax',
    secure: true
  }));
  res.json({ ok: true });
});

const ensurePetTranslatorOrder = async (orderId) => {
  if (!orderId) throw new Error('orderId is required');
  const current = db.orders.get(orderId);
  const order = await refreshOrderFromPolarIfNeeded(current);
  if (!order) throw new Error('order not found');
  if (order.productType !== 'ai_pet_translator') throw new Error('invalid order product type');
  if (order.status !== 'paid') throw new Error('payment required');
  if (order.petTranslatorUsedAt) {
    throw new Error('this order has already been used');
  }
  return order;
};

const ensureVideoOrder = async (orderId) => {
  if (!orderId) throw new Error('orderId is required');
  const current = db.orders.get(orderId);
  const order = await refreshOrderFromPolarIfNeeded(current);
  if (!order) throw new Error('order not found');
  if (order.productType !== 'video_mkv_mp4') throw new Error('invalid order product type');
  if (order.status !== 'paid') throw new Error('payment required');
  if (order.videoJobId) {
    const existingJob = db.videoJobs.get(order.videoJobId);
    if (existingJob && existingJob.status !== 'failed') {
      throw new Error('this order has already been used');
    }
  }
  return order;
};

const ensureAiPersonalColorOrder = async (orderId) => {
  if (!orderId) throw new Error('orderId is required');
  const current = db.orders.get(orderId);
  const order = await refreshOrderFromPolarIfNeeded(current);
  if (!order) throw new Error('order not found');
  if (order.productType !== 'ai_personal_color') throw new Error('invalid order product type');
  if (order.status !== 'paid') throw new Error('payment required');
  if (order.aiPersonalColorJobId) {
    const existingJob = db.aiPersonalColorJobs.get(order.aiPersonalColorJobId);
    if (existingJob && existingJob.status !== 'failed') {
      throw new Error('this order has already been used');
    }
  }
  return order;
};

const orderError = (message, status) => Object.assign(new Error(message), { status });

// Calorie orders are single-use: the order is claimed before the OpenAI call and released again if it fails.
const claimCalorieOrder = async (orderId) => {
  if (!orderId) throw orderError('orderId is required', 402);
  const order = await refreshOrderFromPolarIfNeeded(db.orders.get(orderId));
  if (!order) throw orderError('order not found', 402);
  if (order.productType !== 'calorie') throw orderError('invalid order product type', 402);
  if (order.status !== 'paid') throw orderError('payment required', 402);
  // No await between this check and the claim below, so concurrent requests cannot both pass.
  const latest = db.orders.get(orderId) ?? order;
  if (latest.calorieStatus === 'processing' || latest.calorieStatus === 'done') {
    throw orderError('this order has already been used', 409);
  }
  const claimed = { ...latest, calorieStatus: 'processing', calorieClaimedAt: new Date().toISOString() };
  db.orders.set(orderId, claimed);
  return claimed;
};

const ensureAiManseryeokOrder = async (orderId) => {
  if (!orderId) throw new Error('orderId is required');
  const current = db.orders.get(orderId);
  const order = await refreshOrderFromPolarIfNeeded(current);
  if (!order) throw new Error('order not found');
  if (order.productType !== 'ai_manseryeok') throw new Error('invalid order product type');
  if (order.status !== 'paid') throw new Error('payment required');
  if (order.aiManseryeokJobId) {
    const existingJob = db.aiManseryeokJobs.get(order.aiManseryeokJobId);
    if (existingJob && existingJob.status !== 'failed') {
      throw new Error('this order has already been used');
    }
  }
  return order;
};

const ensureAiPhotoOrder = async (orderId) => {
  if (!orderId) throw new Error('orderId is required');
  const current = db.orders.get(orderId);
  const order = await refreshOrderFromPolarIfNeeded(current);
  if (!order) {
    logSecurityEvent('ai_photo_order_not_found', { orderId });
    const error = new Error('order not found');
    error.statusCode = 404;
    throw error;
  }
  if (order.productType !== 'base' && !(order.productType === 'headshot' && order.paymentMode === 'credits')) {
    logSecurityEvent('ai_photo_invalid_order_type', { orderId, productType: order.productType });
    const error = new Error('invalid order product type');
    error.statusCode = 400;
    throw error;
  }
  if (order.status !== 'paid') {
    logSecurityEvent('ai_photo_unpaid_attempt', { orderId, status: order.status });
    const error = new Error('payment required');
    error.statusCode = 402;
    throw error;
  }
  if (order.aiPhotoJobId) {
    const existingJob = db.jobs.get(order.aiPhotoJobId);
    if (existingJob && existingJob.status !== 'failed') {
      logSecurityEvent('ai_photo_order_reuse_attempt', {
        orderId,
        aiPhotoJobId: order.aiPhotoJobId,
        jobStatus: existingJob.status
      });
      const error = new Error('this order has already been used');
      error.statusCode = 409;
      throw error;
    }
  }
  return order;
};

const normalizeNamePremiumLockInput = (input = {}) => {
  const displayName = typeof input?.displayName === 'string' ? input.displayName.trim() : '';
  const hanjaName = typeof input?.hanjaName === 'string' ? input.hanjaName.trim().replace(/\s+/g, '') : '';
  const birthDate = typeof input?.birthDate === 'string' ? input.birthDate.trim() : '';
  const gender = input?.gender === 'male' ? 'male' : 'female';
  const calendarType = input?.calendarType === 'lunar' ? 'lunar' : 'solar';
  const surname = typeof input?.surname === 'string' && input.surname.trim()
    ? input.surname.trim()
    : hanjaName.slice(0, 1);
  const givenSource = Array.isArray(input?.given) ? input.given : hanjaName.slice(1).split('');
  const given = givenSource
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .filter(Boolean);

  return {
    displayName,
    hanjaName,
    birthDate,
    gender,
    calendarType,
    surname,
    given
  };
};

const serializeNamePremiumLockInput = (input = {}) => JSON.stringify(normalizeNamePremiumLockInput(input));

const ensureNamePremiumOrder = async (orderId, requestedInput = null) => {
  if (!orderId) throw new Error('orderId is required');
  const current = db.orders.get(orderId);
  let order = await refreshOrderFromPolarIfNeeded(current);
  if (!order) throw new Error('order not found');
  order = db.orders.get(orderId) ?? order;
  if (order.productType !== 'ai_name_premium') throw new Error('invalid order product type');
  if (order.status !== 'paid') throw new Error('payment required');
  if (requestedInput) {
    const normalizedInput = normalizeNamePremiumLockInput(requestedInput);
    if (order.namePremiumLock) {
      if (serializeNamePremiumLockInput(order.namePremiumLock) !== serializeNamePremiumLockInput(normalizedInput)) {
        throw new Error('name premium input changed');
      }
    } else {
      order = {
        ...order,
        namePremiumLock: normalizedInput,
        namePremiumLockedAt: new Date().toISOString()
      };
      db.orders.set(order.id, order);
    }
  }
  return order;
};

const toVideoJobPayload = (job) => ({
  id: job.id,
  orderId: job.orderId,
  status: job.status,
  createdAt: job.createdAt,
  startedAt: job.startedAt ?? null,
  completedAt: job.completedAt ?? null,
  inputName: job.inputName,
  inputSize: job.inputSize,
  outputUrl: job.outputUrl ?? null,
  outputName: job.outputName ?? null,
  error: job.error ?? null
});

const waitForFfmpeg = (args) => new Promise((resolve, reject) => {
  const child = spawn(ffmpegBinary, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });
  child.on('error', reject);
  child.on('close', (code) => {
    if (code === 0) {
      resolve();
      return;
    }
    reject(new Error(stderr.trim() || `ffmpeg exited with code ${code}`));
  });
});

const runMkvToMp4Job = async (jobId) => {
  const job = db.videoJobs.get(jobId);
  if (!job) return;
  job.status = 'processing';
  job.startedAt = new Date().toISOString();
  db.videoJobs.set(jobId, job);

  const copyArgs = ['-y', '-i', job.inputPath, '-c', 'copy', '-movflags', '+faststart', job.outputPath];
  const reencodeArgs = ['-y', '-i', job.inputPath, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', job.outputPath];

  try {
    await waitForFfmpeg(copyArgs);
  } catch {
    try {
      await fs.rm(job.outputPath, { force: true });
    } catch {
      // ignore stale output cleanup failure
    }
    await waitForFfmpeg(reencodeArgs);
  }

  const next = {
    ...job,
    status: 'done',
    completedAt: new Date().toISOString(),
    outputUrl: `/files/video/output/${path.basename(job.outputPath)}`
  };
  db.videoJobs.set(jobId, next);
  if (creditStore?.order(job.orderId)) creditStore.finish(job.orderId, true);
};

app.post('/video/mkv-mp4/convert', largeVideoUpload.single('video'), async (req, res) => {
  if (!ffmpegReady) {
    if (req.file?.path) {
      await fs.rm(req.file.path, { force: true }).catch(() => {});
    }
    return res.status(503).json({ error: 'ffmpeg is not configured on the server' });
  }

  try {
    const order = await ensureVideoOrder(req.body?.orderId ?? req.query?.orderId ?? null);
    const file = req.file;
    if (!file) {
      return res.status(400).json({ error: 'video file is required' });
    }

    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = String(file.mimetype || '').toLowerCase();
    const allowedVideoExtensions = new Set(['.mkv', '.mov', '.avi', '.m4v']);
    const allowedVideoMimeHints = ['matroska', 'quicktime', 'x-msvideo', 'video/avi', 'video/x-m4v'];
    const isAllowedVideo = allowedVideoExtensions.has(ext) || allowedVideoMimeHints.some((hint) => mime.includes(hint));
    if (!isAllowedVideo) {
      await fs.rm(file.path, { force: true }).catch(() => {});
      return res.status(400).json({ error: 'only mkv, mov, avi, and m4v uploads are allowed' });
    }

    claimCreditExecution(req, order);

    const jobId = uuidv4();
    const outputName = `${path.parse(file.filename).name}.mp4`;
    const outputPath = path.join(videoOutputDir, outputName);
    const job = {
      id: jobId,
      orderId: order.id,
      status: 'queued',
      createdAt: new Date().toISOString(),
      startedAt: null,
      completedAt: null,
      inputPath: file.path,
      inputName: file.originalname,
      inputSize: file.size,
      outputPath,
      outputName,
      outputUrl: null,
      error: null
    };

    db.videoJobs.set(jobId, job);
    db.orders.set(order.id, { ...order, videoJobId: jobId });

    void runMkvToMp4Job(jobId).catch(async (error) => {
      const current = db.videoJobs.get(jobId);
      if (!current) return;
      db.videoJobs.set(jobId, {
        ...current,
        status: 'failed',
        completedAt: new Date().toISOString(),
        error: error instanceof Error ? error.message : 'conversion failed'
      });
      await fs.rm(outputPath, { force: true }).catch(() => {});
      if (order.paymentMode === 'credits') creditStore.finish(order.id, false);
    });

    return res.status(202).json({ ok: true, jobId, job: toVideoJobPayload(job) });
  } catch (error) {
    if (req.creditClaimed) creditStore.finish(req.creditClaimed, false);
    if (req.file?.path) {
      await fs.rm(req.file.path, { force: true }).catch(() => {});
    }
    return res.status(400).json({ error: error instanceof Error ? error.message : 'failed to start conversion' });
  }
});

app.get('/video/mkv-mp4/job/:id', (req, res) => {
  const job = db.videoJobs.get(req.params.id);
  if (!job) {
    return res.status(404).json({ error: 'job not found' });
  }
  return res.json({ ok: true, job: toVideoJobPayload(job) });
});

const getPolarProductIdByType = (productType) => {
  const map = getPolarProductMap();
  return map[productType] ?? null;
};

const getDetailPageTierProductId = (pageCount) => {
  const tierMap = getPolarDetailPageTierMap();
  const safeCount = Math.max(5, Math.min(20, Math.round(Number(pageCount) || 7)));
  return tierMap[safeCount] ?? null;
};

const getJobPayload = (job) => {
  const photo = job?.photoId ? db.photos.get(job.photoId) : null;
  const originalUrl = job?.originalUrl ?? (photo?.originalPath
    ? `/files/originals/${path.basename(photo.originalPath)}`
    : null);
  const recommendedCandidate = Array.isArray(job?.candidates)
    ? (job.candidates.find((item) => item.recommended) ?? job.candidates[0] ?? null)
    : null;

  return {
    ...job,
    pipelineReport: job?.pipelineReport ?? null,
    originalUrl,
    recommendedCandidateId: recommendedCandidate?.id ?? null
  };
};

const getJobSnapshotPath = (jobId) => path.join(jobSnapshotDir, `${jobId}.json`);

const persistJobSnapshot = async (job) => {
  if (!job?.id) return;
  const payload = getJobPayload(job);
  await fs.writeFile(getJobSnapshotPath(job.id), JSON.stringify(payload, null, 2), 'utf-8');
};

const loadPersistedJob = async (jobId) => {
  try {
    const raw = await fs.readFile(getJobSnapshotPath(jobId), 'utf-8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

const toJobSummary = (job) => {
  const photo = job?.photoId ? db.photos.get(job.photoId) : null;
  const originalUrl = job?.originalUrl ?? (photo?.originalPath
    ? `/files/originals/${path.basename(photo.originalPath)}`
    : null);
  const recommendedCandidate = Array.isArray(job?.candidates)
    ? (job.candidates.find((item) => item.recommended) ?? job.candidates[0] ?? null)
    : null;
  const report = job?.pipelineReport ?? {};
  const qualityScore = Number(report?.qualityScore ?? recommendedCandidate?.qualityScore ?? 0);
  const identityScore = Number(report?.identityScore ?? recommendedCandidate?.identityScore ?? 0);
  const flags = [];
  if (job?.status === 'failed') flags.push('failed');
  if (report?.finalQualityRetryTriggered) flags.push('quality_retry');
  if (report?.fallbackToLocalSharp) flags.push('provider_fallback');
  if (Array.isArray(report?.identityRejectedVariants) && report.identityRejectedVariants.length) flags.push('identity_reject');
  if (qualityScore > 0 && qualityScore < 84) flags.push('low_quality');
  if (identityScore > 0 && identityScore < Number(report?.identityThreshold ?? 78)) flags.push('low_identity');
  const candidateBreakdown = Array.isArray(job?.candidates)
    ? job.candidates.map((candidate) => ({
      id: candidate.id,
      variant: candidate.variant,
      recommended: Boolean(candidate.recommended),
      regenerated: Boolean(candidate.regenerated),
      score: typeof candidate.score === 'number' ? candidate.score : null,
      identityScore: typeof candidate.identityScore === 'number' ? candidate.identityScore : null,
      qualityScore,
      imageUrl: candidate.imageUrl ?? null,
      rejected: Array.isArray(report?.identityRejectedVariants)
        ? report.identityRejectedVariants.includes(candidate.variant)
        : false
    }))
    : [];
  const rejectedVariantBreakdown = Array.isArray(report?.identityRejectedVariants)
    ? report.identityRejectedVariants.map((variant) => {
      const rejectedIdentityScore = Number(report?.variantIdentityScores?.[variant] ?? 0);
      const regenerated = Array.isArray(report?.identityRegeneratedVariants)
        ? report.identityRegeneratedVariants.includes(variant)
        : false;
      return {
        variant,
        rejected: true,
        regenerated,
        identityScore: rejectedIdentityScore || null,
        qualityScore,
        score: rejectedIdentityScore
          ? Math.round(((rejectedIdentityScore * 0.65) + (qualityScore * 0.35) - (regenerated ? 1.5 : 0)) * 10) / 10
          : null
      };
    })
    : [];

  return {
    id: job?.id ?? null,
    status: job?.status ?? 'unknown',
    createdAt: job?.createdAt ?? null,
    completedAt: job?.completedAt ?? null,
    toolType: report?.toolType ?? job?.toolType ?? null,
    outfitType: report?.outfitType ?? job?.outfitType ?? null,
    requestedProvider: report?.requestedProvider ?? null,
    resolvedProvider: report?.resolvedProvider ?? null,
    cropProfile: report?.cropProfile ?? null,
    poseProfile: report?.poseProfile ?? null,
    suitTemplate: report?.suitTemplate ?? null,
    suitSelectionSummary: report?.suitSelectionSummary ?? null,
    qualityScore,
    qualityScoreBeforeRetry: typeof report?.qualityScoreBeforeRetry === 'number' ? report.qualityScoreBeforeRetry : null,
    finalQualityRetryTriggered: Boolean(report?.finalQualityRetryTriggered),
    finalQualityRetryProfile: report?.finalQualityRetryProfile ?? null,
    qualitySummary: report?.qualitySummary ?? null,
    qualityIssueCodes: Array.isArray(report?.qualityIssueCodes) ? report.qualityIssueCodes : [],
    qualityMetrics: report?.qualityMetrics ?? null,
    identityScore,
    identityThreshold: report?.identityThreshold ?? 78,
    identitySummary: report?.identitySummary ?? null,
    score: typeof recommendedCandidate?.score === 'number' ? recommendedCandidate.score : null,
    recommendedCandidateId: recommendedCandidate?.id ?? null,
    recommendedVariant: report?.recommendedVariant ?? recommendedCandidate?.variant ?? null,
    recommendedImageUrl: recommendedCandidate?.imageUrl ?? null,
    candidateBreakdown,
    rejectedVariantBreakdown,
    rejectedVariants: Array.isArray(report?.identityRejectedVariants) ? report.identityRejectedVariants : [],
    originalUrl,
    candidateCount: Array.isArray(job?.candidates) ? job.candidates.length : 0,
    generatedVariants: Array.isArray(report?.generatedVariants) ? report.generatedVariants : [],
    variantDecisionTrace: Array.isArray(report?.variantDecisionTrace) ? report.variantDecisionTrace : [],
    cache: report?.cache ?? {},
    timings: report?.timings ?? {},
    flags,
    pipelineReport: report
  };
};

const loadPersistedRecentJobs = async () => {
  try {
    const files = await fs.readdir(jobSnapshotDir);
    const items = await Promise.all(
      files
        .filter((file) => file.endsWith('.json'))
        .map(async (file) => {
          try {
            const raw = await fs.readFile(path.join(jobSnapshotDir, file), 'utf-8');
            return JSON.parse(raw);
          } catch {
            return null;
          }
        })
    );
    return items.filter(Boolean);
  } catch {
    return [];
  }
};

const loadAllJobSummaries = async () => {
  const memoryJobs = Array.from(db.jobs.values());
  const persistedJobs = await loadPersistedRecentJobs();
  const deduped = new Map();
  [...persistedJobs, ...memoryJobs].forEach((item) => {
    if (item?.id) deduped.set(item.id, item);
  });

  return Array.from(deduped.values())
    .sort((a, b) => new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime())
    .map(toJobSummary);
};

const applySinceHoursFilter = (items, sinceHours) => {
  if (!Number.isFinite(sinceHours) || sinceHours <= 0) return items;
  const cutoff = Date.now() - (sinceHours * 60 * 60 * 1000);
  return items.filter((item) => new Date(item.createdAt ?? 0).getTime() >= cutoff);
};

const applyJobSummaryFilters = (items, {
  statusFilter = '',
  flaggedOnly = false,
  fallbackOnly = false,
  toolFilter = '',
  providerFilter = '',
  sinceHours = 0
} = {}) => {
  let filtered = applySinceHoursFilter(items, sinceHours);

  if (statusFilter) {
    filtered = filtered.filter((item) => String(item.status).toLowerCase() === statusFilter);
  }
  if (toolFilter) {
    filtered = filtered.filter((item) => String(item.toolType ?? '').toLowerCase() === toolFilter);
  }
  if (providerFilter) {
    filtered = filtered.filter((item) => String(item.provider ?? item.resolvedProvider ?? '').toLowerCase() === providerFilter);
  }
  if (flaggedOnly) {
    filtered = filtered.filter((item) => Array.isArray(item.flags) && item.flags.length > 0);
  }
  if (fallbackOnly) {
    filtered = filtered.filter((item) => Array.isArray(item.flags) && item.flags.includes('provider_fallback'));
  }

  return filtered;
};

const sendPetTranslatorAccessLinkEmail = async ({ email, accessToken }) => {
  const resend = getResendConfig();
  if (!resend.apiKey || !resend.fromEmail) throw new Error('Resend is not configured');

  const verifyUrl = `${getPublicApiBaseUrl()}/pet-access/verify?token=${encodeURIComponent(accessToken)}`;
  const response = await fetch(resendApiUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${resend.apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: resend.fromEmail,
      to: [email],
      subject: 'ManyTool 펫 번역기 로그인 링크',
      html: `
        <div style="font-family:Arial,sans-serif;line-height:1.6;color:#0f172a">
          <h2 style="margin:0 0 12px">ManyTool 펫 번역기 로그인</h2>
          <p style="margin:0 0 12px">아래 버튼을 누르면 구독 세션이 30일 동안 유지됩니다.</p>
          <p style="margin:20px 0">
            <a href="${verifyUrl}" style="display:inline-block;background:#111827;color:#ffffff;text-decoration:none;padding:12px 18px;border-radius:999px;font-weight:700">로그인 링크 열기</a>
          </p>
          <p style="margin:0 0 8px">링크는 20분 동안만 유효합니다.</p>
          <p style="margin:0;color:#475569;font-size:13px">${verifyUrl}</p>
        </div>
      `
    })
  });

  if (!response.ok) {
    const reason = await response.text();
    throw new Error(`resend email send failed: ${response.status} ${reason}`);
  }

  return response.json().catch(() => ({}));
};

const getAiImageJobPayload = (job) => {
  if (!job) return null;
  return {
    id: job.id,
    provider: job.provider ?? 'openai',
    mode: job.mode,
    status: job.status,
    createdAt: job.createdAt,
    startedAt: job.startedAt ?? null,
    completedAt: job.completedAt ?? null,
    imageUrl: job.imageUrl ?? null,
    prompt: job.prompt ?? null,
    revisedPrompt: job.revisedPrompt ?? null,
    creditRestored: Boolean(job.creditRestored),
    error: job.error ?? null
  };
};

const summarizeIssueCounts = (items, extractor) => {
  const counts = new Map();
  items.forEach((item) => {
    extractor(item).forEach((value) => {
      if (!value) return;
      const existing = counts.get(value);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(value, {
          count: 1,
          representativeJobId: item.id ?? null
        });
      }
    });
  });
  return [...counts.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .map(([label, meta]) => ({
      label,
      count: meta.count,
      representativeJobId: meta.representativeJobId
    }));
};

const buildOrderReturnUrl = (baseUrl, orderId) => {
  if (!baseUrl || !orderId) return baseUrl ?? null;
  try {
    const url = new URL(baseUrl);
    url.searchParams.set('orderId', orderId);
    return url.toString();
  } catch {
    return baseUrl;
  }
};

const buildDetailPageResultUrl = (orderId) => {
  const base = getFirstEnv('PUBLIC_WEB_BASE_URL', 'WEB_BASE_URL') ?? 'https://manytool.net';
  try {
    const url = new URL('/tools/product-detail-studio/result/', base);
    url.searchParams.set('orderId', orderId);
    return url.toString();
  } catch {
    return `https://manytool.net/tools/product-detail-studio/result/?orderId=${encodeURIComponent(orderId)}`;
  }
};

const sendDetailPageResultEmail = async (order) => {
  const resend = getResendConfig();
  if (!resend.apiKey || !resend.fromEmail) throw new Error('Resend is not configured');
  if (!order?.customerEmail) throw new Error('customer email is missing');
  if (!order?.detailPageRequest?.productName) throw new Error('detail page request is missing');

  const resultUrl = buildDetailPageResultUrl(order.id);
  const pageCount = Number(order?.detailPageRequest?.pageCount ?? 0) || 0;
  const productName = String(order.detailPageRequest.productName).trim();

  const response = await fetch(resendApiUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${resend.apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: resend.fromEmail,
      to: [order.customerEmail],
      subject: `[ManyTool] ${productName} 상세페이지가 준비되었습니다`,
      html: `
        <div style="font-family:Arial,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;line-height:1.7;color:#0f172a;">
          <h1 style="font-size:22px;margin:0 0 16px;">상세페이지 생성이 완료되었습니다.</h1>
          <p style="margin:0 0 10px;"><strong>상품명:</strong> ${productName}</p>
          <p style="margin:0 0 14px;"><strong>구성 장수:</strong> ${pageCount}장</p>
          <p style="margin:0 0 20px;">아래 링크에서 결과를 확인하고 PNG, JPG, PDF, HTML로 저장할 수 있습니다.</p>
          <p style="margin:0 0 22px;">
            <a href="${resultUrl}" style="display:inline-block;background:#0f172a;color:#fff;text-decoration:none;padding:12px 18px;border-radius:999px;font-weight:700;">결과 페이지 열기</a>
          </p>
          <p style="margin:0 0 6px;color:#475569;">링크가 열리지 않으면 아래 주소를 복사해 접속해 주세요.</p>
          <p style="margin:0;color:#334155;word-break:break-all;">${resultUrl}</p>
        </div>
      `
    })
  });

  if (!response.ok) {
    const reason = await response.text();
    throw new Error(`resend email send failed: ${response.status} ${reason}`);
  }

  return response.json();
};

const sendDetailPageResultEmailIfNeeded = async (order) => {
  if (!order || order.productType !== 'detail_page') return order;
  if (!order.customerEmail || order.emailStatus === 'sent') return order;

  const emailPayload = await sendDetailPageResultEmail(order);
  const nextOrder = {
    ...order,
    emailStatus: 'sent',
    emailSentAt: new Date().toISOString(),
    emailError: null,
    emailPayload
  };
  db.orders.set(order.id, nextOrder);
  return nextOrder;
};

const buildAiImageResultPageUrl = (jobId) => {
  const base = getFirstEnv('PUBLIC_WEB_BASE_URL', 'WEB_BASE_URL') ?? 'https://manytool.net';
  try {
    const url = new URL('/ai-image-generator/', base);
    url.searchParams.set('jobId', jobId);
    return url.toString();
  } catch {
    return `https://manytool.net/ai-image-generator/?jobId=${encodeURIComponent(jobId)}`;
  }
};

const buildAbsoluteFileUrl = (relativePath) => {
  const base = getFirstEnv('PUBLIC_API_BASE_URL', 'API_BASE_URL') ?? 'https://api.manytool.net';
  try {
    return new URL(relativePath, base).toString();
  } catch {
    return `${base.replace(/\/+$/, '')}${relativePath}`;
  }
};

const sendAiImageResultEmail = async ({ order, job }) => {
  const resend = getResendConfig();
  if (!resend.apiKey || !resend.fromEmail) throw new Error('Resend is not configured');
  if (!order?.customerEmail) throw new Error('customer email is missing');
  if (!job?.imageUrl) throw new Error('ai image result is missing');

  const resultPageUrl = buildAiImageResultPageUrl(job.id);
  const imageUrl = buildAbsoluteFileUrl(job.imageUrl);
  const modeLabel = String(job.mode ?? 'ai image').trim();

  const response = await fetch(resendApiUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${resend.apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: resend.fromEmail,
      to: [order.customerEmail],
      subject: `[ManyTool] Your AI image is ready`,
      html: `
        <div style="font-family:Arial,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;line-height:1.7;color:#0f172a;">
          <h1 style="font-size:22px;margin:0 0 16px;">Your AI image is ready</h1>
          <p style="margin:0 0 10px;"><strong>Mode:</strong> ${modeLabel}</p>
          <p style="margin:0 0 20px;">Use the links below to open the result page or download the generated image directly.</p>
          <p style="margin:0 0 12px;">
            <a href="${resultPageUrl}" style="display:inline-block;background:#0f172a;color:#fff;text-decoration:none;padding:12px 18px;border-radius:999px;font-weight:700;">Open result page</a>
          </p>
          <p style="margin:0 0 22px;">
            <a href="${imageUrl}" style="display:inline-block;background:#2563eb;color:#fff;text-decoration:none;padding:12px 18px;border-radius:999px;font-weight:700;">Download image</a>
          </p>
          <p style="margin:0 0 6px;color:#475569;">Result page URL</p>
          <p style="margin:0 0 14px;color:#334155;word-break:break-all;">${resultPageUrl}</p>
          <p style="margin:0 0 6px;color:#475569;">Direct image URL</p>
          <p style="margin:0;color:#334155;word-break:break-all;">${imageUrl}</p>
        </div>
      `
    })
  });

  if (!response.ok) {
    const reason = await response.text();
    throw new Error(`resend email send failed: ${response.status} ${reason}`);
  }

  return response.json();
};

const sendAiImageResultEmailIfNeeded = async ({ order, job }) => {
  if (!order || !job?.imageUrl) return order;
  if (!order.customerEmail || order.aiImageEmailStatus === 'sent') return order;

  const emailPayload = await sendAiImageResultEmail({ order, job });
  const nextOrder = {
    ...order,
    aiImageEmailStatus: 'sent',
    aiImageEmailSentAt: new Date().toISOString(),
    aiImageEmailError: null,
    aiImageEmailPayload: emailPayload
  };
  db.orders.set(order.id, nextOrder);
  return nextOrder;
};

const buildAiPersonalColorResultPageUrl = (jobId) => {
  const base = getFirstEnv('PUBLIC_WEB_BASE_URL', 'WEB_BASE_URL') ?? 'https://manytool.net';
  try {
    const url = new URL('/ai-personal-color/', base);
    url.searchParams.set('jobId', jobId);
    return url.toString();
  } catch {
    return `https://manytool.net/ai-personal-color/?jobId=${encodeURIComponent(jobId)}`;
  }
};

const buildAiManseryeokResultPageUrl = (jobId) => {
  const base = getFirstEnv('PUBLIC_WEB_BASE_URL', 'WEB_BASE_URL') ?? 'https://manytool.net';
  try {
    const url = new URL('/ai-manseryeok/', base);
    url.searchParams.set('jobId', jobId);
    return url.toString();
  } catch {
    return `https://manytool.net/ai-manseryeok/?jobId=${encodeURIComponent(jobId)}`;
  }
};

const buildNamePremiumResultUrl = (orderId) => {
  const base = getFirstEnv('PUBLIC_WEB_BASE_URL', 'WEB_BASE_URL') ?? 'https://manytool.net';
  try {
    const url = new URL('/name-premium/', base);
    url.searchParams.set('orderId', orderId);
    return url.toString();
  } catch {
    return `https://manytool.net/name-premium/?orderId=${encodeURIComponent(orderId)}`;
  }
};

const getAiManseryeokJobPath = (jobId) => path.join(aiManseryeokJobDir, `${jobId}.json`);

const isAiManseryeokJobExpired = (job) => {
  const createdAt = new Date(job?.createdAt ?? 0).getTime();
  if (!Number.isFinite(createdAt) || createdAt <= 0) return true;
  return Date.now() - createdAt > AI_MANSERYEOK_RETENTION_MS;
};

const persistAiManseryeokJob = async (job) => {
  if (!job?.id) return;
  await fs.writeFile(getAiManseryeokJobPath(job.id), JSON.stringify(job, null, 2), 'utf-8');
};

const loadPersistedAiManseryeokJob = async (jobId) => {
  try {
    const raw = await fs.readFile(getAiManseryeokJobPath(jobId), 'utf-8');
    const parsed = JSON.parse(raw);
    if (isAiManseryeokJobExpired(parsed)) {
      await fs.rm(getAiManseryeokJobPath(jobId), { force: true });
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
};

const sendAiPersonalColorResultEmail = async ({ order, job }) => {
  const resend = getResendConfig();
  if (!resend.apiKey || !resend.fromEmail) throw new Error('Resend is not configured');
  if (!order?.customerEmail) throw new Error('customer email is missing');
  if (!job?.analysis?.summary) throw new Error('personal color analysis result is missing');

  const resultPageUrl = buildAiPersonalColorResultPageUrl(job.id);
  const season = String(job.analysis.toneLabel ?? job.analysis.season ?? '').trim() || '퍼스널컬러 결과';
  const response = await fetch(resendApiUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${resend.apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: resend.fromEmail,
      to: [order.customerEmail],
      subject: '[ManyTool] AI 퍼스널컬러 분석 결과가 준비되었습니다',
      html: `
        <div style="font-family:Arial,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;line-height:1.7;color:#0f172a;">
          <h1 style="font-size:22px;margin:0 0 16px;">AI 퍼스널컬러 분석 결과가 준비되었습니다</h1>
          <p style="margin:0 0 8px;"><strong>메인 톤:</strong> ${season}</p>
          <p style="margin:0 0 14px;"><strong>요약:</strong> ${job.analysis.summary}</p>
          <p style="margin:0 0 20px;">아래 버튼으로 결과 페이지에서 추천 컬러, 메이크업, 헤어 컬러 가이드를 다시 확인할 수 있습니다.</p>
          <p style="margin:0 0 22px;">
            <a href="${resultPageUrl}" style="display:inline-block;background:#0f172a;color:#fff;text-decoration:none;padding:12px 18px;border-radius:999px;font-weight:700;">결과 페이지 열기</a>
          </p>
          <p style="margin:0 0 6px;color:#475569;">결과 페이지 URL</p>
          <p style="margin:0;color:#334155;word-break:break-all;">${resultPageUrl}</p>
        </div>
      `
    })
  });

  if (!response.ok) {
    const reason = await response.text();
    throw new Error(`resend email send failed: ${response.status} ${reason}`);
  }

  return response.json();
};

const sendAiPersonalColorResultEmailIfNeeded = async ({ order, job }) => {
  if (!order || !job?.analysis?.summary) return order;
  if (!order.customerEmail || order.aiPersonalColorEmailStatus === 'sent') return order;

  const emailPayload = await sendAiPersonalColorResultEmail({ order, job });
  const nextOrder = {
    ...order,
    aiPersonalColorEmailStatus: 'sent',
    aiPersonalColorEmailSentAt: new Date().toISOString(),
    aiPersonalColorEmailError: null,
    aiPersonalColorEmailPayload: emailPayload
  };
  db.orders.set(order.id, nextOrder);
  return nextOrder;
};

const sendAiManseryeokResultEmail = async ({ order, job }) => {
  const resend = getResendConfig();
  if (!resend.apiKey || !resend.fromEmail) throw new Error('Resend is not configured');
  if (!order?.customerEmail) throw new Error('customer email is missing');
  if (!job?.analysis?.report?.summary) throw new Error('manseryeok analysis result is missing');

  const resultPageUrl = buildAiManseryeokResultPageUrl(job.id);
  const headline = String(job.analysis.report.headline ?? '').trim() || 'AI 만세력 사주팔자 정밀분석 결과';

  const response = await fetch(resendApiUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${resend.apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: resend.fromEmail,
      to: [order.customerEmail],
      subject: '[ManyTool] AI 만세력 사주팔자 정밀분석 결과가 준비되었습니다',
      html: `
        <div style="font-family:Arial,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;line-height:1.7;color:#0f172a;">
          <h1 style="font-size:22px;margin:0 0 16px;">AI 만세력 사주팔자 정밀분석 결과가 준비되었습니다</h1>
          <p style="margin:0 0 8px;"><strong>핵심 요약</strong> ${headline}</p>
          <p style="margin:0 0 14px;"><strong>해석 요약:</strong> ${job.analysis.report.summary}</p>
          <p style="margin:0 0 20px;">아래 버튼으로 이동하면 만세력 구성, 오행 분포, 해석 일관성, 재물운/관계운/직업 흐름까지 다시 확인할 수 있습니다.</p>
          <p style="margin:0 0 22px;">
            <a href="${resultPageUrl}" style="display:inline-block;background:#0f172a;color:#fff;text-decoration:none;padding:12px 18px;border-radius:999px;font-weight:700;">결과 페이지 열기</a>
          </p>
          <p style="margin:0 0 6px;color:#475569;">결과 페이지 URL</p>
          <p style="margin:0;color:#334155;word-break:break-all;">${resultPageUrl}</p>
        </div>
      `
    })
  });

  if (!response.ok) {
    const reason = await response.text();
    throw new Error(`resend email send failed: ${response.status} ${reason}`);
  }

  return response.json();
};

const sendAiManseryeokResultEmailIfNeeded = async ({ order, job }) => {
  if (!order || !job?.analysis?.report?.summary) return order;
  if (!order.customerEmail || order.aiManseryeokEmailStatus === 'sent') return order;

  const emailPayload = await sendAiManseryeokResultEmail({ order, job });
  const nextOrder = {
    ...order,
    aiManseryeokEmailStatus: 'sent',
    aiManseryeokEmailSentAt: new Date().toISOString(),
    aiManseryeokEmailError: null,
    aiManseryeokEmailPayload: emailPayload
  };
  db.orders.set(order.id, nextOrder);
  return nextOrder;
};

const sendNamePremiumResultEmail = async ({ order, currentName, recommendations }) => {
  const resend = getResendConfig();
  if (!resend.apiKey || !resend.fromEmail) throw new Error('Resend is not configured');
  if (!order?.customerEmail) throw new Error('customer email is missing');
  if (!Array.isArray(recommendations) || recommendations.length === 0) throw new Error('name premium recommendations are missing');

  const resultUrl = buildNamePremiumResultUrl(order.id);
  const currentSummary = currentName
    ? `<p style="margin:0 0 14px;"><strong>현재 이름 풀이</strong><br />${currentName}</p>`
    : '';
  const recommendationHtml = recommendations
    .slice(0, 6)
    .map((item, index) => {
      const reading = (item.parts ?? []).map((part) => part.meta?.reading).filter(Boolean).join('') || (item.given ?? []).join('');
      const meaning = (item.parts ?? []).map((part) => part.meta?.meaning).filter(Boolean).join(', ');
      return `
        <li style="margin:0 0 12px;">
          <strong>추천 ${index + 1}. ${reading} (${(item.given ?? []).join('')})</strong><br />
          점수 ${item.score} / ${item.grade}<br />
          ${meaning || '이름 의미 데이터 연결 중'}
        </li>
      `;
    })
    .join('');

  const response = await fetch(resendApiUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${resend.apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: resend.fromEmail,
      to: [order.customerEmail],
      subject: '[ManyTool] 프리미엄 이름분석 결과가 준비되었습니다',
      html: `
        <div style="font-family:Arial,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;line-height:1.7;color:#0f172a;">
          <h1 style="font-size:22px;margin:0 0 16px;">프리미엄 이름분석 결과가 준비되었습니다</h1>
          ${currentSummary}
          <p style="margin:0 0 8px;"><strong>개명추천 요약</strong></p>
          <ol style="padding-left:18px;margin:0 0 20px;">${recommendationHtml}</ol>
          <p style="margin:0 0 20px;">아래 버튼으로 돌아오면 이름풀이, 수리오행, AI 도사 평가, 추천 이유 전체를 다시 확인할 수 있습니다.</p>
          <p style="margin:0 0 22px;">
            <a href="${resultUrl}" style="display:inline-block;background:#0f172a;color:#fff;text-decoration:none;padding:12px 18px;border-radius:999px;font-weight:700;">프리미엄 결과 다시 보기</a>
          </p>
          <p style="margin:0;color:#334155;word-break:break-all;">${resultUrl}</p>
        </div>
      `
    })
  });

  if (!response.ok) {
    const reason = await response.text();
    throw new Error(`resend email send failed: ${response.status} ${reason}`);
  }

  return response.json();
};

const sendNamePremiumResultEmailIfNeeded = async ({ order, currentName, recommendations }) => {
  if (!order || !Array.isArray(recommendations) || recommendations.length === 0) return order;
  if (!order.customerEmail || order.aiNamePremiumEmailStatus === 'sent') return order;

  const emailPayload = await sendNamePremiumResultEmail({ order, currentName, recommendations });
  const nextOrder = {
    ...order,
    aiNamePremiumEmailStatus: 'sent',
    aiNamePremiumEmailSentAt: new Date().toISOString(),
    aiNamePremiumEmailError: null,
    aiNamePremiumEmailPayload: emailPayload
  };
  db.orders.set(order.id, nextOrder);
  return nextOrder;
};

const createPolarCheckout = async ({ order, productId, clientSessionId = null }) => {
  const accessToken = process.env.POLAR_ACCESS_TOKEN;
  if (!accessToken) {
    throw new Error('POLAR_ACCESS_TOKEN is missing');
  }
  if (!productId) {
    throw new Error(`Polar product id is missing for productType=${order.productType}`);
  }
  const successUrl = buildOrderReturnUrl(
    order.successUrl ?? process.env.POLAR_SUCCESS_URL ?? process.env.PUBLIC_WEB_BASE_URL ?? null,
    order.id
  );
  const returnUrl = buildOrderReturnUrl(
    order.returnUrl ?? process.env.POLAR_RETURN_URL ?? process.env.PUBLIC_WEB_BASE_URL ?? null,
    order.id
  );

  const payload = {
    products: [productId],
    metadata: {
      order_id: order.id,
      product_type: order.productType
    }
  };
  if (order.productType === 'detail_page' && Number.isFinite(Number(order.amount)) && Number(order.amount) > 0) {
    payload.amount = Math.round(Number(order.amount));
    payload.metadata.page_count = String(order?.detailPageRequest?.pageCount ?? '');
  }
  if (order.productType === 'donation' && Number.isFinite(Number(order.amount)) && Number(order.amount) > 0) {
    payload.amount = Math.round(Number(order.amount));
  }
  if (order.jobId) payload.metadata.job_id = order.jobId;
  if (successUrl) payload.success_url = successUrl;
  if (returnUrl) payload.return_url = returnUrl;
  if (clientSessionId) payload.external_customer_id = clientSessionId;

  const response = await fetch(polarCheckoutUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    const reason = await response.text();
    console.error('[manytool-payment] polar checkout create failed', response.status, reason.slice(0, 500));
    throw new Error('결제창을 열지 못했습니다. 잠시 후 다시 시도해 주세요.');
  }
  const checkout = await response.json();
  const checkoutId = checkout?.id ?? null;
  const checkoutSessionUrl = checkout?.url ?? null;
  if (!checkoutSessionUrl) {
    throw new Error('polar checkout url is missing');
  }
  return { checkoutId, checkoutUrl: checkoutSessionUrl };
};

const verifyPolarWebhook = (req) => {
  const secret = getFirstEnv('POLAR_WEBHOOK_SECRET');
  if (!secret) return;

  const encodedSecret = Buffer.from(secret, 'utf-8').toString('base64');
  const webhook = new Webhook(encodedSecret);
  webhook.verify(req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {})), {
    'webhook-id': req.get('webhook-id') ?? '',
    'webhook-signature': req.get('webhook-signature') ?? '',
    'webhook-timestamp': req.get('webhook-timestamp') ?? ''
  });
};

const resolveOrderIdFromWebhook = (payload) => (
  payload?.orderId
  ?? payload?.metadata?.order_id
  ?? payload?.metadata?.orderId
  ?? payload?.data?.metadata?.order_id
  ?? payload?.data?.metadata?.orderId
  ?? payload?.data?.checkout?.metadata?.order_id
  ?? payload?.data?.checkout?.metadata?.orderId
  ?? null
);

const resolvePaymentStatusFromWebhook = (payload) => {
  const eventType = String(payload?.type ?? '').toLowerCase();
  const rawStatus = String(payload?.status ?? payload?.data?.status ?? '').toLowerCase();
  if (eventType.includes('order.paid') || eventType.includes('checkout.succeeded')) return 'paid';
  if (eventType.includes('order.refunded')) return 'refunded';
  if (eventType.includes('checkout.expired')) return 'expired';
  if (eventType.includes('checkout.failed')) return 'failed';
  if (rawStatus === 'succeeded' || rawStatus === 'paid' || rawStatus === 'confirmed') return 'paid';
  if (rawStatus === 'refunded') return 'refunded';
  if (rawStatus === 'failed') return 'failed';
  if (rawStatus === 'expired') return 'expired';
  return 'pending';
};

const resolvePolarOrderIdFromWebhook = (payload) => {
  const eventType = String(payload?.type ?? '').toLowerCase();
  if (eventType.includes('order.')) {
    return payload?.data?.id ?? payload?.id ?? null;
  }
  return payload?.data?.order_id ?? payload?.order_id ?? null;
};

const createPolarRefund = async ({ order, reason = 'service_disruption' }) => {
  const accessToken = process.env.POLAR_ACCESS_TOKEN;
  if (!accessToken) throw new Error('POLAR_ACCESS_TOKEN is missing');
  if (!order?.polarOrderId) throw new Error('polar order id is missing');
  if (!Number.isFinite(Number(order.amount)) || Number(order.amount) <= 0) {
    throw new Error('refund amount is invalid');
  }

  const response = await fetch(`${polarServer}/v1/refunds`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      order_id: order.polarOrderId,
      reason,
      amount: Number(order.amount),
      comment: `Auto refund for manytool order ${order.id}`,
      metadata: {
        local_order_id: order.id,
        product_type: order.productType
      }
    })
  });

  if (!response.ok) {
    const reasonText = await response.text();
    console.error('[manytool-payment] polar refund create failed', response.status, reasonText.slice(0, 500));
    throw new Error('환불 처리에 실패했습니다. 잠시 후 다시 시도해 주세요.');
  }

  return response.json();
};

const autoRefundOrder = async (order, reason = 'service_disruption') => {
  if (order?.paymentMode === 'credits') {
    creditStore.restore(order.id);
    return { order: creditStore.order(order.id), attempted: true, refunded: true, refundStatus: 'succeeded' };
  }
  if (order?.paymentMode === 'nicepay' && order.status === 'paid' && order.refundStatus !== 'succeeded') {
    const config = getNicepayConfig();
    if (!config.ready || !order.nicepayTid) throw new Error('nicepay refund is not configured');
    const cancel = await cancelNicepayPayment({ order, config, reason });
    const result = cancel.data ?? {};
    const cancelled = cancel.ok
      && ['2001', '2211'].includes(result.ResultCode)
      && result.MID === config.mid
      && Number(result.CancelAmt) === order.amountKrw
      && verifyNicepayResultSignature({
        tid: result.TID, mid: result.MID, amt: result.CancelAmt,
        signature: result.Signature, merchantKey: config.merchantKey
      });
    if (!cancelled) throw new Error('nicepay cancel failed');
    const nextOrder = {
      ...order,
      status: 'refunded',
      refundedAt: new Date().toISOString(),
      refundId: result.TID ?? null,
      refundStatus: 'succeeded',
      refundError: null
    };
    db.orders.set(order.id, nextOrder);
    persistNicepayOrder(nextOrder);
    return { order: nextOrder, attempted: true, refunded: true, refundStatus: 'succeeded' };
  }
  if (!order || order.paymentMode !== 'polar') {
    return {
      order,
      attempted: false,
      refunded: false,
      refundStatus: order?.refundStatus ?? null
    };
  }
  if (order.status !== 'paid') {
    return {
      order,
      attempted: false,
      refunded: false,
      refundStatus: order.refundStatus ?? null
    };
  }
  if (order.status === 'refunded' || order.refundStatus === 'succeeded') {
    return {
      order,
      attempted: false,
      refunded: true,
      refundStatus: order.refundStatus ?? 'succeeded'
    };
  }

  const refund = await createPolarRefund({ order, reason });
  const refundStatus = String(refund?.status ?? 'pending').toLowerCase();
  const nextOrder = {
    ...order,
    status: refundStatus === 'succeeded' ? 'refunded' : order.status,
    refundedAt: refundStatus === 'succeeded' ? new Date().toISOString() : order.refundedAt ?? null,
    refundId: refund?.id ?? null,
    refundStatus,
    refundPayload: refund,
    refundError: null
  };
  db.orders.set(order.id, nextOrder);
  return {
    order: nextOrder,
    attempted: true,
    refunded: refundStatus === 'succeeded',
    refundStatus
  };
};

const fetchPolarCheckout = async (checkoutId) => {
  const accessToken = process.env.POLAR_ACCESS_TOKEN;
  if (!accessToken) throw new Error('POLAR_ACCESS_TOKEN is missing');
  if (!checkoutId) throw new Error('polar checkout id is missing');

  const response = await fetch(`${polarServer}/v1/checkouts/${checkoutId}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json'
    }
  });

  if (!response.ok) {
    const reasonText = await response.text();
    console.error('[manytool-payment] polar checkout get failed', response.status, reasonText.slice(0, 500));
    throw new Error('결제 상태를 확인하지 못했습니다.');
  }

  return response.json();
};

const resolveOrderStatusFromPolarCheckout = (checkout) => {
  const checkoutStatus = String(checkout?.status ?? '').toLowerCase();
  const paymentStatus = String(checkout?.payment_status ?? checkout?.paymentStatus ?? '').toLowerCase();
  const orderStatus = String(checkout?.order?.status ?? '').toLowerCase();

  if (checkoutStatus === 'succeeded' || paymentStatus === 'paid' || orderStatus === 'paid') {
    return 'paid';
  }
  if (checkoutStatus === 'expired') return 'expired';
  if (checkoutStatus === 'failed') return 'failed';
  return 'pending';
};

const refreshOrderFromPolarIfNeeded = async (order) => {
  if (!order || order.paymentMode !== 'polar' || order.status !== 'pending' || !order.polarCheckoutId) {
    return order;
  }

  try {
    const checkout = await fetchPolarCheckout(order.polarCheckoutId);
    const current = db.orders.get(order.id);
    if (current && current.status !== 'pending') return current;
    const nextStatus = resolveOrderStatusFromPolarCheckout(checkout);
    if (nextStatus === order.status) return order;

    const refreshed = {
      ...order,
      status: nextStatus,
      polarOrderId: order.polarOrderId ?? checkout?.order?.id ?? null,
      customerEmail: order.customerEmail ?? resolveCustomerEmail(checkout),
      paidAt: nextStatus === 'paid' ? order.paidAt ?? new Date().toISOString() : order.paidAt ?? null,
      polarCheckoutPayload: checkout
    };
    db.orders.set(order.id, refreshed);
    return refreshed;
  } catch {
    return order;
  }
};

app.post('/upload', upload.single('image'), async (req, res) => {
  try {
    if (!req.file?.buffer) {
      return res.status(400).json({ error: 'image file is required (field name: image)' });
    }
    if (!String(req.file.mimetype).startsWith('image/')) {
      return res.status(400).json({ error: 'only image uploads are allowed' });
    }
    const photoId = uuidv4();
    const ext = (req.file.mimetype ?? '').includes('png') ? 'png' : 'jpg';
    const fileName = `${photoId}.${ext}`;
    const filePath = path.join(originalDir, fileName);
    await fs.writeFile(filePath, req.file.buffer);
    let faceHint = null;
    if (typeof req.body.faceHint === 'string' && req.body.faceHint.trim()) {
      try {
        faceHint = JSON.parse(req.body.faceHint);
      } catch {}
    }

    db.photos.set(photoId, {
      id: photoId,
      sourceType: req.body.sourceType ?? 'upload',
      originalPath: filePath,
      faceHint,
      createdAt: new Date().toISOString()
    });

    return res.status(201).json({
      photoId,
      originalUrl: `/files/originals/${fileName}`
    });
  } catch (error) {
    return res.status(500).json({ error: `upload failed: ${error.message}` });
  }
});

app.post('/generate', async (req, res) => {
  const { photoId, toolType = 'id_photo', outfitType: requestedOutfitType = 'current', faceHint = null, provider = null } = req.body ?? {};
  let styling = {};
  const portrait = ['id_photo','headshot','passport_photo'].includes(toolType);
  if (toolType === 'headshot') {
    if (!isHeadshotEnabled()) return res.status(503).json({error:'프로필사진 서버가 준비되지 않았습니다.'});
    if (!['current','suit','smart'].includes(requestedOutfitType)) return res.status(400).json({error:'invalid outfit'});
    try { styling = {profileOptions:normalizeHeadshotOptions(req.body?.profileOptions)}; }
    catch (error) { return res.status(400).json({error:error.message}); }
  }
  if (toolType === 'id_photo') {
    try { styling = normalizeIdPhotoStyling(req.body ?? {}); }
    catch (error) { return res.status(400).json({ error: error.message }); }
  }
  const outfitType = styling.fullPackage ? 'suit' : requestedOutfitType;
  const orderId = typeof req.body?.orderId === 'string' ? req.body.orderId.trim() : '';
  if (['id_photo','passport_photo'].includes(toolType) && !isIdPhotoEnabled()) return res.status(503).json({ error: 'ID photo AI is unavailable' });
  if (['id_photo','passport_photo'].includes(toolType) && !['current', 'suit'].includes(outfitType)) return res.status(400).json({ error: 'invalid outfit' });
  if (!photoId) {
    return res.status(400).json({ error: 'photoId is required' });
  }
  if (paymentMode === 'polar' && !orderId) {
    logSecurityEvent('ai_photo_missing_order_id', {
      photoId,
      toolType,
      outfitType,
      ip: req.ip ?? null
    });
    return res.status(402).json({ error: 'payment required' });
  }
  const requestedProvider = normalizeRequestedProvider(provider);
  if (provider != null && !requestedProvider) {
    return res.status(400).json({ error: 'invalid provider' });
  }
  const photo = db.photos.get(photoId);
  if (!photo) {
    return res.status(404).json({ error: 'photo not found' });
  }

  const jobId = uuidv4();
  const job = {
    id: jobId,
    photoId,
    toolType,
    outfitType,
    ...styling,
    status: 'processing',
    candidates: [],
    createdAt: new Date().toISOString()
  };
  db.jobs.set(jobId, job);

  try {
    let order = null;
    if (paymentMode === 'polar' || db.orders.get(orderId)?.paymentMode === 'credits') {
      order = await ensureAiPhotoOrder(orderId);
      if (order.productType === 'headshot' && toolType !== 'headshot') {
        return res.status(402).json({ error: '이 주문은 프로필사진 생성에만 사용할 수 있습니다.' });
      }
      claimCreditExecution(req, order);
    }
    if (order?.id) {
      const active = db.jobs.get(db.orders.get(order.id)?.aiPhotoJobId);
      if (active && active.status !== 'failed') throw Object.assign(new Error('this order has already been used'), { statusCode: 409 });
      db.orders.set(order.id, { ...order, aiPhotoJobId: jobId });
    }
    if (portrait) {
      await persistJobSnapshot(job);
      req.creditAsync = Boolean(req.creditClaimed);
      res.status(202).json({ jobId, status: 'processing' });
    }
    const generation = await generateCandidatesWithProvider({
      inputPath: photo.originalPath,
      storageDir: generatedDir,
      jobId,
      toolType,
      outfitType,
      ...styling,
      faceHint: faceHint ?? photo.faceHint ?? null,
      cacheKey: photoId,
      requestedProvider
    });
    const generated = generation?.generated ?? [];

    const candidates = generated.map((item, index) => ({
      id: `${jobId}-${index + 1}`,
      variant: item.variant,
      imageUrl: `/files/generated/${path.basename(item.filePath)}`,
      identityScore: item.identityScore ?? null,
      regenerated: Boolean(item.regenerated),
      score: item.score ?? null,
      recommended: index === 0
    }));

    const completedJob = {
      ...job,
      status: 'done',
      candidates,
      pipelineReport: generation?.pipelineReport ?? null,
      completedAt: new Date().toISOString(),
      originalUrl: `/files/originals/${path.basename(photo.originalPath)}`
    };
    if (order?.id) {
      db.orders.set(order.id, {
        ...order,
        aiPhotoJobId: jobId,
        aiPhotoUsedAt: new Date().toISOString()
      });
    }
    await persistJobSnapshot(completedJob);
    if (req.creditAsync) creditStore.finish(req.creditClaimed, true);
    Object.assign(job, completedJob);
    if (res.headersSent) return;
    return res.status(201).json({
      jobId,
      status: job.status,
      candidates,
      pipelineReport: job.pipelineReport,
      requestedProvider: requestedProvider ?? getImageProvider(),
      resolvedProvider: resolveImageProvider(requestedProvider)
    });
  } catch (error) {
    if (req.creditAsync) {
      creditStore.finish(req.creditClaimed, false);
      job.creditRefunded = true;
    }
    job.status = 'failed';
    job.error = error.message;
    job.originalUrl = `/files/originals/${path.basename(photo.originalPath)}`;
    await persistJobSnapshot(job);
    if (res.headersSent) return;
    const statusCode = Number.isFinite(error?.statusCode) ? error.statusCode : 500;
    return res.status(statusCode).json({ error: statusCode === 402 ? 'payment required' : `generate failed: ${error.message}`, jobId });
  }
});

app.post('/ai-image-generator/generate', upload.single('image'), async (req, res) => {
  let restorePlayTestCredit;
  let releaseAccount;
  try {
    if (!req.file?.buffer) {
      return res.status(400).json({ error: 'image file is required (field name: image)' });
    }
    if (!String(req.file.mimetype).startsWith('image/')) {
      return res.status(400).json({ error: 'only image uploads are allowed' });
    }
    const mode = typeof req.body?.mode === 'string' ? req.body.mode.trim().toLowerCase() : '';
    if (!['figure', 'body', 'travel', 'europe', 'proofshot', 'kakao', 'instagram', 'hanbok', 'kimono', 'outfit', 'streamer', 'pethuman', 'hairstyle', 'interior', 'animation', 'modelcut', 'free'].includes(mode)) {
      return res.status(400).json({ error: 'mode must be figure, body, travel, europe, proofshot, kakao, instagram, hanbok, kimono, outfit, streamer, pethuman, hairstyle, interior, animation, modelcut, or free' });
    }
    const provider = typeof req.body?.provider === 'string' ? req.body.provider.trim().toLowerCase() : 'openai';
    if (!['openai', 'xai'].includes(provider)) {
      return res.status(400).json({ error: 'provider must be openai or xai' });
    }
    if (provider === 'openai' && !process.env.OPENAI_API_KEY?.trim()) {
      return res.status(503).json({ error: 'OPENAI_API_KEY is not configured' });
    }
    if (provider === 'xai' && !process.env.XAI_API_KEY?.trim()) {
      return res.status(503).json({ error: 'XAI_API_KEY is not configured' });
    }
    const userInput = sanitizeUserInput(req.body?.userInput ?? '');
    const orderId = typeof req.body?.orderId === 'string' ? req.body.orderId.trim() : '';
    const isPlayTest = req.body?.playTestRequest !== undefined;
    if (!orderId && !isPlayTest) return res.status(402).json({ error: '이미지 생성에 결제 또는 크레딧이 필요합니다.' });
    if (mode === 'free' && !userInput) return res.status(400).json({ error: '자유형 모드는 스타일 설명이 필요합니다.' });
    const metadata = await sharp(req.file.buffer, { limitInputPixels: 25000000 }).metadata().catch(() => null);
    const mimeTypes = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
    if (!metadata || !mimeTypes[metadata.format] || (metadata.pages ?? 1) > 1) {
      return res.status(400).json({ error: 'JPG, PNG, WebP 정지 이미지 파일을 업로드해 주세요.' });
    }
    let order = null;
    if (isPlayTest) {
      if (!playTestImageCredits) return res.status(503).json({ error: '테스트 지갑을 연결할 수 없습니다.' });
      if (orderId) return res.status(400).json({ error: '하나의 결제 방식만 선택해 주세요.' });
      restorePlayTestCredit = await playTestImageCredits.charge(req, email => {
        releaseAccount = aiImageLimits.start(email);
      });
    }

    if (orderId) {
      order = await refreshOrderFromPolarIfNeeded(db.orders.get(orderId));
      if (!order) {
        return res.status(404).json({ error: 'order not found' });
      }
      if (order.productType !== 'base') return res.status(400).json({ error: 'invalid order product type' });
      if (order.status !== 'paid' || !['credits', 'polar'].includes(order.paymentMode)) {
        return res.status(402).json({ error: 'payment required', status: order.status });
      }
      order = db.orders.get(orderId) ?? order;
      const existing = db.aiImageJobs.get(order.aiImageJobId);
      if (existing && existing.status !== 'failed') {
        return res.status(202).json({ ok: true, jobId: existing.id, status: existing.status });
      }
      if (order.paymentMode === 'polar' && order.aiImageJobId && !existing) {
        return res.status(409).json({ error: '기존 이미지 생성 요청을 확인해 주세요.' });
      }
      releaseAccount = aiImageLimits.start(normalizeEmail(order.customerEmail) || order.id);
      if (order.paymentMode === 'credits') {
        claimCreditExecution(req, order);
      }
    }

    const generationId = uuidv4();
    const job = {
      id: generationId,
      orderId: order?.id ?? null,
      provider,
      mode,
      userInput,
      status: 'queued',
      createdAt: new Date().toISOString(),
      startedAt: null,
      completedAt: null,
      imageUrl: null,
      prompt: null,
      revisedPrompt: null,
      error: null
    };
    db.aiImageJobs.set(generationId, job);
    if (order) {
      order = { ...order, aiImageJobId: generationId };
      db.orders.set(order.id, order);
    }

    void (async () => {
      job.status = 'processing';
      job.startedAt = new Date().toISOString();
      try {
        const generated = await generateAiImage({
          id: generationId,
          provider,
          mode,
          userInput,
          imageBuffer: req.file.buffer,
          mimeType: mimeTypes[metadata.format],
          originalFilename: req.file.originalname,
          outputDir: generatedDir,
          beforeProviderCall: aiImageLimits.reserveCall
        });
        job.status = 'done';
        job.completedAt = new Date().toISOString();
        job.provider = generated.provider;
        job.userInput = generated.userInput;
        job.prompt = generated.prompt;
        job.revisedPrompt = generated.revisedPrompt;
        job.imageUrl = `/files/generated/${generated.fileName}`;
        if (order?.id) {
          const nextOrder = {
            ...order,
            aiImageJobId: generationId,
            aiImageEmailStatus: order.aiImageEmailStatus === 'sent' ? 'sent' : 'pending',
            aiImageEmailError: null
          };
          db.orders.set(order.id, nextOrder);
          if (order.paymentMode === 'credits') creditStore.finish(order.id, true);
          await sendAiImageResultEmailIfNeeded({ order: nextOrder, job });
        }
      } catch (error) {
        job.completedAt = new Date().toISOString();
        job.error = error instanceof Error ? error.message : 'ai image generation failed';
        if (restorePlayTestCredit && !job.imageUrl) {
          try {
            await restorePlayTestCredit();
            job.creditRestored = true;
          }
          catch { console.error('[credits/play] could not restore image credits', generationId); }
        }
        if (order?.id) {
          const currentOrder = db.orders.get(order.id) ?? order;
          db.orders.set(order.id, {
            ...currentOrder,
            aiImageJobId: generationId,
            aiImageEmailStatus: 'failed',
            aiImageEmailError: job.error
          });
          if (order.paymentMode === 'credits') {
            try {
              creditStore.finish(order.id, Boolean(job.imageUrl));
              job.creditRestored = creditStore.state(order.id) === 'refunded';
            } catch (settlementError) {
              console.error('[ai-image] credit settlement failed', generationId, settlementError);
            }
          }
        }
      } finally {
        job.status = job.imageUrl ? 'done' : 'failed';
        releaseAccount?.(Boolean(job.imageUrl));
      }
    })();

    return res.status(202).json({
      ok: true,
      jobId: generationId,
      provider,
      mode,
      status: 'queued'
    });
  } catch (error) {
    releaseAccount?.();
    if (req.creditClaimed) creditStore.finish(req.creditClaimed, false);
    if (restorePlayTestCredit) {
      try { await restorePlayTestCredit(); }
      catch { console.error('[credits/play] could not restore image credits before queuing'); }
    }
    if (error.status) return res.status(error.status).json({ error: error.message });
    return res.status(500).json({ error: `ai image generate failed: ${error.message}` });
  }
});

app.post('/ai-calorie-calculator/analyze', upload.single('image'), async (req, res) => {
  let claimedOrderId = null;
  try {
    if (!req.file?.buffer) {
      return res.status(400).json({ error: 'image file is required (field name: image)' });
    }
    if (!String(req.file.mimetype).startsWith('image/')) {
      return res.status(400).json({ error: 'only image uploads are allowed' });
    }
    if (!process.env.OPENAI_API_KEY?.trim()) {
      return res.status(503).json({ error: 'OPENAI_API_KEY is not configured' });
    }

    const orderId = typeof req.body?.orderId === 'string' ? req.body.orderId.trim() : '';
    const order = await claimCalorieOrder(orderId);
    claimCreditExecution(req, order);
    claimedOrderId = order.id;

    const imageDataUrl = `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}`;
    const goal = typeof req.body?.goal === 'string' ? req.body.goal.trim() : 'maintain';
    const locale = typeof req.body?.locale === 'string' ? req.body.locale.trim().toLowerCase().slice(0, 2) : 'en';
    const analysis = await analyzeMealCalories({ imageDataUrl, goal, locale });

    // A photo with no food gives the buyer nothing, so the order stays usable for a retake.
    db.orders.set(order.id, {
      ...db.orders.get(order.id),
      calorieStatus: analysis.isFood === false ? 'retake' : 'done',
      calorieCompletedAt: new Date().toISOString()
    });

    return res.json({
      ok: true,
      orderId: order.id,
      analysis
    });
  } catch (error) {
    if (claimedOrderId) {
      db.orders.set(claimedOrderId, { ...db.orders.get(claimedOrderId), calorieStatus: 'failed', calorieError: error.message || 'analysis failed' });
    }
    if (error?.status) {
      logSecurityEvent('calorie_order_rejected', { reason: error.message, ip: req.ip ?? null });
    }
    return res.status(error?.status ?? 500).json({ error: error.message || 'analysis failed' });
  }
});

app.post('/ai-personal-color/analyze', upload.single('image'), async (req, res) => {
  let job = null;
  let orderIdForError = null;
  try {
    if (!req.file?.buffer) {
      return res.status(400).json({ error: 'image file is required (field name: image)' });
    }
    if (!String(req.file.mimetype).startsWith('image/')) {
      return res.status(400).json({ error: 'only image uploads are allowed' });
    }
    if (!process.env.OPENAI_API_KEY?.trim()) {
      return res.status(503).json({ error: 'OPENAI_API_KEY is not configured' });
    }

    const orderId = typeof req.body?.orderId === 'string' ? req.body.orderId.trim() : '';
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim() : '';
    const locale = typeof req.body?.locale === 'string' ? req.body.locale.trim().toLowerCase().slice(0, 2) : 'en';
    const order = await ensureAiPersonalColorOrder(orderId);
    claimCreditExecution(req, order);
    orderIdForError = order.id;
    const imageDataUrl = `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}`;

    const jobId = uuidv4();
    job = {
      id: jobId,
      orderId: order.id,
      status: 'processing',
      notes,
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      completedAt: null,
      analysis: null,
      error: null
    };
    db.aiPersonalColorJobs.set(jobId, job);

    const analysis = await analyzePersonalColor({ imageDataUrl, notes, locale });
    job.status = 'done';
    job.completedAt = new Date().toISOString();
    job.analysis = analysis;

    const nextOrder = {
      ...order,
      aiPersonalColorJobId: jobId,
      aiPersonalColorEmailStatus: order.aiPersonalColorEmailStatus === 'sent' ? 'sent' : 'pending',
      aiPersonalColorEmailError: null
    };
    db.orders.set(order.id, nextOrder);
    try {
      await sendAiPersonalColorResultEmailIfNeeded({ order: nextOrder, job });
    } catch (emailError) {
      db.orders.set(order.id, {
        ...nextOrder,
        aiPersonalColorEmailStatus: 'failed',
        aiPersonalColorEmailError: emailError instanceof Error ? emailError.message : 'email send failed'
      });
    }

    return res.json({
      ok: true,
      job: {
        id: job.id,
        orderId: job.orderId,
        status: job.status,
        createdAt: job.createdAt,
        startedAt: job.startedAt,
        completedAt: job.completedAt,
        analysis: job.analysis
      }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'analysis failed';
    if (job) {
      job.status = 'failed';
      job.completedAt = new Date().toISOString();
      job.error = message;
    }
    if (orderIdForError) {
      const currentOrder = db.orders.get(orderIdForError);
      if (currentOrder) {
        db.orders.set(orderIdForError, {
          ...currentOrder,
          aiPersonalColorJobId: job?.id ?? currentOrder.aiPersonalColorJobId ?? null,
          aiPersonalColorEmailStatus: currentOrder.aiPersonalColorEmailStatus ?? 'failed',
          aiPersonalColorEmailError: message
        });
      }
    }
    if (error?.status) return res.status(error.status).json({ error: message });
    if (message === 'orderId is required') return res.status(402).json({ error: message });
    if (message === 'order not found') return res.status(404).json({ error: message });
    if (message === 'invalid order product type') return res.status(400).json({ error: message });
    if (message === 'payment required') return res.status(402).json({ error: message });
    if (message === 'this order has already been used') return res.status(409).json({ error: message });
    return res.status(500).json({ error: message });
  }
});

app.post('/ai-manseryeok/analyze', async (req, res) => {
  let job = null;
  let orderIdForError = null;
  try {
    if (!process.env.OPENAI_API_KEY?.trim()) {
      return res.status(503).json({ error: 'OPENAI_API_KEY is not configured' });
    }

    const orderId = typeof req.body?.orderId === 'string' ? req.body.orderId.trim() : '';
    const birthDate = typeof req.body?.birthDate === 'string' ? req.body.birthDate.trim() : '';
    const birthTime = typeof req.body?.birthTime === 'string' ? req.body.birthTime.trim() : '';
    const calendarType = req.body?.calendarType === 'lunar' ? 'lunar' : 'solar';
    const isLeapMonth = Boolean(req.body?.isLeapMonth);
    const timeUnknown = Boolean(req.body?.timeUnknown);
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const locale = typeof req.body?.locale === 'string' ? req.body.locale.trim().toLowerCase() : 'ko';

    if (!birthDate) {
      return res.status(400).json({ error: 'birthDate is required' });
    }
    if (!timeUnknown && !birthTime) {
      return res.status(400).json({ error: 'birthTime is required when timeUnknown is false' });
    }

    const order = await ensureAiManseryeokOrder(orderId);
    claimCreditExecution(req, order);
    orderIdForError = order.id;

    const jobId = uuidv4();
    job = {
      id: jobId,
      orderId: order.id,
      status: 'processing',
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      completedAt: null,
      analysis: null,
      error: null
    };
    db.aiManseryeokJobs.set(jobId, job);

    const analysis = await analyzeSaju({
      name,
      birthDate,
      birthTime,
      calendarType,
      isLeapMonth,
      timeUnknown,
      locale
    });

    job.status = 'done';
    job.completedAt = new Date().toISOString();
    job.analysis = analysis;
    await persistAiManseryeokJob(job);

    const nextOrder = {
      ...order,
      aiManseryeokJobId: jobId,
      aiManseryeokEmailStatus: order.aiManseryeokEmailStatus === 'sent' ? 'sent' : 'pending',
      aiManseryeokEmailError: null
    };
    db.orders.set(order.id, nextOrder);

    try {
      await sendAiManseryeokResultEmailIfNeeded({ order: nextOrder, job });
    } catch (emailError) {
      db.orders.set(order.id, {
        ...nextOrder,
        aiManseryeokEmailStatus: 'failed',
        aiManseryeokEmailError: emailError instanceof Error ? emailError.message : 'email send failed'
      });
    }

    return res.json({
      ok: true,
      job: {
        id: job.id,
        orderId: job.orderId,
        status: job.status,
        createdAt: job.createdAt,
        startedAt: job.startedAt,
        completedAt: job.completedAt,
        analysis: job.analysis
      }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'analysis failed';
    if (job) {
      job.status = 'failed';
      job.completedAt = new Date().toISOString();
      job.error = message;
      await persistAiManseryeokJob(job);
    }
    if (orderIdForError) {
      const currentOrder = db.orders.get(orderIdForError);
      if (currentOrder) {
        db.orders.set(orderIdForError, {
          ...currentOrder,
          aiManseryeokJobId: job?.id ?? currentOrder.aiManseryeokJobId ?? null,
          aiManseryeokEmailStatus: currentOrder.aiManseryeokEmailStatus ?? 'failed',
          aiManseryeokEmailError: message
        });
      }
    }
    if (error?.status) return res.status(error.status).json({ error: message });
    if (message === 'orderId is required') return res.status(402).json({ error: message });
    if (message === 'order not found') return res.status(404).json({ error: message });
    if (message === 'invalid order product type') return res.status(400).json({ error: message });
    if (message === 'payment required') return res.status(402).json({ error: message });
    if (message === 'this order has already been used') return res.status(409).json({ error: message });
    return res.status(500).json({ error: message });
  }
});

app.post('/name-premium/analyze', async (req, res) => {
  try {
    const order = await ensureNamePremiumOrder(req.body?.orderId ?? null, req.body?.input ?? null);
    claimCreditExecution(req, order);
    const validation = validateNamingInput({
      surname: req.body?.surname,
      given: req.body?.given
    });

    if (!validation.valid) {
      return res.status(400).json(buildFallback({ error: validation.error }));
    }

    const { surname, given } = validation.value;
    const dataset = await getNamingDataset();
    const chars = [surname, ...given];
    const missingStrokeChars = chars.filter((char) => !dataset.strokeMap.has(char));

    if (missingStrokeChars.length > 0) {
      return res.status(404).json(buildFallback({
        error: '획수 데이터 없음',
        suggestion: getMissingStrokeSuggestion(chars, dataset.strokeMap, dataset.metaMap)
      }));
    }

    const surnameStroke = dataset.strokeMap.get(surname);
    const givenStrokes = given.map((char) => dataset.strokeMap.get(char));
    const grids = calculateFiveGrid({ surnameStroke, givenStrokes });
    const scoreResult = scoreFiveGrid(grids, dataset.luckMap);
    const report = buildNameExplanation({
      surname,
      given,
      grids,
      scoreResult,
      metaMap: dataset.metaMap
    });

    return res.json({
      ok: true,
      orderLock: order.namePremiumLock ?? null,
      input: {
        surname,
        given
      },
      grids,
      score: scoreResult.score,
      grade: scoreResult.grade,
      details: scoreResult.details,
      explanation: report.summary,
      report,
      parts: chars.map((char) => ({
        hanja: char,
        strokes: dataset.strokeMap.get(char) ?? null,
        meta: dataset.metaMap.get(char) ?? dataset.surnameMap.get(char) ?? null
      }))
    });
  } catch (error) {
    if (error instanceof Error && error.message === 'order not found') {
      return res.status(404).json(buildFallback({ error: error.message }));
    }
    if (error instanceof Error && error.message === 'invalid order product type') {
      return res.status(400).json(buildFallback({ error: error.message }));
    }
    if (error instanceof Error && error.message === 'payment required') {
      return res.status(402).json(buildFallback({ error: error.message }));
    }
    if (error instanceof Error && error.message === 'name premium input changed') {
      return res.status(409).json(buildFallback({ error: 'paid input changed. checkout is required again.' }));
    }
    return res.status(500).json(buildFallback({
      error: error instanceof Error ? error.message : 'name premium analyze failed'
    }));
  }
});

app.post('/name-premium/recommend', async (req, res) => {
  try {
    const order = await ensureNamePremiumOrder(req.body?.orderId ?? null, req.body?.input ?? null);
    claimCreditExecution(req, order);
    const validation = validateRecommendInput({
      surname: req.body?.surname,
      topK: req.body?.topK,
      givenLength: req.body?.givenLength
    });

    if (!validation.valid) {
      return res.status(400).json(buildFallback({ error: validation.error }));
    }

    const { surname, topK, givenLength } = validation.value;
    const dataset = await getNamingDataset();
    const surnameStroke = dataset.strokeMap.get(surname);

    if (!surnameStroke) {
      return res.status(404).json(buildFallback({
        error: '성씨 획수 데이터 없음',
        suggestion: getMissingStrokeSuggestion([surname], dataset.strokeMap, dataset.metaMap)
      }));
    }

    const recommendations = recommendNames({
      surname,
      surnameStroke,
      givenLength,
      topK,
      pool: dataset.pool,
      luckMap: dataset.luckMap,
      metaMap: dataset.metaMap
    });

    if (recommendations.length === 0) {
      return res.status(404).json(buildFallback({
        error: '추천 후보 없음',
        suggestion: 'name_pool.csv 또는 strokes.csv 데이터를 확장해 주세요.'
      }));
    }

    let mailedOrder = order;
    try {
      mailedOrder = await sendNamePremiumResultEmailIfNeeded({
        order,
        currentName: typeof req.body?.currentName === 'string' ? req.body.currentName.trim() : null,
        recommendations
      });
    } catch (emailError) {
      mailedOrder = {
        ...order,
        aiNamePremiumEmailStatus: 'failed',
        aiNamePremiumEmailError: emailError instanceof Error ? emailError.message : 'email send failed'
      };
      db.orders.set(order.id, mailedOrder);
    }

    return res.json({
      ok: true,
      orderLock: mailedOrder.namePremiumLock ?? null,
      input: {
        surname,
        topK,
        givenLength
      },
      recommendations,
      emailStatus: mailedOrder.aiNamePremiumEmailStatus ?? null,
      emailError: mailedOrder.aiNamePremiumEmailError ?? null,
      notices: [
        '현재는 단성 기준 추천만 지원합니다.',
        'luck81.csv의 31~81 구간은 seed 상태라 점수가 보수적으로 계산될 수 있습니다.'
      ]
    });
  } catch (error) {
    if (error instanceof Error && error.message === 'order not found') {
      return res.status(404).json(buildFallback({ error: error.message }));
    }
    if (error instanceof Error && error.message === 'invalid order product type') {
      return res.status(400).json(buildFallback({ error: error.message }));
    }
    if (error instanceof Error && error.message === 'payment required') {
      return res.status(402).json(buildFallback({ error: error.message }));
    }
    if (error instanceof Error && error.message === 'name premium input changed') {
      return res.status(409).json(buildFallback({ error: 'paid input changed. checkout is required again.' }));
    }
    return res.status(500).json(buildFallback({
      error: error instanceof Error ? error.message : 'name premium recommend failed'
    }));
  }
});

app.get('/ai-image-generator/job/:id', (req, res) => {
  const job = db.aiImageJobs.get(req.params.id);
  if (!job) {
    return res.status(404).json({ error: 'ai image job not found' });
  }
  return res.json({
    ok: true,
    job: getAiImageJobPayload(job)
  });
});

app.get('/ai-personal-color/job/:id', (req, res) => {
  const job = db.aiPersonalColorJobs.get(req.params.id);
  if (!job) {
    return res.status(404).json({ error: 'personal color job not found' });
  }
  return res.json({
    ok: true,
    job: {
      id: job.id,
      orderId: job.orderId,
      status: job.status,
      createdAt: job.createdAt,
      startedAt: job.startedAt ?? null,
      completedAt: job.completedAt ?? null,
      analysis: job.analysis ?? null,
      error: job.error ?? null
    }
  });
});

app.get('/ai-manseryeok/job/:id', async (req, res) => {
  let job = db.aiManseryeokJobs.get(req.params.id);
  if (!job) {
    job = await loadPersistedAiManseryeokJob(req.params.id);
    if (job) db.aiManseryeokJobs.set(job.id, job);
  }
  if (!job) {
    return res.status(404).json({ error: 'manseryeok job not found or expired' });
  }
  if (isAiManseryeokJobExpired(job)) {
    db.aiManseryeokJobs.delete(job.id);
    await fs.rm(getAiManseryeokJobPath(job.id), { force: true }).catch(() => {});
    return res.status(410).json({ error: 'manseryeok job expired' });
  }
  return res.json({
    ok: true,
    job: {
      id: job.id,
      orderId: job.orderId,
      status: job.status,
      createdAt: job.createdAt,
      startedAt: job.startedAt ?? null,
      completedAt: job.completedAt ?? null,
      analysis: job.analysis ?? null,
      error: job.error ?? null
    }
  });
});

app.post('/commerce/detail-page/generate', async (req, res) => {
  console.log('detail-page request', {
    productName: req.body?.productName ?? '',
    pageCount: req.body?.pageCount ?? '',
    imageCount: Array.isArray(req.body?.images) ? req.body.images.length : 0,
    origin: req.headers.origin ?? '',
    userAgent: req.headers['user-agent'] ?? ''
  });

  const {
    productName = '',
    price = '',
    audience = '',
    sellingPoints = '',
    prompt = '',
    theme = 'premium',
    pageCount = 7,
    pricing = null,
    images = []
  } = req.body ?? {};

  if (!String(productName).trim()) {
    return res.status(400).json({ error: 'productName is required' });
  }
  if (!Array.isArray(images) || images.length === 0) {
    return res.status(400).json({ error: 'at least one product image is required' });
  }

  try {
    const result = await generateCommerceDetailPage({
      productName: String(productName).trim(),
      price: String(price ?? '').trim(),
      audience: String(audience ?? '').trim(),
      sellingPoints: String(sellingPoints ?? '').trim(),
      prompt: String(prompt ?? '').trim(),
      theme: String(theme ?? 'premium').trim(),
      pageCount: Math.max(5, Math.min(20, Math.round(Number(pageCount) || 7))),
      pricing: pricing && typeof pricing === 'object' ? pricing : null,
      images
    });

    return res.status(201).json({
      ok: true,
      model: process.env.OPENAI_MODEL?.trim() || 'gpt-5-mini',
      result
    });
  } catch (error) {
    const message = error?.message ?? 'detail page generation failed';
    const status = message.includes('OPENAI_API_KEY is missing') ? 503 : 500;
    console.error('[commerce/detail-page/generate] generation failed:', error);
    return res.status(status).json({
      ok: false,
      error: {
        code: status === 503 ? 'OPENAI_NOT_CONFIGURED' : 'DETAIL_PAGE_GENERATION_FAILED',
        message
      }
    });
  }
});

app.post('/order/:id/detail-page', async (req, res) => {
  const order = await refreshOrderFromPolarIfNeeded(db.orders.get(req.params.id));
  if (!order) return res.status(404).json({ error: 'order not found' });
  if (order.productType !== 'detail_page') {
    return res.status(400).json({ error: 'order is not for detail_page' });
  }
  if (order.status !== 'paid') {
    return res.status(402).json({ error: 'payment required', status: order.status });
  }
  if (order.detailPageResult) {
    const mailedOrder = await sendDetailPageResultEmailIfNeeded(order);
    return res.json({
      ok: true,
      orderId: mailedOrder.id,
      status: mailedOrder.status,
      result: mailedOrder.detailPageResult,
      request: mailedOrder.detailPageRequest ?? null,
      emailStatus: mailedOrder.emailStatus ?? null
    });
  }

  const request = order.detailPageRequest;
  if (!request?.productName || !Array.isArray(request.images) || request.images.length === 0) {
    return res.status(400).json({ error: 'detail page request payload is missing' });
  }

  try {
    claimCreditExecution(req, order);
    const result = await generateCommerceDetailPage({
      productName: String(request.productName).trim(),
      price: String(request.price ?? '').trim(),
      audience: String(request.audience ?? '').trim(),
      sellingPoints: String(request.sellingPoints ?? '').trim(),
      prompt: String(request.prompt ?? '').trim(),
      theme: String(request.theme ?? 'premium').trim(),
      pageCount: Math.max(5, Math.min(20, Math.round(Number(request.pageCount) || 7))),
      pricing: request.pricing && typeof request.pricing === 'object' ? request.pricing : null,
      images: request.images
    });

    const nextOrder = {
      ...order,
      detailPageGenerationStatus: 'succeeded',
      detailPageGenerationError: null,
      detailPageResult: result,
      detailPageGeneratedAt: new Date().toISOString()
    };
    db.orders.set(order.id, nextOrder);
    const mailedOrder = await sendDetailPageResultEmailIfNeeded(nextOrder);

    return res.json({
      ok: true,
      orderId: mailedOrder.id,
      status: mailedOrder.status,
      result,
      request: mailedOrder.detailPageRequest ?? null,
      emailStatus: mailedOrder.emailStatus ?? null
    });
  } catch (error) {
    const message = error?.message ?? 'detail page generation failed';
    if (order.paymentMode === 'credits' && !req.creditClaimed) return res.status(error.status ?? 409).json({ error: message });
    const completedCreditOrder = order.paymentMode === 'credits' ? creditStore.order(order.id) : null;
    if (completedCreditOrder?.detailPageResult) {
      db.orders.set(order.id, { ...completedCreditOrder, emailStatus: 'failed', emailError: message });
      return res.json({ ok: true, orderId: order.id, status: 'paid', result: completedCreditOrder.detailPageResult, request: completedCreditOrder.detailPageRequest, emailStatus: 'failed' });
    }
    let failedOrder = {
      ...order,
      detailPageGenerationStatus: 'failed',
      detailPageGenerationError: message
    };
    db.orders.set(order.id, failedOrder);

    try {
      const refund = await autoRefundOrder(failedOrder, 'service_disruption');
      failedOrder = {
        ...refund.order,
        detailPageGenerationStatus: 'failed',
        detailPageGenerationError: message
      };
      db.orders.set(order.id, failedOrder);
      return res.status(500).json({
        ok: false,
        error: {
          code: 'DETAIL_PAGE_GENERATION_FAILED',
          message
        },
        orderId: order.id,
        refundStatus: failedOrder.refundStatus ?? null,
        refunded: failedOrder.status === 'refunded'
      });
    } catch (refundError) {
      const refundMessage = refundError?.message ?? 'refund failed';
      failedOrder = {
        ...failedOrder,
        refundStatus: 'failed',
        refundError: refundMessage
      };
      db.orders.set(order.id, failedOrder);
      return res.status(500).json({
        ok: false,
        error: {
          code: 'DETAIL_PAGE_GENERATION_FAILED',
          message
        },
        orderId: order.id,
        refundStatus: 'failed',
        refundError: refundMessage
      });
    }
  }
});

app.get('/job/:id', async (req, res) => {
  const job = db.jobs.get(req.params.id) ?? await loadPersistedJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'job not found' });
  return res.json(getJobPayload(job));
});

app.get('/jobs/summary', async (req, res) => {
  const limit = Math.max(1, Math.min(24, Number(req.query.limit ?? 6) || 6));
  const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : '';
  const flaggedOnly = String(req.query.flagged ?? '').toLowerCase() === 'true';
  const fallbackOnly = String(req.query.fallbackOnly ?? '').toLowerCase() === 'true';
  const toolFilter = typeof req.query.toolType === 'string' ? req.query.toolType.trim().toLowerCase() : '';
  const providerFilter = typeof req.query.provider === 'string' ? req.query.provider.trim().toLowerCase() : '';
  const sinceHours = Number(req.query.sinceHours ?? 0) || 0;

  const allItems = await loadAllJobSummaries();
  const filtered = applyJobSummaryFilters(allItems, {
    statusFilter,
    flaggedOnly,
    fallbackOnly,
    toolFilter,
    providerFilter,
    sinceHours
  });
  const flagged = filtered.filter((item) => Array.isArray(item.flags) && item.flags.length > 0);

  const byTool = new Map();
  const byProvider = new Map();
  filtered.forEach((item) => {
    const toolKey = item.toolType ?? 'unknown';
    const providerKey = item.resolvedProvider ?? item.requestedProvider ?? 'unknown';
    if (!byTool.has(toolKey)) {
      byTool.set(toolKey, { key: toolKey, total: 0, failed: 0, flagged: 0, fallback: 0, avgQualityScore: 0, avgIdentityScore: 0 });
    }
    if (!byProvider.has(providerKey)) {
      byProvider.set(providerKey, { key: providerKey, total: 0, failed: 0, flagged: 0, fallback: 0, avgQualityScore: 0, avgIdentityScore: 0 });
    }

    const toolEntry = byTool.get(toolKey);
    const providerEntry = byProvider.get(providerKey);
    const isFlagged = Array.isArray(item.flags) && item.flags.length > 0;
    const isFailed = item.status === 'failed';
    const isFallback = item.flags.includes('provider_fallback');
    toolEntry.total += 1;
    providerEntry.total += 1;
    if (isFlagged) {
      toolEntry.flagged += 1;
      providerEntry.flagged += 1;
    }
    if (isFailed) {
      toolEntry.failed += 1;
      providerEntry.failed += 1;
    }
    if (isFallback) {
      toolEntry.fallback += 1;
      providerEntry.fallback += 1;
    }
    toolEntry.avgQualityScore += Number(item.qualityScore ?? 0);
    toolEntry.avgIdentityScore += Number(item.identityScore ?? 0);
    providerEntry.avgQualityScore += Number(item.qualityScore ?? 0);
    providerEntry.avgIdentityScore += Number(item.identityScore ?? 0);
  });

  const finalizeAggregateRows = (rows) => [...rows.values()]
    .map((entry) => ({
      ...entry,
      avgQualityScore: entry.total ? Math.round((entry.avgQualityScore / entry.total) * 10) / 10 : 0,
      avgIdentityScore: entry.total ? Math.round((entry.avgIdentityScore / entry.total) * 10) / 10 : 0
    }))
    .sort((a, b) => b.flagged - a.flagged || b.failed - a.failed || b.total - a.total)
    .slice(0, limit);

  const qualityReasons = summarizeIssueCounts(flagged, (item) => item.qualityIssueCodes ?? []).slice(0, 6);
  const identityReasons = summarizeIssueCounts(flagged, (item) => [
    ...(item.identitySummary?.rejectedVariants ?? []).map((variant) => `rejected ${variant}`),
    ...(item.identitySummary?.regeneratedVariants ?? []).map((variant) => `regenerated ${variant}`)
  ]).slice(0, 6);

  return res.json({
    totals: {
      jobs: filtered.length,
      flagged: flagged.length,
      failed: filtered.filter((item) => item.status === 'failed').length,
      fallback: filtered.filter((item) => item.flags.includes('provider_fallback')).length,
      avgQualityScore: filtered.length
        ? Math.round((filtered.reduce((sum, item) => sum + Number(item.qualityScore ?? 0), 0) / filtered.length) * 10) / 10
        : 0,
      avgIdentityScore: filtered.length
        ? Math.round((filtered.reduce((sum, item) => sum + Number(item.identityScore ?? 0), 0) / filtered.length) * 10) / 10
        : 0
    },
    topTools: finalizeAggregateRows(byTool),
    topProviders: finalizeAggregateRows(byProvider),
    topQualityReasons: qualityReasons,
    topIdentityReasons: identityReasons,
    latestFlagged: flagged.slice(0, limit),
    filters: {
      limit,
      status: statusFilter || null,
      flagged: flaggedOnly,
      fallbackOnly,
      toolType: toolFilter || null,
      provider: providerFilter || null,
      sinceHours: sinceHours > 0 ? sinceHours : null
    }
  });
});

app.get('/jobs/recent', async (req, res) => {
  const limit = Math.max(1, Math.min(100, Number(req.query.limit ?? 20) || 20));
  const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : '';
  const flaggedOnly = String(req.query.flagged ?? '').toLowerCase() === 'true';
  const fallbackOnly = String(req.query.fallbackOnly ?? '').toLowerCase() === 'true';
  const toolFilter = typeof req.query.toolType === 'string' ? req.query.toolType.trim().toLowerCase() : '';
  const providerFilter = typeof req.query.provider === 'string' ? req.query.provider.trim().toLowerCase() : '';
  const sinceHours = Number(req.query.sinceHours ?? 0) || 0;

  let items = await loadAllJobSummaries();
  items = applyJobSummaryFilters(items, {
    statusFilter,
    flaggedOnly,
    fallbackOnly,
    toolFilter,
    providerFilter,
    sinceHours
  });

  const sliced = items.slice(0, limit);
  const stats = {
    total: items.length,
    failed: items.filter((item) => item.status === 'failed').length,
    lowQuality: items.filter((item) => item.flags.includes('low_quality')).length,
    lowIdentity: items.filter((item) => item.flags.includes('low_identity')).length,
    providerFallback: items.filter((item) => item.flags.includes('provider_fallback')).length
  };

  return res.json({
    items: sliced,
    stats,
    filters: {
      limit,
      status: statusFilter || null,
      flagged: flaggedOnly,
      fallbackOnly,
      toolType: toolFilter || null,
      provider: providerFilter || null,
      sinceHours: sinceHours > 0 ? sinceHours : null
    }
  });
});

app.get('/jobs/alerts', async (req, res) => {
  const sinceHours = Number(req.query.sinceHours ?? 0) || 0;
  const fallbackOnly = String(req.query.fallbackOnly ?? '').toLowerCase() === 'true';
  const providerFilter = typeof req.query.provider === 'string' ? req.query.provider.trim().toLowerCase() : '';
  const memoryJobs = Array.from(db.jobs.values());
  const persistedJobs = await loadPersistedRecentJobs();
  const deduped = new Map();
  [...persistedJobs, ...memoryJobs].forEach((item) => {
    if (item?.id) deduped.set(item.id, item);
  });

  const summaries = Array.from(deduped.values())
    .sort((a, b) => new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime())
    .map(toJobSummary);

  const filteredSummaries = applySinceHoursFilter(summaries, sinceHours);

  const flagged = filteredSummaries.filter((item) => {
    if (!Array.isArray(item.flags) || !item.flags.length) return false;
    if (providerFilter && String(item.resolvedProvider ?? item.provider ?? '').toLowerCase() !== providerFilter) return false;
    if (fallbackOnly) return item.flags.includes('provider_fallback');
    return true;
  });
  const toolBreakdown = {};
  const providerBreakdown = {};

  flagged.forEach((item) => {
    const tool = item.toolType ?? 'unknown';
    const provider = item.resolvedProvider ?? 'unknown';
    toolBreakdown[tool] ??= { total: 0, failed: 0, lowQuality: 0, lowIdentity: 0 };
    providerBreakdown[provider] ??= { total: 0, fallback: 0, lowQuality: 0 };
    toolBreakdown[tool].total += 1;
    providerBreakdown[provider].total += 1;
    if (item.flags.includes('failed')) toolBreakdown[tool].failed += 1;
    if (item.flags.includes('low_quality')) {
      toolBreakdown[tool].lowQuality += 1;
      providerBreakdown[provider].lowQuality += 1;
    }
    if (item.flags.includes('low_identity')) toolBreakdown[tool].lowIdentity += 1;
    if (item.flags.includes('provider_fallback')) providerBreakdown[provider].fallback += 1;
  });

  return res.json({
    totalJobs: filteredSummaries.length,
    totalFlagged: flagged.length,
    latestFlagged: flagged.slice(0, 12),
    toolBreakdown,
    providerBreakdown,
    sinceHours: sinceHours > 0 ? sinceHours : null,
    fallbackOnly,
    provider: providerFilter || null
  });
});


// --- NICEPAY (PAYMENT_MODE=nicepay) ---------------------------------------
const nicepayOrderStore = createNicepayOrderStore(
  path.resolve(process.env.NICEPAY_ORDERS_PATH || path.join(thisDir, '..', 'private-payment-data', 'nicepay-orders.json'))
);
for (const saved of nicepayOrderStore.all()) {
  if (saved?.id && !db.orders.has(saved.id)) db.orders.set(saved.id, saved);
}
const persistNicepayOrder = (order) => {
  if (order?.paymentMode !== 'nicepay') return;
  try {
    nicepayOrderStore.save(order);
  } catch (error) {
    console.error('[manytool-payment] nicepay order persist failed', error.message);
  }
};
const findOrderByNicepayMoid = (moid) => {
  for (const order of db.orders.values()) {
    if (order?.nicepayMoid && order.nicepayMoid === moid) return order;
  }
  return null;
};
const nicepayRedirectUrl = (order, paymentState) => {
  const base = order.successUrl ?? order.returnUrl ?? process.env.PUBLIC_WEB_BASE_URL ?? 'https://manytool.net';
  try {
    const url = new URL(base);
    url.searchParams.set('orderId', order.id);
    url.searchParams.set('payment', paymentState);
    return url.toString();
  } catch {
    return `https://manytool.net/?orderId=${encodeURIComponent(order.id)}&payment=${paymentState}`;
  }
};

app.get('/nicepay/pay/:orderId', (req, res) => {
  const config = getNicepayConfig();
  const order = db.orders.get(req.params.orderId);
  if (!order || order.paymentMode !== 'nicepay' || order.status !== 'pending' || !config.ready) {
    return res.status(404).type('html').send('<!doctype html><html lang="ko"><meta charset="utf-8"><body><p>결제 정보를 찾을 수 없습니다. 상품 화면에서 다시 시도해 주세요.</p></body></html>');
  }
  const fields = buildNicepayWindowFields({ order, config });
  res.set('Cache-Control', 'no-store');
  return res.type('html').send(renderNicepayPayPage({
    fields,
    cancelUrl: nicepayRedirectUrl(order, 'cancelled')
  }));
});

app.post('/nicepay/return', async (req, res) => {
  const config = getNicepayConfig();
  const auth = req.body ?? {};
  const order = typeof auth.Moid === 'string' ? findOrderByNicepayMoid(auth.Moid) : null;
  if (!order || order.paymentMode !== 'nicepay') {
    return res.status(400).type('html').send('<!doctype html><html lang="ko"><meta charset="utf-8"><body><p>주문 정보를 확인할 수 없습니다.</p></body></html>');
  }
  const fail = (status, code) => {
    if (order.status === 'pending') {
      order.status = status;
      order.nicepayResultCode = code ?? null;
      db.orders.set(order.id, order);
      persistNicepayOrder(order);
    }
    return res.redirect(303, nicepayRedirectUrl(order, status === 'cancelled' ? 'cancelled' : 'failed'));
  };
  if (order.status === 'paid') return res.redirect(303, nicepayRedirectUrl(order, 'paid'));
  if (!config.ready) return fail('failed', 'config');
  if (auth.AuthResultCode !== '0000') {
    console.warn('[manytool-payment] nicepay auth failed', auth.AuthResultCode);
    return fail('failed', auth.AuthResultCode);
  }
  const amt = Number(auth.Amt);
  const verified = auth.MID === config.mid
    && Number.isInteger(amt) && amt === order.amountKrw
    && typeof auth.AuthToken === 'string' && auth.AuthToken.length > 0
    && typeof auth.TxTid === 'string' && auth.TxTid.length > 0
    && isAllowedNicepayUrl(auth.NextAppURL)
    && verifyNicepayAuthSignature({
      authToken: auth.AuthToken, mid: auth.MID, amt: auth.Amt,
      signature: auth.Signature, merchantKey: config.merchantKey
    });
  if (!verified) {
    console.warn('[manytool-payment] nicepay auth verification failed', order.id);
    return fail('failed', 'verify');
  }

  let approval;
  try {
    approval = await approveNicepayPayment({ auth, config });
  } catch (error) {
    // Approval response unknown: net-cancel so PG and local state cannot diverge.
    console.error('[manytool-payment] nicepay approval request failed', error.message);
    await netCancelNicepayPayment({ auth, config }).catch(() => null);
    return fail('failed', 'approval-network');
  }
  const result = approval.data ?? {};
  const successCode = NICEPAY_SUCCESS_CODES[config.payMethod];
  const approved = approval.ok
    && result.ResultCode === successCode
    && result.MID === config.mid
    && result.Moid === order.nicepayMoid
    && Number(result.Amt) === order.amountKrw
    && typeof result.TID === 'string' && result.TID.length > 0
    && verifyNicepayResultSignature({
      tid: result.TID, mid: result.MID, amt: result.Amt,
      signature: result.Signature, merchantKey: config.merchantKey
    });
  if (!approved) {
    console.warn('[manytool-payment] nicepay approval failed', result.ResultCode ?? approval.status);
    if (approval.ok && result.ResultCode === successCode) {
      // Approved at PG but failed local verification: net-cancel to be safe.
      await netCancelNicepayPayment({ auth, config }).catch(() => null);
    }
    return fail('failed', result.ResultCode ?? 'approval');
  }

  order.status = 'paid';
  order.paidAt = new Date().toISOString();
  order.nicepayTid = result.TID;
  order.nicepayAuthCode = result.AuthCode ?? null;
  order.nicepayResultCode = result.ResultCode;
  order.nicepayPayMethod = result.PayMethod ?? config.payMethod;
  db.orders.set(order.id, order);
  persistNicepayOrder(order);
  // Admin notification; failure must never affect the paid order/redirect.
  if (order.adminNotifyStatus !== 'sent') {
    sendPaymentNotifyEmail({
      order,
      resend: getResendConfig(),
      to: getFirstEnv('PAYMENT_NOTIFY_EMAIL', 'ADMIN_NOTIFY_EMAIL') ?? 'support@manytool.net',
    }).then((result) => {
      order.adminNotifyStatus = result.skipped ? 'skipped' : 'sent';
      order.adminNotifyAt = new Date().toISOString();
      db.orders.set(order.id, order);
      persistNicepayOrder(order);
    }).catch((error) => {
      order.adminNotifyStatus = 'failed';
      console.error('[manytool-payment] payment notify email failed', error.message);
      db.orders.set(order.id, order);
      persistNicepayOrder(order);
    });
  }
  return res.redirect(303, nicepayRedirectUrl(order, 'paid'));
});

app.post('/checkout', async (req, res) => {
  const {
    productType = 'add2',
    amount = 0,
    currency = 'KRW',
    customerEmail = null,
    jobId = null,
    provider = 'polar',
    clientSessionId = null,
    successUrl = null,
    returnUrl = null,
    detailPageRequest = null
  } = req.body ?? {};

  if (paymentMode !== 'nicepay' && (!Number.isFinite(Number(amount)) || Number(amount) <= 0)) {
    return res.status(400).json({ error: 'valid amount is required' });
  }

  const orderId = uuidv4();
  const order = {
    id: orderId,
    productType,
    amount: Number(amount),
    currency,
    jobId,
    videoJobId: null,
    aiImageJobId: null,
    aiPhotoJobId: null,
    aiPhotoUsedAt: null,
    aiPersonalColorJobId: null,
    aiManseryeokJobId: null,
    provider,
    status: paymentMode === 'mock' ? 'paid' : 'pending',
    paymentMode,
    polarCheckoutId: null,
    checkoutUrl: null,
    amountKrw: null,
    nicepayMoid: null,
    nicepayTid: null,
    nicepayAuthCode: null,
    nicepayResultCode: null,
    nicepayPayMethod: null,
    createdAt: new Date().toISOString(),
    paidAt: null,
    refundedAt: null,
    successUrl: typeof successUrl === 'string' ? successUrl.trim() || null : null,
    returnUrl: typeof returnUrl === 'string' ? returnUrl.trim() || null : null,
    detailPageRequest: productType === 'detail_page' && detailPageRequest && typeof detailPageRequest === 'object'
      ? detailPageRequest
      : null,
    detailPageResult: null,
    detailPageGeneratedAt: null,
    detailPageGenerationStatus: 'pending',
    detailPageGenerationError: null,
    customerEmail: typeof customerEmail === 'string' ? customerEmail.trim() || null : null,
    emailStatus: null,
    emailSentAt: null,
    emailError: null,
    emailPayload: null,
    aiImageEmailStatus: null,
    aiImageEmailSentAt: null,
    aiImageEmailError: null,
    aiImageEmailPayload: null,
    aiPersonalColorEmailStatus: null,
    aiPersonalColorEmailSentAt: null,
    aiPersonalColorEmailError: null,
    aiPersonalColorEmailPayload: null,
    aiManseryeokEmailStatus: null,
    aiManseryeokEmailSentAt: null,
    aiManseryeokEmailError: null,
    aiManseryeokEmailPayload: null,
    aiNamePremiumEmailStatus: null,
    aiNamePremiumEmailSentAt: null,
    aiNamePremiumEmailError: null,
    aiNamePremiumEmailPayload: null,
    namePremiumLock: null,
    namePremiumLockedAt: null,
    refundId: null,
    refundStatus: null,
    refundPayload: null,
    refundError: null
  };
  db.orders.set(orderId, order);

  try {
    if (paymentMode === 'nicepay') {
      const config = getNicepayConfig();
      if (!config.ready) throw new Error('결제 설정을 확인 중입니다. 잠시 후 다시 시도해 주세요.');
      const amountKrw = resolveNicepayPriceKrw(order);
      if (!amountKrw) throw new Error('이 상품은 카드결제 준비 중입니다.');
      order.amountKrw = amountKrw;
      order.amount = amountKrw;
      order.currency = 'KRW';
      order.provider = 'nicepay';
      order.nicepayMoid = nicepayMoidForOrder(order.id);
      order.checkoutUrl = `${config.apiBase}/nicepay/pay/${order.id}`;
      order.status = 'pending';
      db.orders.set(orderId, order);
      persistNicepayOrder(order);
    } else if (paymentMode === 'polar') {
      const productId = productType === 'detail_page'
        ? getDetailPageTierProductId(order.detailPageRequest?.pageCount)
        : getPolarProductIdByType(productType);
      const polarCheckout = await createPolarCheckout({ order, productId, clientSessionId });
      order.polarCheckoutId = polarCheckout.checkoutId;
      order.checkoutUrl = polarCheckout.checkoutUrl;
      order.status = 'pending';
      db.orders.set(orderId, order);
    }

    return res.status(201).json({
      orderId: order.id,
      status: order.status,
      paymentMode,
      amount: order.amount,
      currency: order.currency,
      paid: order.status === 'paid',
      checkoutUrl: order.checkoutUrl,
      ...(paymentMode === 'nicepay' ? { amountKrw: order.amountKrw } : {})
    });
  } catch (error) {
    order.status = 'failed';
    order.error = error.message;
    db.orders.set(orderId, order);
    persistNicepayOrder(order);
    const clientError = /[가-힣]/.test(error.message)
      ? error.message
      : '결제창을 열지 못했습니다. 잠시 후 다시 시도해 주세요.';
    return res.status(500).json({ error: clientError, orderId: order.id, status: order.status });
  }
});

app.post('/payment/webhook', (req, res) => {
  try {
    verifyPolarWebhook(req);
  } catch {
    const insecureToken = process.env.POLAR_WEBHOOK_INSECURE_TOKEN;
    if (insecureToken) {
      const received = req.get('x-manytool-webhook-token');
      if (!received || received !== insecureToken) {
        return res.status(401).json({ error: 'invalid webhook token' });
      }
    } else {
      return res.status(401).json({ error: 'invalid webhook signature' });
    }
  }

  const payload = req.body ?? {};
  const orderId = resolveOrderIdFromWebhook(payload);
  if (!orderId) {
    return res.status(400).json({ error: 'order_id is missing in webhook payload metadata' });
  }

  const current = db.orders.get(orderId);
  if (!current) {
    return res.status(404).json({ error: 'order not found' });
  }

  if (current.paymentMode === 'credits') return res.status(400).json({ error: 'credit orders cannot be changed by payment webhooks' });

  const status = resolvePaymentStatusFromWebhook(payload);
  const next = {
    ...current,
    status,
    polarOrderId: current.polarOrderId ?? resolvePolarOrderIdFromWebhook(payload),
    customerEmail: current.customerEmail ?? resolveCustomerEmail(payload),
    paidAt: status === 'paid' ? new Date().toISOString() : current.paidAt ?? null,
    refundedAt: status === 'refunded' ? new Date().toISOString() : current.refundedAt ?? null,
    payload
  };
  db.orders.set(orderId, next);
  return res.json({ ok: true, orderId, status });
});

app.post('/refund', async (req, res) => {
  const { orderId, reason = 'service_disruption' } = req.body ?? {};
  if (!orderId) {
    return res.status(400).json({ error: 'orderId is required' });
  }

  const order = db.orders.get(orderId);
  if (!order) {
    return res.status(404).json({ error: 'order not found' });
  }
  if (order.paymentMode === 'credits') return res.status(400).json({ error: 'use authenticated /credits/cancel for unused credit orders' });
  if (order.status === 'refunded' || order.refundStatus === 'succeeded') {
    return res.json({
      ok: true,
      orderId,
      status: order.status,
      refundStatus: order.refundStatus ?? 'succeeded',
      refundId: order.refundId ?? null
    });
  }
  if (order.status !== 'paid') {
    return res.status(409).json({ error: 'only paid orders can be refunded', status: order.status });
  }

  try {
    if (order.paymentMode === 'nicepay') {
      const config = getNicepayConfig();
      if (!config.ready || !order.nicepayTid) {
        return res.status(500).json({ error: '환불 처리에 실패했습니다. 잠시 후 다시 시도해 주세요.', orderId, refundStatus: 'failed' });
      }
      const cancel = await cancelNicepayPayment({ order, config, reason });
      const result = cancel.data ?? {};
      const cancelled = cancel.ok
        && ['2001', '2211'].includes(result.ResultCode)
        && result.MID === config.mid
        && Number(result.CancelAmt) === order.amountKrw
        && verifyNicepayResultSignature({
          tid: result.TID, mid: result.MID, amt: result.CancelAmt,
          signature: result.Signature, merchantKey: config.merchantKey
        });
      if (!cancelled) {
        console.warn('[manytool-payment] nicepay cancel failed', result.ResultCode ?? cancel.status);
        return res.status(500).json({ error: '환불 처리에 실패했습니다. 잠시 후 다시 시도해 주세요.', orderId, refundStatus: 'failed' });
      }
      const next = {
        ...order,
        status: 'refunded',
        refundedAt: new Date().toISOString(),
        refundId: result.TID ?? null,
        refundStatus: 'succeeded'
      };
      db.orders.set(orderId, next);
      persistNicepayOrder(next);
      return res.json({ ok: true, orderId, status: next.status, refundStatus: 'succeeded', refundId: next.refundId });
    }
    const refund = await createPolarRefund({ order, reason });
    const refundStatus = String(refund?.status ?? 'pending').toLowerCase();
    const next = {
      ...order,
      status: refundStatus === 'succeeded' ? 'refunded' : order.status,
      refundedAt: refundStatus === 'succeeded' ? new Date().toISOString() : order.refundedAt ?? null,
      refundId: refund?.id ?? null,
      refundStatus,
      refundPayload: refund
    };
    db.orders.set(orderId, next);
    return res.json({
      ok: true,
      orderId,
      status: next.status,
      refundStatus,
      refundId: next.refundId
    });
  } catch (error) {
    const next = {
      ...order,
      refundStatus: 'failed',
      refundError: error.message
    };
    db.orders.set(orderId, next);
    return res.status(500).json({ error: '환불 처리에 실패했습니다. 잠시 후 다시 시도해 주세요.', orderId, refundStatus: 'failed' });
  }
});

app.get('/order/:id', async (req, res) => {
  const current = db.orders.get(req.params.id);
  const order = await refreshOrderFromPolarIfNeeded(current);
  if (!order) return res.status(404).json({ error: 'order not found' });
  const {
    payload, polarCheckoutPayload, refundPayload, emailPayload,
    aiImageEmailPayload, aiPersonalColorEmailPayload,
    aiManseryeokEmailPayload, aiNamePremiumEmailPayload, error,
    ...publicOrder
  } = order;
  return res.json(publicOrder);
});

app.get('/download/:candidateId', (req, res) => {
  const candidateId = req.params.candidateId;
  for (const job of db.jobs.values()) {
    const candidate = job.candidates.find((item) => item.id === candidateId);
    if (candidate) {
      const filePath = path.join(rootDir, candidate.imageUrl.replace('/files/', ''));
      return res.download(filePath);
    }
  }
  return res.status(404).json({ error: 'candidate not found' });
});

app.use((err, req, res, _next) => {
  if (err?.code === 'LIMIT_FILE_SIZE') {
    const isVideo = req.path.startsWith('/video/');
    const maxMb = Math.round((isVideo ? VIDEO_MAX_BYTES : IMAGE_MAX_BYTES) / (1024 * 1024));
    return res.status(413).json({ error: `file too large (max ${maxMb}MB${isVideo ? ' for video uploads' : ''})` });
  }
  // body-parser/multer mark client mistakes (malformed JSON, bad multipart) as exposable 4xx errors.
  if (err?.expose && err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({ error: err.type === 'entity.parse.failed' ? 'invalid JSON body' : err.message });
  }
  return res.status(500).json({ error: 'internal server error' });
});

app.listen(port, () => {
  // eslint-disable-next-line no-console
  console.log(`[manytool-node-api] listening on http://127.0.0.1:${port}`);
});
