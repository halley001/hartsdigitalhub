// POST /api/pay/webhook — Stripe's webhook. In the Stripe dashboard
// (Developers → Webhooks) add https://www.hartsdigitalhub.com/api/pay/webhook
// with these events:
//   checkout.session.completed
//   checkout.session.async_payment_succeeded
//   checkout.session.async_payment_failed
//   checkout.session.expired
// and put its signing secret in STRIPE_WEBHOOK_SECRET.
//
// This is the ONLY place a payment leaves PENDING. Every event is checked
// against STRIPE_WEBHOOK_SECRET first; an unsigned or wrongly signed request
// changes nothing. The session must also be the one we created for that
// order, and its amount and currency must match ours (finalizePayment).
//
// Answers: 400 for a bad signature, 500 when something failed on our side
// (Stripe retries for up to 3 days; finalizing is idempotent), 200 otherwise.

import * as stripe from './_stripe.js';
import { supabaseConfigured, sbSelectOne, finalizePayment } from './_lib.js';

// Stripe signs the exact bytes it sent, so we need the raw body, not a
// re-serialized JSON object. Vercel parses req.body only when it is read;
// we read the stream instead.
async function rawBody(req) {
  if (typeof req.rawBody === 'string') return req.rawBody;
  if (Buffer.isBuffer(req.rawBody)) return req.rawBody.toString('utf8');
  const chunks = [];
  for await (const c of req) chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
  return Buffer.concat(chunks).toString('utf8');
}

export const config = { api: { bodyParser: false } };

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!supabaseConfigured() || !stripe.webhookConfigured()) {
    console.error('webhook: Supabase or STRIPE_WEBHOOK_SECRET not configured');
    return res.status(500).json({ error: 'Not configured' });
  }

  let event;
  try {
    event = stripe.verifyWebhook(await rawBody(req), req.headers['stripe-signature']);
  } catch (e) {
    console.warn('webhook: rejected', e.message);
    return res.status(400).json({ error: 'Invalid signature' });
  }

  const txn = stripe.outcome(event);
  if (!txn.externalReference || !String(event.type || '').startsWith('checkout.session.')) {
    return res.status(200).json({ ok: true, ignored: event.type }); // not an event we act on
  }

  try {
    const record = await sbSelectOne('payments', 'external_reference', txn.externalReference);
    if (!record || record.provider !== 'stripe' || record.reference !== txn.sessionId) {
      console.error('webhook: no matching payment', { ref: txn.externalReference, session: txn.sessionId });
      return res.status(200).json({ ok: true }); // nothing of ours to update; stop retries
    }
    if (record.status === 'SUCCESSFUL' || record.status === 'FAILED') {
      return res.status(200).json({ ok: true }); // already final
    }

    const finalStatus = await finalizePayment(record, txn, { signature_verified: true, email: txn.email });
    return res.status(200).json({ ok: true, status: finalStatus });
  } catch (e) {
    console.error('webhook error:', e);
    return res.status(500).json({ error: 'Webhook processing failed' });
  }
}
