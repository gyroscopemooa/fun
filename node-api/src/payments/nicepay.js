// NICEPAY PGWEB v3 (인증결제) server-side integration.
// Docs: https://developers.nicepay.co.kr/docs/pg/auth/payment-window/
//       https://developers.nicepay.co.kr/docs/pg/auth/authorization/
//       https://developers.nicepay.co.kr/docs/pg/auth/net-cancel
//       https://developers.nicepay.co.kr/docs/pg/auth/payment-cancel
// MerchantKey is read only from server environment variables and never
// returned to clients or written to logs/orders.
import { createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const NICEPAY_SUCCESS_CODES = Object.freeze({
  CARD: '3001',
  BANK: '4000',
  VBANK: '4100',
  CELLPHONE: 'A000'
});

// Server-owned KRW prices. The client-sent amount is never trusted in
// nicepay mode (the old Polar flow relied on fixed Polar product prices).
// Override/add via NICEPAY_PRODUCT_PRICES_KRW JSON, e.g. {"add2":4900}.
export const NICEPAY_DEFAULT_PRICES_KRW = Object.freeze({
  base: 9900, // AI 이미지 생성 1회 (node-api/src/commerce/ai-products.js: image)
  calorie: 4900,
  ai_personal_color: 9900,
  ai_manseryeok: 9900,
  ai_name_premium: 4900,
  ai_pet_translator: 119000
});

export const NICEPAY_DETAIL_PAGE_PRICES_KRW = Object.freeze({
  5: 5900,
  7: 6900,
  10: 8900,
  15: 12900,
  20: 16900
});

export const NICEPAY_GOODS_NAMES = Object.freeze({
  base: 'AI Image',
  calorie: 'AI Calorie',
  ai_personal_color: 'AI Personal Color',
  ai_manseryeok: 'AI Saju',
  ai_name_premium: 'Name Premium',
  ai_pet_translator: 'AI Pet 30 Day',
  detail_page: 'AI Detail Page'
});

const sha256Hex = (value) => createHash('sha256').update(String(value), 'utf8').digest('hex');

const safeEqualHex = (a, b) => {
  const left = Buffer.from(String(a ?? '').toLowerCase(), 'utf8');
  const right = Buffer.from(String(b ?? '').toLowerCase(), 'utf8');
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
};

// KST timestamp YYYYMMDDHHMISS for EdiDate.
export const nicepayEdiDate = (date = new Date()) => {
  const kst = new Date(date.getTime() + 9 * 60 * 60 * 1000);
  return kst.toISOString().replace(/\D/g, '').slice(0, 14);
};

export const getNicepayConfig = (env = process.env) => {
  const mid = (env.NICEPAY_MID ?? '').trim();
  const merchantKey = (env.NICEPAY_MERCHANT_KEY ?? '').trim();
  const payMethod = (env.NICEPAY_PAY_METHOD ?? 'CARD').trim().toUpperCase() || 'CARD';
  const apiBase = (env.NICEPAY_API_BASE_URL ?? 'https://api.manytool.net').trim().replace(/\/+$/, '');
  const returnUrl = (env.NICEPAY_RETURN_URL ?? `${apiBase}/nicepay/return`).trim();
  return {
    mid,
    merchantKey,
    payMethod,
    apiBase,
    returnUrl,
    ready: Boolean(mid && merchantKey && NICEPAY_SUCCESS_CODES[payMethod])
  };
};

export const resolveNicepayPriceKrw = (order, env = process.env) => {
  let overrides = {};
  try {
    overrides = JSON.parse(env.NICEPAY_PRODUCT_PRICES_KRW ?? '{}') ?? {};
  } catch {
    overrides = {};
  }
  const fromEnv = Number(overrides[order.productType]);
  if (Number.isInteger(fromEnv) && fromEnv > 0) return fromEnv;
  if (order.productType === 'detail_page') {
    const pageCount = Math.round(Number(order.detailPageRequest?.pageCount));
    return NICEPAY_DETAIL_PAGE_PRICES_KRW[pageCount] ?? null;
  }
  return NICEPAY_DEFAULT_PRICES_KRW[order.productType] ?? null;
};

// Moid: alphanumeric, max 64 bytes. Order ids are UUIDs.
export const nicepayMoidForOrder = (orderId) => String(orderId).replace(/[^A-Za-z0-9]/g, '').slice(0, 64);

export const buildNicepayWindowFields = ({ order, config, ediDate = nicepayEdiDate() }) => {
  const amt = String(order.amountKrw);
  return {
    GoodsName: NICEPAY_GOODS_NAMES[order.productType] ?? 'ManyTool',
    Amt: amt,
    MID: config.mid,
    EdiDate: ediDate,
    Moid: order.nicepayMoid,
    SignData: sha256Hex(ediDate + config.mid + amt + config.merchantKey),
    PayMethod: config.payMethod,
    ReturnURL: config.returnUrl,
    CharSet: 'utf-8',
    ...(order.customerEmail ? { BuyerEmail: order.customerEmail } : {})
  };
};

const amountForms = (amt) => {
  const numeric = String(Number(amt));
  return [...new Set([String(amt), numeric, numeric.padStart(12, '0')])];
};

// Signature = hex(sha256(AuthToken + MID + Amt + MerchantKey)).
// Amt may arrive zero-padded; accept any form of the same numeric amount.
export const verifyNicepayAuthSignature = ({ authToken, mid, amt, signature, merchantKey }) =>
  amountForms(amt).some((form) => safeEqualHex(sha256Hex(authToken + mid + form + merchantKey), signature));

// Signature = hex(sha256(TID + MID + Amt + MerchantKey)) (CancelAmt for cancels).
export const verifyNicepayResultSignature = ({ tid, mid, amt, signature, merchantKey }) =>
  amountForms(amt).some((form) => safeEqualHex(sha256Hex(tid + mid + form + merchantKey), signature));

const ALLOWED_NICEPAY_HOSTS = new Set([
  'dc1-api.nicepay.co.kr',
  'dc2-api.nicepay.co.kr',
  'pg-api.nicepay.co.kr',
  'webapi.nicepay.co.kr'
]);

export const isAllowedNicepayUrl = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && ALLOWED_NICEPAY_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
};

const postForm = async (url, fields, fetchImpl = fetch) => {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
    signal: AbortSignal.timeout(15000)
  });
  const text = await response.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = Object.fromEntries(new URLSearchParams(text));
  }
  return { ok: response.ok, status: response.status, data };
};

export const buildApprovalFields = ({ auth, config, ediDate = nicepayEdiDate() }) => ({
  TID: auth.TxTid,
  AuthToken: auth.AuthToken,
  MID: config.mid,
  Amt: String(auth.Amt),
  EdiDate: ediDate,
  SignData: sha256Hex(auth.AuthToken + config.mid + String(auth.Amt) + ediDate + config.merchantKey),
  CharSet: 'utf-8',
  EdiType: 'JSON'
});

export const approveNicepayPayment = async ({ auth, config, fetchImpl }) =>
  postForm(auth.NextAppURL, buildApprovalFields({ auth, config }), fetchImpl);

// 망취소: used when the approval response was not received/processed, so the
// PG-side transaction cannot diverge from the local order state.
export const netCancelNicepayPayment = async ({ auth, config, fetchImpl }) => {
  if (!isAllowedNicepayUrl(auth.NetCancelURL)) return { ok: false, status: 0, data: null };
  const fields = { ...buildApprovalFields({ auth, config }), NetCancel: '1' };
  return postForm(auth.NetCancelURL, fields, fetchImpl);
};

export const cancelNicepayPayment = async ({ order, config, reason = 'service_disruption', fetchImpl }) => {
  const ediDate = nicepayEdiDate();
  const cancelAmt = String(order.amountKrw);
  const fields = {
    TID: order.nicepayTid,
    MID: config.mid,
    Moid: `${order.nicepayMoid}c${Date.now().toString(36)}`.slice(0, 64),
    CancelAmt: cancelAmt,
    CancelMsg: String(reason).slice(0, 100),
    PartialCancelCode: '0',
    EdiDate: ediDate,
    SignData: sha256Hex(config.mid + cancelAmt + ediDate + config.merchantKey),
    CharSet: 'utf-8',
    EdiType: 'JSON'
  };
  return postForm('https://pg-api.nicepay.co.kr/webapi/cancel_process.jsp', fields, fetchImpl);
};

// --- Order persistence -----------------------------------------------------
// db.orders is in-memory; a restart between checkout and ReturnURL (or
// between approval and generation) must not lose a paid NicePay order.
// Persist only non-sensitive order fields to a private file (never under
// the public /files mount).
const PERSISTED_FIELDS = [
  'id', 'productType', 'amount', 'amountKrw', 'currency', 'jobId', 'provider',
  'status', 'paymentMode', 'checkoutUrl', 'createdAt', 'paidAt', 'refundedAt',
  'successUrl', 'returnUrl', 'detailPageRequest', 'customerEmail',
  'nicepayMoid', 'nicepayTid', 'nicepayAuthCode', 'nicepayResultCode',
  'nicepayPayMethod', 'refundId', 'refundStatus'
];

export const createNicepayOrderStore = (filename) => {
  let orders = {};
  try {
    orders = JSON.parse(fs.readFileSync(filename, 'utf8')) ?? {};
  } catch {
    orders = {};
  }
  const save = (order) => {
    const record = {};
    for (const field of PERSISTED_FIELDS) {
      if (order[field] !== undefined) record[field] = order[field];
    }
    orders[order.id] = record;
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    const tmp = `${filename}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(orders), { mode: 0o600 });
    fs.renameSync(tmp, filename);
  };
  return { all: () => Object.values(orders), save };
};

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (ch) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[ch]));

// Server-hosted payment page so existing frontends that simply redirect to
// checkoutUrl keep working. PC: goPay layer + nicepaySubmit submits the auth
// result form to ReturnURL. Mobile: goPay submits to the PG window and the
// auth result returns to ReturnURL.
export const renderNicepayPayPage = ({ fields, cancelUrl }) => `<!doctype html>
<html lang="ko"><head><meta charset="euc-kr"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>매니툴 결제</title>
<script src="https://pg-web.nicepay.co.kr/v3/common/js/nicepay-pgweb.js"></script>
<script>
function nicepaySubmit(){document.payForm.submit();}
function nicepayClose(){window.location.href=${JSON.stringify(cancelUrl)};}
window.addEventListener('load',function(){
  if(typeof goPay==='function'){goPay(document.payForm);}
  else{document.getElementById('status').textContent='결제창을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.';}
});
</script></head>
<body>
<p id="status">결제창을 여는 중입니다…</p>
<form name="payForm" method="post" accept-charset="euc-kr" action="${escapeHtml(fields.ReturnURL)}">
${Object.entries(fields).map(([name, value]) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`).join('\n')}
</form>
</body></html>`;
