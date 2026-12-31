import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPaymentNotifyEmail, sendPaymentNotifyEmail } from '../src/payments/notify.js';

test('builds admin payment email without secrets', () => {
  const mail = buildPaymentNotifyEmail({ id: 'o1', productType: 'ai_image', amountKrw: 9900, nicepayTid: 'T1', paidAt: '2026-12-31T00:00:00Z' });
  assert.match(mail.subject, /9,900원/);
  assert.match(mail.text, /T1/);
});

test('skips when Resend not configured', async () => {
  assert.deepEqual(await sendPaymentNotifyEmail({ order: { id: 'o1' }, resend: {}, to: 'support@manytool.net' }), { skipped: true });
});

test('sends via Resend', async () => {
  let body;
  const result = await sendPaymentNotifyEmail({
    order: { id: 'o1', amountKrw: 9900 }, resend: { apiKey: 'k', fromEmail: 'noreply@manytool.net' }, to: 'support@manytool.net',
    fetchImpl: async (url, opts) => { body = JSON.parse(opts.body); return { ok: true }; },
  });
  assert.equal(result.skipped, false);
  assert.deepEqual(body.to, ['support@manytool.net']);
});
