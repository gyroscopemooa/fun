import { createAccountHandler } from '../../src/lib/account-auth.js';
import { readSalesPrices, SALES_PRICES } from '../../src/lib/sales-pricing.js';

const account = createAccountHandler();
const adminEmail = 'jeonmeensoo@gmail.com';
const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  if (url.origin !== 'https://manytool.net') return json({ error: '허용되지 않은 주소입니다.' }, 403);
  if (!env.ACCOUNT_DB) return json({ error: '가격 저장소를 준비하고 있습니다.' }, 503);
  if (request.method === 'GET' && !url.searchParams.has('admin')) {
    return json({ prices: await readSalesPrices(env.ACCOUNT_DB) });
  }
  if (request.method !== 'GET' && request.method !== 'PUT') return json({ error: '지원하지 않는 요청입니다.' }, 405);
  if (request.method === 'PUT' && request.headers.get('Origin') !== url.origin) return json({ error: '허용되지 않은 요청입니다.' }, 403);
  const session = await account({ request: new Request(`${url.origin}/api/auth/me`, { headers: request.headers }), env });
  if (!session.ok) return json({ error: 'Google 로그인이 필요합니다.' }, 401);
  const { email } = await session.json();
  if (email.toLowerCase() !== adminEmail) return json({ error: '관리자 계정이 필요합니다.' }, 403);
  if (request.method === 'GET') return json({ prices: await readSalesPrices(env.ACCOUNT_DB) });

  const body = await request.json().catch(() => null);
  const { id, amountKrw, revision } = body ?? {};
  if (typeof id !== 'string' || !Object.hasOwn(SALES_PRICES, id) || !Number.isSafeInteger(amountKrw) ||
      amountKrw < 1 || amountKrw > 10000000 || !Number.isSafeInteger(revision) || revision < 0) {
    return json({ error: '상품과 가격을 확인해주세요.' }, 400);
  }
  const saved = await env.ACCOUNT_DB.prepare(`INSERT INTO catalog_price_changes(price_id, amount_krw, updated_by, updated_at)
    SELECT ?, ?, ?, ? WHERE COALESCE((SELECT MAX(revision) FROM catalog_price_changes WHERE price_id = ?), 0) = ?
    RETURNING revision`).bind(id, amountKrw, email, Date.now(), id, revision).first();
  if (!saved) return json({ error: '가격이 이미 변경되었습니다. 새로고침 후 다시 저장해주세요.' }, 409);
  return json({ amountKrw, revision: saved.revision });
}
