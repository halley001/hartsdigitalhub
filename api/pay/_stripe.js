// Stripe Checkout, card payments in US dollars. Underscore-prefixed, so
// Vercel does not expose it as a route; collect.js and webhook.js import it.
//
// Talks to Stripe's REST API with fetch, so there is no SDK to install.
//
// Env (Vercel → Settings → Environment Variables, never in code):
//   STRIPE_SECRET_KEY      sk_test_… while testing, sk_live_… when live
//   STRIPE_WEBHOOK_SECRET  whsec_… from the webhook endpoint in the Stripe
//                          dashboard (Developers → Webhooks), pointing at
//                          https://www.hartsdigitalhub.com/api/pay/webhook

import crypto from 'crypto';

const API = 'https://api.stripe.com/v1';
const TOLERANCE_SEC = 300; // reject webhook signatures older than 5 minutes

export const name = 'stripe';
export const configured = () => Boolean(process.env.STRIPE_SECRET_KEY);
export const webhookConfigured = () => Boolean(process.env.STRIPE_WEBHOOK_SECRET);
// 'test' | 'live' | null, from the key prefix. Not secret.
export function mode() {
  const k = process.env.STRIPE_SECRET_KEY || '';
  if (k.startsWith('sk_test_') || k.startsWith('rk_test_')) return 'test';
  if (k.startsWith('sk_live_') || k.startsWith('rk_live_')) return 'live';
  return null;
}

// Stripe's API takes form encoding, with nested keys written a[b][c].
function form(obj, prefix, out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') form(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

async function call(method, path, params, idempotencyKey) {
  const headers = { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}` };
  let body;
  if (params) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = form(params).toString();
  }
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  const r = await fetch(API + path, { method, headers, body, signal: AbortSignal.timeout(10000) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Stripe ${method} ${path} failed (${r.status}): ${d.error?.message || 'no message'}`);
  return d;
}

// A Checkout Session for one line item, priced in USD cents by the server.
// Returns { id, url }: the browser is sent to url, on checkout.stripe.com.
export async function createCheckout({ externalReference, itemName, unitAmountCents, quantity, successUrl, cancelUrl, lang }) {
  const session = await call('POST', '/checkout/sessions', {
    mode: 'payment',
    client_reference_id: externalReference,
    metadata: { external_reference: externalReference },
    payment_intent_data: { metadata: { external_reference: externalReference }, description: itemName },
    line_items: {
      0: {
        quantity,
        price_data: { currency: 'usd', unit_amount: unitAmountCents, product_data: { name: itemName } }
      }
    },
    success_url: successUrl,
    cancel_url: cancelUrl,
    locale: lang === 'fr' ? 'fr' : 'en',
    // 30 minutes is Stripe's minimum. An expired session tells our webhook
    // the payment failed, so the order does not sit as pending.
    expires_at: Math.floor(Date.now() / 1000) + 31 * 60
  }, `checkout-${externalReference}`);
  if (!session.id || !session.url) throw new Error('Stripe returned no session url');
  return { id: session.id, url: session.url };
}

export const isCheckoutUrl = (u) => {
  try { const x = new URL(u); return x.protocol === 'https:' && x.hostname === 'checkout.stripe.com'; }
  catch { return false; }
};

// Verify a webhook against STRIPE_WEBHOOK_SECRET, the way Stripe's own
// libraries do: header "t=<unix>,v1=<hex>[,v1=…]"; the signed payload is
// "<t>.<raw body>", HMAC-SHA256. Returns the parsed event, or throws.
export function verifyWebhook(rawBody, header, secret = process.env.STRIPE_WEBHOOK_SECRET, now = Date.now()) {
  if (!secret) throw new Error('STRIPE_WEBHOOK_SECRET is not set');
  if (!header) throw new Error('missing Stripe-Signature header');
  const parts = String(header).split(',').map(p => p.split('='));
  const t = Number((parts.find(([k]) => k === 't') || [])[1]);
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!t || !sigs.length) throw new Error('malformed Stripe-Signature header');
  if (Math.abs(now / 1000 - t) > TOLERANCE_SEC) throw new Error('webhook timestamp outside tolerance');

  const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`, 'utf8').digest();
  const ok = sigs.some(s => {
    const got = Buffer.from(String(s), 'hex');
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  });
  if (!ok) throw new Error('webhook signature does not match');
  return JSON.parse(rawBody);
}

// What a Checkout Session event means for our payment row. The amount is in
// dollars (Stripe sends cents). status is SUCCESSFUL, FAILED or PENDING.
export function outcome(event) {
  const s = event?.data?.object || {};
  let status = 'PENDING';
  switch (event?.type) {
    case 'checkout.session.completed':
      // Cards are paid at this point. Delayed methods say 'unpaid' here and
      // settle later with one of the async events below.
      if (s.payment_status === 'paid' || s.payment_status === 'no_payment_required') status = 'SUCCESSFUL';
      break;
    case 'checkout.session.async_payment_succeeded': status = 'SUCCESSFUL'; break;
    case 'checkout.session.async_payment_failed':
    case 'checkout.session.expired': status = 'FAILED'; break;
  }
  return {
    status,
    sessionId: s.id || null,
    externalReference: s.metadata?.external_reference || s.client_reference_id || null,
    amount: Number.isFinite(s.amount_total) ? s.amount_total / 100 : null,
    currency: String(s.currency || '').toUpperCase(),
    operator: 'Stripe',
    operator_reference: typeof s.payment_intent === 'string' ? s.payment_intent : (s.payment_intent?.id || null),
    email: s.customer_details?.email || null
  };
}

// Health check: an authenticated read that changes nothing.
export async function ping() {
  await call('GET', '/balance');
}
