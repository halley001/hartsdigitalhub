// Vercel Serverless Function — GET /api/services
// Public read-only catalog endpoint: the knowledge base both chatbot surfaces
// (app.js's rule router and api/chat.js's LLM system prompt) hydrate from,
// instead of each keeping its own hardcoded copy of packages/pricing/features.
//
// No auth — this is the same catalog data already rendered in services.html,
// just served as JSON. Reads go through Supabase's REST API via api/_supabase.js
// (service_role key, server-side only — never expose it to the client).

import { supabaseConfigured, sbSelectAll } from './_supabase.js';
import { USD_TO_XAF } from './pay/_lib.js';

// Display currencies for i18n.js. Prices are set in USD; these rates only
// draw an "≈ local" figure next to them. Nothing is ever charged at them:
// Mobile Money checkout uses USD_TO_XAF, which also overrides XAF here so
// the two never disagree.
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
  rates.XAF = USD_TO_XAF;
  const body = {
    base: 'USD',
    rates,
    usd_xaf_rate: USD_TO_XAF,
    updated: d.time_last_update_unix ? new Date(d.time_last_update_unix * 1000).toISOString() : null,
    source: 'ExchangeRate-API',            // the feed's terms ask for this credit
    source_url: 'https://www.exchangerate-api.com',
  };
  ratesCache = { at: Date.now(), body };
  return body;
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // GET /api/services?only=rates. Rides on this endpoint (no new function:
  // the Hobby plan's 12-function cap). Needs no Supabase. If the feed is
  // down, the page still gets XAF and shows every other currency as USD.
  if (req.query?.only === 'rates') {
    try {
      const body = await displayRates();
      res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=21600, stale-while-revalidate=86400');
      return res.status(200).json(body);
    } catch (err) {
      console.warn('Display rates unavailable:', err.message);
      res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300');
      return res.status(200).json({ base: 'USD', rates: { USD: 1, XAF: USD_TO_XAF }, usd_xaf_rate: USD_TO_XAF, updated: null, source: null, source_url: null });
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
      return res.status(200).json({ products, usd_xaf_rate: USD_TO_XAF, generatedAt: new Date().toISOString() });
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
