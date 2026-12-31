// Admin payment notification via Resend. Never include secrets/card data.
export const buildPaymentNotifyEmail = (order) => {
  const amount = Number(order.amountKrw ?? order.amount ?? 0).toLocaleString('ko-KR');
  const lines = [
    '매니툴 결제가 완료됐습니다.',
    '',
    `상품: ${order.productType ?? '-'}`,
    `금액: ${amount}원`,
    `주문 ID: ${order.id}`,
    `결제수단: ${order.nicepayPayMethod ?? 'CARD'}`,
    `거래번호(TID): ${order.nicepayTid ?? '-'}`,
    `결제시각: ${order.paidAt ?? '-'}`,
    order.customerEmail ? `구매자 이메일: ${order.customerEmail}` : null,
  ].filter(Boolean);
  return {
    subject: `[매니툴] 결제 완료 ${amount}원 · ${order.productType ?? '상품'}`,
    text: lines.join('\n'),
  };
};

export const sendPaymentNotifyEmail = async ({ order, resend, to, fetchImpl = fetch }) => {
  if (!resend?.apiKey || !resend?.fromEmail || !to) return { skipped: true };
  const { subject, text } = buildPaymentNotifyEmail(order);
  const response = await fetchImpl('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${resend.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: resend.fromEmail, to: [to], subject, text }),
  });
  if (!response.ok) throw new Error(`payment notify email failed: ${response.status}`);
  return { skipped: false };
};
