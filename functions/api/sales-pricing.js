import { managePlayPrice } from '../../src/lib/play-pricing.js';
import { createAccountHandler } from '../../src/lib/account-auth.js';
import { readSalesPrices, SALES_PRICES } from '../../src/lib/sales-pricing.js';

const account = createAccountHandler();
const adminEmail = 'jeonmeensoo@gmail.com';
const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  if (url.origin !== 'https://manytool.net') return json({ error: '허용되지 않은 주소입니다.' }, 403);
  if (!env.ACCOUNT_DB) return json({ error: '가격 저장소를 준비하고 있습니다.' }, 503);
  const playId = url.searchParams.get('play');
  if (request.method === 'GET' && !url.searchParams.has('admin') && playId === null) {
    return json({ prices: await readSalesPrices(env.ACCOUNT_DB) });
  }
  if (!['GET', 'PUT', 'POST'].includes(request.method)) return json({ error: '지원하지 않는 요청입니다.' }, 405);
  if (request.method !== 'GET' && request.headers.get('Origin') !== url.origin) return json({ error: '허용되지 않은 요청입니다.' }, 403);
  const session = await account({ request: new Request(`${url.origin}/api/auth/me`, { headers: request.headers }), env });
  if (!session.ok) return json({ error: 'Google 로그인이 필요합니다.' }, 401);
  const { email } = await session.json();
  if (email.toLowerCase() !== adminEmail) return json({ error: '관리자 계정이 필요합니다.' }, 403);
  if (playId !== null && ['GET', 'POST'].includes(request.method)) {
    if (!Object.hasOwn(SALES_PRICES, playId) || SALES_PRICES[playId].channel !== 'app') {
      return json({ error: '지원하지 않는 앱 상품입니다.' }, 400);
    }
    const productId = 'credits_' + playId.slice(4);
    try {
      if (request.method === 'GET') return json(await managePlayPrice(env, productId));
      const body = await request.json().catch(() => null);
      if (!Number.isSafeInteger(body?.revision) || !Number.isSafeInteger(body?.expectedKrw)) {
        return json({ error: '기준가와 현재 Play 가격을 확인해주세요.' }, 400);
      }
      if (!env.PLAY_PRICING_SERVICE_ACCOUNT_JSON) {
        return json({ error: 'Google Play 가격 관리 계정을 연결해주세요.' }, 503);
      }
      const token = crypto.randomUUID();
      const now = Date.now();
      const locked = await env.ACCOUNT_DB.prepare(`INSERT INTO play_price_publish_locks(price_id,token,expires_at)
        VALUES(?,?,?) ON CONFLICT(price_id) DO UPDATE SET token=excluded.token,expires_at=excluded.expires_at
        WHERE expires_at <= ? RETURNING token`).bind(playId, token, now + 60000, now).first();
      if (!locked) return json({ error: '이 상품의 Play 가격 변경이 진행 중입니다.' }, 409);
      try {
        const current = (await readSalesPrices(env.ACCOUNT_DB))[playId];
        if (current.revision !== body.revision) return json({ error: '앱 기준가를 다시 불러와주세요.' }, 409);
        return json(await managePlayPrice(env, productId, {
          amountKrw: current.amountKrw, expectedKrw: body.expectedKrw
        }));
      } finally {
        await env.ACCOUNT_DB.prepare('DELETE FROM play_price_publish_locks WHERE price_id=? AND token=?')
          .bind(playId, token).run();
      }
    } catch (error) {
      return json({ error: error.status ? error.message : 'Play 가격을 확인할 수 없습니다. 현재 가격을 다시 조회해주세요.' }, error.status || 502);
    }
  }
  if (request.method === 'GET') return json({ prices: await readSalesPrices(env.ACCOUNT_DB) });
  if (request.method !== 'PUT') return json({ error: '지원하지 않는 요청입니다.' }, 405);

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
