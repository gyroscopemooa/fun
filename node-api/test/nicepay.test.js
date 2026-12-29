import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  approveNicepayPayment,
  buildNicepayWindowFields,
  createNicepayOrderStore,
  getNicepayConfig,
  isAllowedNicepayUrl,
  nicepayEdiDate,
  nicepayMoidForOrder,
  resolveNicepayPriceKrw,
  verifyNicepayAuthSignature,
  verifyNicepayResultSignature
} from '../src/payments/nicepay.js';

const sha256 = (v) => createHash('sha256').update(v, 'utf8').digest('hex');
const config = getNicepayConfig({
  NICEPAY_MID: 'testmid00m',
  NICEPAY_MERCHANT_KEY: 'test-merchant-key',
  NICEPAY_API_BASE_URL: 'https://api.example.test'
});
const order = {
  id: '123e4567-e89b-12d3-a456-426614174000',
  productType: 'base',
  amountKrw: 9900,
  nicepayMoid: nicepayMoidForOrder('123e4567-e89b-12d3-a456-426614174000'),
  customerEmail: null
};

test('config ready only with MID + merchant key', () => {
  assert.equal(config.ready, true);
  assert.equal(getNicepayConfig({}).ready, false);
  assert.equal(config.returnUrl, 'https://api.example.test/nicepay/return');
});

test('server-owned prices ignore client amount', () => {
  assert.equal(resolveNicepayPriceKrw({ productType: 'base' }, {}), 9900);
  assert.equal(resolveNicepayPriceKrw({ productType: 'detail_page', detailPageRequest: { pageCount: 7 } }, {}), 6900);
  assert.equal(resolveNicepayPriceKrw({ productType: 'add2' }, {}), null);
  assert.equal(resolveNicepayPriceKrw({ productType: 'add2' }, { NICEPAY_PRODUCT_PRICES_KRW: '{"add2":4900}' }), 4900);
});

test('window fields signature follows EdiDate+MID+Amt+MerchantKey', () => {
  const fields = buildNicepayWindowFields({ order, config, ediDate: '20261229190000' });
  assert.equal(fields.Amt, '9900');
  assert.equal(fields.Moid, order.nicepayMoid);
  assert.equal(fields.SignData, sha256('20261229190000' + config.mid + '9900' + config.merchantKey));
  assert.equal(fields.ReturnURL, config.returnUrl);
});

test('auth/result signature verification incl. zero-padded Amt', () => {
  const authSig = sha256('token1' + config.mid + '9900' + config.merchantKey);
  assert.equal(verifyNicepayAuthSignature({
    authToken: 'token1', mid: config.mid, amt: '000000009900',
    signature: authSig, merchantKey: config.merchantKey
  }), true);
  assert.equal(verifyNicepayAuthSignature({
    authToken: 'token1', mid: config.mid, amt: '100',
    signature: authSig, merchantKey: config.merchantKey
  }), false);
  const resultSig = sha256('tid1' + config.mid + '000000009900' + config.merchantKey);
  assert.equal(verifyNicepayResultSignature({
    tid: 'tid1', mid: config.mid, amt: '000000009900',
    signature: resultSig, merchantKey: config.merchantKey
  }), true);
});

test('NextAppURL host allowlist blocks SSRF', () => {
  assert.equal(isAllowedNicepayUrl('https://dc1-api.nicepay.co.kr/webapi/pay_process.jsp'), true);
  assert.equal(isAllowedNicepayUrl('https://evil.example.test/pay'), false);
  assert.equal(isAllowedNicepayUrl('http://dc1-api.nicepay.co.kr/pay'), false);
});

test('approval request posts signed form to NextAppURL', async () => {
  let captured;
  const fetchImpl = async (url, init) => {
    captured = { url, body: Object.fromEntries(new URLSearchParams(init.body)) };
    return { ok: true, status: 200, text: async () => JSON.stringify({ ResultCode: '3001' }) };
  };
  const auth = {
    TxTid: 'tid1', AuthToken: 'token1', Amt: '9900',
    NextAppURL: 'https://dc1-api.nicepay.co.kr/webapi/pay_process.jsp'
  };
  const result = await approveNicepayPayment({ auth, config, fetchImpl });
  assert.equal(result.data.ResultCode, '3001');
  assert.equal(captured.url, auth.NextAppURL);
  assert.equal(captured.body.TID, 'tid1');
  assert.equal(
    captured.body.SignData,
    sha256('token1' + config.mid + '9900' + captured.body.EdiDate + config.merchantKey)
  );
});

test('edi date is KST YYYYMMDDHHMISS', () => {
  assert.equal(nicepayEdiDate(new Date('2026-12-29T10:00:00Z')), '20261229190000');
});

test('order store persists without sensitive fields', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nicepay-orders-'));
  const file = path.join(dir, 'orders.json');
  const store = createNicepayOrderStore(file);
  store.save({ ...order, status: 'paid', paymentMode: 'nicepay', nicepayTid: 'tid1', AuthToken: 'secret-token' });
  const raw = fs.readFileSync(file, 'utf8');
  assert.equal(raw.includes('secret-token'), false);
  const reloaded = createNicepayOrderStore(file).all();
  assert.equal(reloaded[0].status, 'paid');
  assert.equal(reloaded[0].nicepayTid, 'tid1');
});
