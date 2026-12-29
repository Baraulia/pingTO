/**
 * PingTo Pro — $29 / year, 3 devices per license key.
 * Payments go through Dodo Payments (Merchant of Record).
 *
 * productId is the live Dodo product. checkoutUrl is the payment link from the dashboard.
 * environment: 'live' for real charges, 'test' for test.dodopayments.com keys.
 */
export const BILLING_CONFIG = {
  provider: 'dodo',
  environment: 'live',
  productId: 'pdt_0NprKeIviSqLLRoLVtLJI',
  checkoutUrl: 'https://checkout.dodopayments.com/buy/pdt_0NprKeIviSqLLRoLVtLJI?quantity=1',
  priceUsd: 29,
  priceLabel: '$29',
  interval: 'year',
  activationLimit: 3,
};
