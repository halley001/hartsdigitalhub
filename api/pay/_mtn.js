// MTN Mobile Money — Collection API ("Request to Pay").
// Underscore-prefixed → Vercel does NOT expose this as a route.
//
// Flow: we POST a Request to Pay with our own UUID as X-Reference-Id; MTN
// answers 202 and the buyer gets a PIN prompt on their phone. MTN then calls
// X-Callback-Url ONCE (no retries), so the status check in collect.js also
// asks MTN directly. Either way we only trust GET /requesttopay/{id}.
//
// Env vars (Vercel → Settings → Environment Variables):
//   MTN_BASE_URL         https://sandbox.momodeveloper.mtn.com (sandbox, default)
//                        or the production URL MTN gives you at Go-Live
//   MTN_TARGET_ENV       'sandbox' (default) or the value MTN gives you for
//                        Cameroon at Go-Live (e.g. 'mtncameroon')
//   MTN_COLLECTION_KEY   Primary key of your **Collection** product subscription
//                        (Ocp-Apim-Subscription-Key). Not the Collection Widget.
//   MTN_API_USER         API user id (UUID) created for that subscription
//   MTN_API_KEY          API key for that API user
//   MTN_CURRENCY         'XAF' (default); the sandbox only accepts 'EUR'

const cfg = () => {
  const target = process.env.MTN_TARGET_ENV || 'sandbox';
  return {
    base: (process.env.MTN_BASE_URL || 'https://sandbox.momodeveloper.mtn.com').replace(/\/+$/, ''),
    target,
    key: process.env.MTN_COLLECTION_KEY,
    user: process.env.MTN_API_USER,
    secret: process.env.MTN_API_KEY,
    currency: process.env.MTN_CURRENCY || (target === 'sandbox' ? 'EUR' : 'XAF')
  };
};

export const name = 'mtn';

export function configured() {
  const c = cfg();
  return Boolean(c.key && c.user && c.secret);
}

export function currency() { return cfg().currency; }

// Access tokens last about an hour; reuse one while the function stays warm.
let cached = { token: null, until: 0 };

export async function getToken() {
  if (cached.token && Date.now() < cached.until) return cached.token;
  const c = cfg();
  const r = await fetch(`${c.base}/collection/token/`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${c.user}:${c.secret}`).toString('base64'),
      'Ocp-Apim-Subscription-Key': c.key
    }
  });
  if (!r.ok) throw new Error(`MTN token request failed (${r.status})`);
  const d = await r.json();
  cached = { token: d.access_token, until: Date.now() + Math.max(60, Number(d.expires_in || 3600) - 60) * 1000 };
  return cached.token;
}

// Starts the payment. Returns { reference } (the X-Reference-Id we chose).
export async function start({ externalReference, amount, phone, description, callbackUrl }) {
  const c = cfg();
  const token = await getToken();
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    'X-Reference-Id': externalReference,
    'X-Target-Environment': c.target,
    'Ocp-Apim-Subscription-Key': c.key
  };
  // MTN only calls back over HTTPS, to the host registered for the API user.
  if (callbackUrl && callbackUrl.startsWith('https://')) headers['X-Callback-Url'] = callbackUrl;

  const r = await fetch(`${c.base}/collection/v1_0/requesttopay`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      amount: String(amount),
      currency: c.currency,
      externalId: externalReference.replace(/-/g, '').slice(0, 20),
      payer: { partyIdType: 'MSISDN', partyId: phone },
      payerMessage: description.slice(0, 80),
      payeeNote: description.slice(0, 80)
    })
  });
  if (r.status !== 202) {
    const detail = await r.text().catch(() => '');
    throw new Error(`MTN requesttopay failed (${r.status}): ${detail.slice(0, 300)}`);
  }
  return { reference: externalReference };
}

// The true status, normalized for finalizePayment():
// { status: 'PENDING'|'SUCCESSFUL'|'FAILED', amount, currency, operator, operator_reference }
export async function status(record) {
  const c = cfg();
  const token = await getToken();
  const r = await fetch(`${c.base}/collection/v1_0/requesttopay/${encodeURIComponent(record.reference)}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      'X-Target-Environment': c.target,
      'Ocp-Apim-Subscription-Key': c.key
    }
  });
  if (r.status === 404) return { status: 'PENDING' }; // not visible yet
  if (!r.ok) throw new Error(`MTN status query failed (${r.status})`);
  const d = await r.json();
  const s = String(d.status || '').toUpperCase();
  return {
    status: s === 'SUCCESSFUL' ? 'SUCCESSFUL' : (s === 'FAILED' || s === 'REJECTED' || s === 'TIMEOUT') ? 'FAILED' : 'PENDING',
    amount: Number(d.amount),
    currency: d.currency,
    operator: 'MTN',
    operator_reference: d.financialTransactionId || null
  };
}
