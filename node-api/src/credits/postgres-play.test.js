import assert from 'node:assert/strict';
import test from 'node:test';
import { installPostgresPlayRoutes } from './postgres-play.js';

const env = {
  PLAY_SERVICE_ACCOUNT_FILE: 'unused', PLAY_PACKAGE_NAME: 'net.manytool.app',
  PLAY_ACCOUNT_BINDING_SECRET: 's'.repeat(32), PLAY_INTERNAL_TEST_ENABLED: 'true',
  PLAY_INTERNAL_TEST_EMAILS: 'tester@example.test'
};
const origin = 'https://manytool.net';

async function setup(extra, email) {
  const routes = {}; const queries = []; let purchase = {};
  const store = {
    authenticate: async () => email, rateLimit: async () => {}, balance: async wallet => (wallet === email ? 7 : 3),
    query: async (sql, params) => {
      queries.push(params);
      return { rows: sql.includes('INSERT INTO manytool_credits.play_purchases')
        ? [{ email, product_id: params[2], credits: params[3], consumed: 0, voided: 0 }] : [] };
    }
  };
  const app = { get: (path, fn) => { routes[path] = fn; }, post: (path, fn) => { routes[path] = fn; } };
  const publisher = { verify: async () => purchase, consume: async () => {}, voids: async () => ({}) };
  const { reconcile } = installPostgresPlayRoutes(app, { store, origin, env: { ...env, ...extra }, publisher });
  await reconcile();
  const call = async (path, body) => {
    const res = { code: 200, set() {}, status(code) { this.code = code; return this; }, json(value) { this.body = value; return this; } };
    await routes[path]({ headers: { origin }, body }, res);
    return res;
  };
  const buy = async isTest => {
    const binding = (await call('/credits/play/catalog')).body.accountBinding;
    purchase = {
      purchaseStateContext: { purchaseState: 'PURCHASED' }, obfuscatedExternalAccountId: binding,
      ...(isTest ? { testPurchaseContext: {} } : {}),
      productLineItem: [{ productId: 'credits_10', productOfferDetails: { quantity: 1, consumptionState: 'CONSUMPTION_STATE_YET_TO_BE_CONSUMED' } }]
    };
    return call('/credits/play/verify', { productId: 'credits_10', purchaseToken: 'token-12345678' });
  };
  const grantedWallet = () => queries.find(params => params?.length === 7)?.[5];
  return { call, buy, grantedWallet };
}

test('general accounts cannot buy while sales are off', async () => {
  const { call, grantedWallet } = await setup({}, 'user@example.test');
  const { body } = await call('/credits/play/catalog');
  assert.equal(body.enabled, false);
  assert.deepEqual(body.products, []);
  assert.equal((await call('/credits/play/verify', {})).code, 503);
  assert.equal(grantedWallet(), undefined);
});

test('sales: a real purchase credits the real wallet and omits the 1-credit pack', async () => {
  const { call, buy, grantedWallet } = await setup({ PLAY_SALES_ENABLED: 'true' }, 'user@example.test');
  const { body } = await call('/credits/play/catalog');
  assert.equal(body.enabled, true);
  assert.equal(body.testOnly, false);
  assert.deepEqual(body.products.map(p => p.credits), [5, 10, 100]);
  assert.equal((await buy(false)).body.balance, 7);
  assert.equal(grantedWallet(), 'user@example.test');
});

test('sales: a test purchase from a general account is rejected', async () => {
  const { buy, grantedWallet } = await setup({ PLAY_SALES_ENABLED: 'true' }, 'user@example.test');
  assert.equal((await buy(true)).code, 403);
  assert.equal(grantedWallet(), undefined);
});

test('testers stay on the test wallet when sales are on', async () => {
  const { buy, grantedWallet } = await setup({ PLAY_SALES_ENABLED: 'true' }, 'tester@example.test');
  assert.equal((await buy(false)).code, 403);
  assert.equal((await buy(true)).body.balance, 3);
  assert.equal(grantedWallet(), 'play-test:tester@example.test');
});
