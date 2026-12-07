import { appendFileSync, readFileSync } from 'node:fs';

const rejected = (message, status = 429) => Object.assign(new Error(message), { status });

export function createAiImageLimits({ journal, dailyBudgetCents = 2500, callReserveCents = 100 }) {
  if (!Number.isSafeInteger(dailyBudgetCents) || !Number.isSafeInteger(callReserveCents)
    || callReserveCents < 1 || dailyBudgetCents < callReserveCents) {
    throw new Error('Invalid AI image budget configuration');
  }
  const accounts = new Map();
  const today = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  let day = today();
  let reserved = 0;
  try {
    const entries = readFileSync(journal, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    reserved = entries.filter(entry => entry.day === day).reduce((sum, entry) => sum + entry.cents, 0);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  return {
    start(account) {
      const now = Date.now();
      for (const [key, state] of accounts) {
        if (!state.active && now - state.lastSeen >= 3600000) accounts.delete(key);
      }
      const state = accounts.get(account) ?? { active: false, failures: 0, lastSeen: now, attempts: [] };
      if (state.active) throw rejected('이미 이미지 생성이 진행 중입니다.', 409);
      state.attempts = state.attempts.filter(time => now - time < 3600000);
      if (state.attempts.length >= 10) throw rejected('최근 1시간의 이미지 생성 한도에 도달했습니다.');
      if (state.failures >= 2 && now - state.lastSeen < 60000) {
        throw rejected('연속으로 생성에 실패했습니다. 1분 후 다시 시도해 주세요.');
      }
      state.active = true;
      accounts.set(account, state);
      return (success) => {
        state.active = false;
        state.lastSeen = Date.now();
        if (success !== undefined) state.attempts.push(now);
        if (success === true) state.failures = 0;
        if (success === false) state.failures += 1;
      };
    },
    reserveCall() {
      const currentDay = today();
      if (day !== currentDay) {
        day = currentDay;
        reserved = 0;
      }
      if (reserved + callReserveCents > dailyBudgetCents) {
        throw rejected('오늘의 이미지 생성 한도에 도달했습니다. 내일 다시 시도해 주세요.');
      }
      appendFileSync(journal, JSON.stringify({ day, cents: callReserveCents }) + '\n');
      reserved += callReserveCents;
    }
  };
}
