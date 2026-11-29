// Orange Money — Web Payment (Cameroon).
// Underscore-prefixed → Vercel does NOT expose this as a route.
//
// Flow: we create a web payment and get back a payment_url, a pay_token and a
// notif_token. The buyer's browser goes to Orange's payment page, then comes
// back to return_url (or cancel_url). Orange posts the result to notif_url;
// we check its notif_token matches the one we stored, and then ask Orange for
// the transaction status anyway. Only that status query is trusted.
//
// VERIFY BEFORE GOING LIVE: these endpoint paths follow the published Orange
// Money Web Payment flow for Cameroon, but this integration was written before
// you had Orange credentials. When Orange gives you access, compare the paths
// and field names with their documentation; each path is an env var so a
// difference is a settings change, not a code change.
//
// Env vars:
//   ORANGE_AUTH_HEADER     The "Authorization header" value from your app on
//                          developer.orange.com, e.g. 'Basic xxxx' (consumer key)
//   ORANGE_MERCHANT_KEY    Merchant key Orange issues with your merchant account
//   ORANGE_TOKEN_URL       default https://api.orange.com/oauth/v3/token
//   ORANGE_WEBPAY_BASE     default https://api.orange.com/orange-money-webpay/cm/v1
//                          (Orange's test environment uses a /dev/ path instead)
//   ORANGE_CREATE_PATH     default /webpayment
//   ORANGE_STATUS_PATH     default /transactionstatus
//   ORANGE_CURRENCY        'XAF' (default); the test environment may require 'OUV'

const cfg = () => ({
  auth: process.env.ORANGE_AUTH_HEADER,
  merchantKey: process.env.ORANGE_MERCHANT_KEY,
  tokenUrl: process.env.ORANGE_TOKEN_URL || 'https://api.orange.com/oauth/v3/token',
  base: (process.env.ORANGE_WEBPAY_BASE || 'https://api.orange.com/orange-money-webpay/cm/v1').replace(/\/+$/, ''),
  createPath: process.env.ORANGE_CREATE_PATH || '/webpayment',
  statusPath: process.env.ORANGE_STATUS_PATH || '/transactionstatus',
  currency: process.env.ORANGE_CURRENCY || 'XAF'
});

export const name = 'orange';

export function configured() {
  const c = cfg();
  return Boolean(c.auth && c.merchantKey);
}

export function currency() { return cfg().currency; }

let cached = { token: null, until: 0 };

export async function getToken() {
  if (cached.token && Date.now() < cached.until) return cached.token;
  const c = cfg();
  const r = await fetch(c.tokenUrl, {
    method: 'POST',
    headers: {
      Authorization: c.auth.startsWith('Basic ') ? c.auth : `Basic ${c.auth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json'
    },
    body: 'grant_type=client_credentials'
  });
  if (!r.ok) throw new Error(`Orange token request failed (${r.status})`);
  const d = await r.json();
  cached = { token: d.access_token, until: Date.now() + Math.max(60, Number(d.expires_in || 3600) - 60) * 1000 };
  return cached.token;
}

// Orange wants a short order id of its own; derived from our UUID so it is
// unique and can be stored next to it.
export function orderIdFor(externalReference) {
  return 'H' + externalReference.replace(/-/g, '').slice(0, 24);
}

// Starts the payment. Returns { reference: pay_token, provider_token:
// notif_token, provider_order_id, payment_url }.
export async function start({ externalReference, amount, description, callbackUrl, returnUrl, cancelUrl, lang }) {
  const c = cfg();
  const token = await getToken();
  const orderId = orderIdFor(externalReference);
  const r = await fetch(c.base + c.createPath, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      merchant_key: c.merchantKey,
      currency: c.currency,
      order_id: orderId,
      amount: Number(amount),
      return_url: returnUrl,
      cancel_url: cancelUrl,
      notif_url: callbackUrl,
      lang: lang === 'fr' ? 'fr' : 'en',
      reference: description.slice(0, 30)
    })
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.payment_url || !d.pay_token) {
    throw new Error(`Orange webpayment failed (${r.status}): ${JSON.stringify(d).slice(0, 300)}`);
  }
  // Only ever send the buyer to Orange's own pages.
  const host = new URL(d.payment_url).hostname;
  // (Orange's payment pages are on orange.com, orange.cm or orange-money.com.)
  if (!/(^|\.)(orange\.(com|cm)|orange-money\.com)$/i.test(host)) throw new Error(`Unexpected Orange payment_url host: ${host}`);

  return {
    reference: d.pay_token,
    provider_token: d.notif_token || null,
    provider_order_id: orderId,
    payment_url: d.payment_url
  };
}

// The true status, normalized for finalizePayment().
export async function status(record) {
  const c = cfg();
  const token = await getToken();
  const r = await fetch(c.base + c.statusPath, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      order_id: record.provider_order_id,
      amount: Number(record.amount),
      pay_token: record.reference
    })
  });
  if (!r.ok) throw new Error(`Orange status query failed (${r.status})`);
  const d = await r.json();
  const s = String(d.status || '').toUpperCase();
  return {
    status: s === 'SUCCESS' || s === 'SUCCESSFUL' ? 'SUCCESSFUL'
      : (s === 'FAILED' || s === 'EXPIRED' || s === 'CANCELLED') ? 'FAILED' : 'PENDING',
    // The status is asked for this exact order, amount and token, so Orange
    // confirming it confirms the amount; use its own figure when it sends one.
    amount: d.amount != null ? Number(d.amount) : Number(record.amount),
    currency: c.currency,
    operator: 'Orange',
    operator_reference: d.txnid || null
  };
}
