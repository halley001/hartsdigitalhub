// POST /api/pay/collect — starts a card payment for a shop order, through
// Stripe Checkout in US dollars (api/pay/_stripe.js).
//   body: { product, quantity, phone, name, delivery_method, city?, address?, lang? }
//   answers: { external_reference, checkout_url, amount_usd, currency: 'USD' }
//   The browser goes to checkout_url (checkout.stripe.com). Stripe sends the
//   buyer back to the shop at /?ref=<external_reference>.
// GET  /api/pay/collect?ref=<external_reference> — the payment's status as
//   stored. Only api/pay/webhook.js, on a signed Stripe event, ever moves a
//   payment out of PENDING; nothing the browser sends can.
//
// One file for both methods: the Vercel Hobby plan's 12-function limit.
//
// The price is always read server-side from the `products` table. The client
// never sends an amount.

import crypto from 'crypto';
import { supabaseConfigured, sbInsert, sbUpdate, sbSelectOne, fetchProduct } from './_lib.js';
import * as stripe from './_stripe.js';

const MAX_QTY = 5;
// Where Stripe sends the buyer back to.
const SHOP_URL = (process.env.SHOP_URL || 'https://shop.hartsdigitalhub.com').replace(/\/+$/, '');

export default async function handler(req, res) {
  if (req.method === 'POST') return handleProductOrder(req, res);
  if (req.method === 'GET') return handleStatus(req, res);
  return res.status(405).json({ error: 'Method not allowed' });
}

function cleanText(v, max) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
}

// A WhatsApp number in international form, digits only (e.g. 2376XXXXXXXX).
// A 9-digit number starting with 6 is taken as Cameroonian.
function normalizePhone(raw) {
  const s = String(raw || '').trim();
  let d = s.replace(/\D/g, '');
  if (s.startsWith('00')) d = d.slice(2);
  if (d.length === 9 && d.startsWith('6')) d = '237' + d;
  return d.length >= 8 && d.length <= 15 ? d : null;
}

async function handleProductOrder(req, res) {
  if (!supabaseConfigured()) return res.status(500).json({ error: 'Payment store not configured' });
  // Without the webhook secret no payment could ever be confirmed, so the
  // checkout stays closed until both are set (the shop hides it too).
  if (!stripe.configured() || !stripe.webhookConfigured()) {
    return res.status(503).json({
      error: 'Card payments are not available yet. Message us on WhatsApp to order.',
      code: 'provider_unavailable'
    });
  }

  const b = req.body || {};
  const sku = cleanText(b.product, 80);
  const quantity = Number.parseInt(b.quantity, 10) || 1;
  const name = cleanText(b.name, 80);
  const method = b.delivery_method === 'pickup' ? 'pickup' : b.delivery_method === 'delivery' ? 'delivery' : null;
  const city = cleanText(b.city, 60);
  const address = cleanText(b.address, 200);
  const lang = b.lang === 'fr' ? 'fr' : 'en';

  if (quantity < 1 || quantity > MAX_QTY) return res.status(400).json({ error: 'Quantity must be between 1 and ' + MAX_QTY });
  if (name.length < 2) return res.status(400).json({ error: 'Please enter your name' });
  if (!method) return res.status(400).json({ error: 'Choose delivery or pickup' });
  if (method === 'delivery' && (!city || address.length < 5)) {
    return res.status(400).json({ error: 'Please enter your city and delivery address' });
  }
  const phone = normalizePhone(b.phone);
  if (!phone) return res.status(400).json({ error: 'Enter your WhatsApp number with its country code' });

  let product;
  try {
    product = await fetchProduct(sku);
  } catch (e) {
    console.error('product lookup failed:', e);
    return res.status(502).json({ error: 'Shop unavailable, please try again' });
  }
  if (!product || !(Number(product.price_usd) > 0)) return res.status(404).json({ error: 'This product is no longer available' });
  if (Number(product.stock) < quantity) {
    return res.status(409).json({ error: product.stock > 0 ? `Only ${product.stock} left in stock` : 'Out of stock' });
  }

  const unitCents = Math.round(Number(product.price_usd) * 100);
  const amountUsd = (unitCents * quantity) / 100;

  // The buyer's name and where the order goes live on the lead, so the team
  // can arrange delivery or pickup on WhatsApp.
  let lead;
  try {
    lead = await sbInsert('leads', {
      name,
      phone,
      city: method === 'delivery' ? city : null,
      package: product.sku,
      summary: `Shop order: ${quantity} x ${product.name} ($${amountUsd}). ` +
        (method === 'delivery' ? `Delivery to: ${address}, ${city}.` : 'Pickup by appointment in Douala.'),
      lang,
      source: 'shop'
    });
  } catch (e) {
    console.error('shop lead insert failed:', e);
    return res.status(500).json({ error: 'Could not create order' });
  }

  const external_reference = crypto.randomUUID();

  // 1) Record the order as PENDING before calling Stripe.
  try {
    await sbInsert('payments', {
      lead_id: lead.id,
      package: product.sku,
      payment_type: 'product',
      quantity,
      delivery_method: method,
      provider: stripe.name,
      external_reference,
      amount: amountUsd,
      amount_usd: amountUsd,
      currency: 'USD',
      phone,
      status: 'PENDING'
    });
  } catch (e) {
    console.error('payments insert failed:', e);
    return res.status(500).json({ error: 'Could not create payment' });
  }

  // 2) Open a Checkout Session, and keep its id to match the webhook to.
  try {
    const back = `${SHOP_URL}/?ref=${encodeURIComponent(external_reference)}`;
    const session = await stripe.createCheckout({
      externalReference: external_reference,
      itemName: `${product.name}`.slice(0, 200),
      unitAmountCents: unitCents,
      quantity,
      successUrl: back,
      cancelUrl: back + '&cancelled=1',
      lang
    });
    await sbUpdate('payments', 'external_reference', external_reference, { reference: session.id });

    return res.status(201).json({
      external_reference,
      checkout_url: session.url,
      amount_usd: amountUsd,
      currency: 'USD'
    });
  } catch (e) {
    console.error('stripe checkout failed:', e);
    await sbUpdate('payments', 'external_reference', external_reference, { status: 'FAILED' }).catch(() => {});
    return res.status(502).json({ error: 'Could not start payment' });
  }
}

async function handleStatus(req, res) {
  if (!supabaseConfigured()) return res.status(500).json({ error: 'Payment store not configured' });

  const ref = String(req.query?.ref || '');
  if (!/^[0-9a-f-]{36}$/i.test(ref)) return res.status(400).json({ error: 'Missing ref' });

  try {
    const record = await sbSelectOne('payments', 'external_reference', ref);
    if (!record) return res.status(404).json({ error: 'Not found' });
    return res.status(200).json({ status: record.status || 'PENDING' });
  } catch (e) {
    console.error('status error:', e);
    return res.status(500).json({ error: 'Status check failed' });
  }
}
