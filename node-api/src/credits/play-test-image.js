import { createHash } from 'node:crypto';
import { playTestWallet } from './postgres-play-ledger.js';

const cost = 5;
const fail = (message, status) => Object.assign(new Error(message), { status });

export function createPlayTestImageCredits({ store, authenticate, origin, env }) {
  const testers = new Set((env.PLAY_INTERNAL_TEST_EMAILS ?? '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean));
  return {
    async charge(req, beforeDebit) {
      if (req.headers.origin !== origin) throw fail('허용되지 않은 요청입니다.', 403);
      const email = await authenticate(req);
      if (env.PLAY_INTERNAL_TEST_ENABLED !== 'true' || !testers.has(email)) {
        throw fail('이미지 생성 크레딧 테스트 계정이 아닙니다.', 403);
      }
      const key = req.body?.playTestRequest;
      if (typeof key !== 'string' || !/^[0-9a-f-]{36}$/.test(key)) throw fail('요청 번호가 올바르지 않습니다.', 400);
      beforeDebit?.(email);
      const wallet = playTestWallet(email);
      const id = 'play-test-image:' + createHash('sha256').update(JSON.stringify([wallet, key])).digest('hex');
      const { rowCount } = await store.query(`
        WITH debit AS (
          UPDATE manytool_credits.wallets SET balance = balance - $3
          WHERE email = $2 AND balance >= $3 RETURNING email
        )
        INSERT INTO manytool_credits.ledger (id, email, delta, kind, created)
        SELECT $1, email, -$3, 'Play 테스트 이미지 생성', $4 FROM debit
      `, [id, wallet, cost, Date.now()]);
      if (!rowCount) throw fail('이미지 생성에 5크레딧이 필요합니다. 충전 후 다시 시도해 주세요.', 402);
      return async () => {
        await store.query(`
          WITH refund AS (
            INSERT INTO manytool_credits.ledger (id, email, delta, kind, created)
            VALUES ($1, $2, $3, 'Play 테스트 이미지 생성 실패 복구', $4)
            ON CONFLICT DO NOTHING RETURNING 1
          )
          UPDATE manytool_credits.wallets SET balance = balance + $3
          WHERE email = $2 AND EXISTS (SELECT 1 FROM refund)
        `, [id + ':refund', wallet, cost, Date.now()]);
      };
    }
  };
}
