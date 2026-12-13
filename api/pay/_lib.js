// Shared helpers for the payment endpoints (api/pay/*).
// Underscore-prefixed → Vercel does NOT expose this as a route, but it can be imported.
//
// The shop takes card payments in US dollars through Stripe Checkout
// (_stripe.js has its env vars). Shared env vars:
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY  — same as the leads endpoint

import { notifyShopOrderPaid } from '../_notify.js';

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

// Turn what Stripe's webhook reported for a PENDING payment into our final
// status and store it. SUCCESSFUL only when Stripe says it is paid AND the
// amount and currency match what we asked for. The update only applies while
// the row is still PENDING, so a repeated webhook finalizes once.
// txn: { status, amount (dollars), currency, operator, operator_reference }.
// Returns 'PENDING' | 'SUCCESSFUL' | 'FAILED'.
export async function finalizePayment(record, txn, extra = {}) {
  const trueStatus = (txn.status || '').toUpperCase();
  const cents = (v) => Math.round(Number(v) * 100);
  const amountOk = txn.amount != null && cents(txn.amount) === cents(record.amount) &&
    String(txn.currency || '').toUpperCase() === String(record.currency || '').toUpperCase();

  let finalStatus = 'PENDING';
  if (trueStatus === 'SUCCESSFUL' && amountOk) finalStatus = 'SUCCESSFUL';
  else if (trueStatus === 'FAILED' || (trueStatus === 'SUCCESSFUL' && !amountOk)) finalStatus = 'FAILED';
  if (finalStatus === 'PENDING') return finalStatus;
  if (trueStatus === 'SUCCESSFUL' && !amountOk) {
    console.error('payment amount mismatch', { ref: record.external_reference, expected: record.amount, got: txn.amount, currency: txn.currency });
  }

  const ref = encodeURIComponent(record.external_reference);
  const updated = await sbUpdateWhere('payments', `external_reference=eq.${ref}&status=eq.PENDING`, {
    status: finalStatus,
    operator: txn.operator || null,
    operator_reference: txn.operator_reference || null,
    paid_at: finalStatus === 'SUCCESSFUL' ? new Date().toISOString() : null,
    ...extra
  });
  // Empty when a repeat of the same webhook finalized it first: that call
  // handles stock and the alert, so they happen once.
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
