import { AI_PRODUCTS } from '../../shared/ai-products.js';
const PLAY_PRICE_TARGETS_KRW = { 1: 1000, 5: 4900, 10: 9900, 100: 80000 };

export const SALES_PRICES = Object.freeze(Object.fromEntries([
  ...Object.values(AI_PRODUCTS).map(({ id, name, amount, unit }) => [
    `web:${id}`, { name, amountKrw: amount, unit, channel: 'web' }
  ]),
  ...Object.entries(PLAY_PRICE_TARGETS_KRW).map(([id, amount]) => [
    `app:${id}`, { name: `${id} 크레딧`, amountKrw: amount, channel: 'app' }
  ])
]));

export async function readSalesPrices(db) {
  const { results } = await db.prepare(`SELECT p.price_id, p.amount_krw, p.revision
    FROM catalog_price_changes p
    JOIN (SELECT price_id, MAX(revision) AS revision FROM catalog_price_changes GROUP BY price_id) latest
      ON p.revision = latest.revision`).all();
  const overrides = new Map(results.map(row => [row.price_id, row]));
  return Object.fromEntries(Object.entries(SALES_PRICES).map(([id, price]) => {
    const saved = overrides.get(id);
    return [id, { ...price, amountKrw: saved?.amount_krw ?? price.amountKrw, revision: saved?.revision ?? 0 }];
  }));
}
