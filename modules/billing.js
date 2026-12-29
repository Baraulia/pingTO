import { BILLING_CONFIG } from './billing-config.js';
import { hasActiveLicense } from './entitlements.js';

export function licenseApiBase(config = BILLING_CONFIG) {
  return config.environment === 'test'
    ? 'https://test.dodopayments.com'
    : 'https://live.dodopayments.com';
}

export function checkoutUrlFor(config = BILLING_CONFIG) {
  const explicit = String(config.checkoutUrl || '').trim();
  if (/^https:\/\//i.test(explicit)) return explicit;
  const id = String(config.productId || '').trim();
  if (!/^pdt_[A-Za-z0-9]+$/.test(id)) return '';
  const host = config.environment === 'test'
    ? 'https://test.checkout.dodopayments.com'
    : 'https://checkout.dodopayments.com';
  return `${host}/buy/${id}`;
}

export function checkoutConfigured(config = BILLING_CONFIG) {
  return Boolean(checkoutUrlFor(config));
}

export function openCheckout(config = BILLING_CONFIG) {
  const url = checkoutUrlFor(config);
  if (!url) {
    const err = new Error('checkout_not_configured');
    err.code = 'checkout_not_configured';
    throw err;
  }
  if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
    chrome.tabs.create({ url });
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

function codeForStatus(path, status) {
  if (path === 'activate' && status === 422) return 'activation_limit';
  if (status === 404) return 'invalid_license';
  if (status === 403) return 'disabled';
  return 'license_http';
}

async function dodoPost(path, body, fetchImpl, config) {
  let res;
  try {
    res = await fetchImpl(`${licenseApiBase(config)}/licenses/${path}`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (cause) {
    const err = new Error('license_http');
    err.code = 'license_http';
    err.cause = cause;
    throw err;
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(json.message || json.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = codeForStatus(path, res.status);
    throw err;
  }
  return json;
}

export function licenseFromDodoActivation(json, key, config = BILLING_CONFIG) {
  const instanceId = String(json?.id || '').trim();
  if (!instanceId) {
    const err = new Error('invalid_license');
    err.code = 'invalid_license';
    throw err;
  }
  const productId = String(json?.product?.product_id || '').trim();
  const expected = String(config.productId || '').trim();
  if (expected && productId && productId !== expected) {
    const err = new Error('invalid_license');
    err.code = 'invalid_license';
    throw err;
  }
  return {
    key: String(key).trim(),
    status: 'active',
    expiresAt: 0,
    instanceId,
    productId,
    provider: 'dodo',
  };
}

export function instanceNameForDevice() {
  const id = typeof chrome !== 'undefined' ? chrome.runtime?.id : '';
  return `pingto-${String(id || 'dev').slice(0, 28)}`;
}

export async function activateLicenseKey(rawKey, opts = {}) {
  const key = String(rawKey || '').trim();
  if (!key) {
    const err = new Error('empty_key');
    err.code = 'empty_key';
    throw err;
  }
  const fetchImpl = opts.fetchImpl || globalThis.fetch.bind(globalThis);
  const config = opts.config || BILLING_CONFIG;
  const instanceName = opts.instanceName || instanceNameForDevice();
  const json = await dodoPost('activate', { license_key: key, name: instanceName }, fetchImpl, config);
  return licenseFromDodoActivation(json, key, config);
}

export async function refreshStoredLicense(license, opts = {}) {
  if (!license?.key) return license || null;
  const fetchImpl = opts.fetchImpl || globalThis.fetch.bind(globalThis);
  const config = opts.config || BILLING_CONFIG;
  const body = { license_key: String(license.key).trim() };
  if (license.instanceId) body.license_key_instance_id = String(license.instanceId);
  try {
    const json = await dodoPost('validate', body, fetchImpl, config);
    return { ...license, status: json.valid === true ? 'active' : 'inactive', provider: 'dodo' };
  } catch (err) {
    if (err?.code === 'invalid_license' || err?.code === 'disabled') {
      return { ...license, status: 'inactive', provider: 'dodo' };
    }
    return license;
  }
}

export async function deactivateLicense(license, opts = {}) {
  const key = String(license?.key || '').trim();
  const instanceId = String(license?.instanceId || '').trim();
  if (!key || !instanceId) return;
  const fetchImpl = opts.fetchImpl || globalThis.fetch.bind(globalThis);
  const config = opts.config || BILLING_CONFIG;
  try {
    await dodoPost('deactivate', {
      license_key: key,
      license_key_instance_id: instanceId,
    }, fetchImpl, config);
  } catch {
    /* local unlock still proceeds */
  }
}

export function billingStatusText(license, t = (k) => k) {
  if (!hasActiveLicense(license)) return t('billingStatusFree');
  if (license.expiresAt) {
    const day = new Date(license.expiresAt).toISOString().slice(0, 10);
    return t('billingStatusProUntil').replace('{date}', day);
  }
  return t('billingStatusPro');
}
