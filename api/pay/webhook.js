// POST (or GET) /api/pay/webhook?provider=mtn|orange&ref=<external_reference>
// MTN and Orange call this when a payment completes; collect.js puts both
// parameters in the callback URL it gives them.
//
// We do NOT trust the payload: we always ask the operator for the true status
// (authenticated) and reconcile the amount before marking a payment
// SUCCESSFUL. A callback is only a hint to check now.
//   MTN sends its callback once, with no retries; collect.js's status check
//   covers a missed one.
//   Orange sends a notif_token we stored when the payment was created; a
//   mismatch is logged and recorded, and we still re-query.

import crypto from 'crypto';
import { getProvider, supabaseConfigured, sbSelectOne, finalizePayment } from './_lib.js';

function sameToken(a, b) {
  if (!a || !b) return false;
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export default async function handler(req, res) {
  if (req.method !== 'POST' && req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  if (!supabaseConfigured()) return res.status(500).json({ error: 'Payment store not configured' });

  const providerKey = String(req.query?.provider || '');
  const ref = String(req.query?.ref || '');
  const provider = getProvider(providerKey);
  if (!provider || !ref) return res.status(400).json({ error: 'Missing provider or ref' });

  const body = (req.body && typeof req.body === 'object') ? req.body : {};

  try {
    const record = await sbSelectOne('payments', 'external_reference', ref);
    if (!record || record.provider !== providerKey) {
      console.error('webhook: no matching payment', { providerKey, ref });
      return res.status(200).json({ ok: true }); // ack so the operator stops
    }

    // Idempotent: if already finalized, just ack
    if (record.status === 'SUCCESSFUL' || record.status === 'FAILED') {
      return res.status(200).json({ ok: true });
    }

    let signatureOk = null;
    if (providerKey === 'orange') {
      signatureOk = sameToken(body.notif_token, record.provider_token);
      if (!signatureOk) console.warn('webhook: Orange notif_token mismatch', { ref });
    }

    if (!record.reference || !provider.configured()) return res.status(200).json({ ok: true });

    // Source of truth: ask the operator directly
    const txn = await provider.status(record);
    const finalStatus = await finalizePayment(record, txn, signatureOk == null ? {} : { signature_verified: signatureOk });

    return res.status(200).json({ ok: true, status: finalStatus });
  } catch (e) {
    console.error('webhook error:', e);
    // 200 either way; the status check re-queries the operator. Logged for follow-up.
    return res.status(200).json({ ok: true });
  }
}
