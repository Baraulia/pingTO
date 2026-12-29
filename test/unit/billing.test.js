import { describe, expect, it, vi } from 'vitest';
import { BILLING_CONFIG } from '../../modules/billing-config.js';
import {
  activateLicenseKey,
  checkoutConfigured,
  checkoutUrlFor,
  deactivateLicense,
  licenseFromDodoActivation,
  refreshStoredLicense,
} from '../../modules/billing.js';

const liveConfig = {
  provider: 'dodo',
  environment: 'live',
  productId: 'pdt_pingto',
  checkoutUrl: '',
};

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

describe('billing', () => {
  it('locks Pro to $29/year and 3 devices', () => {
    expect(BILLING_CONFIG.provider).toBe('dodo');
    expect(BILLING_CONFIG.priceUsd).toBe(29);
    expect(BILLING_CONFIG.priceLabel).toBe('$29');
    expect(BILLING_CONFIG.interval).toBe('year');
    expect(BILLING_CONFIG.activationLimit).toBe(3);
    expect(BILLING_CONFIG.environment).toBe('live');
    expect(BILLING_CONFIG.productId).toBe('pdt_0NprKeIviSqLLRoLVtLJI');
    expect(BILLING_CONFIG.checkoutUrl).toBe(
      'https://checkout.dodopayments.com/buy/pdt_0NprKeIviSqLLRoLVtLJI?quantity=1',
    );
  });

  it('builds a live checkout link from the product id', () => {
    expect(checkoutConfigured({ productId: '', checkoutUrl: '' })).toBe(false);
    expect(checkoutUrlFor(liveConfig)).toBe('https://checkout.dodopayments.com/buy/pdt_pingto');
    expect(checkoutUrlFor({ ...liveConfig, environment: 'test' }))
      .toBe('https://test.checkout.dodopayments.com/buy/pdt_pingto');
    expect(checkoutUrlFor({ checkoutUrl: 'https://checkout.dodopayments.com/buy/pdt_other', productId: '' }))
      .toBe('https://checkout.dodopayments.com/buy/pdt_other');
  });

  it('maps an activation and drops customer details', () => {
    const license = licenseFromDodoActivation({
      id: 'lki_1',
      product: { product_id: 'pdt_pingto', name: 'PingTo Pro' },
      customer: { email: 'buyer@example.com', name: 'Buyer' },
    }, ' KEY ', liveConfig);
    expect(license).toEqual({
      key: 'KEY',
      status: 'active',
      expiresAt: 0,
      instanceId: 'lki_1',
      productId: 'pdt_pingto',
      provider: 'dodo',
    });
  });

  it('rejects a key for a different product', () => {
    expect(() => licenseFromDodoActivation({
      id: 'lki_1',
      product: { product_id: 'pdt_other' },
    }, 'k', liveConfig)).toThrow(/invalid_license/);
  });

  it('activates via the public Dodo license API', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(201, {
      id: 'lki_1',
      product: { product_id: 'pdt_pingto' },
    }));
    const license = await activateLicenseKey('abc', {
      fetchImpl,
      instanceName: 'pingto-test',
      config: liveConfig,
    });
    expect(license.instanceId).toBe('lki_1');
    expect(fetchImpl.mock.calls[0][0]).toBe('https://live.dodopayments.com/licenses/activate');
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(body).toEqual({ license_key: 'abc', name: 'pingto-test' });
    expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBeUndefined();
  });

  it('maps the activation limit', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(422, { message: 'limit' }));
    await expect(activateLicenseKey('abc', { fetchImpl, config: liveConfig }))
      .rejects.toMatchObject({ code: 'activation_limit' });
  });

  it('marks a revoked key inactive and keeps the local license when offline', async () => {
    const stored = { key: 'abc', status: 'active', instanceId: 'lki_1', provider: 'dodo' };
    const denied = vi.fn(async () => jsonResponse(200, { valid: false }));
    const next = await refreshStoredLicense(stored, { fetchImpl: denied, config: liveConfig });
    expect(next.status).toBe('inactive');

    const offline = vi.fn(async () => { throw new Error('network'); });
    const kept = await refreshStoredLicense(stored, { fetchImpl: offline, config: liveConfig });
    expect(kept.status).toBe('active');
  });

  it('deactivates the stored instance', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(200, {}));
    await deactivateLicense({ key: 'abc', instanceId: 'lki_1' }, { fetchImpl, config: liveConfig });
    expect(fetchImpl.mock.calls[0][0]).toBe('https://live.dodopayments.com/licenses/deactivate');
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({
      license_key: 'abc',
      license_key_instance_id: 'lki_1',
    });
  });
});
