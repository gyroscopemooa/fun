import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { JWT } from 'google-auth-library';
import { PostgresPlayLedger, playTestWallet } from './postgres-play-ledger.js';

const products = new Map([1, 5, 10, 100].map(credits => [`credits_${credits}`, credits]));
const sessionToken = req => /(?:^|;\s*)manytool_credit_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
const fail = (message, status) => Object.assign(new Error(message), { status });
const publisherBase = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications';

export function createPostgresPlayPublisher({ file, packageName, fetcher = fetch }) {
  let auth;
  async function request(path, method = 'GET') {
    if (!auth) {
      const credentials = JSON.parse(await readFile(file, 'utf8'));
      if (credentials.type !== 'service_account' || !credentials.client_email || !credentials.private_key) {
        throw new Error('Invalid Play service account');
      }
      auth = new JWT({ email: credentials.client_email, key: credentials.private_key, scopes: ['https://www.googleapis.com/auth/androidpublisher'] });
    }
    const { token } = await auth.getAccessToken();
    const response = await fetcher(`${publisherBase}/${encodeURIComponent(packageName)}/${path}`, {
      method, headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw fail('Google Play에서 구매를 확인하지 못했습니다.', response.status === 400 || response.status === 404 ? 400 : 503);
    return method === 'POST' ? undefined : response.json();
  }
  return {
    verify: token => request(`purchases/productsv2/tokens/${encodeURIComponent(token)}`),
    consume: (product, token) => request(`purchases/products/${encodeURIComponent(product)}/tokens/${encodeURIComponent(token)}:consume`, 'POST'),
    voids: query => request(`purchases/voidedpurchases?${query}`)
  };
}

export function installPostgresPlayRoutes(app, { store, origin, env = process.env, publisher }) {
  const testers = new Set((env.PLAY_INTERNAL_TEST_EMAILS ?? '').split(',').map(email => email.trim().toLowerCase()).filter(Boolean));
  const secret = env.PLAY_ACCOUNT_BINDING_SECRET ?? '';
  const configured = Boolean(env.PLAY_SERVICE_ACCOUNT_FILE && env.PLAY_PACKAGE_NAME === 'net.manytool.app' && secret.length >= 32);
  const testEnabled = configured && testers.size > 0 && env.PLAY_INTERNAL_TEST_ENABLED === 'true';
  // General sales: real purchases into the real wallet. Allow-listed testers always stay on the test wallet.
  const salesEnabled = configured && env.PLAY_SALES_ENABLED === 'true';
  const enabled = testEnabled || salesEnabled;
  const ledger = new PostgresPlayLedger(store);
  const client = publisher ?? (enabled ? createPostgresPlayPublisher({ file: env.PLAY_SERVICE_ACCOUNT_FILE, packageName: env.PLAY_PACKAGE_NAME }) : null);
  const binding = email => createHmac('sha256', secret).update(`manytool-play:${email}`).digest('hex');
  let refundSyncAt = 0;
  const canStartPurchase = () => refundSyncAt > Date.now() - 20 * 60000;

  const authenticated = action => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (req.headers.origin !== origin) return res.status(403).json({ error: '허용되지 않은 요청입니다.' });
    try {
      const email = await store.authenticate(sessionToken(req));
      const isTester = testEnabled && testers.has(email);
      // A tester address never buys or spends for real, even while test mode is off.
      await action(req, res, email, isTester, salesEnabled && !testers.has(email));
    } catch (error) {
      if (!error.status) console.error('[credits/play] request failed', error.name);
      res.status(error.status ?? 503).json({ error: error.status ? error.message : 'Google Play 구매를 처리하지 못했습니다.' });
    }
  };

  app.get('/credits/play/catalog', authenticated(async (_req, res, email, isTester, isBuyer) => {
    const allowed = isTester || isBuyer;
    // Image generation costs 5 credits, so the 1-credit pack is not offered for real money.
    const offered = Array.from(products, ([productId, credits]) => ({ productId, credits }))
      .filter(({ credits }) => isTester || credits >= 5);
    res.json({ enabled: allowed && canStartPurchase(), recoveryAvailable: allowed, accountBinding: allowed ? binding(email) : '',
      products: allowed ? offered : [],
      testOnly: isTester, balance: await store.balance(isTester ? playTestWallet(email) : email) });
  }));

  app.post('/credits/play/verify', authenticated(async (req, res, email, isTester, isBuyer) => {
    if (!(isTester || isBuyer) || !client) throw fail('Google Play 구매는 준비 중입니다.', 503);
    const wallet = isTester ? playTestWallet(email) : email;
    await store.rateLimit(`play:${email}`, 30, 600000);
    const { productId, purchaseToken } = req.body ?? {};
    const count = products.get(productId);
    if (!count || typeof purchaseToken !== 'string' || !/^[^\s]{8,4096}$/.test(purchaseToken)) {
      throw fail('구매 정보를 확인해주세요.', 400);
    }
    const existing = await ledger.row(purchaseToken);
    if (existing && (existing.email !== email || existing.product_id !== productId || existing.voided)) {
      throw fail('구매를 적립할 수 없습니다.', 409);
    }
    if (!existing && !canStartPurchase()) throw fail('Google Play 환불 동기화가 끝날 때까지 기다려 주세요.', 503);
    const purchase = await client.verify(purchaseToken);
    const state = purchase.purchaseStateContext?.purchaseState;
    if (state === 'CANCELLED' && existing) await ledger.void(purchaseToken);
    if (state === 'PENDING') throw fail('결제 승인 대기 중입니다.', 409);
    const items = purchase.productLineItem;
    const item = items?.length === 1 ? items[0] : null;
    const offer = item?.productOfferDetails;
    if (state !== 'PURCHASED' || Boolean(purchase.testPurchaseContext) !== isTester || purchase.obfuscatedExternalAccountId !== binding(email)
        || item?.productId !== productId || offer?.quantity !== 1 || offer.refundableQuantity === 0) {
      throw fail('Google Play 구매를 확인하지 못했습니다.', 403);
    }
    if (!['CONSUMPTION_STATE_YET_TO_BE_CONSUMED', 'CONSUMPTION_STATE_CONSUMED'].includes(offer.consumptionState)) {
      throw fail('구매 처리 상태를 확인하지 못했습니다.', 409);
    }
    if (!existing && offer.consumptionState === 'CONSUMPTION_STATE_CONSUMED') {
      throw fail('이미 처리된 Google Play 구매입니다.', 409);
    }
    const row = await ledger.grant(purchaseToken, email, productId, count, wallet);
    if (row.voided) throw fail('이미 환불된 Google Play 구매입니다.', 409);
    let consumptionPending = !row.consumed;
    if (consumptionPending) {
      try {
        if (offer.consumptionState !== 'CONSUMPTION_STATE_CONSUMED') await client.consume(productId, purchaseToken);
        await ledger.markConsumed(purchaseToken);
        consumptionPending = false;
      } catch { /* The persisted receipt allows the same token to retry safely. */ }
    }
    res.json({ balance: await store.balance(wallet), consumptionPending });
  }));

  let reconciling = false;
  const reconcile = async () => {
    if (reconciling || !client) return;
    reconciling = true;
    try {
      const endTime = Date.now() - 60000;
      const query = new URLSearchParams({ type: '0', startTime: String(endTime - 29 * 86400000), endTime: String(endTime) });
      do {
        const page = await client.voids(query);
        for (const entry of page.voidedPurchases ?? []) {
          if (typeof entry.purchaseToken === 'string') await ledger.void(entry.purchaseToken);
        }
        const next = page.tokenPagination?.nextPageToken;
        if (!next) break;
        if (next === query.get('token')) throw new Error('Repeated Play refund page');
        query.set('token', next);
      } while (true);
      refundSyncAt = Date.now();
    } catch (error) {
      console.error('[credits/play] refund sync failed', error.status ?? error.name);
    } finally {
      reconciling = false;
    }
  };
  if (enabled && !publisher) {
    void reconcile();
    setInterval(reconcile, 15 * 60000).unref();
  }
  return { reconcile };
}
