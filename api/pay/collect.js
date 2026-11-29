// POST /api/pay/collect — starts a Mobile Money payment, directly with MTN or
// Orange (api/pay/_mtn.js, api/pay/_orange.js). Two kinds:
//   { package, phone, operator?, lead_id?, add_ons? }   a package SETUP fee (app.js chat flow)
//   { product, quantity, phone, operator?, name, delivery_method, city?, address?, lang? }
//                                                      a shop order (shop.js)
//   operator is 'mtn' or 'orange'; when missing it is taken from the number.
//   MTN: the buyer approves a prompt on their phone.
//   Orange: the response carries payment_url; the buyer's browser goes there.
//   Confirmation arrives via /api/pay/webhook.
// GET  /api/pay/collect?ref=<external_reference> — polls a payment's status.
//
// Merged into one file (dispatched by req.method) to stay within the Vercel
// Hobby plan's 12-serverless-function-per-deployment limit.
//
// Prices are always read server-side (SETUP_FEES_USD for packages, the
// `products` table for the shop). The client never sends an amount, and the
// status a buyer sees is only ever what the operator reported to the server.

import {
  SETUP_FEES_USD, ADDON_PRICES_USD, usdToXaf, normalizePhone, detectOperator, getProvider,
  callbackUrl, supabaseConfigured, sbInsert, sbUpdate, sbSelectOne, fetchProduct, finalizePayment
} from './_lib.js';
import crypto from 'crypto';

const MAX_QTY = 5;
// Where the buyer's browser comes back to after paying on Orange's page.
const SHOP_URL = (process.env.SHOP_URL || 'https://shop.hartsdigitalhub.com').replace(/\/+$/, '');
const APP_URL = (process.env.APP_URL || 'https://app.hartsdigitalhub.com').replace(/\/+$/, '');

export default async function handler(req, res) {
  if (req.method === 'POST') {
    return (req.body && req.body.product) ? handleProductOrder(req, res) : handleInitiate(req, res);
  }
  if (req.method === 'GET') return handleStatus(req, res);
  return res.status(405).json({ error: 'Method not allowed' });
}

// The operator the buyer chose, or the one their number belongs to, and
// whether we can take payments with it yet. Returns { provider } or { error }.
function pickProvider(body, from) {
  const choice = body.operator === 'mtn' || body.operator === 'orange' ? body.operator : detectOperator(from);
  if (!choice) return { status: 400, error: 'Choose MTN MoMo or Orange Money' };
  const provider = getProvider(choice);
  if (!provider.configured()) {
    return {
      status: 503,
      code: 'provider_unavailable',
      error: (choice === 'mtn' ? 'MTN MoMo' : 'Orange Money') + ' payments are not available yet. Message us on WhatsApp to pay.'
    };
  }
  return { provider };
}

async function handleInitiate(req, res) {
  if (!supabaseConfigured()) return res.status(500).json({ error: 'Payment store not configured' });

  const body = req.body || {};
  const { package: pkg, phone, lead_id = null, add_ons = [] } = body;

  // Server-authoritative price (USD) — never trust an amount from the client
  const setupUsd = SETUP_FEES_USD[pkg];
  if (!setupUsd) return res.status(400).json({ error: 'Unknown package' });

  // Validate add-ons against the known catalog and sum their USD prices
  const addonKeys = (Array.isArray(add_ons) ? add_ons : [])
    .filter(k => ADDON_PRICES_USD[k]);
  const addonUsd = addonKeys.reduce((sum, k) => sum + ADDON_PRICES_USD[k], 0);

  const amountUsd = setupUsd + addonUsd;   // what we display/bill in USD
  const amountXaf = usdToXaf(amountUsd);   // what the operator collects (Mobile Money is XAF)

  const from = normalizePhone(phone);
  if (!from) return res.status(400).json({ error: 'Invalid phone number' });

  const picked = pickProvider(body, from);
  if (picked.error) return res.status(picked.status).json({ error: picked.error, code: picked.code || null });

  return startCollect(res, picked.provider, {
    row: {
      lead_id,
      package: pkg,
      payment_type: 'setup',
      add_ons: addonKeys.join(',') || null
    },
    amountUsd, amountXaf, from,
    description: `Harts ${pkg} setup${addonKeys.length ? ' + ' + addonKeys.join('+') : ''}`,
    returnUrl: APP_URL + '/',
    lang: body.lang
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

  // Before anything is stored: can we take this operator's payments at all?
  const picked = pickProvider(b, from);
  if (picked.error) return res.status(picked.status).json({ error: picked.error, code: picked.code || null });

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
      lang: b.lang === 'fr' ? 'fr' : 'en',
      source: 'shop'
    });
  } catch (e) {
    console.error('shop lead insert failed:', e);
    return res.status(500).json({ error: 'Could not create order' });
  }

  return startCollect(res, picked.provider, {
    row: {
      lead_id: lead.id,
      package: product.sku,
      payment_type: 'product',
      quantity,
      delivery_method: method
    },
    amountUsd, amountXaf, from,
    description: `Harts shop: ${quantity} x ${product.name}`,
    returnUrl: SHOP_URL + '/',
    lang: b.lang
  });
}

// ── Shared: record PENDING, then ask the operator to collect ──────────────
async function startCollect(res, provider, { row, amountUsd, amountXaf, from, description, returnUrl, lang }) {
  const external_reference = crypto.randomUUID();

  // 1) Record the intent as PENDING before calling the operator.
  //    amount = what the operator charges (matches its records for reconciliation);
  //    amount_usd = the billed price.
  try {
    await sbInsert('payments', {
      ...row,
      provider: provider.name,
      external_reference,
      amount: amountXaf,
      amount_usd: amountUsd,
      currency: provider.currency(),
      phone: from,
      status: 'PENDING'
    });
  } catch (e) {
    console.error('payments insert failed:', e);
    return res.status(500).json({ error: 'Could not create payment' });
  }

  // 2) Ask the operator to collect
  try {
    const back = `${returnUrl}?ref=${encodeURIComponent(external_reference)}`;
    const started = await provider.start({
      externalReference: external_reference,
      amount: amountXaf,
      phone: from,
      description,
      callbackUrl: callbackUrl(provider.name, external_reference),
      returnUrl: back,
      cancelUrl: back + '&cancelled=1',
      lang
    });

    // 3) Save what the webhook/status check need to match and verify it
    await sbUpdate('payments', 'external_reference', external_reference, {
      reference: started.reference,
      provider_token: started.provider_token || null,
      provider_order_id: started.provider_order_id || null
    });

    return res.status(201).json({
      external_reference,
      provider: provider.name,
      payment_url: started.payment_url || null,   // Orange: send the browser here
      amount_usd: amountUsd,
      amount_xaf: amountXaf,
      currency: 'XAF'
    });
  } catch (e) {
    console.error(`${provider.name} collect failed:`, e);
    await sbUpdate('payments', 'external_reference', external_reference, { status: 'FAILED' }).catch(() => {});
    return res.status(502).json({ error: 'Could not start payment' });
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

    // Still pending and the operator accepted it → ask the operator directly.
    // MTN calls back only once, so this check is what catches a missed callback.
    const provider = getProvider(record.provider);
    if (record.reference && provider && provider.configured()) {
      try {
        const txn = await provider.status(record);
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
