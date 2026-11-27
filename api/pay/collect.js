// POST /api/pay/collect — starts a Campay Mobile Money "collect". Two kinds:
//   { package, phone, lead_id?, add_ons? }   a package SETUP fee (app.js chat flow)
//   { product, quantity, phone, name, delivery_method, city?, address? }
//                                            a shop order (shop.js)
//   Confirmation arrives via /api/pay/webhook.
// GET  /api/pay/collect?ref=<external_reference> — polls a collection's status
//   (was /api/pay/status).
//
// Merged into one file (dispatched by req.method) to stay within the Vercel
// Hobby plan's 12-serverless-function-per-deployment limit — adding
// api/services.js as a 13th function pushed deploys over it. Safe to merge:
// both directions are called only from our own client code (app.js's
// initiatePayment/pollPaymentStatus, and shop.js) — unlike
// /api/pay/webhook.js, which is Campay's registered external callback URL.
//
// Prices are always read server-side (SETUP_FEES_USD for packages, the
// `products` table for the shop). The client never sends an amount, and the
// status a buyer sees is only ever what Campay reported to the server.

import {
  CAMPAY_BASE, SETUP_FEES_USD, ADDON_PRICES_USD, usdToXaf, getCampayToken, normalizePhone,
  fetchCampayTransaction, supabaseConfigured, sbInsert, sbUpdate, sbSelectOne,
  fetchProduct, finalizePayment
} from './_lib.js';
import crypto from 'crypto';

const MAX_QTY = 5;

export default async function handler(req, res) {
  if (req.method === 'POST') {
    return (req.body && req.body.product) ? handleProductOrder(req, res) : handleInitiate(req, res);
  }
  if (req.method === 'GET') return handleStatus(req, res);
  return res.status(405).json({ error: 'Method not allowed' });
}

async function handleInitiate(req, res) {
  if (!supabaseConfigured()) return res.status(500).json({ error: 'Payment store not configured' });

  const { package: pkg, phone, lead_id = null, add_ons = [] } = req.body || {};

  // Server-authoritative price (USD) — never trust an amount from the client
  const setupUsd = SETUP_FEES_USD[pkg];
  if (!setupUsd) return res.status(400).json({ error: 'Unknown package' });

  // Validate add-ons against the known catalog and sum their USD prices
  const addonKeys = (Array.isArray(add_ons) ? add_ons : [])
    .filter(k => ADDON_PRICES_USD[k]);
  const addonUsd = addonKeys.reduce((sum, k) => sum + ADDON_PRICES_USD[k], 0);

  const amountUsd = setupUsd + addonUsd;   // what we display/bill in USD
  const amountXaf = usdToXaf(amountUsd);   // what Campay actually collects (Mobile Money is XAF)

  const from = normalizePhone(phone);
  if (!from) return res.status(400).json({ error: 'Invalid phone number' });

  return startCollect(res, {
    row: {
      lead_id,
      package: pkg,
      payment_type: 'setup',
      add_ons: addonKeys.join(',') || null
    },
    amountUsd, amountXaf, from,
    description: `Harts ${pkg} setup${addonKeys.length ? ' + ' + addonKeys.join('+') : ''} ($${amountUsd})`
  });
}

// ── Shop order ────────────────────────────────────────────────────────────
function cleanText(v, max) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
}

async function handleProductOrder(req, res) {
  if (!supabaseConfigured()) return res.status(500).json({ error: 'Payment store not configured' });

  const b = req.body || {};
  const sku = cleanText(b.product, 80);
  const quantity = Number.parseInt(b.quantity, 10) || 1;
  const name = cleanText(b.name, 80);
  const method = b.delivery_method === 'pickup' ? 'pickup' : b.delivery_method === 'delivery' ? 'delivery' : null;
  const city = cleanText(b.city, 60);
  const address = cleanText(b.address, 200);

  if (quantity < 1 || quantity > MAX_QTY) return res.status(400).json({ error: 'Quantity must be between 1 and ' + MAX_QTY });
  if (name.length < 2) return res.status(400).json({ error: 'Please enter your name' });
  if (!method) return res.status(400).json({ error: 'Choose delivery or pickup' });
  if (method === 'delivery' && (!city || address.length < 5)) {
    return res.status(400).json({ error: 'Please enter your city and delivery address' });
  }

  const from = normalizePhone(b.phone);
  if (!from) return res.status(400).json({ error: 'Enter a Cameroon MTN or Orange number (9 digits)' });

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

  const amountUsd = Math.round(Number(product.price_usd) * quantity * 100) / 100;
  const amountXaf = usdToXaf(amountUsd);

  // The buyer's name and where the order goes live on the lead, so the team
  // can arrange delivery or pickup on WhatsApp.
  let lead;
  try {
    lead = await sbInsert('leads', {
      name,
      phone: from,
      city: method === 'delivery' ? city : null,
      package: product.sku,
      summary: `Shop order: ${quantity} x ${product.name} ($${amountUsd}). ` +
        (method === 'delivery' ? `Delivery to: ${address}, ${city}.` : 'Pickup by appointment in Douala.'),
      lang: 'en',
      source: 'shop'
    });
  } catch (e) {
    console.error('shop lead insert failed:', e);
    return res.status(500).json({ error: 'Could not create order' });
  }

  return startCollect(res, {
    row: {
      lead_id: lead.id,
      package: product.sku,
      payment_type: 'product',
      quantity,
      delivery_method: method
    },
    amountUsd, amountXaf, from,
    description: `Harts shop: ${quantity} x ${product.name}`.slice(0, 90) + ` ($${amountUsd})`
  });
}

// ── Shared: record PENDING, then ask Campay to collect ─────────────────────
async function startCollect(res, { row, amountUsd, amountXaf, from, description }) {
  const external_reference = crypto.randomUUID();

  // 1) Record the intent as PENDING before calling the gateway.
  //    amount = XAF actually charged (matches Campay for reconciliation); amount_usd = billed price.
  try {
    await sbInsert('payments', {
      ...row,
      external_reference,
      amount: amountXaf,
      amount_usd: amountUsd,
      currency: 'XAF',
      phone: from,
      status: 'PENDING'
    });
  } catch (e) {
    console.error('payments insert failed:', e);
    return res.status(500).json({ error: 'Could not create payment' });
  }

  // 2) Ask Campay to collect from the customer's phone
  try {
    const token = await getCampayToken();
    const resp = await fetch(`${CAMPAY_BASE}/api/collect/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Token ${token}` },
      body: JSON.stringify({
        amount: String(amountXaf),
        currency: 'XAF',
        from,
        description,
        external_reference
      })
    });

    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.reference) {
      console.error('Campay collect failed:', resp.status, data);
      await sbUpdate('payments', 'external_reference', external_reference, { status: 'FAILED' });
      return res.status(502).json({ error: 'Could not start payment', detail: data?.message || null });
    }

    // 3) Save Campay's reference so the webhook/status can match it
    await sbUpdate('payments', 'external_reference', external_reference, { reference: data.reference });

    return res.status(201).json({
      external_reference,
      reference: data.reference,
      ussd_code: data.ussd_code || null,
      operator: data.operator || null,
      amount_usd: amountUsd,
      amount_xaf: amountXaf,
      currency: 'XAF'
    });
  } catch (e) {
    console.error('initiate error:', e);
    await sbUpdate('payments', 'external_reference', external_reference, { status: 'FAILED' }).catch(() => {});
    return res.status(500).json({ error: 'Payment initiation failed' });
  }
}

async function handleStatus(req, res) {
  if (!supabaseConfigured()) return res.status(500).json({ error: 'Payment store not configured' });

  const ref = req.query?.ref;
  if (!ref) return res.status(400).json({ error: 'Missing ref' });

  try {
    const record = await sbSelectOne('payments', 'external_reference', ref);
    if (!record) return res.status(404).json({ error: 'Not found' });

    // Finalized already (normally by the webhook)
    if (record.status === 'SUCCESSFUL' || record.status === 'FAILED') {
      return res.status(200).json({ status: record.status });
    }

    // Still pending and we have a gateway reference → ask Campay server-side,
    // in case its callback is late. Same rules as the webhook.
    if (record.reference) {
      try {
        const txn = await fetchCampayTransaction(record.reference);
        const finalStatus = await finalizePayment(record, txn);
        return res.status(200).json({ status: finalStatus });
      } catch (e) {
        console.error('status live-check failed:', e);
        return res.status(200).json({ status: 'PENDING' });
      }
    }

    return res.status(200).json({ status: record.status || 'PENDING' });
  } catch (e) {
    console.error('status error:', e);
    return res.status(500).json({ error: 'Status check failed' });
  }
}
