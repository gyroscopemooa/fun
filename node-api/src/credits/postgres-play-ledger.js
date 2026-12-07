import { createHash } from 'node:crypto';

const hash = value => createHash('sha256').update(value).digest('hex');
export const playTestWallet = email => `play-test:${email}`;

export class PostgresPlayLedger {
  constructor(store) {
    this.store = store;
  }

  async row(token) {
    const { rows } = await this.store.query(
      'SELECT * FROM manytool_credits.play_purchases WHERE token_hash = $1', [hash(token)]
    );
    return rows[0];
  }

  async grant(token, email, productId, credits) {
    const { rows } = await this.store.query(`
      WITH purchase AS (
        INSERT INTO manytool_credits.play_purchases (token_hash, email, product_id, credits, created)
        VALUES ($1, $2, $3, $4, $5) ON CONFLICT (token_hash) DO NOTHING RETURNING *
      ), wallet AS (
        INSERT INTO manytool_credits.wallets AS wallet (email, balance)
        SELECT $6, credits FROM purchase
        ON CONFLICT (email) DO UPDATE SET balance = wallet.balance + EXCLUDED.balance
      ), entry AS (
        INSERT INTO manytool_credits.ledger (id, email, delta, kind, created)
        SELECT 'play:' || token_hash, $6, credits, 'Google Play 테스트 충전', created FROM purchase
      )
      SELECT * FROM purchase`, [hash(token), email, productId, credits, Date.now(), playTestWallet(email)]);
    const purchase = rows[0] ?? await this.row(token);
    if (!purchase || purchase.email !== email || purchase.product_id !== productId) {
      throw Object.assign(new Error('이미 다른 계정에 적립된 구매입니다.'), { status: 409 });
    }
    return purchase;
  }

  async markConsumed(token) {
    await this.store.query('UPDATE manytool_credits.play_purchases SET consumed = 1 WHERE token_hash = $1', [hash(token)]);
  }

  async void(token) {
    const { rows } = await this.store.query(`
      WITH purchase AS (
        UPDATE manytool_credits.play_purchases SET voided = 1
        WHERE token_hash = $1 AND voided = 0 RETURNING token_hash, email, credits
      ), wallet AS (
        UPDATE manytool_credits.wallets AS wallet SET balance = wallet.balance - purchase.credits
        FROM purchase WHERE wallet.email = 'play-test:' || purchase.email
      ), entry AS (
        INSERT INTO manytool_credits.ledger (id, email, delta, kind, created)
        SELECT 'play-void:' || token_hash, 'play-test:' || email, -credits, 'Google Play 테스트 환불 회수', $2 FROM purchase
      )
      SELECT token_hash FROM purchase`, [hash(token), Date.now()]);
    return rows.length === 1;
  }
}
