// Vercel Serverless Function — GET /api/services
// Public read-only catalog endpoint: the knowledge base both chatbot surfaces
// (app.js's rule router and api/chat.js's LLM system prompt) hydrate from,
// instead of each keeping its own hardcoded copy of packages/pricing/features.
//
// No auth for reads: this is the same catalog data the site shows, served as
// JSON. The one exception is ?only=admin (the shop admin page), which needs a
// signed-in user on SHOP_ADMIN_EMAILS; see handleAdmin below.
// Everything goes through Supabase's REST API via api/_supabase.js
// (service_role key, server-side only — never expose it to the client).

import { supabaseConfigured, sbSelectAll, sbWrite, sbUpload, sbUserFromToken } from './_supabase.js';

// Display currencies for i18n.js. Prices are set in USD; these rates only
// draw an "≈ local" figure next to them. Nothing is ever charged at them:
// the shop charges in US dollars.
const DISPLAY_CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'XAF', 'XOF', 'NGN', 'GHS', 'KES', 'ZAR',
  'MAD', 'EGP', 'AED', 'INR', 'CNY', 'JPY', 'AUD', 'CHF', 'BRL'];
const RATES_SOURCE = 'https://open.er-api.com/v6/latest/USD'; // free, no key, updated daily
const RATES_KEEP_MS = 6 * 60 * 60 * 1000;
let ratesCache = null; // { at, body } for a warm function instance

async function displayRates() {
  if (ratesCache && Date.now() - ratesCache.at < RATES_KEEP_MS) return ratesCache.body;
  const r = await fetch(RATES_SOURCE, { signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(`rates HTTP ${r.status}`);
  const d = await r.json();
  if (d.result !== 'success' || !d.rates) throw new Error('rates feed returned no rates');
  const rates = {};
  for (const c of DISPLAY_CURRENCIES) {
    const v = Number(d.rates[c]);
    if (v > 0) rates[c] = v;
  }
  rates.USD = 1;
  const body = {
    base: 'USD',
    rates,
    updated: d.time_last_update_unix ? new Date(d.time_last_update_unix * 1000).toISOString() : null,
    source: 'ExchangeRate-API',            // the feed's terms ask for this credit
    source_url: 'https://www.exchangerate-api.com',
  };
  ratesCache = { at: Date.now(), body };
  return body;
}

// ── Shop admin (admin.html on shop.hartsdigitalhub.com) ─────────────────────
// GET  /api/services?only=admin                     → every product, hidden ones too
// POST /api/services?only=admin {action:'save', isNew, product}
// POST /api/services?only=admin {action:'image', sku, type, data(base64)}
// The caller sends its Supabase access token as "Authorization: Bearer …"
// and must be on SHOP_ADMIN_EMAILS (comma-separated, set in Vercel). Lives
// here rather than in its own file: the Hobby plan's 12-function cap.
// There is no delete: hiding (active = false) keeps the row, so past
// payments still point at a real product.

const CATEGORIES = ['laptops', 'accessories', 'storage', 'networking', 'other'];
const CONDITIONS = ['new', 'refurbished', 'used'];
const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const IMAGE_MAX_BYTES = 3 * 1024 * 1024;
const ADMIN_COLS = 'sku,name,category,description,specs,condition,price_usd,stock,image_url,sort_order,active,updated_at';

function adminEmails() {
  return (process.env.SHOP_ADMIN_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
}

// → { user } for an admin, or { status, error } to send back.
async function checkAdmin(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '');
  const user = m ? await sbUserFromToken(m[1]).catch(() => null) : null;
  if (!user || !user.email) return { status: 401, error: 'Sign in again.' };
  if (!adminEmails().includes(String(user.email).toLowerCase())) {
    return { status: 403, error: 'This email is not on the shop admin list.' };
  }
  return { user };
}

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// Checks and cleans a product from the admin form. Returns { row } or { error }.
function cleanProduct(p, isNew) {
  if (!p || typeof p !== 'object') return { error: 'No product sent.' };
  const row = {};
  const sku = str(p.sku, 60).toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{1,59}$/.test(sku)) return { error: 'The SKU must be 2 to 60 lowercase letters, digits or dashes.' };
  if (isNew) row.sku = sku;
  row.name = str(p.name, 120);
  if (row.name.length < 2) return { error: 'Enter a product name.' };
  row.category = CATEGORIES.includes(p.category) ? p.category : null;
  if (!row.category) return { error: 'Pick a category.' };
  row.condition = CONDITIONS.includes(p.condition) ? p.condition : null;
  if (!row.condition) return { error: 'Pick a condition.' };
  const price = Math.round(Number(p.price_usd) * 100) / 100;
  if (!(price > 0 && price <= 100000)) return { error: 'Enter a price in US dollars, above 0.' };
  row.price_usd = price;
  const stock = Number(p.stock);
  if (!Number.isInteger(stock) || stock < 0 || stock > 9999) return { error: 'Stock must be a whole number from 0 to 9999.' };
  row.stock = stock;
  row.description = str(p.description, 2000) || null;
  row.specs = (Array.isArray(p.specs) ? p.specs : [])
    .map(s => str(s, 120)).filter(Boolean).slice(0, 8);
  const order = Number(p.sort_order);
  row.sort_order = Number.isInteger(order) ? Math.max(-9999, Math.min(9999, order)) : 0;
  row.active = p.active !== false;
  row.updated_at = new Date().toISOString();
  return { row, sku };
}

async function handleAdmin(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  if (!supabaseConfigured()) return res.status(500).json({ error: 'Catalog store not configured' });
  if (!adminEmails().length) return res.status(503).json({ error: 'No shop admins are set up yet (SHOP_ADMIN_EMAILS).' });

  const who = await checkAdmin(req);
  if (who.error) return res.status(who.status).json({ error: who.error });

  try {
    if (req.method === 'GET') {
      const products = await sbSelectAll('products', `select=${ADMIN_COLS}&order=category.asc,sort_order.asc,name.asc`);
      return res.status(200).json({ email: who.user.email, products });
    }

    const body = req.body || {};
    if (body.action === 'save') {
      const isNew = body.isNew === true;
      const { row, sku, error } = cleanProduct(body.product, isNew);
      if (error) return res.status(400).json({ error });
      let saved;
      try {
        saved = isNew
          ? await sbWrite('POST', 'products', `select=${ADMIN_COLS}`, row)
          : await sbWrite('PATCH', 'products', `sku=eq.${encodeURIComponent(sku)}&select=${ADMIN_COLS}`, row);
      } catch (e) {
        if (e.status === 409) return res.status(409).json({ error: 'A product with this SKU already exists. Choose another SKU.' });
        throw e;
      }
      if (!saved.length) return res.status(404).json({ error: 'That product no longer exists.' });
      return res.status(200).json({ product: saved[0] });
    }

    if (body.action === 'image') {
      const sku = str(body.sku, 60).toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]{1,59}$/.test(sku)) return res.status(400).json({ error: 'Save the product before adding a photo.' });
      const ext = IMAGE_TYPES[body.type];
      if (!ext) return res.status(400).json({ error: 'The photo must be a JPEG, PNG or WebP image.' });
      const bytes = Buffer.from(String(body.data || ''), 'base64');
      if (!bytes.length) return res.status(400).json({ error: 'The photo was empty.' });
      if (bytes.length > IMAGE_MAX_BYTES) return res.status(413).json({ error: 'The photo is too large (3 MB at most).' });
      // A new file name each time, so browsers and the CDN never show an old photo.
      const url = await sbUpload('product-images', `${sku}/${Date.now()}.${ext}`, bytes, body.type);
      const saved = await sbWrite('PATCH', 'products', `sku=eq.${encodeURIComponent(sku)}&select=${ADMIN_COLS}`,
        { image_url: url, updated_at: new Date().toISOString() });
      if (!saved.length) return res.status(404).json({ error: 'Save the product before adding a photo.' });
      return res.status(200).json({ product: saved[0] });
    }

    return res.status(400).json({ error: 'Unknown action' });
  } catch (err) {
    console.error('Shop admin error:', err);
    return res.status(502).json({ error: 'The catalog could not be updated. Try again in a moment.' });
  }
}

export default async function handler(req, res) {
  if (req.query?.only === 'admin') return handleAdmin(req, res);

  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // GET /api/services?only=rates. Rides on this endpoint (no new function:
  // the Hobby plan's 12-function cap). Needs no Supabase. If the feed is
  // down, the page shows USD only.
  if (req.query?.only === 'rates') {
    try {
      const body = await displayRates();
      res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=21600, stale-while-revalidate=86400');
      return res.status(200).json(body);
    } catch (err) {
      console.warn('Display rates unavailable:', err.message);
      res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300');
      return res.status(200).json({ base: 'USD', rates: { USD: 1 }, updated: null, source: null, source_url: null });
    }
  }

  if (!supabaseConfigured()) {
    return res.status(500).json({ error: 'Catalog store not configured' });
  }

  try {
    // The FAQ rows ride along on this endpoint rather than getting their own
    // route: the Vercel Hobby plan caps a deployment at 12 serverless functions
    // and this project is at exactly 12 (see the note in api/pay/collect.js,
    // which was merged for the same reason).
    //
    // Its failure is deliberately non-fatal. The `faq` table is created by
    // supabase/faq.sql, which is run by hand — until that happens PostgREST
    // returns 404 here, and letting that reject would take the service catalog
    // down with it for every visitor. app.js already falls back to its bundled
    // FAQ set, so an empty array is a graceful outcome, not an outage.
    // Shop products (supabase/products.sql) ride on this endpoint for the same
    // reason: GET /api/services?only=products, used by shop.js. Only the
    // columns the shop shows are selected. Stock here is for display; the
    // real check happens in api/pay/collect.js at checkout.
    if (req.query?.only === 'products') {
      const cols = 'sku,name,category,description,specs,condition,price_usd,stock,image_url';
      const products = await sbSelectAll('products',
        `select=${cols}&active=eq.true&price_usd=gt.0&order=category.asc,sort_order.asc`);
      res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=60, stale-while-revalidate=300');
      // card: whether the card checkout can run (both Stripe keys set). When
      // it can't, shop.js offers only the WhatsApp order. Not a secret.
      const card = Boolean(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_WEBHOOK_SECRET);
      return res.status(200).json({ products, card, generatedAt: new Date().toISOString() });
    }

    // GET /api/services?only=shop_open → { open }: whether the shop lists
    // anything, so site-chrome.js shows the Shop link only when it does.
    if (req.query?.only === 'shop_open') {
      const rows = await sbSelectAll('products', 'select=sku&active=eq.true&price_usd=gt.0&limit=1');
      res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300, stale-while-revalidate=3600');
      return res.status(200).json({ open: rows.length > 0 });
    }

    const [items, addons, faqs] = await Promise.all([
      sbSelectAll('services', 'active=eq.true&order=kind.asc,sort_order.asc'),
      sbSelectAll('service_addons', 'active=eq.true&order=sort_order.asc'),
      sbSelectAll('faq', 'active=eq.true&order=category.asc,sort_order.asc')
        .catch(err => { console.warn('FAQ table unavailable (run supabase/faq.sql):', err.message); return []; })
    ]);

    // Edge-cached for 5 minutes (stale-while-revalidate up to an hour), so
    // Supabase gets hit roughly once per window total, not once per request.
    res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300, stale-while-revalidate=3600');
    return res.status(200).json({ items, addons, faqs, generatedAt: new Date().toISOString() });
  } catch (err) {
    console.error('Error fetching services catalog:', err);
    return res.status(502).json({ error: 'Catalog unavailable' });
  }
}
