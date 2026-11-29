// Shared Supabase REST helper for catalog data (api/services.js and
// scripts/generate-services.js). Reads are public catalog data; the write and
// upload helpers are used only by the shop admin, behind an admin check.
// Underscore-prefixed → Vercel does NOT expose this as a route, but it can be
// imported.
//
// Kept separate from api/pay/_lib.js, which is explicitly scoped to the Mobile Money
// payment endpoints (money-charging authority) — this file never touches money.
//
// Required env vars (already configured in Vercel for the leads/payments tables):
//   SUPABASE_URL
//   SUPABASE_SERVICE_ROLE_KEY

export function supabaseConfigured() {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

function sbHeaders() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return {
    'Content-Type': 'application/json',
    apikey: key,
    Authorization: `Bearer ${key}`
  };
}

// Writes, used only by the shop admin in api/services.js (?only=admin), after
// it has checked the caller is on SHOP_ADMIN_EMAILS. method: 'POST' | 'PATCH'.
// Returns the written rows. A PostgREST error keeps its HTTP status on
// err.status (409 = that sku already exists).
export async function sbWrite(method, table, query, body) {
  const url = `${process.env.SUPABASE_URL}/rest/v1/${table}${query ? '?' + query : ''}`;
  const r = await fetch(url, {
    method,
    headers: { ...sbHeaders(), Prefer: 'return=representation' },
    body: JSON.stringify(body)
  });
  if (!r.ok) {
    const err = new Error(`Supabase ${method} ${table} failed (${r.status}): ${await r.text()}`);
    err.status = r.status;
    throw err;
  }
  return r.json();
}

// Upload one file to a Storage bucket with the service key. Returns its
// public URL (the bucket must be public: see supabase/product-images.sql).
export async function sbUpload(bucket, path, bytes, contentType) {
  const base = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const r = await fetch(`${base}/storage/v1/object/${bucket}/${path}`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': contentType, 'x-upsert': 'true' },
    body: bytes
  });
  if (!r.ok) throw new Error(`Storage upload failed (${r.status}): ${await r.text()}`);
  return `${base}/storage/v1/object/public/${bucket}/${path}`;
}

// The Supabase user behind an access token, or null.
export async function sbUserFromToken(token) {
  if (!token) return null;
  const r = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`, {
    headers: { Authorization: `Bearer ${token}`, apikey: process.env.SUPABASE_SERVICE_ROLE_KEY }
  });
  return r.ok ? r.json() : null;
}

// table: 'services' | 'service_addons'. query: a PostgREST query string, e.g.
// 'active=eq.true&order=kind.asc,sort_order.asc'
export async function sbSelectAll(table, query) {
  const url = `${process.env.SUPABASE_URL}/rest/v1/${table}?${query}`;
  const r = await fetch(url, { headers: sbHeaders() });
  if (!r.ok) throw new Error(`Supabase select failed (${r.status}): ${await r.text()}`);
  return r.json();
}
