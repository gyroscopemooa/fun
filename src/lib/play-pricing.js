import { importPKCS8, SignJWT } from 'jose';

const packageName = 'net.manytool.app';
const tokenUrl = 'https://oauth2.googleapis.com/token';
const scope = 'https://www.googleapis.com/auth/androidpublisher';
const products = new Set(['credits_1', 'credits_5', 'credits_10', 'credits_100']);
const failure = (message, status = 424) => Object.assign(new Error(message), { status });

export function koreanPurchasePrice(product) {
  const options = product.purchaseOptions?.filter(option => option.state === 'ACTIVE' && option.buyOption) ?? [];
  const option = options.length === 1 ? options[0] : null;
  const regions = option?.regionalPricingAndAvailabilityConfigs?.filter(region => region.regionCode === 'KR') ?? [];
  const region = regions.length === 1 ? regions[0] : null;
  const amountKrw = Number(region?.price?.units);
  if (!option || region?.price?.currencyCode !== 'KRW' || (region.price.nanos ?? 0) !== 0 ||
      !Number.isSafeInteger(amountKrw) || amountKrw < 1 || !product.regionsVersion?.version) {
    throw failure('Play Console에서 활성 구매 옵션과 한국 가격을 확인해주세요.', 409);
  }
  return { option, region, amountKrw };
}

export function playPricePatch(product, desiredKrw) {
  const { option, region } = koreanPurchasePrice(product);
  return {
    packageName: product.packageName,
    productId: product.productId,
    purchaseOptions: product.purchaseOptions.map(({ state, ...item }) => ({
      ...item,
      regionalPricingAndAvailabilityConfigs: item.purchaseOptionId === option.purchaseOptionId
        ? item.regionalPricingAndAvailabilityConfigs.map(entry => entry.regionCode === region.regionCode
          ? { ...entry, price: { currencyCode: 'KRW', units: String(desiredKrw) } } : entry)
        : item.regionalPricingAndAvailabilityConfigs
    }))
  };
}

export async function managePlayPrice(env, productId, change) {
  if (!env.PLAY_PRICING_SERVICE_ACCOUNT_JSON) throw failure('Google Play 가격 관리 계정을 연결해주세요.', 503);
  if (!products.has(productId)) throw failure('지원하지 않는 Play 상품입니다.', 400);
  let issuer, key;
  try {
    const credentials = JSON.parse(env.PLAY_PRICING_SERVICE_ACCOUNT_JSON);
    issuer = credentials.client_email;
    if (typeof issuer !== 'string' || !issuer.endsWith('.iam.gserviceaccount.com')) throw new Error();
    key = await importPKCS8(credentials.private_key, 'RS256');
  } catch {
    throw failure('Cloudflare Secret에 서비스 계정 JSON 전체가 저장됐는지 확인해주세요.');
  }
  const assertion = await new SignJWT({ scope }).setProtectedHeader({ alg: 'RS256' })
    .setIssuer(issuer).setAudience(tokenUrl).setIssuedAt().setExpirationTime('5m').sign(key);
  const tokenReply = await fetch(tokenUrl, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion })
  });
  const { access_token: token } = tokenReply.ok ? await tokenReply.json() : {};
  if (!token) throw failure('Google OAuth 인증 실패 (HTTP ' + tokenReply.status + '). 서비스 계정 키 상태를 확인해주세요.');
  const appEndpoint = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/' + packageName;
  const call = async (url, init) => {
    const response = await fetch(url, {
      ...init, redirect: 'manual', signal: AbortSignal.timeout(10000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
    });
    if (response.status === 403) throw failure('Google Play 상품 접근이 거부됐습니다 (403). 매니툴 앱 권한과 Android Publisher API 설정을 확인해주세요.');
    if (response.status === 404) throw failure('Google Play 일회성 상품을 찾을 수 없습니다 (404). 상품 ID와 구매 옵션을 확인해주세요.');
    if (!response.ok) throw failure('Google Play 상품 API가 요청을 거부했습니다 (HTTP ' + response.status + ').');
    const product = await response.json();
    if (product.packageName !== packageName || product.productId !== productId) throw failure('Play 상품 응답을 확인해주세요.');
    return product;
  };
  const current = await call(appEndpoint + '/oneTimeProducts/' + productId);
  const { amountKrw } = koreanPurchasePrice(current);
  if (!change || amountKrw === change.amountKrw) return { amountKrw };
  if (amountKrw !== change.expectedKrw) throw failure('Google Play 가격이 변경되었습니다. 현재 가격을 다시 조회해주세요.', 409);
  const query = new URLSearchParams({
    updateMask: 'purchaseOptions',
    'regionsVersion.version': current.regionsVersion.version,
    allowMissing: 'false'
  });
  const updated = await call(appEndpoint + '/onetimeproducts/' + productId + '?' + query, {
    method: 'PATCH', body: JSON.stringify(playPricePatch(current, change.amountKrw))
  });
  const applied = koreanPurchasePrice(updated).amountKrw;
  if (applied !== change.amountKrw) throw failure('Play 응답에서 새 가격을 확인하지 못했습니다. 현재 가격을 다시 조회해주세요.');
  return { amountKrw: applied };
}
