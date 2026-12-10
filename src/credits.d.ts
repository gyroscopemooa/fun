interface Window {
  manytoolLocalAiTesting?: boolean;
  manytoolCreditCheckout?: (url: string, init: RequestInit, options?: { creditProduct?: string; creditsOnly?: boolean }) => Promise<Response>;
  manytoolAiUnavailable?: boolean;
  manytoolShowPaymentChoices?: () => void;
}
