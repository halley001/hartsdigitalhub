// Shared helpers for the Mobile Money payment endpoints (api/pay/*).
// Underscore-prefixed → Vercel does NOT expose this as a route, but it can be imported.
//
// We take payments directly from the two operators, each in its own module
// with the same shape (configured, start, status):
//   _mtn.js     MTN Mobile Money, Collection API (Request to Pay)
//   _orange.js  Orange Money, Web Payment
// See those files for their env vars. Shared env vars:
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY  — same as the leads endpoint
//   USD_XAF_RATE        — USD → XAF rate for charging (default 600)
//   PAY_CALLBACK_BASE   — where operators call us back (default
//                         https://www.hartsdigitalhub.com; must match the
//                         callback host registered with MTN)

import { notifyShopOrderPaid } from '../_notify.js';
import * as mtn from './_mtn.js';
import * as orange from './_orange.js';

// --- Operators --------------------------------------------------------------

export const PROVIDERS = { mtn, orange };
export const getProvider = (key) => PROVIDERS[key] || null;

export const CALLBACK_BASE = (process.env.PAY_CALLBACK_BASE || 'https://www.hartsdigitalhub.com').replace(/\/+$/, '');
export const callbackUrl = (provider, externalReference) =>
  `${CALLBACK_BASE}/api/pay/webhook?provider=${provider}&ref=${encodeURIComponent(externalReference)}`;

// Cameroon prefixes (after 237). MTN: 67x, 650–654, 680–684.
// Orange: 69x, 655–659, 685–689. The buyer's own choice always wins; this
// only pre-selects and fills in when no choice was sent.
export function detectOperator(phone237) {
  const n = String(phone237 || '').replace(/^237/, '');
  if (/^6(7\d|5[0-4]|8[0-4])/.test(n)) return 'mtn';
  if (/^6(9\d|5[5-9]|8[5-9])/.test(n)) return 'orange';
  return null;
}

// Prices are set in USD (canonical). We DISPLAY USD but CHARGE the XAF equivalent,
// because Mobile Money in Cameroon is XAF. Rate is env-configurable.
export const USD_TO_XAF = Number(process.env.USD_XAF_RATE || 600);
export const usdToXaf = (usd) => Math.round(Number(usd) * USD_TO_XAF);

// Server-authoritative setup fees (USD). The client never sends the price.
export const SETUP_FEES_USD = {
  starter: 80,
  essential: 125,
  growth: 200,
  pro: 400,
  build_only: 300
};

// One-time add-ons (USD), charged together with the setup fee. Also server-authoritative.
export const ADDON_PRICES_USD = {
  logo: 40,
  full_branding: 130
};

// Normalize a Cameroon number to the 237XXXXXXXXX (MSISDN) form both operators use.
export function normalizePhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.startsWith('237') && digits.length === 12) return digits;
  if (digits.length === 9) return '237' + digits;
  return null; // invalid
}

// --- Supabase (REST) ------------------------------------------------------

function sbHeaders(extra = {}) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return {
    'Content-Type': 'application/json',
    apikey: key,
    Authorization: `Bearer ${key}`,
    ...extra
  };
}

export function supabaseConfigured() {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

export async function sbInsert(table, row) {
  const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/${table}`, {
    method: 'POST',
    headers: sbHeaders({ Prefer: 'return=representation' }),
    body: JSON.stringify(row)
  });
  if (!r.ok) throw new Error(`Supabase insert failed (${r.status}): ${await r.text()}`);
  const rows = await r.json();
  return rows[0];
}

export async function sbUpdate(table, matchColumn, matchValue, patch) {
  const url = `${process.env.SUPABASE_URL}/rest/v1/${table}?${matchColumn}=eq.${encodeURIComponent(matchValue)}`;
  const r = await fetch(url, {
    method: 'PATCH',
    headers: sbHeaders({ Prefer: 'return=representation' }),
    body: JSON.stringify(patch)
  });
  if (!r.ok) throw new Error(`Supabase update failed (${r.status}): ${await r.text()}`);
  return r.json();
}

// PATCH rows matching a raw PostgREST filter, e.g. 'external_reference=eq.x&status=eq.PENDING'.
// Returns the updated rows, so a caller can tell whether it won a race.
export async function sbUpdateWhere(table, filter, patch) {
  const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/${table}?${filter}`, {
    method: 'PATCH',
    headers: sbHeaders({ Prefer: 'return=representation' }),
    body: JSON.stringify(patch)
  });
  if (!r.ok) throw new Error(`Supabase update failed (${r.status}): ${await r.text()}`);
  return r.json();
}

export async function sbRpc(fn, args) {
  const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: sbHeaders(),
    body: JSON.stringify(args)
  });
  if (!r.ok) throw new Error(`Supabase rpc ${fn} failed (${r.status}): ${await r.text()}`);
}

// Shop product, read server-side so the price and stock are authoritative.
export async function fetchProduct(sku) {
  const url = `${process.env.SUPABASE_URL}/rest/v1/products?sku=eq.${encodeURIComponent(sku)}&active=eq.true&limit=1`;
  const r = await fetch(url, { headers: sbHeaders() });
  if (!r.ok) throw new Error(`Supabase product select failed (${r.status})`);
  const rows = await r.json();
  return rows[0] || null;
}

// Turn the operator's answer for a PENDING payment (normalized by _mtn.js or
// _orange.js) into our final status and store it. Used by both the webhook and
// the status check, so the rules live in one place: SUCCESSFUL only when the
// operator says so AND the amount matches what we asked for. The update only applies while the row is still PENDING, so two
// callers racing each other finalize once. Returns 'PENDING' | 'SUCCESSFUL' | 'FAILED'.
export async function finalizePayment(record, txn, extra = {}) {
  const trueStatus = (txn.status || '').toUpperCase();
  const amountOk = Number(txn.amount) === Number(record.amount);

  let finalStatus = 'PENDING';
  if (trueStatus === 'SUCCESSFUL' && amountOk) finalStatus = 'SUCCESSFUL';
  else if (trueStatus === 'FAILED' || (trueStatus === 'SUCCESSFUL' && !amountOk)) finalStatus = 'FAILED';
  if (finalStatus === 'PENDING') return finalStatus;

  const ref = encodeURIComponent(record.external_reference);
  const updated = await sbUpdateWhere('payments', `external_reference=eq.${ref}&status=eq.PENDING`, {
    status: finalStatus,
    operator: txn.operator || null,
    operator_reference: txn.operator_reference || null,
    paid_at: finalStatus === 'SUCCESSFUL' ? new Date().toISOString() : null,
    ...extra
  });
  // Empty when another caller (webhook vs status check) finalized it first:
  // that caller handles stock and the alert, so they happen once.
  const won = Array.isArray(updated) && updated.length > 0;

  if (won && finalStatus === 'SUCCESSFUL' && record.payment_type === 'product') {
    // Take the item out of stock (also idempotent in SQL).
    await sbRpc('apply_payment_stock', { p_external_reference: record.external_reference })
      .catch(e => console.error('stock update failed:', e));

    // Tell the team. Awaited so the serverless function is not frozen before
    // it sends; notifyShopOrderPaid never throws and times out after 4s.
    const lead = record.lead_id
      ? await sbSelectOne('leads', 'id', record.lead_id).catch(() => null)
      : null;
    await notifyShopOrderPaid(updated[0], lead);
  }
  return finalStatus;
}

export async function sbSelectOne(table, matchColumn, matchValue) {
  const url = `${process.env.SUPABASE_URL}/rest/v1/${table}?${matchColumn}=eq.${encodeURIComponent(matchValue)}&limit=1`;
  const r = await fetch(url, { headers: sbHeaders() });
  if (!r.ok) throw new Error(`Supabase select failed (${r.status})`);
  const rows = await r.json();
  return rows[0] || null;
}
